/**
 * 叠加图「四角坐标」解析（v1.13.540）
 * ---------------------------------------------------------------------------
 * 业主上传热力图/截图时，往往手上有图片角点的经纬度（高德/腾讯坐标拾取器复制）。
 * 本工具把用户粘贴的角点（2~4 个，顺序不限）解析成外接矩形四至
 * `{ north, south, east, west }`，上传时一并落库 ⇒ 直接完成配准、地图上立即可见。
 *
 * 约定：
 *   - 每行一个角点，形如「经度, 纬度」；可带标签（左上/右下/北纬/东经/lat/lon…）。
 *   - 经/纬顺序：行内带 lat/纬度 或 lon/经度 字样时按字样；否则自动判别
 *     （|值|>90 的一定是经度；都不超 90 时取较大者为经度 —— 中国范围经度 73~135 恒大于纬度 3~53）。
 *   - 四角之外只需「两个对角」（如左上 + 右下）即可确定四至。
 *   - ⚠️ 只算外接矩形：图片须正北朝上（无旋转），旋转图仍用拖四角手柄配准。
 */

const LAT_WORD = /(lat|纬度|北纬|南纬)/i
const LON_WORD = /(lon|lng|经度|东经|西经)/i
const NUM_RE = /-?\d+(?:\.\d+)?/g

function pairsFromLine(line) {
  const nums = line.match(NUM_RE) || []
  const out = []
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const a = Number(nums[i])
    const b = Number(nums[i + 1])
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue
    const hasLat = LAT_WORD.test(line)
    const hasLon = LON_WORD.test(line)
    if (hasLat && !hasLon) out.push({ lat: a, lon: b })
    else if (hasLon && !hasLat) out.push({ lon: a, lat: b })
    else if (Math.abs(a) > 90) out.push({ lon: a, lat: b })
    else if (Math.abs(b) > 90) out.push({ lon: b, lat: a })
    else out.push(a >= b ? { lon: a, lat: b } : { lon: b, lat: a })
  }
  return out
}

/**
 * @param {string} text 用户粘贴的四角坐标文本
 * @returns {{ bounds: {north:number,south:number,east:number,west:number}|null, points: Array<{lon:number,lat:number}>, error: string }}
 *   未填（空串）⇒ `{ bounds: null, points: [], error: '' }`（调用方按「未配准」处理）
 */
export function parseCornerCoords(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return { bounds: null, points: [], error: '' }
  const lines = raw.split(/\r?\n|；|;/).map((s) => s.trim()).filter(Boolean)
  const points = []
  for (const line of lines) {
    for (const p of pairsFromLine(line)) {
      if (!Number.isFinite(p.lat) || p.lat < -90 || p.lat > 90) {
        return { bounds: null, points: [], error: `纬度超出范围：${p.lat}` }
      }
      if (!Number.isFinite(p.lon) || p.lon < -180 || p.lon > 180) {
        return { bounds: null, points: [], error: `经度超出范围：${p.lon}` }
      }
      // 同一行里能解析出 >4 对时，只取前 4 个角点，避免把无关数字算进来
      if (points.length < 4) points.push(p)
    }
    if (points.length > 4) points.length = 4
  }
  if (points.length === 0) {
    return { bounds: null, points: [], error: '无法识别坐标，请每行填「经度, 纬度」，如 119.824834, 31.874901' }
  }
  if (points.length === 1) {
    return { bounds: null, points, error: '至少需要两个角点坐标（如左上角与右下角）' }
  }
  const lats = points.map((p) => p.lat)
  const lons = points.map((p) => p.lon)
  const north = Math.max(...lats)
  const south = Math.min(...lats)
  const east = Math.max(...lons)
  const west = Math.min(...lons)
  if (!(north > south) || !(east > west)) {
    return { bounds: null, points, error: '角点需要覆盖一块区域（请给出图片的两个对角，如左上与右下）' }
  }
  if (north - south < 1e-6 || east - west < 1e-6) {
    return { bounds: null, points, error: '配准范围过小' }
  }
  return { bounds: { north, south, east, west }, points, error: '' }
}

export default parseCornerCoords
