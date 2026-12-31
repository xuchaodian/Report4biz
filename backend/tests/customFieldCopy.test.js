/**
 * 自定义字段「定义复制」测试 —— v1.13.537
 *
 * 锁的契约：
 *   ① 谁能复制给谁：admin → 任意其他账号；集团总部 → 该集团成员；普通独立账号 → 没有目标（403）；
 *   ② 只复制定义（label / type / options / required / note）：
 *        ⛔ 不复制值（目标 markers.custom_fields 不变）、⛔ 不复制显示偏好（prefs 不新增）；
 *        目标端各自生成新 `cf_` 编号（与源 key 不同）；
 *   ③ 目标已有同名字段 / 显示名冲突 / 字段数达 60 ⇒ 只跳过该项并在 skipped 里说明；
 *   ④ 所有写路径在一个事务里，部分超限不会把已复制的一半回滚丢；
 *   ⑤ 校验：空目标、复制给自己、空源字段、不存在/已删的 keys 都 400。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDb = path.join(os.tmpdir(), `r4b-fieldcopy-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let express, getDb, server, base, seq = 0
const uniq = () => `t_fc_${process.pid}_${++seq}`
let adminToken
let adminId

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

  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' })
  })
  const d = await r.json()
  adminToken = d.token || (d.data || {}).token
  adminId = (await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${adminToken}` } }).then((x) => x.json()))?.user?.id
  if (!adminToken) throw new Error('前置失败：默认 admin 未种入')
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  try { fs.rmSync(tmpDb, { force: true }) } catch (e) { /* 忽略 */ }
})

const auth = (t) => ({ Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' })
const GET = (p, t) => fetch(`${base}${p}`, { headers: auth(t) })
const POST = (p, t, body) => fetch(`${base}${p}`, { method: 'POST', headers: auth(t), body: JSON.stringify(body ?? {}) })

async function makeUser(tag = 'u') {
  const name = `${uniq()}_${tag}`
  const pwd = 'Pw123456'
  const r = await POST('/api/users', adminToken, { username: name, email: `${name}@t.local`, password: pwd, role: 'user' })
  expect(r.status).toBe(201)
  const lr = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: name, password: pwd })
  })
  const d = await lr.json()
  const token = d.token || (d.data || {}).token
  const uid = (await GET('/api/auth/me', token).then((x) => x.json()))?.user?.id
  return { token, name, uid }
}

/** 建一个集团：owner 是 owner.uid，成员为 members（直接写库，组织接口是 admin 专用的，与本测试无关） */
function makeOrg(owner, members) {
  const db = getDb()
  const r = db.prepare(`INSERT INTO organizations (name, owner_user_id) VALUES (?, ?)`).run(`测试集团_${owner.uid}`, owner.uid)
  const orgId = Number(r.lastInsertRowid)
  for (const m of members) {
    db.prepare(`INSERT INTO org_members (org_id, user_id, member_role) VALUES (?, ?, 'member')`).run(orgId, m.uid)
  }
  return orgId
}

async function readDefs(token) {
  const r = await GET('/api/marker-fields/defs', token)
  expect(r.status).toBe(200)
  return (await r.json()).fields
}

async function createDef(token, body) {
  const r = await POST('/api/marker-fields/defs', token, body)
  expect(r.status).toBe(201)
  return (await r.json()).field
}

async function copy(token, body) {
  return POST('/api/marker-fields/defs/copy', token, body)
}

describe('A. 可复制目标与权限', () => {
  it('A1 独立普通账号：可复制目标为空，复制到别人 403', async () => {
    const a = await makeUser('a1a')
    const b = await makeUser('a1b')
    const info = await GET('/api/marker-fields/copy-targets', a.token).then((x) => x.json())
    expect(info).toEqual({ scope: 'none', targets: [] })
    await createDef(a.token, { label: '停车位' })
    const r = await copy(a.token, { targetUserIds: [b.uid] })
    expect(r.status).toBe(403)
    expect(await readDefs(b.token)).toEqual([])
  })

  it('A2 集团总部：只可复制给本集团成员，不能复制给集团外账号', async () => {
    const owner = await makeUser('a2own')
    const m1 = await makeUser('a2m1')
    const outsider = await makeUser('a2out')
    makeOrg(owner, [m1])
    const info = await GET('/api/marker-fields/copy-targets', owner.token).then((x) => x.json())
    expect(info.scope).toBe('org')
    const ids = info.targets.map((t) => t.id)
    expect(ids).toContain(m1.uid)
    expect(ids).not.toContain(owner.uid)
    expect(ids).not.toContain(outsider.uid)

    await createDef(owner.token, { label: '停车位' })
    const bad = await copy(owner.token, { targetUserIds: [outsider.uid] })
    expect(bad.status).toBe(403)
    expect(await readDefs(outsider.token)).toEqual([])

    const ok = await copy(owner.token, { targetUserIds: [m1.uid] })
    expect(ok.status).toBe(200)
    expect((await readDefs(m1.token)).map((d) => d.label)).toEqual(['停车位'])
  })

  it('A3 管理员：可复制给任意其他账号（scope=admin，不含自己）', async () => {
    const t = await makeUser('a3')
    const info = await GET('/api/marker-fields/copy-targets', adminToken).then((x) => x.json())
    expect(info.scope).toBe('admin')
    const ids = info.targets.map((x) => x.id)
    expect(ids).toContain(t.uid)
    expect(ids).not.toContain(adminId)

    // admin 先建一个字段（若已存在同名则跳过）
    await POST('/api/marker-fields/defs', adminToken, { label: `管理员复制源${process.pid}` })
    const r = await copy(adminToken, { targetUserIds: [t.uid] })
    expect(r.status).toBe(200)
    const d = await r.json()
    expect(d.results[0].userId).toBe(t.uid)
    expect((await readDefs(t.token)).some((x) => x.label === `管理员复制源${process.pid}`)).toBe(true)
  })

  it('A4 复制给自己 / 空目标 → 400', async () => {
    const a = await makeUser('a4')
    await createDef(a.token, { label: '停车位' })
    expect((await copy(a.token, { targetUserIds: [a.uid] })).status).toBe(400)
    expect((await copy(a.token, { targetUserIds: [] })).status).toBe(400)
    expect((await copy(a.token, {})).status).toBe(400)
  })
})

describe('B. 复制语义：只搬定义、不搬值与偏好', () => {
  it('B1 定义字段逐项一致，目标端生成新 key（不复用源 key）', async () => {
    const owner = await makeUser('b1own')
    const m = await makeUser('b1m')
    makeOrg(owner, [m])

    const d1 = await createDef(owner.token, { label: '停车位', type: 'number', required: true, note: '车位数（个）' })
    const d2 = await createDef(owner.token, { label: '充电桩', type: 'select', options: ['有', '无', '待建'] })
    const d3 = await createDef(owner.token, { label: '商场名' })

    const r = await copy(owner.token, { targetUserIds: [m.uid] })
    expect(r.status).toBe(200)
    const body = await r.json()
    expect(body.addedCount).toBe(3)
    expect(body.skippedCount).toBe(0)

    const defs = await readDefs(m.token)
    expect(defs).toHaveLength(3)
    const byLabel = Object.fromEntries(defs.map((d) => [d.label, d]))
    expect(byLabel['停车位']).toMatchObject({ type: 'number', required: true, note: '车位数（个）' })
    expect(byLabel['充电桩']).toMatchObject({ type: 'select', options: ['有', '无', '待建'], required: false })
    expect(byLabel['商场名']).toMatchObject({ type: 'text', options: [] })

    const srcKeys = new Set([d1.key, d2.key, d3.key])
    for (const d of defs) {
      expect(d.key).toMatch(/^cf_[0-9a-f]{8}$/)
      expect(srcKeys.has(d.key)).toBe(false)
    }
  })

  it('B2 keys 指定子集：只复制选中的字段，其它不动', async () => {
    const owner = await makeUser('b2own')
    const m = await makeUser('b2m')
    makeOrg(owner, [m])
    const a = await createDef(owner.token, { label: '停车位' })
    await createDef(owner.token, { label: '商场名' })
    const r = await copy(owner.token, { keys: [a.key], targetUserIds: [m.uid] })
    expect(r.status).toBe(200)
    expect((await readDefs(m.token)).map((d) => d.label)).toEqual(['停车位'])
  })

  it('B3 不复制值、不复制显示偏好（prefs）；源账号值原样保留', async () => {
    const owner = await makeUser('b3own')
    const m = await makeUser('b3m')
    makeOrg(owner, [m])
    const a = await createDef(owner.token, { label: '停车位', type: 'number' })
    const db = getDb()
    // 源账号放一家门店 + 自定义值；再把源显示名改成别的（prefs）
    db.prepare(`INSERT INTO markers (name, latitude, longitude, user_id, custom_fields) VALUES ('源店', 31.2, 121.4, ?, ?)`)
      .run(owner.uid, JSON.stringify({ [a.key]: 12 }))
    await fetch(`${base}/api/marker-fields/prefs`, {
      method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ fields: [{ key: a.key, label: '车位数', visible: true, order: 13 }] })
    })

    const r = await copy(owner.token, { targetUserIds: [m.uid] })
    expect(r.status).toBe(200)
    const targetDefs = await readDefs(m.token)
    expect(targetDefs).toHaveLength(1)
    expect(targetDefs[0].label).toBe('停车位')   // 复制的是定义名，不是源账号的显示名

    const targetPrefs = await GET('/api/marker-fields/prefs', m.token).then((x) => x.json())
    expect(targetPrefs.fields).toEqual([])
    // 目标账号自己没有门店行（值不会被搬过去）
    const cnt = db.prepare(`SELECT COUNT(*) AS n FROM markers WHERE user_id = ? AND custom_fields IS NOT NULL AND custom_fields <> ''`).get(m.uid)?.n
    expect(cnt).toBe(0)
    // 源账号的值不受影响
    const srcRow = db.prepare(`SELECT custom_fields FROM markers WHERE user_id = ? AND name = '源店'`).get(owner.uid)
    expect(JSON.parse(srcRow.custom_fields)[a.key]).toBe(12)
  })

  it('B4 目标已有同名字段：跳过并说明原因，其它字段照常复制', async () => {
    const owner = await makeUser('b4own')
    const m = await makeUser('b4m')
    makeOrg(owner, [m])
    await createDef(owner.token, { label: '停车位' })
    await createDef(owner.token, { label: '商场名' })
    await createDef(m.token, { label: '停车位', type: 'text' })   // 同名（不同类型也算同名）

    const r = await copy(owner.token, { targetUserIds: [m.uid] })
    expect(r.status).toBe(200)
    const body = await r.json()
    expect(body.addedCount).toBe(1)
    expect(body.skippedCount).toBe(1)
    const res = body.results[0]
    expect(res.added.map((x) => x.label)).toEqual(['商场名'])
    expect(res.skipped[0].label).toBe('停车位')
    expect(res.skipped[0].reason).toContain('同名字段')
    // 目标原有的同名字段类型没被改
    const defs = await readDefs(m.token)
    expect(defs.find((d) => d.label === '停车位').type).toBe('text')
  })

  it('B5 目标撞到 prefs 里已用的显示名：跳过并说明「已被」', async () => {
    const owner = await makeUser('b5own')
    const m = await makeUser('b5m')
    makeOrg(owner, [m])
    const m1 = await createDef(m.token, { label: '原有字段' })
    await fetch(`${base}/api/marker-fields/prefs`, {
      method: 'PUT', headers: auth(m.token), body: JSON.stringify({ fields: [{ key: m1.key, label: '停车位', visible: true, order: 13 }] })
    })
    await createDef(owner.token, { label: '停车位' })
    const r = await copy(owner.token, { targetUserIds: [m.uid] })
    const body = await r.json()
    expect(body.addedCount).toBe(0)
    expect(body.skippedCount).toBe(1)
    expect(body.results[0].skipped[0].reason).toContain('已被')
  })

  it('B6 目标已达 60 个上限：跳过并说明「上限」，不报错、不复制', async () => {
    const owner = await makeUser('b6own')
    const m = await makeUser('b6m')
    makeOrg(owner, [m])
    await createDef(owner.token, { label: '第61个' })
    const db = getDb()
    const ins = db.prepare(`INSERT INTO marker_field_defs (user_id, field_key, label, field_type, required, created_at, updated_at) VALUES (?, ?, ?, 'text', 0, datetime('now'), datetime('now'))`)
    for (let i = 0; i < 60; i++) ins.run(m.uid, `cf_f${String(i).padStart(7, '0')}`, `占位${i}`)
    const r = await copy(owner.token, { targetUserIds: [m.uid] })
    expect(r.status).toBe(200)
    const body = await r.json()
    expect(body.addedCount).toBe(0)
    expect(body.results[0].skipped[0].reason).toContain('上限')
    expect((await readDefs(m.token)).length).toBe(60)
  })

  it('B7 源账号没有自定义字段 → 400；keys 含不存在/已删字段 → 400', async () => {
    const owner = await makeUser('b7own')
    const m = await makeUser('b7m')
    makeOrg(owner, [m])
    expect((await copy(owner.token, { targetUserIds: [m.uid] })).status).toBe(400)

    const a = await createDef(owner.token, { label: '临时' })
    await fetch(`${base}/api/marker-fields/defs/${a.key}`, { method: 'DELETE', headers: auth(owner.token) })
    expect((await copy(owner.token, { keys: [a.key], targetUserIds: [m.uid] })).status).toBe(400)
    expect((await copy(owner.token, { keys: ['cf_00000000'], targetUserIds: [m.uid] })).status).toBe(400)
  })
})
