<script lang="ts">
  import { AssignableMemberRole } from "@great-minds/domain";
  import Check from "@lucide/svelte/icons/check";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";

  import { Button } from "#lib/components/ui/button/index.ts";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.ts";
  import { SETTINGS_ACTION_CLASS } from "#lib/control-styles.ts";

  const {
    name,
    role,
    saving,
    disabled,
    onChoose,
    onRemove,
  }: {
    name: string;
    role?: AssignableMemberRole;
    saving?: "add" | "change" | "remove";
    disabled: boolean;
    onChoose: (role: AssignableMemberRole) => void;
    onRemove?: () => void;
  } = $props();
  let open = $state(false);
  const action = $derived(role ?? (saving ? "Adding…" : "Add as…"));
</script>

<DropdownMenu.Root
  {open}
  onOpenChange={(value) => {
    if (!value || !disabled) open = value;
  }}
>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="ghost"
        aria-label={`${action} · ${name}`}
        aria-disabled={disabled}
        aria-busy={saving !== undefined}
        class={`${SETTINGS_ACTION_CLASS} w-24 justify-between gap-1`}
      >
        {action}
        {#if saving}
          <LoaderCircle class="size-3 animate-spin motion-reduce:animate-none" />
        {:else}
          <ChevronDown class="size-3" />
        {/if}
      </Button>
    {/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content variant="choice">
    {#each AssignableMemberRole.literals as item (item)}
      <DropdownMenu.Item
        class={item === role ? "text-gold" : undefined}
        onSelect={() => {
          if (!disabled && item !== role) onChoose(item);
        }}
      >
        {role === undefined ? `Add as ${item}` : item}
        {#if item === role}
          <Check class="ml-auto" />
          <span class="sr-only">(current)</span>
        {/if}
      </DropdownMenu.Item>
    {/each}
    {#if onRemove}
      <DropdownMenu.Separator />
      <DropdownMenu.Item
        variant="destructive"
        onSelect={() => {
          if (!disabled) onRemove();
        }}
      >
        Remove from vault
      </DropdownMenu.Item>
    {/if}
  </DropdownMenu.Content>
</DropdownMenu.Root>
