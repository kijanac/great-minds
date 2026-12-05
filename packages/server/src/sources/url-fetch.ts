import { BadRequest, errorDetails } from "@great-minds/domain";
import { Effect } from "effect";

import { htmlToMarkdown, pdfToMarkdown } from "../platform/conversion.ts";
import { fetchAnyUrl, fetchPublicUrl, responseBytesCapped } from "../platform/public-fetch.ts";
import { scopedAbortSignal } from "../platform/scoped-abort-signal.ts";
import type { CanonicalSourceUrl } from "./source-identity.ts";

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
  "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const urlResponseContentType = (contentTypeHeader: string | null) =>
  contentTypeHeader?.split(";", 1)[0]?.trim().toLowerCase() ?? "text/html";

const isSupportedUrlContentType = (contentType: string) =>
  contentType === "text/html" || contentType === "text/plain" || contentType === "application/pdf";

const MAX_URL_RESPONSE_BYTES = 25 * 1024 * 1024;
const URL_FETCH_TIMEOUT_MS = 30_000;

export const fetchUrlMarkdown = (url: CanonicalSourceUrl, allowPrivateUrlFetch: boolean) =>
  Effect.gen(function* () {
    const fetchUrl = allowPrivateUrlFetch ? fetchAnyUrl : fetchPublicUrl;
    const signal = yield* scopedAbortSignal;
    const response = yield* Effect.tryPromise({
      try: () =>
        fetchUrl(url, {
          redirect: "follow",
          signal: AbortSignal.any([signal, AbortSignal.timeout(URL_FETCH_TIMEOUT_MS)]),
          headers: { "User-Agent": USER_AGENT },
        }),
      catch: (error) =>
        new BadRequest({ detail: `Failed to fetch URL: ${errorDetails(error).message}` }),
    });
    if (!response.ok) {
      return yield* new BadRequest({
        detail: `Failed to fetch URL: HTTP ${response.status} ${response.statusText}`,
      });
    }
    const contentType = urlResponseContentType(response.headers.get("content-type"));
    if (!isSupportedUrlContentType(contentType)) {
      return yield* new BadRequest({
        detail: `Unsupported URL content-type: ${contentType}`,
      });
    }
    const body = yield* responseBytesCapped(response, MAX_URL_RESPONSE_BYTES).pipe(
      Effect.mapError(
        (error) =>
          new BadRequest({ detail: `Failed to fetch URL: ${errorDetails(error).message}` }),
      ),
    );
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
  }).pipe(Effect.scoped);
