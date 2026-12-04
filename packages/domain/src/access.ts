import { Context, Schema } from "effect";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as HttpApiSecurity from "effect/http-api/HttpApiSecurity";

import { Forbidden, Unauthorized } from "./errors.ts";
import { Email, Uuid } from "./primitives.ts";

export const KeyScope = Schema.Struct({
  vault_ids: Schema.NullOr(Schema.Array(Uuid)),
  can_ask: Schema.Boolean,
  can_change: Schema.Boolean,
});
export type KeyScope = typeof KeyScope.Type;

export const CredentialKind = Schema.Literals(["session", "api_key", "local", "oauth"]);
export type CredentialKind = typeof CredentialKind.Type;

export const AuthContext = Schema.Struct({
  user_id: Uuid,
  email: Schema.NullOr(Email),
  credential_kind: CredentialKind,
  sponsored: Schema.Boolean,
  key_id: Schema.NullOr(Uuid),
  session_id: Schema.NullOr(Uuid),
  scope: Schema.NullOr(KeyScope),
});
export type AuthContext = typeof AuthContext.Type;

export const credentialName = (current: AuthContext) =>
  current.credential_kind === "oauth" ? "This app's sign-in" : "This API key";

export class CurrentAuth extends Context.Service<CurrentAuth, AuthContext>()(
  "@great-minds/domain/CurrentAuth",
) {}

export class AuthMiddleware extends HttpApiMiddleware.Service<
  AuthMiddleware,
  { provides: CurrentAuth }
>()("@great-minds/domain/AuthMiddleware", {
  error: [Unauthorized, Forbidden],
  security: { bearer: HttpApiSecurity.bearer },
  requiredForClient: true,
}) {}

export type Permission = "read" | "ask" | "change" | "account";

export const Requires = Context.Reference<Permission>("@great-minds/domain/Requires", {
  defaultValue: () => "account",
});

export const UsesModels = Context.Reference<boolean>("@great-minds/domain/UsesModels", {
  defaultValue: () => false,
});
