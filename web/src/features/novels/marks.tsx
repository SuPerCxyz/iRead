import { useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { apiPut } from "@/lib/api"
import { key, marksUrl, message, remove } from "./api"
import type { Mark, Position } from "./model"

export function Marks({ id, items, quote, position, open, saved, setDirty }: {
  id: string; items: Mark[]; quote: string; position: Position; open: (p: Position) => void; saved: () => void; setDirty: (dirty: boolean) => void
}) {
  const [editing, setEditing] = useState<Mark | null>(null)
  const [color, setColor] = useState<Mark["color"]>("yellow")
  const [note, setNote] = useState("")
  const client = useQueryClient()
  const select = (item: Mark | null) => {
    setDirty(false)
    setEditing(item)
    setNote(item?.note ?? "")
    setColor(item?.color ?? "yellow")
  }
  const task = useMutation({
    mutationFn: async (action: Mark["kind"] | Mark) => {
      if (typeof action !== "string") {
        await remove(marksUrl(id) + "/" + action.id + "?baseRevision=" + action.revision)
        return
      }
      const input = editing ?? position
      await apiPut(marksUrl(id), {
        id: editing?.id, chapterId: input.chapterId, offset: input.offset, kind: action,
        quote: editing?.quote ?? (action === "bookmark" ? position.anchor : quote), color, note, baseRevision: editing?.revision ?? 0,
      })
    },
    onSuccess: () => { select(null); saved() },
    onSettled: () => client.invalidateQueries({ queryKey: [...key(id), "marks"] }),
  })
  return <section className="iread-novel-marks">
    <h2>书签与标注 · {items.length}</h2>
    <p>{editing?.quote || quote || "选中正文后可添加划线，也可直接记录当前位置。"}</p>
    <fieldset disabled={task.isPending}>
      <textarea rows={3} value={note} onChange={e => { setNote(e.target.value); setDirty(e.target.value !== (editing?.note ?? "")) }} aria-label="笔记内容" placeholder="笔记（可选）" maxLength={8192} />
      <label>颜色 <select value={color} onChange={e => setColor(e.target.value as Mark["color"])}>
        <option value="yellow">黄</option><option value="pink">粉</option><option value="green">绿</option><option value="blue">蓝</option>
      </select></label>
      <div className="iread-novel-row">
        {editing ? <>
          <Button size="sm" onClick={() => task.mutate(editing.kind)}>保存修改</Button>
          <Button size="sm" variant="outline" onClick={() => select(null)}>取消编辑</Button>
        </> : <>
          <Button size="sm" onClick={() => task.mutate("bookmark")}>添加书签</Button>
          <Button size="sm" variant="outline" disabled={!quote} onClick={() => task.mutate("highlight")}>划线</Button>
          <Button size="sm" variant="outline" disabled={!note.trim()} onClick={() => task.mutate("note")}>保存笔记</Button>
        </>}
      </div>
    </fieldset>
    {task.isError && <p role="alert">{message(task.error)}</p>}
    {task.isSuccess && <p role="status">已更新标注。</p>}
    {items.map(item => <section key={item.id}>
      <strong>{{ bookmark: "书签", note: "笔记", highlight: "划线" }[item.kind]} · 章内 {Math.round(item.offset * 100)}%</strong>
      <p>{item.quote}</p><p>{item.note}</p>
      <div className="iread-novel-row">
        <Button size="sm" variant="outline" onClick={() => open({ ...item, anchor: Array.from(item.quote).slice(0, 160).join("") })}>定位</Button>
        <Button size="sm" variant="ghost" onClick={() => { if (note === (editing?.note ?? "") || confirm("放弃未保存的笔记？")) select(item) }}>编辑</Button>
        <Button size="sm" variant="ghost" disabled={task.isPending} onClick={() => {
          if (confirm("删除这条记录？")) task.mutate(item)
        }}>删除</Button>
      </div>
    </section>)}
  </section>
}
