<script lang="ts">
  let { motion, class: className }: { motion?: "open" | "fold"; class: string } = $props();
</script>

<svg
  aria-hidden="true"
  viewBox="0 0 100 100"
  fill="currentColor"
  class={`mx-auto block text-gold ${className}`}
  class:open={motion === "open"}
  class:fold={motion === "fold"}
>
  {#each [0, 90, 180, 270] as angle (angle)}
    <g transform={`rotate(${angle} 50 50)`}>
      <path
        d="M22 4C35 6 44 14 47 28Q41 19 32 17V24Q43 30 47 43C42.396 37.081 36.927 33.324 31.161 31.161C33.324 36.927 37.081 42.396 43 47Q30 43 24 32H17Q19 41 28 47C14 44 6 35 4 22H22Z"
      />
    </g>
  {/each}
</svg>

<style>
  @media (prefers-reduced-motion: no-preference) {
    .open path {
      transform-origin: 30px 30px;
      animation: open 620ms cubic-bezier(0.22, 1, 0.36, 1) backwards;
    }
    .open g:nth-child(even) path {
      animation-delay: 80ms;
    }
    .fold path {
      transform-origin: 45px 45px;
      animation: fold 1500ms cubic-bezier(0.37, 0, 0.63, 1) infinite;
    }
    .fold g:nth-child(2) path {
      animation-delay: -1125ms;
    }
    .fold g:nth-child(3) path {
      animation-delay: -750ms;
    }
    .fold g:nth-child(4) path {
      animation-delay: -375ms;
    }
  }

  @keyframes open {
    from {
      transform: translate(12px, 12px) scale(0.64);
      opacity: 0;
    }
    48% {
      opacity: 1;
    }
  }

  @keyframes fold {
    0%,
    55%,
    100% {
      transform: rotate(45deg) scale(1) rotate(-45deg);
    }
    24% {
      transform: rotate(45deg) scale(1.05, 0.68) rotate(-45deg);
    }
  }
</style>
