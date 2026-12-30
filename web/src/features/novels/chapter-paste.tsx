import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { ExternalLink } from "lucide-react"
import { Button } from "@/components/ui/button"
import { loadChapter, message, tocKey, tocOptions } from "./api"
import { sameChapter } from "./import-json"
import { originalLink, type Chapter, type Entry } from "./model"

export function ChapterPaste({ id, source, entry, saved, dirty, saving, assist }: {
  saving: (value: boolean) => void; assist?: boolean
  id: string; source: string; entry: Entry; saved: (chapter: Chapter) => void; dirty?: (value: boolean) => void
}) {
  const client = useQueryClient()
  const [json, setJson] = useState(!!assist)
  const [invalid, setInvalid] = useState("")
  const [preview, setPreview] = useState<ReturnType<typeof sameChapter> | null>(null)
  const paste = useMutation({
    networkMode: "always",
    onMutate: () => saving(true),
    onSettled: () => saving(false),
    mutationFn: async (text: string) => {
      // 下一章预取或另一设备可能在打开目录后写入正文。提交前再核对缓存。
      const cached = entry.cached || (await client.fetchQuery({ ...tocOptions(id, source), staleTime: 0, networkMode: "always" }))
        .some(c => c.id === entry.id && c.cached)
      if (cached && !window.confirm("将替换该章已保存的正文，继续吗？")) return
      return loadChapter(id, entry.id, undefined, text)
    },
    onSuccess: chapter => {
      if (!chapter) return
      void client.invalidateQueries({ queryKey: tocKey(id, source) })
      dirty?.(false)
      saved(chapter)
    },
  })
  return <form className="iread-novel-paste" onSubmit={e => {
    e.preventDefault()
    const text = String(new FormData(e.currentTarget).get("text") ?? "")
    if (!text.trim()) { setInvalid(json ? "请粘贴完整 JSON。" : "请输入有效正文。"); return }
    if (json && !preview) {
      try { setPreview(sameChapter(text, entry)) }
      catch (error) { setInvalid(message(error)) }
      return
    }
    if (!json && /^\s*\{/.test(text) && /"schemaVersion"\s*:/.test(text)) {
      setInvalid("请切换到「粘贴 JSON」预览并核对章节。")
      return
    }
    paste.mutate(preview?.chapters[0].text ?? text)
  }}>
    <strong>{entry.title}</strong>
    <a href={originalLink(entry.url)} target="_blank" rel="noreferrer">打开原站<ExternalLink /></a>
    <div className="iread-novel-row">
      {[false, true].map(mode => <Button type="button" size="sm" key={String(mode)} disabled={paste.isPending}
        variant={json === mode ? "secondary" : "ghost"} aria-pressed={json === mode}
        onClick={() => { setJson(mode); setInvalid(""); setPreview(null); paste.reset() }}>
        {mode ? "粘贴 JSON" : "手动录入"}
      </Button>)}
    </div>
    <p>{json ? "在原站完成验证，用辅助扩展复制当前章可见正文。请勿粘贴 Cookie、令牌或账号信息。"
      : "粘贴你在原站已能阅读的本章正文。桌面扩展导出的文件也可通过「添加书源」导入。"}</p>
    <textarea rows={6} required readOnly={paste.isPending} name="text" aria-label={json ? "小说 JSON 内容" : "章节正文"}
      placeholder={json ? "在此粘贴扩展复制的 JSON" : "粘贴原站已可见的正文"} autoComplete="off" spellCheck={false}
      onChange={e => { dirty?.(!!e.target.value); setInvalid(""); setPreview(null); paste.reset() }} />
    {preview && <>
      <strong>{preview.title} · {preview.chapters[0].title}</strong>
      <p>原站链接匹配。请核对开头并确认保存到当前章节。</p>
      <p>{preview.chapters[0].text.slice(0, 500)}{preview.chapters[0].text.length > 500 && "…"}</p>
    </>}
    <Button disabled={paste.isPending} type="submit" size="sm">{paste.isPending ? "保存中…" : json && !preview ? "预览" : "保存正文"}</Button>
    {invalid && <p role="alert">{invalid}</p>}
    {paste.isError && <p role="alert">{message(paste.error)}</p>}
  </form>
}
