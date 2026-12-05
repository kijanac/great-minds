import type { ReferenceOverview, Uuid } from "@great-minds/domain";
import {
  createInfiniteQuery,
  createMutation,
  keepPreviousData,
  useQueryClient,
} from "@tanstack/svelte-query";

import { api, run } from "#lib/api/app.ts";
import type { PersonalDocumentResponse } from "#lib/api/doc.ts";
import { errorMessage } from "@great-minds/client";
import { nextPageOffset } from "@great-minds/client";
import { renameReference } from "#lib/api/references.ts";
import { personalDocumentKey } from "#lib/hooks/use-document.svelte.ts";

const PAGE_SIZE = 50;

export function useReferences(search: () => string = () => "") {
  const queryClient = useQueryClient();
  const references = createInfiniteQuery(() => ({
    queryKey: ["me", "refs", search()],
    queryFn: ({ pageParam }) =>
      run(
        api.refs.listReferences({
          query: {
            limit: PAGE_SIZE,
            offset: pageParam,
            ...(search() === "" ? {} : { search: search() }),
          },
        }),
      ),
    placeholderData: keepPreviousData,
    initialPageParam: 0,
    getNextPageParam: (lastPage) => nextPageOffset(lastPage),
  }));
  const create = createMutation(() => ({
    mutationFn: (url: string) => run(api.refs.createReference({ payload: { url } })),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["me", "refs"] });
    },
  }));

  return {
    create: (url: string, onCreated: (reading: ReferenceOverview) => void) =>
      create.mutate(url, { onSuccess: onCreated }),
    get createError() {
      return create.error ? errorMessage(create.error) : null;
    },
    get creating() {
      return create.isPending;
    },
    get error() {
      return references.error ? errorMessage(references.error) : null;
    },
    get items() {
      return references.data?.pages.flatMap((page) => page.items) ?? [];
    },
    get loading() {
      return references.isLoading;
    },
    get total() {
      return references.data?.pages[0]?.pagination.total ?? 0;
    },
    references,
  };
}

export function useReferenceRename() {
  const queryClient = useQueryClient();
  return createMutation(() => ({
    mutationFn: ({ id, title }: { id: Uuid; title: string | null }) => renameReference(id, title),
    onSuccess: async (reference) => {
      queryClient.setQueryData<PersonalDocumentResponse>(
        personalDocumentKey(reference.file_path),
        (response) =>
          response && {
            ...response,
            article: { kind: "reference", ...reference },
          },
      );
      await queryClient.invalidateQueries({ queryKey: ["me", "refs"] });
    },
  }));
}
