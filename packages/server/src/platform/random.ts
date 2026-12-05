import { randomBytes } from "node:crypto";

import { Uuid } from "@great-minds/domain";
import { Context, Effect, Layer } from "effect";

type RandomBytesServiceShape = {
  readonly bytes: (size: number) => Effect.Effect<Uint8Array>;
};

export class RandomBytesService extends Context.Service<
  RandomBytesService,
  RandomBytesServiceShape
>()("@great-minds/server/RandomBytesService") {}

export const RandomBytesLive = Layer.succeed(RandomBytesService, {
  bytes: (size) => Effect.sync(() => new Uint8Array(randomBytes(size))),
});

const hex = (byte: number) => byte.toString(16).padStart(2, "0");

const formatUuid = (bytes: Uint8Array) => {
  const segments = [
    bytes.subarray(0, 4),
    bytes.subarray(4, 6),
    bytes.subarray(6, 8),
    bytes.subarray(8, 10),
    bytes.subarray(10, 16),
  ];
  return segments.map((segment) => Array.from(segment, hex).join("")).join("-");
};

const MAX_UUID7_TIMESTAMP = 2 ** 48 - 1;

const formatUuid7 = (timestampMillis: number, random: Uint8Array) => {
  // Intra-millisecond monotonicity is a non-goal: IDs are opaque; updated_at defines ordering.
  const bytes = new Uint8Array(random);
  const timestamp = Math.min(Math.max(0, Math.trunc(timestampMillis)), MAX_UUID7_TIMESTAMP);
  bytes[0] = Math.floor(timestamp / 2 ** 40);
  bytes[1] = Math.floor(timestamp / 2 ** 32) & 0xff;
  bytes[2] = Math.floor(timestamp / 2 ** 24) & 0xff;
  bytes[3] = Math.floor(timestamp / 2 ** 16) & 0xff;
  bytes[4] = Math.floor(timestamp / 2 ** 8) & 0xff;
  bytes[5] = timestamp & 0xff;
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return Uuid.make(formatUuid(bytes));
};

export const uuid7 = (random: RandomBytesServiceShape, timestampMillis: number) =>
  Effect.map(random.bytes(16), (bytes) => formatUuid7(timestampMillis, bytes));

export const uuid4 = (random: RandomBytesServiceShape) =>
  Effect.map(random.bytes(16), (drawn) => {
    const bytes = new Uint8Array(drawn);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    return Uuid.make(formatUuid(bytes));
  });

export const token = (random: RandomBytesServiceShape, size: number) =>
  Effect.map(random.bytes(size), (bytes) => Buffer.from(bytes).toString("base64url"));

const DRAW_RANGE = 2 ** 32;

export const numericCode = (random: RandomBytesServiceShape, digits: number) => {
  const range = 10 ** digits;
  const limit = DRAW_RANGE - (DRAW_RANGE % range);
  const draw: Effect.Effect<number> = Effect.flatMap(random.bytes(4), (bytes) => {
    const value = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
    return value < limit ? Effect.succeed(value % range) : draw;
  });
  return Effect.map(draw, (value) => value.toString().padStart(digits, "0"));
};

export const makeTestRandomBytes = (seed = 0) => {
  let counter = seed;
  return {
    layer: Layer.succeed(RandomBytesService, {
      bytes: (size) =>
        Effect.sync(() => {
          const start = counter;
          const bytes = new Uint8Array(size);
          for (let index = 0; index < size; index += 1) {
            bytes[index] = (counter + index) & 0xff;
          }
          counter += size;
          const cycle = Math.floor(start / 256);
          if (cycle > 0 && size >= 6) {
            let value = cycle;
            for (let index = size - 1; index >= size - 6; index -= 1) {
              bytes[index] = value & 0xff;
              value = Math.floor(value / 256);
            }
          }
          return bytes;
        }),
    }),
    reset: (next = seed) => {
      counter = next;
    },
  };
};
