/**
 * 「我的门店」列表字段偏好测试 —— v1.13.455
 *
 * 需求（业主）：「我的门店」里的字段，是否可以设计成让用户可以自由编辑（添加/删除/改名）？
 * 本期只做**显示名 / 隐藏 / 排序**（不动表结构、不改导入、不进算法），后续再谈自定义字段。
 *
 * 本文件锁的是接口契约里最容易出错的三处：
 *   ① **全量覆盖**语义（PUT 传什么就是全部，⛔ 不是 upsert 增量）；
 *   ② **按账号隔离**（A 改了显示名不能影响 B —— 字段习惯是个人偏好，不是组织配置）；
 *   ③ 清洗规则（空 key 丢掉、重复 key 去重、超长截断、超量拒绝）。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDb = path.join(os.tmpdir(), `r4b-fieldprefs-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let express, getDb, server, base, seq = 0
const uniq = () => `t_fp_${process.pid}_${++seq}`

beforeAll(async () => {
  express = (await import('express')).default
  getDb = (await import('../src/models/database.js')).getDb
  getDb()
  const authRouter = (await import('../src/routes/auth.js')).default
  const usersRouter = (await import('../src/routes/users.js')).default
  const fieldRouter = (await import('../src/routes/markerFields.js')).default

  const app = express()
  app.use(express.json())
  app.use('/api/auth', authRouter)
  app.use('/api/users', usersRouter)
  app.use('/api/marker-fields', fieldRouter)
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}`
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  try { fs.rmSync(tmpDb, { force: true }) } catch (e) { /* 忽略 */ }
})

const H = (t) => ({ Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' })
const GET = (p, t) => fetch(`${base}${p}`, { headers: H(t) })
const PUT = (p, t, body) => fetch(`${base}${p}`, { method: 'PUT', headers: H(t), body: JSON.stringify(body ?? {}) })
const POST = (p, t, body) => fetch(`${base}${p}`, { method: 'POST', headers: H(t), body: JSON.stringify(body ?? {}) })

let adminToken
/** 建一个普通账号并登录，用于隔离性测试 */
async function makeUser() {
  const name = uniq()
  const pwd = 'Pw123456'
  const r = await POST('/api/users', adminToken, { username: name, email: `${name}@t.local`, password: pwd, role: 'user' })
  expect(r.status).toBe(201)
  const lr = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: name, password: pwd })
  })
  const d = await lr.json()
  return d.token || (d.data || {}).token
}

async function readPrefs(token) {
  const r = await GET('/api/marker-fields/prefs', token)
  const d = await r.json()
  return d.fields
}

beforeAll(async () => {
  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' })
  })
  const d = await r.json()
  adminToken = d.token || (d.data || {}).token
  if (!adminToken) throw new Error('前置失败：默认 admin 未种入')
})

describe('A. 正常读写', () => {
  it('A1 没配过 ⇒ 返回空数组（前端用全默认，不写库）', async () => {
    expect(await readPrefs(adminToken)).toEqual([])
  })

  it('A2 保存后能原样读回（含改名、隐藏、排序）', async () => {
    const r = await PUT('/api/marker-fields/prefs', adminToken, {
      fields: [
        { key: 'store_code', label: '门店编码', visible: true, order: 0 },
        { key: 'store_status', label: '营业情况', visible: false, order: 1 }
      ]
    })
    expect(r.status).toBe(200)
    const got = await readPrefs(adminToken)
    expect(got).toHaveLength(2)
    expect(got[0]).toMatchObject({ key: 'store_code', label: '门店编码', visible: true, order: 0 })
    expect(got[1]).toMatchObject({ key: 'store_status', label: '营业情况', visible: false, order: 1 })
  })

  it('A3 label 留空 ⇒ 存 null（前端回落到默认显示名）', async () => {
    await PUT('/api/marker-fields/prefs', adminToken, { fields: [{ key: 'brand', label: '   ', visible: true, order: 0 }] })
    const got = await readPrefs(adminToken)
    expect(got[0].key).toBe('brand')
    expect(got[0].label).toBe('')
  })
})

describe('B. 全量覆盖语义（⛔ 不是增量 upsert）', () => {
  it('B1 第二次只传 1 条 ⇒ 剩下 1 条（不是累加成 3 条）', async () => {
    await PUT('/api/marker-fields/prefs', adminToken, {
      fields: [
        { key: 'a', label: 'A', visible: true, order: 0 },
        { key: 'b', label: 'B', visible: true, order: 1 }
      ]
    })
    expect(await readPrefs(adminToken)).toHaveLength(2)
    await PUT('/api/marker-fields/prefs', adminToken, { fields: [{ key: 'c', label: 'C', visible: true, order: 0 }] })
    const got = await readPrefs(adminToken)
    expect(got).toHaveLength(1)
    expect(got[0].key).toBe('c')
  })

  it('B2 传空数组 ⇒ 清空（回到全默认）', async () => {
    await PUT('/api/marker-fields/prefs', adminToken, { fields: [{ key: 'x', label: 'X', visible: true, order: 0 }] })
    const r = await PUT('/api/marker-fields/prefs', adminToken, { fields: [] })
    expect(r.status).toBe(200)
    expect(await readPrefs(adminToken)).toEqual([])
  })
})

describe('C. 清洗规则', () => {
  it('C1 没有 key 的项被丢掉', async () => {
    await PUT('/api/marker-fields/prefs', adminToken, {
      fields: [{ key: '', label: '空' }, { key: '   ' }, { key: 'name', label: '名称' }]
    })
    const got = await readPrefs(adminToken)
    expect(got.map((f) => f.key)).toEqual(['name'])
  })

  it('C2 重复 key 去重（保留首个）', async () => {
    await PUT('/api/marker-fields/prefs', adminToken, {
      fields: [
        { key: 'city', label: '第一个', visible: true, order: 0 },
        { key: 'city', label: '第二个', visible: false, order: 1 }
      ]
    })
    const got = await readPrefs(adminToken)
    expect(got).toHaveLength(1)
    expect(got[0].label).toBe('第一个')
  })

  it('C3 显示名超长被截断到 20 字（不报错，避免用户白填一遍）', async () => {
    const long = '超'.repeat(40)
    await PUT('/api/marker-fields/prefs', adminToken, { fields: [{ key: 'district', label: long }] })
    const got = await readPrefs(adminToken)
    expect(got[0].label.length).toBe(20)
  })

  it('C4 visible 省略 ⇒ 视为显示；显式 false / 0 / "0" ⇒ 隐藏', async () => {
    await PUT('/api/marker-fields/prefs', adminToken, {
      fields: [
        { key: 'f1' },
        { key: 'f2', visible: false },
        { key: 'f3', visible: 0 },
        { key: 'f4', visible: '0' }
      ]
    })
    const m = Object.fromEntries((await readPrefs(adminToken)).map((f) => [f.key, f.visible]))
    expect(m.f1).toBe(true)
    expect(m.f2).toBe(false)
    expect(m.f3).toBe(false)
    expect(m.f4).toBe(false)
  })

  it('C5 超过 200 项 ⇒ 400（防刷库；v1.13.536 起 13 系统 + 自定义字段，上限 60→200）', async () => {
    const fields = Array.from({ length: 201 }, (_, i) => ({ key: `k${i}` }))
    const r = await PUT('/api/marker-fields/prefs', adminToken, { fields })
    expect(r.status).toBe(400)
    expect((await r.json()).message).toContain('最多')
  })

  it('C6 fields 不是数组 ⇒ 400', async () => {
    const r = await PUT('/api/marker-fields/prefs', adminToken, { fields: { a: 1 } })
    expect(r.status).toBe(400)
  })
})

describe('D. 按账号隔离（字段习惯是个人偏好，不是组织配置）', () => {
  it('D1 A 改的显示名不影响 B；两人各读各的', async () => {
    // 先显式清空 admin（C 组留了脏数据；⛔ 不依赖用例执行顺序）
    await PUT('/api/marker-fields/prefs', adminToken, { fields: [] })

    const tokenA = await makeUser()
    const tokenB = await makeUser()
    await PUT('/api/marker-fields/prefs', tokenA, { fields: [{ key: 'store_area', label: 'A的面积叫法' }] })
    await PUT('/api/marker-fields/prefs', tokenB, { fields: [{ key: 'store_area', label: 'B的面积叫法' }] })

    expect((await readPrefs(tokenA))[0].label).toBe('A的面积叫法')
    expect((await readPrefs(tokenB))[0].label).toBe('B的面积叫法')
    // admin 完全不受影响（前面 B2 已清空）
    expect(await readPrefs(adminToken)).toEqual([])
  })
})

describe('E. 鉴权', () => {
  it('E1 不带 token ⇒ 401', async () => {
    const r = await fetch(`${base}/api/marker-fields/prefs`)
    expect(r.status).toBe(401)
  })

  it('E2 不带 token 写入 ⇒ 401', async () => {
    const r = await fetch(`${base}/api/marker-fields/prefs`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: [] })
    })
    expect(r.status).toBe(401)
  })
})
