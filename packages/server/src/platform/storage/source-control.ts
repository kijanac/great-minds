import { Uuid } from "@great-minds/domain";
import { Effect, Schema } from "effect";

const sourceControlPrefix = "great-minds-source-state-v1\n";
const SourceControlJson = Schema.fromJsonString(
  Schema.Struct({
    sourceId: Uuid,
    incarnationId: Uuid,
    state: Schema.Literals(["reserved", "deleted"]),
  }),
);
export type SourceControl = typeof SourceControlJson.Type;

export const encodeSourceControl = (control: SourceControl) =>
  `${sourceControlPrefix}${Schema.encodeSync(SourceControlJson)(control)}\n`;

export const readSourceControl = (content: string): Effect.Effect<SourceControl | undefined> =>
  content.startsWith(sourceControlPrefix)
    ? Schema.decodeUnknownEffect(SourceControlJson)(content.slice(sourceControlPrefix.length)).pipe(
        Effect.orDie,
      )
    : Effect.succeed(undefined);
