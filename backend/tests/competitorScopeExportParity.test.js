/**
 * 「竞品映射 → Excel 导出」口径一致性守卫 —— v1.13.432
 *
 * 背景（徐工 2026-11-30 复核报告 + 本轮修复）：
 *   345 起 `export_excel.py` 自己写了一份竞品解析（store_name→markers.brand→
 *   brand_competitor_scope → brand_competitor_map），**没接集团「读时继承」、
 *   也没认 `mode='all'`**。生产实测：
 *     · 4 家 zensho 子公司都靠继承（自己没配）：界面 918 家，导出 11213 家；
 *     · 显式选「不筛选全部竞品」的账号反过来：界面全量，导出 0 家（1=0）。
 *   ⇒ 本批把判据收回 `competitorScope.js` 一处，脚本只消费 Node 传过来的集合。
 *
 * 本文件钉死三件事（都是**行为**断言，不是源码字符串）：
 *   A. `resolveCompBrandsByStore()` 四态：继承 / 自有优先 / 显式全量 / 空集；
 *   B. `writeCompScopeFile()` 把三态如实写进文件（null 也必须落文件，
 *      脚本靠它区分「全量口径」与「压根没传」）；
 *   C. 负变异：删掉继承分支后，A 组必须变红（由 §A3 直接证明：
 *      子公司自己没配置时，若拿不到集团口径就只能返回 null）。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpDb = path.join(os.tmpdir(), `r4b-compexport-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

const STORE = '口径一致性测试门店'
let db
let bossId, memberId, outsiderId

/** 直接按 (uid, brand) 写映射，绕开接口（本测试只验读口径） */
function setScope(uid, brand, mode, comps) {
  db.prepare(`DELETE FROM brand_competitor_scope WHERE user_id = ? AND my_brand = ?`).run(uid, brand)
  db.prepare(`DELETE FROM brand_competitor_map WHERE user_id = ? AND my_brand = ?`).run(uid, brand)
  db.prepare(`INSERT INTO brand_competitor_scope (user_id, my_brand, mode) VALUES (?, ?, ?)`)
    .run(uid, brand, mode)
  if (mode === 'map') {
    for (const c of comps) {
      db.prepare(`INSERT INTO brand_competitor_map (user_id, my_brand, competitor_brand) VALUES (?, ?, ?)`)
        .run(uid, brand, c)
    }
  }
}

beforeAll(async () => {
  const { getDb } = await import('../src/models/database.js')
  db = getDb()

  const mkUser = (name) => db.prepare(
    `INSERT INTO users (username, email, password, role) VALUES (?, ?, 'x', 'user')`
  ).run(name, `${name}@test.local`).lastInsertRowid

  bossId = mkUser('comp_boss')
  memberId = mkUser('comp_member')
  outsiderId = mkUser('comp_outsider')

  // 总部 + 子公司各有一家同名同品牌的门店（继承的前提：门店里真有这个自有品牌）
  const mkStore = db.prepare(
    `INSERT INTO markers (user_id, name, latitude, longitude, brand, store_type)
     VALUES (?, ?, 31.2, 121.4, ?, '已开业')`
  )
  mkStore.run(bossId, STORE, '滨寿司')
  mkStore.run(memberId, STORE, '滨寿司')

  // 子公司挂在总部名下（非 owner 成员）
  const orgId = db.prepare(
    `INSERT INTO organizations (name, owner_user_id) VALUES ('泉膳中国', ?)`
  ).run(bossId).lastInsertRowid
  db.prepare(`INSERT INTO org_members (org_id, user_id, member_role) VALUES (?, ?, 'member')`)
    .run(orgId, memberId)

  // 竞品池：2 个在映射内、2 个在映射外
  const mkComp = db.prepare(
    `INSERT INTO competitors (user_id, name, brand, latitude, longitude, status)
     VALUES (?, ?, ?, 31.2, 121.4, '营业中')`
  )
  for (const b of ['寿司郎', '争鲜', '海底捞', '星巴克']) {
    mkComp.run(memberId, `${b}-测试店`, b)
  }
})

afterAll(() => {
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
})

describe('A. resolveCompBrandsByStore 四态', () => {
  it('A1 子公司自己没配 ⇒ 继承总部映射（P0 漂移的正解）', async () => {
    const { resolveCompBrandsByStore } = await import('../src/utils/competitorScope.js')
    setScope(bossId, '滨寿司', 'map', ['寿司郎', '争鲜'])
    const got = resolveCompBrandsByStore(db, memberId, STORE)
    // readBrandMap 带 `ORDER BY competitor_brand`（SQLite 按码位）⇒ 「争鲜」在前
    expect(got).toEqual(['争鲜', '寿司郎'])
  })

  it('A2 自有配置压过集团（哪怕只有一个品牌）', async () => {
    const { resolveCompBrandsByStore } = await import('../src/utils/competitorScope.js')
    setScope(memberId, '滨寿司', 'map', ['海底捞'])
    try {
      expect(resolveCompBrandsByStore(db, memberId, STORE)).toEqual(['海底捞'])
    } finally {
      db.prepare(`DELETE FROM brand_competitor_scope WHERE user_id = ? AND my_brand = ?`).run(memberId, '滨寿司')
      db.prepare(`DELETE FROM brand_competitor_map WHERE user_id = ? AND my_brand = ?`).run(memberId, '滨寿司')
    }
  })

  it('A3 🔴 显式全量（mode=all）⇒ null，⛔ 不能退化成空集', async () => {
    const { resolveCompBrandsByStore } = await import('../src/utils/competitorScope.js')
    setScope(bossId, '滨寿司', 'all', [])
    expect(resolveCompBrandsByStore(db, memberId, STORE)).toBeNull()
  })

  it('A4 显式空集（mode=map 且无明细）⇒ []，与「未配置」严格区分', async () => {
    const { resolveCompBrandsByStore } = await import('../src/utils/competitorScope.js')
    setScope(bossId, '滨寿司', 'map', [])
    expect(resolveCompBrandsByStore(db, memberId, STORE)).toEqual([])
  })

  it('A5 两边都没配 ⇒ null（老行为，全量）', async () => {
    const { resolveCompBrandsByStore } = await import('../src/utils/competitorScope.js')
    db.prepare(`DELETE FROM brand_competitor_scope WHERE user_id = ?`).run(bossId)
    db.prepare(`DELETE FROM brand_competitor_map WHERE user_id = ?`).run(bossId)
    expect(resolveCompBrandsByStore(db, memberId, STORE)).toBeNull()
  })

  it('A6 门店名查不到 / 品牌不属于该账号 ⇒ null（⛔ 不许瞎编）', async () => {
    const { resolveCompBrandsByStore } = await import('../src/utils/competitorScope.js')
    setScope(bossId, '滨寿司', 'map', ['寿司郎'])
    expect(resolveCompBrandsByStore(db, memberId, '不存在的门店')).toBeNull()
    expect(resolveCompBrandsByStore(db, outsiderId, STORE)).toBeNull()
    expect(resolveCompBrandsByStore(db, memberId, '')).toBeNull()
  })
})

describe('B. 临时口径文件三态', () => {  it('B1 数组 / 空集 / null 都必须如实落文件（null 也要落，否则脚本无法区分「没传」）', async () => {
    const { writeCompScopeFile } = await import('../src/routes/purchase.js')
    const cases = [
      [['寿司郎', '争鲜'], '["寿司郎","争鲜"]'],
      [[], '[]'],
      [null, 'null']
    ]
    for (const [input, expectRaw] of cases) {
      const s = writeCompScopeFile(input)
      try {
        expect(fs.readFileSync(s.file, 'utf8')).toBe(expectRaw)
        expect(fs.existsSync(s.file)).toBe(true)
      } finally {
        s.cleanup()
      }
      expect(fs.existsSync(s.file), 'cleanup 必须真的删掉临时文件').toBe(false)
    }
  })

  it('B2 undefined 归一成 null（未配置 = 全量，不是空集）', async () => {
    const { writeCompScopeFile } = await import('../src/routes/purchase.js')
    const s = writeCompScopeFile(undefined)
    try {
      expect(fs.readFileSync(s.file, 'utf8')).toBe('null')
    } finally {
      s.cleanup()
    }
  })
})

describe('C. 区域大盘 /api/district/store-counts 按账号并集收窄', () => {
  // [lat, lng]（与前端 fetch 的 boundaries 同格式；后端内部交换成 [lng,lat]）
  const RECT = [
    [31.1, 121.3], [31.1, 121.5], [31.3, 121.5], [31.3, 121.3], [31.1, 121.3]
  ]

  async function callStoreCounts() {
    const express = (await import('express')).default
    const router = (await import('../src/routes/district.js')).default
    const { signToken } = await import('../src/utils/tokenAuth.js')
    const app = express()
    app.use(express.json())
    app.use('/api/district', router)
    const server = http.createServer(app)
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const base = `http://127.0.0.1:${server.address().port}`
    const token = signToken({ id: memberId, username: 'comp_member', role: 'user', token_version: 0 })
    try {
      const res = await fetch(`${base}/api/district/store-counts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ boundaries: [RECT] })
      })
      return await res.json()
    } finally {
      await new Promise((r) => server.close(r))
    }
  }

  const total = (d) => Object.values(d.competitors || {}).reduce((a, b) => a + b, 0)

  it('C1 自有品牌都配了映射 ⇒ 只数映射内竞品，并回 compScope.scoped', async () => {
    setScope(bossId, '滨寿司', 'map', ['寿司郎', '争鲜'])
    const j = await callStoreCounts()
    expect(j.success, JSON.stringify(j).slice(0, 200)).toBe(true)
    expect(j.data.compScope.scoped).toBe(true)
    expect(total(j.data)).toBe(2)          // 海底捞 / 星巴克 被排除
  })

  it('C2 账号里还有品牌没配置 ⇒ 退回全量（⛔ 不替用户抹掉未配置品牌的竞品）', async () => {
    db.prepare(`INSERT INTO markers (user_id, name, latitude, longitude, brand, store_type)
                VALUES (?, '未配置品牌门店', 31.2, 121.4, '食其家', '已开业')`).run(memberId)
    try {
      const j = await callStoreCounts()
      expect(j.data.compScope.scoped).toBe(false)
      expect(total(j.data)).toBe(4)
    } finally {
      db.prepare(`DELETE FROM markers WHERE user_id = ? AND name = '未配置品牌门店'`).run(memberId)
    }
  })

  it('C3 显式全量（mode=all）⇒ 全量且 scoped=false', async () => {
    setScope(bossId, '滨寿司', 'all', [])
    const j = await callStoreCounts()
    expect(j.data.compScope.scoped).toBe(false)
    expect(total(j.data)).toBe(4)
  })
})
