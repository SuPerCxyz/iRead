import { Button } from "@/components/ui/button"
import { useInstalledPwa } from "@/pwa/install-mode"
import { Switch } from "@/components/ui/switch"
import { Badge } from "@/components/ui/badge"
import { ReaderSlider } from "@/features/reader/shell/reader-slider"
import { formatSettingValue, readSettingValue } from "@/features/reader/shell/settings-model"
import { fields } from "./layout"
import type { Preferences } from "./model"

export function NovelSettings({ draft, global, values, set, save, busy, allowSave, clean, setClean }: {
  clean: boolean; setClean: (clean: boolean) => void
  draft: Preferences["value"]; values: Record<string, string | number>; global?: Record<string, unknown>
  set: (next: Preferences["value"]) => void; save: () => void; busy: boolean; allowSave: boolean
}) {
  const installed = useInstalledPwa()
  return <fieldset className="iread-novel-options" disabled={busy}>
    <div className="iread-reader-settings__field">
      <div className="iread-reader-settings__field-head">
        <label htmlFor="novel-clean" data-slot="field-label">智能净化</label>
        <Switch id="novel-clean" checked={clean} onCheckedChange={setClean} aria-describedby="novel-clean-help" />
      </div>
      <p id="novel-clean-help">仅本机当前账号的这本书。关闭可查看原文分段与空格，文本替换和简繁转换仍生效。</p>
    </div>
    {fields.map(field => {
      const value = values[field.key]
      const change = (v: string | number) => set({ ...draft, reflow: { ...draft.reflow, [field.key]: v } })
      return <div key={field.key} className="iread-reader-settings__field">
        <div className="iread-reader-settings__field-head">
          <label data-slot="field-label" htmlFor={"novel-" + field.key}>{field.label}
            {installed && field.control === "slider" && <span aria-hidden="true" className="iread-reader-settings__value">{formatSettingValue(field, value)}</span>}
          </label>
          <Badge variant="outline" data-source="novel">{draft.reflow?.[field.key] !== undefined ? "本书"
            : readSettingValue(global, "reflow", field.key) === undefined ? "内置" : "全局"}</Badge>
        </div>
        {field.control === "slider" ? <div className="iread-reader-settings__control">
          <ReaderSlider id={"novel-" + field.key} aria-label={field.label} min={field.min} max={field.max} step={field.step}
            value={[Number(value)]} onValueChange={([v]) => change(v)} />
          {!installed && <span className="iread-reader-settings__value">{formatSettingValue(field, value)}</span>}
        </div> : <select id={"novel-" + field.key} value={value} onChange={event => change(event.target.value)}>
          {field.options?.map(option => <option key={option.value} value={option.value}>
            {option.value === "publisher" ? "默认字体" : option.label}</option>)}
        </select>}
      </div>
    })}
    <label>简繁转换<select value={draft.conversion ?? "original"}
      onChange={event => set({ ...draft, conversion: event.target.value as Preferences["value"]["conversion"] })}>
      <option value="original">原文</option><option value="cn">简体</option><option value="t">繁体</option>
    </select></label>
    <label>文本替换<textarea rows={4} maxLength={6000} value={draft.replacements ?? ""}
      onChange={event => set({ ...draft, replacements: event.target.value })} placeholder="原文=>替换文字" /></label>
    <p>每行一条，最多 32 条。留空替换文字可移除匹配内容。仅作用于显示，先替换再转换简繁。</p>
    <div className="iread-novel-row">
      <Button disabled={!allowSave} onClick={save}>保存设置</Button>
      <Button variant="outline" onClick={() => set({ ...draft, reflow: {} })}>恢复全局排版</Button>
    </div>
  </fieldset>
}
