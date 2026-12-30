export function normalizePathname(pathname: string): string {
  if (pathname === "/") {
    return "/"
  }
  const normalized = pathname.replace(/\/+$/, "")
  return normalized === "" ? "/" : normalized
}

export const SHELL_PATHS = {
  home: "/",
  library: "/library",
  book: "/books/:id",
  documentPreview: "/books/:id/preview",
  reader: "/read/:id",
  novels: "/novels",
  novel: "/novels/:id",
  novelReader: "/novels/:id/read",
  excerpts: "/excerpts",
  settings: "/settings",
  metadataSources: "/settings/metadata-sources",
} as const

export const METADATA_SOURCES_PATH = SHELL_PATHS.metadataSources
const shellSegments = Object.values(SHELL_PATHS).map((path) => path.split("/"))

function hasPathControl(value: string): boolean {
  return Array.from(value).some((character) => character <= "\u001f" || character === "\u007f")
}

function isPathID(segment: string): boolean {
  if (segment === "") return false
  try {
    const decoded = decodeURIComponent(segment)
    return decoded !== "." && decoded !== ".." && !decoded.includes("/") && !decoded.includes("\\") &&
      !/%(?:25)*(?:2f|5c)/i.test(decoded) && !hasPathControl(decoded)
  } catch {
    return false
  }
}

export function isReaderPreview(search: string | URLSearchParams): boolean {
  return (typeof search === "string" ? new URLSearchParams(search) : search).get("preview") === "1"
}

export function isShellPath(pathname: string): boolean {
  if (!pathname.startsWith("/") || pathname.startsWith("//") || pathname.includes("\\") ||
    pathname.includes("?") || pathname.includes("#") || hasPathControl(pathname)) return false

  const parts = normalizePathname(pathname).split("/")
  return shellSegments.some((pattern) => pattern.length === parts.length && pattern.every((expected, index) =>
    expected === ":id" ? isPathID(parts[index]) : expected === parts[index],
  ))
}

const RETURN_TO_ORIGIN = "http://iread.invalid"

/**
 * 登录后的返回目标只接受已知站内路由。
 * 拒绝绝对 URL、协议相对地址、反斜杠绕过和未知路径，并移除 returnTo 参数。
 */
export function safeReturnTo(
  raw: string | null | undefined,
  fallback: string,
): string {
  if (typeof raw !== "string" || raw.length === 0) {
    return fallback
  }
  if (!isShellPath(raw.split(/[?#]/, 1)[0])) {
    return fallback
  }

  let parsed: URL
  try {
    parsed = new URL(raw, RETURN_TO_ORIGIN)
  } catch {
    return fallback
  }
  if (parsed.origin !== RETURN_TO_ORIGIN) {
    return fallback
  }
  if (!isShellPath(parsed.pathname)) {
    return fallback
  }

  if (!parsed.searchParams.has("returnTo")) return `${parsed.pathname}${parsed.search}${parsed.hash}`
  parsed.searchParams.delete("returnTo")
  const search = parsed.searchParams.toString()
  return `${parsed.pathname}${search.length > 0 ? `?${search}` : ""}${parsed.hash}`
}
