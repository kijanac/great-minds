import { ApiError } from "@great-minds/client";
import type { Uuid } from "@great-minds/domain";
import { Effect } from "effect";

import { getVaultId } from "#lib/vault-selection.ts";

export const inVault = <A, E, R>(use: (vaultId: Uuid) => Effect.Effect<A, E, R>, vaultId?: Uuid) =>
  Effect.suspend((): Effect.Effect<A, E | ApiError, R> => {
    const id = vaultId ?? getVaultId();
    return id === null
      ? Effect.fail(new ApiError({ message: "No vault selected", cause: null }))
      : use(id);
  });
