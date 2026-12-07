import { VaultFiles, wikiArticles, type VaultDatabase } from "@great-minds/database";
import {
  Forbidden,
  type PageParams,
  type WikiArticlePage,
  type WikiContents,
  type WikiListQuery,
} from "@great-minds/domain";
import { and, asc, desc, eq, or, sql, type SQL } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { pageEnvelope, oneTotal } from "../platform/pagination.ts";
import { type MemberGrant } from "../vaults/vault-access.ts";
import { tagSpelling } from "../sources/tag-spelling.ts";
import {
  countLiveArticles,
  liveArticleConditions,
  liveInboundLinks,
  wikiOverview,
} from "./wiki-articles.ts";

type WikiServiceShape = {
  readonly listArticles: (
    grant: MemberGrant,
    query: WikiListQuery,
  ) => Effect.Effect<WikiArticlePage, Forbidden>;
  readonly listRecent: (
    grant: MemberGrant,
    params: PageParams,
  ) => Effect.Effect<WikiArticlePage, Forbidden>;
  readonly countArticles: (grant: MemberGrant) => Effect.Effect<number, Forbidden>;
  readonly contents: (grant: MemberGrant) => Effect.Effect<WikiContents, Forbidden>;
};

const START_HERE = 8;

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
      sql`exists (select 1 from json_each(${wikiArticles.tags}) as tag_value where tag_value.value = ${tagSpelling(query.tag)})`,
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

    return {
      listArticles: ({ vaultId }, query) =>
        Effect.gen(function* () {
          return yield* listArticlePage(
            vaultFiles.vault(vaultId),
            query,
            listedArticleConditions(query),
            articleOrder[query.sort ?? "title"],
          );
        }),
      listRecent: ({ vaultId }, params) =>
        Effect.gen(function* () {
          return yield* listArticlePage(
            vaultFiles.vault(vaultId),
            params,
            liveArticleConditions(),
            articleOrder.recent,
          );
        }),
      countArticles: ({ vaultId }) => countLiveArticles(vaultFiles.vault(vaultId)),
      contents: ({ vaultId }) =>
        Effect.gen(function* () {
          const db = vaultFiles.vault(vaultId);
          const where = and(...liveArticleConditions());
          const [articles, startHere] = yield* Effect.all(
            [
              db.query((d) =>
                d
                  .select()
                  .from(wikiArticles)
                  .where(where)
                  .orderBy(articleOrder.title, wikiArticles.id),
              ),
              db.query((d) =>
                d
                  .select()
                  .from(wikiArticles)
                  .where(where)
                  .orderBy(articleOrder.linked, wikiArticles.id)
                  .limit(START_HERE),
              ),
            ],
            { concurrency: "unbounded" },
          );
          return { articles: articles.map(wikiOverview), start_here: startHere.map(wikiOverview) };
        }),
    } satisfies WikiServiceShape;
  }),
);
