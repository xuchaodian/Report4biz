/**
 * 登录页右上角「使用手册」守卫 + 「官方主页」反向守卫（v1.13.511~515）。
 *
 * v1.13.515 决策：登录页不再显示「官方主页」入口（多次调整后仍显违和），
 * 右上角保留「使用手册 + 语言切换」，登录卡片保持纯净。
 * 钉住的不变量：
 *   ① 登录页模板/样式不含官方主页链接（⛔ 防止后续误加回 https://www.mka-online.cn/、
 *      login.officialHome、.login-topbar-left / .login-home-btn / .login-card-wrap）
 *   ② 「使用手册」在右上角语言切换左侧，target=_blank 新开标签保留登录页
 *   ③ 右上角工具栏 fixed top:20 right:24 z-index:20，胶囊有 hover / focus-visible 反馈
 *   ④ 不破坏登录页 :show-icp="false" 合规开关
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../..')
const LOGIN = path.join(REPO, 'frontend/src/views/LoginView.vue')

const read = (p) => fs.readFileSync(p, 'utf8')
const stripHtml = (src) => src.replace(/<!--[\s\S]*?-->/g, '')

const login = stripHtml(read(LOGIN))
const tpl = login.split('<script setup>')[0]
const style = login.split('<style')[1] || ''
const script = login.split('<script setup>')[1]?.split('</script>')[0] || ''
const topbar = tpl.match(/<div class="login-topbar">([\s\S]*?)\n    <\/div>/)?.[1] || ''

describe('登录页右上角「使用手册」+ 不显示「官方主页」', () => {
  it('① 登录页不再显示官方主页入口（模板/脚本/样式零残留）', () => {
    expect(tpl).not.toMatch(/https:\/\/www\.mka-online\.cn\//)
    expect(tpl).not.toContain('login.officialHome')
    expect(tpl).not.toContain('login-topbar-left')
    expect(tpl).not.toContain('login-home-btn')
    expect(tpl).not.toContain('login-card-wrap')
    expect(script).not.toMatch(/\bHouse\b/)
    expect(style).not.toMatch(/\.login-topbar-left\s*\{/)
    expect(style).not.toMatch(/a\.login-home-btn\s*\{/)
    expect(style).not.toMatch(/\.login-card-wrap\s*\{/)
  })

  it('② 「使用手册」在右上角语言切换左侧，新开标签保留登录页', () => {
    expect(topbar).toMatch(/<a\b[^>]*class="login-top-link"[^>]*href="\/help\/"[\s\S]*?使用手册<\/a>[\s\S]*class="login-lang"/)
    expect(topbar).toContain('target="_blank"')
    expect(topbar).toContain('rel="noopener"')
    expect(tpl).not.toContain('href="/home/"')
  })

  it('③ 右上角工具栏定位正确，胶囊有 hover 与键盘 focus-visible 反馈', () => {
    expect(style).toMatch(/\.login-topbar\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?top:\s*20px;[\s\S]*?right:\s*24px;[\s\S]*?z-index:\s*20;/)
    expect(style).toMatch(/\.login-topbar\s*\{[\s\S]*?display:\s*flex;/)
    const block = style.match(/\.login-top-link\s*\{[\s\S]*?\n\}/)?.[0] || ''
    expect(block, '找不到 .login-top-link 样式块').toMatch(/&:hover\s*\{/)
    expect(block, '.login-top-link 缺少 focus-visible 轮廓').toMatch(/&:focus-visible\s*\{[\s\S]*?outline:/)
  })

  it('④ 不破坏登录页 :show-icp="false" 合规开关', () => {
    const tag = tpl.match(/<AuthCard\b[\s\S]{0,220}?>/)?.[0]
    expect(tag).toMatch(/:show-icp="false"/)
  })
})
