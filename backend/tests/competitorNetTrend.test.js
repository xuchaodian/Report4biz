/**
 * 各品牌各期净变化（GET /api/competitors/snapshots/net-trend）—— v1.13.474
 *
 * 这张折线图的风险不在画得好不好看，而在**纵轴的语义**，所以断言全围绕口径：
 *   A. 首期必须 cumulative=0 / netChange=null —— ⛔ 不许把"没有基准期"写成 0 家变化
 *      （写成 0 会让用户读成"这期没开店也没关店"，而事实是这期根本没得比）
 *   B. 累计 = targetOpen(本期) − targetOpen(首期)，⛔ 不是 netChange 逐期累加
 *      （statusChanged 会改在营数却不进 opened/closed，累加会漂）
 *   C. 每期计数与 /diff-summary（同 base 对）逐项一致 —— 两条图不能各说一套
 *   D. 只有一期的品牌进 skipped=only_one_snapshot，⛔ 不画成恒 0 的线
 *   E. periods 升序、为全品牌并集；跨账号隔离
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'

const tmpDb = path.join(os.tmpdir(), `r4b-net-trend-${process.pid}-${Date.now()}.db`)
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
  uid = insUser.run('net_trend_user', 'nt@test.local', 'x').lastInsertRowid
  otherUid = insUser.run('net_trend_other', 'nto@test.local', 'x').lastInsertRowid
  token = signToken({ id: uid, username: 'net_trend_user', role: 'user', token_version: 0 })

  // 「三期品牌」：在营数 2 → 3 → 4
  //   06: k1 k2                 （在营 2）
  //   09: k1 k3 k4（k2 改关）    ⇒ 开 2 / 关 1 / 净 +1 / 在营 3
  //   12: k1 k3 k4 k5（k2 消失） ⇒ 开 1 / 关 0 / 净 +1 / 在营 4（k2 上期已关，不算关闭）
  mkSnap(uid, '三期品牌', '2026-06', 202606, [['k1', 'open'], ['k2', 'open']])
  mkSnap(uid, '三期品牌', '2026-09', 202609, [['k1', 'open'], ['k2', 'closed'], ['k3', 'open'], ['k4', 'open']])
  mkSnap(uid, '三期品牌', '2026-12', 202612, [['k1', 'open'], ['k3', 'open'], ['k4', 'open'], ['k5', 'open']])

  // 「仅一期」：没有变化可言
  mkSnap(uid, '仅一期品牌', '2026-12', 202612, [['z1', 'open']])

  // 「暂停品牌」：本期 k2 从在营变「暂停」—— 既不算开、也不算关（走 statusChanged）
  //   ⇒ netChange=0，但在营数实际少 1 ⇒ 累计必须 −1，暴露"累加 netChange"的错误实现
  mkSnap(uid, '暂停品牌', '2026-06', 202606, [['m1', 'open'], ['m2', 'open']])
  mkSnap(uid, '暂停品牌', '2026-12', 202612, [['m1', 'open'], ['m2', 'paused']])

  // 另一账号的同名品牌（隔离校验）
  mkSnap(otherUid, '别人的品牌', '2026-06', 202606, [['p1', 'open']])
  mkSnap(otherUid, '别人的品牌', '2026-12', 202612, [['p1', 'open'], ['p2', 'open']])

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

const trendOf = async (brand) => {
  const r = await call('/api/competitors/snapshots/net-trend', { token })
  expect(r.status).toBe(200)
  return r.body.series.find(x => x.brand === brand)
}

describe('A. 首期语义', () => {
  it('A1 首期 netChange 为 null（⛔ 不是 0）、cumulative 为 0、isFirst=true', async () => {
    const s = await trendOf('三期品牌')
    const p0 = s.points[0]
    expect(p0.period).toBe('2026-06')
    expect(p0.isFirst).toBe(true)
    expect(p0.netChange).toBeNull()
    expect(p0.cumulative).toBe(0)
    expect(p0.basePeriod).toBeNull()
    expect(p0.targetOpen).toBe(2)
  })

  it('A2 非法/缺参数不适用（本端点无入参），未登录 ⇒ 401', async () => {
    const r = await call('/api/competitors/snapshots/net-trend')
    expect(r.status).toBe(401)
  })
})

describe('B. 累计口径', () => {
  it('B1 中间期：当期净 +1、累计 +1、在营 3', async () => {
    const s = await trendOf('三期品牌')
    const p = s.points.find(x => x.period === '2026-09')
    expect(p.basePeriod).toBe('2026-06')
    expect(p.openedCount).toBe(2)
    expect(p.closedCount).toBe(1)
    expect(p.netChange).toBe(1)
    expect(p.cumulative).toBe(1)
    expect(p.targetOpen).toBe(3)
  })

  it('B2 末期累计 = targetOpen − 首期 open（不是 netChange 累加）', async () => {
    const s = await trendOf('三期品牌')
    const p = s.points.find(x => x.period === '2026-12')
    expect(p.netChange).toBe(1)
    expect(p.targetOpen).toBe(4)
    // 4 − 2 = 2，与两期 netChange 之和（1+1）在无 statusChanged 时相等
    expect(p.cumulative).toBe(2)
    expect(s.points[0].targetOpen + p.cumulative).toBe(p.targetOpen)
  })

  it('B4 有 statusChanged 时累计 −1 而 netChange 累加为 0 ⇒ 两条口径必须分得开', async () => {
    const s = await trendOf('暂停品牌')
    const p = s.points.find(x => x.period === '2026-12')
    // 在营 2 → 1（m2 暂停）：开 0、关 0 ⇒ 当期净 0；累计口径必须 −1
    expect(p.openedCount).toBe(0)
    expect(p.closedCount).toBe(0)
    expect(p.netChange).toBe(0)
    expect(p.targetOpen).toBe(1)
    expect(p.cumulative).toBe(-1)
  })

  it('B3 每期计数不被"只剩一条"的末点覆盖（三期都有：2 开 1 关 0 开）', async () => {
    const s = await trendOf('三期品牌')
    expect(s.points.map(p => p.period)).toEqual(['2026-06', '2026-09', '2026-12'])
    expect(s.points.length).toBe(3)
    expect(s.firstPeriod).toBe('2026-06')
    expect(s.lastPeriod).toBe('2026-12')
  })
})

describe('C. 与 /diff-summary 同口径', () => {
  it('C1 09→12 的净变化/开店/关店与 diff-summary 完全一致', async () => {
    const s = await trendOf('三期品牌')
    const p = s.points.find(x => x.period === '2026-12')
    const sum = await call('/api/competitors/snapshots/diff-summary?target=2026-12&base=2026-09', { token })
    const it = sum.body.items.find(x => x.brand === '三期品牌')
    expect(p.openedCount).toBe(it.openedCount)
    expect(p.closedCount).toBe(it.closedCount)
    expect(p.netChange).toBe(it.netChange)
    expect(p.targetOpen).toBe(it.targetOpen)
    expect(p.selfCheckPass).toBe(it.selfCheckPass)
  })

  it('C2 不返回明细（否则 9 品牌 × 多期 会撑爆 JSON）', async () => {
    const r = await call('/api/competitors/snapshots/net-trend', { token })
    const p = r.body.series[0].points[1]
    expect(p.opened).toBeUndefined()
    expect(p.closed).toBeUndefined()
    expect(p.statusChanged).toBeUndefined()
  })
})

describe('D. 只有一期 ⇒ skipped，⛔ 不画成恒 0 线', () => {
  it('D1 进 skipped=only_one_snapshot，且不在 series 里', async () => {
    const r = await call('/api/competitors/snapshots/net-trend', { token })
    expect(r.body.series.map(x => x.brand)).not.toContain('仅一期品牌')
    expect(r.body.skipped).toContainEqual({ brand: '仅一期品牌', reason: 'only_one_snapshot' })
  })
})

describe('E. 期次并集与隔离', () => {
  it('E1 periods 升序（跨品牌并集）', async () => {
    const r = await call('/api/competitors/snapshots/net-trend', { token })
    expect(r.body.periods).toEqual(['2026-06', '2026-09', '2026-12'])
  })

  it('E2 别人的品牌不出现', async () => {
    const r = await call('/api/competitors/snapshots/net-trend', { token })
    expect(r.body.series.map(x => x.brand)).not.toContain('别人的品牌')
  })
})

describe('F. 口径开关只换纵轴取值（数据同源）', () => {
  it('F1 每个非首期点同时带回 cumulative 与 netChange ⇒ 前端切换⛔ 不需再请求', async () => {
    const r = await call('/api/competitors/snapshots/net-trend', { token })
    const pt = r.body.series.find(x => x.brand === '三期品牌').points[1]
    expect(typeof pt.cumulative).toBe('number')
    expect(typeof pt.netChange).toBe('number')
    // 两种口径在无 statusChanged 的期段上相等，在有 statusChanged 时不等（B4 已锁）
    expect(pt.cumulative).toBe(pt.netChange)
  })
})
