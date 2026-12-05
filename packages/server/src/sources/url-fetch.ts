import { STATUS_CODES } from "node:http";

import { BadRequest, errorDetails } from "@great-minds/domain";
import { Effect } from "effect";
import { HttpClientRequest } from "effect/http";

import { htmlToMarkdown, pdfToMarkdown } from "../platform/conversion.ts";
import { bytesCapped, makeUrlClient } from "../platform/public-fetch.ts";
import type { CanonicalSourceUrl } from "./source-identity.ts";

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
  "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const urlResponseContentType = (contentTypeHeader: string | null) =>
  contentTypeHeader?.split(";", 1)[0]?.trim().toLowerCase() ?? "text/html";

const isSupportedUrlContentType = (contentType: string) =>
  contentType === "text/html" || contentType === "text/plain" || contentType === "application/pdf";

const MAX_URL_RESPONSE_BYTES = 25 * 1024 * 1024;
const URL_FETCH_TIMEOUT = "30 seconds";

const fetchFailed = (error: unknown) =>
  new BadRequest({ detail: `Failed to fetch URL: ${errorDetails(error).message}` });

export const fetchUrlMarkdown = (url: CanonicalSourceUrl, allowPrivateUrlFetch: boolean) =>
  Effect.gen(function* () {
    const client = yield* makeUrlClient(allowPrivateUrlFetch);
    const fetched = yield* Effect.gen(function* () {
      const response = yield* client
        .execute(
          HttpClientRequest.get(url, { headers: { "user-agent": USER_AGENT, accept: "*/*" } }),
        )
        .pipe(Effect.mapError(fetchFailed));
      if (response.status < 200 || response.status > 299) {
        return yield* new BadRequest({
          detail:
            `Failed to fetch URL: HTTP ${response.status} ${STATUS_CODES[response.status] ?? ""}`.trimEnd(),
        });
      }
      const contentType = urlResponseContentType(response.headers["content-type"] ?? null);
      if (!isSupportedUrlContentType(contentType)) {
        return yield* new BadRequest({
          detail: `Unsupported URL content-type: ${contentType}`,
        });
      }
      const body = yield* bytesCapped(response.stream, MAX_URL_RESPONSE_BYTES).pipe(
        Effect.mapError(fetchFailed),
      );
      return { contentType, body };
    }).pipe(
      Effect.timeout(URL_FETCH_TIMEOUT),
      Effect.catchTag("TimeoutError", (error) => Effect.fail(fetchFailed(error))),
    );
    const { contentType, body } = fetched;
    if (contentType === "application/pdf") {
      const converted = yield* Effect.tryPromise({
        try: () => pdfToMarkdown(body),
        catch: (error) =>
          new BadRequest({ detail: `Could not read PDF: ${errorDetails(error).message}` }),
      });
      if (converted.markdown === "") {
        return yield* new BadRequest({ detail: "Could not read PDF: it has no text" });
      }
      return { url, ...converted };
    }
    const text = body.toString("utf-8");
    if (contentType === "text/plain") {
      return { url, title: null, markdown: text, author: null, published: null };
    }
    const converted = yield* Effect.promise(() => htmlToMarkdown(text, url));
    return { url, ...converted };
  });
