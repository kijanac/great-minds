<script lang="ts">
  import { Select as SelectPrimitive } from "bits-ui";

  let {
    open = $bindable(false),
    value = $bindable(),
    ...restProps
  }: Extract<SelectPrimitive.RootProps, { type: "single" }> = $props();
</script>

<SelectPrimitive.Root bind:open bind:value {...restProps} />
