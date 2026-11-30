import { layerVaultConnection, layerVaultFile, vaultFilePath } from "@great-minds/database";
import { Config, Effect, Layer, Redacted } from "effect";

import { AppConfig } from "./config.ts";

export const vaultFileLayer = (databaseUrl: Redacted.Redacted<string>) =>
  Layer.unwrap(
    Effect.map(Config.String("USEARCH_SQLITE_EXT"), (usearch) =>
      layerVaultFile({
        file: vaultFilePath(Redacted.value(databaseUrl)),
        readers: 4,
        extensions: [usearch],
      }),
    ),
  );

export const SqliteClientLive = Layer.unwrap(
  Effect.map(AppConfig, (config) => vaultFileLayer(config.databaseUrl)),
);

export const vaultConnectionLayer = (databaseUrl: Redacted.Redacted<string>) =>
  Layer.unwrap(
    Effect.map(Config.String("USEARCH_SQLITE_EXT"), (usearch) =>
      layerVaultConnection({
        file: vaultFilePath(Redacted.value(databaseUrl)),
        readers: 2,
        extensions: [usearch],
      }),
    ),
  );

export const SqliteConnectionLive = Layer.unwrap(
  Effect.map(AppConfig, (config) => vaultConnectionLayer(config.databaseUrl)),
);
