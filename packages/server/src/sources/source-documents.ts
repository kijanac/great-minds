import { posix } from "node:path";

import {
  VaultFiles,
  type DatabaseInfraError,
  type TransactionClient,
  sourceDocuments,
  sourceIncarnations,
} from "@great-minds/database";
import { Conflict, type FileFingerprint, SessionId, type Uuid } from "@great-minds/domain";
import { and, asc, eq, inArray, isNotNull, isNull, notExists, type SQL, sql } from "drizzle-orm";
import { Context, Data, Effect, Layer, Option, Schema } from "effect";

import { deferOnFailure, reconcileVaults, reconcilerLoop } from "../platform/durable-operation.ts";
import { bodyContentHash, fileContentHash } from "../platform/crypto.ts";
import { parseFrontmatter, serializeFrontmatter } from "../platform/markdown.ts";
import { StructuredLogger } from "../platform/logging.ts";
import { dropIndexedPath } from "./search-index.ts";
import { sourceIdentityFromFrontmatter } from "./source-identity.ts";
import { encodeSourceControl, readSourceControl } from "../platform/storage/source-control.ts";
import {
  ContentStorage,
  READ_CONCURRENCY,
  StorageFileMissing,
  vaultOwner,
} from "../platform/storage.ts";
import { RECONCILER_PAGE, RECONCILE_EVERY, SMALL_FAN_OUT } from "../platform/policy.ts";

type SourceDocumentRow = typeof sourceDocuments.$inferSelect;
export type SourceIncarnationRow = typeof sourceIncarnations.$inferSelect;
type SourceMarkdown = ReturnType<typeof parseFrontmatter>;

export type SourceAdmission = Pick<SourceDocumentRow, "id" | "incarnationId" | "filePath">;
export type SourceBody = SourceAdmission & Pick<SourceDocumentRow, "bodyHash">;
export type SourceSnapshot = SourceBody & Pick<SourceDocumentRow, "fileHash">;

class SourceRegistryConflict extends Data.TaggedError("SourceRegistryConflict")<{
  readonly message: string;
}> {}

type SourceDocumentsServiceShape = {
  readonly admit: (
    vaultId: Uuid,
    sourceId: Uuid,
    filePath: string,
  ) => Effect.Effect<SourceAdmission>;
  readonly admission: (
    vaultId: Uuid,
    incarnationId: Uuid,
  ) => Effect.Effect<SourceAdmission, Conflict>;
  readonly write: (
    vaultId: Uuid,
    admission: SourceAdmission,
    content: string,
    clientHash: FileFingerprint | null,
  ) => Effect.Effect<Uuid, Conflict>;
  readonly discover: (vaultId: Uuid) => Effect.Effect<{
    readonly sources: readonly DiscoveredSource[];
    readonly setAside: readonly string[];
  }>;
  readonly readCurrent: (
    vaultId: Uuid,
    source: SourceBody,
  ) => Effect.Effect<
    { readonly markdown: SourceMarkdown; readonly fileHash: string } | undefined,
    StorageFileMissing
  >;
  readonly rewrite: <R>(
    vaultId: Uuid,
    source: SourceDocumentRow,
    transform: (markdown: SourceMarkdown) => SourceMarkdown,
    project: (tx: TransactionClient) => Effect.Effect<void, DatabaseInfraError, R>,
  ) => Effect.Effect<boolean, StorageFileMissing, R>;
  readonly withCurrent: <R>(
    vaultId: Uuid,
    source: SourceSnapshot,
    project: (tx: TransactionClient) => Effect.Effect<void, DatabaseInfraError, R>,
  ) => Effect.Effect<boolean, never, R>;
  readonly withCurrentBody: <R>(
    vaultId: Uuid,
    source: SourceBody,
    project: (tx: TransactionClient) => Effect.Effect<void, DatabaseInfraError, R>,
  ) => Effect.Effect<boolean, never, R>;
  readonly existingClientHashes: (
    vaultId: Uuid,
    clientHashes: readonly FileFingerprint[],
  ) => Effect.Effect<readonly FileFingerprint[]>;
  readonly getById: (vaultId: Uuid, sourceId: Uuid) => Effect.Effect<SourceDocumentRow | undefined>;
  readonly titlesByPath: (
    vaultId: Uuid,
    filePaths: readonly string[],
  ) => Effect.Effect<ReadonlyMap<string, string | null>>;
  readonly deleteSource: (
    vaultId: Uuid,
    sourceId: Uuid,
    incarnationId?: Uuid,
  ) => Effect.Effect<boolean>;
  readonly cleanupDeletion: (
    vaultId: Uuid,
    deletion: SourceIncarnationRow,
  ) => Effect.Effect<boolean>;
  readonly reconcileDeletionsOnce: () => Effect.Effect<number>;
};

export class SourceDocumentsService extends Context.Service<
  SourceDocumentsService,
  SourceDocumentsServiceShape
>()("@great-minds/server/SourceDocumentsService") {}

const stringField = (frontmatter: Record<string, unknown>, key: string) => {
  const value = frontmatter[key];
  return typeof value === "string" ? value : null;
};

const documentTitle = (body: string) =>
  /^#\s+(.+?)(?:\s+\^p\d+)?\s*$/m.exec(body)?.[1]?.trim() ?? null;

const sourceFromMarkdown = <Incarnation extends Uuid | null>(
  filePath: string,
  content: string,
  parsed: SourceMarkdown,
  identity: { readonly sourceId: Uuid; readonly incarnationId: Incarnation },
  clientHash: string | null,
) => {
  const sessionId = stringField(parsed.frontmatter, "session_id");
  return Effect.map(
    sessionId === null ? Effect.succeed(null) : Schema.decodeUnknownEffect(SessionId)(sessionId),
    (provenanceSessionId) => ({
      id: identity.sourceId,
      incarnationId: identity.incarnationId,
      filePath: posix.normalize(filePath),
      fileHash: fileContentHash(content),
      bodyHash: bodyContentHash(parsed.body),
      clientHash,
      sourceType: stringField(parsed.frontmatter, "source_type") ?? "document",
      url: stringField(parsed.frontmatter, "url"),
      canonicalUrl: stringField(parsed.frontmatter, "canonical_url"),
      origin: stringField(parsed.frontmatter, "origin"),
      provenanceSessionId,
      provenanceExchangeId: stringField(parsed.frontmatter, "exchange_id"),
      provenanceSessionQuery: stringField(parsed.frontmatter, "session_query"),
      provenanceSourceDocPath: stringField(parsed.frontmatter, "source_doc_path"),
      provenanceSourceAnchor: stringField(parsed.frontmatter, "source_anchor"),
      provenanceAnchoredTo: stringField(parsed.frontmatter, "anchored_to"),
      provenanceAnchoredSection: stringField(parsed.frontmatter, "anchored_section"),
      provenanceIntent: stringField(parsed.frontmatter, "intent"),
      title: stringField(parsed.frontmatter, "title") ?? documentTitle(parsed.body),
    }),
  );
};

export const parseSourceDocument = (
  filePath: string,
  content: string,
  clientHash: FileFingerprint | null = null,
) => {
  const parsed = parseFrontmatter(content);
  return Effect.flatMap(sourceIdentityFromFrontmatter(parsed.frontmatter), (identity) =>
    sourceFromMarkdown(filePath, content, parsed, identity, clientHash),
  );
};

export type ParsedSourceDocument = Readonly<Effect.Success<ReturnType<typeof parseSourceDocument>>>;

const ownedSource = (
  admission: SourceAdmission,
  markdown: SourceMarkdown,
  clientHash: string | null,
) => {
  const content = serializeFrontmatter(
    {
      ...markdown.frontmatter,
      source_id: admission.id,
      source_incarnation: admission.incarnationId,
    },
    markdown.body,
  );
  return sourceFromMarkdown(
    admission.filePath,
    content,
    markdown,
    { sourceId: admission.id, incarnationId: admission.incarnationId },
    clientHash,
  ).pipe(
    Effect.map((source) => ({ content, source })),
    Effect.orDie,
  );
};

const identityOf = (content: string) =>
  sourceIdentityFromFrontmatter(parseFrontmatter(content).frontmatter).pipe(Effect.orDie);

type DiscoveredSource = {
  readonly source: SourceDocumentRow;
  readonly etag: string | null;
};

const admissionFields = {
  id: sourceIncarnations.sourceId,
  incarnationId: sourceIncarnations.id,
  filePath: sourceIncarnations.filePath,
};

export const admitSource = (tx: TransactionClient, sourceId: Uuid, filePath: string) =>
  Effect.gen(function* () {
    const rows = yield* tx
      .insert(sourceIncarnations)
      .values({ sourceId, filePath: posix.normalize(filePath) })
      .onConflictDoUpdate({
        target: sourceIncarnations.sourceId,
        targetWhere: sql`${sourceIncarnations.deletedAt} IS NULL`,
        set: { sourceId: sql`${sourceIncarnations.sourceId}` },
      })
      .returning(admissionFields);
    const admission = rows[0];
    if (admission === undefined) {
      return yield* Effect.die(
        new SourceRegistryConflict({
          message: "Source admission returned no incarnation",
        }),
      );
    }
    return admission;
  });

const sourceChanged = () =>
  new Conflict({
    detail: "The source was deleted, moved or changed while this operation was running",
  });

const currentWhere = (source: SourceAdmission) =>
  and(
    eq(sourceIncarnations.id, source.incarnationId),
    eq(sourceIncarnations.sourceId, source.id),
    eq(sourceIncarnations.filePath, source.filePath),
    isNull(sourceIncarnations.deletedAt),
  );

export type SourceCardFields = Pick<
  SourceDocumentRow,
  "title" | "precis" | "author" | "publishedDate" | "genre" | "derivedExtras"
> & { readonly tags: readonly string[] };

export const saveSourceCard = (tx: TransactionClient, sourceId: Uuid, card: SourceCardFields) =>
  tx
    .update(sourceDocuments)
    .set({
      title: card.title,
      precis: card.precis,
      author: card.author,
      publishedDate: card.publishedDate,
      genre: card.genre,
      tags: [...card.tags],
      derivedExtras: card.derivedExtras,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(sourceDocuments.id, sourceId),
        sql`(${sourceDocuments.title}, ${sourceDocuments.precis}, ${sourceDocuments.author}, ${sourceDocuments.publishedDate}, ${sourceDocuments.genre}, ${sourceDocuments.tags}, ${sourceDocuments.derivedExtras}) is not (${card.title}, ${card.precis}, ${card.author}, ${card.publishedDate}, ${card.genre}, ${JSON.stringify(card.tags)}, ${JSON.stringify(card.derivedExtras)})`,
      ),
    );

export const setSourceEtag = (
  tx: TransactionClient,
  source: Pick<SourceDocumentRow, "id" | "fileHash">,
  etag: string,
) =>
  tx
    .update(sourceDocuments)
    .set({ etag })
    .where(and(eq(sourceDocuments.id, source.id), eq(sourceDocuments.fileHash, source.fileHash)));

export const releaseUnusedAdmissions = (tx: TransactionClient, held: SQL | undefined) =>
  tx
    .update(sourceIncarnations)
    .set({ deletedAt: sql`now()`, completedAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        held,
        isNull(sourceIncarnations.deletedAt),
        notExists(
          tx
            .select({ id: sourceDocuments.id })
            .from(sourceDocuments)
            .where(eq(sourceDocuments.incarnationId, sourceIncarnations.id)),
        ),
      ),
    );

export const retireSource = (tx: TransactionClient, sourceId: Uuid, incarnationId?: Uuid) =>
  Effect.gen(function* () {
    const sourceRows = yield* tx
      .select()
      .from(sourceDocuments)
      .where(eq(sourceDocuments.id, sourceId))
      .limit(1);
    const source = sourceRows[0];
    if (
      source === undefined ||
      (incarnationId !== undefined && source.incarnationId !== incarnationId)
    )
      return null;
    const live = yield* tx.select().from(sourceIncarnations).where(currentWhere(source));
    const current = live[0];
    if (current === undefined) return null;
    const rows = yield* tx
      .update(sourceIncarnations)
      .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(sourceIncarnations.id, current.id))
      .returning();
    const retired = rows[0];
    if (retired === undefined)
      return yield* Effect.die(
        new SourceRegistryConflict({ message: "Source deletion returned no incarnation" }),
      );
    yield* dropIndexedPath(tx, current.filePath);
    yield* tx
      .delete(sourceDocuments)
      .where(and(eq(sourceDocuments.id, sourceId), eq(sourceDocuments.incarnationId, current.id)));
    return retired;
  });

export const retainSource = (tx: TransactionClient, incarnationId: Uuid) =>
  Effect.gen(function* () {
    const rows = yield* tx
      .select(admissionFields)
      .from(sourceIncarnations)
      .where(and(eq(sourceIncarnations.id, incarnationId), isNull(sourceIncarnations.deletedAt)));
    const source = rows[0];
    if (source === undefined) return yield* sourceChanged();
    return source;
  });

const ingestSet = {
  incarnationId: sql`excluded.incarnation_id`,
  filePath: sql`excluded.file_path`,
  fileHash: sql`excluded.file_hash`,
  bodyHash: sql`excluded.body_hash`,
  clientHash: sql`excluded.client_hash`,
  sourceType: sql`excluded.source_type`,
  etag: sql`excluded.etag`,
  url: sql`excluded.url`,
  canonicalUrl: sql`excluded.canonical_url`,
  origin: sql`excluded.origin`,
  provenanceSessionId: sql`excluded.provenance_session_id`,
  provenanceExchangeId: sql`excluded.provenance_exchange_id`,
  provenanceSessionQuery: sql`excluded.provenance_session_query`,
  provenanceSourceDocPath: sql`excluded.provenance_source_doc_path`,
  provenanceSourceAnchor: sql`excluded.provenance_source_anchor`,
  provenanceAnchoredTo: sql`excluded.provenance_anchored_to`,
  provenanceAnchoredSection: sql`excluded.provenance_anchored_section`,
  provenanceIntent: sql`excluded.provenance_intent`,
  title: sql`excluded.title`,
  updatedAt: sql`case when ${sourceDocuments.fileHash} is not excluded.file_hash or ${sourceDocuments.filePath} is not excluded.file_path or ${sourceDocuments.incarnationId} is not excluded.incarnation_id then now() else ${sourceDocuments.updatedAt} end`,
};

const makeSourceDocuments = Effect.gen(function* () {
  const vaultFiles = yield* VaultFiles;
  const storage = yield* ContentStorage;
  const logger = yield* StructuredLogger;

  const currentIncarnation = (vaultId: Uuid, source: SourceAdmission) =>
    vaultFiles
      .vault(vaultId)
      .query((tx) => tx.select().from(sourceIncarnations).where(currentWhere(source)).limit(1))
      .pipe(Effect.map((rows) => rows[0]));

  const admission = (vaultId: Uuid, incarnationId: Uuid) =>
    vaultFiles.vault(vaultId).transaction((tx) => retainSource(tx, incarnationId));

  const whenCurrent = <R>(
    vaultId: Uuid,
    source: SourceBody,
    fileHash: string | undefined,
    project: (tx: TransactionClient) => Effect.Effect<void, DatabaseInfraError, R>,
  ) =>
    vaultFiles.vault(vaultId).transaction((tx) =>
      Effect.gen(function* () {
        const live = yield* tx
          .select({ id: sourceIncarnations.id })
          .from(sourceIncarnations)
          .where(currentWhere(source));
        if (live.length === 0) return false;
        const rows = yield* tx
          .select({ id: sourceDocuments.id })
          .from(sourceDocuments)
          .where(
            and(
              eq(sourceDocuments.id, source.id),
              eq(sourceDocuments.incarnationId, source.incarnationId),
              eq(sourceDocuments.filePath, source.filePath),
              eq(sourceDocuments.bodyHash, source.bodyHash),
              fileHash === undefined ? undefined : eq(sourceDocuments.fileHash, fileHash),
            ),
          );
        if (rows.length === 0) return false;
        yield* project(tx);
        return true;
      }),
    );

  const withCurrent = <R>(
    vaultId: Uuid,
    source: SourceSnapshot,
    project: (tx: TransactionClient) => Effect.Effect<void, DatabaseInfraError, R>,
  ) => whenCurrent(vaultId, source, source.fileHash, project);

  const readVersioned = (vaultId: Uuid, filePath: string) =>
    storage
      .readVersionedText(vaultOwner(vaultId), filePath)
      .pipe(Effect.catchTag("StorageFileMissing", () => Effect.succeed(null)));

  const writableFile = (vaultId: Uuid, source: SourceAdmission) =>
    Effect.gen(function* () {
      if ((yield* currentIncarnation(vaultId, source)) === undefined) return yield* sourceChanged();
      let file = yield* readVersioned(vaultId, source.filePath);
      if (file === null) {
        const reservation = encodeSourceControl({
          sourceId: source.id,
          incarnationId: source.incarnationId,
          state: "reserved",
        });
        yield* storage
          .writeTextIfVersion(vaultOwner(vaultId), source.filePath, null, reservation)
          .pipe(Effect.catchTag("ObjectVersionConflict", () => Effect.void));
        file = yield* readVersioned(vaultId, source.filePath);
      }
      if (file === null) return yield* sourceChanged();
      const current = yield* currentIncarnation(vaultId, source);
      if (current === undefined) return yield* sourceChanged();
      const control = yield* readSourceControl(file.content);
      const identity = control ?? (yield* identityOf(file.content));
      if (
        identity.sourceId !== source.id ||
        (control?.state === "deleted" && control.incarnationId === source.incarnationId)
      ) {
        return yield* sourceChanged();
      }
      if (identity.incarnationId !== source.incarnationId) {
        const priorId = identity.incarnationId;
        if (priorId === null) return yield* sourceChanged();
        const prior = yield* vaultFiles.vault(vaultId).query((tx) =>
          tx
            .select({ id: sourceIncarnations.id })
            .from(sourceIncarnations)
            .where(
              and(
                eq(sourceIncarnations.id, priorId),
                eq(sourceIncarnations.sourceId, source.id),
                isNotNull(sourceIncarnations.deletedAt),
              ),
            )
            .limit(1),
        );
        if (prior.length === 0) return yield* sourceChanged();
      }
      return file;
    });

  const write = (
    vaultId: Uuid,
    source: SourceAdmission,
    content: string,
    clientHash: FileFingerprint | null,
  ) =>
    Effect.gen(function* () {
      const owned = yield* ownedSource(source, parseFrontmatter(content), clientHash);
      const before = yield* getById(vaultId, source.id);
      const file = yield* writableFile(vaultId, source);
      if (file.content !== owned.content) {
        yield* storage
          .writeTextIfVersion(vaultOwner(vaultId), source.filePath, file.version, owned.content)
          .pipe(Effect.mapError(sourceChanged));
      }
      return yield* vaultFiles.vault(vaultId).transaction((tx) =>
        Effect.gen(function* () {
          const live = yield* tx
            .select({ id: sourceIncarnations.id })
            .from(sourceIncarnations)
            .where(currentWhere(source));
          if (live.length === 0) return yield* sourceChanged();
          const registered = yield* tx
            .select()
            .from(sourceDocuments)
            .where(eq(sourceDocuments.id, source.id));
          const current = registered[0];
          if (
            current?.fileHash !== before?.fileHash ||
            current?.incarnationId !== before?.incarnationId ||
            current?.filePath !== before?.filePath
          ) {
            return yield* sourceChanged();
          }
          const rows = yield* tx
            .insert(sourceDocuments)
            .values(owned.source)
            .onConflictDoUpdate({ target: sourceDocuments.id, set: ingestSet })
            .returning({ id: sourceDocuments.id });
          const written = rows[0];
          if (written === undefined)
            return yield* Effect.die(
              new SourceRegistryConflict({ message: "Source write returned no registry row" }),
            );
          return written.id;
        }),
      );
    });

  const readSnapshot = (vaultId: Uuid, source: SourceBody) =>
    Effect.gen(function* () {
      const file = yield* readVersioned(vaultId, source.filePath);
      const current = yield* currentIncarnation(vaultId, source);
      if (current === undefined) return;
      if (file === null) return yield* new StorageFileMissing({ path: source.filePath });
      const control = yield* readSourceControl(file.content);
      if (control !== undefined) {
        if (control.sourceId === source.id && control.incarnationId === source.incarnationId) {
          return yield* new StorageFileMissing({ path: source.filePath });
        }
        return;
      }
      const parsed = parseFrontmatter(file.content);
      const identity = yield* sourceIdentityFromFrontmatter(parsed.frontmatter).pipe(Effect.orDie);
      if (identity.sourceId !== source.id || bodyContentHash(parsed.body) !== source.bodyHash)
        return;
      if (identity.incarnationId !== source.incarnationId) return;
      return { file, parsed };
    });

  const rewrite = <R>(
    vaultId: Uuid,
    source: SourceDocumentRow,
    transform: (markdown: SourceMarkdown) => SourceMarkdown,
    project: (tx: TransactionClient) => Effect.Effect<void, DatabaseInfraError, R>,
  ) =>
    Effect.gen(function* () {
      const snapshot = yield* readSnapshot(vaultId, source);
      if (snapshot === undefined) return false;
      const owned = yield* ownedSource(source, transform(snapshot.parsed), source.clientHash);
      const changed =
        owned.content !== snapshot.file.content ||
        owned.source.fileHash !== source.fileHash ||
        owned.source.bodyHash !== source.bodyHash;
      if (owned.content !== snapshot.file.content) {
        const written = yield* storage
          .writeTextIfVersion(
            vaultOwner(vaultId),
            source.filePath,
            snapshot.file.version,
            owned.content,
          )
          .pipe(Effect.match({ onSuccess: () => true, onFailure: () => false }));
        if (!written) return false;
      }
      return yield* withCurrent(vaultId, source, (tx) =>
        Effect.gen(function* () {
          if (changed)
            yield* tx
              .update(sourceDocuments)
              .set({
                fileHash: owned.source.fileHash,
                bodyHash: owned.source.bodyHash,
                etag: null,
                updatedAt: sql`now()`,
              })
              .where(eq(sourceDocuments.id, source.id));
          yield* project(tx);
        }),
      );
    });

  const refresh = (
    vaultId: Uuid,
    candidate: ParsedSourceDocument,
    expected: SourceDocumentRow | undefined,
  ) =>
    vaultFiles.vault(vaultId).transaction((tx) =>
      Effect.gen(function* () {
        const history = yield* tx
          .select()
          .from(sourceIncarnations)
          .where(eq(sourceIncarnations.sourceId, candidate.id));
        const live = history.find((row) => row.deletedAt === null);
        if (live === undefined || candidate.incarnationId !== live.id) return;
        const existing = yield* tx
          .select()
          .from(sourceDocuments)
          .where(eq(sourceDocuments.id, candidate.id));
        const current = existing[0];
        if (
          current?.fileHash !== expected?.fileHash ||
          current?.incarnationId !== expected?.incarnationId ||
          current?.filePath !== expected?.filePath
        )
          return;
        const registered = yield* tx
          .select({ id: sourceDocuments.id })
          .from(sourceDocuments)
          .where(eq(sourceDocuments.filePath, candidate.filePath));
        if (registered.some((row) => row.id !== candidate.id))
          return yield* new SourceRegistryConflict({
            message: "another source is registered at this path",
          });
        if (live.filePath !== candidate.filePath) {
          yield* dropIndexedPath(tx, live.filePath);
        }
        if (live.filePath !== candidate.filePath)
          yield* tx
            .update(sourceIncarnations)
            .set({ filePath: candidate.filePath, updatedAt: sql`now()` })
            .where(eq(sourceIncarnations.id, live.id));
        const rows = yield* tx
          .insert(sourceDocuments)
          .values({
            ...candidate,
            incarnationId: live.id,
            clientHash: existing[0]?.clientHash ?? null,
          })
          .onConflictDoUpdate({ target: sourceDocuments.id, set: ingestSet })
          .returning();
        const row = rows[0];
        if (row === undefined)
          return yield* Effect.die(
            new SourceRegistryConflict({ message: "Discovered source returned no registry row" }),
          );
        return row;
      }),
    );

  const discover = (vaultId: Uuid) =>
    Effect.gen(function* () {
      const state = yield* vaultFiles
        .vault(vaultId)
        .query((tx) =>
          tx
            .select({ incarnation: sourceIncarnations, source: sourceDocuments })
            .from(sourceIncarnations)
            .leftJoin(sourceDocuments, eq(sourceDocuments.incarnationId, sourceIncarnations.id)),
        );
      const history = new Map<Uuid, SourceIncarnationRow>();
      const registered = new Map<string, SourceDocumentRow>();
      const registeredById = new Map<Uuid, SourceDocumentRow>();
      for (const row of state) {
        if (!history.has(row.incarnation.sourceId) || row.incarnation.deletedAt === null)
          history.set(row.incarnation.sourceId, row.incarnation);
        if (row.source !== null && row.incarnation.deletedAt === null) {
          registered.set(row.source.filePath, row.source);
          registeredById.set(row.source.id, row.source);
        }
      }
      const files = (yield* storage.listMarkdown(vaultOwner(vaultId), "raw")).filter(
        (file) => !file.path.slice(file.path.lastIndexOf("/") + 1).startsWith("_"),
      );
      const cached = (file: (typeof files)[number]) => {
        const prior = registered.get(file.path);
        return prior !== undefined && file.etag !== null && file.etag === prior.etag
          ? { kind: "cached" as const, etag: file.etag, source: prior }
          : undefined;
      };
      const setAside = new Map<string, string>();
      const reads = yield* Effect.forEach(
        files,
        (file) =>
          cached(file) === undefined
            ? storage.readText(vaultOwner(vaultId), file.path).pipe(
                Effect.flatMap((content) =>
                  parseSourceDocument(file.path, content).pipe(
                    Effect.mapError(() => "its header has no valid source id"),
                  ),
                ),
                Effect.catchTag("StorageFileMissing", () => Effect.succeed(undefined)),
                Effect.catch((reason) =>
                  Effect.sync(() => {
                    setAside.set(file.path, reason);
                    return undefined;
                  }),
                ),
              )
            : Effect.succeed(undefined),
        { concurrency: READ_CONCURRENCY },
      );
      const seen = new Map<Uuid, string>();
      type Candidate =
        | { readonly kind: "cached"; readonly etag: string; readonly source: SourceDocumentRow }
        | {
            readonly kind: "read";
            readonly etag: string | null;
            readonly source: ParsedSourceDocument;
          };
      const candidates: Candidate[] = [];
      for (const [index, file] of files.entries()) {
        const prior = registered.get(file.path);
        let candidate: Candidate | undefined = cached(file);
        if (candidate === undefined) {
          const source = reads[index];
          if (source === undefined) continue;
          const incarnation = history.get(source.id);
          if (incarnation === undefined) {
            setAside.set(file.path, "it is not a registered source");
            continue;
          }
          if (incarnation.deletedAt !== null || source.incarnationId !== incarnation.id) continue;
          if (prior !== undefined && prior.id !== source.id) {
            setAside.set(file.path, "another source is registered at this path");
            continue;
          }
          candidate = { kind: "read", etag: file.etag, source };
        }
        const earlier = seen.get(candidate.source.id);
        if (earlier !== undefined && earlier !== file.path) {
          const sourceId = candidate.source.id;
          if (registeredById.get(sourceId)?.filePath !== file.path) {
            setAside.set(file.path, `it has the same source id as ${earlier}`);
            continue;
          }
          setAside.set(earlier, `it has the same source id as ${file.path}`);
          candidates.splice(
            candidates.findIndex((kept) => kept.source.id === sourceId),
            1,
          );
        }
        seen.set(candidate.source.id, file.path);
        candidates.push(candidate);
      }
      const discovered: DiscoveredSource[] = [];
      for (const candidate of candidates) {
        if (candidate.kind === "cached") {
          discovered.push({ source: candidate.source, etag: candidate.etag });
        } else {
          const source = yield* refresh(
            vaultId,
            candidate.source,
            registeredById.get(candidate.source.id),
          ).pipe(
            Effect.catchTag("SourceRegistryConflict", (conflict) =>
              Effect.sync(() => {
                setAside.set(candidate.source.filePath, conflict.message);
                return undefined;
              }),
            ),
          );
          if (source !== undefined) discovered.push({ source, etag: candidate.etag });
        }
      }
      for (const source of registered.values()) {
        if (seen.get(source.id) === source.filePath || setAside.has(source.filePath)) continue;
        yield* withCurrent(vaultId, source, (tx) =>
          dropIndexedPath(tx, source.filePath).pipe(Effect.asVoid),
        );
      }
      return {
        sources: discovered,
        setAside: [...setAside].map(([path, reason]) => `${path}: ${reason}`).toSorted(),
      };
    });

  const retireFile = (vaultId: Uuid, deletion: SourceIncarnationRow) =>
    Effect.gen(function* () {
      const file = yield* readVersioned(vaultId, deletion.filePath);
      if (file !== null) {
        const control = yield* readSourceControl(file.content);
        const identity = control ?? (yield* identityOf(file.content));
        if (identity.sourceId !== deletion.sourceId) return true;
        if (identity.incarnationId !== deletion.id) return true;
        if (control?.state === "deleted") return true;
      }
      const marker = encodeSourceControl({
        sourceId: deletion.sourceId,
        incarnationId: deletion.id,
        state: "deleted",
      });
      return yield* storage
        .writeTextIfVersion(vaultOwner(vaultId), deletion.filePath, file?.version ?? null, marker)
        .pipe(Effect.match({ onSuccess: () => true, onFailure: () => false }));
    });

  const deferred = (event: string, vaultId: Uuid, deletion: SourceIncarnationRow) =>
    deferOnFailure(
      logger,
      event,
      { source_id: deletion.sourceId, incarnation_id: deletion.id, vault_id: vaultId },
      false,
    );

  const cleanupDeletion = (vaultId: Uuid, deletion: SourceIncarnationRow) =>
    Effect.gen(function* () {
      const completed = yield* retireFile(vaultId, deletion).pipe(
        deferred("source_deletion.storage_cleanup_deferred", vaultId, deletion),
      );
      yield* vaultFiles.vault(vaultId).write((tx) =>
        tx
          .update(sourceIncarnations)
          .set({
            attemptCount: sql`${sourceIncarnations.attemptCount} + 1`,
            lastAttemptAt: sql`now()`,
            ...(completed
              ? { completedAt: sql`coalesce(${sourceIncarnations.completedAt}, now())` }
              : {}),
            updatedAt: sql`now()`,
          })
          .where(
            and(eq(sourceIncarnations.id, deletion.id), isNotNull(sourceIncarnations.deletedAt)),
          ),
      );
      return completed;
    }).pipe(deferred("source_deletion.reconciliation_deferred", vaultId, deletion));

  const getById = (vaultId: Uuid, sourceId: Uuid) =>
    vaultFiles
      .vault(vaultId)
      .query((tx) =>
        tx.select().from(sourceDocuments).where(eq(sourceDocuments.id, sourceId)).limit(1),
      )
      .pipe(Effect.map((rows) => rows[0]));

  return {
    admit: (vaultId, sourceId, filePath) =>
      vaultFiles.vault(vaultId).transaction((tx) => admitSource(tx, sourceId, filePath)),
    admission,
    write,
    discover,
    readCurrent: (vaultId, source) =>
      readSnapshot(vaultId, source).pipe(
        Effect.map((snapshot) =>
          snapshot === undefined
            ? undefined
            : { markdown: snapshot.parsed, fileHash: fileContentHash(snapshot.file.content) },
        ),
      ),
    rewrite,
    withCurrent,
    withCurrentBody: (vaultId, source, project) => whenCurrent(vaultId, source, undefined, project),
    existingClientHashes: (vaultId, clientHashes) =>
      Effect.gen(function* () {
        if (clientHashes.length === 0) return [];
        const rows = yield* vaultFiles.vault(vaultId).query((tx) =>
          tx
            .select({ clientHash: sourceDocuments.clientHash })
            .from(sourceDocuments)
            .where(inArray(sourceDocuments.clientHash, [...clientHashes])),
        );
        return rows
          .map((row) => row.clientHash)
          .filter((hash): hash is string => hash !== null)
          .map((hash) => hash as FileFingerprint);
      }),
    getById,
    titlesByPath: (vaultId, filePaths) =>
      Effect.flatMap(vaultFiles.find(vaultId), (file) =>
        filePaths.length === 0 || Option.isNone(file)
          ? Effect.succeed(new Map(filePaths.map((path) => [path, null] as const)))
          : file.value
              .query((tx) =>
                tx
                  .select({ path: sourceDocuments.filePath, title: sourceDocuments.title })
                  .from(sourceDocuments)
                  .where(
                    inArray(
                      sourceDocuments.filePath,
                      filePaths.map((path) => posix.normalize(path)),
                    ),
                  ),
              )
              .pipe(
                Effect.map((rows) => {
                  const titles = new Map(rows.map((row) => [row.path, row.title]));
                  return new Map(
                    filePaths.map((path) => [path, titles.get(posix.normalize(path)) ?? null]),
                  );
                }),
              ),
      ),
    deleteSource: (vaultId, sourceId, incarnationId) =>
      Effect.gen(function* () {
        const deletion = yield* vaultFiles
          .vault(vaultId)
          .transaction((tx) => retireSource(tx, sourceId, incarnationId));
        if (deletion === null) return false;
        yield* cleanupDeletion(vaultId, deletion);
        return true;
      }),
    cleanupDeletion,
    reconcileDeletionsOnce: () =>
      reconcileVaults(vaultFiles, {
        pending: (db) =>
          db.query((tx) =>
            tx
              .select()
              .from(sourceIncarnations)
              .where(
                and(
                  isNotNull(sourceIncarnations.deletedAt),
                  isNull(sourceIncarnations.completedAt),
                ),
              )
              .orderBy(asc(sourceIncarnations.deletedAt))
              .limit(RECONCILER_PAGE),
          ),
        handle: (db, row) => cleanupDeletion(db.vaultId, row),
        concurrency: SMALL_FAN_OUT,
      }),
  } satisfies SourceDocumentsServiceShape;
});

export const SourceDocumentsServiceLive = Layer.effect(SourceDocumentsService, makeSourceDocuments);

export const SourceDeletionReconcilerLoopLive = reconcilerLoop({
  failureEvent: "source_deletion.reconciler_tick_failed",
  interval: RECONCILE_EVERY.cleanup,
  tick: Effect.flatMap(SourceDocumentsService, (service) => service.reconcileDeletionsOnce()),
});
