import { type FileIngestBatch, Uuid } from "@great-minds/domain";
import {
  createMutation,
  createQuery,
  useMutationState,
  useQueryClient,
  type MutationState,
} from "@tanstack/svelte-query";
import { Effect, Schema } from "effect";

import { errorMessage } from "@great-minds/client";
import { run } from "#lib/api/app.ts";
import {
  commitFileIngestBatch,
  createFileIngestBatch,
  fileIngestManifest,
  getFileIngestBatch,
  resumeFileIngestBatch,
  sendFileIngestFiles,
  type HashedFile,
} from "#lib/api/ingest.ts";
import { auth } from "#lib/auth.svelte.ts";
import { forgetUpload, rememberUpload, type UploadDraft } from "./file-ingest-drafts.svelte";

type UploadCommand = Pick<UploadDraft, "batchId" | "vaultId"> & {
  readonly files: readonly HashedFile[];
} & (
    | { readonly action: "create"; readonly manifest: UploadDraft["manifest"] }
    | { readonly action: "resume" | "finish" }
  );
type UploadInput = UploadCommand & { readonly userId: string };
type Transfers = Effect.Success<ReturnType<typeof sendFileIngestFiles>>;

export const fileIngestKey = (vaultId: Uuid | null, batchId: Uuid | null, userId: string | null) =>
  ["file-ingest", userId, vaultId, batchId] as const;
const uploadKey = ["file-ingest", "upload"];
const isUpload = Schema.is(Schema.Struct({ batchId: Uuid, vaultId: Uuid, userId: Schema.String }));

export const missingUploadFiles = (batch: FileIngestBatch) =>
  batch.files.filter((file) => file.status === "pending");

function acknowledgeDraft(batch: FileIngestBatch, userId: string | null) {
  if (userId && batch.created_by === userId) forgetUpload(userId, batch.id);
}

export function useFileIngestBatch(
  vaultId: () => Uuid | null,
  batchId: () => Uuid | null,
  enabled: () => boolean,
  canResume: (batch: FileIngestBatch) => boolean,
) {
  const queryClient = useQueryClient();
  return createQuery(() => {
    const id = batchId();
    const vault = vaultId();
    const userId = auth.userId;
    const queryKey = fileIngestKey(vault, id, userId);
    return {
      queryKey,
      queryFn: ({ signal }) =>
        run(
          Effect.gen(function* () {
            if (!id || !vault) return null;
            const batch = yield* getFileIngestBatch(vault, id);
            if (!batch || auth.userId !== userId) return batch;
            acknowledgeDraft(batch, userId);
            if (
              batch.status !== "uploading" ||
              !canResume(batch) ||
              missingUploadFiles(batch).length === 0
            )
              return batch;
            return yield* resumeFileIngestBatch(vault, id).pipe(
              Effect.tapError(() =>
                Effect.sync(() => {
                  if (!signal.aborted && auth.userId === userId)
                    queryClient.setQueryData(queryKey, batch);
                }),
              ),
            );
          }),
          { signal },
        ),
      enabled: id !== null && vault !== null && enabled(),
      refetchOnWindowFocus: false,
      refetchOnMount: "always",
    };
  });
}

export function useFileUpload() {
  const queryClient = useQueryClient();
  const mutation = createMutation(() => ({
    mutationKey: uploadKey,
    mutationFn: (input: UploadInput) => {
      const { action, batchId, vaultId, userId, files } = input;
      const queryKey = fileIngestKey(vaultId, batchId, userId);
      const sameAccount = () => auth.userId === userId;
      const observe = (receipt: FileIngestBatch | null) => {
        if (!sameAccount()) return;
        if (receipt) acknowledgeDraft(receipt, userId);
        queryClient.setQueryData(queryKey, receipt);
      };
      const refresh = Effect.gen(function* () {
        if (sameAccount()) observe(yield* getFileIngestBatch(vaultId, batchId));
      });
      const upload = Effect.gen(function* () {
        yield* Effect.promise(() => queryClient.cancelQueries({ queryKey }));
        if (!sameAccount()) return [];

        let transfers: Transfers = [];
        if (action !== "finish") {
          const batch = yield* action === "create"
            ? createFileIngestBatch(vaultId, { batch_id: batchId, files: input.manifest })
            : resumeFileIngestBatch(vaultId, batchId);
          observe(batch);
          if (!sameAccount() || batch.status !== "uploading") return [];

          transfers = yield* sendFileIngestFiles(batch, files);
          if (!sameAccount()) return [];
          if (
            transfers.length !== missingUploadFiles(batch).length ||
            transfers.some(({ error }) => error !== null)
          ) {
            if (transfers.length === 0) return transfers;
            const receipt = yield* resumeFileIngestBatch(vaultId, batchId);
            observe(receipt);
            if (receipt.status !== "uploading" || missingUploadFiles(receipt).length > 0)
              return transfers;
          }
        }
        if (sameAccount()) yield* commitFileIngestBatch(vaultId, batchId);
        yield* refresh;
        return transfers;
      });
      return run(upload.pipe(Effect.tapError(() => Effect.ignore(refresh, { log: "Warn" }))));
    },
    onSettled: (_data, _error, { vaultId }) => {
      void queryClient.invalidateQueries({ queryKey: ["vault", vaultId, "active-job"] });
    },
  }));

  const send = (command: UploadCommand) => {
    const userId = auth.userId;
    if (
      !userId ||
      queryClient.isMutating({
        mutationKey: uploadKey,
        exact: true,
        predicate: ({ state: { variables } }) =>
          isUpload(variables) &&
          variables.batchId === command.batchId &&
          variables.vaultId === command.vaultId &&
          variables.userId === userId,
      })
    )
      return;
    mutation.mutate({ ...command, userId });
  };

  const create = (draft: UploadDraft, files: readonly HashedFile[]) =>
    send({ ...draft, action: "create", files });

  return {
    begin(userId: string, vaultId: Uuid, files: readonly HashedFile[]) {
      const draft = rememberUpload(userId, vaultId, fileIngestManifest(files));
      create(draft, files);
      return draft.batchId;
    },
    retryStart: create,
    advance(batch: FileIngestBatch, files: readonly HashedFile[]) {
      if (batch.status !== "uploading" || batch.created_by !== auth.userId) return;
      send({
        batchId: batch.id,
        vaultId: batch.vault_id,
        action: missingUploadFiles(batch).length > 0 ? "resume" : "finish",
        files,
      });
    },
  };
}

export function useUploadState(vaultId: Uuid | null, batchId: () => Uuid | null) {
  const states = useMutationState<MutationState<Transfers, Error, UploadInput>>({
    filters: { mutationKey: uploadKey, exact: true },
  });
  const latest = $derived(
    states.findLast(
      (state) =>
        state.variables?.batchId === batchId() &&
        state.variables?.vaultId === vaultId &&
        state.variables?.userId === auth.userId,
    ),
  );

  return {
    get running() {
      return latest?.status === "pending";
    },
    get files() {
      return latest?.variables?.files ?? [];
    },
    get failures() {
      return latest?.data ?? [];
    },
    get error() {
      return latest?.error ? errorMessage(latest.error, "Couldn’t continue this upload.") : null;
    },
  };
}
