import { type Uuid, Validation } from "@great-minds/domain";
import { Data, Effect, Schema } from "effect";
import { parse as parseYaml } from "yaml";

import { type ContentStorage, vaultOwner } from "../platform/storage.ts";

export type EnrichedField = {
  readonly name: string;
  readonly type: "string" | "list";
  readonly description: string;
};

export type VaultConfigFile = {
  readonly thematicHint: string;
  readonly answerInstructions: string;
  readonly kinds: readonly string[];
  readonly webSearch: boolean;
  readonly enrichedFields: readonly EnrichedField[];
};

export class VaultConfigMalformed extends Data.TaggedError("VaultConfigMalformed")<{
  readonly vaultId: Uuid;
  readonly problem: string;
}> {
  override readonly message = `This vault's config.yaml is invalid: ${this.problem}`;
}

export const invalidConfig = (error: VaultConfigMalformed) =>
  new Validation({ detail: error.message });

export const VAULT_CONFIG_PATH = "config.yaml";

const DEFAULT_KINDS = ["person", "event", "organization", "concept"];

const unset = <S extends Schema.Top>(schema: S) => Schema.optionalKey(Schema.NullOr(schema));

const ConfigDocument = Schema.NullOr(
  Schema.Struct({
    thematic_hint: unset(Schema.String),
    answer_instructions: unset(Schema.String),
    kinds: unset(Schema.Array(Schema.String)),
    web_search: unset(Schema.Boolean),
    metadata: unset(
      Schema.Record(
        Schema.String,
        Schema.Struct({
          type: unset(Schema.Literals(["string", "list"])),
          description: unset(Schema.String),
        }),
      ),
    ),
  }),
);

const parseVaultConfigFile = (vaultId: Uuid, content: string) =>
  Effect.try({
    try: (): unknown => parseYaml(content),
    catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
  }).pipe(
    Effect.flatMap((yaml) =>
      Schema.decodeUnknownEffect(ConfigDocument)(yaml).pipe(
        Effect.mapError((error) => error.message),
      ),
    ),
    Effect.mapError((problem) => new VaultConfigMalformed({ vaultId, problem })),
    Effect.map((document): VaultConfigFile => {
      const kinds = (document?.kinds ?? []).filter((kind) => kind.length > 0);
      return {
        thematicHint: document?.thematic_hint ?? "",
        answerInstructions: document?.answer_instructions ?? "",
        kinds: kinds.length > 0 ? kinds : DEFAULT_KINDS,
        webSearch: document?.web_search ?? false,
        enrichedFields: Object.entries(document?.metadata ?? {}).map(([name, spec]) => ({
          name,
          type: spec.type ?? "string",
          description: spec.description ?? "",
        })),
      };
    }),
  );

export const readVaultConfig = (storage: ContentStorage["Service"], vaultId: Uuid) =>
  storage.readText(vaultOwner(vaultId), VAULT_CONFIG_PATH).pipe(
    Effect.catchTag("StorageFileMissing", () => Effect.succeed("")),
    Effect.flatMap((content) => parseVaultConfigFile(vaultId, content)),
  );
