<script lang="ts">
  import { page } from "$app/state";
  import { DocumentSessionOrigin } from "@great-minds/domain";
  import { Option, Schema } from "effect";

  import HomeContainer from "#lib/components/home-container.svelte";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { vaultIdFrom } from "#lib/vault-selection.ts";

  const decodeOrigin = Schema.decodeUnknownOption(DocumentSessionOrigin);
  const params = $derived(page.url.searchParams);
  const originPath = $derived(params.get("origin"));
  const origin = $derived.by(() => {
    if (!originPath) return;
    const scope = params.get("origin_scope");
    return Option.getOrUndefined(
      decodeOrigin({
        kind: "document",
        doc_path: originPath,
        ...(scope === null ? {} : { origin_scope: scope }),
        passage: null,
      }),
    );
  });
  const initialQuery = $derived(
    originPath && !origin
      ? undefined
      : ((origin && page.state.articleQuestion) ?? params.get("q") ?? undefined),
  );
  const requested = $derived(params.get("vault"));
  const vaultId = $derived(vaultIdFrom(requested));
</script>

<svelte:head>
  <title>Great Minds</title>
</svelte:head>

{#if requested !== null && vaultId === null}
  <ErrorState message="This question link has an invalid vault." />
{:else}
  <HomeContainer {initialQuery} {origin} {vaultId} />
{/if}
