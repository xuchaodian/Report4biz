/**
 * 登录页「官方主页」按钮 + 右上角「使用手册」守卫（v1.13.511 / 512 / 514）。
 *
 * 钉住的不是一句文案，而是这条跳出链路的不变量：
 *   ① 官方主页目标是**官网首页** https://www.mka-online.cn/（不是应用根路径 / 或会 301 的 /home/）
 *   ② 用原生 <a> 同窗跳转（键盘可达 / 可右键复制，且不新开标签造成"没跳走"错觉）
 *   ③ 可见文案走 i18n login.officialHome，aria-label 以可见文案开头（WCAG 2.5.3）
 *   ④ v1.13.514 起官方主页在左上角固定位 .login-topbar-left，与右上角工具栏对称，
 *      复用 .login-top-link 胶囊规格（与「使用手册」完全一致）；「使用手册」仍在语言切换左侧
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
const homeTag = tpl.match(/<a\b[^>]*href="https:\/\/www\.mka-online\.cn\/"[\s\S]*?<\/a>/)?.[0]
const leftbar = tpl.match(/<div class="login-topbar-left">([\s\S]*?)\n    <\/div>/)?.[1] || ''
const footer = tpl.match(/<template #footer>([\s\S]*?)<\/template>/)?.[1] || ''
const topbar = tpl.match(/<div class="login-topbar">([\s\S]*?)\n    <\/div>/)?.[1] || ''

/** 从 locale 文件中取 login 段下的单引号字符串值 */
const val = (src, key) => src.match(new RegExp(`^\\s*${key}:\\s*'([^']*)'`, 'm'))?.[1]

describe('登录页「官方主页」按钮 + 右上角「使用手册」', () => {
  it('① 原生 <a> 指向官网首页且同窗跳转（⛔ 不许指向应用内路径或新开标签）', () => {
    expect(homeTag, '登录页找不到指向官网首页的 <a> 链接节点').toBeTruthy()
    expect(homeTag).toContain('class="login-top-link"')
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

  it('③ 官方主页在左上角（与使用手册同款胶囊），「使用手册」在右上角语言切换左侧', () => {
    expect(leftbar).toContain('href="https://www.mka-online.cn/"')
    expect(leftbar).toContain('class="login-top-link"')
    expect(tpl.indexOf('class="login-topbar-left"')).toBeLessThan(tpl.indexOf('</AuthCard>'))
    expect(footer).not.toContain('mka-online.cn')
    expect(footer).not.toContain('/help/')
    expect(footer).toContain('to="/register"')
    expect(topbar).toMatch(/<a\b[^>]*class="login-top-link"[^>]*href="\/help\/"[\s\S]*?使用手册<\/a>[\s\S]*class="login-lang"/)
    expect(topbar).toContain('target="_blank"')
    expect(topbar).not.toContain('mka-online.cn')
    // 左/右工具栏同 top / z-index，且与 AuthBackground 蒙层（z-index:1）拉开层级
    expect(style).toMatch(/\.login-topbar-left\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?top:\s*20px;[\s\S]*?left:\s*24px;[\s\S]*?z-index:\s*20;/)
    expect(style).toMatch(/\.login-topbar\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?top:\s*20px;[\s\S]*?right:\s*24px;[\s\S]*?z-index:\s*20;/)
    expect(style).toMatch(/\.login-topbar\s*\{[\s\S]*?display:\s*flex;/)
    expect(style).toMatch(/\.login-top-link\s*\{/)
    expect(style).not.toMatch(/\.login-card-wrap\s*\{/)
    expect(style).not.toMatch(/a\.login-home-btn\s*\{/)
  })

  it('④ 左上 / 右上两处入口共用同一枚胶囊样式，且都有 hover 与键盘 focus-visible 反馈', () => {
    const block = style.match(/\.login-top-link\s*\{[\s\S]*?\n\}/)?.[0] || ''
    expect(block, '找不到 .login-top-link 样式块').toMatch(/&:hover\s*\{/)
    expect(block, '.login-top-link 缺少 focus-visible 轮廓').toMatch(/&:focus-visible\s*\{[\s\S]*?outline:/)
  })

  it('⑤ 不破坏登录页 :show-icp="false" 合规开关', () => {
    const tag = tpl.match(/<AuthCard\b[\s\S]{0,220}?>/)?.[0]
    expect(tag).toMatch(/:show-icp="false"/)
  })
})
