<script lang="ts">
  import { QueryClient, setQueryClientContext } from "@tanstack/svelte-query";
  import { onMount } from "svelte";

  import AccessSection from "#lib/components/access-section.svelte";

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClientContext(client);
  onMount(() => {
    client.mount();
    return () => {
      client.unmount();
      client.clear();
    };
  });
</script>

<AccessSection />
