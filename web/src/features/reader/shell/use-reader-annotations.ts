import { useEffect, useMemo } from "react"
import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query"

import { useLoginOnAuthError } from "@/features/library/hooks"

import {
  annotationKey,
  excerptKey,
  getAnnotations,
  readingEntriesKey,
  sameSelection,
  setAnnotationNote,
  setAnnotationState,
  setSelectionAnnotation,
  setSelectionNote,
  type AnnotationField,
  type ReaderAnnotation,
  type ReaderAnnotationPage,
  type ReaderSelection,
} from "../reading-tools"
import { isEpubReaderEngine, isPdfReaderEngine, type ReaderEngine } from "./engine"

import { readTools, type OfflineBook } from "@/features/offline/pack-store"
import { editLocalAnnotation } from "@/features/offline/tool-edits"

export type AnnotationChange = {
  item: ReaderAnnotation
  field: AnnotationField
  value: boolean
} | {
  selection: ReaderSelection
  field: AnnotationField
  value: boolean
} | {
  item: ReaderAnnotation
  note: string
} | {
  selection: ReaderSelection
  note: string
}

export function useReaderAnnotations(
  bookId: string,
  fileVersion: string | null,
  engine: ReaderEngine | null,
  enabled: boolean,
  pack?: OfflineBook,
) {
  const client = useQueryClient()
  const supported = isEpubReaderEngine(engine) || isPdfReaderEngine(engine)
  const queryKey = pack ? [...annotationKey(bookId), pack.id] : annotationKey(bookId)
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) => pack ? readTools(pack).then(state => ({ items: state.annotations, next: null, books: [] })) : getAnnotations(bookId, pageParam ?? undefined, signal),
    initialPageParam: null as number | null,
    getNextPageParam: page => page.next,
    enabled: enabled && supported,
    networkMode: "always",
    retry: false,
  })
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = query
  useEffect(() => {
    if (enabled && supported && hasNextPage && !isFetching && !isFetchNextPageError) void fetchNextPage()
  }, [enabled, fetchNextPage, hasNextPage, isFetchNextPageError, isFetching, supported])

  const items = useMemo(() => query.data?.pages.flatMap(page => page.items) ?? [], [query.data])
  useEffect(() => {
    if (enabled && supported) {
      engine.setReadingAnnotations(items.filter(item => item.available && item.fileVersion === fileVersion))
    }
  }, [enabled, engine, fileVersion, items, supported])

  const mutation = useMutation({
    networkMode: "always",
    mutationFn: (change: AnnotationChange) => {
      if (pack) return editLocalAnnotation(pack, change)
      if ("note" in change) {
        return "item" in change ? setAnnotationNote(change.item, change.note)
          : setSelectionNote(bookId, fileVersion ?? "", change.selection, change.note)
      }
      return "item" in change ? setAnnotationState(change.item, change.field, change.value)
        : setSelectionAnnotation(bookId, fileVersion ?? "", change.selection, change.field, change.value)
    },
    onSuccess: async (saved, change) => {
      await client.cancelQueries({ queryKey, exact: true })
      client.setQueryData<InfiniteData<ReaderAnnotationPage, number | null>>(queryKey, cached => {
        if (!cached) return saved ? { pages: [{ items: [saved], next: null, books: [] }], pageParams: [null] } : undefined
        const id = saved?.id ?? ("item" in change ? change.item.id :
          cached.pages.flatMap(page => page.items).find(item => sameSelection(change.selection, item))?.id)
        let found = false
        const pages = cached.pages.map(page => ({ ...page, items: page.items.flatMap(item => {
          if (item.id !== id) return [item]
          found = true
          return saved ? [saved] : []
        }) }))
        if (saved && !found && pages[0]) pages[0].items.unshift(saved)
        return { ...cached, pages }
      })
      if (pack) return
      await Promise.all([
        client.invalidateQueries({ queryKey }),
        client.invalidateQueries({ queryKey: excerptKey }),
        client.invalidateQueries({ queryKey: readingEntriesKey }),
      ])
    },
  })
  useLoginOnAuthError(query.error ?? mutation.error)

  return {
    items,
    pending: query.isPending,
    complete: query.isSuccess && !hasNextPage,
    error: query.error,
    writeError: mutation.error,
    retry: () => {
      if (isFetchNextPageError) void fetchNextPage()
      else void query.refetch()
    },
    busy: mutation.isPending,
    change: mutation.mutateAsync,
    supported,
  }
}
