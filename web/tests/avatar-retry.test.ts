import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { watchAvatarRetry } from "../src/app/avatar-retry"

describe("会话头像请求恢复", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
    vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }))
    vi.stubGlobal("navigator", { onLine: true })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("连续失败只自动补试两次，恢复事件合并且成功后停止", () => {
    const retry = vi.fn()
    watchAvatarRetry(0, retry)
    window.dispatchEvent(new Event("pageshow"))
    vi.advanceTimersByTime(999)
    expect(retry).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(retry).toHaveBeenCalledTimes(1)
    watchAvatarRetry(1, retry)
    vi.advanceTimersByTime(2999)
    expect(retry).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(retry).toHaveBeenCalledTimes(2)
    watchAvatarRetry(2, retry)
    window.dispatchEvent(new Event("pageshow"))
    vi.advanceTimersByTime(60000)
    expect(retry).toHaveBeenCalledTimes(2)
    window.dispatchEvent(new Event("online"))
    document.dispatchEvent(new Event("visibilitychange"))
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }))
    vi.advanceTimersByTime(300)
    expect(retry).toHaveBeenCalledTimes(3)
    window.dispatchEvent(new Event("online"))
    vi.advanceTimersByTime(60000)
    expect(retry).toHaveBeenCalledTimes(3)
  })

  it("离线和后台不请求，恢复到前台或从往返缓存还原时仍可补试", () => {
    const retry = vi.fn()
    watchAvatarRetry(0, retry)
    Object.assign(navigator, { onLine: false })
    vi.advanceTimersByTime(2000)
    Object.assign(document, { visibilityState: "hidden" })
    Object.assign(navigator, { onLine: true })
    window.dispatchEvent(new Event("online"))
    vi.advanceTimersByTime(1000)
    expect(retry).not.toHaveBeenCalled()
    Object.assign(document, { visibilityState: "visible" })
    document.dispatchEvent(new Event("visibilitychange"))
    vi.advanceTimersByTime(300)
    expect(retry).toHaveBeenCalledTimes(1)
    watchAvatarRetry(3, retry)
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }))
    vi.advanceTimersByTime(300)
    expect(retry).toHaveBeenCalledTimes(2)
  })

  it("更换账号或卸载后，取消待执行的计时器和恢复监听", () => {
    const retry = vi.fn()
    const dispose = watchAvatarRetry(1, retry)
    dispose()
    window.dispatchEvent(new Event("online"))
    document.dispatchEvent(new Event("visibilitychange"))
    vi.advanceTimersByTime(30000)
    expect(retry).not.toHaveBeenCalled()
  })
})
