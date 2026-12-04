import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type IssuerPerson = {
  readonly sub: string;
  readonly email?: string;
  readonly emailVerified?: boolean;
  readonly name?: string;
};

type Pending = {
  readonly person: IssuerPerson;
  readonly nonce: string;
  readonly challenge: string;
  readonly redirectUri: string;
};

const base64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");

export const startOidcIssuer = async (clientId: string, clientSecret: string) => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = randomUUID();
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" };
  const codes = new Map<string, Pending>();
  const refreshTokens = new Map<string, string>();
  const accessTokens = new Map<string, string>();
  const standing = new Map<string, "active" | "former" | "deleted">();
  let meStatus: number | null = null;
  const authorizeRequests: URLSearchParams[] = [];
  let person: IssuerPerson = { sub: "nobody" };
  let issuer = "";

  const idToken = (claims: Record<string, unknown>) => {
    const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
    const body = base64url(JSON.stringify(claims));
    const signature = sign("sha256", Buffer.from(`${header}.${body}`), privateKey);
    return `${header}.${body}.${base64url(signature)}`;
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", issuer);
    const json = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (url.pathname === "/.well-known/openid-configuration")
      return json(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
      });
    if (url.pathname === "/jwks") return json(200, { keys: [jwk] });
    if (url.pathname === "/authorize") {
      authorizeRequests.push(url.searchParams);
      const code = randomUUID();
      codes.set(code, {
        person,
        nonce: url.searchParams.get("nonce") ?? "",
        challenge: url.searchParams.get("code_challenge") ?? "",
        redirectUri: url.searchParams.get("redirect_uri") ?? "",
      });
      const back = new URL(url.searchParams.get("redirect_uri") ?? "");
      back.searchParams.set("code", code);
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      response.writeHead(302, { location: back.href });
      return response.end();
    }
    if (url.pathname === "/token" && request.method === "POST") {
      let raw = "";
      request.on("data", (chunk: Buffer) => (raw += chunk.toString()));
      request.on("end", () => {
        const form = new URLSearchParams(raw);
        const formDecode = (value: string) => decodeURIComponent(value.replaceAll("+", " "));
        const [givenId = "", givenSecret = ""] = Buffer.from(
          (request.headers.authorization ?? "").replace(/^Basic /, ""),
          "base64",
        )
          .toString()
          .split(":")
          .map(formDecode);
        if (form.get("grant_type") === "refresh_token") {
          const sub = refreshTokens.get(form.get("refresh_token") ?? "");
          if (sub === undefined || standing.get(sub) === "deleted")
            return json(400, { error: "invalid_grant" });
          const access = randomUUID();
          accessTokens.set(access, sub);
          return json(200, { access_token: access, token_type: "Bearer", expires_in: 300 });
        }
        const pending = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        if (pending === undefined)
          return json(400, { error: "invalid_grant", error_description: "unknown code" });
        const problem =
          givenId !== clientId || givenSecret !== clientSecret
            ? "client auth"
            : pending.redirectUri !== form.get("redirect_uri")
              ? `redirect_uri ${form.get("redirect_uri")} != ${pending.redirectUri}`
              : base64url(createHash("sha256").update(verifier).digest()) !== pending.challenge
                ? "pkce"
                : null;
        if (problem !== null)
          return json(400, { error: "invalid_grant", error_description: problem });
        const now = Math.floor(Date.now() / 1000);
        const access = randomUUID();
        const refresh = randomUUID();
        accessTokens.set(access, pending.person.sub);
        refreshTokens.set(refresh, pending.person.sub);
        json(200, {
          access_token: access,
          refresh_token: refresh,
          token_type: "Bearer",
          expires_in: 300,
          id_token: idToken({
            iss: issuer,
            aud: clientId,
            sub: pending.person.sub,
            iat: now,
            exp: now + 300,
            auth_time: now,
            nonce: pending.nonce,
            ...(pending.person.email === undefined
              ? {}
              : {
                  email: pending.person.email,
                  email_verified: pending.person.emailVerified ?? true,
                }),
            ...(pending.person.name === undefined ? {} : { name: pending.person.name }),
          }),
        });
      });
      return;
    }
    if (url.pathname === "/me") {
      if (meStatus !== null) return json(meStatus, { error: "unavailable" });
      const sub = accessTokens.get((request.headers.authorization ?? "").replace(/^Bearer /, ""));
      if (sub === undefined) return json(401, { error: "unauthorized" });
      if (standing.get(sub) === "former") return json(403, { error: "forbidden" });
      return json(200, { sub });
    }
    json(404, { error: "not_found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    issuer,
    authorizeRequests,
    signInAs: (next: IssuerPerson) => {
      person = next;
    },
    setStanding: (sub: string, value: "active" | "former" | "deleted") => {
      standing.set(sub, value);
    },
    failMe: (status: number | null) => {
      meStatus = status;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};
