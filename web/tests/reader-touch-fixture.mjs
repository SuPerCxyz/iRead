// 浏览器合成真实触摸序列，由引擎决定滚动，不直接改写 scrollTop。
export async function swipe(page, sideways = false) {
  const session = await page.context().newCDPSession(page)
  const send = (type, i) => session.send("Input.dispatchTouchEvent", {
    type, touchPoints: type === "touchEnd" ? [] : [{
      id: 1, x: sideways ? 320 - i * 40 : 191, y: sideways ? 414 : 655 - i * 20,
    }],
  })
  try {
    await send("touchStart", 0)
    for (let i = 1; i <= (sideways ? 6 : 20); i++) {
      await send("touchMove", i)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
    }
    await send("touchEnd")
  } finally { await session.detach() }
}
