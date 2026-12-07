import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { randomUUID } from "node:crypto";

import {
  type AccountDatabase,
  compileIntents,
  pipelineRuns,
  type VaultFiles,
  vaultMemberships,
  vaults,
} from "@great-minds/database";
import { Uuid } from "@great-minds/domain";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { beforeEach, describe, expect, it } from "vitest";

import { TestDatabaseLive } from "./fixtures/reply-history-database.ts";
import { testDb } from "./fixtures/test-db.ts";
import { waitForExit, waitForOutput } from "./fixtures/runner-process.ts";

const runnerPath = fileURLToPath(new URL("./fixtures/compile-resume-runner.ts", import.meta.url));
const ids = {
  user: Uuid.make("30000000-0000-4000-8000-000000000001"),
  vault: Uuid.make("30000000-0000-4000-8000-000000000002"),
  resumeIntent: Uuid.make("30000000-0000-4000-8000-000000000003"),
  resumeRun: Uuid.make("30000000-0000-4000-8000-000000000004"),
  cancelIntent: Uuid.make("30000000-0000-4000-8000-000000000005"),
  cancelRun: Uuid.make("30000000-0000-4000-8000-000000000006"),
};

const databaseUrl = () => {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value.length === 0) throw new Error("DATABASE_URL is required");
  return value;
};
const runSql = <A>(
  effect: Effect.Effect<A, unknown, SqlClient.SqlClient | AccountDatabase | VaultFiles>,
) => Effect.runPromise(effect.pipe(Effect.provide(TestDatabaseLive)));

const seedRun = (runId: Uuid, intentId: Uuid) =>
  runSql(
    Effect.gen(function* () {
      const db = (yield* testDb).vault(ids.vault);
      yield* db.write((d) =>
        d.insert(pipelineRuns).values({
          id: runId,
          trigger: "manual",
          status: "pending",
          currentPhase: "",
          compileIntentId: intentId,
        }),
      );
      yield* db.write((d) =>
        d.insert(compileIntents).values({ id: intentId, pipelineRunId: runId }),
      );
    }),
  );

const runRow = (runId: Uuid) =>
  runSql(
    Effect.flatMap(testDb, (db) =>
      db
        .vault(ids.vault)
        .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId))),
    ),
  );

const indexJournaled = async () => {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const [row] = await runSql(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql<{ replies: number }>`
          select count(*) as replies from cluster_messages m
          join cluster_replies r on r.request_id = m.id and r.kind = 0
          where m.tag = 'activity' and m.payload like '%compile-phase-index%'`,
      ),
    );
    if (Number(row?.replies ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("index phase result was never journaled");
};

const start = (
  mode: "pause" | "resume" | "cancel",
  intentId: string,
  runId: string,
  markerDir: string,
) =>
  spawn(
    process.execPath,
    ["--experimental-strip-types", runnerPath, mode, intentId, ids.vault, runId, markerDir],
    {
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl(),
        JWT_SECRET: "compile-resume-secret",
        DATA_DIR: markerDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

describe("M4.3a compile workflow durability", () => {
  beforeEach(async () => {
    await runSql(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        for (const table of ["cluster_messages", "cluster_replies", "cluster_migrations"]) {
          yield* sql.unsafe(`drop table if exists ${table}`);
        }
        const db = yield* testDb;
        yield* db.reset;
        yield* sql`insert into users(id,email) values (${ids.user},'compile-resume@example.com')`;
        yield* db.vault(ids.vault).transaction((tx) =>
          Effect.gen(function* () {
            yield* tx
              .insert(vaults)
              .values({ id: ids.vault, name: "Compile Resume", ownerId: ids.user });
            yield* tx.insert(vaultMemberships).values({
              id: Uuid.make(randomUUID()),
              userId: ids.user,
              role: "EDITOR",
            });
          }),
        );
      }),
    );
  });

  it("SIGKILL resume journals the finished phases, including one that ran alongside another", async () => {
    await seedRun(ids.resumeRun, ids.resumeIntent);
    const markerDir = await mkdtemp(join(tmpdir(), "gm-compile-resume-"));
    try {
      const first = start("pause", ids.resumeIntent, ids.resumeRun, markerDir);
      const firstOutput = await waitForOutput(first, [
        "COMPILE extract started",
        "COMPILE index executed",
      ]);
      expect(firstOutput).toContain("COMPILE ingest executed");
      await indexJournaled();
      first.kill("SIGKILL");
      await new Promise<void>((resolve) => first.once("exit", () => resolve()));

      const second = start("resume", ids.resumeIntent, ids.resumeRun, markerDir);
      const resumed = await waitForExit(second, 30_000);
      expect(resumed.code).toBe(0);
      expect(resumed.output).not.toContain("COMPILE ingest executed");
      expect(resumed.output).not.toContain("COMPILE index executed");
      expect(resumed.output).toContain("COMPILE extract started");
      expect(resumed.output).toContain("COMPILE result=Failure");
      expect(
        (await readdir(markerDir)).filter((entry) => entry === "ingest" || entry === "index"),
      ).toHaveLength(2);
      const failureJson = /COMPILE failure=(\{.*\})/.exec(resumed.output)?.[1];
      expect(failureJson).toBeDefined();
      expect(JSON.parse(failureJson ?? "{}") as unknown).toEqual({
        _tag: "CompilePhaseFailed",
        phase: "extract",
        errorType: "ResumeSeam",
        message: "resume seam",
      });
      const [row] = await runRow(ids.resumeRun);
      expect({ current_phase: row?.currentPhase, error: row?.error }).toEqual({
        current_phase: "extract",
        error: "resume seam",
      });
    } finally {
      await rm(markerDir, { recursive: true, force: true });
    }
  }, 60_000);

  it("cancellation interrupts a mid-phase workflow and cancelled remains terminal", async () => {
    await seedRun(ids.cancelRun, ids.cancelIntent);
    const markerDir = await mkdtemp(join(tmpdir(), "gm-compile-cancel-"));
    try {
      const runner = start("cancel", ids.cancelIntent, ids.cancelRun, markerDir);
      const result = await waitForExit(runner, 30_000);
      expect(result.code).toBe(0);
      expect(result.output).toContain("COMPILE extract started");
      expect(result.output).toContain("COMPILE cancelled execution=");
      const [row] = await runRow(ids.cancelRun);
      expect(row?.status).toBe("cancelled");
    } finally {
      await rm(markerDir, { recursive: true, force: true });
    }
  }, 60_000);
});
