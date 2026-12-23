/**
 * 「导入 vs 购买」来源标记守卫 —— v1.13.430
 *
 * 立项背景（徐工 2026-11-30）：门店对比表要标「数据年月 + 来源」。
 *   导入的 Excel 是**报表导出时点**的月份（如 202609），新购是当期月份；
 *   不标就会被当成同期数据并排比较（数字对不上，用户以为系统算错）。
 *
 * 🔴 判据只能靠 `result_data.importMeta`（导入落库时写入的唯一标记），⛔ 不能用：
 *   · `quota_used === 0` —— 退款/试用/补偿行同样可能是 0，会误伤真购买；
 *   · `store_type`      —— 导入写的是门店自身类型（如「重点候选」），与购买无法区分；
 *   · `reportRows`      —— 语义是渲染快照，不该兼作来源判据。
 *
 * 本文件在 **HTTP 层 + 临时真库** 钉死收口结果：
 *   A. 纯函数三态（true / false / 未判）
 *   B. `/by-store` 必回布尔 `is_import`（⛔ 不许漏出 SQL 的 0/1）
 *   C. 🔴 反例：`quota_used=0` 但无 importMeta ⇒ 必须判「购买」，不许判成导入
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const tmpDb = path.join(os.tmpdir(), `r4b-import-src-${process.pid}-${Date.now()}.db`)
// 源码守卫（D3）要按仓库根定位 purchase.js
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
process.env.R4B_DB_PATH = tmpDb

const STORE = '来源标记测试门店'
const MIXED_STORE = '来源标记混合门店'
let db, signToken, server, base, uid, token
let importId, buyId, zeroQuotaBuyId

async function call(p, { token: t, method = 'GET', body } = {}) {
  const headers = {}
  if (t) headers.Authorization = `Bearer ${t}`
  if (body) headers['Content-Type'] = 'application/json'
  const res = await fetch(base + p, {
    method, headers, body: body ? JSON.stringify(body) : undefined
  })
  let json = null
  try { json = await res.json() } catch { json = null }
  return { status: res.status, body: json }
}

beforeAll(async () => {
  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  const { signToken: st } = await import('../src/utils/tokenAuth.js')
  signToken = st

  uid = db.prepare(
    `INSERT INTO users (username, email, password, role) VALUES (?, ?, ?, 'user')`
  ).run('import_src_user', 'import_src@test.local', 'x').lastInsertRowid
  token = signToken({ id: uid, username: 'import_src_user', role: 'user', token_version: 0 })

  const insMarker = db.prepare(
    `INSERT INTO markers (user_id, name, latitude, longitude, store_type, city, district)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
  insMarker.run(uid, STORE, 31.30, 121.51, '重点候选', '上海市', '长宁区')
  insMarker.run(uid, MIXED_STORE, 31.32, 121.53, '已开业', '上海市', '普陀区')

  const insP = db.prepare(`
    INSERT INTO purchases
      (user_id, store_name, store_type, center_lng, center_lat, radius, city_month, quota_used, status, result_data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
  `)

  // ① 导入行：有 importMeta（commit 落库形态的简化版），quota_used=0
  const importResult = JSON.stringify({
    querySuccess: true,
    apiResult: { 1001: { p0_sum: 408949, p1_sum: 23389 }, 1002: [] },
    reportRows: [{ code: '1001', group: '人口汇总', key: 'p0_sum', label: '到访人口数', value: 408949 }],
    refunded: false,
    importMeta: { fileName: '星空广场店_500米_202609.xlsx', storeName: STORE, confirmedByUser: true }
  })
  importId = insP.run(uid, STORE, '重点候选', 121.51, 31.30, '[500]', '202609', 0, importResult).lastInsertRowid

  // ② 真购买行：无 importMeta，quota_used=1
  const buyResult = JSON.stringify({
    querySuccess: true,
    apiResult: { 1001: { p0_sum: 123456, p1_sum: 4321 }, 1002: [] },
    refunded: false
  })
  buyId = insP.run(uid, MIXED_STORE, '已开业', 121.53, 31.32, '[500]', '202607', 1, buyResult).lastInsertRowid

  // ③ 🔴 关键反例：quota_used=0 的**真购买**（退款/试用/补偿形态），不得被判成导入
  zeroQuotaBuyId = insP.run(uid, MIXED_STORE, '已开业', 121.53, 31.32, '[1000]', '202607', 0, buyResult).lastInsertRowid

  const express = (await import('express')).default
  const purchaseRouter = (await import('../src/routes/purchase.js')).default
  const app = express()
  app.use(express.json())
  app.use('/api/purchase', purchaseRouter)
  server = http.createServer(app)
  await new Promise((res) => server.listen(0, '127.0.0.1', res))
  base = `http://127.0.0.1:${server.address().port}`
})

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r))
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
})

describe('A. 判据函数（纯函数）', () => {
  it('SQL 片段带 p. 前缀，且匹配「键 + 冒号」而非裸键名', async () => {
    const m = await import('../src/utils/purchaseScope.js')
    expect(m.IMPORT_FLAG_SQL).toContain('p.result_data')
    expect(m.IMPORT_FLAG_SQL).toContain('"importMeta":')
    expect(m.IMPORT_FLAG_SQL).toContain('IS NOT NULL')
  })

  it('isImportPurchase 兼容字符串 / 对象两态', async () => {
    const { isImportPurchase } = await import('../src/utils/purchaseScope.js')
    expect(isImportPurchase('{"apiResult":{},"importMeta":{}}')).toBe(true)
    expect(isImportPurchase({ apiResult: {}, importMeta: {} })).toBe(true)
    expect(isImportPurchase('{"apiResult":{}}')).toBe(false)
    expect(isImportPurchase({ apiResult: {} })).toBe(false)
    expect(isImportPurchase(null)).toBe(false)
    expect(isImportPurchase(undefined)).toBe(false)
    expect(isImportPurchase('')).toBe(false)
    // 🔴 键名只出现在**值**里（备注/文件名）⇒ 不是导入行
    expect(isImportPurchase('{"apiResult":{"1001":{"note":"importMeta"}}}')).toBe(false)
    expect(isImportPurchase({ apiResult: {}, note: 'importMeta' })).toBe(false)
  })

  it('importSourceLabel 三态：未判不许冒充「购买」', async () => {
    const { importSourceLabel } = await import('../src/utils/purchaseScope.js')
    expect(importSourceLabel(true)).toBe('导入')
    expect(importSourceLabel(false)).toBe('购买')
    expect(importSourceLabel(null)).toBe('')
    expect(importSourceLabel(undefined)).toBe('')
  })
})

describe('B. /by-store 回布尔 is_import', () => {
  it('导入行 true / 真购买行 false（⛔ 不许漏 0-1 整数）', async () => {
    const r = await call(`/api/purchase/by-store/${encodeURIComponent(STORE)}`, { token })
    expect(r.status).toBe(200)
    const row = (r.body.purchases || []).find((x) => x.id === importId)
    expect(row).toBeTruthy()
    expect(row.is_import).toBe(true)
    expect(typeof row.is_import).toBe('boolean')

    const r2 = await call(`/api/purchase/by-store/${encodeURIComponent(MIXED_STORE)}`, { token })
    expect(r2.status).toBe(200)
    const list = r2.body.purchases || []
    expect(list.length).toBe(2)
    for (const row2 of list) {
      expect(row2.is_import).toBe(false)
      expect(typeof row2.is_import).toBe('boolean')
    }
  })

  it('🔴 反例：quota_used=0 的真购买不许被判成导入', async () => {
    const r = await call(`/api/purchase/by-store/${encodeURIComponent(MIXED_STORE)}`, { token })
    const row = (r.body.purchases || []).find((x) => x.id === zeroQuotaBuyId)
    expect(row).toBeTruthy()
    expect(row.quota_used).toBe(0)
    expect(row.is_import).toBe(false)
  })

  it('同接口仍回 city_month / radius_display（表头要靠它标月份）', async () => {
    const r = await call(`/api/purchase/by-store/${encodeURIComponent(STORE)}`, { token })
    const row = (r.body.purchases || []).find((x) => x.id === importId)
    expect(row.city_month).toBe('202609')
    expect(row.radius_display).toBe('500米')
  })
})

/**
 * v1.13.444：购买履历列表（`/history`）也要标「导入 vs 购买」。
 *
 * 背景：430 只把 `is_import` 加到了 `/by-store`（门店「已购报表」），而业主真正
 * 每天看的是「购买履历」列表 —— 那一屏至今分不清哪几行是 Excel 导入的，
 * 于是「这单到底扣没扣钱」又要靠猜。
 *
 * 口径与 `/by-store` 必须完全一致：同一个 `IMPORT_FLAG_SQL`，⛔ 不许在 purchase.js
 * 里另写一份 `'"importMeta"'` 字面量（改键名时必漏改）。
 */
describe('D. /history 回布尔 is_import（v1.13.444）', () => {
  it('D1 导入行 true / 真购买行 false，且都是布尔（⛔ 不许漏 0-1 整数）', async () => {
    const r = await call('/api/purchase/history', { token })
    expect(r.status).toBe(200)
    const list = r.body.purchases || []
    expect(list.length).toBeGreaterThanOrEqual(3) // 本用例只造了 3 条 active：导入1 + 购买1 + quota=0 购买1

    const imported = list.find((x) => x.id === Number(importId))
    expect(imported).toBeTruthy()
    expect(imported.is_import).toBe(true)
    expect(typeof imported.is_import).toBe('boolean')

    const bought = list.find((x) => x.id === Number(buyId))
    expect(bought).toBeTruthy()
    expect(bought.is_import).toBe(false)
    expect(typeof bought.is_import).toBe('boolean')
  })

  it('D2 🔴 反例：quota_used=0 的真购买不许被判成导入', async () => {
    const r = await call('/api/purchase/history', { token })
    const row = (r.body.purchases || []).find((x) => x.id === Number(zeroQuotaBuyId))
    expect(row).toBeTruthy()
    expect(row.quota_used).toBe(0)
    expect(row.is_import).toBe(false)
  })

  it('D3 源码守卫：/history 必须引 IMPORT_FLAG_SQL，且不得就地写 importMeta 字面量', () => {
    const src = fs.readFileSync(path.resolve(REPO, 'backend/src/routes/purchase.js'), 'utf8')
    const start = src.indexOf("router.get('/history'")
    expect(start).toBeGreaterThan(-1)
    const next = src.indexOf('router.get(', start + 10)
    const route = src.slice(start, next > start ? next : src.length)
    // 切片自检：既要真截到路由体，又不能把整份文件吃掉
    expect(route.length).toBeLessThan(src.length)
    // v1.13.505：is_import 从主查询拆成独立 importedIds 查询（主查询里 LIKE×窗口会倍增耗时），
    //   判据仍是同一个 IMPORT_FLAG_SQL；映射处直接消费 importedIds。
    expect(route).toContain('IMPORT_FLAG_SQL')
    expect(route).toContain('importedIds')
    expect(route).toMatch(/is_import:\s*importedIds\.has\(Number\(p\.id\)\)/)
    expect(route).not.toContain('"importMeta"')
  })
})

describe('E. 购买履历列表的「获取方式」列（v1.13.444）', () => {
  const VIEW = fs.readFileSync(path.resolve(REPO, 'frontend/src/views/MyAccountView.vue'), 'utf8')

  it('E1 有一列「获取方式」，且判据只读后端给的 row.is_import（不自己按 result_data 猜）', () => {
    const start = VIEW.indexOf('label="获取方式"')
    expect(start).toBeGreaterThan(-1)
    const block = VIEW.slice(start, start + 700)
    expect(block).toContain('row.is_import')
    expect(block).toContain('导入')
    expect(block).toContain('购买')
    // ⛔ 前端不许再自己嗅探 importMeta / quota_used 来判来源
    expect(block).not.toContain('importMeta')
    expect(block).not.toContain('quota_used')
  })

  it('E2 城市与区县已合并成一列（拆回两列会把弹窗顶出横向滚动）', () => {
    const start = VIEW.indexOf('label="城市 / 区县"')
    expect(start).toBeGreaterThan(-1)
    expect(VIEW).toContain('cityDistrictText')
    // 旧的独立两列不许回来
    expect(VIEW).not.toContain('label="城市" width="75"')
    expect(VIEW).not.toContain('label="区县" width="80"')
  })
})

describe('F. 门店「已购报表」的导入标记（v1.13.445）', () => {
  const DIALOG = fs.readFileSync(path.resolve(REPO, 'frontend/src/components/StoreSmartstepsDialog.vue'), 'utf8')

  it('F1 列表的「数据年月」单元格读 row.is_import 并显示「导入」', () => {
    const start = DIALOG.indexOf('label="数据年月" width="110"')
    expect(start).toBeGreaterThan(-1)
    const block = DIALOG.slice(start, start + 800)
    expect(block).toContain('row.is_import')
    expect(block).toContain('导入')
    expect(block).toContain('不扣配额')
  })

  it('F2 选中记录的详情卡也标导入（两个视图口径一致，别只标一处）', () => {
    const start = DIALOG.indexOf('selectedPurchase.is_import')
    expect(start).toBeGreaterThan(-1)
    const block = DIALOG.slice(start - 300, start + 300)
    expect(block).toContain('数据年月')
  })

  it('F3 ⛔ 前端不许自己嗅探 importMeta / result_data 判来源', () => {
    expect(DIALOG).not.toContain('importMeta')
    const start = DIALOG.indexOf('label="数据年月" width="110"')
    const block = DIALOG.slice(start, start + 800)
    expect(block).not.toContain('result_data')
    expect(block).not.toContain('quota_used')
  })
})
