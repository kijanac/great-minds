import { ApiError } from "@great-minds/client";
import { SessionId, Uuid, type ReplySnapshot, type SourceDocument } from "@great-minds/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadPanelContent } from "#lib/panel-content.ts";
import { run, stream } from "./app";
import { requestCode } from "./auth";
import { streamReply } from "./replies";
import { fetchWikiArticles } from "./wiki";

const id = Uuid.make("00000000-0000-4000-8000-000000000001");
const otherVault = Uuid.make("00000000-0000-4000-8000-0000000000cc");
const fetchRequest = vi.fn<typeof fetch>();

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("vault_id", id);
  fetchRequest.mockReset();
  vi.stubGlobal("fetch", fetchRequest);
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function collect(source: AsyncIterable<unknown>) {
  const events: unknown[] = [];
  for await (const event of source) events.push(event);
  return events;
}

const frames = (body: string) =>
  new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });

const reply: ReplySnapshot = {
  reply_id: id,
  session_id: SessionId.make(id),
  status: "running",
  answer: "Partial answer",
  citations: [],
  sources: [],
  error: null,
  version: 1,
  created_at: new Date("2026-01-01T00:00:00Z"),
  updated_at: new Date("2026-01-01T00:00:00Z"),
};
const message = (snapshot: unknown) => `data: ${JSON.stringify(snapshot)}\n\n`;

describe("browser API boundaries", () => {
  it("rejects invalid input through its Promise without HTTP", async () => {
    const pending = requestCode("invalid");
    await expect(pending).rejects.toMatchObject({ _tag: "ApiError", message: "Invalid request" });
    expect(fetchRequest).not.toHaveBeenCalled();
  });

  it("reads the vault it was given, not the one selected when the effect runs", async () => {
    const articles = fetchWikiArticles(id, { limit: 50, offset: 50 });
    expect(fetchRequest).not.toHaveBeenCalled();
    localStorage.setItem("vault_id", otherVault);
    fetchRequest.mockResolvedValueOnce(
      Response.json({ items: [], pagination: { limit: 50, offset: 50, total: 50 } }),
    );
    await run(articles);
    const url = new URL(new Request(...fetchRequest.mock.calls[0]!).url);
    expect(url.pathname).toBe(`/v1/vaults/${id}/wiki`);
    expect(url.searchParams.get("offset")).toBe("50");
  });

  it("keeps dependent reads in the original vault and aborts both chunk requests", async () => {
    const document = Promise.withResolvers<Response>();
    const article = {
      kind: "source",
      id,
      vault_id: id,
      file_path: "raw/source.md",
      body_hash: "synthetic",
      source_type: "upload",
      etag: null,
      url: null,
      canonical_url: null,
      origin: null,
      provenance_session_id: null,
      provenance_exchange_id: null,
      provenance_session_query: null,
      provenance_source_doc_path: null,
      provenance_source_anchor: null,
      provenance_anchored_to: null,
      provenance_anchored_section: null,
      provenance_intent: null,
      title: null,
      precis: null,
      author: null,
      published_date: null,
      genre: null,
      tags: [],
      derived_extras: {},
      created_at: null,
      updated_at: null,
    } satisfies SourceDocument;
    fetchRequest
      .mockReturnValueOnce(document.promise)
      .mockImplementation(() => new Promise(() => {}));
    const controller = new AbortController();
    const panel = run(
      loadPanelContent(
        {
          type: "raw",
          document_id: id,
          label: "original label",
          ranges: [
            { start: 0, end: 1 },
            { start: 3, end: 4 },
          ],
          title: null,
          scope: null,
          path: null,
          thinking: null,
        },
        { scope: "vault", vaultId: id },
      ),
      { signal: controller.signal },
    );
    const result = expect(panel).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(fetchRequest).toHaveBeenCalledOnce());
    localStorage.setItem("vault_id", otherVault);
    document.resolve(Response.json({ article, body: "", archived: false, superseded_by: null }));
    await vi.waitFor(() => expect(fetchRequest).toHaveBeenCalledTimes(3));
    const [source, ...chunks] = fetchRequest.mock.calls.map((args) => new Request(...args));
    expect(new URL(source!.url).pathname).toBe(`/v1/vaults/${id}/raw/sources/${id}`);
    const urls = chunks.map((request) => new URL(request.url));
    expect(urls.map((url) => url.pathname)).toEqual(Array(2).fill(`/v1/vaults/${id}/chunks`));
    expect(urls.map((url) => url.searchParams.get("path"))).toEqual(
      Array(2).fill(article.file_path),
    );
    expect(urls.map((url) => url.searchParams.get("start")).sort()).toEqual(["0", "3"]);
    controller.abort();
    await result;
    expect(chunks.every((request) => request.signal.aborted)).toBe(true);
  });

  it("rejects malformed messages rather than silently skipping or retrying them", async () => {
    for (const data of ["{bad-json", '{"status":"completed"}']) {
      fetchRequest.mockResolvedValueOnce(frames(`data: ${data}\n\nevent: done\ndata: \n\n`));
      await expect(collect(stream(streamReply(id, id)))).rejects.toBeInstanceOf(ApiError);
    }
    expect(fetchRequest).toHaveBeenCalledTimes(2);
  });

  it("stops on done without exposing a synthetic application event", async () => {
    fetchRequest.mockResolvedValueOnce(
      frames(
        "event: connected\ndata: not-json\n\nevent: done\ndata: \n\ndata: {invalid-after-done\n\n",
      ),
    );
    expect(await collect(stream(streamReply(id, id)))).toEqual([]);
    expect(fetchRequest).toHaveBeenCalledOnce();
  });

  it("delivers decoded snapshots through terminal status and releases the stream", async () => {
    const terminal = { ...reply, status: "completed", version: 2 };
    let cancelled = false;
    fetchRequest.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                message(reply) + message(terminal) + "data: {invalid-after-terminal\n\n",
              ),
            );
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
    );
    expect(await collect(stream(streamReply(id, id)))).toEqual([reply, terminal]);
    expect(cancelled).toBe(true);
    expect(fetchRequest).toHaveBeenCalledOnce();
  });
});
