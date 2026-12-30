import { useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import { ArrowRight, ExternalLink } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useDraftProtection } from "@/features/settings/use-draft-protection"
import { apiGet } from "@/lib/api"
import { canAssist, importNovel, key, tocOptions, urlOf, message, previewNovel, shelfKey, type ImportBody } from "./api"
import { names, originalLink, type Catalog, type Novel } from "./model"
import { maxImportBytes, parseImport, replacementCount } from "./import-json"

type Manual = ReturnType<typeof parseImport>
type Mode = "link" | "file" | "manual" | "json"

async function impact(novelId: string | undefined, book: Catalog, manual?: Manual) {
  if (!novelId || !manual) return null
  const novel = await apiGet<Novel>(urlOf(novelId))
  const source = novel.sources.find(s => s.url === book.url)
  if (!source) return { count: 0, text: "将为「" + novel.title + "」添加新书源。" }
  const entries = await tocOptions(novelId, source.id).queryFn({ signal: new AbortController().signal })
  const count = replacementCount(book, entries, manual)
  return { count, text: count ? "将覆盖「" + novel.title + "」中 " + count + " 章已保存的正文。" : "将补充「" + novel.title + "」的现有书源。" }
}

export function ImportForm({ novelId, done, assist, onDirty, onPending }: {
  novelId?: string; done?: () => void; assist?: boolean
  onDirty?: (dirty: boolean) => void; onPending?: (pending: boolean) => void
}) {
  const [dirty, setDirty] = useState(false)
  useDraftProtection(!novelId && dirty)
  const changeDirty = (next: boolean) => { setDirty(next); onDirty?.(next) }
  const [mode, setMode] = useState<Mode>(assist ? "json" : "link")
  const [url, setUrl] = useState("")
  const [preview, setPreview] = useState<{ body: ImportBody; book: Catalog; manual?: Manual; warning: Awaited<ReturnType<typeof impact>> } | null>(null)
  const client = useQueryClient()
  const navigate = useNavigate()
  const task = useMutation({
    gcTime: 0,
    networkMode: "always",
    onMutate: () => onPending?.(true),
    onSettled: () => onPending?.(false),
    mutationFn: async (form: FormData | null) => {
      if (!form && preview) {
        const warning = await impact(novelId, preview.book, preview.manual)
        if (warning?.text !== preview.warning?.text) {
          setPreview({ ...preview, warning })
          throw Error("已有书源状态发生变化，请重新核对后确认。")
        }
        if (warning?.count && !window.confirm(warning.text + "继续吗？")) return
        const novel = await importNovel(preview.body)
        client.setQueryData(key(novel.id), novel)
        void client.invalidateQueries({ queryKey: shelfKey })
        void client.invalidateQueries({ queryKey: [...key(novel.id), "toc"] })
        changeDirty(false)
        done?.()
        const start = preview.book.chapterUrl
        navigate("/novels/" + novel.id, { state: { start, sourceUrl: preview.book.url } })
        return
      }
      const body: ImportBody = { url: url.trim(), novelId }
      let manual: Manual | undefined
      if (mode === "file") {
        const file = form?.get("file")
        if (!(file instanceof File) || !file.size || file.size > maxImportBytes) throw Error("请选择 16 MiB 以内的文件。")
        manual = parseImport(await file.text())
      } else if (mode === "json") {
        manual = parseImport(String(form?.get("json") ?? ""))
      } else if (mode === "manual") {
        manual = parseImport(JSON.stringify({ schemaVersion: 1, title: form?.get("title"), author: form?.get("author"),
          url: body.url, partial: true, chapters: [{ title: form?.get("chapter"), url: body.url, text: form?.get("text") }] }))
      }
      if (manual) {
        body.url = manual.url
        body.manual = manual
      }
      if (!originalLink(body.url)) throw Error("请使用支持站点的 HTTPS 小说链接，不要包含参数、片段、端口或账号密码。")
      if (new Blob([JSON.stringify(body)]).size > maxImportBytes) throw Error("导入内容超出 16 MiB，请分批补录。")
      const book = await previewNovel(body)
      setPreview({ book, body, manual, warning: await impact(novelId, book, manual) })
    },
  })
  const reset = () => { setPreview(null); task.reset() }
  const included = preview?.manual?.chapters.filter(chapter => chapter.text.trim())
  const href = originalLink(preview?.body.url ?? url)
  return <section className="iread-novel-box iread-novel-import" aria-label="导入网络小说">
    {preview && <>
      <div className="iread-novel-row"><h2>{preview.book.title}</h2><span>{preview.book.author || "作者未知"}</span></div>
      <p>{names[preview.book.site]} · {preview.book.chapters.length} 章 · {preview.book.partial ? "目录不完整" : "已读取目录"}</p>
      {included && <p>含 {included.length} 章正文 · <a href={originalLink(preview.book.url)} target="_blank" rel="noreferrer">核对来源<ExternalLink /></a></p>}
      {!!included?.length && <details>
        <summary>正文预览 · {included[0].title}</summary>
        <p>{included[0].text.slice(0, 500)}{included[0].text.length > 500 && "…"}</p>
      </details>}
      {preview.warning && <strong>{preview.warning.text}</strong>}
      {preview.book.summary && <p className="iread-novel-summary">{preview.book.summary}</p>}
      <p>正文按章加载。{preview.book.chapters.some(c => c.locked) ? "部分章节访问受限。" : "目录可见不代表所有正文可读。"}</p>
      {!preview.book.chapters.length && <p role="alert">未找到可导入的章节。请返回修改，选择导入文件或手动录入。</p>}
      {!!preview.book.chapters.length && <details>
        <summary>核对章节顺序</summary>
        <ol>{preview.book.chapters.slice(0, 6).map(c => <li key={c.url}>{c.title}{c.locked && " · 受限"}</li>)}</ol>
        {preview.book.chapters.length > 6 && <p>… 最后一章为「{preview.book.chapters.at(-1)?.title}」</p>}
      </details>}
      {preview.book.chapterUrl && <p>已识别章节链接，可从目录定位该章。</p>}
      <div className="iread-novel-row">
        <Button disabled={task.isPending || !preview.book.chapters.length} onClick={() => task.mutate(null)}>{novelId ? "确认添加" : "加入书架"}</Button>
        <Button variant="outline" disabled={task.isPending} onClick={reset}>返回修改</Button>
      </div>
    </>}
    <form hidden={!!preview} onChange={e => {
      if (mode !== "link" && (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) changeDirty(!!e.target.value || mode === "manual")
    }} onSubmit={event => { event.preventDefault(); task.mutate(new FormData(event.currentTarget)) }}>
      <fieldset disabled={task.isPending}>
        <div className="iread-novel-import__modes" role="group" aria-label="导入方式">
          {(["link", "json", "file", "manual"] as const).map((key, i) =>
            <Button type="button" size="sm" key={key} variant={mode === key ? "secondary" : "ghost"}
              aria-pressed={mode === key} onClick={() => {
                if (mode === key || (dirty && !confirm("放弃尚未导入的内容？"))) return
                changeDirty(false); reset(); setMode(key)
              }}>{["粘贴链接", "粘贴 JSON", "导入文件", "手动录入"][i]}</Button>)}
        </div>
        {mode === "json" ? <>
          <p>在原站完成验证，用桌面辅助扩展复制可见目录或正文，再将 JSON 粘贴到下方。请勿粘贴账号信息、Cookie 或令牌。</p>
          <textarea name="json" aria-label="小说 JSON 内容" placeholder="在此粘贴扩展复制的 JSON" autoComplete="off" spellCheck={false} required rows={5} />
        </> : mode === "file" ? <>
          <p>用桌面辅助扩展导出你已能查看的目录或章节，选择 JSON 文件。请勿导入凭据。</p>
          <Input type="file" aria-label="小说 JSON 文件" name="file" accept=".json,application/json" required />
        </> : <>
          <Input aria-label="小说链接" type="url" placeholder={mode === "link" ? "粘贴小说详情、目录或章节链接" : "当前章节的原站链接"}
            value={url} required onChange={event => setUrl(event.target.value)} autoComplete="off" />
          {mode === "manual" && <>
            <Input required placeholder="小说名称" aria-label="小说名称" name="title" maxLength={256} />
            <Input placeholder="作者（可选）" aria-label="作者" name="author" maxLength={128} />
            <Input required placeholder="章节标题" aria-label="章节标题" name="chapter" maxLength={256} />
            <textarea required rows={6} placeholder="只粘贴你在原站已能阅读的正文" aria-label="章节正文" name="text" />
          </>}
        </>}
        <div className="iread-novel-row">
          <Button type="submit">预览<ArrowRight /></Button>
          <span>{mode === "link" ? "提交后由服务器访问原站，不携带登录信息。" : "先核对书名、来源和章节，再确认导入。"}</span>
        </div>
      </fieldset>
    </form>
    {task.isPending && <p role="status">{preview ? "正在保存…" : "正在读取目录…"}</p>}
    {task.isError && <p role="alert">{message(task.error)} {href && <a href={href} target="_blank" rel="noreferrer">打开原站<ExternalLink /></a>}
      {!preview && mode === "link" && canAssist(task.error) && <Button size="sm" variant="outline" onClick={() => {
        reset(); setMode("json")
      }}>辅助导入</Button>}</p>}
  </section>
}
