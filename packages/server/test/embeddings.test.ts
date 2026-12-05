import { Buffer } from "node:buffer";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  embeddingRequestBody,
  parseEmbeddingResponse,
  sizedGroups,
} from "../src/platform/embeddings.ts";
import { ModelProviderError } from "../src/platform/llm.ts";

const base64Float32Le = (...values: readonly number[]) => {
  const bytes = Buffer.alloc(values.length * Float32Array.BYTES_PER_ELEMENT);
  values.forEach((value, index) =>
    bytes.writeFloatLE(value, index * Float32Array.BYTES_PER_ELEMENT),
  );
  return bytes.toString("base64");
};

describe("embedding provider protocol", () => {
  it("matches the openai-python request body order and base64 encoding format", () => {
    expect(JSON.stringify(embeddingRequestBody(["alpha", "beta"], "embedding/test"))).toBe(
      '{"input":["alpha","beta"],"model":"embedding/test","encoding_format":"base64"}',
    );
  });

  it("pins the configured providers in order with no fallback", () => {
    expect(embeddingRequestBody(["alpha"], "embedding/test", ["deepinfra", "nebius"])).toEqual({
      input: ["alpha"],
      model: "embedding/test",
      encoding_format: "base64",
      provider: { order: ["deepinfra", "nebius"], allow_fallbacks: false },
    });
  });

  it("splits requests by total size and keeps an oversized text on its own", () => {
    expect(sizedGroups(["aaaa", "bbbb", "cc", "dddddddddd", "e"], 8)).toEqual([
      ["aaaa", "bbbb"],
      ["cc"],
      ["dddddddddd"],
      ["e"],
    ]);
  });

  it("decodes little-endian float32 base64 vectors and preserves provider indices", () => {
    const parsed = Effect.runSync(
      parseEmbeddingResponse(
        {
          data: [
            { index: 1, embedding: [0, 2] },
            { index: 0, embedding: base64Float32Le(3, 4) },
          ],
        },
        2,
      ),
    ).vectors;

    expect(parsed[0]?.[0]).toBeCloseTo(0.6);
    expect(parsed[0]?.[1]).toBeCloseTo(0.8);
    expect(parsed[1]).toEqual([0, 1]);
  });

  it("rejects duplicate provider indices", () => {
    const data = [0, 0].map((index) => ({ index, embedding: [1] }));
    expect(Effect.runSync(Effect.flip(parseEmbeddingResponse({ data }, 2)))).toBeInstanceOf(
      ModelProviderError,
    );
  });

  it("rejects malformed provider vectors with a typed provider error", () => {
    expect(
      Effect.runSync(
        Effect.flip(parseEmbeddingResponse({ data: [{ index: 0, embedding: "not base64" }] }, 1)),
      ),
    ).toBeInstanceOf(ModelProviderError);
  });
});
