import { dirname, join } from "node:path";

import { filePath, layerAccountFile, layerVaultFiles } from "@great-minds/database";
import { Config, Effect, Layer, Redacted } from "effect";

import { AppConfig } from "./config.ts";

export const databaseFiles = (
  databaseUrl: Redacted.Redacted<string>,
  options: { readonly migrate: boolean; readonly readers: number },
) =>
  Layer.unwrap(
    Effect.map(Config.String("USEARCH_SQLITE_EXT"), (usearch) => {
      const file = filePath(Redacted.value(databaseUrl));
      return Layer.mergeAll(
        layerAccountFile({ file, readers: options.readers, migrate: options.migrate }),
        layerVaultFiles({
          directory: join(dirname(file), "vaults"),
          readers: options.readers,
          extensions: [usearch],
          migrate: options.migrate,
        }),
      );
    }),
  );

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
