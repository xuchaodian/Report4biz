/**
 * VIP 到期日「显式续期」测试 —— v1.13.453
 *
 * 缺陷（自 v1.13.158 潜伏到 451 批审计才被翻出来）：
 *   `PUT /api/users/:id` 只要 `finalRole ∈ {vip, trial}` 就无条件
 *   `vip_until = calcVipUntil(finalRole)`，而 calcVipUntil 是「**今天** + N 天」。
 *   前端「用户管理 → 编辑」每次保存都会带 `role: form.role`（UsersView.vue:1525）⇒
 *
 *     管理员改邮箱 / 公司 / 配额 / 备注 —— 一切与权益无关的字段 ——
 *     都会把到期日静默重置为「今天 +365（vip）/ +30（trial）」
 *
 *   后果：trial 账号被编辑一次 = **永久试用**；vip 被编辑一次 = **永久 VIP**。
 *   界面上看不出来（弹窗只写「自保存之日起自动续期」），审计里也没有痕迹
 *   （原审计只 diff role/quota/email/company）。v1.13.446 起管理员频繁调配额，
 *   这条路径会被高频踩到。
 *
 * 修复口径（三条写入条件，缺一不写）：
 *   ① role 真的变了            ⇒ 按新角色自今日起算
 *   ② 显式 renew_vip=true      ⇒ 按**当前**角色自今日起算
 *   ③ 行内 vip_until 为空（脏数据）⇒ 补写一次（否则 trial 降级 SQL 永远匹配不到）
 *   其余情况一律不碰 vip_until。
 *
 * 本文件锁的是「不写」这一侧 —— 那正是原缺陷的形态，也是回归最容易再次踩中的地方。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDb = path.join(os.tmpdir(), `r4b-viprenew-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let express, getDb, server, base, seq = 0
const uniq = () => `t_vr_${process.pid}_${++seq}`

beforeAll(async () => {
  express = (await import('express')).default
  getDb = (await import('../src/models/database.js')).getDb
  getDb()
  const authRouter = (await import('../src/routes/auth.js')).default
  const usersRouter = (await import('../src/routes/users.js')).default

  const app = express()
  app.use(express.json())
  app.use('/api/auth', authRouter)
  app.use('/api/users', usersRouter)
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}`
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  try { fs.rmSync(tmpDb, { force: true }) } catch (e) { /* 忽略 */ }
})

const iso = (offsetDays) => new Date(Date.now() + offsetDays * 24 * 3600 * 1000).toISOString().slice(0, 10)
const DAYS = { vip: 365, trial: 30 }

let adminToken
beforeAll(async () => {
  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' })
  })
  const d = await r.json()
  adminToken = d.token || (d.data || {}).token
  if (!adminToken) throw new Error('前置失败：默认 admin 未种入')
  // A3 要给用户分配配额 ⇒ 池里得有额度，否则会先被「超出可用配额」挡掉（400），
  //   测不到「配额变更不动到期日」这件事。真额无关，只要够用。
  getDb().prepare('UPDATE admin_quota SET initial_quota = 100000, remaining_quota = 100000 WHERE id = 1').run()
})

const H = (t) => ({ Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' })
const POST = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: H(adminToken), body: JSON.stringify(body ?? {}) })
const PUT = (p, body) => fetch(`${base}${p}`, { method: 'PUT', headers: H(adminToken), body: JSON.stringify(body ?? {}) })
const GET = (p) => fetch(`${base}${p}`, { headers: H(adminToken) })

async function createUser(role) {
  const name = uniq()
  const r = await POST('/api/users', { username: name, email: `${name}@t.local`, password: 'Pw123456', role })
  const d = await r.json()
  return { id: d.user && d.user.id, user: d.user }
}

async function vipUntilOf(id) {
  const d = await (await GET('/api/users')).json()
  const u = (d.users || []).find((x) => x.id === id)
  return u ? u.vip_until : undefined
}

/** 直接把到期日改成一个可辨识的遥远日期，用于判断「有没有被动过」 */
const SENTINEL = '2099-06-15'
function pinVipUntil(id, value = SENTINEL) {
  getDb().prepare('UPDATE users SET vip_until = ? WHERE id = ?').run(value, id)
}

// ------------------------------------------------------- A. 「不该写」的那一侧
describe('A. 与权益无关的编辑不得刷新到期日（本缺陷的正面形态）', () => {
  it('A1 编辑 vip 的邮箱（role 原样回传）⇒ 到期日不动', async () => {
    const { id } = await createUser('vip')
    pinVipUntil(id)
    const r = await PUT(`/api/users/${id}`, { email: `e_${uniq()}@t.local`, role: 'vip' })
    expect(r.status).toBe(200)
    expect(await vipUntilOf(id)).toBe(SENTINEL)
  })

  it('A2 编辑 trial 的公司名 ⇒ 到期日不动（原缺陷里这一下就是 +30 天）', async () => {
    const { id } = await createUser('trial')
    pinVipUntil(id)
    await PUT(`/api/users/${id}`, { company: '泉膳集团', role: 'trial' })
    expect(await vipUntilOf(id)).toBe(SENTINEL)
  })

  it('A3 编辑 vip 的配额 ⇒ 到期日不动', async () => {
    const { id } = await createUser('vip')
    pinVipUntil(id)
    const r = await PUT(`/api/users/${id}`, { quota: 50, role: 'vip' })
    expect(r.status).toBe(200)
    expect(await vipUntilOf(id)).toBe(SENTINEL)
  })

  it('A4 只改密码（不传 role）⇒ 到期日不动', async () => {
    const { id } = await createUser('vip')
    pinVipUntil(id)
    await PUT(`/api/users/${id}`, { password: 'Pw654321' })
    expect(await vipUntilOf(id)).toBe(SENTINEL)
  })

  it('A5 原样保存 vip（role 未变、什么都没改）⇒ 不得产生 vip_until 写入', async () => {
    const { id } = await createUser('vip')
    pinVipUntil(id)
    const before = getDb().prepare('SELECT COUNT(*) AS c FROM audit_log WHERE target_id = ?').get(String(id)).c
    const r = await PUT(`/api/users/${id}`, { email: `only@t.local`, role: 'vip' })
    expect(r.status).toBe(200)
    // 审计里不得出现 vip_until 变更（这是「静默」二字的判据）
    const rows = getDb().prepare('SELECT detail FROM audit_log WHERE target_id = ? ORDER BY id DESC').all(String(id))
    const hit = rows.slice(0, rows.length - before).some((x) => String(x.detail || '').includes('vip_until'))
    expect(hit).toBe(false)
    expect(await vipUntilOf(id)).toBe(SENTINEL)
  })
})

// ------------------------------------------------------------ B. 显式续期
describe('B. 显式续期 renew_vip', () => {
  it('B1 vip + renew_vip=true ⇒ 今天 +365 天', async () => {
    const { id } = await createUser('vip')
    pinVipUntil(id)
    const r = await PUT(`/api/users/${id}`, { role: 'vip', renew_vip: true })
    expect(r.status).toBe(200)
    expect(await vipUntilOf(id)).toBe(iso(DAYS.vip))
  })

  it('B2 trial + renew_vip=true ⇒ 今天 +30 天', async () => {
    const { id } = await createUser('trial')
    pinVipUntil(id)
    await PUT(`/api/users/${id}`, { role: 'trial', renew_vip: true })
    expect(await vipUntilOf(id)).toBe(iso(DAYS.trial))
  })

  it('B3 renew_vip 兼容 "1" / 1（表单勾选值可能是字符串）', async () => {
    const { id } = await createUser('trial')
    pinVipUntil(id)
    await PUT(`/api/users/${id}`, { role: 'trial', renew_vip: '1' })
    expect(await vipUntilOf(id)).toBe(iso(DAYS.trial))
  })

  it('B4 renew_vip=false / 不传 ⇒ 都不续期（默认不勾的语义）', async () => {
    for (const payload of [{ role: 'vip', renew_vip: false }, { role: 'vip' }]) {
      const { id } = await createUser('vip')
      pinVipUntil(id)
      await PUT(`/api/users/${id}`, payload)
      expect(await vipUntilOf(id), JSON.stringify(payload)).toBe(SENTINEL)
    }
  })

  it('B5 对普通用户传 renew_vip=true ⇒ 不得凭空造出到期日', async () => {
    const { id } = await createUser('user')
    await PUT(`/api/users/${id}`, { role: 'user', renew_vip: true })
    expect(await vipUntilOf(id)).toBeNull()
  })
})

// --------------------------------------------------------- C. 角色变更照旧
describe('C. 角色变更仍按新角色重算（不能被「默认不动」误伤）', () => {
  it('C1 user → vip ⇒ +365', async () => {
    const { id } = await createUser('user')
    await PUT(`/api/users/${id}`, { role: 'vip' })
    expect(await vipUntilOf(id)).toBe(iso(DAYS.vip))
  })

  it('C2 user → trial ⇒ +30', async () => {
    const { id } = await createUser('user')
    await PUT(`/api/users/${id}`, { role: 'trial' })
    expect(await vipUntilOf(id)).toBe(iso(DAYS.trial))
  })

  it('C3 trial → vip ⇒ 按 vip 重算 +365（角色变了，口径跟着变）', async () => {
    const { id } = await createUser('trial')
    pinVipUntil(id)
    await PUT(`/api/users/${id}`, { role: 'vip' })
    expect(await vipUntilOf(id)).toBe(iso(DAYS.vip))
  })

  it('C4 vip → user ⇒ 到期日清空（不留残留权值）', async () => {
    const { id } = await createUser('vip')
    await PUT(`/api/users/${id}`, { role: 'user' })
    expect(await vipUntilOf(id)).toBeNull()
  })
})

// ------------------------------------------------------- D. 脏数据 / 不变量
describe('D. 历史脏数据与全库不变量', () => {
  it('D1 role=vip 但 vip_until 为空（历史脏行）⇒ 保存时补写，避免永久白嫖', async () => {
    const { id } = await createUser('vip')
    getDb().prepare('UPDATE users SET vip_until = NULL WHERE id = ?').run(id)
    await PUT(`/api/users/${id}`, { email: `dirty_${uniq()}@t.local`, role: 'vip' })
    expect(await vipUntilOf(id)).toBe(iso(DAYS.vip))
  })

  it('D2 补写后 trial 可被到期降级 SQL 命中（vip_until 为 NULL 时永不命中）', async () => {
    const { id } = await createUser('trial')
    getDb().prepare('UPDATE users SET vip_until = NULL WHERE id = ?').run(id)
    await PUT(`/api/users/${id}`, { role: 'trial' })   // 触发补写
    expect(await vipUntilOf(id)).toBeTruthy()
    // 模拟到期
    getDb().prepare('UPDATE users SET vip_until = ? WHERE id = ?').run(iso(-1), id)
    getDb().prepare(
      "UPDATE users SET role='user', vip_until=NULL WHERE role='trial' AND vip_until IS NOT NULL AND vip_until < ?"
    ).run(new Date().toISOString().slice(0, 10))
    const d = await (await GET('/api/users')).json()
    const u = d.users.find((x) => x.id === id)
    expect(u.role).toBe('user')
  })

  it('D3 全库不变量：role ∈ {vip,trial} ⇒ vip_until 非空', async () => {
    const d = await (await GET('/api/users')).json()
    const bad = d.users.filter((u) => ['vip', 'trial'].includes(u.role) && !u.vip_until)
    expect(bad.map((u) => u.username)).toEqual([])
  })
})

// --------------------------------------------------------- E. 审计留痕
describe('E. 续期必须留痕（否则「谁把谁的 VIP 续到哪天」无从追溯）', () => {
  it('E1 renew_vip 写库后，审计 detail 里出现 vip_until 的 from/to', async () => {
    const { id } = await createUser('vip')
    pinVipUntil(id)
    await PUT(`/api/users/${id}`, { role: 'vip', renew_vip: true })
    const row = getDb().prepare(
      "SELECT detail FROM audit_log WHERE target_id = ? AND action LIKE '%update%' ORDER BY id DESC LIMIT 1"
    ).get(String(id))
    expect(row && row.detail).toBeTruthy()
    expect(String(row.detail)).toContain('vip_until')
    expect(String(row.detail)).toContain(SENTINEL)
  })
})

// ---------------------------------------------------------- F. 源码守卫
describe('F. 源码守卫（防回归到「无条件重算」）', () => {
  const ROOT = path.resolve(import.meta.dirname, '..')
  const usersSrc = fs.readFileSync(path.join(ROOT, 'src/routes/users.js'), 'utf8')
  const viewSrc = fs.readFileSync(path.resolve(ROOT, '../frontend/src/views/UsersView.vue'), 'utf8')

  it('F1 后端解构里有 renew_vip，且不再解构未使用的 vip_until', () => {
    // ⚠️ 只认 `const { … } = req.body` 那一行 —— 文件里多处 SELECT 也含
    //    `role, vip_until, company` 字样，全库正则匹配会误红。
    const line = usersSrc.split('\n').find((l) => l.includes('= req.body') && l.includes('renew_vip'))
    expect(line, '未找到 PUT 的 body 解构行').toBeTruthy()
    expect(line).toContain('renew_vip')
    expect(line).not.toContain('vip_until')
  })

  it('F2 写入条件必须含 roleChanged/wantRenew/脏数据补写三选一，⛔ 不得退回无条件 push', () => {
    // 抓出 VIP 段的 if 块，确认里面是条件写入而不是裸 push
    const i = usersSrc.indexOf("if (finalRole === 'vip' || finalRole === 'trial') {")
    expect(i).toBeGreaterThan(-1)
    const block = usersSrc.slice(i, i + 700)
    expect(block).toMatch(/roleChanged\s*\|\|\s*wantRenew\s*\|\|\s*!existingUser\.vip_until/)
    expect(block).toContain('calcVipUntil')
    // 裸写形态：if 块紧跟 updates.push 且中间没有 needWrite/if 判定
    expect(block).not.toMatch(/\)\s*\{\s*\n\s*updates\.push\('vip_until = \?'\)\s*\n\s*params\.push\(calcVipUntil/)
  })

  it('F3 审计字段列表含 vip_until', () => {
    const i = usersSrc.indexOf("['role', 'quota', 'email', 'company'")
    expect(i).toBeGreaterThan(-1)
    expect(usersSrc.slice(i, i + 60)).toContain('vip_until')
  })

  it('F4 前端编辑弹窗必须有「顺延到期日」勾选，且每次打开复位为 false', () => {
    expect(viewSrc).toContain('顺延到期日')
    expect(viewSrc).toMatch(/renew_vip:\s*false/)
    // 复位点至少两处：handleAdd + handleEdit
    expect((viewSrc.match(/renew_vip:\s*false/g) || []).length).toBeGreaterThanOrEqual(2)
  })

  it('F5 前端只在显式勾选时才发 renew_vip（⛔ 无条件带上）', () => {
    expect(viewSrc).toMatch(/if\s*\(\s*form\.renew_vip\s*&&\s*!vipRoleChanged\.value\s*\)/)
    // updateData 初始对象里不得直接写 renew_vip: true
    expect(viewSrc).not.toMatch(/const updateData = \{[^}]*renew_vip:\s*true/)
  })
})
