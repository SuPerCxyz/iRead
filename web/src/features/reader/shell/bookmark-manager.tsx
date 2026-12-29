import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useMemo, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { QueryError } from "@/features/library/components/query-error"
import { AlertDialogConfirm } from "@/features/library/shelves/confirm-dialog"
import { readTools, type OfflineBook } from "@/features/offline/pack-store"
import { bookmarksFor } from "@/features/offline/tool-edits"
import { ApiError, apiPost } from "@/lib/api"

import type { ReaderBookmark } from "../types"
import { readerQueryKeys } from "./query-keys"

interface Props {
  bookId: string
  version: string
  pack?: OfflineBook
  onClose: () => void
  onJump: (item: ReaderBookmark) => void
}

const pageSize = 50

function exportBookmarks(items: ReaderBookmark[], id: string) {
  const file = new Blob([JSON.stringify({ version: 1, bookId: id, items }, null, 2)], { type: "application/json" })
  const link = document.createElement("a")
  link.href = URL.createObjectURL(file)
  link.download = "bookmarks-" + id + ".json"
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

export function BookmarkManager({ bookId, version, pack, onClose, onJump }: Props) {
  const client = useQueryClient()
  const [keyword, setKeyword] = useState("")
  const [filter, setFilter] = useState("*")
  const [start, setStart] = useState(0)
  const [selected, setSelected] = useState<ReaderBookmark[]>([])
  const [label, setLabel] = useState("")
  const [category, setCategory] = useState("")
  const [confirm, setConfirm] = useState(false)
  const query = useQuery({
    queryKey: [...readerQueryKeys.bookmarks(bookId, version), "management", pack?.id ?? "server"],
    queryFn: async ({ signal }) => pack ? (await readTools(pack)).bookmarks : bookmarksFor(bookId, version, signal),
    networkMode: "always", retry: false, gcTime: 0,
  })
  const items = query.data ?? []
  const categories = [...new Set(items.map(item => item.category).filter(Boolean))]
  const matching = useMemo(() => {
    const search = keyword.trim().toLocaleLowerCase()
    return (query.data ?? []).filter(item =>
      (filter === "*" || "c:" + (item.category ?? "") === filter) &&
      (item.label + " " + (item.category ?? "")).toLocaleLowerCase().includes(search))
  }, [query.data, filter, keyword])
  const page = matching.slice(start, start + pageSize)
  const ids = new Set(selected.map(item => item.bookmarkId))
  function clear() {
    setSelected([])
    setStart(0)
    setCategory("")
    setLabel("")
  }
  function select(next: ReaderBookmark[]) {
    setSelected(next)
    setLabel(next.length === 1 ? next[0].label : "")
    setCategory(next.length === 1 ? next[0].category ?? "" : "")
  }
  const update = useMutation({
    mutationFn: async (change: "delete" | "rename" | "category" | "clear") => {
      const result = await apiPost<{ count: number }>("/api/v1/books/" + encodeURIComponent(bookId) + "/bookmarks/batch", {
        action: change === "delete" ? "delete" : "edit",
        items: selected.map(({ bookmarkId, revision }) => ({ bookmarkId, revision })),
        label: change === "rename" ? label.trim() : undefined,
        category: change === "category" ? category.trim() : change === "clear" ? "" : undefined,
      })
      return result.count
    },
    onSettled: async (_, error) => {
      setConfirm(false)
      if (!error || error instanceof ApiError && error.status === 409) {
        clear()
        setFilter("*")
        setKeyword("")
        await client.invalidateQueries({ queryKey: readerQueryKeys.bookmarksRoot(bookId) })
      }
    },
  })
  const busy = update.isPending
  return <section className="iread-settings-section iread-reader-bookmarks" aria-label="管理书签">
    <Button autoFocus size="sm" variant="outline" disabled={busy} onClick={onClose}>返回书签列表</Button>
    <p>管理当前版本的书签。{pack && "离线时可搜索、跳转和导出。重新联网打开原书后可修改书签。"}</p>
    {query.isPending && <p role="status">正在读取书签…</p>}
    {query.isError && <QueryError title="无法读取全部书签" error={query.error} onRetry={() => void query.refetch()} />}
    {query.isSuccess && <>
      <Input type="search" aria-label="搜索书签" placeholder="书签名称或分类" value={keyword} disabled={busy}
        onChange={event => { setKeyword(event.target.value); clear() }} />
      <label>筛选书签分类
        <select value={filter} disabled={busy} onChange={event => { setFilter(event.target.value); clear() }}>
          <option value="*">全部分类</option>
          <option value="c:">未分类</option>
          {categories.map(value => <option key={value} value={"c:" + value}>{value}</option>)}
        </select>
      </label>
      <p>匹配 {matching.length} 条 · 已选 {selected.length} 条（最多 200 条）</p>
      <div className="iread-offline-actions">
        <Button size="sm" variant="outline" disabled={busy || !page.length || selected.length + page.filter(item => !ids.has(item.bookmarkId)).length > 200}
          onClick={() => select([...selected, ...page.filter(item => !ids.has(item.bookmarkId))])}>选择本页</Button>
        <Button size="sm" variant="ghost" disabled={!selected.length || busy} onClick={() => select([])}>清除选择</Button>
        <Button size="sm" variant="outline" disabled={!matching.length || busy}
          onClick={() => exportBookmarks(selected.length ? selected : matching, bookId)}>
          {selected.length ? "导出所选书签" : "导出匹配书签"} JSON
        </Button>
      </div>
      {!pack && selected.length > 0 && <>
        {selected.length === 1 && <>
          <Input aria-label="书签新名称" value={label} maxLength={200} disabled={busy} onChange={event => setLabel(event.target.value)} />
          <Button size="sm" variant="outline" disabled={busy || !label.trim() || label.trim() === selected[0].label}
            onClick={() => update.mutate("rename")}>重命名书签</Button>
        </>}
        <Input aria-label="书签分类名称" placeholder="新分类或已有分类" value={category} maxLength={60} disabled={busy}
          onChange={event => setCategory(event.target.value)} />
        <div className="iread-offline-actions">
          <Button size="sm" variant="outline" disabled={busy || !category.trim()} onClick={() => update.mutate("category")}>设置分类</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => update.mutate("clear")}>移除分类</Button>
          <Button size="sm" variant="destructive" disabled={busy} onClick={() => setConfirm(true)}>删除所选书签</Button>
        </div>
      </>}
      {update.isSuccess && <p role="status">已处理 {update.data} 条书签。</p>}
      {update.isError && <p role="alert">{update.error instanceof ApiError && update.error.status === 409
        ? "书签已更新，请核对刷新后的列表再操作。" : update.error.message}</p>}
      {!matching.length && <p>没有匹配的书签。</p>}
      <ul className="iread-reader-bookmarks__list">
        {page.map(item => {
          const checked = ids.has(item.bookmarkId)
          return <li key={item.bookmarkId} className="iread-reader-bookmarks__item">
            <input type="checkbox" aria-label={"选择书签 " + item.label} checked={checked}
              disabled={busy || !checked && selected.length >= 200}
              onChange={() => select(checked ? selected.filter(other => other.bookmarkId !== item.bookmarkId) : [...selected, item])} />
            <div className="iread-reader-bookmarks__item-main">
              <Button variant="ghost" disabled={busy} className="iread-reader-bookmarks__jump" onClick={() => onJump(item)}>
                <span className="iread-reader-bookmarks__label">{item.label}</span>
              </Button>
              {item.category && <span className="iread-reader-bookmarks__meta">{item.category}</span>}
            </div>
          </li>
        })}
      </ul>
      {matching.length > pageSize && <div className="iread-offline-actions">
        <Button size="sm" variant="outline" disabled={busy || !start} onClick={() => setStart(start - pageSize)}>上一页书签</Button>
        <Button size="sm" variant="outline" disabled={busy || start + pageSize >= matching.length}
          onClick={() => setStart(start + pageSize)}>下一页书签</Button>
      </div>}
    </>}
    <AlertDialogConfirm open={confirm} title={"删除 " + selected.length + " 条书签？"} description="删除不会影响阅读位置、原件或笔记。书签无法恢复。"
      confirmLabel="确认删除书签" busy={busy} onConfirm={() => update.mutate("delete")} onOpenChange={open => { if (!busy) setConfirm(open) }} />
  </section>
}
