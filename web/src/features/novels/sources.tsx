import { useState } from "react"
import { useLocation } from "react-router-dom"
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query"
import { ExternalLink, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { key, message, refreshSource, remove, shelfKey, tocOptions, urlOf } from "./api"
import { Directory } from "./directory"
import { readPending } from "./progress"
import { ImportForm } from "./import-form"
import { matchingEntry, originalLink, names, type Chapter, type Novel, type Source, type Position } from "./model"

export interface Target extends Position { automatic?: boolean }
export function Sources({ novel, open, busy, progress, updated, dirty, saving }: {
  saving?: (value: boolean) => void
  dirty?: (value: boolean) => void
  updated?: (chapter: Chapter) => void
  novel: Novel; open: (target: Target) => void; busy: boolean; progress: Position
}) {
  const client = useQueryClient()
  const { state } = useLocation()
  const start = novel.sources.find(s => s.url === state?.sourceUrl)
  const [candidate, setCandidate] = useState(start?.id ?? progress.sourceId)
  const source = novel.sources.find(s => s.id === candidate) ?? novel.sources.find(s => s.id === novel.sourceId)
  const another = !!source && source.id !== novel.sourceId
  const [adding, setAdding] = useState(false)
  const [hint, setHint] = useState("")
  const current = useQuery(tocOptions(novel.id, novel.sourceId))
  const currentTitle = current.data?.find(c => c.id === progress.chapterId)?.title
  const task = useMutation({
    mutationFn: async ({ s, action }: { s: Source; action: "refresh" | "remove" | "switch" }) => {
      setHint("")
      if (action === "switch") {
        setCandidate(s.id)
        const entries = await client.fetchQuery(tocOptions(novel.id, s.id))
        const match = !progress.chapterId ? entries[0] : matchingEntry(current.data ?? [], entries, progress.chapterId)
        if (!match) { setHint("无法准确匹配原章节，请在下方目录手动选择。"); return }
        open({ ...progress, sourceId: s.id, chapterId: match.id, automatic: true })
        return
      }
      if (action === "remove") {
        await remove(urlOf(novel.id) + "/sources/" + s.id)
        setCandidate(novel.sourceId)
        setHint("已移除备选书源。")
      } else {
        const next = await refreshSource(novel.id, s.id)
        client.setQueryData(key(novel.id), next)
        setHint("目录已刷新。")
      }
      await Promise.all([client.invalidateQueries({ queryKey: key(novel.id) }), client.invalidateQueries({ queryKey: shelfKey })])
    },
  })
  const [editing, setEditing] = useState(false)
  const locked = busy || task.isPending || editing
  return <>
    <section id="sources" className="iread-novel-sources">
      <div className="iread-novel-row">
        <h2>书源 · {novel.sources.length}</h2>
        <Button size="sm" variant="outline" disabled={locked} onClick={() => setAdding(!adding)}>
          <Plus />{adding ? "取消添加" : "添加书源"}</Button>
      </div>
      {adding && <ImportForm novelId={novel.id} done={() => { setAdding(false); setHint("已保存，可选择新书源。") }} />}
      {novel.sources.map(s => <div className="iread-novel-source" key={s.id}>
        <div className="iread-novel-row">
          <strong>{names[s.site]} · {s.id === novel.sourceId ? "当前书源" : "备选书源"}</strong>
          <a href={originalLink(s.url)} target="_blank" rel="noreferrer">打开原站<ExternalLink /></a>
        </div>
        <p>{s.title} · {s.count} 章 · {s.partial ? "目录不完整" : "已读取目录"}{s.manual && " · 手动导入"}</p>
        {s.latestTitle && <p>最新 · {s.latestTitle}</p>}
        {s.lastError && <p role="alert">{s.lastError}</p>}
        <div className="iread-novel-row">
          <Button size="sm" variant={s.id === source?.id ? "secondary" : "outline"} disabled={locked}
            onClick={() => {
              setCandidate(s.id); setHint("")
              requestAnimationFrame(() => document.getElementById("novel-toc-heading")?.scrollIntoView({ block: "start" }))
            }}>查看目录</Button>
          {!s.manual && <Button size="sm" variant="outline" disabled={locked}
            onClick={() => task.mutate({ s, action: "refresh" })}>刷新目录</Button>}
          {novel.sourceId !== s.id && <>
            <Button size="sm" disabled={locked} onClick={() => task.mutate({ s, action: "switch" })}>切换书源</Button>
            <Button variant="ghost" size="sm" disabled={locked} onClick={() => {
              if (readPending(novel.id)?.sourceId === s.id) { setHint("该书源仍有本机待同步位置，请先打开阅读器处理。"); return }
              if (confirm("移除该来源、手动录入的正文、书签和标注？此操作无法撤销。")) task.mutate({ s, action: "remove" })
            }}>移除</Button>
          </>}
        </div>
      </div>)}
      {task.isPending && <p role="status">正在处理…</p>}
      {task.isError && <p role="alert">{message(task.error)}</p>}
      {hint && <p role="status">{hint}</p>}
    </section>
    {source && <Directory savingChanged={saving} editingChanged={setEditing} dirty={dirty} updated={updated} id={novel.id} key={source.id} source={source.id} busy={busy || task.isPending || adding}
      start={start?.id === source.id ? state?.start : undefined}
      current={another ? undefined : progress.chapterId} targetTitle={another ? currentTitle ?? "尚未开始" : undefined}
      onOpen={entry => open({ sourceId: source.id, chapterId: entry.id, offset: 0, anchor: "" })} />}
  </>
}
