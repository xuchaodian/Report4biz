/**
 * v1.13.471：竞品快照重传后下发 —— 过期指针必须「重挂」而不是「判重 + 删镜像」
 *
 * 事故（2026-12-09 实测，在库副本上真跑 buildPlan + applyPlan）：
 *   总部重传新一期竞品 → 导入是 `DELETE 旧行 + INSERT 新行` ⇒ 4641 行 id 全变；
 *   子公司镜像的 origin_row_id 全部指向已删除的旧源行。
 *   旧实现两步都错：
 *     ① 指针找不到镜像 ⇒ 落业务键判重（store_code 相同）⇒ 记 duplicate（只提示、不写入）
 *     ② 反向扫描发现「源行已不存在」⇒ 全部判 deleted 并真删
 *   最终 `status=success`、`deleted=3696 / added=0`，子公司竞品从 3696 变 0 —— **静默清空**。
 *
 * 修复（syncCore.js）：
 *   业务键命中时，若命中行是**本源产出的只读镜像**且它的指针已失效（origin_row_id 指向的
 *   源行不存在）⇒ 认领它、改挂到新源行（items.updated，pointerOnly 标记纯指针变更），
 *   并在反向扫描里跳过它。判据必须是「指针失效」——指针仍有效说明那是同一源账号的
 *   另一期快照（期次隔离），绝不可抢。
 *
 * 通过 R4B_DB_PATH 指向 /tmp 临时库，绝不触碰真实库。
 */
import { describe, it, expect, beforeAll } from 'vitest'
import os from 'node:os'
import path from 'node:path'

const tmpDb = path.join(os.tmpdir(), `r4b-repoint471-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let db, core

const SCOPE = JSON.stringify({ cities: ['上海市'], brands: [] })

function mkUser(id, name) {
  db.prepare(`INSERT INTO users (id, username, email, password, role, quota) VALUES (?,?,?,?,?,?)`)
    .run(id, name, `${name}@t.local`, 'x', 'user', 0)
}

function mkComp({
  uid, brand = '寿司郎', code, name, lat, lng, period = '2026-06',
  ro = 0, originUser = null, originRow = null, originOwner = null, status = '营业中'
}) {
  return db.prepare(`
    INSERT INTO competitors (store_code, brand, name, city, latitude, longitude, status, user_id,
                             sync_readonly, origin_user_id, origin_row_id, origin_owner, sync_batch_id, period)
    VALUES (?, ?, ?, '上海市', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(code, brand, name, lat, lng, status, uid, ro, originUser, originRow, originOwner,
         originUser ? 1 : null, period).lastInsertRowid
}

// 下发计划（集团 → 成员），competitors 单表路径
const push = (hq, sub) => core.buildPlan(db, {
  kind: 'competitors',
  direction: 'group_to_member',
  sourceUserId: hq,
  targetUserId: sub,
  scopeJson: SCOPE,
  belongUserId: sub,
  keyword: '',
  targetLabel: '总部测试'
})

const apply = (plan) => core.applyPlan(db, { plan, excluded: [], batchId: null, sourceLabel: '总部测试' })

const compsOf = (uid) => db.prepare('SELECT * FROM competitors WHERE user_id = ? ORDER BY id').all(uid) || []

// ---------------------------------------------------------------------------
// 主场景：重传 → 下发
// ---------------------------------------------------------------------------
const HQ = 61
const SUB = 62
const baseIds = []   // 首期总部行 id
const subIds = []    // 子公司镜像行 id

function reupload({ changeLatFor = [], changeStatusFor = [] } = {}) {
  const srcRows = compsOf(HQ)
  const snapped = srcRows.map(r => ({ ...r }))
  db.prepare('DELETE FROM competitors WHERE user_id = ?').run(HQ)
  const newIds = []
  for (const r of snapped) {
    const lat = changeLatFor.includes(r.store_code) ? r.latitude + 0.01 : r.latitude
    const st = changeStatusFor.includes(r.store_code) ? '店铺已关' : r.status
    newIds.push(mkComp({
      uid: HQ, code: r.store_code, name: r.name, lat, lng: r.longitude,
      period: '2026-12', status: st
    }))
  }
  return newIds
}

beforeAll(async () => {
  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  core = await import('../src/utils/syncCore.js')

  mkUser(HQ, 'hq471')
  mkUser(SUB, 'sub471')

  const seeds = [
    ['S001', '上海南京西路店', 31.2300, 121.4700],
    ['S002', '上海徐家汇店', 31.1950, 121.4370],
    ['S003', '上海陆家嘴店', 31.2400, 121.5000],
    ['S004', '上海五角场店', 31.3000, 121.5150],
    ['S005', '上海虹桥店', 31.1980, 121.3300]
  ]
  for (const [code, name, lat, lng] of seeds) {
    baseIds.push(mkComp({ uid: HQ, code, name, lat, lng, period: '2026-06' }))
  }
  // 子公司持 5 行只读镜像，origin_row_id 指向首期总部行
  compsOf(HQ).forEach((r, i) => {
    subIds.push(mkComp({
      uid: SUB, code: r.store_code, name: r.name, lat: r.latitude, lng: r.longitude,
      period: '2026-06', ro: 1, originUser: HQ, originRow: baseIds[i], originOwner: '总部测试'
    }))
  })
})

describe('A. 重传前基线：指针命中 ⇒ 全部 noChange', () => {
  it('5 行 noChange、0 updated、0 duplicate、0 deleted', () => {
    const p = push(HQ, SUB)
    expect(p.counts.noChange).toBe(5)
    expect(p.counts.updated).toBe(0)
    expect(p.counts.duplicate).toBe(0)
    expect(p.counts.deleted).toBe(0)
  })
})

describe('B. 🔴 重传后（源行 id 全变）：旧实现会清空子公司，修复后必须转 updated', () => {
  let plan = null
  let newIds = []

  it('模拟重传：DELETE 旧行 + INSERT 新行（2 家改坐标、1 家关店、2 家不变）', () => {
    newIds = reupload({ changeLatFor: ['S001', 'S003'], changeStatusFor: ['S005'] })
    expect(newIds.length).toBe(5)
    // id 全变（AUTOINCREMENT，不复用）
    expect(newIds.some(id => baseIds.includes(id))).toBe(false)
    // 镜像指针已经指向不存在的行
    const stale = compsOf(SUB).every(m => !newIds.includes(Number(m.origin_row_id)))
    expect(stale).toBe(true)
  })

  it('计划：updated=5 / duplicate=0 / deleted=0（旧实现是 duplicate=5 + deleted=5）', () => {
    plan = push(HQ, SUB)
    expect(plan.counts.updated).toBe(5)
    expect(plan.counts.duplicate).toBe(0)
    expect(plan.counts.deleted).toBe(0)
    expect(plan.counts.added).toBe(0)
    expect(plan.counts.noChange).toBe(0)
  })

  it('pointerOnly 精确：业务字段没变的 2 行标 pointerOnly，变了的 3 行带 changes', () => {
    const pointerOnly = plan.items.updated.filter(u => u.pointerOnly).map(u => u.rowId)
    const changed = plan.items.updated.filter(u => !u.pointerOnly)
    expect(pointerOnly.length).toBe(2)
    expect(changed.length).toBe(3)
    const fields = new Set(changed.flatMap(u => u.changes.map(c => (typeof c === 'string' ? c : c.field))))
    expect(fields.has('latitude')).toBe(true)
    expect(fields.has('status')).toBe(true)
    // 每条 updated 都能对上「旧指针 → 新源行」
    for (const u of plan.items.updated) {
      expect(newIds).toContain(Number(u.rowId))
      expect(baseIds).not.toContain(Number(u.rowId))
      expect(baseIds).toContain(Number(u.repointedFrom))
    }
  })

  it('apply：updated=5、inserted=0、deleted=0，子公司仍是 5 行（不清空、不新增）', () => {
    const plan2 = push(HQ, SUB)
    const res = apply(plan2)
    expect(res.updated).toBe(5)
    expect(res.inserted).toBe(0)
    expect(res.deleted).toBe(0)
    expect(res.failed).toBe(0)
    expect(compsOf(SUB).length).toBe(5)
  })

  it('apply 后指针已重挂到新源行、坐标/状态取新值、仍只读', () => {
    const rows = compsOf(SUB)
    const byCode = Object.fromEntries(rows.map(r => [r.store_code, r]))
    for (const [code, id] of Object.entries({ S001: newIds[0], S002: newIds[1], S003: newIds[2], S004: newIds[3], S005: newIds[4] })) {
      expect(Number(byCode[code].origin_row_id)).toBe(Number(id))
      expect(Number(byCode[code].origin_user_id)).toBe(HQ)
      expect(Number(byCode[code].sync_readonly)).toBe(1)
    }
    expect(Number(byCode.S001.latitude)).toBeCloseTo(31.2400, 6)   // 原 31.2300 +0.01
    expect(Number(byCode.S003.latitude)).toBeCloseTo(31.2500, 6)   // 原 31.2400 +0.01
    expect(byCode.S005.status).toBe('店铺已关')
    expect(Number(byCode.S002.latitude)).toBeCloseTo(31.1950, 6)   // 未变
  })

  it('再下发一次：noChange=5、deleted=0（幂等，指针已是新的）', () => {
    const p = push(HQ, SUB)
    expect(p.counts.noChange).toBe(5)
    expect(p.counts.updated).toBe(0)
    expect(p.counts.duplicate).toBe(0)
    expect(p.counts.deleted).toBe(0)
  })
})

describe('C. 期次隔离不被破坏：指针仍有效 ⇒ 仍是 duplicate，绝不抢', () => {
  const HQ2 = 63
  const SUB2 = 64
  let p1 = null
  let p2 = null

  it('源侧同店两期并存：子公司镜像是 06 期（指针有效），下发 12 期应判 duplicate', () => {
    mkUser(HQ2, 'hq471b')
    mkUser(SUB2, 'sub471b')
    p1 = mkComp({ uid: HQ2, code: 'T100', name: '两期测试店', lat: 31.1000, lng: 121.1000, period: '2026-06' })
    p2 = mkComp({ uid: HQ2, code: 'T100', name: '两期测试店', lat: 31.1000, lng: 121.1000, period: '2026-12' })
    mkComp({
      uid: SUB2, code: 'T100', name: '两期测试店', lat: 31.1000, lng: 121.1000,
      period: '2026-06', ro: 1, originUser: HQ2, originRow: p1, originOwner: '总部测试'
    })
    // 12 期行遍历时：指针不命中（镜像指向 06 行），业务键命中，但 06 源行仍在 ⇒ 不许抢
    const plan = push(HQ2, SUB2)
    expect(plan.counts.duplicate).toBe(1)
    expect(plan.counts.updated).toBe(0)
    expect(plan.counts.deleted).toBe(0)
    expect(plan.items.duplicate[0].rowId).toBe(Number(p2))
    expect(plan.items.duplicate[0].matchedRowId).toBeTruthy()
  })

  it('apply 后：镜像指针仍指向 06 期源行（没被改挂），也没多出一行', () => {
    const plan = push(HQ2, SUB2)
    apply(plan)
    const rows = compsOf(SUB2)
    expect(rows.length).toBe(1)
    expect(Number(rows[0].origin_row_id)).toBe(Number(p1))
    expect(Number(rows[0].origin_row_id)).not.toBe(Number(p2))
  })
})

describe('D. 安全边界：自建行 / 别人的镜像仍然只提示、绝不改写（单写者模型）', () => {
  const HQ3 = 65
  const SUB3 = 66
  const OTHER = 67
  let localId = null

  it('目标账号自建同店（origin_user_id=NULL）⇒ duplicate，apply 一字不改', () => {
    mkUser(HQ3, 'hq471c')
    mkUser(SUB3, 'sub471c')
    mkUser(OTHER, 'other471c')
    const src = mkComp({ uid: HQ3, code: 'L200', name: '自建冲突店', lat: 31.2000, lng: 121.2000 })
    localId = mkComp({ uid: SUB3, code: 'L200', name: '自建冲突店', lat: 31.2000, lng: 121.2000 })

    const plan = push(HQ3, SUB3)
    expect(plan.counts.duplicate).toBe(1)
    expect(plan.counts.updated).toBe(0)
    expect(plan.counts.added).toBe(0)
    expect(plan.items.duplicate[0].matchedIsLocal).toBe(true)

    const res = apply(plan)
    expect(res.updated).toBe(0)
    const row = db.prepare('SELECT * FROM competitors WHERE id = ?').get(localId)
    expect(row.origin_user_id).toBeNull()
    expect(Number(row.sync_readonly)).toBe(0)
    expect(Number(row.origin_row_id ?? 0)).toBe(0)
    expect(Number(src)).toBeGreaterThan(0)
  })

  it('别人的镜像（origin_user_id=第三方）⇒ duplicate，且不被抢', () => {
    const otherSrc = mkComp({ uid: OTHER, code: 'X300', name: '第三方店', lat: 31.3000, lng: 121.3000 })
    mkComp({
      uid: SUB3, code: 'X300', name: '第三方店', lat: 31.3000, lng: 121.3000,
      ro: 1, originUser: OTHER, originRow: otherSrc, originOwner: '第三方'
    })
    mkComp({ uid: HQ3, code: 'X300', name: '第三方店', lat: 31.3000, lng: 121.3000 })

    const plan = push(HQ3, SUB3)
    const dup = plan.items.duplicate.find(d => d.matchedOriginUserId === OTHER)
    expect(dup).toBeTruthy()
    expect(plan.items.updated.some(u => u.name === '第三方店')).toBe(false)

    apply(plan)
    const row = db.prepare('SELECT * FROM competitors WHERE user_id = ? AND store_code = ?').get(SUB3, 'X300')
    expect(Number(row.origin_user_id)).toBe(OTHER)
    expect(Number(row.origin_row_id)).toBe(Number(otherSrc))
  })
})

describe('E. markers 回归：普通更新仍写业务字段，且 origin_row_id 不被写坏', () => {
  const HQ4 = 72
  const SUB4 = 73
  let srcId = null
  let mirId = null

  it('门店改名后下发 ⇒ updated=1，镜像 origin_row_id 仍等于源行 id', () => {
    mkUser(HQ4, 'hq471d')
    mkUser(SUB4, 'sub471d')
    const mk = (uid, ro, oUser, oRow) => db.prepare(`
      INSERT INTO markers (name, store_code, city, brand, latitude, longitude, user_id,
                           sync_readonly, origin_user_id, origin_row_id, origin_owner, sync_batch_id)
      VALUES (?, 'M400', '上海市', '泉膳', 31.4, 121.4, ?, ?, ?, ?, ?, ?)
    `).run('回归测试店', uid, ro, oUser, oRow, oUser ? '总部测试' : null, oUser ? 1 : null)
      .lastInsertRowid

    srcId = mk(HQ4, 0, null, null)
    mirId = mk(SUB4, 1, HQ4, srcId)

    db.prepare('UPDATE markers SET name = ? WHERE id = ?').run('回归测试店（改名）', srcId)

    const plan = core.buildPlan(db, {
      kind: 'markers', direction: 'group_to_member',
      sourceUserId: HQ4, targetUserId: SUB4, scopeJson: SCOPE, belongUserId: SUB4,
      keyword: '', targetLabel: '总部测试'
    })
    expect(plan.counts.updated).toBe(1)
    expect(plan.items.updated[0].pointerOnly).toBe(false)

    const res = core.applyPlan(db, { plan, excluded: [], batchId: null, sourceLabel: '总部测试' })
    expect(res.updated).toBe(1)

    const row = db.prepare('SELECT * FROM markers WHERE id = ?').get(mirId)
    expect(row.name).toBe('回归测试店（改名）')
    expect(Number(row.origin_row_id)).toBe(Number(srcId))
    expect(Number(row.sync_readonly)).toBe(1)
  })
})
