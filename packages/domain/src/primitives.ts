import { Schema } from "effect";

export const Email = Schema.String.pipe(
  Schema.check(Schema.isMaxLength(320)),
  Schema.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)),
  Schema.brand("Email"),
);
export type Email = typeof Email.Type;

export const normalizeEmail = (email: Email): Email =>
  Schema.decodeSync(Email)(email.trim().toLowerCase());

export const storedEmail = (value: string | null): Email | null =>
  value === null ? null : Email.make(value, { disableChecks: true });

export const Uuid = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
  ),
  Schema.brand("Uuid"),
);
export type Uuid = typeof Uuid.Type;

export const newUuid = (): Uuid => Uuid.make(crypto.randomUUID(), { disableChecks: true });
export const isUuid = Schema.is(Uuid);

export const SessionId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)),
  Schema.brand("SessionId"),
);
export type SessionId = typeof SessionId.Type;

export const RawSourcePath = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^raw\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)+[A-Za-z0-9_-][A-Za-z0-9._-]*\.md$/),
  ),
  Schema.brand("RawSourcePath"),
);
export type RawSourcePath = typeof RawSourcePath.Type;

export const FileFingerprint = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  Schema.brand("FileFingerprint"),
);
export type FileFingerprint = typeof FileFingerprint.Type;

export const IsoDateTime = Schema.DateFromString;
export type IsoDateTime = typeof IsoDateTime.Type;
