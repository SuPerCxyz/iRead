import assert from "node:assert/strict"

export async function calendarWeekCount(page) {
  const root = page.locator(".iread-home-streak")
  const weeks = await root.evaluate(node =>
    Math.max(1, Math.min(52, Math.floor((node.getBoundingClientRect().width - 16) / 16))))
  await page.locator(`.iread-home-streak[data-weeks="${weeks}"]`).waitFor()
  const labels = await root.locator(".iread-home-streak__month").evaluateAll(nodes =>
    nodes.filter(node => node.textContent).map(node => {
      const { left, right } = node.getBoundingClientRect()
      return { left, right }
    }))
  for (let i = 1; i < labels.length; i++) {
    assert.ok(labels[i - 1].right <= labels[i].left, "相邻月份标签不能重叠")
  }
  return weeks
}
