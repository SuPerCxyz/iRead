import { readFileSync } from "node:fs"
import { fileURLToPath, URL } from "node:url"

import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { VitePWA } from "vite-plugin-pwa"

const src = fileURLToPath(new URL("./src", import.meta.url))
const buildId = process.env.IREAD_BUILD_ID ?? "dev"
const devApiTarget =
  process.env.IREAD_DEV_API || "http://127.0.0.1:8082"

export default defineConfig({
  define: {
    __IREAD_BUILD_ID__: JSON.stringify(buildId),
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react-runtime", test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/, includeDependenciesRecursively: false },
            { name: "pdf-core", test: /[\\/](pdfjs-dist[\\/]legacy[\\/]build[\\/]pdf\.mjs|pdf[\\/]pdfjs-compat\.ts)$/, includeDependenciesRecursively: false },
          ],
        },
      },
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "iread-reader-licenses",
      apply: "build",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "licenses/foliate-js.txt",
          source: readFileSync(new URL("./src/vendor/foliate-js/LICENSE", import.meta.url)),
        })
        this.emitFile({
          type: "asset",
          fileName: "licenses/opencc-js.txt",
          source: ["LICENSE", "THIRD_PARTY_LICENSES.md"]
            .map(name => readFileSync(new URL("./node_modules/opencc-js/" + name, import.meta.url), "utf8"))
            .join("\n"),
        })
      },
    },
    VitePWA({
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      registerType: "prompt",
      injectRegister: false,
      manifestFilename: "manifest.webmanifest",
      includeManifestIcons: false,
      manifest: {
        id: "/",
        name: "iRead",
        short_name: "iRead",
        description: "本机优先的个人阅读库。",
        lang: "zh-CN",
        start_url: "/",
        scope: "/",
        display: "standalone",
        // 启动画布使用默认珠光白，实际页面按本机镜像和系统配色同步。
        theme_color: "#fcfcfd",
        background_color: "#fcfcfd",
        icons: [
          {
            src: "/pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "/pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "/maskable-icon-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      injectManifest: {
        rollupFormat: "iife",
        globPatterns: [
          "**/*.{js,mjs,css,html,ico,png,svg,bcmap,ttf,pfb,wasm,icc}",
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  resolve: {
    alias: [
      {
        find: "@/registry/new-york-v4/ui",
        replacement: fileURLToPath(new URL("./src/components/ui", import.meta.url)),
      },
      {
        find: "@/registry/new-york-v4/hooks",
        replacement: fileURLToPath(new URL("./src/hooks", import.meta.url)),
      },
      {
        find: "@/registry/new-york-v4/lib",
        replacement: fileURLToPath(new URL("./src/lib", import.meta.url)),
      },
      { find: "@", replacement: src },
    ],
  },
  server: {
    proxy: {
      "/api": devApiTarget,
      "/healthz": devApiTarget,
    },
  },
})
