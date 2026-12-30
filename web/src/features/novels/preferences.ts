import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { needsVerification, getPrefs, key, message, refreshSource, savePrefs, shelfKey, tocKey } from "./api"
import { active, type Novel } from "./model"

export function usePreferences(novel: Novel) {
  const client = useQueryClient()
  const id = novel.id
  const source = active(novel)
  const queryKey = [...key(id), "preferences"]
  const query = useQuery({ queryKey, queryFn: ({ signal }) => getPrefs(id, signal), retry: false, refetchOnWindowFocus: false })
  const save = useMutation({ mutationFn: (prefs: NonNullable<typeof query.data>) => savePrefs(id, prefs),
    onSuccess: saved => client.setQueryData(queryKey, saved) })
  const [update, setUpdate] = useState<{ key: string; text: string } | null>(null)
  const requested = query.data?.value.autoUpdate === true && source && !source.manual
  const challenged = needsVerification(source?.lastError)
  const enabled = requested && !challenged
  const sourceId = source?.id
  const identity = sourceId + "/" + source?.checkedAt
  useEffect(() => {
    if (!enabled || !sourceId) return
    let running = false
    let canceled = false
    const timer = window.setInterval(async () => {
      if (document.hidden || !navigator.onLine || running) return
      running = true
      try {
        const updated = await refreshSource(id, sourceId)
        if (canceled) return
        await client.invalidateQueries({ queryKey: key(id), exact: true })
        await client.invalidateQueries({ queryKey: tocKey(id, sourceId) })
        await client.invalidateQueries({ queryKey: shelfKey })
        setUpdate({ key: sourceId + "/" + active(updated)?.checkedAt, text: "目录已自动检查。" })
      } catch (e) {
        const paused = needsVerification(e)
        if (paused) window.clearInterval(timer)
        if (!canceled) {
          setUpdate({ key: identity, text: (paused ? "自动检查已暂停，请手动刷新目录。" : "自动检查未完成。") + message(e) })
          void client.invalidateQueries({ queryKey: key(id), exact: true })
        }
      }
      finally { running = false }
    }, 30 * 60_000)
    return () => { canceled = true; window.clearInterval(timer) }
  }, [enabled, id, sourceId, identity, client])
  const status = requested && challenged ? "自动检查已暂停。请在原站确认访问权限后手动刷新目录。"
    : enabled && update?.key === identity ? update.text : null
  return { query, save, update: status }
}
