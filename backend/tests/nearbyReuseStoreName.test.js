/**
 * 店名锚点匹配 —— v1.13.520（业主 2026-12-25 拍板 P0 部分）
 *
 * 背景：原「半径×10%」几何容差（320→32m、500→50m）连「同一门店的另一个落点」都覆盖不了。
 * 生产同名门店多点位实测偏移 1/6/10/28/35/42/63/85/102/105/113m… ⇒ 32m 只覆盖 20%、50m 只 33%。
 *
 * v1.13.520 规则（在 v1.13.506 邻近复用上**叠加**）：
 *   · 同 city_month + 同半径 + 服务码覆盖 —— 原硬约束一条不放宽
 *   · 店名相似度（归一化后字符 2-gram Jaccard）≥ 0.45
 *   · 两点距离 ≤ 500m（兼作同城约束）
 *   · 名称只是加分：几何容差内命中照旧（不看名字）；同名但 >500m ⛔；名称不像 >容差 ⛔
 *
 * 测试手法：
 *   A/B 用真 findNearbyReuse 函数 + 临时 SQLite 库（直接插 purchases 行）；
 *   C 段走真 fetchPointPopulation（stub fetch 计数）：验证调用点确实把 storeName 传进来。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const tmpDb = path.join(os.tmpdir(), `r4b-nearreuse-name-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

const POP1001 = { p0_sum: '120000', p1_sum: '30000', p2_sum: '8000', pall_sum: '158000' }
const PT = { lng: 121.51, lat: 31.30 } // 上海附近
const LAT_80M = 80 / 111320 // 约 80m（纬度方向）

let db
let A, B
let findNearbyReuse, normalizeStoreName, storeNameSimilarity
let NAME_ANCHOR_MAX_DIST_M, NAME_SIM_THRESHOLD
let fetchPointPopulation
let _resetQueues
let upstreamCalls = 0

beforeAll(async () => {
  vi.stubGlobal('fetch', async (url) => {
    const u = String(url)
    if (u.includes('getAuthorization')) {
      return { ok: true, status: 200, json: async () => ({ code: 200, data: 'fake-token' }) }
    }
    if (u.includes('getCityMonth')) {
      return { ok: true, status: 200, json: async () => ({ code: 200, data: ['2026-09', '2026-10'] }) }
    }
    if (u.includes('smartsteps.com')) {
      upstreamCalls++
      return { ok: true, status: 200, json: async () => ({ code: 200, data: { '1001': POP1001 } }) }
    }
    return undefined
  })

  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  const nr = await import('../src/utils/nearbyReuse.js')
  findNearbyReuse = nr.findNearbyReuse
  normalizeStoreName = nr.normalizeStoreName
  storeNameSimilarity = nr.storeNameSimilarity
  NAME_ANCHOR_MAX_DIST_M = nr.NAME_ANCHOR_MAX_DIST_M
  NAME_SIM_THRESHOLD = nr.NAME_SIM_THRESHOLD
  fetchPointPopulation = (await import('../src/routes/smartsteps.js')).fetchPointPopulation
  _resetQueues = (await import('../src/utils/userQueue.js'))._resetQueues

  const ins = (name) => Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota) VALUES (?, ?, 'x', 'user', 10)`
  ).run(name, `${name}@test.local`).lastInsertRowid)
  A = ins('nrname_a')
  B = ins('nrname_b')
  db.prepare(`UPDATE admin_quota SET initial_quota = 100, remaining_quota = 10 WHERE id = 1`).run()
})

afterAll(() => {
  vi.unstubAllGlobals()
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
})

beforeEach(() => {
  _resetQueues?.()
  upstreamCalls = 0
  db.prepare('DELETE FROM purchases').run()
  try { db.prepare('DELETE FROM smartsteps_cache').run() } catch { /* 忽略 */ }
  db.prepare(`UPDATE admin_quota SET remaining_quota = 10 WHERE id = 1`).run()
  db.prepare('UPDATE users SET quota = 10').run()
})

const dataOf = (codes = ['1001']) => {
  const out = {}
  for (const c of codes) out[c] = c === '1001' ? POP1001 : { v: 1 }
  return { querySuccess: true, apiResult: out }
}

function insertPurchase({
  userId, lng = PT.lng, lat = PT.lat, radius = 500, month = '202606',
  storeName = '龙湖天街吴泾店', codes = ['1001'], status = 'active'
} = {}) {
  const data = dataOf(codes)
  const id = db.prepare(`
    INSERT INTO purchases (user_id, store_name, store_type, center_lng, center_lat, radius, city_month, quota_used, status, result_data)
    VALUES (?, ?, '测试', ?, ?, ?, ?, 1, ?, ?)
  `).run(userId, storeName, lng, lat, JSON.stringify([radius]), month, status, JSON.stringify(data)).lastInsertRowid
  return Number(id)
}

const opts = (over = {}) => ({
  viewerId: B, lng: PT.lng, lat: PT.lat, radius: 500, cityMonth: '202606',
  wantCodes: ['1001'], storeName: '吴泾龙湖天街店', ...over
})

describe('A. 归一化与 2-gram 相似度（纯函数）', () => {
  it('归一化：NFKC 全半角 / 空白 / 括号 / 标点 / 大小写，只做格式归一不做词序重排', () => {
    expect(normalizeStoreName(' 龙湖天街（吴泾店） ')).toBe('龙湖天街吴泾店')
    expect(normalizeStoreName('龙湖天街·吴泾店')).toBe('龙湖天街吴泾店')
    expect(normalizeStoreName('ＡＢＣ １２３')).toBe('abc123')
    expect(normalizeStoreName(null)).toBe('')
    expect(normalizeStoreName(undefined)).toBe('')
    // 词序不同的两个名字归一化后仍不同 —— 靠相似度吃
    expect(normalizeStoreName('龙湖天街吴泾店')).not.toBe(normalizeStoreName('吴泾龙湖天街店'))
  })

  it('相似度：词序调换 0.50 / 缺城市前缀 0.78~0.80 可过；不同分店 0.30~0.33 不过；相等=1、空=0', () => {
    expect(storeNameSimilarity('龙湖天街吴泾店', '吴泾龙湖天街店')).toBeCloseTo(0.50, 2)
    expect(storeNameSimilarity('南京仙林金鹰湖滨天地店', '仙林金鹰湖滨天地店')).toBeCloseTo(0.80, 2)
    expect(storeNameSimilarity('苏州尹山湖歌林公园店', '尹山湖歌林公园店')).toBeCloseTo(0.78, 2)
    expect(storeNameSimilarity('龙湖天街吴泾店', '龙湖天街虹桥店')).toBeLessThan(NAME_SIM_THRESHOLD)
    expect(storeNameSimilarity('龙湖天街吴泾店', '龙湖天街××路店')).toBeLessThan(NAME_SIM_THRESHOLD)
    expect(storeNameSimilarity('龙湖天街吴泾店', '龙湖天街吴泾店')).toBe(1)
    expect(storeNameSimilarity('龙湖天街吴泾店', '')).toBe(0)
    expect(storeNameSimilarity(null, undefined)).toBe(0)
  })

  it('常量冻结：距离上限 500m、相似度阈值 0.45', () => {
    expect(NAME_ANCHOR_MAX_DIST_M).toBe(500)
    expect(NAME_SIM_THRESHOLD).toBe(0.45)
  })
})

describe('B. findNearbyReuse 店名锚点行为', () => {
  it('🔴 同店词序不同 + 距 80m（> 500 档几何容差 50m）+ 同月同半径同服务 ⇒ 命中（matchType=storeName）', async () => {
    const aid = insertPurchase({ userId: A, storeName: '龙湖天街吴泾店' })
    const hit = await findNearbyReuse(db, opts({ lat: PT.lat + LAT_80M, storeName: '吴泾 龙湖天街店' }))
    expect(hit, '同名门店 500m 内应命中').toBeTruthy()
    expect(hit.matchType).toBe('storeName')
    expect(hit.table).toBe('purchases')
    expect(hit.purchaseId).toBe(aid)
    expect(hit.distanceMeters).toBeGreaterThan(70)
    expect(hit.distanceMeters).toBeLessThan(90)
    expect(hit.data['1001']).toBeTruthy()
  })

  it('全角括号/空格归一化后同店 ⇒ 命中', async () => {
    insertPurchase({ userId: A, storeName: '龙湖天街（吴泾店）' })
    const hit = await findNearbyReuse(db, opts({ lat: PT.lat + LAT_80M, storeName: '龙湖天街(吴泾店)' }))
    expect(hit).toBeTruthy()
    expect(hit.matchType).toBe('storeName')
  })

  it('同名但 > 500m ⇒ 不命中（防同名错店/脏坐标）', async () => {
    insertPurchase({ userId: A, storeName: '龙湖天街吴泾店' })
    const farLat = 600 / 111320 // 600m
    expect(await findNearbyReuse(db, opts({ lat: PT.lat + farLat, storeName: '龙湖天街吴泾店' }))).toBeNull()
    // 边界内 480m 仍命中
    const nearLat = 480 / 111320
    const hit = await findNearbyReuse(db, opts({ lat: PT.lat + nearLat, storeName: '龙湖天街吴泾店' }))
    expect(hit, '480m ≤ 500m 应命中').toBeTruthy()
    expect(hit.matchType).toBe('storeName')
  })

  it('不同店名 + 距 80m（超几何容差 50m）⇒ 不命中（名称不像不得放行）', async () => {
    insertPurchase({ userId: A, storeName: '龙湖天街吴泾店' })
    expect(await findNearbyReuse(db, opts({ lat: PT.lat + LAT_80M, storeName: '完全不同的店' }))).toBeNull()
    expect(await findNearbyReuse(db, opts({ lat: PT.lat + LAT_80M, storeName: '龙湖天街虹桥店' }))).toBeNull()
  })

  it('同名 80m 但半径档不同 ⇒ 不命中（半径是整圆，不可混）', async () => {
    insertPurchase({ userId: A, radius: 2000, storeName: '龙湖天街吴泾店' })
    expect(await findNearbyReuse(db, opts({ lat: PT.lat + LAT_80M, radius: 500, storeName: '龙湖天街吴泾店' }))).toBeNull()
  })

  it('同名 80m 但不同月 ⇒ 不命中', async () => {
    insertPurchase({ userId: A, month: '202606', storeName: '龙湖天街吴泾店' })
    expect(await findNearbyReuse(db, opts({ lat: PT.lat + LAT_80M, cityMonth: '202607', storeName: '龙湖天街吴泾店' }))).toBeNull()
  })

  it('同名 80m 但服务码不覆盖 ⇒ 不命中；只回 B 要的字段', async () => {
    insertPurchase({ userId: A, storeName: '龙湖天街吴泾店', codes: ['1001', '1005'] })
    // B 要 1001 + 1003，A 没买 1003 ⇒ 不命中
    expect(await findNearbyReuse(db, opts({ lat: PT.lat + LAT_80M, wantCodes: ['1001', '1003'], storeName: '龙湖天街吴泾店' }))).toBeNull()
    // B 只要 1001 ⇒ 命中，且只回 1001（不带 1005）
    const hit = await findNearbyReuse(db, opts({ lat: PT.lat + LAT_80M, wantCodes: ['1001'], storeName: '龙湖天街吴泾店' }))
    expect(hit).toBeTruthy()
    expect(Object.keys(hit.data)).toEqual(['1001'])
  })

  it('本人行不参与（viewerId=A）⇒ 不命中', async () => {
    insertPurchase({ userId: A, storeName: '龙湖天街吴泾店' })
    expect(await findNearbyReuse(db, opts({ viewerId: A, lat: PT.lat + LAT_80M, storeName: '龙湖天街吴泾店' }))).toBeNull()
  })

  it('几何容差内命中照旧（不看名字）：30m 不同店名 ⇒ matchType=nearby', async () => {
    const aid = insertPurchase({ userId: A, storeName: '龙湖天街吴泾店' })
    const hit = await findNearbyReuse(db, opts({ lat: PT.lat + 0.00027, storeName: '完全不同的名字' })) // ~30m ≤ 50m
    expect(hit).toBeTruthy()
    expect(hit.matchType).toBe('nearby')
    expect(hit.purchaseId).toBe(aid)
  })

  it('A 的 store_name 为空 / B 未传 storeName ⇒ 不走店名锚点（仍只看几何）', async () => {
    insertPurchase({ userId: A, storeName: '' })
    expect(await findNearbyReuse(db, opts({ lat: PT.lat + LAT_80M, storeName: '龙湖天街吴泾店' }))).toBeNull()

    db.prepare('DELETE FROM purchases').run()
    insertPurchase({ userId: A, storeName: '龙湖天街吴泾店' })
    expect(await findNearbyReuse(db, opts({ lat: PT.lat + LAT_80M, storeName: '' }))).toBeNull()
    expect(await findNearbyReuse(db, { viewerId: B, lng: PT.lng, lat: PT.lat + LAT_80M, radius: 500, cityMonth: '202606', wantCodes: ['1001'] })).toBeNull()
  })
})

describe('C. 调用点贯通（fetchPointPopulation 真实走一遍）', () => {
  it('同名门店 80m：不打上游、扣 B 1 次、写 B 自己的履历、池不动', async () => {
    insertPurchase({ userId: A, lng: PT.lng, lat: PT.lat, radius: 500, month: '202606', storeName: '龙湖天街吴泾店' })
    const r = await fetchPointPopulation(db, { id: B, role: 'user' }, {
      lng: PT.lng, lat: PT.lat + LAT_80M, radius: 500, cityMonth: '202606', storeName: '吴泾 龙湖天街店'
    })
    expect(r.ok).toBe(true)
    expect(r.body.quotaUsed).toBe(1)
    expect(r.body.source).toBe('fresh') // 508 口径：B 无感
    expect(upstreamCalls, '店名锚点命中不许调上游').toBe(0)
    const rows = db.prepare('SELECT * FROM purchases WHERE user_id = ?').all(B)
    expect(rows).toHaveLength(1)
    expect(Number(rows[0].quota_used)).toBe(1)
    expect(db.prepare('SELECT remaining_quota r FROM admin_quota WHERE id = 1').get().r).toBe(10)
  })

  it('不同店名 80m 超容差：走真实上游（店名锚点不误放行）', async () => {
    insertPurchase({ userId: A, lng: PT.lng, lat: PT.lat, radius: 500, month: '202606', storeName: '龙湖天街吴泾店' })
    const r = await fetchPointPopulation(db, { id: B, role: 'user' }, {
      lng: PT.lng, lat: PT.lat + LAT_80M, radius: 500, cityMonth: '202606', storeName: '毫不相干的名字'
    })
    expect(r.ok).toBe(true)
    expect(upstreamCalls, '不同店名 + 超容差 ⇒ 必须调上游').toBe(1)
  })
})

describe('D. 源码守卫（口径防回退）', () => {
  const NR = read('backend/src/utils/nearbyReuse.js')
  const SS = read('backend/src/routes/smartsteps.js')

  it('nearbyReuse 含店名锚点常量与两级判定；店名只做加分不替代几何', () => {
    expect(NR).toContain('export const NAME_ANCHOR_MAX_DIST_M = 500')
    expect(NR).toContain('export const NAME_SIM_THRESHOLD = 0.45')
    expect(NR).toContain('export function normalizeStoreName')
    expect(NR).toContain('export function storeNameSimilarity')
    expect(NR).toContain("matchType = 'nearby'")
    expect(NR).toContain("matchType = 'storeName'")
    expect(NR).toContain('row.store_name')
  })

  it('两个调用点都把 storeName 传进 findNearbyReuseDetailed', () => {
    // v1.13.521：调用点改用 findNearbyReuseDetailed（同时拿严格命中与 1km 候补）
    const calls = [...SS.matchAll(/findNearbyReuseDetailed\(db,\s*\{([\s\S]*?)\}\)/g)].map((m) => m[1])
    expect(calls.length).toBeGreaterThanOrEqual(2)
    for (const c of calls) expect(c).toContain('storeName')
  })
})
