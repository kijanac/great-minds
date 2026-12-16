<script lang="ts">
  import { page } from "$app/state";
  import { domainErrorDetail } from "@great-minds/client";
  import type { OAuthRequest } from "@great-minds/domain";

  import { api, run } from "#lib/api/app.ts";

  type View =
    | { kind: "loading" }
    | { kind: "confirm"; request: OAuthRequest }
    | { kind: "leaving" }
    | { kind: "error"; message: string };

  const uid = $derived(page.url.searchParams.get("uid") ?? "");
  let view = $state<View>({ kind: "loading" });
  let busy = $state(false);
  let canAsk = $state(false);
  let canChange = $state(false);

  const optionClass = "flex items-center gap-2";
  const boxClass = "h-4 w-4 shrink-0 accent-gold disabled:opacity-70";

  const failure = (reason: unknown) =>
    domainErrorDetail(reason) ?? "Something went wrong. Start the sign-in again from your app.";

  $effect(() => {
    if (uid === "") {
      view = { kind: "error", message: "This sign-in link is incomplete." };
      return;
    }
    void run(api.auth.getOAuthRequest({ params: { uid } }))
      .then((request) => (view = { kind: "confirm", request }))
      .catch((reason: unknown) => (view = { kind: "error", message: failure(reason) }));
  });

  async function decide(approve: boolean) {
    if (busy) return;
    busy = true;
    try {
      const decided = await run(
        api.auth.decideOAuthRequest({
          params: { uid },
          payload: { approve, can_ask: canAsk, can_change: canChange },
        }),
      );
      view = { kind: "leaving" };
      window.location.assign(decided.redirect_to);
    } catch (reason) {
      view = { kind: "error", message: failure(reason) };
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>Connect an app | Great Minds</title>
</svelte:head>

<div class="flex h-dvh items-center justify-center bg-ink">
  <div class="w-full max-w-sm space-y-6 px-6">
    {#if view.kind === "loading" || view.kind === "leaving"}
      <p class="text-center font-mono text-small text-warm-ghost">…</p>
    {:else if view.kind === "confirm"}
      <h1 class="font-serif text-title text-warm">Connect an app</h1>
      <p class="text-small text-warm-faint">
        {view.request.client_name ?? "An app"} wants to use Great Minds as you.
      </p>
      {#if view.request.user_code !== null}
        <p class="text-small text-warm-faint">
          Check that this code matches the one in your terminal.
        </p>
        <div
          class="rounded-sm border border-gold-dim py-3 text-center font-mono text-[26px] tracking-[0.18em] text-warm"
        >
          {view.request.user_code}
        </div>
      {/if}
      <dl class="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-small">
        {#if view.request.computer !== null}
          <dt class="font-mono text-caption text-warm-ghost">Computer</dt>
          <dd class="break-all text-warm-dim">{view.request.computer}</dd>
        {/if}
        {#if view.request.redirect_host !== null}
          <dt class="font-mono text-caption text-warm-ghost">Returns to</dt>
          <dd class="break-all text-warm-dim">{view.request.redirect_host}</dd>
        {/if}
        <dt class="font-mono text-caption text-warm-ghost">Access</dt>
        <dd class="space-y-1.5 text-warm-dim">
          <label class={optionClass}>
            <input type="checkbox" class={boxClass} checked disabled />
            Read your vaults
          </label>
          {#if view.request.can_ask}
            <label class={optionClass}>
              <input type="checkbox" class={boxClass} bind:checked={canAsk} />
              Ask questions
            </label>
          {/if}
          {#if view.request.can_change}
            <label class={optionClass}>
              <input type="checkbox" class={boxClass} bind:checked={canChange} />
              Add documents and make changes
            </label>
          {/if}
        </dd>
      </dl>
      <div class="flex items-center gap-4">
        <button
          type="button"
          disabled={busy}
          onclick={() => void decide(true)}
          class="rounded-sm bg-gold px-4 py-2 font-mono text-small font-semibold text-primary-foreground transition-colors hover:bg-gold-hover disabled:opacity-50"
        >
          Approve
        </button>
        <button
          type="button"
          disabled={busy}
          onclick={() => void decide(false)}
          class="font-mono text-small text-warm-faint transition-colors hover:text-warm disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
    {:else}
      <h1 class="font-serif text-title text-warm">Connect an app</h1>
      <p role="alert" class="text-small text-red-400/90">{view.message}</p>
    {/if}
  </div>
</div>
