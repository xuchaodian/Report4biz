<template>
  <section class="sb-panel" aria-label="投后回测（预测 vs 实际）">
    <div class="sb-head">
      <div class="sb-head-text">
        <div class="sb-head-title">投后回测（预测 vs 实际）</div>
        <div class="sb-head-sub">
          回算口径：对已开业且有完整年度销售的门店，整店从训练集与参照池剔除后用现有预测链重算，再与真实销售对比；
          <b>不是开业当时的真实预测留痕</b>。
        </div>
      </div>
      <el-button size="small" :loading="loading" @click="load(true)">
        <AppIcon class="icon-text"><Refresh /></AppIcon>刷新重算
      </el-button>
    </div>

    <div v-if="loading && !data" class="sb-skeleton" aria-live="polite">正在回测（逐店重算预测，可能需要数秒）…</div>

    <el-alert v-else-if="error && !data" type="error" :closable="false" show-icon>
      <template #title>
        加载投后回测失败：{{ error }}
        <el-button size="small" link type="primary" @click="load(false)">重试</el-button>
      </template>
    </el-alert>

    <template v-else-if="data">
      <el-alert v-if="data.adminLimited" type="info" :closable="false" show-icon class="sb-alert">
        管理员视角仅展示全平台聚合指标，不展示任何门店金额与明细（沿用销售明细隐私口径）。
      </el-alert>

      <!-- 数据不足 / 空态 -->
      <div v-if="data.status !== 'ok'" class="sb-empty" role="status">
        <div class="sb-empty-title">{{ isNoSales ? '还没有可回测的门店' : '可回测样本不足' }}</div>
        <div class="sb-empty-desc">{{ data.message || '至少需要 2 家已开业且录入完整年度销售的门店。' }}</div>
        <div class="sb-empty-actions">
          <el-button type="primary" size="small" @click="goSale">去录入销售</el-button>
          <el-button size="small" @click="goData">去我的门店</el-button>
        </div>
        <div v-if="excludedText" class="sb-empty-meta">已跳过：{{ excludedText }}</div>
      </div>

      <!-- 正常结果 -->
      <template v-else>
        <div class="sb-scope">
          <span>共回测 <b>{{ summary.n }}</b> 家门店（每店取最新完整年度 1 行）</span>
          <span v-if="data.engines">引擎：L1 {{ data.engines.L1 }} 家 · L2 {{ data.engines.L2 }} 家 · L3 {{ data.engines.L3 }} 家</span>
          <span v-if="data.cached" class="sb-cached">缓存结果（10 分钟内）</span>
        </div>
        <div v-if="data.popReplay && data.popReplay.summary" class="sb-pop-replay" role="note">
          <span class="sb-pop-title">人口快照回放</span>
          <span>按{{ data.popReplay.asOfRule }}</span>
          <span>网格：匹配 {{ data.popReplay.summary.gridExact }} 家 · 近似回落 {{ data.popReplay.summary.gridFallback }} 家 · 无快照 {{ data.popReplay.summary.gridMissing }} 家</span>
          <span>联通画像：有月度快照 {{ data.popReplay.summary.uniMatched }} 家 · 无快照 {{ data.popReplay.summary.uniNone }} 家</span>
        </div>
        <el-alert v-if="summary.warning" type="warning" :closable="false" show-icon class="sb-alert">{{ summary.warning }}</el-alert>

        <!-- KPI -->
        <div class="sb-kpis" role="list" aria-label="回测指标">
          <div v-for="k in kpis" :key="k.label" class="sb-kpi" role="listitem">
            <div class="sb-kpi-label">{{ k.label }}</div>
            <div class="sb-kpi-value" :class="k.tone">{{ k.value }}</div>
            <div class="sb-kpi-hint">{{ k.hint }}</div>
          </div>
        </div>

        <div v-if="data.adminLimited" class="sb-muted">
          逐店散点/双柱、偏差归因分组、最偏门店与明细在管理员视角不展示。
        </div>

        <!-- 散点：预测 vs 实际 -->
        <div v-if="!data.adminLimited" class="sb-chart-card">
          <div class="sb-card-title">预测 vs 实际（万元 / 年）</div>
          <div ref="scatterEl" class="sb-chart sb-chart-scatter" role="img" :aria-label="scatterAria"></div>
          <div class="sb-legend">
            <span><i class="sb-dot sb-dot-hit"></i>±{{ threshold }}% 命中</span>
            <span><i class="sb-dot sb-dot-over"></i>高估（预测 &gt; 实际）</span>
            <span><i class="sb-dot sb-dot-under"></i>低估（预测 &lt; 实际）</span>
          </div>
          <div class="sb-chart-note">虚线为 45° 参考线（预测 = 实际）；点越贴近虚线越准。</div>
        </div>

        <!-- 双柱：各店预测 vs 实际 -->
        <div v-if="!data.adminLimited" class="sb-chart-card">
          <div class="sb-card-title">各店预测 vs 实际</div>
          <div ref="barEl" class="sb-chart sb-chart-bar" role="img" :aria-label="barAria"></div>
        </div>

        <!-- 归因 -->
        <div v-if="!data.adminLimited" class="sb-card">
          <div class="sb-card-title">偏差归因</div>
          <div class="sb-dim-tabs" role="tablist" aria-label="归因分组维度">
            <button
              v-for="d in DIM_OPTIONS"
              :key="d.key"
              type="button"
              role="tab"
              class="sb-dim-tab"
              :class="{ 'is-active': groupDim === d.key }"
              :aria-selected="groupDim === d.key"
              @click="groupDim = d.key"
            >{{ d.label }}</button>
          </div>
          <el-table :data="groupRows" size="small" max-height="240">
            <el-table-column prop="label" :label="groupDimLabel" min-width="120" show-overflow-tooltip />
            <el-table-column prop="n" label="门店数" width="70" align="right" />
            <el-table-column label="平均偏差率" width="100" align="right">
              <template #default="{ row }">{{ fmtSigned(row.meanBiasPct) }}</template>
            </el-table-column>
            <el-table-column label="平均绝对偏差" width="110" align="right">
              <template #default="{ row }">{{ fmtPct(row.mapePct) }}</template>
            </el-table-column>
            <el-table-column :label="'±' + threshold + '% 命中'" width="100" align="right">
              <template #default="{ row }">{{ fmtPct(row.hitPct) }}</template>
            </el-table-column>
            <el-table-column label="结论" min-width="140">
              <template #default="{ row }"><span :class="groupVerdict(row).tone">{{ groupVerdict(row).text }}</span></template>
            </el-table-column>
          </el-table>
          <div class="sb-chart-note">分组内门店数 &lt; 2 只列数值、不下结论；偏差率为正 = 预测高于实际（高估）。</div>
        </div>

        <!-- 最偏门店 -->
        <div v-if="!data.adminLimited && (topOver.length || topUnder.length)" class="sb-tops">
          <div class="sb-card sb-top-card">
            <div class="sb-card-title">高估最多 Top{{ topOver.length }}</div>
            <ul v-if="topOver.length" class="sb-top-list">
              <li v-for="it in topOver" :key="it.storeId"><span>{{ it.name }}</span><b class="is-over">{{ fmtSigned(it.biasPct) }}</b></li>
            </ul>
            <div v-else class="sb-muted">暂无高估门店</div>
          </div>
          <div class="sb-card sb-top-card">
            <div class="sb-card-title">低估最多 Top{{ topUnder.length }}</div>
            <ul v-if="topUnder.length" class="sb-top-list">
              <li v-for="it in topUnder" :key="it.storeId"><span>{{ it.name }}</span><b class="is-under">{{ fmtSigned(it.biasPct) }}</b></li>
            </ul>
            <div v-else class="sb-muted">暂无低估门店</div>
          </div>
        </div>

        <!-- 明细 -->
        <div v-if="items.length" class="sb-card">
          <div class="sb-card-title">明细（{{ items.length }} 家）</div>
          <el-table :data="items" size="small" max-height="360">
            <el-table-column prop="name" label="门店" min-width="150" show-overflow-tooltip />
            <el-table-column prop="city" label="城市" width="80" />
            <el-table-column prop="year" label="年度" width="64" align="center" />
            <el-table-column label="面积(㎡)" width="86" align="right">
              <template #default="{ row }">{{ row.area == null ? '—' : row.area }}</template>
            </el-table-column>
            <el-table-column label="实际(万)" width="88" align="right">
              <template #default="{ row }">{{ fmtWan(row.actualWan) }}</template>
            </el-table-column>
            <el-table-column label="预测(万)" width="88" align="right">
              <template #default="{ row }">{{ fmtWan(row.predictedWan) }}</template>
            </el-table-column>
            <el-table-column label="偏差率" width="90" align="right">
              <template #default="{ row }"><span :class="directionClass(row)">{{ fmtSigned(row.biasPct) }}</span></template>
            </el-table-column>
            <el-table-column :label="'±' + threshold + '% 命中'" width="96" align="center">
              <template #default="{ row }">
                <el-tag size="small" :type="row.hit ? 'success' : 'danger'">{{ row.hit ? '命中' : '未命中' }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="区间命中" width="86" align="center">
              <template #default="{ row }">
                <el-tag size="small" :type="row.intervalHit ? 'success' : 'info'">{{ row.intervalHit ? '是' : '否' }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="人口快照" min-width="150" show-overflow-tooltip>
              <template #default="{ row }">{{ row.popSnap && row.popSnap.label ? row.popSnap.label : '—' }}</template>
            </el-table-column>
            <el-table-column label="引擎" width="96" align="center">
              <template #default="{ row }"><el-tag size="small" type="info">{{ row.engine }} ±{{ row.conf }}%</el-tag></template>
            </el-table-column>
          </el-table>
          <div class="sb-chart-note">「区间命中」= 实际落在该店预测的参考区间（置信度 ±conf%）内；实际口径已排除未满 12 个月的月度行与档位估值。「人口快照」= 按目标年度末（12 月）回放的人口数据版本（1km 网格 / 联通月度画像）。</div>
        </div>

        <!-- 剔除说明 -->
        <details v-if="excludedText || skippedList.length" class="sb-drop">
          <summary>未纳入 / 剔除明细</summary>
          <p v-if="excludedText">{{ excludedText }}</p>
          <ul v-if="skippedList.length" class="sb-skip-list">
            <li v-for="s in skippedList" :key="s.storeId">{{ s.name || ('#' + s.storeId) }}：{{ s.reason }}</li>
          </ul>
          <p v-if="data.adminLimited" class="sb-muted">管理员视角已隐藏逐店明细。</p>
        </details>

        <!-- 口径与局限 -->
        <details class="sb-drop">
          <summary>回测口径与局限</summary>
          <ul class="sb-notes">
            <li v-for="(n, i) in data.notes || []" :key="i">{{ n }}</li>
          </ul>
        </details>
      </template>
    </template>
  </section>
</template>

<script setup>
import { ref, computed, nextTick, onMounted, onBeforeUnmount, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import AppIcon from '@/components/AppIcon.vue'
import echarts from '@/utils/echarts'
import api from '../utils/api.js'

const router = useRouter()
const loading = ref(false)
const error = ref('')
const data = ref(null)
const groupDim = ref('city')
const scatterEl = ref(null)
const barEl = ref(null)
let scatterChart = null
let barChart = null
let ro = null

const DIM_OPTIONS = [
  { key: 'city', label: '城市' },
  { key: 'brand', label: '品牌' },
  { key: 'storeCategory', label: '类型' },
  { key: 'areaBand', label: '面积档' },
  { key: 'engine', label: '引擎' },
  { key: 'year', label: '年度' }
]

const threshold = computed(() => {
  const t = Number(data.value && data.value.threshold)
  return Number.isFinite(t) && t > 0 ? t : 20
})
const summary = computed(() => (data.value && data.value.summary) || {})
const items = computed(() => (data.value && Array.isArray(data.value.items) ? data.value.items : []))
const topOver = computed(() => (data.value && data.value.topOver) || [])
const topUnder = computed(() => (data.value && data.value.topUnder) || [])
const skippedList = computed(() => {
  const e = data.value && data.value.excluded
  return e && Array.isArray(e.skipped) ? e.skipped : []
})
const isNoSales = computed(() => !!data.value && data.value.reason === 'no_sales')
const groupDimLabel = computed(() => (DIM_OPTIONS.find(d => d.key === groupDim.value) || {}).label || '分组')
const groupRows = computed(() => {
  const g = data.value && data.value.groups
  return (g && g[groupDim.value]) || []
})

const excludedText = computed(() => {
  const e = data.value && data.value.excluded
  if (!e) return ''
  const parts = []
  if (e.noSales) parts.push(`未录完整年度销售 ${e.noSales} 家`)
  if (e.noArea) parts.push(`缺面积 ${e.noArea} 家`)
  if (e.noCoord) parts.push(`缺坐标 ${e.noCoord} 家`)
  if (e.overLimit) parts.push(`超单次上限未纳入 ${e.overLimit} 家`)
  if (e.bandYears) parts.push(`档位估值年度 ${e.bandYears} 个不计入`)
  if (e.partialYears) parts.push(`未满 12 个月月度年度 ${e.partialYears} 个不计入`)
  const skippedN = e.skippedCount != null ? e.skippedCount : skippedList.value.length
  if (skippedN) parts.push(`预测失败 ${skippedN} 家`)
  return parts.join('；')
})

// 空值 / NaN 一律显示 —（⛔ 不显示 NaN / null%）
function fmtPct(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—'
  return Number(v).toFixed(1) + '%'
}
function fmtSigned(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—'
  const n = Number(v)
  return (n > 0 ? '+' : '') + n.toFixed(1) + '%'
}
function fmtPts(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—'
  return Number(v).toFixed(1) + ' 百分点'
}
function fmtWan(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—'
  return Number(v).toFixed(1)
}

const kpis = computed(() => {
  const s = summary.value
  const dirText = s.meanDirection === 'over'
    ? '平均偏高（模型偏乐观）'
    : s.meanDirection === 'under'
      ? '平均偏低（模型偏保守）'
      : (s.meanDirection === 'balanced' ? '平均基本持平' : '—')
  return [
    { label: '平均绝对偏差率', value: fmtPct(s.mapePct), hint: '|偏差| 的平均（越低越准）', tone: '' },
    {
      label: '平均偏差',
      value: fmtSigned(s.meanBiasPct),
      hint: dirText,
      tone: s.meanDirection === 'over' ? 'is-over' : s.meanDirection === 'under' ? 'is-under' : ''
    },
    { label: `±${threshold.value}% 命中率`, value: fmtPct(s.hitPct), hint: `偏差率在 ±${threshold.value}% 内的门店占比`, tone: '' },
    { label: '区间命中率', value: fmtPct(s.intervalHitPct), hint: '实际落在预测参考区间内的占比', tone: '' },
    { label: '偏差标准差', value: fmtPts(s.stdBiasPct), hint: s.n >= 2 ? '偏差率离散度' : '样本 < 2 家不计算', tone: '' },
    { label: '中位绝对偏差率', value: fmtPct(s.medApePct), hint: '抗极端值参考', tone: '' }
  ]
})

function groupVerdict(row) {
  if (!row || !row.sampleEnough) return { text: '样本少，不下结论', tone: 'sb-muted-txt' }
  const b = Number(row.meanBiasPct)
  if (!Number.isFinite(b)) return { text: '—', tone: 'sb-muted-txt' }
  if (b > 10) return { text: '偏高估（模型偏乐观）', tone: 'is-over' }
  if (b < -10) return { text: '偏低估（模型偏保守）', tone: 'is-under' }
  return { text: '偏差较小', tone: 'is-ok' }
}

function directionClass(row) {
  const b = Number(row && row.biasPct)
  if (!Number.isFinite(b)) return ''
  if (b > 0) return 'is-over'
  if (b < 0) return 'is-under'
  return 'is-ok'
}

const scatterAria = computed(() => {
  const list = items.value
  if (!list.length) return '预测与实际散点图：暂无数据'
  const hits = list.filter(i => i.hit).length
  const detail = list.map(i => `${i.name} 实际 ${fmtWan(i.actualWan)} 万元、预测 ${fmtWan(i.predictedWan)} 万元`).join('，')
  return `预测与实际散点图：共 ${list.length} 家门店，${hits} 家落在 ±${threshold.value}% 内；${detail}`
})
const barAria = computed(() => {
  const list = items.value
  if (!list.length) return '各店预测与实际双柱图：暂无数据'
  return `各店预测与实际双柱图：${list.map(i => `${i.name} 实际 ${fmtWan(i.actualWan)} 万元、预测 ${fmtWan(i.predictedWan)} 万元`).join('，')}`
})

function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}
function dotColor(it) {
  if (it.hit) return '#16a34a'
  return Number(it.biasPct) > 0 ? '#ea580c' : '#2563eb'
}
function chartMaxWan() {
  let m = 0
  for (const it of items.value) {
    const a = Number(it.actualWan)
    const p = Number(it.predictedWan)
    if (Number.isFinite(a)) m = Math.max(m, a)
    if (Number.isFinite(p)) m = Math.max(m, p)
  }
  const ceil = Math.ceil((m || 1) * 1.12)
  return Math.max(1, ceil)
}

function buildScatterOption() {
  const maxWan = chartMaxWan()
  return {
    aria: { enabled: true, label: { description: scatterAria.value } },
    animation: false,
    grid: { left: 48, right: 18, top: 20, bottom: 42 },
    tooltip: {
      trigger: 'item',
      formatter: (p) => {
        const it = p && p.data && p.data.meta
        if (!it) return ''
        return `${escHtml(it.name)}<br/>实际：${fmtWan(it.actualWan)} 万元<br/>预测：${fmtWan(it.predictedWan)} 万元<br/>偏差率：${fmtSigned(it.biasPct)}（${it.hit ? '命中' : '未命中'}）`
      }
    },
    xAxis: { type: 'value', name: '实际(万元)', nameGap: 24, min: 0, max: maxWan, axisLabel: { fontSize: 11 }, splitLine: { lineStyle: { color: '#eef2f7' } } },
    yAxis: { type: 'value', name: '预测(万元)', nameGap: 24, min: 0, max: maxWan, axisLabel: { fontSize: 11 }, splitLine: { lineStyle: { color: '#eef2f7' } } },
    series: [
      {
        type: 'line',
        data: [[0, 0], [maxWan, maxWan]],
        showSymbol: false,
        silent: true,
        tooltip: { show: false },
        lineStyle: { type: 'dashed', color: '#9ca3af', width: 1 },
        z: 1
      },
      {
        type: 'scatter',
        symbolSize: 14,
        z: 3,
        data: items.value.map(it => ({
          name: it.name,
          value: [Number(it.actualWan) || 0, Number(it.predictedWan) || 0],
          itemStyle: { color: dotColor(it), borderColor: '#fff', borderWidth: 1 },
          meta: it
        }))
      }
    ]
  }
}

function buildBarOption() {
  const list = items.value
  return {
    aria: { enabled: true, label: { description: barAria.value } },
    animation: false,
    grid: { left: 48, right: 16, top: 34, bottom: list.length > 6 ? 62 : 38 },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { top: 0, itemWidth: 10, itemHeight: 8, textStyle: { fontSize: 11 } },
    xAxis: {
      type: 'category',
      data: list.map(it => it.name),
      axisLabel: { interval: 0, rotate: list.length > 6 ? 35 : 0, fontSize: 10, width: 66, overflow: 'truncate' }
    },
    yAxis: { type: 'value', name: '万元', axisLabel: { fontSize: 11 }, splitLine: { lineStyle: { color: '#eef2f7' } } },
    series: [
      { name: '实际', type: 'bar', barMaxWidth: 16, itemStyle: { color: '#409eff' }, data: list.map(it => Number(it.actualWan) || 0) },
      { name: '预测', type: 'bar', barMaxWidth: 16, itemStyle: { color: '#f59e0b' }, data: list.map(it => Number(it.predictedWan) || 0) }
    ]
  }
}

function disposeCharts() {
  if (scatterChart) { scatterChart.dispose(); scatterChart = null }
  if (barChart) { barChart.dispose(); barChart = null }
  if (ro) { ro.disconnect(); ro = null }
}

function drawCharts() {
  const list = items.value
  if (!list.length) { disposeCharts(); return }
  if (scatterEl.value) {
    if (!scatterChart) scatterChart = echarts.init(scatterEl.value)
    scatterChart.setOption(buildScatterOption(), true)
  }
  if (barEl.value) {
    if (!barChart) barChart = echarts.init(barEl.value)
    barChart.setOption(buildBarOption(), true)
  }
  if (!ro && typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      scatterChart?.resize()
      barChart?.resize()
    })
    if (scatterEl.value) ro.observe(scatterEl.value)
    if (barEl.value) ro.observe(barEl.value)
  }
}

watch(items, async (list) => {
  await nextTick()
  // 防陈旧结果：await 期间若又刷新出新结果，不拿旧数据覆盖新图
  if (items.value !== list) return
  drawCharts()
})

async function load(refresh) {
  loading.value = true
  error.value = ''
  try {
    const d = await api.get('/sales-forecast/backtest', refresh ? { params: { refresh: 1 } } : undefined)
    if (d && d.success) {
      data.value = d
    } else {
      error.value = (d && d.message) || '返回数据异常'
      if (data.value) ElMessage.error('刷新回测失败：' + error.value)
    }
  } catch (e) {
    error.value = e.response?.data?.message || e.message || '请求失败'
    if (data.value) ElMessage.error('刷新回测失败：' + error.value)
  } finally {
    loading.value = false
  }
}

function goSale() { router.push({ path: '/data', query: { sale: '1' } }) }
function goData() { router.push('/data') }

onMounted(() => { load(false) })
onBeforeUnmount(() => { disposeCharts() })
</script>

<style scoped>
.sb-panel { margin-top: 2px; }
.sb-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px 16px; flex-wrap: wrap; margin-bottom: 12px; }
.sb-head-text { min-width: 0; flex: 1 1 320px; }
.sb-head-title { font-size: 14.5px; font-weight: 600; color: #303133; }
.sb-head-sub { margin-top: 4px; font-size: 12px; line-height: 1.65; color: #6b7280; }
.sb-head-sub b { color: #b45309; }
.sb-skeleton { padding: 30px 16px; text-align: center; color: #6b7280; font-size: 13px; background: #fafbfc; border: 1px dashed #dcdfe6; border-radius: 10px; }
.sb-alert { margin-bottom: 10px; }
.sb-alert :deep(.el-alert__content) { font-size: 12.5px; }
.sb-empty { padding: 30px 16px; text-align: center; border: 1px dashed #dcdfe6; border-radius: 10px; background: #fafbfc; }
.sb-empty-title { font-size: 15px; font-weight: 600; color: #303133; margin-bottom: 8px; }
.sb-empty-desc { font-size: 13px; line-height: 1.7; color: #6b7280; max-width: 620px; margin: 0 auto 12px; }
.sb-empty-actions { display: flex; justify-content: center; gap: 8px; flex-wrap: wrap; }
.sb-empty-meta { margin-top: 12px; font-size: 11.5px; line-height: 1.6; color: var(--text-secondary); }
.sb-scope { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; font-size: 12px; color: var(--text-regular); margin-bottom: 10px; }
.sb-scope b { color: #303133; }
.sb-cached { color: var(--text-secondary); }
.sb-pop-replay { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; font-size: 12px; color: var(--text-regular); background: #f8fafc; border: 1px solid #eef2f7; border-radius: 8px; padding: 6px 10px; margin-bottom: 10px; }
.sb-pop-title { font-weight: 600; color: var(--brand-primary); }
.sb-kpis { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 10px; margin-bottom: 12px; }
.sb-kpi { background: #f8fafc; border: 1px solid #eef2f7; border-radius: 9px; padding: 10px 12px; min-width: 0; }
.sb-kpi-label { font-size: 11.5px; color: #6b7280; line-height: 1.4; }
.sb-kpi-value { font-size: 20px; font-weight: 600; color: #1f2937; line-height: 1.35; margin-top: 2px; word-break: break-all; }
.sb-kpi-value.is-over { color: #c2410c; }
.sb-kpi-value.is-under { color: #1d4ed8; }
.sb-kpi-hint { font-size: 11px; color: var(--text-secondary); line-height: 1.45; margin-top: 2px; }
.sb-chart-card, .sb-card { border: 1px solid #e4e7ed; border-radius: 10px; background: #fff; padding: 12px 14px; margin-bottom: 12px; }
.sb-card-title { font-size: 13px; font-weight: 600; color: #303133; margin-bottom: 8px; }
.sb-chart { width: 100%; }
.sb-chart-scatter { height: 280px; }
.sb-chart-bar { height: 280px; }
.sb-legend { display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: 11.5px; color: #6b7280; margin-top: 6px; }
.sb-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 4px; vertical-align: -1px; }
.sb-dot-hit { background: #16a34a; }
.sb-dot-over { background: #ea580c; }
.sb-dot-under { background: #2563eb; }
.sb-chart-note { font-size: 11.5px; line-height: 1.6; color: #6b7280; margin-top: 6px; }
.sb-dim-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
.sb-dim-tab { border: 1px solid #dcdfe6; background: #fff; color: var(--text-regular); font: inherit; font-size: 12px; line-height: 1.4; padding: 4px 10px; border-radius: 14px; cursor: pointer; }
.sb-dim-tab:hover { border-color: var(--brand-primary); color: var(--brand-primary); }
.sb-dim-tab:focus-visible { outline: 2px solid var(--brand-primary); outline-offset: 1px; }
.sb-dim-tab.is-active { background: var(--brand-primary); border-color: var(--brand-primary); color: #fff; }
.sb-tops { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-bottom: 12px; }
.sb-top-card { margin-bottom: 0; }
.sb-top-list { list-style: none; margin: 0; padding: 0; }
.sb-top-list li { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 5px 0; font-size: 12.5px; color: #303133; border-bottom: 1px dashed #eef2f7; }
.sb-top-list li:last-child { border-bottom: 0; }
.sb-top-list li span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sb-top-list li b { font-weight: 600; flex: 0 0 auto; }
.is-over { color: #c2410c; }
.is-under { color: #1d4ed8; }
.is-ok { color: #15803d; }
.sb-muted { color: var(--text-secondary); font-size: 12px; }
.sb-muted-txt { color: var(--text-secondary); }
.sb-drop { border: 1px solid #e4e7ed; border-radius: 8px; background: #fafbfc; padding: 8px 12px; margin-bottom: 10px; font-size: 12px; line-height: 1.65; color: #4b5563; }
.sb-drop summary { cursor: pointer; font-weight: 600; color: #303133; }
.sb-drop summary:focus-visible { outline: 2px solid var(--brand-primary); outline-offset: 2px; }
.sb-drop p { margin: 6px 0 0; }
.sb-notes { margin: 6px 0 0; padding-left: 18px; }
.sb-notes li { margin-bottom: 3px; }
.sb-skip-list { margin: 6px 0 0; padding-left: 18px; }

@media (max-width: 900px) {
  .sb-kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 640px) {
  .sb-tops { grid-template-columns: 1fr; }
  .sb-chart-scatter, .sb-chart-bar { height: 240px; }
}
@media (max-width: 520px) {
  .sb-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .sb-kpi-value { font-size: 18px; }
  .sb-chart-card, .sb-card { padding: 10px 10px; }
}
</style>
