import { lookup } from "node:dns";
import { isIP, type LookupFunction } from "node:net";

import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { Data, Effect, Stream } from "effect";
import { HttpClient } from "effect/http";
import ipaddr from "ipaddr.js";
import { Agent, buildConnector } from "undici";

import { withoutTracePropagation } from "./http.ts";

// SSRF guard for fetching user-supplied URLs: addresses are validated at
// socket-connect time, so every redirect hop is covered and a DNS answer
// cannot change between validation and connection.
const isPublicAddress = (address: string) => {
  try {
    return ipaddr.process(address).range() === "unicast";
  } catch {
    return false;
  }
};

const blockedAddress = (hostname: string) =>
  new Error(`Refusing to connect to non-public address of host "${hostname}"`);

const guardedLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, options, (error, address, family) => {
    if (error === null) {
      const addresses = Array.isArray(address) ? address.map((entry) => entry.address) : [address];
      if (!addresses.every(isPublicAddress)) {
        callback(blockedAddress(hostname), address, family);
        return;
      }
    }
    callback(error, address, family);
  });
};

const connectValidated = buildConnector({ lookup: guardedLookup });

// Literal-IP hosts never reach DNS lookup, so they are checked here.
const guardedConnect: buildConnector.connector = (options, callback) => {
  const hostname = options.hostname.startsWith("[")
    ? options.hostname.slice(1, -1)
    : options.hostname;
  if (isIP(hostname) !== 0 && !isPublicAddress(hostname)) {
    callback(blockedAddress(hostname), null);
    return;
  }
  connectValidated(options, callback);
};

const publicInternetAgent = new Agent({ connect: guardedConnect });
const anyAddressAgent = new Agent();

const MAX_REDIRECTS = 20;

// anyAddress is the escape hatch for loopback fixtures (ALLOW_PRIVATE_URL_FETCH);
// production URL ingest goes through the guarded agent.
export const makeUrlClient = (anyAddress: boolean) =>
  NodeHttpClient.makeUndici.pipe(
    Effect.provideService(
      NodeHttpClient.Dispatcher,
      anyAddress ? anyAddressAgent : publicInternetAgent,
    ),
    Effect.map((client) =>
      client.pipe(
        HttpClient.transformResponse(withoutTracePropagation),
        HttpClient.followRedirects(MAX_REDIRECTS),
      ),
    ),
  );

export class ResponseTooLarge extends Data.TaggedError("ResponseTooLarge")<{
  readonly maxBytes: number;
}> {
  override readonly message = `Response body exceeds the ${this.maxBytes}-byte limit`;
}

export const bytesCapped = <E>(body: Stream.Stream<Uint8Array, E>, maxBytes: number) =>
  body.pipe(
    Stream.runFoldEffect(
      (): { readonly chunks: readonly Uint8Array[]; readonly received: number } => ({
        chunks: [],
        received: 0,
      }),
      (read, chunk: Uint8Array) =>
        read.received + chunk.byteLength > maxBytes
          ? Effect.fail(new ResponseTooLarge({ maxBytes }))
          : Effect.succeed({
              chunks: [...read.chunks, chunk],
              received: read.received + chunk.byteLength,
            }),
    ),
    Effect.map((read) => Buffer.concat(read.chunks)),
  );
