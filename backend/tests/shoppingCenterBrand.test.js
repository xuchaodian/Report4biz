/**
 * 购物中心 brand 字段 —— v1.13.497
 *
 * 需求：202612 期 CSV 新增购物中心自身品牌（万达/吾悦/华润万象系…），
 *      入库并按 store_code 回填；页面列表不显示，v1.13.498 起地图按 brand 显示品牌 logo。
 *
 * 守卫点：
 *   A. 新库 / 存量库都要有 brand 列（⛔ 静默丢字段）
 *   B. 导入能读 brand；light 带 brand（地图 logo 渲染依赖），分页/导出也带；列表不显示靠表格列白名单
 *   C. 手工新增/编辑不会把 brand 冲掉（⛔ 老表单没这个字段 ⇒ UPDATE 覆盖成空）
 *   D. 回填按 store_code 精确匹配、幂等、只改 brand；非管理员 403
 *   E. 前端列表模板不得出现 brand 列（需求硬约束，⛔ 以后「顺手加上」）
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const tmpDb = path.join(os.tmpdir(), `r4b-sc-brand-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let db, server, base, adminToken, userToken

const HDR = 'id,name,store_category,city,district,trade_area,address,stars,comments,comments_202606,comments_202512,comments_202506,open_time,area_wan,floor,rank_info,brand,latitude,longitude'
const rowBrand = 'sc_a,万达广场甲,商场,上海市,浦东新区,陆家嘴,世纪大道1号,4.5,100,90,80,70,2015-01-01,12.5,-1层至5层,榜单1,万达广场,31.2304,121.4737'
const rowEmptyBrand = 'sc_b,乙商场,商场,广州市,天河区,天河路,天河路2号,4.2,50,40,30,20,2018-06-01,8.8,-2层至6层,,暂无,23.1291,113.2644'

function csvBody(rows) { return [HDR, ...rows].join('\n') }

async function upload(endpoint, content, token) {
  const fd = new FormData()
  fd.append('file', new Blob([content], { type: 'text/csv' }), 'brand.csv')
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(base + endpoint, { method: 'POST', headers, body: fd })
  let body = null
  try { body = await res.json() } catch { body = null }
  return { status: res.status, body }
}

async function get(p) {
  const res = await fetch(base + p, { headers: { Authorization: `Bearer ${adminToken}` } })
  return { status: res.status, body: await res.json().catch(() => null) }
}

beforeAll(async () => {
  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  const { signToken } = await import('../src/utils/tokenAuth.js')

  const uid = db.prepare(`INSERT INTO users (username, email, password, role) VALUES ('brand_admin', 'ba@test.local', 'x', 'admin')`).run().lastInsertRowid
  const uid2 = db.prepare(`INSERT INTO users (username, email, password, role) VALUES ('brand_user', 'bu@test.local', 'x', 'user')`).run().lastInsertRowid
  adminToken = signToken({ id: uid, username: 'brand_admin', role: 'admin', token_version: 0 })
  userToken = signToken({ id: uid2, username: 'brand_user', role: 'user', token_version: 0 })

  const express = (await import('express')).default
  const router = (await import('../src/routes/shopping-centers.js')).default
  const app = express()
  app.use(express.json())
  app.use('/api/shopping-centers', router)
  server = http.createServer(app)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r))
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
})

describe('A. 表结构', () => {
  it('A1 新建库直接带 brand 列', () => {
    const cols = db.exec('PRAGMA table_info(shopping_centers)')[0].values.map(v => v[1])
    expect(cols).toContain('brand')
  })
})

describe('B. 导入与读取', () => {
  it('B1 CSV brand 落库；「暂无」折为空串；商场仍映射为购物中心', async () => {
    const r = await upload('/api/shopping-centers/import-replace', csvBody([rowBrand, rowEmptyBrand]), adminToken)
    expect(r.status).toBe(200)
    expect(r.body.count).toBe(2)
    const a = db.prepare('SELECT * FROM shopping_centers WHERE store_code = ?').get('sc_a')
    const b = db.prepare('SELECT * FROM shopping_centers WHERE store_code = ?').get('sc_b')
    expect(a.brand).toBe('万达广场')
    expect(a.store_category).toBe('购物中心')
    expect(b.brand).toBe('')
  })

  it('B2 light 接口带 brand（v1.13.498 地图 logo 渲染依赖；列表不展示另由表格列保证）', async () => {
    const r = await get('/api/shopping-centers?fields=light')
    expect(r.status).toBe(200)
    expect(Object.keys(r.body.shoppingCenters[0])).toContain('brand')
    expect(r.body.shoppingCenters.find(x => x.store_code === 'sc_a').brand).toBe('万达广场')
  })

  it('B3 分页 / 导出仍可取到 brand（数据层完整）', async () => {
    const page = await get('/api/shopping-centers?page=1&pageSize=20')
    expect(page.body.data.find(x => x.store_code === 'sc_a').brand).toBe('万达广场')
    const exp = await get('/api/shopping-centers/export')
    expect(exp.body.data.find(x => x.store_code === 'sc_a').brand).toBe('万达广场')
  })
})

describe('C. 手工增删改不丢 brand', () => {
  it('C1 PUT 不带 brand 时保留原值；带 brand 时按新值写入', async () => {
    const id = db.prepare('SELECT id FROM shopping_centers WHERE store_code = ?').get('sc_a').id
    const keep = await fetch(base + `/api/shopping-centers/${id}`, {
      method: 'PUT', headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '万达广场甲（改名）' }),
    })
    expect(keep.status).toBe(200)
    expect(db.prepare('SELECT brand FROM shopping_centers WHERE id = ?').get(id).brand).toBe('万达广场')

    const change = await fetch(base + `/api/shopping-centers/${id}`, {
      method: 'PUT', headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ brand: '华润万象系' }),
    })
    expect(change.status).toBe(200)
    expect((await change.json()).shoppingCenter.brand).toBe('华润万象系')
  })
})

describe('D. 按 store_code 回填', () => {
  const backfillCsv = [
    'id,brand',
    'sc_a,万达广场',
    'sc_b,吾悦广场',
    'sc_not_exist,宝龙系',
    'sc_empty,',
  ].join('\n')

  it('D1 非管理员 403', async () => {
    const r = await upload('/api/shopping-centers/backfill-brand', backfillCsv, userToken)
    expect(r.status).toBe(403)
  })

  it('D2 仅匹配行被 UPDATE，未匹配跳过；重复执行幂等', async () => {
    const r1 = await upload('/api/shopping-centers/backfill-brand', backfillCsv, adminToken)
    expect(r1.status).toBe(200)
    expect(r1.body.fileBrands).toBe(3)
    expect(r1.body.matched).toBe(2)
    expect(r1.body.missing).toBe(1)
    expect(r1.body.missingSamples).toEqual(['sc_not_exist'])
    expect(db.prepare('SELECT brand FROM shopping_centers WHERE store_code = ?').get('sc_a').brand).toBe('万达广场')
    expect(db.prepare('SELECT brand FROM shopping_centers WHERE store_code = ?').get('sc_b').brand).toBe('吾悦广场')

    const r2 = await upload('/api/shopping-centers/backfill-brand', backfillCsv, adminToken)
    expect(r2.status).toBe(200)
    expect(r2.body.matched).toBe(2)
  })

  it('D3 CSV 无 brand 值 ⇒ 400，且已有数据不变', async () => {
    const r = await upload('/api/shopping-centers/backfill-brand', 'id,brand\nsc_a,\n', adminToken)
    expect(r.status).toBe(400)
    expect(db.prepare('SELECT brand FROM shopping_centers WHERE store_code = ?').get('sc_a').brand).toBe('万达广场')
  })
})

describe('E. 前端展示约束', () => {
  it('E1 购物中心列表模板不得新增 brand 列', () => {
    const view = fs.readFileSync(fileURLToPath(new URL('../../frontend/src/views/ShoppingCenterView.vue', import.meta.url)), 'utf8')
    const tpl = view.slice(0, view.indexOf('<script setup>'))
    expect(tpl).not.toMatch(/<el-table-column[^>]*\bprop="brand"/)
  })
})
