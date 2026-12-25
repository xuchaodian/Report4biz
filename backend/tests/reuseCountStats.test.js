/**
 * 管理端「复用次数」统计（v1.13.507）
 *
 * 需求（业主 2026-12-23）：管理员在「用户管理」页要能看「复用」的数量——
 *   · 口径：**仅跨账号邻近复用**（v1.13.506：A 买过、B 在容差内复用成交，照扣 B 1 次、不扣平台池、不调联通）
 *   · 展示：用户列表新增「复用次数」列（每账号）＋ 标题行摘要「平台复用 N 次」合计（全库口径）
 *
 * 为什么必须有留痕列：506 的复用单与真调上游的单在 purchases 里长得一模一样 ⇒ 事后无法区分。
 *   本批给 purchases 加 `reuse_source`（NULL = 真调上游/历史行；'near' = 跨账号邻近复用），
 *   在 /query 与 chargeAndRecord 两处写履历时落值，/api/users 聚合复用次数与全库合计。
 *
 * 守卫重点：
 *   ① 只有邻近复用单被标 'near'；fresh / 同账号 0 扣费 / 空数据失败单都必须是 NULL
 *   ② 用户管理接口按账号给出 reuseCount（active only，与「消费次数」同口径）
 *   ③ 全库 reuseTotal 不受 company 筛选影响；只认 active（删掉的履历不计）
 *   ④ 静默复用不变：/query 响应里不得出现 reuse_source / near 字段
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')

const tmpDb = path.join(os.tmpdir(), `r4b-reuse-count-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let realFetch
let server, base, db, fetchPointPopulation
let ADMIN, A, B, C
let tokenAdmin, tokenA, tokenB, tokenC
let _resetQueues
let upstreamCalls = 0

const POP1001 = { p0_sum: '120000', p1_sum: '30000', p2_sum: '8000', pall_sum: '158000' }
const PT = { lng: 121.51, lat: 31.30 }

const post = async (p, body, token) => {
  const res = await realFetch(`${base}${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  })
  let json = null
  try { json = await res.json() } catch { /* 忽略 */ }
  return { status: res.status, body: json }
}
const getUserList = async (token, query = '') => {
  const res = await realFetch(`${base}/api/users${query}`, { headers: { Authorization: `Bearer ${token}` } })
  let json = null
  try { json = await res.json() } catch { /* 忽略 */ }
  return { status: res.status, body: json }
}
const q = (lng, lat, radius, over = {}) => ({
  centerLng: lng, centerLat: lat, radius,
  services: ['1001'], cityMonth: '202609', storeName: '测试门店',
  ...over
})
const rowsOf = (uid) => db.prepare(
  `SELECT id, user_id, status, quota_used, reuse_source FROM purchases WHERE user_id = ? ORDER BY id`
).all(uid)
const poolLeft = () => db.prepare(`SELECT remaining_quota r FROM admin_quota WHERE id = 1`).get().r

beforeAll(async () => {
  realFetch = globalThis.fetch.bind(globalThis)

  vi.stubGlobal('fetch', async (url, init) => {
    const u = String(url)
    if (u.includes('getAuthorization')) {
      return { ok: true, status: 200, json: async () => ({ code: 200, data: 'fake-token' }) }
    }
    if (u.includes('getCityMonth')) {
      return { ok: true, status: 200, json: async () => ({ code: 200, data: ['2026-09', '2026-10'] }) }
    }
    if (u.includes('smartsteps.com')) {
      upstreamCalls++
      let codes = []
      try {
        codes = String(JSON.parse(String(init?.body || '{}')).codes || '').split(',').filter(Boolean)
      } catch { /* 忽略 */ }
      const data = {}
      for (const c of codes) data[c] = c === '1001' ? POP1001 : { v: 1 }
      return { ok: true, status: 200, json: async () => ({ code: 200, data }) }
    }
    return realFetch(url, init)
  })

  const jwt = (await import('jsonwebtoken')).default
  const cfg = await import('../src/config.js')
  const sign = (p) => jwt.sign(p, cfg.JWT_SECRET, { expiresIn: '1h' })

  db = (await import('../src/models/database.js')).getDb()
  _resetQueues = (await import('../src/utils/userQueue.js'))._resetQueues
  fetchPointPopulation = (await import('../src/routes/smartsteps.js')).fetchPointPopulation

  ADMIN = db.prepare(`SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1`).get().id
  const ins = (name, company) => Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota, company) VALUES (?, ?, ?, 'vip', 10, ?)`
  ).run(name, `${name}@test.local`, 'x', company).lastInsertRowid)
  A = ins('rc_a', '甲公司')
  B = ins('rc_b', '乙公司')
  C = ins('rc_c', '甲公司')

  tokenAdmin = sign({ id: ADMIN, username: 'admin', role: 'admin' })
  tokenA = sign({ id: A, username: 'rc_a', role: 'vip' })
  tokenB = sign({ id: B, username: 'rc_b', role: 'vip' })
  tokenC = sign({ id: C, username: 'rc_c', role: 'vip' })

  const express = (await import('express')).default
  const ssRouter = (await import('../src/routes/smartsteps.js')).default
  const usersRouter = (await import('../src/routes/users.js')).default
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/smartsteps', ssRouter)
  app.use('/api/users', usersRouter)
  server = http.createServer(app)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r))
  vi.unstubAllGlobals()
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
})

beforeEach(() => {
  _resetQueues?.()
  upstreamCalls = 0
  try { db.prepare('DELETE FROM purchases').run() } catch { /* 忽略 */ }
  try { db.prepare('DELETE FROM smartsteps_cache').run() } catch { /* 忽略 */ }
  db.prepare(`UPDATE admin_quota SET initial_quota = 100, remaining_quota = 10 WHERE id = 1`).run()
  db.prepare('UPDATE users SET quota = 10').run()
})

describe('A. 留痕：只有「跨账号邻近复用」成交单写 reuse_source=near', () => {
  it('迁移：purchases 表存在 reuse_source 列（新建库 + 旧库 ALTER 双保险）', () => {
    const cols = db.prepare(`PRAGMA table_info(purchases)`).all().map((c) => c.name)
    expect(cols).toContain('reuse_source')
  })

  it('🔴 /query：A 真调上游 ⇒ NULL；B 同点邻近复用 ⇒ near；B 再查自己（0 扣费不写新行）', async () => {
    const a = await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000, { storeName: 'A 店' }), tokenA)
    expect(a.status).toBe(200)
    expect(upstreamCalls).toBe(1)
    expect(rowsOf(A)).toHaveLength(1)
    expect(rowsOf(A)[0].reuse_source).toBeNull()

    const b = await post('/api/smartsteps/query', q(PT.lng, PT.lat + 0.0015, 2000, { storeName: 'B 店' }), tokenB)
    expect(b.status).toBe(200)
    expect(b.body.cacheOwner).toBe('fresh') // v1.13.508：B 完全无感
    expect(upstreamCalls, '复用不调上游').toBe(1)
    expect(poolLeft(), '复用不扣池').toBe(9)
    const bRows = rowsOf(B)
    expect(bRows).toHaveLength(1)
    expect(bRows[0].quota_used).toBe(1)
    expect(bRows[0].reuse_source).toBe('near')

    // B 第二次同点 ⇒ 命中自己的精确缓存（0 扣费），不写新行
    const b2 = await post('/api/smartsteps/query', q(PT.lng, PT.lat + 0.0015, 2000), tokenB)
    expect(b2.status).toBe(200)
    expect(b2.body.quotaUsed).toBe(0)
    expect(rowsOf(B)).toHaveLength(1)

    // 静默复用不变：响应里不得露出留痕字段
    const dump = JSON.stringify(b.body)
    expect(dump).not.toContain('reuse_source')
    expect(dump).not.toContain('"near"')
  })

  it('/query：远处新点（真调上游）⇒ NULL；同账号 10m 复用（0 扣费）⇒ 不产生新行', async () => {
    await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000), tokenA)
    const c = await post('/api/smartsteps/query', q(PT.lng + 0.2, PT.lat, 2000), tokenC)
    expect(c.status).toBe(200)
    expect(upstreamCalls).toBe(2)
    expect(rowsOf(C)).toHaveLength(1)
    expect(rowsOf(C)[0].reuse_source).toBeNull()

    // A 在同一点再查（同账号 10m 复用）：0 扣费、不新增行
    const a2 = await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000), tokenA)
    expect(a2.body.fromCache).toBe(true)
    expect(a2.body.quotaUsed).toBe(0)
    expect(rowsOf(A)).toHaveLength(1)
  })

  it('🔴 fetchPointPopulation（报告/选址 1001 口径）：邻近复用写 near；远端真取写 NULL', async () => {
    const uA = { id: A, role: 'vip' }
    const uB = { id: B, role: 'vip' }
    const uC = { id: C, role: 'vip' }
    const opt = { lng: 121.51, lat: 31.30, radius: 1000, cityMonth: '202609', storeName: 'A 点' }

    await fetchPointPopulation(db, uA, opt)                 // A 真调上游（1000m 半径容差 100m）
    expect(rowsOf(A)[0].reuse_source).toBeNull()

    const bR = await fetchPointPopulation(db, uB, { ...opt, lat: 31.3008, storeName: 'B 点' }) // ~89m ≤ 100m
    expect(bR.ok).toBe(true)
    expect(bR.body.source).toBe('fresh') // v1.13.508：B 完全无感
    expect(bR.body.quotaUsed).toBe(1)
    expect(rowsOf(B)).toHaveLength(1)
    expect(rowsOf(B)[0].reuse_source).toBe('near')
    expect(poolLeft(), '复用不扣池').toBe(9)

    const cR = await fetchPointPopulation(db, uC, { ...opt, lng: 121.7 }) // 远处 ⇒ 真取
    expect(cR.ok).toBe(true)
    expect(cR.body.source).toBe('fresh')
    expect(rowsOf(C)[0].reuse_source).toBeNull()
  })
})

describe('B. GET /api/users：每账号 reuseCount + 全库 reuseTotal', () => {
  /** 造一单：A 真取、B 复用（near）、C 真取（远端） */
  async function seed() {
    await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000), tokenA)
    await post('/api/smartsteps/query', q(PT.lng, PT.lat + 0.0015, 2000), tokenB)
    await post('/api/smartsteps/query', q(PT.lng + 0.2, PT.lat, 2000), tokenC)
    return { calls: upstreamCalls } // 2 次上游、1 次复用
  }

  it('🔴 每账号复用次数只算自己的复用单；全库合计 = 复用单总数', async () => {
    await seed()
    const r = await getUserList(tokenAdmin)
    expect(r.status).toBe(200)
    const byId = Object.fromEntries(r.body.users.map((u) => [u.id, u]))
    expect(byId[A].reuseCount).toBe(0)
    expect(byId[B].reuseCount, 'B 的 1 单是复用来的').toBe(1)
    expect(byId[C].reuseCount).toBe(0)
    expect(byId[ADMIN].reuseCount).toBe(0)
    expect(r.body.reuseTotal).toBe(1)
    // 原有字段不受影响
    expect(byId[B].usedQuota).toBe(1)
    expect(r.body.roleCounts.total).toBeTypeOf('number')
  })

  it('🔴 reuseTotal 是全库口径：按公司筛选列表缩到甲/乙，但合计与 roleCounts 不跟着变小', async () => {
    await seed()
    const onlyA = await getUserList(tokenAdmin, '?company=甲公司')
    expect(onlyA.status).toBe(200)
    const names = onlyA.body.users.map((u) => u.username)
    expect(names).toContain('rc_a')
    expect(names).not.toContain('rc_b')
    expect(onlyA.body.reuseTotal, '平台合计是业绩总量，不随筛选跳动').toBe(1)
    expect(onlyA.body.roleCounts.total, '角色统计同样是全表口径（本库 admin + 3 个测试账号）').toBe(4)

    const onlyB = await getUserList(tokenAdmin, '?company=乙公司')
    const b = onlyB.body.users.find((u) => u.username === 'rc_b')
    expect(b.reuseCount).toBe(1)
    expect(onlyB.body.reuseTotal).toBe(1)
  })

  it('已删除履历（status≠active）不计入该账号复用次数，也不计入全库合计', async () => {
    await seed()
    db.prepare(`UPDATE purchases SET status = 'inactive' WHERE user_id = ? AND reuse_source = 'near'`).run(B)
    const r = await getUserList(tokenAdmin)
    const b = r.body.users.find((u) => u.id === B)
    expect(b.reuseCount).toBe(0)
    expect(r.body.reuseTotal).toBe(0)
  })

  it('非 admin 账号访问 /api/users ⇒ 403（统计只给管理员）', async () => {
    const r = await getUserList(tokenB)
    expect(r.status).toBe(403)
  })
})

describe('C. 源码守卫（口径防回退）', () => {
  const SS = fs.readFileSync(path.join(REPO, 'backend/src/routes/smartsteps.js'), 'utf8')
  const USERS = fs.readFileSync(path.join(REPO, 'backend/src/routes/users.js'), 'utf8')
  const DB = fs.readFileSync(path.join(REPO, 'backend/src/models/database.js'), 'utf8')
  const VUE = fs.readFileSync(path.join(REPO, 'frontend/src/views/UsersView.vue'), 'utf8')

  it('两处写履历都落 reuse_source：/query= nearReuse 判定（legacy 来源写 legacy）；chargeAndRecord = reuseSource/skipPool 判定', () => {
    expect(SS).toContain('reuse_source')
    expect(SS).toContain("nearReuse ? (nearReuse.table === 'legacy' ? 'legacy' : 'near') : null")
    expect(SS).toContain("reuseSource || (skipPool ? 'near' : null)")
    expect(SS).toContain("reuseSource: near.table === 'legacy' ? 'legacy' : 'near'")
  })

  it("users 接口：复用次数认 reuse_source IN ('near','legacy') 且仅 active；合计不受 company 影响", () => {
    expect(USERS).toContain("status = 'active' AND reuse_source IN ('near', 'legacy')")
    expect(USERS).toMatch(/reuseCount\s*=\s*agg\?\.reuseCount\s*\|\|\s*0/)
    expect(USERS).toMatch(/reuseTotal,\s*\/\//)
  })

  it('database.js：建表与旧库迁移都带 reuse_source（⛔ 漏 ALTER ⇒ 老库写不进去）', () => {
    expect(DB).toContain('ALTER TABLE purchases ADD COLUMN reuse_source TEXT')
    expect(DB).toMatch(/result_data TEXT,\s*\n\s*reuse_source TEXT,/)
  })

  it('用户管理页：有「复用次数」列 + 「平台复用 N 次」合计（带口径 tooltip）', () => {
    expect(VUE).toContain('prop="reuseCount"')
    expect(VUE).toContain('复用次数')
    expect(VUE).toContain('平台复用')
    expect(VUE).toContain('reuseTotal')
    expect(VUE).toMatch(/reuseTotal\.value\s*=\s*typeof data\.reuseTotal === 'number'/)
  })
})
