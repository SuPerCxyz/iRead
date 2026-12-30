import { readingPalette } from "./reading-palette"
import type { EpubReaderSettings } from "./types"

// 样式只注入已净化、可重排的章节。颜色从阅读器文字和底色混合，避免亮色固定底板。
export function semanticCss(settings: EpubReaderSettings): string {
  if (settings.styleMode === "original") return ""
  const smart = settings.styleMode === "smart"
  const page = settings.background ?? "Canvas"
  const ink = settings.textColor ?? "CanvasText"
  const { mix, tone } = readingPalette(page, ink)
  return `
  :root {
    --iread-paper: ${page}; --iread-ink: ${ink};
    --iread-wash: ${mix(ink, page, .05)};
    --iread-edge: ${mix(ink, page, .19)};
    --iread-caption: ${mix(ink, page, .84)};
  }
  :root:root body :is(h1,h2,h3,h4,h5,h6) {
    break-after: avoid !important; break-inside: avoid !important;
    text-wrap: balance !important; line-height: 1.34 !important; overflow-wrap: anywhere;
    margin-block: 1.25em .56em; font-weight: 650;
  }
  :root:root body > :is(h1,h2,h3):first-child { margin-block-start: .35em; }
  :root body [data-iread-paragraph] { orphans: 2; widows: 2; }
  :root:root body :is(blockquote, [data-iread-callout], pre) {
    box-sizing: border-box !important; max-inline-size: 100% !important;
    margin: 1em 0 !important; padding: .82em 1em !important; text-indent: 0 !important;
    border-radius: .48em !important; color: var(--iread-ink) !important;
    background: ${smart ? "var(--iread-wash)" : "transparent"} !important;
    box-decoration-break: clone; -webkit-box-decoration-break: clone;
  }
  :root:root body :is(blockquote,aside,li,[data-iread-callout],[data-iread-note]) [data-iread-paragraph] {
    text-indent: 0 !important;
  }
  :root:root body blockquote { border: none !important; ${smart ? "" : "border-inline-start: 2px solid var(--iread-edge) !important;"} }
  :root body blockquote :is(cite,footer,.attribution,.source) {
    display: block; margin-top: .5em; font-size: .86em; color: var(--iread-caption);
    font-style: normal; text-align: end; break-before: avoid;
  }
  :root body code:not(pre code) {
    border-radius: .25em; padding: .08em .26em; background: var(--iread-wash); overflow-wrap: anywhere;
  }
  :root:root body pre {
    position: relative !important; break-inside: auto !important; line-height: 1.55 !important;
    font-size: .88em !important; border: 1px solid var(--iread-edge) !important;
    max-height: none !important; height: auto !important; overflow: visible !important;
  }
  :root:root body :is(pre,pre code) {
    tab-size: 4 !important; white-space: pre-wrap !important; overflow-wrap: anywhere !important;
    word-break: normal !important; text-align: start !important;
  }
  :root:root body pre code { font-size: 1em !important; background: transparent !important; color: inherit !important; }
  /* 标题栏不独占分页中的一行，其留白和首段代码一起进入下一栏。 */
  :root:root body pre[data-iread-snippet] {
    padding-block-start: calc(.82em + 32px) !important;
    orphans: 2 !important; widows: 2 !important;
  }
  :root:root body pre[data-iread-snippet="short"] { break-inside: avoid !important; }
  :root:root body pre[data-iread-snippet]::before {
    content: attr(data-iread-language) !important; position: absolute !important;
    inset-block-start: 10px; inset-inline: 1em 9em; overflow: hidden; text-overflow: ellipsis;
    white-space: nowrap; font: 600 12px/24px system-ui, sans-serif; color: var(--iread-caption);
    user-select: none;
  }
  :root:root body button[data-iread-code-copy] {
    all: unset !important; position: absolute !important; inset-block-start: .45em !important;
    inset-inline-end: .65em !important; cursor: pointer !important; font: 500 13px/30px system-ui, sans-serif !important;
    border: 1px solid var(--iread-edge) !important; border-radius: .45em !important;
    padding: 0 .7em !important; color: var(--iread-ink) !important; background: var(--iread-paper) !important;
    user-select: none !important; white-space: nowrap !important;
  }
  :root button[data-iread-code-copy]::before { content: attr(aria-label) !important; }
  :root button[data-iread-code-copy]:focus-visible { outline: 2px solid currentColor !important; }
  ::highlight(iread-keyword) { color: ${mix(tone("keyword"), ink, .42)}; }
  ::highlight(iread-number) { color: ${mix(tone("number"), ink, .42)}; }
  ::highlight(iread-string) { color: ${mix(tone("string"), ink, .42)}; }
  ::highlight(iread-comment) { color: var(--iread-caption); }
  :root:root body table {
    display: block !important; overflow: auto !important; max-inline-size: 100% !important;
    ${settings.pagination === "pagination" ? "max-block-size: 80vh !important;" : ""}
    margin: 1em 0 !important; border-collapse: collapse !important; font-size: .92em;
    touch-action: pan-x pan-y; overscroll-behavior-inline: contain;
  }
  :root:root body :is(td,th) {
    padding: .46em .7em !important; border: 1px solid var(--iread-edge) !important;
    text-align: start; min-inline-size: 4em; white-space: normal;
  }
  :root body :is(th,thead td) { font-weight: 650 !important; background: var(--iread-edge); }
  :root body tbody tr:nth-child(even) td { background: var(--iread-wash); }
  :root body :is(ol,ul) { padding-inline-start: 1.55em; margin-block: .6em; }
  :root body li > :is(ol,ul) { margin-block: .24em; }
  :root body li + li { margin-block-start: .24em; }
  :root body figure { margin: 1.2em auto; break-inside: avoid; max-width: 100%; text-align: center; }
  :root body :is(figure > img, img[data-iread-figure]) { display: block; margin-inline: auto; }
  :root body figcaption { font-size: .85em; text-align: center; margin-block-start: .45em; color: var(--iread-caption); break-before: avoid; }
  :root body [data-iread-note] { margin-block: 1em; padding-top: .65em; border-block-start: 1px solid var(--iread-edge); }
  :root body [data-iread-note] [data-iread-paragraph] { font-size: .9em !important; }
  :root body hr { border: 0; border-top: 1px solid var(--iread-edge); width: 40%; margin: 1.6em auto; }
  :root body a[href] { text-underline-offset: .18em; text-decoration-thickness: .06em; }
  :root body :is(strong,b) { font-weight: bolder; }
  :root body mark { color: var(--iread-ink); background-color: ${mix(tone("mark"), page, .26)}; }
  :root body math[display="block"] { max-inline-size: 100%; overflow-x: auto; }
  :root:root body [data-iread-callout] {
    border: 1px solid var(--iread-callout-line) !important;
    ${smart ? "background: var(--iread-callout-wash) !important;" : ""}
  }
  :root body [data-iread-callout]::before {
    content: var(--iread-kind); display: block; font: 650 .84em/1.6 system-ui, sans-serif;
    margin-bottom: .25em; break-after: avoid; color: var(--iread-callout-ink);
  }
  ${[["tip", "技巧"], ["note", "提示"], ["warning", "警告"], ["important", "重要"], ["danger", "危险"], ["example", "示例"]]
    .map(([id, kind]) => `:root body [data-iread-callout="${id}"] {
      --iread-kind: "${kind}"; --iread-callout-line: ${mix(tone(id), page, .34)};
      --iread-callout-wash: ${mix(tone(id), page, .08)};
      --iread-callout-ink: ${mix(tone(id), ink, .35)};
    }`).join("\n")}
  `
}
