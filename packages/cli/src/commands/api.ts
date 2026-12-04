import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { CliFetch, throughSocket } from "../connection.ts";
import { Credentials } from "../credentials.ts";
import { ApiCallFailed } from "../errors.ts";

export const callApi = (input: {
  readonly method: string;
  readonly path: string;
  readonly data: Option.Option<string>;
}) =>
  Effect.gen(function* () {
    const credentials = yield* Credentials;
    const signedIn = yield* credentials.signedIn;
    const fetch = throughSocket(yield* CliFetch, signedIn.socket);
    const url = `${signedIn.apiUrl.replace(/\/$/, "")}/${input.path.replace(/^\//, "")}`;
    const token = yield* signedIn.token;
    const response = yield* Effect.promise((signal) =>
      fetch(url, {
        method: input.method.toUpperCase(),
        headers: {
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          ...(Option.isSome(input.data) ? { "content-type": "application/json" } : {}),
        },
        ...(Option.isSome(input.data) ? { body: input.data.value } : {}),
        signal,
      }),
    );
    const body = yield* Effect.promise(() => response.text());
    if (!response.ok) return yield* new ApiCallFailed({ status: response.status, body });
    if (body !== "") yield* Console.log(body);
  });

export const apiCommands = [
  Command.make(
    "api",
    {
      method: Argument.Literals("method", ["get", "post", "put", "patch", "delete"]).pipe(
        Argument.withDescription("HTTP method"),
      ),
      path: Argument.String("path").pipe(
        Argument.withDescription("Path under the API base, e.g. vaults or vaults/<id>/wiki"),
      ),
      data: Flag.String("data").pipe(Flag.withDescription("JSON request body"), Flag.optional),
    },
    callApi,
  ).pipe(Command.withDescription("Call any API endpoint with your key and print the response")),
];
