/**
 * v1.13.434：竞争门店追踪的「品牌口径」由映射反推
 *
 * 修的问题：选「寿司郎」时，原实现
 *   ① 我的门店＝全品牌 ⇒ 1 公里内的食其家被算成「已覆盖」；
 *   ② 其他竞品＝除追踪品牌外全量 ⇒ 麦当劳/肯德基也进「其他竞品」。
 * 实测 uid=26 的 117 个寿司郎圆心：绿档 62 家，按滨寿司口径只有 19 家是真的。
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { resolveBrandOwners } from '../../frontend/src/utils/brandScope.js'

// 与生产一致：同一集团两个自有品牌，两套映射**完全不相交**
const SCOPE = {
  滨寿司: ['如鮨寿司', '寿司郎', '小菜园', '新发现', '绿茶', '金匠'],
  食其家: ['乡村基', '吉野家', '大米先生', '池奈', '米村拌饭', '老乡鸡', '肯德基', '谷田稻香', '马记永', '麦当劳'],
}

describe('A. resolveBrandOwners 反查', () => {
  it('A1 寿司郎 ⇒ 归属滨寿司，其他竞品不含自身、不含食其家那套', () => {
    const r = resolveBrandOwners(SCOPE, '寿司郎')
    expect(r.ownBrands).toEqual(['滨寿司'])
    expect(r.compBrands).not.toContain('寿司郎')
    expect(r.compBrands).toEqual(['如鮨寿司', '小菜园', '新发现', '绿茶', '金匠'])
    expect(r.compBrands).not.toContain('麦当劳')
  })

  it('A2 麦当劳 ⇒ 归属食其家，其他竞品不含寿司郎', () => {
    const r = resolveBrandOwners(SCOPE, '麦当劳')
    expect(r.ownBrands).toEqual(['食其家'])
    expect(r.compBrands).not.toContain('麦当劳')
    expect(r.compBrands).toHaveLength(9)
    expect(r.compBrands).not.toContain('寿司郎')
  })

  it('A3 品牌名有空格/大小写差异也要命中（归一比较）', () => {
    expect(resolveBrandOwners(SCOPE, '  寿司郎 ').ownBrands).toEqual(['滨寿司'])
    expect(resolveBrandOwners({ 'bin shou si': ['SUSHILANG'] }, 'sushilang').ownBrands)
      .toEqual(['bin shou si'])
  })

  it('A4 未配置 / 不在任何映射 ⇒ 空归属（调用方按全量并明示）', () => {
    expect(resolveBrandOwners(SCOPE, '海底捞')).toEqual({ ownBrands: [], compBrands: [] })
    expect(resolveBrandOwners({}, '寿司郎')).toEqual({ ownBrands: [], compBrands: [] })
    expect(resolveBrandOwners(SCOPE, '')).toEqual({ ownBrands: [], compBrands: [] })
  })

  it('A5 🔴 值为 null（显式全量）不构成归属声明 —— 否则每家店都被算进来', () => {
    const r = resolveBrandOwners({ 食其家: null, 滨寿司: SCOPE['滨寿司'] }, '寿司郎')
    expect(r.ownBrands).toEqual(['滨寿司'])
    expect(resolveBrandOwners({ 食其家: null }, '寿司郎').ownBrands).toEqual([])
  })

  it('A6 显式空集 ⇒ 不归属（0 家就是 0 家，⛔ 不得当全量）', () => {
    expect(resolveBrandOwners({ 滨寿司: [] }, '寿司郎').ownBrands).toEqual([])
  })

  it('A7 多个自有品牌都映射到同一竞品 ⇒ 并集，且竞品集合去重', () => {
    const r = resolveBrandOwners(
      { 甲: ['寿司郎', '小菜园'], 乙: ['寿司郎', '小菜园', '绿茶'] }, '寿司郎'
    )
    expect(r.ownBrands).toEqual(['甲', '乙'])
    expect(r.compBrands).toEqual(['小菜园', '绿茶'])
  })
})

describe('B. MapView 追踪分支必须真的用上口径（源码守卫）', () => {
  const SRC = fs.readFileSync(
    path.resolve(__dirname, '../../frontend/src/views/MapView.vue'), 'utf8'
  )

  it('B1 我的门店按反查到的自有品牌过滤', () => {
    expect(SRC).toContain('resolveBrandOwners')
    expect(SRC, '我的门店未按自有品牌收窄 ⇒ 食其家会被算成已覆盖').toContain(
      'ownKeys.has(normBrand(s.brand))'
    )
  })

  it('B2 其他竞品按映射收窄，且用归一比较（⛔ 精确串比较会漏空格/大小写）', () => {
    expect(SRC).toContain('compKeys.has(normBrand(c.brand))')
    expect(SRC, '仍在使用精确串比较排除追踪品牌').not.toContain('c.brand !== trackBrand.value')
    expect(SRC).toContain('normBrand(c.brand) !== trackKey')
  })

  it('B3 反查不到映射时必须明示（⛔ 静默按全量）', () => {
    expect(SRC).toContain('if (!tScope.scoped)')
    expect(SRC).toContain('结果会偏多')
  })

  it('B4 口径说明要同时出现在弹窗与图例上（图例用短版 + title 存全量）', () => {
    // 弹窗：完整句（有空间写完品牌清单）
    expect(SRC).toContain('v-if="trackScopeText"')
    // 图例：短版正文 + title 挂完整清单（完整句会把面板撑到 500px+ 挡住地图）
    expect(SRC).toContain("storeCircleMode === 'track' && trackScopeLegendText")
    expect(SRC).toContain(':title="trackScopeText"')
    expect(SRC).toContain('maxWidth: \'240px\'')
  })
})
