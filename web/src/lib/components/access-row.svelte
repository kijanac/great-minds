<script lang="ts">
  import ChevronDown from "@lucide/svelte/icons/chevron-down";

  let {
    name,
    summary,
    details,
    removeText,
    onRemove,
  }: {
    name: string;
    summary: string;
    details: readonly { label: string; value: string }[];
    removeText: string;
    onRemove: () => void;
  } = $props();

  const id = $props.id();
  let open = $state(false);
</script>

<li>
  <button
    type="button"
    aria-expanded={open}
    aria-controls={id}
    onclick={() => (open = !open)}
    class="group flex w-full cursor-pointer items-center gap-2.5 py-2.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-gold-dim"
  >
    <span class="min-w-0 flex-1">
      <span
        class="block truncate font-serif text-[length:var(--text-small)] text-warm transition-colors group-hover:text-gold"
      >
        {name}
      </span>
      <span
        class="mt-0.5 block truncate font-mono text-[length:var(--text-chrome)] tracking-[0.04em] text-warm-ghost"
      >
        {summary}
      </span>
    </span>
    <ChevronDown
      size={14}
      class={`shrink-0 text-warm-ghost transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:text-gold motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
    />
  </button>
  <div
    {id}
    inert={!open}
    class={`grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
  >
    <div class="overflow-hidden">
      <dl class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 pt-1 pb-4">
        {#each details as detail (detail.label)}
          <dt class="font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost">
            {detail.label}
          </dt>
          <dd class="font-serif text-small wrap-anywhere text-warm-dim">{detail.value}</dd>
        {/each}
      </dl>
      <button
        type="button"
        onclick={onRemove}
        class="mb-4 cursor-pointer rounded-sm font-mono text-[length:var(--text-chrome)] tracking-[0.08em] text-red-400/80 outline-none transition-colors hover:text-red-400 focus-visible:ring-1 focus-visible:ring-red-400/50"
      >
        {removeText}
      </button>
    </div>
  </div>
</li>
