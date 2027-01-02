import { copyReaderText } from "../clipboard"
import type { EpubReaderSettings } from "./types"

const aliases = new Map([
  ["js", "JavaScript"], ["javascript", "JavaScript"], ["ts", "TypeScript"], ["typescript", "TypeScript"],
  ["py", "Python"], ["python", "Python"], ["java", "Java"], ["go", "Go"], ["rust", "Rust"], ["rs", "Rust"],
  ["c", "C"], ["cpp", "C++"], ["c++", "C++"], ["json", "JSON"], ["sql", "SQL"],
  ["sh", "Shell"], ["bash", "Shell"], ["shell", "Shell"],
])

export function codeLanguage(value: string) {
  return aliases.get(value.trim().toLowerCase().replace(/^(?:lang|language)-/, ""))
}

function language(pre: HTMLElement) {
  for (const node of [pre.querySelector("code"), pre]) {
    if (!node) continue
    const annotation = node.getAttribute("data-language") ?? node.getAttribute("data-lang") ??
      [...node.classList].find(name => /^(?:lang|language)-/i.test(name))
    if (annotation) return codeLanguage(annotation)
  }
}

function semantics(node: Element) {
  return [
    node.getAttribute("epub:type"),
    node.getAttributeNS("http://www.idpf.org/2007/ops", "type"),
    node.getAttribute("role"),
  ].join(" ").toLowerCase().split(/\s+/)
}

export function noteLink(anchor: Element) {
  return semantics(anchor).some(name => name === "noteref" || name === "doc-noteref") ||
    anchor.matches(".noteref, .footnote-ref")
}

const callouts = new Set(["tip", "note", "warning", "important", "danger", "example"])

export function labelSemantics(doc: Document) {
  for (const el of doc.querySelectorAll("[data-iread-callout], [data-iread-note], [data-iread-code-copy], [data-iread-language], [data-iread-snippet], [data-iread-figure]")) {
    for (const key of ["callout", "note", "code-copy", "language", "snippet", "figure"]) el.removeAttribute("data-iread-" + key)
  }
  for (const image of doc.querySelectorAll("img:only-child")) {
    const parent = image.parentElement
    const box = parent?.matches("a:only-child") ? parent.parentElement : parent
    if (box?.matches("p, div, figure") && !box.textContent?.trim()) image.setAttribute("data-iread-figure", "")
  }
  for (const node of doc.querySelectorAll("aside, section, div, blockquote, p, li")) {
    if (node.closest("svg, math, pre")) continue
    const tags = semantics(node)
    if (tags.some(tag => /^(doc-)?(footnote|endnote|rearnote)$/.test(tag))) {
      node.setAttribute("data-iread-note", "")
      continue
    }
    const role = tags.concat([...node.classList], node.getAttribute("data-type") ?? "")
      .map(tag => tag.toLowerCase().replace(/^(doc-|admonition-|alert-)/, ""))
      .find(tag => callouts.has(tag))
    if (role) node.setAttribute("data-iread-callout", role)
  }
}

export function bindCode(doc: Document, mode: EpubReaderSettings["styleMode"]) {
  const buttons: HTMLElement[] = []
  const snippets = new Map<HTMLElement, string>()
  let dispose = () => {}
  let active = true
  const cleanup = () => {
    active = false
    dispose()
    for (const node of buttons) {
      node.parentElement?.removeAttribute("data-iread-language")
      node.parentElement?.removeAttribute("data-iread-snippet")
      node.remove()
    }
  }
  if (mode === "original") return cleanup

  for (const pre of doc.querySelectorAll<HTMLElement>("body pre")) {
    if (pre.closest("svg, math, a, button") || !pre.textContent?.trim()) continue
    const name = language(pre)
    const short = pre.textContent.length <= 500 && pre.textContent.split("\n").length <= 8
    pre.setAttribute("data-iread-snippet", short ? "short" : "long")
    if (name) {
      pre.setAttribute("data-iread-language", name)
      snippets.set(pre, name)
    }
    // 空按钮放在代码末尾，原文节点和 CFI 顺序均不变。仅父阅读器处理可信点击。
    const button = doc.createElementNS("http://www.w3.org/1999/xhtml", "button")
    button.setAttribute("type", "button")
    button.setAttribute("data-iread-code-copy", "")
    button.setAttribute("aria-label", "复制代码")
    button.addEventListener("click", async event => {
      if (!event.isTrusted || !active || !button.isConnected) return
      event.stopPropagation()
      const copied = await copyReaderText(pre.textContent ?? "")
      button.setAttribute("aria-label", copied ? "已复制" : "请手动复制")
    })
    button.addEventListener("blur", () => button.setAttribute("aria-label", "复制代码"))
    pre.append(button)
    buttons.push(button)
  }
  if (snippets.size && doc.defaultView?.CSS?.highlights) {
    void import("./epub-syntax").then(({ highlightCode }) => {
      if (active) dispose = highlightCode(doc, snippets)
    }).catch(() => { /* 缺少可选模块时保留可读、可复制的纯文本。 */ })
  }
  return cleanup
}
