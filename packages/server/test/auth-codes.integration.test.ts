import { authCodes, webSessions } from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { Email } from "@great-minds/domain";
import { desc, eq } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { AuthService } from "../src/accounts/auth.ts";
import {
  initialTime,
  currentState,
  runDb,
  api,
  raceCredential,
  rawApi,
  asRecord,
  sessionFrom,
  latestCode,
  firstRow,
  userByEmail,
  ownedVaults,
  useAuth,
} from "./fixtures/auth.ts";

describe("email sign-in codes", () => {
  useAuth();

  it("requests codes, normalizes email, stores only hashes, invalidates older codes, and validates email input", async () => {
    const invalid = await api("POST", "/auth/request-code", { email: "not-email" });
    expect(invalid.status).toBe(422);
    expect(invalid.body).toMatchObject({ detail: "Invalid request body" });

    const oversizedEmail = `${"a".repeat(309)}@example.com`;
    const oversized = await api("POST", "/auth/request-code", { email: oversizedEmail });
    expect(oversized.status).toBe(422);
    expect(oversized.body).toMatchObject({ detail: "Invalid request body" });

    const first = await api("POST", "/auth/request-code", { email: "Person@Example.COM" });
    expect(first.status).toBe(204);
    const firstCode = latestCode();

    currentState().clock.set(new Date(initialTime.getTime() + 61 * 1000));
    const second = await api("POST", "/auth/request-code", { email: "person@example.com" });
    expect(second.status).toBe(204);
    const secondCode = latestCode();
    expect(secondCode).toMatch(/^\d{6}$/);

    const rows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account
          .query((d) =>
            d
              .select()
              .from(authCodes)
              .where(eq(authCodes.email, Email.make("person@example.com")))
              .orderBy(desc(authCodes.createdAt)),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(rows).toHaveLength(2);
    const newest = firstRow(rows, "newest auth code");
    const older = rows[1];
    if (older === undefined) {
      throw new Error("expected older auth code");
    }
    expect(newest.codeHash).not.toBe(secondCode);
    expect(newest.codeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(older.codeHash).not.toBe(firstCode);
    expect(older.used).toBe(true);
  });

  it("refuses to send a code when email is not set up, keeping earlier codes valid", async () => {
    const first = await api("POST", "/auth/request-code", { email: "person@example.com" });
    expect(first.status).toBe(204);
    const code = latestCode();

    currentState().mailer.settings.configured = false;
    currentState().clock.set(new Date(initialTime.getTime() + 61 * 1000));
    const refused = await api("POST", "/auth/request-code", { email: "person@example.com" });
    expect(refused.status).toBe(503);
    expect(refused.body).toMatchObject({ _tag: "ServiceUnavailable" });

    const verified = await api("POST", "/auth/verify-code", { email: "person@example.com", code });
    expect(verified.status).toBe(204);
  });

  it("reports email sign-in as unavailable and accepts a code issued on the server", async () => {
    expect((await api("GET", "/auth/methods")).body).toEqual({
      codes: true,
      email: true,
      passkey: true,
      oidc: null,
    });
    currentState().mailer.settings.configured = false;
    expect((await api("GET", "/auth/methods")).body).toEqual({
      codes: true,
      email: false,
      passkey: true,
      oidc: null,
    });

    const email = Schema.decodeUnknownSync(Email)("operator@example.com");
    const code = await runDb(Effect.flatMap(AuthService, (auth) => auth.issueSignInCode(email)));
    expect(currentState().mailer.sent).toHaveLength(0);
    const verified = await api("POST", "/auth/verify-code", {
      email: "operator@example.com",
      code,
    });
    expect(verified.status).toBe(204);
    const reused = await api("POST", "/auth/verify-code", { email: "operator@example.com", code });
    expect(reused.status).toBe(401);
  });

  it("mounts auth only under /v1 and preserves framework wrong-method behavior", async () => {
    const root = await rawApi("GET", "/");
    expect(root.status).toBe(200);
    expect(root.body).toEqual({ status: "ok" });

    const rootHead = await rawApi("HEAD", "/");
    expect(rootHead.status).toBe(200);
    expect(rootHead.text).toBe("");

    const health = await rawApi("GET", "/health");
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: "ok" });

    const unprefixed = await rawApi("POST", "/auth/request-code", {
      email: "mount@example.com",
    });
    expect(unprefixed.status).toBe(404);

    const wrongMethod = await rawApi("GET", "/v1/auth/request-code");
    expect(wrongMethod.status).toBe(404);
  });

  it("verifies codes, creates users and default vaults, and rejects wrong, used, and expired codes", async () => {
    await api("POST", "/auth/request-code", { email: "login@example.com" });
    const code = latestCode();
    const wrongCode = code === "000000" ? "999999" : "000000";
    const wrong = await api("POST", "/auth/verify-code", {
      email: "login@example.com",
      code: wrongCode,
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toMatchObject({ detail: "Incorrect code. 4 attempts left." });

    const verify = await api("POST", "/auth/verify-code", {
      email: "LOGIN@example.com",
      code,
    });
    expect(verify.status).toBe(204);
    expect(verify.text).toBe("");
    const [cookie] = verify.cookies;
    expect(cookie).toMatch(/^gm_session=[A-Za-z0-9_-]{43}; /);
    expect(cookie).toContain("Max-Age=2592000");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).not.toContain("Secure");
    const me = await api("GET", "/auth/me", undefined, sessionFrom(verify));
    expect(me.body).toMatchObject({ email: "login@example.com", key: null });

    const reuse = await api("POST", "/auth/verify-code", {
      email: "login@example.com",
      code,
    });
    expect(reuse.status).toBe(401);
    expect(reuse.body).toMatchObject({ detail: "Invalid or expired code" });

    const user = await userByEmail("login@example.com");
    const userVaults = await ownedVaults(user.id);
    expect(userVaults).toHaveLength(1);
    expect(firstRow(userVaults, "default vault").name).toBe("login@example.com's vault");

    await api("POST", "/auth/request-code", { email: "expired@example.com" });
    const expiredCode = latestCode();
    currentState().clock.set(new Date(initialTime.getTime() + 11 * 60 * 1000));
    const expired = await api("POST", "/auth/verify-code", {
      email: "expired@example.com",
      code: expiredCode,
    });
    expect(expired.status).toBe(401);
    expect(expired.body).toMatchObject({ detail: "Invalid or expired code" });
  });

  it("invalidates a sign-in code after five wrong guesses", async () => {
    const email = "guesses@example.com";
    await api("POST", "/auth/request-code", { email });
    const code = latestCode();
    const wrongCode = code === "000000" ? "999999" : "000000";
    const details: unknown[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const wrong = await api("POST", "/auth/verify-code", { email, code: wrongCode });
      expect(wrong.status).toBe(401);
      details.push(asRecord(wrong.body).detail);
    }
    expect(details).toEqual([
      "Incorrect code. 4 attempts left.",
      "Incorrect code. 3 attempts left.",
      "Incorrect code. 2 attempts left.",
      "Incorrect code. 1 attempt left.",
      "Too many incorrect attempts. Request a new code.",
    ]);

    const correctAfterLimit = await api("POST", "/auth/verify-code", { email, code });
    expect(correctAfterLimit.status).toBe(401);
    expect(correctAfterLimit.body).toMatchObject({ detail: "Invalid or expired code" });
  });

  it("limits sign-in codes per email and per network, then purges expired requests", async () => {
    const at = (seconds: number) =>
      currentState().clock.set(new Date(initialTime.getTime() + seconds * 1000));
    const request = async (email: string) => {
      const response = await fetch(`${currentState().started.url}/v1/auth/request-code`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const text = await response.text();
      return {
        status: response.status,
        retryAfter: response.headers.get("retry-after"),
        body: text === "" ? undefined : (JSON.parse(text) as unknown),
      };
    };

    expect((await request("limits@example.com")).status).toBe(204);
    const resend = await request("limits@example.com");
    expect(resend).toMatchObject({
      status: 429,
      retryAfter: "60",
      body: {
        _tag: "TooManyRequests",
        detail: "A code was just sent. You can request another in 1 minute.",
        retry_after_seconds: 60,
      },
    });

    for (let send = 1; send < 10; send += 1) {
      at(send * 61);
      expect((await request("limits@example.com")).status).toBe(204);
    }
    at(10 * 61);
    const perEmail = await request("limits@example.com");
    expect(perEmail.status).toBe(429);
    expect(perEmail.body).toMatchObject({
      detail: "Too many sign-in codes were requested for this email. Try again in 24 hours.",
    });

    for (let other = 0; other < 20; other += 1) {
      expect((await request(`network-${other}@example.com`)).status).toBe(204);
    }
    const perNetwork = await request("one-more@example.com");
    expect(perNetwork.status).toBe(429);
    expect(perNetwork.body).toMatchObject({
      detail: "Too many sign-in codes were requested from this network. Try again in 50 minutes.",
    });
    expect(currentState().mailer.sent).toHaveLength(30);

    at(25 * 60 * 60);
    const purged = await runDb(Effect.flatMap(AuthService, (auth) => auth.purgeSignInCodesOnce()));
    expect(purged).toBe(30);
    expect((await request("limits@example.com")).status).toBe(204);
  });

  it("consumes a code once under contended HTTP requests", async () => {
    const email = "concurrent@example.com";
    await api("POST", "/auth/request-code", { email });
    const code = latestCode();
    const responses = await raceCredential(() => api("POST", "/auth/verify-code", { email, code }));
    expect(responses.map((response) => response.status).sort()).toEqual([204, 401]);
    const remaining = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account.query((d) => d.select().from(webSessions));
      }),
    );
    expect(remaining).toHaveLength(1);
  });

  it("rejects a malformed verify-code body", async () => {
    const malformedVerify = await api("POST", "/auth/verify-code", {
      email: "malformed@example.com",
    });
    expect(malformedVerify.status).toBe(422);
    expect(malformedVerify.body).toMatchObject({ detail: "Invalid request body" });
  });

  it("answers CORS preflight and echoes an allowed origin, rejecting others", async () => {
    const base = currentState().started.url;
    const allowed = "http://localhost:5173";

    const preflight = await fetch(`${base}/v1/auth/request-code`, {
      method: "OPTIONS",
      headers: {
        origin: allowed,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type,authorization",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(allowed);
    expect(preflight.headers.get("access-control-allow-headers")?.toLowerCase()).toContain(
      "authorization",
    );

    const actual = await fetch(`${base}/v1/auth/request-code`, {
      method: "POST",
      headers: { origin: allowed, "content-type": "application/json" },
      body: JSON.stringify({ email: "cors@example.com" }),
    });
    expect(actual.headers.get("access-control-allow-origin")).toBe(allowed);

    // A disallowed origin must never be echoed back as allowed. With a single
    // configured origin the middleware emits that origin statically, so the
    // browser-enforced boundary is "the response never grants the evil origin
    // itself" rather than "no header at all".
    const rejected = await fetch(`${base}/v1/auth/request-code`, {
      method: "OPTIONS",
      headers: { origin: "https://evil.example.com", "access-control-request-method": "POST" },
    });
    expect(rejected.headers.get("access-control-allow-origin")).not.toBe(
      "https://evil.example.com",
    );
  });
});
