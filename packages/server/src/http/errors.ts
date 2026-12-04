import { RequestValidation, Validation } from "@great-minds/domain";
import { Cause, Effect } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiMiddleware } from "effect/http-api";
import * as HttpServerError from "effect/http/HttpServerError";

import { causeFields } from "../error-details.ts";
import { StructuredLogger } from "../logging.ts";
import { jsonResponse } from "./handler.ts";

const invalidRequestPart = {
  Params: "Invalid path parameter",
  Payload: "Invalid request body",
  Headers: "Invalid request headers",
  Query: "Invalid query parameters",
};

export const RequestValidationLive = HttpApiMiddleware.layerSchemaErrorTransform(
  RequestValidation,
  (error) =>
    error.kind === "Body" || error.kind === "ResponseHeaders"
      ? Effect.fail(error)
      : Effect.fail(new Validation({ detail: invalidRequestPart[error.kind] })),
);

export const handleHttpCause = (cause: Cause.Cause<unknown>) =>
  Effect.gen(function* () {
    const [response] = yield* HttpServerError.causeResponse(cause);
    if (response.status < 500) {
      return response;
    }

    const request = yield* HttpServerRequest.HttpServerRequest;
    const logger = yield* StructuredLogger;
    yield* logger.error("http_request_failed", {
      method: request.method,
      path: request.url,
      status: 500,
      ...causeFields(cause),
    });
    return yield* jsonResponse(500, { detail: "Internal Server Error" });
  });
