/**
 * 各品牌开关店汇总（GET /api/competitors/snapshots/diff-summary）—— v1.13.473
 *
 * 这个端点只为「开关点监测」页面上方那张跨品牌柱状图供数，风险点全在**口径**：
 *   A. items 里的计数必须与 /diff 逐字一致（同一个 diffSnapshots，不许另算一套）
 *   B. 缺期次的品牌必须进 skipped —— ⛔ 绝不能因为「查不到」就画成 0 家
 *      （画成 0 会让用户以为那个品牌在关店，而事实是那期根本没上传）
 *   C. 跨账号隔离：别人的品牌不能出现在我的图里
 *   D. 参数校验：缺 target / 非法期次必须 400（⛔ 不许静默返回空 items，
 *      那会让前端显示"当前没有可对比的品牌"，把配置错误伪装成没数据）
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'

const tmpDb = path.join(os.tmpdir(), `r4b-diff-summary-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let db, server, base, uid, otherUid, token

async function call(p, { token: t } = {}) {
  const headers = {}
  if (t) headers.Authorization = `Bearer ${t}`
  const res = await fetch(base + p, { headers })
  let json = null
  try { json = await res.json() } catch { json = null }
  return { status: res.status, body: json }
}

/** 造一期快照 + 明细；rows = [[store_key, status], ...] */
function mkSnap(userId, brand, period, seq, rows) {
  const openCount = rows.filter(r => r[1] === 'open').length
  const sid = db.prepare(
    `INSERT INTO competitor_snapshots (user_id, brand, period, period_seq, data_version, total_count, open_count)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(userId, brand, period, seq, `${period}`, rows.length, openCount).lastInsertRowid
  const ins = db.prepare(
    `INSERT INTO competitor_snapshot_rows (snapshot_id, store_key, name, city, status) VALUES (?, ?, ?, ?, ?)`
  )
  for (const [key, status] of rows) ins.run(sid, key, `店${key}`, '上海', status)
  return sid
}

beforeAll(async () => {
  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  const { signToken } = await import('../src/utils/tokenAuth.js')

  const insUser = db.prepare(
    `INSERT INTO users (username, email, password, role) VALUES (?, ?, ?, 'user')`
  )
  uid = insUser.run('diff_sum_user', 'ds@test.local', 'x').lastInsertRowid
  otherUid = insUser.run('diff_sum_other', 'dso@test.local', 'x').lastInsertRowid
  token = signToken({ id: uid, username: 'diff_sum_user', role: 'user', token_version: 0 })

  // 品牌「有对比」：两期都在
  //   base  : k1 k2 k3 在营，k4 已关（不进 baseOpen）
  //   target: k1 k2 仍在营，k5 k6 新开，k3 消失（→ 关闭 1），k4 仍关
  //   ⇒ opened 2 / closed 1 / kept 2 / net +1 / baseOpen 3 → targetOpen 4
  mkSnap(uid, '有对比', '2026-06', 202606, [['k1', 'open'], ['k2', 'open'], ['k3', 'open'], ['k4', 'closed']])
  mkSnap(uid, '有对比', '2026-12', 202612, [['k1', 'open'], ['k2', 'open'], ['k5', 'open'], ['k6', 'open'], ['k4', 'closed']])

  // 品牌「只有目标期」：缺基准期
  mkSnap(uid, '只有目标期', '2026-12', 202612, [['x1', 'open']])

  // 品牌「只有基准期」：缺目标期
  mkSnap(uid, '只有基准期', '2026-06', 202606, [['y1', 'open']])

  // 另一账号的同名品牌（隔离校验）
  mkSnap(otherUid, '别人的品牌', '2026-06', 202606, [['z1', 'open']])
  mkSnap(otherUid, '别人的品牌', '2026-12', 202612, [['z1', 'open'], ['z2', 'open']])

  const express = (await import('express')).default
  const router = (await import('../src/routes/competitorSnapshots.js')).default
  const app = express()
  app.use(express.json())
  app.use('/api/competitors/snapshots', router)
  server = http.createServer(app)
  await new Promise((res) => server.listen(0, '127.0.0.1', res))
  base = `http://127.0.0.1:${server.address().port}`
})

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r))
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
})

describe('A. 参数校验', () => {
  it('A1 缺 target ⇒ 400（⛔ 不返回空 items 冒充"没数据"）', async () => {
    const r = await call('/api/competitors/snapshots/diff-summary', { token })
    expect(r.status).toBe(400)
  })

  it('A2 target 期次格式非法 ⇒ 400', async () => {
    const r = await call('/api/competitors/snapshots/diff-summary?target=202612', { token })
    expect(r.status).toBe(400)
  })

  it('A3 base 期次格式非法 ⇒ 400', async () => {
    const r = await call('/api/competitors/snapshots/diff-summary?target=2026-12&base=abc', { token })
    expect(r.status).toBe(400)
  })

  it('A4 未登录 ⇒ 401', async () => {
    const r = await call('/api/competitors/snapshots/diff-summary?target=2026-12')
    expect(r.status).toBe(401)
  })
})

describe('B. 计数与 /diff 同口径', () => {
  it('B1 两期都在的品牌给出正确计数', async () => {
    const r = await call('/api/competitors/snapshots/diff-summary?target=2026-12&base=2026-06', { token })
    expect(r.status).toBe(200)
    const it = r.body.items.find(x => x.brand === '有对比')
    expect(it).toBeTruthy()
    expect(it.openedCount).toBe(2)
    expect(it.closedCount).toBe(1)
    expect(it.keptCount).toBe(2)
    expect(it.netChange).toBe(1)
    expect(it.baseOpen).toBe(3)
    expect(it.targetOpen).toBe(4)
    expect(it.statusChangedCount).toBe(0)
    expect(it.selfCheckPass).toBe(true)
  })

  it('B2 与 /diff 的计数逐项一致（同源，不许漂）', async () => {
    const one = await call('/api/competitors/snapshots/diff?brand=' + encodeURIComponent('有对比')
      + '&target=2026-12&base=2026-06', { token })
    const sum = await call('/api/competitors/snapshots/diff-summary?target=2026-12&base=2026-06', { token })
    const it = sum.body.items.find(x => x.brand === '有对比')
    expect(it.openedCount).toBe(one.body.openedCount)
    expect(it.closedCount).toBe(one.body.closedCount)
    expect(it.netChange).toBe(one.body.netChange)
    expect(it.keptCount).toBe(one.body.keptCount)
    expect(it.statusChangedCount).toBe(one.body.statusChanged.length)
  })

  it('B3 汇总不返回明细（否则 9 个品牌≈2MB，图表只用 4 个数字）', async () => {
    const r = await call('/api/competitors/snapshots/diff-summary?target=2026-12&base=2026-06', { token })
    const it = r.body.items[0]
    expect(it.opened).toBeUndefined()
    expect(it.closed).toBeUndefined()
    expect(it.statusChanged).toBeUndefined()
  })
})

describe('C. 缺期次必须进 skipped，⛔ 不许当 0', () => {
  it('C1 缺基准期的品牌进 skipped=no_base，且不在 items 里', async () => {
    const r = await call('/api/competitors/snapshots/diff-summary?target=2026-12&base=2026-06', { token })
    const brands = r.body.items.map(x => x.brand)
    expect(brands).not.toContain('只有目标期')
    expect(r.body.skipped).toContainEqual({ brand: '只有目标期', reason: 'no_base' })
  })

  it('C2 缺目标期的品牌进 skipped=no_target', async () => {
    const r = await call('/api/competitors/snapshots/diff-summary?target=2026-12&base=2026-06', { token })
    const brands = r.body.items.map(x => x.brand)
    expect(brands).not.toContain('只有基准期')
    expect(r.body.skipped).toContainEqual({ brand: '只有基准期', reason: 'no_target' })
  })

  it('C3 显式 base 指向不存在的期次 ⇒ 全部 skipped，items 为空', async () => {
    const r = await call('/api/competitors/snapshots/diff-summary?target=2026-12&base=2025-12', { token })
    expect(r.status).toBe(200)
    expect(r.body.items.length).toBe(0)
    // ⚠️ 不能断言 skipped 全是 no_base：「只有基准期」那个品牌**连 target 都没有**，
    //    判定顺序是 target 优先 ⇒ 它仍记 no_target。这里要的是"两期都在"的品牌被记成 no_base
    expect(r.body.skipped).toContainEqual({ brand: '有对比', reason: 'no_base' })
  })
})

describe('D. 缺省 base ＝各品牌自己上一期', () => {
  it('D1 不传 base 时「有对比」自动取 2026-06，计数与显式传参相同', async () => {
    const auto = await call('/api/competitors/snapshots/diff-summary?target=2026-12', { token })
    const explicit = await call('/api/competitors/snapshots/diff-summary?target=2026-12&base=2026-06', { token })
    const a = auto.body.items.find(x => x.brand === '有对比')
    const e = explicit.body.items.find(x => x.brand === '有对比')
    expect(a.basePeriod).toBe('2026-06')
    expect(a.openedCount).toBe(e.openedCount)
    expect(auto.body.base).toBe(null)
  })
})

describe('E. 跨账号隔离', () => {
  it('E1 别人的品牌不出现在我的汇总里', async () => {
    const r = await call('/api/competitors/snapshots/diff-summary?target=2026-12&base=2026-06', { token })
    expect(r.body.items.map(x => x.brand)).not.toContain('别人的品牌')
  })
})
