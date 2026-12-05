import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { WebSessionService } from "../src/accounts/web-sessions.ts";
import { issueSession } from "./fixtures/web-session.ts";
import {
  initialTime,
  currentState,
  runDb,
  api,
  asRecord,
  asString,
  asArray,
  latestCode,
  signIn,
  userByEmail,
  useAuth,
} from "./fixtures/auth.ts";

describe("browser sessions", () => {
  useAuth();

  it("ends a browser session after 14 unused days or 30 days in all, and on sign-out", async () => {
    const at = (days: number) =>
      currentState().clock.set(new Date(initialTime.getTime() + days * 24 * 60 * 60 * 1000));
    const active = await signIn("active@example.com");
    const idle = await signIn("idle@example.com");
    const me = (credential: string) => api("GET", "/auth/me", undefined, credential);

    at(13);
    expect((await me(active)).status).toBe(200);
    at(15);
    expect((await me(active)).status).toBe(200);
    const unused = await me(idle);
    expect(unused.status).toBe(401);
    expect(unused.body).toMatchObject({ detail: "Your session has ended. Sign in again." });
    at(28);
    expect((await me(active)).status).toBe(200);
    at(31);
    expect((await me(active)).status).toBe(401);
    expect(await runDb(Effect.flatMap(WebSessionService, (sessions) => sessions.purgeOnce()))).toBe(
      2,
    );

    const leaving = await signIn("leaving-browser@example.com");
    const out = await api("POST", "/auth/logout", undefined, leaving);
    expect(out.status).toBe(204);
    expect(out.cookies[0]).toMatch(/^gm_session=; Max-Age=0; Path=\//);
    expect((await me(leaving)).status).toBe(401);
  });

  it("lists signed-in browsers and signs others out only after a fresh confirmation", async () => {
    const first = await signIn("browsers@example.com");
    currentState().clock.set(new Date(initialTime.getTime() + 61 * 1000));
    const second = await signIn("browsers@example.com");
    const user = await userByEmail("browsers@example.com");
    const third = await runDb(issueSession(user.id));
    const stranger = await signIn("stranger-browser@example.com");

    const listed = asRecord((await api("GET", "/auth/sessions", undefined, second)).body);
    const sessions = asArray(listed.sessions).map(asRecord);
    expect(sessions).toHaveLength(3);
    expect(sessions.filter((session) => session.current)).toHaveLength(1);
    const firstId = String(
      sessions.find((session) => !session.current && session.browser !== "Test browser")?.id,
    );

    currentState().clock.set(new Date(initialTime.getTime() + 12 * 60 * 1000));
    const unconfirmed = await api("DELETE", `/auth/sessions/${firstId}`, undefined, second);
    expect(unconfirmed.status).toBe(403);
    expect(unconfirmed.body).toMatchObject({
      detail: "Confirm it's you first.",
    });
    expect((await api("DELETE", `/auth/sessions/${firstId}`, undefined, stranger)).status).toBe(
      403,
    );

    await api("POST", "/auth/request-code", { email: "browsers@example.com" });
    const wrong = await api("POST", "/auth/confirm/code", { code: "000000" }, second);
    expect(wrong.status).toBe(401);
    expect((await api("POST", "/auth/confirm/code", { code: latestCode() }, second)).status).toBe(
      204,
    );
    expect((await api("DELETE", `/auth/sessions/${firstId}`, undefined, second)).status).toBe(204);
    expect((await api("GET", "/auth/me", undefined, first)).status).toBe(401);
    expect((await api("POST", "/auth/sessions/sign-out-others", undefined, second)).status).toBe(
      204,
    );
    expect((await api("GET", "/auth/me", undefined, third)).status).toBe(401);
    expect((await api("GET", "/auth/me", undefined, stranger)).status).toBe(200);

    const key = asString(
      asRecord((await api("POST", "/auth/api-keys", { label: "script" }, second)).body).raw_key,
      "raw key",
    );
    expect((await api("GET", "/auth/sessions", undefined, key)).status).toBe(403);

    const mine = asArray(
      asRecord((await api("GET", "/auth/sessions", undefined, second)).body).sessions,
    );
    const signedOut = await api(
      "DELETE",
      `/auth/sessions/${String(asRecord(mine[0]).id)}`,
      undefined,
      second,
    );
    expect(signedOut.status).toBe(204);
    expect(signedOut.cookies[0]).toMatch(/^gm_session=; Max-Age=0/);
    expect((await api("GET", "/auth/me", undefined, second)).status).toBe(401);
  });

  it("authenticates protected routes with browser sessions and bearer API keys, refusing cross-site and missing credentials", async () => {
    const pair = await signIn("protected@example.com");

    const missing = await api("GET", "/auth/api-keys");
    expect(missing.status).toBe(401);
    expect(missing.body).toMatchObject({ detail: "Invalid credentials" });

    const create = await api("POST", "/auth/api-keys", { label: "automation" }, pair);
    expect(create.status).toBe(201);
    const created = asRecord(create.body);
    const rawKey = asString(created.raw_key, "raw_key");
    expect(rawKey.startsWith("gm_")).toBe(true);

    const withApiKey = await api("GET", "/vaults", undefined, rawKey);
    expect(withApiKey.status).toBe(200);

    const deleted = await api(
      "DELETE",
      `/auth/api-keys/${asString(created.id, "api key id")}`,
      undefined,
      pair,
    );
    expect(deleted.status).toBe(204);

    const withRevokedApiKey = await api("GET", "/vaults", undefined, rawKey);
    expect(withRevokedApiKey.status).toBe(401);
    expect(withRevokedApiKey.body).toMatchObject({ detail: "Invalid credentials" });

    const refusal = { detail: "This request didn't come from Great Minds, so it was refused." };
    for (const extra of [
      { origin: "https://elsewhere.example" },
      { "sec-fetch-site": "cross-site" },
    ] as Record<string, string>[]) {
      const crossSite = await api("POST", "/auth/api-keys", { label: "x" }, pair, extra);
      expect(crossSite.status).toBe(403);
      expect(crossSite.body).toMatchObject(refusal);
    }
    const sameOrigin = await api("POST", "/auth/api-keys", { label: "y" }, pair, {
      "sec-fetch-site": "same-origin",
      origin: "http://localhost:5173",
    });
    expect(sameOrigin.status).toBe(201);
    expect(
      (await api("GET", "/auth/api-keys", undefined, pair, { origin: "https://x.example" })).status,
    ).toBe(200);

    await api("POST", "/auth/request-code", { email: "forced@example.com" });
    const forced = await api(
      "POST",
      "/auth/verify-code",
      { email: "forced@example.com", code: latestCode() },
      undefined,
      { origin: "https://elsewhere.example" },
    );
    expect(forced.status).toBe(403);
    expect(forced.cookies).toEqual([]);
  });
});
