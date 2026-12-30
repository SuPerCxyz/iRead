export function proportion(value: number) {
  return Math.max(0, Math.min(1, value))
}

export function scrollThumb(height: number, visible: number, value: number) {
  // 保证百分比能放入滑块，即使接近整屏也保留一段拖动距离。
  const length = Math.min(height * 0.8, Math.max(52, height * proportion(visible)))
  const travel = height - length
  return { length, travel, top: travel * proportion(value) }
}

export function scrollPosition(key: string, current: number, visible: number) {
  const page = visible / Math.max(0.001, 1 - visible)
  switch (key) {
    case "Home": return 0
    case "End": return 1
    case "ArrowUp": return proportion(current - 0.01)
    case "ArrowDown": return proportion(current + 0.01)
    case "PageUp": return proportion(current - page)
    case "PageDown": return proportion(current + page)
    default: return null
  }
}
