import { uploadKind } from "@great-minds/domain";
import { Effect } from "effect";

const compactMarkdown = (markdown: string) =>
  markdown
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const nullableString = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? null : trimmed;
};

export type ExtractedArticle = {
  readonly title: string | null;
  readonly markdown: string;
  readonly author: string | null;
  readonly published: string | null;
};

export const htmlToMarkdown = async (html: string, url: string): Promise<ExtractedArticle> => {
  const [{ parse, serialize }, { parseHTML }, { Defuddle }] = await Promise.all([
    import("parse5"),
    import("linkedom"),
    import("defuddle/node"),
  ]);
  const { document } = parseHTML(serialize(parse(html, { scriptingEnabled: false })));
  const article = await Defuddle(document, url, { markdown: true });
  const title = nullableString(article.title);
  return {
    title,
    markdown: compactMarkdown(article.content),
    author: nullableString(article.author),
    published: nullableString(article.published),
  };
};

export const markdownWithTitle = (title: string | null, markdown: string) =>
  title !== null && !markdown.startsWith("# ")
    ? compactMarkdown(`# ${title}\n\n${markdown}`)
    : markdown;

export const pdfToMarkdown = async (bytes: Uint8Array): Promise<ExtractedArticle> => {
  const { OfficeParser } = await import("officeparser");
  const parsed = await OfficeParser.parseOffice(Buffer.from(bytes), {
    newlineDelimiter: "\n",
    allowRemoteAssets: false,
  });
  return {
    title: nullableString(parsed.metadata.title),
    markdown: compactMarkdown((await parsed.to("text")).value),
    author: nullableString(parsed.metadata.author),
    published: parsed.metadata.created?.toISOString().slice(0, 10) ?? null,
  };
};

const utf8 = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

const converters = {
  text: async (bytes: Uint8Array) => utf8(bytes),
  html: async (bytes: Uint8Array) => {
    const converted = await htmlToMarkdown(utf8(bytes), "https://uploaded.local/");
    return markdownWithTitle(converted.title, converted.markdown);
  },
  office: async (bytes: Uint8Array) => {
    const { OfficeParser } = await import("officeparser");
    const parsed = await OfficeParser.parseOffice(Buffer.from(bytes), {
      newlineDelimiter: "\n",
      ignoreNotes: false,
      allowRemoteAssets: false,
    });
    return (await parsed.to("text")).value;
  },
};

export const stagedFileToMarkdown = (rawBytes: Uint8Array, filename: string, mimetype: string) => {
  const kind = uploadKind(filename, mimetype);
  return kind === null
    ? Effect.die(new Error(`Unsupported staged upload: ${filename}`))
    : Effect.tryPromise({ try: () => converters[kind](rawBytes), catch: (error) => error });
};
