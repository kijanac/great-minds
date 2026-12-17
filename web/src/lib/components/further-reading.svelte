<script lang="ts">
  import type { LinkItem } from "#lib/api/doc.ts";

  import type { ArticleLink } from "#lib/hooks/use-document.svelte.ts";
  let { articles, articleLink }: { articles: readonly LinkItem[]; articleLink: ArticleLink } =
    $props();
  const [lead, ...others] = $derived(articles);
</script>

{#snippet arrow()}
  <svg aria-hidden="true" width="20" height="14" class="text-gold">
    <path d="M0 7h18m-6-6 6 6-6 6" fill="none" stroke="currentColor" stroke-width="1.25" />
  </svg>
{/snippet}

{#snippet invitation(item: LinkItem, featured = false)}
  <a
    {...articleLink(item)}
    aria-label={`Read article: ${item.title}`}
    class={featured
      ? "featured mx-auto mt-5.5 block max-w-xl text-center outline-offset-4"
      : "block min-h-0 overflow-hidden pr-7 pl-(--gutter) -outline-offset-2"}
  >
    {#if featured}
      <span
        class="mx-auto block max-w-[550px] text-[23px] leading-[1.28] tracking-[-0.04em] text-balance @min-[541px]:text-[25px]"
        >{item.title}</span
      >
    {/if}
    {#if item.precis.trim()}
      <span class="description block text-sm leading-[1.65]">{item.precis}</span>
    {/if}
    <span class="inline-flex items-center gap-2.5 text-[15px] leading-normal text-gold italic">
      <span class="label">Read article</span>
      {@render arrow()}
    </span>
  </a>
{/snippet}

{#if lead}
  <footer class="@container mt-10 text-warm [overflow-wrap:anywhere] [&_a]:outline-gold">
    <h2
      class="flex items-center gap-3 text-xl tracking-tight text-gold italic @min-[541px]:gap-4.5"
    >
      Further reading
    </h2>
    {@render invitation(lead, true)}
    {#if others.length}
      <ol
        class="mt-6 border-t border-ink-border pt-2.5 [--gutter:2.125rem] @min-[541px]:mt-7 @min-[541px]:[--gutter:2.75rem]"
      >
        {#each others as item (item.file_path)}
          <li>
            {#if item.precis.trim()}
              <details>
                <summary
                  class="row cursor-pointer list-none outline-gold [&::-webkit-details-marker]:hidden"
                >
                  <span>{item.title}</span>
                  <span
                    class="sign mt-1.5 mr-1 grid size-3 place-items-center place-self-start justify-self-end"
                    aria-hidden="true"
                  ></span>
                </summary>
                {@render invitation(item)}
              </details>
            {:else}
              <a class="row" {...articleLink(item)}>
                <span class="label">{item.title}</span>
                {@render arrow()}
              </a>
            {/if}
          </li>
        {/each}
      </ol>
    {/if}
  </footer>
{/if}

<style>
  h2::before,
  h2::after {
    content: "";
    flex: 1;
    border-top: 1px solid var(--ink-border);
  }
  .description {
    color: var(--copy, var(--warm-dim));
  }
  .featured .description {
    margin: 0.625rem 0 0.875rem;
    text-wrap: balance;
    line-height: 1.68;
    @container (min-width: 541px) {
      font-size: 15px;
    }
  }
  .row {
    display: grid;
    grid-template-columns: var(--gutter) minmax(0, 1fr) 1.75rem;
    align-items: baseline;
    padding-block: 0.75rem;
    font-size: 17px;
    letter-spacing: -0.032em;
    line-height: 1.4;
    text-wrap: balance;
  }
  .row::before {
    content: counter(list-item, lower-roman) ".";
    font: italic 1rem/1.3 var(--font-serif);
    text-align: right;
    padding-right: 1rem;
    @container (max-width: 540px) {
      padding-right: 0.65rem;
      font-size: 15px;
    }
    color: var(--gold);
  }
  .sign {
    transform: scale(var(--emphasis, 1));
  }
  .sign::before,
  .sign::after {
    content: "";
    grid-area: 1 / 1;
    width: 10px;
    height: 1px;
    background: var(--gold);
  }
  details:not([open]) .sign::after {
    transform: rotate(90deg);
  }
  details[open] summary {
    color: var(--gold);
  }
  details .description {
    max-width: 59ch;
  }
  details .description + span {
    min-height: 44px;
    margin-bottom: 0.5rem;
  }
  .label {
    text-decoration: underline 1px var(--line, transparent);
    text-underline-offset: 0.24em;
  }
  svg {
    transform: translateX(var(--shift, 0));
  }
  :is(a, summary):is(:active, :focus-visible) {
    color: var(--gold);
    --line: var(--gold);
    --shift: 3px;
    --copy: var(--warm);
    --emphasis: 1.2;
  }
  @media (hover: hover) and (pointer: fine) {
    :is(a, summary):hover {
      color: var(--gold);
      --line: var(--gold);
      --shift: 3px;
      --copy: var(--warm);
      --emphasis: 1.2;
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    :is(a, summary, .description, .label, svg, .sign),
    .sign::after {
      transition:
        color 180ms,
        text-decoration-color 180ms,
        transform 180ms;
      transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1);
    }
    @supports selector(details::details-content) and (transition-behavior: allow-discrete) {
      details::details-content {
        display: grid;
        grid-template-rows: 0fr;
        opacity: 0;
        transition:
          grid-template-rows 240ms ease-out,
          opacity 180ms ease-out,
          content-visibility 240ms allow-discrete;
      }
      details[open]::details-content {
        grid-template-rows: 1fr;
        opacity: 1;
      }
    }
  }
</style>
