/**
 * 叠加图「自动识别定位」（v1.13.541）—— 豆包视觉识图 → 高德地标解析 → 鲁棒拟合四至
 * ---------------------------------------------------------------------------
 * 业主需求：上传的地图图片里自动识别出坐标信息，自动匹配到对应地图位置。
 * 业主拍板：OCR 使用豆包视觉（火山方舟）；同意把用户上传的图外发第三方识别
 *          （前端弹窗有知情提示 + `aiEgress` 开关，后端留痕到 `ai_egress_log`）。
 *
 * 原理（美团/高德/腾讯地图截图上通常**没有**经纬度数字，PNG 一般也没有 GPS 元数据）：
 *   ① 豆包视觉看图，列出图中可定位的地标文字 + 它在图上的归一化位置（0~1000）；
 *   ② 每个地标名去高德「关键词搜索（city 限定）」查真实坐标（GCJ-02），查不到再用地理编码兜底；
 *   ③ 用 RANSAC 拟合「图上坐标 → 经纬度」的轴对齐线性变换：
 *        lng = a·x + b （a > 0，经度随 x 增大）
 *        lat = c·y + e （c < 0，纬度随 y 增大而减小）
 *      三个地标即可定出变换并剔除错配/歧义点，最后取全部内点最小二乘精修；
 *   ④ 四至 = 图片四条边对应的经纬度（x=0/W → 西/东，y=0/H → 北/南）。
 *
 * 🔴 三条红线
 *   ① 只做「建议值」：本文件只算不写库；是否落库由前端用户点「应用配准并定位」后走 PUT。
 *      识别错/残差大时用户可拒绝，⛔ 不静默保存。
 *   ② 图片须**正北朝上**（无旋转）：本模型只拟合轴对齐缩放+平移。
 *   ③ 依赖注入：`askVision` / `lookupPlace` 可经 adapters 覆盖（单测不碰外网）。
 *
 * 实测（2026-12-31 常州美团热力截图 1744×891，25 个地标）：匹配 24 个、内点 17 个，
 *   残差 RMS ≈ 4.5 归一化单位（≈ 65m），四至与人工配准差约 100~250m（图幅约 28km 宽）。
 */
import { ARK_API_KEY, AMAP_KEY } from '../config.js'
import { fetchWithTimeout } from './httpTimeout.js'
import { textSearch, geocode } from './amapPoi.js'

const ARK_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'

/** 与 routes/ai.js 的 MODEL 保持同一模型（方舟 2.1-pro，支持图片输入） */
export const LOCATE_MODEL = 'doubao-seed-2-1-pro-260915'
export const LOCATE_TIMEOUT_MS = 60000
export const LOCATE_MAX_TOKENS = 2500
/** 最多拿去查高德的地标数（控制 QPS 与耗时） */
export const MAX_LANDMARKS = 15
/** 自动识别接受的图片大小上限（base64 后约 ×1.34；超大图外发易触发上游限制） */
export const MAX_AUTO_LOCATE_BYTES = 8 * 1024 * 1024
/** RANSAC 内点阈值：归一化坐标（0~1000）上的欧氏距离，15 ≈ 图幅的 1.5% */
export const INLIER_THRESHOLD = 15
/** 自动配准至少需要的「一致地标」数（3 点既定变换又能投票剔除错配） */
export const MIN_INLIERS = 3
/** 地标名清洗后的长度范围 */
const NAME_MIN = 2
const NAME_MAX = 40

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 组装给视觉模型的提示词（cityHint 可选：前端当前城市，供模型参考） */
export function buildLocatePrompt(cityHint = '') {
  return `这是一张地图截图。请识别图中可用于定位的地理地标文字，并给出每个地标在图上的位置。
要求：
1. 只输出 JSON，不要 markdown 代码块，不要解释。格式：{"city":"城市名","landmarks":[{"name":"图上地标名称原文","kind":"类型","x":600,"y":400,"confidence":0.9}]}
2. x、y 为 0~1000 的归一化坐标：左上角为 (0,0)，右下角为 (1000,1000)；x 从左到右，y 从上到下；取文字中心点，尽量准确定位文字所在位置。
3. 优先图中文字完整、可唯一定位的地标名（车站、公园、广场、学校、医院、商场、大厦、小区、景点、政府机构、道路交叉口等）；最多 25 个，按可信度从高到低排序。
4. 不要输出图例、比例尺、按钮、UI 文字；不要编造图中不存在的名字。
5. 如果图中有城市名，请在 city 字段给出（例如"常州市"）。${cityHint ? `参考：当前地图大致在「${cityHint}」附近。` : ''}`
}

/** 从文本里抠出第一个**配对完整**的 JSON 对象（按括号深度扫，跳过字符串内的括号；⛔ 不用 lastIndexOf('}')） */
function extractJsonObject(src) {
  const start = src.indexOf('{')
  if (start === -1) return ''
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < src.length; i++) {
    const ch = src[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') { inStr = true; continue }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return src.slice(start, i + 1)
    }
  }
  return src.slice(start) // 未闭合（可能被 max_tokens 截断）
}

/**
 * 常见「模型式坏 JSON」修复：
 *   · 全角引号
 *   · 数字后多出一个引号（2026-12-31 实测 2.1-pro 偶发：`"x":493","point":701`）
 *   · 重复逗号、尾随逗号
 */
function repairJson(str) {
  return str
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/([:\[,]\s*-?\d+(?:\.\d+)?)"(?=\s*[,}\]])/g, '$1')
    .replace(/,\s*,/g, ',')
    .replace(/,\s*([}\]])/g, '$1')
}

/**
 * 解析模型返回的 JSON 文本（容错：剥 markdown 围栏 / 抠配对 JSON / 修常见坏格式）。
 * 返回 { city, landmarks, error }；landmarks 的 x/y 统一成 0~1000。
 */
export function parseLocateJson(text) {
  const raw = String(text ?? '').trim()
  const empty = { city: '', landmarks: [], error: '' }
  if (!raw) return { ...empty, error: 'AI 未返回内容' }
  let body = raw
  const fence = body.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) body = fence[1]
  const candidate = extractJsonObject(body)
  if (!candidate) return { ...empty, error: 'AI 返回格式异常（未找到 JSON）' }
  let j
  try {
    j = JSON.parse(candidate)
  } catch (e1) {
    try {
      j = JSON.parse(repairJson(candidate))
    } catch (e2) {
      return { ...empty, error: 'AI 返回格式异常（JSON 解析失败）', snippet: candidate.slice(0, 200) }
    }
  }
  const city = String(j?.city ?? '').trim().slice(0, 20)
  const arr = Array.isArray(j?.landmarks) ? j.landmarks : []
  const rows = []
  for (const it of arr) {
    const name = String(it?.name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX)
    const x = Number(it?.x)
    const y = Number(it?.y)
    if (name.length < NAME_MIN || !Number.isFinite(x) || !Number.isFinite(y)) continue
    const conf = Number(it?.confidence)
    rows.push({ name, kind: String(it?.kind ?? '').slice(0, 12), x, y, confidence: Number.isFinite(conf) ? conf : 0.5 })
  }
  if (!rows.length) return { city, landmarks: [], error: '' }
  // 统一坐标刻度：模型可能按 0~1 或 0~1000 输出（实测 2.1-pro 用 0~1000，尽管提示词说 0~1）。
  // 取全部值的最大值判断：> 1.5 视为已是 0~1000，<= 1.5 视为 0~1 ⇒ ×1000。
  let maxV = 0
  for (const r of rows) maxV = Math.max(maxV, Math.abs(r.x), Math.abs(r.y))
  let k = 1
  if (maxV <= 1.5) k = 1000
  else if (maxV < 150) k = 10 // 兼容 0~100 的输出
  const seen = new Set()
  const out = []
  for (const r of rows) {
    const rx = Math.min(1000, Math.max(0, r.x * k))
    const ry = Math.min(1000, Math.max(0, r.y * k))
    if (seen.has(r.name)) continue // 同名只留第一条（模型按可信度排序）
    seen.add(r.name)
    out.push({ ...r, x: rx, y: ry })
  }
  out.sort((p, q) => q.confidence - p.confidence)
  return { city, landmarks: out.slice(0, 30), error: '' }
}

/** 地标名归一化（去空白/括号/常见标点，小写） */
function normName(s) {
  return String(s ?? '').replace(/[\s\u3000（）()·\-—_、,，.。]/g, '').toLowerCase()
}

/**
 * 在高德关键词搜索结果里挑与地标名最匹配的一条。
 * 规则：完全相同（1000）> 结果含地标名（800 − 长度差×2）> 地标名含结果（700 − 长度差×2）。
 * ⛔ 不做模糊语义匹配（如「万达广场」匹配到「万象城」），宁缺毋滥交给 RANSAC 判离群。
 */
export function pickPoiMatch(name, pois) {
  const q = normName(name)
  if (!q || !Array.isArray(pois)) return null
  let best = null
  let bestScore = 0
  for (const p of pois) {
    const pn = normName(p?.name)
    if (!pn) continue
    let score = 0
    if (pn === q) score = 1000
    else if (pn.includes(q)) score = 800 - (pn.length - q.length) * 2
    else if (q.includes(pn)) score = 700 - (q.length - pn.length) * 2
    if (score > bestScore) {
      bestScore = score
      best = p
    }
  }
  return best
}

/** 高德查一个地标名：先关键词搜索（city 限定），再地理编码兜底；都失败返回 null */
async function lookupPlace(name, city) {
  try {
    const r = await textSearch(city || '', name)
    const hit = pickPoiMatch(name, r?.pois || [])
    if (hit && Number.isFinite(Number(hit.lng)) && Number.isFinite(Number(hit.lat))) {
      return { lng: Number(hit.lng), lat: Number(hit.lat), matchedName: hit.name, source: 'poi' }
    }
  } catch (e) { /* 搜索失败 ⇒ 尝试地理编码 */ }
  try {
    const addr = city && !name.startsWith(city) ? `${city}${name}` : name
    const g = await geocode(addr)
    if (g && Number.isFinite(Number(g.lng)) && Number.isFinite(Number(g.lat))) {
      return { lng: Number(g.lng), lat: Number(g.lat), matchedName: g.formatted_address || name, source: 'geocode' }
    }
  } catch (e) { /* 无结果 */ }
  return null
}

/** 调用豆包视觉（OpenAI 兼容 /chat/completions，图片走 data URL） */
async function askVision({ buffer, mime }) {
  if (!ARK_API_KEY) throw new Error('未配置 AI 服务（ARK_API_KEY）')
  const dataUrl = `data:${mime || 'image/png'};base64,${Buffer.from(buffer).toString('base64')}`
  const resp = await fetchWithTimeout(`${ARK_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ARK_API_KEY}`
    },
    body: JSON.stringify({
      model: LOCATE_MODEL,
      thinking: { type: 'disabled' },
      temperature: 0.1,
      max_tokens: LOCATE_MAX_TOKENS,
      response_format: { type: 'json_object' },
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: buildLocatePrompt() },
          { type: 'image_url', image_url: { url: dataUrl } }
        ]
      }]
    })
  }, LOCATE_TIMEOUT_MS)
  if (!resp.ok) {
    const detail = await resp.text().catch(() => '')
    console.error('[overlay-locate] 视觉模型调用失败:', resp.status, detail.slice(0, 300))
    throw new Error(`AI 服务暂时不可用（${resp.status}）`)
  }
  const j = await resp.json()
  const content = j?.choices?.[0]?.message?.content || ''
  const u = j?.usage || {}
  return {
    content,
    model: LOCATE_MODEL,
    usage: {
      prompt_tokens: Number(u.prompt_tokens) || 0,
      completion_tokens: Number(u.completion_tokens) || 0,
      total_tokens: Number(u.total_tokens) || ((Number(u.prompt_tokens) || 0) + (Number(u.completion_tokens) || 0))
    }
  }
}

/** 最小二乘拟合 y = k·x + b；x 无方差时返回 null */
function fitLine(samples) {
  const n = samples.length
  if (n < 2) return null
  let sx = 0; let sy = 0; let sxx = 0; let sxy = 0
  for (const [x, y] of samples) { sx += x; sy += y; sxx += x * x; sxy += x * y }
  const den = n * sxx - sx * sx
  if (Math.abs(den) < 1e-12) return null
  const k = (n * sxy - sx * sy) / den
  const b = (sy - k * sx) / n
  return [k, b]
}

/** 归一化坐标尺度换算：每 1 单位对应多少米（x 用经度尺度、y 用纬度尺度） */
function metersPerUnit(a, c, latMid) {
  return {
    x: Math.abs(a) * 111320 * Math.cos((latMid * Math.PI) / 180),
    y: Math.abs(c) * 110540
  }
}

/**
 * RANSAC 拟合「图上坐标(0~1000) → 经纬度」轴对齐变换，返回四至与内点残差。
 * @param {Array<{name:string,x:number,y:number,lng:number,lat:number}>} points
 * @returns {{ok:true,bounds:{north:number,south:number,east:number,west:number},inliers:Array,outliers:Array,residualRms:number,residualMeters:number}
 *          |{ok:false,reason:string,message:string}}
 */
export function fitBoundsFromPoints(points, { threshold = INLIER_THRESHOLD, minInliers = MIN_INLIERS } = {}) {
  const pts = (Array.isArray(points) ? points : []).filter(
    (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.lng) && Number.isFinite(p.lat)
  )
  if (pts.length < minInliers) {
    return { ok: false, reason: 'insufficient', message: `仅匹配到 ${pts.length} 个地标坐标，不足以自动配准（至少需 ${minInliers} 个）` }
  }
  const n = pts.length
  let best = null // { idxs:number[], err:number, a,b,c,e }

  // 枚举三元组求假设（n 被上游限制在 ≤ 15 ⇒ 最多 455 组，无需随机采样）
  for (let i = 0; i < n - 2; i++) {
    for (let j = i + 1; j < n - 1; j++) {
      for (let k = j + 1; k < n; k++) {
        const tri = [pts[i], pts[j], pts[k]]
        const xs = tri.map((p) => p.x)
        const ys = tri.map((p) => p.y)
        if (Math.max(...xs) - Math.min(...xs) < 40) continue // x 太集中 ⇒ 经度比例不稳定
        if (Math.max(...ys) - Math.min(...ys) < 40) continue
        const lx = fitLine(tri.map((p) => [p.x, p.lng]))
        const ly = fitLine(tri.map((p) => [p.y, p.lat]))
        if (!lx || !ly) continue
        const [a, b] = lx
        const [c, e] = ly
        if (!validTransform(a, b, c, e)) continue
        const inliers = []
        let err = 0
        for (let t = 0; t < n; t++) {
          const p = pts[t]
          const r = Math.hypot((p.lng - b) / a - p.x, (p.lat - e) / c - p.y)
          if (r <= threshold) { inliers.push(t); err += r }
        }
        if (inliers.length < minInliers) continue
        if (!best || inliers.length > best.idxs.length || (inliers.length === best.idxs.length && err < best.err)) {
          best = { idxs: inliers, err, a, b, c, e }
        }
      }
    }
  }
  if (!best) {
    return { ok: false, reason: 'no_consistent', message: '识别到的地标位置在高德地图上无法对齐（可能地标重名或图面并非正北朝上）' }
  }

  // 用全部内点精修（最小二乘），并复核内点
  const refine = (idxs) => {
    const lx = fitLine(idxs.map((t) => [pts[t].x, pts[t].lng]))
    const ly = fitLine(idxs.map((t) => [pts[t].y, pts[t].lat]))
    if (!lx || !ly) return null
    return { a: lx[0], b: lx[1], c: ly[0], e: ly[1] }
  }
  let tr = refine(best.idxs) || { a: best.a, b: best.b, c: best.c, e: best.e }
  if (!validTransform(tr.a, tr.b, tr.c, tr.e)) {
    return { ok: false, reason: 'no_consistent', message: '拟合结果异常（比例或方向不合理），已放弃自动配准' }
  }
  const residualOf = (p) => {
    const rx = (p.lng - tr.b) / tr.a - p.x
    const ry = (p.lat - tr.e) / tr.c - p.y
    return Math.hypot(rx, ry)
  }
  const inlierIdx = []
  for (let t = 0; t < n; t++) if (residualOf(pts[t]) <= threshold) inlierIdx.push(t)
  if (inlierIdx.length >= minInliers) {
    const tr2 = refine(inlierIdx)
    if (tr2 && validTransform(tr2.a, tr2.b, tr2.c, tr2.e)) tr = tr2
  }
  const bounds = {
    west: tr.b,
    east: tr.a * 1000 + tr.b,
    north: tr.e,
    south: tr.c * 1000 + tr.e
  }
  if (!(bounds.north > bounds.south && bounds.east > bounds.west) ||
      Math.abs(bounds.north) > 90 || Math.abs(bounds.south) > 90 ||
      Math.abs(bounds.east) > 180 || Math.abs(bounds.west) > 180) {
    return { ok: false, reason: 'no_consistent', message: '拟合出的范围不合法，已放弃自动配准' }
  }
  const latMid = (bounds.north + bounds.south) / 2
  const mpu = metersPerUnit(tr.a, tr.c, latMid)
  const inliers = []
  const outliers = []
  let sumM = 0
  let sumR = 0
  for (let t = 0; t < n; t++) {
    const p = pts[t]
    const rx = (p.lng - tr.b) / tr.a - p.x
    const ry = (p.lat - tr.e) / tr.c - p.y
    const r = Math.hypot(rx, ry)
    const residualMeters = Math.hypot(rx * mpu.x, ry * mpu.y)
    const row = { ...p, residual: r, residualMeters }
    if (r <= threshold) {
      inliers.push(row)
      sumM += residualMeters
      sumR += r
    } else {
      outliers.push(row)
    }
  }
  if (inliers.length < minInliers) {
    return { ok: false, reason: 'no_consistent', message: '识别到的地标位置在高德地图上无法对齐（可能地标重名或图面并非正北朝上）' }
  }
  return {
    ok: true,
    bounds,
    inliers,
    outliers,
    residualRms: Math.sqrt(sumR / inliers.length),
    residualMeters: sumM / inliers.length,
    transform: tr
  }
}

/** 变换的合理性检查：经度随 x 增大、纬度随 y 减小，且地理跨度/纵横比在合理范围 */
function validTransform(a, b, c, e) {
  if (!(a > 0) || !(c < 0)) return false
  const lngSpan = a * 1000
  const latSpan = -c * 1000
  if (!(lngSpan >= 0.0005 && lngSpan <= 5)) return false
  if (!(latSpan >= 0.0005 && latSpan <= 5)) return false
  const latMid = e + c * 500
  if (Math.abs(latMid) > 80) return false
  const lngMid = b + a * 500
  if (Math.abs(lngMid) > 179) return false
  const mx = lngSpan * 111320 * Math.cos((latMid * Math.PI) / 180)
  const my = latSpan * 110540
  const ratio = my / mx
  return ratio >= 0.25 && ratio <= 4 // 近似等比例（Web 墨卡托截图为 1 左右；留余量容忍模型坐标偏差）
}

/**
 * 识别并定位：完整流水线（视觉 → 高德 → RANSAC）。
 * @param {{buffer:Buffer,mime:string,cityHint?:string}} input
 * @param {{askVision?:Function,lookupPlace?:Function}} [adapters] 单测注入
 */
export async function recognizeAndLocate({ buffer, mime, cityHint = '' }, adapters = {}) {
  const visionFn = adapters.askVision || askVision
  const lookupFn = adapters.lookupPlace || lookupPlace
  if (!buffer || !buffer.length) {
    return { ok: false, code: 'NO_IMAGE', message: '叠加图文件为空' }
  }
  let vision
  try {
    vision = await visionFn({ buffer, mime, cityHint })
  } catch (e) {
    return { ok: false, code: 'UPSTREAM', message: e?.message || 'AI 服务暂时不可用', usage: null }
  }
  const usage = vision?.usage || null
  const model = vision?.model || LOCATE_MODEL
  const parsed = parseLocateJson(vision?.content || '')
  if (parsed.error) {
    // 留 200 字片段进服务端日志便于排障（图内地名，非敏感数据）
    console.warn('[overlay-locate] AI 输出解析失败:', parsed.error, JSON.stringify((parsed.snippet || String(vision?.content || '')).slice(0, 200)))
    return { ok: false, code: 'BAD_AI_OUTPUT', message: `${parsed.error}，请重试`, usage, model }
  }
  const city = parsed.city || String(cityHint || '').trim()
  if (!parsed.landmarks.length) {
    return {
      ok: false,
      code: 'NO_LANDMARKS',
      city,
      message: '未能从图中识别出可定位的地标文字（透明热力图无文字时请用四角坐标或手柄配准）',
      usage,
      model
    }
  }
  const candidates = parsed.landmarks.slice(0, MAX_LANDMARKS)
  const points = []
  const unresolved = []
  for (const lm of candidates) {
    let loc = null
    try {
      loc = await lookupFn(lm.name, city)
    } catch (e) {
      loc = null
    }
    if (loc && Number.isFinite(Number(loc.lng)) && Number.isFinite(Number(loc.lat))) {
      points.push({ ...lm, lng: Number(loc.lng), lat: Number(loc.lat), matchedName: loc.matchedName || lm.name, source: loc.source || 'poi' })
    } else {
      unresolved.push({ name: lm.name, reason: '地图库中未找到' })
    }
    await sleep(60) // 高德 QPS 较紧，逐条之间留间隔
  }
  const fit = fitBoundsFromPoints(points)
  if (!fit.ok) {
    return {
      ok: false,
      code: fit.reason === 'insufficient' ? 'INSUFFICIENT' : 'NO_CONSISTENT',
      city,
      total: parsed.landmarks.length,
      matchedCount: points.length,
      inliers: [],
      outliers: points.map((p) => ({ name: p.name, matchedName: p.matchedName, residualMeters: null })),
      unresolved,
      message: `${fit.message}${points.length ? `（已在高德定位 ${points.length} 个，但不足以对齐）` : ''}`,
      usage,
      model
    }
  }
  const slim = (p) => ({
    name: p.name,
    matchedName: p.matchedName,
    source: p.source,
    x: Math.round(p.x * 10) / 10,
    y: Math.round(p.y * 10) / 10,
    residualMeters: Math.round(p.residualMeters)
  })
  return {
    ok: true,
    city,
    bounds: {
      north: Number(fit.bounds.north.toFixed(6)),
      south: Number(fit.bounds.south.toFixed(6)),
      east: Number(fit.bounds.east.toFixed(6)),
      west: Number(fit.bounds.west.toFixed(6))
    },
    total: parsed.landmarks.length,
    matchedCount: points.length,
    inliers: fit.inliers.map(slim),
    outliers: fit.outliers.map(slim),
    unresolved,
    residualMeters: Math.round(fit.residualMeters),
    residualRms: Math.round(fit.residualRms * 10) / 10,
    model,
    usage
  }
}

/** 是否配置了自动识别所需的两个上游 Key */
export function locateConfigured() {
  return !!ARK_API_KEY && !!AMAP_KEY
}

export default { recognizeAndLocate, fitBoundsFromPoints, parseLocateJson, pickPoiMatch, buildLocatePrompt, locateConfigured }
