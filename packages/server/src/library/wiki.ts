import { VaultFiles, wikiArticles, type VaultDatabase } from "@great-minds/database";
import {
  Forbidden,
  type PageParams,
  type Uuid,
  type WikiArticlePage,
  type WikiListQuery,
} from "@great-minds/domain";
import { and, asc, desc, eq, or, sql, type SQL } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { pageEnvelope, oneTotal } from "../platform/pagination.ts";
import { VaultAccessService } from "../vaults/vault-access.ts";
import { liveArticleConditions, liveInboundLinks, wikiOverview } from "./wiki-articles.ts";

type WikiServiceShape = {
  readonly listArticles: (
    userId: Uuid,
    vaultId: Uuid,
    query: WikiListQuery,
  ) => Effect.Effect<WikiArticlePage, Forbidden>;
  readonly listRecent: (
    userId: Uuid,
    vaultId: Uuid,
    params: PageParams,
  ) => Effect.Effect<WikiArticlePage, Forbidden>;
  readonly countArticles: (userId: Uuid, vaultId: Uuid) => Effect.Effect<number, Forbidden>;
};

export class WikiService extends Context.Service<WikiService, WikiServiceShape>()(
  "@great-minds/server/WikiService",
) {}

export const listedArticleConditions = (query: Pick<WikiListQuery, "run" | "contains" | "tag">) => {
  const conditions = liveArticleConditions();
  if (query.run !== undefined) {
    conditions.push(eq(wikiArticles.renderRunId, query.run));
  }
  if (query.contains !== undefined && query.contains !== "") {
    const pattern = `%${query.contains}%`;
    const containsCondition = or(
      sql`lower(${wikiArticles.title}) like lower(${pattern}) escape '\\'`,
      sql`lower(${wikiArticles.precis}) like lower(${pattern}) escape '\\'`,
    );
    if (containsCondition !== undefined) {
      conditions.push(containsCondition);
    }
  }
  if (query.tag !== undefined && query.tag !== "") {
    conditions.push(
      sql`exists (select 1 from json_each(${wikiArticles.tags}) as tag_value where lower(tag_value.value) = lower(${query.tag}))`,
    );
  }
  return conditions;
};

export const articleOrder = {
  linked: sql`${liveInboundLinks} desc, lower(${wikiArticles.title})`,
  title: asc(sql`lower(${wikiArticles.title})`),
  recent: desc(wikiArticles.updatedAt),
} satisfies Record<string, SQL>;

export const listArticlePage = (
  db: VaultDatabase,
  params: PageParams,
  conditions: readonly SQL[],
  orderBy: SQL,
) =>
  Effect.gen(function* () {
    const where = and(...conditions);
    const countRows = yield* db.query((d) =>
      d
        .select({ total: sql<number>`count(*)` })
        .from(wikiArticles)
        .where(where),
    );
    const rows = yield* db.query((d) =>
      d
        .select()
        .from(wikiArticles)
        .where(where)
        .orderBy(orderBy, wikiArticles.id)
        .limit(params.limit)
        .offset(params.offset),
    );
    return pageEnvelope(rows.map(wikiOverview), params, yield* oneTotal(countRows));
  });

export const WikiServiceLive = Layer.effect(
  WikiService,
  Effect.gen(function* () {
    const vaultFiles = yield* VaultFiles;
    const access = yield* VaultAccessService;

    return {
      listArticles: (userId, vaultId, query) =>
        Effect.gen(function* () {
          yield* access.requireMember(userId, vaultId);
          return yield* listArticlePage(
            vaultFiles.vault(vaultId),
            query,
            listedArticleConditions(query),
            articleOrder[query.sort ?? "title"],
          );
        }),
      listRecent: (userId, vaultId, params) =>
        Effect.gen(function* () {
          yield* access.requireMember(userId, vaultId);
          return yield* listArticlePage(
            vaultFiles.vault(vaultId),
            params,
            liveArticleConditions(),
            articleOrder.recent,
          );
        }),
      countArticles: (userId, vaultId) =>
        Effect.gen(function* () {
          yield* access.requireMember(userId, vaultId, "Not a member of this vault");
          const totals = yield* vaultFiles.vault(vaultId).query((d) =>
            d
              .select({ total: sql<number>`count(*)` })
              .from(wikiArticles)
              .where(and(...liveArticleConditions())),
          );
          return yield* oneTotal(totals);
        }),
    } satisfies WikiServiceShape;
  }),
);
