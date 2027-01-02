import { describe, expect, it } from "vitest"

import { estimateRemainingSeconds } from "../src/features/library/use-remaining-time"

const coverage = { total: 720, ranges: [[21, 28], [474, 477]] as [number, number][] }
const run = (startPage: number | null, endPage: number | null, durationSeconds: number) =>
  ({ startPage, endPage, durationSeconds })

describe("首页和详情剩余时间", () => {
  it("66% 的跳读记录不能作为阅读速度", () => {
    const history = [run(477, 477, 2), run(476, 477, 11), run(474, 476, 3), run(28, 474, 31), run(21, 28, 20)]
    expect(estimateRemainingSeconds(66, true, coverage, history)).toBeNull()
  })

  it("排除覆盖中断、回退、缺页、越界和过快的会话，以有效时长加权", () => {
    const history = [run(21, 23, 40), run(474, 477, 60), run(21, 477, 6000),
      run(26, 22, 100), run(null, null, 90), run(474, 721, 4000), run(21, 26, 20)]
    expect(estimateRemainingSeconds(75, true, coverage, history)).toBe(3600)
  })

  it("有效页数和时长都必须充足；阅读起点与终点不展示", () => {
    expect(estimateRemainingSeconds(66, true, coverage, [run(21, 22, 90)])).toBeNull()
    expect(estimateRemainingSeconds(66, true, coverage, [run(21, 23, 59)])).toBeNull()
    for (const percent of [0, 100, NaN]) {
      expect(estimateRemainingSeconds(percent, true, coverage, [run(21, 23, 60)])).toBeNull()
    }
  })

  it("固定页以页间距离和实际进度计算", () => {
    expect(estimateRemainingSeconds(50, false, { total: 3, ranges: [[1, 2]] }, [run(1, 3, 120)])).toBe(60)
  })
})
