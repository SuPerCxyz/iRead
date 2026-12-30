import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { getPrefs, key, message, refreshSource, savePrefs, shelfKey, tocKey } from "./api"
import { active, type Novel } from "./model"

export function usePreferences(novel: Novel) {
  const client = useQueryClient()
  const id = novel.id
  const source = active(novel)
  const queryKey = [...key(id), "preferences"]
  const query = useQuery({ queryKey, queryFn: ({ signal }) => getPrefs(id, signal), retry: false, refetchOnWindowFocus: false })
  const save = useMutation({ mutationFn: (prefs: NonNullable<typeof query.data>) => savePrefs(id, prefs),
    onSuccess: saved => client.setQueryData(queryKey, saved) })
  const [update, setUpdate] = useState("")
  const enabled = query.data?.value.autoUpdate === true && source && !source.manual
  const sourceId = source?.id
  useEffect(() => {
    if (!enabled || !sourceId) return
    let running = false
    let canceled = false
    const timer = window.setInterval(async () => {
      if (document.hidden || !navigator.onLine || running) return
      running = true
      try {
        await refreshSource(id, sourceId)
        if (canceled) return
        await client.invalidateQueries({ queryKey: key(id), exact: true })
        await client.invalidateQueries({ queryKey: tocKey(id, sourceId) })
        await client.invalidateQueries({ queryKey: shelfKey })
        setUpdate("目录已自动检查。")
      } catch (e) { if (!canceled) setUpdate("自动检查未完成。" + message(e)) }
      finally { running = false }
    }, 30 * 60_000)
    return () => { canceled = true; window.clearInterval(timer) }
  }, [enabled, id, sourceId, client])
  return { query, save, update }
}
