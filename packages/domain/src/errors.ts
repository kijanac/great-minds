import { Schema } from "effect";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";

export class BadRequest extends Schema.TaggedError<BadRequest>()(
  "BadRequest",
  { detail: Schema.String },
  { httpApiStatus: 400 },
) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  { detail: Schema.String },
  { httpApiStatus: 401 },
) {}

export class Forbidden extends Schema.TaggedError<Forbidden>()(
  "Forbidden",
  { detail: Schema.String },
  { httpApiStatus: 403 },
) {}

export class NotFound extends Schema.TaggedError<NotFound>()(
  "NotFound",
  { detail: Schema.String },
  { httpApiStatus: 404 },
) {}

export class Conflict extends Schema.TaggedError<Conflict>()(
  "Conflict",
  { detail: Schema.String },
  { httpApiStatus: 409 },
) {}

export class Validation extends Schema.TaggedError<Validation>()(
  "Validation",
  { detail: Schema.String },
  { httpApiStatus: 422 },
) {}

export class RequestValidation extends HttpApiMiddleware.Service<RequestValidation>()(
  "@great-minds/domain/RequestValidation",
  { error: Validation },
) {}

export class TooManyRequests extends Schema.TaggedError<TooManyRequests>()(
  "TooManyRequests",
  { detail: Schema.String, retry_after_seconds: Schema.Int },
  { httpApiStatus: 429 },
) {}

export class ServiceUnavailable extends Schema.TaggedError<ServiceUnavailable>()(
  "ServiceUnavailable",
  { detail: Schema.String },
  { httpApiStatus: 503 },
) {}

export const DomainError = Schema.Union([
  BadRequest,
  Unauthorized,
  Forbidden,
  NotFound,
  Conflict,
  Validation,
  TooManyRequests,
  ServiceUnavailable,
]);
export type DomainError = typeof DomainError.Type;
