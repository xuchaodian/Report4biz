/**
 * 销售预测 /stats 样本构成统计（v1.13.491）
 *
 * 事故背景：生产库 2,817 家已开业门店里只有 4 家录过销售（8 行门店×年），
 * 旧 /stats 把 `stores`（2,817 家全部已开业）当样本门店数下发，
 * 前端写成「样本 8 行（已开业店 2,817 家）」⇒ 客户误以为 2,817 家都有数据。
 * 本测试钉住：openStores / samples / sampleStores / sampleCities / latestYear 各自独立且口径正确。
 */
import { tmpDb, tmpGeo, cleanupTmpEnv } from './_tmpDbEnv.mjs' // 🔴 必须第一个
import fs from 'node:fs'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { initDatabase, getDb } from '../src/models/database.js'
import { sampleComposition } from '../src/utils/forecastStats.js'

const U = 77
const q = (v) => "'" + String(v ?? '').replace(/'/g, "''") + "'"

function reset() {
  const db = getDb()
  for (const t of ['store_sales', 'markers']) {
    try { db.exec(`DELETE FROM ${t}`) } catch { /* 忽略 */ }
  }
}

function insMarker(db, { id, userId = U, city = '上海', storeType = '已开业', mergedInto = null, area = 10 }) {
  db.exec(
    `INSERT INTO markers (id, name, latitude, longitude, user_id, city, store_type, merged_into, store_area, brand)
     VALUES (${Number(id)}, ${q('店' + id)}, 31.2, 121.4, ${Number(userId)}, ${q(city)}, ${q(storeType)}, ${mergedInto == null ? 'NULL' : Number(mergedInto)}, ${Number(area)}, '测试品牌')`
  )
}

function insSales(db, { storeId, year, month = 0, userId = U, amount = 100, band = null }) {
  db.exec(
    `INSERT INTO store_sales (user_id, store_id, store_name, year, month, sales_amount, store_area, sales_band)
     VALUES (${Number(userId)}, ${Number(storeId)}, ${q('店' + storeId)}, ${Number(year)}, ${Number(month)}, ${Number(amount)}, 10, ${band == null ? 'NULL' : q(band)})`
  )
}

beforeAll(async () => { await initDatabase() })
afterAll(() => {
  cleanupTmpEnv()
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
  try { fs.rmSync(tmpGeo, { recursive: true, force: true }) } catch { /* 忽略 */ }
})

describe('sampleComposition：样本构成分开计数', () => {
  it('2,817 家已开业但只有 2 家录过销售 ⇒ openStores ≠ sampleStores', () => {
    const db = getDb()
    reset()
    insMarker(db, { id: 1 })
    insMarker(db, { id: 2, city: '北京' })
    insMarker(db, { id: 3, city: '上海' }) // 未录销售
    insMarker(db, { id: 4, storeType: '重点候选' }) // 候选店不算已开业
    insMarker(db, { id: 5, mergedInto: 1 }) // 已合并重复行不算
    insSales(db, { storeId: 1, year: 2025 })
    insSales(db, { storeId: 1, year: 2024 })
    insSales(db, { storeId: 2, year: 2025, band: 'b400_600' })

    const st = sampleComposition(db, { userId: U, isAdmin: false })
    expect(st.openStores).toBe(3)
    expect(st.sampleStores).toBe(2)      // ⛔ 不是 3 / 不是 4
    expect(st.samples).toBe(3)           // 店×年：1-2025 / 1-2024 / 2-2025
    expect(st.sampleCities).toBe(2)      // 上海 + 北京
    expect(st.latestYear).toBe(2025)
    expect(st.bandSamples).toBe(1)
  })

  it('同店同年多条销售行只计 1 个样本行；月度行按年参与统计', () => {
    const db = getDb()
    reset()
    insMarker(db, { id: 10 })
    insSales(db, { storeId: 10, year: 2025, month: 0 })
    insSales(db, { storeId: 10, year: 2025, month: 3 })
    insSales(db, { storeId: 10, year: 2025, month: 4 })
    const st = sampleComposition(db, { userId: U, isAdmin: false })
    expect(st.samples).toBe(1)
    expect(st.sampleStores).toBe(1)
  })

  it('⛔ 账号隔离：别人的门店与销售样本不计入本账号（admin 才看全量）', () => {
    const db = getDb()
    reset()
    insMarker(db, { id: 20, userId: U })
    insMarker(db, { id: 21, userId: 999, city: '广州' })
    insSales(db, { storeId: 20, userId: U, year: 2025 })
    insSales(db, { storeId: 21, userId: 999, year: 2025 })
    const mine = sampleComposition(db, { userId: U, isAdmin: false })
    expect(mine.openStores).toBe(1)
    expect(mine.sampleStores).toBe(1)
    expect(mine.samples).toBe(1)
    const admin = sampleComposition(db, { userId: U, isAdmin: true })
    expect(admin.openStores).toBe(2)
    expect(admin.sampleStores).toBe(2)
    expect(admin.samples).toBe(2)
  })

  it('无样本 ⇒ 全 0，latestYear = null（⛔ 不返回 undefined 让前端显示空白异常）', () => {
    const db = getDb()
    reset()
    insMarker(db, { id: 30 })
    const st = sampleComposition(db, { userId: U, isAdmin: false })
    expect(st).toMatchObject({ openStores: 1, samples: 0, sampleStores: 0, sampleCities: 0, bandSamples: 0 })
    expect(st.latestYear).toBeNull()
  })
})
