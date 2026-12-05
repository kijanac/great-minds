import { type DrizzleClient, topics, type TransactionClient } from "@great-minds/database";
import { eq, inArray, sql } from "drizzle-orm";

type Writer = DrizzleClient | TransactionClient;
type TopicRow = typeof topics.$inferSelect;
type TopicId = TopicRow["topicId"];

export const vacateSlugs = (client: Writer, topicIds: readonly TopicId[]) =>
  client
    .update(topics)
    .set({ slug: sql`'~' || ${topics.topicId}` })
    .where(inArray(topics.topicId, [...topicIds]));

export const saveTopics = (
  client: Writer,
  rows: readonly Pick<
    TopicRow,
    "topicId" | "slug" | "title" | "description" | "compiledFromHash"
  >[],
) =>
  client
    .insert(topics)
    .values([...rows])
    .onConflictDoUpdate({
      target: topics.topicId,
      set: {
        title: sql`excluded.title`,
        description: sql`excluded.description`,
        compiledFromHash: sql`excluded.compiled_from_hash`,
        articleStatus: sql`case when ${topics.articleStatus} = 'archived' then 'no_article' else ${topics.articleStatus} end`,
        supersededBy: null,
        updatedAt: sql`now()`,
      },
    });

export const markTopicRendered = (
  client: Writer,
  topicId: TopicId,
  renderedFromHash: TopicRow["renderedFromHash"],
) =>
  client
    .update(topics)
    .set({ articleStatus: "rendered", renderedFromHash, updatedAt: sql`now()` })
    .where(eq(topics.topicId, topicId));

export const archiveTopic = (
  client: Writer,
  topicId: TopicId,
  supersededBy: TopicRow["supersededBy"],
) =>
  client
    .update(topics)
    .set({ articleStatus: "archived", supersededBy, updatedAt: sql`now()` })
    .where(eq(topics.topicId, topicId));
