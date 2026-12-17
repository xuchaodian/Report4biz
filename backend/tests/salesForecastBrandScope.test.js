/**
 * v1.13.436 销售预测：半径竞品数按「本店品牌 → 竞品映射」收窄（训练与推理同口径）
 *
 * ── 为什么必须有这份守卫 ───────────────────────────────────────────────
 * 344~435 已把商圈竞争分 / 体检信号灯 / 地图追踪 / 网点优化全部收到品牌映射下，
 * 唯独销售预测的 `comp500` 特征还在 `SELECT ... FROM competitors` 全量取
 * （utils/forecastNearby.js 头部有完整来龙去脉）。一个账号同时有滨寿司和食其家时，
 * 滨寿司门店的 comp500 里混进了食其家的竞品 ⇒ 「竞争越密、坪效越低」被噪声稀释，
 * 训练与推理两头都偏。
 *
 * 三条底线（少一条就等于没改）：
 *   ① **训练与推理同口径**：训练用样本店自己的品牌、推理用候选店品牌；
 *   ② 未配置 / 品牌不属于该账号 ⇒ 全量（老行为逐字节不变，⛔ 不许把别人的竞品误杀）；
 *   ③ 已配置但空集 ⇒ 真 0 家（⛔ 不许退化成全量）。
 *
 * 手法：临时库（`_tmpDbEnv.mjs` 必须第一个 import）+ 真 sql.js + 真 SQL，
 *   不 mock db —— 要证明 `competitorWhere()` 拼出来的语句真的跑得通。
 */
import { tmpDb, tmpGeo, cleanupTmpEnv } from './_tmpDbEnv.mjs'   // 🔴 必须第一个
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'

import { initDatabase, getDb } from '../src/models/database.js'
import { countNearby, compScopeForStore, fingerprintBrandScopes } from '../src/utils/forecastNearby.js'

/** 圆心：滨寿司候选店所在位置 */
const CENTER = { lat: 31.1950, lng: 121.4300 }
const U = 101        // 双品牌账号（滨寿司 + 食其家）
const U2 = 102       // 另一个账号，验证「品牌不属于该账号 ⇒ 全量」

/** getDb() 只暴露 exec / prepare，没有 run —— 这里统一走 exec（测试库不需写盘） */
const q = (v) => "'" + String(v ?? '').replace(/'/g, "''") + "'"

function insMarker(db, { brand, name, lat, lng, userId = U }) {
  db.exec(
    `INSERT INTO markers (name, brand, store_type, city, latitude, longitude, user_id, merged_into)
     VALUES (${q(name)}, ${q(brand)}, '已开业', '测试市', ${Number(lat)}, ${Number(lng)}, ${Number(userId)}, NULL)`
  )
}

function insComp(db, { brand, name, lat, lng, userId = U, status = '正常' }) {
  db.exec(
    `INSERT INTO competitors (name, brand, city, latitude, longitude, user_id, status)
     VALUES (${q(name)}, ${q(brand)}, '测试市', ${Number(lat)}, ${Number(lng)}, ${Number(userId)}, ${q(status)})`
  )
}

/**
 * 500m 内的竞品（纬度 0.001° ≈ 111m）：
 *   寿司郎 111m / 元气寿司 222m / 麦当劳 334m / 肯德基 445m —— 都在圈内
 *   星巴克 1113m —— 圈外，用来验证半径仍生效
 */
const COMPS = [
  { brand: '寿司郎', name: '寿司郎A', lat: 31.1960, lng: 121.4300 },
  { brand: '元气寿司', name: '元气A', lat: 31.1970, lng: 121.4300 },
  { brand: '麦当劳', name: '麦A', lat: 31.1980, lng: 121.4300 },
  { brand: '肯德基', name: '肯A', lat: 31.1990, lng: 121.4300 },
  { brand: '星巴克', name: '星A', lat: 31.2050, lng: 121.4300 }
]
const ALL_IN_500 = 4

function seedBase(db) {
  insMarker(db, { brand: '滨寿司', name: '滨寿司·A', ...CENTER })
  insMarker(db, { brand: '食其家', name: '食其家·B', lat: 31.1952, lng: 121.4302 })
  insMarker(db, { brand: '滨寿司', name: '滨寿司·远', lat: 31.2600, lng: 121.4300 })   // 圈外，只用于「品牌属于该账号」
  insMarker(db, { brand: '未知x', name: '别人的店', lat: 31.1950, lng: 121.4300, userId: U2 })
  for (const c of COMPS) insComp(db, c)
}

function setMap(db, myBrand, competitors, { userId = U, mode = 'map' } = {}) {
  db.exec(`INSERT INTO brand_competitor_scope (user_id, my_brand, mode) VALUES (${Number(userId)}, ${q(myBrand)}, ${q(mode)})`)
  if (mode === 'all') return
  for (const c of competitors) {
    db.exec(`INSERT INTO brand_competitor_map (user_id, my_brand, competitor_brand)
             VALUES (${Number(userId)}, ${q(myBrand)}, ${q(c)})`)
  }
}

beforeAll(async () => {
  await initDatabase()
})

beforeEach(() => {
  const db = getDb()
  for (const t of ['markers', 'competitors', 'brand_competitor_scope', 'brand_competitor_map']) {
    try { db.exec(`DELETE FROM ${t}`) } catch { /* 表不存在就跳过 */ }
  }
  seedBase(db)
})

afterAll(() => {
  cleanupTmpEnv()
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
  try { fs.rmSync(tmpGeo, { recursive: true, force: true }) } catch { /* 忽略 */ }
  void path
})

const near = (brand, userId = U, isAdmin = false) =>
  countNearby(getDb(), CENTER.lat, CENTER.lng, 500, userId, isAdmin, brand)

describe('A. 三态语义（与 competitorScope.js 严格一致）', () => {
  it('A1 已配置 ⇒ 只数映射内的竞品品牌', () => {
    setMap(getDb(), '滨寿司', ['寿司郎', '元气寿司'])
    const r = near('滨寿司')
    expect(r.scoped).toBe(true)
    expect(r.comp).toBe(2)
    // v1.13.451：自有门店同样按**同品牌**收窄 —— 圈内只有「滨寿司·A」，
    // 同账号的「食其家·B」(24m) 不算（跨品牌不蚕食）。
    // ⚠️ 这里没传 excludeStoreId，所以 A 自己仍被计入（1 家），与训练侧口径的区别见下面 D6。
    expect(r.my).toBe(1)
    expect(r.myScoped).toBe(true)
  })

  it('A2 未配置 ⇒ 全量（老行为不变，⛔ 不许把未配置当成空集）', () => {
    const r = near('食其家')
    expect(r.scoped).toBe(false)
    expect(r.comp).toBe(ALL_IN_500)
  })

  it('A3 品牌不属于该账号（别人家的品牌）⇒ 全量，⛔ 不许误杀', () => {
    setMap(getDb(), '未知x', ['寿司郎'], { userId: U2 })
    const r = near('未知x', U)
    expect(r.scoped).toBe(false)
    expect(r.comp).toBe(ALL_IN_500)
  })

  it('A4 空映射 ⇒ 真 0 家（⛔ 退化回全量就等于把「明确无竞品」抹掉）', () => {
    setMap(getDb(), '滨寿司', [])
    const r = near('滨寿司')
    expect(r.scoped).toBe(true)
    expect(r.comp).toBe(0)
  })

  it('A5 mode=all（显式全量）⇒ 全量，且 scoped=false（前端不该标口径）', () => {
    setMap(getDb(), '滨寿司', [], { mode: 'all' })
    const r = near('滨寿司')
    expect(r.scoped).toBe(false)
    expect(r.comp).toBe(ALL_IN_500)
  })

  it('A6 半径仍然生效（圈外的星巴克不进任何口径）', () => {
    expect(near('滨寿司').comp).toBeLessThanOrEqual(ALL_IN_500)
    const wide = countNearby(getDb(), CENTER.lat, CENTER.lng, 1500, U, false, '滨寿司')
    expect(wide.comp).toBe(ALL_IN_500 + 1)
  })

  it('A7 停业竞品不计数（与全站口径一致）', () => {
    insComp(getDb(), { brand: '寿司郎', name: '关掉的', lat: 31.1960, lng: 121.4300, status: '店铺已关' })
    expect(near('食其家').comp).toBe(ALL_IN_500)
  })
})

describe('B. 训练与推理同口径', () => {
  it('B1 两个品牌在同一圆心取到不同家数（证明确实按品牌分池，不是一份池子）', () => {
    setMap(getDb(), '滨寿司', ['寿司郎', '元气寿司'])
    setMap(getDb(), '食其家', ['麦当劳'])
    const a = near('滨寿司')
    const b = near('食其家')
    expect(a.comp).toBe(2)
    expect(b.comp).toBe(1)
    expect(a.my).toBe(b.my)   // 自有门店数不受竞品口径影响
  })

  it('B2 同参数重复调用结果稳定（特征不能抖，否则模型训练无意义）', () => {
    setMap(getDb(), '滨寿司', ['寿司郎'])
    expect(near('滨寿司').comp).toBe(near('滨寿司').comp)
  })

  it('B3 compScopeForStore 的三态与 countNearby 的 scoped 一致', () => {
    setMap(getDb(), '滨寿司', ['寿司郎'])
    expect(compScopeForStore(getDb(), U, '滨寿司')).toMatchObject({ scoped: true, compBrands: ['寿司郎'] })
    expect(compScopeForStore(getDb(), U, '食其家')).toMatchObject({ scoped: false, compBrands: null })
    expect(compScopeForStore(getDb(), U, '')).toMatchObject({ scoped: false, compBrands: null })
  })
})

describe('C. L3 模型缓存口径指纹', () => {
  it('C1 改映射 ⇒ 指纹必变（⛔ 否则样本数不变就复用旧模型，训练/推理悄悄分叉）', () => {
    setMap(getDb(), '滨寿司', ['寿司郎'])
    const f1 = fingerprintBrandScopes(getDb(), U, ['滨寿司'])
    getDb().exec(`DELETE FROM brand_competitor_map WHERE user_id = ${U} AND my_brand = '滨寿司'`)
    getDb().exec(`INSERT INTO brand_competitor_map (user_id, my_brand, competitor_brand)
                  VALUES (${U}, '滨寿司', '麦当劳')`)
    const f2 = fingerprintBrandScopes(getDb(), U, ['滨寿司'])
    expect(f1).not.toBe(f2)
  })

  it('C2 品牌集合与顺序都归一：同一组品牌换个顺序指纹不变', () => {
    setMap(getDb(), '滨寿司', ['寿司郎'])
    setMap(getDb(), '食其家', ['麦当劳'])
    const a = fingerprintBrandScopes(getDb(), U, ['滨寿司', '食其家'])
    const b = fingerprintBrandScopes(getDb(), U, ['食其家', ' 滨寿司 '])
    expect(a).toBe(b)
    expect(a).toContain('滨寿司=')
  })

  it('C3 多一个品牌 ⇒ 指纹不同（不同训练集不能共用缓存）', () => {
    setMap(getDb(), '滨寿司', ['寿司郎'])
    const one = fingerprintBrandScopes(getDb(), U, ['滨寿司'])
    const two = fingerprintBrandScopes(getDb(), U, ['滨寿司', '食其家'])
    expect(one).not.toBe(two)
  })
})

describe('D. 调用点守卫（源码级：本批次最容易漏的就是某个调用点没传品牌）', () => {
  const SRC = fs.readFileSync(path.resolve(__dirname, '../src/routes/sales-forecast.js'), 'utf8')
  const NEARBY = fs.readFileSync(path.resolve(__dirname, '../src/utils/forecastNearby.js'), 'utf8')
  // ⚠️ 断言只能看代码：注释里为了说明「⛔ 不要这么写」必然出现被禁的字面量，
  //    直接扫全文会把注释当成违规（本批实测踩过一次）
  const stripComments = (s) => s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').map(l => l.replace(/(^|[^:])\/\/.*$/, '$1')).join('\n')
  const NEARBY_CODE = stripComments(NEARBY)

  it('D1 routes 里不许再有第二份 competitors 计数 SQL', () => {
    expect(SRC).not.toContain('SELECT latitude, longitude FROM competitors')
    expect(SRC).toContain("from '../utils/forecastNearby.js'")
  })

  it('D2 唯一实现走 competitorWhere（⛔ 手写 brand IN）', () => {
    expect(NEARBY_CODE).toContain('competitorWhere(compBrands)')
    // 只禁「品牌白名单 IN」，`status NOT IN (...)` 属正常过滤
    expect(NEARBY_CODE).not.toMatch(/brand\s+IN\s*\(/i)
    expect(NEARBY_CODE).not.toMatch(/UPPER\(TRIM\(COALESCE/i)
  })

  it('D3 所有计数调用都带品牌：训练=m.brand / 参照=ref.brand / 推理=cand.brand', () => {
    const calls = SRC.match(/countNearby\([^)]*\)/g) || []
    expect(calls.length).toBeGreaterThanOrEqual(4)
    for (const c of calls) {
      // calcRadiusPoints 内部转发 myBrand 是对的；其余必须显式取该店自己的品牌
      // v1.13.451：训练/参照多带一个 `{ excludeStoreId: ... }`，故不再要求以 `)` 紧邻收尾
      expect(c, `漏传品牌：${c}`).toMatch(/,\s*(m|ref|cand)\.brand\b|,\s*myBrand\b/)
    }
    const pts = SRC.match(/calcRadiusPoints\([^)]*\)/g) || []
    // 1 处定义（参数名 myBrand）+ 1 处调用（cand.brand）
    expect(pts.some(p => /cand\.brand\)$/.test(p))).toBe(true)
  })

  it('D6 训练与参照店必须排除自身（否则每家店白送 +1 家自有门店）', () => {
    // 训练集：样本店 = markers 行 ⇒ 必须传自己的 id
    expect(SRC).toMatch(/countNearby\(db, m\.latitude, m\.longitude[^)]*m\.brand,\s*\{\s*excludeStoreId:\s*m\.id\s*\}\)/)
    // 参照店：ref 是转换对象，id 字段叫 storeId
    expect(SRC).toMatch(/countNearby\(db, ref\.lat, ref\.lng[^)]*ref\.brand,\s*\{\s*excludeStoreId:\s*ref\.storeId\s*\}\)/)
    // 候选点位不在 markers 里 ⇒ ⛔ 不许传（传了就永不算"周边已有同品牌店"）
    const candCalls = SRC.match(/countNearby\(db, cand\.latitude[^)]*\)/g) || []
    expect(candCalls.length).toBe(2)
    for (const c of candCalls) expect(c).not.toContain('excludeStoreId')
  })

  it('D4 L3 缓存 key 必须含口径指纹（v1.13.493 起在 predictCore 内用 userId）', () => {
    expect(SRC).toContain('fingerprintBrandScopes(db, userId, trainSet.map')
    expect(SRC).toContain("+ '_s' + scopeFp")
  })

  it('D5 半径点位回带口径给前端（否则数字变了却没人解释）', () => {
    expect(SRC).toContain("out.compScope = nb.scoped ? 'mapped' : 'all'")
    expect(SRC).toContain('out.scopeBrand = nb.scoped')
  })
})

describe('E. 用户可见文案（口径不同必须标）', () => {
  const VIEW = fs.readFileSync(path.resolve(__dirname, '../../frontend/src/views/SalesForecastView.vue'), 'utf8')
  const PROV = fs.readFileSync(path.resolve(__dirname, '../../frontend/src/utils/dataProvenance.js'), 'utf8')

  it('E1 结果卡点位环境标出「按哪个品牌映射收窄」', () => {
    expect(VIEW).toContain("result.radiusPoints.compScope === 'mapped'")
    expect(VIEW).toContain('品牌映射收窄')
  })

  it('E2 数据口径卡有一条「竞品口径」，且写明训练与推理同口径', () => {
    expect(PROV).toContain("label: '竞品口径'")
    expect(PROV).toContain('训练与推理同口径')
    expect(PROV).toContain('全量竞品（该门店品牌未配置竞品映射）')
  })
})
