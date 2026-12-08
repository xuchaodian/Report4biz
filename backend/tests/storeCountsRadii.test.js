/**
 * GET /api/purchase/store-counts 的 `radii` 字段 —— v1.13.468
 *
 * 需求：「我的门店 → 门店对比」设了分析半径后，列表只保留**买过该档**的门店；
 * 半径下拉也只列「库里真有数据」的档位。
 *
 * 为什么这个数据必须由**后端一次给出**、⛔ 不能前端逐店查 `/by-store/:name`：
 *   生产库 3000+ 门店 ⇒ 打开弹窗就是 3000+ 次请求，且每次都要走可见域计算。
 *   所以 `/store-counts`（本来就一次拿全部门店的购买次数）顺手带上每家店的档位。
 *
 * 本文件锁五件事：
 *   ① radius 列存的是 JSON 文本（'[500]' / '[1000,3000]'），解析后去重、升序、单位是米；
 *   ② 裸数字（'320'）这类老数据也要能解析 —— 生产库真有 320 档，而它不是 500 的整数倍；
 *   ③ radius 为 NULL 的门店仍出现在 counts 里（它买过东西，只是没有半径），radii = []；
 *   ④ report / district 行整条排除（沿用 STORE_ONLY_SQL，口径只有一处）；
 *   ⑤ status != 'active'（退款/收回）的行不计入档位。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDb = path.join(os.tmpdir(), `r4b-radii-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let server, base, adminToken, db
const RUN = `${process.pid}_${Date.now()}`
const S = (n) => `t_radii_${RUN}_${n}`

beforeAll(async () => {
  const express = (await import('express')).default
  const getDb = (await import('../src/models/database.js')).getDb
  db = getDb()
  const authRouter = (await import('../src/routes/auth.js')).default
  const purchaseRouter = (await import('../src/routes/purchase.js')).default

  const admin = db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get()
  const uid = admin.id

  const ins = db.prepare(
    `INSERT INTO purchases (user_id, store_name, store_type, radius, city_month, quota_used, status)
     VALUES (?,?,?,?,?,?,?)`
  )
  // ① 同一家店多档 + 重复档（[500] 出现两次）⇒ 去重后 [500,1000,3000]
  ins.run(uid, S('A'), '已开业', '[500]', '202612', 1, 'active')
  ins.run(uid, S('A'), '已开业', '[1000,3000]', '202611', 1, 'active')
  ins.run(uid, S('A'), '已开业', '[500]', '202610', 1, 'active')
  // ② 裸数字老数据（320 不是 500 的整数倍，最容易在「四舍五入显示」里被吃掉）
  ins.run(uid, S('B'), '已开业', '320', '202612', 1, 'active')
  // ③ 有购买但没有半径
  ins.run(uid, S('C'), '已开业', null, '202612', 1, 'active')
  // ④ 非门店行：报告取数 / 商圈刷新 —— 必须整条排除
  ins.run(uid, S('D'), 'report', '[2000]', '202612', 1, 'active')
  ins.run(uid, `${S('E')}`, 'district', null, '202612', 1, 'active')
  // ⑤ 非 active（退款/收回）
  ins.run(uid, S('F'), '已开业', '[4000]', '202612', 1, 'refunded')

  const app = express()
  app.use(express.json())
  app.use('/api/auth', authRouter)
  app.use('/api/purchase', purchaseRouter)
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}`

  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' })
  })
  adminToken = (await r.json()).token
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  try { fs.unlinkSync(tmpDb) } catch { /* 临时库已删或未生成 */ }
})

const call = async (url) => {
  const r = await fetch(`${base}${url}`, { headers: { Authorization: `Bearer ${adminToken}` } })
  return { status: r.status, body: await r.json() }
}

describe('/store-counts 回传每家店的已购买半径档位', () => {
  it('① 多档合并、去重、升序、单位是米', async () => {
    const r = await call('/api/purchase/store-counts')
    expect(r.status).toBe(200)
    const a = r.body.counts[S('A')]
    expect(a, '门店 A 应出现在 counts 里').toBeTruthy()
    expect(a.radii).toEqual([500, 1000, 3000])
  })

  it('② 裸数字 320 也能解析（不是 500 的整数倍，最易被四舍五入吃掉）', async () => {
    const r = await call('/api/purchase/store-counts')
    expect(r.body.counts[S('B')].radii).toEqual([320])
  })

  it('③ 有购买但无半径 ⇒ radii 为空数组，门店本身仍在 counts 里', async () => {
    const r = await call('/api/purchase/store-counts')
    const c = r.body.counts[S('C')]
    expect(c, '买了东西但没半径的门店，不该从「购买次数」里消失').toBeTruthy()
    expect(c.count).toBe(1)
    expect(c.radii).toEqual([])
  })

  it('④ report / district 行整条排除（门店对比不该出现候选点位或商圈名）', async () => {
    const r = await call('/api/purchase/store-counts')
    expect(r.body.counts[S('D')], 'report 行被当成门店了').toBeUndefined()
    expect(r.body.counts[S('E')], 'district 行被当成门店了').toBeUndefined()
  })

  it('⑤ 非 active 行不计入档位（退款/收回后不该还能按该档筛店）', async () => {
    const r = await call('/api/purchase/store-counts')
    expect(r.body.counts[S('F')]).toBeUndefined()
    const allRadii = Object.values(r.body.counts).flatMap((x) => x.radii || [])
    expect(allRadii).not.toContain(4000)
  })

  it('⑥ 鉴权不放松：无 token 仍 401', async () => {
    const r = await fetch(`${base}/api/purchase/store-counts`)
    expect(r.status).toBe(401)
  })

  it('⑦ radii 只含数字，不把 NULL / 字符串混进去', async () => {
    const r = await call('/api/purchase/store-counts')
    for (const [name, info] of Object.entries(r.body.counts)) {
      expect(Array.isArray(info.radii), `${name} 的 radii 不是数组`).toBe(true)
      for (const v of info.radii) {
        expect(Number.isFinite(v), `${name} 的 radii 含非数字：${v}`).toBe(true)
        expect(v).toBeGreaterThan(0)
      }
    }
  })
})
