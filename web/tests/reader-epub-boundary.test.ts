import { beforeAll, describe, expect, it, vi } from "vitest"

/**
 * 滚轮/上下键的边界契约：只在当前章节内翻页或滚动，到章首/章末即止。
 *
 * 这些用例直接驱动 EpubEngine.scrollBy，用最小 renderer 桩模拟 foliate
 * paginator 的公开属性（page/pages/atStart/atEnd/scrolled）和容器滚动，
 * 目的是锁住“绝不调用跨章 next/prev”的行为，而不是复刻 vendor 内部实现。
 */

interface StubRenderer {
  scrollProp?: "scrollLeft" | "scrollTop"
  scrolled: boolean
  page: number
  pages: number
  atStart: boolean
  atEnd: boolean
  index: number
  next: ReturnType<typeof vi.fn>
  prev: ReturnType<typeof vi.fn>
  getContents: () => Array<{ index: number; doc: unknown }>
}

interface StubContainer {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  scrollTo: ReturnType<typeof vi.fn>
}

const state: {
  container: StubContainer
  doc: { defaultView: { frameElement: unknown } }
} = {
  container: {
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    scrollTo: vi.fn(),
  },
  doc: { defaultView: { frameElement: null } },
}

let EpubEngine: typeof import("../src/features/reader/epub/engine").EpubEngine

beforeAll(async () => {
  // foliate 的 view.js/paginator.js 在模块顶层访问浏览器全局；测试只需要
  // 引擎实例和公开属性，因此提供最小桩后再动态导入。
  const g = globalThis as Record<string, unknown>
  g.NodeFilter = {
    SHOW_ELEMENT: 1,
    SHOW_TEXT: 4,
    SHOW_CDATA_SECTION: 8,
    FILTER_ACCEPT: 1,
    FILTER_REJECT: 2,
    FILTER_SKIP: 3,
  }
  class StubHTMLElement {
    scrollTop = 0
    scrollHeight = 0
    clientHeight = 0
    scrollTo = vi.fn()
  }
  g.HTMLElement = StubHTMLElement
  g.customElements = {
    define() {},
    get() {
      return undefined
    },
    whenDefined: async () => undefined,
  }
  g.document = {
    createElementNS: () => ({ style: {} }),
  }
  g.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })
  // paginatorContainer() 沿 frameElement → 两层父节点找到滚动容器，
  // 并用 `instanceof HTMLElement` 校验；这里必须是真实桩实例。
  const container = new StubHTMLElement() as unknown as StubContainer
  state.container = container
  const middle = { parentElement: container }
  const frame = { parentElement: middle }
  state.doc.defaultView.frameElement = frame
  ;({ EpubEngine } = await import("../src/features/reader/epub/engine"))
})

function rendererStub(
  overrides: Partial<StubRenderer> = {},
): StubRenderer {
  const renderer: StubRenderer = {
    scrolled: false,
    page: 1,
    pages: 4,
    atStart: false,
    atEnd: false,
    index: 3,
    next: vi.fn(async () => {
      renderer.page = Math.min(renderer.pages - 1, renderer.page + 1)
    }),
    prev: vi.fn(async () => {
      renderer.page = Math.max(0, renderer.page - 1)
    }),
    getContents: () => [{ index: renderer.index, doc: state.doc }],
    ...overrides,
  }
  return renderer
}

function engineWith(renderer: StubRenderer) {
  const engine = new EpubEngine()
  const internals = engine as unknown as Record<string, unknown>
  internals.mounted = true
  internals.book = {}
  internals.view = { renderer }
  return engine
}

function scrollContainer(top: number, max: number): StubContainer {
  const container = state.container
  container.scrollTop = top
  container.scrollHeight = max + 800
  container.clientHeight = 800
  container.scrollTo = vi.fn((options: { top: number }) => {
    container.scrollTop = options.top
  })
  return container
}

describe("EPUB 分页模式：上下键/滚轮只在章内翻页", () => {
  it("末页 atEnd 时前进不翻页也不跨章", async () => {
    const renderer = rendererStub({ page: 2, pages: 4, atEnd: true })
    const engine = engineWith(renderer)

    const result = await engine.scrollBy(600)

    expect(result).toEqual({ ok: true })
    expect(renderer.next).not.toHaveBeenCalled()
    expect(renderer.prev).not.toHaveBeenCalled()
    expect(renderer.index).toBe(3)
  })

  it("末页即使 atEnd 尚未更新，也按 page >= pages-2 原地停住", async () => {
    const renderer = rendererStub({ page: 2, pages: 4, atEnd: false })
    const engine = engineWith(renderer)

    await engine.scrollBy(600)

    expect(renderer.next).not.toHaveBeenCalled()
    expect(renderer.page).toBe(2)
    expect(renderer.index).toBe(3)
  })

  it("章首 atStart 时后退不翻页也不跨章", async () => {
    const renderer = rendererStub({ page: 1, pages: 4, atStart: true })
    const engine = engineWith(renderer)

    const result = await engine.scrollBy(-600)

    expect(result).toEqual({ ok: true })
    expect(renderer.prev).not.toHaveBeenCalled()
    expect(renderer.next).not.toHaveBeenCalled()
    expect(renderer.index).toBe(3)
  })

  it("章首即使 atStart 尚未更新，也按 page <= 1 原地停住", async () => {
    const renderer = rendererStub({ page: 1, pages: 4, atStart: false })
    const engine = engineWith(renderer)

    await engine.scrollBy(-600)

    expect(renderer.prev).not.toHaveBeenCalled()
    expect(renderer.page).toBe(1)
    expect(renderer.index).toBe(3)
  })

  it("章节中间前进/后退各翻一页，不离开当前章", async () => {
    const renderer = rendererStub({ page: 1, pages: 4 })
    const engine = engineWith(renderer)

    await engine.scrollBy(600)
    expect(renderer.next).toHaveBeenCalledTimes(1)
    expect(renderer.page).toBe(2)
    expect(renderer.index).toBe(3)

    await engine.scrollBy(-600)
    expect(renderer.prev).toHaveBeenCalledTimes(1)
    expect(renderer.page).toBe(1)
    expect(renderer.index).toBe(3)
  })
})

describe("EPUB 滚动模式：滚轮/方向键只在章内滚动", () => {
  it("直排滚动沿负 scrollLeft 前进并按实际轴回读", async () => {
    const container = Object.assign(scrollContainer(0, 0), {
      scrollWidth: 2100, clientWidth: 600, scrollLeft: -200,
    })
    container.scrollTo = vi.fn()
    const engine = engineWith(rendererStub({ scrolled: true, scrollProp: "scrollLeft" }))
    await engine.scrollBy(240)
    expect(container.scrollTo).toHaveBeenLastCalledWith({ left: -440, behavior: "smooth" })
    await engine.scrollBy(-100)
    expect(container.scrollTo).toHaveBeenLastCalledWith({ left: -340, behavior: "smooth" })
  })

  it("本章底部继续向下时不跨章", async () => {
    const container = scrollContainer(1200, 1200)
    const renderer = rendererStub({ scrolled: true })
    const engine = engineWith(renderer)

    const result = await engine.scrollBy(600)

    expect(result).toEqual({ ok: true })
    expect(container.scrollTo).not.toHaveBeenCalled()
    expect(renderer.next).not.toHaveBeenCalled()
    expect(renderer.prev).not.toHaveBeenCalled()
    expect(renderer.index).toBe(3)
  })

  it("本章顶部继续向上时不跨章", async () => {
    const container = scrollContainer(0, 1200)
    const renderer = rendererStub({ scrolled: true })
    const engine = engineWith(renderer)

    const result = await engine.scrollBy(-600)

    expect(result).toEqual({ ok: true })
    expect(container.scrollTo).not.toHaveBeenCalled()
    expect(renderer.next).not.toHaveBeenCalled()
    expect(renderer.prev).not.toHaveBeenCalled()
    expect(renderer.index).toBe(3)
  })

  it("章内滚动按像素推进并夹在本章范围内", async () => {
    const container = scrollContainer(500, 1200)
    const renderer = rendererStub({ scrolled: true })
    const engine = engineWith(renderer)

    await engine.scrollBy(600)
    expect(container.scrollTo).toHaveBeenCalledWith({
      top: 1100,
      behavior: "smooth",
    })
    expect(renderer.next).not.toHaveBeenCalled()
    expect(renderer.prev).not.toHaveBeenCalled()

    container.scrollTop = 1100
    await engine.scrollBy(600)
    expect(container.scrollTop).toBe(1200)
    expect(renderer.next).not.toHaveBeenCalled()
    expect(renderer.index).toBe(3)
  })
})

describe("EPUB 导航替代", () => {
  it("连续翻页仅执行队尾操作，旧请求不返回成功或可见错误", async () => {
    const renderer = rendererStub()
    const engine = engineWith(renderer)
    Object.assign(engine, { view: { renderer, next: renderer.next, prev: renderer.prev } })
    const results = await Promise.all([engine.advance("next"), engine.advance("next"), engine.advance("previous")])
    expect(results).toEqual([{ ok: false, superseded: true }, { ok: false, superseded: true }, { ok: true }])
    expect(renderer.next).not.toHaveBeenCalled()
    expect(renderer.prev).toHaveBeenCalledOnce()
  })

  it("运行中被替代的旧错误静默，当前操作的真实错误仍可重试", async () => {
    const renderer = rendererStub()
    const engine = engineWith(renderer)
    let started!: () => void
    let release!: () => void
    const running = new Promise<void>(resolve => { started = resolve })
    const wait = new Promise<void>(resolve => { release = resolve })
    Object.assign(engine, { view: {
      renderer,
      next: async () => { started(); await wait; throw new Error("旧操作错误") },
      prev: async () => { throw new Error("原件暂不可用") },
    } })
    const first = engine.advance("next")
    await running
    const last = engine.advance("previous")
    release()
    expect(await first).toEqual({ ok: false, superseded: true })
    expect(await last).toEqual({ ok: false, reason: "原件暂不可用", retryable: true })
  })
})
