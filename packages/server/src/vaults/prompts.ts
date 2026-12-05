import type { Uuid } from "@great-minds/domain";
import { Effect, FileSystem, Path } from "effect";

import { ContentStorage, vaultOwner } from "../platform/storage.ts";

const defaultPrompts = new URL("../default_prompts/", import.meta.url);

export const makePromptLoader = Effect.gen(function* () {
  const storage = yield* ContentStorage;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* path.fromFileUrl(defaultPrompts).pipe(Effect.orDie);
  return (vaultId: Uuid, name: string) =>
    storage.readText(vaultOwner(vaultId), `prompts/${name}.md`).pipe(
      Effect.catchTag("StorageFileMissing", () =>
        fs.readFileString(path.join(directory, `${name}.md`)).pipe(Effect.orDie),
      ),
      Effect.map((content) => content.trim()),
    );
});
