<script lang="ts">
  import { QueryClientProvider } from "@tanstack/svelte-query";
  import { onMount } from "svelte";

  import "../index.css";
  import { auth } from "#lib/auth.svelte.ts";
  import { activeVault } from "#lib/hooks/use-vault.svelte.ts";
  import { queryClient } from "#lib/query-client.ts";
  import { theme } from "#lib/theme.svelte.ts";

  let { children } = $props();

  onMount(() => {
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
  <div class="h-dvh">
    {@render children()}
  </div>
</QueryClientProvider>
