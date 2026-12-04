import { errorMessage } from "@great-minds/client";
import { Console, Deferred, Effect, Option, Ref, Schema, Stdio, Stream } from "effect";
import * as Sse from "effect/encoding/Sse";

import { CliFetch, throughSocket } from "./connection.ts";
import { Credentials } from "./credentials.ts";
import { McpRelayFailed } from "./errors.ts";

const RpcMessage = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Null])),
  method: Schema.optional(Schema.String),
  result: Schema.optional(Schema.Struct({ protocolVersion: Schema.optional(Schema.String) })),
});
const decodeRpc = Schema.decodeUnknownOption(Schema.fromJsonString(RpcMessage));
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

type McpSession = { readonly id: string | null; readonly version: string | null };

export const mcp = () =>
  Effect.gen(function* () {
    const credentials = yield* Credentials;
    const signedIn = yield* credentials.signedIn;
    const fetch = throughSocket(yield* CliFetch, signedIn.socket);
    const stdio = yield* Stdio.Stdio;
    const endpoint = `${signedIn.apiUrl.replace(/\/$/, "")}/mcp`;
    const session = yield* Ref.make<McpSession>({ id: null, version: null });

    const headers = (state: McpSession) =>
      signedIn.token.pipe(
        Effect.mapError((error) => new McpRelayFailed({ detail: error.message })),
        Effect.map((token) => ({
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          ...(state.id === null ? {} : { "mcp-session-id": state.id }),
          ...(state.version === null ? {} : { "mcp-protocol-version": state.version }),
        })),
      );

    const emit = (text: string) =>
      Effect.gen(function* () {
        const parsed = decodeJson(text);
        if (Option.isNone(parsed))
          return yield* Console.error(`gm mcp: ignored a malformed message`);
        const version = Option.flatMap(decodeRpc(text), (message) =>
          Option.fromNullishOr(message.result?.protocolVersion),
        );
        if (Option.isSome(version))
          yield* Ref.update(session, (state) => ({ ...state, version: version.value }));
        yield* Console.log(JSON.stringify(parsed.value));
      });

    const text = (response: Response) =>
      Effect.tryPromise({
        try: () => response.text(),
        catch: (cause) => new McpRelayFailed({ detail: errorMessage(cause) }),
      });

    const send = (init: RequestInit) =>
      Effect.tryPromise({
        try: (signal) => fetch(endpoint, { ...init, signal }),
        catch: (cause) =>
          new McpRelayFailed({ detail: `cannot reach ${endpoint}: ${errorMessage(cause)}` }),
      });

    const relayed = (response: Response) =>
      Effect.gen(function* () {
        const body = response.body;
        if (!response.headers.get("content-type")?.includes("text/event-stream") || body === null) {
          const received = yield* text(response);
          return received.trim() === "" ? undefined : yield* emit(received);
        }
        yield* Stream.fromReadableStream({
          evaluate: () => body,
          onError: (cause) => new McpRelayFailed({ detail: errorMessage(cause) }),
        }).pipe(
          Stream.decodeText(),
          Stream.pipeThroughChannel(Sse.decode()),
          Stream.filter((event) => event.event === "message" && event.data !== ""),
          Stream.runForEach((event) => emit(event.data)),
          Effect.catchTags({
            SseError: (error) => Effect.fail(new McpRelayFailed({ detail: error.message })),
            Retry: () => Effect.fail(new McpRelayFailed({ detail: "the server asked to retry" })),
          }),
        );
      });

    const relay = (line: string) =>
      Effect.gen(function* () {
        const response = yield* send({
          method: "POST",
          headers: yield* headers(yield* Ref.get(session)),
          body: line,
        });
        const sessionId = response.headers.get("mcp-session-id");
        if (sessionId !== null)
          yield* Ref.update(session, (state) => ({ ...state, id: sessionId }));
        if (response.status === 202) return;
        if (!response.ok) {
          const received = yield* text(response);
          return yield* new McpRelayFailed({
            detail:
              response.status === 401
                ? `${endpoint} refused the credentials: run gm login, or check GM_API_KEY`
                : `${endpoint} answered ${response.status}${received === "" ? "" : `: ${received}`}`,
          });
        }
        yield* relayed(response);
      }).pipe(
        Effect.catchTag("McpRelayFailed", (error) =>
          Option.match(
            Option.flatMap(decodeRpc(line), (message) =>
              message.method === undefined ? Option.none() : Option.fromNullishOr(message.id),
            ),
            {
              onNone: () => Console.error(`gm mcp: ${error.message}`),
              onSome: (id) =>
                Console.log(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id,
                    error: { code: -32603, message: error.message },
                  }),
                ),
            },
          ),
        ),
      );

    const opened = yield* Deferred.make<void>();
    yield* stdio.stdin.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter((line) => line.trim() !== ""),
      Stream.zipWithIndex,
      Stream.mapEffect(
        ([line, index]) =>
          index === 0
            ? Effect.ensuring(relay(line), Deferred.succeed(opened, undefined))
            : Effect.andThen(Deferred.await(opened), relay(line)),
        { concurrency: "unbounded" },
      ),
      Stream.runDrain,
      Effect.orDie,
    );
    const { id } = yield* Ref.get(session);
    if (id !== null)
      yield* Effect.flatMap(headers(yield* Ref.get(session)), (sent) =>
        send({ method: "DELETE", headers: sent }),
      ).pipe(
        Effect.catchTag("McpRelayFailed", (error) =>
          Console.error(`gm mcp: the session was not closed: ${error.message}`),
        ),
      );
  });
