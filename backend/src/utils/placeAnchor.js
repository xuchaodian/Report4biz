/**
 * 高德地标（AOI / POI）归一锚点 —— v1.13.521（业主 2026-12-25 拍板 P2）
 * ----------------------------------------------------------------------------
 * 背景：同一商场/同一栋楼里，B 的落点与 A 的落点差 40~300m；店名也可能起得完全不同
 *       （「龙湖天街吴泾店」vs「吴泾龙湖天街店」vs 干脆没填店名）。
 *   ⇒ 用高德逆地理的 `extensions=all` 拿「落点所在 AOI（商场/园区）id」与
 *       「最近 POI（门店/大楼）id」，同一个 id 就认为是同一个物理地标——名字怎么叫都不影响。
 *
 * 判定口径（调用方 `nearbyReuse.js` 负责）：
 *   · 双方 AOI id 相同 或 双方 POI id 相同；且圆心距 ≤ 500m；同月 + 同半径 + 服务码覆盖
 *   · 只取列表**第 0 项**（高德按距离排序的最近项）——不取整个附近集合做交集，
 *     否则相距 500m 的「相邻两个商场」可能因附近列表重叠而误判同商场。
 *
 * 成本与时延（写路径上不能拖垮购买）：
 *   · 进程内缓存：key = 坐标 4 位小数（≈11m 网格），正结果 30 天，负结果 60s
 *   · 单次超时 2.5s；任何失败/超时返回 null（fail-open：没有地标锚点就退回几何/店名规则）
 *   · `AMAP_KEY` 未配置时直接返回 null，不发任何网络请求（测试/本地无 key 友好）
 *   · 不在本文件 import 路由或数据库；纯函数 + 缓存
 */
import { AMAP_KEY } from '../config.js'
import { fetchWithTimeout } from './httpTimeout.js'

export const ANCHOR_CACHE_TTL_MS = 30 * 24 * 3600 * 1000
export const ANCHOR_NEG_TTL_MS = 60 * 1000
export const ANCHOR_MAX = 3000
export const ANCHOR_TIMEOUT_MS = 2500

const cache = new Map()

/** 测试用：清空地标缓存 */
export function _resetPlaceAnchorCache() {
  cache.clear()
}

/** 缓存 key：4 位小数 ≈ 11m 网格（同一门店的不同落点仍会各查一次，可接受） */
export function placeAnchorKey(lng, lat) {
  return `${Number(lng).toFixed(4)},${Number(lat).toFixed(4)}`
}

/**
 * 解析高德 regeo(extensions=all) 响应 → `{ aoi, poi }`（各取最近一项；无则为 null）
 * 高德空数组返回 `[]`（不是 null），字段缺失/脏数据一律当无。
 */
export function parsePlaceAnchor(json) {
  if (!json || json.status !== '1') return null
  const r = json.regeocode
  if (!r || typeof r !== 'object') return null
  const top = (arr) => {
    if (!Array.isArray(arr) || !arr.length) return null
    const o = arr[0]
    if (!o || typeof o !== 'object') return null
    const id = String(o.id ?? '').trim()
    if (!id) return null
    return { id, name: String(o.name ?? ''), distance: Number(o.distance) || 0 }
  }
  const aoi = top(r.aois)
  const poi = top(r.pois)
  if (!aoi && !poi) return null
  return { aoi, poi }
}

function setCache(key, data, ttl) {
  if (cache.size >= ANCHOR_MAX) cache.clear()
  cache.set(key, { data, expireAt: Date.now() + ttl })
}

/**
 * 取一个坐标的地标锚点：`{ aoi: {id,name,distance}|null, poi: {...}|null } | null`
 * 任何失败 ⇒ null（fail-open，不抛错）。
 */
export async function getPlaceAnchor(lng, lat) {
  if (!AMAP_KEY) return null
  const x = Number(lng)
  const y = Number(lat)
  if (!Number.isFinite(x) || !Number.isFinite(y) || !x || !y) return null

  const key = placeAnchorKey(x, y)
  const hit = cache.get(key)
  if (hit && hit.expireAt > Date.now()) return hit.data

  try {
    // radius=200：只关心落点周边 200m 内最近的地标；extensions=all 才带 aois/pois
    const url = `https://restapi.amap.com/v3/geocode/regeo?location=${x},${y}&key=${AMAP_KEY}&extensions=all&radius=200`
    const res = await fetchWithTimeout(url, {}, ANCHOR_TIMEOUT_MS)
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 'no response'}`)
    const json = await res.json()
    const anchor = parsePlaceAnchor(json)
    if (anchor) setCache(key, anchor, ANCHOR_CACHE_TTL_MS)
    else setCache(key, null, ANCHOR_NEG_TTL_MS)
    return anchor
  } catch (e) {
    console.warn('[placeAnchor] 高德 AOI/POI 查询失败:', e.message)
    setCache(key, null, ANCHOR_NEG_TTL_MS)
    return null
  }
}
