import { passageId } from "@great-minds/domain";

export const passageTarget = (path: string, chunkIndex: number) =>
  chunkIndex < 0 ? `${path} (document details)` : `${path}#${passageId(chunkIndex)}`;
