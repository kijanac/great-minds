<script lang="ts">
  import type { AssignableMemberRole, Uuid } from "@great-minds/domain";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";

  import MemberRoleSelect from "#lib/components/member-role-select.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";

  const {
    choices,
    label,
    disabled,
    adding,
    onAdd,
  }: {
    choices: readonly { id: Uuid; label: string }[];
    label: "Person" | "Vault";
    disabled: boolean;
    adding: boolean;
    onAdd: (id: Uuid, role: AssignableMemberRole) => void;
  } = $props();
  let selected = $state("");
  let role = $state<AssignableMemberRole>("viewer");
  const target = $derived(choices.find((choice) => choice.id === selected));
</script>

<form
  class="flex flex-wrap items-center gap-2"
  onsubmit={(event) => {
    event.preventDefault();
    if (!disabled && target !== undefined) onAdd(target.id, role);
  }}
>
  <select
    aria-label={label}
    bind:value={selected}
    {disabled}
    class="h-9 min-w-32 flex-1 truncate rounded-sm border border-ink-border bg-ink px-2 font-mono text-chrome text-warm focus-visible:ring-1 focus-visible:ring-gold-dim"
  >
    <option value="" disabled>Choose {label === "Person" ? "a person" : "a vault"}…</option>
    {#each choices as choice (choice.id)}
      <option value={choice.id}>{choice.label}</option>
    {/each}
  </select>
  <MemberRoleSelect
    {role}
    label="Role for new membership"
    {disabled}
    onChange={(value) => (role = value)}
  />
  <Button
    type="submit"
    size="sm"
    disabled={disabled || target === undefined}
    class="font-mono text-chrome"
  >
    {#if adding}<LoaderCircle class="size-3 animate-spin motion-reduce:animate-none" />{/if}
    {adding ? "Adding…" : "Add"}
  </Button>
</form>
