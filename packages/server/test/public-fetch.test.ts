import { createServer, type Server } from "node:http";

import { Effect, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bytesCapped, makeUrlClient } from "../src/platform/public-fetch.ts";

const listeningPort = (server: Server) => {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Server has no port");
  return address.port;
};

const blocked = (url: string) =>
  Effect.runPromise(
    Effect.flip(Effect.flatMap(makeUrlClient(false), (client) => client.get(url))).pipe(
      Effect.timeout("5 seconds"),
      Effect.map((error) => String(error.cause)),
    ),
  );

describe("makeUrlClient", () => {
  let server: Server;
  let port: number;

  beforeAll(async () => {
    server = createServer((_request, response) => response.end("local secret"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = listeningPort(server);
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("blocks loopback via hostname lookup", async () => {
    expect(await blocked(`http://localhost:${port}/`)).toContain("non-public address");
  });

  it("blocks literal loopback IPv4", async () => {
    expect(await blocked(`http://127.0.0.1:${port}/`)).toContain("non-public address");
  });

  it("blocks literal IPv6 loopback", async () => {
    expect(await blocked(`http://[::1]:${port}/`)).toContain("non-public address");
  });

  it("blocks IPv4-mapped IPv6 loopback", async () => {
    expect(await blocked(`http://[::ffff:127.0.0.1]:${port}/`)).toContain("non-public address");
  });

  it("blocks private-range and metadata literals", async () => {
    for (const url of ["http://10.0.0.1/", "http://192.168.1.1/", "http://169.254.169.254/"])
      expect(await blocked(url)).toContain("non-public address");
  });

  it("names the blocked host in the failure cause", async () => {
    expect(await blocked(`http://127.0.0.1:${port}/`)).toContain('host "127.0.0.1"');
  });
});

describe("bytesCapped", () => {
  it("returns bodies within the cap", async () => {
    const body = Stream.make(new TextEncoder().encode("hello"));
    expect((await Effect.runPromise(bytesCapped(body, 1024))).toString()).toBe("hello");
  });

  it("rejects bodies over the cap", async () => {
    const failure = await Effect.runPromise(
      Effect.flip(bytesCapped(Stream.make(new Uint8Array(2048)), 1024)),
    );
    expect(failure.message).toMatch(/byte limit/);
  });

  it("returns an empty buffer for an empty body", async () => {
    expect(await Effect.runPromise(bytesCapped(Stream.empty, 1024))).toHaveLength(0);
  });
});
