<script lang="ts">
  import type { AssignableMemberRole, MemberRole } from "@great-minds/domain";

  import MemberRoleMenu from "#lib/components/member-role-menu.svelte";

  const {
    name,
    detail,
    role,
    saving,
    disabled,
    onChooseRole,
    onRemove,
  }: {
    name: string;
    detail?: string;
    role?: MemberRole;
    saving?: "add" | "change" | "remove";
    disabled: boolean;
    onChooseRole: (role: AssignableMemberRole) => void;
    onRemove?: () => void;
  } = $props();
</script>

<li class="flex min-h-11 items-center gap-2 py-1">
  <span class="min-w-0 flex-1 wrap-anywhere">
    <span class="block font-serif text-small text-warm">{name}</span>
    {#if detail}<span class="block font-mono text-chrome text-warm-ghost">{detail}</span>{/if}
  </span>
  {#if role === "owner"}
    <span class="w-24 shrink-0 px-2 font-mono text-chrome tracking-[0.06em] text-warm-ghost"
      >owner</span
    >
  {:else}
    <MemberRoleMenu {name} {role} {saving} {disabled} onChoose={onChooseRole} {onRemove} />
  {/if}
</li>
