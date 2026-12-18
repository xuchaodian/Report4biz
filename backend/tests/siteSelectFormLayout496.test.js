/**
 * 496 · 智能选址页面四项修正（v1.13.496，业主 2026-12-18）
 *
 *   ① 城市下拉：placeholder 改为「用于本地网格初筛」、不可清空，且必选 1 个城市
 *      （前端 canRun 要求 form.city 非空；后端 parseParams 也拒绝空城市）
 *   ② 账号额度：读取本账号实际可用剩余次数（账号授权剩余 getOwnQuota ∩ 物理池），
 *      ⛔ 不再直接报平台物理池余额；estimate/rank/coarse 的 remaining 同口径
 *   ③ 「联通账期」改名「联通月份」
 *   ④ 饱和保护整行展示（跨 3 列），控件 + 提示同一行；窄屏允许折行
 *
 * ⚠️ 守卫规范：扫源码前先剥注释（注释里有旧文案/旧标签会假红）。
 */

import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')
const VIEW = path.join(ROOT, 'frontend/src/views/SiteSelectView.vue')
const ROUTE = path.join(ROOT, 'backend/src/routes/site-select.js')

const rawVue = fs.readFileSync(VIEW, 'utf8')
const rawRoute = fs.readFileSync(ROUTE, 'utf8')

/** 剥 HTML 注释 + JS 注释（保留字符串字面量内容） */
function stripAll(src) {
  let out = ''
  let i = 0
  let state = 'code'
  const isJs = (v) => v === "'" || v === '"' || v === '`'
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; i += 2; continue }
      if (c === '/' && n === '*') { state = 'block'; i += 2; continue }
      if (isJs(c)) { state = c === "'" ? 'single' : c === '"' ? 'double' : 'template'; out += c; i++; continue }
      out += c; i++; continue
    }
    if (state === 'line') { if (c === '\n') { state = 'code'; out += c } i++; continue }
    if (state === 'block') { if (c === '*' && n === '/') { state = 'code'; i += 2; continue } i++; continue }
    out += c
    if (c === '\\') { out += n || ''; i += 2; continue }
    if (state === 'single' && c === "'") state = 'code'
    else if (state === 'double' && c === '"') state = 'code'
    else if (state === 'template' && c === '`') state = 'code'
    i++
  }
  return out.replace(/<!--[\s\S]*?-->/g, '')
}

const vue = stripAll(rawVue)
const route = stripAll(rawRoute)
const tplEnd = vue.indexOf('<script setup')
const tpl = tplEnd > 0 ? vue.slice(0, tplEnd) : vue
const script = tplEnd > 0 ? vue.slice(tplEnd) : ''

describe('496 ① 城市必选', () => {
  it('A1 城市下拉 placeholder=用于本地网格初筛，且不带 clearable / 可留空', () => {
    const line = tpl.split('\n').find((l) => l.includes('v-model="form.city"'))
    expect(line, '找不到城市下拉').toBeTruthy()
    expect(line).toContain('placeholder="用于本地网格初筛"')
    expect(line).not.toContain('clearable')
    expect(tpl).not.toContain('可留空')
  })

  it('A2 前端 canRun 要求已选城市（且不把余额当门禁）', () => {
    expect(script).toMatch(/const canRun = computed\(\(\) => !!form\.city && bboxArea\.value > 0 && bboxArea\.value <= 400\)/)
    expect(script).not.toMatch(/canRun = computed\([^\n]*remaining\.value\s*>\s*0/)
  })

  it('A3 后端 parseParams 拒绝空城市，且 params 复用校验后的 city', () => {
    expect(route).toContain('请先选择城市（用于本地网格初筛）')
    expect(route).toMatch(/if \(!city\) \{\s*errors\.push\(\{ field: 'city'/)
    expect(route).not.toContain("city: String(src.city || '').trim(),")
  })
})

describe('496 ② 账号额度读取本账号实际剩余', () => {
  it('B1 /quota 用 getOwnQuota（与个人中心同口径）并返回 own/pool', () => {
    expect(route).toMatch(/function accountRemaining\(db, userId\) \{\s*return Math\.min\(getPoolRemaining\(db\), getOwnQuota\(db, userId\)\)/)
    const q = route.slice(route.indexOf("router.get('/quota'"), route.indexOf("router.post('/coarse'"))
    expect(q).toContain('getOwnQuota(db, req.user?.id)')
    expect(q).toMatch(/remaining: Math\.min\(pool, own\)/)
    expect(q).not.toMatch(/data:\s*\{\s*remaining:\s*getPoolRemaining/)
  })

  it('B2 estimate/rank/coarse 回传的 remaining 统一为账号可用（⛔ 不再裸报物理池）', () => {
    expect(route).toContain('const remaining = accountRemaining(db, user?.id)')
    const tail = route.slice(route.indexOf("router.post('/rank'"))
    expect(tail).not.toContain('remaining: getPoolRemaining(db)')
    expect(tail).toContain('remaining: accountRemaining(db, user?.id)')
    const coarse = route.slice(route.indexOf("router.post('/coarse'"), route.indexOf("router.post('/estimate'"))
    expect(coarse).not.toContain('remaining: getPoolRemaining(db)')
    expect(coarse).toContain('remaining: accountRemaining(db, user?.id)')
  })

  it('B3 rank 先校验物理池、再校验账号额度（403 own_quota_exhausted），最后才熔断/精算', () => {
    const iPool = route.indexOf('const remainingBefore = getPoolRemaining(db)')
    const iOwn = route.indexOf('const ownBefore = getOwnQuota(db, user?.id)')
    const iBurn = route.indexOf('if (needFromPool > SITE_BURN_CONFIRM && p.confirmBurn !== needFromPool)')
    expect(iPool).toBeGreaterThan(-1)
    expect(iOwn).toBeGreaterThan(iPool)
    expect(iBurn).toBeGreaterThan(iOwn)
    expect(tailHas()).toBe(true)
    function tailHas() {
      const seg = route.slice(iOwn, iBurn)
      return /if \(ownBefore < needFromPool\)/.test(seg) && /code: 'own_quota_exhausted'/.test(seg)
    }
  })

  it('B4 前端：账号额度文案=本账号可用余额，loadQuota 读接口 remaining', () => {
    expect(tpl).toContain('账号额度')
    expect(tpl).toContain('次（本账号可用余额）')
    expect(tpl).not.toContain('次（平台联通人口余额）')
    expect(script).toContain("axios.get('/api/site-select/quota')")
    expect(script).toMatch(/remaining\.value = Number\(data\?\.data\?\.remaining \?\? 0\) \|\| 0/)
  })
})

describe('496 ③ 联通账期 → 联通月份', () => {
  it('C1 表单 label 使用「联通月份」，不再出现「联通账期」', () => {
    expect(tpl).toContain('label="联通月份"')
    expect(tpl).not.toContain('label="联通账期"')
  })
})

describe('496 ④ 饱和保护单行显示', () => {
  it('D1 表单项跨整行（ss-span-all），控件与提示同处 ss-sat 容器', () => {
    expect(tpl).toMatch(/<el-form-item label="饱和保护" class="ss-span-all">/)
    expect(tpl).toMatch(/<div class="ss-sat">[\s\S]*?<div class="ss-sat-ctl">/)
    expect(tpl).toMatch(/<div class="ss-sat">[\s\S]*?ss-sat-tip[\s\S]*?<\/el-form-item>/)
  })

  it('D2 桌面端不折行（nowrap），窄屏媒体查询允许 wrap 防溢出', () => {
    const baseCss = vue.slice(vue.indexOf('<style scoped>'), vue.indexOf('@media (max-width: 900px)'))
    expect(baseCss).toMatch(/\.ss-span-all\s*\{[^}]*grid-column:\s*1 \/ -1/)
    const sat = baseCss.match(/\.ss-sat\s*\{[^}]*\}/)
    expect(sat, '.ss-sat 规则缺失').toBeTruthy()
    expect(sat[0]).toContain('flex-wrap: nowrap')
    const mq = vue.slice(vue.indexOf('@media (max-width: 900px)'))
    expect(mq).toMatch(/\.ss-sat\s*\{[^}]*flex-wrap:\s*wrap/)
    expect(mq).toMatch(/\.ss-sat-ctl\s*\{[^}]*flex-wrap:\s*wrap/)
  })
})
