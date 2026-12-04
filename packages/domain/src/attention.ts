import { Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";

import { AuthMiddleware, Requires } from "./access.ts";
import { Forbidden, Validation } from "./errors.ts";
import { Uuid } from "./primitives.ts";
import { VaultIdParams } from "./vaults.ts";

export const UnplacedLink = Schema.Struct({
  source_slug: Schema.String,
  source_title: Schema.String,
  target_slug: Schema.String,
  target_title: Schema.String,
});
export type UnplacedLink = typeof UnplacedLink.Type;

export const AttentionReport = Schema.Struct({
  unwritten_articles: Schema.Array(Schema.String),
  new_sources: Schema.Number,
  unread_sources: Schema.Array(Schema.Struct({ id: Uuid, title: Schema.String })),
  left_out_files: Schema.Array(Schema.String),
  unsearchable_sources: Schema.Array(Schema.String),
  unplaced_links: Schema.Array(UnplacedLink),
});
export type AttentionReport = typeof AttentionReport.Type;

export const AttentionApi = HttpApiGroup.make("attention")
  .add(
    HttpApiEndpoint.get("getAttention", "/vaults/:vault_id/attention", {
      params: VaultIdParams,
      success: AttentionReport,
      error: [Forbidden, Validation],
    }).annotate(Requires, "read"),
  )
  .middleware(AuthMiddleware);
