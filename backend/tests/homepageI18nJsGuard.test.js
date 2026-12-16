/**
 * 官网三语 home_v2.js 语法 + 1-A Hero 锚点落点高亮守卫（2026-12-16）
 *
 * 背景：
 *  1. build_i18n.py 会把 i18n.py 的译文原样注入 home_v2.js 的 **单引号字面量**。
 *     英文 tip 曾写成 "catchment's" ⇒ 未转义撇号让整个 en/home_v2.js 语法错，
 *     整页 JS（演示视频/进场/锚点高亮重播）静默失效。⛔ 译文进单引号串不得含 '。
 *  2. 1-A：Hero「适用场景」文字链 href="#scenario" 落在场景区；:target 首跳高亮，
 *     同 hash 再点由 .is-landed 重播 —— 必须用不同 keyframes 名（Alt），
 *     否则 :target 已命中、animation 计算值不变 ⇒ 不会重播。
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import vm from 'node:vm'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

describe('官网 home_v2.js 三语可编译', () => {
  for (const f of ['homepage/home_v2.js', 'homepage/en/home_v2.js', 'homepage/ja/home_v2.js']) {
    it(`${f} 无语法错误`, () => {
      expect(() => new vm.Script(read(f))).not.toThrow()
    })
  }

  it('i18n.py 英文 tip 不再含裸撇号（catchment\'s 已改写）', () => {
    const s = read('homepage/i18n.py')
    expect(s.includes("catchment's quality")).toBe(false)
    expect(s.includes('Five-dimension scoring shows catchment quality at a glance')).toBe(true)
  })
})

describe('1-A Hero 文字链 #scenario 落点高亮', () => {
  const SRC = read('homepage/_source_zh.html')

  it('源文件：:target 与 .is-landed 分别用 scenLand / scenLandAlt（h2 同）', () => {
    expect(SRC.includes('#scenario:target{animation:scenLand 1.6s ease-out 1}')).toBe(true)
    expect(SRC.includes('#scenario.is-landed{animation:scenLandAlt 1.6s ease-out 1}')).toBe(true)
    expect(SRC.includes('#scenario:target .sec-hd h2{animation:scenHd 1.6s ease-out 1}')).toBe(true)
    expect(SRC.includes('#scenario.is-landed .sec-hd h2{animation:scenHdAlt 1.6s ease-out 1}')).toBe(true)
    expect(SRC.includes('@keyframes scenLandAlt{')).toBe(true)
    expect(SRC.includes('@keyframes scenHdAlt{')).toBe(true)
  })

  it('源文件：减弱动态偏好下禁用两套动画', () => {
    const i = SRC.indexOf('@media (prefers-reduced-motion:reduce){\n  html{scroll-behavior:auto}')
    expect(i).toBeGreaterThan(0)
    const slice = SRC.slice(i, i + 320)
    expect(slice.includes('#scenario:target,#scenario.is-landed')).toBe(true)
    expect(slice.includes('animation:none')).toBe(true)
  })

  it('源文件：Hero 文字链 href 指 #scenario 且目标 section id=scenario 存在', () => {
    expect(SRC.includes('href="#scenario"')).toBe(true)
    expect(SRC.includes('id="scenario"')).toBe(true)
  })

  const JS = read('homepage/home_v2.js')
  it('home_v2.js：外置脚本委托点击并重播 .is-landed（仅同 hash 时）', () => {
    expect(JS.includes("closest('a[href=\"#scenario\"]')")).toBe(true)
    expect(JS.includes("location.hash !== '#scenario'")).toBe(true)
    expect(JS.includes("classList.remove('is-landed')")).toBe(true)
    expect(JS.includes("classList.add('is-landed')")).toBe(true)
  })

  for (const f of ['homepage/index.html', 'homepage/en/index.html', 'homepage/ja/index.html']) {
    it(`${f} 产物带上高亮 CSS 与 #scenario 锚点`, () => {
      const s = read(f)
      expect(s.includes('#scenario:target{animation:scenLand 1.6s ease-out 1}')).toBe(true)
      expect(s.includes('#scenario.is-landed{animation:scenLandAlt 1.6s ease-out 1}')).toBe(true)
      expect(s.includes('href="#scenario"')).toBe(true)
    })
  }
})
