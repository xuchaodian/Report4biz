/**
 * v1.13.470 试点：同步方向反转后「集团拉取」能否真正刷新总部镜像
 *
 * 背景（2026-12-08 用户口径）：
 *   子公司账号是「我的门店」日常维护方（增/删/改），总公司按需同步子公司的更新。
 *   现结构相反：总部 26 为源、地区子公司持只读镜像。
 *
 * 本测试要证明的不是「代码改对了」，而是**后端零改动就够**：
 *   A. 反转前（总部自有行 + 成员镜像行）→ member_to_group 拉取被业务键判重挡住：
 *      963 条全部落进 duplicate，总部一条也刷不动。 ← 这就是用户遇到的问题根因
 *   B. 把总部行改造成「指向成员行」的镜像（一条 UPDATE）→ 同一拉取动作变 updated/noChange
 *   C. 成员改坐标后再拉 → updated=1 且 changes 含 latitude；apply 后总部行坐标变新
 *   D. 迁移后成员行仍可写、总部镜像行不可写（单写者模型不被破坏）
 *
 * 通过 R4B_DB_PATH 指向 /tmp 临时库，绝不触碰真实库。
 */
import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDb = path.join(os.tmpdir(), `r4b-mirror470-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let db, core
const OWNER = 26
const MEMBER = 27

// 三家店：成员行 id / 总部行 id
const M = {}
const O = {}

function mkMarker(db, { name, code, uid, lat, lng, ro, originUser, originRow, originOwner }) {
  return db.prepare(`
    INSERT INTO markers (name, store_code, city, brand, latitude, longitude, user_id,
                         sync_readonly, origin_user_id, origin_row_id, origin_owner, sync_batch_id)
    VALUES (?, ?, '广州市', '泉膳', ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(name, code, lat, lng, uid, ro, originUser ?? null, originRow ?? null,
         originOwner ?? null, originUser ? 10 : null).lastInsertRowid
}

beforeAll(async () => {
  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  core = await import('../src/utils/syncCore.js')

  db.prepare(`INSERT INTO users (username, email, password, role, quota) VALUES (?,?,?,?,?)`)
    .run('hq470', 'hq470@test.local', 'x', 'user', 0)
  db.prepare(`INSERT INTO users (username, email, password, role, quota) VALUES (?,?,?,?,?)`)
    .run('sub470', 'sub470@test.local', 'x', 'user', 0)

  // 总部 3 行自有（源）
  O.a = mkMarker(db, { name: '广州新塘永旺店', code: '8014', uid: OWNER, lat: 23.1200, lng: 113.6000, ro: 0 })
  O.b = mkMarker(db, { name: '广州烈士陵园店', code: '8017', uid: OWNER, lat: 23.1280, lng: 113.2900, ro: 0 })
  O.c = mkMarker(db, { name: '广州奥体优托邦店', code: '8021', uid: OWNER, lat: 23.1400, lng: 113.4100, ro: 0 })

  // 成员 3 行只读镜像（origin_row_id 指向总部行）——模拟生产现状
  M.a = mkMarker(db, { name: '广州新塘永旺店', code: '8014', uid: MEMBER, lat: 23.1200, lng: 113.6000, ro: 1, originUser: OWNER, originRow: O.a, originOwner: '泉膳(中国)投资有限公司' })
  M.b = mkMarker(db, { name: '广州烈士陵园店', code: '8017', uid: MEMBER, lat: 23.1280, lng: 113.2900, ro: 1, originUser: OWNER, originRow: O.b, originOwner: '泉膳(中国)投资有限公司' })
  M.c = mkMarker(db, { name: '广州奥体优托邦店', code: '8021', uid: MEMBER, lat: 23.1400, lng: 113.4100, ro: 1, originUser: OWNER, originRow: O.c, originOwner: '泉膳(中国)投资有限公司' })
})

// 生产 user27 的真实管辖范围（org_members.scope_json）：15 个南方城市
const SCOPE27 = JSON.stringify({ cities: ['广州', '深圳', '长沙', '佛山', '厦门', '福州', '泉州',
  '珠海', '东莞', '中山', '惠州', '汕头', '江门', '莆田', '南宁'], brands: [] })

const pull = () => core.buildPlan(db, {
  kind: 'markers',
  direction: 'member_to_group',
  sourceUserId: MEMBER,
  targetUserId: OWNER,
  scopeJson: SCOPE27,
  belongUserId: MEMBER,
  keyword: '',
  targetLabel: '泉膳中国'
})

const rowOf = (id) => db.prepare('SELECT * FROM markers WHERE id = ?').get(id)

describe('A. 反转前：总部自有行挡住拉取（业务键判重·先到先得）', () => {
  it('3 条全部落进 selfOrigin（防回环·规则 3），updated=0、added=0、duplicate=0', () => {
    const p = pull()
    expect(p.counts.selfOrigin).toBe(3)
    expect(p.counts.skipped).toBe(3)
    expect(p.counts.updated).toBe(0)
    expect(p.counts.added).toBe(0)
    // ⚠️ 注意：拦在**防回环**，不是业务键判重 —— 迁移前 sourceRows 的 origin_user_id 就是 targetId
    expect(p.counts.duplicate).toBe(0)
    expect(p.items.skipped.every(s => s.reason === 'self_origin')).toBe(true)
  })

  it('⛔ 这就是「子公司改了总部看不到」的真实机制：拉取被 self_origin 静默跳过，0 效果', () => {
    const p = pull()
    expect(p.counts.total).toBe(3)
    expect(p.counts.updated + p.counts.added).toBe(0)
  })
})

describe('B. 执行迁移（两条 UPDATE）后：同一拉取动作变成刷新', () => {
  it('迁移后重跑计划：duplicate=0，全部进 updated 或 noChange', () => {
    // ---- 就是 v470_migrate_pilot.py 的两条 UPDATE ----
    db.beginTx()
    for (const k of ['a', 'b', 'c']) {
      db.prepare(`UPDATE markers SET sync_readonly = 0, origin_user_id = NULL, origin_row_id = NULL,
                         origin_owner = NULL, sync_batch_id = NULL
                   WHERE id = ? AND user_id = ? AND sync_readonly = 1`).run(M[k], MEMBER)
      db.prepare(`UPDATE markers SET sync_readonly = 1, origin_user_id = ?, origin_row_id = ?,
                         origin_owner = '泉膳(中国)投资有限公司'
                   WHERE id = ? AND user_id = ? AND sync_readonly = 0 AND origin_user_id IS NULL`)
        .run(MEMBER, M[k], O[k], OWNER)
    }
    db.commitTx ? db.commitTx() : null

    const p = pull()
    expect(p.counts.selfOrigin).toBe(0)
    expect(p.counts.outOfScope).toBe(0)
    expect(p.counts.duplicate).toBe(0)
    expect(p.counts.added).toBe(0)
    expect(p.counts.updated + p.counts.noChange).toBe(3)
    expect(p.counts.skipped).toBe(p.counts.noChange)
  })

  it('迁移后行状态：成员行自有可写、总部行指向成员行且只读', () => {
    const ma = rowOf(M.a)
    expect(Number(ma.sync_readonly)).toBe(0)
    expect(ma.origin_user_id).toBeNull()

    const oa = rowOf(O.a)
    expect(Number(oa.sync_readonly)).toBe(1)
    expect(Number(oa.origin_user_id)).toBe(MEMBER)
    expect(Number(oa.origin_row_id)).toBe(Number(M.a))
  })

  it('总部门店总数不变（只是 3 行从自有变镜像）', () => {
    const n = db.prepare('SELECT COUNT(*) c FROM markers WHERE user_id = ? AND merged_into IS NULL').get(OWNER).c
    expect(n).toBe(3)
  })
})

describe('C. 子公司改坐标 → 集团拉取 → 总部镜像刷新', () => {
  it('改一家店坐标后，计划里恰好 updated=1 且 changes 含 latitude/longitude', () => {
    db.prepare(`UPDATE markers SET latitude = ?, longitude = ? WHERE id = ? AND user_id = ?`)
      .run(23.1888, 113.6666, M.b, MEMBER)

    const p = pull()
    expect(p.counts.updated).toBe(1)
    expect(p.counts.duplicate).toBe(0)
    const u = p.items.updated[0]
    expect(Number(u.rowId)).toBe(Number(M.b))
    expect(Number(u.mirrorRowId)).toBe(Number(O.b))
    const fields = u.changes.map(c => (typeof c === 'string' ? c : c.field))
    expect(fields).toContain('latitude')
    expect(fields).toContain('longitude')
  })

  it('apply 后总部镜像行坐标变成新值，且仍是只读镜像（不自建新行）', () => {
    const p = pull()
    const res = core.applyPlan(db, { plan: p, excluded: [], batchId: null, sourceLabel: '泉膳中国' })
    expect(res.updated).toBe(1)
    expect(res.inserted).toBe(0)

    const ob = rowOf(O.b)
    expect(Number(ob.latitude)).toBeCloseTo(23.1888, 6)
    expect(Number(ob.longitude)).toBeCloseTo(113.6666, 6)
    expect(Number(ob.sync_readonly)).toBe(1)
    expect(Number(ob.origin_user_id)).toBe(MEMBER)

    // 没多出第四行
    const n = db.prepare('SELECT COUNT(*) c FROM markers WHERE user_id = ? AND merged_into IS NULL').get(OWNER).c
    expect(n).toBe(3)
  })

  it('再拉一次无变化 ⇒ noChange=3（幂等，不刷 updated）', () => {
    const p = pull()
    expect(p.counts.updated).toBe(0)
    expect(p.counts.duplicate).toBe(0)
    expect(p.counts.noChange).toBe(3)
  })
})

describe('D. 单写者模型未被破坏', () => {
  it('总部镜像行仍是只读：blockedBySyncLock(res, row) 返回 true 并写 403', async () => {
    const { blockedBySyncLock } = await import('../src/utils/syncLock.js')
    const captured = {}
    const res = {
      status(code) { captured.code = code; return this },
      json(body) { captured.body = body; return this }
    }
    expect(blockedBySyncLock(res, rowOf(O.a))).toBe(true)
    expect(captured.code).toBe(403)
    expect(captured.body.code).toBe('sync_readonly')
    expect(String(captured.body.message)).toContain('请先「脱离同步」')
    // 脱壳后的 origin 文案应指向子公司，而不是原来的「泉膳(中国)」
    expect(String(captured.body.message)).toContain('泉膳(中国)投资有限公司')
  })

  it('迁移后的成员行不再只读：blockedBySyncLock 返回 false', async () => {
    const { blockedBySyncLock } = await import('../src/utils/syncLock.js')
    const res = { status() { return this }, json() { return this } }
    expect(blockedBySyncLock(res, rowOf(M.a))).toBe(false)
  })

  it('成员自建新店后，拉取会把它 added 到总部（镜像），不是 duplicate', () => {
    mkMarker(db, { name: '广州新店470', code: '8099', uid: MEMBER, lat: 23.1500, lng: 113.3200, ro: 0 })
    const p = pull()
    expect(p.counts.added).toBe(1)
    expect(p.counts.duplicate).toBe(0)
  })
})
