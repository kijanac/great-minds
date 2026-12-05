import { describe, it } from "node:test";

import { RuleTester } from "oxlint/plugins-dev";

import plugin from "./boundary-plugin.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

type LibraryRule = Parameters<InstanceType<typeof RuleTester>["run"]>[1];
const asLibraryRule = (rule: (typeof plugin.rules)[string]) => rule as unknown as LibraryRule;

tester.run(
  "boundary/no-alternate-key-probing",
  asLibraryRule(plugin.rules["no-alternate-key-probing"]!),
  {
    valid: [
      'for (const key of ["a", "b"]) { console.log(key); }',
      'for (const key of ["a"]) { record[key]; }',
      "for (const key of keys) { record[key]; }",
      "for (const item of [1, 2]) { record[item]; }",
      'const record = {}; for (const key of ["a", "b"]) { other["fixed"]; }',
    ],
    invalid: [
      {
        code: 'for (const key of ["total_cost", "cost", "cost_usd"]) { const v = record[key]; if (v !== undefined) break; }',
        errors: 1,
      },
      {
        code: 'for (const spelling of ["a", "b"]) { if (use(record[spelling])) return; }',
        errors: 1,
      },
    ],
  },
);

tester.run(
  "boundary/no-unknown-record-cast",
  asLibraryRule(plugin.rules["no-unknown-record-cast"]!),
  {
    valid: [
      "const a = value as Record<string, string>;",
      "const a = value as Record<number, unknown>;",
      "const a: Record<string, unknown> = {};",
      "const a = value as SomethingElse<string, unknown>;",
    ],
    invalid: [
      { code: "const a = value as Record<string, unknown>;", errors: 1 },
      { code: "const a = {} as Record<string, unknown>;", errors: 1 },
      { code: "const a = { ...value } as Record<string, unknown>;", errors: 1 },
      { code: "const a = { seeded: value } as Record<string, unknown>;", errors: 1 },
      { code: "const b = (json as Record<string, unknown>).field;", errors: 1 },
    ],
  },
);

const serverFile = (path: string) => `/repo/packages/server/src/${path}`;

tester.run("boundary/server-module-layers", asLibraryRule(plugin.rules["server-module-layers"]!), {
  valid: [
    { code: 'import { a } from "../platform/clock.ts";', filename: serverFile("vaults/vaults.ts") },
    {
      code: 'import { a } from "./history/store.ts";',
      filename: serverFile("conversations/replies.ts"),
    },
    {
      code: 'import { a } from "../../library/search.ts";',
      filename: serverFile("conversations/research/tool.ts"),
    },
    { code: 'import { a } from "./update/jobs.ts";', filename: serverFile("mcp.ts") },
    {
      code: 'import { a } from "../../sources/ingest.ts";',
      filename: serverFile("http/handlers/ingest.ts"),
    },
    { code: 'import { a } from "effect";', filename: serverFile("platform/clock.ts") },
    {
      code: 'import { a } from "../src/update/jobs.ts";',
      filename: "/repo/packages/server/test/a.test.ts",
    },
  ],
  invalid: [
    {
      code: 'import { a } from "../vaults/vaults.ts";',
      filename: serverFile("platform/storage.ts"),
      errors: 1,
    },
    {
      code: 'import { a } from "../update/jobs.ts";',
      filename: serverFile("sources/ingest.ts"),
      errors: 1,
    },
    {
      code: 'import type { a } from "../conversations/replies.ts";',
      filename: serverFile("update/jobs.ts"),
      errors: 1,
    },
    {
      code: 'import { a } from "../deletion.ts";',
      filename: serverFile("vaults/vaults.ts"),
      errors: 1,
    },
    {
      code: 'import { a } from "../../http/handler.ts";',
      filename: serverFile("conversations/research/tool.ts"),
      errors: 1,
    },
  ],
});

tester.run(
  "boundary/no-ambient-time-or-randomness",
  asLibraryRule(plugin.rules["no-ambient-time-or-randomness"]!),
  {
    valid: [
      { code: "const now = yield* clock.now;", filename: serverFile("accounts/auth.ts") },
      { code: "new Date(row.createdAt);", filename: serverFile("accounts/auth.ts") },
      { code: "randomBytes(12);", filename: serverFile("platform/crypto.ts") },
      { code: "Date.now();", filename: "/repo/packages/server/test/a.test.ts" },
    ],
    invalid: [
      { code: "Date.now();", filename: serverFile("conversations/replies.ts"), errors: 1 },
      { code: "new Date();", filename: serverFile("conversations/replies.ts"), errors: 1 },
      { code: "newUuid();", filename: serverFile("sources/ingest.ts"), errors: 1 },
      { code: "randomUUID();", filename: serverFile("library/search.ts"), errors: 1 },
      { code: "crypto.randomUUID();", filename: serverFile("mcp.ts"), errors: 1 },
      { code: "Math.random();", filename: serverFile("update/jobs.ts"), errors: 1 },
    ],
  },
);
