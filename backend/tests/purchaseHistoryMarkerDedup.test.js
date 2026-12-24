/**
 * 购买履历等读点：同名门店多条 markers 不得把一条购买记录 JOIN 成多行（v1.13.518）
 *
 * 背景（zensho_sh_01 反馈）：购买履历里同一门店、同一时间、同一半径出现两条相同记录，
 *   两行「剩余次数」也完全相同，用户误以为重复购买并重复扣费。
 *   实测生产库每条购买记录只有一行（quota_used=1），重复来自：
 *     `LEFT JOIN markers m ON m.name = b.store_name AND m.user_id = b.user_id`
 *     markers 无 (user_id, name) 唯一约束，账号名下有同名重复门店（该账号 15 组）⇒ 1 行扇出成 N 行。
 *   两行订单号前缀不同只是取了两条重复门店各自的 store_code，并非两笔订单。
 *
 * 修复：三处 markers 关联（/history、/by-store/:storeName、/:id）都改为按 id 取「唯一」一行：
 *   `LEFT JOIN markers m ON m.id = (SELECT m2.id FROM markers m2
 *      WHERE m2.user_id = ... AND m2.name = ...
 *      ORDER BY (m2.merged_into IS NULL) DESC, m2.updated_at DESC, m2.id DESC LIMIT 1)`
 *   · 未合并优先、其次 updated_at 最新、id 最大（确定性）
 *   · 只有已合并行时仍回退命中 ⇒ 购买记录不丢城市/区县（合并读路径白名单退出）
 *
 * 被测保证：
 *   A. 同名 2 条 markers + 1 条购买 ⇒ /history 只回 1 行，取 updated_at 更新那条的 store_code/城市
 *   B. 已合并行 updated_at 更新也不抢未合并行；仅剩已合并行时仍能关联（不丢）
 *   C. /by-store/:storeName 同样不扇出
 *   D. /:id 详情取到同一确定性门店
 *   E. 源码守卫：purchase.js 不允许再出现按 name 直接 JOIN markers
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { tmpDb, tmpGeo, cleanupTmpEnv } from './_tmpDbEnv.mjs'
import path from 'node:path'
import http from 'node:http'
import fs from 'node:fs'

let server, token, userId
let getDb

const SRC = (p) => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8')

function call(p) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: server.address().port,
        path: p,
        method: 'GET',
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      },
      (res) => {
        let raw = ''
        res.on('data', (c) => { raw += c })
        res.on('end', () => {
          let json = null
          try { json = JSON.parse(raw) } catch { json = null }
          resolve({ status: res.statusCode, body: json })
        })
      }
    )
    req.on('error', () => resolve({ status: 0, body: null }))
    req.end()
  })
}

function reset() {
  const db = getDb()
  db.prepare('DELETE FROM purchases').run()
  db.prepare('DELETE FROM markers WHERE user_id = ?').run(userId)
  return db
}

function addMarker(db, { name = '重复门店', city = '旧城市', district = '旧区', storeCode = 'OLD1', updatedAt = '2026-01-01 00:00:00', mergedInto = null } = {}) {
  return Number(db.prepare(`
    INSERT INTO markers (user_id, name, city, district, store_code, latitude, longitude, updated_at, merged_into)
    VALUES (?, ?, ?, ?, ?, 31.2, 121.5, ?, ?)
  `).run(userId, name, city, district, storeCode, updatedAt, mergedInto).lastInsertRowid)
}

function addPurchase(db, { store = '重复门店', at = '2026-12-01 10:00:00' } = {}) {
  return Number(db.prepare(`
    INSERT INTO purchases (user_id, store_name, store_type, center_lng, center_lat, radius,
                           city_month, quota_used, status, result_data, created_at)
    VALUES (?, ?, '已开业', 121.5, 31.2, '[3000]', '202611', 1, 'active', ?, ?)
  `).run(userId, store, JSON.stringify({ '1001': {} }), at).lastInsertRowid)
}

beforeAll(async () => {
  const jwt = (await import('jsonwebtoken')).default
  const cfg = await import('../src/config.js')
  const dbMod = await import('../src/models/database.js')
  getDb = dbMod.getDb
  const db = getDb()

  userId = Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota) VALUES (?, ?, 'x', 'vip', 200)`
  ).run('marker_dedup_user', 'marker_dedup_user@test.local').lastInsertRowid)

  token = jwt.sign({ id: userId, username: 'marker_dedup_user', role: 'vip' }, cfg.JWT_SECRET, { expiresIn: '1h' })

  const express = (await import('express')).default
  const purchaseRouter = (await import('../src/routes/purchase.js')).default
  const app = express()
  app.use(express.json())
  app.use('/api/purchase', purchaseRouter)
  server = http.createServer(app)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
})

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r))
  cleanupTmpEnv()
})

describe('A. /history 同名门店两条 markers 不扇出', () => {
  it('A1 1 条购买只回 1 行（原实现 2 行），取 updated_at 更新的那条门店', async () => {
    const db = reset()
    const purchaseId = addPurchase(db)
    addMarker(db, { city: '旧城市', district: '旧区', storeCode: 'OLD1', updatedAt: '2026-01-01 00:00:00' })
    addMarker(db, { city: '新城市', district: '新区', storeCode: 'NEW2', updatedAt: '2026-06-01 00:00:00' })

    const { status, body } = await call('/api/purchase/history')
    expect(status).toBe(200)
    const list = body.purchases || []
    expect(list.length).toBe(1)
    expect(list[0].id).toBe(purchaseId)
    expect(list[0].city).toBe('新城市')
    expect(list[0].district).toBe('新区')
    expect(list[0].order_no.startsWith('NEW2')).toBe(true)
    expect(list[0].remaining).toBe(199)
  })
})

describe('B. 已合并行优先让位但不丢关联', () => {
  it('B1 未合并行即使 updated_at 更旧也优先于已合并行', async () => {
    const db = reset()
    addPurchase(db)
    addMarker(db, { city: '已合并城市', storeCode: 'MERGED', updatedAt: '2026-12-01 00:00:00', mergedInto: 999999 })
    addMarker(db, { city: '活跃城市', storeCode: 'ACTIVE', updatedAt: '2026-01-01 00:00:00' })

    const { body } = await call('/api/purchase/history')
    expect(body.purchases.length).toBe(1)
    expect(body.purchases[0].city).toBe('活跃城市')
    expect(body.purchases[0].order_no.startsWith('ACTIVE')).toBe(true)
  })

  it('B2 只有已合并行时仍能关联，不因去重丢掉城市/区县', async () => {
    const db = reset()
    addPurchase(db)
    addMarker(db, { city: '唯一已合并城市', district: '唯一区', storeCode: 'ONLYM', updatedAt: '2026-01-01 00:00:00', mergedInto: 999999 })

    const { body } = await call('/api/purchase/history')
    expect(body.purchases.length).toBe(1)
    expect(body.purchases[0].city).toBe('唯一已合并城市')
    expect(body.purchases[0].district).toBe('唯一区')
  })
})

describe('C/D. /by-store 与 /:id 同口径', () => {
  it('C1 /by-store/:storeName 同名两条 markers 只回 1 行', async () => {
    const db = reset()
    const purchaseId = addPurchase(db)
    addMarker(db, { city: '旧城市', storeCode: 'OLD1', updatedAt: '2026-01-01 00:00:00' })
    addMarker(db, { city: '新城市', storeCode: 'NEW2', updatedAt: '2026-06-01 00:00:00' })

    const { status, body } = await call(`/api/purchase/by-store/${encodeURIComponent('重复门店')}`)
    expect(status).toBe(200)
    expect(body.purchases.length).toBe(1)
    expect(body.purchases[0].id).toBe(purchaseId)
    expect(body.purchases[0].city).toBe('新城市')
  })

  it('D1 /:id 详情取同一条确定性门店', async () => {
    const db = reset()
    const purchaseId = addPurchase(db)
    addMarker(db, { city: '旧城市', storeCode: 'OLD1', updatedAt: '2026-01-01 00:00:00' })
    addMarker(db, { city: '新城市', storeCode: 'NEW2', updatedAt: '2026-06-01 00:00:00' })

    const { status, body } = await call(`/api/purchase/${purchaseId}`)
    expect(status).toBe(200)
    expect(body.id).toBe(purchaseId)
    expect(body.city).toBe('新城市')
  })
})

describe('E. 源码守卫', () => {
  it('E1 purchase.js 不允许按 name 直接 LEFT JOIN markers，三处都必须按 id 取单行', () => {
    const src = SRC('src/routes/purchase.js')
    expect(src).not.toMatch(/LEFT JOIN markers m ON m\.name/)
    const joins = src.match(/LEFT JOIN markers m ON m\.id = \(/g) || []
    expect(joins.length).toBe(3)
    const picks = src.match(/ORDER BY \(m2\.merged_into IS NULL\) DESC, m2\.updated_at DESC, m2\.id DESC/g) || []
    expect(picks.length).toBe(3)
  })
})
