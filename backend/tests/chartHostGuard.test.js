/**
 * 图表「容器为 0×0」回归守卫（v1.13.476）
 *
 * 背景 bug（生产实测，2026-12-10）：进入「竞品门店 → 开关店监测」时
 * 「各品牌开关店 → 本期对比」整块空白，点「刷新」也没用；
 * 切到「各期趋势」再切回「本期对比」才显示。
 *
 * 根因：el-tabs 的非活动面板是 `display:none`，而 SnapshotMonitorPanel 是随
 * CompetitorView 一起挂载的（默认 Tab＝竞品列表），onMounted → fetchDiff →
 * loadDiffSummary 在**面板还隐藏时**就 echarts.init 了，clientWidth=0 ⇒ 画布 0×0。
 * 之后切到该 Tab 没有任何 resize，点「刷新」只是 setOption ⇒ 永远空白；
 * 切换视图会把容器 DOM 摘掉重建，`getDom() !== el` 触发重新 init 才恢复正常。
 *
 * 修法（两条同时）：① 容器没有真实尺寸时**不 init**（`canRender` 卡口）；
 * ② ResizeObserver 盯容器，从隐藏变可见就补画（切 Tab / 侧栏收起 / 窗口缩放都能自愈）。
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const read = (p) => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8')

const src = read('frontend/src/components/competitor/SnapshotMonitorPanel.vue')

const slice = (s, start, end) => {
  const i = s.indexOf(start)
  const j = s.indexOf(end, i)
  expect(i).toBeGreaterThan(-1)
  expect(j).toBeGreaterThan(i)
  return s.slice(i, j)
}
const summaryBody = (s) => slice(s, 'const renderSummaryChart = () => {', 'const onSummaryResize')
const trendBody = (s) => slice(s, 'const renderTrendChart = () => {', '// 切口径只重画')

const GUARD = 'if (!canRender(el)) return'
// ⚠️ 必须「存在」且「在 init 之前」两件一起判：只比索引时 -1 会恒小于任何位置 ⇒ 假绿灯
const guardBeforeInit = (b) => b.includes(GUARD) && b.indexOf(GUARD) < b.indexOf('echarts.init(el)')

describe('chartHostGuard：隐藏面板里不得 init 出 0×0 画布', () => {
  it('canRender 以 clientWidth/clientHeight 判真实尺寸', () => {
    expect(src).toMatch(/const canRender = \(el\) =>[^\n]*clientWidth > 0[^\n]*clientHeight > 0/)
  })

  it('两个 render 都必须先过 canRender 卡口，再做 echarts.init', () => {
    expect(guardBeforeInit(summaryBody(src))).toBe(true)
    expect(guardBeforeInit(trendBody(src))).toBe(true)
  })

  it('两个 render 都把容器交给 observeHost（各自的重画函数）', () => {
    expect(summaryBody(src)).toMatch(/observeHost\(el, renderSummaryChart\)/)
    expect(trendBody(src)).toMatch(/observeHost\(el, renderTrendChart\)/)
    // 重画入口必须是自己的 render，不能互相调错
    expect(summaryBody(src)).not.toMatch(/observeHost\(el, renderTrendChart\)/)
    expect(trendBody(src)).not.toMatch(/observeHost\(el, renderSummaryChart\)/)
  })

  it('ResizeObserver 只在「尺寸由 0 变正」时重画（隐藏状态不动，避免白跑）', () => {
    expect(src).toMatch(/new ResizeObserver\(/)
    const i = src.indexOf('new ResizeObserver(')
    const body = src.slice(i, i + 520)
    expect(body).toMatch(/en\.target\.clientWidth/)
    expect(body).toMatch(/continue/)
  })

  it('替换 / 卸载都要解绑观察，避免旧 DOM 留着还回调', () => {
    for (const b of [summaryBody(src), trendBody(src)]) {
      expect(b).toMatch(/unobserveHost\(/)
    }
    const i = src.indexOf('onUnmounted(')
    const body = src.slice(i, i + 420)
    expect(body).toMatch(/hostObserver\.disconnect\(\)/)
  })

  it('容器尺寸变过时按当前尺寸重排（不只是 init 一次）', () => {
    for (const b of [summaryBody(src), trendBody(src)]) {
      expect(b).toMatch(/\.resize\(\)/)
      expect(b).toMatch(/getWidth\(\) !== el\.clientWidth/)
    }
  })

  it('负样本自检：删掉卡口后上面的判定必须失败（防断言恒真）', () => {
    const broken = src.replace(/\n\s*if \(!canRender\(el\)\) return\n/, '\n  // (removed by negative self-check)\n')
    expect(broken).not.toBe(src)
    const b = summaryBody(broken)
    expect(b.includes(GUARD)).toBe(false)
    expect(guardBeforeInit(b)).toBe(false)
  })
})
