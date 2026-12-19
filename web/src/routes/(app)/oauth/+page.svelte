<script lang="ts">
  import { page } from "$app/state";
  import { domainErrorDetail } from "@great-minds/client";
  import type { OAuthRequest } from "@great-minds/domain";
  import Check from "@lucide/svelte/icons/check";

  import { api, run } from "#lib/api/app.ts";
  import { Opening } from "#lib/components/ui/feedback/index.ts";
  import Gathering from "#lib/components/gathering.svelte";
  import { SETTINGS_FIELD_LABEL_CLASS } from "#lib/control-styles.ts";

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

  const rowClass =
    "group flex min-h-11 items-center gap-3 py-2.5 has-[:focus-visible]:outline has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-gold";
  const nameClass =
    "block font-serif text-[15px] leading-snug text-warm-dim group-has-[:checked]:text-warm";
  const markClass =
    "flex size-[18px] shrink-0 items-center justify-center rounded-[3px] border border-ink-border text-gold transition-colors group-has-[:checked]:border-gold group-has-[:checked]:bg-control-active [&_svg]:opacity-0 group-has-[:checked]:[&_svg]:opacity-100";
  const valueClass = "font-serif text-[15px] break-all text-warm";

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

<div class="flex h-dvh flex-col overflow-y-auto bg-ink">
  <div class="m-auto w-full max-w-sm shrink-0 space-y-7 px-6 py-8">
    {#if view.kind === "loading" || view.kind === "leaving"}
      <Opening />
    {:else}
      <div class="text-center">
        <Gathering class="size-[42px]" />
        <h1 class="mt-4 font-serif text-title text-balance wrap-anywhere text-warm">
          Connect {view.kind === "confirm" ? (view.request.client_name ?? "an app") : "an app"}
        </h1>
      </div>
      {#if view.kind === "confirm"}
        {#if view.request.user_code !== null}
          <div>
            <span class={SETTINGS_FIELD_LABEL_CLASS}>Code</span>
            <div
              class="rounded-sm border border-gold-dim py-3 text-center font-mono text-[26px] tracking-[0.18em] text-warm"
            >
              {view.request.user_code}
            </div>
          </div>
        {/if}
        {#if view.request.computer !== null}
          <div>
            <span class={SETTINGS_FIELD_LABEL_CLASS}>Computer</span>
            <p class={valueClass}>{view.request.computer}</p>
          </div>
        {/if}
        {#if view.request.redirect_host !== null}
          <div>
            <span class={SETTINGS_FIELD_LABEL_CLASS}>Returns to</span>
            <p class={valueClass}>{view.request.redirect_host}</p>
          </div>
        {/if}
        <div>
          <span class={SETTINGS_FIELD_LABEL_CLASS}>Access</span>
          <div class="divide-y divide-ink-border/60 border-y border-ink-border/60">
            <label class={rowClass}>
              <input type="checkbox" class="sr-only" checked disabled />
              <span class="min-w-0 flex-1">
                <span class={nameClass}>Read your vaults</span>
              </span>
              <span class={`${markClass} opacity-60`}><Check size={13} strokeWidth={2.5} /></span>
            </label>
            {#if view.request.can_ask}
              <label class={`${rowClass} cursor-pointer`}>
                <input type="checkbox" class="sr-only" bind:checked={canAsk} />
                <span class="min-w-0 flex-1">
                  <span class={nameClass}>Ask questions</span>
                </span>
                <span class={markClass}><Check size={13} strokeWidth={2.5} /></span>
              </label>
            {/if}
            {#if view.request.can_change}
              <label class={`${rowClass} cursor-pointer`}>
                <input type="checkbox" class="sr-only" bind:checked={canChange} />
                <span class="min-w-0 flex-1">
                  <span class={nameClass}>Make changes</span>
                </span>
                <span class={markClass}><Check size={13} strokeWidth={2.5} /></span>
              </label>
            {/if}
          </div>
        </div>
        <div class="space-y-3">
          <button
            type="button"
            disabled={busy}
            onclick={() => void decide(true)}
            class="block w-full rounded-sm bg-gold px-4 py-3 text-center font-mono text-small font-semibold text-primary-foreground transition-colors hover:bg-gold-hover disabled:opacity-50"
          >
            Approve
          </button>
          <button
            type="button"
            disabled={busy}
            onclick={() => void decide(false)}
            class="block min-h-11 w-full text-center font-mono text-[length:var(--text-chrome)] tracking-[0.08em] text-warm-ghost transition-colors hover:text-gold disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      {:else}
        <p role="alert" class="text-center font-serif text-small text-red-400/90">{view.message}</p>
      {/if}
    {/if}
  </div>
</div>
