/**
 * 购物中心品牌 logo 上地图 —— v1.13.498 守卫
 *
 * 守卫点：
 *   A. 7 个库内 brand 值与静态素材一一对应（宝龙系 → baolong.png 别名不能丢）
 *   B. MapView 三处购物中心打点全部走唯一真源 createShoppingCenterIcon；
 *      icon 工具保留面积缩放 + object-fit:contain（宽 wordmark 不许拉伸）
 *   C. brand 必须进 light（渲染依赖），但页面列表仍不显示 brand 列
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MALL_BRAND_ICONS, mallBrandIconUrl } from '../../frontend/src/utils/mallBrandIcons.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const readSrc = (p) => fs.readFileSync(path.join(root, p), 'utf8')

const EXPECTED_BRANDS = ['万达广场', '吾悦广场', '华润万象系', '龙湖天街系', '印象系', '宝龙系', '爱琴海']

describe('A. 品牌映射与素材', () => {
  it('A1 7 个库内品牌值一一命中；空值/未收录返回 null', () => {
    expect(Object.keys(MALL_BRAND_ICONS).sort()).toEqual([...EXPECTED_BRANDS].sort())
    expect(mallBrandIconUrl('宝龙系')).toBe('/mall-brands/baolong.png')
    expect(mallBrandIconUrl('')).toBe(null)
    expect(mallBrandIconUrl('未收录品牌')).toBe(null)
  })

  it('A2 每个映射都有随 dist 发布的非空 PNG 素材', () => {
    for (const [brand, url] of Object.entries(MALL_BRAND_ICONS)) {
      const file = path.join(root, 'frontend/public', url)
      expect(fs.existsSync(file), `${brand} 缺素材 ${file}`).toBe(true)
      const buf = fs.readFileSync(file)
      expect(buf.subarray(1, 4).toString()).toBe('PNG')
      expect(buf.length).toBeGreaterThan(1000)
    }
  })
})

describe('B. 地图渲染', () => {
  const map = readSrc('frontend/src/views/MapView.vue')
  const util = readSrc('frontend/src/utils/map.js')

  it('B1 三处打点全走 createShoppingCenterIcon（⛔ 残留直接 createSvgIcon mall）', () => {
    expect(map).toContain("createShoppingCenterIcon(s, '#9370db')")
    expect((map.match(/createShoppingCenterIcon\(store\)/g) || []).length).toBe(2)
    expect(map).not.toContain("'mall', mallSizeScale")
  })

  it('B2 按 brand 取 logo，且保留面积缩放与 contain', () => {
    expect(map).toContain('const url = mallBrandIconUrl(store && store.brand)')
    expect(util).toContain('export function createMallBrandIcon')
    expect(util).toContain('object-fit:contain')
    expect(util).toContain('transform:scale(${scale})')
  })
})

describe('C. 数据与列表口径', () => {
  it('C1 light 必须带 brand（缺列 ⇒ 1,160 家静默回落通用图标）', () => {
    const route = readSrc('backend/src/routes/shopping-centers.js')
    const line = route.split('\n').find(l => l.includes("? 'id, name, store_code"))
    expect(line).toBeTruthy()
    expect(line).toContain(', brand')
  })

  it('C2 购物中心页面列表仍不显示 brand 列', () => {
    const view = readSrc('frontend/src/views/ShoppingCenterView.vue')
    const tpl = view.slice(0, view.indexOf('<script setup>'))
    expect(tpl).not.toMatch(/<el-table-column[^>]*\bprop="brand"/)
  })
})
