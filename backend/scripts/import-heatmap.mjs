#!/usr/bin/env node
/**
 * import-heatmap.mjs —— 把美团热力截屏工具的输出目录/zip 导入 Report4biz「平台热力图层」
 * ---------------------------------------------------------------------------
 * 背景（v1.13.544）：100 城热力图 ≈ 3.8 GiB / 3300+ 张，不可能让用户自上传。
 *   MKA 侧用本脚本把「工具输出的整城网格」拼成一张整城 WebP，上传到平台托管；
 *   用户端（仅 Zensho 集团可见）在地图图层面板只读开关即可。
 *
 * 流程（本机执行）：
 *   1. 读工具输出目录（或解压 zip）里的 `_meta.json`，取最后一次运行（或 --city 指定的城市）
 *   2. 用 Python + Pillow 把 cols×rows 张 1744×891 按 vx/vy 拼成一张 WebP（长边 ≤ 4096）
 *   3. 中心张中心 = 市政府坐标（服务端 admin/geocode 走高德，与工具搜索「XX市人民政府」一致；
 *      也可 --center lat,lng 手动指定 / --bounds 直接给四至），按 Web Mercator 层面像素推算整城四至
 *   4. 登录后端 → multipart 上传 composite.webp + meta 到 POST /api/heatmaps/admin/import
 *      同城重复导入 = 覆盖（只留最新一期）
 *
 * 用法：
 *   node backend/scripts/import-heatmap.mjs <工具输出目录|zip> --period 2027-01 \
 *        --server https://mka-online.cn --user admin --password '***'
 *   可选：--city 常州市  --center 31.811,119.974  --zoom 13  --margin 6  --max-side 4096
 *         --bounds "north,south,east,west"  --out <保留拼图目录>  --dry-run  --help
 *   凭据也可用环境变量：R4B_SERVER / R4B_ADMIN_USER / R4B_ADMIN_PASS
 *
 * ⚠️ 依赖：本机有 python3 + Pillow（`python3 -c "import PIL"` 验证）、zip 用系统 unzip、
 *    上传走 Node 18+ 内置 fetch/FormData。密码只经环境变量或参数传入，不落盘、不打日志。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync, spawnSync } from 'node:child_process'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const HELP = `用法: node backend/scripts/import-heatmap.mjs <工具输出目录|zip> [选项]

必填（上传时）:
  --server <url>      后端地址（或环境变量 R4B_SERVER）
  --user <name>       admin 用户名（或 R4B_ADMIN_USER）
  --password <pwd>    admin 密码（或 R4B_ADMIN_PASS）

选项:
  --city <名称>       输出里有多条 _meta 时选哪个城市（默认最后一条）
  --period <期数>     图层期数，如 2027-01（默认当前月）
  --center <lat,lng>  手动指定中心张中心坐标（GCJ-02，市政府所在地），跳过服务端高德查询
  --bounds "n,s,e,w"  手动指定整城四至（GCJ-02），跳过中心/缩放计算
  --zoom <n>          截图时的地图缩放级别（默认 13 = 高德/Web Mercator 标准层级）
  --margin <px>       相邻两屏重叠的一半（默认 6，拖动一屏 = 宽/高 − 12）
  --max-side <px>     拼图长边上限（默认 4096）
  --quality <0-1>     WebP 质量（默认 0.9）
  --out <目录>        保留拼好的 composite.webp 到这个目录（默认临时目录，跑完删）
  --dry-run           只本地拼图+算四至并打印 meta，不上传（此时需 --center 或 --bounds）
  --help              显示本帮助
`

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const k = a.slice(2)
    if (k === 'help' || k === 'dry-run') { out[k] = true; continue }
    const v = argv[++i]
    if (v === undefined || v.startsWith('--')) throw new Error(`选项 --${k} 缺少值`)
    out[k] = v
  }
  return out
}

const opt = parseArgs(process.argv.slice(2))
if (opt.help || !opt._.length) {
  console.log(HELP)
  process.exit(opt.help ? 0 : 2)
}

const input = path.resolve(opt._[0])
if (!fs.existsSync(input)) {
  console.error(`✗ 找不到输入：${input}`)
  process.exit(2)
}

const PANEL_W = 1744
const PANEL_H = 891
const ZOOM = Number(opt.zoom || 13)
const MARGIN = Number(opt.margin ?? 6)
const MAX_SIDE = Number(opt['max-side'] || 4096)
const QUALITY = Number(opt.quality || 0.9)
if (!Number.isFinite(ZOOM) || ZOOM < 1 || ZOOM > 22) { console.error('✗ --zoom 不合法'); process.exit(2) }
if (!Number.isFinite(MARGIN) || MARGIN < 0 || MARGIN * 2 >= Math.min(PANEL_W, PANEL_H)) { console.error('✗ --margin 不合法'); process.exit(2) }

function fail(msg) {
  console.error('✗ ' + msg)
  process.exit(1)
}

/** 找包含 _meta.json 的目录（输入可能是工具的输出目录，也可能是解压后的上级目录） */
function findMetaDir(dir, depth = 0) {
  if (depth > 4) return null
  if (fs.existsSync(path.join(dir, '_meta.json'))) return dir
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (_) { return null }
  for (const e of entries) {
    if (!e.isDirectory() || e.name === '__MACOSX') continue
    const hit = findMetaDir(path.join(dir, e.name), depth + 1)
    if (hit) return hit
  }
  return null
}

// ── 1. 解压 zip（如需）───────────────────────────────────────────────────
let workDir = input
let tmpRoot = null
if (fs.statSync(input).isFile() && input.toLowerCase().endsWith('.zip')) {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'r4b-heatmap-'))
  try {
    execFileSync('unzip', ['-q', '-o', input, '-d', tmpRoot], { stdio: ['ignore', 'ignore', 'pipe'] })
  } catch (e) {
    fail('解压 zip 失败：' + (e.stderr ? e.stderr.toString().slice(0, 200) : e.message))
  }
  workDir = tmpRoot
}

const metaDir = findMetaDir(workDir)
if (!metaDir) fail('输入里找不到 _meta.json —— 请传美团热力截屏工具的输出目录（或它的 zip）')

// ── 2. 读取 _meta.json 并选条目 ────────────────────────────────────────────
let metaAll
try {
  metaAll = JSON.parse(fs.readFileSync(path.join(metaDir, '_meta.json'), 'utf8'))
  if (!Array.isArray(metaAll)) metaAll = [metaAll]
} catch (e) {
  fail('_meta.json 不是合法 JSON：' + e.message)
}
const cityOpt = opt.city ? String(opt.city).trim() : ''
let entry = null
if (cityOpt) {
  const matched = metaAll.filter((m) => m && (m.city === cityOpt || String(m.city || '').startsWith(cityOpt) || cityOpt.startsWith(String(m.city || ''))))
  entry = matched.length ? matched[matched.length - 1] : null
  if (!entry) fail(`_meta.json 里没有城市「${cityOpt}」（可用：${metaAll.map((m) => m.city).join('、')}）`)
} else {
  entry = metaAll[metaAll.length - 1]
}
if (!entry || !entry.city) fail('_meta.json 缺少城市信息')

const cityName = String(entry.city).trim()
const province = String(entry.province || '').trim()
const tiles = Array.isArray(entry.tiles) ? entry.tiles : []
if (!tiles.length) fail(`_meta.json 的「${cityName}」没有 tiles 网格信息（旧版工具输出？）`)

// 从 tiles 的 vx/vy 推网格（vx 向东、vy 向南，中心 (0,0)）
const vxs = tiles.map((t) => Number(t.vx))
const vys = tiles.map((t) => Number(t.vy))
if (![...vxs, ...vys].every((n) => Number.isInteger(n))) fail('tiles 的 vx/vy 不是整数')
const minX = Math.min(...vxs), maxX = Math.max(...vxs)
const minY = Math.min(...vys), maxY = Math.max(...vys)
const cols = maxX - minX + 1
const rows = maxY - minY + 1
if (cols % 2 !== 1 || rows % 2 !== 1) fail(`网格不是对称奇数：${cols}×${rows}`)
if (minX !== -((cols - 1) / 2) || minY !== -((rows - 1) / 2)) fail(`网格未以 (0,0) 为中心：vx ${minX}..${maxX} vy ${minY}..${maxY}`)
if (cols * rows !== tiles.length) fail(`网格不完整：${tiles.length} 张 ≠ ${cols}×${rows}`)
if (entry.plan && (Number(entry.plan.cols) !== cols || Number(entry.plan.rows) !== rows)) {
  console.warn(`⚠ _meta.json 的 plan 网格（${entry.plan.cols}×${entry.plan.rows}）与 tiles 推算（${cols}×${rows}）不一致，以 tiles 为准`)
}

const vp = entry.viewport || {}
const W = Number(vp.width) || PANEL_W
const H = Number(vp.height) || PANEL_H
if (W !== PANEL_W || H !== PANEL_H) {
  console.warn(`⚠ 截图视口 ${W}×${H}（工具默认 ${PANEL_W}×${PANEL_H}）；本脚本按实际视口拼图，请确认后端资源与工具一致`)
}

// 拼图计划：col = vx + (cols-1)/2，row = vy + (rows-1)/2
const planTiles = tiles.map((t) => {
  const f = path.join(metaDir, String(t.file || ''))
  if (!fs.existsSync(f)) fail(`缺少截图文件：${t.file}`)
  return { file: String(t.file), col: Number(t.vx) + (cols - 1) / 2, row: Number(t.vy) + (rows - 1) / 2 }
})

// ── 3. 拼接 + 压缩（Python Pillow）────────────────────────────────────────
let keepDir = opt.out ? path.resolve(opt.out) : null
let tempOutDir = null
if (!keepDir) tempOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'r4b-heatmap-out-'))
const outDir = keepDir || tempOutDir
fs.mkdirSync(outDir, { recursive: true })
const outFile = path.join(outDir, 'composite.webp')
const planFile = path.join(outDir, 'compose-plan.json')
fs.writeFileSync(planFile, JSON.stringify({
  baseDir: metaDir, tiles: planTiles, viewport: { width: W, height: H },
  margin: MARGIN, cols, rows, out: outFile, max_side: MAX_SIDE, quality: QUALITY
}, null, 2))

const py = process.env.PYTHON || 'python3'
const compose = spawnSync(py, [path.join(__dirname, 'heatmap_compose.py'), planFile], { encoding: 'utf8' })
let composed = null
if (compose.status !== 0) {
  // 可能是没装 Pillow
  fail('拼图失败：' + ((compose.stdout || '').trim() || (compose.stderr || '').trim() || `python 退出码 ${compose.status}`) + '\n  需要 python3 + Pillow：python3 -m pip install pillow')
}
try {
  const line = (compose.stdout || '').trim().split('\n').filter(Boolean).pop()
  composed = JSON.parse(line)
  if (!composed.ok) throw new Error(composed.error || '未知错误')
} catch (e) {
  fail('拼图失败：' + e.message)
}

// ── 4. 解析四至 ───────────────────────────────────────────────────────────
const WORLD = 256 * Math.pow(2, ZOOM)
const lngToX = (lng) => (lng + 180) / 360 * WORLD
const latToY = (lat) => {
  const s = Math.sin(lat * Math.PI / 180)
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * WORLD
}
const xToLng = (x) => x / WORLD * 360 - 180
const yToLat = (y) => {
  const n = Math.PI - 2 * Math.PI * y / WORLD
  return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)))
}
const stepX = W - 2 * MARGIN
const stepY = H - 2 * MARGIN
const nativeW = W + (cols - 1) * stepX
const nativeH = H + (rows - 1) * stepY

function boundsFromCenter(lat, lng) {
  const cx = lngToX(lng), cy = latToY(lat)
  return {
    north: yToLat(cy - nativeH / 2),
    south: yToLat(cy + nativeH / 2),
    west: xToLng(cx - nativeW / 2),
    east: xToLng(cx + nativeW / 2)
  }
}
function round6(o) { return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v * 1e6) / 1e6])) }

let bounds = null
let centerInfo = null
if (opt.bounds) {
  const parts = String(opt.bounds).split(',').map((s) => Number(s.trim()))
  if (parts.length !== 4 || !parts.every(Number.isFinite)) fail('--bounds 格式应为 "north,south,east,west"')
  const [north, south, east, west] = parts
  if (north <= south || east <= west) fail('--bounds 需满足 north>south 且 east>west')
  bounds = { north, south, east, west }
  centerInfo = { source: 'manual-bounds' }
} else {
  let lat = NaN, lng = NaN, source = ''
  if (opt.center) {
    const p = String(opt.center).split(',').map((s) => Number(s.trim()))
    if (p.length !== 2 || !p.every(Number.isFinite)) fail('--center 格式应为 "lat,lng"')
    lat = p[0]; lng = p[1]; source = 'manual-center'
  }
  if (!Number.isFinite(lat)) {
    // 需要服务端高德查询（与工具截图的「XX市人民政府」同一检索口径）
    if (opt['dry-run']) fail('--dry-run 需要 --center 或 --bounds（无法在本地查询市政府坐标）')
    centerInfo = { pending: true }
  } else {
    bounds = round6(boundsFromCenter(lat, lng))
    centerInfo = { lat, lng, source }
  }
}

// ── 5. 登录 / 地理编码 / 上传 ─────────────────────────────────────────────
const server = String(opt.server || process.env.R4B_SERVER || '').replace(/\/+$/, '')
const username = opt.user || process.env.R4B_ADMIN_USER || ''
const password = opt.password || process.env.R4B_ADMIN_PASS || ''
const period = String(opt.period || new Date().toISOString().slice(0, 7))

async function login() {
  const r = await fetch(`${server}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  })
  const d = await r.json().catch(() => ({}))
  const token = d.token || (d.data && d.data.token)
  if (!r.ok || !token) throw new Error(`登录失败（HTTP ${r.status}）：${d.message || '请检查 --user/--password'}`)
  return token
}

function printSummary(extra = {}) {
  console.log('—'.repeat(60))
  console.log(`城市：${cityName}${province ? '（' + province + '）' : ''}  期数：${period}`)
  console.log(`网格：${cols}×${rows} = ${cols * rows} 张   原始拼图：${composed.nativeWidth}×${composed.nativeHeight} → 输出 ${composed.width}×${composed.height}  ${(composed.bytes / 1048576).toFixed(2)} MiB`)
  console.log(`四至（GCJ-02）：N ${bounds.north} / S ${bounds.south} / E ${bounds.east} / W ${bounds.west}`)
  if (centerInfo) console.log(`中心：${centerInfo.lat ? `${centerInfo.lat}, ${centerInfo.lng}` : ''}（${centerInfo.source}${centerInfo.name ? ' ' + centerInfo.name : ''}）`)
  if (extra.ok) console.log(`已上传：id=${extra.layer.id}${extra.replaced ? '（覆盖旧期）' : ''}  文件 ${outFile}`)
  if (keepDir) console.log(`拼图保留在：${outFile}`)
}

async function main() {
  if (opt['dry-run']) {
    if (!bounds) fail('--dry-run 需要 --center 或 --bounds')
    printSummary()
    return
  }
  if (!server) fail('缺少 --server（或 R4B_SERVER）')
  if (!username || !password) fail('缺少 --user / --password（或 R4B_ADMIN_USER / R4B_ADMIN_PASS）')
  const token = await login()

  // 未手动给中心/四至 ⇒ 调服务端 admin geocode（高德 POI「XX市人民政府」）
  if (!bounds) {
    const u = `${server}/api/heatmaps/admin/geocode?city=${encodeURIComponent(cityName)}`
    const r = await fetch(u, { headers: { Authorization: `Bearer ${token}` } })
    const d = await r.json().catch(() => ({}))
    if (!r.ok || !d.success) throw new Error(`解析「${cityName}人民政府」坐标失败（HTTP ${r.status}）：${d.message || ''}\n  可用 --center lat,lng 手动指定`)
    bounds = round6(boundsFromCenter(Number(d.lat), Number(d.lng)))
    centerInfo = { lat: Number(d.lat), lng: Number(d.lng), source: 'amap-poi', name: d.name }
  }

  const meta = {
    cityName, province, period, cols, rows, tileCount: cols * rows,
    width: composed.width, height: composed.height, bounds, opacity: 0.85,
    meta: {
      source: 'meituan-heatshot',
      at: entry.at || '',
      gov: entry.gov || null,
      plan: entry.plan || null,
      viewport: { width: W, height: H },
      bits: { zoom: ZOOM, margin: MARGIN, center: centerInfo }
    }
  }
  const fd = new FormData()
  const buf = fs.readFileSync(outFile)
  fd.append('image', new Blob([buf], { type: 'image/webp' }), `${cityName}.webp`)
  fd.append('meta', JSON.stringify(meta))
  const r = await fetch(`${server}/api/heatmaps/admin/import`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd
  })
  const d = await r.json().catch(() => ({}))
  if (!r.ok || !d.success) throw new Error(`上传失败（HTTP ${r.status}）：${d.message || ''}`)
  printSummary({ ok: true, layer: d.layer, replaced: d.replaced })
}

try {
  await main()
} catch (e) {
  fail(e.message || String(e))
} finally {
  if (tempOutDir) { try { fs.rmSync(tempOutDir, { recursive: true, force: true }) } catch (_) { /* 忽略 */ } }
  if (tmpRoot) { try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch (_) { /* 忽略 */ } }
}
