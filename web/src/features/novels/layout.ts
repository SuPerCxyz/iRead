import { readSettingValue, READER_SETTING_GROUPS } from "@/features/reader/shell/settings-model"
import type { Preferences } from "./model"

export const fields = READER_SETTING_GROUPS.find(group => group.id === "reflow")!.fields.filter(field =>
  field.control === "slider" || ["theme", "fontFamily", "align", "maxWidth"].includes(field.key))

// 网络小说没有随书样式。缺少覆写时给中文正文明确分段，显式 0 保留。
const novelDefaults: Record<string, number> = { paragraphSpacing: 0.4, textIndent: 2 }

export function layoutValues(prefs: Preferences["value"], global: Record<string, unknown> | undefined, mobilePwa: boolean) {
  const values: Record<string, string | number> = {}
  for (const field of fields) {
    const input = prefs.reflow?.[field.key] ?? readSettingValue(global, "reflow", field.key)
    const fallback = mobilePwa && field.key === "verticalMargin" ? 2 : novelDefaults[field.key] ?? field.defaultValue
    const valid = field.control === "slider"
      ? typeof input === "number" && input >= (field.min ?? 0) && input <= (field.max ?? 100)
      : field.options?.some(option => option.value === String(input))
    values[field.key] = valid && (typeof input === "string" || typeof input === "number") ? input : typeof fallback === 'number' ? fallback : String(fallback)
  }
  return values
}
