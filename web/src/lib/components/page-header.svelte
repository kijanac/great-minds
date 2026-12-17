<script lang="ts">
  import { page } from "$app/state";

  import AccountMenu from "#lib/components/account-menu.svelte";

  let { title }: { title?: string } = $props();

  const sections = [
    { href: "/", label: "workbook" },
    { href: "/library", label: "library" },
  ];
  const current = (href: string) =>
    href === "/" ? page.url.pathname === "/" : page.url.pathname.startsWith(href);
  const active = $derived(sections.findIndex((section) => current(section.href)));
</script>

<header
  class="flex h-12 shrink-0 items-center gap-4 border-b border-ink-subtle px-1.5 [view-transition-name:page-header] md:px-4"
>
  <nav aria-label="sections" class="grid grid-flow-col gap-0.5">
    {#if active >= 0}
      <span
        aria-hidden="true"
        style:grid-column={active + 1}
        class="row-start-1 rounded-sm bg-warm [view-transition-name:section-pill]"
      ></span>
    {/if}
    {#each sections as section, index (section.href)}
      {@const on = index === active}
      <a
        href={section.href}
        aria-current={on ? "page" : undefined}
        style:grid-column={index + 1}
        style:view-transition-name={`section-${section.label}`}
        class={`row-start-1 relative rounded-sm px-2.5 py-[5px] after:absolute after:inset-x-0 after:inset-y-[-8px] font-mono text-[length:var(--text-chrome)] tracking-[0.06em] transition-colors duration-[250ms] ${
          on ? "text-ink" : "text-muted-foreground hover:text-gold"
        }`}
      >
        {section.label}
      </a>
    {/each}
  </nav>
  {#if title}
    <span
      class="hidden min-w-0 truncate font-mono text-[length:var(--text-chrome)] tracking-[0.14em] text-gold-muted uppercase md:inline"
    >
      {title}
    </span>
  {/if}
  <div class="ml-auto">
    <AccountMenu />
  </div>
</header>
