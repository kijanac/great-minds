import { Agent } from "@effect/platform-node/Undici";
import { makeApi } from "@great-minds/client";
import { Context, Effect, Option } from "effect";

export class CliFetch extends Context.Service<CliFetch, typeof globalThis.fetch>()(
  "@great-minds/cli/Fetch",
) {}

export type Connection = ReturnType<typeof makeApi>;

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
    return makeApi({ baseUrl: apiUrl, fetch, token: Effect.orDie(token) });
  });
