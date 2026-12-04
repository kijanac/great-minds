import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  randomInt,
} from "node:crypto";

import { FileFingerprint } from "@great-minds/domain";
import { Effect, Option, Redacted } from "effect";

export const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");

export const rawFileHash = (bytes: Uint8Array) =>
  FileFingerprint.make(createHash("sha256").update(bytes).digest("hex"));

export const contentHash = (...parts: readonly string[]) => {
  const hash = createHash("sha256");
  for (const part of parts) {
    const bytes = Buffer.from(part);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(bytes.length, 0);
    hash.update(length);
    hash.update(bytes);
  }
  return FileFingerprint.make(hash.digest("hex"));
};

export const fileContentHash = (content: string) => contentHash("file", content);

export const bodyContentHash = (body: string) => contentHash("body", body);

export const promptContentHash = (template: string) => contentHash("prompt", template);

export const generateAuthCode = Effect.sync(() =>
  randomInt(0, 1_000_000).toString().padStart(6, "0"),
);

export const generateSecret = Effect.sync(() => randomBytes(32).toString("base64url"));

export const generateApiKey = Effect.sync(() => `gm_${randomBytes(32).toString("base64url")}`);

export const derive = (secret: Redacted.Redacted<string>, purpose: string) =>
  Buffer.from(hkdfSync("sha256", Redacted.value(secret), Buffer.alloc(0), purpose, 32));

export const seal = (key: Buffer, plaintext: string) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
};

export const unseal = Option.liftThrowable((key: Buffer, sealed: string) => {
  const bytes = Buffer.from(sealed, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
});
