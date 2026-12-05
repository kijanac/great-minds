import { Layer } from "effect";

import { AuthServiceLive, SignInCodeRetentionLoopLive } from "./auth.ts";
import { OAuthLive, OAuthRetentionLoopLive } from "./oauth.ts";
import { OidcLive, OidcRecheckLoopLive } from "./oidc.ts";
import { PasskeysServiceLive } from "./passkeys.ts";
import { WebSessionRetentionLoopLive, WebSessionServiceLive } from "./web-sessions.ts";

export const AccountsLive = OidcLive.pipe(
  Layer.provideMerge(
    Layer.mergeAll(AuthServiceLive, PasskeysServiceLive, WebSessionServiceLive, OAuthLive),
  ),
);

export const AccountsLoopsLive = Layer.mergeAll(
  SignInCodeRetentionLoopLive,
  OAuthRetentionLoopLive,
  WebSessionRetentionLoopLive,
  OidcRecheckLoopLive,
);
