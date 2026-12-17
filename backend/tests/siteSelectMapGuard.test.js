/**
 * 智能选址 P1 可视化 · 源码守卫（v1.13.492 / I6）
 *
 * 守的是「改完不报错、只是界面在说假话」的三类错法：
 *   ① 把初筛分与选址评分混读（初筛读 score、精算读 coarseScore ⇒ 分档错位）
 *   ② 把未评维度画成 0 分长条 / 给 null 画条（"未评"被说成"0 分"）
 *   ③ 地图画热力面（让人误读成"整片区域都能开"）或漏掉定位/样例明细
 *
 * ⚠️ 断言前必须剥 JS/HTML 注释：解释性注释里写着旧写法/禁用词会假红（项目踩过多次）。
 */

import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')
const VIEW = 'frontend/src/views/SiteSelectView.vue'

function stripComments(src) {
  let out = ''
  let i = 0
  let state = 'code'
  const isJs = (v) => v === "'" || v === '"' || v === '`'
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; i += 2; continue }
      if (c === '/' && n === '*') { state = 'block'; i += 2; continue }
      if (isJs(c)) { state = c === "'" ? 'single' : c === '"' ? 'double' : 'template'; out += c; i++; continue }
      out += c; i++; continue
    }
    if (state === 'line') { if (c === '\n') { state = 'code'; out += c } i++; continue }
    if (state === 'block') { if (c === '*' && n === '/') { state = 'code'; i += 2; continue } i++; continue }
    out += c
    if (c === '\\') { out += n || ''; i += 2; continue }
    if (state === 'single' && c === "'") state = 'code'
    else if (state === 'double' && c === '"') state = 'code'
    else if (state === 'template' && c === '`') state = 'code'
    i++
  }
  // HTML 注释在模板里，单独剥（字符串里没有 <!--）
  return out.replace(/<!--[\s\S]*?-->/g, '')
}

function audit(rawView) {
  const problems = []
  const bad = (code, msg) => problems.push(`${code}: ${msg}`)
  const v = stripComments(rawView)

  // ── A. 结果地图：Leaflet + 高德瓦片 + 框选范围；⛔ 不画热力面 ─────────
  if (!/import L from 'leaflet'/.test(v) || !/import 'leaflet\/dist\/leaflet\.css'/.test(v)) {
    bad('A1', '未引入 Leaflet 或 leaflet.css（地图容器会塌成 0 高）')
  }
  if (!/L\.tileLayer\('https:\/\/webrd0\{s\}\.is\.autonavi\.com\/appmaptile/.test(v)) {
    bad('A2', '未使用站内统一的高德瓦片底图')
  }
  if (!/L\.rectangle\(\[\[s, w\], \[n, e\]\]/.test(v)) {
    bad('A3', '地图未画出本次框选 bbox（看不出结果是在哪块地里出的）')
  }
  if (/heatLayer|heatmap|L\.heat|canvasHeat/i.test(v)) {
    bad('A4', '出现热力面绘制 —— 会让人误读成「整片区域都能开」')
  }
  // ⚠️ must: divIcon 在 scoped CSS 作用域外 ⇒ 样式必须内联
  if (!/background:\$\{band\.color\}/.test(v)) {
    bad('A5', '地图散点未按分档 band.color 着色')
  }
  if (!/const SCORE_BANDS = \[[\s\S]{0,420}?min: 80, color: '#dc2626'[\s\S]{0,200}?min: 60, color: '#ea580c'[\s\S]{0,200}?min: -Infinity, color: '#9ca3af'/.test(v)) {
    bad('A6', '分档色阶不是「≥80 红 / 60–79 橙 / <60 灰」')
  }

  // ── B. 初筛分 vs 选址评分必须按 isCoarse 分流 ─────────────────────────
  if (!/const raw = isCoarse\.value \? row\?\.coarseScore : row\?\.score/.test(v)) {
    bad('B1', 'scoreOf 未按 isCoarse 在 coarseScore / score 之间切换（两把尺子会混读）')
  }
  if (!/function bandOf\(row\)[\s\S]{0,260}?if \(s === null\) return SCORE_BANDS\[SCORE_BANDS\.length - 1\]/.test(v)) {
    bad('B2', 'bandOf 对 null 分数未落最低档（null 不能按高分/0 分乱分档）')
  }

  // ── C. 点位定位 ──────────────────────────────────────────────────────
  if (!/@click="locate\(row\)">定位<\/el-button>/.test(v)) {
    bad('C1', '结果表缺「定位」操作按钮')
  }
  if (!/function locate\(row\)[\s\S]{0,900}?map\.setView\(\[lat, lng\], Math\.max\(map\.getZoom\(\), 15\)/.test(v)) {
    bad('C2', 'locate 未把地图移到点位（或缩放未到 ≥15）')
  }
  if (!/function locate\(row\)[\s\S]{0,900}?\.openPopup\(\)/.test(v)) {
    bad('C3', 'locate 未打开该点弹窗（定位后看不到分维）')
  }
  if (!/:row-class-name="rowClass"/.test(v) || !/row\.rank === selectedRank\.value \? 'ss-row-active'/.test(v)) {
    bad('C4', '定位行未高亮（selectedRank / ss-row-active）')
  }
  if (!/watch\(result, async \(v\) => \{[\s\S]{0,200}?disposeMap\(\)[\s\S]{0,420}?initResultMap\(v\)/.test(v)) {
    bad('C5', '结果切换时未重建地图/清理旧地图（残留 marker 或泄漏监听）')
  }
  if (!/await nextTick\(\)[\s\S]{0,200}?if \(result\.value !== v\) return/.test(v)) {
    bad('C6', 'watch 回调未防陈旧结果（连续出榜会把旧结果画到新榜上）')
  }

  // ── D. 维度色条：只画真评过的维度，未评不画 0 长条 ──────────────────
  if (!/const DIM_DEFS = \[[\s\S]{0,520}?crowd['"][\s\S]{0,200}?competition['"][\s\S]{0,200}?district['"][\s\S]{0,200}?cannibal['"]/.test(v)) {
    bad('D1', 'DIM_DEFS 缺四维（客群/竞品/商圈/自牌）')
  }
  const dimDefsIdx = v.indexOf('const DIM_DEFS = [')
  const dimDefsEnd = v.indexOf(']', dimDefsIdx)
  const dimDefsBody = dimDefsIdx >= 0 && dimDefsEnd > dimDefsIdx ? v.slice(dimDefsIdx, dimDefsEnd) : ''
  if (/access/.test(dimDefsBody)) {
    bad('D2', 'DIM_DEFS 含 access —— 可达配套 P0 恒 null，会出现 0 分长条')
  }
  if (!/function dimBars\(row\)[\s\S]{0,520}?if \(raw === null \|\| raw === undefined \|\| raw === ''\) continue[\s\S]{0,200}?if \(!Number\.isFinite\(n\)\) continue/.test(v)) {
    bad('D3', 'dimBars 未跳过 null/undefined/非有限数（未评被画成 0 分）')
  }
  if (!/width: Math\.max\(0, Math\.min\(100, n\)\)/.test(v)) {
    bad('D4', '维度条宽度未 clamp 到 0–100')
  }
  if (!/<template v-if="dimBars\(row\)\.length">/.test(v)) {
    bad('D5', '模板未用 dimBars(row).length 兜底「—」（空维度会渲染空条）')
  }

  // ── E. 提示条精细化：剔除样例 + 剔除/未评说明 ────────────────────────
  if (!/result\.saturatedSamples/.test(v) || !/<details[\s\S]{0,120}?<summary>/.test(v)) {
    bad('E1', '饱和剔除提示条缺可展开样例（result.saturatedSamples）')
  }
  if (!/function fmtLatLng\(center\)/.test(v) || !/s\.radiusM[\s\S]{0,80}?s\.ownWithinR/.test(v)) {
    bad('E2', '剔除样例未显示坐标/饱和半径/同品牌家数')
  }
  if (!/单点精算失败或返回全 0 人口时剔除该点/.test(v)) {
    bad('E3', 'crowdDropped 提示条缺剔除口径说明')
  }
  if (!/未评维度不参与加权，总分按已评维度的权重归一化/.test(v)) {
    bad('E4', 'missingDims 提示条缺加权口径说明')
  }

  // ── F. 口径护栏 ─────────────────────────────────────────────────────
  if (/roughScore|stage1Rank|粗排分/.test(v)) {
    bad('F1', '视图出现了粗排分/粗排名（会让人把初筛相对名次当最终排名）')
  }
  if (!/const mapCaption = computed\(\(\) => \(isCoarse\.value[\s\S]{0,160}?不是选址评分/.test(v)) {
    bad('F2', '初筛模式地图说明未写明「不是选址评分」')
  }
  if (!/const scoreUnit = computed\(\(\) => \(isCoarse\.value \? '初筛相对分' : '选址评分'\)\)/.test(v)) {
    bad('F3', '地图无障碍标签的分制名未按 isCoarse 切换')
  }

  return problems
}

describe('智能选址 P1 地图/色条/提示条守卫（v1.13.492）', () => {
  const src = fs.readFileSync(path.join(ROOT, VIEW), 'utf8')

  it('现状源码：全部守卫通过', () => {
    expect(audit(src)).toEqual([])
  })

  it('负变异：散点去掉 band.color ⇒ A5 报红', () => {
    const mutated = src.replace('background:${band.color}', 'background:#999999')
    expect(mutated).not.toBe(src)
    expect(audit(mutated).some((p) => p.startsWith('A5'))).toBe(true)
  })

  it('负变异：分档阈值改掉 80 ⇒ A6 报红', () => {
    const mutated = src.replace("min: 80, color: '#dc2626'", "min: 90, color: '#dc2626'")
    expect(mutated).not.toBe(src)
    expect(audit(mutated).some((p) => p.startsWith('A6'))).toBe(true)
  })

  it('负变异：初筛/精算分读反 ⇒ B1 报红', () => {
    const mutated = src.replace('isCoarse.value ? row?.coarseScore : row?.score', 'isCoarse.value ? row?.score : row?.coarseScore')
    expect(mutated).not.toBe(src)
    expect(audit(mutated).some((p) => p.startsWith('B1'))).toBe(true)
  })

  it('负变异：拆掉定位按钮 ⇒ C1 报红', () => {
    const mutated = src.replace('@click="locate(row)">定位</el-button>', '@click="locate(row)">查看</el-button>')
    expect(mutated).not.toBe(src)
    expect(audit(mutated).some((p) => p.startsWith('C1'))).toBe(true)
  })

  it('负变异：dimBars 不跳过 null ⇒ D3 报红', () => {
    const mutated = src.replace("if (raw === null || raw === undefined || raw === '') continue", "if (raw === '') continue")
    expect(mutated).not.toBe(src)
    expect(audit(mutated).some((p) => p.startsWith('D3'))).toBe(true)
  })

  it('负变异：去掉剔除样例明细 ⇒ E1 报红', () => {
    const mutated = src.replace(/result\.saturatedSamples/g, 'result.satSamples')
    expect(mutated).not.toBe(src)
    expect(audit(mutated).some((p) => p.startsWith('E1'))).toBe(true)
  })

  it('注释里写禁用词不算违规（剥注释生效）', () => {
    const mutated = src.replace('<style scoped>', '<style scoped>\n/* 说明：这里不展示 roughScore 粗排分 */')
    expect(audit(mutated)).toEqual([])
  })
})
