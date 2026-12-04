export function withoutHtmlBlocks(this: {
  data(): { micromarkExtensions?: unknown[] | undefined };
}) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push({ disable: { null: ["htmlFlow"] } });
}
