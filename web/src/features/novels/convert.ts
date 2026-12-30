import type { ConverterFunction } from "opencc-js/core"

const tables = new Map<string, Promise<ConverterFunction>>()
const files = {
  cn: () => import("./opencc-simplified"),
  t: () => import("./opencc-traditional"),
}

export async function converter(locale: "cn" | "t") {
  const current = tables.get(locale)
  if (current) return current
  const task = files[locale]().then(module => module.create()).catch(() => {
    tables.delete(locale)
    throw Error("字典未加载，请联网重试或使用原文。")
  })
  tables.set(locale, task)
  return task
}
