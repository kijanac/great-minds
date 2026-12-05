import type { Uuid } from "@great-minds/domain";
import { Effect } from "effect";

import { WebSessionService } from "../../src/accounts/web-sessions.ts";

const SESSION_PREFIX = "session:";

export const sessionCredential = (token: string) => `${SESSION_PREFIX}${token}`;

export const issueSession = (userId: Uuid) =>
  Effect.flatMap(WebSessionService, (sessions) => sessions.create(userId, "Test browser")).pipe(
    Effect.map(sessionCredential),
    Effect.orDie,
  );

export const authHeaders = (credential: string): Record<string, string> =>
  credential.startsWith(SESSION_PREFIX)
    ? { cookie: `gm_session=${credential.slice(SESSION_PREFIX.length)}` }
    : { authorization: `Bearer ${credential}` };

export const mcpKey = async (baseUrl: string, credential: string) => {
  const response = await fetch(`${baseUrl}/v1/auth/api-keys`, {
    method: "POST",
    headers: { ...authHeaders(credential), "content-type": "application/json" },
    body: JSON.stringify({ label: "MCP test" }),
  });
  if (response.status !== 201) throw new Error(`api key: HTTP ${response.status}`);
  const body = (await response.json()) as { readonly raw_key: string };
  return body.raw_key;
};
