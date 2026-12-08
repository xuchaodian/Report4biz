// ============================================================================
// 地图图标拖拽保存 —— 纯逻辑层（零 UI 依赖，便于 vitest 直测）
// ----------------------------------------------------------------------------
// 背景（v1.13.469 修 bug）：
//   集团/子公司的成员账号，名下门店绝大部分是**集团下发的只读镜像行**
//   （`sync_readonly = 1`）。后端 `PUT /api/markers/:id` 按规则 4「写权唯一」会返回
//   403 `sync_readonly`（文案含「请先脱离同步」）。
//
//   旧的 8 处 `dragend` 处理器是同一个模板：
//       await markerStore.updateMarker(...)
//       ElMessage.success('坐标已更新')
//   ⇒ ① markers/competitors 的 store 把错误吞成 `{success:false}` ⇒ 弹「坐标已更新」**假成功**，
//       刷新后门店回到原位，用户看到的就是「拖了但无法更新位置」；
//     ② brandStore/shoppingCenter 走 `utils/api.js` 封装，非 2xx 直接 reject ⇒ `dragend` 里
//        **未捕获异常**，连提示都没有，图标停在新位置、库里没变。
//
//   根因不在后端（后端拒绝是对的：镜像行改不得，必须先「脱离同步」），
//   而在**前端把失败当成功**、且**失败后不回滚图标**。
//
// 本模块只做「该不该存 / 存没存成 / 失败原因」的判断，弹窗与 toast 由调用方（MapView）负责，
// 好处是这里可以脱离 Element Plus 与 Leaflet 单测。
// ============================================================================

/** 位移阈值（度，约 11 米）：低于它视为没拖动，避免手抖触发确认框 */
export const DRAG_EPSILON = 0.0001

/** 经纬度是否真的变了（任一维超阈值即算变） */
export function movedEnough(latlng, row, eps = DRAG_EPSILON) {
  if (!latlng || !row) return false
  const lat = Number(latlng.lat)
  const lng = Number(latlng.lng)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false
  return Math.abs(lat - Number(row.latitude)) > eps || Math.abs(lng - Number(row.longitude)) > eps
}

/** 失败原因：优先后端 message（403/404 都带文案），其次 HTTP 状态，最后兜底 */
function pickErrorMessage(err, res) {
  const fromBody = err?.response?.data?.message || res?.message
  if (fromBody) return String(fromBody)
  const code = err?.response?.status
  if (code) return `坐标更新失败（HTTP ${code}）`
  return '坐标更新失败'
}

/**
 * 拖拽落点保存。
 *
 * @param {Object}   p
 * @param {{lat:number,lng:number}} p.latlng   图标拖到的新坐标
 * @param {Object}   p.row                     数据行（含 latitude/longitude，可能含 sync_readonly）
 * @param {(lat:number,lng:number)=>Promise<any>} p.save  实际写库调用（返回 {success:false,message} 或抛错）
 * @param {()=>Promise<boolean>} [p.confirm]   确认框（返回 true 才写）；只读行不会调用
 * @param {boolean}  [p.locked]                地图是否锁定
 * @returns {Promise<{status:'noop'|'locked'|'cancel'|'ok'|'error', message?:string}>}
 *   · noop   —— 位移不足阈值，什么都没做（图标不用回滚）
 *   · locked —— 地图锁定，调用方回滚 + 提示解锁
 *   · cancel —— 用户在确认框点了取消，调用方回滚
 *   · ok     —— 已写库；**同时把 row 的经纬度推进到新值**（否则第二次拖动「取消」会退到第一次之前）
 *   · error  —— 写库失败，**row 保持不变**，调用方必须回滚图标并显示 message
 */
export async function saveDraggedPosition({ latlng, row, save, confirm, locked = false }) {
  if (locked) return { status: 'locked' }
  if (!movedEnough(latlng, row)) return { status: 'noop' }

  // 🔴 只读镜像行：源账号维护，本账号改不了。这里**跳过确认框**（不必先问「确定移动吗」再被拒），
  //    直接把请求发给后端，由后端返回权威文案（含「请先脱离同步」）—— 文案单一来源，不在前端复写。
  const readonly = Number(row?.sync_readonly) === 1
  if (!readonly && typeof confirm === 'function') {
    const ok = await confirm()
    if (!ok) return { status: 'cancel' }
  }

  let res = null
  let err = null
  try {
    res = await save(Number(latlng.lat), Number(latlng.lng))
  } catch (e) {
    err = e
  }

  if (err || (res && res.success === false)) {
    return { status: 'error', message: pickErrorMessage(err, res) }
  }

  // 写库成功才推进基线（row 是页面上的原对象，回滚与下次比较都以它为准）
  if (row) {
    row.latitude = Number(latlng.lat)
    row.longitude = Number(latlng.lng)
  }
  return { status: 'ok' }
}
