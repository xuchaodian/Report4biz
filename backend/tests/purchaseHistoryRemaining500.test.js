/**
 * 购买履历「购买后剩余配额」必须按账号全量历史累计（v1.13.516）
 *
 * 背景（zensho_sh_01 实测反馈）：
 *   个人中心→购买履历的「剩余次数」列与右上角下拉不一致：下拉显示 60，履历首行显示 149。
 *   根因：`/history` 对非 root-admin 展示列表有 `LIMIT 500` 截断，而 `remaining` 是
 *   在**截断后的 500 行**上按正序重算累计 ⇒ 更早记录（被截掉的部分）的扣费全部漏算，
 *   越靠前的订单 remaining 越虚高（该账号 871 条 active，少算 371 条扣费 89 次：149 = 60 + 89）。
 *
 * 被测保证：
 *   A. active 记录超过列表上限时，展示仍截断（v1.13.519 起上限 500→2000，本文件相应用 2020 条触发），
 *      但 remaining 按全量累计（最新一行 = users.quota − 全部 active 扣费；与 `/quota` 的 available 一致）
 *   B. 同一 created_at 多行：展示 `id DESC`、累计 `id ASC`，顺序确定不飘
 *   C. includeFailed=1 时失败行不参与累计，且超上限时口径同样正确
 *   D. root-admin（id=1 全量只读）无截断，remaining 同口径
 *   E. 源码守卫：remaining 累计只能读全量轻量查询，禁止再对展示数组 `reverse()`
 *
 * ⚠️ v1.13.519：非 admin 列表上限从 500 提到 HISTORY_LIST_CAP=2000（原 520 条样本已不触发截断），
 *    本文件样本数统一改为 2020；上限边界见 purchaseHistoryListCap.test.js。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { tmpDb, tmpGeo, cleanupTmpEnv } from './_tmpDbEnv.mjs'
import path from 'node:path'
import http from 'node:http'
import fs from 'node:fs'

let server, token, adminToken, userId, adminId
let getDb

const SRC = (p) => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8')

function call(method, p, tk = token) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: server.address().port,
        path: p,
        method,
        headers: tk ? { Authorization: `Bearer ${tk}` } : {}
      },
      (res) => {
        let raw = ''
        res.on('data', (c) => { raw += c })
        res.on('end', () => {
          let json = null
          try { json = JSON.parse(raw) } catch { json = null }
          resolve({ status: res.statusCode, body: json })
        })
      }
    )
    req.on('error', () => resolve({ status: 0, body: null }))
    req.end()
  })
}

/** 第 k 秒的时间串（k=0 ⇒ 2026-01-01 00:00:00），字典序 = 时间序 */
function at(k) {
  const hh = String(Math.floor(k / 3600) % 24).padStart(2, '0')
  const mm = String(Math.floor(k / 60) % 60).padStart(2, '0')
  const ss = String(k % 60).padStart(2, '0')
  return `2026-01-01 ${hh}:${mm}:${ss}`
}

function addRow(db, uid, { status = 'active', quotaUsed = 1, store = '测试店', at: t = '2026-12-01 10:00:00' } = {}) {
  return Number(db.prepare(`
    INSERT INTO purchases (user_id, store_name, store_type, center_lng, center_lat, radius,
                           city_month, quota_used, status, result_data, created_at)
    VALUES (?, ?, '已开业', 121.43, 31.195, '[500]', '202609', ?, ?, ?, ?)
  `).run(uid, store, quotaUsed, status, JSON.stringify({ '1001': {} }), t).lastInsertRowid)
}

/** 连续造 n 条 active（第 1 条时间最早，store 名带序号便于断言） */
function addMany(db, uid, n, { quotaUsed = 1, startK = 0, storePrefix = '店' } = {}) {
  const ins = db.prepare(`
    INSERT INTO purchases (user_id, store_name, store_type, center_lng, center_lat, radius,
                           city_month, quota_used, status, result_data, created_at)
    VALUES (?, ?, '已开业', 121.43, 31.195, '[500]', '202609', ?, 'active', ?, ?)
  `)
  const ids = []
  // 批量插入走包装层事务（抑制逐次写盘），结束后统一落盘
  db.beginTx()
  try {
    for (let i = 1; i <= n; i++) {
      ids.push(Number(ins.run(uid, `${storePrefix}${i}`, quotaUsed, JSON.stringify({ '1001': {} }), at(startK + i)).lastInsertRowid))
    }
    db.commitTx()
  } catch (e) {
    db.rollbackTx()
    throw e
  }
  return ids
}

beforeAll(async () => {
  const jwt = (await import('jsonwebtoken')).default
  const cfg = await import('../src/config.js')
  const dbMod = await import('../src/models/database.js')
  getDb = dbMod.getDb
  const db = getDb()

  // 管理员必须是库内 id=1（historyScope 全量只读的唯一口径）
  const rootAdmin = db.prepare(`SELECT id, role FROM users WHERE username = 'admin'`).get()
  expect(rootAdmin).toBeTruthy()
  adminId = Number(rootAdmin.id)
  expect(adminId).toBe(1)
  db.prepare(`UPDATE users SET role = 'admin' WHERE id = 1`).run()

  userId = Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota) VALUES (?, ?, 'x', ?, ?)`
  ).run('rem500_user', 'rem500_user@test.local', 'vip', 520).lastInsertRowid)

  token = jwt.sign({ id: userId, username: 'rem500_user', role: 'vip' }, cfg.JWT_SECRET, { expiresIn: '1h' })
  adminToken = jwt.sign({ id: adminId, username: 'admin', role: 'admin' }, cfg.JWT_SECRET, { expiresIn: '1h' })

  const express = (await import('express')).default
  const purchaseRouter = (await import('../src/routes/purchase.js')).default
  const app = express()
  app.use(express.json())
  app.use('/api/purchase', purchaseRouter)
  server = http.createServer(app)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
})

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r))
  cleanupTmpEnv()
})

function reset() {
  const db = getDb()
  db.prepare('DELETE FROM purchases').run()
  return db
}

describe('A. 超过上限条 active：展示截断 2000，remaining 按全量累计', () => {
  it('A1 2020 条 active、quota=2020：首行 remaining=0，列表末行（第 21 条）remaining=1999', async () => {
    const db = reset()
    addMany(db, userId, 2020)
    db.prepare('UPDATE users SET quota = 2020 WHERE id = ?').run(userId)

    const { status, body } = await call('GET', '/api/purchase/history')
    expect(status).toBe(200)
    // 展示仍按上限截断（HISTORY_LIST_CAP=2000）
    expect(body.purchases.length).toBe(2000)
    expect(body.historyTotal).toBe(2020)
    expect(body.historyTruncated).toBe(true)
    // 最新一行（第 2020 条）：2020 − 2020 = 0
    expect(body.purchases[0].store_name).toBe('店2020')
    expect(body.purchases[0].remaining).toBe(0)
    // 列表最末一行（截断后的第 2000 条 = 正序第 21 条）：2020 − 21 = 1999
    expect(body.purchases[1999].store_name).toBe('店21')
    expect(body.purchases[1999].remaining).toBe(1999)
  })

  it('A2 履历首行 remaining 与 /quota 的 available 一致（同读 users.quota）', async () => {
    const db = reset()
    addMany(db, userId, 2020)
    db.prepare('UPDATE users SET quota = 2113 WHERE id = ?').run(userId)  // 2113 − 2020 = 93

    const h = await call('GET', '/api/purchase/history')
    const q = await call('GET', '/api/purchase/quota')
    expect(h.body.purchases[0].remaining).toBe(93)
    expect(q.status).toBe(200)
    expect(q.body.available).toBe(93)
  })
})

describe('B. 同一 created_at 多行：展示 id DESC、累计 id ASC', () => {
  it('B1 同一秒 3 条：首行是 id 最大那条，remaining 按 id 递增递减', async () => {
    const db = reset()
    db.prepare('UPDATE users SET quota = 10 WHERE id = ?').run(userId)
    const same = '2026-01-01 00:00:00'
    const id1 = addRow(db, userId, { store: '同时一', at: same })
    const id2 = addRow(db, userId, { store: '同时二', at: same })
    const id3 = addRow(db, userId, { store: '同时三', at: same })

    const { body } = await call('GET', '/api/purchase/history')
    expect(body.purchases.map(p => p.id)).toEqual([id3, id2, id1])
    expect(body.purchases.map(p => p.remaining)).toEqual([7, 8, 9])
  })
})

describe('C. includeFailed=1：失败行不参与累计且超上限时口径正确', () => {
  it('C1 2020 条 active + 1 条最新失败行：失败行 remaining=0（不扣），列表 2000 条', async () => {
    const db = reset()
    addMany(db, userId, 2020)
    addRow(db, userId, { status: 'failed', quotaUsed: 0, store: '失败店', at: at(9999) })
    db.prepare('UPDATE users SET quota = 2020 WHERE id = ?').run(userId)

    const { body } = await call('GET', '/api/purchase/history?includeFailed=1')
    expect(body.purchases.length).toBe(2000)
    expect(body.historyTotal).toBe(2021)
    expect(body.historyTruncated).toBe(true)
    expect(body.purchases[0].store_name).toBe('失败店')
    expect(body.purchases[0].is_failed).toBe(true)
    expect(body.purchases[0].remaining).toBe(0)
    expect(body.purchases[1].store_name).toBe('店2020')
    expect(body.purchases[1].remaining).toBe(0)
  })
})

describe('D. root-admin 全量只读：无截断、remaining 同口径', () => {
  it('D1 admin 自己 520 条：返回 520 条，首行 remaining=480、末行=999', async () => {
    const db = reset()
    addMany(db, adminId, 520)
    db.prepare('UPDATE users SET quota = 1000 WHERE id = ?').run(adminId)

    const { status, body } = await call('GET', '/api/purchase/history', adminToken)
    expect(status).toBe(200)
    expect(body.purchases.length).toBe(520)
    expect(body.purchases[0].store_name).toBe('店520')
    expect(body.purchases[0].remaining).toBe(480)
    expect(body.purchases[519].store_name).toBe('店1')
    expect(body.purchases[519].remaining).toBe(999)
    expect(body.historyTotal).toBe(520)
    expect(body.historyTruncated).toBe(false)
  })
})

describe('E. 源码守卫', () => {
  it('E1 remaining 累计基于全量轻量查询，禁止再对展示数组 reverse()', () => {
    const src = SRC('src/routes/purchase.js')
    expect(src).toContain('historyForRunning')
    expect(src).not.toMatch(/\.\.\.purchases\]\.reverse\(\)/)
    // 全量累计查询必须独立于展示列表的上限（不得带任何 LIMIT）
    const seg = src.slice(src.indexOf('const historyForRunning'), src.indexOf('const formatted'))
    expect(seg).toContain('ORDER BY p.created_at ASC, p.id ASC')
    expect(seg).not.toMatch(/\bLIMIT\b/)
    // 展示列表排序补 id DESC 稳定 tie-breaker
    expect(src).toContain('ORDER BY b.created_at DESC, b.id DESC')
    // v1.13.519：上限常量为 2000，且仅非 allAccess 拼接
    expect(src).toContain('const HISTORY_LIST_CAP = 2000')
    expect(src).toContain("${vis.allAccess ? '' : `LIMIT ${HISTORY_LIST_CAP}`}")
    expect(src).not.toContain('LIMIT 500')
  })
})
