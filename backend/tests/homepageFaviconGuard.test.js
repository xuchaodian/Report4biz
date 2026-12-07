/**
 * 官网 favicon 守卫（v1.13.467）。
 *
 * 背景：www.mka-online.cn 的 nginx root = frontend/home（源目录 homepage/）。
 * 浏览器在页面未显式声明图标时会**隐式请求 /favicon.ico**，命中 www 块那条根级静态正则
 * （`location ~* ^/[^/]+\.(js|css|webp|png|…|ico|…)$`，无 try_files）⇒ 文件不存在直接 404。
 *
 * 为什么会有「两份图标」：
 *   index.html 的 <link rel="icon"> 刻意写相对路径 `assets/favicon.*`，
 *   ⛔ 不能改成 `/favicon.*` —— 同一份 HTML 还要服务主域 /home/ 副本：
 *      绝对路径在 www 下对，在主域下会落到 SPA 的 dist 根，两边不同源。
 *   所以「页面声明的图标」在 assets/，「浏览器隐式请求的兜底」在根目录，是两份文件。
 *   ⇒ 一旦只改一份，标签页图标会「有时新有时旧」，而页面本身不报错，肉眼极难发现。
 *
 * 本守卫钉三件事：
 *   ① 根级 favicon.ico / favicon.png 存在、非空、magic bytes 正确
 *   ② 根级与 assets/ 那份 **md5 必须一致**
 *   ③ index.html 的 icon 引用必须是相对路径 `assets/…`（改绝对路径会破坏主域副本）
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { fileURLToPath } from 'url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../..')
const HOME = path.join(REPO, 'homepage')

const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex')
const exists = (p) => fs.existsSync(p)
const read = (p) => fs.readFileSync(p, 'utf8')
/** 剥 HTML 注释 —— 说明文字里就写着 favicon 字样，不剥会误配。 */
const stripHtml = (src) => src.replace(/<!--[\s\S]*?-->/g, '')

const ICONS = ['favicon.ico', 'favicon.png']

describe('官网 favicon（根级兜底 + assets 声明）', () => {
  it('① 根级 favicon 存在且非空（浏览器隐式 /favicon.ico 的兜底）', () => {
    for (const name of ICONS) {
      const p = path.join(HOME, name)
      expect(exists(p), `homepage/${name} 不存在 ⇒ www 根会 404`).toBe(true)
      const size = fs.statSync(p).size
      // 915B / 34KB 是当前实物；只要不是空文件/占位即可，不写死字节数
      expect(size, `homepage/${name} 是空文件`).toBeGreaterThan(200)
    }
  })

  it('①b 根级文件 magic bytes 正确（防「改了后缀的假图」）', () => {
    const ico = fs.readFileSync(path.join(HOME, 'favicon.ico'))
    // ICO: 00 00 01 00
    expect([...ico.subarray(0, 4)], 'favicon.ico 不是合法 ICO').toEqual([0x00, 0x00, 0x01, 0x00])

    const png = fs.readFileSync(path.join(HOME, 'favicon.png'))
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    expect([...png.subarray(0, 8)], 'favicon.png 不是合法 PNG').toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ])
  })

  it('② 根级与 assets/ 两份 md5 一致（⛔ 改一处漏一处 ⇒ 图标忽新忽旧）', () => {
    for (const name of ICONS) {
      const root = path.join(HOME, name)
      const asset = path.join(HOME, 'assets', name)
      expect(exists(asset), `homepage/assets/${name} 不存在（页面引用的就是它）`).toBe(true)
      expect(md5(root), `homepage/${name} 与 homepage/assets/${name} 内容不一致`).toBe(
        md5(asset)
      )
    }
  })

  it('③ index.html 的 icon 必须是相对路径 assets/…（绝对路径会破坏主域 /home/ 副本）', () => {
    const html = stripHtml(read(path.join(HOME, 'index.html')))

    const png = html.match(/<link\b[^>]*rel="icon"[^>]*>/)
    const ico = html.match(/<link\b[^>]*rel="shortcut icon"[^>]*>/)
    expect(png, 'index.html 缺少 rel="icon"').toBeTruthy()
    expect(ico, 'index.html 缺少 rel="shortcut icon"').toBeTruthy()

    for (const [label, tag] of [['rel="icon"', png[0]], ['rel="shortcut icon"', ico[0]]]) {
      expect(tag, `${label} 用了绝对路径 /assets/ ⇒ 主域 /home/ 副本会取错源`).toContain(
        'href="assets/favicon.'
      )
      expect(tag, `${label} 不应出现 href="/assets/favicon`).not.toMatch(
        /href="\/assets\/favicon/
      )
      expect(tag, `${label} 不应出现 href="/favicon`).not.toMatch(/href="\/favicon/)
    }
  })
})
