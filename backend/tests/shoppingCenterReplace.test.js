/**
 * 购物中心「替换式导入」—— v1.13.479
 *
 * 这一批的风险不在代码长短，而在「删全表」这个动作本身，所以断言围绕**不可逆性**：
 *   A. 新列必须真的存在（否则导入静默丢字段，用户看不到报错）
 *   B. 替换 = 旧全删 + 新全进，且 deleted 数要如实返回（前端要显示「已删除 N 条」）
 *   C. 备份表必须与旧数据逐字段一致 —— 这是唯一的后悔药，不能只建表不填数
 *   D. 坐标越界的行必须被跳过并计数，⛔ 不能静默入库（否则地图上出现南极的点）
 *   E. 失败必须整体回滚 —— ⛔ 不允许「删了但没导进去」
 *   F. 非管理员 403、空文件 400
 *   G. 追加式 /import 语义不能被这次改动带坏（老接口仍不清空）
 *   H. 中文表头（202606 期）仍能导入 —— 数据源换格式时不能要求人工改名
 *   I. fields=light 只给 9 列、tradeArea 可筛、filterOptions 不返回 8000 个商圈
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'

const tmpDb = path.join(os.tmpdir(), `r4b-sc-replace-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let db, server, base, adminToken, userToken

const HDR = 'store_code,name,store_category,city,district,trade_area,address,stars,comments,comments_202606,comments_202512,comments_202506,open_time,area_wan,floor,rank_info,latitude,longitude'

const rowA = 'sc_a,甲商场,商场,上海市,浦东新区,陆家嘴,世纪大道1号,4.5,100,90,80,70,2015-01-01,12.5,-1层至5层,浦东榜单·第1名,31.2304,121.4737'
const rowB = 'sc_b,乙商场,购物中心,广州市,天河区,天河路,天河路2号,4.2,50,40,30,20,2018-06-01,8.8,-2层至6层,,23.1291,113.2644'
const rowBadCoord = 'sc_c,丙商场,商场,上海市,黄浦区,外滩,南京路3号,4.0,10,9,8,7,,,,,-72.419668,81.524844'
const rowNoName = 'sc_d,,商场,上海市,静安区,南京西路,南京西路4号,4.0,10,9,8,7,,,,,31.22,121.45'

function csvBody(rows) {
  return [HDR, ...rows].join('\n')
}

async function upload(endpoint, content, token) {
  const fd = new FormData()
  fd.append('file', new Blob([content], { type: 'text/csv' }), 'test.csv')
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(base + endpoint, { method: 'POST', headers, body: fd })
  let body = null
  try { body = await res.json() } catch { body = null }
  return { status: res.status, body }
}

async function get(p, token = adminToken) {
  const res = await fetch(base + p, { headers: { Authorization: `Bearer ${token}` } })
  let body = null
  try { body = await res.json() } catch { body = null }
  return { status: res.status, body }
}

function reset() {
  db.exec('DROP TABLE IF EXISTS shopping_centers_bak_prev')
  db.prepare('DELETE FROM shopping_centers').run()
}

function seedOld(n) {
  const ins = db.prepare(
    `INSERT INTO shopping_centers (user_id, store_code, name, store_category, city, district, address, latitude, longitude)
     VALUES (1, ?, ?, '购物中心', '上海市', '黄浦区', '旧路', 31.2, 121.4)`
  )
  for (let i = 0; i < n; i += 1) ins.run(`old_${i}`, `旧商场${i}`)
}

beforeAll(async () => {
  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  const { signToken } = await import('../src/utils/tokenAuth.js')

  const uid = db.prepare(`INSERT INTO users (username, email, password, role) VALUES ('sc_admin', 'sca@test.local', 'x', 'admin')`).run().lastInsertRowid
  const uid2 = db.prepare(`INSERT INTO users (username, email, password, role) VALUES ('sc_user', 'scu@test.local', 'x', 'user')`).run().lastInsertRowid
  adminToken = signToken({ id: uid, username: 'sc_admin', role: 'admin', token_version: 0 })
  userToken = signToken({ id: uid2, username: 'sc_user', role: 'user', token_version: 0 })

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
  it('A1 7 个新列都存在', () => {
    const cols = db.exec('PRAGMA table_info(shopping_centers)')[0].values.map(v => v[1])
    for (const c of ['trade_area', 'comments_202606', 'comments_202512', 'comments_202506', 'open_time', 'area_wan', 'floor']) {
      expect(cols, `缺列 ${c}`).toContain(c)
    }
  })
})

describe('B. 替换式导入', () => {
  it('B1 旧 3 条全删、新 2 条入库、越界行被跳过', async () => {
    reset()
    seedOld(3)
    const r = await upload('/api/shopping-centers/import-replace', csvBody([rowA, rowB, rowBadCoord]), adminToken)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.count).toBe(2)
    expect(r.body.replaced).toBe(3)
    expect(r.body.skipped).toBe(1)
    expect(r.body.skippedSamples[0].reason).toBe('coord_out_of_china')
    expect(db.prepare('SELECT COUNT(*) c FROM shopping_centers').get().c).toBe(2)
  })

  it('B2 新字段原样落库，且「商场」映射为「购物中心」', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([rowA]), adminToken)
    const r = db.prepare('SELECT * FROM shopping_centers WHERE store_code = ?').get('sc_a')
    expect(r.name).toBe('甲商场')
    expect(r.store_category).toBe('购物中心')
    expect(r.trade_area).toBe('陆家嘴')
    expect(r.area_wan).toBe(12.5)
    expect(r.floor).toBe('-1层至5层')
    expect(r.open_time).toBe('2015-01-01')
    expect(r.comments).toBe(100)
    expect(r.comments_202606).toBe(90)
    expect(r.comments_202512).toBe(80)
    expect(r.comments_202506).toBe(70)
    expect(r.latitude).toBeCloseTo(31.2304, 3)
  })

  it('B3 空名称行被跳过，不算有效行', async () => {
    reset()
    const r = await upload('/api/shopping-centers/import-replace', csvBody([rowA, rowNoName]), adminToken)
    expect(r.body.count).toBe(1)
    expect(r.body.skipped).toBe(1)
    expect(r.body.skippedSamples.some(s => s.reason === 'missing_name')).toBe(true)
  })

  it('B4 全部无效 ⇒ 400，且旧数据不被删（⛔ 不能先删再校验）', async () => {
    reset()
    seedOld(2)
    const r = await upload('/api/shopping-centers/import-replace', csvBody([rowBadCoord, rowNoName]), adminToken)
    expect(r.status).toBe(400)
    expect(db.prepare('SELECT COUNT(*) c FROM shopping_centers').get().c).toBe(2)
  })
})

describe('C. 备份表（唯一的后悔药）', () => {
  it('C1 备份表存在，行数与旧数据一致，字段值逐项相等', async () => {
    reset()
    seedOld(3)
    const before = db.prepare('SELECT * FROM shopping_centers ORDER BY id').all()
    const r = await upload('/api/shopping-centers/import-replace', csvBody([rowA]), adminToken)
    expect(r.body.backupTable).toBe('shopping_centers_bak_prev')

    const bak = db.prepare('SELECT * FROM shopping_centers_bak_prev ORDER BY id').all()
    expect(bak.length).toBe(3)
    expect(bak.map(x => x.store_code)).toEqual(before.map(x => x.store_code))
    expect(bak.map(x => x.name)).toEqual(before.map(x => x.name))
    expect(bak[0].city).toBe('上海市')
  })

  it('C2 二次替换时备份表被覆盖为「上一次替换前」的状态，不会无限膨胀', async () => {
    reset()
    seedOld(2)
    await upload('/api/shopping-centers/import-replace', csvBody([rowA, rowB]), adminToken)
    await upload('/api/shopping-centers/import-replace', csvBody([rowB]), adminToken)
    const bak = db.prepare('SELECT * FROM shopping_centers_bak_prev').all()
    expect(bak.length).toBe(2)              // 第一次导入的 2 条
    expect(bak.map(x => x.store_code).sort()).toEqual(['sc_a', 'sc_b'])
    expect(db.prepare('SELECT COUNT(*) c FROM shopping_centers').get().c).toBe(1)
  })
})

describe('D. 权限与边界', () => {
  it('D1 普通用户 403，且未删任何数据', async () => {
    reset()
    seedOld(2)
    const r = await upload('/api/shopping-centers/import-replace', csvBody([rowA]), userToken)
    expect(r.status).toBe(403)
    expect(db.prepare('SELECT COUNT(*) c FROM shopping_centers').get().c).toBe(2)
  })

  it('D2 只有表头 ⇒ 400', async () => {
    reset()
    const r = await upload('/api/shopping-centers/import-replace', HDR, adminToken)
    expect(r.status).toBe(400)
  })
})

describe('E. 追加式 /import 语义不变', () => {
  it('E1 追加不清空：旧 2 条 + 新 1 条 = 3 条', async () => {
    reset()
    seedOld(2)
    const r = await upload('/api/shopping-centers/import', csvBody([rowA]), adminToken)
    expect(r.status).toBe(200)
    expect(r.body.count).toBe(1)
    expect(db.prepare('SELECT COUNT(*) c FROM shopping_centers').get().c).toBe(3)
  })
})

describe('F. 旧格式兼容', () => {
  it('F1 中文表头（202606 期）仍能导入', async () => {
    reset()
    const cn = [
      '点评ID,店名,分类,城市,区县,商圈,地址,星级,评论数,纬度,经度',
      'cn_1,中文头商场,商场,上海,浦东新区,陆家嘴,某路9号,4.1,25,31.23,121.47',
    ].join('\n')
    const r = await upload('/api/shopping-centers/import-replace', cn, adminToken)
    expect(r.status).toBe(200)
    expect(r.body.count).toBe(1)
    const row = db.prepare('SELECT * FROM shopping_centers WHERE store_code = ?').get('cn_1')
    expect(row.name).toBe('中文头商场')
    expect(row.city).toBe('上海')          // ⚠️ 后端不做城市归一，靠清洗脚本
    // 未归一城市必须给出警告，而不是静默入库
    expect(r.body.warnings.some(w => w.includes('行政区后缀'))).toBe(true)
  })
})

describe('G. 读取端', () => {
  it('G1 fields=light 只返回 9 列', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([rowA, rowB]), adminToken)
    const r = await get('/api/shopping-centers?fields=light')
    expect(r.status).toBe(200)
    const keys = Object.keys(r.body.shoppingCenters[0]).sort()
    expect(keys).toEqual(['city', 'comments', 'district', 'id', 'latitude', 'longitude', 'name', 'stars', 'store_category'].sort())
  })

  it('G2 tradeArea 可筛选', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([rowA, rowB]), adminToken)
    const r = await get('/api/shopping-centers?page=1&pageSize=20&tradeArea=' + encodeURIComponent('陆家嘴'))
    expect(r.status).toBe(200)
    expect(r.body.total).toBe(1)
    expect(r.body.data[0].name).toBe('甲商场')
  })

  it('G3 filterOptions 带 tradeArea，且最多 300 个', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([rowA, rowB]), adminToken)
    const r = await get('/api/shopping-centers?page=1&pageSize=20')
    expect(Array.isArray(r.body.filterOptions.tradeArea)).toBe(true)
    expect(r.body.filterOptions.tradeArea.length).toBeLessThanOrEqual(300)
    expect(r.body.filterOptions.tradeArea).toContain('陆家嘴')
  })
})

describe('H. 路由顺序（v1.13.479 顺带修复）', () => {
  // 背景：这两个端点原本都定义在 /:id **之后**，被 Express 当成 id 吞掉：
  //   GET  /export     → SELECT WHERE id='export' ⇒ 空 ⇒ 404「购物中心不存在」
  //   DELETE /clear-all → DELETE WHERE id='clear-all' ⇒ changes=0 ⇒ 404
  // 结果是前端「导出」「全清除」两个按钮点了永远报错，且没有明显入口能发现。
  it('H1 GET /export 不被 /:id 吞掉，返回 data 数组且带新字段', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([rowA]), adminToken)
    const r = await get('/api/shopping-centers/export')
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(Array.isArray(r.body.data)).toBe(true)
    expect(r.body.data.length).toBe(1)
    expect(r.body.data[0]).toHaveProperty('trade_area', '陆家嘴')
    expect(r.body.data[0]).toHaveProperty('comments_202606', 90)
  })

  it('H2 DELETE /clear-all 不被 /:id 吞掉，确实清空全表', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([rowA, rowB]), adminToken)
    const res = await fetch(base + '/api/shopping-centers/clear-all', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.count).toBe(2)
    expect(db.prepare('SELECT COUNT(*) c FROM shopping_centers').get().c).toBe(0)
  })

  it('H3 GET /:id 仍能按数字 id 取单条', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([rowA]), adminToken)
    const id = db.prepare('SELECT id FROM shopping_centers LIMIT 1').get().id
    const r = await get('/api/shopping-centers/' + id)
    expect(r.status).toBe(200)
    expect(r.body.shoppingCenter.name).toBe('甲商场')
  })
})
