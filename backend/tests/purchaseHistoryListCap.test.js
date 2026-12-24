/**
 * 购买履历列表上限 2000 守卫（v1.13.519）
 *
 * 背景：非 root-admin 的 `GET /api/purchase/history` 原 `LIMIT 500` ⇒ zensho_sh_01（875 条）
 *   的 375 条、zensho_cn_hq（612 条）的 112 条老记录在履历弹窗与导出勾选里都不可见。
 *   方案（用户拍板）：不做游标分页，把上限提到 HISTORY_LIST_CAP=2000，并回传
 *   `historyTotal` / `historyTruncated`，前端提示「历史共 N 条，仅显示最近 M 条」。
 *
 * 被测保证：
 *   A. 边界：恰好 2000 条不截断；2001 条截断最近 2000 条（丢最旧 1 条），total/truncated 正确
 *   B. includeFailed 口径：默认只数 active；打开失败记录后 active+failed 共用同一上限
 *   C. root-admin（allAccess）不受上限约束，truncated 恒 false
 *   D. 源码守卫：上限常量=2000 且只在非 allAccess 生效；接口回传两个字段；前端有截断提示
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { tmpDb, tmpGeo, cleanupTmpEnv } from './_tmpDbEnv.mjs'
import path from 'node:path'
import http from 'node:http'
import fs from 'node:fs'

let server, token, adminToken, userId, adminId
let getDb

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const SRC = (p) => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8')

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

/** 第 k 秒对应的字典序时间串（k=0 ⇒ 2026-01-01 00:00:00）；k ≤ 3599 落在同一小时内，字典序=数值序 */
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

/** 连续造 n 条 active（第 1 条时间最早，店名带序号） */
function addMany(db, uid, n, { quotaUsed = 1, startK = 0, storePrefix = '店' } = {}) {
  const ins = db.prepare(`
    INSERT INTO purchases (user_id, store_name, store_type, center_lng, center_lat, radius,
                           city_month, quota_used, status, result_data, created_at)
    VALUES (?, ?, '已开业', 121.43, 31.195, '[500]', '202609', ?, 'active', ?, ?)
  `)
  const ids = []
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
  ).run('cap2000_user', 'cap2000_user@test.local', 'vip', 5000).lastInsertRowid)

  token = jwt.sign({ id: userId, username: 'cap2000_user', role: 'vip' }, cfg.JWT_SECRET, { expiresIn: '1h' })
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

describe('A. 上限边界（HISTORY_LIST_CAP=2000）', () => {
  it('A1 恰好 2000 条：全部返回，historyTotal=2000、historyTruncated=false', async () => {
    const db = reset()
    addMany(db, userId, 2000)
    db.prepare('UPDATE users SET quota = 2000 WHERE id = ?').run(userId)

    const { status, body } = await call('GET', '/api/purchase/history')
    expect(status).toBe(200)
    expect(body.purchases).toHaveLength(2000)
    expect(body.historyTotal).toBe(2000)
    expect(body.historyTruncated).toBe(false)
    expect(body.purchases[0].store_name).toBe('店2000')
    expect(body.purchases[0].remaining).toBe(0)
    expect(body.purchases[1999].store_name).toBe('店1')
    expect(body.purchases[1999].remaining).toBe(1999)
  })

  it('A2 2001 条：只回最近 2000 条，最旧 1 条被截断，total=2001、truncated=true', async () => {
    const db = reset()
    addMany(db, userId, 2001)
    db.prepare('UPDATE users SET quota = 2001 WHERE id = ?').run(userId)

    const { status, body } = await call('GET', '/api/purchase/history')
    expect(status).toBe(200)
    expect(body.purchases).toHaveLength(2000)
    expect(body.historyTotal).toBe(2001)
    expect(body.historyTruncated).toBe(true)
    expect(body.purchases[0].store_name).toBe('店2001')
    expect(body.purchases[0].remaining).toBe(0)
    // 最旧的「店1」被截掉，列表末行是「店2」；remaining 仍按全量累计（2001 − 2 = 1999）
    expect(body.purchases[1999].store_name).toBe('店2')
    expect(body.purchases[1999].remaining).toBe(1999)
    expect(body.purchases.some(x => x.store_name === '店1')).toBe(false)
  })
})

describe('B. includeFailed 与上限的关系', () => {
  it('B1 1999 active + 2 failed：默认只数 active（1999 不截断）；含失败后 2001 条截断到 2000', async () => {
    const db = reset()
    addMany(db, userId, 1999)
    addRow(db, userId, { status: 'failed', quotaUsed: 0, store: '失败店一', at: at(3000) })
    addRow(db, userId, { status: 'failed', quotaUsed: 0, store: '失败店二', at: at(3001) })
    db.prepare('UPDATE users SET quota = 1999 WHERE id = ?').run(userId)

    const def = await call('GET', '/api/purchase/history')
    expect(def.status).toBe(200)
    expect(def.body.purchases).toHaveLength(1999)
    expect(def.body.historyTotal).toBe(1999)
    expect(def.body.historyTruncated).toBe(false)

    const withFail = await call('GET', '/api/purchase/history?includeFailed=1')
    expect(withFail.status).toBe(200)
    expect(withFail.body.purchases).toHaveLength(2000)
    expect(withFail.body.historyTotal).toBe(2001)
    expect(withFail.body.historyTruncated).toBe(true)
    // 最新两条是失败行（时间更晚），不扣配额 ⇒ remaining=0；最旧的「店1」被截掉
    expect(withFail.body.purchases[0].store_name).toBe('失败店二')
    expect(withFail.body.purchases[0].is_failed).toBe(true)
    expect(withFail.body.purchases[0].remaining).toBe(0)
    expect(withFail.body.purchases[1].store_name).toBe('失败店一')
    expect(withFail.body.purchases[1].remaining).toBe(0)
    expect(withFail.body.purchases[1999].store_name).toBe('店2')
    expect(withFail.body.purchases.some(x => x.store_name === '店1')).toBe(false)
  })
})

describe('C. root-admin（allAccess）不受上限约束', () => {
  it('C1 admin 2001 条：全部返回 2001 条，truncated=false', async () => {
    const db = reset()
    addMany(db, adminId, 2001)
    db.prepare('UPDATE users SET quota = 3000 WHERE id = ?').run(adminId)

    const { status, body } = await call('GET', '/api/purchase/history', adminToken)
    expect(status).toBe(200)
    expect(body.allAccess).toBe(true)
    expect(body.purchases).toHaveLength(2001)
    expect(body.historyTotal).toBe(2001)
    expect(body.historyTruncated).toBe(false)
    expect(body.purchases[0].remaining).toBe(999)
  })
})

describe('D. 源码守卫', () => {
  it('D1 后端：上限常量 2000，只对非 allAccess 生效，并回传 historyTotal/historyTruncated', () => {
    const src = SRC('backend/src/routes/purchase.js')
    expect(src).toContain('const HISTORY_LIST_CAP = 2000')
    expect(src).toContain("${vis.allAccess ? '' : `LIMIT ${HISTORY_LIST_CAP}`}")
    expect(src).not.toContain('LIMIT 500')
    expect(src).toContain('const historyTotal = historyForRunning.length')
    expect(src).toContain('const historyTruncated = historyTotal > purchases.length')
    expect(src).toContain('res.json({ purchases: enriched, historyTotal, historyTruncated,')
  })

  it('D2 前端：购买履历弹窗读取 total/truncated 并在截断时明示', () => {
    const vue = SRC('frontend/src/views/MyAccountView.vue')
    expect(vue).toContain('const historyTotal = ref(0)')
    expect(vue).toContain('const historyTruncated = ref(false)')
    expect(vue).toContain('historyTotal.value = Number(data.historyTotal) || historyList.value.length')
    expect(vue).toContain('historyTruncated.value = !!data.historyTruncated')
    expect(vue).toContain('v-if="historyTruncated"')
    expect(vue).toContain('历史共 {{ historyTotal }} 条，仅显示最近 {{ historyList.length }} 条')
    // 分页仍是本地分页（对已取回列表），total 不得错用全量条数（否则会出现点进去空白页）
    expect(vue).not.toContain(':total="historyTotal"')
  })
})
