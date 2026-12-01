/**
 * 商圈扣费写购买履历 + 口径分流（v1.13.439）
 *
 * 背景：`POST /api/districts/refresh` 原先是 4 个扣减点里**唯一不写 purchases** 的
 * （只 `UPDATE admin_quota SET remaining_quota - 1`）。而授权闸门的「账号可用次数」
 * 口径是 `users.quota − Σ purchases.quota_used` ⇒ 商圈刷新完全不进分母：
 * 给子公司分配 100 次、把 120 次全刷在商圈上，「已消耗」仍是 0、闸门仍放行（实测）。
 *
 * 修法：扣费时同事务写一条 `store_type='district'` 的 purchases 行，
 * 并让所有「按门店语义」的读点排除它（`purchaseScope.storeOnlySql / excludeDistrictSql`）。
 *
 * 被测保证：
 *   A. 判据只有一套（`purchaseScope.js`），且有「排除两类」与「只排除商圈」两种粒度
 *   B. 真 SQL 验证分流：配额求和算全部行、店门口径排除商圈行、但**保留 report 行**
 *   C. ★ 闸门口径计入商圈行（这是本次修复的目的）
 *   D. districts.js 的写入位置（事务内 / 空数据之前 / 用常量）
 *   E. 6 个店门口径文件里**每一处** `FROM purchases` 都带过滤（防未来新增读点漏掉）
 *
 * 通过 R4B_DB_PATH 指向 /tmp 临时库，不触碰 backend/database/webgis.db。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDb = path.join(os.tmpdir(), `r4b-district-charge-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let getDb, checkQuota, getOwnQuota, SCOPE
const SRC = (p) => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8')

beforeAll(async () => {
  const dbMod = await import('../src/models/database.js')
  getDb = dbMod.getDb
  const gateMod = await import('../src/utils/quotaGate.js')
  checkQuota = gateMod.checkQuota
  const poolMod = await import('../src/utils/quotaPool.js')
  getOwnQuota = poolMod.getOwnQuota
  SCOPE = await import('../src/utils/purchaseScope.js')
})

afterAll(() => {
  try { fs.rmSync(tmpDb, { force: true }) } catch (e) { /* 忽略 */ }
})

// ---------- 构造工具 ----------
let seq = 0
function mkUser(db, { role = 'vip', quota = 0 } = {}) {
  seq += 1
  const name = `t_dq_${process.pid}_${seq}`
  const r = db.prepare(
    `INSERT INTO users (username, email, password, role, quota) VALUES (?, ?, ?, ?, ?)`
  ).run(name, `${name}@t.local`, 'x', role, quota)
  return Number(r.lastInsertRowid)
}
function mkOrgMember(db, memberId) {
  const ownerId = mkUser(db, { role: 'user', quota: 0 })
  const org = db.prepare(`INSERT INTO organizations (name, owner_user_id) VALUES (?, ?)`)
    .run(`测试集团_${memberId}`, ownerId)
  db.prepare(`INSERT INTO org_members (org_id, user_id, member_role) VALUES (?, ?, 'member')`)
    .run(Number(org.lastInsertRowid), memberId)
}
/** 商圈刷新行：store_type='district'、radius=NULL、store_name 带 `[商圈] ` 前缀 */
function addDistrictRow(db, uid, n = 1) {
  for (let i = 0; i < n; i++) {
    db.prepare(`
      INSERT INTO purchases (user_id, store_name, store_type, center_lng, center_lat, radius,
                             city_month, quota_used, status, result_data)
      VALUES (?, ?, 'district', 121.43, 31.195, NULL, '202609', 1, 'active', ?)
    `).run(uid, `${SCOPE.DISTRICT_STORE_NAME_PREFIX}测试商圈${i}`, JSON.stringify({ '1001': { pall_sum: 100 } }))
  }
}
function addStoreRow(db, uid, n = 1) {
  for (let i = 0; i < n; i++) {
    db.prepare(`
      INSERT INTO purchases (user_id, store_name, store_type, center_lng, center_lat, radius,
                             city_month, quota_used, status, result_data)
      VALUES (?, ?, '重点候选', 121.43, 31.195, '[500]', '202609', 1, 'active', ?)
    `).run(uid, `测试门店${i}`, JSON.stringify({ apiResult: { '1001': { pall_sum: 100 } } }))
  }
}
function setPool(db, n) {
  db.prepare(`UPDATE admin_quota SET remaining_quota = ? WHERE id = 1`).run(n)
}

// ============================================================================

describe('A. 判据只有一套，两种粒度不能混用', () => {
  it('A1 storeOnlySql 排除 report + district，且用 IS NULL OR NOT IN（存量空值不误伤）', () => {
    const sql = SCOPE.storeOnlySql('')
    expect(sql).toContain("'report'")
    expect(sql).toContain("'district'")
    expect(sql).toMatch(/IS NULL OR/)
    expect(sql).toMatch(/NOT IN/)
    // ⛔ 不能写成 = 'x'：空 store_type 的存量行会被误排除
    expect(sql).not.toMatch(/=\s*'district'/)
  })

  it('A2 excludeDistrictSql 只排除商圈，**必须保留 report**（候选点位的人口来源）', () => {
    const sql = SCOPE.excludeDistrictSql('')
    expect(sql).toContain("'district'")
    expect(sql, 'report 行是候选点位的合法来源，排除会导致重复扣费').not.toContain("'report'")
  })

  it('A3 别名前缀可切换（有 JOIN 时必须带 p.，否则 ambiguous column）', () => {
    expect(SCOPE.storeOnlySql('p')).toContain('p.store_type')
    expect(SCOPE.storeOnlySql('')).not.toContain('p.store_type')
    expect(SCOPE.STORE_ONLY_SQL).toContain('p.store_type')
    expect(SCOPE.excludeDistrictSql('p')).toContain('p.store_type')
  })

  it('A4 展示标签：商圈行不能把英文 "district" 甩给用户', () => {
    expect(SCOPE.storeTypeLabel('district')).toBe('商圈人口')
    expect(SCOPE.storeTypeLabel('report')).toBe('报告取数')
    expect(SCOPE.storeTypeLabel('重点候选')).toBe('重点候选')
    expect(SCOPE.isDistrictPurchase('district')).toBe(true)
    expect(SCOPE.isDistrictPurchase('report')).toBe(false)
    expect(SCOPE.isNonStorePurchase('district')).toBe(true)
    expect(SCOPE.isNonStorePurchase('重点候选')).toBe(false)
  })
})

describe('B. 真 SQL 分流（不是靠"恰好不撞名"）', () => {
  let uid
  beforeAll(() => {
    const db = getDb()
    uid = mkUser(db, { quota: 100 })
    addStoreRow(db, uid, 1)                                 // 门店行
    addDistrictRow(db, uid, 1)                              // 商圈行
    db.prepare(`
      INSERT INTO purchases (user_id, store_name, store_type, radius, city_month, quota_used, status, result_data)
      VALUES (?, '候选点位A', 'report', '[1000]', '202609', 1, 'active', ?)
    `).run(uid, JSON.stringify({ '1001': { pall_sum: 100 } }))
  })

  const names = (db, sql) => db.prepare(sql).all(uid).map(r => r.store_name).sort()

  it('B1 不加过滤 ⇒ 三类行都在（配额求和口径必须如此）', () => {
    const db = getDb()
    expect(names(db, `SELECT store_name FROM purchases WHERE user_id = ?`)).toEqual(
      ['候选点位A', `${SCOPE.DISTRICT_STORE_NAME_PREFIX}测试商圈0`, '测试门店0'].sort()
    )
  })

  it('B2 storeOnlySql ⇒ 只剩门店行', () => {
    const db = getDb()
    expect(names(db, `SELECT store_name FROM purchases WHERE user_id = ? AND ${SCOPE.storeOnlySql('')}`))
      .toEqual(['测试门店0'])
  })

  it('B3 excludeDistrictSql ⇒ 门店行 + report 行（report 不能丢）', () => {
    const db = getDb()
    expect(names(db, `SELECT store_name FROM purchases WHERE user_id = ? AND ${SCOPE.excludeDistrictSql('')}`))
      .toEqual(['候选点位A', '测试门店0'].sort())
  })

  it('B4 商圈行 radius 为 NULL（复用判据 radiusIncludes(null,r) 恒 false）', () => {
    const db = getDb()
    const row = db.prepare(`SELECT radius, store_type FROM purchases WHERE user_id = ? AND store_type = 'district'`).get(uid)
    expect(row.radius).toBeNull()
  })

  it('B5 商圈行 store_name 有 `[商圈] ` 前缀（第二道隔离，防同名）', () => {
    expect(SCOPE.DISTRICT_STORE_NAME_PREFIX).toBe('[商圈] ')
    const db = getDb()
    const row = db.prepare(`SELECT store_name FROM purchases WHERE user_id = ? AND store_type = 'district'`).get(uid)
    expect(row.store_name.startsWith(SCOPE.DISTRICT_STORE_NAME_PREFIX)).toBe(true)
  })
})

describe('C. ★ 闸门口径必须计入商圈行（本次修复的目的）', () => {
  it('C1 商圈刷新 3 次 ⇒ 组织成员可用次数 10 → 7', () => {
    const db = getDb()
    setPool(db, 1000)
    const uid = mkUser(db, { quota: 10 })
    mkOrgMember(db, uid)
    expect(getOwnQuota(db, uid)).toBe(10)
    addDistrictRow(db, uid, 3)
    expect(getOwnQuota(db, uid), '商圈刷新没进分母 = 分配额度形同虚设').toBe(7)
  })

  it('C2 额度用满后闸门必须拒绝（own_exhausted），而不是继续烧物理池', () => {
    const db = getDb()
    setPool(db, 1000)
    const uid = mkUser(db, { quota: 5 })
    mkOrgMember(db, uid)
    addDistrictRow(db, uid, 5)
    const g = checkQuota(db, uid, 1, { role: 'vip' })
    expect(g.ok).toBe(false)
    expect(g.reason).toBe('own_exhausted')
    expect(g.own).toBe(0)
  })

  it('C3 对照：门店购买行同样计入（口径一致，没有"只有商圈被特殊对待"）', () => {
    const db = getDb()
    setPool(db, 1000)
    const uid = mkUser(db, { quota: 10 })
    mkOrgMember(db, uid)
    addStoreRow(db, uid, 4)
    expect(getOwnQuota(db, uid)).toBe(6)
  })
})

describe('D. districts.js 写入位置（源码级：位置错了就是白扣或重复扣）', () => {
  const SRC_DIST = SRC('src/routes/districts.js')

  it('D1 扣池与写履历在同一事务（beginTx → ... → commitTx）', () => {
    const iTx = SRC_DIST.indexOf('UPDATE admin_quota SET remaining_quota = remaining_quota - 1')
    const iIns = SRC_DIST.indexOf('INSERT INTO purchases', iTx)
    const iCommit = SRC_DIST.indexOf('db.commitTx()', iTx)
    expect(iTx).toBeGreaterThan(-1)
    expect(iIns, '没写 purchases ⇒ 商圈刷新不进闸门分母').toBeGreaterThan(iTx)
    expect(iCommit).toBeGreaterThan(iIns)
  })

  it('D2 空数据分支在写入之前 return（空白数据不写行、不扣费）', () => {
    const iEmpty = SRC_DIST.indexOf('if (checkIfDataIsEmpty(result))')
    const iIns = SRC_DIST.indexOf('INSERT INTO purchases')
    expect(iEmpty).toBeGreaterThan(-1)
    expect(iEmpty).toBeLessThan(iIns)
    const seg = SRC_DIST.slice(iEmpty, iIns)
    expect(seg).toContain('quotaUsed: 0')
    expect(seg).toContain('return res.json')
  })

  it('D3 store_type 走常量（⛔ 不写字面量），且 radius 显式写 NULL', () => {
    expect(SRC_DIST).toContain('DISTRICT_STORE_TYPE')
    expect(SRC_DIST).toContain('DISTRICT_STORE_NAME_PREFIX')
    // INSERT 列清单里 radius 后面紧跟 NULL（不是 ?）
    const seg = SRC_DIST.slice(SRC_DIST.indexOf('INSERT INTO purchases'), SRC_DIST.indexOf('INSERT INTO purchases') + 700)
    expect(seg).toMatch(/radius,[\s\S]*?\) VALUES \(\?, \?, \?, \?, \?, NULL, \?, 1, 'active', \?\)/)
  })

  it('D4 源码里那条 INSERT 能真的执行（列数/占位符真匹配，不是写了段假 SQL）', () => {
    const db = getDb()
    const m = SRC_DIST.match(/INSERT INTO purchases \(([\s\S]*?)\)\s*VALUES \(([\s\S]*?)\)\s*`/)
    expect(m, '没解析到 districts.js 的 INSERT 语句').toBeTruthy()
    const cols = m[1].replace(/\s+/g, ' ').trim()
    const vals = m[2].replace(/\s+/g, ' ').trim()
    // 常量在源码里是 `${...}`，执行时替换成真实值；字面量 NULL / 1 / 'active' 原样保留
    const sqlVals = vals
      .replace(/\$\{DISTRICT_STORE_TYPE\}/g, "'district'")
      .replace(/\$\{DISTRICT_STORE_NAME_PREFIX\}/g, "'[商圈] '")
    const sql = `INSERT INTO purchases (${cols}) VALUES (${sqlVals})`
    const uid = mkUser(db, { quota: 5 })
    // 占位符个数必须等于我们传的参数个数（列数错了会在这里炸）
    const need = (sql.match(/\?/g) || []).length
    expect(need, '占位符个数应与 src/routes/districts.js 的 .run() 参数个数一致').toBe(7)
    const r = db.prepare(sql).run(uid, '[商圈] 徐家汇', 'district', 121.43, 31.195, '202609', '{"1001":{}}')
    const row = db.prepare(`SELECT store_type, radius, quota_used, status FROM purchases WHERE id = ?`).get(Number(r.lastInsertRowid))
    expect(row.store_type).toBe('district')
    expect(row.radius).toBeNull()
    expect(row.quota_used).toBe(1)
    expect(row.status).toBe('active')
    // 写完就进闸门分母
    expect(getOwnQuota(db, uid)).toBe(4)
  })
})

describe('E. 店门口径读点每一处都带过滤（防未来新增读点漏掉）', () => {
  const FILES = [
    'src/routes/sales-forecast.js',
    'src/routes/site-select.js',
    'src/routes/candidates.js',
    'src/routes/smartsteps.js',
    'src/routes/purchase-import.js',
    'src/utils/syncCore.js'
  ]
  // 这些文件里**所有** `FROM purchases` 都是店门口径（没有配额求和用途）
  for (const f of FILES) {
    it(`E ${f}`, () => {
      const src = SRC(f)
      const snippets = src.match(/FROM purchases[^`]*/g) || []
      expect(snippets.length, `${f} 里没找到 FROM purchases，守卫会变成假绿`).toBeGreaterThan(0)
      const bad = snippets.filter(s => !/excludeDistrictSql|storeOnlySql|STORE_ONLY_SQL/.test(s))
      expect(bad, `以下读点没排除商圈行：\n${bad.join('\n---\n')}`).toEqual([])
    })
  }

  it('E+ purchase.js 的按门店读点用 STORE_ONLY_SQL（配额求和处刻意不加）', () => {
    const src = SRC('src/routes/purchase.js')
    // 门店购买次数统计 / by-store / 批量导出取行 / 导出合并匹配
    expect((src.match(/STORE_ONLY_SQL/g) || []).length).toBeGreaterThanOrEqual(4)
    // 配额求和（quota 接口）不能被过滤掉，否则"已用次数"会少算商圈的
    const quotaSeg = src.slice(src.indexOf("SELECT COALESCE(SUM(quota_used), 0) as used"), src.indexOf('quota_history'))
    expect(quotaSeg).not.toContain('STORE_ONLY_SQL')
  })
})
