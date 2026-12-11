import {
  Conflict,
  ServiceUnavailable,
  type SessionContent,
  type SessionExportSelection,
  type SessionOrigin,
  type SessionOverview,
  type SessionResponse,
  type Uuid,
} from "@great-minds/domain";
import { Array as Arr, Effect } from "effect";
import GithubSlugger from "github-slugger";
import type { Heading, Paragraph, Root } from "mdast";
import { toString } from "mdast-util-to-string";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import { visit } from "unist-util-visit";

import { isPublished } from "../history/presentation.ts";
import { publishResearch } from "./research.ts";

interface PublicationExchange {
  readonly query: string | null;
  readonly answer: string | null;
}

export interface PublicationSection<E extends PublicationExchange = PublicationExchange> {
  readonly exchanges: readonly E[];
  readonly origin: SessionOrigin | null;
}

export interface PublicationLinks {
  readonly webUrl: URL;
  readonly vaultId: Uuid;
}

export interface Publication {
  readonly title: string;
  readonly tree: Root;
  readonly markdown: string;
}

const markdown = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkStringify, {
    bullet: "-",
    fences: true,
    handlers: {
      html: (node) =>
        node.value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
    },
  });
const heading = (depth: Heading["depth"], value: string): Heading => ({
  type: "heading",
  depth,
  children: [{ type: "text", value }],
});
const paragraph = (value: string): Paragraph => ({
  type: "paragraph",
  children: [{ type: "text", value }],
});

export const publicationLink = (value: string, links: PublicationLinks): string => {
  if (value.startsWith("#")) return value;
  if (/^(https?:|mailto:)/iu.test(value)) {
    const url = URL.parse(value);
    return url?.href ?? "";
  }
  if (!/^(raw|wiki)\//u.test(value)) return "";
  const url = new URL(`/doc/${value}`, links.webUrl);
  url.searchParams.set("vault", links.vaultId);
  return url.href;
};

export const compilePublication = <E extends PublicationExchange>(
  sections: readonly PublicationSection<E>[],
  links: PublicationLinks,
) => {
  const tree: Root = { type: "root", children: [] };
  const slugger = new GithubSlugger();
  const firstQuestion = sections[0]?.exchanges[0]?.query;
  const title = firstQuestion || "Conversation";
  let questionNumber = 0;
  let privateLinks = false;
  let notesAnchor: string | undefined;
  const addHeading = (node: Heading) => {
    const id = slugger.slug(toString(node));
    node.data = { hProperties: { id } };
    return id;
  };
  const pushHeading = (depth: Heading["depth"], value: string) => {
    const node = heading(depth, value);
    tree.children.push(node);
    return addHeading(node);
  };

  if (firstQuestion == null) pushHeading(1, title);

  const rendered = sections.flatMap((section, sectionIndex) => {
    const note = sectionIndex > 0;
    if (note && section.exchanges.length) notesAnchor ??= pushHeading(2, "Attached notes");
    const passage = section.origin?.passage ?? null;
    return section.exchanges.map((exchange, index) => {
      const depth = note ? 3 : index === 0 ? 1 : 2;
      const anchor = exchange.query === null ? "" : pushHeading(depth, exchange.query);
      const excerpt: Root = { type: "root", children: [] };
      if (index === 0 && passage !== null) {
        if (passage.context.length > 0)
          excerpt.children.push({ type: "blockquote", children: [paragraph(passage.context)] });
        if (passage.quote !== passage.context)
          excerpt.children.push(paragraph(`Selected passage: ${passage.quote}`));
        tree.children.push(...excerpt.children);
      }
      const headings = new Map<string, string>();
      const turn = { exchange, anchor, note, excerpt, headings };
      if (exchange.answer === null) return { ...turn, answer: null };
      const answer = markdown.parse(exchange.answer);
      const scope = `q${++questionNumber}`;
      const localSlugger = new GithubSlugger();
      let shallowest = 6;
      visit(answer, "heading", (node) => {
        shallowest = Math.min(shallowest, node.depth);
      });
      const answerDepth = exchange.query === null ? Math.max(1, depth - 1) : depth;
      let precedingDepth = answerDepth;
      visit(answer, (node) => {
        delete node.position;
        if (node.type === "heading") {
          const localId = localSlugger.slug(toString(node));
          const levels: readonly Heading["depth"][] = [1, 2, 3, 4, 5, 6];
          node.depth =
            levels[Math.min(5, answerDepth + node.depth - shallowest, precedingDepth)] ?? 6;
          precedingDepth = node.depth;
          headings.set(localId, addHeading(node));
        }
        if (
          node.type === "footnoteDefinition" ||
          node.type === "footnoteReference" ||
          node.type === "definition" ||
          node.type === "linkReference" ||
          node.type === "imageReference"
        ) {
          node.identifier = `${scope}-${node.identifier}`;
          node.label = node.identifier;
        }
        if (node.type === "table") {
          const columns = node.children.reduce(
            (count, row) => Math.max(count, row.children.length),
            0,
          );
          node.align = Array.from({ length: columns }, (_, index) => node.align?.[index] ?? null);
          for (const row of node.children)
            while (row.children.length < columns)
              row.children.push({ type: "tableCell", children: [] });
        }
      });
      visit(answer, (node) => {
        if (node.type !== "link" && node.type !== "definition" && node.type !== "image") return;
        if (node.url.startsWith("#")) {
          const localId = URL.parse(node.url, "https://publication.invalid/")?.hash.slice(1);
          let decoded = localId;
          try {
            decoded = localId === undefined ? undefined : decodeURIComponent(localId);
          } catch {
            decoded = undefined;
          }
          const target = decoded === undefined ? undefined : headings.get(decoded);
          node.url = target === undefined ? "" : `#${target}`;
        } else {
          const original = node.url;
          node.url = publicationLink(original, links);
          if (/^(raw|wiki)\//u.test(original)) {
            node.title = "Great Minds access required";
            privateLinks = true;
          }
        }
      });
      tree.children.push(...answer.children);
      return { ...turn, answer };
    });
  });
  if (privateLinks)
    tree.children.push(paragraph("Links to Great Minds require access to the original vault."));
  return { title, tree, markdown: markdown.stringify(tree), rendered, notesAnchor, privateLinks };
};

export const sharedSessionPublication = (session: SessionResponse, links: PublicationLinks) => {
  const {
    rendered,
    markdown: body,
    notesAnchor,
    privateLinks,
  } = compilePublication(
    [session, ...session.threads]
      .filter((part) => part.availability === "available")
      .map((part) => ({
        origin: part.session.origin,
        exchanges: part.exchanges.filter(isPublished),
      })),
    links,
  );
  if (!Arr.isArrayNonEmpty(rendered)) return { markdown: body };
  const turns = Arr.map(rendered, ({ exchange, anchor, answer, excerpt, headings, note }) => ({
    query: exchange.query,
    status: exchange.status,
    anchor,
    answer: answer?.children.length ? markdown.stringify(answer) : "",
    sources: publishResearch(exchange),
    ...(note ? { note: true as const } : {}),
    ...(excerpt.children.length ? { excerpt: markdown.stringify(excerpt) } : {}),
    ...(headings.size ? { heading_ids: Object.fromEntries(headings) } : {}),
  }));
  return {
    markdown: body,
    reading: { turns, notes_anchor: notesAnchor ?? null, requires_vault: privateLinks },
  };
};

export const prepareSessionPublication = (
  session: SessionResponse,
  links: PublicationLinks,
  selection: SessionExportSelection = {},
) =>
  Effect.gen(function* () {
    const all = selection.messages === undefined;
    const remaining = new Set(
      selection.messages?.map((message) =>
        JSON.stringify([message.session_id, message.exchange_id, message.role]),
      ),
    );
    const section = (session: SessionOverview, content: SessionContent) =>
      Effect.gen(function* () {
        if (
          content.activity !== null ||
          content.exchanges.some((exchange) => exchange.status === "running")
        )
          return yield* new Conflict({
            detail:
              "Wait for the conversation and attached notes to finish saving before exporting.",
          });
        const exchanges = content.exchanges.map((exchange) => {
          const include = (role: "user" | "assistant") =>
            all || remaining.delete(JSON.stringify([session.id, exchange.exchange_id, role]));
          return {
            query: include("user") ? exchange.query : null,
            answer: include("assistant") ? exchange.answer : null,
          };
        });
        return {
          origin: exchanges[0]?.query == null ? null : session.origin,
          exchanges: exchanges.filter(
            (exchange) => exchange.query !== null || exchange.answer !== null,
          ),
        };
      });
    const sections = [yield* section(session.session, session)];
    for (const thread of session.threads) {
      if (thread.availability === "unavailable")
        return yield* new ServiceUnavailable({
          detail:
            "An attached note could not be loaded. Reload the conversation and try exporting again.",
        });
      sections.push(yield* section(thread.session, thread));
    }
    if (remaining.size > 0)
      return yield* new Conflict({
        detail:
          "Some selected messages are no longer available. Reopen export and select them again.",
      });
    const { title, tree, markdown } = compilePublication(sections, links);
    return { title, tree, markdown } satisfies Publication;
  });
