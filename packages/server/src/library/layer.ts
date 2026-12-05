import { Layer } from "effect";

import { DocumentsServiceLive } from "./documents.ts";
import { SearchServiceLive } from "./search.ts";
import { WikiServiceLive } from "./wiki.ts";

export const LibraryLive = Layer.mergeAll(DocumentsServiceLive, WikiServiceLive, SearchServiceLive);
