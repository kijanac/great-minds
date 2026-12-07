export const tagSpelling = (tag: string) =>
  tag
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "-")
    .replace(/^-|-$/g, "");

export const spelledTags = (tags: readonly string[]) => [
  ...new Set(tags.map(tagSpelling).filter((tag) => tag !== "")),
];
