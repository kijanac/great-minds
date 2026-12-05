import { VaultFiles, wikiArticles } from "@great-minds/database";
import { type Uuid } from "@great-minds/domain";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";

import {
  type ArchiveTransition,
  topicContentHash,
  type ValidatedTopic,
} from "./compile-contract.ts";
import { bodyContentHash, fileContentHash } from "../platform/crypto.ts";
import { openingSentence, parseFrontmatter, serializeFrontmatter } from "../platform/markdown.ts";
import { ContentStorage, vaultOwner } from "../platform/storage.ts";
import { archiveTopic, markTopicRendered } from "./topic-state.ts";
import { RandomBytesService, uuid4 } from "../platform/random.ts";

export const makeArticlePublisher = Effect.gen(function* () {
  const vaultFiles = yield* VaultFiles;
  const storage = yield* ContentStorage;
  const random = yield* RandomBytesService;

  const materializeArticle = (
    vaultId: Uuid,
    runId: Uuid,
    topic: ValidatedTopic,
    output: { readonly body: string; readonly tags: readonly string[] },
  ) =>
    Effect.gen(function* () {
      const tags = [...output.tags];
      const path = `wiki/${topic.slug}.md`;
      const precis = openingSentence(output.body) || topic.description;
      const previousRows = yield* vaultFiles.vault(vaultId).query((d) =>
        d
          .select({
            filePath: wikiArticles.filePath,
            fileHash: wikiArticles.fileHash,
            bodyHash: wikiArticles.bodyHash,
            archived: wikiArticles.archived,
          })
          .from(wikiArticles)
          .where(eq(wikiArticles.topicId, topic.topicId)),
      );
      const previous = previousRows[0];
      const previousPath = previous?.filePath;
      const bodyHash = bodyContentHash(output.body);
      const added = previous === undefined || previous.archived;
      const changed = !added && previous.bodyHash !== bodyHash;
      const content = serializeFrontmatter(
        {
          topic_id: topic.topicId,
          title: topic.title,
          description: topic.description,
          tags,
        },
        output.body,
      );
      const fileHash = fileContentHash(content);
      const rewritten = added || previousPath !== path || previous.fileHash !== fileHash;
      if (rewritten) yield* storage.writeText(vaultOwner(vaultId), path, content);
      const articleId = yield* uuid4(random);
      yield* vaultFiles.vault(vaultId).write((d) =>
        d
          .insert(wikiArticles)
          .values({
            id: articleId,
            topicId: topic.topicId,
            filePath: path,
            fileHash,
            bodyHash,
            title: topic.title,
            precis,
            tags,
            renderRunId: runId,
            addedRunId: runId,
            archived: false,
          })
          .onConflictDoUpdate({
            target: wikiArticles.topicId,
            set: {
              filePath: path,
              fileHash,
              bodyHash,
              title: topic.title,
              precis,
              tags,
              renderRunId: runId,
              ...(added ? { addedRunId: runId, archivedRunId: null } : {}),
              ...(changed ? { changedRunId: runId } : {}),
              archived: false,
              ...(rewritten ? { updatedAt: sql`now()` } : {}),
            },
          }),
      );
      // A carried topic can change slug; drop the article file at its old path.
      if (previousPath !== undefined && previousPath !== path && previousPath.startsWith("wiki/")) {
        yield* storage.deletePath(vaultOwner(vaultId), previousPath);
      }
      yield* vaultFiles
        .vault(vaultId)
        .write((d) => markTopicRendered(d, topic.topicId, topicContentHash(topic)));
    });

  const archiveTransitions = (
    vaultId: Uuid,
    runId: Uuid,
    transitions: readonly ArchiveTransition[],
  ) =>
    Effect.gen(function* () {
      for (const transition of transitions) {
        yield* vaultFiles
          .vault(vaultId)
          .write((d) => archiveTopic(d, transition.topicId, transition.supersededBy));
        const wikiPath = `wiki/${transition.slug}.md`;
        const content = yield* Effect.result(storage.readText(vaultOwner(vaultId), wikiPath));
        if (content._tag === "Failure") continue;
        const parsed = parseFrontmatter(content.success);
        const frontmatter: Record<string, unknown> = {
          ...parsed.frontmatter,
          archived: true,
        };
        if (transition.supersededBy !== null) {
          frontmatter.superseded_by = transition.supersededBy;
        }
        const archivePath = `archive/${transition.topicId}/${transition.slug}.md`;
        yield* storage.writeText(
          vaultOwner(vaultId),
          archivePath,
          serializeFrontmatter(frontmatter, parsed.body),
        );
        yield* storage.deletePath(vaultOwner(vaultId), wikiPath);
        yield* vaultFiles.vault(vaultId).write((d) =>
          d
            .update(wikiArticles)
            .set({
              filePath: archivePath,
              archived: true,
              archivedRunId: runId,
              updatedAt: sql`now()`,
            })
            .where(eq(wikiArticles.topicId, transition.topicId)),
        );
      }
    });

  return { archiveTransitions, materializeArticle };
});
