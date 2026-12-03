import { FileFingerprint, Forbidden, SessionId, Unauthorized, Uuid } from "@great-minds/domain";
import { Effect, Fiber, Schema, Stream } from "effect";
import { HttpClientRequest } from "effect/http";
import { describe, expect, it } from "vitest";

import { ApiError, makeApi } from "../src/runtime.ts";
import { followSnapshots } from "../src/sse.ts";

const vaultId = Uuid.make("018f6a2e-0000-7000-8000-000000000001", {
  disableChecks: true,
});
const baseUrl = "http://test.local/api";

interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly body: string;
}

function fetchResponding(respond: (request: RecordedRequest) => Response | Promise<Response>) {
  const requests: RecordedRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const recorded = {
      url: request.url,
      method: request.method,
      authorization: request.headers.get("authorization"),
      body: await request.text(),
    };
    requests.push(recorded);
    return respond(recorded);
  };
  return { fetchImpl, requests };
}

const fingerprint = FileFingerprint.make("a".repeat(64));
const upload = (api: ReturnType<typeof makeApi>["api"]) => {
  const form = new FormData();
  form.append("file", new Blob(["upload"]), "note.md");
  return api.ingest.uploadFileIngestFile({
    params: { vault_id: vaultId, batch_id: vaultId, hash: fingerprint },
    payload: form,
  });
};
const isUpload = (url: string) => url.includes("/file-ingests/");
const noContent = () => new Response(null, { status: 204 });

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const vaultDetail = {
  id: vaultId,
  name: "Research",
  owner_id: vaultId,
  created_at: new Date("2026-08-28T00:00:00Z"),
  role: "owner",
  member_count: 1,
  article_count: 3,
};

const unauthorized = () => json(401, { _tag: "Unauthorized", detail: "Token expired" });

describe("makeApi", () => {
  it("aborts the export HTTP request when its owning fiber is interrupted", async () => {
    const started = Promise.withResolvers<Request>();
    let aborts = 0;
    const fetchImpl: typeof fetch = (input, init) => {
      const request = new Request(input, init);
      started.resolve(request);
      return new Promise<Response>((_, reject) => {
        request.signal.addEventListener(
          "abort",
          () => {
            aborts += 1;
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
    };
    const { api, fork } = makeApi({
      baseUrl,
      fetch: fetchImpl,
      token: Effect.succeed("access-1"),
    });
    const owner = fork(
      api.sessions.exportSession({
        params: {
          vault_id: vaultId,
          session_id: SessionId.make("00000000-0000-4000-8000-00000000c003"),
        },
        payload: { format: "pdf" },
      }),
    );
    const request = await started.promise;
    expect(await request.json()).toEqual({ format: "pdf" });
    await Effect.runPromise(Fiber.interrupt(owner));
    expect(request.signal.aborted).toBe(true);
    expect(aborts).toBe(1);
  });

  it("keeps API, stream, and upload requests within their CORS header contracts", async () => {
    const sent: Request[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      sent.push(request);
      if (request.url.startsWith("https://uploads.test/")) return new Response(null);
      if (request.headers.get("authorization") !== "Bearer access-1") return unauthorized();
      if (request.url.endsWith("/stream")) return sseResponse(['data: {"n":1}\n\n']);
      if (isUpload(request.url)) return noContent();
      return json(200, vaultDetail);
    };
    const { api, externalHttp, run, stream } = makeApi({
      baseUrl,
      fetch: fetchImpl,
      token: Effect.succeed("access-1"),
    });

    await run(api.vaults.getVault({ params: { vault_id: vaultId } }));
    await run(upload(api));
    await collect(
      stream(
        Stream.unwrap(
          api.jobs.streamJob({
            params: { vault_id: vaultId, job_id: vaultId },
          }),
        ),
      ),
    );
    await run(
      externalHttp.execute(
        HttpClientRequest.put("https://uploads.test/file").pipe(
          HttpClientRequest.bodyText("upload"),
        ),
      ),
    );

    expect(sent).toHaveLength(4);
    for (const request of sent) {
      const allowed = request.url.startsWith("https://uploads.test/")
        ? ["content-type", "content-length"]
        : ["accept", "authorization", "content-type"];
      expect([...request.headers.keys()].filter((name) => !allowed.includes(name))).toEqual([]);
    }
  });

  it("attaches the stored bearer token and decodes the contract response", async () => {
    const { fetchImpl, requests } = fetchResponding(() => json(200, vaultDetail));
    const { api, run } = makeApi({
      baseUrl,
      fetch: fetchImpl,
      token: Effect.succeed("access-1"),
    });

    const detail = await run(api.vaults.getVault({ params: { vault_id: vaultId } }));

    expect(detail).toEqual(vaultDetail);
    expect(requests).toEqual([
      {
        url: `http://test.local/api/vaults/${vaultId}`,
        method: "GET",
        authorization: "Bearer access-1",
        body: "",
      },
    ]);
  });

  it("decodes declared errors into catchable domain errors", async () => {
    const { fetchImpl } = fetchResponding(() =>
      json(403, {
        _tag: "Forbidden",
        detail: "Only vault members can perform this action",
      }),
    );
    const { api, run } = makeApi({
      baseUrl,
      fetch: fetchImpl,
      token: Effect.succeed("access-1"),
    });

    const recovered = await run(
      api.vaults
        .getVault({ params: { vault_id: vaultId } })
        .pipe(Effect.catchTag("Forbidden", (error) => Effect.succeed(error.detail))),
    );

    expect(recovered).toBe("Only vault members can perform this action");
    const failure = await run(api.vaults.getVault({ params: { vault_id: vaultId } })).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Forbidden);
  });

  it("maps undeclared statuses and transport failures to ApiError", async () => {
    const server = fetchResponding(() => json(500, { detail: "hidden" }));
    const offline = fetchResponding(() => Promise.reject(new TypeError("offline")));

    const onServer = makeApi({
      baseUrl,
      fetch: server.fetchImpl,
      token: Effect.succeed("access-1"),
    });
    const whenOffline = makeApi({
      baseUrl,
      fetch: offline.fetchImpl,
      token: Effect.succeed("access-1"),
    });
    const getVault = ({ api, run }: typeof onServer) =>
      run(api.vaults.getVault({ params: { vault_id: vaultId } })).catch((error: unknown) => error);

    const serverFailure = await getVault(onServer);
    const offlineFailure = await getVault(whenOffline);

    expect(serverFailure).toBeInstanceOf(ApiError);
    expect((serverFailure as ApiError).message).toBe("Request failed (500)");
    expect((offlineFailure as ApiError).message).toBe("Network error");
  });

  it("sends unauthenticated requests without a bearer and returns the 401 as Unauthorized", async () => {
    const { fetchImpl, requests } = fetchResponding(() => unauthorized());
    const { api, run } = makeApi({ baseUrl, fetch: fetchImpl });

    const failure = await run(api.vaults.getVault({ params: { vault_id: vaultId } })).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(Unauthorized);
    expect(requests.map((request) => request.authorization)).toEqual([null]);
  });
});

const sseResponse = (frames: readonly string[], onCancel?: () => void) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        for (const frame of frames) controller.enqueue(encoder.encode(frame));
        controller.close();
      },
      cancel() {
        onCancel?.();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );

const openEnded = (frames: readonly string[], onCancel?: () => void) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        for (const frame of frames) controller.enqueue(encoder.encode(frame));
      },
      cancel() {
        onCancel?.();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );

async function collect<A>(iterable: AsyncIterable<A>): Promise<A[]> {
  const items: A[] = [];
  for await (const item of iterable) items.push(item);
  return items;
}

describe("makeApi streams", () => {
  it("decodes server-sent events from a contract stream endpoint", async () => {
    const { fetchImpl, requests } = fetchResponding(() =>
      sseResponse([
        "event: connected\ndata: {}\n\n",
        'data: {"n":1}\n\n',
        "event: done\ndata: \n\n",
      ]),
    );
    const { api, stream } = makeApi({
      baseUrl,
      fetch: fetchImpl,
      token: Effect.succeed("access-1"),
    });

    const events = await collect(
      stream(
        Stream.unwrap(
          api.jobs.streamJob({
            params: { vault_id: vaultId, job_id: vaultId },
          }),
        ),
      ),
    );

    expect(events.map((event) => [event.event, event.data])).toEqual([
      ["connected", "{}"],
      ["message", '{"n":1}'],
      ["done", ""],
    ]);
    expect(requests[0].authorization).toBe("Bearer access-1");
  });

  it("rejects the iteration with AbortError when the abort signal fires", async () => {
    let cancelled = false;
    const { fetchImpl } = fetchResponding(() =>
      openEnded(['data: {"n":1}\n\n'], () => {
        cancelled = true;
      }),
    );
    const { api, stream } = makeApi({
      baseUrl,
      fetch: fetchImpl,
      token: Effect.succeed("access-1"),
    });
    const controller = new AbortController();

    const seen: string[] = [];
    const consume = async () => {
      for await (const event of stream(
        Stream.unwrap(
          api.jobs.streamJob({
            params: { vault_id: vaultId, job_id: vaultId },
          }),
        ),
        controller.signal,
      )) {
        seen.push(event.data);
        controller.abort();
      }
    };

    await expect(consume()).rejects.toMatchObject({ name: "AbortError" });
    expect(seen).toEqual(['{"n":1}']);
    expect(cancelled).toBe(true);
  });

  it("interrupts a blocked stream pull and cancels its response body", async () => {
    const pulling = Promise.withResolvers<void>();
    let cancelled = false;
    const { fetchImpl } = fetchResponding(
      () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              pull() {
                pulling.resolve();
              },
              cancel() {
                cancelled = true;
              },
            },
            { highWaterMark: 0 },
          ),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const { api, stream } = makeApi({
      baseUrl,
      fetch: fetchImpl,
      token: Effect.succeed("access-1"),
    });
    const controller = new AbortController();
    const pending = collect(
      stream(
        Stream.unwrap(
          api.jobs.streamJob({
            params: { vault_id: vaultId, job_id: vaultId },
          }),
        ),
        controller.signal,
      ),
    ).catch((error: unknown) => error);
    await pulling.promise;
    controller.abort();
    expect(await pending).toMatchObject({ name: "AbortError" });
    expect(cancelled).toBe(true);
  });

  it("rejects an aborted request as an interruption", async () => {
    const { fetchImpl } = fetchResponding(() => new Promise<Response>(() => undefined));
    const { api, run } = makeApi({
      baseUrl,
      fetch: fetchImpl,
      token: Effect.succeed("access-1"),
    });
    const controller = new AbortController();

    const pending = run(api.vaults.getVault({ params: { vault_id: vaultId } }), {
      signal: controller.signal,
    }).catch((error: unknown) => error);
    controller.abort();
    const failure = await pending;

    expect((failure as Error).name).toBe("AbortError");
    expect(failure).toBeInstanceOf(Error);
  });

  it("keeps following a job through a dropped connection and a gateway outage", async () => {
    const droppedAfterFirstSnapshot = () => {
      const frames = ['data: {"n":1}\n\n', "event: heartbeat\ndata: {}\n\n"];
      return new Response(
        new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              const frame = frames.shift();
              if (frame === undefined) controller.error(new TypeError("Load failed"));
              else controller.enqueue(new TextEncoder().encode(frame));
            },
          },
          { highWaterMark: 0 },
        ),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    };
    const responses = [
      droppedAfterFirstSnapshot,
      () => new Response("Service Unavailable", { status: 503 }),
      () => sseResponse(['data: {"n":2}\n\n']),
    ];
    let attempt = 0;
    const { fetchImpl, requests } = fetchResponding(() => responses[attempt++]());
    const { api, stream } = makeApi({
      baseUrl,
      fetch: fetchImpl,
      token: Effect.succeed("access-1"),
    });

    const snapshots = await collect(
      stream(
        followSnapshots(
          Stream.unwrap(
            api.jobs.streamJob({
              params: { vault_id: vaultId, job_id: vaultId },
            }),
          ),
          Schema.Struct({ n: Schema.Number }),
          (snapshot) => snapshot.n === 2,
        ),
      ),
    );

    expect(snapshots).toEqual([{ n: 1 }, { n: 2 }]);
    expect(requests).toHaveLength(3);
  }, 10_000);
});
