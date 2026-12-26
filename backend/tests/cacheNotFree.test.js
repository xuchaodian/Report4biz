/**
 * 缓存归属（批次 463 · 业主 2026-12-07 拍板 C 口径）
 *
 * ── 两代口径（别混）────────────────────────────────────────────────────
 * 381（11-19 拍板）：「缓存只省平台上游成本，不是**用户**的免单凭据」
 *   ⇒ 一律照扣 1 次。当时缓存表**没有归属列**，没法知道"这行是谁付的钱"，
 *     只能假设"任何人都没付过"。
 * 463（12-07 拍板 C）：**同 owner 免、跨 owner 扣**。
 *   ⇒ 缓存行记录 `user_id`＝当初付费调上游的人。
 *     · 命中自己的行 ⇒ 自己付过钱 ⇒ 0 扣费、不新增履历
 *     · 命中别人的行 / 遗留行(user_id=0) ⇒ 照扣 1 次，并给自己写一份
 *     · 对外 API（resale）不参与 C：它一直照扣 1，写入一律 user_id=0
 *
 * ── 测试手法 ─────────────────────────────────────────────────────────
 * 走真实 `fetchPointPopulation`（⛔ 不 mock 本模块，否则被检验的那段根本没执行），
 * 用 `vi.stubGlobal('fetch')` 拦外网并计数：`upstreamCalls` = 「真调了几次联通」。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const tmpDb = path.join(os.tmpdir(), `r4b-cacheowner-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

/** 一段最小合法的联通 1001 报文（与 segment 同结构） */
const POP = { apiResult: { '1001': { p0_sum: '120000', p1_sum: '30000', p2_sum: '8000', pall_sum: '158000' } } }

let db, fetchPointPopulation, migrate
let A, B
/** 真调上游的次数（getAuthorization 的 token 请求不计） */
let upstreamCalls = 0

const PT = { lng: 121.51, lat: 31.30, radius: 1000 }

beforeAll(async () => {
  vi.stubGlobal('fetch', async (url) => {
    const u = String(url)
    if (u.includes('getAuthorization')) {
      return { ok: true, status: 200, json: async () => ({ code: 200, data: 'fake-token' }) }
    }
    upstreamCalls++
    return { ok: true, status: 200, json: async () => ({ code: 200, data: POP }) }
  })

  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  migrate = dbMod.migrateSmartstepsCacheOwner
  fetchPointPopulation = (await import('../src/routes/smartsteps.js')).fetchPointPopulation

  db.prepare(`UPDATE admin_quota SET initial_quota = 100, remaining_quota = 10 WHERE id = 1`).run()
  const ins = (name, role, quota) => Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota) VALUES (?, ?, ?, ?, ?)`
  ).run(name, `${name}@test.local`, 'x', role, quota).lastInsertRowid)
  A = { id: ins('co_a', 'admin', 10), role: 'admin' }
  B = { id: ins('co_b', 'user', 10), role: 'user' }
})

afterAll(async () => {
  vi.unstubAllGlobals()
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
})

beforeEach(() => {
  db.prepare('DELETE FROM purchases').run()
  try { db.prepare('DELETE FROM smartsteps_cache').run() } catch { /* 表还没建 */ }
  db.prepare(`UPDATE admin_quota SET remaining_quota = 10 WHERE id = 1`).run()
  db.prepare('UPDATE users SET quota = 10').run()
  upstreamCalls = 0
})

/** A 先真买一次 ⇒ 缓存里有这个点（owner = A） */
async function boughtByA() {
  const r = await fetchPointPopulation(db, A, { ...PT, storeName: 'A 的点', cityMonth: '202609' })
  expect(r.ok, '前置：A 的首次取数应成功').toBe(true)
  expect(r.body.source).toBe('fresh')
  return r
}

const purchasesOf = (uid) => db.prepare(
  'SELECT id, user_id, radius, city_month, quota_used, status FROM purchases WHERE user_id = ? ORDER BY id'
).all(uid)
const cacheRows = () => db.prepare(
  'SELECT id, user_id, radius, city_month, purchase_id FROM smartsteps_cache ORDER BY user_id, id'
).all()
const poolLeft = () => db.prepare(`SELECT remaining_quota r FROM admin_quota WHERE id = 1`).get().r
/**
 * 删掉某人的履历 —— 用来把链路逼到「② 缓存」那一层。
 * 否则 ① purchases 复用（同半径 + 10m 内）永远先命中，缓存分支压根跑不到，
 * 这条测试就变成了在测 ①（那是 373~382 的领域，不是本次要验的归属判定）。
 */
const dropPurchases = (uid) => db.prepare('DELETE FROM purchases WHERE user_id = ?').run(uid)

describe('C1. 同 owner：自己付过钱 ⇒ 0 扣费', () => {
  it('A 首次取数 ⇒ fresh / 扣 1 次 / 真调上游 1 次 / 缓存行归属 A', async () => {
    const r = await boughtByA()
    expect(r.body.quotaUsed).toBe(1)
    expect(upstreamCalls).toBe(1)
    const rows = cacheRows()
    expect(rows).toHaveLength(1)
    expect(rows[0].user_id, '缓存行必须归到付钱的人名下').toBe(A.id)
    expect(Number(rows[0].purchase_id), 'purchase_id 要指向本次购买').toBe(purchasesOf(A.id)[0].id)
  })

  it('🔴 A 第二次同参数取数 ⇒ own-cache / 0 扣费 / 不新增履历 / 不再调上游', async () => {
    await boughtByA()
    // 故意删掉履历，把链路逼到「② 缓存」（否则 ① 购买复用会先命中）
    dropPurchases(A.id)
    const r = await fetchPointPopulation(db, A, { ...PT, storeName: 'A 的点' })

    expect(r.ok).toBe(true)
    expect(r.body.source).toBe('own-cache')
    expect(r.body.quotaUsed).toBe(0)
    expect(purchasesOf(A.id), '0 扣费就不该新增履历').toHaveLength(0)
    expect(upstreamCalls, '不应再调上游').toBe(1)
    expect(poolLeft(), '池不该再被扣').toBe(9)
  })

  it('A 命中自己的缓存 ⇒ population 可看；履历在时 purchaseId 有效、被删后不死链', async () => {
    const first = await boughtByA()
    // ① 履历还在 ⇒ 走购买复用，指向真实 id
    const reuse = await fetchPointPopulation(db, A, { ...PT, storeName: 'A 的点' })
    expect(reuse.body.source).toBe('purchase')
    expect(reuse.body.purchaseId).toBe(first.body.purchaseId)

    // ② 履历删掉、只剩自己的缓存行 ⇒ 0 扣费且不能返回已死的 purchaseId
    dropPurchases(A.id)
    const own = await fetchPointPopulation(db, A, { ...PT, storeName: 'A 的点' })
    expect(own.body.source).toBe('own-cache')
    expect(own.body.quotaUsed).toBe(0)
    expect(Number(own.body.population?.visit)).toBe(120000)
    expect(own.body.purchaseId, '指向已删履历的 id 会让导出 404').toBeNull()
  })

  it('A 探测自己的缓存 ⇒ own-cache / 数据仍不直出 / 期次保留', async () => {
    await boughtByA()
    dropPurchases(A.id)
    const r = await fetchPointPopulation(db, A, { ...PT, probeOnly: true })
    expect(r.body.source).toBe('own-cache')
    expect(r.body.population).toBeNull()
    expect(r.body.quotaUsed).toBe(0)
    expect(r.body.dataMonth).toBe('202609')
  })
})

describe('C2. 跨 owner：别人的数据 ⇒ 照扣 1 次（v1.13.506：不扣平台池）', () => {
  it('🔴 B 探测 A 的点 ⇒ source=cache，population 必须为 null（不许白看数字）', async () => {
    await boughtByA()
    const r = await fetchPointPopulation(db, B, { ...PT, probeOnly: true, cityMonth: '202609' })
    expect(r.ok).toBe(true)
    // v1.13.508：B 完全无感 ⇒ 探针命中邻近复用也返 source:'none'（与没命中一致，⛔ 不暴露有他人数据）
    expect(r.body.source).toBe('none')
    expect(r.body.population).toBeNull()
    const dump = JSON.stringify(r.body)
    for (const v of ['120000', '30000', '8000', '158000']) expect(dump).not.toContain(v)
  })

  it('🔴 B 真取数 ⇒ 扣 1 次 + 写 B 自己的履历 + 不再调上游 + 给 B 写一份缓存', async () => {
    await boughtByA()
    const before = upstreamCalls
    const r = await fetchPointPopulation(db, B, { ...PT, storeName: 'B 的点', cityMonth: '202609' })

    expect(r.ok).toBe(true)
    // v1.13.508：B 完全无感 ⇒ source 与真调上游一样是 'fresh'
    expect(r.body.source).toBe('fresh')
    expect(r.body.quotaUsed).toBe(1)
    expect(r.body.remainingQuota, '展示口径同 fresh（扣后值 8）；真实池仍不扣，保持 9').toBe(8)
    expect(upstreamCalls, '上游一次都不该多调').toBe(before)

    const rows = purchasesOf(B.id)
    expect(rows, 'B 必须有一条自己的购买履历').toHaveLength(1)
    expect(rows[0].status).toBe('active')
    expect(poolLeft(), 'v1.13.506：复用不扣平台 admin_quota 池').toBe(9)

    const owners = cacheRows().map(x => x.user_id).sort((a, b) => a - b)
    expect(owners, 'A 的行要留着，同时给 B 写一份').toEqual([A.id, B.id].sort((a, b) => a - b))
  })

  it('🔴 B 付过钱之后再取 ⇒ 命中自己的行，0 扣费（C 口径的闭环）', async () => {
    await boughtByA()
    await fetchPointPopulation(db, B, { ...PT, storeName: 'B 的点', cityMonth: '202609' })
    dropPurchases(B.id)          // 逼到缓存层，验「B 也被写了缓存行」
    const r = await fetchPointPopulation(db, B, { ...PT, storeName: 'B 的点', cityMonth: '202609' })
    expect(r.body.source).toBe('own-cache')
    expect(r.body.quotaUsed).toBe(0)
    expect(purchasesOf(B.id), '第二次不该再写履历').toHaveLength(0)
    expect(poolLeft()).toBe(9)
  })

  it('A 自己的行不被 B 顶掉：两行并存、各自归属、purchase_id 各指各的', async () => {
    await boughtByA()
    await fetchPointPopulation(db, B, { ...PT, storeName: 'B 的点', cityMonth: '202609' })
    const rows = cacheRows()
    expect(rows).toHaveLength(2)
    const byA = rows.find(x => x.user_id === A.id)
    const byB = rows.find(x => x.user_id === B.id)
    expect(Number(byA.purchase_id)).toBe(purchasesOf(A.id)[0].id)
    expect(Number(byB.purchase_id)).toBe(purchasesOf(B.id)[0].id)
  })

  it('🔴 v1.13.506：池已耗尽时邻近复用仍可成交（不占上游池），只扣 B 自己的用户配额', async () => {
    await boughtByA()
    db.prepare(`UPDATE admin_quota SET remaining_quota = 0 WHERE id = 1`).run()
    const r = await fetchPointPopulation(db, B, { ...PT, storeName: 'B 的点', cityMonth: '202609' })
    expect(r.ok, '复用不打上游 ⇒ 池=0 也能卖').toBe(true)
    expect(r.body.source).toBe('fresh') // v1.13.508：B 完全无感
    expect(r.body.remainingQuota).toBe(0)
    expect(r.body.quotaUsed).toBe(1)
    expect(r.body.remainingQuota).toBe(0)
    expect(poolLeft(), '平台池保持 0（不扣也不补）').toBe(0)
    expect(purchasesOf(B.id), 'B 照扣 1 次并留下自己的履历').toHaveLength(1)
    // 对照：非复用的真实上游取数在池=0 时仍必须被拦
    const far = await fetchPointPopulation(db, B, { ...PT, lng: 121.6, lat: 31.4, storeName: 'B 远处', cityMonth: '202609' })
    expect(far.ok).toBe(false)
    expect(purchasesOf(B.id)).toHaveLength(1)
  })
})

describe('C3. 遗留 / 对外 API 行（user_id=0）', () => {
  it('user_id=0 的行对任何内部账号都算「别人的」⇒ 照扣 1 次', async () => {
    await boughtByA()
    // 把 A 的行降级成"遗留"（模拟 463 之前产生的行），并清掉履历以逼到缓存层
    db.prepare('UPDATE smartsteps_cache SET user_id = 0, purchase_id = NULL').run()
    dropPurchases(A.id)
    const r = await fetchPointPopulation(db, A, { ...PT, storeName: 'A 的点', cityMonth: '202609' })
    expect(r.body.source).toBe('fresh') // v1.13.508：user_id=0 行同样走邻近复用，对外无感
    expect(r.body.quotaUsed).toBe(1)
  })

  it('对外 API 口径未被 C 破坏：同 key 连写两次仍只 1 行（user_id=0 不被 NULL 语义击穿）', () => {
    const sql = `INSERT OR REPLACE INTO smartsteps_cache
      (user_id, center_lng, center_lat, radius, city_month, services, result_data, purchase_id)
      VALUES (0, ?, ?, ?, ?, ?, ?, NULL)`
    const d = JSON.stringify(POP)
    db.prepare(sql).run(121.5, 31.3, 1000, '202609', '1001', d)
    db.prepare(sql).run(121.5, 31.3, 1000, '202609', '1001', d)
    const n = db.prepare('SELECT COUNT(*) n FROM smartsteps_cache WHERE user_id = 0').get().n
    expect(n, '若 user_id 允许 NULL，这里会变成 2（每次调用都长一行）').toBe(1)
  })

  /**
   * 🔴 这条是 `/query` 归属判定的**唯一行为证据**：`/query` 的 handler 没导出，
   * 只能直接测它用的那个查询函数。硬编码 owner=0（谁都命中同一行）会立刻在这里红。
   */
  it('findCacheRow 必须真的按 owner 过滤：别人的行查不到、自己的行查得到', async () => {
    const { findCacheRow } = await import('../src/routes/smartsteps.js')
    const args = [121.5, 31.3, 1000, '202609', ['1001']]
    // 只给 A 写一行
    db.prepare(`INSERT INTO smartsteps_cache
      (user_id, center_lng, center_lat, radius, city_month, services, result_data, purchase_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`).run(A.id, 121.5, 31.3, 1000, '202609', '1001', JSON.stringify(POP))

    expect(findCacheRow(db, ...args, A.id), 'A 必须查得到自己的行').not.toBeNull()
    expect(findCacheRow(db, ...args, B.id), 'B 绝不能查到 A 的行').toBeNull()
    expect(findCacheRow(db, ...args, 0), 'user_id=0 也不等于任何真实账号').toBeNull()
  })
})

describe('C4. 结构迁移', () => {
  it('旧表（无 user_id）⇒ 迁移后 user_id=0、purchase_id 为空、行数不变', () => {
    db.exec('DROP TABLE IF EXISTS smartsteps_cache')
    db.exec(`CREATE TABLE smartsteps_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      center_lng REAL NOT NULL, center_lat REAL NOT NULL, radius INTEGER NOT NULL,
      city_month TEXT, services TEXT NOT NULL, result_data TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(center_lng, center_lat, radius, city_month, services))`)
    db.prepare(`INSERT INTO smartsteps_cache (center_lng, center_lat, radius, city_month, services, result_data)
                VALUES (?, ?, ?, ?, ?, ?)`).run(121.5, 31.3, 1000, '202609', '1001', JSON.stringify(POP))

    migrate()

    const cols = db.exec('PRAGMA table_info(smartsteps_cache)')[0].values.map(v => v[1])
    expect(cols).toContain('user_id')
    expect(cols).toContain('purchase_id')
    const rows = cacheRows()
    expect(rows).toHaveLength(1)
    expect(rows[0].user_id).toBe(0)
    expect(rows[0].purchase_id).toBeNull()
  })

  it('迁移幂等：再跑一次不重建、不把已有归属刷成 0', () => {
    db.exec('DROP TABLE IF EXISTS smartsteps_cache')
    db.exec(`CREATE TABLE smartsteps_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL DEFAULT 0,
      center_lng REAL NOT NULL, center_lat REAL NOT NULL, radius INTEGER NOT NULL,
      city_month TEXT, services TEXT NOT NULL, result_data TEXT NOT NULL,
      purchase_id INTEGER, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, center_lng, center_lat, radius, city_month, services))`)
    db.prepare(`INSERT INTO smartsteps_cache (user_id, center_lng, center_lat, radius, city_month, services, result_data, purchase_id)
                VALUES (7, ?, ?, ?, ?, ?, ?, NULL)`).run(121.5, 31.3, 1000, '202609', '1001', JSON.stringify(POP))

    migrate()
    migrate()

    const rows = cacheRows()
    expect(rows).toHaveLength(1)
    expect(rows[0].user_id, '已迁移的库不该被再次刷成 0').toBe(7)
    db.prepare('DELETE FROM smartsteps_cache').run()
  })
})

describe('C5. 源码守卫（防口径回退）', () => {
  /** 剥注释：先 HTML 注释、再块注释、再行注释（顺序不可换，见 candidateBriefGuard 踩坑） */
  function strip(src) {
    return src
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1')
  }
  /** 在**原始**源码上按注释锚点切片（strip 之后锚点就没了） */
  function sliceRaw(src, startMark, endMark) {
    const i = src.indexOf(startMark)
    if (i < 0) return ''
    const j = src.indexOf(endMark, i + startMark.length)
    return j > i ? src.slice(i, j) : ''
  }

  const SS_RAW = read('backend/src/routes/smartsteps.js')
  const SS = strip(SS_RAW)
  const RESALE = strip(read('backend/src/routes/resale.js'))

  it('锚点没有漂移（切片非空）', () => {
    expect(sliceRaw(SS_RAW, '── ② 缓存：按归属分两种', '── ③ 都没有')).not.toBe('')
    expect(sliceRaw(SS_RAW, '── 缓存（v1.13.463', 'const gate = checkQuota')).not.toBe('')
  })

  it('🔴 /query 必须先查本人再查他人（顺序反了 = 跨 owner 免单）', () => {
    const q = sliceRaw(SS_RAW, '── 缓存（v1.13.463', 'if (!gate.ok)')
    expect(q.indexOf('findCacheRow')).toBeGreaterThan(-1)
    // v1.13.506：跨账号复用改走 findNearbyReuse（同月+同半径+容差+服务码覆盖），必须在本人命中之后
    expect(q.indexOf('findNearbyReuse')).toBeGreaterThan(q.indexOf('findCacheRow'))
    expect(q).toContain("cacheOwner: 'self'")
    expect(q).toContain('quotaUsed: 0')
    expect(q, '邻近复用必须传 skipPool: !!nearReuse（不占上游池，池=0 也能卖）').toContain('skipPool: !!nearReuse')
  })

  it('🔴 /population 的缓存分支：自己的行 0 扣费、别人的行（邻近复用）照扣 1 次且不扣池', () => {
    const block = strip(sliceRaw(SS_RAW, '── ② 缓存：按归属分两种', '── ③ 都没有'))
    expect(block).toContain("source: 'own-cache'")
    expect(block).toContain('quotaUsed: 0')
    // v1.13.521：改用 findNearbyReuseDetailed（同时拿到 1km 候补做 probeOnly 提示）
    expect(block).toContain('findNearbyReuseDetailed(')
    expect(block).toContain('skipPool: true')
    expect(block).toContain('chargeAndRecord(')
    // v1.13.529：仅 admin 测试历史库存时免配额（其余照扣 1 次）
    expect(block).toContain('quotaUsed: adminFree ? 0 : 1')
    // 探针分支不许直出人口数字：probeOnly 返回块必须在取数/扣费之前，且只能 population: null
    const probeAt = block.indexOf('if (probeOnly)')
    const chargeAt = block.indexOf('checkQuota(db, user?.id, 1, { role: user?.role, skipPool: true })')
    expect(probeAt).toBeGreaterThan(-1)
    expect(chargeAt).toBeGreaterThan(probeAt)
    const probePart = block.slice(probeAt, chargeAt)
    expect(probePart).toContain('population: null')
    expect(probePart).not.toContain('population: pop')
  })

  it('🔴 chargeAndRecord 必须给自己写缓存行（带 user.id + purchaseId）', () => {
    const i = SS.indexOf('function chargeAndRecord')
    expect(i).toBeGreaterThan(-1)
    const fn = SS.slice(i, SS.indexOf('\n}', i))
    expect(fn, '旧实现 if (!cacheHit) 会让跨 owner 复用的人付了钱却没自己的行').not.toContain('if (!cacheHit)')
    expect(fn).toContain("saveToCache(db, lng, lat, radius, cityMonth, '1001', resultData, user?.id, purchaseId)")
  })

  it('🔴 /query 的 catch 不许谎报消耗（quotaUsed 必须是 0）', () => {
    const tail = SS.slice(SS.indexOf('智慧足迹查询失败:'))
    expect(tail).toContain('quotaUsed: 0')
    expect(tail).not.toContain('quotaUsed: QUOTA_UNIT')
  })

  it('🔴 resale 写入必须写 user_id=0（否则 NULL 让唯一约束失效、表会膨胀）', () => {
    expect(RESALE).toContain('VALUES (0, ?, ?, ?, ?, ?, ?, NULL)')
    expect(RESALE).toContain('user_id INTEGER NOT NULL DEFAULT 0')
  })

  it('⛔ 旧的「命中缓存不消耗配额」文案不许再出现', () => {
    for (const bad of ['已命中同位置缓存，本次未消耗配额', '已命中同位置缓存', '数据来自缓存，不消耗配额']) {
      expect(SS).not.toContain(bad)
    }
  })
})
