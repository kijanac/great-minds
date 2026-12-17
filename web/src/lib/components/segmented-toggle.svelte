<script lang="ts" generics="Value extends string">
  let {
    options,
    value,
    label,
    onChange,
  }: {
    options: readonly Value[];
    value: Value;
    label: string;
    onChange: (value: Value) => void;
  } = $props();

  let buttons: Record<string, HTMLButtonElement | null> = $state({});
  let pill = $state({ left: 0, width: 0 });
  let animate = $state(false);

  const place = () => {
    const on = buttons[value];
    if (!on) return;
    pill = { left: on.offsetLeft, width: on.offsetWidth };
  };

  $effect(() => {
    void value;
    place();
  });

  $effect(() => {
    void document.fonts.ready.then(place);
    const resize = () => {
      animate = false;
      place();
    };
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  });
</script>

<div role="radiogroup" aria-label={label} class="relative flex gap-0.5">
  <span
    aria-hidden="true"
    class={`absolute top-[9px] bottom-[9px] left-0 rounded-sm bg-warm motion-reduce:transition-none ${
      animate
        ? "transition-[transform,width] duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
        : ""
    }`}
    style:width={`${pill.width}px`}
    style:transform={`translateX(${pill.left}px)`}
  ></span>
  {#each options as option (option)}
    <button
      type="button"
      role="radio"
      aria-checked={option === value}
      bind:this={buttons[option]}
      onmousedown={(event) => event.preventDefault()}
      onclick={() => {
        animate = true;
        onChange(option);
      }}
      class={`relative z-[1] min-h-11 rounded-sm px-2.5 py-[5px] font-mono text-[length:var(--text-chrome)] tracking-[0.06em] transition-colors duration-[250ms] ${
        option === value ? "text-ink" : "text-muted-foreground hover:text-gold"
      }`}>{option}</button
    >
  {/each}
</div>
