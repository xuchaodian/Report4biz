/**
 * 拖拽把手内「关闭按钮点不动」回归守卫（v1.13.433）
 *
 * 背景 bug（生产实测）：地图页 → 门店工具 → 按商圈查询 → 输入「徐家汇」→ 查询 →
 * 点右上角 ❌ 弹窗不关。**查询前也关不掉**（用户只是在查询后才注意到）。
 *
 * 根因：`useDraggable.onPointerDown()` 在把手上无条件
 *   ① `e.preventDefault()`   ② `setPointerCapture()`
 * 两者叠加会把按钮的 click 直接吃掉（❌ 在 `<button><svg><path/></svg></button>` 内，
 * 真实点击落在 path 上，但捕获/阻止默认后 click 根本没有派发到按钮）。
 * 同类受害者：定位门店 / 查询行政界 / 门店商圈图例 / 门店商圈模式图例 /
 * 联通人口面板（SmartstepsPanel）／ POI 搜索结果面板（后者是 mousedown.prevent）。
 *
 * 修法（唯一收口）：`useDraggable` 统一跳过把手内的可交互控件；
 * 老的 `@mousedown.prevent` 写法必须改成 handler 内条件 preventDefault。
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const read = (p) => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8')

describe('panelCloseGuard：拖拽把手不得吞掉关闭按钮 click', () => {
  const util = read('frontend/src/utils/useDraggable.js')
  const poi = read('frontend/src/components/PoiResultPanel.vue')
  const map = read('frontend/src/views/MapView.vue')
  const smart = read('frontend/src/components/SmartstepsPanel.vue')

  it('useDraggable 在 preventDefault / setPointerCapture 之前就跳过可交互目标', () => {
    expect(util).toMatch(/function isInteractiveTarget\s*\(/)
    expect(util).toMatch(/INTERACTIVE_SELECTOR/)
    expect(util).toMatch(/'button'/)
    expect(util).toMatch(/\[role="button"\]/)
    const i = util.indexOf('const onPointerDown = (e) =>')
    expect(i).toBeGreaterThan(-1)
    const body = util.slice(i, util.indexOf('const onPointerMove', i))
    expect(body).toMatch(/isInteractiveTarget\(e\)\s*\)?\s*return/)
    expect(body.indexOf('isInteractiveTarget(e)')).toBeLessThan(body.indexOf('preventDefault()'))
    expect(body.indexOf('isInteractiveTarget(e)')).toBeLessThan(body.indexOf('setPointerCapture'))
  })

  it('模板层不许再用 @mousedown.prevent 兜住整个把手', () => {
    expect(poi).not.toMatch(/@mousedown\.prevent/)
    expect(poi).toMatch(/@mousedown="startDrag"/)
    const i = poi.indexOf('const startDrag = (e) =>')
    const body = poi.slice(i, i + 420)
    expect(body).toMatch(/closest\(/)
    expect(body).toMatch(/preventDefault/)
  })

  it('MapView 三块共用面板 + 门店商圈图例都走同一个 useDraggable', () => {
    expect((map.match(/@pointerdown="onSearchPanelDragStart"/g) || []).length).toBe(3)
    expect(map).toMatch(/@pointerdown="onLegendDragStart"/)
    expect(map).toMatch(/panelSelector: '\.store-search-panel'/)
    expect(map).toMatch(/onPointerDown: onGridLegendDragStart/)
    // 网格图例的 ❌ 原先靠 @pointerdown.stop 绕行，保留不冲突
    expect(map).toMatch(/class="grid-legend-close"[\s\S]{0,160}@pointerdown\.stop/)
  })

  it('SmartstepsPanel 的关闭按钮位于拖拽把手内，受同一收口保护', () => {
    expect(smart).toMatch(/@pointerdown="startDrag"/)
    expect(smart).toMatch(/class="close-btn" @click="close"/)
    expect(smart).toMatch(/useDraggable\(/)
  })

  it('负样本自检：去掉收口后本守卫必须变红（防止断言恒真）', () => {
    const broken = util.replace(/if \(isInteractiveTarget\(e\)\) return[^\n]*\n/, '')
    expect(broken).not.toBe(util)
    expect(broken).not.toMatch(/if \(isInteractiveTarget\(e\)\) return/)
  })
})
