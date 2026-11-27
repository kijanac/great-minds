<script lang="ts">
  import { page } from "$app/state";

  const tabs = [
    { href: "/workbook", label: "conversations" },
    { href: "/workbook/readings", label: "readings" },
  ];
</script>

<nav
  aria-label="workbook"
  class="mb-7 flex gap-5 font-mono text-[length:var(--text-chrome)] tracking-[0.1em]"
>
  {#each tabs as tab (tab.href)}
    {@const current = page.url.pathname === tab.href}
    <a
      href={tab.href}
      aria-current={current ? "page" : undefined}
      class={current
        ? "border-b border-gold pb-1 text-gold"
        : "border-b border-transparent pb-1 text-warm-faint transition-colors hover:text-warm"}
      >{tab.label}</a
    >
  {/each}
</nav>
