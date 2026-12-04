import { Cause, Console, Effect } from "effect";
import { CliError } from "effect/cli";

import { errorDetails, unlessInterrupted } from "./error-details.ts";

export const printJson = (value: unknown) => Console.log(JSON.stringify(value, null, 2));

const normalized = (value: string) => value.trim().toLowerCase();

export const vaultMatches = (
  vault: { readonly id: string; readonly name: string },
  wanted: string,
) => vault.id === normalized(wanted) || normalized(vault.name) === normalized(wanted);

export const reportFailure = (program: string) =>
  unlessInterrupted((cause: Cause.Cause<unknown>) => {
    const failure = Cause.squash(cause);
    return Effect.sync(() => {
      if (CliError.isCliError(failure)) {
        if (failure._tag !== "ShowHelp" || failure.errors.length > 0) process.exitCode = 1;
        return;
      }
      process.stderr.write(`${program}: ${errorDetails(failure).message}\n`);
      process.exitCode = 1;
    });
  });
