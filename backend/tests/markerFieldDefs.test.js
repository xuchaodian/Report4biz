/**
 * 「我的门店」自定义字段定义测试 —— v1.13.536（设计稿 v2 的 P0 前半：字段定义 + 显示开关）
 *
 * 锁的是最容易出事的契约：
 *   ① 定义按账号隔离（A 的字段 B 看不到、改不了、删不了）；
 *   ② 字段名硬校验（空 / 超长 / 撞系统字段保留名 / 同账号重名 / 撞别人的显示名）；
 *   ③ 软删（deleted_at）可恢复；`?purge=1` 只删定义、不碰 markers 行；
 *   ④ 字段定义的任何写操作都不改 markers 既有列、不刷 markers.updated_at；
 *   ⑤ `custom_fields` 已列入集团同步黑名单（值与定义都不跨账号）；
 *   ⑥ prefs（显示设置）要能存自定义字段的显示名/隐藏/顺序，且显示名撞名被拦。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDb = path.join(os.tmpdir(), `r4b-fielddefs-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let express, getDb, server, base, seq = 0
const uniq = () => `t_fd_${process.pid}_${++seq}`
let adminToken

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
  if (!adminToken) throw new Error('前置失败：默认 admin 未种入')
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  try { fs.rmSync(tmpDb, { force: true }) } catch (e) { /* 忽略 */ }
})

const H = (t) => ({ Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' })
const GET = (p, t) => fetch(`${base}${p}`, { headers: H(t) })
const POST = (p, t, body) => fetch(`${base}${p}`, { method: 'POST', headers: H(t), body: JSON.stringify(body ?? {}) })
const PUT = (p, t, body) => fetch(`${base}${p}`, { method: 'PUT', headers: H(t), body: JSON.stringify(body ?? {}) })
const DEL = (p, t) => fetch(`${base}${p}`, { method: 'DELETE', headers: H(t) })

/** 建一个独立普通账号并登录（每个用例一个干净账号，互不干扰） */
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

async function readDefs(token, includeDeleted = false) {
  const r = await GET(`/api/marker-fields/defs${includeDeleted ? '?includeDeleted=1' : ''}`, token)
  expect(r.status).toBe(200)
  return (await r.json()).fields
}

async function createDef(token, body) {
  return POST('/api/marker-fields/defs', token, body)
}

describe('A. 鉴权与空态', () => {
  it('A1 不带 token 读写均 401', async () => {
    expect((await fetch(`${base}/api/marker-fields/defs`)).status).toBe(401)
    expect((await fetch(`${base}/api/marker-fields/defs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: 'X' })
    })).status).toBe(401)
  })

  it('A2 新账号没有任何自定义字段', async () => {
    const { token } = await makeUser('empty')
    expect(await readDefs(token)).toEqual([])
  })
})

describe('B. 新增自定义字段', () => {
  it('B1 文本字段：201、生成 cf_ 前缀 key、默认值正确、GET 能读回', async () => {
    const { token } = await makeUser('b1')
    const r = await createDef(token, { label: '商场名' })
    expect(r.status).toBe(201)
    const { field } = await r.json()
    expect(field.key).toMatch(/^cf_[0-9a-f]{8}$/)
    expect(field).toMatchObject({ label: '商场名', type: 'text', options: [], required: false, note: '', deleted: false })
    const list = await readDefs(token)
    expect(list).toHaveLength(1)
    expect(list[0].key).toBe(field.key)
  })

  it('B2 数字/日期/下拉类型；下拉选项去空去重；数字不带选项', async () => {
    const { token } = await makeUser('b2')
    const r1 = await createDef(token, { label: '月均营业额', type: 'number', note: '元/月' })
    expect(r1.status).toBe(201)
    expect((await r1.json()).field).toMatchObject({ type: 'number', options: [], note: '元/月' })

    const r2 = await createDef(token, { label: '入驻日期', type: 'date' })
    expect((await r2.json()).field.type).toBe('date')

    const r3 = await createDef(token, {
      label: '租赁状态', type: 'select', required: true, options: ['在租', ' 在租 ', '', '空置']
    })
    expect(r3.status).toBe(201)
    expect((await r3.json()).field).toMatchObject({ type: 'select', options: ['在租', '空置'], required: true })
  })

  it('B3 字段名校验：空 / 超 20 字 / 非支持类型 / 下拉选项不足或超长', async () => {
    const { token } = await makeUser('b3')
    expect((await createDef(token, { label: '   ' })).status).toBe(400)
    expect((await createDef(token, { label: '字'.repeat(21) })).status).toBe(400)
    expect((await createDef(token, { label: '类型错', type: 'boolean' })).status).toBe(400)
    const noOpt = await createDef(token, { label: '缺选项', type: 'select' })
    expect(noOpt.status).toBe(400)
    expect((await noOpt.json()).message).toContain('至少')
    expect((await createDef(token, { label: '选项太少', type: 'select', options: ['唯一'] })).status).toBe(400)
    expect((await createDef(token, { label: '选项超长', type: 'select', options: ['选项'.repeat(11), '另一个'] })).status).toBe(400)
  })

  it('B4 同账号重名（忽略首尾空格与大小写）⇒ 400', async () => {
    const { token } = await makeUser('b4')
    expect((await createDef(token, { label: '商场名' })).status).toBe(201)
    expect((await createDef(token, { label: '  商场名  ' })).status).toBe(400)
    expect((await createDef(token, { label: 'Facility' })).status).toBe(201)
    expect((await createDef(token, { label: ' facility ' })).status).toBe(400)
  })

  it('B5 撞系统字段（导入清单 ∪ 列表清单 的 label 与 key）⇒ 400', async () => {
    const { token } = await makeUser('b5')
    for (const bad of ['门店名称', '城市', '编号', '门店面积（㎡）', '面积', 'store_area', 'population', '纬度']) {
      const r = await createDef(token, { label: bad })
      expect(r.status, `「${bad}」应被拦下`).toBe(400)
    }
  })

  it('B6 每账号上限 60 个未删除字段：第 61 个 400；删一个后可以再建', async () => {
    const { token, uid: myId } = await makeUser('b6')
    const db = getDb()
    // 直接种 60 条定义，省 60 次落盘
    db.beginTx()
    const ins = db.prepare(
      `INSERT INTO marker_field_defs (user_id, field_key, label, field_type, created_at, updated_at)
       VALUES (?, ?, ?, 'text', datetime('now'), datetime('now'))`
    )
    for (let i = 0; i < 60; i++) ins.run(myId, `cf_${String(i).padStart(8, '0')}`, `批量字段${i}`)
    db.commitTx()

    const over = await createDef(token, { label: '第61个' })
    expect(over.status).toBe(400)
    expect((await over.json()).message).toContain('最多')

    // 删一个（软删也算释放名额）后可再建
    expect((await DEL('/api/marker-fields/defs/cf_00000000', token)).status).toBe(200)
    expect((await createDef(token, { label: '第61个' })).status).toBe(201)
  })
})

describe('C. 修改与隔离', () => {
  it('C1 PUT 改字段名/类型/必填/说明，key 不变', async () => {
    const { token } = await makeUser('c1')
    const { field } = await (await createDef(token, { label: '旧名字' })).json()
    const r = await PUT(`/api/marker-fields/defs/${field.key}`, token, {
      label: '新名字', type: 'select', options: ['A', 'B'], required: true, note: '改过'
    })
    expect(r.status).toBe(200)
    const next = (await r.json()).field
    expect(next).toMatchObject({ key: field.key, label: '新名字', type: 'select', options: ['A', 'B'], required: true, note: '改过' })
    // 传了 key 也不改
    const r2 = await PUT(`/api/marker-fields/defs/${field.key}`, token, { key: 'cf_deadbeef', label: '再改' })
    expect((await r2.json()).field.key).toBe(field.key)
  })

  it('C2 改成其他字段的名字 ⇒ 400；改成系统字段名 ⇒ 400；不存在的 key ⇒ 404', async () => {
    const { token } = await makeUser('c2')
    const a = (await (await createDef(token, { label: '字段甲' })).json()).field
    const b = (await (await createDef(token, { label: '字段乙' })).json()).field
    expect((await PUT(`/api/marker-fields/defs/${b.key}`, token, { label: '字段甲' })).status).toBe(400)
    expect((await PUT(`/api/marker-fields/defs/${b.key}`, token, { label: '门店名称' })).status).toBe(400)
    expect((await PUT('/api/marker-fields/defs/cf_ffffffff', token, { label: '不存在' })).status).toBe(404)
  })

  it('C3 自定义字段名 不得与别人的显示名（prefs.label）重名', async () => {
    const { token } = await makeUser('c3')
    await PUT('/api/marker-fields/prefs', token, { fields: [{ key: 'store_code', label: '年度营收' }] })
    const r = await createDef(token, { label: '年度营收' })
    expect(r.status).toBe(400)
    expect((await r.json()).message).toContain('已被其他字段使用')
  })

  it('C4 按账号隔离：B 看不到 A 的定义、改不了删不了恢复不了', async () => {
    const a = await makeUser('c4a')
    const b = await makeUser('c4b')
    const { field } = await (await createDef(a.token, { label: 'A专属' })).json()
    expect(await readDefs(b.token, true)).toEqual([])
    expect((await PUT(`/api/marker-fields/defs/${field.key}`, b.token, { label: '越权改' })).status).toBe(404)
    expect((await DEL(`/api/marker-fields/defs/${field.key}`, b.token)).status).toBe(404)
    expect((await POST(`/api/marker-fields/defs/${field.key}/restore`, b.token)).status).toBe(404)
    // B 可以自己建同名（隔离，不算重名）
    expect((await createDef(b.token, { label: 'A专属' })).status).toBe(201)
    // A 的定义仍安好
    expect((await readDefs(a.token))[0].label).toBe('A专属')
  })
})

describe('D. 删除（软删）与恢复、purge', () => {
  it('D1 软删：默认列表不返回、includeDeleted 返回且 deleted=true；字段名释放；markers 行不动', async () => {
    const { token } = await makeUser('d1')
    const uid = (await GET('/api/auth/me', token).then((x) => x.json()))?.user?.id
    const { field } = await (await createDef(token, { label: '软删字段' })).json()

    const db = getDb()
    db.beginTx()
    const mi = db.prepare(
      `INSERT INTO markers (name, latitude, longitude, user_id, custom_fields, created_at, updated_at)
       VALUES ('测试店', 31.2, 121.4, ?, ?, '2026-01-01 00:00:00', '2026-01-01 00:00:00')`
    ).run(uid, JSON.stringify({ [field.key]: '保留值' }))
    db.commitTx()
    const markerId = mi.lastInsertRowid ?? mi.lastInsertRowId
    const before = db.prepare('SELECT * FROM markers WHERE id = ?').get(markerId)

    expect((await DEL(`/api/marker-fields/defs/${field.key}`, token)).status).toBe(200)
    expect(await readDefs(token)).toEqual([])
    const all = await readDefs(token, true)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ key: field.key, deleted: true })

    // 名字释放 ⇒ 可再建同名
    expect((await createDef(token, { label: '软删字段' })).status).toBe(201)

    // markers 行完全没被动（值保留、updated_at 不变）
    const after = db.prepare('SELECT * FROM markers WHERE id = ?').get(markerId)
    expect(after).toEqual(before)
  })

  it('D2 恢复（restore）：回到未删除；名字被占用时 400', async () => {
    const { token } = await makeUser('d2')
    const { field } = await (await createDef(token, { label: '可恢复字段' })).json()
    await DEL(`/api/marker-fields/defs/${field.key}`, token)
    // 同名被别人占了（prefs 显示名）
    await PUT('/api/marker-fields/prefs', token, { fields: [{ key: 'city', label: '可恢复字段' }] })
    expect((await POST(`/api/marker-fields/defs/${field.key}/restore`, token)).status).toBe(400)
    // 放开占用后恢复成功
    await PUT('/api/marker-fields/prefs', token, { fields: [] })
    const r = await POST(`/api/marker-fields/defs/${field.key}/restore`, token)
    expect(r.status).toBe(200)
    expect((await r.json()).field.deleted).toBe(false)
    expect((await readDefs(token)).some((d) => d.key === field.key)).toBe(true)
  })

  it('D3 purge=1：定义彻底删除（含回收站）、该字段显示偏好一起清掉；markers 值仍保留', async () => {
    const { token } = await makeUser('d3')
    const uid = (await GET('/api/auth/me', token).then((x) => x.json()))?.user?.id
    const { field } = await (await createDef(token, { label: '彻底删字段' })).json()
    await PUT('/api/marker-fields/prefs', token, { fields: [{ key: field.key, label: '', visible: false, order: 0 }] })

    const db = getDb()
    db.beginTx()
    const mi = db.prepare(
      `INSERT INTO markers (name, latitude, longitude, user_id, custom_fields) VALUES ('测试店2', 31.2, 121.4, ?, ?)`
    ).run(uid, JSON.stringify({ [field.key]: '保留值' }))
    const markerId = mi.lastInsertRowid ?? mi.lastInsertRowId
    db.commitTx()

    const r = await DEL(`/api/marker-fields/defs/${field.key}?purge=1`, token)
    expect(r.status).toBe(200)
    expect((await r.json()).purged).toBe(true)
    expect(await readDefs(token, true)).toEqual([])
    expect((await GET('/api/marker-fields/prefs', token).then((x) => x.json())).fields).toEqual([])
    const marker = db.prepare('SELECT custom_fields FROM markers WHERE id = ?').get(markerId)
    expect(JSON.parse(marker.custom_fields)[field.key]).toBe('保留值')
  })
})

describe('E. 显示设置（prefs）与自定义字段', () => {
  it('E1 prefs 可以保存自定义字段的显示名/隐藏/顺序，GET 原样读回', async () => {
    const { token } = await makeUser('e1')
    const { field } = await (await createDef(token, { label: '商场名' })).json()
    const r = await PUT('/api/marker-fields/prefs', token, {
      fields: [{ key: field.key, label: '所在商场', visible: false, order: 13 }]
    })
    expect(r.status).toBe(200)
    const got = (await GET('/api/marker-fields/prefs', token).then((x) => x.json())).fields
    expect(got).toEqual([{ key: field.key, label: '所在商场', visible: false, order: 13 }])
  })

  it('E2 prefs 显示名撞名：改成系统字段名 ⇒ 400；两字段同名 ⇒ 400', async () => {
    const { token } = await makeUser('e2')
    const a = (await (await createDef(token, { label: '字段A' })).json()).field
    const b = (await (await createDef(token, { label: '字段B' })).json()).field
    expect((await PUT('/api/marker-fields/prefs', token, {
      fields: [{ key: a.key, label: '城市', visible: true, order: 13 }]
    })).status).toBe(400)
    expect((await PUT('/api/marker-fields/prefs', token, {
      fields: [
        { key: a.key, label: '同叫一个名', visible: true, order: 13 },
        { key: b.key, label: '同叫一个名', visible: true, order: 14 }
      ]
    })).status).toBe(400)
    // 合法的不撞名设置可保存
    expect((await PUT('/api/marker-fields/prefs', token, {
      fields: [
        { key: a.key, label: '甲给的名字', visible: true, order: 13 },
        { key: b.key, label: '乙给的名字', visible: false, order: 14 }
      ]
    })).status).toBe(200)
  })

  it('E3 prefs 上限 200 项：200 可保存、201 ⇒ 400（原 60 装不下 13 系统 + 自定义）', async () => {
    const { token } = await makeUser('e3')
    const okFields = Array.from({ length: 200 }, (_, i) => ({ key: `tmp_${i}`, label: '', visible: true, order: i }))
    expect((await PUT('/api/marker-fields/prefs', token, { fields: okFields })).status).toBe(200)
    const overFields = Array.from({ length: 201 }, (_, i) => ({ key: `tmp_${i}`, visible: true, order: i }))
    const r = await PUT('/api/marker-fields/prefs', token, { fields: overFields })
    expect(r.status).toBe(400)
    expect((await r.json()).message).toContain('最多')
  })
})

describe('F. 数据库与同步护栏', () => {
  it('F1 markers 新增 custom_fields 列（第 44 列），且列在集团同步黑名单里', async () => {
    const db = getDb()
    const cols = db.prepare('PRAGMA table_info(markers)').all().map((c) => c.name)
    expect(cols).toContain('custom_fields')
    const core = await import('../src/utils/syncCore.js')
    const fields = core.syncableFields(db, 'markers')
    expect(fields).not.toContain('custom_fields')
    expect(fields).toContain('name')
  })

  it('F2 字段定义表结构齐备（软删列 deleted_at + 按账号主键）', async () => {
    const db = getDb()
    const cols = db.prepare('PRAGMA table_info(marker_field_defs)').all().map((c) => c.name)
    for (const c of ['user_id', 'field_key', 'label', 'field_type', 'options', 'required', 'note', 'deleted_at', 'created_at', 'updated_at']) {
      expect(cols).toContain(c)
    }
  })
})
