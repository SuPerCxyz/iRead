export interface EpubSearchTextPart {
  text: string
  rawOffset: number
  startsBlock: boolean
}

interface TextRun {
  offset: number
  rawOffset: number
}

/** 只在搜索时折叠空白。每个保留的词仍指向未归一化正文中的字符。 */
export function buildEpubSearchIndex(parts: Iterable<EpubSearchTextPart>) {
  const chunks: string[] = []
  const runs: TextRun[] = []
  let length = 0
  let space = -1
  let inBlock = false

  const append = (text: string, rawOffset: number) => {
    runs.push({ offset: length, rawOffset })
    chunks.push(text)
    length += text.length
  }
  for (const part of parts) {
    if (part.startsBlock && inBlock) {
      // 段落等块边界不参与词组匹配，摘录时会显示为普通空格。
      append("\0", part.rawOffset)
      inBlock = false
      space = -1
    }
    for (const match of part.text.matchAll(/\s+|\S+/gu)) {
      const rawOffset = part.rawOffset + match.index
      if (/^\s/u.test(match[0])) {
        if (inBlock && space < 0) space = rawOffset
        continue
      }
      if (space >= 0) append(" ", space)
      space = -1
      append(match[0], rawOffset)
      inBlock = true
    }
  }

  const rawOffsetAt = (offset: number) => {
    let low = 0, high = runs.length
    while (low + 1 < high) {
      const middle = (low + high) >>> 1
      if (runs[middle].offset <= offset) low = middle
      else high = middle
    }
    const run = runs[low]
    return run.rawOffset + offset - run.offset
  }

  return {
    text: chunks.join(""),
    rawRange(start: number, end: number): [number, number] {
      return [rawOffsetAt(start), rawOffsetAt(end - 1) + 1]
    },
  }
}

export function epubSearchWhitespace(text: string): string {
  return text.replaceAll("\0", " ").replace(/\s+/gu, " ").trim()
}
