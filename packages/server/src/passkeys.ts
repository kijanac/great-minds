import { randomUUID } from "node:crypto";

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { decodeClientDataJSON, isoBase64URL, isoUint8Array } from "@simplewebauthn/server/helpers";
import type {
  AuthenticationExtensionsClientOutputs,
  AuthenticationResponseJSON,
  Base64URLString,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { Database, webauthnChallenges, webauthnCredentials } from "@great-minds/database";
import {
  AuthenticatorTransport,
  NotFound,
  Passkey,
  PasskeyAuthenticationOptions,
  PasskeyRegistrationOptions,
  Unauthorized,
  Uuid,
  Validation,
} from "@great-minds/domain";
import type {
  Email,
  PasskeyAuthentication,
  PasskeyRegistration,
  TokenPair,
} from "@great-minds/domain";
import { and, desc, eq, isNull, lte } from "drizzle-orm";
import { Context, Effect, Layer, Schema, Struct } from "effect";

import { AuthService } from "./auth.ts";
import { ClockService } from "./clock.ts";
import { AppConfig } from "./config.ts";
import { StructuredLogger } from "./logging.ts";

type CredentialRow = typeof webauthnCredentials.$inferSelect;
type ChallengeKind = "registration" | "authentication";

type PasskeysServiceShape = {
  readonly registrationOptions: (
    userId: Uuid,
    email: Email | null,
  ) => Effect.Effect<PasskeyRegistrationOptions>;
  readonly register: (
    userId: Uuid,
    registration: PasskeyRegistration,
  ) => Effect.Effect<Passkey, Validation>;
  readonly authenticationOptions: () => Effect.Effect<PasskeyAuthenticationOptions>;
  readonly verify: (response: PasskeyAuthentication) => Effect.Effect<TokenPair, Unauthorized>;
  readonly list: (userId: Uuid) => Effect.Effect<readonly Passkey[]>;
  readonly delete: (userId: Uuid, credentialId: Uuid) => Effect.Effect<void, NotFound>;
};

export class PasskeysService extends Context.Service<PasskeysService, PasskeysServiceShape>()(
  "@great-minds/server/PasskeysService",
) {}

const REGISTRATION_FAILURE = "Passkey registration could not be verified";
const AUTHENTICATION_FAILURE = "Passkey authentication failed";
const CHALLENGE_EXPIRY_MINUTES = 2;

const addMinutes = (date: Date, minutes: number) => new Date(date.getTime() + minutes * 60 * 1000);

const readTransports = Schema.decodeUnknownEffect(
  Schema.mutable(Schema.Array(AuthenticatorTransport)),
);

const PasskeyFromRow = Schema.Struct(Struct.map(Passkey.fields, Schema.toType)).pipe(
  Schema.encodeKeys({ created_at: "createdAt", last_used_at: "lastUsedAt" }),
);
const readPasskey = (row: CredentialRow) =>
  Schema.decodeUnknownEffect(PasskeyFromRow)(row).pipe(Effect.orDie);

const registrationResponse = ({
  name: _name,
  ...response
}: PasskeyRegistration): RegistrationResponseJSON => ({
  ...response,
  response: {
    ...response.response,
    transports:
      response.response.transports === undefined ? undefined : [...response.response.transports],
  },
  clientExtensionResults: response.clientExtensionResults as AuthenticationExtensionsClientOutputs,
});

const authenticationResponse = (response: PasskeyAuthentication): AuthenticationResponseJSON => ({
  ...response,
  clientExtensionResults: response.clientExtensionResults as AuthenticationExtensionsClientOutputs,
});

const registrationFailure = () => new Validation({ detail: REGISTRATION_FAILURE });
const authenticationFailure = () => new Unauthorized({ detail: AUTHENTICATION_FAILURE });
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const PasskeysServiceLive = Layer.effect(
  PasskeysService,
  Effect.gen(function* () {
    const auth = yield* AuthService;
    const clock = yield* ClockService;
    const config = yield* AppConfig;
    const db = yield* Database;
    const logger = yield* StructuredLogger;

    const failRegistration = (message: string, userId: Uuid) =>
      logger
        .warn("passkey_registration_failed", {
          error_message: message,
          user_id: userId,
        })
        .pipe(Effect.andThen(Effect.fail(registrationFailure())));

    const failAuthentication = (message: string, userId?: string) =>
      logger
        .warn("passkey_authentication_failed", {
          error_message: message,
          user_id: userId,
        })
        .pipe(Effect.andThen(Effect.fail(authenticationFailure())));

    const deleteExpiredChallenges = (now: Date) =>
      db.write((d) => d.delete(webauthnChallenges).where(lte(webauthnChallenges.expiresAt, now)));

    const persistChallenge = (
      challenge: string,
      kind: ChallengeKind,
      userId: Uuid | null,
      now: Date,
    ) =>
      db.write((d) =>
        d.insert(webauthnChallenges).values({
          challenge,
          kind,
          userId,
          expiresAt: addMinutes(now, CHALLENGE_EXPIRY_MINUTES),
        }),
      );

    const consumeChallenge = <E>(
      clientDataJSON: string,
      kind: ChallengeKind,
      userId: Uuid | null,
      now: Date,
      onFailure: (message: string) => Effect.Effect<never, E>,
    ) =>
      Effect.gen(function* () {
        const challenge = yield* Effect.try({
          try: () => decodeClientDataJSON(clientDataJSON as Base64URLString).challenge,
          catch: (error) => error,
        }).pipe(Effect.catch((error) => onFailure(errorMessage(error))));
        const rows = yield* db.write((d) =>
          d
            .delete(webauthnChallenges)
            .where(
              and(
                eq(webauthnChallenges.challenge, challenge),
                eq(webauthnChallenges.kind, kind),
                userId === null
                  ? isNull(webauthnChallenges.userId)
                  : eq(webauthnChallenges.userId, userId),
              ),
            )
            .returning(),
        );
        const consumed = rows[0];
        if (consumed === undefined || consumed.expiresAt <= now) {
          return yield* onFailure("Challenge is missing, expired, or already used");
        }
        return consumed.challenge;
      });

    return {
      registrationOptions: (userId, email) =>
        Effect.gen(function* () {
          const now = yield* clock.now;
          yield* deleteExpiredChallenges(now);
          const credentials = yield* db.query((d) =>
            d
              .select({
                credentialId: webauthnCredentials.credentialId,
                transports: webauthnCredentials.transports,
              })
              .from(webauthnCredentials)
              .where(eq(webauthnCredentials.userId, userId)),
          );
          const excludeCredentials = yield* Effect.forEach(credentials, (credential) =>
            readTransports(credential.transports).pipe(
              Effect.map((transports) => ({
                id: credential.credentialId as Base64URLString,
                transports,
              })),
              Effect.orDie,
            ),
          );
          const options = yield* Effect.tryPromise(() =>
            generateRegistrationOptions({
              rpName: config.webauthnRpName,
              rpID: config.webauthnRpId,
              userID: isoUint8Array.fromUTF8String(userId),
              userName: email ?? config.webauthnRpName,
              userDisplayName: email ?? config.webauthnRpName,
              attestationType: "none",
              excludeCredentials,
              authenticatorSelection: {
                residentKey: "required",
                userVerification: "required",
              },
            }),
          ).pipe(Effect.orDie);
          const parsed = yield* Schema.decodeEffect(
            Schema.fromJsonString(PasskeyRegistrationOptions),
          )(JSON.stringify(options)).pipe(Effect.orDie);
          yield* persistChallenge(parsed.challenge, "registration", userId, now);
          return parsed;
        }),
      register: (userId, registration) =>
        Effect.gen(function* () {
          const now = yield* clock.now;
          const response = registrationResponse(registration);
          const challenge = yield* consumeChallenge(
            response.response.clientDataJSON,
            "registration",
            userId,
            now,
            (message) => failRegistration(message, userId),
          );
          const verification = yield* Effect.tryPromise({
            try: () =>
              verifyRegistrationResponse({
                response,
                expectedChallenge: challenge,
                expectedOrigin: [...config.webauthnOrigins],
                expectedRPID: config.webauthnRpId,
              }),
            catch: (error) => error,
          }).pipe(Effect.catch((error) => failRegistration(errorMessage(error), userId)));
          if (!verification.verified) {
            return yield* failRegistration("Verification returned false", userId);
          }
          const credential = verification.registrationInfo.credential;
          const rows = yield* db.write((d) =>
            d
              .insert(webauthnCredentials)
              .values({
                id: Uuid.make(randomUUID(), { disableChecks: true }),
                userId,
                credentialId: credential.id,
                publicKey: isoBase64URL.fromBuffer(credential.publicKey),
                signCount: credential.counter,
                transports: credential.transports ?? [],
                name: registration.name.trim(),
              })
              .returning(),
          );
          const row = rows[0];
          if (row === undefined) {
            throw new Error("WebAuthn credential insert returned no row");
          }
          return yield* readPasskey(row);
        }),
      authenticationOptions: () =>
        Effect.gen(function* () {
          const now = yield* clock.now;
          yield* deleteExpiredChallenges(now);
          const options = yield* Effect.tryPromise(() =>
            generateAuthenticationOptions({
              rpID: config.webauthnRpId,
              allowCredentials: [],
              userVerification: "required",
            }),
          ).pipe(Effect.orDie);
          const parsed = yield* Schema.decodeEffect(
            Schema.fromJsonString(PasskeyAuthenticationOptions),
          )(JSON.stringify(options)).pipe(Effect.orDie);
          yield* persistChallenge(parsed.challenge, "authentication", null, now);
          return parsed;
        }),
      verify: (authentication) =>
        Effect.gen(function* () {
          const now = yield* clock.now;
          const response = authenticationResponse(authentication);
          const challenge = yield* consumeChallenge(
            response.response.clientDataJSON,
            "authentication",
            null,
            now,
            failAuthentication,
          );
          const rows = yield* db.query((d) =>
            d
              .select()
              .from(webauthnCredentials)
              .where(eq(webauthnCredentials.credentialId, response.id))
              .limit(1),
          );
          const credential = rows[0];
          if (credential === undefined) {
            return yield* failAuthentication("Credential is unknown");
          }
          const transports = yield* readTransports(credential.transports).pipe(
            Effect.catch((error) => failAuthentication(errorMessage(error), credential.userId)),
          );
          const verification = yield* Effect.tryPromise({
            try: () =>
              verifyAuthenticationResponse({
                response,
                expectedChallenge: challenge,
                expectedOrigin: [...config.webauthnOrigins],
                expectedRPID: config.webauthnRpId,
                credential: {
                  id: credential.credentialId as Base64URLString,
                  publicKey: isoBase64URL.toBuffer(credential.publicKey),
                  counter: credential.signCount,
                  transports,
                },
              }),
            catch: (error) => error,
          }).pipe(
            Effect.catch((error) => failAuthentication(errorMessage(error), credential.userId)),
          );
          if (!verification.verified) {
            return yield* failAuthentication("Verification returned false", credential.userId);
          }
          yield* db.write((d) =>
            d
              .update(webauthnCredentials)
              .set({
                signCount: verification.authenticationInfo.newCounter,
                lastUsedAt: now,
              })
              .where(eq(webauthnCredentials.id, credential.id)),
          );
          return yield* auth.issueTokenPair(credential.userId);
        }),
      list: (userId) =>
        db
          .query((d) =>
            d
              .select()
              .from(webauthnCredentials)
              .where(eq(webauthnCredentials.userId, userId))
              .orderBy(desc(webauthnCredentials.createdAt)),
          )
          .pipe(Effect.flatMap((rows) => Effect.forEach(rows, readPasskey))),
      delete: (userId, credentialId) =>
        Effect.gen(function* () {
          const rows = yield* db.write((d) =>
            d
              .delete(webauthnCredentials)
              .where(
                and(
                  eq(webauthnCredentials.id, credentialId),
                  eq(webauthnCredentials.userId, userId),
                ),
              )
              .returning({ id: webauthnCredentials.id }),
          );
          if (rows[0] === undefined) {
            return yield* new NotFound({ detail: "Passkey not found" });
          }
        }),
    } satisfies PasskeysServiceShape;
  }),
);
