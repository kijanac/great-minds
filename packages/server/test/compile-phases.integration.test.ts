import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  anchors,
  compileCacheEntries,
  ideas,
  llmCostEvents,
  pipelineRuns,
  prompts,
  searchIndex,
  sourceDocuments,
  topicLinks,
  topicMembership,
  topicRelated,
  topics,
  users,
  vaultMemberships,
  vaults,
  wikiArticles,
  type AccountDatabase,
  type VaultFiles,
} from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { Email, Uuid } from "@great-minds/domain";
import { eq, sql } from "drizzle-orm";
import { Cause, Effect, Exit, Layer, Redacted, Schema, Stream } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { type ValidatedTopic } from "../src/update/compile-contract.ts";
import { makeArticlePublisher } from "../src/update/article-publisher.ts";
import { CompilePhases, CompilePhasesLive } from "../src/update/compile-phases.ts";
import { AppConfig, type AppConfigShape } from "../src/platform/config.ts";
import { DEFAULT_RENDER_MODEL } from "../src/platform/config.ts";
import { ClockLive } from "../src/platform/clock.ts";
import {
  bodyContentHash,
  contentHash,
  fileContentHash,
  promptContentHash,
} from "../src/platform/crypto.ts";
import { DatabaseConnectionLive } from "../src/platform/db.ts";
import { EmbeddingBatchFailed, EmbeddingsService, isTimeout } from "../src/platform/embeddings.ts";
import {
  LanguageModel,
  type CompleteInput,
  type ModelCompletion,
  ModelProviderError,
} from "../src/platform/llm.ts";
import { StructuredLogger } from "../src/platform/logging.ts";
import { parseFrontmatter, serializeFrontmatter } from "../src/platform/markdown.ts";
import { PipelineRunsServiceLive } from "../src/runs/pipeline-runs.ts";
import { RandomBytesLive } from "../src/platform/random.ts";
import {
  SourceDocumentsService,
  SourceDocumentsServiceLive,
} from "../src/sources/source-documents.ts";
import { ContentStorage } from "../src/platform/storage.ts";
import {
  type SeededSource,
  seedSources,
  versionedSourceStorage,
} from "./fixtures/source-documents.ts";
import {
  replyHistoryTestDatabaseUrl,
  runHistoryDatabase,
} from "./fixtures/reply-history-database.ts";
import { testAppConfig } from "./fixtures/app-config.ts";

const uuid = Schema.decodeUnknownSync(Uuid);

const id = {
  user: uuid("20000000-0000-4000-8000-000000000001"),
  vault: uuid("20000000-0000-4000-8000-000000000002"),
  run: uuid("20000000-0000-4000-8000-000000000003"),
  source: uuid("20000000-0000-4000-8000-000000000004"),
  sourceB: uuid("20000000-0000-4000-8000-000000000013"),
  ideaA: uuid("20000000-0000-4000-8000-000000000005"),
  ideaB: uuid("20000000-0000-4000-8000-000000000006"),
  ideaC: uuid("20000000-0000-4000-8000-000000000007"),
  topicA: uuid("20000000-0000-4000-8000-000000000008"),
  topicB: uuid("20000000-0000-4000-8000-000000000009"),
  topicC: uuid("20000000-0000-4000-8000-000000000010"),
  articleA: uuid("20000000-0000-4000-8000-000000000011"),
  articleB: uuid("20000000-0000-4000-8000-000000000012"),
  membership: uuid("20000000-0000-4000-8000-000000000014"),
} as const;

const dataDir = await mkdtemp(join(tmpdir(), "gm-compile-phases-"));
const config: AppConfigShape = testAppConfig({
  databaseUrl: Redacted.make(replyHistoryTestDatabaseUrl),
  jwtSecret: Redacted.make("compile-phase-secret"),
  dataDir,
  openRouterApiUrl: "https://example.invalid",
  parallelSearchUrl: "https://example.invalid",
  queryModel: "test",
  queryFallbackModels: ["test"],
  renderModel: DEFAULT_RENDER_MODEL,
  compileEmbedConcurrency: 4,
  corsOrigins: [],
});

const files = new Map<string, string>();
const etags = new Map<string, string>();
const storageReads: string[] = [];
const embeddingRequests: string[][] = [];
const logEvents: { readonly event: string; readonly fields: Record<string, unknown> }[] = [];

const defaultEmbed = async (texts: readonly string[]) => {
  embeddingRequests.push([...texts]);
  return texts.map(() => [1, ...Array.from({ length: 1023 }, () => 0)]);
};
let embed = defaultEmbed;
let failWritePath: string | null = null;
let complete = async (_input: CompleteInput): Promise<ModelCompletion> => {
  throw new Error("unexpected compile LLM call");
};

const writeFile = (path: string, content: string) => {
  files.set(path, content);
  if (path === failWritePath) throw new Error("compile replay write fault");
};

const sourceStorage = versionedSourceStorage(files, writeFile);
const StorageLive = Layer.succeed(ContentStorage, {
  ...sourceStorage,
  readText: (owner, path) =>
    Effect.suspend(() => {
      storageReads.push(path);
      return sourceStorage.readText(owner, path);
    }),
  readVersionedText: (owner, path) =>
    Effect.suspend(() => {
      storageReads.push(path);
      return sourceStorage.readVersionedText(owner, path);
    }),
  listMarkdown: (_vaultId, scope) =>
    Effect.succeed(
      [...files.keys()]
        .filter((path) => path.startsWith(`${scope}/`) && path.endsWith(".md"))
        .filter((path) => scope === "raw" || !path.slice("wiki/".length).includes("/"))
        .sort()
        .map((path) => ({ path, etag: etags.get(path) ?? null })),
    ),
  writeText: (_vaultId, path, content) => Effect.sync(() => writeFile(path, content)),
  deletePath: (_vaultId, path) => Effect.sync(() => files.delete(path)).pipe(Effect.asVoid),
  clear: () => Effect.void,
});

const ConfigLive = Layer.succeed(AppConfig, config);
const BaseLive = Layer.mergeAll(
  DatabaseConnectionLive.pipe(Layer.provideMerge(ConfigLive)),
  ClockLive,
  RandomBytesLive,
);
const PipelineLive = PipelineRunsServiceLive.pipe(Layer.provideMerge(BaseLive));
const SourceDocumentsLive = SourceDocumentsServiceLive.pipe(
  Layer.provideMerge(StorageLive),
  Layer.provideMerge(BaseLive),
);
const EmbeddingsLive = Layer.succeed(EmbeddingsService, {
  embed: (texts) =>
    Effect.tryPromise({
      try: () => embed(texts),
      catch: (cause) =>
        new EmbeddingBatchFailed({
          message: cause instanceof Error ? cause.message : String(cause),
          timedOut: isTimeout(cause),
          cause,
        }),
    }),
});
const LanguageModelLive = Layer.succeed(LanguageModel, {
  streamChat: () => Stream.empty,
  complete: (input) =>
    Effect.tryPromise({
      try: () => complete(input),
      catch: (cause) => new ModelProviderError({ message: "scripted completion failed", cause }),
    }),
});
const LoggerLive = Layer.succeed(StructuredLogger, {
  info: (event, fields) => Effect.sync(() => logEvents.push({ event, fields })),
  warn: (event, fields) => Effect.sync(() => logEvents.push({ event, fields })),
  error: (event, fields) => Effect.sync(() => logEvents.push({ event, fields })),
});
const PhasesLive = CompilePhasesLive.pipe(
  Layer.provideMerge(LanguageModelLive),
  Layer.provideMerge(EmbeddingsLive),
  Layer.provideMerge(SourceDocumentsLive),
  Layer.provideMerge(PipelineLive),
  Layer.provideMerge(StorageLive),
  Layer.provideMerge(LoggerLive),
  Layer.provideMerge(BaseLive),
);
const TestLive = PhasesLive.pipe(
  Layer.provideMerge(PipelineLive),
  Layer.provideMerge(StorageLive),
  Layer.provideMerge(BaseLive),
);

const run = <A>(
  effect: Effect.Effect<
    A,
    unknown,
    AccountDatabase | VaultFiles | CompilePhases | SourceDocumentsService | ContentStorage
  >,
) => Effect.runPromise(effect.pipe(Effect.provide(TestLive)));

const ingest = Effect.flatMap(CompilePhases, (phases) =>
  Effect.andThen(phases.ingest(id.vault, id.run), phases.index(id.vault, id.run)),
);

const seedDocument = (filePath: string, fields: Partial<SeededSource> = {}) =>
  Effect.flatMap(testDb, (db) =>
    db
      .vault(id.vault)
      .transaction((tx) =>
        seedSources(tx, {
          id: id.source,
          filePath,
          fileHash: "file",
          bodyHash: "body",
          sourceType: "document",
          ...fields,
        }),
      )
      .pipe(Effect.orDie),
  );

const runWarnings = Effect.flatMap(testDb, (db) =>
  db
    .vault(id.vault)
    .query((d) =>
      d
        .select({ warnings: pipelineRuns.warnings })
        .from(pipelineRuns)
        .where(eq(pipelineRuns.id, id.run)),
    ),
);

const seedBase = () =>
  run(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.account.write((d) => d.delete(llmCostEvents)).pipe(Effect.orDie);
      yield* db.reset;
      yield* db.account.write((d) =>
        d.insert(users).values({ id: id.user, email: Email.make("phases@example.com") }),
      );
      yield* db.vault(id.vault).transaction((tx) =>
        Effect.gen(function* () {
          yield* tx
            .insert(vaults)
            .values({ id: id.vault, name: "Compile Phases", ownerId: id.user });
          yield* tx
            .insert(vaultMemberships)
            .values({ id: id.membership, userId: id.user, role: "EDITOR" });
        }),
      );
      yield* db.vault(id.vault).write((d) =>
        d.insert(pipelineRuns).values({
          id: id.run,
          trigger: "manual",
          status: "pending",
          currentPhase: "",
        }),
      );
    }),
  );

const insertSource = async (
  documentId: Uuid,
  filePath: string,
  canonicalUrl: string | null = null,
) => {
  const original = files.get(filePath);
  if (original === undefined) throw new Error(`Source fixture has no file at ${filePath}`);
  const parsed = parseFrontmatter(original);
  const content = serializeFrontmatter(
    { ...parsed.frontmatter, source_id: documentId, source_incarnation: documentId },
    parsed.body,
  );
  files.set(filePath, content);
  const bodyHash = bodyContentHash(parsed.body);
  await run(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.vault(id.vault).transaction((tx) =>
        seedSources(tx, {
          id: documentId,
          filePath,
          fileHash: fileContentHash(content),
          bodyHash,
          sourceType: "document",
          canonicalUrl,
        }),
      );
    }),
  );
  return bodyHash;
};

const seedSourceAndIdeas = async () => {
  const path = "raw/docs/source.md";
  if (!files.has(path)) files.set(path, "# Source\n\nBody\n");
  await insertSource(id.source, path);
  await run(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.vault(id.vault).write((d) =>
        d.insert(ideas).values(
          [id.ideaA, id.ideaB, id.ideaC].map((ideaId, index) => ({
            ideaId,
            documentId: id.source,
            kind: "claim",
            label: `Idea ${index}`,
            description: `Description ${index}`,
          })),
        ),
      );
    }),
  );
};

const defaultPrompt = async (name: string) =>
  (await readFile(new URL(`../src/default_prompts/${name}.md`, import.meta.url), "utf8")).trim();

const validated: readonly ValidatedTopic[] = [
  {
    topicId: id.topicA,
    slug: "alpha",
    title: "Alpha",
    description: "Alpha description",
    subsumedIdeaIds: [id.ideaA, id.ideaB],
  },
  {
    topicId: id.topicB,
    slug: "beta",
    title: "Beta",
    description: "Beta description",
    subsumedIdeaIds: [id.ideaB, id.ideaC],
  },
];

describe("M4.3a deterministic compile phases", () => {
  beforeAll(() => runHistoryDatabase(Effect.void));

  afterAll(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    files.clear();
    etags.clear();
    storageReads.length = 0;
    embeddingRequests.length = 0;
    logEvents.length = 0;
    embed = defaultEmbed;
    failWritePath = null;
    complete = async () => {
      throw new Error("unexpected compile LLM call");
    };
    await seedBase();
  });

  const fullCard = (ideas: readonly unknown[]) => ({
    title: "",
    precis: "",
    author: null,
    published_date: null,
    genre: null,
    tags: [],
    derived_extras: {},
    ideas,
  });
  const oneIdeaSource = async () => {
    files.set("raw/docs/source.md", "# Source\n\nBody\n");
    await insertSource(id.source, "raw/docs/source.md");
    complete = async () => oneIdeaCard;
  };
  const oneIdeaCard = {
    text: JSON.stringify(
      fullCard([{ kind: "concept", label: "Idea", description: "Description", anchors: [] }]),
    ),
    finishReason: "stop",
  } as const;

  it("records per-call extract provenance, prompt content, and the embedding model", async () => {
    const canonicalUrl = "https://example.com/source";
    files.set(
      "raw/docs/source.md",
      `---\nsource_id: ${id.source}\nsource_incarnation: ${id.source}\ncanonical_url: ${canonicalUrl}\n---\n# Source\n\nBody\n`,
    );
    await insertSource(id.source, "raw/docs/source.md", canonicalUrl);
    complete = async () => ({
      text: JSON.stringify(
        fullCard([{ kind: "concept", label: "Idea", description: "Description", anchors: [] }]),
      ),
      finishReason: "stop",
      generationId: "extract-generation",
      usage: { promptTokens: 17, completionTokens: 9, cost: 0.125 },
    });

    await run(Effect.flatMap(CompilePhases, (phases) => phases.extract(id.vault, id.run)));

    const template = (await defaultPrompt("extract"))
      .replace("{kinds}", "person, event, organization, concept")
      .replace("{vault_enriched_fields}", "");
    const promptHash = promptContentHash(template);
    const recorded = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          events: yield* db.account.query((d) => d.select().from(llmCostEvents)).pipe(Effect.orDie),
          prompts: yield* db
            .vault(id.vault)
            .query((d) => d.select().from(prompts).where(eq(prompts.hash, promptHash))),
          ideas: yield* db.vault(id.vault).query((d) => d.select().from(ideas)),
        };
      }),
    );

    expect(recorded.events).toEqual([
      expect.objectContaining({
        vaultId: id.vault,
        eventType: "compile",
        phase: "extract",
        model: config.extractModel,
        promptHash,
        runId: id.run,
        correlationId: `compile-${id.run}`,
        promptTokens: 17,
        completionTokens: 9,
        costUsd: "0.125000",
        generationId: "extract-generation",
      }),
    ]);
    expect(recorded.prompts).toEqual([
      expect.objectContaining({ hash: promptHash, content: template }),
    ]);
    expect(promptContentHash(recorded.prompts[0]!.content)).toBe(recorded.prompts[0]!.hash);
    expect(recorded.ideas).toEqual([
      expect.objectContaining({ embeddingModel: config.embeddingModel }),
    ]);
    expect(parseFrontmatter(files.get("raw/docs/source.md") ?? "").frontmatter).toMatchObject({
      source_id: id.source,
      canonical_url: canonicalUrl,
    });
  });

  it("repairs extract projections after a lost write acknowledgment without regenerating identities or embeddings", async () => {
    const path = "raw/docs/source.md";
    files.set(
      path,
      `---\nsource_id: ${id.source}\nsource_incarnation: ${id.source}\n---\n# Source\n\nBody\n`,
    );
    await seedSourceAndIdeas();
    let modelCalls = 0;
    complete = async () => {
      modelCalls += 1;
      return {
        text: JSON.stringify({
          ...fullCard([
            {
              kind: "concept",
              label: "Current",
              description: "Current idea",
              anchors: [{ claim: "Current claim", quote: "Body" }],
            },
          ]),
          title: "Recovered title",
          precis: "Recovered precis",
          tags: ["recovered"],
        }),
        finishReason: "stop",
      };
    };
    const extract = Effect.flatMap(CompilePhases, (phases) => phases.extract(id.vault, id.run));
    failWritePath = path;
    try {
      expect(Exit.isFailure(await run(Effect.exit(extract)))).toBe(true);
    } finally {
      failWritePath = null;
    }
    const state = () =>
      run(
        Effect.gen(function* () {
          const db = yield* testDb;
          return {
            cache: yield* db.vault(id.vault).query((d) => d.select().from(compileCacheEntries)),
            ideas: yield* db.vault(id.vault).query((d) => d.select().from(ideas)),
            anchors: yield* db.vault(id.vault).query((d) => d.select().from(anchors)),
            source: yield* db.vault(id.vault).query((d) => d.select().from(sourceDocuments)),
          };
        }),
      );
    const partial = await state();
    expect(partial.cache).toHaveLength(1);
    const persistedIdea = partial.ideas.find((idea) => idea.label === "Current");
    expect(persistedIdea).toBeDefined();
    embeddingRequests.length = 0;
    await run(extract);
    const repaired = await state();
    expect(repaired.cache).toEqual(partial.cache);
    expect(repaired.ideas).toEqual([persistedIdea]);
    expect(repaired.anchors).toEqual([
      {
        ideaId: persistedIdea?.ideaId,
        position: 0,
        claim: "Current claim",
        quote: "Body",
        chunkIndex: 0,
      },
    ]);
    expect(repaired.source[0]).toMatchObject({
      title: "Recovered title",
      precis: "Recovered precis",
      tags: ["recovered"],
      fileHash: fileContentHash(files.get(path)!),
    });
    expect(parseFrontmatter(files.get(path)!).frontmatter).toMatchObject({
      title: "Recovered title",
      precis: "Recovered precis",
      tags: ["recovered"],
    });
    await run(extract);
    const replayed = await state();
    expect(replayed.ideas).toEqual(repaired.ideas);
    expect(replayed.anchors).toEqual(repaired.anchors);
    expect(embeddingRequests).toHaveLength(0);
    expect(modelCalls).toBe(1);
  });

  it("does not project an old extraction onto a deleted and re-imported source", async () => {
    const path = "raw/docs/source.md";
    files.set(path, "# Original\n\nOriginal body.\n");
    await insertSource(id.source, path);
    let announce = () => {};
    let release = () => {};
    const started = new Promise<void>((resolve) => {
      announce = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    complete = async () => {
      announce();
      await released;
      return {
        text: JSON.stringify({
          ...fullCard([
            {
              kind: "concept",
              label: "Old idea",
              description: "Old description",
              anchors: [{ claim: "Old claim", quote: "Original body." }],
            },
          ]),
          title: "Old generated title",
          precis: "Old generated precis",
        }),
        finishReason: "stop",
      };
    };
    const extracting = run(
      Effect.flatMap(CompilePhases, (phases) => phases.extract(id.vault, id.run)),
    );
    try {
      await Promise.race([
        started,
        extracting.then(() => {
          throw new Error("Extraction did not call the model");
        }),
      ]);
      await run(
        Effect.gen(function* () {
          const sources = yield* SourceDocumentsService;
          expect(yield* sources.deleteSource(id.vault, id.source)).toBe(true);
          const replacement = yield* sources.admit(id.vault, id.source, path);
          yield* sources.write(id.vault, replacement, "# Replacement\n\nFresh body.\n", null);
        }),
      );
    } finally {
      release();
      await extracting;
    }
    const state = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          ideas: yield* db.vault(id.vault).query((tx) => tx.select().from(ideas)),
          anchors: yield* db.vault(id.vault).query((tx) => tx.select().from(anchors)),
          sources: yield* db.vault(id.vault).query((tx) => tx.select().from(sourceDocuments)),
          cache: yield* db.vault(id.vault).query((tx) => tx.select().from(compileCacheEntries)),
        };
      }),
    );
    expect(state.cache).toHaveLength(1);
    expect(state.ideas).toEqual([]);
    expect(state.anchors).toEqual([]);
    expect(state.sources).toEqual([
      expect.objectContaining({ id: id.source, title: "Replacement", precis: null }),
    ]);
    expect(parseFrontmatter(files.get(path)!).body).toBe("# Replacement\n\nFresh body.\n");
    expect(parseFrontmatter(files.get(path)!).frontmatter.precis).toBeUndefined();
  });

  it("fails extract on an invalid config.yaml before asking the model anything", async () => {
    files.set("config.yaml", "kinds: person\n");
    files.set("raw/docs/source.md", "# Source\n\nBody\n");
    await insertSource(id.source, "raw/docs/source.md");
    let asked = 0;
    complete = async () => {
      asked += 1;
      return { text: JSON.stringify(fullCard([])), finishReason: "stop" };
    };

    const exit = await run(
      Effect.exit(Effect.flatMap(CompilePhases, (phases) => phases.extract(id.vault, id.run))),
    );

    expect(Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined).toMatchObject({
      _tag: "VaultConfigMalformed",
      message: expect.stringContaining("This vault's config.yaml is invalid"),
    });
    expect(asked).toBe(0);
  });

  it("isolates malformed extract output per document under the strict contract", async () => {
    files.set("raw/docs/bad.md", "# Bad\n\nMALFORMED\n");
    files.set("raw/docs/good.md", "# Good\n\nGOOD\u0085BODY\n");
    await insertSource(id.source, "raw/docs/bad.md");
    await insertSource(id.sourceB, "raw/docs/good.md");
    complete = async (input) => {
      const content = input.messages[0]?.content;
      const prompt = typeof content === "string" ? content : "";
      return {
        text: prompt.includes("MALFORMED")
          ? JSON.stringify(fullCard([null]))
          : JSON.stringify(
              fullCard([
                {
                  kind: "other",
                  label: "",
                  description: "",
                  anchors: [{ claim: "", quote: "GOOD BODY" }],
                },
              ]),
            ),
        finishReason: "stop",
      };
    };

    await run(Effect.flatMap(CompilePhases, (phases) => phases.extract(id.vault, id.run)));

    const extracted = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          ideas: yield* db.vault(id.vault).query((d) => d.select().from(ideas)),
          anchors: yield* db.vault(id.vault).query((d) => d.select().from(anchors)),
          docs: yield* db.vault(id.vault).query((d) => d.select().from(sourceDocuments)),
        };
      }),
    );
    expect(extracted.ideas).toHaveLength(1);
    expect(extracted.ideas[0]).toMatchObject({
      documentId: id.sourceB,
      kind: "other",
      label: "",
      description: "",
    });
    expect(extracted.anchors).toEqual([
      expect.objectContaining({ claim: "", quote: "GOOD\u0085BODY", chunkIndex: 0 }),
    ]);
    expect(extracted.docs.find((doc) => doc.id === id.sourceB)).toMatchObject({
      title: "",
      precis: "",
      tags: [],
      derivedExtras: {},
    });
    expect(logEvents).toContainEqual({
      event: "doc_failed",
      fields: expect.objectContaining({
        document_id: id.source,
        error_type: "MalformedLlmOutput",
      }),
    });
  });

  it.each([
    { title: "drifted" },
    { ...fullCard([]), document_id: id.sourceB },
    {
      ...fullCard([
        {
          idea_id: id.ideaA,
          document_id: id.sourceB,
          kind: "concept",
          label: "Foreign idea",
          description: "Wrong source",
        },
      ]),
      document_id: id.source,
    },
  ])(
    "stops on a malformed or foreign extract cache row without asking the model: %j",
    async (card) => {
      const path = "raw/docs/source.md";
      const content = serializeFrontmatter(
        { source_id: id.source, source_incarnation: id.source },
        "# Source\n\nBody\n",
      );
      files.set(path, content);
      const bodyHash = await insertSource(id.source, path);
      const template = (await defaultPrompt("extract"))
        .replace("{kinds}", "person, event, organization, concept")
        .replace("{vault_enriched_fields}", "");
      await run(
        Effect.flatMap(testDb, (db) =>
          db.vault(id.vault).write((d) =>
            d.insert(compileCacheEntries).values({
              phase: "extract",
              cacheKey: contentHash(
                `doc=${id.source}`,
                bodyHash,
                `prompt=${promptContentHash(template)}`,
                `model=${config.extractModel}`,
              ),
              value: { source_card: card },
            }),
          ),
        ),
      );
      let calls = 0;
      complete = async () => {
        calls += 1;
        throw new Error("unexpected model call for an existing cache row");
      };
      await expect(
        run(Effect.flatMap(CompilePhases, (phases) => phases.extract(id.vault, id.run))),
      ).rejects.toThrow();
      expect(calls).toBe(0);
      expect(files.get(path)).toBe(content);
      expect(
        await run(
          Effect.flatMap(testDb, (db) => db.vault(id.vault).query((d) => d.select().from(ideas))),
        ),
      ).toEqual([]);
    },
  );

  it("fails extract loudly on a non-timeout embedding error", async () => {
    await oneIdeaSource();
    embed = async () => {
      throw new Error("revoked credential");
    };

    await expect(
      run(Effect.flatMap(CompilePhases, (phases) => phases.extract(id.vault, id.run))),
    ).rejects.toThrow("revoked credential");
  });

  it("skips only a timed-out embedding batch and logs its real error type", async () => {
    await oneIdeaSource();
    embed = async () => {
      throw new DOMException("embedding timed out", "TimeoutError");
    };

    await run(Effect.flatMap(CompilePhases, (phases) => phases.extract(id.vault, id.run)));

    const rows = await run(
      Effect.flatMap(testDb, (db) => db.vault(id.vault).query((d) => d.select().from(ideas))),
    );
    expect(rows).toEqual([]);
    expect(logEvents).toContainEqual({
      event: "embed_batch.timeout",
      fields: expect.objectContaining({
        batch_size: 1,
        error_type: "TimeoutError",
      }),
    });
    const [recorded] = await run(
      Effect.flatMap(testDb, (db) =>
        db
          .vault(id.vault)
          .query((d) =>
            d
              .select({ warnings: pipelineRuns.warnings, stages: pipelineRuns.stages })
              .from(pipelineRuns)
              .where(eq(pipelineRuns.id, id.run)),
          ),
      ),
    );
    expect(recorded?.warnings).toContainEqual(
      expect.objectContaining({ phase: "extract", count: 1, items: [] }),
    );
    expect(recorded?.stages.flatMap((stage) => stage.steps)).toContainEqual(
      expect.objectContaining({ key: "embed_ideas", done: 0, total: 1 }),
    );
  });

  it("puts a document into the extract prompt verbatim, whatever it contains", async () => {
    const body = "# Prices\n\nIt cost $$5, then $& more, then $' and $` again.\n";
    files.set("raw/docs/source.md", body);
    await insertSource(id.source, "raw/docs/source.md");
    let prompt = "";
    complete = async (input) => {
      prompt = String(input.messages[0]?.content);
      return { text: JSON.stringify(fullCard([])), finishReason: "stop" };
    };

    await run(Effect.flatMap(CompilePhases, (phases) => phases.extract(id.vault, id.run)));

    const template = (await defaultPrompt("extract"))
      .replace("{kinds}", "person, event, organization, concept")
      .replace("{vault_enriched_fields}", "");
    const [before, after] = template.split("{doc_content}");
    expect(prompt.startsWith(before!)).toBe(true);
    expect(prompt.endsWith(after!)).toBe(true);
    expect(prompt.slice(before!.length, prompt.length - after!.length)).toContain(
      "It cost $$5, then $& more, then $' and $` again.",
    );
  });

  it("drops an omitted embedding tail instead of inserting an empty vector", async () => {
    await oneIdeaSource();
    embed = async () => [];

    await run(Effect.flatMap(CompilePhases, (phases) => phases.extract(id.vault, id.run)));

    const rows = await run(
      Effect.flatMap(testDb, (db) => db.vault(id.vault).query((d) => d.select().from(ideas))),
    );
    expect(rows).toEqual([]);
  });

  it.each(["fenced", "truncated"] as const)(
    "handles %s model JSON at the compile boundary",
    async (kind) => {
      files.set("raw/docs/source.md", "# Source\n\nBody\n");
      await insertSource(id.source, "raw/docs/source.md");
      let calls = 0;
      complete = async () => {
        calls += 1;
        const text = JSON.stringify(fullCard([]));
        return {
          text: kind === "fenced" ? `\`\`\`json\n${text}\n\`\`\`` : text,
          finishReason: kind === "truncated" ? "length" : "stop",
        };
      };
      await run(Effect.flatMap(CompilePhases, (phases) => phases.extract(id.vault, id.run)));
      expect(calls).toBe(1);
      const cached = await run(
        Effect.flatMap(testDb, (db) =>
          db.vault(id.vault).query((d) => d.select().from(compileCacheEntries)),
        ),
      );
      expect(cached.filter((row) => row.phase === "extract")).toHaveLength(
        kind === "fenced" ? 1 : 0,
      );
      expect(cached.filter((row) => row.phase === "failed:extract")).toHaveLength(
        kind === "fenced" ? 0 : 1,
      );
      expect(logEvents.filter((entry) => entry.event === "doc_failed")).toHaveLength(
        kind === "fenced" ? 0 : 1,
      );
    },
  );

  it("warns on a JSON parse retry without logging the malformed response", async () => {
    files.set("raw/docs/source.md", "# Source\n\nBody\n");
    await insertSource(id.source, "raw/docs/source.md");
    let attempt = 0;
    complete = async () => {
      attempt += 1;
      return {
        text: attempt === 1 ? "{malformed-secret-shaped-output}" : JSON.stringify(fullCard([])),
        finishReason: "stop",
      };
    };

    await run(Effect.flatMap(CompilePhases, (phases) => phases.extract(id.vault, id.run)));

    const retry = logEvents.find((entry) => entry.event === "json_llm_parse_retry");
    expect(retry?.fields).toMatchObject({
      document_id: id.source,
      attempt: 1,
      max_attempts: 2,
      error_type: "MalformedLlmOutput",
    });
    expect(JSON.stringify(retry)).not.toContain("malformed-secret-shaped-output");
    const events = await run(
      Effect.flatMap(testDb, (db) =>
        db.account.query((d) => d.select().from(llmCostEvents)).pipe(Effect.orDie),
      ),
    );
    expect(events).toHaveLength(2);
    expect(events.every((event) => event.phase === "extract")).toBe(true);
  });

  it("ingest indexes path-sorted metadata/body chunks and skips an unchanged ETag replay", async () => {
    const content = `---\nsource_id: ${id.source}\nsource_incarnation: ${id.source}\ntitle: Source title\nprecis: Source precis\nauthor: Author\n---\n# Heading\n\nFirst paragraph ^p0\n\nSecond paragraph ^p1\n`;
    files.set("raw/docs/source.md", content);
    etags.set("raw/docs/source.md", "etag-one");
    await run(
      Effect.gen(function* () {
        yield* seedDocument("raw/docs/source.md");
        yield* ingest;
      }),
    );
    const rows = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.vault(id.vault).query((d) =>
          d
            .select({
              path: searchIndex.path,
              chunkIndex: searchIndex.chunkIndex,
              heading: searchIndex.heading,
              body: searchIndex.body,
              contentHash: searchIndex.contentHash,
            })
            .from(searchIndex)
            .orderBy(searchIndex.chunkIndex),
        );
      }),
    );
    expect(rows).toEqual([
      {
        path: "raw/docs/source.md",
        chunkIndex: -1,
        heading: "",
        body: "Source title\n\nSource precis\n\nby Author",
        contentHash: contentHash("chunk", "Source title\n\nSource precis\n\nby Author"),
      },
      {
        path: "raw/docs/source.md",
        chunkIndex: 0,
        heading: "Heading",
        body: "Heading\n\nFirst paragraph",
        contentHash: contentHash("chunk", "Heading\n\nFirst paragraph"),
      },
      {
        path: "raw/docs/source.md",
        chunkIndex: 1,
        heading: "Heading",
        body: "Heading\n\nSecond paragraph",
        contentHash: contentHash("chunk", "Heading\n\nSecond paragraph"),
      },
    ]);
    expect(embeddingRequests).toEqual([rows.map((row) => row.body)]);
    embeddingRequests.length = 0;
    await run(ingest);
    expect(embeddingRequests).toEqual([]);

    files.set("raw/docs/source.md", content.replace("First paragraph", "Rewritten paragraph"));
    etags.set("raw/docs/source.md", "etag-two");
    const found = await run(
      Effect.gen(function* () {
        yield* ingest;
        return yield* (yield* testDb)
          .vault(id.vault)
          .query((d) =>
            d.all<{ readonly body: string }>(
              sql`select s.body from search_fts f join search_index s on s.rowid = f.rowid where search_fts match 'rewritten'`,
            ),
          );
      }),
    );
    expect(embeddingRequests).toEqual([["Heading\n\nRewritten paragraph"]]);
    expect(found).toEqual([{ body: "Heading\n\nRewritten paragraph" }]);
  });

  it("ingest copies the stored vector for passage text already in the index instead of embedding it again", async () => {
    const vectors = Effect.map(
      Effect.flatMap(testDb, (db) => db.vault(id.vault).query((d) => d.select().from(searchIndex))),
      (rows) => new Map(rows.map((row) => [`${row.path}#${row.chunkIndex}`, row.embedding])),
    );
    const write = (path: string, source: Uuid, body: string) => {
      files.set(path, `---\nsource_id: ${source}\nsource_incarnation: ${source}\n---\n${body}\n`);
      etags.set(path, `etag-${path}`);
    };
    write("raw/docs/a.md", id.source, "Shared paragraph ^p0\n\nOnly in A ^p1");
    await run(Effect.andThen(seedDocument("raw/docs/a.md"), ingest));
    expect(embeddingRequests).toEqual([["Shared paragraph", "Only in A"]]);

    embeddingRequests.length = 0;
    write("raw/docs/b.md", id.sourceB, "Only in B ^p0\n\nShared paragraph ^p1\n\nOnly in B ^p2");
    const stored = await run(
      seedDocument("raw/docs/b.md", { id: id.sourceB }).pipe(
        Effect.andThen(ingest),
        Effect.andThen(vectors),
      ),
    );
    expect(embeddingRequests).toEqual([["Only in B"]]);
    expect(stored.get("raw/docs/b.md#1")).toEqual(stored.get("raw/docs/a.md#0"));
    expect(stored.get("raw/docs/b.md#2")).toEqual(stored.get("raw/docs/b.md#0"));

    embeddingRequests.length = 0;
    await run(
      Effect.flatMap(testDb, (db) =>
        db
          .vault(id.vault)
          .write((d) => d.update(searchIndex).set({ embeddingModel: "older/model" })),
      ).pipe(Effect.andThen(ingest)),
    );
    expect(embeddingRequests).toEqual([["Shared paragraph", "Only in A", "Only in B"]]);
  });

  it("ingest indexes every chunk of a document longer than one search write", async () => {
    const paragraphs = Array.from(
      { length: 450 },
      (_unused, index) => `Paragraph ${index} ^p${index}`,
    );
    files.set(
      "raw/docs/long.md",
      `---\nsource_id: ${id.source}\nsource_incarnation: ${id.source}\ntitle: Long\n---\n${paragraphs.join("\n\n")}\n`,
    );
    etags.set("raw/docs/long.md", "etag-long");
    let inFlight = 0;
    let mostInFlight = 0;
    embed = async (texts) => {
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight -= 1;
      return texts.map((text) => {
        const paragraph = /Paragraph (\d+)/.exec(text);
        return [
          1,
          paragraph === null ? -1 : Number(paragraph[1]),
          ...Array.from({ length: 1022 }, () => 0),
        ];
      });
    };
    const indexed = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* seedDocument("raw/docs/long.md");
        yield* ingest;
        return yield* db
          .vault(id.vault)
          .query((d) =>
            d
              .select({ chunkIndex: searchIndex.chunkIndex, embedding: searchIndex.embedding })
              .from(searchIndex),
          )
          .pipe(
            Effect.orDie,
            Effect.map((rows) =>
              rows.map((row) => ({ chunkIndex: row.chunkIndex, marker: row.embedding?.[1] })),
            ),
          );
      }),
    );
    expect(indexed.map((row) => row.chunkIndex).toSorted((left, right) => left - right)).toEqual([
      -1,
      ...paragraphs.map((_paragraph, index) => index),
    ]);
    expect(
      indexed.every((row) => row.marker === (row.chunkIndex === -1 ? -1 : row.chunkIndex)),
    ).toBe(true);
    expect(mostInFlight).toBeGreaterThan(1);
    expect(mostInFlight).toBeLessThanOrEqual(config.compileEmbedConcurrency);
  });

  it("extract keeps an unchanged source's ETag and date, so the next ingest reads nothing", async () => {
    const path = "raw/docs/source.md";
    files.set(
      path,
      `---\nsource_id: ${id.source}\nsource_incarnation: ${id.source}\n---\n# Source\n\nBody\n`,
    );
    etags.set(path, "etag-one");
    await insertSource(id.source, path);
    complete = async () => ({
      text: JSON.stringify({
        ...fullCard([
          {
            kind: "concept",
            label: "Idea",
            description: "Description",
            anchors: [{ claim: "Claim", quote: "Body" }],
          },
        ]),
        title: "Extracted title",
        precis: "Extracted precis",
      }),
      finishReason: "stop",
    });
    const extract = Effect.flatMap(CompilePhases, (phases) => phases.extract(id.vault, id.run));
    const registry = () =>
      run(
        Effect.flatMap(testDb, (db) =>
          db
            .vault(id.vault)
            .query((d) =>
              d
                .select({ etag: sourceDocuments.etag, updatedAt: sourceDocuments.updatedAt })
                .from(sourceDocuments)
                .where(eq(sourceDocuments.id, id.source)),
            ),
        ),
      );

    await run(ingest);
    await run(extract);
    const rewritten = files.get(path);
    expect(parseFrontmatter(rewritten ?? "").frontmatter).toMatchObject({
      title: "Extracted title",
    });
    expect(await registry()).toEqual([{ etag: null, updatedAt: expect.any(Date) }]);
    etags.set(path, "etag-two");
    await run(ingest);
    await run(extract);
    expect(files.get(path)).toBe(rewritten);
    const settled = await registry();
    expect(settled).toEqual([{ etag: "etag-two", updatedAt: expect.any(Date) }]);
    await run(
      Effect.flatMap(testDb, (db) =>
        db
          .vault(id.vault)
          .write((d) =>
            Effect.forEach(
              [
                sql`create table anchor_writes (n integer)`,
                sql`create trigger anchor_inserted after insert on anchors begin insert into anchor_writes values (1); end`,
                sql`create trigger anchor_updated after update on anchors begin insert into anchor_writes values (1); end`,
                sql`create trigger anchor_deleted after delete on anchors begin insert into anchor_writes values (1); end`,
              ],
              (statement) => d.run(statement),
            ),
          ),
      ),
    );
    const anchorState = () =>
      run(
        Effect.flatMap(testDb, (db) =>
          Effect.all([
            db.vault(id.vault).query((d) => d.select().from(anchors)),
            db
              .vault(id.vault)
              .query((d) =>
                d.all<{ writes: number }>(sql`select count(*) as writes from anchor_writes`),
              ),
          ]).pipe(Effect.orDie),
        ),
      );
    const before = await anchorState();
    expect(before[0]).toHaveLength(1);

    storageReads.length = 0;
    await run(ingest);
    expect(storageReads).toEqual([]);
    await run(extract);
    expect(await registry()).toEqual(settled);
    expect(await anchorState()).toEqual(before);
    storageReads.length = 0;
    embeddingRequests.length = 0;
    await run(ingest);
    expect(storageReads).toEqual([]);
    expect(embeddingRequests).toEqual([]);
    expect(await registry()).toEqual(settled);
    await run(
      Effect.flatMap(testDb, (db) =>
        db
          .vault(id.vault)
          .write((d) =>
            Effect.forEach(
              [
                sql`drop trigger anchor_inserted`,
                sql`drop trigger anchor_updated`,
                sql`drop trigger anchor_deleted`,
                sql`drop table anchor_writes`,
              ],
              (statement) => d.run(statement),
            ),
          ),
      ),
    );
  });

  it("ingest withholds the ETag for a timed-out embedding batch so the next run re-indexes it", async () => {
    const content = `---\nsource_id: ${id.source}\nsource_incarnation: ${id.source}\ntitle: Source title\n---\n# Heading\n\nBody\n`;
    files.set("raw/docs/source.md", content);
    etags.set("raw/docs/source.md", "etag-one");
    await run(seedDocument("raw/docs/source.md"));
    embed = async () => {
      throw new DOMException("embedding timed out", "TimeoutError");
    };

    await run(ingest);

    const indexed = () =>
      run(
        Effect.flatMap(testDb, (db) =>
          db
            .vault(id.vault)
            .query((d) =>
              d
                .select({ chunkIndex: searchIndex.chunkIndex })
                .from(searchIndex)
                .orderBy(searchIndex.chunkIndex),
            ),
        ),
      );
    const storedEtag = () =>
      run(
        Effect.flatMap(testDb, (db) =>
          db
            .vault(id.vault)
            .query((d) =>
              d
                .select({ etag: sourceDocuments.etag })
                .from(sourceDocuments)
                .where(eq(sourceDocuments.id, id.source)),
            ),
        ),
      );
    expect(await indexed()).toEqual([]);
    expect(await storedEtag()).toEqual([{ etag: null }]);
    expect(logEvents).toContainEqual({
      event: "search_index.embed_timeout",
      fields: expect.objectContaining({
        scope: "raw",
        path: "raw/docs/source.md",
        passages: 2,
        error_type: "TimeoutError",
      }),
    });
    const warnings = await run(runWarnings);
    expect(warnings[0]?.warnings).toEqual([
      expect.objectContaining({ phase: "index", count: 1, items: ["raw/docs/source.md"] }),
    ]);

    embed = defaultEmbed;
    embeddingRequests.length = 0;
    await run(ingest);
    expect(embeddingRequests).toHaveLength(1);
    expect(await indexed()).toEqual([{ chunkIndex: -1 }, { chunkIndex: 0 }]);
    expect(await storedEtag()).toEqual([{ etag: "etag-one" }]);
  });

  it("ingest sets aside only the document whose embedding timed out", async () => {
    files.set(
      "raw/docs/slow.md",
      `---\nsource_id: ${id.source}\nsource_incarnation: ${id.source}\ntitle: Slow essay\n---\n# Slow\n\nSlow body\n`,
    );
    files.set(
      "raw/docs/fast.md",
      `---\nsource_id: ${id.sourceB}\nsource_incarnation: ${id.sourceB}\ntitle: Fast note\n---\n# Fast\n\nFast body\n`,
    );
    await run(
      Effect.flatMap(testDb, (db) =>
        db
          .vault(id.vault)
          .transaction((tx) =>
            Effect.all([
              seedSources(tx, {
                id: id.source,
                filePath: "raw/docs/slow.md",
                fileHash: "file",
                bodyHash: "body",
                sourceType: "document",
              }),
              seedSources(tx, {
                id: id.sourceB,
                filePath: "raw/docs/fast.md",
                fileHash: "file-b",
                bodyHash: "body-b",
                sourceType: "document",
              }),
            ]),
          )
          .pipe(Effect.orDie),
      ),
    );
    embed = async (texts) => {
      if (texts.some((text) => text.includes("Slow")))
        throw new DOMException("embedding timed out", "TimeoutError");
      return defaultEmbed(texts);
    };

    await run(ingest);

    const indexedPaths = await run(
      Effect.flatMap(testDb, (db) =>
        db
          .vault(id.vault)
          .query((d) =>
            d
              .selectDistinct({ path: searchIndex.path })
              .from(searchIndex)
              .orderBy(searchIndex.path),
          ),
      ),
    );
    expect(indexedPaths).toEqual([{ path: "raw/docs/fast.md" }]);
    const warnings = await run(runWarnings);
    expect(warnings[0]?.warnings).toEqual([
      expect.objectContaining({ phase: "index", count: 1, items: ["raw/docs/slow.md"] }),
    ]);
  });

  it("ingest sets aside a document whose embedding keeps timing out, until its passages change", async () => {
    const path = "raw/docs/source.md";
    files.set(
      path,
      `---\nsource_id: ${id.source}\nsource_incarnation: ${id.source}\ntitle: Slow\n---\n# Heading\n\nBody\n`,
    );
    etags.set(path, "etag-one");
    await run(seedDocument(path));
    let attempts = 0;
    embed = async () => {
      attempts += 1;
      throw new DOMException("embedding timed out", "TimeoutError");
    };
    for (const _attempt of [0, 1, 2]) await run(ingest);
    expect(attempts).toBe(3);

    await run(ingest);
    expect(attempts).toBe(3);
    const warnings = await run(runWarnings);
    expect(warnings[0]?.warnings).toContainEqual(
      expect.objectContaining({
        phase: "index",
        message: expect.stringContaining("set aside after 3 failed attempts"),
        items: [path],
      }),
    );

    files.set(
      path,
      `---\nsource_id: ${id.source}\nsource_incarnation: ${id.source}\ntitle: Slow\n---\n# Heading\n\nRevised body\n`,
    );
    etags.set(path, "etag-two");
    embed = defaultEmbed;
    embeddingRequests.length = 0;
    await run(ingest);
    expect(embeddingRequests).toHaveLength(1);
  });

  describe("indexing alongside the rest of the Update", () => {
    const path = "raw/docs/source.md";
    const original = `---\nsource_id: ${id.source}\nsource_incarnation: ${id.source}\ntitle: Before\n---\n# Heading\n\nFirst paragraph.\n\nSecond paragraph.\n`;
    const register = Effect.flatMap(CompilePhases, (phases) => phases.ingest(id.vault, id.run));
    const index = Effect.flatMap(CompilePhases, (phases) => phases.index(id.vault, id.run));
    const extract = Effect.flatMap(CompilePhases, (phases) => phases.extract(id.vault, id.run));
    const searchRows = () =>
      run(
        Effect.flatMap(testDb, (db) =>
          db.vault(id.vault).query((d) =>
            d
              .select({
                path: searchIndex.path,
                chunkIndex: searchIndex.chunkIndex,
                body: searchIndex.body,
                contentHash: searchIndex.contentHash,
              })
              .from(searchIndex)
              .orderBy(searchIndex.path, searchIndex.chunkIndex),
          ),
        ),
      );
    const storedEtag = () =>
      run(
        Effect.flatMap(testDb, (db) =>
          db
            .vault(id.vault)
            .query((d) =>
              d
                .select({ etag: sourceDocuments.etag })
                .from(sourceDocuments)
                .where(eq(sourceDocuments.id, id.source)),
            ),
        ),
      ).then((rows) => rows[0]?.etag);
    const pausedIndexing = () => {
      let release = () => {};
      let reached = () => {};
      const opened = new Promise<void>((resolve) => (release = resolve));
      const embedding = new Promise<void>((resolve) => (reached = resolve));
      let first = true;
      embed = async (texts) => {
        if (first) {
          first = false;
          reached();
          await opened;
        }
        return defaultEmbed(texts);
      };
      const finished = run(index);
      return { embedding, release, finished };
    };
    const setUp = async () => {
      files.set(path, original);
      etags.set(path, "etag-one");
      await insertSource(id.source, path);
      await run(register);
    };

    it("writes body passages while extraction rewrites the header, and records no file version", async () => {
      await setUp();
      complete = async () => ({
        text: JSON.stringify({ ...fullCard([]), title: "After extraction" }),
        finishReason: "stop",
      });
      const indexing = pausedIndexing();
      await indexing.embedding;
      await run(extract);
      expect(parseFrontmatter(files.get(path) ?? "").frontmatter).toMatchObject({
        title: "After extraction",
      });
      indexing.release();
      await indexing.finished;

      const alongside = await searchRows();
      expect(alongside.filter((row) => row.chunkIndex >= 0).map((row) => row.body)).toEqual([
        "Heading\n\nFirst paragraph.",
        "Heading\n\nSecond paragraph.",
      ]);
      expect(await storedEtag()).toBeNull();

      etags.set(path, "etag-two");
      embeddingRequests.length = 0;
      await run(ingest);
      expect(embeddingRequests).toEqual([[expect.stringContaining("After extraction")]]);
      const settled = await searchRows();
      expect(settled.filter((row) => row.chunkIndex >= 0)).toEqual(
        alongside.filter((row) => row.chunkIndex >= 0),
      );
      expect(await storedEtag()).toBe("etag-two");
    });

    it("writes nothing for a source moved while it was being indexed", async () => {
      await setUp();
      const indexing = pausedIndexing();
      await indexing.embedding;
      const moved = "raw/moved/source.md";
      files.set(moved, files.get(path) ?? "");
      files.delete(path);
      etags.set(moved, "etag-moved");
      await run(register);
      indexing.release();
      await indexing.finished;
      expect(await searchRows()).toEqual([]);
    });

    it("writes nothing for a source deleted while it was being indexed", async () => {
      await setUp();
      const indexing = pausedIndexing();
      await indexing.embedding;
      expect(
        await run(
          Effect.flatMap(SourceDocumentsService, (sources) =>
            sources.deleteSource(id.vault, id.source),
          ),
        ),
      ).toBe(true);
      indexing.release();
      await indexing.finished;
      expect(await searchRows()).toEqual([]);
    });

    it("gives a source deleted and re-imported mid-index none of the old copy's passages", async () => {
      await setUp();
      const indexing = pausedIndexing();
      await indexing.embedding;
      const replacement = await run(
        Effect.gen(function* () {
          const sources = yield* SourceDocumentsService;
          yield* sources.deleteSource(id.vault, id.source);
          const admission = yield* sources.admit(id.vault, id.source, path);
          yield* sources.write(id.vault, admission, "# Heading\n\nReplacement body.\n", null);
          return admission;
        }),
      );
      indexing.release();
      await indexing.finished;
      expect(await searchRows()).toEqual([]);

      etags.set(path, "etag-replacement");
      await run(ingest);
      const rows = await searchRows();
      expect(rows.map((row) => row.body)).not.toContain("Heading\n\nFirst paragraph.");
      expect(rows.map((row) => row.body)).toContain("Heading\n\nReplacement body.");
      expect(replacement.incarnationId).not.toBe(id.source);
    });
  });

  it("ingest fails loudly on a non-timeout embedding error", async () => {
    files.set(
      "raw/docs/source.md",
      `---\nsource_id: ${id.source}\nsource_incarnation: ${id.source}\n---\n# Heading\n\nBody\n`,
    );
    await run(seedDocument("raw/docs/source.md"));
    embed = async () => {
      throw new Error("revoked credential");
    };

    await expect(run(ingest)).rejects.toThrow("revoked credential");
  });

  it("reconciles a moved source path from immutable frontmatter identity", async () => {
    const oldPath = "raw/books/original.md";
    const movedPath = `raw/moved/${id.source}-renamed.md`;
    const body = "# Moved source\n\nThe source body remains attached to its identity. ^p0\n";
    const content = `---\nsource_id: ${id.source}\nsource_incarnation: ${id.source}\nsource_type: book\n---\n${body}`;
    files.set(movedPath, content);
    etags.set(movedPath, "etag-moved");

    const state = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* seedDocument(oldPath, {
          fileHash: "old-file-hash",
          bodyHash: "old-body-hash",
          clientHash: "a".repeat(64),
          etag: "etag-original",
          sourceType: "book",
          title: "Original title",
          precis: "Keep this derived precis",
          tags: ["keep-this-tag"],
          derivedExtras: { retained: "yes" },
        });
        yield* db.vault(id.vault).write((d) =>
          d.insert(ideas).values({
            ideaId: id.ideaA,
            documentId: id.source,
            kind: "concept",
            label: "Stable idea",
            description: "Must retain the source ID relationship",
          }),
        );
        yield* db.vault(id.vault).write((d) =>
          d.insert(searchIndex).values({
            path: oldPath,
            chunkIndex: 0,
            heading: "Original",
            body: "Old indexed body",
            contentHash: "old-chunk-hash",
          }),
        );

        yield* ingest;
        return {
          sources: yield* db.vault(id.vault).query((d) => d.select().from(sourceDocuments)),
          ideas: yield* db.vault(id.vault).query((d) => d.select().from(ideas)),
          search: yield* db.vault(id.vault).query((d) => d.select().from(searchIndex)),
        };
      }),
    );

    expect(state.sources).toHaveLength(1);
    expect(state.sources[0]).toMatchObject({
      id: id.source,
      filePath: movedPath,
      fileHash: fileContentHash(content),
      bodyHash: bodyContentHash(body),
      clientHash: "a".repeat(64),
      etag: "etag-moved",
      sourceType: "book",
      title: "Moved source",
      precis: "Keep this derived precis",
      tags: ["keep-this-tag"],
      derivedExtras: { retained: "yes" },
    });
    expect(state.ideas).toHaveLength(1);
    expect(state.ideas[0]?.documentId).toBe(id.source);
    expect(state.search.length).toBeGreaterThan(0);
    expect(new Set(state.search.map((row) => row.path))).toEqual(new Set([movedPath]));
  });

  it("sets aside a second storage path claiming a registered source's identity", async () => {
    const originalPath = "raw/docs/original.md";
    const duplicatePath = "raw/docs/copied.md";
    const content = `---\nsource_id: ${id.source}\nsource_incarnation: ${id.source}\nsource_type: document\n---\n# Duplicate identity\n`;
    files.set(originalPath, content);
    files.set(duplicatePath, content);
    await run(
      seedDocument(originalPath, {
        fileHash: fileContentHash(content),
        bodyHash: bodyContentHash("# Duplicate identity\n"),
      }),
    );

    await run(ingest);
    const state = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          sources: yield* db.vault(id.vault).query((d) => d.select().from(sourceDocuments)),
          runs: yield* runWarnings,
        };
      }),
    );
    expect(state.sources).toHaveLength(1);
    expect(state.sources[0]?.filePath).toBe(originalPath);
    expect(state.runs[0]?.warnings).toContainEqual({
      phase: "ingest",
      message: "source files could not be registered and were left out",
      count: 1,
      items: [`${duplicatePath}: it has the same source id as ${originalPath}`],
    });
  });

  it("derive relates articles by the source documents they share and drops removed source memberships", async () => {
    await seedSourceAndIdeas();
    await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.vault(id.vault).write((d) =>
          d.insert(topics).values(
            validated.map((topic) => ({
              topicId: topic.topicId,
              slug: topic.slug,
              title: topic.title,
              description: topic.description,
            })),
          ),
        );
        const phases = yield* CompilePhases;
        yield* phases.derive(id.vault, id.run, validated);
      }),
    );
    const rows = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          membership: yield* db.vault(id.vault).query((d) => d.select().from(topicMembership)),
          links: yield* db.vault(id.vault).query((d) => d.select().from(topicLinks)),
          related: yield* db.vault(id.vault).query((d) => d.select().from(topicRelated)),
        };
      }),
    );
    expect(rows.membership).toHaveLength(4);
    expect(rows.links).toEqual([]);
    expect(rows.related).toEqual([
      { topicId: id.topicA, relatedTopicId: id.topicB, sharedDocuments: 1, jaccard: 1 },
      { topicId: id.topicB, relatedTopicId: id.topicA, sharedDocuments: 1, jaccard: 1 },
    ]);
    const afterDeletion = await run(
      Effect.gen(function* () {
        const sources = yield* SourceDocumentsService;
        const phases = yield* CompilePhases;
        const db = yield* testDb;
        yield* sources.deleteSource(id.vault, id.source);
        yield* phases.derive(id.vault, id.run, validated);
        return yield* db.vault(id.vault).query((tx) => tx.select().from(topicMembership));
      }),
    );
    expect(afterDeletion).toEqual([]);
  });

  it("archives rendered and unrendered topics with terminal supersession pointers", async () => {
    await seedSourceAndIdeas();
    files.set("wiki/alpha.md", "---\ntopic_id: old\ntitle: Alpha\n---\n# Alpha\n");
    await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.vault(id.vault).write((d) =>
          d.insert(topics).values([
            {
              topicId: id.topicA,
              slug: "alpha",
              title: "Alpha",
              description: "A",
              articleStatus: "rendered",
            },
            {
              topicId: id.topicB,
              slug: "beta",
              title: "Beta",
              description: "B",
            },
            {
              topicId: id.topicC,
              slug: "no-file",
              title: "No File",
              description: "C",
            },
          ]),
        );
        yield* db.vault(id.vault).write((d) =>
          d.insert(wikiArticles).values({
            id: id.articleA,
            topicId: id.topicA,
            filePath: "wiki/alpha.md",
            fileHash: "file",
            bodyHash: "body",
            title: "Alpha",
            precis: "A",
          }),
        );
        yield* db
          .vault(id.vault)
          .write((d) => d.insert(topicMembership).values({ topicId: id.topicA, ideaId: id.ideaA }));
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(topicLinks).values({ sourceTopicId: id.topicB, targetTopicId: id.topicA }),
          );
        const publisher = yield* makeArticlePublisher;
        yield* publisher.archiveTransitions(id.vault, id.run, [
          { topicId: id.topicA, slug: "alpha", supersededBy: id.topicB },
          { topicId: id.topicC, slug: "no-file", supersededBy: null },
        ]);
        expect(yield* db.vault(id.vault).query((d) => d.select().from(topicMembership))).toEqual([
          { topicId: id.topicA, ideaId: id.ideaA },
        ]);
        expect(yield* db.vault(id.vault).query((d) => d.select().from(topicLinks))).toEqual([
          { sourceTopicId: id.topicB, targetTopicId: id.topicA },
        ]);
      }),
    );
    expect(files.has("wiki/alpha.md")).toBe(false);
    expect(files.get(`archive/${id.topicA}/alpha.md`)).toContain(`superseded_by: ${id.topicB}`);
    const archived = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.vault(id.vault).query((d) =>
          d
            .select({
              id: topics.topicId,
              status: topics.articleStatus,
              successor: topics.supersededBy,
            })
            .from(topics)
            .where(eq(topics.articleStatus, "archived")),
        );
      }),
    );
    expect(archived).toEqual(
      expect.arrayContaining([
        { id: id.topicA, status: "archived", successor: id.topicB },
        { id: id.topicC, status: "archived", successor: null },
      ]),
    );
  });
});
