import { useDraftProtection } from "./use-draft-protection"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { QueryError } from "@/features/library/components/query-error"
import { describeApiError } from "@/features/library/errors"
import { AlertDialogConfirm } from "@/features/library/shelves/confirm-dialog"
import { apiGet, apiPost, apiRequest } from "@/lib/api"

import { DeviceExchange } from "./device-exchange"

type Kind = "opds" | "koreader" | "kobo" | "kobo-sync"
const channels = { opds: "OPDS", koreader: "KOReader", kobo: "Kobo", "kobo-sync": "Kobo 原生同步" }
interface Device {
  kind: Kind
  expiresAt?: string
  id: string
  name: string
  createdAt: string
}

const path = "/api/v1/devices"

export function OpdsDevices() {
  const [kind, setKind] = useState<Exclude<Kind, "kobo">>("opds")
  const devices = useQuery({
    queryKey: ["account", "devices"],
    queryFn: ({ signal }) => apiGet<{ items: Device[] }>(path, signal),
    gcTime: 0,
    retry: false,
  })
  const [name, setName] = useState("")
  const [credential, setCredential] = useState<(Device & { password: string; endpoint?: string }) | null>(null)
  const [target, setTarget] = useState<Device | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState("")
  useDraftProtection(!!credential || !!name.trim())
  async function update(revoke?: Device) {
    setBusy(true)
    setError(null)
    setMessage("")
    try {
      if (revoke) {
        await apiRequest<void>(path + "/" + encodeURIComponent(revoke.id), { method: "DELETE" })
        if (credential?.id === revoke.id) setCredential(null)
        setTarget(null)
        setMessage("已撤销设备授权。")
      } else {
        // 密码仅保留在当前组件内，避免进入查询缓存或持久化存储。
        setCredential(await apiPost<Device & { password: string; endpoint?: string }>(path, { name: name.trim(), kind }))
        setName("")
      }
      await devices.refetch()
    } catch (cause) {
      setError(describeApiError(cause, { fallback: "设备授权操作失败，请刷新列表核对。" }))
    } finally {
      setBusy(false)
    }
  }
  return <section className="iread-settings-section" aria-labelledby="opds-title">
    <h3 id="opds-title" className="iread-settings-section__title">阅读设备</h3>
    <div className="iread-excerpts__header" role="group" aria-label="设备类型">
      {(["opds", "koreader", "kobo-sync"] as const).map(option => <Button key={option} variant="outline" aria-pressed={kind === option}
        disabled={busy || !!credential} onClick={() => setKind(option)}>{channels[option]}</Button>)}
    </div>
    {kind === "opds" ? <>
    <p>目录地址 <code>{location.origin}/opds</code></p>
    <p>使用 HTTP Basic 认证。授权设备可浏览、下载所有非私密书籍。内容离线模式下暂停访问。请通过 HTTPS 连接。</p>
    </> : kind === "kobo-sync" ? <>
      <p>先备份 Kobo eReader.conf，再把 [OneStoreServices] 中的 api_endpoint 设为下方授权地址。此设置改变设备的同步服务器。停止使用时，请撤销授权并还原原有配置。</p>
      <p>仅同步未设为私密的 EPUB 原件，不转接官方商店。设备阅读位置单独保存，不覆盖 iRead 进度。</p>
      <p>需 HTTPS。地址包含设备密钥，请勿分享或保存至访问日志。下载到设备的文件在撤销后仍会保留。</p>
    </> : <>
      <p>同步服务器 <code>{location.origin}/kosync</code></p>
      <p>在 KOReader 进度同步插件设置自定义服务器后，用新凭据登录。请勿注册。设备位置单独保存，供比对，不会自动替换 iRead 进度。</p>
    </>}
    <p>可在图书详情生成 Kobo 浏览器取书码。请勿分享密码或取书码。</p>
    <form className="iread-settings-section" onSubmit={event => {
      event.preventDefault()
      if (name.trim() && !busy && !credential) void update()
    }}>
      <Input aria-label="阅读设备名称" value={name} maxLength={100} placeholder="例如，客厅墨水屏"
        disabled={busy || !!credential} onChange={event => setName(event.target.value)} />
      <Button type="submit" disabled={busy || !name.trim() || !!credential}>授权阅读设备</Button>
    </form>
    {credential?.endpoint ? <div role="status">
      <strong>请立即保存，地址只显示一次。</strong>
      <p><code className="iread-device-secret" aria-label="Kobo 同步地址">{credential.endpoint}</code></p>
      <Button variant="outline" onClick={() => setCredential(null)}>已保存，隐藏地址</Button>
    </div> : credential && <div role="status">
      <strong>请立即保存，密码只显示一次。</strong>
      <p>用户名 <code aria-label={channels[kind] + " 用户名"}>{credential.id}</code></p>
      <p>密码 <code aria-label={channels[kind] + " 密码"}>{credential.password}</code></p>
      <Button variant="outline" onClick={() => setCredential(null)}>已保存，隐藏密码</Button>
    </div>}
    {error && !target && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {devices.isPending && <p role="status">正在读取阅读设备…</p>}
    {devices.isSuccess && !devices.data.items.length && <p>尚未授权阅读设备。</p>}
    {devices.isError && <QueryError title="无法读取阅读设备" error={devices.error} onRetry={() => void devices.refetch()} />}
    <ul className="iread-offline-library__list">
      {devices.data?.items.map(device => <li key={device.id}>
        <div><strong>{device.name}</strong><p>{channels[device.kind] ?? "OPDS"} · {new Date(device.createdAt).toLocaleString()} · {device.id}</p>
          {device.expiresAt && <p>到期时间 {new Date(device.expiresAt).toLocaleString()}</p>}
          {device.kind === "koreader" && <DeviceProgress id={device.id} />}
        </div>
        <Button variant="outline" disabled={busy} onClick={() => { setError(null); setTarget(device) }}>撤销授权</Button>
      </li>)}
    </ul>
    <AlertDialogConfirm open={!!target} title="撤销设备授权？" confirmLabel="确认撤销授权"
      description={target?.kind === "koreader" ? `“${target.name}” 将停止同步，并永久删除这份授权对应的所有设备进度。iRead 阅读进度不变。`
        : target?.kind === "kobo-sync" ? "此设备的授权地址将失效，并删除该设备配送记录及最后由它写入的 Kobo 状态。请还原 Kobo 服务器配置。iRead 位置和设备上已下载的原件保留。"
        : target?.kind === "kobo" ? "取书码将失效。已领取的文件仍保留在设备上。"
          : `“${target?.name}” 将无法继续访问 OPDS 书库，之前下载的文件仍保留在该设备。`}
      busy={busy} error={error} onOpenChange={open => { if (!open && !busy) { setTarget(null); setError(null) } }}
      onConfirm={() => { if (target) void update(target) }} />
  </section>
}

interface Position {
  document: string
  progress: string | number
  percentage: number
  device: string
  timestamp: number
}

function DeviceProgress({ id }: { id: string }) {
  const query = useQuery({
    queryKey: ["device-progress", id],
    enabled: false,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) => apiGet<{ items: Position[] }>(path + "/" + encodeURIComponent(id) + "/progress", signal),
  })
  return <>
    <Button variant="ghost" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
      {query.isFetching ? "读取中…" : "查看设备进度"}
    </Button>
    {query.isError && <p role="alert">暂时无法读取进度，请重试。</p>}
    {query.isSuccess && query.data.items.length === 0 && <p>尚无已同步的位置。</p>}
    {query.data?.items.map(item => <div key={item.document}><p>{item.device} · {Math.round(item.percentage * 100)}% ·
      {new Date(item.timestamp * 1000).toLocaleString()} · {item.document} · {item.progress}</p>
      <DeviceExchange id={id} document={item.document} refresh={() => query.refetch()} />
    </div>)}
  </>
}

export function KoboDelivery({ bookId, title }: { bookId: string; title: string }) {
  const client = useQueryClient()
  const [code, setCode] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  useDraftProtection(!!code)
  async function create() {
    setBusy(true)
    setError("")
    try {
      const reply = await apiPost<{ password: string }>(path, { name: ("Kobo · " + title).slice(0, 98), kind: "kobo", bookId })
      setCode(reply.password)
      void client.invalidateQueries({ queryKey: ["account", "devices"] })
    } catch (cause) {
      setError(describeApiError(cause, { fallback: "无法创建取书码，请检查隐私设置和书籍状态。" }))
    } finally {
      setBusy(false)
    }
  }
  return <section className="iread-settings-section">
    <h3 className="iread-settings-section__title">Kobo 浏览器取书</h3>
    <p>在设备浏览器访问 <code>{location.origin}/kobo</code>，输入一次性取书码下载本书原件。取书码 15 分钟内有效，可在账号与登录中撤销。</p>
    {code ? <div role="status">
      <code aria-label="Kobo 取书码">{code}</code>
      <Button variant="ghost" onClick={() => setCode(null)}>隐藏取书码</Button>
    </div> : <Button disabled={busy} variant="outline" onClick={() => void create()}>生成一次性取书码</Button>}
    {error && <p role="alert">{error}</p>}
  </section>
}
