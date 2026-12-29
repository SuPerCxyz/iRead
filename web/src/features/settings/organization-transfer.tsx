import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { libraryQueryKeys } from "@/features/library/query-keys"
import { apiGet, apiPost, isRecord } from "@/lib/api"

const maxTransferBytes = 16 * 2 ** 20
const path = "/api/v1/library/organization"
interface Summary { matched: number; unmatched: number; addedTags: number; addedFavorites: number }
interface Transfer { version: 1; items: unknown[] }

function summary(value: Summary) {
  return `匹配 ${value.matched} 本，跳过 ${value.unmatched} 本，新增标签 ${value.addedTags} 项、收藏 ${value.addedFavorites} 本。`
}

export function OrganizationTransfer() {
  const [preview, setPreview] = useState<{ file: Transfer; result: Summary } | null>(null)
  const client = useQueryClient()
  const action = useMutation({
    mutationFn: async (task: File | "export" | "apply") => {
      if (task === "export") {
        const data = await apiGet<Transfer>(path)
        const link = document.createElement("a")
        link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }))
        link.download = "iread-organization.json"
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)
        const tagCount = data.items.reduce<number>((total, item) =>
          total + (isRecord(item) && Array.isArray(item.tags) ? item.tags.length : 0), 0)
        if (data.items.length > 50_000 || tagCount > 100_000 ||
            new Blob([JSON.stringify({ ...data, apply: false })]).size > maxTransferBytes) {
          return "已导出全部数据。文件超过单次导入上限，请按书籍拆分后再导入（每份最多 16 MiB、5 万本和 10 万项标签）。"
        }
        return `已生成 ${data.items.length} 本图书的整理数据。`
      }
      if (task === "apply") {
        if (!preview) throw new Error("请重新预览文件。")
        const result = await apiPost<Summary>(path, { ...preview.file, apply: true })
        setPreview(null)
        await client.invalidateQueries({ queryKey: libraryQueryKeys.root })
        return "已导入。" + summary(result)
      }
      setPreview(null)
      if (task.size > maxTransferBytes) throw new Error("整理数据不能超过 16 MiB。")
      const source: unknown = JSON.parse(await task.text().catch(() => "null"))
      if (!isRecord(source) || source.version !== 1 || !Array.isArray(source.items)) throw new Error("文件无效，请选择导出的整理数据。")
      const file: Transfer = { version: 1, items: source.items }
      const result = await apiPost<Summary>(path, { ...file, apply: false })
      setPreview({ file, result })
      return ""
    },
  })
  return <section className="iread-settings-section">
    <h3 className="iread-settings-section__title">迁移标签与收藏</h3>
    <p>导出书名、文件哈希、标签与收藏，不含原件、回收站或阅读记录。导入按相同原件匹配，仅补充标签与收藏，不覆盖书目。</p>
    <Button variant="outline" disabled={action.isPending} onClick={() => action.mutate("export")}>导出整理数据</Button>
    <label>选择整理数据预览
      <Input type="file" accept="application/json,.json" disabled={action.isPending} onChange={event => {
        const selected = event.currentTarget.files?.[0]
        event.currentTarget.value = ""
        if (selected) action.mutate(selected)
      }} />
    </label>
    {action.isPending && <p role="status">正在处理整理数据…</p>}
    {action.isError && <p role="alert">{action.error instanceof SyntaxError ? "文件不是有效的 JSON。" : action.error.message}</p>}
    {action.data && <p role="status">{action.data}</p>}
    {preview && <div className="iread-excerpts__header">
      <p role="status">预览 · {summary(preview.result)}</p>
      <Button disabled={action.isPending || !(preview.result.addedTags || preview.result.addedFavorites)}
        onClick={() => action.mutate("apply")}>确认导入</Button>
      <Button variant="ghost" disabled={action.isPending} onClick={() => setPreview(null)}>取消导入</Button>
    </div>}
  </section>
}
