<script lang="ts" module>
  import type { WebSession } from "@great-minds/domain";

  export type SignOutTarget = { kind: "one"; session: WebSession } | { kind: "others" };
</script>

<script lang="ts">
  import { domainErrorDetail } from "@great-minds/client";
  import { browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
  import { createQuery, useQueryClient } from "@tanstack/svelte-query";

  import { api, run } from "#lib/api/app.ts";
  import { fetchMe, requestCode } from "#lib/api/auth.ts";
  import { page } from "$app/state";
  import { auth } from "#lib/auth.svelte.ts";
  import { providerSignInUrl, useSignInMethods } from "#lib/hooks/use-sign-in-methods.svelte.ts";
  import * as AlertDialog from "#lib/components/ui/alert-dialog/index.ts";
  import {
    DESTRUCTIVE_ACTION_CLASS,
    DIALOG_DESCRIPTION_CLASS,
    POPOVER_SURFACE_CLASS,
  } from "#lib/control-styles.ts";

  let {
    target = $bindable(),
    confirmedUntil,
  }: { target: SignOutTarget | null; confirmedUntil: Date | null } = $props();

  const queryClient = useQueryClient();
  const me = createQuery(() => ({
    queryKey: ["me", auth.userId],
    queryFn: ({ signal }) => fetchMe(signal),
    enabled: target !== null,
  }));

  let step = $state<"ask" | "code">("ask");
  let code = $state("");
  let busy = $state(false);
  let error = $state("");

  const signsOutHere = $derived(target?.kind === "one" && target.session.current);
  const confirmed = $derived(
    signsOutHere || (confirmedUntil !== null && confirmedUntil.getTime() > Date.now()),
  );
  const methods = useSignInMethods();
  const provider = $derived(methods.data?.oidc ?? null);
  const email = $derived(methods.data?.codes === false ? null : (me.data?.email ?? null));
  const passkeys = $derived(methods.data?.passkey !== false && browserSupportsWebAuthn());

  const title = $derived(
    target?.kind === "others"
      ? "Sign out other browsers?"
      : signsOutHere
        ? "Sign out of this browser?"
        : "Sign this browser out?",
  );

  function close(): void {
    target = null;
    step = "ask";
    code = "";
    error = "";
  }

  async function signOut(): Promise<void> {
    if (target === null) return;
    if (target.kind === "others") await run(api.auth.revokeOtherWebSessions());
    else if (target.session.current) {
      await auth.logout();
      return;
    } else await run(api.auth.revokeWebSession({ params: { id: target.session.id } }));
    await queryClient.invalidateQueries({ queryKey: ["web-sessions"] });
    close();
  }

  async function attempt(work: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    error = "";
    try {
      await work();
    } catch (reason) {
      error = domainErrorDetail(reason) ?? "That didn't work. Please try again.";
    } finally {
      busy = false;
    }
  }

  const withPasskey = () =>
    attempt(async () => {
      const optionsJSON = await run(api.auth.passkeyAuthenticationOptions());
      const response = await startAuthentication({ optionsJSON });
      await run(api.auth.confirmPasskey({ payload: response }));
      await signOut();
    });

  const sendCode = () =>
    attempt(async () => {
      if (email === null) return;
      await requestCode(email);
      step = "code";
    });

  const withCode = (event: SubmitEvent) => {
    event.preventDefault();
    return attempt(async () => {
      await run(api.auth.confirmCode({ payload: { code } }));
      await signOut();
    });
  };
</script>

<AlertDialog.Root
  open={target !== null}
  onOpenChange={(open) => {
    if (!open && !busy) close();
  }}
>
  <AlertDialog.Content class={POPOVER_SURFACE_CLASS}>
    <AlertDialog.Header>
      <AlertDialog.Title class="font-serif text-[length:var(--text-body)] text-warm">
        {confirmed ? title : "Confirm it's you"}
      </AlertDialog.Title>
      <AlertDialog.Description class={DIALOG_DESCRIPTION_CLASS}>
        {#if !confirmed}
          {step === "code" ? `Enter the code sent to ${email}.` : "Then we'll sign them out."}
        {:else if target?.kind === "others"}
          Every other browser signed in to this account will need to sign in again.
        {:else if signsOutHere}
          You'll need to sign in again here.
        {:else}
          {target?.session.browser ?? "This browser"} will need to sign in again.
        {/if}
      </AlertDialog.Description>
    </AlertDialog.Header>

    {#if error}
      <p class="font-mono text-[length:var(--text-chrome)] tracking-[0.04em] text-red-400/90">
        {error}
      </p>
    {/if}

    {#if !confirmed && step === "code"}
      <form id="confirm-code" onsubmit={withCode}>
        <!-- svelte-ignore a11y_autofocus -->
        <input
          aria-label="Code"
          bind:value={code}
          placeholder="6-digit code"
          required
          autofocus
          maxlength={6}
          inputmode="numeric"
          autocomplete="one-time-code"
          class="w-full rounded-sm border border-ink-border bg-ink-raised px-4 py-2.5 text-center font-mono text-small tracking-[0.5em] text-warm outline-none placeholder:tracking-normal placeholder:text-warm-ghost focus:border-gold-dim"
        />
      </form>
    {/if}

    <AlertDialog.Footer>
      <AlertDialog.Cancel
        disabled={busy}
        class="font-mono text-[length:var(--text-chrome)] tracking-[0.08em]"
      >
        cancel
      </AlertDialog.Cancel>
      {#if confirmed}
        <AlertDialog.Action
          disabled={busy}
          onclick={(event) => {
            event.preventDefault();
            void attempt(signOut);
          }}
          class={DESTRUCTIVE_ACTION_CLASS}
        >
          {busy ? "signing out…" : "sign out"}
        </AlertDialog.Action>
      {:else if step === "code"}
        <button
          type="submit"
          form="confirm-code"
          disabled={busy || code.trim().length === 0}
          class={`h-9 rounded-md px-4 ${DESTRUCTIVE_ACTION_CLASS}`}
        >
          {busy ? "signing out…" : "confirm and sign out"}
        </button>
      {:else}
        {#if email !== null}
          <button
            type="button"
            disabled={busy}
            onclick={() => void sendCode()}
            class="h-9 rounded-md border border-ink-border px-4 font-mono text-[length:var(--text-chrome)] tracking-[0.08em] text-warm-dim transition-colors hover:border-gold-dim hover:text-gold disabled:opacity-40"
          >
            email me a code
          </button>
        {/if}
        {#if provider !== null}
          <a
            href={providerSignInUrl(`${page.url.pathname}${page.url.search}`, true)}
            class={`inline-flex h-9 items-center rounded-md px-4 ${DESTRUCTIVE_ACTION_CLASS}`}
          >
            confirm with {provider.name}
          </a>
        {/if}
        {#if passkeys}
          <button
            type="button"
            disabled={busy}
            onclick={() => void withPasskey()}
            class={`h-9 rounded-md px-4 ${DESTRUCTIVE_ACTION_CLASS}`}
          >
            {busy ? "waiting…" : "use a passkey"}
          </button>
        {/if}
      {/if}
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
