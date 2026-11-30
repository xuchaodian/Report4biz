/**
 * v1.13.435 三项口径修补的守卫
 *   A. 开店余地：≥2 个已配映射的品牌 ⇒ 必须选「分析品牌」（网格无品牌可继承）
 *   B. 网点优化·竞争强度：条件不成立 ≠ 0 家竞品（⛔ 不许落进「无竞品」绿灯）
 *   C. 网点优化·自家相互蚕食：只在我的门店之间算（原来把四图层合并算）
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

const SRC = fs.readFileSync(
  path.resolve(__dirname, '../../frontend/src/views/MapView.vue'), 'utf8'
)

// 取两个锚点之间的片段，避免跨段断言串味
function slice(from, to) {
  const i = SRC.indexOf(from)
  const j = SRC.indexOf(to, i + 1)
  expect(i, `找不到起点：${from}`).toBeGreaterThan(-1)
  expect(j, `找不到终点：${to}`).toBeGreaterThan(i)
  return SRC.slice(i, j)
}

describe('A. 开店余地：≥2 个已配映射品牌必须选分析品牌', () => {
  it('A1 「已配映射品牌」只数非空数组（显式全量/空集不拦人）', () => {
    expect(SRC).toContain('const competitionScopedBrands = computed')
    expect(SRC).toContain("Object.keys(map).filter((k) => Array.isArray(map[k]) && map[k].length > 0)")
    expect(SRC).toContain('const potentialBrandRequired = computed(() => competitionScopedBrands.value.length >= 2)')
  })

  it('A2 按钮置灰 + 函数内兜底（⛔ 只置灰不判断会被回车/脚本绕过）', () => {
    expect(SRC).toContain(':disabled="potentialBrandRequired && !potentialBrand"')
    expect(SRC).toContain('请先选择「分析品牌」')
  })

  it('A3 恰 1 个映射品牌时自动选中（老行为留空＝全量，白丢映射）', () => {
    expect(SRC).toContain('competitionScopedBrands.value.length === 1')
    expect(SRC).toContain('potentialBrand.value = competitionScopedBrands.value[0]')
  })

  it('A4 弹窗里说明「全量≈占比最大的品牌」，不能只说“请选择”', () => {
    expect(SRC).toContain('全量≈竞品库里占比最大的那个品牌')
  })
})

describe('B. 竞争强度：条件不成立不许变成「无竞品」', () => {
  it('B1 分池返回 gap 的三条来源：未填品牌 / 映射为空 / 所选品牌不在映射内', () => {
    expect(SRC).toContain("gap: '门店未填品牌'")
    expect(SRC).toContain('的竞品映射为空')
    expect(SRC).toContain('所选竞争品牌不在「${key}」映射内')
  })

  it('B2 gap 先于分类处理，filterKey 必须是 notApplicable（⛔ 不得走 noMyNoComp）', () => {
    const seg = slice('if (gap) {', 'for (const p of compPool)')
    expect(seg).toContain("filterKey: 'notApplicable'")
    expect(seg).toContain('gapCount++')
    expect(seg, '不适用必须画灰虚线').toContain("dashArray: '5,5'")
    expect(seg).not.toContain('noMyNoComp')
  })

  it('B3 图例与筛选都含 notApplicable（否则灰圈无处解释、也无法关）', () => {
    expect(SRC).toContain('{ key: \'notApplicable\', color: \'#909399\', label: \'不适用（无法按品牌取竞品池）\' }')
    expect(SRC).toContain('hasMyHasComp: true, notApplicable: true')
  })

  it('B3b 🔴 筛选默认值必须单一真源：开弹窗时的重置不许再手写 4 键字面量', () => {
    // 实测踩过：`selectStoreCircleMode` 里手写 4 键对象，把新增的 notApplicable 抹掉
    // ⇒ 灰圈一个不画、图例也不列，963 家门店只剩 387 家（滨寿司）出现
    expect(SRC).toContain('const CIRCLE_FILTER_DEFAULTS')
    expect(SRC).toContain('storeCircleFilters.value.competition = { ...CIRCLE_FILTER_DEFAULTS.competition }')
    expect(SRC, '重置处又手写了字面量').not.toContain(
      'storeCircleFilters.value.competition = { noMyNoComp: true'
    )
    // 缺键按可见处理，别让历史状态把新分类藏掉
    expect(SRC).toContain('compFilters[item.key] !== false')
    expect(SRC).toContain('compFilters.notApplicable === false')
  })

  it('B4 零映射的老账号仍走全量（⛔ 不能因为没品牌就全判不适用）', () => {
    expect(SRC).toContain('const hasMapping = Object.keys(scopeMap).length > 0')
    expect(SRC).toContain('hasMapping ? { points: null, gap: \'门店未填品牌\'')
  })

  it('B5 跨品牌标注：按本店品牌取池的圈要写明口径', () => {
    expect(SRC).toContain("const scopeTag = scope === 'mapped' ? `（${store.brand}口径）` : ''")
    expect(SRC).toContain('不同品牌之间数字不可横向比较')
  })
})

describe('C. 自家相互蚕食：只算我的门店', () => {
  it('C1 圆心集合按 _type 过滤', () => {
    expect(SRC).toContain("const overlapStores = validStores.filter(s => s._type === '我的门店')")
    expect(SRC).toContain('可见的「我的门店」少于 2 家')
  })

  it('C2 矩阵/着色/分组/提示全部改用 overlapStores', () => {
    const seg = slice('// ==== 门店重合度模式', 'sceneDone.overlap = true')
    expect(seg.match(/overlapStores\./g).length).toBeGreaterThanOrEqual(4)
    // 只允许「定义 overlapStores」那一行出现 validStores；注释里回顾旧实现不算
    const rest = seg.replace("const overlapStores = validStores.filter(s => s._type === '我的门店')", '')
    const code = rest.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
    expect(code, '蚕食段仍引用四图层合并的 validStores').not.toContain('validStores')
  })

  it('C3 对话框说明写明谁不参与', () => {
    expect(SRC).toContain('按重叠率着色（竞品/品牌门店/购物中心不参与）')
  })
})
