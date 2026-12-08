/**
 * 购买履历「含失败记录」+ 配额履历补操作人 + 管理员分配履历（v1.13.440）
 *
 * 背景（业主两点疑问）：
 *   ① 个人中心「充值履历」只显示"被加了多少"，**看不到是谁加的** ——
 *      写入侧 `users.js::PUT /:id` 一直记了 `operator_name`，但接口没 SELECT。
 *      且负数分支标的是「退款」，实为**管理员收回额度**，与"购买失败返还"混为一谈。
 *   ② 购买履历只列 `status='active'`。而 `/query` 在上游失败或空数据时**也会写一行**
 *      （`status='failed'`、`quota_used=0`）⇒ 用户点了 3 次只看到 1 条，
 *      于是怀疑"失败的是不是也扣了钱"，且**没有任何工具能自证**。
 *
 * 被测保证：
 *   A. `/history` 默认不含失败行；`includeFailed=1` 时含，且失败行 `quota_used=0`、
 *      `is_failed=true`、`order_no` 以 ERR 开头（不占当日流水）
 *   B. 失败行**不参与**「购买后剩余」的扣减累计（remaining 与上一条相同）
 *   C. `/quota-history` 回传 `operator_name`
 *   D. `/users/quota/allocations` 管理员可查、非管理员 403、关键词能搜
 *   E. 源码守卫：静态路由必须排在 `/:id` 之前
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

/** 造一条购买行（status / quota_used / 时间可控） */
function addRow(db, uid, { status = 'active', quotaUsed = 1, store = '测试店', at = '2026-12-01 10:00:00' } = {}) {
  return Number(db.prepare(`
    INSERT INTO purchases (user_id, store_name, store_type, center_lng, center_lat, radius,
                           city_month, quota_used, status, result_data, created_at)
    VALUES (?, ?, '已开业', 121.43, 31.195, '[500]', '202609', ?, ?, ?, ?)
  `).run(uid, store, quotaUsed, status, JSON.stringify({ '1001': {} }), at).lastInsertRowid)
}

beforeAll(async () => {
  const jwt = (await import('jsonwebtoken')).default
  const cfg = await import('../src/config.js')
  const dbMod = await import('../src/models/database.js')
  getDb = dbMod.getDb
  const db = getDb()

  db.prepare(`INSERT OR IGNORE INTO users (username, email, password, role, quota) VALUES (?, ?, ?, ?, ?)`)
    .run('ph_user', 'ph_user@test.local', 'x', 'vip', 10)
  db.prepare(`INSERT OR IGNORE INTO users (username, email, password, role, quota) VALUES (?, ?, ?, ?, ?)`)
    .run('ph_admin', 'ph_admin@test.local', 'x', 'admin', 0)
  userId = Number(db.prepare('SELECT id FROM users WHERE email = ?').get('ph_user@test.local').id)
  adminId = Number(db.prepare('SELECT id FROM users WHERE email = ?').get('ph_admin@test.local').id)

  token = jwt.sign({ id: userId, username: 'ph_user', role: 'vip' }, cfg.JWT_SECRET, { expiresIn: '1h' })
  adminToken = jwt.sign({ id: adminId, username: 'ph_admin', role: 'admin' }, cfg.JWT_SECRET, { expiresIn: '1h' })

  const express = (await import('express')).default
  const purchaseRouter = (await import('../src/routes/purchase.js')).default
  const usersRouter = (await import('../src/routes/users.js')).default
  const app = express()
  app.use(express.json())
  app.use('/api/purchase', purchaseRouter)
  app.use('/api/users', usersRouter)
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
  db.prepare('DELETE FROM quota_history').run()
  return db
}

describe('A. /history 的 includeFailed 开关', () => {
  it('A1 默认只回 active；A2 includeFailed=1 把失败行也带回来', async () => {
    const db = reset()
    addRow(db, userId, { status: 'active', store: '成功店', at: '2026-12-01 10:00:00' })
    addRow(db, userId, { status: 'failed', quotaUsed: 0, store: '失败店', at: '2026-12-01 10:00:01' })

    const d1 = await call('GET', '/api/purchase/history')
    expect(d1.status).toBe(200)
    expect(d1.body.purchases.map(p => p.store_name)).toEqual(['成功店'])

    const d2 = await call('GET', '/api/purchase/history?includeFailed=1')
    expect(d2.status).toBe(200)
    expect(d2.body.purchases.length).toBe(2)
    expect(d2.body.purchases.map(p => p.store_name).sort()).toEqual(['失败店', '成功店'].sort())
  })

  it('A3 失败行：is_failed=true、quota_used=0、status=failed', async () => {
    const db = reset()
    addRow(db, userId, { status: 'failed', quotaUsed: 0, store: '失败店' })
    const { body } = await call('GET', '/api/purchase/history?includeFailed=1')
    const row = body.purchases.find(p => p.store_name === '失败店')
    expect(row.is_failed).toBe(true)
    expect(row.status).toBe('failed')
    expect(row.quota_used).toBe(0)
  })

  it('A4 失败行订单号以 ERR 开头（不占当日流水，避免与成功单撞号）', async () => {
    const db = reset()
    addRow(db, userId, { status: 'active', store: '成功店' })
    addRow(db, userId, { status: 'failed', quotaUsed: 0, store: '失败店' })
    const { body } = await call('GET', '/api/purchase/history?includeFailed=1')
    const fail = body.purchases.find(p => p.is_failed)
    const okRow = body.purchases.find(p => !p.is_failed)
    expect(fail.order_no.startsWith('ERR')).toBe(true)
    expect(okRow.order_no.startsWith('ERR')).toBe(false)
    expect(fail.order_no).not.toBe(okRow.order_no)
  })

  it('A5 成功单的流水号不受失败行影响（day_seq 只数 active）', async () => {
    const db = reset()
    addRow(db, userId, { status: 'failed', quotaUsed: 0, store: '失败店', at: '2026-12-01 10:00:00' })
    addRow(db, userId, { status: 'active', store: '成功店', at: '2026-12-01 10:00:01' })
    const { body } = await call('GET', '/api/purchase/history?includeFailed=1')
    const okRow = body.purchases.find(p => !p.is_failed)
    // 当天只有这一条 active ⇒ 流水必须是 001，不能因为前面有失败单变成 002
    expect(okRow.order_no.endsWith('001')).toBe(true)
  })
})

describe('B. 失败行不参与「购买后剩余」扣减', () => {
  it('B1 失败行的 remaining 与上一条成功行相同（没被扣）', async () => {
    const db = reset()
    // 账号 quota=10；先一条成功（used=1），再一条失败（quota_used=0）
    addRow(db, userId, { status: 'active', quotaUsed: 1, store: '成功店', at: '2026-12-01 10:00:00' })
    addRow(db, userId, { status: 'failed', quotaUsed: 0, store: '失败店', at: '2026-12-01 10:00:01' })

    const { body } = await call('GET', '/api/purchase/history?includeFailed=1')
    const okRow = body.purchases.find(p => !p.is_failed)
    const failRow = body.purchases.find(p => p.is_failed)
    expect(okRow.remaining).toBe(9)
    expect(failRow.remaining, '失败单必须显示与上一条相同的余额，否则等于"扣了"').toBe(9)
  })

  it('B2 历史脏数据（failed 但 quota_used>0）也不计入累计', async () => {
    const db = reset()
    // 防御性：万一有 failed 行被写了 quota_used=1（不应存在），也不能让它影响余额显示
    addRow(db, userId, { status: 'failed', quotaUsed: 1, store: '脏数据', at: '2026-12-01 10:00:00' })
    const { body } = await call('GET', '/api/purchase/history?includeFailed=1')
    expect(body.purchases[0].remaining).toBe(10)
  })
})

describe('C. /quota-history 补操作人', () => {
  it('C1 回传 operator_name（写入侧一直有，接口原先漏 SELECT）', async () => {
    const db = reset()
    db.prepare(`INSERT INTO quota_history (user_id, old_quota, new_quota, change_amount, action, operator_id, operator_name)
                VALUES (?, 0, 100, 100, 'increase', ?, '管理员甲')`).run(userId, adminId)
    const { status, body } = await call('GET', '/api/purchase/quota-history')
    expect(status).toBe(200)
    expect(body.history.length).toBe(1)
    expect(body.history[0].operator_name).toBe('管理员甲')
    expect(body.history[0].change_amount).toBe(100)
  })

  it('C2 早期记录 operator 为空时字段存在且为 null（前端显示「—」而不是崩）', async () => {
    const db = reset()
    db.prepare(`INSERT INTO quota_history (user_id, old_quota, new_quota, change_amount, action)
                VALUES (?, 0, 0, 0, 'increase')`).run(userId)
    const { body } = await call('GET', '/api/purchase/quota-history')
    expect(body.history[0]).toHaveProperty('operator_name')
    expect(body.history[0].operator_name).toBeNull()
  })
})

describe('D. /users/quota/allocations（管理员分配台账）', () => {
  it('D1 管理员可查，返回 username / operator_name / 变化量', async () => {
    const db = reset()
    db.prepare(`INSERT INTO quota_history (user_id, old_quota, new_quota, change_amount, action, operator_id, operator_name)
                VALUES (?, 0, 100, 100, 'increase', ?, '管理员甲')`).run(userId, adminId)
    const { status, body } = await call('GET', '/api/users/quota/allocations', adminToken)
    expect(status).toBe(200)
    expect(body.total).toBe(1)
    expect(body.netChange).toBe(100)
    const row = body.allocations[0]
    expect(row.username).toBe('ph_user')
    expect(row.operator_name).toBe('管理员甲')
    expect(row.change_amount).toBe(100)
  })

  it('D2 非管理员必须 403（这是"谁给了谁多少"的敏感台账）', async () => {
    const { status } = await call('GET', '/api/users/quota/allocations', token)
    expect(status).toBe(403)
  })

  it('D3 keyword 能按「被分配人」和「操作人」双向搜到', async () => {
    const db = reset()
    db.prepare(`INSERT INTO quota_history (user_id, old_quota, new_quota, change_amount, action, operator_id, operator_name)
                VALUES (?, 0, 50, 50, 'increase', ?, '管理员甲')`).run(userId, adminId)
    db.prepare(`INSERT INTO quota_history (user_id, old_quota, new_quota, change_amount, action, operator_id, operator_name)
                VALUES (?, 0, 30, 30, 'increase', ?, '管理员乙')`).run(adminId, adminId)

    const byUser = await call('GET', '/api/users/quota/allocations?keyword=ph_user', adminToken)
    expect(byUser.body.total).toBe(1)
    expect(byUser.body.allocations[0].change_amount).toBe(50)

    const byOperator = await call('GET', '/api/users/quota/allocations?keyword=' + encodeURIComponent('管理员乙'), adminToken)
    expect(byOperator.body.total).toBe(1)
    expect(byOperator.body.allocations[0].change_amount).toBe(30)
  })
})

describe('E. 源码守卫', () => {
  it('E1 /quota/allocations 必须排在 /:id 之前（否则被 :id 吃掉，返回"用户不存在"）', () => {
    const src = SRC('src/routes/users.js')
    const iAlloc = src.indexOf("router.get('/quota/allocations'")
    const iId = src.indexOf("router.put('/:id'")
    expect(iAlloc).toBeGreaterThan(-1)
    expect(iId).toBeGreaterThan(-1)
    expect(iAlloc).toBeLessThan(iId)
  })

  it('E2 分配台账必须 requireAdmin', () => {
    const src = SRC('src/routes/users.js')
    const i = src.indexOf("router.get('/quota/allocations'")
    const line = src.slice(i, src.indexOf(')', i))
    expect(line).toContain('authenticate')
    expect(line).toContain('requireAdmin')
  })

  it('E3 /history 的状态过滤必须由 includeFailed 控制（⛔ 写死 active）', () => {
    const src = SRC('src/routes/purchase.js')
    expect(src).toContain('includeFailed')
    expect(src).toContain('statusWhere')
    // 🔴 v1.13.468：断言收窄到 `/history` 处理块内。
    //   原来在**全文**里禁 `WHERE p.user_id IN (…) AND p.status = 'active'`，
    //   而 v1.13.468 新增的 `/store-counts` 半径查询（给「门店对比」按档位筛店）
    //   恰恰合法地需要 active-only ⇒ 全文断言会误伤，且它本来也管不到别的端点
    //   （那些端点写死 active 是对的：退款行不该被当成已购）。
    //   本用例真正要保证的是「/history 自己不写死」，所以只看它这一段。
    const from = "router.get('/history'"
    const to = "router.get('/visible-scope'"
    const i = src.indexOf(from)
    const j = src.indexOf(to)
    expect(i, '找不到 /history 处理块').toBeGreaterThan(-1)
    expect(j, '找不到 /history 块的结束锚点').toBeGreaterThan(i)
    const history = src.slice(i, j)
    expect(history, '/history 没在用 statusWhere').toContain('statusWhere')
    // 不允许在 /history 里出现写死的 `AND p.status = 'active'`
    expect(history).not.toContain("WHERE p.user_id IN (${placeholders(ids.length)}) AND p.status = 'active'")
  })
})
