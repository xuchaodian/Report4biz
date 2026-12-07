/**
 * GET /api/users 的「全库角色分布」契约 —— v1.13.465
 *
 * 需求：用户管理页「用户列表」标题行右侧显示「共 N 人：VIP x / 普通 y / 管理员 z」。
 *
 * 为什么这个数字必须由**后端**给、且**不受 company 筛选影响**：
 *   前端只能拿到`当前筛选结果`，用它算总数会把「筛了泉膳后共 12 人」当成注册总量；
 *   而「注册的用户数」是资产总量，会随筛选跳动的数字没法当口径用
 *   （与 v1.13.202 的 adminCount 同一惯例：全表计数）。
 *
 * 本文件锁四件事：
 *   ① 响应里带 roleCounts，分项与库内 GROUP BY 完全一致；
 *   ② company 筛选只缩窄 users，roleCounts **一字不变**；
 *   ③ 已停用账号（disabled_at 非空）仍计入总量；
 *   ④ 统计不放松鉴权（无 token 仍 401）。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDb = path.join(os.tmpdir(), `r4b-rolecounts-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let express, getDb, server, base, db, adminToken

const U = (name) => `t_rc_${process.pid}_${Date.now()}_${name}`

beforeAll(async () => {
  express = (await import('express')).default
  getDb = (await import('../src/models/database.js')).getDb
  db = getDb() // 触发建库（并种入默认 admin/admin123）
  const authRouter = (await import('../src/routes/auth.js')).default
  const usersRouter = (await import('../src/routes/users.js')).default

  // 造数据：vip×2（含 1 个过期）、trial×1、user×3（其中 1 个已停用）、company 两种
  const insert = db.prepare(
    `INSERT INTO users (username, email, password, role, company, vip_until, disabled_at) VALUES (?,?,?,?,?,?,?)`
  )
  insert.run(U('vip1'), `${U('vip1')}@t.local`, 'x', 'vip', '泉膳', '2027-12-31', null)
  // 过期 VIP：role 仍是 vip（自动降级每 6h 跑一次，此刻可能还没轮到）⇒ 仍应计入 VIP 一侧
  insert.run(U('vip2'), `${U('vip2')}@t.local`, 'x', 'vip', '泉膳', '2020-01-01', null)
  insert.run(U('trial1'), `${U('trial1')}@t.local`, 'x', 'trial', '麦当劳', '2030-01-01', null)
  insert.run(U('user1'), `${U('user1')}@t.local`, 'x', 'user', '泉膳', null, null)
  insert.run(U('user2'), `${U('user2')}@t.local`, 'x', 'user', '麦当劳', null, null)
  // 已停用：username 在生产会被改写为 __disabled_<id>，这里直接给 disabled_at 即可
  insert.run(U('user3'), `${U('user3')}@t.local`, 'x', 'user', '泉膳', null, '2026-12-01 10:00:00')

  const app = express()
  app.use(express.json())
  app.use('/api/auth', authRouter)
  app.use('/api/users', usersRouter)
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}`

  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' })
  })
  adminToken = (await r.json()).token
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  try { fs.rmSync(tmpDb, { force: true }) } catch (e) { /* 忽略 */ }
})

const getUsers = async (query = '') => {
  const r = await fetch(`${base}/api/users${query}`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  })
  return { status: r.status, body: await r.json() }
}

describe('① roleCounts 分项正确', () => {
  it('返回 vip / trial / admin / user / total 五个字段', async () => {
    const { status, body } = await getUsers()
    expect(status).toBe(200)
    expect(body.roleCounts).toBeTruthy()
    for (const k of ['vip', 'trial', 'admin', 'user', 'total']) {
      expect(typeof body.roleCounts[k], `roleCounts.${k} 缺失`).toBe('number')
    }
  })

  it('🔴 分项与库内 GROUP BY 逐字一致（不是前端猜的）', async () => {
    const { body } = await getUsers()
    const rows = db.prepare(`SELECT role, COUNT(*) AS c FROM users GROUP BY role`).all()
    const expectMap = { vip: 0, trial: 0, admin: 0, user: 0 }
    for (const r of rows) {
      if (r.role in expectMap) expectMap[r.role] = r.c
    }
    expect(body.roleCounts.vip).toBe(expectMap.vip)
    expect(body.roleCounts.trial).toBe(expectMap.trial)
    expect(body.roleCounts.admin).toBe(expectMap.admin)
    expect(body.roleCounts.user).toBe(expectMap.user)
    // 造数校验：2 vip / 1 trial / 1 admin(默认) / 3 user
    expect(expectMap).toEqual({ vip: 2, trial: 1, admin: 1, user: 3 })
  })

  it('total = 库内总行数（含已停用账号）', async () => {
    const { body } = await getUsers()
    const total = db.prepare(`SELECT COUNT(*) AS c FROM users`).get().c
    expect(body.roleCounts.total).toBe(total)
    expect(body.roleCounts.total).toBe(7)
  })

  it('🔴 已停用账号仍计入（「注册的用户数」不因停用而变小）', async () => {
    const { body } = await getUsers()
    const disabled = db.prepare(`SELECT COUNT(*) AS c FROM users WHERE disabled_at IS NOT NULL`).get().c
    expect(disabled).toBe(1)
    expect(body.roleCounts.user).toBeGreaterThanOrEqual(disabled)
  })

  it('adminCount 与 roleCounts.admin 同口径（同一页两处数字不许打架）', async () => {
    const { body } = await getUsers()
    expect(body.roleCounts.admin).toBe(body.adminCount)
  })
})

describe('② company 筛选只缩窄列表，不动统计', () => {
  it('筛选后 users 变少，roleCounts 一字不变', async () => {
    const all = await getUsers()
    const filtered = await getUsers('?company=泉膳')
    expect(filtered.status).toBe(200)
    expect(filtered.body.users.length).toBeLessThan(all.body.users.length)
    expect(filtered.body.roleCounts).toEqual(all.body.roleCounts)
  })

  it('筛到不存在的公司：users 为空，roleCounts 仍是全库', async () => {
    const all = await getUsers()
    const none = await getUsers('?company=这个公司不存在xyz')
    expect(none.body.users.length).toBe(0)
    expect(none.body.roleCounts).toEqual(all.body.roleCounts)
    expect(none.body.roleCounts.total).toBeGreaterThan(0)
  })
})

describe('③ 统计不放松鉴权', () => {
  it('无 token 仍 401（不为统计开公开口子）', async () => {
    const r = await fetch(`${base}/api/users`)
    expect(r.status).toBe(401)
  })
})
