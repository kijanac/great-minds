<script lang="ts">
  import { page } from "$app/state";
  import { QueryClientProvider } from "@tanstack/svelte-query";
  import { onMount } from "svelte";

  import "../index.css";
  import { auth } from "#lib/auth.svelte.ts";
  import { ErrorState, LoadingState, Opening } from "#lib/components/ui/feedback/index.ts";
  import { activeVault } from "#lib/hooks/use-vault.svelte.ts";
  import { queryClient } from "#lib/query-client.ts";
  import { theme } from "#lib/theme.svelte.ts";

  let { children } = $props();

  const labels = new Map([
    ["/(app)/doc/[...path]", "Opening document…"],
    ["/(app)/source/[id]", "Opening source…"],
    ["/(app)/refs/[...path]", "Opening reading…"],
    ["/(app)/sessions/[id]", "Opening conversation…"],
    ["/(app)/library", "Opening library…"],
    ["/(app)/oauth", "Opening sign-in…"],
    ["/(public)/s/[token]", "Opening shared link…"],
  ]);

  onMount(() => {
    for (const style of ["normal", "italic", "bold"]) {
      void document.fonts?.load(`${style} 1em "Libre Baskerville"`).catch(() => undefined);
    }
    const stopAuth = auth.initialize();
    const stopTheme = theme.initialize();
    const stopVault = activeVault.initialize();
    return () => {
      stopAuth();
      stopTheme();
      stopVault();
    };
  });
</script>

<QueryClientProvider client={queryClient}>
  <div class="app h-dvh">
    {@render children()}
    {#if auth.failed}
      <ErrorState
        message="Couldn’t check your sign-in. Please check your connection."
        onRetry={() => void auth.check()}
      />
    {:else if !auth.ready}
      <Opening />
    {/if}
    <div class="opening fixed inset-0">
      <LoadingState label={labels.get(page.route.id ?? "") ?? "Opening Great Minds…"} />
    </div>
  </div>
</QueryClientProvider>

<style>
  .opening {
    display: none;
  }
  .app:has(:global([data-opening])) > .opening {
    display: block;
  }
</style>
