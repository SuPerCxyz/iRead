import { Button } from "@/components/ui/button"
import { formatByteSize } from "@/features/library/types"

import { supportsOfflineBooks } from "./access"
import type { useOfflineCatalog } from "./downloads"

export function OfflineDownloadUsage({ catalog }: { catalog: ReturnType<typeof useOfflineCatalog> }) {
  const { generation, query, bytes } = catalog
  if (!supportsOfflineBooks()) return <p>整本离线需要 HTTPS 或 localhost 的受信地址。当前地址仍可在线阅读。</p>
  if (generation === null) return <p>请联网登录管理员以准备本机图书。</p>
  if (query.isError) return <p role="alert">无法读取本机下载占用。{" "}
    <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>重试</Button>
  </p>
  if (bytes === undefined) return <p role="status">正在检查本机图书…</p>

  return <p role="status" data-offline-usage-bytes={bytes}>本机下载占用 {formatByteSize(bytes)}</p>
}
