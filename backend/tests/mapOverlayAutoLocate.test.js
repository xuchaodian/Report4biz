/**
 * 叠加图自动识别定位接口（v1.13.541）—— 路由级测试
 *
 * 只测路由自身的契约（识别算法本身由 overlayLocate.test.js 覆盖）：
 *   A 鉴权/归属：未登录 401；他人叠加图 404 且不触发识别（不能借别人的图刷 AI 成本）
 *   B 成功：200 返回建议四至、**不写库**（列表仍 hasBounds:false）；外发留痕 ai_egress_log；
 *     token 记入 ai_usage（endpoint='overlay-locate'，不进「AI 助手次数」口径）
 *   C 失败：422（匹配不足）/ 502（上游失败）原样透传提示；超大图 400
 *   D 限频：每小时 20 次，第 21 次 429
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDb = path.join(os.tmpdir(), `r4b-overlay-locate-${process.pid}-${Date.now()}.db`)
const tmpDir = path.join(os.tmpdir(), `r4b-overlay-locate-files-${process.pid}-${Date.now()}`)
process.env.R4B_DB_PATH = tmpDb
process.env.R4B_OVERLAY_DIR = tmpDir
// 路由在模块加载时读 config.js ⇒ 先给假 Key，让「未配置」分支不挡住测试
process.env.ARK_API_KEY = 'test-ark-key'
process.env.AMAP_KEY = 'test-amap-key'

vi.mock('../src/utils/overlayLocate.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, recognizeAndLocate: vi.fn() }
})

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
  Buffer.from('r4b-overlay-locate-test-png-body')
])

let express; let server; let base; let seq = 0
let adminToken; let db; let mockedRecognize
const uniq = () => `t_ml_${process.pid}_${++seq}`

beforeAll(async () => {
  express = (await import('express')).default
  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  const authRouter = (await import('../src/routes/auth.js')).default
  const usersRouter = (await import('../src/routes/users.js')).default
  const overlayRouter = (await import('../src/routes/mapOverlays.js')).default
  const locateMod = await import('../src/utils/overlayLocate.js')
  mockedRecognize = locateMod.recognizeAndLocate

  const app = express()
  app.use(express.json())
  app.use('/api/auth', authRouter)
  app.use('/api/users', usersRouter)
  app.use('/api/map-overlays', overlayRouter)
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
  try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch (e) { /* 忽略 */ }
})

const auth = (t) => ({ Authorization: `Bearer ${t}` })
const JSON_AUTH = (t) => ({ Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' })

async function makeUser(tag = 'u') {
  const name = `${uniq()}_${tag}`
  const pwd = 'Pw123456'
  const r = await fetch(`${base}/api/users`, {
    method: 'POST',
    headers: JSON_AUTH(adminToken),
    body: JSON.stringify({ username: name, email: `${name}@t.local`, password: pwd, role: 'user' })
  })
  expect(r.status).toBe(201)
  const lr = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: name, password: pwd })
  })
  const d = await lr.json()
  return { token: d.token || (d.data || {}).token, name }
}

async function upload(token, buf = PNG_BYTES, name = '常州热力') {
  const fd = new FormData()
  fd.append('image', new Blob([buf], { type: 'image/png' }), 'heat.png')
  fd.append('name', name)
  const r = await fetch(`${base}/api/map-overlays`, { method: 'POST', headers: auth(token), body: fd })
  expect(r.status).toBe(201)
  return (await r.json()).data
}

function autoLocate(token, id, body) {
  return fetch(`${base}/api/map-overlays/${id}/auto-locate`, {
    method: 'POST',
    headers: JSON_AUTH(token),
    body: JSON.stringify(body || {})
  })
}

const OK_RESULT = {
  ok: true,
  city: '常州市',
  bounds: { north: 31.876071, south: 31.74738, east: 120.125432, west: 119.824801 },
  total: 6,
  matchedCount: 6,
  inliers: [{ name: '常州北站', matchedName: '常州北站', source: 'poi', x: 434, y: 166, residualMeters: 45 }],
  outliers: [],
  unresolved: [],
  residualMeters: 65,
  residualRms: 4.5,
  model: 'doubao-seed-2-1-pro-260915',
  usage: { prompt_tokens: 1500, completion_tokens: 700, total_tokens: 2200 }
}

describe('A. 鉴权与归属', () => {
  it('A1 未登录 ⇒ 401，不触发识别', async () => {
    const r = await fetch(`${base}/api/map-overlays/1/auto-locate`, { method: 'POST' })
    expect(r.status).toBe(401)
  })

  it('A2 他人的叠加图 ⇒ 404，且根本不调识别（不替别人烧 AI 成本）', async () => {
    const A = await makeUser('a2')
    const B = await makeUser('b2')
    const row = await upload(A.token)
    mockedRecognize.mockClear()
    const r = await autoLocate(B.token, row.id)
    expect(r.status).toBe(404)
    expect(mockedRecognize).not.toHaveBeenCalled()
    const none = await autoLocate(A.token, 999999)
    expect(none.status).toBe(404)
    expect(mockedRecognize).not.toHaveBeenCalled()
  })
})

describe('B. 成功路径：只给建议、不写库、外发与用量留痕', () => {
  it('B1 200 返回四至与地标；库内仍 hasBounds:false（确认前不落库）', async () => {
    const U = await makeUser('b1')
    const row = await upload(U.token)
    mockedRecognize.mockReset()
    mockedRecognize.mockResolvedValueOnce(OK_RESULT)
    const r = await autoLocate(U.token, row.id, { city: '常州市' })
    expect(r.status).toBe(200)
    const j = await r.json()
    expect(j.success).toBe(true)
    expect(j.data.bounds.north).toBeCloseTo(31.876071, 5)
    expect(j.data.residualMeters).toBe(65)
    expect(j.data.inliers[0].name).toBe('常州北站')
    // 入参：图片字节原样读出 + mime + cityHint
    expect(mockedRecognize).toHaveBeenCalledTimes(1)
    const arg = mockedRecognize.mock.calls[0][0]
    expect(Buffer.isBuffer(arg.buffer)).toBe(true)
    expect(arg.mime).toBe('image/png')
    expect(arg.cityHint).toBe('常州市')
    // 不写库
    const l = await fetch(`${base}/api/map-overlays`, { headers: auth(U.token) })
    const list = (await l.json()).data
    expect(list.find((o) => o.id === row.id).hasBounds).toBe(false)
    expect(list.find((o) => o.id === row.id).north).toBeNull()
  })

  it('B2 外发留痕写 ai_egress_log，token 写 ai_usage(endpoint=overlay-locate)', async () => {
    const U = await makeUser('b2')
    const row = await upload(U.token)
    mockedRecognize.mockReset()
    mockedRecognize.mockResolvedValueOnce(OK_RESULT)
    const r = await autoLocate(U.token, row.id)
    expect(r.status).toBe(200)
    const eg = db.prepare("SELECT * FROM ai_egress_log WHERE endpoint = 'overlay-locate' ORDER BY id DESC LIMIT 1").get()
    expect(eg).toBeTruthy()
    expect(eg.payload_chars).toBeGreaterThan(0)
    const us = db.prepare("SELECT * FROM ai_usage WHERE endpoint = 'overlay-locate' ORDER BY id DESC LIMIT 1").get()
    expect(us).toBeTruthy()
    expect(us.tokens_used).toBe(2200)
  })
})

describe('C. 失败透传与限制', () => {
  it('C1 匹配不足 ⇒ 422 + 可读提示（附 matched 数）', async () => {
    const U = await makeUser('c1')
    const row = await upload(U.token)
    mockedRecognize.mockReset()
    mockedRecognize.mockResolvedValueOnce({
      ok: false,
      code: 'INSUFFICIENT',
      city: '常州市',
      total: 5,
      matchedCount: 2,
      inliers: [],
      outliers: [],
      unresolved: [],
      message: '仅匹配到 2 个地标坐标，不足以自动配准（至少需 3 个）',
      usage: { total_tokens: 1800 }
    })
    const r = await autoLocate(U.token, row.id)
    expect(r.status).toBe(422)
    const j = await r.json()
    expect(j.success).toBe(false)
    expect(j.code).toBe('INSUFFICIENT')
    expect(j.message).toContain('至少需 3 个')
    expect(j.data.matchedCount).toBe(2)
  })

  it('C2 上游失败 ⇒ 502', async () => {
    const U = await makeUser('c2')
    const row = await upload(U.token)
    mockedRecognize.mockReset()
    mockedRecognize.mockResolvedValueOnce({ ok: false, code: 'UPSTREAM', message: 'AI 服务暂时不可用（503）' })
    const r = await autoLocate(U.token, row.id)
    expect(r.status).toBe(502)
    expect((await r.json()).message).toContain('503')
  })

  it('C3 图片超过 8MB ⇒ 400，不调识别', async () => {
    const U = await makeUser('c3')
    const row = await upload(U.token)
    const key = db.prepare('SELECT file_key FROM map_overlays WHERE id = ?').get(row.id).file_key
    const file = path.join(tmpDir, key)
    fs.writeFileSync(file, Buffer.alloc(8 * 1024 * 1024 + 1))
    mockedRecognize.mockReset()
    const r = await autoLocate(U.token, row.id)
    expect(r.status).toBe(400)
    expect((await r.json()).message).toContain('8MB')
    expect(mockedRecognize).not.toHaveBeenCalled()
  })
})

describe('D. 限频', () => {
  it('D1 同一账号每小时 20 次，第 21 次 ⇒ 429', async () => {
    const U = await makeUser('d1')
    const row = await upload(U.token)
    mockedRecognize.mockReset()
    mockedRecognize.mockResolvedValue(OK_RESULT)
    for (let i = 0; i < 20; i++) {
      const r = await autoLocate(U.token, row.id)
      expect(r.status, `第 ${i + 1} 次`).toBe(200)
    }
    const over = await autoLocate(U.token, row.id)
    expect(over.status).toBe(429)
    expect((await over.json()).message).toContain('每小时最多 20 次')
    // 另一个账号不受影响
    const V = await makeUser('d2')
    const row2 = await upload(V.token)
    const ok = await autoLocate(V.token, row2.id)
    expect(ok.status).toBe(200)
  })
})
