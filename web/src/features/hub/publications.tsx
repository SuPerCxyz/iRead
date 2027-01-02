import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { ToolLink as Link } from "./tool-link"
import { useLocation, useSearchParams } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { apiGet, apiPost } from "@/lib/api"
const path = "/api/v1/publications"
const names = { article: "稍后阅读", docs: "技术文档", novel: "小说", comic: "漫画", source: "小说书源" }
type Kind = keyof typeof names
interface Part {
  body?: string
  history?: string[]
  id: number
  title: string
  url: string
  finished: boolean
  book: string
  version: number
}
interface Source {
  firstId: number
  id: number
  kind: Kind
  title: string
  url: string
  selector: string
  bodySelector: string
  paused: boolean
  checked: number
  issue: string
  revision: number
  parts?: Part[]
  total: number
  unread: number
}
interface Hit extends Part {
  source: string
  selector: string
  bodySelector: string
}
function useSources(id = 0) {
  return useQuery({
    queryKey: ["publications", id],
    queryFn: () => apiGet<Source[]>(path + "?id=" + id),
    gcTime: 0,
    refetchInterval: 300000,
  })
}
export function Updates() {
  const { data } = useSources()
  const updated = data?.filter((s) => s.unread > 0)
  if (!updated?.length) return null
  return (
    <section className="iread-hub">
      <h2>待阅读与追更</h2>
      <div className="iread-hub-row">
        {updated.slice(0, 5).map((s) => (
          <Link key={s.id} to={"/library?tab=content&id=" + s.id}>
            {s.title} · {s.unread} 未读
          </Link>
        ))}
        <Link to="/library?tab=content">全部内容</Link>
      </div>
    </section>
  )
}
export function Publications() {
  const location = useLocation()
  const [params, set] = useSearchParams()
  const id = Number(params.get("id") || 0)
  const list = useSources()
  const item = useSources(id)
  const source = id ? item.data?.[0] : undefined
  const [draft, change] = useState<Partial<Source>>({})
  const [kind, choose] = useState<Kind>("article")
  const [selected, select] = useState<number[]>([])
  const [book, showBook] = useState("")
  const [hits, setHits] = useState<Hit[]>()
  const [keyword, filter] = useState("")
  const client = useQueryClient()
  function open(n: number) {
    set({ tab: "content", id: String(n) }, {replace:true, state:location.state})
    change({})
    select([])
    showBook("")
  }
  const action = useMutation({
    mutationFn: (a: {
      action: string
      source?: Partial<Source>
      parts?: number[]
      text?: string
      confirm?: boolean
    }) => apiPost<number | boolean | string | Hit[]>(path, a),
    onSuccess: async (value, a) => {
      await client.invalidateQueries({ queryKey: ["publications"] })
      if (a.action === "delete") open(0)
      if (a.action === "save" && typeof value === "number") open(value)
      if (typeof value === "string") showBook(value)
      if (Array.isArray(value)) setHits(value)
    },
  })
  const disabled = action.isPending
  const current = draft.kind ?? kind
  const shared = params.get("url") ?? params.get("text")?.match(/https?:\/\/[^\s]+/)?.[0]
  function cache(parts: number[], exporting = false) {
    if (exporting && parts.length > 500) {
      window.alert("每次最多导出 500 章，请分批选择。")
      return
    }
    if (exporting && !window.confirm("请确认已获得这些内容的合并与导出授权。")) return
    action.mutate({
      action: exporting ? "export" : "cache",
      parts,
      confirm: exporting,
      source: { title: source?.title ?? "文章合集" },
    })
  }
  return (
    <>
      <p>
        请仅导入有权阅读和保存的公开内容。小说、漫画和文档目录每小时检查更新。入库后可在图书详情下载到本机，离线阅读。
      </p>
      {list.isError || item.isError ? (
        <Button onClick={() => void client.invalidateQueries({ queryKey: ["publications"] })}>
          加载失败，重试
        </Button>
      ) : null}
      <div role="status">
        {disabled ? "处理中…" : (action.error?.message ?? (action.isSuccess ? "已完成" : ""))}
        {book && (
          <>
            <Link to={"/books/" + book}> 查看已入库图书</Link> ·{" "}
            <a href={"/api/v1/books/" + book + "/download"}>下载原件</a>
          </>
        )}
      </div>
      {source && (
        <>
          <div className="iread-hub-row">
            <Button variant="ghost" onClick={() => open(0)}>
              返回来源
            </Button>
            <h2>{source.title}</h2>
            <a href={source.url} target="_blank" rel="noreferrer">
              原始链接
            </a>
            <Button
              disabled={disabled}
              variant="outline"
              onClick={() => {
                change(source)
                document.getElementById("source-editor")?.scrollIntoView()
              }}
            >
              编辑或换源
            </Button>
            {source.kind !== "source" && (
              <Button
                disabled={disabled}
                variant="outline"
                onClick={() => action.mutate({ action: "save", source: { ...source, parts: undefined } })}
              >
                重新提取
              </Button>
            )}
            {source.kind !== "article" && (
              <Button
                disabled={disabled}
                variant="outline"
                onClick={() =>
                  action.mutate({
                    action: "pause",
                    source: { ...source, parts: undefined, paused: !source.paused },
                  })
                }
              >
                {source.paused ? "恢复" : "暂停"}
              </Button>
            )}
            <Button
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                if (window.confirm("移除此来源和目录？已入库的图书会保留。"))
                  action.mutate({ action: "delete", source: { id } })
              }}
            >
              移除
            </Button>
          </div>
          <p>
            {new Date(source.checked * 1000).toLocaleString()} · {source.unread} 未读 {source.issue}
          </p>
          {source.kind !== "comic" && source.parts?.length ? (
            <div className="iread-hub-row">
              <Button
                disabled={disabled || (selected.length || source.total) > 500}
                onClick={() => cache(selected.length ? selected : source.parts!.map((c) => c.id), true)}
              >
                合并入库并导出 EPUB · 最多 500 章（{selected.length || source.total}）
              </Button>
            </div>
          ) : null}
          {source.parts?.map((c) => (
            <div key={c.id} className="iread-hub-row">
              {source.kind !== "comic" && (
                <input
                  aria-label={"选择" + c.title}
                  type="checkbox"
                  checked={selected.includes(c.id)}
                  onChange={(e) =>
                    select(e.target.checked ? [...selected, c.id] : selected.filter((x) => x !== c.id))
                  }
                />
              )}
              <span>
                {c.title}
                {c.version > 1 && " · v" + c.version}
              </span>
              {c.book && (
                <Link
                  onClick={() => action.mutate({ action: "read", parts: [c.id], confirm: true })}
                  to={"/books/" + c.book}
                >
                  阅读与下载
                </Link>
              )}
              {c.history?.map((b, i) => (
                <Link key={b} to={"/books/" + b}>
                  历史版 {i + 1}
                </Link>
              ))}
              {(!c.book || source.kind === "docs") && (
                <Button disabled={disabled} onClick={() => cache([c.id])}>
                  {c.book ? "检查新版本" : "缓存入库"}
                </Button>
              )}
              <Button
                variant="ghost"
                disabled={disabled}
                onClick={() => action.mutate({ action: "read", parts: [c.id], confirm: !c.finished })}
              >
                {c.finished ? "标为未读" : "标为已读"}
              </Button>
            </div>
          ))}
        </>
      )}
      <h2 id="source-editor">{draft.id ? "编辑来源" : "添加内容"}</h2>
      <form
        key={JSON.stringify([draft.id, draft.url, kind, shared])}
        onSubmit={(e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          action.mutate({
            action: "save",
            source: {
              ...draft,
              parts: undefined,
              kind: current,
              title: String(f.get("title")),
              url: String(f.get("url")).trim(),
              selector: String(f.get("selector") ?? ""),
              bodySelector: String(f.get("bodySelector") ?? ""),
            },
            text: String(f.get("text") ?? ""),
          })
        }}
      >
        <label>
          内容类型
          <select
            value={current}
            disabled={!!draft.id}
            onChange={(e) => {
              change({})
              choose(e.target.value as Kind)
            }}
          >
            {Object.entries(names).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          名称
          <input
            name="title"
            required={current === "source"}
            defaultValue={draft.title ?? params.get("title") ?? ""}
          />
        </label>
        <label>
          {current === "source"
            ? "搜索网址，关键词填 {q}"
            : current === "docs"
              ? "GitHub 仓库、Markdown 或教程目录"
              : "网页或目录地址"}
          <input type="url" name="url" required defaultValue={draft.url ?? shared} />
        </label>
        {current !== "article" && (
          <label>
            目录容器（可选）
            <input name="selector" placeholder="#list 或 .chapters" defaultValue={draft.selector} />
          </label>
        )}
        <label>
          正文容器（可选）
          <input name="bodySelector" placeholder="article 或 #content" defaultValue={draft.bodySelector} />
        </label>
        {current === "article" && (
          <label>
            手动正文（留空自动提取）
            <textarea name="text" defaultValue={draft.parts?.[0]?.body} rows={3} />
          </label>
        )}
        <Button disabled={disabled}>{draft.id ? "保存修改" : "保存来源"}</Button>
        {draft.kind && (
          <Button type="button" variant="ghost" onClick={() => change({})}>
            取消
          </Button>
        )}
      </form>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          action.mutate({ action: "search", text: keyword })
        }}
      >
        <label>
          聚合搜索小说
          <input required value={keyword} onChange={(e) => filter(e.target.value)} />
        </label>
        <Button disabled={disabled}>搜索书源</Button>
      </form>
      {hits?.length === 0 && <p>未找到结果，请检查已启用的书源和关键词。</p>}
      {hits?.map((h) => (
        <Button
          key={h.url}
          variant="ghost"
          onClick={() => {
            change({
              kind: "novel",
              url: h.url,
              title: h.title,
              selector: h.selector,
              bodySelector: h.bodySelector,
            })
            document.getElementById("source-editor")?.scrollIntoView()
          }}
        >
          {h.title} · {h.source}
        </Button>
      ))}
      <h2>我的内容</h2>
      {!id && selected.length > 0 && (
        <Button disabled={disabled} onClick={() => cache(selected, true)}>
          生成文章合集
        </Button>
      )}
      {list.data?.map((s) => (
        <div className="iread-hub-row" key={s.id}>
          {!id && s.kind === "article" && (
            <input
              type="checkbox"
              aria-label={"选择文章" + s.title}
              checked={selected.includes(s.firstId)}
              onChange={(e) =>
                select(e.target.checked ? [...selected, s.firstId] : selected.filter((x) => x !== s.firstId))
              }
            />
          )}
          <Link
            to={"?tab=content&id=" + s.id}
            onClick={() => {
              select([])
              change({})
              showBook("")
            }}
          >
            {s.title}
          </Link>
          <span>
            {names[s.kind]} · {s.paused ? "已暂停" : s.unread + " 未读"} {s.issue}
          </span>
        </div>
      ))}
    </>
  )
}
