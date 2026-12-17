import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { AppConfig, healthBody } from "../../platform/config.ts";
import { MountedGreatMindsApi } from "../handler.ts";

export const MetaHandlersLive = HttpApiBuilder.group(MountedGreatMindsApi, "meta", (handlers) =>
  handlers.handle("health", () => Effect.map(AppConfig, healthBody)),
);
