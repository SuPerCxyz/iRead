import {
  defineConfig,
  minimal2023Preset,
} from "@vite-pwa/assets-generator/config"

const iconBackground = "#f7f1e7"

const preset = {
  ...minimal2023Preset,
  png: { quality: undefined, palette: false },
  maskable: {
    ...minimal2023Preset.maskable,
    // 图案方框完整落在中心半径为图标尺寸 40% 的安全圆内。
    padding: 0.44,
    resizeOptions: { background: iconBackground },
  },
  apple: {
    ...minimal2023Preset.apple,
    padding: 0.16,
    resizeOptions: { background: iconBackground },
  },
}

export default defineConfig({
  headLinkOptions: { preset: "2023" },
  preset,
  images: ["public/iread-icon.svg"],
})
