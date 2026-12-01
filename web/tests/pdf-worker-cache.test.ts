import { describe, expect, it } from "vitest"

import { pdfWorkerPrecacheURL } from "../src/pwa/pdf-worker-cache"

const origin = "http://localhost:8081"
const compat = `${origin}/assets/pdf.worker.compat-a_b-1.mjs`
const source = `${origin}/assets/pdf.worker.min-c_d-2.mjs`
const precacheKey = (url: string) => url === compat || url === source ? url : undefined

function withSource(entry: string, module: string) {
  const url = new URL(entry)
  url.searchParams.set("src", module)
  return url
}

describe("PDF worker precache URL", () => {
  it("matches only the build's worker pair and leaves the actual request URL intact", () => {
    const url = withSource(compat, source)
    expect(pdfWorkerPrecacheURL(url, origin, precacheKey)).toBe(compat)
    expect(url.searchParams.get("src")).toBe(source)
  })

  it("leaves protected APIs, other origins and unregistered scripts to the existing paths", () => {
    const invalid = [
      withSource(`${origin}/api/v1/books/example/versions/example/content`, source),
      withSource(`${origin}/assets/ordinary-abc.mjs`, source),
      withSource(compat.replace(origin, "https://elsewhere.test"), source),
      withSource(compat, source.replace(origin, "https://elsewhere.test")),
      withSource(compat, source.replace("/assets/", "/api/")),
      withSource(compat, source.replace("c_d-2", "unregistered")),
      withSource(compat.replace("a_b-1", "unregistered"), source),
    ]
    for (const url of invalid) expect(pdfWorkerPrecacheURL(url, origin, precacheKey)).toBeNull()
  })

  it("does not normalize unexpected query parameters or a relative embedded URL", () => {
    const url = withSource(compat, source)
    url.searchParams.append("src", source)
    expect(pdfWorkerPrecacheURL(url, origin, precacheKey)).toBeNull()
    expect(pdfWorkerPrecacheURL(withSource(compat, source + "?ignored=1"), origin, precacheKey)).toBeNull()
    expect(pdfWorkerPrecacheURL(withSource(compat, new URL(source).pathname), origin, precacheKey)).toBeNull()
    expect(pdfWorkerPrecacheURL(new URL(compat), origin, precacheKey)).toBeNull()
  })
})
