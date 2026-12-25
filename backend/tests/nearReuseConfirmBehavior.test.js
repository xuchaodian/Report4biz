/**
 * nearReuseConfirm.js 行为测试 —— v1.13.521
 *   注入 deps（{ http, confirmBox }）真跑 postSmartstepsQuery：
 *   · 无确认码 ⇒ 一次 POST（带 allowNearReuseConfirm），不弹框，直接返回原响应
 *   · 有确认码 + 用户确认 ⇒ 弹框（文案含距离/月份/半径）→ 第二次 POST 带 acceptNearReuse
 *   · 有确认码 + 用户取消 ⇒ 只发一次请求，返回 data.cancelled=true（不扣费、不二次下单）
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  postSmartstepsQuery, isNearReuseConfirm, formatNearReuseMonth, buildNearReuseConfirmMessage,
  NEAR_REUSE_CONFIRM_CODE
} from '../../frontend/src/utils/nearReuseConfirm.js'

let posts = []
let confirms = []
let confirmShouldReject = false
let firstResponse = null

const fakeDeps = () => ({
  http: {
    post: async (url, body) => {
      posts.push({ url, body })
      if (posts.length === 1 && firstResponse) return firstResponse
      return { data: { success: true, quotaUsed: 1, second: posts.length > 1 } }
    }
  },
  confirmBox: {
    confirm: async (...args) => {
      confirms.push(args)
      if (confirmShouldReject) throw 'cancel'
      return 'confirm'
    }
  }
})

beforeEach(() => {
  posts = []
  confirms = []
  confirmShouldReject = false
  firstResponse = null
})

describe('nearReuseConfirm 行为', () => {
  it('无确认码：只发 1 次 POST 且带 allowNearReuseConfirm，不弹框', async () => {
    firstResponse = { data: { success: true, quotaUsed: 1 } }
    const res = await postSmartstepsQuery({ radius: 500, centerLng: 121.5, centerLat: 31.3 }, fakeDeps())
    expect(posts).toHaveLength(1)
    expect(posts[0].url).toBe('/api/smartsteps/query')
    expect(posts[0].body.allowNearReuseConfirm).toBe(true)
    expect(posts[0].body.acceptNearReuse).toBeUndefined()
    expect(confirms).toHaveLength(0)
    expect(res.data.success).toBe(true)
  })

  it('确认码 + 用户确认：弹框文案带距离/月份/半径 → 第二次 POST 带 acceptNearReuse', async () => {
    firstResponse = {
      data: {
        success: false,
        code: NEAR_REUSE_CONFIRM_CODE,
        nearReuseCandidate: { distanceMeters: 120, radius: 500, cityMonth: '202606' }
      }
    }
    const res = await postSmartstepsQuery({ radius: 500, centerLng: 121.5, centerLat: 31.3 }, fakeDeps())
    expect(confirms).toHaveLength(1)
    const [msg] = confirms[0]
    expect(msg).toContain('120 米')
    expect(msg).toContain('2026年6月')
    expect(msg).toContain('500 米')
    expect(msg).toContain('消耗 1 次配额')
    expect(posts).toHaveLength(2)
    expect(posts[1].body.acceptNearReuse).toBe(true)
    expect(posts[1].body.allowNearReuseConfirm, '第二枪不需要 allow（后端以 acceptNearReuse 直接按候补成交）').toBeUndefined()
    expect(res.data.second).toBe(true)
  })

  it('确认码 + 用户取消：只发 1 次请求，返回 cancelled:true（不扣费、不二次下单）', async () => {
    firstResponse = {
      data: {
        success: false,
        code: NEAR_REUSE_CONFIRM_CODE,
        nearReuseCandidate: { distanceMeters: 800, radius: 2000, cityMonth: '202609' }
      }
    }
    confirmShouldReject = true
    const res = await postSmartstepsQuery({ radius: 2000, centerLng: 121.5, centerLat: 31.3 }, fakeDeps())
    expect(posts).toHaveLength(1)
    expect(posts[0].body.acceptNearReuse).toBeUndefined()
    expect(res.data.cancelled).toBe(true)
    expect(res.data.quotaUsed).toBe(0)
  })

  it('辅助函数边界：月份格式化 / 确认码判定 / 文案', () => {
    expect(formatNearReuseMonth('202606')).toBe('2026年6月')
    expect(formatNearReuseMonth('202612')).toBe('2026年12月')
    expect(formatNearReuseMonth('bad')).toBe('bad')
    expect(isNearReuseConfirm({ code: 'near_reuse_confirm', nearReuseCandidate: {} })).toBe(true)
    expect(isNearReuseConfirm({ code: 'near_reuse_confirm' })).toBe(false)
    expect(isNearReuseConfirm(null)).toBe(false)
    const m = buildNearReuseConfirmMessage({ nearReuseCandidate: { distanceMeters: 45.6, radius: 320, cityMonth: '202610' } })
    expect(m).toContain('附近有该月历史数据')
    expect(m).toContain('46 米')
    expect(m).toContain('2026年10月')
    expect(m).toContain('320 米')
  })
})
