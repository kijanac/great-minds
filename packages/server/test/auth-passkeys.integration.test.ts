import { randomUUID } from "node:crypto";
import { webauthnChallenges, webauthnCredentials } from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  initialTime,
  runDb,
  api,
  asRecord,
  asString,
  uuid,
  asArray,
  signIn,
  failedRegistration,
  failedAuthentication,
  userByEmail,
  useAuth,
} from "./fixtures/auth.ts";

describe("passkeys", () => {
  useAuth();

  it("creates discoverable passkey options, persists two-minute single-use challenges, and enforces auth", async () => {
    const unauthenticatedRegistration = await api("POST", "/auth/passkeys/register-options");
    expect(unauthenticatedRegistration.status).toBe(401);

    const pair = await signIn("passkey-options@example.com");
    const user = await userByEmail("passkey-options@example.com");
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.account
          .write((d) =>
            d.insert(webauthnChallenges).values({
              challenge: "expired-challenge",
              kind: "authentication",
              userId: null,
              expiresAt: new Date(initialTime.getTime() - 1),
            }),
          )
          .pipe(Effect.orDie);
      }),
    );

    const authentication = await api("POST", "/auth/passkeys/options");
    expect(authentication.status).toBe(200);
    const authenticationOptions = asRecord(authentication.body);
    const authenticationChallenge = asString(
      authenticationOptions.challenge,
      "authentication challenge",
    );
    expect(authenticationOptions.rpId).toBe("localhost");
    expect(authenticationOptions.allowCredentials).toEqual([]);
    expect(authenticationOptions.userVerification).toBe("required");

    const registration = await api("POST", "/auth/passkeys/register-options", undefined, pair);
    expect(registration.status).toBe(200);
    const registrationOptions = asRecord(registration.body);
    const registrationChallenge = asString(registrationOptions.challenge, "registration challenge");
    expect(asRecord(registrationOptions.rp)).toEqual({
      id: "localhost",
      name: "Great Minds",
    });
    expect(asRecord(registrationOptions.user).name).toBe("passkey-options@example.com");
    expect(registrationOptions.excludeCredentials).toEqual([]);
    expect(asRecord(registrationOptions.authenticatorSelection)).toMatchObject({
      residentKey: "required",
      userVerification: "required",
    });
    const unauthenticatedRegister = await api(
      "POST",
      "/auth/passkeys/register",
      failedRegistration(registrationChallenge),
    );
    expect(unauthenticatedRegister.status).toBe(401);

    const challenges = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account
          .query((d) => d.select().from(webauthnChallenges))
          .pipe(Effect.orDie);
      }),
    );
    expect(challenges).toHaveLength(2);
    expect(challenges).not.toContainEqual(
      expect.objectContaining({ challenge: "expired-challenge" }),
    );
    expect(challenges).toContainEqual(
      expect.objectContaining({
        challenge: authenticationChallenge,
        kind: "authentication",
        userId: null,
        expiresAt: new Date(initialTime.getTime() + 2 * 60 * 1000),
      }),
    );
    expect(challenges).toContainEqual(
      expect.objectContaining({
        challenge: registrationChallenge,
        kind: "registration",
        userId: user.id,
        expiresAt: new Date(initialTime.getTime() + 2 * 60 * 1000),
      }),
    );

    const unauthenticatedList = await api("GET", "/auth/passkeys");
    expect(unauthenticatedList.status).toBe(401);
    const unauthenticatedDelete = await api("DELETE", `/auth/passkeys/${randomUUID()}`);
    expect(unauthenticatedDelete.status).toBe(401);
  });

  it("requires session credentials at both passkey enrollment boundaries without consuming the challenge", async () => {
    const pair = await signIn("passkey-key-boundary@example.com");
    const created = await api("POST", "/auth/api-keys", { label: "automation" }, pair);
    const key = asString(asRecord(created.body).raw_key, "raw_key");
    const options = await api("POST", "/auth/passkeys/register-options", undefined, pair);
    const challenge = asString(asRecord(options.body).challenge, "challenge");
    const before = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account.query((d) => d.select().from(webauthnChallenges));
      }),
    );
    const deniedOptions = await api("POST", "/auth/passkeys/register-options", undefined, key);
    const deniedRegister = await api(
      "POST",
      "/auth/passkeys/register",
      failedRegistration(challenge),
      key,
    );
    expect([deniedOptions.status, deniedRegister.status]).toEqual([403, 403]);
    const after = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account.query((d) => d.select().from(webauthnChallenges));
      }),
    );
    expect(after).toEqual(before);
    const sessionRegister = await api(
      "POST",
      "/auth/passkeys/register",
      failedRegistration(challenge),
      pair,
    );
    expect(sessionRegister.status).toBe(422);
    expect(sessionRegister.body).toMatchObject({
      detail: "Passkey registration could not be verified",
    });
  });

  it("consumes registration challenges once even when cryptographic verification fails", async () => {
    const pair = await signIn("passkey-register-failure@example.com");
    const options = await api("POST", "/auth/passkeys/register-options", undefined, pair);
    const challenge = asString(asRecord(options.body).challenge, "registration challenge");
    const response = failedRegistration(challenge);

    const first = await api("POST", "/auth/passkeys/register", response, pair);
    expect(first.status).toBe(422);
    expect(first.body).toMatchObject({
      detail: "Passkey registration could not be verified",
    });
    expect(JSON.stringify(first.body)).not.toContain(challenge);

    const second = await api("POST", "/auth/passkeys/register", response, pair);
    expect(second.status).toBe(422);
    expect(second.body).toMatchObject({
      detail: "Passkey registration could not be verified",
    });

    const remaining = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account
          .query((d) =>
            d.select().from(webauthnChallenges).where(eq(webauthnChallenges.challenge, challenge)),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(remaining).toEqual([]);
  });

  it("returns the same sanitized 401 for unknown passkeys and reused authentication challenges", async () => {
    const options = await api("POST", "/auth/passkeys/options");
    const challenge = asString(asRecord(options.body).challenge, "authentication challenge");
    const response = failedAuthentication(challenge);

    const first = await api("POST", "/auth/passkeys/verify", response);
    expect(first.status).toBe(401);
    expect(first.body).toMatchObject({ detail: "Passkey authentication failed" });
    expect(JSON.stringify(first.body)).not.toContain(challenge);

    const second = await api("POST", "/auth/passkeys/verify", response);
    expect(second.status).toBe(401);
    expect(second.body).toMatchObject({ detail: "Passkey authentication failed" });
  });

  it("lists only safe passkey metadata and restricts deletion to the owner", async () => {
    const ownerPair = await signIn("passkey-owner@example.com");
    const otherPair = await signIn("passkey-other@example.com");
    const owner = await userByEmail("passkey-owner@example.com");
    const other = await userByEmail("passkey-other@example.com");
    const ownerCredentialId = uuid(randomUUID());
    const otherCredentialId = uuid(randomUUID());
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.account
          .write((d) =>
            d.insert(webauthnCredentials).values([
              {
                id: ownerCredentialId,
                userId: owner.id,
                credentialId: "b3duZXItY3JlZGVudGlhbA",
                publicKey: "AQID",
                signCount: 3,
                transports: ["internal", "hybrid"],
                name: "Owner laptop",
                createdAt: new Date("2026-07-01T09:00:00.000Z"),
                lastUsedAt: new Date("2026-07-08T10:00:00.000Z"),
              },
              {
                id: otherCredentialId,
                userId: other.id,
                credentialId: "b3RoZXItY3JlZGVudGlhbA",
                publicKey: "BAUG",
                signCount: 0,
                transports: ["usb"],
                name: "Other key",
                createdAt: new Date("2026-07-02T09:00:00.000Z"),
                lastUsedAt: null,
              },
            ]),
          )
          .pipe(Effect.orDie);
      }),
    );

    const listed = await api("GET", "/auth/passkeys", undefined, ownerPair);
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual([
      {
        id: ownerCredentialId,
        name: "Owner laptop",
        created_at: "2026-07-01T09:00:00.000Z",
        last_used_at: "2026-07-08T10:00:00.000Z",
        transports: ["internal", "hybrid"],
      },
    ]);
    expect(JSON.stringify(listed.body)).not.toContain("public");
    expect(JSON.stringify(listed.body)).not.toContain("credential_id");
    expect(JSON.stringify(listed.body)).not.toContain("sign_count");

    const deleteOther = await api(
      "DELETE",
      `/auth/passkeys/${otherCredentialId}`,
      undefined,
      ownerPair,
    );
    expect(deleteOther.status).toBe(404);
    expect(deleteOther.body).toMatchObject({ detail: "Passkey not found" });

    const otherStillListed = await api("GET", "/auth/passkeys", undefined, otherPair);
    expect(asArray(otherStillListed.body)).toHaveLength(1);

    const deleteOwn = await api(
      "DELETE",
      `/auth/passkeys/${ownerCredentialId}`,
      undefined,
      ownerPair,
    );
    expect(deleteOwn.status).toBe(204);
    expect(deleteOwn.text).toBe("");

    const afterDelete = await api("GET", "/auth/passkeys", undefined, ownerPair);
    expect(afterDelete.body).toEqual([]);
  });
});
