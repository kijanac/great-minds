import { SessionId, Uuid, type ReplySnapshot } from "@great-minds/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestCode } from "./auth";
import { streamReply } from "./replies";
import { fetchWikiArticles } from "./wiki";
import { ApiError } from "@great-minds/client";

const id = Uuid.make("00000000-0000-4000-8000-000000000001");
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

  it("reads the vault it was given, not the one selected when the request runs", async () => {
    const requested = Uuid.make("00000000-0000-4000-8000-0000000000cc");
    fetchRequest.mockResolvedValueOnce(
      Response.json({ items: [], pagination: { limit: 50, offset: 0, total: 0 } }),
    );
    await fetchWikiArticles(requested, { limit: 50 });
    const [request] = fetchRequest.mock.calls[0] ?? [];
    const url = new URL(request instanceof Request ? request.url : String(request));
    expect(url.pathname.split("/").at(-2)).toBe(requested);
    expect(localStorage.getItem("vault_id")).toBe(id);
  });

  it("rejects malformed messages rather than silently skipping or retrying them", async () => {
    for (const data of ["{bad-json", '{"status":"completed"}']) {
      fetchRequest.mockResolvedValueOnce(frames(`data: ${data}\n\nevent: done\ndata: \n\n`));
      await expect(collect(streamReply(id, id))).rejects.toBeInstanceOf(ApiError);
    }
    expect(fetchRequest).toHaveBeenCalledTimes(2);
  });

  it("stops on done without exposing a synthetic application event", async () => {
    fetchRequest.mockResolvedValueOnce(
      frames(
        "event: connected\ndata: not-json\n\nevent: done\ndata: \n\ndata: {invalid-after-done\n\n",
      ),
    );
    expect(await collect(streamReply(id, id))).toEqual([]);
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
    expect(await collect(streamReply(id, id))).toEqual([reply, terminal]);
    expect(cancelled).toBe(true);
    expect(fetchRequest).toHaveBeenCalledOnce();
  });
});
