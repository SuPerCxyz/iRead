/** 非安全上下文中的局域网部署仍可通过用户直接触发的复制操作写入剪贴板。 */
export async function copyReaderText(text: string): Promise<boolean> {
  try {
    if (typeof navigator.clipboard?.writeText === "function") {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 浏览器策略拒绝 Clipboard API 时，尝试原生复制命令。
  }

  const focus = document.activeElement
  const selection = document.getSelection()
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange()) : []
  const area = document.createElement("textarea")
  area.value = text
  area.readOnly = true
  area.className = "iread-reader-copy-clipboard"
  document.body.append(area)
  try {
    area.select()
    return document.execCommand("copy")
  } catch {
    return false
  } finally {
    area.remove()
    if (focus instanceof HTMLElement) focus.focus({ preventScroll: true })
    selection?.removeAllRanges()
    for (const range of ranges) selection?.addRange(range)
  }
}
