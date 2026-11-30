import { Readable } from "node:stream";

import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutBucketCorsCommand,
  PutBucketLifecycleConfigurationCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Effect, Option, Redacted } from "effect";

import type { AppConfig } from "../config.ts";
import {
  ObjectMissing,
  ObjectVersionConflict,
  type ConditionalObjectStore,
  type ObjectStore,
  type PutObjectOptions,
  StorageBackendError,
  storageBackendError,
} from "./object-store.ts";

const READ_TIMEOUT = "30 seconds";
const WRITE_TIMEOUT = "120 seconds";
const ADMIN_TIMEOUT = "120 seconds";
const UPLOAD_EXPIRES_SECONDS = 3600;

const redactedOption = (value: Option.Option<Redacted.Redacted<string>>, label: string) =>
  Option.match(value, {
    onNone: () => {
      throw new Error(`S3 storage missing ${label}`);
    },
    onSome: Redacted.value,
  });

const stringOption = (value: Option.Option<string>, label: string) =>
  Option.match(value, {
    onNone: () => {
      throw new Error(`S3 storage missing ${label}`);
    },
    onSome: (raw) => raw,
  });

const isMissing = (error: unknown) => {
  if (error instanceof NoSuchKey) return true;
  return error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404;
};

const isAlreadyOwned = (error: unknown) =>
  error instanceof S3ServiceException && error.name === "BucketAlreadyOwnedByYou";

const isPreconditionFailed = (error: unknown) =>
  error instanceof S3ServiceException &&
  (error.name === "PreconditionFailed" || error.$metadata.httpStatusCode === 412);

const storeFailure = (
  operation: "read" | "write" | "delete" | "list" | "exists" | "prepare",
  key: string,
  error: unknown,
) => (error instanceof StorageBackendError ? error : storageBackendError(operation, key, error));

type RequestTimeout = typeof READ_TIMEOUT | typeof WRITE_TIMEOUT | typeof ADMIN_TIMEOUT;

const request = <A>(timeout: RequestTimeout, run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (error) => error }).pipe(Effect.timeout(timeout));

const objectRequest = <A>(
  operation: "read" | "write" | "delete" | "list" | "exists",
  key: string,
  timeout: RequestTimeout,
  run: (signal: AbortSignal) => Promise<A>,
) => request(timeout, run).pipe(Effect.mapError((error) => storeFailure(operation, key, error)));

const bucketName = (config: AppConfig["Service"]) => stringOption(config.s3Bucket, "S3_BUCKET");

const makeClient = (config: AppConfig["Service"]) =>
  new S3Client({
    endpoint: stringOption(config.s3Endpoint, "S3_ENDPOINT"),
    region: stringOption(config.s3Region, "S3_REGION"),
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: redactedOption(config.s3AccessKeyId, "S3_ACCESS_KEY_ID"),
      secretAccessKey: redactedOption(config.s3SecretAccessKey, "S3_SECRET_ACCESS_KEY"),
    },
  });

const deletePrefix = (client: S3Client, bucket: string, prefix: string) =>
  Effect.gen(function* () {
    let continuationToken: string | undefined;
    do {
      const page = yield* objectRequest("delete", prefix, WRITE_TIMEOUT, (signal) =>
        client.send(
          new ListObjectsV2Command({
            Bucket: bucket,
            Prefix: prefix,
            ContinuationToken: continuationToken,
          }),
          { abortSignal: signal },
        ),
      );
      const objects = (page.Contents ?? []).flatMap((object) =>
        object.Key === undefined ? [] : [{ Key: object.Key }],
      );
      if (objects.length > 0) {
        const deleted = yield* objectRequest("delete", prefix, WRITE_TIMEOUT, (signal) =>
          client.send(
            new DeleteObjectsCommand({
              Bucket: bucket,
              Delete: { Objects: objects, Quiet: true },
            }),
            { abortSignal: signal },
          ),
        );
        if (deleted.Errors?.length) {
          return yield* new StorageBackendError({
            operation: "delete",
            key: prefix,
            errorType: "PartialDelete",
            message: `Failed to delete ${deleted.Errors.length} objects`,
          });
        }
      }
      continuationToken = page.IsTruncated === true ? page.NextContinuationToken : undefined;
    } while (continuationToken !== undefined);
  });

type PutCondition = { readonly IfMatch: string } | { readonly IfNoneMatch: "*" };

export const makeObjectStore = (
  client: S3Client,
  bucket: string,
): ObjectStore & ConditionalObjectStore => {
  const getVersioned = (key: string) =>
    Effect.gen(function* () {
      const response = yield* request(READ_TIMEOUT, (signal) =>
        client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), {
          abortSignal: signal,
        }),
      ).pipe(
        Effect.mapError((error) =>
          isMissing(error) ? new ObjectMissing({ key }) : storeFailure("read", key, error),
        ),
      );
      const body = response.Body;
      if (body === undefined) {
        return yield* new StorageBackendError({
          operation: "read",
          key,
          errorType: "MissingBody",
          message: `Object ${key} returned no body`,
        });
      }
      const bytes = yield* Effect.tryPromise({
        try: () => body.transformToByteArray(),
        catch: (error) => storageBackendError("read", key, error),
      }).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            if (body instanceof Readable) body.destroy();
          }),
        ),
        Effect.timeout(READ_TIMEOUT),
        Effect.mapError((error) => storeFailure("read", key, error)),
      );
      return { bytes, etag: response.ETag };
    });

  const get: ObjectStore["get"] = (key) => getVersioned(key).pipe(Effect.map((v) => v.bytes));

  const sendPut = (
    key: string,
    bytes: Uint8Array,
    options: PutObjectOptions | undefined,
    condition: PutCondition | undefined,
  ) =>
    request(WRITE_TIMEOUT, (signal) =>
      client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: bytes,
          ContentType: options?.contentType,
          ContentLength: bytes.byteLength,
          ...condition,
        }),
        { abortSignal: signal },
      ),
    ).pipe(Effect.asVoid);

  const put: ObjectStore["put"] = (key, bytes, options) =>
    sendPut(key, bytes, options, undefined).pipe(
      Effect.mapError((error) => storeFailure("write", key, error)),
    );

  return {
    get,
    put,
    getVersioned: (key) =>
      Effect.gen(function* () {
        const object = yield* getVersioned(key);
        if (object.etag === undefined || object.etag.length === 0) {
          return yield* new StorageBackendError({
            operation: "read",
            key,
            errorType: "MissingVersion",
            message: "Conditional read requires an ETag",
          });
        }
        return { bytes: object.bytes, version: object.etag };
      }),
    putIfVersion: (key, expectedVersion, bytes, options) =>
      sendPut(
        key,
        bytes,
        options ?? { contentType: "application/x-ndjson" },
        expectedVersion === null ? { IfNoneMatch: "*" } : { IfMatch: expectedVersion },
      ).pipe(
        Effect.mapError((error) =>
          isPreconditionFailed(error)
            ? new ObjectVersionConflict({ key })
            : storeFailure("write", key, error),
        ),
      ),
    remove: (key) =>
      objectRequest("delete", key, WRITE_TIMEOUT, (signal) =>
        client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), {
          abortSignal: signal,
        }),
      ).pipe(Effect.asVoid),
    removePrefix: (prefix) => deletePrefix(client, bucket, prefix),
    list: (prefix, recursive) =>
      Effect.gen(function* () {
        const files: { key: string; etag: string | null }[] = [];
        let continuationToken: string | undefined;
        do {
          const page = yield* objectRequest("list", prefix, ADMIN_TIMEOUT, (signal) =>
            client.send(
              new ListObjectsV2Command({
                Bucket: bucket,
                Prefix: prefix,
                ContinuationToken: continuationToken,
                ...(recursive ? {} : { Delimiter: "/" }),
              }),
              { abortSignal: signal },
            ),
          );
          for (const object of page.Contents ?? []) {
            if (object.Key === undefined) continue;
            files.push({
              key: object.Key,
              etag: object.ETag?.replaceAll('"', "") ?? null,
            });
          }
          continuationToken = page.IsTruncated === true ? page.NextContinuationToken : undefined;
        } while (continuationToken !== undefined);
        return files;
      }),
    exists: (key) =>
      request(READ_TIMEOUT, (signal) =>
        client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), {
          abortSignal: signal,
        }),
      ).pipe(
        Effect.matchEffect({
          onFailure: (error) =>
            isMissing(error)
              ? Effect.succeed(false)
              : Effect.fail(storeFailure("exists", key, error)),
          onSuccess: () => Effect.succeed(true),
        }),
      ),
  };
};

export type S3ObjectStoreBackend = {
  readonly objects: ObjectStore & ConditionalObjectStore;
  readonly prepareUpload: (
    key: string,
    contentType: string,
    contentLength: number,
  ) => Effect.Effect<string, StorageBackendError>;
};

export const makeS3ObjectStoreBackend = (config: AppConfig["Service"]): S3ObjectStoreBackend => {
  const client = makeClient(config);
  const bucket = bucketName(config);
  return {
    objects: makeObjectStore(client, bucket),
    prepareUpload: (key, contentType, contentLength) =>
      Effect.tryPromise({
        try: () =>
          getSignedUrl(
            client,
            new PutObjectCommand({
              Bucket: bucket,
              Key: key,
              ContentType: contentType,
              ContentLength: contentLength,
            }),
            { expiresIn: UPLOAD_EXPIRES_SECONDS },
          ),
        catch: (error) => storageBackendError("prepare", key, error),
      }),
  };
};

export const ensureS3Bucket = (config: AppConfig["Service"]) =>
  Effect.gen(function* () {
    const client = makeClient(config);
    const bucket = bucketName(config);
    const head = yield* Effect.result(
      request(ADMIN_TIMEOUT, (signal) =>
        client.send(new HeadBucketCommand({ Bucket: bucket }), { abortSignal: signal }),
      ),
    );
    if (head._tag === "Failure") {
      if (!isMissing(head.failure)) return yield* Effect.die(head.failure);
      const created = yield* Effect.result(
        request(ADMIN_TIMEOUT, (signal) =>
          client.send(new CreateBucketCommand({ Bucket: bucket }), { abortSignal: signal }),
        ),
      );
      if (created._tag === "Failure" && !isAlreadyOwned(created.failure)) {
        return yield* Effect.die(created.failure);
      }
    }
    if (config.corsOrigins.length > 0) {
      yield* request(ADMIN_TIMEOUT, (signal) =>
        client.send(
          new PutBucketCorsCommand({
            Bucket: bucket,
            CORSConfiguration: {
              CORSRules: [
                {
                  AllowedMethods: ["PUT"],
                  AllowedOrigins: [...config.corsOrigins],
                  AllowedHeaders: ["Content-Type", "Content-Length"],
                  ExposeHeaders: ["ETag"],
                  MaxAgeSeconds: 3600,
                },
              ],
            },
          }),
          { abortSignal: signal },
        ),
      ).pipe(Effect.orDie);
    }
    yield* request(ADMIN_TIMEOUT, (signal) =>
      client.send(
        new PutBucketLifecycleConfigurationCommand({
          Bucket: bucket,
          LifecycleConfiguration: {
            Rules: [
              {
                ID: "expire-staging",
                Status: "Enabled",
                Filter: { Prefix: "staging/" },
                Expiration: { Days: 1 },
              },
            ],
          },
        }),
        { abortSignal: signal },
      ),
    ).pipe(Effect.orDie);
  });
