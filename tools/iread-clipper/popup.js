import { readVisible } from "./extract.js"

const field = id => document.getElementById(id)
const form = document.querySelector("form")
const status = field("status")
const result = field("result")
let data = null

async function read(mode) {
  data = null
  form.hidden = true
  form.reset()
  result.textContent = ""
  status.textContent = "正在读取当前页…"
  const actions = document.querySelectorAll(".actions button")
  actions.forEach(action => { action.disabled = true })
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readVisible, args: [mode] })
    if (!result?.data) {
      status.textContent = result?.error || "无法读取当前页。"
      return
    }
    data = result.data
    const selected = mode !== "catalog"
    field("source").textContent = data.url
    field("title").value = data.title
    field("author").value = data.author
    field("chapterLabel").hidden = !selected
    field("chapter").required = selected
    field("chapter").value = selected ? data.chapters[0].title : ""
    field("preview").value = selected ? data.chapters[0].text :
      data.chapters.map(item => (item.locked ? "受限 · " : "") + item.title).join("\n")
    status.textContent = selected
      ? (mode === "chapter" ? "已读取本页可见正文" : "已读取当前选文") + "。请核对段落与首尾，未自动翻页。"
      : "已读取 " + data.chapters.length + " 项目录，不含正文。请核对顺序。"
    form.hidden = false
  } catch {
    status.textContent = "当前标签页不可读取。请打开受支持的普通网页，再点击扩展按钮。"
  } finally {
    actions.forEach(action => { action.disabled = false })
  }
}

field("readChapter").addEventListener("click", () => read("chapter"))
field("catalog").addEventListener("click", () => read("catalog"))
field("selection").addEventListener("click", () => read("selection"))
form.addEventListener("input", () => { result.textContent = "" })
// 编辑标题按回车不应触发浏览器的默认提交，防止意外覆盖剪贴板。
form.addEventListener("keydown", event => {
  if (event.key === "Enter" && event.target instanceof HTMLInputElement && !event.isComposing) event.preventDefault()
})
form.addEventListener("submit", async event => {
  event.preventDefault()
  if (!data) return
  data.title = field("title").value.trim()
  data.author = field("author").value.trim()
  if (data.chapters[0].text) data.chapters[0].title = field("chapter").value.trim()
  if (!data.title || !data.chapters[0].title) {
    result.textContent = "请补全书名和章节名。"
    return
  }
  const json = JSON.stringify(data)
  const blob = new Blob([json], { type: "application/json" })
  if (blob.size > 16 * 1024 * 1024) {
    result.textContent = "内容超过 16 MiB，请缩小导出范围。"
    return
  }
  if (event.submitter === field("copy")) {
    // 必须直接由用户手势触发。浏览器拒绝时保留文件导出，不申请额外权限。
    const actions = document.querySelectorAll(".actions button")
    actions.forEach(button => { button.disabled = true })
    try {
      await navigator.clipboard.writeText(json)
      result.textContent = "已复制 JSON。请在 iRead 中选择「粘贴 JSON」。"
    } catch {
      result.textContent = "无法写入剪贴板。请点「保存 JSON 文件」，在 iRead 中导入。"
    } finally {
      actions.forEach(button => { button.disabled = false })
    }
    return
  }
  const link = document.createElement("a")
  link.download = "iread-novel.json"
  link.href = URL.createObjectURL(blob)
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  result.textContent = "已请求浏览器保存。请在下载记录中查看文件。"
})
