import { contrastRatio, hexToRgb, type RgbColor } from "@/features/appearance/color"

export function colorRgb(value: string | null): RgbColor | null {
  if (!value) return null
  const hex = hexToRgb(value)
  if (hex) return hex
  if (typeof document === "undefined" || !CSS.supports("color", value)) return null
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  if (!ctx) return null
  ctx.fillStyle = value
  ctx.fillRect(0, 0, 1, 1)
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
  return { r, g, b }
}

export function readingPalette(page: string, ink: string) {
  const style = typeof document === "undefined" ? null : getComputedStyle(document.documentElement)
  const paper = colorRgb(page)
  const text = colorRgb(ink)
  const resolve = (value: string) => value === page ? paper : value === ink ? text : colorRgb(value)
  const tone = (name: string) => style?.getPropertyValue("--iread-epub-" + name).trim() || ink
  const mix = (tint: string, base: string, amount: number) => {
    const a = resolve(tint)
    const b = resolve(base)
    if (!a || !b) return base
    const channel = (key: keyof RgbColor) => Math.round(a[key] * amount + b[key] * (1 - amount))
    const color = { r: channel("r"), g: channel("g"), b: channel("b") }
    if (base === ink && paper && contrastRatio(color, paper) < 4.5) return ink
    return "#" + [color.r, color.g, color.b].map(value => value.toString(16).padStart(2, "0")).join("")
  }
  return { mix, tone }
}
