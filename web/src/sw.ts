/// <reference lib="webworker" />

import { clientsClaim } from "workbox-core"
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  PrecacheController,
  precacheAndRoute,
  type PrecacheEntry,
} from "workbox-precaching"
import { registerRoute } from "workbox-routing"

import { isShellPath } from "@/lib/path"
import { readerAssetGroup, type ReaderAssets } from "@/pwa/reader-assets"
import { pdfWorkerPrecacheURL } from "@/pwa/pdf-worker-cache"

declare const __IREAD_BUILD_ID__: string

declare let self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<PrecacheEntry | string>
  __IREAD_BUILD_ID__: string
}

// 仅用于让不同构建的 sw.js 字节不同，便于更新检测；不参与运行时逻辑。
self.__IREAD_BUILD_ID__ = __IREAD_BUILD_ID__

clientsClaim()
cleanupOutdatedCaches()

// Range 请求必须在 precache 之前直通网络，不能缓存或改写 206 响应。
registerRoute(
  ({ request }) => request.headers.has("range"),
  ({ request }) => fetch(request),
)

// 将格式专用静态文件从首装清单分离。使用 Workbox 的 revision 键，升级期间两版可共存。
const manifest = self.__WB_MANIFEST
const groups: ReaderAssets[] = ["pdf", "epub", "comic"]
const readers = new Map<ReaderAssets, PrecacheController>()
function groupOf(entry: PrecacheEntry | string) {
  return readerAssetGroup(new URL(typeof entry === "string" ? entry : entry.url, self.location.href).pathname)
}
for (const group of groups) {
  const reader = new PrecacheController({ cacheName: "iread-reader-" + group })
  reader.addToCacheList(manifest.filter(entry => groupOf(entry) === group))
  readers.set(group, reader)
}

// 简繁字典按用户选择加载，不随应用壳下载。
precacheAndRoute(manifest.filter(entry => !groupOf(entry) &&
  !/\/(?:opencc-simplified|opencc-traditional|STPhrases)-[\w-]+\.js$/.test(typeof entry === "string" ? entry : entry.url)))

registerRoute(
  ({ url }) => {
    const group = readerAssetGroup(url.pathname)
    if (url.origin !== self.location.origin || !group) return false
    const reader = readers.get(group)!
    const entry = url.search
      ? pdfWorkerPrecacheURL(url, self.location.origin, key => reader.getCacheKeyForURL(key))
      : reader.getCacheKeyForURL(url.href) ? url.href : null
    return entry ? [group, entry] : false
  },
  async ({ params, request }) => {
    if (!Array.isArray(params)) return fetch(request)
    const cached = await readers.get(params[0] as ReaderAssets)?.matchPrecache(params[1])
    // 兼容 worker 必须保留原始请求的 src 查询参数。
    return cached ? new Response(cached.body, cached) : fetch(request)
  },
)

// 旧版应用将所有引擎放入同一个 precache。升级这种安装时保留既有离线书包可读性。
self.addEventListener("install", event => {
  if (!self.registration.active) return
  event.waitUntil((async () => {
    const names = await caches.keys()
    const legacy = (await Promise.all(names.filter(name => name.startsWith("workbox-precache-")).map(async name => {
      const keys = await (await caches.open(name)).keys()
      return keys.some(key => new URL(key.url).pathname.startsWith("/pdfjs/"))
    }))).some(Boolean)
    for (const [group, reader] of readers) {
      const cacheName = "iread-reader-" + group
      if (legacy || (names.includes(cacheName) && (await (await caches.open(cacheName)).keys()).length)) {
        await reader.install(event)
      }
    }
  })())
})
self.addEventListener("activate", event => {
  for (const reader of readers.values()) void reader.activate(event)
})
// Workbox 仅在 install 事件执行预缓存写入，用户主动下载时需要显式保存同一 revision 键。
async function prepareGroup(reader: PrecacheController) {
  const cache = await caches.open(reader.strategy.cacheName)
  const entries = [...reader.getURLsToCacheKeys()]
  if (!entries.length) throw new Error("缺少阅读组件")
  let cursor = 0
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (cursor < entries.length) {
      const [url, key] = entries[cursor++]
      if (await cache.match(key)) continue
      const response = await fetch(url, { cache: url === key ? "default" : "reload", redirect: "error" })
      if (!response.ok || response.status !== 200) throw new Error("无法下载阅读组件")
      await cache.put(key, response)
    }
  }))
  const saved = new Set((await cache.keys()).map(request => request.url))
  if (!entries.every(([, key]) => saved.has(key))) throw new Error("阅读组件不完整")
}
self.addEventListener("message", event => {
  if (event.data?.type !== "PREPARE_READER" || !event.ports[0]) return
  const reader = readers.get(event.data.group)
  if (!reader) return
  event.waitUntil(prepareGroup(reader).then(
    () => event.ports[0].postMessage(true),
    () => event.ports[0].postMessage(false),
  ))
})

// 只为已知客户端导航路由提供 index.html fallback。
// 用 pathname 判断，支持查询字符串与尾斜杠；未知路径不进入该路由。
registerRoute(
  ({ request, url }) =>
    request.mode === "navigate" && isShellPath(url.pathname),
  createHandlerBoundToURL("index.html"),
)

// 新 SW 只在用户点击“立即更新”后收到该消息；绝不自动 skipWaiting。
self.addEventListener("message", (event: ExtendableMessageEvent) => {
  const data: unknown = event.data
  if (
    typeof data === "object" &&
    data !== null &&
    "type" in data &&
    data.type === "SKIP_WAITING"
  ) {
    void self.skipWaiting()
  }
})
