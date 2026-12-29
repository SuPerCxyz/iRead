export const MIB = 2 ** 20
const key = "iread.offline-download-budget.v1"

export function downloadBudget() {
  const limit = Number(localStorage.getItem(key))
  return Number.isSafeInteger(limit) && limit > 0 ? limit : 0
}

export function setDownloadBudget(mib: number) {
  if (!Number.isSafeInteger(mib * MIB) || mib < 0 || !Number.isInteger(mib)) throw new Error("请填写非负整数。")
  if (mib) localStorage.setItem(key, String(mib * MIB))
  else localStorage.removeItem(key)
}

export function checkDownloadBudget(limit: number, existing: number, addition: number) {
  if (limit && existing + addition > limit) {
    throw new Error("已超过本机下载预算。请在已下载中提高预算或选择清理副本。")
  }
}
