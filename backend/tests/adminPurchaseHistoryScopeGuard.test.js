/**
 * admin（仅 id=1）购买履历全量只读守卫（v1.13.505）
 *
 * 用户拍板（2026-12-23）：
 *   把系统里用户购买的联通人口数据「显示在 admin 账号的购买履历里」；
 *   范围 = 列表 / 详情 / 来源筛选 / 详情内导出；数量 = 对 admin 放宽 LIMIT（给全量）；
 *   只让 id=1 的 admin 账号看到。
 *
 * 实现取向：读时可见域（historyScope），**不复制 purchases 行、不改写路径**
 *   （复制行会污染全站 6 处 Σ quota_used 口径 + result_data 撑爆小机）。
 *
 * 本文件钉死的不变量：
 *   ① id=1 且库内 role='admin' ⇒ /history 含全部账号记录，allAccess=true，按行标注来源
 *   ② 其它账号（含 role='admin' 但 id≠1、id=1 但已降权）⇒ 只见自己（原行为）
 *   ③ 角色以库内 users.role 为准（JWT 声称 admin 无效）
 *   ④ 全量分支无上限截断；普通账号上限 HISTORY_LIST_CAP=2000（v1.13.519，原 500）
 *   ⑤ 详情 / 详情导出的周边数据（竞品、商场）admin 可读他人记录
 *   ⑥ 写端点与配额端点不放宽：DELETE / share-token 仍仅本人；/quota 仍只算自己
 *   ⑦ 门店计数 / 门店履历（/store-counts、/by-store）不随履历一起放大
 *   ⑧ 源码守卫：visiblePurchaseRow / export-batch 走 historyScope；
 *      visibleScope / readableUserIds 本体保持「admin 刻意不放大」
 */
import { tmpDb, tmpGeo, cleanupTmpEnv } from './_tmpDbEnv.mjs'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

let server, base, getDb
let historyScope, historyScopeSummary, readableUserIds
const tokens = {}
const ids = {}

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const SRC = (p) => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8')

async function call(method, p, token) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(base + p, { method, headers })
  let json = null
  try { json = await res.json() } catch { json = null }
  return { status: res.status, body: json }
}

function addRow(db, uid, { status = 'active', quotaUsed = 1, store = '测试店', at = '2026-12-01 10:00:00' } = {}) {
  return Number(db.prepare(`
    INSERT INTO purchases (user_id, store_name, store_type, center_lng, center_lat, radius,
                           city_month, quota_used, status, result_data, created_at)
    VALUES (?, ?, '已开业', 121.43, 31.195, '[500]', '202609', ?, ?, ?, ?)
  `).run(uid, store, quotaUsed, status, JSON.stringify({ '1001': {} }), at).lastInsertRowid)
}

function reset() {
  const db = getDb()
  db.prepare('DELETE FROM purchases').run()
  db.prepare('DELETE FROM quota_history').run()
  return db
}

/** 基础样本：admin 1 条 + uA 2 成功 1 失败 + uB 1 条 */
function seedBase() {
  const db = reset()
  const out = {
    admin: addRow(db, ids.admin, { store: '同名店', quotaUsed: 1, at: '2026-12-01 10:00:00' }),
    a1: addRow(db, ids.uA, { store: '甲店一', quotaUsed: 1, at: '2026-12-02 10:00:00' }),
    a2: addRow(db, ids.uA, { store: '甲店二', quotaUsed: 1, at: '2026-12-02 10:00:01' }),
    aFail: addRow(db, ids.uA, { store: '甲失败店', quotaUsed: 0, status: 'failed', at: '2026-12-02 10:00:02' }),
    b1: addRow(db, ids.uB, { store: '同名店', quotaUsed: 1, at: '2026-12-03 10:00:00' })
  }
  return { db, out }
}

beforeAll(async () => {
  const jwt = (await import('jsonwebtoken')).default
  const cfg = await import('../src/config.js')
  const dbMod = await import('../src/models/database.js')
  getDb = dbMod.getDb
  const vs = await import('../src/utils/visibleScope.js')
  historyScope = vs.historyScope
  historyScopeSummary = vs.historyScopeSummary
  readableUserIds = vs.readableUserIds

  const db = getDb()
  // 默认管理员（database.js 初始化时首个插入）必须是 id=1
  const rootAdmin = db.prepare(`SELECT id, role FROM users WHERE username = 'admin'`).get()
  expect(rootAdmin).toBeTruthy()
  ids.admin = Number(rootAdmin.id)
  expect(ids.admin).toBe(1)
  ids.rootRole = rootAdmin.role
  db.prepare(`UPDATE users SET role = 'admin' WHERE id = 1`).run()
  db.prepare(`UPDATE users SET quota = 10 WHERE id = 1`).run()

  const seed = (username, role, company = null) => Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota, company) VALUES (?, ?, 'x', ?, 10, ?)`
  ).run(username, `${username}@test.local`, role, company).lastInsertRowid)
  ids.uA = seed('scope_uA', 'vip', '甲公司')
  ids.uB = seed('scope_uB', 'vip')
  ids.admin2 = seed('scope_admin2', 'admin')

  const sign = (id, username, role) => jwt.sign({ id, username, role }, cfg.JWT_SECRET, { expiresIn: '1h' })
  tokens.admin = sign(ids.admin, 'admin', 'admin')
  tokens.uA = sign(ids.uA, 'scope_uA', 'vip')
  tokens.uB = sign(ids.uB, 'scope_uB', 'vip')
  tokens.admin2 = sign(ids.admin2, 'scope_admin2', 'admin')

  const express = (await import('express')).default
  const purchaseRouter = (await import('../src/routes/purchase.js')).default
  const app = express()
  app.use(express.json())
  app.use('/api/purchase', purchaseRouter)
  server = http.createServer(app)
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})

afterAll(async () => {
  if (server) await new Promise(r => server.close(r))
  cleanupTmpEnv()
})

// ===========================================================================

describe('① historyScope 纯口径', () => {
  it('id=1 且库内 admin ⇒ 全量账号 + allAccess=true', () => {
    seedBase()
    const s = historyScope(getDb(), ids.admin)
    expect(s.allAccess).toBe(true)
    expect(s.ids[0]).toBe(1)
    expect(s.ids).toContain(ids.uA)
    expect(s.ids).toContain(ids.uB)
  })

  it('普通账号 ⇒ 只有自己、allAccess=false（原行为）', () => {
    seedBase()
    const s = historyScope(getDb(), ids.uA)
    expect(s.allAccess).toBe(false)
    expect(s.ids).toEqual([ids.uA])
  })

  it('role=admin 但 id≠1 ⇒ 不放大', () => {
    const db = seedBase().db
    addRow(db, ids.admin2, { store: '二号管理员店' })
    const s = historyScope(db, ids.admin2)
    expect(s.allAccess).toBe(false)
    expect(s.ids).toEqual([ids.admin2])
  })

  it('id=1 被降权（库内 role≠admin）⇒ 不放大', () => {
    seedBase()
    const db = getDb()
    db.prepare(`UPDATE users SET role = 'user' WHERE id = 1`).run()
    try {
      const s = historyScope(db, 1)
      expect(s.allAccess).toBe(false)
      expect(s.ids).toEqual([1])
    } finally {
      db.prepare(`UPDATE users SET role = 'admin' WHERE id = 1`).run()
    }
  })

  it('historyScope 不改变 readableUserIds 本体（admin 在其它读端点仍刻意不放大）', () => {
    seedBase()
    expect(readableUserIds(getDb(), ids.admin)).toEqual([ids.admin])
  })
})

describe('② GET /api/purchase/history', () => {
  it('admin 看到全部账号的成功记录，逐行带来源；默认不含失败行', async () => {
    const { out } = seedBase()
    const r = await call('GET', '/api/purchase/history', tokens.admin)
    expect(r.status).toBe(200)
    expect(r.body.allAccess).toBe(true)
    expect(r.body.purchases).toHaveLength(4)
    const got = r.body.purchases.map(x => x.id)
    expect(got).not.toContain(out.aFail)
    expect(got).toEqual(expect.arrayContaining([out.admin, out.a1, out.a2, out.b1]))

    const own = r.body.purchases.find(x => x.id === out.admin)
    expect(own.is_self).toBe(true)
    expect(own.owner_name).toBe('本账号')
    const aRow = r.body.purchases.find(x => x.id === out.a1)
    expect(aRow.is_self).toBe(false)
    expect(aRow.owner_name).toBe('甲公司')
    expect(aRow.owner_user_id).toBe(ids.uA)

    expect(r.body.sources.map(s => s.userId).sort((a, b) => a - b))
      .toEqual([1, ids.uA, ids.uB].sort((a, b) => a - b))
  })

  it('admin 带 includeFailed=1 ⇒ 失败行一并返回', async () => {
    const { out } = seedBase()
    const r = await call('GET', '/api/purchase/history?includeFailed=1', tokens.admin)
    expect(r.status).toBe(200)
    expect(r.body.purchases).toHaveLength(5)
    const f = r.body.purchases.find(x => x.id === out.aFail)
    expect(f.is_failed).toBe(true)
    expect(f.owner_user_id).toBe(ids.uA)
  })

  it('普通账号 / id≠1 的 admin 仍只看到自己的记录', async () => {
    const { out } = seedBase()
    const ra = await call('GET', '/api/purchase/history', tokens.uA)
    expect(ra.status).toBe(200)
    expect(ra.body.allAccess).toBe(false)
    expect(ra.body.purchases.map(x => x.id).sort()).toEqual([out.a1, out.a2].sort())
    expect(ra.body.purchases.every(x => x.is_self)).toBe(true)

    const rb = await call('GET', '/api/purchase/history', tokens.uB)
    expect(rb.body.purchases.map(x => x.id)).toEqual([out.b1])

    const r2 = await call('GET', '/api/purchase/history', tokens.admin2)
    expect(r2.status).toBe(200)
    expect(r2.body.allAccess).toBe(false)
    expect(r2.body.purchases).toHaveLength(0)
  })

  it('角色以库内为准：id=1 的 JWT 声称 admin，但库内降权 ⇒ 只见自己', async () => {
    seedBase()
    const db = getDb()
    db.prepare(`UPDATE users SET role = 'user' WHERE id = 1`).run()
    try {
      const r = await call('GET', '/api/purchase/history', tokens.admin)
      // jwt 中间件可能按库拒绝或按载荷放行，两种都接受；关键是**不得**全量
      if (r.status === 200) {
        expect(r.body.allAccess).toBe(false)
        expect(r.body.purchases.every(x => x.owner_user_id === 1)).toBe(true)
        expect(r.body.purchases).toHaveLength(1)
      }
    } finally {
      db.prepare(`UPDATE users SET role = 'admin' WHERE id = 1`).run()
    }
  })

  it('全量分支无上限截断；普通账号仍上限 2000（v1.13.519）', async () => {
    const db = reset()
    db.beginTx()
    try {
      for (let i = 0; i < 2005; i += 1) {
        addRow(db, ids.uA, { store: `批量店${i}`, at: `2026-11-01 10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}` })
      }
    } finally {
      db.commitTx()
    }
    const adminRes = await call('GET', '/api/purchase/history', tokens.admin)
    expect(adminRes.status).toBe(200)
    expect(adminRes.body.purchases).toHaveLength(2005)
    expect(adminRes.body.historyTotal).toBe(2005)
    expect(adminRes.body.historyTruncated).toBe(false)

    const userRes = await call('GET', '/api/purchase/history', tokens.uA)
    expect(userRes.status).toBe(200)
    expect(userRes.body.purchases).toHaveLength(2000)
    expect(userRes.body.historyTotal).toBe(2005)
    expect(userRes.body.historyTruncated).toBe(true)
  })
})

describe('③ 详情与详情导出依赖', () => {
  it('admin 可打开他人购买详情，带来源标注', async () => {
    const { out } = seedBase()
    const r = await call('GET', `/api/purchase/${out.a1}`, tokens.admin)
    expect(r.status).toBe(200)
    expect(r.body.store_name).toBe('甲店一')
    expect(r.body.is_self).toBe(false)
    expect(r.body.owner_name).toBe('甲公司')
  })

  it('admin 可读详情导出依赖的竞品 / 商场周边数据', async () => {
    const { out } = seedBase()
    const c = await call('GET', `/api/purchase/${out.a1}/competitors-for-map`, tokens.admin)
    expect(c.status).toBe(200)
    const s = await call('GET', `/api/purchase/${out.a1}/shopping-centers-for-map`, tokens.admin)
    expect(s.status).toBe(200)
  })

  it('普通账号 / id≠1 的 admin 打开他人详情仍 404', async () => {
    const { out } = seedBase()
    for (const tk of [tokens.uA, tokens.admin2]) {
      const r = await call('GET', `/api/purchase/${out.b1}`, tk)
      expect(r.status).toBe(404)
    }
  })
})

describe('④ 写路径 / 配额 / 门店维度不放开', () => {
  it('admin 不能删除他人的购买记录（404 且行仍 active）', async () => {
    const { db, out } = seedBase()
    const r = await call('DELETE', `/api/purchase/${out.a1}`, tokens.admin)
    expect(r.status).toBe(404)
    const row = db.prepare('SELECT status FROM purchases WHERE id = ?').get(out.a1)
    expect(row.status).toBe('active')
  })

  it('admin 不能给他人的记录生成分享链接（非 200）', async () => {
    const { out } = seedBase()
    const r = await call('GET', `/api/purchase/${out.a1}/share-token`, tokens.admin)
    expect(r.status).not.toBe(200)
  })

  it('/quota 仍只统计 admin 自己', async () => {
    seedBase()
    const r = await call('GET', '/api/purchase/quota', tokens.admin)
    expect(r.status).toBe(200)
    expect(r.body.used).toBe(1)
    expect(r.body.cumulativeUsed).toBe(1)
  })

  it('/store-counts 与 /by-store 不随履历放大（admin 同名门店只算自己 1 条）', async () => {
    const { out } = seedBase()
    const r = await call('GET', '/api/purchase/store-counts', tokens.admin)
    expect(r.status).toBe(200)
    expect(r.body.counts['同名店'].count).toBe(1)

    const b = await call('GET', `/api/purchase/by-store/${encodeURIComponent('同名店')}`, tokens.admin)
    expect(b.status).toBe(200)
    const ids2 = (b.body.purchases || b.body.history || []).map(x => x.id)
    expect(ids2).toContain(out.admin)
    expect(ids2).not.toContain(out.b1)
  })
})

describe('⑤ 源码守卫', () => {
  const VIS_SRC = SRC('backend/src/utils/visibleScope.js')
  const PUR_SRC = SRC('backend/src/routes/purchase.js')

  it('historyScope 仅认 id===1 且库内 role===admin', () => {
    const i = VIS_SRC.indexOf('export function historyScope')
    expect(i).toBeGreaterThan(-1)
    expect(VIS_SRC).toMatch(/export const ROOT_ADMIN_USER_ID\s*=\s*1/)
    const seg = VIS_SRC.slice(i, i + 1200)
    expect(seg).toMatch(/self !== ROOT_ADMIN_USER_ID/)
    expect(seg).toMatch(/SELECT role FROM users WHERE id = \?/)
    expect(seg).toMatch(/me\.role !== 'admin'/)
    // 不允许读取 JWT 载荷上的 role
    expect(seg).not.toMatch(/req\.user\.role/)
  })

  it('visiblePurchaseRow 与 export-batch 走 historyScope（详情导出/批量导出与列表同源）', () => {
    const i = PUR_SRC.indexOf('function visiblePurchaseRow')
    expect(i).toBeGreaterThan(-1)
    const rowSeg = PUR_SRC.slice(i, i + 600)
    expect(rowSeg).toMatch(/historyScope\(db, viewerId\)\.ids/)

    const j = PUR_SRC.indexOf("router.get('/export-batch'")
    expect(j).toBeGreaterThan(-1)
    const batchSeg = PUR_SRC.slice(j, j + 2500)
    expect(batchSeg).toMatch(/historyScope\(db, req\.user\.id\)/)
  })

  it('/store-counts 与 /by-store 仍用 readableUserIds（不随履历放大）', () => {
    for (const p of ["router.get('/store-counts'", "router.get('/by-store/:storeName'"]) {
      const i = PUR_SRC.indexOf(p)
      expect(i).toBeGreaterThan(-1)
      const seg = PUR_SRC.slice(i, i + 400)
      expect(seg).toMatch(/readableUserIds\(db, req\.user\.id\)/)
      expect(seg).not.toMatch(/historyScope\(/)
    }
  })
})
