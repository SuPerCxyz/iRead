import { useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import { ArrowRight, ExternalLink } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { isRecord } from "@/lib/api"
import { importNovel, key, message, previewNovel, shelfKey, type ImportBody } from "./api"
import { names, originalLink, type Catalog } from "./model"

function fileBody(input: unknown) {
  if (!isRecord(input) || input.schemaVersion !== 1 || typeof input.url !== "string" ||
    !originalLink(input.url) || !Array.isArray(input.chapters) || input.chapters.length > 20_000) {
    throw Error("请选择从辅助导入工具导出的小说 JSON 文件。")
  }
  const str = (value: unknown) => typeof value === "string" ? value : ""
  const chapters = input.chapters.map(item => {
    if (!isRecord(item) || !originalLink(str(item.url))) throw Error("文件中的章节链接无效。")
    return { title: str(item.title), url: str(item.url), text: str(item.text), locked: item.locked === true }
  })
  return { schemaVersion: 1, url: input.url, title: str(input.title), author: str(input.author),
    summary: str(input.summary), chapters, partial: input.partial === true }
}

export function ImportForm({ novelId, done }: { novelId?: string; done?: () => void }) {
  const [mode, setMode] = useState<"link" | "file" | "manual">("link")
  const [url, setUrl] = useState("")
  const [preview, setPreview] = useState<{ body: ImportBody; book: Catalog } | null>(null)
  const client = useQueryClient()
  const navigate = useNavigate()
  const task = useMutation({
    mutationFn: async (form: FormData | null) => {
      if (!form && preview) {
        const novel = await importNovel(preview.body)
        client.setQueryData(key(novel.id), novel)
        void client.invalidateQueries({ queryKey: shelfKey })
        void client.invalidateQueries({ queryKey: [...key(novel.id), "toc"] })
        done?.()
        const start = preview.book.chapterUrl
        navigate("/novels/" + novel.id, { state: { start, sourceUrl: preview.book.url } })
        return
      }
      const body: ImportBody = { url: url.trim(), novelId }
      if (mode === "file") {
        const file = form?.get("file")
        if (!(file instanceof File) || !file.size || file.size > 16 * 2 ** 20) throw Error("请选择 16 MiB 以内的文件。")
        let parsed: unknown
        try { parsed = JSON.parse(await file.text()) } catch { throw Error("无法读取 JSON，文件可能已损坏。") }
        const manual = fileBody(parsed)
        body.url = manual.url
        body.manual = manual
      } else if (mode === "manual") {
        body.manual = { schemaVersion: 1, title: form?.get("title"), author: form?.get("author"),
          url: body.url, partial: true, chapters: [{ title: form?.get("chapter"), url: body.url, text: form?.get("text") }] }
      }
      if (!originalLink(body.url)) throw Error("请使用支持站点的 HTTPS 小说链接，不要包含参数、片段、端口或账号密码。")
      if (new Blob([JSON.stringify(body)]).size > 16 * 2 ** 20) throw Error("导入内容超出 16 MiB，请分批补录。")
      const book = await previewNovel(body)
      setPreview({ book, body })
    },
  })
  const reset = () => { setPreview(null); task.reset() }
  const href = originalLink(preview?.body.url ?? url)
  return <section className="iread-novel-box iread-novel-import" aria-label="导入网络小说">
    {preview && <>
      <div className="iread-novel-row"><h2>{preview.book.title}</h2><span>{preview.book.author || "作者未知"}</span></div>
      <p>{names[preview.book.site]} · {preview.book.chapters.length} 章 · {preview.book.partial ? "目录不完整" : "已读取目录"}</p>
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
    <form hidden={!!preview} onSubmit={event => { event.preventDefault(); task.mutate(new FormData(event.currentTarget)) }}>
      <fieldset disabled={task.isPending}>
        <div className="iread-novel-row">
          {(["link", "file", "manual"] as const).map((key, i) =>
            <Button type="button" size="sm" key={key} variant={mode === key ? "secondary" : "ghost"}
              aria-pressed={mode === key} onClick={() => { reset(); setMode(key) }}>{["粘贴链接", "导入文件", "手动录入"][i]}</Button>)}
        </div>
        {mode === "file" ? <>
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
          <span>{mode === "link" ? "提交后由服务器访问原站，不携带登录信息。" : "仅补录可见正文。相同链接会更新已有章节。"}</span>
        </div>
      </fieldset>
    </form>
    {task.isPending && <p role="status">{preview ? "正在保存…" : "正在读取目录…"}</p>}
    {task.isError && <p role="alert">{message(task.error)} {href && <a href={href} target="_blank" rel="noreferrer">打开原站<ExternalLink /></a>}</p>}
  </section>
}
