import { useMemo } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { useLoginOnAuthError } from "@/features/library/hooks"
import { readTools, type OfflineBook } from "@/features/offline/pack-store"
import { editLocalChapter } from "@/features/offline/tool-edits"

import { chapterFavoritesKey, chapterNodeKey, getChapterFavorites, saveChapterRecord, type ChapterFavoriteTarget, type ChapterRecord } from "../reading-entries"
import { readingEntriesKey } from "../reading-tools"

export function useChapterFavorites(bookId: string, fileVersion: string | null, enabled: boolean,
  verify: (target: ChapterFavoriteTarget, version: string) => Promise<void>, pack?: OfflineBook) {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: [...chapterFavoritesKey(bookId), fileVersion, pack?.id ?? "server"],
    queryFn: async ({ signal }) => pack
      ? { fileVersion: pack.book.fileVersion, items: (await readTools(pack)).chapters ?? [] }
      : getChapterFavorites(bookId, signal),
    enabled,
    networkMode: "always",
    retry: false,
  })
  const entries = useMemo(() => new Map(query.data?.items.map(entry => [chapterNodeKey(entry.target), entry])), [query.data])
  const mutation = useMutation({
    mutationFn: async ({ record, original, version }: { record: ChapterRecord; original?: ChapterRecord; version: string }) => {
      if (record.saved || record.note) await verify(record.target, version)
      if (pack) await editLocalChapter(pack, record, original)
      else await saveChapterRecord(bookId, version, record, original)
    },
    networkMode: "always",
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: chapterFavoritesKey(bookId) })
      if (!pack) await client.invalidateQueries({ queryKey: readingEntriesKey })
    },
  })
  useLoginOnAuthError(query.error ?? mutation.error)
  return { entries, ready: query.isSuccess && query.data.fileVersion === fileVersion, query, mutation }
}
