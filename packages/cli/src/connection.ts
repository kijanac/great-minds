import { Agent } from "@effect/platform-node/Undici";
import { makeApi, TokenStore } from "@great-minds/client";
import { Context, Effect, Layer, Option } from "effect";

export class CliFetch extends Context.Service<CliFetch, typeof globalThis.fetch>()(
  "@great-minds/cli/Fetch",
) {}

export type Connection = ReturnType<typeof makeApi>;

const tokenFrom = <E>(token: Effect.Effect<string | null, E>) =>
  Layer.succeed(TokenStore, {
    read: token.pipe(
      Effect.orDie,
      Effect.map((access) => ({ session: access === null ? null : "cli", access, refresh: null })),
    ),
    write: () => Effect.void,
    clear: Effect.void,
    replaceIfCurrent: () => Effect.succeed(false),
    exclusive: (effect) => effect,
  });

export const throughSocket = (
  fetch: typeof globalThis.fetch,
  socket: Option.Option<string>,
): typeof globalThis.fetch =>
  Option.match(socket, {
    onNone: () => fetch,
    onSome: (socketPath) => {
      const dispatcher = new Agent({ connect: { socketPath } });
      return (input, init) => {
        const options: RequestInit & { readonly dispatcher: Agent } = { ...init, dispatcher };
        return fetch(input, options);
      };
    },
  });

export const connect = <E>(
  apiUrl: string,
  token: Effect.Effect<string | null, E>,
  socket: Option.Option<string> = Option.none(),
) =>
  Effect.gen(function* () {
    const fetch = throughSocket(yield* CliFetch, socket);
    return makeApi({ baseUrl: apiUrl, fetch, tokens: tokenFrom(token) });
  });
