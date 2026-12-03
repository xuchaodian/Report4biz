/**
 * 销售预测「半径内自有门店」品牌口径守卫 —— v1.13.451
 *
 * 业主口径（2026-12-03）：「不同业态的自有品牌完全不涉及互相蚕食，
 *   比如日式牛肉饭快餐与寿司即使开在隔壁也不会蚕食」。
 * ⇒ my500（特征 `my500` 与详情里的「同品牌500m X家」）必须**按同品牌**计数，
 *    并且训练/参照店要**排除自身**（0m ≤ R 恒成立，原实现每家店白送 +1）。
 *
 * 本文件用临时真库钉死四条会出错的分支：
 *   A. 同品牌 + 排除自身 ⇒ 只数别家
 *   B. 不排除自身 ⇒ +1（证实老行为，反证 A 的修正有效）
 *   C. 🔴 跨品牌同址 ⇒ ⛔ 不算（这正是业主举的例子：牛肉饭 vs 寿司）
 *   D. 未传品牌 ⇒ 退回全量（⛔ 不许把「不知道品牌」静默判成 0 家）
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDb = path.join(os.tmpdir(), `r4b-nearby-scope-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let db, countNearby, uid
let idA, idB, idC

// 上海人民广场一带：0.001° 纬度 ≈ 111m
const LAT0 = 31.3000, LNG0 = 121.5100

beforeAll(async () => {
  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  const mod = await import('../src/utils/forecastNearby.js')
  countNearby = mod.countNearby

  uid = db.prepare(
    `INSERT INTO users (username, email, password, role) VALUES (?, ?, ?, 'user')`
  ).run('nearby_scope_user', 'nearby_scope@test.local', 'x').lastInsertRowid

  const ins = db.prepare(
    `INSERT INTO markers (user_id, name, brand, latitude, longitude, store_type, city)
     VALUES (?, ?, ?, ?, ?, '已开业', '上海市')`
  )
  // A/B 同品牌（食其家），C 换品牌（滨寿司）但**贴在一起**——跨品牌不算蚕食
  idA = ins.run(uid, '食其家A店', '食其家', LAT0, LNG0).lastInsertRowid
  // B 的品牌故意带空格 + 小写，验证 normalizeBrand 归一化
  idB = ins.run(uid, '食其家B店', ' 食其家 ', LAT0 + 0.0027, LNG0).lastInsertRowid        // ≈300m
  idC = ins.run(uid, '滨寿司C店', '滨寿司', LAT0 + 0.0036, LNG0).lastInsertRowid           // ≈400m
  ins.run(uid, '食其家D店(远)', '食其家', LAT0 + 0.0100, LNG0)                            // ≈1111m，超 500m
})

afterAll(() => {
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
})

describe('countNearby：my 的同品牌口径与自身排除', () => {
  it('A. 同品牌 + 排除自身 ⇒ 只数别家（B 在范围内、D 超范围）', () => {
    const r = countNearby(db, LAT0, LNG0, 500, uid, false, '食其家', { excludeStoreId: idA })
    expect(r.my).toBe(1)
    expect(r.myScoped).toBe(true)
  })

  it('B. 不排除自身 ⇒ 把自己也算进去（老行为，反证 A 修正有效）', () => {
    const r = countNearby(db, LAT0, LNG0, 500, uid, false, '食其家')
    expect(r.my).toBe(2) // A(0m) + B(300m)
  })

  it('🔴 C. 跨品牌同址不算蚕食：滨寿司店不计入食其家的同品牌数', () => {
    const r = countNearby(db, LAT0, LNG0, 500, uid, false, '食其家', { excludeStoreId: idA })
    // 若按 user_id 全量会得 2（B + C）；按同品牌只能是 1
    expect(r.my).toBe(1)
    // 反向：从滨寿司自身看，周边同品牌只有它自己 ⇒ 排除自身后为 0
    const r2 = countNearby(db, LAT0 + 0.0036, LNG0, 500, uid, false, '滨寿司', { excludeStoreId: idC })
    expect(r2.my).toBe(0)
  })

  it('D. 未传品牌 ⇒ 退回全量（A+B+C，⛔ 不静默判 0）', () => {
    const r = countNearby(db, LAT0, LNG0, 500, uid, false, '')
    expect(r.my).toBe(3)
    expect(r.myScoped).toBe(false)
  })

  it('品牌归一化：markers 里带空格的「 食其家 」仍算同品牌', () => {
    // 若归一化失效，B 会被排除 ⇒ 得 0
    const r = countNearby(db, LAT0, LNG0, 500, uid, false, '食其家', { excludeStoreId: idA })
    expect(r.my).toBe(1)
  })

  it('排除自身只排那一个 id，不误伤同品牌邻居', () => {
    // 站在 B 的位置：排除 B ⇒ 只剩 A（0m 也算，因为 A 未排除）
    const r = countNearby(db, LAT0 + 0.0027, LNG0, 500, uid, false, '食其家', { excludeStoreId: idB })
    expect(r.my).toBe(1)
  })
})

describe('countNearby：自有品牌口径不影响竞品口径', () => {
  it('竞品仍按映射/全量走，my 收窄不改变 comp 的语义', () => {
    const r = countNearby(db, LAT0, LNG0, 500, uid, false, '食其家', { excludeStoreId: idA })
    expect(typeof r.comp).toBe('number')
    // 未配置映射 ⇒ 全量（scoped=false），与 my 的品牌收窄互不影响
    expect(r.scoped).toBe(false)
    expect(r.myScoped).toBe(true)
  })
})
