import assert from "node:assert";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

type Options = {
  readonly file: string;
  readonly readonly: boolean;
  readonly extensions: readonly string[];
  readonly setup: readonly string[];
};

type Request = {
  readonly id: number;
  readonly sql: string;
  readonly params: readonly SQLInputValue[];
  readonly mode: "all" | "raw" | "values";
  readonly prepared: boolean;
};

const options: Options = workerData;
const port = parentPort;
assert(port !== null, "sqlite-worker.ts must run as a worker thread");

const field = (error: unknown, key: string): unknown =>
  typeof error === "object" && error !== null ? Reflect.get(error, key) : undefined;

const describe = (error: unknown) => ({
  message: String(field(error, "message") ?? error),
  code: field(error, "code"),
  errcode: field(error, "errcode"),
  errstr: field(error, "errstr"),
});

const pendingKeys = new Set<string>();
let db: DatabaseSync;

const flushKeys = (sql: string) => {
  if (pendingKeys.size === 0 || db.isTransaction) return;
  if (!/^\s*rollback\s*(;|$)/i.test(sql)) port.postMessage({ notify: [...pendingKeys] });
  pendingKeys.clear();
};

try {
  db = new DatabaseSync(options.file, { readOnly: options.readonly, allowExtension: true });
  for (const extension of options.extensions) db.loadExtension(extension);
  db.enableLoadExtension(false);
  db.function("now", () => new Date().toISOString());
  db.function("notify_progress", (key) => {
    pendingKeys.add(String(key));
    return null;
  });
  db.function("lower", { deterministic: true }, (value) =>
    value === null || value instanceof Uint8Array ? value : String(value).toLowerCase(),
  );
  db.exec("PRAGMA busy_timeout = 5000");
  if (!options.readonly) {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = FULL");
  }
  for (const statement of options.setup) db.exec(statement);
  port.postMessage({ ready: true });
} catch (error) {
  port.postMessage({ ready: false, error: describe(error) });
}

const cache = new Map<string, StatementSync>();
const cached = (sql: string) => {
  const found = cache.get(sql);
  if (found !== undefined) return found;
  const statement = db.prepare(sql);
  const oldest = cache.keys().next();
  if (cache.size >= 200 && !oldest.done) cache.delete(oldest.value);
  cache.set(sql, statement);
  return statement;
};

const execute = ({ sql, params, mode, prepared }: Request) => {
  const statement = prepared ? cached(sql) : db.prepare(sql);
  if (mode === "values") {
    statement.setReturnArrays(true);
    try {
      return statement.all(...params);
    } finally {
      statement.setReturnArrays(false);
    }
  }
  if (mode === "raw" && statement.columns().length === 0) {
    statement.setReadBigInts(true);
    try {
      const outcome = statement.run(...params);
      const rowid = Number(outcome.lastInsertRowid);
      return {
        changes: Number(outcome.changes),
        lastInsertRowid: Number.isSafeInteger(rowid) ? rowid : String(outcome.lastInsertRowid),
      };
    } finally {
      statement.setReadBigInts(false);
    }
  }
  return statement.all(...params);
};

port.on("message", (request: Request | { readonly close: true }) => {
  if ("close" in request) {
    db.close();
    port.close();
    return;
  }
  try {
    const result = execute(request);
    flushKeys(request.sql);
    port.postMessage({ id: request.id, ok: true, result });
  } catch (error) {
    flushKeys(request.sql);
    port.postMessage({ id: request.id, ok: false, error: describe(error) });
  }
});
