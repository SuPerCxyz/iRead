import { useEffect } from "react"
import { useQueries, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { useLoginOnAuthError } from "@/features/library/hooks"

import {
  annotationKey,
  excerptKey,
  getAnnotations,
  readingEntriesKey,
  type MarkColor,
  setAnnotationNote,
  setAnnotationState,
  setSelectionAnnotation,
  setSelectionNote,
  type AnnotationField,
  type ReaderAnnotation,
  type ReaderSelection,
} from "../reading-tools"
import type { ReaderLocation } from "../types"
import { isComicReaderEngine, isEpubReaderEngine, isPdfReaderEngine, type ReaderEngine } from "./engine"

import { readTools, type OfflineBook } from "@/features/offline/pack-store"
import { editLocalAnnotation } from "@/features/offline/tool-edits"

export type AnnotationChange = {
  item: ReaderAnnotation
  color?: MarkColor
  field: AnnotationField
  value: boolean
} | {
  selection: ReaderSelection
  color?: MarkColor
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
  location: ReaderLocation | null,
  pages: number[],
  annotationId?: number | null,
  pack?: OfflineBook,
) {
  const client = useQueryClient()
  const drawing = isEpubReaderEngine(engine) || isPdfReaderEngine(engine)
  const supported = drawing || isComicReaderEngine(engine)
  const queryKey = annotationKey(bookId)
  const base = [...queryKey, fileVersion, pack?.id ?? "online"]
  const scopes = location && "spineIndex" in location.locatorPayload
    ? [{ spineIndex: location.locatorPayload.spineIndex }]
    : pages.map(page => ({ page }))
  const active = enabled && supported
  const marks = useQueries({
    queries: active ? (pack ? [null] : scopes).map(scope => ({
      queryKey: [...base, "marks", scope],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        if (pack) return (await readTools(pack)).annotations
        const rows: ReaderAnnotation[] = []
        if (scope) {
          let before: number | undefined
          do {
            const result = await getAnnotations(bookId, before, signal, scope)
            rows.push(...result.items)
            before = result.next ?? undefined
          } while (before)
        }
        return rows
      },
      networkMode: "always" as const,
      staleTime: 15000,
      retry: false,
    })) : [],
    combine: results => ({
      items: [...new Map(results.flatMap(result => result.data ?? []).map(item => [item.id, item])).values()],
      pending: results.some(result => result.isPending),
      error: results.find(result => result.error)?.error,
    }),
  })
  const link = useQuery({
    queryKey: [...base, "target", annotationId],
    enabled: active && !!annotationId && !pack,
    queryFn: ({ signal }) => getAnnotations(bookId, undefined, signal, { id: Number(annotationId) }),
    networkMode: "always",
    retry: false,
  })
  useEffect(() => {
    if (enabled && drawing) {
      engine.setReadingAnnotations(marks.items.filter(item => item.available && item.fileVersion === fileVersion))
    }
  }, [enabled, engine, fileVersion, marks.items, drawing])

  const mutation = useMutation({
    networkMode: "always",
    mutationFn: (change: AnnotationChange) => {
      if (pack) return editLocalAnnotation(pack, change)
      if ("note" in change) {
        return "item" in change ? setAnnotationNote(change.item, change.note)
          : setSelectionNote(bookId, fileVersion ?? "", change.selection, change.note)
      }
      return "item" in change ? setAnnotationState(change.item, change.field, change.value, change.color)
        : setSelectionAnnotation(bookId, fileVersion ?? "", change.selection, change.field, change.value, change.color)
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey })
      if (!pack) await Promise.all([
        client.invalidateQueries({ queryKey: excerptKey }),
        client.invalidateQueries({ queryKey: readingEntriesKey }),
      ])
    },
  })
  useLoginOnAuthError(marks.error ?? link.error ?? mutation.error)
  return {
    ...marks,
    target: pack ? marks.items.find(item => item.id === annotationId) : link.data?.items.find(item => item.id === annotationId && item.bookId === bookId),
    targetComplete: pack ? !marks.pending : link.isSuccess,
    targetError: pack ? marks.error : link.error,
    writeError: mutation.error,
    retry: () => void client.invalidateQueries({ queryKey }),
    busy: mutation.isPending,
    change: mutation.mutateAsync,
    supported,
  }
}
