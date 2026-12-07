import { Effect, FileSystem, Layer } from "effect";

import { makeHistoryStore } from "../../src/conversations/history/store.ts";
import { NodeFilesLive } from "../../src/platform/node-files.ts";
import { openLocalConditionalObjectStore } from "../../src/platform/storage/local-conditional-object-store.ts";
import { attempt, authorId, header, sessionId, settlement } from "./conversation-history.ts";

const [directory, phase, mode] = process.argv.slice(2);
if (
  directory === undefined ||
  (phase !== "before-rename" && phase !== "after-rename") ||
  (mode !== "first" && mode !== "replacement")
) {
  throw new Error("Expected directory, replacement phase, and write mode");
}

process.on("disconnect", () => process.exit(2));
const pause = () =>
  new Promise<never>(() => {
    if (process.send === undefined) throw new Error("IPC channel required");
    process.send(phase);
  });

const PausingFilesLive = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    return FileSystem.FileSystem.of({
      ...files,
      rename: (from, to) =>
        Effect.gen(function* () {
          if (phase === "before-rename") yield* Effect.promise(pause);
          yield* files.rename(from, to);
          if (phase === "after-rename") yield* Effect.promise(pause);
        }),
    });
  }),
).pipe(Layer.provideMerge(NodeFilesLive));

await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const objects = yield* openLocalConditionalObjectStore(directory);
      const store = makeHistoryStore(objects);
      yield* store.commit(
        { user_id: authorId, session_id: sessionId },
        mode === "first" ? [header(), attempt()] : [settlement()],
      );
      throw new Error("Write completed without reaching the crash point");
    }),
  ).pipe(Effect.provide(PausingFilesLive)),
);
