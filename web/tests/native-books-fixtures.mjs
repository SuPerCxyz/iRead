// 仅准备原创测试原件，不对真实书库或部署环境执行转换。
import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { zipReaderFixture } from "./reader-improvements-fixtures.mjs"

const dir = await mkdtemp(join(tmpdir(), "iread-calibre-"))
const run = (program, args) => execFileSync(program, args, { cwd: dir, stdio: ["ignore", "ignore", "inherit"] })
run("convert", ["-size", "320x240", "gradient:#008874-#ffd348", "color.jpg"])
let html = '<!doctype html><html lang="zh"><head><title>松果码头</title><meta charset="utf-8"></head><body>'
for (let i = 1; i <= 8; ++i) {
  html += '<h1>岛屿' + i + ' 号</h1><p>起航' + i + ' 号北岸码头亮起了青色的灯。Café 与風。</p><img alt="色谱" src="color.jpg"/>'
  for (let j = 0; j < 220; ++j) {
    html += "<p>航行编号0" + i + "-" + String(j).padStart(4, "0") + "。第" + j + "位旅客将自己的小帆船系在木桩上，海风吹响了一只陶笛。石阶上撒下了斑驳的光影。</p>"
  }
  html += "<p>抵达" + i + " 号。</p>"
}
await writeFile(join(dir, "original.html"), html + "</body></html>")
for (const ext of ["azw3", "mobi", "fb2"]) {
  run("ebook-convert", ["original.html", "sample." + ext, "--chapter", "//h:h1", "--level1-toc", "//h:h1",
    "--cover", "color.jpg", "--input-encoding", "utf-8", "--authors", "松果实验室", ...(ext === "fb2" ? ["--sectionize", "toc"] : [])])
}
await writeFile(join(dir, "sample.fb2.zip"), zipReaderFixture([["sample.fb2", await readFile(join(dir, "sample.fb2"))]]))
console.log(dir)
