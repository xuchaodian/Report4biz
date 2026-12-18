/**
 * 495 · 智能选址表单三项 UI 修正（v1.13.495）
 *
 *   ① 下拉框与标签垂直对齐：`.ss-grid` 必须 `align-items: start`
 *      （默认 stretch 会把同排较矮表单项撑高 ⇒ el-form-item__content 的 align-items:center
 *        把下拉框居中，与顶部 label 错开）
 *   ② 不展示「框选范围」四至坐标输入：标签易误解成「在地图上拖框」，
 *      隐藏后范围仍由「选城市」自动铺的默认框（applyCityBox → form.west/south/east/north）决定，
 *      后端 bbox 照常传
 *   ③ 「步长」改名「网格大小」（前端标签、副标题、后端校验文案同步）
 *
 * ⚠️ 守卫自身规范：扫源码前必须剥注释（说明性注释里写着旧标签/旧文案会假红）。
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

describe('495 ① 下拉框与标签垂直对齐', () => {
  it('A1 .ss-grid 声明 align-items: start（不许回到默认 stretch）', () => {
    const m = vue.match(/\.ss-grid\s*\{[^}]*\}/)
    expect(m, '.ss-grid 规则缺失').toBeTruthy()
    expect(m[0]).toMatch(/align-items:\s*start/)
  })
})

describe('495 ② 不再展示「框选范围」', () => {
  it('B1 模板无「框选范围」表单项、无四至坐标输入', () => {
    expect(tpl).not.toContain('框选范围')
    expect(tpl).not.toContain('form.west')
    expect(tpl).not.toContain('form.south')
    expect(tpl).not.toContain('form.east')
    expect(tpl).not.toContain('form.north')
  })

  it('B2 功能保留：默认框仍初始化、选城市仍自动铺框、payload 仍带 bbox', () => {
    expect(script).toMatch(/west:\s*121\.44/)
    expect(script).toMatch(/function applyCityBox\(\)[\s\S]{0,600}?form\.west\s*=/)
    expect(script).toMatch(/const bbox = computed\(\(\) => \[form\.west, form\.south, form\.east, form\.north\]\)/)
    expect(script).toMatch(/bbox:\s*bbox\.value/)
  })
})

describe('495 ③ 步长 → 网格大小', () => {
  it('C1 前端模板：label=网格大小，不再出现 label=步长', () => {
    expect(tpl).toContain('label="网格大小"')
    expect(tpl).not.toContain('label="步长"')
  })

  it('C2 副标题用网格大小（不再写「按步长铺出」）', () => {
    expect(tpl).toContain('按网格大小铺出候选点')
    expect(tpl).not.toContain('按步长铺出')
  })

  it('C3 后端校验文案同步改「网格大小」', () => {
    expect(route).toContain('网格大小只支持 500 / 1000 / 2000 米')
    expect(route).toContain('请缩小范围或调大网格大小')
    expect(route).toContain('请调大网格大小或缩小范围')
    expect(route).not.toContain('放大步长')
    expect(route).not.toContain('步长只支持')
  })
})
