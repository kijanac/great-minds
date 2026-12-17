import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { Duration, Layer } from "effect";
import * as ClusterWorkflowEngine from "effect/cluster/ClusterWorkflowEngine";
import type * as ShardingConfig from "effect/cluster/ShardingConfig";
import * as SingleRunner from "effect/cluster/SingleRunner";

/** Single-node durable workflow engine backed by the vault file. */
export const makeWorkflowEngine = (
  shardingConfig?: Partial<ShardingConfig.ShardingConfig["Service"]>,
) =>
  ClusterWorkflowEngine.layer.pipe(
    Layer.provide(SingleRunner.layer({ runnerStorage: "memory", shardingConfig })),
    Layer.provide(NodeCrypto.layer),
  );

// On a stop signal, running workflows get this long to finish before they are abandoned; an
// abandoned reply fails and has to be retried by the person. The engine's default is 15 seconds,
// shorter than most answers. This stays under the service's stop window (`docker stop --time 120`
// in ops/host/files/great-minds.service), after which the process is killed.
const STOP_WAIT = Duration.seconds(100);

export const WorkflowEngineLive = makeWorkflowEngine({ entityTerminationTimeout: STOP_WAIT });
