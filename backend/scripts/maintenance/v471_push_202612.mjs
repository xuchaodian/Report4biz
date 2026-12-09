/**
 * v1.13.471 竞品 2026-12 下发：集团(26) → 四家子公司
 *
 * 先 preview（只写审计批次，不写业务表），核对每家的
 * 「重挂 updated / 真新增 added / 真消失 deleted / 疑似重复 duplicate」再 commit。
 *
 * 用法：
 *   MODE=preview node scripts/maintenance/v471_push_202612.mjs
 *   MODE=commit  node scripts/maintenance/v471_push_202612.mjs
 *   MEMBERS=4,18,25,27 KINDONLY=competitors ...
 */
const BASE = process.env.BASE || 'http://127.0.0.1:3000'
const MODE = process.env.MODE || 'preview'
const MEMBERS = (process.env.MEMBERS || '4,18,25,27').split(',').map(s => Number(s.trim()))
const KINDS = (process.env.KINDS || 'competitors,competitor_snapshots').split(',').map(s => s.trim())

const { getDb } = await import('../../src/models/database.js')
const { signToken } = await import('../../src/utils/tokenAuth.js')
const db = getDb()
const hq = db.prepare('SELECT * FROM users WHERE id = ?').get(26)
const token = signToken(hq)

async function call(p, body) {
  const res = await fetch(BASE + p, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch (e) { json = { raw: text.slice(0, 300) } }
  return { status: res.status, json }
}

const nm = (id) => {
  const u = db.prepare('SELECT COALESCE(NULLIF(TRIM(company), \'\'), username) n FROM users WHERE id = ?').get(id)
  return u ? u.n : `user${id}`
}

console.log(`[471下发] MODE=${MODE} kinds=${KINDS.join('+')} 成员=${MEMBERS.join(',')}\n`)

const batches = []
for (const m of MEMBERS) {
  const pv = await call('/api/sync/preview', { direction: 'group_to_member', userId: m, kinds: KINDS })
  if (pv.status !== 200) {
    console.log(`✗ ${m} ${nm(m)} preview HTTP ${pv.status}: ${JSON.stringify(pv.json).slice(0, 260)}\n`)
    continue
  }
  const { counts, items, batchId } = pv.json
  const byKind = {}
  for (const bucket of ['added', 'updated', 'deleted', 'skipped', 'duplicate']) {
    for (const it of (items[bucket] || [])) {
      const k = it.kind || '?'
      byKind[k] = byKind[k] || { added: 0, updated: 0, deleted: 0, skipped: 0, duplicate: 0, pointerOnly: 0 }
      byKind[k][bucket]++
      if (it.pointerOnly) byKind[k].pointerOnly++
    }
  }
  console.log(`● ${m} ${nm(m)}  batch=${batchId}`)
  console.log(`  合计 total=${counts.total} added=${counts.added} updated=${counts.updated} deleted=${counts.deleted} `
    + `noChange=${counts.noChange} duplicate=${counts.duplicate} outOfScope=${counts.outOfScope}`)
  for (const [k, v] of Object.entries(byKind)) {
    console.log(`  · ${k.padEnd(22)} added=${v.added} updated=${v.updated}(纯指针 ${v.pointerOnly}) deleted=${v.deleted} `
      + `noChange=${v.skipped - (v.duplicate || 0)} duplicate=${v.duplicate}`)
  }
  const del = (items.deleted || []).slice(0, 3)
  for (const d of del) console.log(`   ↳ 删 ${d.kind} ${d.name || ''} reason=${d.reason}`)
  const dup = (items.duplicate || []).slice(0, 2)
  for (const d of dup) console.log(`   ↳ 重复 ${d.kind} ${d.name || ''} by=${d.by} 命中行=${d.matchedRowId}`)
  batches.push({ m, batchId, counts })

  if (MODE === 'commit') {
    const cm = await call('/api/sync/commit', { batchId })
    if (cm.status !== 200) {
      console.log(`   ✗ commit HTTP ${cm.status}: ${JSON.stringify(cm.json).slice(0, 260)}`)
    } else {
      const r = cm.json
      const a = r.applied || {}
      console.log(`   ✓ 提交 status=${r.batch?.status || r.status} inserted=${a.inserted} updated=${a.updated} deleted=${a.deleted} failed=${a.failed} snapshotRows=${a.snapshotRows || 0}`)
    }
  }
  console.log('')
}

console.log(`[471下发] ${MODE} 完成 ${batches.length}/${MEMBERS.length}`)
if (MODE === 'preview') console.log('批次已生成（status=preview）。核对无误后跑 MODE=commit。')
