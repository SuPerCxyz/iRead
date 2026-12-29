import { expect, it } from "vitest"
import { isShellPath, safeReturnTo } from "@/lib/path"
import { readerAssetGroup } from "@/pwa/reader-assets"

it("只有构建内的阅读组件进入按格式缓存", () => {
  expect(readerAssetGroup("/assets/pdf.worker.compat-123_ab.mjs")).toBe("pdf")
  expect(readerAssetGroup("/assets/pdf.worker.min-123-ab.mjs")).toBe("pdf")
  expect(readerAssetGroup("/pdfjs/cmaps/a.bcmap")).toBe("pdf")
  expect(readerAssetGroup("/assets/pdf-123.js")).toBe("pdf")
  expect(readerAssetGroup("/assets/pdf-core-a_b-1.js")).toBe("pdf")
  expect(readerAssetGroup("/assets/paginator-123.js")).toBe("epub")
  expect(readerAssetGroup("/assets/epub-123.js")).toBe("epub")
  expect(readerAssetGroup("/assets/comic-123.js")).toBe("comic")
  expect(readerAssetGroup("/api/v1/books/pdf-123.js")).toBeNull()
  expect(readerAssetGroup("/assets/index-123.js")).toBeNull()
})

it("授权设备端点不进入离线壳、阅读组件缓存或登录后跳转", () => {
  for (const path of ["/kobo-sync/example/token/v1/initialization", "/kosync/syncs/progress", "/opds", "/kobo"]) {
    expect(isShellPath(path)).toBe(false)
    expect(readerAssetGroup(path)).toBeNull()
    expect(safeReturnTo(path, "/library")).toBe("/library")
  }
})
