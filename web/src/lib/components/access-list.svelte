<script lang="ts" generics="T">
  import type { CreateQueryResult } from "@tanstack/svelte-query";
  import type { Snippet } from "svelte";

  import SettingsSection from "#lib/components/settings-section.svelte";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { SETTINGS_EMPTY_CLASS, SETTINGS_LIST_CLASS } from "#lib/control-styles.ts";

  let {
    title,
    query,
    failure,
    empty,
    action,
    children,
    rows,
    footer,
  }: {
    title: string;
    query: CreateQueryResult<T>;
    failure: string;
    empty?: string;
    action: Snippet;
    children?: Snippet;
    rows: Snippet<[T]>;
    footer?: Snippet<[T]>;
  } = $props();
</script>

<SettingsSection {title} {action} loading={query.isPending}>
  {@render children?.()}
  {#if query.isPending}
    <p class={SETTINGS_EMPTY_CLASS}>Loading…</p>
  {:else if query.isLoadingError}
    <ErrorState message={failure} onRetry={() => void query.refetch()} />
  {:else if empty && Array.isArray(query.data) && query.data.length === 0}
    <p class={SETTINGS_EMPTY_CLASS}>{empty}</p>
  {:else}
    <ul class={SETTINGS_LIST_CLASS}>
      {@render rows(query.data)}
    </ul>
    {@render footer?.(query.data)}
  {/if}
</SettingsSection>
