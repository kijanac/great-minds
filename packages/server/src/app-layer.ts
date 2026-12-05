import { Layer } from "effect";

import { AccountsLive, AccountsLoopsLive } from "./accounts/layer.ts";
import {
  ConversationsLoopsLive,
  type ConversationsOverrides,
  makeConversationsLive,
} from "./conversations/layer.ts";
import { DeletionReconcilerLoopLive, VaultDeletionLive } from "./deletion.ts";
import { LibraryLive } from "./library/layer.ts";
import { makePlatformLive, PlatformLoopsLive, type PlatformOverrides } from "./platform/layer.ts";
import { RunsLive } from "./runs/layer.ts";
import { SourcesLive, SourcesLoopsLive } from "./sources/layer.ts";
import { UpdateLive, UpdateLoopsLive } from "./update/layer.ts";
import { VaultsLive } from "./vaults/layer.ts";

export type AppLayerOverrides = PlatformOverrides & ConversationsOverrides;

export const makeAppLayers = (overrides: AppLayerOverrides = {}) => {
  const AppLive = VaultDeletionLive.pipe(
    Layer.provideMerge(Layer.mergeAll(UpdateLive, makeConversationsLive(overrides), AccountsLive)),
    Layer.provideMerge(LibraryLive),
    Layer.provideMerge(SourcesLive),
    Layer.provideMerge(Layer.mergeAll(VaultsLive, RunsLive)),
    Layer.provideMerge(makePlatformLive(overrides)),
  );
  const ReconcilerLoopLive = Layer.mergeAll(
    PlatformLoopsLive,
    SourcesLoopsLive,
    UpdateLoopsLive,
    ConversationsLoopsLive,
    AccountsLoopsLive,
    DeletionReconcilerLoopLive,
  ).pipe(Layer.provide(AppLive));
  return { app: AppLive, reconcilerLoop: ReconcilerLoopLive } as const;
};

export const makeAppLayer = (overrides: AppLayerOverrides = {}) => makeAppLayers(overrides).app;

export const AppLayerLive = makeAppLayer();

export type AppLayerServices = Layer.Success<typeof AppLayerLive>;
