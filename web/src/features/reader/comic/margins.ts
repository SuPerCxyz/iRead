export interface Margins { left: number; top: number; right: number; bottom: number }

// 缩略采样只判断四周连续的近白或透明空白。留两像素缓冲，不裁空页、暗色页和大幅留白。
export function detectWhiteMargins(data: Uint8ClampedArray, width: number, height: number): Margins | null {
  let x1 = width, x2 = -1, y1 = height, y2 = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      if (data[i + 3] < 8 || Math.min(data[i], data[i + 1], data[i + 2]) >= 245) continue
      x1 = Math.min(x, x1)
      x2 = Math.max(x, x2)
      y1 = Math.min(y, y1)
      y2 = Math.max(y, y2)
    }
  }
  if (x2 < 0 || y2 < 0) return null
  const fraction = (gap: number, axis: number) => gap > axis / 4 ? 0 : Math.max(0, gap - 2) / axis
  const margins = {
    left: fraction(x1, width), right: fraction(width - x2 - 1, width),
    top: fraction(y1, height), bottom: fraction(height - y2 - 1, height),
  }
  return Object.values(margins).some(Boolean) ? margins : null
}

export function measureMargins(image: HTMLImageElement) {
  const canvas = document.createElement("canvas")
  const width = canvas.width = Math.min(256, image.naturalWidth)
  const height = canvas.height = Math.min(256, image.naturalHeight)
  try {
    const context = canvas.getContext("2d")
    if (!context || !width || !height) return null
    context.drawImage(image, 0, 0, width, height)
    return detectWhiteMargins(context.getImageData(0, 0, width, height).data, width, height)
  } catch { return null }
  finally { canvas.width = canvas.height = 0 }
}

function normalized(value: number) {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0
}

// pageOffset 始终以原图为坐标，切换裁边、旋转或更换设备时按新布局换算。
export function originalOffset(display: number, margins?: Margins | null) {
  if (!margins) return normalized(display)
  return normalized(margins.top + normalized(display) * (1 - margins.top - margins.bottom))
}

export function displayOffset(original: number, margins?: Margins | null) {
  if (!margins) return normalized(original)
  return normalized((original - margins.top) / (1 - margins.top - margins.bottom))
}
