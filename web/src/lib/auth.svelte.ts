import type { Me } from "@great-minds/domain";

import { logout, signedInUser } from "#lib/api/auth.ts";
import { queryClient } from "#lib/query-client.ts";
import { clearVaultId } from "#lib/vault-selection.ts";

const CHANNEL = "great-minds-auth";

class AuthState {
  isAuthenticated = $state(false);
  userId = $state<string | null>(null);
  ready = $state(false);
  failed = $state(false);

  #checking: Promise<void> | null = null;
  #channel: BroadcastChannel | null = null;

  #apply(me: Me | null): void {
    const userId = me?.user_id ?? null;
    if (this.userId !== null && this.userId !== userId) queryClient.clear();
    if (me !== null) queryClient.setQueryData(["me", me.user_id], me);
    this.userId = userId;
    this.isAuthenticated = me !== null;
    this.ready = true;
  }

  check(): Promise<void> {
    this.failed = false;
    this.#checking ??= signedInUser()
      .then(
        (me) => this.#apply(me),
        () => {
          if (!this.ready) this.failed = true;
        },
      )
      .finally(() => {
        this.#checking = null;
      });
    return this.#checking;
  }

  initialize = (): (() => void) => {
    const recheck = () => void this.check();
    const onUnauthorized = () => {
      if (this.isAuthenticated) recheck();
    };
    this.#channel = new BroadcastChannel(CHANNEL);
    this.#channel.onmessage = recheck;
    window.addEventListener("auth:unauthorized", onUnauthorized);
    window.addEventListener("online", recheck);
    recheck();
    return () => {
      this.#channel?.close();
      this.#channel = null;
      window.removeEventListener("auth:unauthorized", onUnauthorized);
      window.removeEventListener("online", recheck);
    };
  };

  async signedIn(): Promise<void> {
    await this.check();
    this.#channel?.postMessage("changed");
  }

  async logout(): Promise<void> {
    await logout();
    queryClient.clear();
    clearVaultId();
    this.#apply(null);
    this.#channel?.postMessage("changed");
  }
}

export const auth = new AuthState();
