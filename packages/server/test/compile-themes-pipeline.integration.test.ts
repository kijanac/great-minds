import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  anchors,
  backlinks,
  ideas,
  pipelineRuns,
  topicLinks,
  topicMembership,
  topics,
  users,
  vaultMemberships,
  vaults,
  wikiArticles,
  type AccountDatabase,
  type VaultFiles,
} from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { Uuid } from "@great-minds/domain";
import { eq } from "drizzle-orm";
import { Effect, Layer, Option, Redacted, Schema, Stream } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ClockLive } from "../src/clock.ts";
import { CompilePhases, CompilePhasesLive } from "../src/compile-phases.ts";
import { AppConfig, type AppConfigShape } from "../src/config.ts";
import { DatabaseConnectionLive } from "../src/db.ts";
import { EmbeddingsService } from "../src/embeddings.ts";
import { LanguageModel, type CompleteInput, type ModelCompletion } from "../src/llm.ts";
import { StructuredLogger } from "../src/logging.ts";
import { PipelineRunsService, PipelineRunsServiceLive } from "../src/pipeline-runs.ts";
import { RandomBytesLive } from "../src/random.ts";
import { SourceDocumentsServiceLive } from "../src/source-documents.ts";
import { ContentStorage } from "../src/storage.ts";
import { seedSources, versionedSourceStorage } from "./fixtures/source-documents.ts";
import {
  replyHistoryTestDatabaseUrl,
  runHistoryDatabase,
} from "./fixtures/reply-history-database.ts";

const uuid = Schema.decodeUnknownSync(Uuid);
const hex = (n: number) => n.toString(16).padStart(4, "0");
const id = {
  user: uuid("a0000000-0000-4000-8000-000000000001"),
  vault: uuid("a0000000-0000-4000-8000-000000000002"),
  membership: uuid("a0000000-0000-4000-8000-000000000003"),
  run: uuid("a0000000-0000-4000-8000-000000000004"),
  rerun: uuid("a0000000-0000-4000-8000-000000000005"),
  oldTopic: uuid("a0000000-0000-4000-8000-000000000006"),
  oldArticle: uuid("a0000000-0000-4000-8000-000000000007"),
};
const document = (n: number) => uuid(`a0000000-0000-4000-8000-0000000${"1"}${hex(n)}`);
const idea = (n: number) => uuid(`a0000000-0000-4000-8000-0000000${"2"}${hex(n)}`);
const subjects = [
  { name: "Alpha", documents: [1, 2, 3, 4, 5] },
  { name: "Beta", documents: [6, 7, 8, 9, 10] },
];

const dataDir = await mkdtemp(join(tmpdir(), "gm-themes-pipeline-"));
const config: AppConfigShape = {
  databaseUrl: Redacted.make(replyHistoryTestDatabaseUrl),
  jwtSecret: Redacted.make("themes-pipeline-secret"),
  authCodeExpiryMinutes: 10,
  signInMethods: new Set(["passkey", "email"] as const),
  oidc: Option.none(),
  webauthnRpId: "localhost",
  webauthnOrigins: ["http://localhost:5173"],
  webauthnRpName: "Great Minds",
  resendApiKey: Option.none(),
  resendFromEmail: Option.none(),
  dataDir,
  storageBackend: "local",
  s3Endpoint: Option.none(),
  s3Region: Option.none(),
  s3AccessKeyId: Option.none(),
  s3SecretAccessKey: Option.none(),
  s3Bucket: Option.none(),
  openRouterApiKey: Option.none(),
  openRouterApiUrl: "https://example.invalid",
  providers: new Map(),
  modelPrices: new Map(),
  parallelApiKey: Option.none(),
  parallelSearchUrl: "https://example.invalid",
  queryModel: "test",
  queryFallbackModels: ["test"],
  extractModel: "deepseek/deepseek-v3.2",
  mapModel: "deepseek/deepseek-v3.2",
  reduceModel: "anthropic/claude-sonnet-5.5",
  renderModel: "z-ai/glm-5.3",
  queryTemperature: Option.some(0.3),
  extractTemperature: Option.some(0.2),
  mapTemperature: Option.some(0),
  reduceTemperature: Option.none(),
  renderTemperature: Option.some(0.3),
  renderReasoningEffort: Option.some("high"),
  queryReasoningEffort: Option.none(),
  extractReasoningEffort: Option.none(),
  mapReasoningEffort: Option.none(),
  reduceReasoningEffort: Option.none(),
  compileEnrichConcurrency: 2,
  compileWriteConcurrency: 2,
  compileDeriveRelatedLimit: 20,
  compileEmbedConcurrency: 1,
  pipelineConcurrency: 1,
  embeddingModel: "qwen/qwen3-embedding-8b",
  embeddingProviders: [],
  embeddingRequestChars: 40_000,
  embeddingTimeoutSeconds: 300,
  corsOrigins: [],
  publicWebUrl: new URL("http://localhost:5173"),
  webDir: Option.none(),
  typstBinary: "typst",
  clientIpHeader: Option.none(),
  allowPrivateUrlFetch: false,
  serverHost: "127.0.0.1",
  serverPort: 0,
};

const files = new Map<string, string>();
const sourceStorage = versionedSourceStorage(files);
const StorageLive = Layer.succeed(ContentStorage, {
  ...sourceStorage,
  listMarkdown: (_owner, scope) =>
    Effect.succeed(
      [...files.keys()]
        .filter((path) => path.startsWith(`${scope}/`) && path.endsWith(".md"))
        .filter((path) => scope === "raw" || !path.slice("wiki/".length).includes("/"))
        .sort()
        .map((path) => ({ path, etag: null })),
    ),
  writeText: (_owner, path, content) => Effect.sync(() => void files.set(path, content)),
  deletePath: (_owner, path) => Effect.sync(() => void files.delete(path)),
  clear: () => Effect.void,
});

const calls: CompleteInput[] = [];
const contentOf = (input: CompleteInput) => String(input.messages[0]?.content);
const reply = (input: CompleteInput): string => {
  const content = contentOf(input);
  if (content.startsWith("You are proposing thematic topics")) {
    const name = /## Doc: (\w+)/.exec(content)?.[1] ?? "";
    return JSON.stringify({
      topics: [
        {
          slug: name.toLowerCase(),
          title: name,
          description: `About ${name}.`,
          inclusion_test: `It is about ${name}.`,
          subsumed_idea_ids: [...content.matchAll(/^- (idea_\d+) /gm)].map((match) => match[1]),
        },
      ],
      set_aside: [],
    });
  }
  if (content.startsWith("You are comparing two topics"))
    return JSON.stringify({ relation: "same", reason: "Same subject." });
  if (content.startsWith("You are comparing two themes"))
    return JSON.stringify({ relation: "related", reason: "Different subjects." });
  if (content.startsWith("You are organizing a wiki"))
    return JSON.stringify({ verdict: "yes", reason: "Fits." });
  if (content.startsWith("You are writing a wiki article")) {
    const title = /^Title: (.*)$/m.exec(content)?.[1] ?? "";
    const body =
      title === "Alpha"
        ? "# Alpha\n\nAlpha grew beside the Beta movement [^1]."
        : `# ${title}\n\n${title} stood alone [^1].`;
    return JSON.stringify({ body, tags: [title] });
  }
  if (content.startsWith("Below is an article"))
    return JSON.stringify({
      mentions: content.includes("the Beta movement")
        ? [{ phrase: "the Beta movement", about: "the Beta subject" }]
        : [],
    });
  if (content.startsWith("A wiki article mentions")) return JSON.stringify({ choice: 1 });
  if (content.startsWith("A wiki built from a library of documents retired"))
    return JSON.stringify({ choice: 1 });
  if (content.startsWith("A wiki article links")) return JSON.stringify({ verdict: "yes" });
  throw new Error(`unexpected compile call: ${content.slice(0, 80)}`);
};
const LanguageModelLive = Layer.succeed(LanguageModel, {
  streamChat: () => Stream.empty,
  complete: (input) =>
    Effect.sync((): ModelCompletion => {
      calls.push(input);
      return {
        text: reply(input),
        finishReason: "stop",
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, cost: 0.001 },
      };
    }),
});
const axis = (text: string) => (/beta/i.test(text) ? 1 : /alpha/i.test(text) ? 0 : 2);
const embedded: string[] = [];
const EmbeddingsLive = Layer.succeed(EmbeddingsService, {
  embed: (texts) =>
    Effect.sync(() => {
      embedded.push(...texts);
    }).pipe(
      Effect.as(
        texts.map((text) =>
          Array.from({ length: 1024 }, (_unused, index) => (index === axis(text) ? 1 : 0)),
        ),
      ),
    ),
});
const LoggerLive = Layer.succeed(StructuredLogger, {
  info: () => Effect.void,
  warn: () => Effect.void,
  error: () => Effect.void,
});
const BaseLive = Layer.mergeAll(
  DatabaseConnectionLive.pipe(Layer.provideMerge(Layer.succeed(AppConfig, config))),
  ClockLive,
  RandomBytesLive,
);
const PipelineLive = PipelineRunsServiceLive.pipe(Layer.provideMerge(BaseLive));
const TestLive = CompilePhasesLive.pipe(
  Layer.provideMerge(LanguageModelLive),
  Layer.provideMerge(EmbeddingsLive),
  Layer.provideMerge(
    SourceDocumentsServiceLive.pipe(Layer.provideMerge(StorageLive), Layer.provideMerge(BaseLive)),
  ),
  Layer.provideMerge(PipelineLive),
  Layer.provideMerge(StorageLive),
  Layer.provideMerge(LoggerLive),
  Layer.provideMerge(BaseLive),
);
const run = <A>(
  effect: Effect.Effect<
    A,
    unknown,
    AccountDatabase | VaultFiles | CompilePhases | PipelineRunsService
  >,
) => Effect.runPromise(effect.pipe(Effect.provide(TestLive)));

const compile = (runId: Uuid) =>
  run(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.vault(id.vault).write((d) =>
        d.insert(pipelineRuns).values({
          id: runId,
          vaultId: id.vault,
          trigger: "manual",
          status: "running",
          currentPhase: "",
          phaseStatus: "",
        }),
      );
      const phases = yield* CompilePhases;
      const validated = yield* phases.abstract(id.vault, runId);
      yield* phases.derive(id.vault, runId, validated);
      yield* phases.render(id.vault, runId, validated);
      yield* phases.publish(id.vault, runId);
      return validated;
    }),
  );

const outcomeOf = (runId: Uuid) =>
  run(
    Effect.flatMap(testDb, (db) =>
      db
        .vault(id.vault)
        .query((d) =>
          d
            .select({ outcome: pipelineRuns.outcome })
            .from(pipelineRuns)
            .where(eq(pipelineRuns.id, runId)),
        ),
    ),
  ).then((found) => found[0]?.outcome ?? null);

const rows = () =>
  run(
    Effect.gen(function* () {
      const db = yield* testDb;
      return {
        topics: yield* db.vault(id.vault).query((d) =>
          d
            .select({
              id: topics.topicId,
              slug: topics.slug,
              status: topics.articleStatus,
              supersededBy: topics.supersededBy,
            })
            .from(topics),
        ),
        links: yield* db.vault(id.vault).query((d) => d.select().from(topicLinks)),
        backlinks: yield* db.vault(id.vault).query((d) => d.select().from(backlinks)),
        memberships: yield* db.vault(id.vault).query((d) => d.select().from(topicMembership)),
        articles: yield* db.vault(id.vault).query((d) =>
          d
            .select({
              topicId: wikiArticles.topicId,
              path: wikiArticles.filePath,
              precis: wikiArticles.precis,
              updatedAt: wikiArticles.updatedAt,
            })
            .from(wikiArticles),
        ),
      };
    }),
  );

describe("the themes Update pipeline", () => {
  beforeAll(() => runHistoryDatabase(Effect.void));
  afterAll(() => rm(dataDir, { recursive: true, force: true }));

  beforeEach(async () => {
    calls.length = 0;
    embedded.length = 0;
    files.clear();
    files.set("wiki/old-topic.md", "---\ntopic_id: old\n---\n# Old topic\n");
    files.set("config.yaml", 'thematic_hint: "Food bank operations, plans and people"\n');
    await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.reset;
        yield* db.account.write((d) =>
          d.insert(users).values({ id: id.user, email: "themes@example.com" }),
        );
        yield* db.vault(id.vault).transaction((tx) =>
          Effect.gen(function* () {
            yield* tx.insert(vaults).values({ id: id.vault, name: "Themes", ownerId: id.user });
            yield* tx
              .insert(vaultMemberships)
              .values({ id: id.membership, vaultId: id.vault, userId: id.user, role: "EDITOR" });
            for (const subject of subjects)
              for (const n of subject.documents) {
                yield* seedSources(tx, {
                  id: document(n),
                  vaultId: id.vault,
                  filePath: `raw/${subject.name.toLowerCase()}-${n}.md`,
                  fileHash: `file-${n}`,
                  bodyHash: `body-${n}`,
                  sourceType: "document",
                  title: `${subject.name} source ${n}`,
                  publishedDate: "1910",
                });
                yield* tx.insert(ideas).values({
                  ideaId: idea(n),
                  vaultId: id.vault,
                  documentId: document(n),
                  kind: "concept",
                  label: `${subject.name} idea ${n}`,
                  description: `Part of ${subject.name}`,
                });
                yield* tx.insert(anchors).values({
                  ideaId: idea(n),
                  position: 0,
                  claim: `${subject.name} claim ${n}`,
                  quote: `${subject.name} quote ${n}`,
                  chunkIndex: n,
                });
              }
            yield* tx.insert(topics).values({
              topicId: id.oldTopic,
              vaultId: id.vault,
              slug: "old-topic",
              title: "Old topic",
              description: "From the previous pipeline.",
              articleStatus: "rendered",
            });
            yield* tx.insert(wikiArticles).values({
              id: id.oldArticle,
              vaultId: id.vault,
              topicId: id.oldTopic,
              filePath: "wiki/old-topic.md",
              fileHash: "old",
              bodyHash: "old",
              title: "Old topic",
              precis: "From the previous pipeline.",
            });
            yield* tx.insert(topicMembership).values(
              (subjects[0]?.documents ?? []).map((n) => ({
                topicId: id.oldTopic,
                ideaId: idea(n),
              })),
            );
          }),
        );
      }),
    );
  });

  it("builds, writes and links the articles, and archives the old library's articles", async () => {
    const validated = await compile(id.run);
    expect(validated.map((topic) => topic.slug).toSorted()).toEqual(["alpha", "beta"]);
    const alpha = validated.find((topic) => topic.slug === "alpha");
    const beta = validated.find((topic) => topic.slug === "beta");
    expect(alpha?.subsumedIdeaIds).toHaveLength(5);
    const alphaFile = files.get("wiki/alpha.md") ?? "";
    expect(alphaFile).toContain("Alpha grew beside [the Beta movement](wiki/beta.md)[^1].");
    expect(alphaFile).toMatch(
      /\[\^1\]: \[Alpha source \d+ \(1910\)\]\(raw\/alpha-\d+\.md#\^p\d+\) — "Alpha quote \d+"/,
    );
    expect(files.has("wiki/old-topic.md")).toBe(false);
    expect(files.has(`archive/${id.oldTopic}/old-topic.md`)).toBe(true);
    const state = await rows();
    expect(state.topics.find((topic) => topic.id === id.oldTopic)).toMatchObject({
      status: "archived",
      supersededBy: validated.find((topic) => topic.slug === subjects[0]?.name.toLowerCase())
        ?.topicId,
    });
    expect(state.topics.filter((topic) => topic.status === "rendered")).toHaveLength(2);
    expect(state.links).toEqual([{ sourceTopicId: alpha?.topicId, targetTopicId: beta?.topicId }]);
    expect(state.backlinks).toHaveLength(1);
    expect(
      state.memberships.filter((membership) => membership.topicId !== id.oldTopic),
    ).toHaveLength(10);
    expect(
      state.memberships.filter((membership) => membership.topicId === id.oldTopic),
    ).toHaveLength(5);
    expect(state.articles.find((article) => article.path === "wiki/alpha.md")?.precis).toBe(
      "Alpha grew beside the Beta movement.",
    );
    const [stored] = await run(
      Effect.flatMap(testDb, (db) =>
        db
          .vault(id.vault)
          .query((d) =>
            d
              .select({ stages: pipelineRuns.stages, warnings: pipelineRuns.warnings })
              .from(pipelineRuns)
              .where(eq(pipelineRuns.id, id.run)),
          ),
      ),
    );
    expect(stored?.stages.map((stage) => stage.phase)).toEqual([
      "abstract",
      "derive",
      "render",
      "publish",
    ]);
    const stepsOf = (phase: string) =>
      Object.fromEntries(
        (stored?.stages.find((stage) => stage.phase === phase)?.steps ?? []).map((step) => [
          step.key,
          [step.status, step.done, step.total],
        ]),
      );
    expect(stepsOf("abstract")).toEqual({
      propose_topics: ["completed", 10, 10],
      group_topics: ["completed", 10, 10],
      build_articles: ["completed", 2, 2],
    });
    expect(stepsOf("render")).toMatchObject({
      write_articles: ["completed", 2, 2],
      link_articles: ["completed", expect.any(Number), expect.any(Number)],
    });
    expect(stored?.warnings).toEqual([]);
    const outcome = await outcomeOf(id.run);
    expect(outcome?.added.map((article) => article.file_path).toSorted()).toEqual([
      "wiki/alpha.md",
      "wiki/beta.md",
    ]);
    expect(outcome?.changed).toEqual([]);
    expect(outcome?.removed.map((article) => article.title)).toEqual(["Old topic"]);
    expect(outcome?.unchanged).toBe(0);
    const checks = calls.filter((call) => contentOf(call).startsWith("A wiki article links"));
    expect(checks.map((call) => [call.model, call.temperature])).toEqual([
      ["anthropic/claude-sonnet-5.5", undefined],
    ]);
    const focused = calls.filter((call) =>
      contentOf(call).includes("Its editorial focus: Food bank operations, plans and people."),
    );
    expect(focused.length).toBeGreaterThan(0);
    expect(calls.some((call) => contentOf(call).includes("{vault_focus}"))).toBe(false);
    const writes = calls.filter((call) => contentOf(call).startsWith("You are writing"));
    expect(
      writes.every((call) => call.reasoningEffort === "high" && call.temperature === 0.3),
    ).toBe(true);
  });

  it("a run that fails after writing still records the articles it changed", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.vault(id.vault).write((d) =>
          d.insert(pipelineRuns).values({
            id: id.run,
            vaultId: id.vault,
            trigger: "manual",
            status: "running",
            currentPhase: "",
            phaseStatus: "",
          }),
        );
        const phases = yield* CompilePhases;
        const validated = yield* phases.abstract(id.vault, id.run);
        yield* phases.derive(id.vault, id.run, validated);
        yield* phases.render(id.vault, id.run, validated);
        yield* (yield* PipelineRunsService).failPreservingProgress(
          id.vault,
          id.run,
          "search failed",
        );
      }),
    );
    const outcome = await outcomeOf(id.run);
    expect(outcome?.added.map((article) => article.file_path).toSorted()).toEqual([
      "wiki/alpha.md",
      "wiki/beta.md",
    ]);
    expect(outcome?.removed.map((article) => article.title)).toEqual(["Old topic"]);
  });

  it("asks nothing again and keeps the same articles when nothing changed", async () => {
    const first = await compile(id.run);
    const before = new Map(files);
    const written = (await rows()).articles;
    calls.length = 0;
    embedded.length = 0;
    const again = await compile(id.rerun);
    expect(calls).toHaveLength(0);
    expect(embedded).toEqual([]);
    const after = await rows();
    expect(after.backlinks).toHaveLength(1);
    expect(after.articles).toEqual(written);
    expect(again).toEqual(first);
    expect(files.get("wiki/alpha.md")).toBe(before.get("wiki/alpha.md"));
    expect(files.get("wiki/beta.md")).toBe(before.get("wiki/beta.md"));
    expect(await outcomeOf(id.rerun)).toEqual({
      sources: 0,
      added: [],
      changed: [],
      removed: [],
      unchanged: 2,
    });
  });
});
