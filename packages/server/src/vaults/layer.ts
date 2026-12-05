import { Layer } from "effect";

import { CostsServiceLive } from "./costs.ts";
import { VaultAccessServiceLive } from "./vault-access.ts";
import { VaultMembersLive } from "./vault-members.ts";
import { VaultsServiceLive } from "./vaults.ts";

export const VaultsLive = Layer.mergeAll(
  VaultsServiceLive,
  VaultMembersLive,
  CostsServiceLive,
).pipe(Layer.provideMerge(VaultAccessServiceLive));
