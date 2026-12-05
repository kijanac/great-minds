import { filePath, layerAccountFile, layerVaultFiles } from "@great-minds/database";
import { Config, Effect, Layer, Path, Redacted } from "effect";

import { AppConfig } from "./config.ts";
import { NodeFilesLive } from "./node-files.ts";

export const databaseFiles = (
  databaseUrl: Redacted.Redacted<string>,
  options: { readonly migrate: boolean; readonly readers: number },
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const usearch = yield* Config.String("USEARCH_SQLITE_EXT");
      const path = yield* Path.Path;
      const file = filePath(Redacted.value(databaseUrl));
      return Layer.mergeAll(
        layerAccountFile({ file, readers: options.readers, migrate: options.migrate }),
        layerVaultFiles({
          directory: path.join(path.dirname(file), "vaults"),
          readers: options.readers,
          extensions: [usearch],
          migrate: options.migrate,
        }),
      );
    }),
  ).pipe(Layer.provide(NodeFilesLive));

export const DatabaseFilesLive = Layer.unwrap(
  Effect.map(AppConfig, (config) =>
    databaseFiles(config.databaseUrl, { migrate: true, readers: 4 }),
  ),
);

export const DatabaseConnectionLive = Layer.unwrap(
  Effect.map(AppConfig, (config) =>
    databaseFiles(config.databaseUrl, { migrate: false, readers: 2 }),
  ),
);
