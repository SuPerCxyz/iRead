const workerEntry = /^\/assets\/pdf\.worker\.compat-[\w-]+\.mjs$/
const workerSource = /^\/assets\/pdf\.worker\.min-[\w-]+\.mjs$/

export function pdfWorkerPrecacheURL(
  url: URL,
  origin: string,
  precacheKey: (url: string) => string | undefined,
): string | null {
  if (url.origin !== origin || !workerEntry.test(url.pathname) || [...url.searchParams].length !== 1) return null
  const sourceURL = url.searchParams.get("src")
  if (!sourceURL) return null

  try {
    const source = new URL(sourceURL)
    if (source.origin !== origin || source.username || source.password || source.search || source.hash ||
        !workerSource.test(source.pathname) || !precacheKey(source.href)) return null
    const entry = new URL(url.pathname, origin).href
    return precacheKey(entry) ? entry : null
  } catch {
    return null
  }
}
