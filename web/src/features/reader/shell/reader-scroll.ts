/**
 * 阅读器滚动步长换算。
 *
 * 滚动模式下滚轮和方向键必须是“一点点”的小步长，翻屏键才是一屏；
 * 分页模式不消费像素值，由引擎统一折算成一页。这里保持纯函数，
 * 便于 Shell 与 EPUB 引擎共用同一套边界。
 */

/** 滚轮单次位移的最小值，避免触控板细小 delta 看起来没反应。 */
export const READER_WHEEL_MIN_STEP = 24
/** 滚轮单次位移的最大值，避免一次滚轮直接跳过一屏。 */
export const READER_WHEEL_MAX_STEP = 160
/** 方向键固定小步长的下限（CSS 像素）。 */
export const READER_ARROW_MIN_STEP = 48
/** 方向键固定小步长的上限（CSS 像素）。 */
export const READER_ARROW_MAX_STEP = 64
/** 翻屏键一屏占视口高度的比例。 */
export const READER_SCREEN_RATIO = 0.86
/** 翻屏键的最小位移，防止极小视口下原地不动。 */
export const READER_SCREEN_MIN_STEP = 120
/** 一行文本的近似高度，用于 deltaMode=DOM_DELTA_LINE 的换算。 */
const LINE_HEIGHT_PX = 16

function positiveHeight(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

/** 方向键/上下键的固定小步长：视口约 8%，夹在 48–64px。 */
export function readerArrowScrollStep(viewportHeight: number): number {
  const height = positiveHeight(viewportHeight)
  if (height === 0) {
    return READER_ARROW_MIN_STEP
  }
  return Math.min(
    READER_ARROW_MAX_STEP,
    Math.max(READER_ARROW_MIN_STEP, Math.round(height * 0.08)),
  )
}

/** 翻屏键（PageDown/PageUp/Space）的一屏步长：视口 86%，至少 120px。 */
export function readerScreenScrollStep(viewportHeight: number): number {
  return Math.max(
    READER_SCREEN_MIN_STEP,
    Math.round(positiveHeight(viewportHeight) * READER_SCREEN_RATIO),
  )
}

/**
 * 滚轮事件换算成像素：只做 deltaMode 单位换算，不做上下限约束。
 * deltaMode=1 是行（按 16px/行），deltaMode=2 是页（按视口高度）。
 */
export function readerWheelDeltaPixels(
  delta: number,
  deltaMode: number,
  viewportHeight: number,
): number {
  if (!Number.isFinite(delta) || delta === 0) {
    return 0
  }
  const height = positiveHeight(viewportHeight)
  const unit =
    deltaMode === 1 ? LINE_HEIGHT_PX : deltaMode === 2 ? height : 1
  const scaled = unit === 0 ? 0 : delta * unit
  return Number.isFinite(scaled) ? Math.round(scaled) : 0
}

/**
 * 滚轮单次位移：保留触控板/滚轮原生长度，按 deltaMode 换算成像素后
 * clamp 到 24–160px。方向由原 delta 的符号决定。
 */
export function readerWheelScrollStep(
  delta: number,
  deltaMode: number,
  viewportHeight: number,
): number {
  const scaled = readerWheelDeltaPixels(delta, deltaMode, viewportHeight)
  if (scaled === 0) {
    return 0
  }
  const magnitude = Math.min(
    READER_WHEEL_MAX_STEP,
    Math.max(READER_WHEEL_MIN_STEP, Math.abs(scaled)),
  )
  return Math.sign(scaled) * magnitude
}
