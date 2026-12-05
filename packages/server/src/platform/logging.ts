import { causeFields } from "@great-minds/domain";
import { Effect, Logger, References } from "effect";

type LogFields = Record<string, string | number | boolean | null | undefined>;

export type LogEntry = {
  readonly ts: string;
  readonly level: string;
  readonly event: string;
  readonly fields: Record<string, unknown>;
};

const isFields = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const entryOf = (options: Logger.Options<unknown>): LogEntry => {
  const [first, ...rest] = Array.isArray(options.message) ? options.message : [options.message];
  const fields: Record<string, unknown> = {
    ...options.fiber.getRef(References.CurrentLogAnnotations),
  };
  for (const part of rest) if (isFields(part)) Object.assign(fields, part);
  if (options.cause.reasons.length > 0) Object.assign(fields, causeFields(options.cause));
  return {
    ts: options.date.toISOString(),
    level: options.logLevel.toLowerCase(),
    event: String(first),
    fields,
  };
};

export const loggerTo = (write: (entry: LogEntry) => void) =>
  Logger.layer([Logger.make((options) => write(entryOf(options)))]);

const jsonValue = (_key: string, value: unknown) =>
  typeof value === "bigint" ? value.toString() : value;

export const JsonLoggerLive = loggerTo(({ ts, level, event, fields }) =>
  console.log(JSON.stringify({ ts, level, event, ...fields }, jsonValue)),
);

export const logInfo = (event: string, fields: LogFields) => Effect.logInfo(event, fields);
export const logWarn = (event: string, fields: LogFields) => Effect.logWarning(event, fields);
export const logError = (event: string, fields: LogFields) => Effect.logError(event, fields);
