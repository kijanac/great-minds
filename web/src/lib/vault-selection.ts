import { Uuid } from "@great-minds/domain";
import { Option, Schema } from "effect";

const VAULT_KEY = "vault_id";
const decodeVaultId = Schema.decodeOption(Uuid);

const announce = () => window.dispatchEvent(new Event("auth:changed"));

export const vaultIdFrom = (text: string | null): Uuid | null =>
  text === null ? null : Option.getOrNull(decodeVaultId(text));

export function vaultHref(path: string, vaultId: Uuid | null): string {
  if (vaultId === null) return path;
  const url = new URL(path, "https://great-minds.invalid");
  url.searchParams.set("vault", vaultId);
  return `${url.pathname}${url.search}${url.hash}`;
}

export function getVaultId(): Uuid | null {
  const stored = localStorage.getItem(VAULT_KEY);
  const id = vaultIdFrom(stored);
  if (stored !== null && id === null) clearVaultId();
  return id;
}

export function storeVaultId(vaultId: Uuid): void {
  localStorage.setItem(VAULT_KEY, vaultId);
  announce();
}

export function clearVaultId(): void {
  localStorage.removeItem(VAULT_KEY);
  announce();
}
