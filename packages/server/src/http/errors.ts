import { Validation } from "@great-minds/domain";
import { Cause, Effect, Schema } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiSchemaError } from "effect/http-api/HttpApiError";
import * as HttpServerError from "effect/http/HttpServerError";

import { StructuredLogger } from "../logging.ts";
import { jsonResponse } from "./handler.ts";

const clean500Response = jsonResponse(500, { detail: "Internal Server Error" });

const validationDetail = (error: HttpApiSchemaError) => {
  switch (error.kind) {
    case "Params":
      return "Invalid path parameter";
    case "Body":
    case "Payload":
      return "Invalid request body";
    case "Headers":
      return "Invalid request headers";
    case "Query":
      return "Invalid query parameters";
    case "ResponseHeaders":
      return "Invalid response headers";
  }
};

const encodeValidation = Schema.encodeSync(Validation);

const schemaErrorResponse = (error: HttpApiSchemaError) =>
  jsonResponse(422, encodeValidation(new Validation({ detail: validationDetail(error) })));

const schemaErrorFromCause = (cause: Cause.Cause<unknown>) => {
  for (const reason of cause.reasons) {
    if (Cause.isDieReason(reason) && HttpApiSchemaError.is(reason.defect)) {
      return reason.defect;
    }
    if (Cause.isFailReason(reason) && HttpApiSchemaError.is(reason.error)) {
      return reason.error;
    }
  }
  return undefined;
};

const firstDefect = (cause: Cause.Cause<unknown>) => cause.reasons.find(Cause.isDieReason)?.defect;

const defectFields = (cause: Cause.Cause<unknown>) => {
  const defect = firstDefect(cause);
  if (defect instanceof Error) {
    return {
      error_message: defect.message,
      stack: defect.stack,
    };
  }
  if (defect !== undefined) {
    return {
      error_message: String(defect),
      stack: undefined,
    };
  }
  return {
    error_message: Cause.pretty(cause),
    stack: undefined,
  };
};

export const handleHttpCause = (cause: Cause.Cause<unknown>) =>
  Effect.gen(function* () {
    const schemaError = schemaErrorFromCause(cause);
    if (schemaError !== undefined) {
      return yield* schemaErrorResponse(schemaError);
    }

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
      ...defectFields(cause),
    });
    return yield* clean500Response;
  });
