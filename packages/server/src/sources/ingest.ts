import { posix } from "node:path";

import { VaultFiles } from "@great-minds/database";
import {
  BadRequest,
  Conflict,
  Forbidden,
  type IngestedDocument,
  newUuid,
  NotFound,
  type RawSource,
  type ReferencePromote,
  type SessionExchange,
  type SessionId,
  type SessionOrigin,
  type UserSuggestion,
  type UserSuggestionResult,
  Uuid,
} from "@great-minds/domain";
import { Context, Effect, Layer } from "effect";
import { queueCompile } from "../runs/compile-intent-state.ts";
import { AppConfig } from "../platform/config.ts";
import { markdownWithTitle } from "../platform/conversion.ts";
import { buildDocument, sessionExchangeDocumentInput } from "../platform/markdown.ts";
import { linkRunToIntent, PipelineRunsService, type RunNotActive } from "../runs/pipeline-runs.ts";
import { ProposalsService } from "./proposals.ts";
import {
  type CanonicalSourceUrl,
  identifySourceMarkdown,
  slugify,
  sourceIdForKey,
} from "./source-identity.ts";
import { type SourceAdmission, SourceDocumentsService } from "./source-documents.ts";
import { fetchUrlMarkdown } from "./url-fetch.ts";
import { UserDocumentsService } from "./user-documents.ts";
import { VaultAccessService } from "../vaults/vault-access.ts";
import { ClockService } from "../platform/clock.ts";

type IngestServiceShape = {
  readonly ingestRaw: (
    userId: Uuid,
    vaultId: Uuid,
    input: RawSource,
  ) => Effect.Effect<IngestedDocument, Forbidden | Conflict>;
  readonly promoteReference: (
    userId: Uuid,
    vaultId: Uuid,
    input: ReferencePromote,
  ) => Effect.Effect<
    { readonly document: IngestedDocument; readonly created: boolean },
    BadRequest | Forbidden | NotFound | Conflict
  >;
  readonly ingestUserSuggestion: (
    userId: Uuid,
    vaultId: Uuid,
    input: UserSuggestion,
  ) => Effect.Effect<UserSuggestionResult, BadRequest | Forbidden | Conflict>;
  readonly ingestUrl: (
    vaultId: Uuid,
    source: SourceAdmission,
    canonicalUrl: CanonicalSourceUrl,
    origin: string | undefined,
    pipelineRunId: Uuid,
  ) => Effect.Effect<IngestedDocument, BadRequest | Conflict | RunNotActive>;
  readonly ingestSessionExchange: (
    vaultId: Uuid,
    source: SourceAdmission,
    sessionId: SessionId,
    exchange: SessionExchange,
    sessionOrigin: SessionOrigin | null,
  ) => Effect.Effect<IngestedDocument, Conflict>;
};

export class IngestService extends Context.Service<IngestService, IngestServiceShape>()(
  "@great-minds/server/IngestService",
) {}

const utcTimestamp = (date: Date) =>
  date
    .toISOString()
    .replaceAll("-", "")
    .replaceAll(":", "")
    .replace(/\.\d{3}Z$/, "Z");

const userSuggestionDest = (now: Date, anchoredTo: string, sourceId: Uuid) => {
  const anchorSlug = anchoredTo.length > 0 ? slugify(anchoredTo) || "general" : "general";
  return `raw/user/${utcTimestamp(now)}-${anchorSlug}-${sourceId}.md`;
};

const userSuggestionContent = ({ body, anchored_section: passage }: UserSuggestion) =>
  passage.trim().length === 0
    ? body
    : `On this passage of the wiki:\n\n${passage
        .trim()
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")}\n\n${body}`;

const sourcePathWithId = (filePath: string, sourceId: Uuid) => {
  const parsed = posix.parse(filePath);
  return posix.join(parsed.dir, `${parsed.name}-${sourceId}.md`);
};

export const IngestServiceLive = Layer.effect(
  IngestService,
  Effect.gen(function* () {
    const vaultFiles = yield* VaultFiles;
    const config = yield* AppConfig;
    const access = yield* VaultAccessService;
    const sourceDocumentsWrite = yield* SourceDocumentsService;
    const userDocumentsRead = yield* UserDocumentsService;
    const proposals = yield* ProposalsService;
    const pipeline = yield* PipelineRunsService;
    const clock = yield* ClockService;

    const ensureCompileIntent = (vaultId: Uuid, pipelineRunId?: Uuid | null) =>
      vaultFiles.vault(vaultId).transaction((tx) =>
        Effect.gen(function* () {
          const runId = pipelineRunId ?? undefined;
          const intent = yield* queueCompile(tx, runId);
          if (runId !== undefined) yield* linkRunToIntent(tx, runId, intent.id);
        }),
      );

    const publishSource = (
      vaultId: Uuid,
      source: SourceAdmission,
      rendered: string,
      options: {
        readonly canonicalUrl?: CanonicalSourceUrl | null;
        readonly pipelineRunId?: Uuid | null;
      } = {},
    ) =>
      Effect.gen(function* () {
        const content = identifySourceMarkdown(rendered, source.id, options.canonicalUrl ?? null);
        const id = yield* sourceDocumentsWrite.write(vaultId, source, content, null);
        yield* ensureCompileIntent(vaultId, options.pipelineRunId);
        return { id, file_path: source.filePath } satisfies IngestedDocument;
      });

    const ingestUrl = (
      vaultId: Uuid,
      source: SourceAdmission,
      canonicalUrl: CanonicalSourceUrl,
      origin: string | undefined,
      pipelineRunId: Uuid,
    ) =>
      Effect.gen(function* () {
        const fetched = yield* fetchUrlMarkdown(canonicalUrl, config.allowPrivateUrlFetch);
        yield* pipeline.requireActive(vaultId, pipelineRunId);
        const parsed = new URL(canonicalUrl);
        return yield* publishSource(
          vaultId,
          source,
          buildDocument(markdownWithTitle(fetched.title, fetched.markdown), {
            sourceType: "document",
            url: canonicalUrl,
            origin: origin ?? parsed.host,
          }),
          { canonicalUrl, pipelineRunId },
        );
      });

    return {
      ingestRaw: (userId, vaultId, input) =>
        Effect.gen(function* () {
          yield* access.requireOwner(userId, vaultId);
          const sourceId = newUuid();
          const source = yield* sourceDocumentsWrite.admit(
            vaultId,
            sourceId,
            sourcePathWithId(input.dest, sourceId),
          );
          return yield* publishSource(
            vaultId,
            source,
            buildDocument(input.content, {
              sourceType: "document",
              origin: input.origin,
            }),
          );
        }),
      promoteReference: (userId, vaultId, input) =>
        Effect.gen(function* () {
          yield* access.requireOwner(userId, vaultId);
          const reference = yield* userDocumentsRead.locate(userId, input.path);
          const sourceId = sourceIdForKey(vaultId, `reference:${reference.id}`);
          const existing = yield* sourceDocumentsWrite.getById(vaultId, sourceId);
          if (existing !== undefined) {
            return {
              document: { id: sourceId, file_path: existing.filePath },
              created: false,
            };
          }
          const parsed = posix.parse(posix.basename(reference.filePath));
          const dest = `raw/docs/${parsed.name}-${sourceId}${parsed.ext}`;
          const source = yield* sourceDocumentsWrite.admit(vaultId, sourceId, dest);
          const content = yield* userDocumentsRead.loadText(reference);
          const document = yield* publishSource(vaultId, source, content);
          return { document, created: true };
        }),
      ingestUserSuggestion: (userId, vaultId, input) =>
        Effect.gen(function* () {
          const scope = yield* access.requireEditor(userId, vaultId);
          if (input.body.trim().length === 0) {
            return yield* new BadRequest({ detail: "body is empty" });
          }
          const now = yield* clock.now;
          const sourceId = newUuid();
          const dest = userSuggestionDest(now, input.anchored_to, sourceId);
          const content = userSuggestionContent(input);
          const frontmatter = {
            sourceType: "user",
            origin: "user-suggestion",
            anchoredTo: input.anchored_to,
            anchoredSection: input.anchored_section,
          };
          if (scope.role === "owner") {
            const source = yield* sourceDocumentsWrite.admit(vaultId, sourceId, dest);
            const document = yield* publishSource(
              vaultId,
              source,
              buildDocument(content, frontmatter),
            );
            return { ...document, mode: "ingested" } satisfies UserSuggestionResult;
          }
          const source = yield* sourceDocumentsWrite.admit(vaultId, sourceId, dest);
          const rendered = identifySourceMarkdown(buildDocument(content, frontmatter), sourceId);
          yield* proposals.createRendered(vaultId, source, userId, {
            contentType: "user_suggestion",
            title: null,
            author: null,
            rendered,
          });
          return {
            id: sourceId,
            file_path: dest,
            mode: "proposed",
          } satisfies UserSuggestionResult;
        }),
      ingestUrl,
      ingestSessionExchange: (vaultId, source, sessionId, exchange, sessionOrigin) =>
        publishSource(
          vaultId,
          source,
          buildDocument(
            exchange.answer,
            sessionExchangeDocumentInput(sessionId, exchange, sessionOrigin),
          ),
        ),
    } satisfies IngestServiceShape;
  }),
);
