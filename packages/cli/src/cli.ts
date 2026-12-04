import { Command } from "effect/cli";

import { accountCommands } from "./commands/account.ts";
import { askCommands } from "./commands/ask.ts";
import { ingestCommands } from "./commands/ingest.ts";
import { referencesCommands } from "./commands/references.ts";
import { runsCommands } from "./commands/runs.ts";
import { sourcesCommands } from "./commands/sources.ts";
import { conversationsCommands } from "./commands/conversations.ts";
import { readingCommands } from "./commands/reading.ts";
import { apiCommands } from "./commands/api.ts";

const gm = Command.make("gm").pipe(
  Command.withDescription("Great Minds from the command line"),
  Command.withSubcommands([
    ...accountCommands,
    ...askCommands,
    ...ingestCommands,
    ...referencesCommands,
    ...runsCommands,
    ...sourcesCommands,
    ...conversationsCommands,
    ...readingCommands,
    ...apiCommands,
  ]),
);

export const runGm = (args: readonly string[], version: string) =>
  Command.runWith(gm, { version })(args);
