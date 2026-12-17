<script lang="ts">
  import { money } from "#lib/usage.ts";
  let {
    series,
    month,
    day,
    select,
  }: {
    series: { research: number; updates: number }[];
    month: string;
    day: number;
    select: (d: number) => void;
  } = $props();
  const count = $derived(series.length);
  const amounts = $derived(series.map((s) => s.research + s.updates));
  const peak = $derived(Math.max(...amounts));
  const describe = (d: number) => `${month} ${d} · ${money(amounts[d - 1])}`;
  let hover = $state(0);
  function pointed(event: MouseEvent & { currentTarget: HTMLInputElement }) {
    const box = event.currentTarget.getBoundingClientRect();
    return Math.min(
      count,
      Math.max(1, 1 + Math.floor((count * (event.clientX - box.left)) / box.width)),
    );
  }
</script>

<div
  class="relative mt-5 mb-4 font-mono text-[11px] text-warm-faint md:mt-6 md:mb-6 md:text-[12px]"
>
  <div
    class="relative flex h-32 has-[:focus-visible]:outline has-[:focus-visible]:outline-gold md:h-36"
  >
    {#each series as bar, i}
      {@const d = i + 1}
      <div class="flex min-w-0 flex-1 flex-col items-center">
        <div
          class="bar flex w-full flex-1 flex-col items-center justify-end border-y border-ink-border"
          class:selected={day === d}
          class:dim={day > 0 && day !== d}
          class:peek={hover === d}
        >
          {#if bar.updates}<i class="update" style:height={`${(100 * bar.updates) / peak}%`}
            ></i>{/if}
          {#if bar.research}<i class="research" style:height={`${(100 * bar.research) / peak}%`}
            ></i>{/if}
        </div>
        <span class="grid h-6 place-items-center"
          >{i === 0 || d === count || (i % (count <= 20 ? 4 : 7) === 0 && count - d >= 3)
            ? d
            : ""}</span
        >
      </div>
    {/each}
    <input
      type="range"
      aria-label="Filter by day"
      min="1"
      max={count}
      value={day || 1}
      aria-valuetext={day ? describe(day) : "All days"}
      class="absolute inset-0 h-full w-full cursor-crosshair touch-pan-y appearance-none opacity-0"
      style:--step={`${100 / count}%`}
      oninput={(e) => select(e.currentTarget.valueAsNumber)}
      onpointermove={(e) => {
        if (e.pointerType === "mouse") hover = pointed(e);
      }}
      onpointerleave={() => (hover = 0)}
      onclick={(e) => {
        if (e.detail) select(pointed(e));
      }}
      onkeydown={(e) => {
        if (e.key === "Escape") select(0);
        else if (!day && (e.key.startsWith("Arrow") || e.key === "Home")) {
          e.preventDefault();
          select(1);
        }
      }}
    />
  </div>
  <div class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
    <span><i class="research"></i>Research</span><span><i class="update"></i>Vault updates</span
    ><span class="ml-auto">{hover && hover <= count ? describe(hover) : `Peak ${money(peak)}`}</span
    >
  </div>
</div>

<style>
  .research {
    background: var(--btw);
  }
  .update {
    background: var(--gold);
  }
  :global(.dark) .research {
    background: #89ad88;
  }
  :global(html:not(.dark)) .update {
    background: #a66e23;
  }
  .bar i {
    width: 60%;
    max-width: 22px;
    min-height: 1px;
  }
  .dim i {
    opacity: 0.36;
  }
  .selected,
  .peek {
    background: color-mix(in srgb, var(--gold) 10%, transparent);
  }
  .selected {
    border-bottom-color: var(--warm);
  }
  span i {
    display: inline-block;
    width: 10px;
    height: 10px;
    margin-right: 6px;
  }
  input::-webkit-slider-thumb {
    appearance: none;
    width: var(--step);
    height: 120px;
  }
  input::-moz-range-thumb {
    width: var(--step);
    height: 120px;
  }
</style>
