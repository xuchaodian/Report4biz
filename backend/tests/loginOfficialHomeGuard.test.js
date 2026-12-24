/**
 * 登录页「官方主页」按钮 + 右上角「使用手册」守卫（v1.13.511 / 512）。
 *
 * 钉住的不是一句文案，而是这条跳出链路的不变量：
 *   ① 官方主页目标是**官网首页** https://www.mka-online.cn/（不是应用根路径 / 或会 301 的 /home/）
 *   ② 用原生 <a> 同窗跳转（键盘可达 / 可右键复制，且不新开标签造成"没跳走"错觉）
 *   ③ 可见文案走 i18n login.officialHome，aria-label 以可见文案开头（WCAG 2.5.3）
 *   ④ v1.13.513 起官方主页按钮在登录卡片外部正下方（.login-card-wrap 内、</AuthCard> 之后），
 *      不占卡片内部空间；「使用手册」仍在右上角语言切换左侧
 *   ⑤ 两处入口都有 hover / focus-visible 反馈；不能误删登录页 :show-icp="false"
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../..')
const LOGIN = path.join(REPO, 'frontend/src/views/LoginView.vue')
const LOCALES = ['zh', 'en', 'ja'].map((l) => path.join(REPO, `frontend/src/i18n/locales/${l}.js`))

const read = (p) => fs.readFileSync(p, 'utf8')
const stripHtml = (src) => src.replace(/<!--[\s\S]*?-->/g, '')

const login = stripHtml(read(LOGIN))
const tpl = login.split('<script setup>')[0]
const style = login.split('<style')[1] || ''
const homeTag = tpl.match(/<a\b[^>]*class="login-home-btn"[\s\S]*?<\/a>/)?.[0]
const footer = tpl.match(/<template #footer>([\s\S]*?)<\/template>/)?.[1] || ''
const topbar = tpl.match(/<div class="login-topbar">([\s\S]*?)\n    <\/div>/)?.[1] || ''

/** 从 locale 文件中取 login 段下的单引号字符串值 */
const val = (src, key) => src.match(new RegExp(`^\\s*${key}:\\s*'([^']*)'`, 'm'))?.[1]

describe('登录页「官方主页」按钮 + 右上角「使用手册」', () => {
  it('① 原生 <a> 指向官网首页且同窗跳转（⛔ 不许指向应用内路径或新开标签）', () => {
    expect(homeTag, '登录页找不到 .login-home-btn 链接节点').toBeTruthy()
    expect(homeTag).toContain('href="https://www.mka-online.cn/"')
    expect(homeTag).not.toMatch(/target="_blank"/)
    expect(homeTag).not.toMatch(/href="\/home\/?"/)
  })

  it('② 可见文案走 i18n login.officialHome，aria-label 以可见文案开头（WCAG 2.5.3）', () => {
    expect(homeTag).toContain('{{ $t(\'login.officialHome\') }}')
    expect(homeTag).toContain(':aria-label="$t(\'login.officialHomeAria\')"')
    expect(homeTag).toContain(':title="$t(\'login.officialHomeTitle\')"')
    for (const p of LOCALES) {
      const src = read(p)
      const label = val(src, 'officialHome')
      const aria = val(src, 'officialHomeAria')
      const title = val(src, 'officialHomeTitle')
      expect(label, `${p} 缺少 login.officialHome`).toBeTruthy()
      expect(aria, `${p} 缺少 login.officialHomeAria`).toBeTruthy()
      expect(title, `${p} 缺少 login.officialHomeTitle`).toBeTruthy()
      expect(aria.startsWith(label), `${p} 的 aria-label 不以可见文案开头`).toBe(true)
    }
    expect(val(read(LOCALES[0]), 'officialHome')).toContain('官方主页')
  })

  it('③ 官方主页在登录卡片外部正下方，「使用手册」在右上角语言切换左侧', () => {
    // v1.13.513：按钮从 #footer 移到 .login-card-wrap 内、</AuthCard> 闭合之后
    expect(tpl).toContain('<div class="login-card-wrap">')
    const cardEnd = tpl.indexOf('</AuthCard>')
    const homePos = tpl.indexOf('class="login-home-btn"')
    expect(cardEnd).toBeGreaterThan(-1)
    expect(homePos, '官方主页按钮必须位于 AuthCard 闭合之后（卡片外部）').toBeGreaterThan(cardEnd)
    expect(footer).not.toContain('login-home-btn')
    expect(footer).not.toContain('/help/')
    expect(footer).toContain('to="/register"')
    expect(topbar).toMatch(/<a\b[^>]*class="login-top-link"[^>]*href="\/help\/"[\s\S]*?使用手册<\/a>[\s\S]*class="login-lang"/)
    expect(topbar).toContain('target="_blank"')
    expect(topbar).not.toContain('login-home-btn')
    expect(style).toMatch(/\.login-topbar\s*\{[\s\S]*?position:\s*fixed;/)
    expect(style).toMatch(/\.login-topbar\s*\{[\s\S]*?display:\s*flex;/)
    expect(style).toMatch(/\.login-card-wrap\s*\{[\s\S]*?margin:\s*auto;/)
    expect(style).toMatch(/a\.login-home-btn\s*\{/)
    expect(style).toMatch(/\.login-top-link\s*\{/)
  })

  it('④ 两处入口都有 hover 与键盘 focus-visible 反馈', () => {
    for (const sel of ['a\\.login-home-btn', '\\.login-top-link']) {
      const block = style.match(new RegExp(`${sel}\\s*\\{[\\s\\S]*?\\n\\}`))?.[0] || ''
      expect(block, `找不到 ${sel} 样式块`).toMatch(/&:hover\s*\{/)
      expect(block, `${sel} 缺少 focus-visible 轮廓`).toMatch(/&:focus-visible\s*\{[\s\S]*?outline:/)
    }
  })

  it('⑤ 不破坏登录页 :show-icp="false" 合规开关', () => {
    const tag = tpl.match(/<AuthCard\b[\s\S]{0,220}?>/)?.[0]
    expect(tag).toMatch(/:show-icp="false"/)
  })
})
