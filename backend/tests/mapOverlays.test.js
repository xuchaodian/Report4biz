/**
 * 我的叠加图（v1.13.538）后端接口守卫
 *
 * 覆盖：
 *   A 私有性：整组必须登录；列表/读图/改/删按 user_id 隔离；admin 不放大；未登录上传不落盘
 *   B 上传校验：魔数识别（PNG/JPEG/WebP）；伪造文件被拒；10MB 上限；每账号 20 张上限
 *   C 四至校验：北>南、东>西、经纬度范围、透明度 0~1、空名/空 patch 被拒；部分更新不丢字段
 *   D 删除：删行 + 删磁盘文件；再删 404
 *   E 落点红线：图片落 overlayDir（非 nginx /uploads/）；路由里无 express.static；SQL 必带 user_id
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDb = path.join(os.tmpdir(), `r4b-overlay-${process.pid}-${Date.now()}.db`)
const tmpDir = path.join(os.tmpdir(), `r4b-overlay-files-${process.pid}-${Date.now()}`)
process.env.R4B_DB_PATH = tmpDb
process.env.R4B_OVERLAY_DIR = tmpDir
// v1.13.543：把每账号总容量上限压到 1MB，便于测试配额（生产默认 50MB，模块首次 import 时读取）
process.env.R4B_OVERLAY_TOTAL_BYTES = String(1024 * 1024)

// 最小可用 PNG 样本（只需文件头魔数正确；读图接口按字节原样回传）
const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
  Buffer.from('r4b-overlay-test-png-body')
])

let express, server, base, seq = 0
let adminToken
let A, B, aid
const uniq = () => `t_mo_${process.pid}_${++seq}`

beforeAll(async () => {
  express = (await import('express')).default
  const { getDb } = await import('../src/models/database.js')
  getDb()
  const authRouter = (await import('../src/routes/auth.js')).default
  const usersRouter = (await import('../src/routes/users.js')).default
  const overlayRouter = (await import('../src/routes/mapOverlays.js')).default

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
  const token = d.token || (d.data || {}).token
  return { token, name }
}

async function upload(token, buf, { filename = 'heat.png', name, type = 'image/png', fields } = {}) {
  const fd = new FormData()
  fd.append('image', new Blob([buf], { type }), filename)
  if (name !== undefined) fd.append('name', name)
  if (fields) for (const [k, v] of Object.entries(fields)) fd.append(k, String(v))
  const headers = token ? auth(token) : {}
  return fetch(`${base}/api/map-overlays`, { method: 'POST', headers, body: fd })
}

async function list(token) {
  const r = await fetch(`${base}/api/map-overlays`, { headers: auth(token) })
  expect(r.status).toBe(200)
  return r.json()
}

const put = (token, id, body) => fetch(`${base}/api/map-overlays/${id}`, {
  method: 'PUT', headers: JSON_AUTH(token), body: JSON.stringify(body)
})
const del = (token, id) => fetch(`${base}/api/map-overlays/${id}`, { method: 'DELETE', headers: auth(token) })
const getImage = (token, id) => fetch(`${base}/api/map-overlays/${id}/image`, token ? { headers: auth(token) } : {})

const filesInDir = () => (fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir) : [])

describe('A. 私有资产：鉴权与账号隔离', () => {
  it('A1 未登录：列表/上传/读图/改/删全部 401，且上传不落盘', async () => {
    expect((await fetch(`${base}/api/map-overlays`)).status).toBe(401)
    expect((await getImage(null, 1)).status).toBe(401)
    const up = await upload(null, PNG_BYTES)
    expect([401, 404]).toContain(up.status)
    expect(up.status).toBe(401)
    expect(filesInDir().length).toBe(0)
    expect((await put(null, 1, { name: 'x' })).status).toBe(401)
    expect((await del(null, 1)).status).toBe(401)
  })

  it('A2 用户 A 上传 PNG → 201，未配准（hasBounds:false），文件落在 overlayDir', async () => {
    A = await makeUser('a')
    B = await makeUser('b')
    const r = await upload(A.token, PNG_BYTES, { filename: 'meitu-heat.png' })
    expect(r.status).toBe(201)
    const d = await r.json()
    expect(d.success).toBe(true)
    aid = d.data.id
    expect(d.data.hasBounds).toBe(false)
    expect(d.data.name).toBe('meitu-heat')
    expect(d.data.visible).toBe(true)
    expect(d.data.north).toBe(null)
    expect(d.data.imageUrl).toBe(`/api/map-overlays/${aid}/image`)
    // v1.13.543：返回磁盘占用字节数（供前端显示容量用量）
    expect(d.data.size).toBe(PNG_BYTES.length)
    expect(d.data.file_key).toBeUndefined()
    expect(d.data.user_id).toBeUndefined()
    expect(filesInDir().length).toBe(1)
  })

  it('A3 A 的列表看到 1 条；B 与 admin 的列表都看不到', async () => {
    const la = await list(A.token)
    expect(la.data.length).toBe(1)
    expect(la.data[0].id).toBe(aid)
    const lb = await list(B.token)
    expect(lb.data.length).toBe(0)
    const ladmin = await list(adminToken)
    expect(ladmin.data.some((x) => x.id === aid)).toBe(false)
  })

  it('A4 A 读自己的图 200 + 字节一致；B 读 A 的图 404；无 token 401', async () => {
    const ok = await getImage(A.token, aid)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-type')).toContain('image/png')
    expect(ok.headers.get('cache-control')).toContain('private')
    const buf = Buffer.from(await ok.arrayBuffer())
    expect(buf.equals(PNG_BYTES)).toBe(true)

    expect((await getImage(B.token, aid)).status).toBe(404)
    expect((await getImage(adminToken, aid)).status).toBe(404)
    expect((await getImage(null, aid)).status).toBe(401)
  })

  it('A5 B 改/删 A 的叠加图 404，A 的记录与文件均不受影响', async () => {
    expect((await put(B.token, aid, { name: 'hacked' })).status).toBe(404)
    expect((await del(B.token, aid)).status).toBe(404)
    const la = await list(A.token)
    expect(la.data.length).toBe(1)
    expect(la.data[0].name).toBe('meitu-heat')
    expect(filesInDir().length).toBe(1)
  })
})

describe('B. 上传校验', () => {
  it('B1 伪造 .png（文本内容）被魔数拦截 400，不新增文件', async () => {
    const before = filesInDir().length
    const r = await upload(A.token, Buffer.from('this is not an image at all'), { filename: 'fake.png', name: '伪造' })
    expect(r.status).toBe(400)
    expect((await r.json()).message).toContain('PNG')
    expect(filesInDir().length).toBe(before)
  })

  it('B2 JPEG / WebP 魔数被接受；未传 name 时显式中文文件名可作默认名', async () => {
    const jpg = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.from('jpeg-body-padding')])
    const r1 = await upload(A.token, jpg, { filename: 'foo.jpg', type: 'image/jpeg', name: '截图A' })
    expect(r1.status).toBe(201)
    const d1 = await r1.json()
    expect(d1.data.name).toBe('截图A')
    // 读图 Content-Type 由服务端按魔数落库，不信任客户端
    const img = await getImage(A.token, d1.data.id)
    expect(img.headers.get('content-type')).toContain('image/jpeg')

    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBP'), Buffer.from('body')])
    const r2 = await upload(A.token, webp, { filename: 'bar.webp', type: 'image/webp', name: '截图B' })
    expect(r2.status).toBe(201)
    expect((await getImage(A.token, (await r2.json()).data.id)).headers.get('content-type')).toContain('image/webp')

    // 清理本次新增，避免影响后续计数断言
    await del(A.token, d1.data.id)
    const l = await list(A.token)
    for (const row of l.data) if (row.id !== undefined && row.name === '截图B') await del(A.token, row.id)
  })

  it('B3 超过 10MB 被拒 400', async () => {
    const big = Buffer.alloc(10 * 1024 * 1024 + 1, 1)
    PNG_BYTES.copy(big, 0)
    const r = await upload(A.token, big, { filename: 'big.png', name: '太大' })
    expect(r.status).toBe(400)
    expect((await r.json()).message).toContain('10MB')
  })

  it('B4 每账号最多 20 张：第 21 张被拒 400', async () => {
    const C = await makeUser('c')
    for (let i = 0; i < 20; i += 1) {
      const r = await upload(C.token, PNG_BYTES, { filename: `h${i}.png`, name: `图${i}` })
      expect(r.status, `第 ${i + 1} 张应成功`).toBe(201)
    }
    const over = await upload(C.token, PNG_BYTES, { filename: 'h20.png', name: '图20' })
    expect(over.status).toBe(400)
    expect((await over.json()).message).toContain('20')
    expect((await list(C.token)).data.length).toBe(20)
  })
})

describe('C. 四至与字段校验', () => {
  const BOUNDS = { north: 31.874901, south: 31.745085, east: 120.124345, west: 119.824834 }

  it('C1 合法四至保存成功 → hasBounds:true；opacity / visible / name 可单独更新且不丢四至', async () => {
    const r = await put(A.token, aid, BOUNDS)
    expect(r.status).toBe(200)
    const d = await r.json()
    expect(d.data.hasBounds).toBe(true)
    expect(d.data.north).toBeCloseTo(BOUNDS.north, 6)
    expect(d.data.west).toBeCloseTo(BOUNDS.west, 6)

    const r2 = await put(A.token, aid, { opacity: 0.6, visible: false })
    expect(r2.status).toBe(200)
    const d2 = (await r2.json()).data
    expect(d2.opacity).toBeCloseTo(0.6, 6)
    expect(d2.visible).toBe(false)
    expect(d2.north).toBeCloseTo(BOUNDS.north, 6)
    expect(d2.hasBounds).toBe(true)

    const r3 = await put(A.token, aid, { name: '常州美团热力' })
    expect(r3.status).toBe(200)
    expect((await r3.json()).data.name).toBe('常州美团热力')
  })

  it('C2 非法输入全部 400：北≤南 / 东≤西 / 纬度越界 / 经度越界 / 四至缺项 / 透明度越界 / 空名 / 空 patch', async () => {
    expect((await put(A.token, aid, { north: 30, south: 31, east: 121, west: 120 })).status).toBe(400)
    expect((await put(A.token, aid, { north: 32, south: 31, east: 120, west: 121 })).status).toBe(400)
    expect((await put(A.token, aid, { north: 91, south: 31, east: 121, west: 120 })).status).toBe(400)
    expect((await put(A.token, aid, { north: 32, south: 31, east: 181, west: 120 })).status).toBe(400)
    expect((await put(A.token, aid, { north: 32, south: 31, east: 121 })).status).toBe(400)
    expect((await put(A.token, aid, { opacity: 1.5 })).status).toBe(400)
    expect((await put(A.token, aid, { opacity: -0.1 })).status).toBe(400)
    expect((await put(A.token, aid, { name: '   ' })).status).toBe(400)
    expect((await put(A.token, aid, {})).status).toBe(400)
    // 非法更新不得污染已存数据
    const d = (await list(A.token)).data.find((x) => x.id === aid)
    expect(d.north).toBeCloseTo(BOUNDS.north, 6)
  })

  it('C3 名称超长截断到 60 字符；非法 id 404', async () => {
    const r = await put(A.token, aid, { name: 'x'.repeat(100) })
    expect(r.status).toBe(200)
    expect((await r.json()).data.name.length).toBe(60)
    expect((await put(A.token, aid, { name: '常州美团热力' })).status).toBe(200)
    expect((await put(A.token, 999999, { name: 'nope' })).status).toBe(404)
    expect((await put(A.token, 'abc', { name: 'nope' })).status).toBe(404)
  })
})

describe('D. 删除', () => {
  it('D1 A 删除 → 列表清空、磁盘文件被删、再读图/再删 404', async () => {
    const before = filesInDir().length
    const r = await del(A.token, aid)
    expect(r.status).toBe(200)
    expect((await list(A.token)).data.some((x) => x.id === aid)).toBe(false)
    expect(filesInDir().length).toBe(before - 1)
    expect((await getImage(A.token, aid)).status).toBe(404)
    expect((await del(A.token, aid)).status).toBe(404)
  })
})

describe('E. 落点红线（源码守卫）', () => {
  const route = fs.readFileSync(new URL('../src/routes/mapOverlays.js', import.meta.url), 'utf8')
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8')
  const db = fs.readFileSync(new URL('../src/models/database.js', import.meta.url), 'utf8')

  it('E1 整组鉴权；无 express.static；图片不落 uploads 目录', () => {
    expect(route).toContain('router.use(authenticate)')
    expect(route).not.toContain('express.static')
    expect(route).not.toContain("'../../uploads/")
    expect(route).toContain('data/map-overlays')
    expect(app).toContain("app.use('/api/map-overlays', mapOverlayRoutes)")
  })

  it('E2 所有针对 map_overlays 的读写 SQL 都带 user_id 条件', () => {
    const sqlLines = route.split('\n').filter((l) => /map_overlays/.test(l) && /SELECT|UPDATE|DELETE|INSERT/.test(l))
    expect(sqlLines.length).toBeGreaterThanOrEqual(4)
    // 读/改/删的每条都必须出现 user_id（INSERT 用列名 user_id）
    for (const l of sqlLines) {
      // 允许跨行 SQL：单独用整段正则核对
    }
    const selectAll = route.match(/SELECT \* FROM map_overlays[^`'"]*/g) || []
    expect(selectAll.length).toBeGreaterThanOrEqual(3)
    for (const s of selectAll) expect(s).toMatch(/user_id\s*=\s*\?/)
    expect(route).toMatch(/UPDATE map_overlays SET[\s\S]*?WHERE id = \? AND user_id = \?/)
    expect(route).toMatch(/DELETE FROM map_overlays WHERE id = \? AND user_id = \?/)
    expect(route).toMatch(/INSERT INTO map_overlays \(user_id,/)
    expect(db).toMatch(/CREATE TABLE IF NOT EXISTS map_overlays/)
  })

  it('E3 上传按魔数识别类型，不信任扩展名/客户端 MIME', () => {
    expect(route).toContain('export function sniffImage')
    expect(route).toContain('0x89')
    expect(route).not.toMatch(/req\.file\.mimetype\s*===/)
  })
})

describe('F. 上传即配准（v1.13.540：四角坐标随上传提交）', () => {
  const BOUNDS = { north: 31.874901, south: 31.745085, east: 120.124345, west: 119.824834 }

  it('F1 上传时带合法四至 ⇒ 201 即 hasBounds:true、visible:true，一次请求完成配准', async () => {
    const U = await makeUser('f1')
    const r = await upload(U.token, PNG_BYTES, { filename: 'cz.png', name: '常州热力', fields: BOUNDS })
    expect(r.status).toBe(201)
    const d = (await r.json()).data
    expect(d.hasBounds).toBe(true)
    expect(d.visible).toBe(true)
    expect(d.north).toBeCloseTo(BOUNDS.north, 6)
    expect(d.south).toBeCloseTo(BOUNDS.south, 6)
    expect(d.east).toBeCloseTo(BOUNDS.east, 6)
    expect(d.west).toBeCloseTo(BOUNDS.west, 6)
    const l = await list(U.token)
    expect(l.data[0].hasBounds).toBe(true)
  })

  it('F2 上传带非法四至 ⇒ 400，且不落盘、不建行（校验必须在写盘前）', async () => {
    const U = await makeUser('f2')
    const before = filesInDir().length
    const bad = { north: 30, south: 31, east: 120, west: 119 } // 北 < 南
    const r = await upload(U.token, PNG_BYTES, { filename: 'bad.png', name: '坏四至', fields: bad })
    expect(r.status).toBe(400)
    expect((await r.json()).message).toContain('北纬')
    expect(filesInDir().length).toBe(before)
    expect((await list(U.token)).data.length).toBe(0)

    const partial = await upload(U.token, PNG_BYTES, { filename: 'bad2.png', name: '只给北', fields: { north: 31.5 } })
    expect(partial.status).toBe(400)
    expect(filesInDir().length).toBe(before)
  })
})

describe('G. 每账号总容量上限（v1.13.543）', () => {
  it('G1 超过总容量上限被拒 400（不落盘、不建行）；删除旧图后可再传', async () => {
    const U = await makeUser('quota')
    const chunk = Buffer.alloc(600 * 1024, 7)
    PNG_BYTES.copy(chunk, 0) // 600KB 伪造 PNG（魔数正确即可过 sniffImage）

    const r1 = await upload(U.token, chunk, { filename: 'a.png', name: '大图A' })
    expect(r1.status).toBe(201)
    const id1 = (await r1.json()).data.id
    expect((await list(U.token)).data[0].size).toBe(chunk.length)

    const filesBefore = filesInDir().length
    const r2 = await upload(U.token, chunk, { filename: 'b.png', name: '大图B' })
    expect(r2.status).toBe(400)
    const msg = (await r2.json()).message
    expect(msg).toContain('存储空间不足')
    expect(filesInDir().length).toBe(filesBefore)
    expect((await list(U.token)).data.length).toBe(1)

    expect((await del(U.token, id1)).status).toBe(200)
    const r3 = await upload(U.token, chunk, { filename: 'b2.png', name: '大图B2' })
    expect(r3.status).toBe(201)
    expect((await list(U.token)).data[0].size).toBe(chunk.length)
  })
})
