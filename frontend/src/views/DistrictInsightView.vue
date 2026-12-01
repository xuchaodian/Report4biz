<template>
  <div class="district-view">
    <!-- 页头 -->
    <div class="dv-header">
      <div>
        <h2 style="margin:0;font-size:18px;"><AppIcon class="icon-text"><OfficeBuilding /></AppIcon>{{ $t('nav.districtInsight') }}</h2>
        <p style="margin:4px 0 0;font-size:13px;color:var(--text-secondary);">
          综合评分 = 人口规模 40% + 消费能力 25% + 竞争宽松度 25% + 客流活跃 10%（基础数据：联通人口版，未标注期次）
        </p>
      </div>
      <div class="dv-header-right">
        <!-- A 档（v1.13.356）：原「分析品牌」只写在 placeholder 里，读屏不进输入框就读不到
             ⇒ 补 aria-label 作为可访问名称（视觉零变化，placeholder 仍作占位提示） -->
        <el-select v-model="analysisBrand" clearable placeholder="分析品牌（全量）" size="small"
                   aria-label="分析品牌"
                   style="width:170px;margin-right:8px" @change="onAnalysisBrandChange">
          <el-option v-for="b in myBrands" :key="b" :label="b" :value="b" />
        </el-select>
        <el-button size="small" :disabled="compareList.length < 2" @click="openCompare">
          <AppIcon class="icon-text"><DataAnalysis /></AppIcon>商圈对比{{ compareList.length > 0 ? ` (${compareList.length})` : '' }}
        </el-button>
      </div>
    </div>

    <!-- v1.13.332 / P0 ②：数据口径卡。文案统一来自 utils/dataProvenance.js，
         与销售预测页同结构；⛔ 不臆造期次、不把「未标注」写成有月份。
         v1.13.377：默认折叠，点标题展开；展开头用原生 <button>（键盘可达）+ aria-expanded，
         照搬 SalesForecastView 的 fc-sim 折叠先例。 -->
    <div class="dv-prov">
      <button type="button" class="prov-toggle" :aria-expanded="provOpen" @click="provOpen = !provOpen">
        <span class="prov-title">数据口径</span>
        <span class="prov-sub">看懂这个分数建立在什么数据上</span>
        <el-icon class="prov-arrow" :class="{ 'is-open': provOpen }"><ArrowDown /></el-icon>
      </button>
      <div v-if="provOpen" class="prov-body">
        <dl class="prov-grid">
          <div v-for="it in prov.items" :key="it.label" class="prov-item">
            <dt>{{ it.label }}</dt>
            <dd :class="{ 'prov-warn': it.tone === 'warn', 'prov-ok': it.tone === 'ok' }">{{ it.value }}</dd>
          </div>
        </dl>
        <p class="prov-note">{{ prov.note }}</p>
      </div>
    </div>

    <div class="dv-body">
      <!-- 左：城市 + 商圈列表 -->
      <div class="dv-side">
        <el-select v-model="selectedCity" placeholder="选择城市" aria-label="选择城市" filterable style="width:100%" @change="onCityChange">
          <el-option-group v-for="g in cityGroups" :key="g.tier" :label="g.tier">
            <el-option v-for="c in g.cities" :key="c.name" :value="c.name" :label="`${c.name}（${c.districtCount} 商圈）`" />
          </el-option-group>
        </el-select>

        <!-- v1.13.280：画像筛选。纯前端过滤（单城最多两百来条，后端零改动）。
             ⚠️ 四项一律**单选**：320px 左栏放不下多选标签，且同维度多选
             （如「居住主导 + 职住均衡」）几乎等于不筛，收益低而控件复杂度高。
             ⚠️ 选项按**当前城市实际存在的取值**动态生成，⛔ 不要列全库取值 ——
             选到本城不存在的值只会得到 0 条，用户会以为数据没了。
             居民特征在源数据里是「人群-层次」单值（如「青年-中产」），
             这里拆成「人群 / 消费层次」两维分别筛，比从 20 个组合里挑更顺手。 -->
        <div v-if="districts.length > 0" class="dv-filter">
          <div class="dv-filter-grid">
            <div class="dv-f">
              <span class="dv-f-label">客群</span>
              <el-select v-model="filterCrowd" size="small" placeholder="全部" aria-label="按客群筛选">
                <el-option label="全部" value="" />
                <el-option v-for="v in crowdOptions" :key="v" :label="v" :value="v" />
              </el-select>
            </div>
            <div class="dv-f">
              <span class="dv-f-label">能级</span>
              <el-select v-model="filterLevel" size="small" placeholder="全部" aria-label="按能级筛选">
                <el-option label="全部" value="" />
                <el-option v-for="v in levelOptions" :key="v" :label="v" :value="v" />
              </el-select>
            </div>
            <div class="dv-f">
              <span class="dv-f-label">人群</span>
              <el-select v-model="filterPeople" size="small" placeholder="全部" aria-label="按人群筛选">
                <el-option label="全部" value="" />
                <el-option v-for="v in peopleOptions" :key="v" :label="v" :value="v" />
              </el-select>
            </div>
            <div class="dv-f">
              <span class="dv-f-label">消费层次</span>
              <el-select v-model="filterTier" size="small" placeholder="全部" aria-label="按消费层次筛选">
                <el-option label="全部" value="" />
                <el-option v-for="v in tierOptions" :key="v" :label="v" :value="v" />
              </el-select>
            </div>
          </div>
          <div class="dv-filter-foot">
            <span>符合 <b>{{ filteredDistricts.length }}</b> / {{ districts.length }} 个商圈</span>
            <el-button v-if="hasFilter" text size="small" @click="resetFilters">清空筛选</el-button>
          </div>
        </div>

        <div v-if="filteredDistricts.length > 0" class="dv-list">
          <div class="dv-list-head">
            <span>按评分排序</span>
            <el-checkbox v-model="selectAll" @change="toggleSelectAll">全选对比</el-checkbox>
          </div>
          <div class="dv-list-body">
            <div
              v-for="d in filteredDistricts"
              :key="d.name"
              class="dv-item"
              :class="{ active: selectedDistrict?.name === d.name }"
              @click="selectDistrict(d)"
            >
              <div class="dv-item-head">
                <el-checkbox :model-value="isCompared(d.name)" @click.stop @change="val => toggleCompare(d, val)" />
                <span class="dv-item-name">{{ d.name }}</span>
                <span class="dv-item-score" :style="{ color: scoreColor(d.score) }">{{ d.score }}</span>
              </div>
              <div class="dv-item-meta">
                <span>{{ d.district || d.city }}</span>
                <span>竞品 {{ d.competitorCount }}</span>
                <span>人口 {{ formatNum(d.population + d.work) }}</span>
              </div>
            </div>
          </div>
        </div>
        <el-empty v-else-if="selectedCity && districts.length > 0" description="没有符合条件的商圈">
          <el-button size="small" @click="resetFilters">清空筛选</el-button>
        </el-empty>
        <el-empty v-else-if="selectedCity" description="该城市暂无商圈数据" :image-size="60" />
      </div>

      <!-- 右：地图 -->
      <div class="dv-map-wrap">
        <div id="dv-map" ref="mapRef" class="dv-map"></div>
        <!-- 商圈详情卡 -->
        <div v-if="selectedDistrict" class="dv-detail">
          <div class="dv-detail-head">
            <b>{{ selectedDistrict.name }}</b>
            <el-tag size="small" :type="scoreTagType(selectedDistrict.score)" effect="dark">{{ selectedDistrict.score }} 分</el-tag>
            <el-button text size="small" style="margin-left:auto;" @click="selectedDistrict = null" title="关闭"><AppIcon label="关闭"><Close /></AppIcon></el-button>
          </div>
          <div class="dv-detail-info">
            <span>{{ selectedDistrict.province }} · {{ selectedDistrict.city }} · {{ selectedDistrict.district || '-' }}</span>
          </div>
          <!-- v1.13.276：联通人口版新增的三列画像标签（旧版数据没有 ⇒ 整行不渲染）。
               「居民类」在源数据里叫居民类，对外统一显示为「居民特征」。 -->
          <div v-if="hasProfile(selectedDistrict)" class="dv-profile">
            <span v-if="selectedDistrict.crowd" class="dv-prof">
              <em>客群</em>
              <el-tag size="small" :type="crowdTagType(selectedDistrict.crowd)" effect="light">{{ selectedDistrict.crowd }}</el-tag>
            </span>
            <span v-if="selectedDistrict.level" class="dv-prof">
              <em>能级</em>
              <el-tag size="small" type="info" effect="light">{{ selectedDistrict.level }}</el-tag>
            </span>
            <span v-if="selectedDistrict.resident" class="dv-prof">
              <em>居民特征</em>
              <el-tag size="small" type="success" effect="light">{{ selectedDistrict.resident }}</el-tag>
            </span>
          </div>
          <div class="dv-dims">
            <div v-for="dim in dims" :key="dim.key" class="dv-dim">
              <span class="dv-dim-label">{{ dim.label }}</span>
              <el-progress :percentage="selectedDistrict[dim.key]" :color="dim.color" :stroke-width="8" :show-text="false" style="flex:1;" />
              <b style="width:32px;text-align:right;" :style="{ color: dim.color }">{{ selectedDistrict[dim.key] }}</b>
            </div>
          </div>
          <p class="dv-dim-note">分越高＝周边竞争越少；自家门店按 2 家计</p>
          <div class="dv-facts">
            <div class="dv-fact"><span>居住人口<em v-if="selectedDistrict.dataMonth" class="dv-est" title="点「刷新最新数据」后，联通 1001 只回商圈总人口，居住/工作按各半近似（非实测值）">估算</em></span><b>{{ formatNum(selectedDistrict.population) }}</b></div>
            <div class="dv-fact"><span>工作人口<em v-if="selectedDistrict.dataMonth" class="dv-est" title="点「刷新最新数据」后，联通 1001 只回商圈总人口，居住/工作按各半近似（非实测值）">估算</em></span><b>{{ formatNum(selectedDistrict.work) }}</b></div>
            <div class="dv-fact"><span>到访人次</span><b>{{ formatNum(selectedDistrict.visit) }}</b></div>
            <div class="dv-fact"><span>竞品门店</span><b>{{ selectedDistrict.competitorCount }} 家</b></div>
            <div class="dv-fact" :class="{ 'dv-fact-warn': selectedDistrict.myStoreCount > 0 }"><span>我的门店</span><b>{{ selectedDistrict.myStoreCount || 0 }} 家</b></div>
          </div>
          <div class="dv-centers">
            <div class="dv-centers-head">
              <span>商圈内购物中心</span>
              <el-tag v-if="selectedDistrict.shoppingCenterCount !== undefined" size="small" type="success" effect="light">{{ selectedDistrict.shoppingCenterCount }} 家</el-tag>
            </div>
            <div v-if="selectedDistrict.shoppingCenters && selectedDistrict.shoppingCenters.length > 0" class="dv-centers-list">
              <el-tag v-for="c in selectedDistrict.shoppingCenters" :key="c.name" size="small" type="info" effect="plain" class="dv-center-tag" @click="showShoppingCenter(c)">📌 {{ c.name }}<span v-if="c.stars > 0" class="dv-center-stars">⭐ {{ c.stars }}</span></el-tag>
            </div>
            <div v-else-if="selectedDistrict.shoppingCenterCount === 0" style="font-size:12px;color:var(--text-secondary);">该商圈边界内暂无购物中心</div>
          </div>
          <el-button type="primary" plain style="width:100%;margin-top:10px;" :loading="refreshing" @click="refreshDistrict">
            <el-icon><Refresh /></el-icon>&nbsp;刷新最新数据{{ selectedDistrict.dataMonth ? `（${selectedDistrict.dataMonth}）` : '' }}
          </el-button>
        </div>
      </div>
    </div>

    <!-- 对比弹窗 -->
    <!-- v1.13.279：去掉「数据」列后列宽合计 680，860px 会在右侧留大片空白 ⇒ 收窄。
         实测 el-dialog 左右内边距合计 72px，故宽度须 ≥ 680+72；768 留 16px 余量，
         再窄就会触发 el-table 的横向滚动条（740 实测会溢出 12px）。 -->
    <el-dialog v-model="compareVisible" width="768px" :close-on-click-modal="false">
      <template #header>
        <span class="dlg-title"><AppIcon><DataAnalysis /></AppIcon>商圈对比</span>
      </template>
      <el-table :data="compareList" size="small" border stripe>
        <el-table-column prop="name" label="商圈" width="130" fixed />
        <el-table-column label="综合评分" width="90" align="center">
          <template #default="{ row }">
            <b :class="{ 'dv-best': isBest(row, 'score') }" :style="{ color: scoreColor(row.score) }">{{ row.score }}</b>
          </template>
        </el-table-column>
        <el-table-column label="人口规模" width="100" align="right">
          <template #default="{ row }">
            <span :class="{ 'dv-best': isBest(row, 'popTotal') }">{{ formatNum(row.population + row.work) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="居住" width="90" align="right">
          <template #default="{ row }">
            <span :class="{ 'dv-best': isBest(row, 'population') }">{{ formatNum(row.population) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="工作" width="90" align="right">
          <template #default="{ row }">
            <span :class="{ 'dv-best': isBest(row, 'work') }">{{ formatNum(row.work) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="到访人次" width="100" align="right">
          <template #default="{ row }">
            <span :class="{ 'dv-best': isBest(row, 'visit') }">{{ formatNum(row.visit) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="竞品数" width="80" align="center">
          <template #default="{ row }">
            <span :class="{ 'dv-best': isLowest(row, 'competitorCount') }">{{ row.competitorCount }}</span>
          </template>
        </el-table-column>
        <!-- v1.13.279：去掉「数据」列（未刷新的行恒显示「联通人口版」标签，纯噪音）。
             刷新后的期次由详情卡底部按钮「刷新最新数据（YYYYMM）」承载，此处不重复。 -->
      </el-table>
      <p style="font-size:12px;color:var(--text-secondary);margin:8px 0 0;">
        <span class="dv-best" style="padding:1px 6px;border-radius:4px;">绿色高亮</span> = 该列最优值（评分/人口/居住/工作/到访取最高，竞品数取最低）
      </p>
      <p style="font-size:12px;color:#b88230;margin:6px 0 0;">
        注：基础数据的「居住」「工作」为联通人口版的<b>实测细分</b>；仅当该商圈点过「刷新最新数据」后，联通 1001 只回商圈总人口，两端按各半拆分（此时该商圈详情卡会标「估算」），<b>对比表里无法区分</b>，横向比较前请先点开单个商圈确认。
      </p>
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import api from '@/utils/api'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Refresh, OfficeBuilding, DataAnalysis, Close, ArrowDown } from '@element-plus/icons-vue'
import AppIcon from '@/components/AppIcon.vue'
import { requireQuota, QUOTA_REASON, QUOTA_INLINE } from '@/utils/quotaContact'
import { districtProvenance as buildDistrictProvenance } from '@/utils/dataProvenance'
import { currentUidOr } from '@/utils/currentUser.js'

// ===== v1.13.344：页面级「分析品牌」上下文（商圈页无单店主体，必须让用户选）=====
const DI_BRAND_KEY = () => `districtAnalysisBrand_${currentUidOr('anon')}`
const analysisBrand = ref('')
const myBrands = ref([])
async function loadMyBrands() {
  try {
    // utils/api.js 拦截器已返回 response.data ⇒ 直接取响应体，⛔ 不能再解 { data }
    const data = await api.get('/brand-competitor-map')
    myBrands.value = data.myBrands || []
  } catch (e) { /* 降级为不显示品牌选项，老行为不变 */ }
}
async function onAnalysisBrandChange() {
  try { localStorage.setItem(DI_BRAND_KEY(), String(analysisBrand.value || '')) } catch (e) { /* 忽略 */ }
  if (selectedCity.value) await loadDistricts(selectedCity.value)
}
try { analysisBrand.value = localStorage.getItem(DI_BRAND_KEY()) || '' } catch (e) { /* 忽略 */ }
loadMyBrands()


const mapRef = ref(null)
let map = null
let districtLayer = null
let districtLayerMap = {}  // 商圈名 → 边界图层（用于点击时加粗高亮 + fitBounds 整个范围）

const refreshing = ref(false)

const cities = ref([])
const selectedCity = ref('')
const districts = ref([])
const selectedDistrict = ref(null)
// v1.13.332 / P0 ②：口径卡文案由 utils/dataProvenance.js 统一生成。
// 刷新后只有被刷新的那条商圈带 dataMonth ⇒ 扫一遍列表，只要有当期数据就显示期次。
const prov = computed(() => {
  const month = selectedDistrict.value?.dataMonth
    || districts.value.find(d => d.dataMonth)?.dataMonth
    || ''
  return buildDistrictProvenance({ dataMonth: month, districtCount: districts.value.length })
})
// v1.13.377：数据口径卡默认折叠，点标题展开（不记忆状态）
const provOpen = ref(false)
const compareList = ref([])
const compareVisible = ref(false)
const selectAll = ref(false)

// ── v1.13.280 画像筛选（纯前端）────────────────────────────────────────
// 四项单选，空串 = 不筛。居民特征拆成「人群 / 消费层次」两维。
const filterCrowd = ref('')
const filterLevel = ref('')
const filterPeople = ref('')
const filterTier = ref('')

// 固定业务顺序（⛔ 不按频次排 —— 否则切城市时选项顺序会跳）
const CROWD_ORDER = ['商务主导', '职住均衡', '居住主导']
const LEVEL_ORDER = ['核心级', '城市级', '片区级', '社区级']
const PEOPLE_ORDER = ['青年', '家庭', '均衡', '成熟', '老年']
const SPEND_ORDER = ['大众', '小康', '中产', '富裕']

/** 居民类「青年-中产」→ { people:'青年', spend:'中产' }；格式意外时按首段/末段兜底 */
function splitResident(v) {
  const parts = String(v || '').split('-').filter(Boolean)
  if (parts.length === 0) return { people: '', spend: '' }
  return { people: parts[0], spend: parts[parts.length - 1] }
}

/** 只保留「当前城市真实存在」的取值，且维持给定顺序 */
function optionsInOrder(order, present) {
  return order.filter(v => present.has(v))
}

const crowdOptions = computed(() => optionsInOrder(CROWD_ORDER, new Set(districts.value.map(d => d.crowd).filter(Boolean))))
const levelOptions = computed(() => optionsInOrder(LEVEL_ORDER, new Set(districts.value.map(d => d.level).filter(Boolean))))
const peopleOptions = computed(() => optionsInOrder(PEOPLE_ORDER, new Set(districts.value.map(d => splitResident(d.resident).people).filter(Boolean))))
const tierOptions = computed(() => optionsInOrder(SPEND_ORDER, new Set(districts.value.map(d => splitResident(d.resident).spend).filter(Boolean))))

const hasFilter = computed(() => !!(filterCrowd.value || filterLevel.value || filterPeople.value || filterTier.value))

/** 条件之间 AND、条件内部单选 ⇒ 全中才算命中 */
function districtMatches(d) {
  if (filterCrowd.value && d.crowd !== filterCrowd.value) return false
  if (filterLevel.value && d.level !== filterLevel.value) return false
  if (filterPeople.value || filterTier.value) {
    const r = splitResident(d.resident)
    if (filterPeople.value && r.people !== filterPeople.value) return false
    if (filterTier.value && r.spend !== filterTier.value) return false
  }
  return true
}

// ⚠️ filter 只是「从已排好序的数组里挑」，**不改排序**：结果仍是全城综合评分降序的子序列
const filteredDistricts = computed(() => districts.value.filter(districtMatches))

function resetFilters() {
  filterCrowd.value = ''
  filterLevel.value = ''
  filterPeople.value = ''
  filterTier.value = ''
}

// 筛选变化 ⇒ 列表自动重算，地图需要手动重刷样式（不符合的变淡，保留整城参照）
watch([filterCrowd, filterLevel, filterPeople, filterTier], () => {
  selectAll.value = false
  applyFilterStyles()
})

const TIER_ORDER = { '一线城市': 0, '新一线城市': 1, '二三线城市': 2 }
const cityGroups = computed(() => {
  const groups = {}
  for (const c of cities.value) {
    if (!groups[c.tier]) groups[c.tier] = []
    groups[c.tier].push(c)
  }
  return Object.entries(groups)
    .sort((a, b) => (TIER_ORDER[a[0]] ?? 9) - (TIER_ORDER[b[0]] ?? 9))
    .map(([tier, cs]) => ({ tier, cities: cs }))
})

// v1.13.277：第四项原叫「竞争强度」，但它是**分越高＝竞争越少**（2 家竞品 90 分、30 家 20 分），
// 配进度条必然被读反 ⇒ 更名为「竞争宽松度」，并在卡内补一行口径说明。
const dims = [
  { key: 'scorePopulation', label: '人口规模', color: '#378ADD' },
  { key: 'scoreConsumption', label: '消费能力', color: '#1D9E75' },
  { key: 'scoreCompetition', label: '竞争宽松度', color: '#7F77DD' },
  { key: 'scoreActivity', label: '客流活跃', color: '#D4537E' }
]

function scoreColor(s) {
  if (s >= 75) return '#67c23a'
  if (s >= 50) return '#e6a23c'
  return '#f56c6c'
}
function scoreTagType(s) {
  if (s >= 75) return 'success'
  if (s >= 50) return 'warning'
  return 'danger'
}
// v1.13.278：卡片顶部不再显示期次标识（页头已有一句「基础数据：联通人口版，未标注期次」，
// 刷新后的具体月份由底部按钮「刷新最新数据（YYYYMM）」承载）⇒ periodLabel 已删除。
// 三列画像标签都是联通人口版新增，旧数据没有 ⇒ 用「任一有值」控制整行显隐
function hasProfile(d) {
  return !!(d && (d.crowd || d.level || d.resident))
}
// 客群只区分「居住主导 / 职住均衡 / 商务主导」三态，配色按语义走
function crowdTagType(crowd) {
  if (crowd === '商务主导') return 'warning'
  if (crowd === '职住均衡') return 'primary'
  return 'success'
}
function formatNum(n) {
  if (n == null) return '-'
  return Number(n).toLocaleString()
}

// 对比表格：该列数值最高（竞品外的指标）
function isBest(row, field) {
  if (compareList.value.length < 2) return false
  let max = -Infinity
  for (const c of compareList.value) {
    const v = field === 'popTotal' ? (c.population + c.work) : (c[field] ?? 0)
    if (v > max) max = v
  }
  const rv = field === 'popTotal' ? (row.population + row.work) : (row[field] ?? 0)
  return rv === max && max > -Infinity
}
// 竞品数：数值最低最优
function isLowest(row, field) {
  if (compareList.value.length < 2) return false
  let min = Infinity
  for (const c of compareList.value) {
    const v = c[field] ?? Infinity
    if (v < min) min = v
  }
  return (row[field] ?? Infinity) === min && min < Infinity
}

onMounted(async () => {
  initMap()
  await loadCities()
  // 不默认选中城市，由用户从下拉选择
})
onBeforeUnmount(() => { if (map) map.remove() })

function initMap() {
  map = L.map(mapRef.value, { center: [31.2304, 121.4737], zoom: 11, zoomControl: true })
  L.tileLayer('https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=7&x={x}&y={y}&z={z}', {
    subdomains: [1, 2, 3, 4],
    maxZoom: 18,
    attribution: '&copy; 高德地图',
    className: 'gaode-gray-tiles'
  }).addTo(map)
}

async function loadCities() {
  try {
    const res = await api.get('/districts/cities')
    cities.value = res.cities || []
  } catch (e) {
    ElMessage.error('加载城市列表失败')
  }
}

async function onCityChange(city) {
  // ⚠️ 必须先清筛选：各城的客群/能级/人群/层次取值集合不同，残留的旧条件
  //    在新城市里常常一条都命中不了（表现为「0 个商圈」，用户会以为数据没了）
  resetFilters()
  selectAll.value = false
  await loadDistricts(city)
}

async function loadDistricts(city) {
  selectedDistrict.value = null
  compareList.value = []
  try {
    const res = await api.get('/districts', { params: { city, brand: analysisBrand.value } })
    districts.value = res.districts || []
    renderDistricts()
    if (districts.value.length > 0) {
      // 定位到该城市中心（取前几个商圈的平均坐标）
      const pts = districts.value.slice(0, 5).map(d => {
        const c = firstCoord(d.geometry)
        return c ? [c[1], c[0]] : null
      }).filter(Boolean)
      if (pts.length > 0 && map) {
        const bounds = L.latLngBounds(pts)
        map.fitBounds(bounds, { padding: [30, 30] })
      }
    }
  } catch (e) {
    ElMessage.error('加载商圈失败: ' + (e.response?.data?.message || e.message))
  }
}

function firstCoord(geometry) {
  if (!geometry) return null
  if (geometry.type === 'Polygon') return geometry.coordinates[0][0]
  if (geometry.type === 'MultiPolygon') return geometry.coordinates[0][0][0]
  return null
}

// v1.13.280：不符合筛选条件的边界**变淡**而不是移除 —— 保留整城参照，
// 否则只看列表会出现「177 个面糊成一片、看不出符合条件的那几个在哪」。
const DIM_STYLE = { color: '#c8ccd4', weight: 0.8, opacity: 0.55, fillColor: '#c8ccd4', fillOpacity: 0.05 }

function styleForDistrict(d) {
  if (!d || !districtMatches(d)) return { ...DIM_STYLE }
  const color = scoreColor(d.score)
  return { color, weight: 1.5, fillColor: color, fillOpacity: 0.18 }
}

function renderDistricts() {
  if (!map) return
  if (districtLayer) map.removeLayer(districtLayer)
  districtLayer = L.layerGroup().addTo(map)
  districtLayerMap = {}
  for (const d of districts.value) {
    const layer = L.geoJSON(d.geometry, { style: styleForDistrict(d) })
    layer._districtScore = d.score
    layer._districtData = d
    layer.on('click', () => selectDistrict(d))
    layer.bindTooltip(`${d.name} · ${d.score}分`, { sticky: true })
    layer.addTo(districtLayer)
    districtLayerMap[d.name] = layer
  }
}

// 重置所有商圈边界样式为默认（默认 = 按当前筛选，符合的正常着色、不符合的变淡）
function resetDistrictStyles() {
  Object.values(districtLayerMap).forEach(layer => {
    layer.setStyle(styleForDistrict(layer._districtData))
  })
}

/** 筛选变化后刷新地图着色；选中的商圈若仍在结果里则保持高亮 */
function applyFilterStyles() {
  if (!map) return
  resetDistrictStyles()
  const sel = selectedDistrict.value
  if (sel && districtLayerMap[sel.name] && districtMatches(sel)) {
    highlightDistrict(districtLayerMap[sel.name])
  }
}

// 选中商圈：边界加粗高亮 + 地图跳转到整个范围
function highlightDistrict(layer) {
  layer.setStyle({ color: '#409eff', weight: 4, fillColor: '#409eff', fillOpacity: 0.28 })
  layer.bringToFront()
  if (map) {
    const bounds = layer.getBounds()
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 })
  }
}

function selectDistrict(d) {
  selectedDistrict.value = d
  // 同步 XHR 获取商圈内购物中心（语句序列，不会被 terser 编译成 IIFE pattern 而丢失执行）
  try {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', '/api/districts/detail?city=' + encodeURIComponent(d.city) + '&name=' + encodeURIComponent(d.name) + '&brand=' + encodeURIComponent(analysisBrand.value || ''), false)
    xhr.setRequestHeader('Authorization', 'Bearer ' + (sessionStorage.getItem('token') || ''))
    xhr.send()
    if (xhr.status === 200) {
      const res = JSON.parse(xhr.responseText)
      if (res.district) {
        d.shoppingCenters = res.district.shoppingCenters || []
        d.shoppingCenterCount = res.district.shoppingCenterCount ?? 0
      }
    }
  } catch (e) {
    // 静默：购物中心加载失败不影响详情卡主体
  }
  // 地图定位：选中商圈边界加粗高亮 + 跳转到整个范围界
  resetDistrictStyles()
  const selLayer = districtLayerMap[d.name]
  if (selLayer) highlightDistrict(selLayer)
}

function isCompared(name) {
  return compareList.value.some(c => c.name === name)
}

// 点击购物中心 tag → 地图跳转 + 图钉定位
let shoppingCenterMarker = null
function showShoppingCenter(c) {
  if (!map || !c?.latitude || !c?.longitude) {
    ElMessage.info('该购物中心暂无坐标，无法定位')
    return
  }
  // 移除旧图钉
  if (shoppingCenterMarker) {
    map.removeLayer(shoppingCenterMarker)
    shoppingCenterMarker = null
  }
  // 自定义红色图钉（纯 SVG，不依赖 leaflet 默认图钉图片资源）
  const pinHtml = '<div class="sc-pin"><svg viewBox="0 0 24 24" width="28" height="28" xmlns="http://www.w3.org/2000/svg"><path d="M12 2C8 2 5 5 5 9c0 5 7 13 7 13s7-8 7-13c0-4-3-7-7-7z" fill="#f56c6c" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="9" r="2.5" fill="#fff"/></svg></div>'
  const pinIcon = L.divIcon({ className: 'sc-pin-wrap', html: pinHtml, iconSize: [28, 36], iconAnchor: [14, 36], popupAnchor: [0, -32] })
  const m = L.marker([c.latitude, c.longitude], { icon: pinIcon, title: c.name })
  m.addTo(map)
  m.bindPopup('<b>📌 ' + c.name + '</b>' + (c.address ? '<br>' + c.address : ''), { autoPan: true })
  m.openPopup()
  shoppingCenterMarker = m
  map.flyTo([c.latitude, c.longitude], 15, { duration: 0.8 })
}

function toggleCompare(d, checked) {
  if (checked) {
    if (compareList.value.length >= 5) { ElMessage.warning('最多对比 5 个商圈'); return }
    compareList.value.push(d)
  } else {
    compareList.value = compareList.value.filter(c => c.name !== d.name)
  }
}
function toggleSelectAll(val) {
  // 全选比对的是**筛选结果**，不是全城（否则会把看不见的商圈塞进对比表）
  compareList.value = val ? filteredDistricts.value.slice(0, 5) : []
}
function openCompare() {
  if (compareList.value.length < 2) { ElMessage.warning('请至少选择 2 个商圈'); return }
  compareVisible.value = true
}

// 刷新商圈最新联通数据
async function refreshDistrict() {
  const d = selectedDistrict.value
  if (!d) return
  try {
    await ElMessageBox.confirm(
      `商圈：${d.name}（${d.city}）\n\n将从「剩余次数」中扣除 1 次，数据更新为最新月份（同商圈同月已查过则缓存命中，不扣次数）。\n确定刷新吗？`,
      '刷新最新数据',
      { confirmButtonText: '确定刷新', cancelButtonText: '取消', type: 'warning' }
    )
  } catch (e) {
    return  // 用户取消
  }
  refreshing.value = true
  try {
    const res = await api.post('/districts/refresh', { city: d.city, name: d.name })
    if (res.success) {
      // 更新详情卡数据
      d.dataMonth = res.dataMonth
      if (res.totalPopulation > 0) {
        d.population = Math.round(res.totalPopulation / 2)  // 居住+工作 各半近似（无细分字段）
        d.work = Math.round(res.totalPopulation / 2)
      }
      // v1.13.438：quotaUsed=0 且非缓存 ⇒ 上游「该月无数据」（未扣费），直接用它自己的说明，
      //   ⛔ 不要拼「消耗 0 次，剩余 N 次」—— 那读起来像成功买到了数据。
      const msg = res.fromCache
        ? '缓存命中，未消耗次数（数据已是最新月份）'
        : res.quotaUsed === 0
          ? (res.message || '本次未消耗次数')
          : `刷新成功（消耗 ${res.quotaUsed} 次，剩余 ${res.remainingQuota} 次）`
      if (res.quotaUsed === 0 && !res.fromCache) ElMessage.warning(msg)
      else ElMessage.success(msg)
    } else {
      ElMessage.error(res.message || '刷新失败')
    }
  } catch (e) {
    // v1.13.217：后端闸门拒绝时按 code 分流 —— 「平台池空」与「账号额度空」给**不同出口**
    const code = e.response?.data?.code
    if (code === QUOTA_REASON.OWN || code === QUOTA_REASON.POOL) {
      await requireQuota(code, {
        own: e.response?.data?.own,
        pool: e.response?.data?.pool,
        need: e.response?.data?.need
      })
    } else {
      const msg = e.response?.data?.message || e.message
      ElMessage.error('刷新失败：' + msg)
    }
  } finally {
    refreshing.value = false
  }
}
</script>

<style scoped>
.district-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  padding: 14px 18px;
  box-sizing: border-box;
  background: #f5f7fa;
}
.dv-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
}
.dv-body {
  flex: 1;
  display: flex;
  gap: 12px;
  min-height: 0;
}
.dv-side {
  width: 320px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
}
/* v1.13.280：画像筛选区（客群 / 能级 / 人群 / 消费层次，2×2 网格） */
.dv-filter {
  background: #fff;
  border-radius: 8px;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.06);
  padding: 8px 10px 6px;
  flex: none;
}
.dv-filter-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 6px 8px;
}
.dv-f {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.dv-f-label {
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
  flex: none;
}
.dv-f :deep(.el-select) {
  flex: 1;
  min-width: 0;
}
.dv-filter-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 6px;
  font-size: 11px;
  color: var(--text-secondary);
}
.dv-filter-foot b {
  color: #303133;
  font-weight: 600;
}
.dv-list {
  flex: 1;
  display: flex;
  flex-direction: column;
  background: #fff;
  border-radius: 8px;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.06);
  overflow: hidden;
}
.dv-list-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  font-size: 12px;
  color: var(--text-secondary);
  border-bottom: 1px solid #f0f2f5;
}
.dv-list-body {
  flex: 1;
  overflow-y: auto;
}
.dv-item {
  padding: 8px 12px;
  border-bottom: 1px solid #f5f7fa;
  cursor: pointer;
}
.dv-item:hover { background: #f7f9fc; }
.dv-item.active { background: #e6f1fb; }
.dv-item-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dv-item-name {
  flex: 1;
  font-size: 13px;
  color: #303133;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dv-item-score {
  font-size: 15px;
  font-weight: 700;
}
.dv-item-meta {
  display: flex;
  gap: 10px;
  margin: 4px 0 0 26px;
  font-size: 11px;
  color: var(--text-secondary);
}
.dv-map-wrap {
  flex: 1;
  position: relative;
  border-radius: 8px;
  overflow: hidden;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.08);
  background: #fff;
}
.dv-map {
  width: 100%;
  height: 100%;
}
:deep(.gaode-gray-tiles) {
  img {
    filter: grayscale(100%) brightness(1.05);
  }
}
.dv-detail {
  position: absolute;
  right: 14px;
  top: 14px;
  width: 300px;
  background: rgba(255, 255, 255, 0.96);
  border-radius: 10px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
  padding: 12px 14px;
  z-index: 800;
}
.dv-detail-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
}
.dv-detail-info {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin: 6px 0 10px;
  font-size: 12px;
  color: var(--text-secondary);
}
/* 画像标签行（客群 / 能级 / 居民特征） */
.dv-profile {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  margin: 0 0 10px;
  padding: 6px 8px;
  background: #f7f9fc;
  border-radius: 6px;
}
.dv-prof {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-secondary);
}
.dv-prof em {
  font-style: normal;
  white-space: nowrap;
}
.dv-dim {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.dv-dim-label {
  /* 5 字标签（竞争宽松度）48→60px，56px 会被挤成两行 */
  width: 62px;
  font-size: 12px;
  color: var(--text-regular);
  white-space: nowrap;
}
/* 竞争宽松度的方向说明（分越高＝竞争越少），避免继续被读反 */
.dv-dim-note {
  margin: 2px 0 0;
  font-size: 11px;
  color: #a8abb2;
  line-height: 1.5;
}
.dv-facts {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-top: 10px;
}
.dv-fact {
  background: #f7f9fc;
  border-radius: 6px;
  padding: 6px 8px;
  text-align: center;
}
.dv-fact span { display: block; font-size: 11px; color: var(--text-secondary); }
.dv-fact b { font-size: 13px; color: #303133; }
/* 我的门店 >0：蚕食风险警示色 */
.dv-fact-warn { background: #fef0f0; }
.dv-fact-warn b { color: #f56c6c; }
.dv-centers {
  margin-top: 10px;
  border-top: 1px solid #f0f2f5;
  padding-top: 8px;
}
.dv-centers-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-regular);
  font-weight: 500;
  margin-bottom: 6px;
}
.dv-centers-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.dv-center-tag {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.2s;
}
.dv-center-tag:hover {
  background: var(--brand-primary) !important;
  border-color: var(--brand-primary) !important;
  color: #fff !important;
}
.dv-center-stars {
  color: #e6a23c;
  font-weight: 600;
  margin-left: 4px;
}
.dv-center-tag:hover .dv-center-stars {
  color: #ffd666;
}
:deep(.dv-best) {
  background: #e1f5ee !important;
  color: #0f6e56 !important;
  font-weight: 600;
  border-radius: 4px;
  padding: 1px 5px;
  display: inline-block;
}
.dv-prov{margin:0 0 12px;border:1px solid #e4e7ed;border-radius:6px;background:#fafbfc;overflow:hidden}

/* v1.13.332 / P0 ②：数据口径卡。两页同结构，文案统一来自 utils/dataProvenance.js
   v1.13.377：默认折叠；展开头用原生 button（键盘可达），照搬 fc-sim 折叠样式 */
.prov-toggle{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;padding:10px 14px;
  background:transparent;border:0;font:inherit;text-align:left;cursor:pointer;flex-wrap:wrap}
.prov-toggle:hover{background:#f2f5f9}
.prov-toggle:focus-visible{outline:2px solid var(--brand-primary);outline-offset:-2px}
.prov-title{font-size:13px;font-weight:700;color:#303133}
.prov-sub{font-size:11.5px;color:var(--text-secondary)}
.prov-arrow{margin-left:auto;transition:transform .2s;color:var(--text-secondary);font-size:13px}
.prov-arrow.is-open{transform:rotate(180deg)}
.prov-body{padding:0 14px 11px}
.prov-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px 16px;margin:0}
.prov-item{min-width:0}
.prov-item dt{font-size:11.5px;color:var(--text-secondary);margin-bottom:2px}
.prov-item dd{margin:0;font-size:12.5px;color:#303133;line-height:1.45;word-break:break-word}
.prov-item dd.prov-warn{color:#b88230}
.prov-item dd.prov-ok{color:#1d9e75}
.prov-note{margin:8px 0 0;font-size:11.5px;line-height:1.6;color:#6b7280;border-top:1px dashed #e4e7ed;padding-top:7px}
@media (max-width:900px){.prov-grid{grid-template-columns:repeat(2,1fr)}}
</style>
