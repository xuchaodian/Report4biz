/**
 * AI 数据外发知情与开关 —— 唯一实现守卫（v1.13.452）
 *
 * 背景：4C-D4 只做在「地图 → 门店弹窗」，而「我的账户 → 购买履历 → 查看结果」
 *   调的是同一个 `/api/ai/site-advice`，却既没开关也没知情提示。后果：
 *   ① 从购买履历点 AI 建议，数据直接外发、全程无提示；
 *   ② 🔴 用户在门店弹窗关掉开关后，从购买履历**照样外发** —— 开关形同虚设。
 *
 * 本文件钉死：
 *   A. 开关语义（默认允许；只有显式 '0' 才算关）
 *   B. 知情只问一次；取消不写标记、下次还要问
 *   C. localStorage 不可用/写入失败 ⇒ 默认放行、不抛错（⛔ 不能把功能锁死）
 *   D. 🔴 源码守卫：两个入口必须共用本模块，且**不许再各自写一份**（这正是本次修复的病根）
 */
import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SRC = path.join(REPO, 'frontend', 'src')

class MemStore {
  constructor() { this.m = new Map() }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null }
  setItem(k, v) { this.m.set(k, String(v)) }
  removeItem(k) { this.m.delete(k) }
  clear() { this.m.clear() }
}

let mod

beforeEach(async () => {
  globalThis.localStorage = new MemStore()
  globalThis.sessionStorage = new MemStore()
  mod = await import('../../frontend/src/utils/aiEgress.js')
})

describe('A. 开关语义', () => {
  it('默认允许（缺键 / 值为 1 都算允许）', () => {
    expect(mod.isAiEgressAllowed()).toBe(true)
    mod.setAiEgressAllowed(true)
    expect(globalThis.localStorage.getItem('aiEgressAllowed_v1')).toBe('1')
    expect(mod.isAiEgressAllowed()).toBe(true)
  })

  it('显式关闭 ⇒ 读回 false（这是"关了就是关了"的判据）', () => {
    mod.setAiEgressAllowed(false)
    expect(globalThis.localStorage.getItem('aiEgressAllowed_v1')).toBe('0')
    expect(mod.isAiEgressAllowed()).toBe(false)
  })

  it('🔴 两个入口共用同一个键（键名不可各写一份）', () => {
    expect(mod.AI_EGRESS_ALLOWED_KEY).toBe('aiEgressAllowed_v1')
    expect(mod.AI_EGRESS_NOTICE_KEY).toBe('aiEgressNoticeSeen_v1')
  })
})

describe('B. 知情确认', () => {
  it('未确认 ⇒ 弹框同意后写标记并返回 true', async () => {
    let called = 0
    const ok = await mod.ensureAiEgressConsent(async () => { called++ })
    expect(ok).toBe(true)
    expect(called).toBe(1)
    expect(mod.hasSeenAiEgressNotice()).toBe(true)
  })

  it('已确认过 ⇒ 不再弹框，直接放行', async () => {
    mod.markAiEgressNoticeSeen()
    let called = 0
    const ok = await mod.ensureAiEgressConsent(async () => { called++ })
    expect(ok).toBe(true)
    expect(called).toBe(0)
  })

  it('取消/关闭 ⇒ 返回 false 且**不写标记**（下次还要问）', async () => {
    const ok = await mod.ensureAiEgressConsent(async () => { throw new Error('cancel') })
    expect(ok).toBe(false)
    expect(mod.hasSeenAiEgressNotice()).toBe(false)
  })

  it('同意后才标记 —— 取消一次再同意，仍需再问一次', async () => {
    await mod.ensureAiEgressConsent(async () => { throw new Error('cancel') })
    let called = 0
    const ok = await mod.ensureAiEgressConsent(async () => { called++ })
    expect(ok).toBe(true)
    expect(called).toBe(1)
  })
})

describe('C. 存储不可用时的退化', () => {
  it('localStorage 抛错 ⇒ 默认允许、读写都不抛', () => {
    globalThis.localStorage = {
      getItem: () => { throw new Error('SecurityError') },
      setItem: () => { throw new Error('QuotaExceededError') },
      removeItem: () => {}
    }
    expect(() => mod.setAiEgressAllowed(false)).not.toThrow()
    expect(mod.isAiEgressAllowed()).toBe(true)          // 存不了偏好 ≠ 功能永久锁死
    expect(mod.hasSeenAiEgressNotice()).toBe(false)
    expect(() => mod.markAiEgressNoticeSeen()).not.toThrow()
  })
})

describe('D. 源码守卫：两个入口共用一份实现', () => {
  const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8')

  it('两处入口都 import 本模块', () => {
    for (const rel of ['components/StoreSmartstepsDialog.vue', 'views/MyAccountView.vue']) {
      const code = read(rel)
      expect(code, `${rel} 未接 utils/aiEgress`).toMatch(/from '@\/utils\/aiEgress'/)
      expect(code, `${rel} 未使用开关`).toMatch(/useAiEgressAllowed\(\)/)
      expect(code, `${rel} 未做知情确认`).toMatch(/ensureAiEgressConsent\(\)/)
    }
  })

  it('⛔ 两处都不许自己读写 aiEgress 键（否则又变两份实现）', () => {
    for (const rel of ['components/StoreSmartstepsDialog.vue', 'views/MyAccountView.vue']) {
      const code = read(rel)
      expect(code, `${rel} 仍在自己读 aiEgressAllowed_v1`).not.toMatch(/getItem\(\s*['"]aiEgressAllowed_v1/)
      expect(code, `${rel} 仍在自己写 aiEgressAllowed_v1`).not.toMatch(/setItem\(\s*['"]aiEgressAllowed_v1/)
      expect(code, `${rel} 仍在自己读 aiEgressNoticeSeen_v1`).not.toMatch(/getItem\(\s*['"]aiEgressNoticeSeen_v1/)
    }
  })

  it('⛔ 门店弹窗不许再定义一份 ensureAiEgressConsent（防回退）', () => {
    const code = read('components/StoreSmartstepsDialog.vue')
    expect(code).not.toMatch(/function\s+ensureAiEgressConsent/)
    expect(code).not.toMatch(/const\s+AI_EGRESS_ALLOWED_KEY/)
  })

  it('购买履历详情的开关必须在 pdfContentRef 之外（否则会印进导出 PDF）', () => {
    const code = read('views/MyAccountView.vue')
    const iSwitch = code.indexOf('class="ai-egress-bar"')
    const iRef = code.indexOf('class="detail-horizontal-layout" ref="pdfContentRef"')
    expect(iSwitch).toBeGreaterThan(-1)
    expect(iRef).toBeGreaterThan(-1)
    expect(iSwitch).toBeLessThan(iRef)   // 开关在前 ⇒ 不在导出容器内
  })
})

describe('E. 叠加图自动识别（v1.13.541）：共用开关、独立知情', () => {
  it('E1 叠加图知情用独立标记与文案；未确认要弹框，取消不写标记', async () => {
    expect(mod.AI_EGRESS_OVERLAY_NOTICE_KEY).toBe('aiEgressNoticeSeen_overlay_v1')
    expect(mod.AI_EGRESS_OVERLAY_NOTICE_TEXT).toContain('图片发送至第三方大模型服务')
    let called = 0
    const ok = await mod.ensureOverlayEgressConsent(async (text) => { called++; expect(text).toBe(mod.AI_EGRESS_OVERLAY_NOTICE_TEXT) })
    expect(ok).toBe(true)
    expect(called).toBe(1)
    expect(mod.hasSeenOverlayEgressNotice()).toBe(true)
    // 不影响 AI 选址建议那条
    expect(mod.hasSeenAiEgressNotice()).toBe(false)
  })

  it('E2 已确认过叠加图知情 ⇒ 不再弹框；开关仍共用 aiEgressAllowed_v1', async () => {
    mod.markOverlayEgressNoticeSeen()
    let called = 0
    const ok = await mod.ensureOverlayEgressConsent(async () => { called++ })
    expect(ok).toBe(true)
    expect(called).toBe(0)
    mod.setAiEgressAllowed(false)
    expect(mod.isAiEgressAllowed()).toBe(false)
    mod.setAiEgressAllowed(true)
    expect(mod.isAiEgressAllowed()).toBe(true)
  })

  it('E3 叠加图弹窗必须接本模块（开关 + 知情），不许自己写一份', () => {
    const code = fs.readFileSync(path.join(SRC, 'components/map/dialogs/MapOverlayDialog.vue'), 'utf8')
    expect(code).toMatch(/from '@\/utils\/aiEgress'/)
    expect(code).toMatch(/useAiEgressAllowed\(\)/)
    expect(code).toMatch(/ensureOverlayEgressConsent\(\)/)
    expect(code).not.toMatch(/getItem\(\s*['"]aiEgressAllowed_v1/)
  })
})
