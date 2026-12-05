import { createServer, type Server } from "node:http";

import { Effect } from "effect";
import { Response } from "undici";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fetchPublicUrl, responseBytesCapped } from "../src/platform/public-fetch.ts";

const listeningPort = (server: Server) => {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Server has no port");
  return address.port;
};

const fetchGuarded = (url: string) => fetchPublicUrl(url, { signal: AbortSignal.timeout(5_000) });

describe("fetchPublicUrl", () => {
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
    await expect(fetchGuarded(`http://localhost:${port}/`)).rejects.toThrowError(/fetch failed/);
  });

  it("blocks literal loopback IPv4", async () => {
    await expect(fetchGuarded(`http://127.0.0.1:${port}/`)).rejects.toThrowError(/fetch failed/);
  });

  it("blocks literal IPv6 loopback", async () => {
    await expect(fetchGuarded(`http://[::1]:${port}/`)).rejects.toThrowError(/fetch failed/);
  });

  it("blocks IPv4-mapped IPv6 loopback", async () => {
    await expect(fetchGuarded(`http://[::ffff:127.0.0.1]:${port}/`)).rejects.toThrowError(
      /fetch failed/,
    );
  });

  it("blocks private-range and metadata literals", async () => {
    await expect(fetchGuarded("http://10.0.0.1/")).rejects.toThrowError(/fetch failed/);
    await expect(fetchGuarded("http://192.168.1.1/")).rejects.toThrowError(/fetch failed/);
    await expect(fetchGuarded("http://169.254.169.254/latest/meta-data/")).rejects.toThrowError(
      /fetch failed/,
    );
  });

  it("names the blocked host in the failure cause", async () => {
    const failure = await fetchGuarded(`http://127.0.0.1:${port}/`).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(String((failure as Error).cause)).toContain("non-public address");
  });
});

describe("responseBytesCapped", () => {
  it("returns bodies within the cap", async () => {
    expect(
      (await Effect.runPromise(responseBytesCapped(new Response("hello"), 1024))).toString(),
    ).toBe("hello");
  });

  it("rejects bodies over the cap", async () => {
    const failure = await Effect.runPromise(
      Effect.flip(responseBytesCapped(new Response("x".repeat(2048)), 1024)),
    );
    expect(failure.message).toMatch(/byte limit/);
  });

  it("returns an empty body for a missing body", async () => {
    expect(await Effect.runPromise(responseBytesCapped(new Response(null), 1024))).toHaveLength(0);
  });
});
