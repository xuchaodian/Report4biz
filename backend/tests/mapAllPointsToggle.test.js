/**
 * 地图「全显示 / 聚合」切换守卫 —— v1.13.454
 *
 * 业主需求：「地图页面上显示的各类门店现在默认是聚合显示，能在右下角"全屏地图"按钮上方
 * 添加一个"全显示/聚合"切换按钮，让用户可以根据需要选择全显示或聚合吗？」
 *
 * 这个改动最容易在**将来**出问题的地方，不是按钮本身，而是**图层宿主的创建点**：
 * 原先 6 处各写一遍 `dataToShow.length > 500 ? L.markerClusterGroup(...) : L.layerGroup()`，
 * 加模式切换若逐处改，必然漏掉一两处 ⇒ 症状是「切了全显示，某个图层还是气泡」，
 * 而且只在特定图层开关组合下复现 —— 极难排查。故把策略收进 `createPointLayerHost(count)`，
 * 本测试就是钉死"不许再回到各写一份"。
 *
 * 另三类守卫：
 *   · businessLayer 有**两处**创建点（初次加载 + 可见集变化时重建），漏掉后者会出现
 *     「切了全显示 → 门店筛选一变 → 又退回气泡」；
 *   · 切换函数必须「超阈值弹确认、取消不切换、与统一聚合/热力图互斥」；
 *   · 按钮位置的数值关系（225 = 183 + 34 + 8），改布局不许忘同步。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const SRC = fs.readFileSync(path.resolve(ROOT, '../frontend/src/views/MapView.vue'), 'utf8')

/** 抠出某个函数的函数体（按大括号配对，够用且不依赖 AST） */
function bodyOf(fnName) {
  const start = SRC.indexOf(fnName)
  if (start < 0) return ''
  const braceStart = SRC.indexOf('{', start)
  if (braceStart < 0) return ''
  let depth = 0
  for (let i = braceStart; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++
    else if (SRC[i] === '}') {
      depth--
      if (depth === 0) return SRC.slice(braceStart, i + 1)
    }
  }
  return ''
}

/**
 * 按「前缀」抠函数体：只要前缀还在就能定位，签名改了也不影响。
 *
 * 🔴 为什么需要它：`bodyOf('function createBusinessLayerHost()')` 这种**带完整签名**的写法，
 *    一旦有人给函数加个参数（`(count)`），`indexOf` 就找不到 ⇒ 返回 '' ⇒
 *    `expect('').not.toMatch(...)` 全部通过 ⇒ **守卫静默变绿**。
 *    证伪时实测踩到了这一点（往门店工厂里塞回 `count > 500` 后，D1 依然通过）。
 */
function fnBody(prefix) {
  const start = SRC.indexOf(prefix)
  if (start < 0) return ''
  const braceStart = SRC.indexOf('{', start)
  if (braceStart < 0) return ''
  let depth = 0
  for (let i = braceStart; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++
    else if (SRC[i] === '}') {
      depth--
      if (depth === 0) return SRC.slice(braceStart, i + 1)
    }
  }
  return ''
}

describe('A. 图层宿主必须统一走 createPointLayerHost', () => {
  it('A1 工厂函数存在，且全显示模式返回 L.layerGroup()', () => {
    expect(SRC).toContain('function createPointLayerHost(count)')
    const body = bodyOf('function createPointLayerHost(count)')
    expect(body).toContain('if (showAllPoints.value) return L.layerGroup()')
    expect(body).toContain('count > 500')
  })

  it('A2 三个自适应图层共 6 处创建点，全部改调工厂函数', () => {
    // 竞品 ×2、品牌门店 ×2、购物中心 ×2（每个图层都有"初次渲染"和"数据/筛选变化后重建"两条路径）
    const calls = SRC.match(/createPointLayerHost\(dataToShow\.length\)/g) || []
    expect(calls.length).toBe(6)
  })

  it('A3 ⛔ 不得残留裸三元（dataToShow.length > 500 ? markerClusterGroup : layerGroup）', () => {
    expect(SRC).not.toMatch(/dataToShow\.length\s*>\s*500\s*\?\s*L\.markerClusterGroup/)
  })

  it('A4 businessLayer 的两处创建点都必须走专用工厂', () => {
    // 出现 `businessLayer = createBusinessLayerHost()` 的次数 = 创建点数量
    const assigns = SRC.match(/businessLayer = createBusinessLayerHost\(\)/g) || []
    expect(assigns.length, 'businessLayer 有两个创建点（初次加载 + 可见集变化重建），漏一个就会"切了又退回去"').toBe(2)
  })

  it('A5 门店宿主工厂：聚合模式下无条件聚合，且保留 disableClusteringAtZoom: 17', () => {
    const body = fnBody('function createBusinessLayerHost')
    expect(body.length, 'createBusinessLayerHost 函数体没抠到 —— 被改名了？').toBeGreaterThan(20)
    expect(body).toContain('if (showAllPoints.value) return L.layerGroup()')
    expect(body).toContain('L.markerClusterGroup(')
    expect(body).toContain('disableClusteringAtZoom: 17')
    // 🔴 v1.13.456 的回归点：门店图层**不许**套「>500 才聚合」的自适应阈值，
    //    否则 ≤500 家门店的账号切回聚合时宿主是 layerGroup ⇒ 不聚合，刷新才恢复。
    expect(body, '门店图层又套上了 >500 阈值 —— ≤500 家的账号会「切回聚合不聚合」').not.toMatch(/>\s*500/)
  })
})

describe('B. 切换函数的行为契约', () => {
  it('B1 阈值常量与确认框文案都在，且确认按钮是「仍要展开」', () => {
    expect(SRC).toMatch(/ALL_POINTS_WARN_THRESHOLD\s*=\s*5000/)
    expect(SRC).toContain('全部展开可能卡顿')
    expect(SRC).toContain('仍要展开')
  })

  it('B2 取消确认 ⇒ 直接 return（⛔ 不能"先切了再说"）', () => {
    const body = bodyOf('const toggleShowAllPoints = async ()')
    expect(body).toMatch(/catch \(e\) \{ return \}/)
  })

  it('B3 与「统一聚合 / 热力图」互斥（两者都是把点合并/铺满的渲染）', () => {
    const body = bodyOf('const toggleShowAllPoints = async ()')
    expect(body).toMatch(/if \(showCluster\.value\) showCluster\.value = false/)
    expect(body).toMatch(/if \(showHeatmap\.value\)/)
  })

  it('B4 重建走「只换容器」（rehostLayer），⛔ 不重跑 loadXXX、不重新取数', () => {
    const body = bodyOf('const rebuildPointLayers = ()')
    // 门店图层必须显式传 isBusiness=true（否则回落到「>500 才聚合」，小账号切回不聚合）
    expect(body).toContain('rehostLayer(businessLayer, true)')
    expect(body).toContain('rehostLayer(competitorLayer)')
    expect(body).toContain('rehostLayer(brandStoreLayer)')
    expect(body).toContain('rehostLayer(shoppingCenterLayer)')
    // 🔴 与 mapFirstPaintPrefetchGuard 的边界：重建路径**不得**引入 skipFetch 调用。
    //    那条守卫防的是「数据没到就 skipFetch ⇒ 渲染 0 条」，两处约束必须同时成立。
    expect(body).not.toContain('loadShoppingCenters(true)')
    expect(body).not.toMatch(/loadCompetitors\(true\)/)
    expect(body).not.toMatch(/loadBrandStores\(true\)/)
  })

  it('B4b rehostLayer 空图层原样返回，且按 isBusiness 选不同工厂', () => {
    const body = bodyOf('const rehostLayer = (oldLayer, isBusiness = false)')
    expect(body).toContain('if (!children.length) return oldLayer')
    // 门店走专用工厂；其余图层才用「>500 才聚合」
    expect(body).toContain('isBusiness ? createBusinessLayerHost() : createPointLayerHost(children.length)')
    // 原显隐状态要保留：在图上才放回去，不在图上就别硬塞
    expect(body).toContain('const wasOnMap = map.hasLayer(oldLayer)')
  })

  it('B5 点数统计认「空数组 = 0 个可见」，⛔ 不能因为 length 为 0 就回退成总数', () => {
    const body = bodyOf('const countPointsForAllMode = ()')
    expect(body).toMatch(/if \(Array\.isArray\(vis\)\) return vis\.length/)
  })

  it('B6 全显示状态要持久化（pointsAll），刷新后不回退', () => {
    expect(SRC).toContain('pointsAll: showAllPoints.value')
    expect(SRC).toMatch(/boolPref\(_layerPrefs\.pointsAll, false\)/)
  })
})

describe('C. 按钮与布局', () => {
  it('C1 按钮存在，带 aria-pressed 与两态文案', () => {
    expect(SRC).toContain('class="map-nav-toggle map-points-toggle"')
    expect(SRC).toContain(':aria-pressed="showAllPoints"')
    expect(SRC).toContain("{{ showAllPoints ? '全显示' : '聚合' }}")
  })

  it('C2 位置必须 absolute + bottom:225（= 全屏按钮 183 + 高 34 + 间距 8）', () => {
    expect(SRC).toMatch(/\.map-points-toggle \{\s*\n\s*bottom: 225px;/)
    // 全屏按钮的基线数值不能被悄悄改掉而不动 225
    expect(SRC).toMatch(/\.map-nav-toggle \{[\s\S]{0,400}?bottom: 183px;/)
  })

  it('C3 ⛔ 不得用 fixed 定位（只会认视口，顶栏收起时会脱离右下这一列）', () => {
    const i = SRC.indexOf('.map-points-toggle {')
    expect(i).toBeGreaterThan(-1)
    expect(SRC.slice(i, i + 120)).not.toContain('fixed')
  })

  it('C4 全显示态用「白底蓝框」与全屏按钮的实心蓝区分（避免两个实心按钮分不清当前态）', () => {
    expect(SRC).toContain('.map-points-toggle[aria-pressed="true"]')
    const i = SRC.indexOf('.map-points-toggle[aria-pressed="true"]')
    const block = SRC.slice(i, i + 300)
    expect(block).toContain('background: #fff')
    expect(block).toContain('border: 1px solid var(--brand-primary)')
  })
})

/**
 * D 组是 v1.13.456 的回归守卫。
 *
 * 454 上线后的真实反馈：「点聚合 → 全显示，再点全显示，地图没聚合，要刷新一次才行」。
 * 根因：`rehostLayer` 用 `createPointLayerHost(children.length)` 选宿主，而那个工厂带
 * 「>500 才聚合」的自适应阈值 —— **我的门店 ≤500 家时被建成 layerGroup**，于是不聚合；
 * 刷新走 `loadMarkers` 又是无条件 cluster，所以"刷新一下就好了"。
 *
 * 这条 bug 只在**小账号**复现（大账号 3000 家永远 >500，测不出来），
 * 所以必须用结构化断言钉死：门店图层的聚合是**无条件**的，配置只允许写在一处。
 */
describe('D. 门店图层聚合必须无条件（v1.13.456 回归）', () => {
  it('D1 门店宿主工厂里不许出现「>500」阈值', () => {
    const body = fnBody('function createBusinessLayerHost')
    expect(body.length, 'createBusinessLayerHost 函数体没抠到 —— 守卫会假绿').toBeGreaterThan(20)
    expect(body).not.toMatch(/>\s*500/)
  })

  it('D2 loadMarkers / reloadBusinessLayer 不得再手写聚合配置（单一真源）', () => {
    // 注释里常引用旧写法（解释为什么改掉），必须剥离，否则假红
    const strip = (s) => s.split('\n')
      .filter((l) => {
        const t = l.trim()
        return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'))
      })
      .join('\n')
    for (const fn of ['const loadMarkers = async', 'const reloadBusinessLayer = ()']) {
      const body = strip(bodyOf(fn))
      expect(body, `${fn} 里又手写了 L.markerClusterGroup —— 应改调 createBusinessLayerHost()`)
        .not.toContain('markerClusterGroup')
      expect(body, `${fn} 没有走 createBusinessLayerHost`).toContain('createBusinessLayerHost()')
    }
  })

  it('D3 rehostLayer 的 isBusiness 缺省为 false（其余图层行为不变）', () => {
    expect(SRC).toContain('const rehostLayer = (oldLayer, isBusiness = false)')
  })
})
