/**
 * 购物中心页 v1.13.490 —— 「商场餐饮商户」tab 加 BETA、「购物中心」标题右侧加数据版本标识
 *
 * 两条都是**纯文案/标识**改动，没有接口与数据变化，所以只做源码守卫（不建库、不起服务）。
 *
 * ⚠️ 断言必须在 `<template>` 切片内进行：组件 style 段的注释里合法地出现了
 *    「BETA」「2026年12月5日更新」，直接对整文件 grep 会**恒为真**（假绿）。
 *    这是 211 那次「守卫正则被注释骗到」的同一类坑，这里用切片规避而不是剥注释。
 *
 * 记法：T 组 = template 结构，S 组 = style 定义。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const VIEW = path.join(REPO_ROOT, 'frontend/src/views/ShoppingCenterView.vue')
const src = fs.readFileSync(VIEW, 'utf8')

// 根模板切片：保留最后一个 </template>（前面有 <template #label> 等插槽，indexOf 会切早）
const TPL_START = src.indexOf('<template>')
const TPL_END = src.lastIndexOf('</template>')
const tpl = src.slice(TPL_START, TPL_END)
const style = src.slice(src.indexOf('<style'))

// 取某个 tab-pane 的起始位置，便于按 pane 归属断言
const paneAt = (name) => tpl.indexOf(`name="${name}"`)

describe('T 组 · 「商场餐饮商户」tab 的 BETA 标识', () => {
  it('T1 tenants tab 用 #label 插槽承载 BETA，而不是把 BETA 硬拼进 label 属性', () => {
    // ⛔ label="商场餐饮商户（BETA）" 这种拼法会让 tab 的可访问名与视觉标签混在一起，
    //    也无法给标识单独加 title 解释；必须走插槽。
    expect(tpl).not.toMatch(/label="[^"]*BETA[^"]*"/)
    const seg = tpl.slice(paneAt('tenants'), paneAt('tenants') + 600)
    expect(seg).toMatch(/<template #label>/)
    expect(seg).toMatch(/商场餐饮商户/)
  })

  it('T2 BETA 文案在 el-tag 内，且标签写在该 tab 的插槽里', () => {
    const seg = tpl.slice(paneAt('tenants'), paneAt('tenants') + 600)
    expect(seg).toMatch(/<el-tag[\s\S]{0,240}>BETA<\/el-tag>/)
    expect(seg).toMatch(/class="sc-beta-tag"/)
  })

  it('T3 BETA 标识带 title 说明（用户能知道这是测试功能）', () => {
    const seg = tpl.slice(paneAt('tenants'), paneAt('tenants') + 600)
    expect(seg).toMatch(/title="[^"]*测试[^"]*"/)
  })

  it('T4 tenants tab 的 name 仍为 tenants（改名会丢 tab 记忆 / 打断既有链接）', () => {
    expect(tpl).toMatch(/<el-tab-pane name="tenants">/)
  })

  it('T5 「购物中心」tab 的 label 保持纯文本，BETA 不能加到它头上', () => {
    const seg = tpl.slice(TPL_START, paneAt('centers') + 200)
    expect(seg).toContain('<el-tab-pane label="购物中心" name="centers">')
    expect(seg).not.toMatch(/BETA/)
  })
})

describe('T 组 · 「购物中心」标题右侧的数据版本标识', () => {
  it('T6 版本标识文案为「2026年12月5日更新」，位于 centers tab 的 h2 内', () => {
    const seg = tpl.slice(paneAt('centers'), paneAt('centers') + 500)
    expect(seg).toMatch(/<h2>购物中心<span class="sc-version-badge"[^>]*>2026年12月5日更新<\/span><\/h2>/)
  })

  it('T7 版本标识带 title 说明（写清这是数据更新时间，不是版本号）', () => {
    const seg = tpl.slice(paneAt('centers'), paneAt('centers') + 500)
    expect(seg).toMatch(/<span class="sc-version-badge" title="[^"]*更新时间[^"]*">/)
  })

  it('T8 版本标识只加在「购物中心」标题，不进 tenants 标题', () => {
    const seg = tpl.slice(paneAt('tenants'), paneAt('tenants') + 400)
    expect(seg).toMatch(/<h2>商场餐饮商户<\/h2>/)
    expect(seg).not.toContain('2026年12月5日更新')
  })
})

describe('S 组 · 标识样式已定义（避免裸 DOM 无样式 / 撑高 tab）', () => {
  it('S1 .sc-version-badge 有样式定义（弱化色 + 圆角，不抢 h2 层级）', () => {
    expect(style).toMatch(/\.sc-version-badge\s*\{/)
    const block = style.slice(style.indexOf('.sc-version-badge {'))
    const body = block.slice(0, block.indexOf('}'))
    expect(body).toMatch(/font-size:\s*12px/)
    expect(body).toMatch(/border-radius:\s*4px/)
  })

  it('S2 .sc-beta-tag 收紧了高度与字号（否则会把 tab 撑高、和相邻 tab 错位）', () => {
    expect(style).toMatch(/\.sc-beta-tag\s*\{/)
    const block = style.slice(style.indexOf('.sc-beta-tag {'))
    const body = block.slice(0, block.indexOf('}'))
    expect(body).toMatch(/height:\s*16px/)
    expect(body).toMatch(/font-size:\s*10px/)
  })

  it('S3 .sc-tab-label 用 flex 对齐，让 tag 与 tab 文字垂直居中', () => {
    const block = style.slice(style.indexOf('.sc-tab-label {'))
    const body = block.slice(0, block.indexOf('}'))
    expect(body).toMatch(/display:\s*inline-flex/)
    expect(body).toMatch(/align-items:\s*center/)
  })

  it('S4 标题 h2 用 flex 居中，版本标识中线与标题对齐（⛔ 改回 vertical-align 会差 2.3px）', () => {
    const block = style.slice(style.indexOf('.data-header {'))
    const body = block.slice(0, block.indexOf('.header-actions'))
    expect(body).toMatch(/h2\s*\{[^}]*display:\s*flex/)
    expect(body).toMatch(/h2\s*\{[^}]*align-items:\s*center/)
    // ⛔ 不要再给该标识加 vertical-align：它是 flex item，vertical-align 不生效且会掩盖问题
    const bBlock = style.slice(style.indexOf('.sc-version-badge {'))
    expect(bBlock.slice(0, bBlock.indexOf('}'))).not.toMatch(/vertical-align/)
  })
})
