#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { reportFailure } from "@great-minds/domain/command-line";
import { Effect, Layer } from "effect";

import manifest from "../package.json" with { type: "json" };

import { runGm } from "./cli.ts";
import { CliFetch } from "./connection.ts";
import { CredentialsLive } from "./credentials.ts";

const MainLive = CredentialsLive.pipe(
  Layer.provideMerge(Layer.succeed(CliFetch, (input, init) => fetch(input, init))),
  Layer.provideMerge(NodeServices.layer),
);

const program = runGm(process.argv.slice(2), manifest.version).pipe(
  Effect.catchCause(reportFailure("gm")),
  Effect.provide(MainLive),
);

NodeRuntime.runMain(program, { disableErrorReporting: true });
