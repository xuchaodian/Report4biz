/**
 * 前端「1km 附近存档」确认流程守卫 —— v1.13.521（后端 P1 探针的配套 UI）
 *
 * 规则：
 *   · 后端 /query 仅当请求带 `allowNearReuseConfirm:true` 且附近 1km 内有同月同半径存档
 *     时才回 `code:'near_reuse_confirm'`（不扣费、不写库、不调上游）
 *   · 前端统一走 utils/nearReuseConfirm.js::postSmartstepsQuery：
 *       第一枪带 allowNearReuseConfirm → 收到确认码弹框 → 用户确认后带 acceptNearReuse 重发
 *       用户取消 ⇒ data.cancelled=true（本圆未购买、不计失败、不算无数据）
 *   · 两个主购买入口（门店弹窗 / 地图侧栏）都接这套；批量入口保持原 axios.post（不声明 allow，
 *     后端不会回确认码 ⇒ 行为与旧版完全一致）
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { summarizeQueryItems, emptyResultMessage } from '../../frontend/src/utils/smartstepsResult.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const HELPER = read('frontend/src/utils/nearReuseConfirm.js')
const STORE = read('frontend/src/components/StoreSmartstepsDialog.vue')
const PANEL = read('frontend/src/components/SmartstepsPanel.vue')
const BATCH = read('frontend/src/components/BatchSmartstepsDialog.vue')

describe('A. 取消计数与文案（smartstepsResult）', () => {
  it('cancelled 不计 failCount / refundCount / paidCount；全取消有专门文案', () => {
    const items = [
      { radius: 500, ok: false, res: null, cancelled: true, error: '' },
      { radius: 1000, ok: false, res: null, cancelled: true, error: '' }
    ]
    const s = summarizeQueryItems(items)
    expect(s.cancelledCount).toBe(2)
    expect(s.failCount).toBe(0)
    expect(s.refundCount).toBe(0)
    expect(s.okCount).toBe(0)
    expect(s.paidCount).toBe(0)
    const msg = emptyResultMessage({ failCount: 0, refundCount: 0, cancelledCount: 2 })
    expect(msg).toContain('已取消购买')
    expect(msg).toContain('未消耗配额')
  })

  it('取消与失败/无数据混合时分段说明，且旧文案不回归', () => {
    const mixed = emptyResultMessage({ failCount: 1, refundCount: 0, cancelledCount: 1 })
    expect(mixed).toContain('接口调用失败')
    expect(mixed).toContain('1 个圆已取消')
    // 旧调用（不传 cancelledCount）文案逐字不变
    expect(emptyResultMessage({ failCount: 1 })).toBe('联通接口调用失败，本次未消耗配额，请稍后重试')
    expect(emptyResultMessage({ refundCount: 2 })).toBe('所选月份暂无数据，配额已全部返还')
    expect(emptyResultMessage({ failCount: 3, refundCount: 0 })).toContain('接口调用失败')
  })
})

describe('B. 确认流程 helper（utils/nearReuseConfirm.js）', () => {
  it('两次 POST：先 allowNearReuseConfirm，确认后 acceptNearReuse；取消 ⇒ cancelled:true', () => {
    // v1.13.521：http/confirmBox 支持注入（默认按需加载 axios + element-plus），单测可跑真实流程
    expect(HELPER).toContain("http.post('/api/smartsteps/query', { ...payload, allowNearReuseConfirm: true })")
    expect(HELPER).toContain("http.post('/api/smartsteps/query', { ...payload, acceptNearReuse: true })")
    expect(HELPER).toContain('confirmBox.confirm(')
    expect(HELPER).toContain("import('element-plus')")
    expect(HELPER).toContain('ElMessageBox')
    expect(HELPER).toContain("NEAR_REUSE_CONFIRM_CODE = 'near_reuse_confirm'")
    expect(HELPER).toContain('cancelled: true')
    expect(HELPER).toContain('nearReuseCandidate')
    // 弹框必须显示距离/月份/半径，让用户能判断是否同商圈
    expect(HELPER).toContain('distanceMeters')
    expect(HELPER).toContain('formatNearReuseMonth')
  })
})

describe('C. 入口接入（门店弹窗 / 地图侧栏 / 批量）', () => {
  it('两个主入口都用 postSmartstepsQuery 且识别 d.cancelled', () => {
    for (const [name, src] of [['StoreSmartstepsDialog', STORE], ['SmartstepsPanel', PANEL]]) {
      expect(src, name).toContain("from '@/utils/nearReuseConfirm'")
      expect(src, name).toContain('await postSmartstepsQuery({')
      expect(src, name).toContain('if (d.cancelled)')
      expect(src, name).toContain('cancelled: true')
      expect(src, name).toMatch(/emptyResultMessage\(\{[^}]*cancelledCount/)
      expect(src, name).not.toContain("await axios.post('/api/smartsteps/query'")
    }
  })

  it('批量入口保持原 axios.post（不声明 allowNearReuseConfirm ⇒ 后端不会回确认码）', () => {
    expect(BATCH).toContain("axios.post('/api/smartsteps/query'")
    expect(BATCH).not.toContain('allowNearReuseConfirm')
    expect(BATCH).not.toContain('acceptNearReuse')
  })
})
