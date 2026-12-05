import { Effect, Layer } from "effect";

import { ReplyAdmissionLive } from "./history/admission.ts";
import { ReplySettlementLive } from "./history/settlement.ts";
import { HistoryStore, HistoryStoreLive, type HistoryStoreShape } from "./history/store.ts";
import { type PdfRenderer, PdfRendererLive } from "./publication/pdf.ts";
import { SessionExportsServiceLive } from "./publication/service.ts";
import { QueryServiceLive } from "./query.ts";
import { RepliesServiceLive, ReplyReconcilerLoopLive, ReplyWorkflowLive } from "./replies.ts";
import { SessionsServiceLive } from "./sessions.ts";
import { SharesServiceLive } from "./shares.ts";

export type ConversationsOverrides = {
  readonly decorateHistory?: (histories: HistoryStoreShape) => HistoryStoreShape;
  readonly pdfRenderer?: Layer.Layer<PdfRenderer>;
};

export const makeConversationsLive = (overrides: ConversationsOverrides = {}) => {
  const decorate = overrides.decorateHistory;
  const HistoriesLive =
    decorate === undefined
      ? HistoryStoreLive
      : Layer.effect(HistoryStore, Effect.map(HistoryStore, decorate)).pipe(
          Layer.provide(HistoryStoreLive),
        );
  return ReplyWorkflowLive.pipe(
    Layer.provideMerge(
      Layer.mergeAll(RepliesServiceLive, SharesServiceLive, SessionExportsServiceLive),
    ),
    Layer.provideMerge(SessionsServiceLive),
    Layer.provideMerge(
      Layer.mergeAll(
        ReplyAdmissionLive,
        ReplySettlementLive,
        QueryServiceLive,
        overrides.pdfRenderer ?? PdfRendererLive,
      ),
    ),
    Layer.provideMerge(HistoriesLive),
  );
};

export const ConversationsLoopsLive = ReplyReconcilerLoopLive;
