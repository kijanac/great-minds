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

  it("matches an existing account by verified email and keeps its id", async () => {
    const existing = await runDb(
      Effect.flatMap(AuthService, (auth) =>
        auth.ensureUser(Schema.decodeUnknownSync(Email)("member@example.com")),
      ),
    );
    const signedIn = await viaOidc({ sub: "member-sub", email: "Member@Example.com" });
    expect(signedIn.location).toBe("http://localhost:5173/");
    const me = asRecord((await api("GET", "/auth/me", undefined, signedIn.session)).body);
    expect(me.user_id).toBe(existing);
    expect(me.admin).toBe(false);

    const again = await viaOidc({ sub: "member-sub", email: "renamed@example.com" });
    expect(asRecord((await api("GET", "/auth/me", undefined, again.session)).body).user_id).toBe(
      existing,
    );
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

    const plain = await signInAsPlainUser("plain@example.com");
    expect((await api("GET", "/auth/access", undefined, plain)).status).toBe(403);

    const listed = asArray((await api("GET", "/auth/access", undefined, admin.session)).body).map(
      asRecord,
    );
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

    const person = String(listed.find((entry) => entry.name === "New Person")?.id);
    expect(
      (await api("POST", `/auth/access/${person}`, { access: "granted" }, admin.session)).status,
    ).toBe(204);
    const granted = await viaOidc({ sub: "new-sub", email: "new@example.com", name: "New Person" });
    expect(granted.session).toBeDefined();
    expect(asRecord((await api("GET", "/auth/me", undefined, granted.session)).body).email).toBe(
      "new@example.com",
    );

    const self = String(listed.find((entry) => entry.name === "Admin")?.id);
    expect(
      (await api("POST", `/auth/access/${self}`, { access: "denied" }, admin.session)).status,
    ).toBe(403);
  });

  it("removing someone ends their sessions and keys and keeps them out", async () => {
    const admin = await makeAdmin("admin@example.com");
    await runDb(
      Effect.flatMap(AuthService, (auth) =>
        auth.ensureUser(Schema.decodeUnknownSync(Email)("leaver@example.com")),
      ),
    );
    const leaver = await viaOidc({
      sub: "leaver-sub",
      email: "leaver@example.com",
      name: "Leaver",
    });
    const key = asString(
      asRecord((await api("POST", "/auth/api-keys", { label: "script" }, leaver.session)).body)
        .raw_key,
      "raw key",
    );
    const entry = asArray((await api("GET", "/auth/access", undefined, admin.session)).body)
      .map(asRecord)
      .find((row) => row.name === "Leaver");
    expect(
      (await api("POST", `/auth/access/${String(entry?.id)}`, { access: "denied" }, admin.session))
        .status,
    ).toBe(204);
    expect((await api("GET", "/auth/me", undefined, leaver.session)).status).toBe(401);
    expect((await api("GET", "/auth/me", undefined, key)).status).toBe(401);
    expect(
      asArray((await api("GET", "/auth/access", undefined, admin.session)).body)
        .map(asRecord)
        .some((row) => row.name === "Leaver"),
    ).toBe(false);
    const back = await viaOidc({ sub: "leaver-sub", email: "leaver@example.com" });
    expect(back.location).toBe("http://localhost:5173/login?access=pending");
    expect(back.session).toBeUndefined();
    expect(
      asArray((await api("GET", "/auth/access", undefined, admin.session)).body)
        .map(asRecord)
        .find((row) => row.name === "Leaver")?.access,
    ).toBe("pending");
  });

  it("approving someone lets them ask, and admins share the admin role but can't drop their own", async () => {
    const admin = await makeAdmin("admin@example.com");
    const waiting = await viaOidc({ sub: "new-sub", email: "new@example.com", name: "Newcomer" });
    expect(waiting.session).toBeUndefined();
    const people = async (credential = admin.session) =>
      asArray((await api("GET", "/auth/access", undefined, credential)).body).map(asRecord);
    const idOf = async (name: string, credential = admin.session) =>
      String((await people(credential)).find((entry) => entry.name === name)?.id);
    const role = (id: string, makeAdmin: boolean, credential = admin.session) =>
      api("PATCH", `/auth/access/${id}`, { admin: makeAdmin }, credential);
    const me = async (credential: string) =>
      asRecord((await api("GET", "/auth/me", undefined, credential)).body);

    const newcomerId = await idOf("Newcomer");
    expect((await role(newcomerId, true)).status).toBe(422);
    expect(
      (await api("POST", `/auth/access/${newcomerId}`, { access: "granted" }, admin.session))
        .status,
    ).toBe(204);
    const newcomer = (await viaOidc({ sub: "new-sub", email: "new@example.com" })).session!;
    expect(await me(newcomer)).toMatchObject({ can_use_models: true, admin: false });
    expect((await people()).find((entry) => entry.name === "Newcomer")).toEqual(
      expect.not.objectContaining({ sponsored: expect.anything() }),
    );

    expect((await role(newcomerId, true)).status).toBe(204);
    expect((await me(newcomer)).admin).toBe(true);
    expect((await people()).find((entry) => entry.name === "Newcomer")?.admin).toBe(true);

    const adminId = await idOf("Admin");
    expect((await role(adminId, false)).status).toBe(403);
    expect((await me(admin.session)).admin).toBe(true);
    expect((await role(adminId, false, newcomer)).status).toBe(204);
    expect((await me(admin.session)).admin).toBe(false);
    expect((await api("GET", "/auth/access", undefined, admin.session)).status).toBe(403);
    expect((await role(newcomerId, false)).status).toBe(403);

    expect(
      (await api("POST", `/auth/access/${adminId}`, { access: "denied" }, newcomer)).status,
    ).toBe(204);
    await viaOidc({ sub: "admin-sub", email: "admin@example.com", name: "Admin" });
    expect((await role(adminId, true, newcomer)).status).toBe(422);
    expect(
      (await api("POST", `/auth/access/${adminId}`, { access: "granted" }, newcomer)).status,
    ).toBe(204);
    const returned = await viaOidc({ sub: "admin-sub", email: "admin@example.com" });
    expect(await me(returned.session!)).toMatchObject({ admin: false, can_use_models: true });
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
    await runDb(
      Effect.flatMap(AuthService, (auth) =>
        auth.ensureUser(Schema.decodeUnknownSync(Email)("member@example.com")),
      ),
    );
    const member = await viaOidc({ sub: "member-sub", email: "member@example.com", name: "M" });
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
      "http://localhost:5173/login?access=pending",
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

  const signInAsPlainUser = async (email: string) => {
    await runDb(
      Effect.flatMap(AuthService, (auth) =>
        auth.ensureUser(Schema.decodeUnknownSync(Email)(email)),
      ),
    );
    const signedIn = await viaOidc({ sub: `${email}-sub`, email, name: "plain" });
    return signedIn.session!;
  };
});
