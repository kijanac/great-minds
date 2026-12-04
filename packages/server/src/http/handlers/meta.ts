import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { MountedGreatMindsApi } from "../handler.ts";

export const MetaHandlersLive = HttpApiBuilder.group(MountedGreatMindsApi, "meta", (handlers) =>
  handlers.handle("health", () => Effect.succeed({ status: "ok" as const })),
);
