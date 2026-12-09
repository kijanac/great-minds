<script lang="ts">
  import type { AssignableMemberRole, MemberRole } from "@great-minds/domain";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import X from "@lucide/svelte/icons/x";

  import MemberRoleSelect from "#lib/components/member-role-select.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";

  const {
    name,
    detail,
    role,
    saving,
    disabled,
    onChangeRole,
    onRemove,
  }: {
    name: string;
    detail?: string;
    role: MemberRole;
    saving?: "change" | "remove";
    disabled?: boolean;
    onChangeRole: (role: AssignableMemberRole) => void;
    onRemove: () => void;
  } = $props();
</script>

<div class="grid grid-cols-[minmax(0,1fr)_6rem_2rem] items-center gap-2 py-2">
  <span class="min-w-0 break-words">
    <span class="block font-serif text-small text-warm">{name}</span>
    {#if detail}<span class="block font-mono text-chrome text-warm-ghost">{detail}</span>{/if}
  </span>
  {#if role === "owner"}
    <span class="flex h-8 items-center pl-3 font-mono text-chrome tracking-[0.06em] text-warm-ghost"
      >owner</span
    >
  {:else}
    {#if saving === "change"}
      <span role="status" class="pl-3 font-mono text-chrome text-warm-ghost">Saving…</span>
    {:else}
      <MemberRoleSelect {role} label={`Role for ${name}`} {disabled} onChange={onChangeRole} />
    {/if}
    <Button
      variant="ghost"
      size="icon"
      onclick={onRemove}
      aria-label={saving === "remove" ? `Removing ${name}` : `Remove ${name} from vault`}
      {disabled}
      class="text-warm-ghost hover:bg-destructive/10 hover:text-destructive"
    >
      {#if saving === "remove"}<LoaderCircle
          class="size-3.5 animate-spin motion-reduce:animate-none"
        />
      {:else}<X size={14} />{/if}
    </Button>
  {/if}
</div>
