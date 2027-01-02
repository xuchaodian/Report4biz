/**
 * 平台热力图层（v1.13.544）后端接口测试
 *
 * 覆盖：
 *   A 鉴权与可见范围：未登录 401；非 Zensho 用户列表为空/读图 404；Zensho 成员/owner 与 admin 地图端同口径（仅上架、无 admin 字段）；admin 接口仅 admin
 *   B 导入校验：合法 WebP/PNG 入库落盘；伪造/非图/坏 meta/坏四至全部 400 且不落盘（无孤儿文件）
 *   C 覆盖式导入：同一城市重导 ⇒ 覆盖旧行（行数不变）、删旧文件、更新期数且重新上架
 *   D 上下架 / 删除：PATCH visible 生效；DELETE 删行删文件；重复删除 404
 *   E 源码红线：data/heatmaps（⛔ /uploads/）、requireAdmin、组级 authenticate、app 已换挂 /api/heatmaps
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDb = path.join(os.tmpdir(), `r4b-heatmap-${process.pid}-${Date.now()}.db`)
const tmpDir = path.join(os.tmpdir(), `r4b-heatmap-files-${process.pid}-${Date.now()}`)
process.env.R4B_DB_PATH = tmpDb
process.env.R4B_HEATMAP_DIR = tmpDir
process.env.R4B_HEATMAP_ORG_NAME = '泉膳中国'

// 最小可用样本（只需魔数正确；接口按字节原样回传）
const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('r4b-heatmap-test-png-body')
])
const WEBP_BYTES = Buffer.concat([
  Buffer.from('RIFF'), Buffer.from([36, 0, 0, 0]), Buffer.from('WEBP'),
  Buffer.from('VP8 r4b-heatmap-test-webp-body')
])

let express, server, base, seq = 0
let db
let adminToken
let zOwner, zMember, outsider
let zOwnerId, zMemberId
let firstId
const uniq = () => `t_hm_${process.pid}_${++seq}`

const mkMeta = (over = {}) => ({
  cityName: '常州市',
  province: '江苏省',
  period: '2027-01',
  cols: 3,
  rows: 5,
  tileCount: 15,
  width: 4096,
  height: 2084,
  bounds: { north: 32.0, south: 31.6, east: 120.2, west: 119.7 },
  opacity: 0.85,
  ...over
})

async function login(username, password) {
  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  })
  const d = await r.json()
  return d.token || (d.data || {}).token
}

async function makeUser(tag = 'u') {
  const name = `${uniq()}_${tag}`
  const pwd = 'Pw123456'
  const r = await fetch(`${base}/api/users`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: name, email: `${name}@t.local`, password: pwd, role: 'user' })
  })
  expect(r.status).toBe(201)
  const row = db.prepare('SELECT id FROM users WHERE username = ?').get(name)
  const token = await login(name, pwd)
  expect(token).toBeTruthy()
  return { id: row.id, name, token }
}

const auth = (t) => ({ Authorization: `Bearer ${t}` })

function importLayer(token, buf = WEBP_BYTES, metaObj = mkMeta(), { filename = 'heat.webp', type = 'image/webp' } = {}) {
  const fd = new FormData()
  fd.append('image', new Blob([buf], { type }), filename)
  fd.append('meta', typeof metaObj === 'string' ? metaObj : JSON.stringify(metaObj))
  return fetch(`${base}/api/heatmaps/admin/import`, {
    method: 'POST',
    headers: token ? auth(token) : {},
    body: fd
  })
}
const list = (token) => fetch(`${base}/api/heatmaps`, { headers: token ? auth(token) : {} })
const adminList = (token) => fetch(`${base}/api/heatmaps/admin/list`, { headers: token ? auth(token) : {} })
const getImage = (token, id) => fetch(`${base}/api/heatmaps/${id}/image`, token ? { headers: auth(token) } : {})
const patchLayer = (token, id, body) => fetch(`${base}/api/heatmaps/admin/${id}`, {
  method: 'PATCH', headers: { ...auth(token), 'Content-Type': 'application/json' }, body: JSON.stringify(body)
})
const delLayer = (token, id) => fetch(`${base}/api/heatmaps/admin/${id}`, { method: 'DELETE', headers: auth(token) })
const filesInDir = () => (fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir) : [])

beforeAll(async () => {
  express = (await import('express')).default
  const { getDb } = await import('../src/models/database.js')
  db = getDb()
  const authRouter = (await import('../src/routes/auth.js')).default
  const usersRouter = (await import('../src/routes/users.js')).default
  const heatmapRouter = (await import('../src/routes/heatmaps.js')).default

  const app = express()
  app.use(express.json())
  app.use('/api/auth', authRouter)
  app.use('/api/users', usersRouter)
  app.use('/api/heatmaps', heatmapRouter)
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}`

  adminToken = await login('admin', 'admin123')
  if (!adminToken) throw new Error('前置失败：默认 admin 未种入')

  zOwner = await makeUser('zowner')
  zMember = await makeUser('zmember')
  outsider = await makeUser('outsider')

  // 泉膳中国 集团：owner + 成员（成员表只放成员，owner 读 organizations.owner_user_id）
  const org = db.prepare('INSERT INTO organizations (name, owner_user_id) VALUES (?, ?)').run('泉膳中国', zOwner.id)
  db.prepare('INSERT INTO org_members (org_id, user_id, member_role, can_receive, allow_group_pull) VALUES (?, ?, ?, 1, 1)').run(org.lastInsertRowid, zMember.id)
  zOwnerId = zOwner.id
  zMemberId = zMember.id
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  try { fs.rmSync(tmpDb, { force: true }) } catch (e) { /* 忽略 */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch (e) { /* 忽略 */ }
})

describe('A. 鉴权与可见范围', () => {
  it('A1 未登录：列表/读图/admin 接口全部 401，且导入不落盘', async () => {
    const before = filesInDir().length
    expect((await list(null)).status).toBe(401)
    expect((await adminList(null)).status).toBe(401)
    expect((await getImage(null, 1)).status).toBe(401)
    expect((await importLayer(null)).status).toBe(401)
    expect((await patchLayer(null, 1, { visible: false })).status).toBe(401)
    expect((await delLayer(null, 1)).status).toBe(401)
    expect(filesInDir().length).toBe(before)
  })

  it('A2 非管理员不能调用 admin 接口（403）', async () => {
    for (const t of [zOwner.token, outsider.token]) {
      expect((await adminList(t)).status).toBe(403)
      expect((await importLayer(t)).status).toBe(403)
      expect((await patchLayer(t, 1, { visible: false })).status).toBe(403)
      expect((await delLayer(t, 1)).status).toBe(403)
    }
  })

  it('A3 导入成功（admin）→ Zensho 成员/owner 可列；非 Zensho 返回空列表', async () => {
    const r = await importLayer(adminToken)
    expect(r.status).toBe(201)
    const j = await r.json()
    expect(j.success).toBe(true)
    expect(j.replaced).toBe(false)
    expect(j.layer.cityName).toBe('常州市')
    expect(j.layer.bounds.north).toBe(32.0)
    expect(j.layer.visible).toBe(true)
    firstId = j.layer.id

    const m = await (await list(zMember.token)).json()
    expect(m.success).toBe(true)
    expect(m.layers.length).toBe(1)
    expect(m.layers[0].cityName).toBe('常州市')
    // 普通用户列表不应泄露 admin 字段
    expect(m.layers[0].visible).toBeUndefined()

    const o = await (await list(zOwner.token)).json()
    expect(o.layers.length).toBe(1)

    const out = await (await list(outsider.token)).json()
    expect(out.success).toBe(true)
    expect(out.layers).toEqual([])

    // v1.13.546：admin 在用户端与 Zensho 完全同口径（仅上架、不泄露 admin 字段）
    const am = await (await list(adminToken)).json()
    expect(am.success).toBe(true)
    expect(am.layers).toEqual(m.layers)

    const a = await (await adminList(adminToken)).json()
    expect(a.layers.length).toBe(1)
    expect(a.layers[0].visible).toBe(true)
    expect(typeof a.totalBytes).toBe('number')
    expect(a.totalBytes).toBeGreaterThan(0)
  })

  it('A4 读图：Zensho 成员/owner/admin 200 且字节一致；非 Zensho 404', async () => {
    for (const t of [zMember.token, zOwner.token, adminToken]) {
      const r = await getImage(t, firstId)
      expect(r.status).toBe(200)
      expect(r.headers.get('content-type')).toContain('image/webp')
      expect(r.headers.get('cache-control')).toContain('private')
      expect(r.headers.get('cache-control')).toContain('no-cache')
      expect(r.headers.get('x-content-type-options')).toBe('nosniff')
      const buf = Buffer.from(await r.arrayBuffer())
      expect(buf.equals(WEBP_BYTES)).toBe(true)
    }
    expect((await getImage(outsider.token, firstId)).status).toBe(404)
  })
})

describe('B. 导入校验（写盘前拦截，不留孤儿文件）', () => {
  const count = () => filesInDir().length

  it('B1 合法 PNG 可导入（另一城市）', async () => {
    const r = await importLayer(adminToken, PNG_BYTES, mkMeta({ cityName: '无锡市', cols: 3, rows: 3, tileCount: 9, bounds: { north: 32.0, south: 31.4, east: 120.6, west: 120.0 } }), { filename: 'a.png', type: 'image/png' })
    expect(r.status).toBe(201)
    const j = await r.json()
    expect(j.layer.cityName).toBe('无锡市')
    expect(filesInDir().some((f) => f.endsWith('.png'))).toBe(true)
    // 清理，避免影响后续计数断言（走 admin DELETE 正常路径）
    expect((await delLayer(adminToken, j.layer.id)).status).toBe(200)
  })

  it('B2 非图片/伪造魔数 → 400 不落盘', async () => {
    const before = count()
    const fake = Buffer.from('RIFFxxxxxxxxNOPE-not-webp')
    expect((await importLayer(adminToken, fake)).status).toBe(400)
    expect((await importLayer(adminToken, Buffer.from('hello world, not an image'))).status).toBe(400)
    expect(count()).toBe(before)
  })

  it('B3 meta 不合法（缺/非 JSON/缺城市/非奇数网格/坏四至）→ 400 不落盘', async () => {
    const before = count()
    const bads = [
      '',
      '{not json',
      mkMeta({ cityName: '' }),
      mkMeta({ cols: 2 }),
      mkMeta({ rows: 4 }),
      mkMeta({ bounds: { north: 31.0, south: 32.0, east: 120.2, west: 119.7 } }),
      mkMeta({ bounds: { north: 32.0, south: 31.6, east: 119.7, west: 120.2 } }),
      mkMeta({ bounds: { north: 190, south: 31.6, east: 120.2, west: 119.7 } }),
      mkMeta({ bounds: {} })
    ]
    for (const b of bads) {
      const r = await importLayer(adminToken, WEBP_BYTES, b)
      expect(r.status, JSON.stringify(b).slice(0, 60)).toBe(400)
    }
    expect(count()).toBe(before)
  })
})

describe('C. 覆盖式导入（一城一行，只留最新一期）', () => {
  it('C1 同城市重导 → replaced=true、行数不变、旧文件被删、期数更新、重新上架', async () => {
    // 先把常州下架，验证重导会重新上架
    expect((await patchLayer(adminToken, firstId, { visible: false })).status).toBe(200)
    const oldKey = db.prepare('SELECT file_key FROM heatmap_layers WHERE id = ?').get(firstId).file_key
    expect(filesInDir()).toContain(oldKey)

    const r = await importLayer(adminToken, PNG_BYTES, mkMeta({ period: '2027-03', cols: 3, rows: 3, tileCount: 9 }), { filename: 'b.png', type: 'image/png' })
    expect(r.status).toBe(200)
    const j = await r.json()
    expect(j.replaced).toBe(true)
    expect(j.layer.id).toBe(firstId)
    expect(j.layer.period).toBe('2027-03')
    expect(j.layer.visible).toBe(true)

    const rows = db.prepare('SELECT * FROM heatmap_layers WHERE city_name = ?').all('常州市')
    expect(rows.length).toBe(1)
    expect(rows[0].period).toBe('2027-03')
    expect(rows[0].file_key).not.toBe(oldKey)
    expect(filesInDir()).not.toContain(oldKey)
    expect(filesInDir()).toContain(rows[0].file_key)
  })

  it('C2 不同城市各占一行', async () => {
    const r = await importLayer(adminToken, WEBP_BYTES, mkMeta({ cityName: '苏州市', bounds: { north: 32.0, south: 31.2, east: 121.0, west: 120.2 } }))
    expect(r.status).toBe(201)
    const all = db.prepare('SELECT city_name FROM heatmap_layers ORDER BY city_name').all().map((x) => x.city_name)
    expect(all).toEqual(['常州市', '苏州市'])
  })
})

describe('D. 上架/下架 与 删除', () => {
  it('D1 下架：成员与 admin 用户端都看不到、读图均 404；管理页仍可见；非法 patch 400/404', async () => {
    expect((await patchLayer(adminToken, firstId, { visible: false })).status).toBe(200)
    const m = await (await list(zMember.token)).json()
    expect(m.layers.some((x) => x.id === firstId)).toBe(false)
    expect((await getImage(zMember.token, firstId)).status).toBe(404)
    expect((await getImage(adminToken, firstId)).status).toBe(404)
    const am = await (await list(adminToken)).json()
    expect(am.layers).toEqual(m.layers)

    const a = await (await adminList(adminToken)).json()
    expect(a.layers.find((x) => x.id === firstId).visible).toBe(false)

    expect((await patchLayer(adminToken, firstId, {})).status).toBe(400)
    expect((await patchLayer(adminToken, 999999, { visible: true })).status).toBe(404)

    // 恢复上架
    expect((await patchLayer(adminToken, firstId, { visible: true })).status).toBe(200)
    const m2 = await (await list(zMember.token)).json()
    expect(m2.layers.some((x) => x.id === firstId)).toBe(true)
  })

  it('D2 删除：删行 + 删文件；再删 404', async () => {
    const row = db.prepare('SELECT * FROM heatmap_layers WHERE id = ?').get(firstId)
    expect(filesInDir()).toContain(row.file_key)
    const r = await delLayer(adminToken, firstId)
    expect(r.status).toBe(200)
    expect(db.prepare('SELECT 1 AS ok FROM heatmap_layers WHERE id = ?').get(firstId)).toBeUndefined()
    expect(filesInDir()).not.toContain(row.file_key)
    expect((await delLayer(adminToken, firstId)).status).toBe(404)
  })
})

describe('E. 源码红线（守卫）', () => {
  const route = fs.readFileSync(new URL('../src/routes/heatmaps.js', import.meta.url), 'utf8')
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8')
  const dbSrc = fs.readFileSync(new URL('../src/models/database.js', import.meta.url), 'utf8')

  it('E1 路由整组 authenticate；admin 接口逐个 requireAdmin', () => {
    expect(route).toMatch(/router\.use\(authenticate\)/)
    expect(route).toMatch(/router\.get\('\/admin\/list', requireAdmin/)
    expect(route).toMatch(/router\.post\('\/admin\/import', requireAdmin/)
    expect(route).toMatch(/router\.patch\('\/admin\/:id', requireAdmin/)
    expect(route).toMatch(/router\.delete\('\/admin\/:id', requireAdmin/)
  })

  it('E2 文件落 data/heatmaps（⛔ uploads 公开目录）；路由内无 express.static', () => {
    expect(route).toMatch(/data\/heatmaps/)
    expect(route).not.toMatch(/['"]uploads['"]/)
    expect(route).not.toMatch(/express\.static/)
    // 读图只经鉴权接口，先判可见者
    expect(route).toMatch(/router\.get\('\/:id\/image'/)
    expect(route).toMatch(/isHeatmapViewer\(db, req\.user\)/)
  })

  it('E3 app.js 已挂载 /api/heatmaps 并移除旧 /api/map-overlays', () => {
    expect(app).toMatch(/app\.use\('\/api\/heatmaps', heatmapRoutes\)/)
    expect(app).not.toMatch(/\/api\/map-overlays/)
    expect(app).not.toMatch(/mapOverlays\.js/)
  })

  it('E4 database.js 建 heatmap_layers 表与城市唯一索引', () => {
    expect(dbSrc).toMatch(/CREATE TABLE IF NOT EXISTS heatmap_layers/)
    expect(dbSrc).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS idx_heatmap_layers_city ON heatmap_layers\(city_name\)/)
  })

  it('E5 用户端 admin 与 Zensho 同口径（仅 visible=1、无 admin 例外字段）', () => {
    expect(route).toMatch(/SELECT \* FROM heatmap_layers WHERE visible = 1 ORDER BY city_name/)
    expect(route).not.toMatch(/req\.user\.role !== 'admin'/)
    expect(route).not.toMatch(/serialize\(r, \{ admin \}\)/)
  })
})
