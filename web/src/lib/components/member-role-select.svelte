<script lang="ts">
  import { AssignableMemberRole } from "@great-minds/domain";
  import { Schema } from "effect";

  import * as Select from "#lib/components/ui/select/index.ts";
  import { SELECT_CONTENT_CLASS, SELECT_ITEM_CLASS } from "#lib/control-styles.ts";

  const {
    role,
    label,
    disabled = false,
    onChange,
  }: {
    role: AssignableMemberRole;
    label: string;
    disabled?: boolean;
    onChange: (role: AssignableMemberRole) => void;
  } = $props();
  const isRole = Schema.is(AssignableMemberRole);
</script>

<Select.Root
  type="single"
  value={role}
  {disabled}
  onValueChange={(value) => {
    if (isRole(value) && value !== role) onChange(value);
  }}
>
  <Select.Trigger
    size="sm"
    aria-label={label}
    class="h-8 w-24 font-mono text-chrome tracking-[0.06em] text-warm-ghost"
  >
    {role}
  </Select.Trigger>
  <Select.Content class={SELECT_CONTENT_CLASS}>
    {#each AssignableMemberRole.literals as item (item)}
      <Select.Item value={item} label={item} class={SELECT_ITEM_CLASS}>{item}</Select.Item>
    {/each}
  </Select.Content>
</Select.Root>
