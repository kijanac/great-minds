<script lang="ts">
  import type { AssignableMemberRole, Uuid } from "@great-minds/domain";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import Plus from "@lucide/svelte/icons/plus";
  import { tick } from "svelte";

  import MemberRoleMenu from "#lib/components/member-role-menu.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.ts";
  import {
    MENU_ITEM_CLASS,
    POPOVER_SURFACE_CLASS,
    SETTINGS_ACTION_CLASS,
  } from "#lib/control-styles.ts";

  const {
    choices,
    label,
    disabled,
    adding,
    loading,
    onOpen,
    onRetry,
    onAdd,
  }: {
    choices: readonly { id: Uuid; label: string; detail?: string }[];
    label: "Add person" | "Add to vault";
    disabled: boolean;
    adding: boolean;
    loading?: boolean;
    onOpen?: () => void;
    onRetry?: () => void;
    onAdd: (id: Uuid, role: AssignableMemberRole, reset: () => void) => void;
  } = $props();
  let selected = $state<Uuid | null>(null);
  let trigger = $state<HTMLElement | null>(null);
  const target = $derived(choices.find((choice) => choice.id === selected));
  const itemClass = `${MENU_ITEM_CLASS} min-h-11 px-3 tracking-[0.04em]`;

  async function reset() {
    selected = null;
    await tick();
    if (document.activeElement === document.body) trigger?.focus({ preventScroll: true });
  }
</script>

<div class="flex items-center gap-2">
  <DropdownMenu.Root
    onOpenChange={(open) => {
      if (open) onOpen?.();
    }}
  >
    <DropdownMenu.Trigger bind:ref={trigger} {disabled}>
      {#snippet child({ props })}
        <Button
          {...props}
          variant="ghost"
          class={`${SETTINGS_ACTION_CLASS} -ml-2 min-h-11 font-normal ${target ? "min-w-0 flex-1 justify-between text-left" : ""}`}
        >
          {#if target}
            <span class="min-w-0">
              <span class="block truncate font-serif text-small tracking-normal text-warm"
                >{target.label}</span
              >
              {#if target.detail}<span class="block truncate text-warm-ghost">{target.detail}</span
                >{/if}
            </span>
            <ChevronDown class="size-3" />
          {:else}
            <Plus class="size-3" /> {label}
          {/if}
        </Button>
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content
      class={`${POPOVER_SURFACE_CLASS} w-68 max-w-[calc(100vw-2rem)] motion-reduce:animate-none`}
    >
      {#if loading}
        <p role="status" class="p-3 font-mono text-chrome text-warm-ghost">Loading…</p>
      {:else if onRetry}
        <DropdownMenu.Item
          class={itemClass}
          onSelect={(event) => {
            event.preventDefault();
            onRetry?.();
          }}
        >
          Retry loading people
        </DropdownMenu.Item>
      {:else if choices.length === 0}
        <p class="p-3 font-mono text-chrome text-warm-ghost">No one else to add.</p>
      {:else}
        {#if target}
          <DropdownMenu.Item class={itemClass} onSelect={() => (selected = null)}>
            Clear selection
          </DropdownMenu.Item>
        {/if}
        {#each choices as choice (choice.id)}
          <DropdownMenu.Item
            class={itemClass}
            textValue={choice.label}
            onSelect={() => (selected = choice.id)}
          >
            <span class="min-w-0 wrap-anywhere">
              <span class="block font-serif text-small tracking-normal text-warm"
                >{choice.label}</span
              >
              {#if choice.detail}<span class="block text-warm-ghost">{choice.detail}</span>{/if}
            </span>
          </DropdownMenu.Item>
        {/each}
      {/if}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
  {#if target}
    <MemberRoleMenu
      name={target.label}
      {disabled}
      saving={adding ? "add" : undefined}
      onChoose={(role) => onAdd(target.id, role, () => void reset())}
    />
  {/if}
</div>
