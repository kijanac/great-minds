import {
  ConfigProvider,
  DateTime,
  Effect,
  Exit,
  Fiber,
  Layer,
  ManagedRuntime,
  Option,
  Stream,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { afterAll, afterEach, assert, describe, expect, it, vi } from "vitest";

import { AppConfigLive } from "../src/platform/config.ts";
import { CostLedger, type CostEntry } from "../src/platform/cost-ledger.ts";
import { EmbeddingsLive, EmbeddingsService } from "../src/platform/embeddings.ts";
import { JsonLoggerLive } from "../src/platform/logging.ts";
import { HttpClientLive } from "../src/platform/http.ts";
import { CostLookupLive, CostLookupService } from "../src/platform/llm-costs.ts";
import { LanguageModel, LanguageModelLive } from "../src/platform/llm.ts";
import { ParallelSearchLive, ParallelSearchService } from "../src/platform/parallel.ts";

const recorded: CostEntry[] = [];
const LedgerLive = Layer.mergeAll(
  Layer.succeed(CostLedger, {
    record: (entry) =>
      Effect.sync(() => {
        recorded.push(entry);
      }),
  }),
  JsonLoggerLive,
);

const providerDependencies = (env: Record<string, string>) =>
  Layer.mergeAll(
    HttpClientLive.pipe(
      Layer.provide(Layer.succeed(FetchHttpClient.Fetch, (input, init) => fetch(input, init))),
    ),
    LedgerLive,
    AppConfigLive,
  ).pipe(
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: {
            DATABASE_URL: "postgresql://great-minds.test/great_minds",
            JWT_SECRET: "provider-adapter-test-secret",
            OPENROUTER_API_KEY: "provider-test-key",
            ...env,
          },
        }),
      ),
    ),
  );

const runtime = ManagedRuntime.make(
  Layer.mergeAll(EmbeddingsLive, CostLookupLive, ParallelSearchLive, LanguageModelLive).pipe(
    Layer.provide(providerDependencies({ PARALLEL_API_KEY: "search-test-key" })),
  ),
);
const pinnedRuntime = ManagedRuntime.make(
  LanguageModelLive.pipe(
    Layer.provide(
      providerDependencies({
        OPENROUTER_PROVIDERS: "z-ai/glm-5.3=baseten@fp8",
        OPENROUTER_COMPILE_PROVIDERS: "z-ai/glm-5.3=baseten@fp4",
      }),
    ),
  ),
);
const directRuntime = ManagedRuntime.make(
  Layer.mergeAll(EmbeddingsLive, LanguageModelLive).pipe(
    Layer.provide(
      providerDependencies({
        PROVIDERS: "moonshot,local",
        PROVIDER_MOONSHOT_URL: "https://api.moonshot.test/v1",
        PROVIDER_MOONSHOT_KEY: "moonshot-key",
        PROVIDER_LOCAL_URL: "http://studio.test:8080/v1",
        RENDER_MODEL: "moonshot:kimi-k3",
        EMBEDDING_MODEL: "local:qwen3-embedding-8b",
        MODEL_PRICES: "moonshot:kimi-k3=1/4,local:qwen3-embedding-8b=0/0",
      }),
    ),
  ),
);

afterEach(() => {
  vi.unstubAllGlobals();
});
afterAll(() => Promise.all([runtime.dispose(), directRuntime.dispose(), pinnedRuntime.dispose()]));

describe("direct providers", () => {
  it("sends a direct provider standard fields only, at its own address, priced from config", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({
        id: "moonshot-generation",
        choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1_000, completion_tokens: 500 },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const completion = await directRuntime.runPromise(
      Effect.flatMap(LanguageModel, (model) =>
        model.complete({
          model: "moonshot:kimi-k3",
          messages: [{ role: "user", content: "question" }],
          reasoningEffort: "low",
          responseFormat: "json_object",
          requestProfile: "compile",
        }),
      ),
    );
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://api.moonshot.test/v1/chat/completions");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer moonshot-key");
    expect(JSON.parse(String(init.body))).toEqual({
      model: "kimi-k3",
      messages: [{ role: "user", content: "question" }],
      reasoning_effort: "low",
      response_format: { type: "json_object" },
      stream: false,
    });
    expect(completion.generationId).toBeUndefined();
    expect(completion.usage?.cost).toBeCloseTo(0.003);
  });

  it("records each embedding batch's cost: the provider's figure, or tokens at the configured price", async () => {
    recorded.length = 0;
    const scope = {
      vaultId: "00000000-0000-4000-8000-000000000001" as never,
      eventType: "compile" as const,
      phase: "embed:ideas",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          data: [{ index: 0, embedding: [1, 0] }],
          usage: { prompt_tokens: 2_000, cost: 0.00004 },
        }),
      ),
    );
    await runtime.runPromise(
      Effect.flatMap(EmbeddingsService, (embeddings) => embeddings.embed(["text"], scope)),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          data: [{ index: 0, embedding: [1, 0] }],
          usage: { prompt_tokens: 2_000 },
        }),
      ),
    );
    await directRuntime.runPromise(
      Effect.flatMap(EmbeddingsService, (embeddings) => embeddings.embed(["text"], scope)),
    );
    await runtime.runPromise(
      Effect.flatMap(EmbeddingsService, (embeddings) => embeddings.embed(["text"])),
    );
    expect(recorded.map((entry) => [entry.model, entry.promptTokens, entry.costUsd])).toEqual([
      ["qwen/qwen3-embedding-8b", 2_000, 0.00004],
      ["local:qwen3-embedding-8b", 2_000, 0],
    ]);
  });

  it("embeds through a keyless local provider without OpenRouter routing", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({
        data: [{ index: 0, embedding: [1, 0] }],
      }),
    );
    vi.stubGlobal("fetch", fetch);
    await directRuntime.runPromise(
      Effect.flatMap(EmbeddingsService, (embeddings) => embeddings.embed(["text"])),
    );
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("http://studio.test:8080/v1/embeddings");
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    expect(JSON.parse(String(init.body))).toEqual({
      input: ["text"],
      model: "qwen3-embedding-8b",
      encoding_format: "base64",
    });
  });
});

const completeTest = LanguageModel.use((model) =>
  model.complete({ model: "test", messages: [], temperature: 0 }),
);

describe("provider adapters", () => {
  it.each([
    { kind: "stream", headersReceived: false },
    { kind: "stream", headersReceived: true },
    { kind: "complete", headersReceived: false },
    { kind: "complete", headersReceived: true },
  ])(
    "aborts $kind with headers received=$headersReceived when its Effect is interrupted",
    async ({ kind, headersReceived }) => {
      let ready!: () => void;
      const started = new Promise<void>((resolve) => {
        ready = resolve;
      });
      let providerSignal: AbortSignal | null = null;
      const fetch = vi.fn((_url: string, init: RequestInit) => {
        const signal = init.signal!;
        providerSignal = signal;
        if (!headersReceived) {
          ready();
          return new Promise<Response>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        return Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>(
              {
                start(controller) {
                  signal.addEventListener("abort", () => controller.error(signal.reason), {
                    once: true,
                  });
                },
                pull() {
                  ready();
                },
              },
              { highWaterMark: 0 },
            ),
          ),
        );
      });
      vi.stubGlobal("fetch", fetch);
      const controller = new AbortController();
      const result = runtime.runPromiseExit(
        Effect.gen(function* () {
          const model = yield* LanguageModel;
          const input = {
            model: "test",
            messages: [{ role: "user" as const, content: "question" }],
            tools: [],
            toolChoice: "auto" as const,
            temperature: 0,
          };
          if (kind === "stream") {
            yield* model.streamChat(input).pipe(Stream.runDrain);
          } else {
            yield* model.complete(input);
          }
        }),
        { signal: controller.signal },
      );
      await started;
      controller.abort();
      expect(Exit.isFailure(await result)).toBe(true);
      expect(providerSignal).toHaveProperty("aborted", true);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("asks OpenRouter to cache a reply's growing prompt, keep its rounds on one provider, and honour tool_choice", async () => {
    const fetch = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response('data: {"id":"gen-1","choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'),
    );
    vi.stubGlobal("fetch", fetch);
    await runtime.runPromise(
      Effect.flatMap(LanguageModel, (model) =>
        model
          .streamChat({
            model: "test",
            messages: [{ role: "user", content: "question" }],
            tools: [
              {
                type: "function",
                function: { name: "answer", description: "Finish research", parameters: {} },
              },
            ],
            toolChoice: "required",
            sessionId: "q-reply-1",
          })
          .pipe(Stream.runDrain),
      ),
    );
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toMatchObject({
      cache_control: { type: "ephemeral" },
      session_id: "q-reply-1",
      tool_choice: "required",
      provider: { require_parameters: true },
    });
    await runtime.runPromise(
      Effect.flatMap(LanguageModel, (model) =>
        model
          .streamChat({
            model: "test",
            messages: [{ role: "user", content: "recap" }],
            tools: [],
            toolChoice: "auto",
            maxTokens: 8192,
          })
          .pipe(Stream.runDrain),
      ),
    );
    const recap = JSON.parse(String(fetch.mock.calls[1]![1].body));
    expect(recap).toMatchObject({ max_tokens: 8192, stream: true });
    expect(recap).not.toHaveProperty("tools");
    expect(recap).not.toHaveProperty("tool_choice");
  });

  it("sends a pinned model only to its provider and leaves other models to throughput routing", async () => {
    const fetch = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response('data: {"id":"gen-1","choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'),
    );
    vi.stubGlobal("fetch", fetch);
    for (const model of ["z-ai/glm-5.3", "deepseek/deepseek-v3.2"])
      await pinnedRuntime.runPromise(
        Effect.flatMap(LanguageModel, (language) =>
          language
            .streamChat({
              model,
              messages: [{ role: "user", content: "question" }],
              tools: [],
              toolChoice: "required",
            })
            .pipe(Stream.runDrain),
        ),
      );
    const routing = fetch.mock.calls.map((call) => JSON.parse(String(call[1].body)).provider);
    expect(routing).toEqual([
      {
        order: ["baseten"],
        allow_fallbacks: false,
        require_parameters: true,
        quantizations: ["fp8"],
      },
      { allow_fallbacks: true, sort: "throughput", require_parameters: true },
    ]);
  });

  it("routes structured compilation separately from ordinary completions on the same model", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ choices: [{ message: { content: "{}" }, finish_reason: "stop" }] }),
    );
    vi.stubGlobal("fetch", fetch);
    for (const requestProfile of ["default", "compile"] as const)
      await pinnedRuntime.runPromise(
        Effect.flatMap(LanguageModel, (language) =>
          language.complete({
            model: "z-ai/glm-5.3",
            messages: [{ role: "user", content: "question" }],
            requestProfile,
            responseFormat: "json_object",
          }),
        ),
      );
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)).provider)).toEqual(
      ["fp8", "fp4"].map((precision) => ({
        order: ["baseten"],
        allow_fallbacks: false,
        require_parameters: true,
        quantizations: [precision],
      })),
    );
  });

  it("retries a rate-limited completion twice, backing off from half a second with jitter", async () => {
    const fetch = vi.fn(async () => new Response("", { status: 429 }));
    vi.stubGlobal("fetch", fetch);
    await runtime.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(completeTest);
        yield* TestClock.adjust(374);
        expect(fetch).toHaveBeenCalledTimes(1);
        yield* TestClock.adjust(126);
        expect(fetch).toHaveBeenCalledTimes(2);
        yield* TestClock.adjust("5 minutes");
        expect(Exit.isFailure(yield* Fiber.await(fiber))).toBe(true);
        expect(fetch).toHaveBeenCalledTimes(3);
      }).pipe(Effect.provide(TestClock.layer())),
    );
  });

  it.each([false, true])(
    "honors Retry-After with interruption=%s during the wait",
    async (interrupted) => {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(new Response("", { status: 429, headers: { "retry-after": "45" } }))
        .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "Finished." } }] }));
      vi.stubGlobal("fetch", fetch);
      await runtime.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(completeTest);
          yield* TestClock.adjust(44_999);
          expect(fetch).toHaveBeenCalledTimes(1);
          if (interrupted) {
            yield* Fiber.interrupt(fiber);
            expect(Exit.isFailure(yield* Fiber.await(fiber))).toBe(true);
            yield* TestClock.adjust("5 minutes");
            expect(fetch).toHaveBeenCalledTimes(1);
          } else {
            yield* TestClock.adjust(1);
            expect(yield* Fiber.join(fiber)).toMatchObject({ text: "Finished." });
            expect(fetch).toHaveBeenCalledTimes(2);
          }
        }).pipe(Effect.provide(TestClock.layer())),
      );
    },
  );

  it("retries server errors and cut-off completion bodies twice", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response('{"choices": [', { status: 200 }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "Recovered." } }] }));
    vi.stubGlobal("fetch", fetch);
    await runtime.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(completeTest);
        yield* TestClock.adjust(0);
        expect(fetch).toHaveBeenCalledTimes(1);
        yield* TestClock.adjust(500);
        expect(fetch).toHaveBeenCalledTimes(2);
        yield* TestClock.adjust(1_000);
        expect(yield* Fiber.join(fiber)).toMatchObject({ text: "Recovered." });
        expect(fetch).toHaveBeenCalledTimes(3);
      }).pipe(Effect.provide(TestClock.layer())),
    );
  });

  it("does not retry rejected or malformed completion responses", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }))
      .mockResolvedValueOnce(Response.json({ choices: "invalid" }));
    vi.stubGlobal("fetch", fetch);
    await runtime.runPromise(
      Effect.gen(function* () {
        const model = yield* LanguageModel;
        const request = model.complete({ model: "test", messages: [], temperature: 0 });
        expect(Exit.isFailure(yield* Effect.exit(request))).toBe(true);
        expect(Exit.isFailure(yield* Effect.exit(request))).toBe(true);
      }),
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("retries embedding requests twice and preserves vector order", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response("", { status: 429 }))
      .mockResolvedValueOnce(
        Response.json({
          data: [
            { index: 1, embedding: [0, 2] },
            { index: 0, embedding: [3, 4] },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetch);
    const result = await runtime.runPromise(
      Effect.flatMap(EmbeddingsService, (embeddings) => embeddings.embed(["alpha", "beta"])),
    );
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(result).toEqual([
      [0.6, 0.8],
      [0, 1],
    ]);
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({
      input: ["alpha", "beta"],
      model: "qwen/qwen3-embedding-8b",
      encoding_format: "base64",
      provider: { order: ["deepinfra", "nebius"], allow_fallbacks: false },
    });
  }, 10_000);

  it("hands back a rate limit longer than a minute at once, with when to resume", async () => {
    const fetch = vi.fn(
      async () => new Response("", { status: 429, headers: { "retry-after": "120" } }),
    );
    vi.stubGlobal("fetch", fetch);
    const failure = await runtime.runPromise(
      Effect.flip(EmbeddingsService.use((e) => e.embed(["alpha"]))).pipe(
        Effect.provide(TestClock.layer()),
      ),
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    assert(failure._tag === "ProviderRateLimited" && failure.until !== undefined);
    expect(DateTime.toEpochMillis(failure.until)).toBe(120_000);
  });

  it("waits at least as long as the provider asks before retrying", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "retry-after": "1" } }))
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "retry-after": "1" } }))
      .mockResolvedValueOnce(Response.json({ data: [{ index: 0, embedding: [1, 0] }] }));
    vi.stubGlobal("fetch", fetch);
    await runtime.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(EmbeddingsService.use((e) => e.embed(["alpha"])));
        yield* TestClock.adjust(999);
        expect(fetch).toHaveBeenCalledTimes(1);
        yield* TestClock.adjust(1);
        expect(fetch).toHaveBeenCalledTimes(2);
        yield* TestClock.adjust(999);
        expect(fetch).toHaveBeenCalledTimes(2);
        yield* TestClock.adjust(1);
        expect(yield* Fiber.join(fiber)).toEqual([[1, 0]]);
        expect(fetch).toHaveBeenCalledTimes(3);
      }).pipe(Effect.provide(TestClock.layer())),
    );
  });

  it("names the provider's status, wait and reason when an embedding batch is refused", async () => {
    const fetch = vi.fn(
      async () =>
        new Response('{"error":{"message":"Rate limit exceeded: free-models-per-day"}}', {
          status: 429,
          headers: { "retry-after": "1" },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const failure = await runtime.runPromise(
      Effect.gen(function* () {
        const embeddings = yield* EmbeddingsService;
        const fiber = yield* Effect.forkChild(Effect.flip(embeddings.embed(["alpha"])));
        yield* TestClock.adjust("10 minutes");
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(failure.message).toBe(
      'embedding provider rate limited request (429: retry-after 1: {"error":{"message":"Rate limit exceeded: free-models-per-day"}})',
    );
  });

  it("aborts a generation-cost body read when its Effect is interrupted", async () => {
    let ready!: () => void;
    const reading = new Promise<void>((resolve) => {
      ready = resolve;
    });
    let lookupSignal: AbortSignal | null = null;
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      const signal = init.signal!;
      lookupSignal = signal;
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>(
            {
              start(controller) {
                signal.addEventListener("abort", () => controller.error(signal.reason), {
                  once: true,
                });
              },
              pull() {
                ready();
              },
            },
            { highWaterMark: 0 },
          ),
        ),
      );
    });
    const controller = new AbortController();
    const result = runtime.runPromiseExit(
      Effect.flatMap(CostLookupService, (costs) => costs.lookupGenerationCost("generation")),
      { signal: controller.signal },
    );
    await reading;
    controller.abort();
    expect(Exit.isFailure(await result)).toBe(true);
    expect(lookupSignal).toHaveProperty("aborted", true);
  });

  it("returns null after four generation-status retries", async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response("", { status: 404 })));
    vi.stubGlobal("fetch", fetch);
    const result = await runtime.runPromise(
      Effect.gen(function* () {
        const costs = yield* CostLookupService;
        return yield* costs.lookupGenerationCost("generation");
      }),
    );
    expect(Option.isNone(result)).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it("does not retry non-retryable generation statuses or malformed cost bodies", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 401 }))
      .mockResolvedValueOnce(Response.json({ data: { total_cost: "invalid" } }));
    vi.stubGlobal("fetch", fetch);
    const outcomes = await runtime.runPromise(
      Effect.gen(function* () {
        const costs = yield* CostLookupService;
        const unavailable = yield* costs.lookupGenerationCost("unavailable");
        const malformed = yield* Effect.exit(costs.lookupGenerationCost("malformed"));
        return { unavailable, malformed };
      }),
    );
    expect(Option.isNone(outcomes.unavailable)).toBe(true);
    expect(Exit.isFailure(outcomes.malformed)).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("asks Parallel's v1 search with the agent's objective, queries and date, never the user's question, and drops repeated headlines", async () => {
    const story = (outlet: string, title: string) => ({
      url: `https://${outlet}.test/story`,
      title,
      publish_date: "2026-12-03",
      excerpts: [`${outlet} excerpt.`],
    });
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({
        results: [
          {
            url: "https://example.test/a",
            title: null,
            publish_date: "2026-11-20",
            excerpts: ["An excerpt."],
          },
          story("ctpost", "Cromwell approves 6-month data center moratorium"),
          story("ctinsider", "Cromwell approves 6-month data center moratorium | CT Insider"),
          story("nhregister", "Cromwell Approves 6-Month Data Center Moratorium."),
          story("ctmirror", "Cromwell enacts six month moratorium on data centers"),
          ...["b", "c", "d", "e"].map((outlet) => story(outlet, `Story ${outlet}`)),
        ],
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const results = await runtime.runPromise(
      Effect.flatMap(ParallelSearchService, (search) =>
        search.search({
          objective: "Find figures on the subject.",
          queries: ["subject figures"],
          afterDate: "2026-11-01",
          sessionId: "q-reply-1",
        }),
      ),
    );
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://api.parallel.ai/v1/search");
    expect(JSON.parse(String(init.body))).toEqual({
      mode: "advanced",
      objective: "Find figures on the subject.",
      search_queries: ["subject figures"],
      max_chars_total: 15000,
      session_id: "q-reply-1",
      advanced_settings: { max_results: 10, source_policy: { after_date: "2026-11-01" } },
    });
    expect(results.map((result) => result.url)).toEqual([
      "https://example.test/a",
      "https://ctpost.test/story",
      "https://ctmirror.test/story",
      "https://b.test/story",
      "https://c.test/story",
    ]);
    expect(results[0]).toEqual({
      title: "https://example.test/a",
      url: "https://example.test/a",
      publishDate: "2026-11-20",
      excerpts: ["An excerpt."],
    });
  });

  it("aborts the provider request when search is interrupted", async () => {
    let started!: () => void;
    const searching = new Promise<void>((resolve) => {
      started = resolve;
    });
    let aborted = false;
    vi.stubGlobal(
      "fetch",
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(init.signal!.reason);
            },
            { once: true },
          );
          started();
        }),
    );
    const controller = new AbortController();
    const result = runtime.runPromiseExit(
      Effect.gen(function* () {
        const search = yield* ParallelSearchService;
        return yield* search.search({
          objective: "objective",
          queries: ["query"],
          sessionId: "session",
        });
      }),
      { signal: controller.signal },
    );
    await searching;
    controller.abort();
    expect(Exit.isFailure(await result)).toBe(true);
    expect(aborted).toBe(true);
  });
});
