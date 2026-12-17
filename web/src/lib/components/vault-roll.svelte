<script lang="ts">
  import { untrack } from "svelte";

  let { name, compact = false }: { name: string; compact?: boolean } = $props();

  let box: HTMLSpanElement | null = $state(null);
  let shown = $state([{ key: 0, name: "" }]);
  let next = 0;

  const ease = "cubic-bezier(0.22, 1, 0.36, 1)";

  $effect.pre(() => {
    const incoming = name;
    untrack(() => {
      const current = shown.at(-1);
      if (current === undefined || current.name === incoming) return;
      shown =
        current.name === ""
          ? [{ key: next++, name: incoming }]
          : [current, { key: next++, name: incoming }];
    });
  });

  $effect(() => {
    if (!box || shown.length < 2) return;
    const [old, nu] = box.querySelectorAll<HTMLElement>(":scope > *");
    if (!old || !nu) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      shown = shown.slice(-1);
      return;
    }
    const from = old.getBoundingClientRect().width;
    const to = nu.getBoundingClientRect().width;
    const timing = { duration: 360, easing: ease };
    box.animate([{ width: `${from}px` }, { width: `${to}px` }], timing);
    nu.animate(
      [{ transform: `translateX(${Math.max(from, to) + 6}px)` }, { transform: "translateX(0)" }],
      timing,
    );
    const leaving = old.animate(
      [{ transform: "translateX(0)" }, { transform: `translateX(${-from - 6}px)` }],
      { ...timing, fill: "forwards" },
    );
    const keep = shown.at(-1);
    leaving.finished.then(
      () => {
        if (keep && shown.at(-1)?.key === keep.key) shown = [keep];
      },
      () => {},
    );
  });
</script>

<span bind:this={box} class="inline-grid max-w-full grid-cols-1 overflow-hidden align-bottom">
  {#each shown as item, index (item.key)}
    <span
      aria-hidden={index < shown.length - 1 ? "true" : undefined}
      class="max-w-full [grid-area:1/1] justify-self-start"
      class:truncate={compact}>{item.name}</span
    >
  {/each}
</span>
