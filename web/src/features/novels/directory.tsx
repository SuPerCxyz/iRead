import { useMemo, useState } from "react"
import { ArrowDownUp, LocateFixed, ExternalLink } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ChapterPaste } from "./chapter-paste"
import { message, tocOptions } from "./api"
import { normalized, originalLink, type Chapter, type Entry } from "./model"

const size = 60
export function Directory({ id, source, current, start, onOpen, updated, targetTitle, dirty, savingChanged, editingChanged, busy }: {
  savingChanged?: (saving: boolean) => void
  dirty?: (value: boolean) => void; editingChanged: (editing: boolean) => void
  id: string; source: string; current?: string; start?: string; targetTitle?: string
  onOpen: (entry: Entry) => void; updated?: (chapter: Chapter) => void; busy?: boolean
}) {
  const query = useQuery(tocOptions(id, source))
  const [term, setTerm] = useState("")
  const [reverse, setReverse] = useState(false)
  const [page, setPage] = useState<number | null>(null)
  const [saved, setSaved] = useState(false)
  const [editing, setEditing] = useState<Entry | null>(null)
  const [saving, setSaving] = useState(false)
  const [modified, setModified] = useState(false)
  const updateDraft = (value: boolean) => { setModified(value); dirty?.(value) }
  const edit = (entry: Entry | null) => {
    if (modified && !confirm("放弃未保存的正文？")) return
    updateDraft(false)
    setSaved(false)
    setEditing(entry)
    editingChanged(!!entry)
  }
  const list = useMemo(() => {
    const filter = normalized(term)
    const matches = (query.data ?? []).filter(item => !filter || String(item.index + 1) === filter || normalized(item.title).includes(filter))
    return reverse ? matches.reverse() : matches
  }, [query.data, term, reverse])
  const initial = list.findIndex(item => start ? item.url === start : item.id === current)
  const last = Math.max(0, Math.ceil(list.length / size) - 1)
  const selected = Math.max(0, Math.min(last, page ?? Math.floor(initial / size)))
  const openPage = (n: number) => {
    setPage(n)
    document.getElementById("novel-toc-heading")?.scrollIntoView({ block: "start" })
  }
  return <section className="iread-novel-directory" aria-labelledby="novel-toc-heading">
    <h2 id="novel-toc-heading">章节目录 · {list.length}</h2>
    {targetTitle && <p role="status">请选择对应章节，原章为「{targetTitle}」。确认打开后将从该章开头继续。</p>}
    <div className="iread-novel-row">
      <Input disabled={!!editing} type="search" aria-label="搜索章节" placeholder="输入章名或序号" value={term}
        onChange={e => { setTerm(e.target.value); setPage(0) }} />
      <Button variant="outline" size="sm" disabled={!!editing} onClick={() => { setReverse(!reverse); setPage(0) }}>
        <ArrowDownUp />{reverse ? "正序" : "倒序"}
      </Button>
      {(current || start) && <Button variant="outline" size="sm" disabled={!!editing} onClick={() => {
        setTerm(""); setPage(null)
        requestAnimationFrame(() => {
          const target = document.querySelector<HTMLButtonElement>(".iread-novel-directory [aria-current]")
          target?.scrollIntoView({ block: "center" })
          target?.focus({ preventScroll: true })
        })
      }}><LocateFixed />定位章节</Button>}
    </div>
    {query.isLoading && <p role="status">正在加载目录…</p>}
    {query.isError && <p role="alert">{message(query.error)} <Button size="sm" onClick={() => void query.refetch()}>重试</Button></p>}
    {query.data && !list.length && <p>{term ? "没有匹配的章节。" : "尚无目录，请刷新或手动导入。"}</p>}
    {!!last && <div className="iread-novel-row">
      <Button size="sm" variant="outline" disabled={!!editing || !selected} onClick={() => openPage(selected - 1)}>上一页</Button>
      <label>第 <select disabled={!!editing} value={selected} aria-label="目录页" onChange={e => openPage(Number(e.target.value))}>
        {Array.from({length: last + 1}, (_, i) => <option key={i} value={i}>{i + 1}</option>)}
      </select> / {last + 1} 页</label>
      <Button size="sm" variant="outline" disabled={!!editing || selected === last} onClick={() => openPage(selected + 1)}>下一页</Button>
    </div>}
    <ul>
      {list.slice(selected * size, (selected + 1) * size).map(entry => <li key={entry.id}>
        <div className="iread-novel-row">
          <button disabled={busy || !!editing} aria-current={(start ? entry.url === start : entry.id === current) ? "location" : undefined}
            onClick={() => onOpen(entry)}>{entry.title}</button>
          <span>{entry.cached ? "已保存" : entry.locked ? "受限" : "未加载"}</span>
          <Button variant="ghost" size="icon" asChild><a href={originalLink(entry.url)} target="_blank"
            aria-label={"打开原站 " + entry.title} title="打开本章原站" rel="noreferrer"><ExternalLink /></a></Button>
          <Button variant="ghost" size="sm" disabled={busy || saving || (!!editing && editing.id !== entry.id)}
            aria-label={(editing?.id === entry.id ? "取消补录 " : "补录 ") + entry.title}
            onClick={() => edit(entry.id === editing?.id ? null : entry)}>{editing?.id === entry.id ? "取消" : "补录"}</Button>
        </div>
        {editing?.id === entry.id && <ChapterPaste saving={value => { setSaving(value); savingChanged?.(value) }} id={id} entry={entry} source={source} dirty={updateDraft}
          saved={chapter => { setEditing(null); editingChanged(false); setSaved(true); updated?.(chapter) }} />}
      </li>)}
    </ul>
    {saved && <p role="status">已保存章节正文。</p>}
    {selected < last && <Button variant="outline" disabled={!!editing} onClick={() => openPage(selected + 1)}>下一页章节</Button>}
  </section>
}
