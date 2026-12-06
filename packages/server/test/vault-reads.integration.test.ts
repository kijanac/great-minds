import { describe, expect, it } from "vitest";
import {
  id,
  currentFixture,
  writeVaultFile,
  api,
  asRecord,
  asPage,
  itemRecords,
  useReadEndpoints,
} from "./fixtures/read-endpoints.ts";

describe("vault reads", () => {
  useReadEndpoints();

  it("lists caller vaults with roles, API-key access, and pagination validation", async () => {
    const { aliceToken, aliceApiKey: rawKey } = currentFixture();
    const listed = await api("GET", "/vaults", aliceToken);
    expect(listed.status).toBe(200);
    const page = asPage(listed.body);
    const vaultItems = itemRecords(page);
    expect(page.pagination).toEqual({ limit: 50, offset: 0, total: 2 });
    expect(vaultItems.map((vault) => vault.id)).toEqual([id.vaultBeta, id.vaultAlpha]);
    expect(asRecord(listed.body).roles).toEqual({
      [id.vaultAlpha]: "owner",
      [id.vaultBeta]: "viewer",
    });

    const withApiKey = await api("GET", "/vaults?limit=1", rawKey);
    expect(withApiKey.status).toBe(200);
    expect(asPage(withApiKey.body).items).toHaveLength(1);

    const zero = await api("GET", "/vaults?limit=0", aliceToken);
    expect(zero.status).toBe(200);
    expect(asPage(zero.body)).toEqual({
      items: [],
      pagination: { limit: 0, offset: 0, total: 2 },
    });

    const cap = await api("GET", "/vaults?limit=200", aliceToken);
    expect(cap.status).toBe(200);
    expect(asPage(cap.body).pagination.limit).toBe(200);

    const pastEnd = await api("GET", "/vaults?offset=99", aliceToken);
    expect(pastEnd.status).toBe(200);
    expect(asPage(pastEnd.body)).toEqual({
      items: [],
      pagination: { limit: 50, offset: 99, total: 2 },
    });

    const overCap = await api("GET", "/vaults?limit=201", aliceToken);
    expect(overCap.status).toBe(422);
    expect(overCap.body).toMatchObject({ detail: "Invalid query parameters" });

    const unauthenticated = await api("GET", "/vaults");
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body).toMatchObject({ detail: "Invalid credentials" });
  });

  it("reads vault detail and collapses non-member and unknown vaults to 403", async () => {
    const { aliceToken, malloryToken } = currentFixture();
    const detail = await api("GET", `/vaults/${id.vaultAlpha}`, aliceToken);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      id: id.vaultAlpha,
      name: "Alpha Vault",
      role: "owner",
      member_count: 2,
      article_count: 3,
    });

    const viewerDetail = await api("GET", `/vaults/${id.vaultBeta}`, aliceToken);
    expect(viewerDetail.status).toBe(200);
    expect(asRecord(viewerDetail.body).role).toBe("viewer");

    const existingNotMine = await api("GET", `/vaults/${id.vaultAlpha}`, malloryToken);
    expect(existingNotMine.status).toBe(403);
    expect(existingNotMine.body).toMatchObject({ detail: "Not a member of this vault" });

    const unknown = await api("GET", `/vaults/${id.unknownVault}`, malloryToken);
    expect(unknown.status).toBe(403);
    expect(unknown.body).toMatchObject({ detail: "Not a member of this vault" });

    const unauthenticated = await api("GET", `/vaults/${id.vaultAlpha}`);
    expect(unauthenticated.status).toBe(401);
  });

  it("reads default vault config with member guard", async () => {
    const { bobToken, malloryToken } = currentFixture();
    const config = await api("GET", `/vaults/${id.vaultAlpha}/config`, bobToken);
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      thematic_hint: "",
      answer_instructions: "",
      kinds: ["person", "event", "organization", "concept"],
    });

    await writeVaultFile(
      id.vaultAlpha,
      "config.yaml",
      "thematic_hint: Prefer movement-level topics.\nkinds:\n  - movement\n  - debate\nweb_search: false\n",
    );
    const customConfig = await api("GET", `/vaults/${id.vaultAlpha}/config`, bobToken);
    expect(customConfig.status).toBe(200);
    expect(customConfig.body).toEqual({
      thematic_hint: "Prefer movement-level topics.",
      answer_instructions: "",
      kinds: ["movement", "debate"],
    });

    await writeVaultFile(id.vaultAlpha, "config.yaml", "thematic_hint: ''\nkinds: []\n");
    const emptyConfig = await api("GET", `/vaults/${id.vaultAlpha}/config`, bobToken);
    expect(emptyConfig.status).toBe(200);
    expect(emptyConfig.body).toEqual({
      thematic_hint: "",
      answer_instructions: "",
      kinds: ["person", "event", "organization", "concept"],
    });

    await writeVaultFile(id.vaultAlpha, "config.yaml", "thematic_hint:\nkinds:\n");
    const nullConfig = await api("GET", `/vaults/${id.vaultAlpha}/config`, bobToken);
    expect(nullConfig.status).toBe(200);
    expect(nullConfig.body).toEqual({
      thematic_hint: "",
      answer_instructions: "",
      kinds: ["person", "event", "organization", "concept"],
    });

    await writeVaultFile(id.vaultAlpha, "config.yaml", "kinds:\n  - movement\n");
    const partialConfig = await api("GET", `/vaults/${id.vaultAlpha}/config`, bobToken);
    expect(partialConfig.status).toBe(200);
    expect(partialConfig.body).toEqual({
      thematic_hint: "",
      answer_instructions: "",
      kinds: ["movement"],
    });

    await writeVaultFile(id.vaultAlpha, "config.yaml", "kinds: [movement\n");
    const malformedConfig = await api("GET", `/vaults/${id.vaultAlpha}/config`, bobToken);
    expect(malformedConfig.status).toBe(422);

    for (const [text, problem] of [
      ["- movement\n", "Expected object | null"],
      ["kinds: movement\n", 'Expected array | null\n  at ["kinds"]'],
      ["web_search: sometimes\n", 'Expected boolean | null\n  at ["web_search"]'],
      ["metadata:\n  region:\n    type: number\n", '"string" | "list"'],
    ] as const) {
      await writeVaultFile(id.vaultAlpha, "config.yaml", text);
      const invalid = await api("GET", `/vaults/${id.vaultAlpha}/config`, bobToken);
      expect(invalid.status).toBe(422);
      expect(invalid.body).toMatchObject({
        detail: expect.stringContaining(`This vault's config.yaml is invalid: `),
      });
      expect(JSON.stringify(invalid.body)).toContain(JSON.stringify(problem).slice(1, -1));
      const queried = await api("POST", `/vaults/${id.vaultAlpha}/raw/sources/query`, bobToken, {});
      expect(queried.status).toBe(422);
    }

    const nonMember = await api("GET", `/vaults/${id.vaultAlpha}/config`, malloryToken);
    expect(nonMember.status).toBe(403);
    expect(nonMember.body).toMatchObject({
      detail: "Only vault members can perform this action",
    });

    const unauthenticated = await api("GET", `/vaults/${id.vaultAlpha}/config`);
    expect(unauthenticated.status).toBe(401);
  });

  it("lists members only for owners with email sort and pagination validation", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const listed = await api("GET", `/vaults/${id.vaultAlpha}/members`, aliceToken);
    expect(listed.status).toBe(200);
    const page = asPage(listed.body);
    expect(page.pagination).toEqual({ limit: 50, offset: 0, total: 2 });
    expect(itemRecords(page)).toEqual([
      { user_id: id.alice, email: "alice@example.com", role: "owner" },
      { user_id: id.bob, email: "bob@example.com", role: "editor" },
    ]);

    const zero = await api("GET", `/vaults/${id.vaultAlpha}/members?limit=0`, aliceToken);
    expect(zero.status).toBe(200);
    expect(asPage(zero.body).pagination).toEqual({ limit: 0, offset: 0, total: 2 });
    expect(asPage(zero.body).items).toEqual([]);

    const pastEnd = await api("GET", `/vaults/${id.vaultAlpha}/members?offset=9`, aliceToken);
    expect(pastEnd.status).toBe(200);
    expect(asPage(pastEnd.body).items).toEqual([]);

    const cap = await api("GET", `/vaults/${id.vaultAlpha}/members?limit=200`, aliceToken);
    expect(cap.status).toBe(200);
    expect(asPage(cap.body).pagination.limit).toBe(200);

    const overCap = await api("GET", `/vaults/${id.vaultAlpha}/members?limit=201`, aliceToken);
    expect(overCap.status).toBe(422);

    const editorDenied = await api("GET", `/vaults/${id.vaultAlpha}/members`, bobToken);
    expect(editorDenied.status).toBe(403);
    expect(editorDenied.body).toMatchObject({
      detail: "Only vault owners can perform this action",
    });

    const unauthenticated = await api("GET", `/vaults/${id.vaultAlpha}/members`);
    expect(unauthenticated.status).toBe(401);
  });
});
