<script lang="ts">
  import { Skeleton } from "#lib/components/ui/skeleton/index.ts";
</script>

<div class="space-y-3">
  {#each [0, 1, 2, 3] as row (row)}
    <div class="flex items-center justify-between gap-4 px-3 py-2.5">
      <div class="min-w-0 flex-1 space-y-2">
        <Skeleton class="h-5 w-2/3 bg-ink-raised" />
        <Skeleton class="h-3 w-1/2 bg-ink-raised" />
      </div>
      <Skeleton class="h-3 w-16 bg-ink-raised" />
    </div>
  {/each}
</div>
