import { zipReaderFixture } from "./reader-improvements-fixtures.mjs"

const headings = ["从潮线读懂海湾", "潮高的昼夜变化", "把海岸画进手册"]
const numbers = [2, 5, 8, 11, 14, 17, 20, 23]
const measurements = numbers.map((hour, i) => ({ hour, height: [84, 35, 68, 131, 99, 43, 79, 148][i] }))

const first = `<blockquote><p>潮水退去以后，石头依然记得海面曾经的高度。</p><cite>东岬观测站 · 春季手记</cite></blockquote>
  <h2>灯塔下的标尺</h2>
  <p id="sample">清晨的海湾还没有船。沿着防波堤向东，在第三座桥墩的背风面，有一把蓝白相间的水尺。</p>
  <p>读数时，让视线与水面保持<em>平齐</em>，记录波峰和波谷之间的<strong>平均水位</strong>。这个数值称为潮高（Tide height）<sup><a id="ref" epub:type="noteref" role="doc-noteref" href="#datum">[1]</a></sup>。</p>
  <aside epub:type="tip"><p>在水尺旁拍一张包含刻度和时间的照片，回程后可以比对手写记录。</p></aside>
  <p>测量结束后，回到灯塔下的小屋，把读数整理成<a href="chapter2.xhtml#code">潮汐日表</a>。记录中的 <code>height</code> 以厘米为单位。</p>
  <hr/>
  <h2>观测清单</h2>
  <div class="note"><p>同一地点的读数，应以同一零点为基准。</p></div>
  <div class="warning"><p>潮池附近的藻类湿滑，请留在步道内。</p></div>
  <div class="important"><p>核对手表走时，记录当地时间。</p></div>
  <div class="danger"><p>遇到雷暴请立即停止观测。</p></div>
  <div class="example"><p>四月十六日，东岬，上午八点，潮高六十八厘米。</p></div>
  <ol><li>确认水尺编号</li><li>检查观测点<ul><li>挡浪墙</li><li>测量平台</li></ul></li><li>登记潮高</li></ol>
  ${measurements.map(({ hour, height }) => `<p>东岬 · ${hour} 时。以灯塔平台为参照，水尺的平均读数为 ${height} 厘米。潮水在堤脚留下细碎的泡沫，风沿着海堤吹向内湾。</p>`).join("")}
  <aside id="datum" epub:type="footnote" role="doc-footnote"><p>潮高以站点选定的基准面为零点。<a href="#ref">返回正文</a></p></aside>`

export const tideCode = `function highWater(readings) {
  const limit = 100
  return readings.filter(cm => cm > limit)
}

highWater([84, 35, 68, 131])`

const second = `<p>同一座水尺，每隔三小时读取一次。以 <code>highWater</code> 筛出超过一米的时段，检查记录表中的波峰。</p>
  <pre id="code"><code class="language-javascript">${tideCode.replaceAll(">", "&gt;")}</code></pre>
  <h2>观测记录</h2>
  <p>上午十一点和深夜十一点，水位两次越过红色刻度线。</p>
  <table><thead><tr><th>站点</th>${measurements.map(v => `<th>当地时间${v.hour}时</th>`).join("")}</tr></thead>
  <tbody>${["东岬", "西港", "南湾"].map((site, i) => `<tr><th>${site}</th>${measurements.map(v => `<td>${v.height + i * 2} cm</td>`).join("")}</tr>`).join("")}</tbody></table>
  <h3>水位差</h3>
  <math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><mi>Δh</mi><mo>=</mo><msub><mi>h</mi><mn>2</mn></msub><mo>−</mo><msub><mi>h</mi><mn>1</mn></msub></math>
  <pre id="plain">东岬   14:00   99 cm
东岬   17:00   43 cm</pre>
  <h3>合并每日采样</h3>
  <pre id="long"><code class="language-javascript">${Array.from({ length: 32 }, (_, i) => `const station${i + 1} = [${measurements.map(v => v.height + i).join(", ")}] // 由西向东，编号与地图中的观测站一致`).join("\n")}</code></pre>
  <pre id="unknown"><code class="language-tides">const harbor = 123</code></pre>`

const third = `<figure><img src="cove.svg" alt="蓝色海湾与东岬灯塔"/><figcaption>图三 · 月升时的东岬</figcaption></figure>
  <p>手绘地图的最后一笔，是灯塔在海面上的倒影。</p>
  <ul><li>天际线用淡青色</li><li>浪花留白</li><li>小船与航标留到最后</li></ul>
  ${measurements.map(v => `<h2>${v.hour} 时的海面</h2><p>水尺的读数为 ${v.height} 厘米。沿海堤走向灯塔，在图上标出裸露的石滩和泛着微光的水线。</p>`).join("")}`

const image = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 260" width="640" height="260">
  <path fill="#9abfd3" d="M0 0h640v260H0z"/><circle cx="144" cy="76" r="37" fill="#ffedc0"/>
  <path fill="#477994" d="M0 140h640v120H0z"/><path fill="#284b60" d="m270 170 170-59 105 5 95-40v95z"/>
  <path fill="#ffedd1" d="M440 125l6-71h13l6 71z"/><path fill="#ad5142" d="m435 54 17-17 17 17z"/>
  <path stroke="#d0e5e9" stroke-width="4" d="M80 174h108m-70 21h87m96 24h120m72-32h70m-492 36h79"/>
</svg>`
const html = (title, body) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh"><head><title>${title}</title><style>h1 { letter-spacing: 1px } blockquote { border-left: 3px solid #5894ac }</style></head><body>${body}</body></html>`

export function richEpub({ fixed = false, title = fixed ? "潮汐观测手册 · 图版" : "潮汐观测手册" } = {}) {
  return zipReaderFixture([
    ["mimetype", "application/epub+zip"],
    ["META-INF/container.xml", '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
    ["OEBPS/book.opf", `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:iread:tides:${encodeURIComponent(title)}</dc:identifier><dc:title>${title}</dc:title><dc:language>zh</dc:language><dc:creator>东岬观测站</dc:creator>
    <meta property="dcterms:modified">2025-04-16T14:00:00Z</meta>${fixed ? '<meta property="rendition:layout">pre-paginated</meta>' : ""}
    </metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="cove" href="cove.svg" media-type="image/svg+xml"/>
    ${headings.map((_, i) => `<item id="s${i}" href="chapter${i + 1}.xhtml" media-type="application/xhtml+xml"${i === 1 ? ' properties="mathml"' : ""}/>`).join("")}
    </manifest><spine>${headings.map((_, i) => `<itemref idref="s${i}"/>`).join("")}</spine></package>`],
    ["OEBPS/nav.xhtml", html("目录", `<nav epub:type="toc"><ol>${headings.map((h, i) => `<li><a href="chapter${i + 1}.xhtml">${h}</a></li>`).join("")}</ol></nav>`)],
    ["OEBPS/cove.svg", image],
    ...[first, second, third].map((body, i) => [`OEBPS/chapter${i + 1}.xhtml`, html(headings[i], `<h1>${headings[i]}</h1>${body}`)]),
  ])
}
