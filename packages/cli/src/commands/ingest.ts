import { basename, join } from "node:path";

import {
  errorMessage,
  fingerprint,
  manifestOf,
  newUuid,
  plural,
  type UploadFile,
  uploadTarget,
} from "@great-minds/client";
import { RawSource, uploadKind, Uuid } from "@great-minds/domain";
import { Console, Effect, FileSystem, Option, Record } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { NothingToAdd, UploadsIncomplete } from "../errors.ts";
import { followRun } from "./runs.ts";
import {
  jobIdFlag,
  printDocument,
  type ReadOptions,
  vaultConnection,
  vaultFlags,
} from "./shared.ts";

const UPLOAD_CONCURRENCY = 4;

const isHidden = (path: string) => path.split(/[\\/]/).some((part) => part.startsWith("."));

const filesUnder = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type !== "Directory") return [path];
    const entries = yield* fs.readDirectory(path, { recursive: true });
    const files = yield* Effect.forEach(
      entries.filter((entry) => !isHidden(entry)).map((entry) => join(path, entry)),
      (entry) => Effect.map(fs.stat(entry), (stat) => (stat.type === "File" ? [entry] : [])),
    );
    return files.flat().sort();
  });

const readUpload = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const bytes = yield* fs.readFile(path);
    const content = new Blob([new Uint8Array(bytes)]);
    const hash = yield* Effect.promise(() => fingerprint(content));
    return { path, name: basename(path), content, hash, mimetype: "" };
  });

export const add = (input: {
  readonly paths: readonly string[];
  readonly vault: Option.Option<string>;
  readonly json: boolean;
}) =>
  Effect.gen(function* () {
    const found = (yield* Effect.forEach(input.paths, filesUnder)).flat();
    const supported = found.filter((path) => uploadKind(basename(path), "") !== null);
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const read = yield* Effect.forEach(supported, readUpload, { concurrency: UPLOAD_CONCURRENCY });
    const { existing } = yield* connection.use(
      connection.api.ingest.checkFileIngestDupes({
        params: { vault_id: vaultId },
        payload: { client_hashes: [...new Set(read.map((file) => file.hash))] },
      }),
    );
    const known = new Set<string>(existing);
    const files: (UploadFile & { readonly path: string })[] = [];
    for (const file of read) {
      if (known.has(file.hash)) continue;
      known.add(file.hash);
      files.push(file);
    }
    const skipped = found.length - files.length;
    if (files.length === 0) return yield* new NothingToAdd({ skipped: found.length });
    if (skipped > 0)
      yield* Console.error(
        `Skipping ${plural(skipped, "file")}: already in the vault, repeated or unsupported.`,
      );
    const batch = yield* connection.use(
      connection.api.ingest.createFileIngest({
        params: { vault_id: vaultId },
        payload: { batch_id: newUuid(), files: manifestOf(files) },
      }),
    );
    const byHash = new Map(files.map((file) => [file.hash, file]));
    const failed = yield* Effect.forEach(
      batch.targets,
      (target) => {
        const file = byHash.get(target.hash);
        if (file === undefined) return Effect.succeed([]);
        return uploadTarget(connection, batch, target, file).pipe(
          Effect.andThen(Console.error(`  uploaded ${file.path}`)),
          Effect.as([]),
          Effect.catch((error) => Effect.succeed([`${file.path}: ${errorMessage(error)}`])),
        );
      },
      { concurrency: UPLOAD_CONCURRENCY },
    );
    const failures = failed.flat();
    if (failures.length > 0)
      return yield* new UploadsIncomplete({ failed: failures, total: files.length });
    const job = yield* connection.use(
      connection.api.ingest.commitFileIngest({
        params: { vault_id: batch.vault_id, batch_id: batch.id },
      }),
    );
    yield* Console.error(
      `Added ${plural(files.length, "file")}; run ${job.id} (gm run ${job.id} to follow it again)`,
    );
    yield* followRun(connection, vaultId, job.id, input.json);
  });

export const addUrl = (
  input: ReadOptions & {
    readonly url: string;
    readonly jobId: Option.Option<Uuid>;
    readonly origin: Option.Option<string>;
  },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const jobId = Option.getOrElse(input.jobId, newUuid);
    yield* Console.error(
      `Import request ${jobId} (reuse --job-id ${jobId} if its response is lost)`,
    );
    const job = yield* connection.use(
      connection.api.jobs.startUrlJob({
        params: { vault_id: vaultId },
        payload: {
          job_id: jobId,
          url: input.url,
          ...Record.getSomes({ origin: input.origin }),
        },
      }),
    );
    yield* followRun(connection, vaultId, job.id, input.json);
  });

export const ingestText = (
  input: ReadOptions & {
    readonly file: string;
    readonly dest: RawSource["dest"];
    readonly origin: Option.Option<string>;
  },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const fs = yield* FileSystem.FileSystem;
    const document = yield* connection.use(
      connection.api.ingest.ingestRaw({
        params: { vault_id: vaultId },
        payload: {
          content: yield* fs.readFileString(input.file),
          dest: input.dest,
          ...Record.getSomes({ origin: input.origin }),
        },
      }),
    );
    yield* printDocument(document, input.json);
  });

export const ingestCommands = [
  Command.make(
    "add",
    {
      paths: Argument.Path("path", { mustExist: true }).pipe(
        Argument.withDescription("Files or folders to add (folders are read recursively)"),
        Argument.atLeast(1),
      ),
      ...vaultFlags,
    },
    add,
  ).pipe(
    Command.withDescription(
      "Upload documents, skipping ones already in the vault, and follow the run they start",
    ),
  ),
  Command.make(
    "add-url",
    {
      url: Argument.String("url"),
      jobId: jobIdFlag,
      origin: Flag.String("origin").pipe(Flag.optional),
      ...vaultFlags,
    },
    addUrl,
  ).pipe(Command.withDescription("Import a public URL into a vault and follow the resulting job")),
  Command.make(
    "ingest",
    {
      file: Argument.Path("file", { mustExist: true }),
      dest: Flag.String("dest").pipe(
        Flag.withSchema(RawSource.fields.dest),
        Flag.withDescription("raw/ Markdown path; the server appends a UUID"),
      ),
      origin: Flag.String("origin").pipe(Flag.optional),
      ...vaultFlags,
    },
    ingestText,
  ).pipe(
    Command.withDescription(
      "Import Markdown directly from a file as a new source and queue an Update",
    ),
  ),
];
