<template>
  <div class="snapshot-monitor-panel">
    <!-- 品牌与期次选择 -->
    <el-card shadow="never" class="block-card">
      <template #header>
        <div class="card-head">
          开关店监测
          <span class="sub-hint">选择品牌与两期快照，系统自动比对「营业中」门店的新增/关闭/状态变化</span>
        </div>
      </template>
      <div class="sel-bar">
        <el-select
          v-model="brand"
          filterable
          placeholder="选择品牌"
          style="width: 220px"
          @change="handleBrandChange"
        >
          <el-option v-for="b in brandOptions" :key="b.brand" :label="b.brand" :value="b.brand">
            <span>{{ b.brand }}</span>
            <span style="float: right; color: var(--text-secondary); font-size: 12px">
              {{ b.snapshotCount }} 期 · 最新 {{ b.latestPeriod }}
            </span>
          </el-option>
        </el-select>

        <template v-if="brand">
          <span class="arrow">对比</span>
          <el-select v-model="basePeriod" placeholder="基准期(旧)" style="width: 180px" @change="fetchDiff">
            <el-option v-for="s in periodOptions" :key="'b' + s.period" :label="s.period" :value="s.period">
              <span>{{ s.period }}</span>
              <span style="float: right; color: var(--text-secondary); font-size: 12px">{{ s.data_version || '未标版本' }}</span>
            </el-option>
          </el-select>
          <span class="arrow">→</span>
          <el-select v-model="targetPeriod" placeholder="目标期(新)" style="width: 180px" @change="fetchDiff">
            <el-option v-for="s in periodOptions" :key="'t' + s.period" :label="s.period" :value="s.period">
              <span>{{ s.period }}</span>
              <span style="float: right; color: var(--text-secondary); font-size: 12px">{{ s.data_version || '未标版本' }}</span>
            </el-option>
          </el-select>
          <el-button type="primary" :loading="loading" @click="fetchDiff">
            <el-icon><Search /></el-icon> 开始比对
          </el-button>
          <el-button v-if="!loading && diffData" type="success" plain @click="exportDiff">
            <el-icon><Download /></el-icon> 导出变更明细 CSV
          </el-button>
          <el-button v-if="!loading && diffData" @click="exportSnapshot">
            <el-icon><Download /></el-icon> 导出本期快照
          </el-button>
        </template>

        <el-button v-if="!brand" type="primary" plain style="margin-left: 12px" @click="$emit('goto-upload')">
          <el-icon><Upload /></el-icon> 去上传期次
        </el-button>
      </div>
    </el-card>

    <!-- 期次状态条（双标签：period + data_version） -->
    <el-card v-if="brand && periodOptions.length" shadow="never" class="block-card">
      <template #header>
        <div class="card-head">
          {{ brand }} · 期次档案（{{ periodOptions.length }} 期）
          <el-button size="small" style="margin-left: 8px" @click="loadSeries">
            <el-icon><Refresh /></el-icon> 刷新
          </el-button>
        </div>
      </template>
      <div class="timeline">
        <div
          v-for="s in periodOptions"
          :key="s.id"
          class="tl-item"
          :class="{ active: s.period === targetPeriod }"
          @click="pickPair(s.period)"
        >
          <div class="tl-period">{{ s.period }}
            <!-- 集团下发的期次是只读镜像：不给删除入口（后端也会 403，前端不制造假入口） -->
            <el-tooltip
              v-if="s.sync_readonly"
              :content="`由「${s.origin_owner || '集团'}」统一下发，子公司只读；删除/覆盖请找集团管理员`"
              placement="top"
            >
              <el-tag class="tl-lock" size="small" type="warning" effect="plain">集团下发</el-tag>
            </el-tooltip>
            <el-tooltip v-else content="删除该期快照" placement="top">
              <el-button
                class="tl-del"
                size="small"
                type="danger"
                circle
                :icon="Delete"
                :loading="deletingId === s.id"
                @click.stop="askDelete(s)"
              />
            </el-tooltip>
          </div>
          <el-tag size="small" :type="s.period === targetPeriod ? 'primary' : 'info'" effect="plain">{{ s.data_version || '未标版本' }}</el-tag>
          <div class="tl-count">
            {{ s.open_count }} 营 / {{ s.total_count }} 总
            <!-- 镜像的计数是**本辖区**口径；全国原值另存，不显示会让人以为「全国就这么多」 -->
            <span v-if="s.origin_total_count" class="tl-scope">（本辖区 · 全国 {{ s.origin_open_count ?? '?' }} 营 / {{ s.origin_total_count }} 总）</span>
          </div>
          <div class="tl-time">{{ shortTime(s.created_at) }}</div>
        </div>
      </div>
    </el-card>

    <!-- 空态 -->
    <el-card v-else-if="brand" shadow="never" class="block-card">
      <el-empty description="该品牌暂无期次快照档案，请先到「期次上传」导入首期" :image-size="70">
        <el-button type="primary" @click="$emit('goto-upload')">去上传</el-button>
      </el-empty>
    </el-card>

    <!-- 比对结果 -->
    <template v-if="diffData && !diffData.diffUnavailable">
      <!-- 自洽校验：通过时只留标题（算式是给排障用的，不该占用户视线）；
           未通过时必须露出 msg —— 那里面才有挂不上的那条算式和差额 -->
      <el-alert
        v-if="diffData.selfCheck"
        :type="diffData.selfCheck.pass ? 'success' : 'error'"
        :closable="false"
        show-icon
        :title="diffData.selfCheck.pass ? '自洽校验通过' : '自洽校验未通过！'"
        :description="diffData.selfCheck.pass ? '' : diffData.selfCheck.msg"
        style="margin-bottom: 12px"
      />
      <!-- 城市缺失警告 -->
      <el-alert
        v-for="(w, i) in diffData.cityWarns || []"
        :key="i"
        type="warning"
        :closable="false"
        show-icon
        :title="`【${w.city}】${w.reason}（上期 ${w.baseOpen} → 本期 ${w.targetOpen}）`"
        style="margin-bottom: 12px"
      />

      <!-- 统计卡 -->
      <div class="stat-cards">
        <div class="stat-card opened">
          <div class="stat-title">新增开店</div>
          <div class="stat-num">{{ diffData.openedCount }}</div>
          <div class="stat-sub">上期无 → 本期营业</div>
        </div>
        <div class="stat-card closed">
          <div class="stat-title">关闭门店</div>
          <div class="stat-num">{{ diffData.closedCount }}</div>
          <div class="stat-sub">上期营业 → 本期消失/关闭</div>
        </div>
        <div class="stat-card net" :class="{ neg: diffData.netChange < 0 }">
          <div class="stat-title">净变化</div>
          <div class="stat-num">{{ diffData.netChange > 0 ? '+' : '' }}{{ diffData.netChange }}</div>
          <div class="stat-sub">开 - 关</div>
        </div>
        <div class="stat-card kept">
          <div class="stat-title">留存门店</div>
          <div class="stat-num">{{ diffData.keptCount }}</div>
          <div class="stat-sub">两期均在营</div>
        </div>
        <div class="stat-card base">
          <div class="stat-title">在营总数</div>
          <div class="stat-num small">{{ diffData.base?.openCount }} → {{ diffData.target?.openCount }}</div>
          <div class="stat-sub">基准期 → 目标期</div>
        </div>
      </div>

      <!-- 各品牌开关店（图表）
           两个视图共用一张卡：
             · 本期对比＝横向条形：向右新开、向左关闭，品牌名排两行（第二行净变化），
               9 个品牌也能一眼看出「谁在扩张、谁在收缩」；点击条形切到该品牌。
             · 各期趋势＝每品牌一条折线（累计净变化，各品牌首期＝0 起点）。 -->
      <el-card shadow="never" class="block-card">
        <template #header>
          <div class="card-head">
            各品牌开关店
            <span class="sub-hint">{{ chartMode === 'pair' ? summaryPeriodLabel : trendPeriodLabel }}</span>
            <el-radio-group v-model="chartMode" size="small" style="margin-left: 12px">
              <el-radio-button value="pair">本期对比</el-radio-button>
              <el-radio-button value="trend">各期趋势</el-radio-button>
            </el-radio-group>
            <el-button
              size="small"
              style="margin-left: auto"
              :loading="chartMode === 'pair' ? summaryLoading : trendLoading"
              @click="refreshChart"
            >
              <el-icon><Refresh /></el-icon> 刷新
            </el-button>
          </div>
        </template>

        <!-- 本期对比（单期对：横向条形） -->
        <template v-if="chartMode === 'pair'">
          <div v-if="summaryItems.length" ref="summaryChartEl" class="brand-diff-chart" :style="{ height: chartHeight + 'px' }" />
          <div v-else class="chart-empty">
            {{ summaryLoading ? '统计中…' : '当前期次下没有可对比的品牌' }}
          </div>
          <div v-if="summarySkipped.length" class="chart-skip">
            未参与：{{ summarySkipped.map(s => `${s.brand}（${s.reason === 'no_base' ? '缺基准期' : '缺目标期'}）`).join('、') }}
          </div>
        </template>

        <!-- 各期趋势（多期折线） -->
        <template v-else>
          <div class="trend-toolbar">
            <el-radio-group v-model="trendMetric" size="small">
              <el-radio-button value="cumulative">累计净变化</el-radio-button>
              <el-radio-button value="net">当期净变化</el-radio-button>
            </el-radio-group>
            <span v-if="trendMetric === 'net' && trendPeriods.length < 3" class="trend-tip">
              当前仅 {{ trendPeriods.length }} 期：首期无基准期，各品牌只有 1 个点；2027-03 上传后即成折线
            </span>
          </div>
          <div v-if="trendSeries.length" ref="trendChartEl" class="brand-diff-chart" :style="{ height: trendHeight + 'px' }" />
          <div v-else class="chart-empty">
            {{ trendLoading ? '统计中…' : '暂无可连成趋势的品牌（每个品牌需至少两期）' }}
          </div>
          <div class="chart-skip">
            <template v-if="trendSkipped.length">未参与：{{ trendSkipped.map(s => `${s.brand}（${s.reason === 'only_one_snapshot' ? '仅一期' : '无数据'}）`).join('、') }}</template>
            <template v-if="trendSeries.length">
              纵轴＝{{ trendMetric === 'cumulative' ? '累计净变化（各品牌首期为 0 起点）' : '当期净变化（相对上一期，首期无值）' }}，悬停查看当期开店/关店数、点击折线切到该品牌。
              <template v-if="trendPeriods.length < 3">当前仅 {{ trendPeriods.length }} 期，2027-03 上传后即成多段折线。</template>
            </template>
          </div>
        </template>
      </el-card>

      <!-- 变更明细表 -->
      <el-card shadow="never" class="block-card">
        <template #header>
          <div class="card-head">
            变更明细
            <el-radio-group v-model="changeFilter" size="small" style="margin-left: 12px">
              <el-radio-button :value="'all'">全部</el-radio-button>
              <el-radio-button :value="'opened'">新增 {{ diffData.openedCount }}</el-radio-button>
              <el-radio-button :value="'closed'">关闭 {{ diffData.closedCount }}</el-radio-button>
              <el-radio-button :value="'statusChanged'">状态变化 {{ diffData.statusChanged?.length || 0 }}</el-radio-button>
            </el-radio-group>
          </div>
        </template>
        <el-table :data="pagedChanges" v-loading="loading" border stripe size="small" style="width: 100%" max-height="520">
          <el-table-column label="#" type="index" width="50" />
          <el-table-column label="类型" width="100">
            <template #default="{ row }">
              <el-tag :type="row.type === 'opened' ? 'success' : row.type === 'closed' ? 'danger' : 'warning'" size="small">
                {{ row.type === 'opened' ? '新增' : row.type === 'closed' ? '关闭' : '状态变化' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="store_key" label="门店ID" width="120" show-overflow-tooltip />
          <el-table-column prop="name" label="门店名称" min-width="170" show-overflow-tooltip />
          <el-table-column prop="city" label="城市" width="90" />
          <el-table-column prop="district" label="区县" width="90" />
          <el-table-column label="状态变化" min-width="140">
            <template #default="{ row }">
              <span v-if="row.type === 'opened'" style="color: #67c23a">— → 营业中</span>
              <span v-else-if="row.type === 'closed'" style="color: #f56c6c">营业中 → {{ row._closed ? '已消失' : statusText(row.to) }}</span>
              <span v-else style="color: #e6a23c">{{ statusText(row.from) }} → {{ statusText(row.to) }}</span>
            </template>
          </el-table-column>
        </el-table>
        <div v-if="pagedChanges.length === 0" style="text-align: center; color: var(--text-secondary); padding: 20px">该类型暂无变更记录</div>
      </el-card>
    </template>

    <el-card v-else-if="diffData && diffData.diffUnavailable" shadow="never" class="block-card">
      <el-alert type="info" :closable="false" show-icon :title="diffData.message || '暂无可对比'">
        <template #default>
          当前品牌仅有一期或无更早基准期。上传相邻期次后即可看到开店/闭店监测结果。
          <el-button type="primary" link @click="$emit('goto-upload')">去上传期次</el-button>
        </template>
      </el-alert>
    </el-card>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Search, Download, Upload, Refresh, Delete } from '@element-plus/icons-vue'
import { useCompetitorStore } from '@/stores/competitor'
import echarts from '@/utils/echarts'

const emit = defineEmits(['goto-upload', 'snapshot-deleted'])
const competitorStore = useCompetitorStore()

const props = defineProps({
  initialBrand: { type: String, default: '' },
  initialTarget: { type: String, default: '' }
})

/* ---------------- 状态 ---------------- */
const series = ref([])          // 当前品牌快照序列（升序）
const brands = ref([])          // 品牌聚合
const brand = ref('')
const basePeriod = ref('')
const targetPeriod = ref('')
const diffData = ref(null)
const loading = ref(false)
const changeFilter = ref('all')

/* 各品牌开关店图表（跨品牌，与"当前选中品牌"无关，只跟着期次走） */
const summaryData = ref(null)
const summaryLoading = ref(false)
const summaryChartEl = ref(null)
let summaryChart = null

/* 图表视图：pair＝本期对比（横条）/ trend＝各期趋势（折线） */
const chartMode = ref('pair')
/* 趋势纵轴口径：cumulative＝累计净变化（首期=0 起点）/ net＝当期净变化（首期无值） */
const trendMetric = ref('cumulative')
const trendData = ref(null)
const trendLoading = ref(false)
const trendChartEl = ref(null)
let trendChart = null

const brandOptions = computed(() => brands.value)
const periodOptions = computed(() => series.value)

/* ---- 各品牌开关店图表 ---- */
const summaryItems = computed(() => summaryData.value?.items || [])
const summarySkipped = computed(() => summaryData.value?.skipped || [])
// 每个品牌占一行（46px），不留白太多也不挤成一条线
const chartHeight = computed(() => Math.max(200, summaryItems.value.length * 46 + 60))
// 各品牌基准期可能不齐（缺期的会各自往前找），只有完全一致时才敢写成一个时段
const summaryPeriodLabel = computed(() => {
  const s = summaryData.value
  const items = summaryItems.value
  if (!s || !items.length) return ''
  const pairs = [...new Set(items.map(it => `${it.basePeriod} → ${it.targetPeriod}`))]
  return pairs.length === 1 ? pairs[0] : `目标期 ${s.target}（各品牌基准期不同，悬停查看）`
})

/* ---- 各期趋势（跨品牌折线） ---- */
const trendSeries = computed(() => trendData.value?.series || [])
const trendSkipped = computed(() => trendData.value?.skipped || [])
const trendPeriods = computed(() => trendData.value?.periods || [])
const trendHeight = computed(() => 340)
const trendPeriodLabel = computed(() => {
  const ps = trendPeriods.value
  return ps.length ? `${ps[0]} → ${ps[ps.length - 1]}（共 ${ps.length} 期）` : ''
})

/* ---------------- 数据加载 ---------------- */
// keepBrand：传入则跳转该品牌；缺省沿用当前选中（用于 Tab 切回时刷新，不打断用户选择）
const loadBrands = async (keepBrand = '') => {
  const res = await competitorStore.listSnapshotBrands()
  if (!res.success) { ElMessage.error(res.message); return }
  brands.value = res.data.brands || []
  const target = keepBrand || brand.value || props.initialBrand || brands.value[0]?.brand || ''
  if (target) {
    brand.value = target
    await loadSeries(target)
  }
}
// 刷新：保持当前品牌，仅重拉序列与对比
const refresh = async () => {
  if (!brand.value) return loadBrands()
  await loadSeries(brand.value)
}

const loadSeries = async (b) => {
  const targetBrand = b || brand.value
  if (!targetBrand) return
  const res = await competitorStore.listBrandSnapshots(targetBrand)
  if (!res.success) { ElMessage.error(res.message); return }
  series.value = (res.data.brands?.[0]?.snapshots || []).slice().sort((a, b) => a.period_seq - b.period_seq)
  if (!series.value.length) { diffData.value = null; return }
  // 默认：最新一期为目标，前一期为基准（initialTarget 失效时回退最新）
  if (series.value.length >= 2) {
    let want = props.initialTarget || series.value[series.value.length - 1].period
    let ti = series.value.findIndex(s => s.period === want)
    if (ti < 0) { want = series.value[series.value.length - 1].period; ti = series.value.length - 1 }
    targetPeriod.value = want
    const bi = ti > 0 ? ti - 1 : series.value.length - 2
    basePeriod.value = series.value[Math.max(bi, 0)].period
    if (targetPeriod.value === basePeriod.value) {
      basePeriod.value = series.value[series.value.length - 2]?.period || ''
    }
    fetchDiff()
  } else {
    targetPeriod.value = series.value[0].period
    basePeriod.value = ''
    diffData.value = { diffUnavailable: true, message: '该品牌仅此一期，暂无对比' }
  }
}

const handleBrandChange = (b) => { diffData.value = null; loadSeries(b) }

/* 点击期次：若点目标期则设为目标，否则目标保持最新、点击期为基准 */
const pickPair = (p) => {
  if (targetPeriod.value === p) return
  if (series.value.length < 2) return
  // 点击的期作为基准，目标自动切到它之后的相邻期（或保持最新）
  const idx = series.value.findIndex(s => s.period === p)
  const next = series.value[idx + 1]
  basePeriod.value = p
  if (next && targetPeriod.value !== p) targetPeriod.value = next.period
  if (targetPeriod.value === basePeriod.value) {
    targetPeriod.value = series.value[series.value.length - 1].period
  }
  fetchDiff()
}

/* ---------------- 比对 ---------------- */
const fetchDiff = async () => {
  if (!brand.value || !targetPeriod.value || !basePeriod.value) return
  if (targetPeriod.value === basePeriod.value) {
    ElMessage.warning('基准期与目标期不能相同，请选择不同期次')
    return
  }
  loading.value = true
  try {
    const res = await competitorStore.diffSnapshots({
      brand: brand.value,
      target: targetPeriod.value,
      base: basePeriod.value
    })
    if (!res.success) { ElMessage.error(res.message || '比对失败'); return }
    diffData.value = res.data
    // 期次对变了 ⇒ 各品牌汇总也要跟着换（图示与上方统计卡必须是同一对期次）
    await loadDiffSummary()
  } finally {
    loading.value = false
  }
}

/* ---------------- 各品牌开关店图表 ---------------- */
/**
 * 只算计数、不拉明细（🔴 别改成对每个品牌调 /diff：9 个品牌 ≈ 2MB JSON，
 * 而这里只需要 4 个数字；后端 /diff-summary 调的是同一个 diffSnapshots，
 * 口径不会漂）。
 *
 * base 传当前选中品牌的基准期：图表要能跟上面的"统计卡 / 变更明细"对得上；
 * 某品牌没有这一期就进 skipped 并在图下方列出来，⛔ 不画成 0。
 */
const loadDiffSummary = async (force = false) => {
  if (!targetPeriod.value) return
  const wantBase = basePeriod.value || null
  // 切品牌时期次多半没变 ⇒ 不重复取数，只重画（点「刷新」才会强制重取）
  if (!force && summaryData.value
      && summaryData.value.target === targetPeriod.value
      && (summaryData.value.base || null) === wantBase) {
    await nextTick()
    renderSummaryChart()
    return
  }
  summaryLoading.value = true
  try {
    const res = await competitorStore.diffSummary({ target: targetPeriod.value, base: wantBase || undefined })
    if (!res.success) { ElMessage.error(res.message || '汇总失败'); return }
    summaryData.value = res.data
    await nextTick()
    renderSummaryChart()
  } finally {
    summaryLoading.value = false
  }
}

/* ---------------- 图表容器尺寸（el-tabs 隐藏面板） ---------------- */
/**
 * 🔴 el-tabs 的非活动面板是 display:none ⇒ 容器 clientWidth = 0。
 * 这时 echarts.init 会画出一张 0×0 的画布，之后切到该 Tab 也不会自己 resize
 * （点「刷新」只是 setOption，尺寸仍是 0×0）⇒ 图永远空白。
 * 所以：① 容器没有真实尺寸时**不 init**；② 用 ResizeObserver 盯住容器，
 * 一旦从「隐藏」变成「有尺寸」就补画。
 */
let hostObserver = null
const hostRenderers = new WeakMap()

const canRender = (el) => !!(el && el.clientWidth > 0 && el.clientHeight > 0)

const observeHost = (el, rerender) => {
  if (!el) return
  hostRenderers.set(el, rerender)
  if (typeof ResizeObserver === 'undefined') return
  if (!hostObserver) {
    hostObserver = new ResizeObserver((entries) => {
      for (const en of entries) {
        // 尺寸为 0＝还是隐藏状态，不动；有尺寸＝刚显示出来（或窗口/侧栏变了）
        if (!en.target.clientWidth || !en.target.clientHeight) continue
        hostRenderers.get(en.target)?.()
      }
    })
  }
  hostObserver.observe(el)
}
const unobserveHost = (el) => { if (el && hostObserver) hostObserver.unobserve(el) }

const renderSummaryChart = () => {
  const items = summaryItems.value
  const el = summaryChartEl.value
  if (!el || !items.length) {
    if (summaryChart) { unobserveHost(summaryChart.getDom()); summaryChart.clear(); summaryChart.dispose(); summaryChart = null }
    return
  }
  // 先挂上尺寸监听，再判能不能画 —— 面板还隐藏着就交给 ResizeObserver 叫醒
  observeHost(el, renderSummaryChart)
  if (!canRender(el)) return
  // 卡片被 v-if 摘掉再挂回来时 el 是新的 DOM ⇒ 必须重新 init，否则 echarts 画在已卸载的节点上
  if (!summaryChart || summaryChart.getDom() !== el) {
    if (summaryChart) { unobserveHost(summaryChart.getDom()); summaryChart.dispose() }
    summaryChart = echarts.init(el)
    // 点条形直接切到该品牌（比回到顶部下拉再选一遍顺手）
    summaryChart.on('click', (p) => {
      const b = items[p.dataIndex]?.brand
      if (b && b !== brand.value) handleBrandChange(b)
    })
  }
  // init 之后容器尺寸变过（切 Tab、侧栏收起、品牌数变化改了高度）⇒ 按当前尺寸重排
  if (summaryChart.getWidth() !== el.clientWidth || summaryChart.getHeight() !== el.clientHeight) {
    summaryChart.resize()
  }

  // 左右对称的横轴：0 轴居中，向右是开、向左是关，正负对比才直观
  const maxAbs = Math.max(1, ...items.map(it => Math.max(it.openedCount, it.closedCount)))
  const bound = Math.ceil(maxAbs * 1.15)

  summaryChart.setOption({
    // 读屏等价物：canvas 没有文本，必须由 aria.label 把每组数字念出来（守卫 G1 会查）
    aria: {
      enabled: true,
      label: {
        description: `各品牌开关店（${summaryPeriodLabel.value}）：`
          + items.map(it => `${it.brand} 新开 ${it.openedCount} 家、关闭 ${it.closedCount} 家、净 ${it.netChange > 0 ? '+' : ''}${it.netChange}`).join('；')
      }
    },
    grid: { left: 4, right: 46, top: 32, bottom: 4, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (ps) => {
        const it = items[ps[0]?.dataIndex]
        if (!it) return ''
        const net = `${it.netChange > 0 ? '+' : ''}${it.netChange}`
        return `<b>${it.brand}</b>　${it.basePeriod} → ${it.targetPeriod}<br/>`
          + `新增开店 <b style="color:#67c23a">${it.openedCount}</b><br/>`
          + `关闭门店 <b style="color:#f56c6c">${it.closedCount}</b><br/>`
          + `净变化 <b>${net}</b>　留存 ${it.keptCount}<br/>`
          + `在营 ${it.baseOpen} → ${it.targetOpen}`
          + (it.selfCheckPass ? '' : '<br/><span style="color:#f56c6c">⚠ 自洽校验未通过</span>')
      }
    },
    legend: {
      data: ['新增开店', '关闭门店'], top: 0, right: 0,
      icon: 'roundRect', itemWidth: 10, itemHeight: 8, textStyle: { fontSize: 12 }
    },
    xAxis: {
      type: 'value',
      min: -bound, max: bound,
      axisLabel: { formatter: (v) => Math.abs(v) || '', color: '#909399', fontSize: 11 },
      splitLine: { lineStyle: { type: 'dashed', color: '#ebeef5' } }
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: items.map(it => it.brand),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: '#dcdfe6' } },
      axisLabel: {
        margin: 8,
        formatter: (name, idx) => {
          const n = items[idx]?.netChange ?? 0
          const style = n > 0 ? 'up' : (n < 0 ? 'down' : 'flat')
          return `{b|${name}}\n{${style}|净 ${n > 0 ? '+' : ''}${n}}`
        },
        rich: {
          b: { fontSize: 12, color: '#303133', lineHeight: 16, fontWeight: 600 },
          up: { fontSize: 11, color: '#67c23a', lineHeight: 14 },
          down: { fontSize: 11, color: '#f56c6c', lineHeight: 14 },
          flat: { fontSize: 11, color: '#909399', lineHeight: 14 }
        }
      }
    },
    series: [
      {
        name: '新增开店', type: 'bar', stack: 'diff',
        data: items.map(it => it.openedCount),
        itemStyle: { color: '#67c23a' },
        barMaxWidth: 13,
        label: {
          show: true, position: 'right', color: '#529b2e', fontSize: 11,
          formatter: (p) => (p.value > 0 ? p.value : '')
        }
      },
      {
        name: '关闭门店', type: 'bar', stack: 'diff',
        data: items.map(it => -it.closedCount),
        itemStyle: { color: '#f56c6c' },
        barMaxWidth: 13,
        label: {
          show: true, position: 'left', color: '#d84343', fontSize: 11,
          formatter: (p) => (p.value < 0 ? -p.value : '')
        }
      }
    ]
  }, true)
}

const onSummaryResize = () => { summaryChart?.resize(); trendChart?.resize() }

/* ---------------- 各期趋势（折线） ---------------- */
const TREND_PALETTE = ['#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#84cc16', '#6366f1', '#f97316']
const fmtNet = (v) => (v > 0 ? `+${v}` : String(v))

const loadNetTrend = async (force = false) => {
  // 趋势与"当前选中品牌/期次"无关（是全期全品牌），取一次即可；点「刷新」才重取
  if (trendData.value && !force) {
    await nextTick()
    renderTrendChart()
    return
  }
  trendLoading.value = true
  try {
    const res = await competitorStore.netTrend()
    if (!res.success) { ElMessage.error(res.message || '趋势统计失败'); return }
    trendData.value = res.data
    await nextTick()
    renderTrendChart()
  } finally {
    trendLoading.value = false
  }
}

const renderTrendChart = () => {
  const items = trendSeries.value
  const el = trendChartEl.value
  if (!el || !items.length) {
    if (trendChart) { unobserveHost(trendChart.getDom()); trendChart.clear(); trendChart.dispose(); trendChart = null }
    return
  }
  // 与条形图同一套规则：面板隐藏（0×0）时不 init，等 ResizeObserver 叫醒
  observeHost(el, renderTrendChart)
  if (!canRender(el)) return
  // 视图切换会摘掉 DOM，el 变新 ⇒ 必须重新 init，否则画在已卸载的节点上
  if (!trendChart || trendChart.getDom() !== el) {
    if (trendChart) { unobserveHost(trendChart.getDom()); trendChart.dispose() }
    trendChart = echarts.init(el)
    // 点折线/图例切到该品牌（与条形图一致）
    trendChart.on('click', (p) => {
      const b = items[p.seriesIndex]?.brand
      if (b && b !== brand.value) handleBrandChange(b)
    })
  }
  if (trendChart.getWidth() !== el.clientWidth || trendChart.getHeight() !== el.clientHeight) {
    trendChart.resize()
  }

  const periods = trendPeriods.value
  const lastIdx = periods.length - 1
  // 口径切换只换纵轴取值，后端已同时返回 cumulative / netChange（⛔ 不重新请求）
  const isNet = trendMetric.value === 'net'
  const valOf = (pt) => (isNet ? pt.netChange : pt.cumulative)
  const allVal = items.flatMap(x => x.points.map(valOf)).filter(v => v !== null && v !== undefined)
  const lo = Math.min(0, ...allVal)
  const hi = Math.max(0, ...allVal)
  const pad = Math.max(5, (hi - lo) * 0.18)

  trendChart.setOption({
    // 读屏等价物（守卫 G1 要求每个 echarts.init 都有）
    aria: {
      enabled: true,
      label: {
        description: `各品牌各期${isNet ? '当期净变化' : '累计净变化'}（${trendPeriodLabel.value}）：`
          + items.map(x => `${x.brand} `
            + x.points.map(p => {
              const v = valOf(p)
              return `${p.period} ${v === null ? '无基准期' : fmtNet(v)}`
            }).join('，')
          ).join('；')
      }
    },
    color: TREND_PALETTE,
    grid: { left: 8, right: 30, top: 46, bottom: 6, containLabel: true },
    legend: { type: 'scroll', top: 0, left: 0, itemWidth: 14, itemHeight: 8, textStyle: { fontSize: 12 } },
    tooltip: {
      trigger: 'axis',
      formatter: (ps) => {
        const period = ps[0]?.axisValue
        // 同一期次下按当前口径从高到低排 —— 悬停即得一张排名表
        const rows = items
          .map(x => ({ brand: x.brand, pt: x.points.find(p => p.period === period) }))
          .filter(r => r.pt)
          .sort((a, b) => (valOf(b.pt) ?? -Infinity) - (valOf(a.pt) ?? -Infinity))
        if (!rows.length) return ''
        const body = rows.map((r) => {
          const pt = r.pt
          if (pt.isFirst) return `<b>${r.brand}</b>　起点（无基准期）　在营 ${pt.targetOpen}`
          const netColor = pt.netChange > 0 ? '#67c23a' : (pt.netChange < 0 ? '#f56c6c' : '#909399')
          return `<b>${r.brand}</b>　累计 <b>${fmtNet(pt.cumulative)}</b>　`
            + `当期 <b style="color:${netColor}">${fmtNet(pt.netChange)}</b>（开 ${pt.openedCount} / 关 ${pt.closedCount}）`
            + `　在营 ${pt.targetOpen}`
            + (pt.selfCheckPass === false ? '　<span style="color:#f56c6c">⚠ 自检未过</span>' : '')
        }).join('<br/>')
        return `<b>${period}</b>　${isNet ? '当期净变化（相对上一期）' : '累计净变化（相对各品牌首期）'}<br/>${body}`
      }
    },
    xAxis: {
      type: 'category',
      data: periods,
      boundaryGap: false,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: '#dcdfe6' } },
      axisLabel: { color: '#909399', fontSize: 11 }
    },
    yAxis: {
      type: 'value',
      min: Math.floor(lo - pad),
      max: Math.ceil(hi + pad),
      axisLabel: { color: '#909399', fontSize: 11, formatter: (v) => (v > 0 ? `+${v}` : v) },
      splitLine: { lineStyle: { type: 'dashed', color: '#ebeef5' } }
    },
    series: items.map((x, i) => ({
      name: x.brand,
      type: 'line',
      connectNulls: false,
      symbol: 'circle',
      symbolSize: 6,
      lineStyle: { width: 2 },
      emphasis: { focus: 'series' },
      // 0 轴单独画一条虚线，正负一眼分得开
      markLine: i === 0
        ? { silent: true, symbol: 'none', label: { show: false }, lineStyle: { color: '#c0c4cc', type: 'dashed', width: 1 }, data: [{ yAxis: 0 }] }
        : undefined,
      data: periods.map((pd) => {
        const pt = x.points.find(q => q.period === pd)
        return pt ? valOf(pt) : null
      }),
      // 只标末期数值：9 条线全标会互相压
      label: {
        show: true,
        position: 'top',
        fontSize: 11,
        color: TREND_PALETTE[i % TREND_PALETTE.length],
        formatter: (p) => (p.dataIndex === lastIdx && p.value !== null ? fmtNet(p.value) : '')
      }
    }))
  }, true)
}

// 切口径只重画（数据同一份，⛔ 不重新请求）
watch(trendMetric, async () => { await nextTick(); renderTrendChart() })

const refreshChart = () => (chartMode.value === 'pair' ? loadDiffSummary(true) : loadNetTrend(true))

// 切视图：折线首次进入才取数；切回条形要重画（DOM 被重建过）
watch(chartMode, async (m) => {
  if (m === 'trend') {
    await loadNetTrend()
  } else {
    await nextTick()
    renderSummaryChart()
  }
})

/* ---------------- 明细合并 ---------------- */
const changeRows = computed(() => {
  if (!diffData.value || diffData.value.diffUnavailable) return []
  const rows = []
  for (const r of diffData.value.opened || []) rows.push({ type: 'opened', ...r })
  for (const r of diffData.value.closed || []) rows.push({ type: 'closed', ...r })
  for (const r of diffData.value.statusChanged || []) rows.push({ type: 'statusChanged', ...r })
  return rows
})

const filteredChanges = computed(() => {
  if (changeFilter.value === 'all') return changeRows.value
  return changeRows.value.filter(r => r.type === changeFilter.value)
})

const pagedChanges = computed(() => filteredChanges.value)

const statusText = (s) => ({
  open: '正常营业', paused: '暂停营业', closed: '店铺已关', pending: '尚未营业', unknown: '未知'
}[s] || s || '未知')

/* ---------------- 导出 ---------------- */
const exportDiff = async () => {
  const res = await competitorStore.exportDiffCsv({
    brand: brand.value, target: targetPeriod.value, base: basePeriod.value
  })
  if (!res.success) { ElMessage.error(res.message); return }
  saveBlob(res.blob, `${brand.value}_变更明细_${basePeriod.value}__${targetPeriod.value}.csv`)
}

const exportSnapshot = async () => {
  const res = await competitorStore.exportSnapshotCsv({ brand: brand.value, period: targetPeriod.value })
  if (!res.success) { ElMessage.error(res.message); return }
  saveBlob(res.blob, `${brand.value}_${targetPeriod.value}_快照.csv`)
}

/* ---------------- 删除期次（撤回误传，v1.13.95） ---------------- */
const deletingId = ref(null)
const askDelete = async (s) => {
  // series 升序，最后一项为最新期（其镜像正显示在竞品列表）
  const isLatest = series.value.length ? series.value[series.value.length - 1].id === s.id : false
  const listTip = isLatest
    ? '该期是最新期，正作为「竞品列表」镜像显示 —— 删除后列表中的镜像门店将一并移除（手工录入门店不受影响）。'
    : '该期是历史归档期，不影响当前竞品列表。'
  try {
    await ElMessageBox.confirm(
      `将永久删除「${brand.value} ${s.period}」期次快照（共 ${s.total_count || '?'} 行档案）。\n${listTip}\n删除后不可恢复，如本地有 CSV 备份可重新上传。确定继续吗？`,
      '删除该期快照',
      { type: 'warning', confirmButtonText: '确定删除', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' }
    )
  } catch { return }
  deletingId.value = s.id
  try {
    const res = await competitorStore.deleteSnapshot(s.id)
    if (!res.success) { ElMessage.error(res.message); return }
    const d = res.data || {}
    ElMessage.success(d.message || `已删除 ${s.period} 期`)
    // 删除后该期可能正被选中为基准/目标 → 回到品牌序列默认（最新对比前一档）
    if (d.isLatest || basePeriod.value === s.period || targetPeriod.value === s.period) {
      diffData.value = null
      await refresh()
    } else {
      await loadSeries(brand.value)
    }
    emit('snapshot-deleted', { brand: brand.value, period: s.period, listReverted: !!d.listReverted, ...d })
  } finally {
    deletingId.value = null
  }
}

const saveBlob = (blob, name) => {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

const shortTime = (t) => {
  if (!t) return ''
  const s = String(t).includes('T') ? t : t.replace(' ', 'T')
  const dt = new Date(s)
  if (isNaN(dt)) return t
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
}

/* ---------------- 对外暴露（供父组件从 Tab2 跳转） ---------------- */
defineExpose({ loadBrands, refresh, setComparison: async (b, period) => {
  await loadBrands(b)
  if (period && series.value.some(s => s.period === period)) {
    targetPeriod.value = period
    const idx = series.value.findIndex(s => s.period === period)
    basePeriod.value = series.value[idx > 0 ? idx - 1 : series.value.length - 2]?.period || ''
    if (basePeriod.value && basePeriod.value !== targetPeriod.value) fetchDiff()
    else ElMessage.info('该期之前无基准期，请选择更早基准期')
  }
} })

/* ---------------- 挂载 ---------------- */
onMounted(() => {
  loadBrands()
  window.addEventListener('resize', onSummaryResize)
})
onUnmounted(() => {
  window.removeEventListener('resize', onSummaryResize)
  if (summaryChart) { unobserveHost(summaryChart.getDom()); summaryChart.dispose(); summaryChart = null }
  if (trendChart) { unobserveHost(trendChart.getDom()); trendChart.dispose(); trendChart = null }
  if (hostObserver) { hostObserver.disconnect(); hostObserver = null }
})

// 监听外部跳转参数
watch(() => props.initialBrand, (nv) => { if (nv && nv !== brand.value) loadBrands(nv) })
watch(() => props.initialTarget, (nv) => { if (nv) { targetPeriod.value = nv; if (diffData.value) fetchDiff() } })
</script>

<style lang="scss" scoped>
.snapshot-monitor-panel {
  .block-card { margin-bottom: 16px; border-radius: 8px; }
  .card-head {
    display: flex; align-items: center; font-weight: 600; font-size: 14px;
    .sub-hint { font-size: 12px; color: var(--text-secondary); font-weight: 400; margin-left: 10px; }
  }
  .sel-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    .arrow { color: var(--text-secondary); font-size: 13px; } }
  .timeline {
    display: flex; gap: 10px; overflow-x: auto; padding-bottom: 6px;
    .tl-item {
      flex: 0 0 auto; width: 150px; border: 1px solid #ebeef5; border-radius: 6px;
      padding: 8px 10px; cursor: pointer; background: #fafafa; text-align: left;
      &:hover { border-color: #c6e2ff; }
      &.active { border-color: var(--brand-primary); background: var(--el-color-primary-light-9); }
      .tl-period {
        position: relative; display: flex; align-items: center; justify-content: space-between;
        font-weight: 700; font-size: 15px; color: #303133;
        .tl-del { margin-left: 6px; flex: 0 0 auto; }
        .tl-lock { margin-left: 6px; flex: 0 0 auto; font-weight: 400; }
      }
      .tl-count {
        font-size: 12px; color: #666; margin-top: 3px;
        .tl-scope { color: #a8abb2; }
      }
      .tl-time { font-size: 11px; color: #bbb; margin-top: 2px; }
    }
  }
  .stat-cards {
    display: grid; grid-template-columns: repeat(5, 1fr); gap: 12px; margin-bottom: 16px;
    .stat-card {
      border-radius: 8px; padding: 16px; color: #fff; text-align: center;
      .stat-title { font-size: 13px; opacity: .9; }
      .stat-num { font-size: 30px; font-weight: 700; margin: 6px 0; &.small { font-size: 20px; line-height: 36px; } }
      .stat-sub { font-size: 12px; opacity: .8; }
      &.opened { background: linear-gradient(135deg, #67c23a, #529b2e); }
      &.closed { background: linear-gradient(135deg, #f56c6c, #d84343); }
      &.net { background: linear-gradient(135deg, #409eff, #2468c5);
        &.neg { background: linear-gradient(135deg, #909399, #6b6f76); } }
      &.kept { background: linear-gradient(135deg, #909399, #73777f); }
      &.base { background: linear-gradient(135deg, #a97dd8, #8a5fc0); }
    }
  }
  .brand-diff-chart { width: 100%; }
  .trend-toolbar {
    display: flex; align-items: center; gap: 10px; margin-bottom: 8px; flex-wrap: wrap;
    .trend-tip { font-size: 12px; color: var(--text-secondary); }
  }
  .chart-empty { text-align: center; color: var(--text-secondary); font-size: 13px; padding: 24px 0; }
  .chart-skip { margin-top: 6px; font-size: 12px; color: var(--text-secondary); line-height: 1.6; }
}
</style>
