import { useMemo } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { useLoginOnAuthError } from "@/features/library/hooks"

import { chapterFavoritesKey, chapterNodeKey, getChapterFavorites, setChapterFavorite, type ChapterFavoriteTarget } from "../reading-entries"
import { readingEntriesKey } from "../reading-tools"

export function useChapterFavorites(bookId: string, fileVersion: string | null, enabled: boolean,
  verify: (target: ChapterFavoriteTarget, version: string) => Promise<void>) {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: [...chapterFavoritesKey(bookId), fileVersion],
    queryFn: ({ signal }) => getChapterFavorites(bookId, signal),
    enabled,
    networkMode: "always",
    retry: false,
  })
  const keys = useMemo(() => new Set(query.data?.items.map(chapterNodeKey)), [query.data])
  const mutation = useMutation({
    mutationFn: async ({ target, saved, version }: { target: ChapterFavoriteTarget; saved: boolean; version: string }) => {
      if (saved) await verify(target, version)
      return setChapterFavorite(bookId, version, target, saved)
    },
    networkMode: "always",
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: chapterFavoritesKey(bookId) }),
        client.invalidateQueries({ queryKey: readingEntriesKey }),
      ])
    },
  })
  useLoginOnAuthError(query.error ?? mutation.error)
  return { keys, ready: query.isSuccess && query.data.fileVersion === fileVersion, query, mutation }
}
