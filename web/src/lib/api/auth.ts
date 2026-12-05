import { decodeInput } from "@great-minds/client";
import { Email, type Me } from "@great-minds/domain";
import { Effect } from "effect";

import { api, run } from "./app";

export function requestCode(address: string): Promise<void> {
  return run(
    Effect.gen(function* () {
      const email = yield* decodeInput(Email, address);
      yield* api.auth.requestCode({ payload: { email } });
    }),
  );
}

export function loginWithCode(address: string, code: string): Promise<void> {
  return run(
    Effect.gen(function* () {
      const email = yield* decodeInput(Email, address);
      yield* api.auth.verifyCode({ payload: { email, code } });
    }),
  );
}

export function loginWithLink(code: string): Promise<void> {
  return run(api.auth.redeemSignInLink({ payload: { code } }));
}

export function fetchMe(signal?: AbortSignal): Promise<Me> {
  return run(api.auth.getMe(), { signal });
}

export function signedInUser(): Promise<Me | null> {
  return run(api.auth.getMe().pipe(Effect.catchTag("Unauthorized", () => Effect.succeed(null))));
}

export function logout(): Promise<void> {
  return run(api.auth.logout().pipe(Effect.catchTag("Unauthorized", () => Effect.void)));
}
