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

const tmpDb = path.join(os.tmpdir(), `r4b-import-src-${process.pid}-${Date.now()}.db`)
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
