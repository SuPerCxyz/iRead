import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { apiGet, apiPut, apiRequest } from "@/lib/api"
import { QueryError } from "./query-error"

const key = "iread:smart-shelves:v1"

function storedFilters() {
  const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]")
  if (!Array.isArray(value)) throw new Error()
  return value.filter((item): item is { name: string; params: string } =>
    item && typeof item.name === "string" && typeof item.params === "string")
}

export function SavedFilters({ filters, expanded = false }: { filters: string; expanded?: boolean }) {
  const tags = useQuery({
    queryKey: ["library", "tags"],
    queryFn: ({ signal }) => apiGet<{ items: string[] }>("/api/v1/tags", signal),
    retry: false,
  })
  const client = useQueryClient()
  const endpoint = "/api/v1/library/saved-filters"
  const keyRemote = ["library", "saved-filters"]
  type Remote = { items: { id: string; name: string; params: string }[] }
  const remote = useQuery({
    queryKey: keyRemote, queryFn: ({ signal }) => apiGet<Remote>(endpoint, signal), retry: false,
  })
  const sync = useMutation({
    mutationFn: (item: { id: string } | { name: string; params: string }) => "id" in item
      ? apiRequest<Remote>(endpoint + "?id=" + encodeURIComponent(item.id), { method: "DELETE" })
      : apiPut<Remote>(endpoint, item),
    onSuccess: data => client.setQueryData(keyRemote, data),
  })
  const [saved, setSaved] = useState(() => {
    try { return storedFilters() } catch { return null }
  })
  const [name, setName] = useState("")
  const [failed, setFailed] = useState(false)
  function update(shelf: string, remove: boolean) {
    try {
      const next = storedFilters().filter(item => item.name !== shelf)
      if (!remove) next.push({ name: shelf, params: filters })
      localStorage.setItem(key, JSON.stringify(next))
      setSaved(next)
      setName("")
      setFailed(false)
    } catch { setFailed(true) }
  }
  return <details open={expanded || undefined} className="iread-saved-filters">
    <summary>标签和动态书架</summary>
    {tags.isError && <QueryError title="标签加载失败" error={tags.error} onRetry={() => void tags.refetch()} />}
    <div className="iread-excerpts__header">
      {tags.data?.items.map(tag => <Button key={tag} asChild variant="ghost"><Link to={"/library?tag=" + encodeURIComponent(tag)}>#{tag}</Link></Button>)}
    </div>
    <p>仅本机保存时，新书匹配当前条件会自动显示。选择同步会将书架名称和筛选条件传到书库服务器，供其他设备访问。</p>
    {remote.isError && <QueryError title="无法读取已同步书架" error={remote.error} onRetry={() => void remote.refetch()} />}
    {sync.isError && <p role="alert">{sync.error.message}</p>}
    {remote.data?.items.map(item => <div key={item.id} className="iread-excerpts__header">
      <Button asChild variant="outline"><Link to={"/library?" + item.params}>已同步 · {item.name}</Link></Button>
      <Button variant="ghost" disabled={sync.isPending} onClick={() => sync.mutate({ id: item.id })}>移除已同步书架</Button>
    </div>)}
    {(!saved || failed) && <p role="alert">无法访问本机保存的书架，请检查浏览器存储权限。</p>}
    <form className="iread-excerpts__header" onSubmit={event => {
      event.preventDefault()
      if (name.trim() && saved && !saved.some(item => item.name === name.trim())) update(name.trim(), false)
    }}>
      <Input aria-label="动态书架名称" value={name} onChange={event => setName(event.target.value)} maxLength={60} />
      <Button disabled={!name.trim() || !saved || saved.some(item => item.name === name.trim())}>保存动态书架</Button>
    </form>
    {saved?.map(item => <div className="iread-excerpts__header" key={item.name}>
      <Button asChild variant="outline"><Link to={"/library?" + item.params}>{item.name}</Link></Button>
      {!remote.data?.items.some(other => other.name === item.name && other.params === item.params) &&
        <Button variant="ghost" disabled={sync.isPending || !remote.data} onClick={() => sync.mutate(item)}>同步这组条件</Button>}
      <Button variant="ghost" onClick={() => update(item.name, true)}>移除书架</Button>
    </div>)}
  </details>
}
