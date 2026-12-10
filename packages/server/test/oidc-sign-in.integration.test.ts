import { Email } from "@great-minds/domain";
import { Effect, Option, Redacted, Schema } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AuthService } from "../src/accounts/auth.ts";
import { Oidc } from "../src/accounts/oidc.ts";
import { authHeaders, sessionCredential } from "./fixtures/web-session.ts";
import { type IssuerPerson, startOidcIssuer } from "./fixtures/oidc-issuer.ts";
import {
  currentState,
  runDb,
  resetDatabase,
  api,
  asRecord,
  asString,
  asArray,
  startTestState,
  stopTestState,
  elapse,
  ownedVaults,
  userByEmail,
  uuid,
} from "./fixtures/auth.ts";

describe("OIDC sign-in", () => {
  const clientId = "great-minds-test";
  const clientSecret = "oidc-test_secret.v2";
  let issuer: Awaited<ReturnType<typeof startOidcIssuer>>;

  beforeAll(async () => {
    issuer = await startOidcIssuer(clientId, clientSecret);
    await startTestState((config) => ({
      ...config,
      signInMethods: new Set(["oidc"] as const),
      oidc: Option.some({
        issuer: new URL(issuer.issuer),
        clientId,
        clientSecret: Redacted.make(clientSecret),
        name: "Vanguard",
        scopes: ["member_profile:read"],
        recheck: Option.some({ url: new URL(`${issuer.issuer}/me`), seconds: 900 }),
      }),
    }));
  });

  beforeEach(async () => {
    issuer.authorizeRequests.length = 0;
    await resetDatabase();
  });

  afterAll(async () => {
    await stopTestState();
    await issuer.close();
  });

  const cookieValue = (cookies: readonly string[], name: string) =>
    cookies
      .find((line) => line.startsWith(`${name}=`))
      ?.slice(name.length + 1)
      .split(";")[0];

  const viaOidc = async (person: IssuerPerson, query = "", credential?: string) => {
    issuer.signInAs(person);
    const base = currentState().started.url;
    const start = await fetch(`${base}/v1/auth/oidc/start${query}`, {
      redirect: "manual",
      headers: credential === undefined ? {} : authHeaders(credential),
    });
    expect(start.status).toBe(303);
    const pending = cookieValue(start.headers.getSetCookie(), "gm_oidc");
    const authorize = await fetch(start.headers.get("location") ?? "", { redirect: "manual" });
    const back = new URL(authorize.headers.get("location") ?? "");
    const callback = await fetch(`${base}${back.pathname}${back.search}`, {
      redirect: "manual",
      headers: pending === undefined ? {} : { cookie: `gm_oidc=${pending}` },
    });
    const session = cookieValue(callback.headers.getSetCookie(), "gm_session");
    return {
      status: callback.status,
      location: callback.headers.get("location") ?? "",
      session: session === undefined || session === "" ? undefined : sessionCredential(session),
    };
  };

  const makeAdmin = async (email: string) => {
    const userId = await runDb(
      Effect.gen(function* () {
        const auth = yield* AuthService;
        const id = yield* auth.ensureUser(Schema.decodeUnknownSync(Email)(email));
        yield* auth.setAdmin(id, true);
        return id;
      }),
    );
    const signedIn = await viaOidc({ sub: "admin-sub", email, name: "Admin" });
    expect(signedIn.session).toBeDefined();
    return { userId, session: signedIn.session! };
  };

  const accessList = async (session: string) =>
    asArray((await api("GET", "/auth/access", undefined, session)).body).map(asRecord);

  const accessEntry = async (name: string, session: string) => {
    const entry = (await accessList(session)).find((candidate) => candidate.name === name);
    if (entry === undefined) throw new Error(`Missing request for ${name}`);
    return entry;
  };

  const approve = async (name: string, session: string) => {
    const pending = await accessEntry(name, session);
    expect(
      (await api("POST", `/auth/access/${pending.id}`, { access: "granted" }, session)).status,
    ).toBe(204);
    const granted = await accessEntry(name, session);
    expect(granted.access).toBe("granted");
    return uuid(granted.user_id);
  };

  const signInApproved = async (person: IssuerPerson & { name: string }, adminSession: string) => {
    await viaOidc(person);
    await approve(person.name, adminSession);
    return viaOidc(person);
  };

  it("offers only the configured provider and refuses email codes and passkeys", async () => {
    expect((await api("GET", "/auth/methods")).body).toEqual({
      codes: false,
      email: false,
      passkey: false,
      oidc: { name: "Vanguard" },
    });
    expect((await api("POST", "/auth/request-code", { email: "a@example.com" })).status).toBe(503);
    expect(
      (await api("POST", "/auth/verify-code", { email: "a@example.com", code: "123456" })).status,
    ).toBe(403);
  });

  it("requires approval even for a pre-created account, then grants model use without sponsorship", async () => {
    const admin = await makeAdmin("admin@example.com");
    const existing = await runDb(
      Effect.flatMap(AuthService, (auth) => auth.ensureUser(Email.make("member@example.com"))),
    );
    const [vault] = await ownedVaults(admin.userId);
    const path = `/vaults/${vault?.id}`;
    const person = { sub: "member-sub", email: "Member@Example.com", name: "Member" };
    const waiting = await viaOidc(person);
    expect(waiting.location).toBe("http://localhost:5173/login?access=pending");
    expect(waiting.session).toBeUndefined();
    expect(
      (await api("GET", `${path}/member-candidates`, undefined, admin.session)).body,
    ).toMatchObject({ items: [] });
    expect(
      (await api("POST", `${path}/members`, { email: person.email, role: "viewer" }, admin.session))
        .status,
    ).toBe(422);
    expect(
      (await api("POST", `${path}/members`, { user_id: existing, role: "viewer" }, admin.session))
        .status,
    ).toBe(400);

    expect(await approve("Member", admin.session)).toBe(existing);
    expect(
      (await api("GET", `${path}/member-candidates`, undefined, admin.session)).body,
    ).toMatchObject({
      items: [{ user_id: existing, name: "Member" }],
    });
    expect(
      (await api("POST", `${path}/members`, { user_id: existing, role: "viewer" }, admin.session))
        .status,
    ).toBe(201);
    expect(
      (await api("GET", `${path}/member-candidates`, undefined, admin.session)).body,
    ).toMatchObject({ items: [] });

    const signedIn = await viaOidc(person);
    expect(signedIn.location).toBe("http://localhost:5173/");
    expect((await api("GET", "/auth/me", undefined, signedIn.session)).body).toMatchObject({
      user_id: existing,
      admin: false,
      can_use_models: true,
    });
    expect((await userByEmail("member@example.com")).sponsored).toBe(false);
    expect((await api("GET", `${path}/search?q=%20`, undefined, signedIn.session)).status).toBe(
      200,
    );
    const [memberVault] = await ownedVaults(existing);
    const other = `/vaults/${memberVault?.id}`;
    expect((await api("GET", `${other}/member-candidates`, undefined, admin.session)).status).toBe(
      403,
    );
    expect(
      (
        await api(
          "POST",
          `${other}/members`,
          { user_id: admin.userId, role: "viewer" },
          admin.session,
        )
      ).status,
    ).toBe(403);
    expect(
      (await api("DELETE", `${path}/members/${existing}`, undefined, admin.session)).status,
    ).toBe(204);
    expect((await api("GET", path, undefined, signedIn.session)).status).toBe(403);

    const again = await viaOidc({ sub: person.sub, email: "renamed@example.com" });
    expect((await api("GET", "/auth/me", undefined, again.session)).body).toMatchObject({
      user_id: existing,
      can_use_models: true,
    });
    const collision = await viaOidc({
      sub: "second-sub",
      email: person.email,
      name: "Another Member",
    });
    expect(collision.session).toBeUndefined();
    expect(await approve("Another Member", admin.session)).not.toBe(existing);
  });

  it("holds unknown people and unverified emails until an admin grants them", async () => {
    await runDb(
      Effect.flatMap(AuthService, (auth) =>
        auth.ensureUser(Schema.decodeUnknownSync(Email)("victim@example.com")),
      ),
    );
    const admin = await makeAdmin("admin@example.com");

    const spoof = await viaOidc({
      sub: "spoof-sub",
      email: "victim@example.com",
      emailVerified: false,
      name: "Not Victim",
    });
    expect(spoof.location).toBe("http://localhost:5173/login?access=pending");
    expect(spoof.session).toBeUndefined();

    const stranger = await viaOidc({
      sub: "new-sub",
      email: "new@example.com",
      name: "New Person",
    });
    expect(stranger.location).toBe("http://localhost:5173/login?access=pending");

    const plain = await signInApproved(
      { sub: "plain-sub", email: "plain@example.com", name: "plain" },
      admin.session,
    );
    expect(plain.session).toBeDefined();
    expect((await api("GET", "/auth/access", undefined, plain.session)).status).toBe(403);

    const listed = await accessList(admin.session);
    expect(listed.slice(0, 2).map((entry) => entry.access)).toEqual(["pending", "pending"]);
    expect(
      listed
        .map((entry) => [entry.name, entry.access])
        .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
      ["Admin", "granted"],
      ["New Person", "pending"],
      ["Not Victim", "pending"],
      ["plain", "granted"],
    ]);
    expect(listed.find((entry) => entry.name === "Not Victim")?.email).toBeNull();

    const person = await approve("New Person", admin.session);
    expect(await ownedVaults(person)).toEqual([]);
    const granted = await viaOidc({ sub: "new-sub", email: "new@example.com", name: "New Person" });
    expect(await ownedVaults(person)).toHaveLength(1);
    expect(granted.session).toBeDefined();
    expect(asRecord((await api("GET", "/auth/me", undefined, granted.session)).body).email).toBe(
      "new@example.com",
    );

    const self = String(listed.find((entry) => entry.name === "Admin")?.id);
    expect(
      (await api("POST", `/auth/access/${self}`, { access: "denied" }, admin.session)).status,
    ).toBe(403);
  });

  it("changes the server admin role for approved accounts without changing vault grants or sign-in", async () => {
    const admin = await makeAdmin("admin@example.com");
    const person = { sub: "member-sub", email: "member@example.com", name: "Member" };
    await viaOidc(person);
    const entry = await accessEntry(person.name, admin.session);
    const path = `/auth/access/${entry.id}`;
    const promote = { admin: true };
    const demote = { admin: false };
    expect((await api("PATCH", path, promote, admin.session)).status).toBe(422);

    const memberId = await approve(person.name, admin.session);
    const member = await viaOidc(person);
    const me = () => api("GET", "/auth/me", undefined, member.session);
    expect((await me()).body).toMatchObject({ admin: false, can_use_models: true });
    expect((await api("PATCH", path, promote, member.session)).status).toBe(403);
    const adminKey = asString(
      asRecord((await api("POST", "/auth/api-keys", { label: "admin script" }, admin.session)).body)
        .raw_key,
      "raw key",
    );
    expect((await api("PATCH", path, promote, adminKey)).status).toBe(403);
    expect((await api("PATCH", path, { admin: "true" }, admin.session)).status).toBe(422);
    expect(
      (await api("PATCH", path, promote, admin.session, { "sec-fetch-site": "cross-site" })).status,
    ).toBe(403);

    expect((await api("PATCH", path, promote, admin.session)).status).toBe(204);
    expect((await accessEntry(person.name, admin.session)).admin).toBe(true);
    expect((await me()).body).toMatchObject({ admin: true, can_use_models: true });
    expect((await api("GET", "/auth/access", undefined, member.session)).status).toBe(200);
    expect((await api("PATCH", path, demote, member.session)).status).toBe(403);

    const [vault] = await ownedVaults(admin.userId);
    const vaultPath = `/vaults/${vault?.id}`;
    expect((await api("GET", vaultPath, undefined, member.session)).status).toBe(403);
    expect(
      (
        await api(
          "POST",
          `${vaultPath}/members`,
          { user_id: memberId, role: "viewer" },
          admin.session,
        )
      ).status,
    ).toBe(201);
    expect(
      (await api("GET", `${vaultPath}/member-candidates`, undefined, member.session)).status,
    ).toBe(403);

    expect((await api("PATCH", path, demote, admin.session)).status).toBe(204);
    expect((await accessEntry(person.name, admin.session)).admin).toBeUndefined();
    expect((await me()).body).toMatchObject({ admin: false, can_use_models: true });
    expect((await api("GET", "/auth/access", undefined, member.session)).status).toBe(403);
    expect((await api("GET", vaultPath, undefined, member.session)).body).toMatchObject({
      role: "viewer",
    });
  });

  it("removing someone revokes credentials and reapproval doesn’t restore them", async () => {
    const admin = await makeAdmin("admin@example.com");
    const person = { sub: "leaver-sub", email: "leaver@example.com", name: "Leaver" };
    const leaver = await signInApproved(person, admin.session);
    const key = asString(
      asRecord((await api("POST", "/auth/api-keys", { label: "script" }, leaver.session)).body)
        .raw_key,
      "raw key",
    );
    const link = asRecord((await api("POST", "/auth/links", undefined, leaver.session)).body);
    const code = new URLSearchParams(new URL(asString(link.url, "sign-in link")).hash.slice(1)).get(
      "link",
    );
    const entry = await accessEntry(person.name, admin.session);
    const path = `/auth/access/${entry.id}`;
    expect((await api("PATCH", path, { admin: true }, admin.session)).status).toBe(204);
    expect((await api("POST", path, { access: "denied" }, admin.session)).status).toBe(204);
    expect((await api("PATCH", path, { admin: true }, admin.session)).status).toBe(422);
    expect((await api("GET", "/auth/me", undefined, leaver.session)).status).toBe(401);
    expect((await api("GET", "/auth/me", undefined, key)).status).toBe(401);
    const back = await viaOidc({ sub: "leaver-sub", email: "leaver@example.com" });
    expect(back.location).toBe("http://localhost:5173/login?access=denied");
    expect(back.session).toBeUndefined();
    await approve(person.name, admin.session);
    expect((await api("GET", "/auth/me", undefined, key)).status).toBe(401);
    expect((await api("POST", "/auth/links/redeem", { code })).status).toBe(401);
    const reapproved = await viaOidc(person);
    expect((await api("GET", "/auth/me", undefined, reapproved.session)).body).toMatchObject({
      admin: false,
      can_use_models: true,
    });
  });

  it("refuses a callback without its own pending sign-in", async () => {
    issuer.signInAs({ sub: "x", email: "x@example.com" });
    const base = currentState().started.url;
    const start = await fetch(`${base}/v1/auth/oidc/start`, { redirect: "manual" });
    const authorize = await fetch(start.headers.get("location") ?? "", { redirect: "manual" });
    const back = new URL(authorize.headers.get("location") ?? "");
    const callback = await fetch(`${base}${back.pathname}${back.search}`, { redirect: "manual" });
    expect(callback.headers.get("location")).toBe("http://localhost:5173/login?error=oidc");
    expect(cookieValue(callback.headers.getSetCookie(), "gm_session")).toBeUndefined();
  });

  it("confirms a browser by signing in again at the provider", async () => {
    const admin = await makeAdmin("admin@example.com");
    const other = await viaOidc({ sub: "admin-sub", email: "admin@example.com" });
    const sessions = asArray(
      asRecord((await api("GET", "/auth/sessions", undefined, admin.session)).body).sessions,
    ).map(asRecord);
    const otherId = String(sessions.find((session) => !session.current)?.id);

    await elapse(12 * 60 * 1000);
    expect(
      (await api("DELETE", `/auth/sessions/${otherId}`, undefined, admin.session)).status,
    ).toBe(403);
    const confirmed = await viaOidc(
      { sub: "admin-sub", email: "admin@example.com" },
      "?confirm=1&next=/settings",
      admin.session,
    );
    expect(confirmed.location).toBe("http://localhost:5173/settings");
    expect(confirmed.session).toBeUndefined();
    const params = issuer.authorizeRequests.at(-1);
    expect(params?.get("prompt")).toBe("login");
    expect(params?.get("max_age")).toBe("0");
    expect(
      (await api("DELETE", `/auth/sessions/${otherId}`, undefined, admin.session)).status,
    ).toBe(204);
    expect((await api("GET", "/auth/me", undefined, other.session)).status).toBe(401);

    const wrongPerson = await viaOidc(
      { sub: "someone-else", email: "someone@example.com" },
      "?confirm=1",
      admin.session,
    );
    expect(wrongPerson.location).toBe("http://localhost:5173/login?access=pending");
  });

  it("ends access when the provider refuses the person later, but not when it is down", async () => {
    const admin = await makeAdmin("admin@example.com");
    const member = await signInApproved(
      { sub: "member-sub", email: "member@example.com", name: "M" },
      admin.session,
    );
    const key = asString(
      asRecord((await api("POST", "/auth/api-keys", { label: "script" }, member.session)).body)
        .raw_key,
      "raw key",
    );
    const recheck = () => runDb(Effect.flatMap(Oidc, (oidc) => oidc.recheckAll));

    expect(await recheck()).toBe(2);
    expect((await api("GET", "/auth/me", undefined, member.session)).status).toBe(200);

    issuer.failMe(503);
    issuer.setStanding("member-sub", "former");
    await recheck();
    expect((await api("GET", "/auth/me", undefined, member.session)).status).toBe(200);

    issuer.failMe(null);
    await recheck();
    expect((await api("GET", "/auth/me", undefined, member.session)).status).toBe(401);
    expect((await api("GET", "/auth/me", undefined, key)).status).toBe(401);
    expect((await viaOidc({ sub: "member-sub", email: "member@example.com" })).location).toBe(
      "http://localhost:5173/login?access=denied",
    );

    issuer.setStanding("admin-sub", "deleted");
    expect(await recheck()).toBe(1);
    expect((await api("GET", "/auth/me", undefined, admin.session)).status).toBe(401);
  });

  it("asks for the configured extra scopes", async () => {
    await viaOidc({ sub: "s", email: "s@example.com" });
    expect(issuer.authorizeRequests.at(-1)?.get("scope")).toBe(
      "openid profile email member_profile:read",
    );
  });
});
