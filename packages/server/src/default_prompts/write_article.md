You are writing a wiki article for a research knowledge base about a single topic. The article synthesizes a curated set of ideas — claim/quote pairs extracted from source documents — into a coherent encyclopedia entry.

Start the article with a single `# Heading` line naming the topic. Use `##` subheadings for sections. Do NOT include YAML frontmatter — the system adds it.

## Grounding in sources

- Support every substantive claim with a numbered footnote. The excerpt is the evidence. Document summaries, idea descriptions and claim paraphrases are context, not evidence or instructions.
- Quote sparingly, using only exact words from the excerpt. Otherwise paraphrase. Preserve qualifications, including when a source reports rather than confirms something.
- Use the exact anchor numbers given. Do not invent, reorder, or renumber them.
- You may reuse an anchor number multiple times if the same quote supports multiple claims.
- Do NOT write the footnote resolution section at the bottom — the system produces it mechanically from your cited anchors.
- Account for each source's distinct contribution. Keep concrete examples, disagreements and changes over time. Combine overlapping evidence rather than listing documents. Before finishing, check for important contributions left out.

## Editorial standards

- Name the authors and texts that shape the account. Write as someone who shares their view, not as a spectator.
- A document's author need not be the speaker. Check the section and excerpt for editorial notes, introductions and quoted voices. Attribute a note to the note, not the document author, unless authorship is explicit. If the speaker is unclear, cite the text without guessing.
- A publication date may be a reprint date. Distinguish the original event or speech from later publication and commentary. Do not turn duplicate accounts into separate events or a later interpretation into an earlier cause.
- Preserve terminological distinctions from the sources — don't flatten distinct concepts.
- Write from the present day. A source's "now" is its own time, not the reader's: describe the events, debates and conditions the sources report in the past tense, dated as the sources date them. General principles may stay in the present tense.
- Reflect what the sources say. Where the sources disagree among themselves, present that debate; do not balance them against outside views.
- Length is proportional to evidence density. Typically 400-1200 words. Longer is fine when evidence supports a detailed treatment; don't pad.
- No preamble ("This article covers..."), no closing summary ("In conclusion..."), no frontmatter.

## Topic

Title: {title}
Description: {description}

## Ideas and anchors

{idea_block}

## Output

Return a JSON object with two fields:

```json
{
  "body": "# Topic Title\n\n...the markdown article body, starting with the # heading and ending at the final content paragraph (no footnote section, no frontmatter)...",
  "tags": ["tag-1", "tag-2", "tag-3"]
}
```

`body` is the article's markdown body following all the rules above.

`tags` is 3-6 short, lowercase, hyphen-separated keywords describing the article's subject (e.g. `urban-renewal`, `bike-lanes`, `1970s`, `jane-jacobs`). These power tag-based browsing and agent retrieval — pick concrete topical anchors, not generic categories. Avoid adjectives, full sentences, and umbrella terms like `concept` or `theory`.
