/**
 * 竞品 202612 导入前自检（只读，不碰生产库）
 *
 * 在**库副本**上跑 syncCore.buildPlan，对 26 → 4 的「集团下发 · 竞品门店」给出 counts，
 * 用来回答：总部重传新一期后，再下发到子公司会发生什么。
 *
 * 注意：competitors 的镜像匹配键是 `origin_row_id = 源行 id`（syncCore.js:474），
 *      而快照导入是「DELETE 旧行 + INSERT 新行」⇒ 重传后源行 id 全变。
 */
process.env.R4B_DB_PATH = process.env.R4B_DB_PATH || '/tmp/comp_sim.db'

const OWNER = Number(process.env.OWNER || 26)
const MEM = Number(process.env.MEM || 4)
const TAG = process.env.TAG || 'sim'

const { getDb } = await import('../../src/models/database.js')
const core = await import('../../src/utils/syncCore.js')
const db = getDb()

const mem = db.prepare('SELECT scope_json FROM org_members WHERE user_id = ?').get(MEM)
const scopeJson = mem ? mem.scope_json : null

function runOne(kind) {
  const p = core.buildPlan(db, {
    kind,
    direction: 'group_to_member',
    sourceUserId: OWNER,
    targetUserId: MEM,
    scopeJson,
    targetLabel: '泉膳(中国)投资有限公司',
  })
  const c = p.counts
  console.log(`[${TAG}] ${kind}  total=${c.total} added=${c.added} updated=${c.updated} deleted=${c.deleted} skipped=${c.skipped} noChange=${c.noChange} duplicate=${c.duplicate} outOfScope=${c.outOfScope}`)
  const dup = (p.items.duplicate || []).slice(0, 2)
  for (const d of dup) console.log(`   ↳ dup 源行${d.rowId} ${d.name || ''} by=${d.by} 命中行${d.matchedRowId}`)
  const del = (p.items.deleted || []).slice(0, 2)
  for (const d of del) console.log(`   ↳ del 镜像行${d.mirrorRowId} ${d.name || ''} reason=${d.reason}`)
  const add = (p.items.added || []).slice(0, 2)
  for (const d of add) console.log(`   ↳ add 源行${d.rowId} ${d.name || ''}`)
  return c
}

const before = {
  comp: runOne('competitors'),
  snap: runOne('competitor_snapshots'),
}

// 对照：目标侧现有镜像行数 / 源侧行数
const q = (sql, ...a) => db.prepare(sql).get(...a)
console.log(`[${TAG}] 源(26) competitors=${q('SELECT COUNT(*) c FROM competitors WHERE user_id=?', OWNER).c}  目标(${MEM}) competitors=${q('SELECT COUNT(*) c FROM competitors WHERE user_id=?', MEM).c}  目标镜像=${q('SELECT COUNT(*) c FROM competitors WHERE user_id=? AND origin_user_id=?', MEM, OWNER).c}`)
console.log(`[${TAG}] 明细表快照头: 源=${q('SELECT COUNT(*) c FROM competitor_snapshots WHERE user_id=?', OWNER).c} 目标=${q('SELECT COUNT(*) c FROM competitor_snapshots WHERE user_id=?', MEM).c}`)
