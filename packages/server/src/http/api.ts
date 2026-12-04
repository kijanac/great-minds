import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { AuthMiddlewareLive } from "./authenticate.ts";
import { RequestValidationLive } from "./errors.ts";
import { MountedGreatMindsApi } from "./handler.ts";
import { AttentionHandlersLive } from "./handlers/attention.ts";
import { AuthHandlersLive } from "./handlers/auth.ts";
import { CostsHandlersLive } from "./handlers/costs.ts";
import { DocumentsHandlersLive } from "./handlers/documents.ts";
import { IngestHandlersLive } from "./handlers/ingest.ts";
import { JobsHandlersLive } from "./handlers/jobs.ts";
import { MetaHandlersLive } from "./handlers/meta.ts";
import { ProposalsHandlersLive } from "./handlers/proposals.ts";
import { RefsHandlersLive } from "./handlers/references.ts";
import { RepliesHandlersLive } from "./handlers/replies.ts";
import { SessionsHandlersLive } from "./handlers/sessions.ts";
import { SharesHandlersLive } from "./handlers/shares.ts";
import { SourcesHandlersLive } from "./handlers/sources.ts";
import { VaultHandlersLive } from "./handlers/vaults.ts";
import { WikiHandlersLive } from "./handlers/wiki.ts";

const isEventStream = (response: HttpServerResponse.HttpServerResponse) =>
  response.body._tag === "Stream" && response.body.contentType === "text/event-stream";

const EventStreamHeaders = HttpRouter.middleware((effect) =>
  Effect.map(effect, (response) =>
    isEventStream(response)
      ? HttpServerResponse.setHeaders(response, {
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        })
      : response,
  ),
);

const ApiGroupsLive = Layer.mergeAll(
  MetaHandlersLive,
  AuthHandlersLive,
  RefsHandlersLive,
  VaultHandlersLive,
  WikiHandlersLive,
  SourcesHandlersLive,
  ProposalsHandlersLive,
  IngestHandlersLive,
  JobsHandlersLive,
  AttentionHandlersLive,
  CostsHandlersLive,
  DocumentsHandlersLive,
  SessionsHandlersLive,
  RepliesHandlersLive,
  SharesHandlersLive,
).pipe(Layer.provideMerge(Layer.merge(AuthMiddlewareLive, RequestValidationLive)));

export const ApiLive = HttpApiBuilder.layer(MountedGreatMindsApi).pipe(
  Layer.provide(ApiGroupsLive),
  Layer.provide(EventStreamHeaders.layer),
);
