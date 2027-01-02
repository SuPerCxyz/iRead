import { useState } from "react"
import { Button } from "@/components/ui/button"
import { defaults, modules, savePaper, usePaper, type Paper } from "./paper"
export function PaperSettings() {
  const prefs = usePaper()
  const [p, edit] = useState(prefs)
  const [message, report] = useState("")
  function patch(value: Partial<Paper>) {
    report("")
    edit({ ...p, ...value })
  }
  function save(value: Paper) {
    try {
      savePaper(value)
      edit(value)
      report("已在本机保存")
    } catch {
      report("本机存储不可用，请检查可用空间")
    }
  }
  return (
    <section className="iread-hub">
      <h2>书房外观与首页</h2>
      <p>以下设置保存在本机。定时切换启用时，按本机时间覆盖全站明暗模式。</p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (p.schedule && p.start === p.end) {
            report("起止时间不能相同")
            return
          }
          save({ ...p, name: p.name.trim() || "iRead" })
        }}
      >
        <label>
          站点名称
          <input value={p.name} maxLength={28} onChange={(e) => patch({ name: e.target.value })} />
        </label>
        <label>
          侧栏和标签页图标
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (!file) return
              if (file.size > 2 ** 18 || !/^image\/(png|jpeg|webp)$/.test(file.type)) {
                report("请选择 256 KiB 以内的 PNG、JPEG 或 WebP 图片")
                return
              }
              const reader = new FileReader()
              reader.onload = () => {
                edit((value) => ({ ...value, icon: String(reader.result) }))
                report("图标已选择，请保存")
              }
              reader.onerror = () => report("无法读取图标")
              reader.readAsDataURL(file)
            }}
          />
        </label>
        {p.icon && (
          <Button type="button" variant="ghost" onClick={() => patch({ icon: "" })}>
            还原图标
          </Button>
        )}
        <label>
          无图封面
          <select value={p.template} onChange={(e) => patch({ template: e.target.value })}>
            <option value="classic">几何构成</option>
            <option value="ink">东方书卷</option>
            <option value="type">极简排版</option>
            <option value="journal">期刊</option>
          </select>
        </label>
        <label>
          最近添加数量
          <select value={p.count} onChange={(e) => patch({ count: Number(e.target.value) })}>
            {[0, 4, 8, 12].map((n) => (
              <option key={n} value={n}>
                {n || "自动"}
              </option>
            ))}
          </select>
        </label>
        <div className="iread-hub-row">
          {(["spine", "tint", "grain", "schedule"] as const).map((k, i) => (
            <label className="iread-paper-check" key={k}>
              <input type="checkbox" checked={p[k]} onChange={(e) => patch({ [k]: e.target.checked })} />
              {["书脊质感", "封面取色", "阅读器纸纹", "定时明暗"][i]}
            </label>
          ))}
        </div>
        {p.schedule && (
          <>
            <label>
              进入深色
              <input
                type="time"
                required
                value={p.start}
                onChange={(e) => patch({ start: e.target.value })}
              />
            </label>
            <label>
              恢复浅色
              <input type="time" required value={p.end} onChange={(e) => patch({ end: e.target.value })} />
            </label>
          </>
        )}
        <fieldset className="iread-hub">
          <legend>首页模块</legend>
          {p.order.map((id, i) => (
            <div key={id} className="iread-hub-row">
              <label className="iread-paper-check">
                <input
                  type="checkbox"
                  checked={!p.hidden.includes(id)}
                  onChange={(e) =>
                    patch({ hidden: e.target.checked ? p.hidden.filter((v) => v !== id) : [...p.hidden, id] })
                  }
                />
                {modules[id]}
              </label>
              {[-1, 1].map((d) => (
                <Button
                  key={d}
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={!p.order[i + d]}
                  aria-label={modules[id] + (d < 0 ? "上移" : "下移")}
                  onClick={() => {
                    const order = p.order.slice()
                    order.splice(i, 1)
                    order.splice(i + d, 0, id)
                    patch({ order })
                  }}
                >
                  {d < 0 ? "上移" : "下移"}
                </Button>
              ))}
            </div>
          ))}
        </fieldset>
        <Button disabled={p.hidden.length >= p.order.length}>保存书房外观</Button>
        <Button type="button" variant="outline" onClick={() => save(defaults)}>
          恢复默认
        </Button>
        <span role="status">{message}</span>
      </form>
    </section>
  )
}
