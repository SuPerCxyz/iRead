import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { ExternalLink } from "lucide-react"
import { Button } from "@/components/ui/button"
import { loadChapter, message, tocKey } from "./api"
import { originalLink, type Chapter, type Entry } from "./model"

export function ChapterPaste({ id, source, entry, saved, dirty, saving }: {
  saving: (value: boolean) => void
  id: string; source: string; entry: Entry; saved: (chapter: Chapter) => void; dirty?: (value: boolean) => void
}) {
  const client = useQueryClient()
  const [invalid, setInvalid] = useState(false)
  const paste = useMutation({
    networkMode: "always",
    onMutate: () => saving(true),
    onSettled: () => saving(false),
    mutationFn: (text: string) => loadChapter(id, entry.id, undefined, text),
    onSuccess: chapter => {
      void client.invalidateQueries({ queryKey: tocKey(id, source) })
      dirty?.(false)
      saved(chapter)
    },
  })
  return <form className="iread-novel-paste" onSubmit={e => {
    e.preventDefault()
    const text = String(new FormData(e.currentTarget).get("text") ?? "")
    if (!text.trim()) { setInvalid(true); return }
    if (!entry.cached || window.confirm("将替换该章已保存的正文，继续吗？")) paste.mutate(text)
  }}>
    <strong>{entry.title}</strong>
    <a href={originalLink(entry.url)} target="_blank" rel="noreferrer">打开原站<ExternalLink /></a>
    <p>粘贴你在原站已能阅读的本章正文。桌面也可用辅助导入扩展导出，再从「添加书源」导入文件。</p>
    <textarea rows={6} required readOnly={paste.isPending} name="text" aria-label="章节正文" placeholder="粘贴原站已可见的正文"
      onChange={e => { dirty?.(!!e.target.value); setInvalid(false) }} />
    <Button disabled={paste.isPending} type="submit" size="sm">{paste.isPending ? "保存中…" : "保存正文"}</Button>
    {invalid && <p role="alert">请输入有效正文。</p>}
    {paste.isError && <p role="alert">{message(paste.error)}</p>}
  </form>
}
