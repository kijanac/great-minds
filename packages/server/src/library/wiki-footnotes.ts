import type { Uuid } from "@great-minds/domain";
import { Effect } from "effect";

import { footnoteDefinitions, footnoteNotes } from "../platform/markdown.ts";
import { type ContentStorage, vaultOwner } from "../platform/storage.ts";
import { SMALL_FAN_OUT } from "../platform/policy.ts";

export const withFootnoteNotes = <R extends { readonly path: string; readonly body: string }>(
  storage: ContentStorage["Service"],
  vaultId: Uuid,
  rows: readonly R[],
) =>
  Effect.gen(function* () {
    const paths = [...new Set(rows.map((row) => row.path))].filter((path) =>
      path.startsWith("wiki/"),
    );
    const definitions = new Map(
      yield* Effect.forEach(
        paths,
        (path) =>
          storage.readText(vaultOwner(vaultId), path).pipe(
            Effect.map(footnoteDefinitions),
            Effect.catchTag("StorageFileMissing", () => Effect.succeed(new Map<string, string>())),
            Effect.map((found) => [path, found] as const),
          ),
        { concurrency: SMALL_FAN_OUT },
      ),
    );
    return rows.map((row) => {
      const notes = footnoteNotes(row.body, definitions.get(row.path) ?? new Map());
      return notes === "" ? row : { ...row, body: `${row.body}\n\n${notes}` };
    });
  });
