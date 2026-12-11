import type {
  SessionDetail,
  SessionExchange,
  SessionOrigin,
  SessionResponse,
  ThinkingSource,
} from "@great-minds/domain";
import { Effect, Result } from "effect";
import { OfficeParser } from "officeparser";
import { describe, expect, it } from "vitest";

import {
  compilePublication,
  prepareSessionPublication,
  sharedSessionPublication,
} from "../src/conversations/publication/markdown.ts";
import { makePdfRenderer } from "../src/conversations/publication/pdf.ts";
import { NodeFilesLive } from "../src/platform/node-files.ts";
import { sessionId, uuid, vaultId } from "./fixtures/conversation-history.ts";

const links = { webUrl: new URL("https://research.example"), vaultId };
const exchange = (
  index: number,
  answer: string,
  status: SessionExchange["status"] = "completed",
): SessionExchange => ({
  exchange_id: uuid(index),
  reply_id: uuid(index + 100),
  version: 1,
  status,
  error: null,
  query: `Question ${index}`,
  answer,
  citations: [],
  sources: [],
  ts: new Date("2026-01-01"),
});
const overview = (query: string, origin: SessionOrigin | null) => ({
  id: sessionId,
  query,
  created_at: new Date("2026-01-01"),
  updated_at: new Date("2026-01-01"),
  user_id: uuid(2),
  origin,
  origin_title: null,
});
const session = (
  exchanges: readonly SessionExchange[],
  threads: readonly SessionDetail[] = [],
): SessionResponse => ({
  availability: "available",
  session: overview("Root", null),
  activity: null,
  exchanges,
  threads,
});
const origin = {
  kind: "answer",
  session_id: sessionId,
  exchange_id: uuid(1),
  passage: {
    quote: "SELECTED_PASSAGE",
    context: "RECORDED_PARAGRAPH",
    section: null,
    occurrence: 1,
  },
} as const;
const note = (): Extract<SessionDetail, { availability: "available" }> => ({
  availability: "available",
  activity: null,
  session: overview("Attached note", origin),
  exchanges: [exchange(3, "ATTACHED_NOTE[^1]\n\n[^1]: NOTE_CITATION")],
});

describe("conversation publication", () => {
  it("includes saved private partials and attached notes without widening public selection", async () => {
    const source = (label: string): ThinkingSource => ({
      label,
      type: "search",
      document_id: null,
      title: null,
      scope: "kb",
      path: null,
      thinking: null,
    });
    const attachment = note();
    const root = session(
      [
        {
          ...exchange(1, "## Evidence\n\nSTOPPED_PROSE", "stopped"),
          sources: [source("STOPPED_TRACE")],
        },
        { ...exchange(2, "PRIVATE_PARTIAL", "failed"), sources: [source("FAILED_TRACE")] },
      ],
      [
        {
          ...attachment,
          exchanges: attachment.exchanges.map((item) => ({
            ...item,
            sources: [source("NOTE_TRACE")],
          })),
        },
      ],
    );
    const publication = await Effect.runPromise(prepareSessionPublication(root, links));
    for (const value of [
      "STOPPED_PROSE",
      "PRIVATE_PARTIAL",
      "ATTACHED_NOTE",
      "RECORDED_PARAGRAPH",
      "SELECTED_PASSAGE",
      "NOTE_CITATION",
    ])
      expect(publication.markdown).toContain(value.replaceAll("_", "\\_"));
    expect(publication.markdown).not.toMatch(/Response (stopped|failed|in progress)|TRACE/u);
    const shared = sharedSessionPublication(
      {
        ...root,
        exchanges: [
          ...root.exchanges,
          { ...exchange(4, "IN_PROGRESS", "running"), sources: [source("RUNNING_TRACE")] },
          { ...exchange(5, "", "stopped"), sources: [source("STOPPED_BEFORE_ANSWER")] },
        ],
      },
      links,
    );
    for (const value of ["STOPPED_PROSE", "ATTACHED_NOTE", "RECORDED_PARAGRAPH", "NOTE_CITATION"])
      expect(shared.markdown).toContain(value.replaceAll("_", "\\_"));
    expect(shared.markdown).not.toMatch(/PRIVATE|IN.PROGRESS|TRACE/u);
    expect(
      shared.reading?.turns.map(({ query, status, sources }) => [query, status, sources[0]?.label]),
    ).toEqual([
      ["Question 1", "stopped", "STOPPED_TRACE"],
      ["Question 5", "stopped", "STOPPED_BEFORE_ANSWER"],
      ["Question 3", "completed", "NOTE_TRACE"],
    ]);
    expect(shared.reading?.turns[1]?.answer).toBe("");
    expect(shared.reading?.turns[2]).toMatchObject({
      note: true,
      excerpt: expect.stringContaining("RECORDED\\_PARAGRAPH"),
    });
    const noteQuestion = await Effect.runPromise(
      prepareSessionPublication(root, links, {
        messages: [{ session_id: sessionId, exchange_id: uuid(3), role: "user" }],
      }),
    );
    expect(noteQuestion.markdown).toContain("RECORDED\\_PARAGRAPH");
  });

  it("selects either side independently without leaking excluded questions or note context", async () => {
    const root = session(
      [
        exchange(1, "FIRST_ANSWER[^1]\n\n[^1]: FIRST_CITATION"),
        exchange(2, "EXCLUDED_ANSWER"),
        exchange(4, "LAST_ANSWER"),
      ],
      [note()],
    );
    const publication = await Effect.runPromise(
      prepareSessionPublication(root, links, {
        messages: [
          { session_id: sessionId, exchange_id: uuid(4), role: "assistant" },
          { session_id: sessionId, exchange_id: uuid(1), role: "assistant" },
          { session_id: sessionId, exchange_id: uuid(2), role: "user" },
          { session_id: sessionId, exchange_id: uuid(3), role: "assistant" },
          { session_id: sessionId, exchange_id: uuid(1), role: "assistant" },
        ],
      }),
    );
    expect(publication.title).toBe("Conversation");
    expect(publication.markdown).not.toMatch(/Question [134]|EXCLUDED|RECORDED|SELECTED/u);
    const positions = ["FIRST\\_ANSWER", "Question 2", "LAST\\_ANSWER", "ATTACHED\\_NOTE"].map(
      (text) => publication.markdown.indexOf(text),
    );
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(publication.markdown.split("FIRST\\_ANSWER")).toHaveLength(2);
    expect(publication.markdown).toContain("FIRST\\_CITATION");
    expect(publication.markdown).toContain("NOTE\\_CITATION");
    const unknown = await Effect.runPromise(
      Effect.result(
        prepareSessionPublication(root, links, {
          messages: [{ session_id: sessionId, exchange_id: uuid(999), role: "user" }],
        }),
      ),
    );
    expect(unknown).toMatchObject({ _tag: "Failure", failure: { _tag: "Conflict" } });
  });

  it("refuses active roots, saving children, and unreadable required notes", async () => {
    const child = note();
    const inputs = [
      {
        ...session([exchange(1, "partial", "running")]),
        activity: { reply_id: uuid(101), status: "running" as const },
      },
      session(
        [exchange(1, "saved")],
        [{ ...child, activity: { reply_id: uuid(103), status: "settling" } }],
      ),
      session(
        [exchange(1, "saved")],
        [{ availability: "unavailable", session: child.session, detail: "unreadable" }],
      ),
    ];
    const tags: string[] = [];
    for (const input of inputs) {
      const result = await Effect.runPromise(
        Effect.result(prepareSessionPublication(input, links)),
      );
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) tags.push(result.failure._tag);
    }
    expect(tags).toEqual(["Conflict", "Conflict", "ServiceUnavailable"]);
  });

  it("scopes citations and heading links and gives vault citations real absolute destinations", () => {
    const body =
      "## Evidence\n\nClaim[^1] and repeat[^1]. [Heading](#evidence). [Source][source].\n\n[^1]: CITATION\n\n[source]: raw/source.md#%5Ep7";
    const publication = compilePublication(
      [
        {
          origin: null,
          exchanges: [exchange(1, body), exchange(2, body.replace("CITATION", "SECOND"))],
        },
      ],
      links,
    );
    expect(publication.markdown.match(/\[\^q1-1\]/gu)).toHaveLength(3);
    expect(publication.markdown.match(/\[\^q2-1\]/gu)).toHaveLength(3);
    expect(publication.markdown).toContain("[Heading](#evidence)");
    expect(publication.markdown).toContain("[Heading](#evidence-1)");
    expect(publication.markdown).toContain(
      `https://research.example/doc/raw/source.md?vault=${vaultId}#%5Ep7`,
    );
    expect(publication.markdown).toContain("Great Minds access required");
    expect(publication.markdown).toContain("[Source][q2-source]");
  });

  it("renders representative Markdown as tagged PDF and rejects missing glyphs", async () => {
    const renderer = await Effect.runPromise(
      makePdfRenderer(process.env.TYPST_BINARY ?? "typst").pipe(Effect.provide(NodeFilesLive)),
    );
    const body =
      '## Evidence\n\nPROSEMARKER 💡\n\n**Strong**, *emphasis*, ~~deleted~~, `inline` and a citation.[^1]\n\n[^1]: FIRST_CITATION [source](https://example.org)\n\n> A quotation.\n\n- [x] LISTMARKER Done\n- [ ] Open\n\n1. First\n2. Second\n\n| Claim | Evidence |\n| --- | --- |\n| **TABLEMARKER Rich cell** | [source][ref] |\n\n[ref]: https://example.org/evidence\n\n![Image description](https://example.org/image.png)\n\n```js\nconst answer = 42;\n```\n\nLiteral #panic("injected") and <script>text</script>.\n\nÉléments Ελληνικά Русский 中文 العربية.\n\n---\n\nEnd.';
    const publication = await Effect.runPromise(
      prepareSessionPublication(
        session([exchange(1, body), exchange(2, "Second[^1]\n\n[^1]: SECOND_CITATION")]),
        links,
        {
          messages: [
            { session_id: sessionId, exchange_id: uuid(1), role: "assistant" },
            { session_id: sessionId, exchange_id: uuid(2), role: "user" },
            { session_id: sessionId, exchange_id: uuid(2), role: "assistant" },
          ],
        },
      ),
    );
    const bytes = await Effect.runPromise(
      renderer.render(publication, "a4", new Date("2026-01-01")),
    );
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
    expect(new TextDecoder().decode(bytes.subarray(-20))).toContain("%%EOF");
    const parsed = await OfficeParser.parseOffice(Buffer.from(bytes), { allowRemoteAssets: false });
    const text = (await parsed.to("text")).value;
    expect(text).not.toContain("Question 1");
    expect(text).toContain("Question 2");
    for (const marker of [
      "PROSEMARKER",
      "LISTMARKER",
      "TABLEMARKER",
      "FIRST_CITATION",
      "SECOND_CITATION",
      "💡",
    ])
      expect(text).toContain(marker);
    const singleMessages = session(
      [exchange(1, "## First answer\n\nFirst"), exchange(2, "## Later answer\n\nLater")],
      [note()],
    );
    for (const index of [1, 2, 3]) {
      for (const role of ["user", "assistant"] as const) {
        const selected = await Effect.runPromise(
          prepareSessionPublication(singleMessages, links, {
            messages: [{ session_id: sessionId, exchange_id: uuid(index), role }],
          }),
        );
        await Effect.runPromise(renderer.render(selected, "a4", new Date("2026-01-01")));
      }
    }
    const unsupported = compilePublication(
      [{ origin: null, exchanges: [exchange(1, "မြန်မာစာ")] }],
      links,
    );
    const result = await Effect.runPromise(
      Effect.result(renderer.render(unsupported, "a4", new Date("2026-01-01"))),
    );
    expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "ServiceUnavailable" } });
    expect(unsupported.markdown).toContain("မြန်မာစာ");
  });
});
