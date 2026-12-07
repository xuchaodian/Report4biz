/**
 * 同账号并发购买（批次 464 · 业主 2026-12-07 拍板 A + B）
 *
 * ── 背景 ──────────────────────────────────────────────────────────────
 * 业主问：「1 个用户允许多人同时登录使用，多人发起购买联通人口有什么风险？」
 * 核实后的链路：`读余额 → await 上游（实测约 15 秒）→ 扣余额`，而
 * `quotaGate.checkQuota` **只读不占**、`UPDATE` 又是无守护的 `- 1`。
 * 于是同账号两人在 15 秒窗口内各买一个圆，两个都读到「剩 1 次」并放行：
 *   ① 账号透支（v1.13.446 明令「不许透支」在并发下失效）
 *   ② 物理池被扣成负数 —— 那是与联通结算的硬边界
 *   ③ 同店同半径时：两人都 miss 缓存 ⇒ 各调一次上游、各扣 1 次，
 *      而 `saveToCache` 是 INSERT OR REPLACE（唯一键含 user_id）⇒ 只留 1 行
 *      ⇒ **付两次只得一份数据**（最容易被投诉的形态）
 *
 * ── 本批次的两道防线 ──────────────────────────────────────────────────
 * A（`utils/userQueue.js`）：同一 user_id 的付费取数**串行**，且缓存检查在队列**内部**重读。
 *   ⇒ 同店同半径的第二人命中自己的历史数据（0 扣费），不再重复调上游。
 * B（条件扣减）：`UPDATE ... AND remaining_quota >= ?` + 校验 changes。
 *   ⇒ 跨账号并发最多把池扣到 0，绝不为负；没扣到就 409 且不交付数据。
 *
 * ── 测试手法 ─────────────────────────────────────────────────────────
 * 走真实 `fetchPointPopulation`（⛔ 不 mock 被测模块），用 `vi.stubGlobal('fetch')`
 * 拦外网并计数 `upstreamCalls` = 「真调了几次联通」。并发用 `Promise.all` 同时发起。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const tmpDb = path.join(os.tmpdir(), `r4b-concur-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

const POP = { apiResult: { '1001': { p0_sum: '120000', p1_sum: '30000', p2_sum: '8000', pall_sum: '158000' } } }

let db, fetchPointPopulation, runExclusive, userQueueKey, _resetQueues, _pendingQueueCount
let A, B
let upstreamCalls = 0
/** 上游人为延迟（毫秒）—— 模拟「15 秒窗口」，让并发请求必然重叠 */
let upstreamDelay = 0

const pt = (lng, lat, radius) => ({ lng, lat, radius, cityMonth: '202609' })

beforeAll(async () => {
  vi.stubGlobal('fetch', async (url) => {
    const u = String(url)
    if (u.includes('getAuthorization')) {
      return { ok: true, status: 200, json: async () => ({ code: 200, data: 'fake-token' }) }
    }
    upstreamCalls++
    if (upstreamDelay > 0) await new Promise((r) => setTimeout(r, upstreamDelay))
    return { ok: true, status: 200, json: async () => ({ code: 200, data: POP }) }
  })

  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  fetchPointPopulation = (await import('../src/routes/smartsteps.js')).fetchPointPopulation
  const q = await import('../src/utils/userQueue.js')
  runExclusive = q.runExclusive
  userQueueKey = q.userQueueKey
  _resetQueues = q._resetQueues
  _pendingQueueCount = q._pendingQueueCount

  const ins = (name, quota) => Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota) VALUES (?, ?, ?, 'user', ?)`
  ).run(name, `${name}@test.local`, 'x', quota).lastInsertRowid)
  A = { id: ins('cq_a', 10), role: 'user' }
  B = { id: ins('cq_b', 10), role: 'user' }
})

afterAll(async () => {
  vi.unstubAllGlobals()
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
})

beforeEach(() => {
  _resetQueues()
  upstreamDelay = 0
  upstreamCalls = 0
  db.prepare('DELETE FROM purchases').run()
  try { db.prepare('DELETE FROM smartsteps_cache').run() } catch { /* 表还没建 */ }
  db.prepare(`UPDATE admin_quota SET initial_quota = 100, remaining_quota = 10 WHERE id = 1`).run()
  db.prepare('UPDATE users SET quota = 10').run()
})

const purchasesOf = (uid) => db.prepare(
  'SELECT id, user_id, radius, quota_used, status FROM purchases WHERE user_id = ? ORDER BY id'
).all(uid)
const allActive = () => db.prepare(`SELECT COUNT(*) n FROM purchases WHERE status = 'active'`).get().n
const poolLeft = () => db.prepare(`SELECT remaining_quota r FROM admin_quota WHERE id = 1`).get().r
const setPool = (n) => db.prepare(`UPDATE admin_quota SET remaining_quota = ? WHERE id = 1`).run(n)
const setQuota = (uid, n) => db.prepare('UPDATE users SET quota = ? WHERE id = ?').run(n, uid)

// ============================================================================
describe('§A runExclusive 本身：串行、异常不阻塞、不同 key 并行', () => {
  it('A1 同 key 三个任务严格串行（无重叠）', async () => {
    const log = []
    const task = (n) => async () => {
      log.push(`start${n}`)
      await new Promise((r) => setTimeout(r, 25))
      log.push(`end${n}`)
    }
    await Promise.all([
      runExclusive('k1', task(1)),
      runExclusive('k1', task(2)),
      runExclusive('k1', task(3))
    ])
    // 严格交替：每个 end 后面才是下一个 start
    expect(log).toEqual(['start1', 'end1', 'start2', 'end2', 'start3', 'end3'])
  })

  it('A2 前一个抛错不阻塞后一个（异常不传染）', async () => {
    const done = []
    const p1 = runExclusive('k2', async () => { throw new Error('boom') })
    const p2 = runExclusive('k2', async () => { done.push('second'); return 'ok' })
    await expect(p1).rejects.toThrow('boom')
    await expect(p2).resolves.toBe('ok')
    expect(done).toEqual(['second'])
  })

  it('A3 不同 key 并行（不互相排队）', async () => {
    const t0 = Date.now()
    await Promise.all([
      runExclusive('a', () => new Promise((r) => setTimeout(r, 80))),
      runExclusive('b', () => new Promise((r) => setTimeout(r, 80)))
    ])
    // 若被错误地串成一条链，会 ≥160ms
    expect(Date.now() - t0).toBeLessThan(150)
  })

  it('A4 跑完自动清理，不留 Map 残留', async () => {
    await Promise.all([runExclusive('k3', async () => 1), runExclusive('k3', async () => 2)])
    await new Promise((r) => setTimeout(r, 10))
    expect(_pendingQueueCount()).toBe(0)
  })

  it('A5 userQueueKey 按 id 隔离，匿名落同一个桶', () => {
    expect(userQueueKey({ id: 7 })).toBe('paid:7')
    expect(userQueueKey({ id: 7 })).toBe(userQueueKey({ id: 7 }))
    expect(userQueueKey({ id: 8 })).not.toBe(userQueueKey({ id: 7 }))
    expect(userQueueKey(null)).toBe('paid:anon')
  })
})

// ============================================================================
describe('§B 同账号 · 同点位同半径并发（核心场景：付两次只得一份）', () => {
  it('B1 5 个并发同参数 ⇒ 上游只调 1 次、只扣 1 次、其余 4 个 0 扣费', async () => {
    upstreamDelay = 30   // 让 5 个请求在队列里必然重叠
    const rs = await Promise.all(
      Array.from({ length: 5 }, () => fetchPointPopulation(db, A, { ...pt(121.51, 31.30, 1000), storeName: 'A 店' }))
    )

    expect(rs.every((r) => r.ok), '5 个都应成功（不是报错，而是复用同一份）').toBe(true)
    expect(upstreamCalls, '🔴 联通只该被调 1 次').toBe(1)

    const paid = rs.filter((r) => Number(r.body.quotaUsed) > 0)
    expect(paid, '🔴 只该有 1 个请求扣费').toHaveLength(1)
    expect(rs.reduce((s, r) => s + Number(r.body.quotaUsed || 0), 0), '总扣费 = 1').toBe(1)

    expect(purchasesOf(A.id), '履历只该 1 条 active').toHaveLength(1)
    expect(poolLeft(), '池只该少 1').toBe(9)
  })

  it('B2 5 个并发同参数，后 4 个都指向同一 purchaseId（导出/跳履历不迷路）', async () => {
    const rs = await Promise.all(
      Array.from({ length: 5 }, () => fetchPointPopulation(db, A, { ...pt(121.52, 31.31, 1000), storeName: 'A 店' }))
    )
    const ids = new Set(rs.map((r) => Number(r.body.purchaseId || 0)).filter((x) => x > 0))
    expect(ids.size, '所有成功响应应指向同一个 purchaseId').toBe(1)
    expect(rs.every((r) => Number(r.body.population?.visit) === 120000), '数据应一致').toBe(true)
  })

  it('B3 并发 + 断线式重复提交（同参数连打 8 次）⇒ 仍然只 1 次上游、1 次扣费', async () => {
    upstreamDelay = 15
    const rs = await Promise.all(
      Array.from({ length: 8 }, () => fetchPointPopulation(db, A, { ...pt(121.53, 31.32, 1000), storeName: 'A 店' }))
    )
    expect(rs.filter((r) => r.ok)).toHaveLength(8)
    expect(upstreamCalls).toBe(1)
    expect(poolLeft()).toBe(9)
  })
})

// ============================================================================
describe('§C 同账号 · 不同圆并发（核心场景：额度透支）', () => {
  it('C1 额度只有 2、5 个不同半径并发 ⇒ 2 成功 3 拒，绝不透支', async () => {
    setQuota(A.id, 2)
    upstreamDelay = 20
    const radii = [1000, 1500, 2000, 2500, 3000]
    const rs = await Promise.all(
      radii.map((r, i) => fetchPointPopulation(db, A, { ...pt(121.60 + i * 0.01, 31.40, r), storeName: `A 店${r}` }))
    )

    const ok = rs.filter((r) => r.ok)
    const rejected = rs.filter((r) => !r.ok)
    expect(ok.length, '🔴 只能成功 2 个（额度 2）').toBe(2)
    expect(rejected.length).toBe(3)
    expect(rejected.every((r) => r.body?.code === 'own_quota_exhausted'), '被拒的应明确是「账号额度不足」').toBe(true)

    expect(purchasesOf(A.id), '履历只该 2 条').toHaveLength(2)
    expect(poolLeft(), '🔴 池只该少 2').toBe(8)
    // own = quota − Σactive = 2 − 2 = 0，绝不能是负数
    const used = db.prepare(`SELECT COALESCE(SUM(quota_used),0) s FROM purchases WHERE user_id = ? AND status = 'active'`).get(A.id).s
    expect(used).toBe(2)
  })

  it('C2 池只剩 1、同账号 3 个不同圆并发 ⇒ 1 成功 2 拒，池停在 0 不为负', async () => {
    setPool(1)
    upstreamDelay = 20
    const rs = await Promise.all([1000, 1500, 2000].map((r, i) =>
      fetchPointPopulation(db, A, { ...pt(121.70 + i * 0.01, 31.50, r), storeName: `A 店${r}` })
    ))
    expect(rs.filter((r) => r.ok)).toHaveLength(1)
    expect(rs.filter((r) => !r.ok).every((r) => r.body?.code === 'pool_quota_exhausted')).toBe(true)
    expect(poolLeft(), '🔴 池必须是 0，不能是 -1/-2').toBe(0)
    expect(allActive()).toBe(1)
  })

  it('C3 同账号不同半径**不算**缓存命中（圆不同就是不同数据）', async () => {
    const r1 = await fetchPointPopulation(db, A, { ...pt(121.80, 31.60, 1000), storeName: 'A 店' })
    const r2 = await fetchPointPopulation(db, A, { ...pt(121.80, 31.60, 1500), storeName: 'A 店' })
    expect(Number(r1.body.quotaUsed)).toBe(1)
    expect(Number(r2.body.quotaUsed), '换半径必须重新计费').toBe(1)
    expect(upstreamCalls).toBe(2)
    expect(poolLeft()).toBe(8)
  })
})

// ============================================================================
describe('§D 跨账号并发（A 管不到，靠 B 的条件扣减兜底）', () => {
  it('D1 池只剩 1、A 与 B 同时买不同点 ⇒ 1 成功 1 被拒(409)，池停在 0', async () => {
    setPool(1)
    upstreamDelay = 25
    const rs = await Promise.all([
      fetchPointPopulation(db, A, { ...pt(121.90, 31.70, 1000), storeName: 'A 店' }),
      fetchPointPopulation(db, B, { ...pt(121.91, 31.71, 1000), storeName: 'B 店' })
    ])
    const ok = rs.filter((r) => r.ok)
    const bad = rs.filter((r) => !r.ok)
    expect(ok, '🔴 只该 1 个成功').toHaveLength(1)
    expect(bad, '另一个必须被拒').toHaveLength(1)
    // 可能是闸门先拦住（400 pool_quota_exhausted），也可能两个都过了闸门、扣减时才撞上（409 pool_race）
    expect(['pool_race', 'pool_quota_exhausted']).toContain(bad[0].body?.code)
    expect(poolLeft(), '🔴 池必须是 0').toBe(0)
    expect(allActive(), '只有成功的那 1 个写履历').toBe(1)
  })

  it('D2 池 5、A 买 3 个 + B 买 3 个并发 ⇒ 最多成功 5 个，池不为负', async () => {
    setPool(5)
    upstreamDelay = 15
    const mk = (u, base) => [1000, 1500, 2000].map((r, i) =>
      fetchPointPopulation(db, u, { ...pt(base + i * 0.01, 31.80, r), storeName: `${u.id}店${r}` })
    )
    const rs = await Promise.all([...mk(A, 122.0), ...mk(B, 122.1)])

    const okCount = rs.filter((r) => r.ok).length
    expect(okCount, '最多只能成功 5 个（池只有 5）').toBeLessThanOrEqual(5)
    expect(okCount, '且不该少得离谱（至少 4 个）').toBeGreaterThanOrEqual(4)
    expect(poolLeft(), '🔴 池绝不为负').toBeGreaterThanOrEqual(0)
    expect(poolLeft(), '池应被扣到 0 或接近 0').toBe(5 - okCount)
    expect(allActive(), '履历条数 = 成功条数').toBe(okCount)
  })
})

// ============================================================================
describe('§E 代码守卫：A 的队列必须包住缓存检查，B 的 WHERE 必须存在', () => {
  const SS = read('backend/src/routes/smartsteps.js')
  const DS = read('backend/src/routes/districts.js')

  it('E1 /query 的 runExclusive 出现在 findCacheRow 之前（缓存必须排队内重读）', () => {
    const iQueue = SS.indexOf('return await runExclusive(userQueueKey(req.user)')
    const iCache = SS.indexOf('const ownCache = findCacheRow(')
    expect(iQueue, '找不到 /query 的队列入口').toBeGreaterThan(-1)
    expect(iCache, '找不到 /query 的缓存检查').toBeGreaterThan(-1)
    expect(iQueue, '🔴 队列必须在缓存检查之前，否则后到者照样 miss').toBeLessThan(iCache)
  })

  it('E2 fetchPointPopulation 是队列 wrapper，真实实现被拆到 Locked', () => {
    expect(SS).toContain('return runExclusive(userQueueKey(user), () => fetchPointPopulationLocked(db, user, opts))')
    expect(SS).toContain('async function fetchPointPopulationLocked(')
    const iWrap = SS.indexOf('export async function fetchPointPopulation(')
    const iLocked = SS.indexOf('async function fetchPointPopulationLocked(')
    expect(iWrap).toBeLessThan(iLocked)
  })

  it('E3 每一处 admin_quota 扣减都带 remaining_quota >= 守护', () => {
    const scan = (src, label) => {
      const hits = []
      let i = src.indexOf('UPDATE admin_quota SET remaining_quota = remaining_quota -')
      while (i !== -1) {
        hits.push(src.slice(i, i + 220))
        i = src.indexOf('UPDATE admin_quota SET remaining_quota = remaining_quota -', i + 1)
      }
      expect(hits.length, `${label} 里应至少有一处扣减`).toBeGreaterThan(0)
      for (const h of hits) {
        expect(h, `🔴 ${label} 有无守护的扣减（会把池扣成负数）: ${h.slice(0, 80)}`).toContain('remaining_quota >=')
      }
      return hits.length
    }
    expect(scan(SS, 'smartsteps.js')).toBe(2)
    expect(scan(DS, 'districts.js')).toBe(1)
  })

  it('E4 条件扣减失效时必须抛 POOL_RACE 并转 409（不能当"未扣费"返回 200）', () => {
    const iRace = SS.indexOf("raceErr.code = 'POOL_RACE'")
    expect(iRace).toBeGreaterThan(-1)
    expect(SS).toContain("if (dbError?.code === 'POOL_RACE')")
    expect(SS).toContain("res.status(409).json({")
    expect(DS).toContain("if (e?.code === 'POOL_RACE')")
  })
})
