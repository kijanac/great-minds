<script lang="ts">
  import { page } from "$app/state";
  import ReadingPane from "#lib/components/reading-pane.svelte";

  let { children } = $props();
</script>

<div class="flex h-full flex-col">
  {#key page.params.token}
    <ReadingPane label="Shared content">
      {@render children()}
    </ReadingPane>
  {/key}
</div>
