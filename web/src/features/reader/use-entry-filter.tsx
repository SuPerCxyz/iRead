import { useLocation, useSearchParams } from "react-router-dom"
import { colorOptions, markColors } from "./reading-tools"

const entryTypes = { highlight: "划线", note: "笔记", saved: "收藏", chapter: "章节" }
export function useEntryFilter() {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const filter = {
    type: Object.keys(entryTypes).find(type => params.get("type") === type) ?? "",
    color: colorOptions.find(color => params.get("color") === color) ?? "",
  }
  const group = params.get("group") === "chapter" ? "chapter" : "date"
  function select(key: string, value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true, preventScrollReset: true, state: location.state })
  }
  const controls = (
    <div className="iread-entry-filters" role="group" aria-label="书摘筛选">
      <label>类型<select value={filter.type} onChange={event => select("type", event.target.value)}>
        <option value="">全部类型</option>
        {Object.entries(entryTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>颜色<select value={filter.color} onChange={event => select("color", event.target.value)}>
        <option value="">全部颜色</option>
        {colorOptions.map(color => <option key={color} value={color}>{markColors[color]}</option>)}
      </select></label>
      <label>分组<select value={group} onChange={event => select("group", event.target.value)}>
        <option value="date">按日期</option><option value="chapter">按章节</option>
      </select></label>
    </div>
  )
  return { controls, filter, group, filtered: !!(filter.color || filter.type) }
}
