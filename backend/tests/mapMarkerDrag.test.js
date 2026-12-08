/**
 * 地图图标拖拽保存 —— 纯逻辑单测（v1.13.469）
 *
 * 复现的线上故障：集团/子公司**成员账号**在「我的地图」拖动门店图标，
 * 界面弹「坐标已更新」，刷新后位置没变（= 用户报的「拖动后无法更新位置」）。
 *
 * 三层原因，本文件逐条钉死：
 *   ① 名下门店是**集团下发的只读镜像行**（`sync_readonly = 1`）⇒ 后端 `PUT /api/markers/:id`
 *      按规则 4 返回 403 `sync_readonly`（文案含「请先脱离同步」）—— 后端行为正确，不改；
 *   ② 旧前端 `await store.updateX()` 后**无条件** `ElMessage.success` ⇒ 失败被当成功；
 *   ③ 失败后**不回滚图标** ⇒ 图标停在新位、库里没变。
 *
 * ⚠️ 只读行必须**跳过确认框**：旧顺序是「先问确定移动吗 → 再被 403 拒」，用户点两次才失败；
 *    新顺序直接交给后端拿权威文案（文案单一来源，前端不另写一份，避免与 syncLock.js 漂移）。
 */
import { describe, it, expect, vi } from 'vitest'
import { saveDraggedPosition, movedEnough, DRAG_EPSILON } from '../../frontend/src/utils/mapMarkerDrag.js'

const ROW = { id: 7, name: '泉膳·万象汇店', latitude: 31.2304, longitude: 121.4737 }
const MOVED = { lat: 31.2404, lng: 121.4837 }
/** 相对 ROW 位移 1e-6 度 —— 小于阈值 */
const TINY = { lat: ROW.latitude + 1e-6, lng: ROW.longitude }

describe('movedEnough：位移判据', () => {
  it('超过阈值（约 11 米）算移动', () => {
    expect(movedEnough(MOVED, ROW)).toBe(true)
  })

  it('不足阈值算没动（手抖不弹确认框）', () => {
    expect(movedEnough(TINY, ROW)).toBe(false)
    expect(DRAG_EPSILON).toBeCloseTo(0.0001, 6)
  })

  it('坐标缺失/非数字时不判为移动', () => {
    expect(movedEnough(null, ROW)).toBe(false)
    expect(movedEnough({ lat: 'x', lng: 121 }, ROW)).toBe(false)
    expect(movedEnough(MOVED, null)).toBe(false)
  })
})

describe('saveDraggedPosition：锁定 / 未移动', () => {
  it('地图锁定 ⇒ locked，且一次写库都不发', async () => {
    const save = vi.fn()
    const confirm = vi.fn()
    const res = await saveDraggedPosition({ latlng: MOVED, row: { ...ROW }, save, confirm, locked: true })
    expect(res.status).toBe('locked')
    expect(save).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })

  it('位移不足阈值 ⇒ noop，不弹确认、不写库', async () => {
    const save = vi.fn()
    const confirm = vi.fn()
    const res = await saveDraggedPosition({ latlng: TINY, row: { ...ROW }, save, confirm })
    expect(res.status).toBe('noop')
    expect(save).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('saveDraggedPosition：只读镜像行（本次 bug 主场景）', () => {
  it('🔴 跳过确认框，直接发请求，把后端 403 文案原样带回', async () => {
    const confirm = vi.fn(async () => true)
    const save = vi.fn(async () => {
      const e = new Error('Request failed with status code 403')
      e.response = { status: 403, data: { code: 'sync_readonly', message: '该门店由「泉膳中国」同步维护，不能在此修改。如需本地改动，请先「脱离同步」。' } }
      throw e
    })
    const row = { ...ROW, sync_readonly: 1, origin_owner: '泉膳中国' }
    const res = await saveDraggedPosition({ latlng: MOVED, row, save, confirm })

    expect(res.status).toBe('error')
    expect(confirm).not.toHaveBeenCalled()          // ⛔ 不许先问再拒
    expect(save).toHaveBeenCalledWith(MOVED.lat, MOVED.lng)
    expect(res.message).toContain('脱离同步')        // 文案来自后端，单一来源
    expect(row.latitude).toBe(ROW.latitude)         // 失败不推进基线
    expect(row.longitude).toBe(ROW.longitude)
  })

  it('只读行若后端放行（如已脱离同步、标记过期）⇒ 正常按成功处理', async () => {
    const save = vi.fn(async () => ({ success: true }))
    const row = { ...ROW, sync_readonly: 1 }
    const res = await saveDraggedPosition({ latlng: MOVED, row, save })
    expect(res.status).toBe('ok')
    expect(row.latitude).toBe(MOVED.lat)
  })
})

describe('saveDraggedPosition：普通行', () => {
  it('用户点取消 ⇒ cancel，不写库，坐标不变', async () => {
    const save = vi.fn()
    const row = { ...ROW }
    const res = await saveDraggedPosition({ latlng: MOVED, row, save, confirm: async () => false })
    expect(res.status).toBe('cancel')
    expect(save).not.toHaveBeenCalled()
    expect(row.latitude).toBe(ROW.latitude)
  })

  it('store 吞错返回 {success:false,message} ⇒ error 且带 message（旧代码会弹「已更新」）', async () => {
    const row = { ...ROW }
    const res = await saveDraggedPosition({
      latlng: MOVED, row,
      save: async () => ({ success: false, message: '门店不存在' }),
      confirm: async () => true
    })
    expect(res.status).toBe('error')
    expect(res.message).toBe('门店不存在')
    expect(row.latitude).toBe(ROW.latitude)
  })

  it('api 封装 reject 且无 body ⇒ error 里带 HTTP 状态码，不静默', async () => {
    const err = new Error('boom')
    err.response = { status: 500 }
    const res = await saveDraggedPosition({
      latlng: MOVED, row: { ...ROW },
      save: async () => { throw err },
      confirm: async () => true
    })
    expect(res.status).toBe('error')
    expect(res.message).toContain('HTTP 500')
  })

  it('成功 ⇒ ok，并把 row 基线推进到新坐标（第二次拖动才不会被退回到首次之前）', async () => {
    const row = { ...ROW }
    const save = vi.fn(async () => ({ success: true }))
    const res = await saveDraggedPosition({ latlng: MOVED, row, save, confirm: async () => true })
    expect(res.status).toBe('ok')
    expect(row.latitude).toBe(MOVED.lat)
    expect(row.longitude).toBe(MOVED.lng)

    // 第二次拖到另一个点后取消 ⇒ 视图层用 row 回滚，落点应是「上次成功位置」而非最初位置
    const cancel = await saveDraggedPosition({ latlng: { lat: 31.3, lng: 121.6 }, row, save, confirm: async () => false })
    expect(cancel.status).toBe('cancel')
    expect(row.latitude).toBe(MOVED.lat)
  })
})
