<script lang="ts">
  import { page } from "$app/state";
  import { DocumentSessionOrigin } from "@great-minds/domain";
  import { Option, Schema } from "effect";

  import HomeContainer from "#lib/components/home-container.svelte";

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
  const initialQuery = $derived(originPath && !origin ? undefined : (params.get("q") ?? undefined));
</script>

<svelte:head>
  <title>Great Minds</title>
</svelte:head>

<HomeContainer {initialQuery} {origin} />
