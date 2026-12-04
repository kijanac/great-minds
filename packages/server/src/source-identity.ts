import { createHash } from "node:crypto";

import { BadRequest, Uuid } from "@great-minds/domain";
import { Effect, Schema } from "effect";

import { errorDetails } from "./error-details.ts";
import { parseFrontmatter, serializeFrontmatter } from "./markdown.ts";

declare const CanonicalSourceUrlBrand: unique symbol;

export type CanonicalSourceUrl = string & {
  readonly [CanonicalSourceUrlBrand]: true;
};

const decodeUuid = Schema.decodeUnknownSync(Uuid);
const sourceControlPrefix = "great-minds-source-state-v1\n";
const SourceControlJson = Schema.fromJsonString(
  Schema.Struct({
    sourceId: Uuid,
    incarnationId: Uuid,
    state: Schema.Literals(["reserved", "deleted"]),
  }),
);
export type SourceControl = typeof SourceControlJson.Type;

export const encodeSourceControl = (control: SourceControl) =>
  `${sourceControlPrefix}${Schema.encodeSync(SourceControlJson)(control)}\n`;

export const readSourceControl = (content: string): SourceControl | undefined =>
  content.startsWith(sourceControlPrefix)
    ? Schema.decodeUnknownSync(SourceControlJson)(content.slice(sourceControlPrefix.length))
    : undefined;

export const parseCanonicalSourceUrl = (
  rawUrl: string,
): Effect.Effect<CanonicalSourceUrl, BadRequest> =>
  Effect.gen(function* () {
    const trimmed = rawUrl.trim();
    const candidate = /^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = yield* Effect.try({
      try: () => new URL(candidate),
      catch: (error) =>
        new BadRequest({
          detail: `Invalid source URL: ${errorDetails(error).message}`,
        }),
    });
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return yield* new BadRequest({ detail: "Invalid source URL: URL must use HTTP or HTTPS" });
    }
    if (parsed.username !== "" || parsed.password !== "") {
      return yield* new BadRequest({
        detail: "Invalid source URL: URL credentials are not supported",
      });
    }
    parsed.hash = "";
    return parsed.href as CanonicalSourceUrl;
  });

export const slugify = (text: string, maxLen = 80) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen);

export const sourceIdForKey = (vaultId: Uuid, key: string): Uuid => {
  const bytes = createHash("sha256")
    .update(vaultId)
    .update("\0")
    .update(key)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return Uuid.make(
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
    { disableChecks: true },
  );
};

export const sourceIdentityFromFrontmatter = (frontmatter: Readonly<Record<string, unknown>>) => ({
  sourceId: decodeUuid(frontmatter.source_id),
  incarnationId:
    frontmatter.source_incarnation === undefined
      ? null
      : decodeUuid(frontmatter.source_incarnation),
  canonicalUrl:
    frontmatter.canonical_url === undefined
      ? null
      : Schema.decodeUnknownSync(Schema.String)(frontmatter.canonical_url),
});

export const identifySourceMarkdown = (
  content: string,
  sourceId: Uuid,
  canonicalUrl: CanonicalSourceUrl | null = null,
  incarnationId: Uuid | null = null,
) => {
  const parsed = parseFrontmatter(content);
  const {
    source_id: _sourceId,
    source_incarnation: _incarnationId,
    canonical_url: _canonicalUrl,
    ...frontmatter
  } = parsed.frontmatter;
  return serializeFrontmatter(
    {
      source_id: sourceId,
      ...(incarnationId === null ? {} : { source_incarnation: incarnationId }),
      ...(canonicalUrl === null ? {} : { canonical_url: canonicalUrl }),
      ...frontmatter,
    },
    parsed.body,
  );
};
