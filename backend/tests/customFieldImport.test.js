/**
 * 自定义字段「值」导入测试 —— v1.13.537
 *
 * 覆盖（对应设计稿 v2 §6 / §11）：
 *   A 列匹配：field_key > 生效显示名 > 定义名；系统保留名走系统列；未知列进 unrecognized（⛔ 不建字段）
 *   B 值清洗：text/number/date/select；空单元格跳过（不清空已有）；必填缺失只提醒；8KB 超限丢该行自定义值
 *   C `/api/markers/import-custom-values`：编号优先/店名兜底、多行用店名消歧/歧义跳过、
 *      只写 custom_fields ⛔ 不刷 updated_at、只读镜像跳过、合并行不参与、跨账号隔离
 *   D `/api/markers/import`（新建门店）：自定义列（cf_* / 显示名）写入、非法值不整行失败、未识别列
 *   E 模板：`buildStoreTemplateCsv(extraFields)` 追加 cf_* 列、无参不变；GET /import-template 用显示名
 *   F 守卫：导入处理器不出现 row.cf_；写 custom_fields 的 SQL 不含 updated_at；算法文件不引用 custom_fields
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

import {
  buildColumnMapping,
  cleanCustomValue,
  collectCustomValues,
  mergeCustomFields,
  parseCustomFields
} from '../src/utils/customFieldValues.js'
import { buildStoreTemplateCsv } from '../../frontend/src/utils/importSpecs.js'

const tmpDb = path.join(os.tmpdir(), `r4b-cfimport-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let express, getDb, server, base, seq = 0
const uniq = () => `t_ci_${process.pid}_${++seq}`
let adminToken

beforeAll(async () => {
  express = (await import('express')).default
  getDb = (await import('../src/models/database.js')).getDb
  getDb()
  const authRouter = (await import('../src/routes/auth.js')).default
  const usersRouter = (await import('../src/routes/users.js')).default
  const fieldRouter = (await import('../src/routes/markerFields.js')).default
  const markerRouter = (await import('../src/routes/markers.js')).default

  const app = express()
  app.use(express.json())
  app.use('/api/auth', authRouter)
  app.use('/api/users', usersRouter)
  app.use('/api/marker-fields', fieldRouter)
  app.use('/api/markers', markerRouter)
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

async function createDef(token, body) {
  const r = await POST('/api/marker-fields/defs', token, body)
  expect(r.status).toBe(201)
  return (await r.json()).field
}

function addStore(uid, { code = '', name, lat = 31.2, lng = 121.4, custom = null, readonly = 0, mergedInto = null, updatedAt = '2026-01-01 00:00:00' } = {}) {
  const db = getDb()
  const r = db.prepare(
    `INSERT INTO markers (store_code, name, latitude, longitude, user_id, custom_fields, sync_readonly, merged_into, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, '2026-01-01 00:00:00', ?)`
  ).run(code, name, lat, lng, uid, custom, readonly, mergedInto, updatedAt)
  return Number(r.lastInsertRowid)
}

function readStore(id) {
  return getDb().prepare('SELECT id, store_code, name, custom_fields, updated_at FROM markers WHERE id = ?').get(id)
}

function upload(pathname, token, csv, filename = 't.csv') {
  const fd = new FormData()
  fd.append('file', new Blob([csv], { type: 'text/csv' }), filename)
  return fetch(`${base}${pathname}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd })
}

function parseRes(res) {
  return res.json()
}

/** 帆一建账号 + 4 个常用字段；返回 { token, uid, defs: { parking, mall, date, charger } } */
async function setupAccount(tag) {
  const u = await makeUser(tag)
  const parking = await createDef(u.token, { label: '停车位', type: 'number' })
  const mall = await createDef(u.token, { label: '商场名', type: 'text' })
  const date = await createDef(u.token, { label: '充值日期', type: 'date' })
  const charger = await createDef(u.token, { label: '充电桩', type: 'select', options: ['有', '无', '待建'] })
  return { ...u, defs: { parking, mall, date, charger } }
}

// ===========================================================================
// A. 列匹配
// ===========================================================================
describe('A. 列匹配（纯函数）', () => {
  const defs = [
    { key: 'cf_aaaaaaaa', label: '停车位', type: 'number', options: [], required: false },
    { key: 'cf_bbbbbbbb', label: '商场名', type: 'text', options: [], required: false }
  ]

  it('A1 优先级：field_key > 生效显示名 > 定义名；系统保留名与未知列分流', () => {
    const m = buildColumnMapping(
      ['cf_aaaaaaaa', '车位数', '停车位', '商场名', '门店名称', '备注2'],
      defs,
      { cf_aaaaaaaa: '车位数' }
    )
    // 第一列 field_key 命中「停车位」；后面两列（显示名/定义名）是同一字段 → 进 duplicates
    expect(m.columns).toHaveLength(2)
    expect(m.columns[0]).toMatchObject({ header: 'cf_aaaaaaaa', key: 'cf_aaaaaaaa' })
    expect(m.columns[1]).toMatchObject({ header: '商场名', key: 'cf_bbbbbbbb' })
    expect(m.duplicates.map((d) => d.header)).toEqual(['车位数', '停车位'])
    expect(m.systemHeaders).toEqual(['门店名称'])
    expect(m.unrecognized).toEqual(['备注2'])
  })

  it('A2 改显示名后：新显示名与旧定义名都能命中同一字段；两者同时出现时后者进 duplicates', () => {
    const m = buildColumnMapping(['车位数'], defs, { cf_aaaaaaaa: '车位数' })
    expect(m.columns).toEqual([expect.objectContaining({ header: '车位数', key: 'cf_aaaaaaaa' })])
    const m2 = buildColumnMapping(['停车位'], defs, { cf_aaaaaaaa: '车位数' })
    expect(m2.columns[0].key).toBe('cf_aaaaaaaa')
  })

  it('A3 系统字段中文名/英文 key 一律归 systemHeaders，不会误配给自定义字段，也不算未识别', () => {
    const m = buildColumnMapping(['store_area', '门店面积（㎡）', '面积', '门店编号', 'name', '随便'], defs, {})
    expect(m.columns).toEqual([])
    expect(m.systemHeaders.sort()).toEqual(['name', 'store_area', '门店编号', '门店面积（㎡）', '面积'].sort())
    expect(m.unrecognized).toEqual(['随便'])
  })

  it('A4 重复表头只处理一次（Papa 同一表头只保留最后一列）', () => {
    const m = buildColumnMapping(['商场名', '商场名'], defs, {})
    expect(m.columns).toHaveLength(1)
    expect(m.duplicates).toEqual([])
  })
})

// ===========================================================================
// B. 值清洗
// ===========================================================================
describe('B. 值清洗（纯函数）', () => {
  const text = { key: 'cf_t', label: 't', type: 'text', options: [] }
  const num = { key: 'cf_n', label: 'n', type: 'number', options: [] }
  const date = { key: 'cf_d', label: 'd', type: 'date', options: [] }
  const sel = { key: 'cf_s', label: 's', type: 'select', options: ['有', '无', '待建'] }

  it('B1 text：trim、截断 500；空串归 empty', () => {
    expect(cleanCustomValue(text, '  abc  ')).toEqual({ ok: true, value: 'abc' })
    const long = cleanCustomValue(text, 'x'.repeat(600))
    expect(long.ok).toBe(true)
    expect(long.value).toHaveLength(500)
    expect(long.truncated).toBe(true)
    expect(cleanCustomValue(text, '   ')).toMatchObject({ ok: false, empty: true })
  })

  it('B2 number：parseFloat 合规保留数字；非数字丢弃', () => {
    expect(cleanCustomValue(num, ' 12.5 ')).toEqual({ ok: true, value: 12.5 })
    expect(cleanCustomValue(num, '0')).toEqual({ ok: true, value: 0 })
    expect(cleanCustomValue(num, 'abc')).toMatchObject({ ok: false, reason: 'not_number' })
  })

  it('B3 date：接受 YYYY-MM-DD / YYYY/M/D 并归一；非法日期丢弃', () => {
    expect(cleanCustomValue(date, '2026/1/5')).toEqual({ ok: true, value: '2026-01-05' })
    expect(cleanCustomValue(date, '2026-12-31')).toEqual({ ok: true, value: '2026-12-31' })
    expect(cleanCustomValue(date, '2026-02-30')).toMatchObject({ ok: false, reason: 'not_date' })
    expect(cleanCustomValue(date, '2026-13-01')).toMatchObject({ ok: false, reason: 'not_date' })
    expect(cleanCustomValue(date, '2026年1月5日')).toMatchObject({ ok: false, reason: 'not_date' })
  })

  it('B4 select：必须命中 options（trim 后精确匹配）', () => {
    expect(cleanCustomValue(sel, ' 有待 ')).toMatchObject({ ok: false, reason: 'not_option' })
    expect(cleanCustomValue(sel, ' 有 ')).toEqual({ ok: true, value: '有' })
    expect(cleanCustomValue(sel, '无')).toEqual({ ok: true, value: '无' })
    expect(cleanCustomValue(sel, '也许')).toMatchObject({ ok: false, reason: 'not_option' })
  })

  it('B5 collectCustomValues：空单元格跳过、非法进 errors、必填缺失只提醒', () => {
    const cols = [
      { header: '车位数', key: 'cf_n', def: num },
      { header: '商场名', key: 'cf_t', def: { ...text, label: '商场名', required: true } },
      { header: '充电桩', key: 'cf_s', def: sel }
    ]
    const r = collectCustomValues({ 车位数: 'abc', 商场名: '  ', 充电桩: '有' }, cols, { cf_n: '车位数' })
    expect(r.values).toEqual({ cf_s: '有' })
    expect(r.errors).toEqual([expect.objectContaining({ key: 'cf_n', label: '车位数', reason: 'not_number' })])
    expect(r.requiredMissing).toEqual([expect.objectContaining({ key: 'cf_t', label: '商场名' })])
  })

  it('B6 mergeCustomFields：合并已有 key、空值不覆盖；超 8192 字节 ⇒ oversize 且 json=null', () => {
    const merged = mergeCustomFields('{"cf_a":1}', { cf_b: 'x' })
    expect(merged.oversize).toBe(false)
    expect(JSON.parse(merged.json)).toEqual({ cf_a: 1, cf_b: 'x' })
    const bad = mergeCustomFields(null, { cf_big: 'x'.repeat(9000) })
    expect(bad.oversize).toBe(true)
    expect(bad.json).toBeNull()
    expect(parseCustomFields('{坏 JSON')).toEqual({})
    expect(parseCustomFields('[1,2]')).toEqual({})
  })
})

// ===========================================================================
// C. 导入字段值接口
// ===========================================================================
describe('C. POST /api/markers/import-custom-values', () => {
  it('C1 编号匹配：写入 custom_fields，不刷 updated_at；空单元格不清空已有值', async () => {
    const acc = await setupAccount('c1')
    const id = addStore(acc.uid, { code: 'S001', name: '店A', custom: JSON.stringify({ cf_keep: '旧值' }) })
    const csv = [
      '门店编号,门店名称,停车位,商场名,充值日期,充电桩,未知列',
      'S001,店A,120,缤谷广场,2026/1/5,有,随便',
      ',,,,' ,   // 无定位信息 → noLocator：跳过
      'S001,店A,,,2026-02-03,无,'
    ].join('\n')
    const r = await upload('/api/markers/import-custom-values', acc.token, csv)
    expect(r.status).toBe(200)
    const d = await parseRes(r)
    // 两行都命中 S001：先用第一行，第二行只覆盖 日期/充电桩（停车位/商场名空 → 保留第一行值）
    expect(d.updated).toBe(1)
    expect(d.matchedRows).toBe(2)
    expect(d.noLocator).toBe(1)
    const row = readStore(id)
    const cf = JSON.parse(row.custom_fields)
    expect(cf).toEqual({
      cf_keep: '旧值',
      [acc.defs.parking.key]: 120,
      [acc.defs.mall.key]: '缤谷广场',
      [acc.defs.date.key]: '2026-02-03',
      [acc.defs.charger.key]: '无'
    })
    // 🔴 不刷 updated_at（R2）
    expect(row.updated_at).toBe('2026-01-01 00:00:00')
    expect(d.unrecognizedColumns).toEqual(['未知列'])
    expect(d.duplicateStoreRows).toBe(1)
  })

  it('C2 类型清洗：非法值只丢该值并汇总 errors；必填缺失只提醒不阻断', async () => {
    const acc = await setupAccount('c2')
    // 把「商场名」改成必填
    const put = await fetch(`${base}/api/marker-fields/defs/${acc.defs.mall.key}`, {
      method: 'PUT', headers: auth(acc.token), body: JSON.stringify({ required: true })
    })
    expect(put.status).toBe(200)
    const id = addStore(acc.uid, { code: 'S002', name: '店B' })
    const csv = [
      '门店编号,停车位,商场名,充值日期,充电桩',
      'S002,abc,,2026-02-30,也许',
      'S002,8,有名字,2026-03-04,待建'
    ].join('\n')
    const d = await parseRes(await upload('/api/markers/import-custom-values', acc.token, csv))
    expect(d.updated).toBe(1)
    const cf = JSON.parse(readStore(id).custom_fields)
    // 第一行：停车位/日期/充电桩全非法丢弃（商场名空）→ 没有可写入值；第二行正常
    expect(cf[acc.defs.parking.key]).toBe(8)
    expect(cf[acc.defs.mall.key]).toBe('有名字')
    expect(cf[acc.defs.date.key]).toBe('2026-03-04')
    expect(cf[acc.defs.charger.key]).toBe('待建')
    const errByLabel = Object.fromEntries(d.byField.errors.map((e) => [e.label, e.count]))
    expect(errByLabel['停车位']).toBe(1)
    expect(errByLabel['充值日期']).toBe(1)
    expect(errByLabel['充电桩']).toBe(1)
    // 第二行商场名有值；第一行缺必填 → 提醒 1 次（仅已匹配到门店的行）
    expect(d.byField.requiredMissing).toEqual([expect.objectContaining({ label: '商场名', count: 1 })])
  })

  it('C3 同一编号多行：用店名在候选中消歧；仍不唯一 ⇒ 歧义跳过并列样本', async () => {
    const acc = await setupAccount('c3')
    const idA = addStore(acc.uid, { code: 'S009', name: '同名店' })
    const idB = addStore(acc.uid, { code: 'S009', name: '另一家店' })
    const csv = [
      '门店编号,门店名称,商场名',
      'S009,另一家店,甲商场',
      'S009,不存在名,乙商场',
      'S009,,丙商场'
    ].join('\n')
    const d = await parseRes(await upload('/api/markers/import-custom-values', acc.token, csv))
    expect(d.updated).toBe(1)
    expect(d.ambiguous).toBe(2)
    expect(d.ambiguousSamples.map((s) => s.row)).toEqual([3, 4])
    expect(JSON.parse(readStore(idB).custom_fields)[acc.defs.mall.key]).toBe('甲商场')
    expect(readStore(idA).custom_fields).toBeNull()
  })

  it('C4 无编号列按店名匹配；编号查不到时用店名兜底；缺定位/未找到计数', async () => {
    const acc = await setupAccount('c4')
    const id1 = addStore(acc.uid, { code: 'S101', name: '一号店' })
    const id2 = addStore(acc.uid, { code: 'S102', name: '二号店' })
    // 只有「门店名称」列
    const csv1 = ['门店名称,商场名', '一号店,A商场', '二号店,B商场', '不存在的店,C'].join('\n')
    const d1 = await parseRes(await upload('/api/markers/import-custom-values', acc.token, csv1))
    expect(d1.updated).toBe(2)
    expect(d1.byNameOnly).toBe(2)
    expect(d1.notFound).toBe(1)
    expect(JSON.parse(readStore(id1).custom_fields)[acc.defs.mall.key]).toBe('A商场')
    expect(JSON.parse(readStore(id2).custom_fields)[acc.defs.mall.key]).toBe('B商场')

    // 编号写错、店名正确 → 店名兜底
    const csv2 = ['门店编号,门店名称,商场名', 'WRONG,一号店,D商场'].join('\n')
    const d2 = await parseRes(await upload('/api/markers/import-custom-values', acc.token, csv2))
    expect(d2.updated).toBe(1)
    expect(d2.byNameFallback).toBe(1)
    expect(JSON.parse(readStore(id1).custom_fields)[acc.defs.mall.key]).toBe('D商场')

    // 两列定位都没有值 → noLocator
    const csv3 = ['门店编号,门店名称,商场名', ',,'].join('\n')
    const d3 = await parseRes(await upload('/api/markers/import-custom-values', acc.token, csv3))
    expect(d3.updated).toBe(0)
    expect(d3.noLocator).toBe(1)
  })

  it('C5 单行 8KB 超限：丢弃该行自定义值（原值保留），门店照常', async () => {
    const acc = await setupAccount('c5')
    const big = JSON.stringify({ cf_fill: 'x'.repeat(8000) })
    const id = addStore(acc.uid, { code: 'S201', name: '大店', custom: big })
    const csv = ['门店编号,商场名', `S201,${'y'.repeat(500)}`].join('\n')
    const d = await parseRes(await upload('/api/markers/import-custom-values', acc.token, csv))
    expect(d.updated).toBe(0)
    expect(d.oversizeRows).toBe(1)
    expect(readStore(id).custom_fields).toBe(big)   // 原值原样保留
  })

  it('C6 只读镜像行跳过、合并行不参与匹配、跨账号互不影响', async () => {
    const acc = await setupAccount('c6')
    const other = await setupAccount('c6o')
    const ro = addStore(acc.uid, { code: 'S301', name: '镜像店', readonly: 1 })
    const merged = addStore(acc.uid, { code: 'S302', name: '合并店', mergedInto: 999 })
    const mine = addStore(acc.uid, { code: 'S303', name: '我的店' })
    const otherStore = addStore(other.uid, { code: 'S303', name: '别的账号的同编号店' })
    const csv = ['门店编号,商场名', 'S301,甲', 'S302,乙', 'S303,丙'].join('\n')
    const d = await parseRes(await upload('/api/markers/import-custom-values', acc.token, csv))
    expect(d.updated).toBe(1)
    expect(d.readonly).toBe(1)
    expect(d.notFound).toBe(1)   // S302 的合并行不参与匹配
    expect(readStore(ro).custom_fields).toBeNull()
    expect(readStore(merged).custom_fields).toBeNull()
    expect(JSON.parse(readStore(mine).custom_fields)[acc.defs.mall.key]).toBe('丙')
    expect(readStore(otherStore).custom_fields).toBeNull()
  })

  it('C7 用字段编号(cf_*)或旧定义名（改过显示名后）也能匹配', async () => {
    const acc = await setupAccount('c7')
    const id = addStore(acc.uid, { code: 'S401', name: '改名校验店' })
    // 把 停车位 的显示名改成「车位数」
    const put = await fetch(`${base}/api/marker-fields/prefs`, {
      method: 'PUT', headers: auth(acc.token),
      body: JSON.stringify({ fields: [{ key: acc.defs.parking.key, label: '车位数', visible: true, order: 13 }] })
    })
    expect(put.status).toBe(200)
    const csv = [
      `门店编号,${acc.defs.parking.key},车位数,停车位,商场名`,
      'S401,5,6,7,旧名商场'
    ].join('\n')
    const d = await parseRes(await upload('/api/markers/import-custom-values', acc.token, csv))
    expect(d.updated).toBe(1)
    // 第一列（cf_编号）生效；后面同字段两列进 duplicateColumns
    expect(d.duplicateColumns.map((x) => x.header)).toEqual(['车位数', '停车位'])
    expect(JSON.parse(readStore(id).custom_fields)[acc.defs.parking.key]).toBe(5)
  })

  it('C8 400：缺定位列 / 无自定义字段 / 表头未匹配任何自定义字段', async () => {
    const acc = await setupAccount('c8')
    // 缺定位列
    let r = await upload('/api/markers/import-custom-values', acc.token, '商场名\nA')
    expect(r.status).toBe(400)
    // 表头没有自定义字段
    r = await upload('/api/markers/import-custom-values', acc.token, '门店编号,商场名X\nS1,A')
    expect(r.status).toBe(400)
    const d = await parseRes(r)
    expect(d.message).toContain('没有匹配到任何自定义字段')

    const empty = await makeUser('c8empty')
    r = await upload('/api/markers/import-custom-values', empty.token, '门店编号,商场名\nS1,A')
    expect(r.status).toBe(400)
    expect((await parseRes(r)).message).toContain('还没有自定义字段')
  })
})

// ===========================================================================
// D. 原 /api/markers/import 接入自定义列
// ===========================================================================
describe('D. POST /api/markers/import 带自定义字段列', () => {
  it('D1 模板表头（cf_*）导入：新门店的 custom_fields 写入；返回 custom 汇总', async () => {
    const acc = await setupAccount('d1')
    const header = ['name', 'latitude', 'longitude', 'city', acc.defs.parking.key, acc.defs.charger.key].join(',')
    const csv = [
      header,
      'D1店,31.22,121.44,上海市,30,有',
      'D2店,31.23,121.45,上海市,abc,不存在'   // 自定义值非法 → 只丢值，行照常导入
    ].join('\n')
    const r = await upload('/api/markers/import', acc.token, csv)
    expect(r.status).toBe(200)
    const d = await parseRes(r)
    expect(d.count).toBe(2)
    expect(d.custom.rowsWithValues).toBe(1)
    expect(d.custom.matchedColumns.map((c) => c.label)).toEqual(['停车位', '充电桩'])
    expect(d.custom.errors.map((e) => e.label).sort()).toEqual(['停车位', '充电桩'].sort())
    const db = getDb()
    const rows = db.prepare(`SELECT name, custom_fields FROM markers WHERE user_id = ? ORDER BY name`).all(acc.uid)
    const byName = Object.fromEntries(rows.map((x) => [x.name, x.custom_fields]))
    expect(JSON.parse(byName['D1店'])).toEqual({ [acc.defs.parking.key]: 30, [acc.defs.charger.key]: '有' })
    expect(byName['D2店']).toBeNull()   // 两个自定义值都非法 → 不写 JSON，但门店已导入
  })

  it('D2 中文显示名表头也能匹配；未识别列进 unrecognizedColumns；系统中文列不误报', async () => {
    const acc = await setupAccount('d2')
    const csv = [
      'name,latitude,longitude,城市,商场名,门店面积（㎡）,停车位,乱写列',
      'D3店,31.24,121.46,上海市,环球港,100,6,x'
    ].join('\n')
    const d = await parseRes(await upload('/api/markers/import', acc.token, csv))
    expect(d.count).toBe(1)
    expect(d.custom.rowsWithValues).toBe(1)
    expect(d.custom.unrecognizedColumns).toEqual(['乱写列'])
    const row = getDb().prepare(`SELECT custom_fields FROM markers WHERE user_id = ? AND name = 'D3店'`).get(acc.uid)
    expect(JSON.parse(row.custom_fields)).toEqual({ [acc.defs.mall.key]: '环球港', [acc.defs.parking.key]: 6 })
  })
})

// ===========================================================================
// E. 模板
// ===========================================================================
describe('E. 模板', () => {
  it('E1 buildStoreTemplateCsv(extraFields)：末尾追加 cf_* 列，示例行补空；无参输出不变', () => {
    const plain = buildStoreTemplateCsv()
    const plainLines = plain.split('\n')
    expect(plainLines).toHaveLength(3)
    const withExtra = buildStoreTemplateCsv([{ key: 'cf_aaaaaaaa' }, { key: 'cf_bbbbbbbb' }])
    const lines = withExtra.split('\n')
    expect(lines[0].split(',').slice(-2)).toEqual(['cf_aaaaaaaa', 'cf_bbbbbbbb'])
    expect(lines.length).toBe(3)
    for (const l of lines.slice(1)) {
      expect(l.split(',').length).toBe(lines[0].split(',').length)
    }
    // 无参输出与 536 前一致：不出现 cf_
    expect(plain).not.toContain('cf_')
  })

  it('E2 GET /api/marker-fields/import-template：表头＝门店编号,门店名称 + 生效显示名（带 BOM）', async () => {
    const acc = await setupAccount('e2')
    await fetch(`${base}/api/marker-fields/prefs`, {
      method: 'PUT', headers: auth(acc.token),
      body: JSON.stringify({ fields: [{ key: acc.defs.parking.key, label: '车位数', visible: true, order: 13 }] })
    })
    const res = await GET('/api/marker-fields/import-template', acc.token)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/csv')
    const buf = Buffer.from(await res.arrayBuffer())
    expect(buf[0]).toBe(0xEF)
    expect(buf[1]).toBe(0xBB)
    expect(buf[2]).toBe(0xBF)
    const text = buf.toString('utf8').replace(/^\uFEFF/, '')
    const cols = text.trim().split(/\r?\n/)[0].split(',')
    expect(cols.slice(0, 2)).toEqual(['门店编号', '门店名称'])
    // 同一秒创建的字段按 field_key 排序，顺序不固定 ⇒ 只断言集合（改名后的「车位数」必须在）
    expect(cols.slice(2).sort()).toEqual(['车位数', '商场名', '充值日期', '充电桩'].sort())
  })
})

// ===========================================================================
// F. 守卫
// ===========================================================================
describe('F. 守卫', () => {
  const markersSrc = read('backend/src/routes/markers.js')

  function handlerSlice(src, needle) {
    const i = src.indexOf(needle)
    expect(i, `未找到 ${needle}`).toBeGreaterThan(-1)
    const rest = src.slice(i + needle.length)
    const next = rest.search(/\nrouter\.(get|post|put|delete)\(/)
    return next > 0 ? rest.slice(0, next) : rest
  }

  it('F1 导入处理器不出现 row.cf_（自定义字段取值必须经 collectCustomValues）', () => {
    const imp = handlerSlice(markersSrc, "router.post('/import'")
    const custom = handlerSlice(markersSrc, "router.post('/import-custom-values'")
    expect(imp).not.toMatch(/row\.cf_/)
    expect(custom).not.toMatch(/row\.cf_/)
    expect(imp).toContain('collectCustomValues')
    expect(custom).toContain('collectCustomValues')
    expect(custom).toContain('mergeCustomFields')
  })

  it('F2 写 custom_fields 的 SQL 不含 updated_at（R2：不刷 updated_at）', () => {
    const custom = handlerSlice(markersSrc, "router.post('/import-custom-values'")
    const upds = [...custom.matchAll(/UPDATE markers[\s\S]*?WHERE[^`'"]*/g)].map((m) => m[0])
    expect(upds.length).toBeGreaterThan(0)
    for (const sql of upds) {
      expect(sql).not.toMatch(/updated_at/i)
      expect(sql).toMatch(/custom_fields/)
    }
  })

  it('F3 算法 / 购买链路文件不引用 custom_fields（自定义字段不参与任何算法）', () => {
    const files = [
      'backend/src/routes/sales-forecast.js',
      'backend/src/routes/smartsteps.js',
      'backend/src/routes/site-select.js',
      'backend/src/routes/shapefiles.js',
      'backend/src/utils/nearbyReuse.js',
      'backend/src/utils/reuseKey.js',
      'backend/src/utils/unicomMonth.js',
      'backend/src/utils/storeCheckup.js'
    ]
    for (const f of files) {
      expect(read(f), `${f} 不应引用 custom_fields`).not.toContain('custom_fields')
    }
  })

  it('F4 导入字段值接口不新增门店、不改系统列：处理函数里只有 UPDATE，没有 INSERT/UPDATE 其它列', () => {
    const custom = handlerSlice(markersSrc, "router.post('/import-custom-values'")
    expect(custom).not.toMatch(/INSERT INTO markers/i)
    const updSqls = [...custom.matchAll(/UPDATE markers([\s\S]*?)WHERE/g)].map((m) => m[1])
    for (const setPart of updSqls) {
      expect(setPart).toMatch(/custom_fields\s*=\s*\?/)
      expect(setPart).not.toMatch(/\b(name|latitude|longitude|store_code|city|updated_at)\s*=/)
    }
  })
})
