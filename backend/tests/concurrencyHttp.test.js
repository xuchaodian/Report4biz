/**
 * 并发购买 HTTP 层推演（批次 464）
 *
 * 与 `concurrencyPurchase.test.js` 的分工：
 *   · 那个测的是**函数层**（fetchPointPopulation）—— 证明串行与条件扣减本身成立；
 *   · 这个测的是**真实链路**：真起 express、真发 HTTP、真走 authenticate + 路由，
 *     对外部上游打桩 —— 证明「前端实际会收到什么」。
 *
 * 三个场景对应业主问的原话「1 个用户允许多人同时登录使用」：
 *   S1 三人同账号买**同一门店同一半径**（最容易被投诉：付两次只得一份）
 *   S2 三人同账号买**不同门店**、账号额度只有 2（额度透支）
 *   S3 池只剩 1、两个**不同账号**同时买（A 的队列管不到，靠 B 兜底）
 *
 * 上游用 `vi.stubGlobal('fetch')` 打桩并计数；测试自己的 HTTP 请求走真实 fetch
 * （stub 里按域名分流，只拦 smartsteps.com）。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'

const tmpDb = path.join(os.tmpdir(), `r4b-concur-http-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

const POP = { '1001': { p0_sum: '120000', p1_sum: '30000', p2_sum: '8000', pall_sum: '158000' } }

let realFetch
let server, base, db
let A, B, tokenA, tokenB
let upstreamCalls = 0
let upstreamDelay = 0
const _resetQueues = { fn: null }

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

const q = (lng, lat, radius, storeName) => ({
  centerLng: lng, centerLat: lat, radius,
  services: ['1001'], cityMonth: '202609', storeName
})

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
      if (upstreamDelay > 0) await new Promise((r) => setTimeout(r, upstreamDelay))
      return { ok: true, status: 200, json: async () => ({ code: 200, data: POP }) }
    }
    return realFetch(url, init)
  })

  const jwt = (await import('jsonwebtoken')).default
  const cfg = await import('../src/config.js')
  const sign = (p) => jwt.sign(p, cfg.JWT_SECRET, { expiresIn: '1h' })

  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  const qMod = await import('../src/utils/userQueue.js')
  _resetQueues.fn = qMod._resetQueues

  const ins = (name, quota) => Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota) VALUES (?, ?, ?, 'user', ?)`
  ).run(name, `${name}@test.local`, 'x', quota).lastInsertRowid)
  A = ins('http_a', 10)
  B = ins('http_b', 10)
  tokenA = sign({ id: A, username: 'http_a', role: 'user' })
  tokenB = sign({ id: B, username: 'http_b', role: 'user' })

  const express = (await import('express')).default
  const router = (await import('../src/routes/smartsteps.js')).default
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/smartsteps', router)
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
  _resetQueues.fn?.()
  upstreamCalls = 0
  upstreamDelay = 0
  db.prepare('DELETE FROM purchases').run()
  try { db.prepare('DELETE FROM smartsteps_cache').run() } catch { /* 表还没建 */ }
  db.prepare(`UPDATE admin_quota SET initial_quota = 100, remaining_quota = 10 WHERE id = 1`).run()
  db.prepare('UPDATE users SET quota = 10').run()
})

const poolLeft = () => db.prepare(`SELECT remaining_quota r FROM admin_quota WHERE id = 1`).get().r
const activeCount = () => db.prepare(`SELECT COUNT(*) n FROM purchases WHERE status = 'active'`).get().n

describe('S1 三人同账号 · 同门店同半径并发（付两次只得一份）', () => {
  it('只扣 1 次、只调 1 次上游，另外两人收到「我的历史数据」', async () => {
    upstreamDelay = 40
    const rs = await Promise.all([
      post('/api/smartsteps/query', q(121.51, 31.30, 1000, '星空广场'), tokenA),
      post('/api/smartsteps/query', q(121.51, 31.30, 1000, '星空广场'), tokenA),
      post('/api/smartsteps/query', q(121.51, 31.30, 1000, '星空广场'), tokenA)
    ])

    // 这一行是给「真实场景推演」留的可读证据
    console.log('[S1] 状态/title:', rs.map((r) => `${r.status}/${r.body?.fromCache ? 'cache' : (r.body?.quotaUsed ?? '-')}次`).join(' | '))

    expect(rs.map((r) => r.status), '三个都应是 200（不是报错，而是复用）').toEqual([200, 200, 200])
    expect(upstreamCalls, '🔴 联通只该被调 1 次').toBe(1)

    const used = rs.reduce((s, r) => s + Number(r.body?.quotaUsed || 0), 0)
    expect(used, '🔴 三人总扣费 = 1 次').toBe(1)
    expect(poolLeft()).toBe(9)
    expect(activeCount()).toBe(1)

    // 前端读的是 quotaUsed / fromCache / message
    const selfHits = rs.filter((r) => r.body?.fromCache === true)
    expect(selfHits.length).toBe(2)
    expect(selfHits.every((r) => Number(r.body.quotaUsed) === 0)).toBe(true)
    console.log('[S1] 复用侧文案:', selfHits[0]?.body?.message)
  })
})

describe('S2 三人同账号 · 不同门店并发，额度只剩 2', () => {
  it('2 个成功、1 个 403 明确「账号额度不足」，绝不透支', async () => {
    db.prepare('UPDATE users SET quota = 2 WHERE id = ?').run(A)
    upstreamDelay = 30
    const rs = await Promise.all([
      post('/api/smartsteps/query', q(121.61, 31.40, 1000, 'A 店'), tokenA),
      post('/api/smartsteps/query', q(121.62, 31.41, 1500, 'B 店'), tokenA),
      post('/api/smartsteps/query', q(121.63, 31.42, 2000, 'C 店'), tokenA)
    ])

    console.log('[S2] 状态:', rs.map((r) => r.status).join(' | '), '池', poolLeft())

    const ok = rs.filter((r) => r.status === 200)
    const bad = rs.filter((r) => r.status !== 200)
    expect(ok.length, '🔴 额度 2 ⇒ 只能成功 2 个').toBe(2)
    expect(bad.length).toBe(1)
    expect(bad[0].body?.code).toBe('own_quota_exhausted')
    expect(bad[0].body?.message).toContain('可用次数不足')

    expect(poolLeft(), '🔴 池只该少 2').toBe(8)
    expect(activeCount()).toBe(2)
  })
})

describe('S3 池只剩 1 · 两个不同账号并发（队列管不到，条件扣减兜底）', () => {
  it('1 个成功、1 个被拒，池停在 0 绝不为负', async () => {
    db.prepare(`UPDATE admin_quota SET remaining_quota = 1 WHERE id = 1`).run()
    upstreamDelay = 35
    const rs = await Promise.all([
      post('/api/smartsteps/query', q(121.71, 31.50, 1000, 'A 店'), tokenA),
      post('/api/smartsteps/query', q(121.72, 31.51, 1000, 'B 店'), tokenB)
    ])

    console.log('[S3] 状态:', rs.map((r) => `${r.status}/${r.body?.code || 'ok'}`).join(' | '), '池', poolLeft())

    const ok = rs.filter((r) => r.status === 200)
    const bad = rs.filter((r) => r.status !== 200)
    expect(ok.length).toBe(1)
    expect(bad.length).toBe(1)
    expect(['pool_race', 'pool_quota_exhausted']).toContain(bad[0].body?.code)
    expect(poolLeft(), '🔴 池必须是 0，不能是 -1').toBe(0)
    expect(activeCount()).toBe(1)
  })
})
