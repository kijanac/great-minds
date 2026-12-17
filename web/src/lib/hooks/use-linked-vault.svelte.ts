import { errorMessage } from "@great-minds/client";
import { activeVault, switchVault, useVaults } from "#lib/hooks/use-vault.svelte.ts";
import { vaultIdFrom } from "#lib/vault-selection.ts";

export function useLinkedVault(parameter: () => string | null) {
  const vaults = useVaults();
  const requested = $derived(parameter());
  const id = $derived(vaultIdFrom(requested));
  const error = $derived(
    requested !== null && id === null
      ? "This document link has an invalid vault."
      : vaults.error
        ? errorMessage(vaults.error, "Couldn’t load your vaults.")
        : vaults.isSuccess &&
            (vaults.data.length === 0 || (id && !vaults.data.some((vault) => vault.id === id)))
          ? "You don’t have access to this document’s vault."
          : null,
  );
  $effect(() => {
    if (id !== null && vaults.isSuccess && error === null) switchVault(id);
  });
  return {
    get id() {
      return id ?? activeVault.id;
    },
    get error() {
      return error;
    },
    get pending() {
      return (
        error === null &&
        (!vaults.isSuccess ||
          (id === null && !vaults.data.some((vault) => vault.id === activeVault.id)))
      );
    },
    get retry() {
      return vaults.error ? () => void vaults.refetch() : undefined;
    },
  };
}
