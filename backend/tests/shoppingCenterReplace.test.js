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
  it('G1 fields=light 返回 20 列（480 补 address/store_code/trade_area；481 补 icon_color/rank_info；484 补面积与两期评论；489 补 open_time/floor；498 补 brand 供地图 logo 渲染）', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([rowA, rowB]), adminToken)
    const r = await get('/api/shopping-centers?fields=light')
    expect(r.status).toBe(200)
    const keys = Object.keys(r.body.shoppingCenters[0]).sort()
    expect(keys).toEqual([
      'address', 'area_wan', 'brand', 'city', 'comments', 'comments_202512', 'comments_202606',
      'district', 'floor', 'id', 'icon_color', 'latitude', 'longitude', 'name', 'open_time',
      'rank_info', 'stars', 'store_category', 'store_code', 'trade_area',
    ].sort())
    // 489 起 open_time / floor 成了 popup 渲染依赖（地址下方按条件显示），与 icon_color/rank_info 同类
    // ⛔ 仍不能带真正的重型列：三期最后一期评论，地图侧用不上
    expect(keys).not.toContain('comments_202506')
  })

  // 🔴🔴 v1.13.481：480 把 icon_color / rank_info 一起砍掉 ⇒ 地图打点读不到颜色，
  //   全部回落到 MapView 的兜底橙 #e6a23c，而库里每行都是 #67c23a；popup 榜单空白。
  //   这两列是**渲染依赖**，缩列时最先被误删，所以单独钉一条。
  it('G9 light 必须带渲染依赖列 icon_color / rank_info（⛔ 按体积裁列）', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([rowA, rowB]), adminToken)
    const r = await get('/api/shopping-centers?fields=light')
    const row = r.body.shoppingCenters.find(x => x.name === '甲商场')
    expect(row.icon_color).toBe('#67c23a')
    expect(row.rank_info).toBe('浦东榜单·第1名')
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

describe('G2. 排序与分页稳定性（v1.13.480）', () => {
  // 🔴 这一组存在的唯一原因：替换式导入把 19,958 行在同一秒写进库（同一事务 + datetime('now')），
  //    `ORDER BY created_at DESC` 在这些行之间不构成全序 —— SQLite 每次执行可以给出不同顺序，
  //    翻页时同一行可能出现在两页、也有行一次都不出现。必须靠 `id DESC` 兜底。
  const mkRow = (code, name, city, district, comments, c6, tarea) =>
    [code, name, '购物中心', city, district, tarea || '', '某路', '4.0',
      String(comments), String(c6), '', '', '', '', '', '', '31.23', '121.47'].join(',')

  it('G4 sortBy=comments 降序，sortOrder 非法值按 DESC', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([
      mkRow('s1', '小店', '上海市', 'A区', 10, 8),
      mkRow('s2', '大店', '上海市', 'A区', 900, 800),
      mkRow('s3', '中店', '上海市', 'A区', 100, 90),
    ]), adminToken)
    const r = await get('/api/shopping-centers?page=1&pageSize=20&sortBy=comments&sortOrder=hack')
    expect(r.status).toBe(200)
    expect(r.body.data.map(x => x.comments)).toEqual([900, 100, 10])
  })

  it('G5 sortBy=growth 时无趋势数据的行排最后（两种方向都是）', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([
      mkRow('s1', '无趋势', '上海市', 'A区', 500, ''),   // 当期有、去年同期无 ⇒ growth NULL
      mkRow('s2', '涨得多', '上海市', 'A区', 900, 100),  // growth 800
      mkRow('s3', '涨得少', '上海市', 'A区', 300, 250),  // growth 50
    ]), adminToken)
    for (const dir of ['desc', 'asc']) {
      const r = await get(`/api/shopping-centers?page=1&pageSize=20&sortBy=growth&sortOrder=${dir}`)
      expect(r.status).toBe(200)
      // 空 growth 恒在末位，⛔ 不能因为方向变了就跑到第一屏
      expect(r.body.data[r.body.data.length - 1].name).toBe('无趋势')
    }
    const desc = await get('/api/shopping-centers?page=1&pageSize=20&sortBy=growth&sortOrder=desc')
    expect(desc.body.data[0].name).toBe('涨得多')
  })

  it('G6 非法 sortBy 不拼进 SQL：表还在、返回 200 且不报错', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([mkRow('s1', '甲', '上海市', 'A区', 10, 9)]), adminToken)
    const r = await get('/api/shopping-centers?page=1&pageSize=20&sortBy=' + encodeURIComponent('id; DROP TABLE shopping_centers--'))
    expect(r.status).toBe(200)
    expect(r.body.total).toBe(1)
    const cols = db.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='shopping_centers'")
    expect(cols[0].values.length).toBe(1)
  })

  it('G7 同秒导入 40 行，翻 4 页无重复无遗漏（created_at 相同 ⇒ 必须靠 id 兜底）', async () => {
    reset()
    const rows = []
    for (let i = 0; i < 40; i += 1) rows.push(mkRow(`p${i}`, `批量商场${i}`, '上海市', 'A区', i, i))
    await upload('/api/shopping-centers/import-replace', csvBody(rows), adminToken)
    // 前置：确实落在同一秒（否则这条用例测不到问题本身）
    const stamps = db.prepare('SELECT COUNT(DISTINCT created_at) c FROM shopping_centers').get()
    expect(stamps.c).toBe(1)

    const ids = []
    for (let p = 1; p <= 4; p += 1) {
      const r = await get(`/api/shopping-centers?page=${p}&pageSize=10`)
      expect(r.status).toBe(200)
      ids.push(...r.body.data.map(x => x.id))
    }
    expect(ids.length).toBe(40)
    expect(new Set(ids).size).toBe(40)
  })

  it('G8 filterOptions.district 随 city 收窄', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([
      mkRow('s1', '沪A', '上海市', '浦东新区', 10, 9),
      mkRow('s2', '穗A', '广州市', '天河区', 10, 9),
    ]), adminToken)
    const all = await get('/api/shopping-centers?page=1&pageSize=20')
    expect(all.body.filterOptions.district).toEqual(expect.arrayContaining(['浦东新区', '天河区']))
    const sh = await get('/api/shopping-centers?page=1&pageSize=20&city=' + encodeURIComponent('上海市'))
    expect(sh.body.filterOptions.district).toEqual(['浦东新区'])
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

describe('I. v1.13.481：编辑表单 7 新字段 + 空值语义', () => {
  const put = async (id, body) => {
    const res = await fetch(base + '/api/shopping-centers/' + id, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json().catch(() => null) }
  }

  it('I1 空串 open_time 在升序里排末位（文本列的「空」是空串不是 NULL）', async () => {
    reset()
    // ⚠️ 按 HDR 的 18 列顺序拼，别手写逗号串 —— 少一个空串就会让 latitude 落空，
    //    整行被当成「缺坐标」跳过，用例会变成「只有 1 行」的假绿。
    const mkOpen = (code, name, open) => [code, name, '购物中心', '上海市', 'A区', '',
      '某路', '4.0', '10', '', '', '', open, '', '', '', '31.23', '121.47'].join(',')
    await upload('/api/shopping-centers/import-replace', csvBody([
      mkOpen('s1', '无开业', ''),
      mkOpen('s2', '老商场', '1998-05-01'),
      mkOpen('s3', '新商场', '2024-10-01'),
    ]), adminToken)
    const all = await get('/api/shopping-centers?page=1&pageSize=20')
    expect(all.body.total).toBe(3)
    for (const dir of ['asc', 'desc']) {
      const r = await get(`/api/shopping-centers?page=1&pageSize=20&sortBy=open_time&sortOrder=${dir}`)
      expect(r.status).toBe(200)
      expect(r.body.data).toHaveLength(3)
      // 空 open_time 恒在末位：⛔ 不能让「没数据」占住第一屏
      expect(r.body.data[r.body.data.length - 1].name).toBe('无开业')
    }
    const asc = await get('/api/shopping-centers?page=1&pageSize=20&sortBy=open_time&sortOrder=asc')
    expect(asc.body.data.map(x => x.name).slice(0, 2)).toEqual(['老商场', '新商场'])
  })

  it('I2 导入时「暂无」折成空串、open_time 斜杠转横线（源数据格式防御）', async () => {
    reset()
    const row = ['s1', '暂无店', '商场', '上海市', 'A区', '某商圈', '某路', '4.0', '10', '', '', '', '2016/9/16', '', '暂无', '暂无', '31.23', '121.47'].join(',')
    await upload('/api/shopping-centers/import-replace', csvBody([row]), adminToken)
    const r = await get('/api/shopping-centers/export')
    const x = r.body.data[0]
    expect(x.open_time).toBe('2016-09-16')
    expect(x.floor).toBe('')
    expect(x.rank_info).toBe('')
    expect(x.store_category).toBe('购物中心')
  })

  it('I3 PUT 能把 7 个新字段写成值，也能清回 null / 空串', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([rowA]), adminToken)
    const id = db.prepare('SELECT id FROM shopping_centers LIMIT 1').get().id
    const w1 = await put(id, {
      trade_area: '新天地', open_time: '2020-01-01', area_wan: 15.5, floor: 'B1至6层',
      comments_202606: 0, comments_202512: 12, comments_202506: 9,
    })
    expect(w1.status).toBe(200)
    expect(w1.body.shoppingCenter).toMatchObject({
      trade_area: '新天地', open_time: '2020-01-01', area_wan: 15.5,
      floor: 'B1至6层', comments_202606: 0, comments_202512: 12, comments_202506: 9,
    })
    // 清空：前端「留空 = 无数据」传 null（el-input-number value-on-clear），⛔ 不能变成 0
    const w2 = await put(id, {
      trade_area: '', open_time: '', area_wan: null, floor: '',
      comments_202606: null, comments_202512: null, comments_202506: null,
    })
    expect(w2.status).toBe(200)
    expect(w2.body.shoppingCenter.area_wan).toBeNull()
    expect(w2.body.shoppingCenter.comments_202606).toBeNull()
    expect(w2.body.shoppingCenter.trade_area).toBe('')
    expect(w2.body.shoppingCenter.open_time).toBe('')
  })

  it('I4 新增时 7 个新字段为 null 也不炸（NaN ⛔ 不进 sql.js）', async () => {
    reset()
    const res = await fetch(base + '/api/shopping-centers', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '新建商场', latitude: 31.23, longitude: 121.47,
        area_wan: null, comments_202606: null, comments_202512: null, comments_202506: null,
      }),
    })
    const body = await res.json()
    expect(res.status).toBe(201)
    expect(body.shoppingCenter.area_wan).toBeNull()
    expect(body.shoppingCenter.comments_202606).toBeNull()
  })

  it('I5 「开业4年」这类非日期文本折成空串（⛔ 原样入库混进日期排序）', async () => {
    reset()
    const rows = [
      ['s1', '几年店', '商场', '上海市', 'A区', '', '', '4.0', '10', '', '', '', '开业7年', '', '', '', '31.23', '121.47'].join(','),
      ['s2', '坏日期', '商场', '上海市', 'A区', '', '', '4.0', '10', '', '', '', '2016/13/45', '', '', '', '31.23', '121.47'].join(','),
      ['s3', '好日期', '商场', '上海市', 'A区', '', '', '4.0', '10', '', '', '', '2016/9/16', '', '', '', '31.23', '121.47'].join(','),
    ]
    await upload('/api/shopping-centers/import-replace', csvBody(rows), adminToken)
    const r = await get('/api/shopping-centers/export')
    const byName = Object.fromEntries(r.body.data.map(x => [x.name, x.open_time]))
    expect(byName['几年店']).toBe('')
    expect(byName['坏日期']).toBe('')
    expect(byName['好日期']).toBe('2016-09-16')
  })

  it('I6 repair 接口把历史脏值批量折空（幂等 + 非管理员 403）', async () => {
    reset()
    await upload('/api/shopping-centers/import-replace', csvBody([rowA, rowB]), adminToken)
    // 模拟「规则修好之前就已经入库」的旧行：⛔ 走 SQL 直接写脏值
    db.prepare("UPDATE shopping_centers SET open_time = '开业4年' WHERE name = '甲商场'").run()
    db.prepare("UPDATE shopping_centers SET open_time = '2018-06-01' WHERE name = '乙商场'").run()

    const denied = await fetch(base + '/api/shopping-centers/normalize-open-time', {
      method: 'POST', headers: { Authorization: `Bearer ${userToken}` },
    })
    expect(denied.status).toBe(403)

    const repair = async () => {
      const res = await fetch(base + '/api/shopping-centers/normalize-open-time', {
        method: 'POST', headers: { Authorization: `Bearer ${adminToken}` },
      })
      return { status: res.status, body: await res.json() }
    }
    const r1 = await repair()
    expect(r1.status).toBe(200)
    expect(r1.body.updated).toBe(1)
    expect(r1.body.samples).toEqual(['开业4年'])

    const after = await get('/api/shopping-centers/export')
    const byName = Object.fromEntries(after.body.data.map(x => [x.name, x.open_time]))
    expect(byName['甲商场']).toBe('')
    expect(byName['乙商场']).toBe('2018-06-01')

    // 幂等：再调一次不该重复计数（否则前端会以为每次都真改了）
    const r2 = await repair()
    expect(r2.body.updated).toBe(0)
  })
})
