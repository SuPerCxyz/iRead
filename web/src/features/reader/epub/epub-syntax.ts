// 只为明确标注语言的短示例着色，不执行代码，也不构造高亮 HTML。
const common = "if else for while do break case continue switch default try catch finally return new throw import export from as class extends this super in static public private protected final const void int double float char bool string true false null"
const keywords: Record<string, string> = {
  JavaScript: "let var function await async typeof yield of undefined delete instanceof",
  TypeScript: "let var function await async typeof yield of undefined delete instanceof interface declare type enum implements namespace readonly keyof",
  Python: "def and or not is with pass yield raise elif except lambda global nonlocal None True False async await",
  Go: "package func defer go chan select range fallthrough map struct type interface nil var",
  Java: "package implements throws boolean synchronized abstract interface record enum",
  Rust: "pub impl fn match use let mut mod crate self enum struct trait unsafe move where",
  C: "struct typedef enum union unsigned sizeof include signed long short",
  "C++": "struct auto enum using sizeof include signed unsigned namespace virtual template typename nullptr",
  SQL: "select join on where create table primary key inner outer group by into insert drop update set order having values count and or asc desc not limit",
  JSON: "",
  Shell: "then fi done esac echo exit set local source function",
}

type Tone = "keyword" | "string" | "comment" | "number"
const maxLength = 32768
const maxTokens = 1600
const rootWords = common.split(" ")

export function tokens(source: string, language: string) {
  const output: { tone: Tone; start: number; end: number }[] = []
  if (!Object.hasOwn(keywords, language) || source.length > maxLength) return output
  const words = new Set(language === "JSON" ? ["true", "false", "null"] : rootWords.concat(keywords[language].split(" ")))
  const lineComment = language === "SQL" ? "--" : ["Python", "Shell"].includes(language) ? "#" : "//"
  // 游标只前进。未闭合字符串、注释及超长输入都按常量上限处理。
  for (let i = 0; i < source.length && output.length < maxTokens;) {
    const start = i
    const char = source[i++]
    let tone: Tone
    if (source.startsWith(lineComment, start) && language !== "JSON") {
      while (i < source.length && source[i] !== "\n") i++
      tone = "comment"
    } else if (source.startsWith("/*", start) && lineComment !== "#" && language !== "JSON") {
      const end = source.indexOf("*/", i + 1)
      i = end < 0 ? source.length : end + 2
      tone = "comment"
    } else if (char === '"' || char === "'" || char === "`") {
      while (i < source.length) {
        const next = source[i++]
        if (next === char || (next === "\n" && char !== "`")) break
        if (next === "\\" && i < source.length) i++
      }
      tone = "string"
    } else if (/[0-9]/.test(char)) {
      while (i < source.length && /[0-9._]/.test(source[i])) i++
      tone = "number"
    } else if (/[A-Za-z_$]/.test(char)) {
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i])) i++
      const word = source.slice(start, i)
      if (!words.has(language === "SQL" ? word.toLowerCase() : word)) continue
      tone = "keyword"
    } else continue
    output.push({ tone, start, end: i })
  }
  return output
}

export function highlightCode(doc: Document, snippets: Map<HTMLElement, string>) {
  const view = doc.defaultView
  if (!view?.CSS?.highlights || !view.Highlight) return () => {}
  const colors = new Map<Tone, Highlight>()
  let budget = maxLength * 3
  let count = 0
  for (const [pre, language] of snippets) {
    if (count >= maxTokens || budget <= 0) break
    const source = pre.textContent
    if (!source || source.length > Math.min(maxLength, budget)) continue
    budget -= source.length
    const walker = doc.createTreeWalker(pre, NodeFilter.SHOW_TEXT)
    let text = walker.nextNode()
    let offset = 0
    for (const { tone, start, end } of tokens(source, language)) {
      if (count >= maxTokens) break
      while (text && offset + (text.nodeValue?.length ?? 0) <= start) {
        offset += text.nodeValue?.length ?? 0
        text = walker.nextNode()
      }
      // 出版方已拆开的 token 保留原有设计，不合并或拆分文本节点。
      if (!text || end > offset + (text.nodeValue?.length ?? 0)) continue
      const range = doc.createRange()
      range.setStart(text, start - offset)
      range.setEnd(text, end - offset)
      const color = colors.get(tone) ?? new view.Highlight()
      color.add(range)
      colors.set(tone, color)
      count++
    }
  }
  for (const [tone, color] of colors) {
    color.priority = -1
    view.CSS.highlights.set("iread-" + tone, color)
  }
  return () => {
    for (const [tone, color] of colors) {
      if (view.CSS.highlights.get("iread-" + tone) === color) view.CSS.highlights.delete("iread-" + tone)
    }
  }
}
