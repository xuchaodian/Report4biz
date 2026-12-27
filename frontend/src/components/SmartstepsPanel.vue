<template>
  <div v-if="visible" class="smartsteps-panel" :style="panelStyle" ref="panelRef">
    <div class="panel-header" style="cursor: grab; touch-action: none;" @pointerdown="startDrag">
      <span class="panel-title"><AppIcon class="icon-text"><DataAnalysis /></AppIcon>联通人口数据</span>
      <button class="close-btn" @click="close">×</button>
    </div>
    
    <div class="panel-content">
      <!-- 步骤1: 选择分析区域 -->
      <div class="step-section">
        <div class="step-title">① 选择分析区域</div>
        <div class="step-hint">点击地图选择位置作为圆心</div>
        <div class="center-info" v-if="circleCenter">
          <span><AppIcon class="icon-text"><Location /></AppIcon>圆心: {{ circleCenter.lat.toFixed(6) }}, {{ circleCenter.lng.toFixed(6) }}</span>
        </div>
        <el-button type="primary" @click="startSelectLocation" :loading="isSelecting">
          <AppIcon v-if="!isSelecting" class="icon-text"><Location /></AppIcon>{{ isSelecting ? '选择中...' : '选择位置' }}
        </el-button>
      </div>

      <!-- 步骤2: 设置查询参数 -->
      <div class="step-section">
        <div class="step-title">② 设置查询参数</div>
        <el-form :model="queryForm" label-width="80px" size="small">
          <el-form-item label="门店名称">
            <el-input
              v-model="queryForm.storeName"
              placeholder="请输入门店名称"
              clearable
            />
          </el-form-item>
          <el-form-item label="门店类型">
            <el-select v-model="queryForm.storeType" placeholder="选择门店类型" style="width: 100%;">
              <el-option label="已开业" value="已开业" />
              <el-option label="重点候选" value="重点候选" />
              <el-option label="一般候选" value="一般候选" />
            </el-select>
          </el-form-item>
          <el-form-item label="半径1">
            <el-input-number
              v-model="queryForm.radius1"
              :min="0.32"
              :max="5"
              :step="0.01"
              :precision="2"
              style="width: 100%;"
            />
          </el-form-item>
          <el-form-item label="半径2">
            <el-input-number
              v-model="queryForm.radius2"
              :min="0"
              :max="5"
              :step="0.01"
              :precision="2"
              style="width: 100%;"
            />
          </el-form-item>
          <el-form-item label="半径3">
            <el-input-number
              v-model="queryForm.radius3"
              :min="0"
              :max="5"
              :step="0.01"
              :precision="2"
              style="width: 100%;"
            />
          </el-form-item>
          <el-form-item label="半径4">
            <el-input-number
              v-model="queryForm.radius4"
              :min="0"
              :max="5"
              :step="0.01"
              :precision="2"
              style="width: 100%;"
            />
          </el-form-item>
          <el-form-item label="数据年月">
            <!-- v1.13.531：数据年月只列联通实测现行月；过往（历史库存）月改由下方独立「过往年月」下拉选择 -->
            <el-select v-model="queryForm.cityMonth" placeholder="选择月份（不购买可清空）" style="width: 100%;" clearable>
              <el-option
                v-for="month in availableMonths"
                :key="month.value"
                :label="month.label"
                :value="month.value"
              />
            </el-select>
          </el-form-item>
          <!-- v1.13.531：过往年月单独下拉（仅该点该半径确有库存时显示）；可与数据年月同时选，一次下单买两个月 -->
          <el-form-item v-if="historyMonths.length" label="过往年月">
            <el-select v-model="queryForm.pastMonth" placeholder="选择过往年月（不买可留空）" style="width: 100%;" clearable>
              <el-option
                v-for="month in historyMonths"
                :key="month.value"
                :label="month.label"
                :value="month.value"
              />
            </el-select>
            <div v-if="isHistoryMonth" style="color: #e6a23c; font-size: 12px; margin-top: 4px; line-height: 1.5;">
              已选过往年月：该月为历史存档数据（内容与可提供项目以该月存档为准），仍按 1 次配额/圆计费
            </div>
          </el-form-item>
          <!-- v1.13.530：附近其它半径档另有历史库存的提示（历史月按同半径严格匹配） -->
          <div v-if="otherRadiusOffers.length" class="history-offer-hint" style="color: var(--text-secondary); font-size: 12px; margin: 0 0 12px 0; line-height: 1.6;">
            附近其它半径档另有历史库存：
            <span v-for="(m, idx) in otherRadiusOffers" :key="m.value">{{ idx ? '；' : '' }}{{ m.label }}（{{ formatOfferRadii(m.radii) }}档）</span>
            —— 将对应半径框填为该数值即可选择购买（其它不需要的半径请填 0）。
          </div>
        </el-form>
        <div class="query-info">
          <span>单位: 公里 ｜ 半径范围: 0.32~5 公里 ｜ 数据月份以联通已产出月份为准（通常滞后1~2个月）</span>
          <!-- v1.13.410：4 个框各对应一个圆，填几个就买几个（一圆一次、各扣 1 次）。
               409 时这里写的是「每次只取第一个非 0 的半径」—— 那是把上游「一次一个 radius」
               的限制直接摊给用户；而门店弹窗 409 已改成逐圆下单 ⇒ 两处口径必须一致。 -->
          <span class="query-info-tip">填几个半径就买几个圆（一圆一次、各扣 1 次）；不需要的框请留空或填 0</span>
        </div>
      </div>

      <!-- 剩余次数 -->
      <div class="step-section">
        <div class="step-title">③ 剩余次数</div>
        <div class="quota-display" v-if="quotaInfo">
          <span class="quota-number">{{ quotaInfo.available }}</span>
          <span class="quota-label">次</span>
        </div>
        <div class="quota-display" v-else>
          <span class="quota-number">-</span>
          <span class="quota-label">次</span>
        </div>
      </div>

      <!-- 购买按钮 -->
      <div class="action-section">
        <el-button 
          type="primary" 
          class="purchase-btn"
          @click="confirmPurchase"
          :disabled="!canPurchase || isLoading"
        >
          <AppIcon v-if="!isLoading" class="icon-text"><CreditCard /></AppIcon>{{ isLoading ? (purchaseProgress || '处理中...') : (getQuotaToUse() > 1 ? `购买（${getQuotaToUse()} 次）` : '购买') }}
        </el-button>
        <!-- 禁用原因提示 -->
        <div class="purchase-hint" v-if="!canPurchase && !isLoading">
          <span v-if="quotaInfo && getQuotaToUse() > 0 && quotaInfo.available <= 0" style="color: #f56c6c;">{{ QUOTA_INLINE.prefix }}<el-button type="primary" link size="small" @click="onQuotaShortage">{{ QUOTA_INLINE.action }}</el-button>{{ QUOTA_INLINE.suffix }}</span>
          <span v-else-if="!circleCenter">请先选择位置</span>
          <span v-else-if="!hasRadius">请设置至少一个半径</span>
          <!-- v1.13.410：次数够 1 次但不够买满当前圆数时，按钮会被 canPurchase **静默置灰**
               ⇒ 必须说清「差几次、怎么减」，否则用户只看到一个灰按钮无从下手。 -->
          <span v-else-if="quotaInfo && quotaInfo.available < getQuotaToUse()">本次需扣 {{ getQuotaToUse() }} 次（{{ quotaNeedDetail }}），当前只剩 {{ quotaInfo.available }} 次 —— 请减少半径框，或<el-button type="primary" link size="small" @click="onQuotaShortage">补充次数</el-button></span>
          <span v-else>请选择数据年月或过往年月</span>
        </div>
      </div>

      <!-- 结果展示 -->
      <div v-if="queryResults.length" class="result-section">
        <div class="result-header">
          <span class="result-title"><AppIcon class="icon-text"><DataAnalysis /></AppIcon>查询结果</span>
          <button class="clear-result" @click="clearResults">清除</button>
        </div>
        <!-- v1.13.531：同时买了数据年月与过往年月时，先按月份切换（每月各有自己的圆/结果） -->
        <div v-if="resultMonthOptions.length > 1" class="result-radius-bar">
          <span class="result-radius-label">数据年月：</span>
          <el-radio-group v-model="activeMonth" size="small" @change="onResultMonthChange">
            <el-radio-button
              v-for="opt in resultMonthOptions"
              :key="opt.month"
              :value="opt.month"
            >{{ opt.label }}</el-radio-button>
          </el-radio-group>
        </div>
        <!-- v1.13.410：多个圆时按半径切换 —— 一个圆 = 一次请求 = 一份数据，
             上游一次只受理一个 radius，不能把 4 份结果混在一张表里。 -->
        <div v-if="queryResults.length > 1" class="result-radius-bar">
          <span class="result-radius-label">查询半径：</span>
          <el-radio-group v-model="activeRadius" size="small">
            <el-radio-button
              v-for="item in resultRadiusOptions"
              :key="item.month + '|' + item.radius"
              :value="item.radius"
            >{{ (item.radius / 1000).toFixed(2) }} 公里{{ item.ok ? '' : '（未取到）' }}</el-radio-button>
          </el-radio-group>
        </div>
        <div v-if="activeResult && activeResult.error" class="result-note result-note-error">
          该半径取数失败：{{ activeResult.error }}
        </div>
        <div v-else-if="activeResult && activeResult.res && activeResult.res.refunded" class="result-note">
          该半径所选月份暂无数据，配额已返还
        </div>
        <div v-else-if="activeResult" class="result-data" v-html="sanitizeHtml(formatResultData(activeResult.res?.data))"></div>
        <div v-else class="result-data"><p>暂无查询结果</p></div>
        <div v-if="activeResult && activeResult.res && activeResult.res.fromCache" class="result-note">
          本半径命中缓存（我自己的历史取数：同点位、同半径、同月份、同批服务项），本次未扣配额、未新增履历
        </div>
      </div>
    </div>

    <!-- 购买确认对话框 -->
    <el-dialog
      v-model="showConfirmDialog"
      title="确认购买"
      width="400px"
    >
      <div class="confirm-content">
        <p>您即将购买联通人口数据查询服务：</p>
        <ul>
          <li><strong>门店名称:</strong> {{ queryForm.storeName || '-' }}</li>
          <li><strong>门店类型:</strong> {{ queryForm.storeType || '-' }}</li>
          <li><strong>圆心位置:</strong> {{ circleCenter?.lat.toFixed(6) }}, {{ circleCenter?.lng.toFixed(6) }}</li>
          <li><strong>查询半径:</strong> {{ radiiConfirmText }}</li>
          <li><strong>数据年月:</strong> {{ liveMonthConfirmLabel }}</li>
          <li v-if="historyMonths.length"><strong>过往年月:</strong> {{ historyMonthConfirmLabel }}</li>
          <li v-if="isHistoryMonth" class="confirm-note"><strong>历史库存:</strong> 该月为历史存档数据（内容与可提供项目以该月存档为准），按 1 次配额/圆计费。</li>
          <li v-if="isHistoryAdminFree" class="confirm-note"><strong>管理员测试:</strong> 历史库存本次不扣除配额。</li>
          <li><strong>本次扣除:</strong> {{ getQuotaToUse() }}次<span v-if="quotaBreakdown">（{{ quotaBreakdown }}）</span></li>
          <li><strong>扣除后剩余:</strong> {{ getRemainingAfterUse() }}次</li>
          <li class="confirm-note">同点位、同半径、同月份、同批服务项，此前<strong>自己</strong>查过会命中缓存：不扣配额、不新增履历；命中<strong>别人</strong>的同参数历史数据仍按 1 次计费（只是不必再等联通取数）。</li>
        </ul>
      </div>
      <template #footer>
        <el-button @click="showConfirmDialog = false">取消</el-button>
        <el-button type="primary" @click="executePurchase" :loading="isLoading">
          确认购买并查询
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { DataAnalysis, Location, CreditCard } from '@element-plus/icons-vue'
import AppIcon from '@/components/AppIcon.vue'
import axios from 'axios'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { useUserStore } from '@/stores/user'
import { fetchAvailableMonths, fetchHistoryMonths, fetchHistoryOffers } from '@/utils/smartstepsMonths'
import { sanitizeHtml } from '@/utils/sanitizeHtml'
import { parseP0S1001, AGE_GROUPS, ARPU_GROUPS } from '@/utils/smartsteps1001'
// 🔴 v1.13.437：成功 / 无数据 / 接口失败 三态的**唯一**判定（三个购买弹窗共用）
import { classifyQueryResponse, summarizeQueryItems, emptyResultMessage } from '@/utils/smartstepsResult'
// v1.13.521：1km 附近存档确认流程（P1 探针）—— 确认后带 acceptNearReuse 重发
import { postSmartstepsQuery } from '@/utils/nearReuseConfirm'
import { isUncertainPurchaseError, attemptRecovery, recoveryProgressText } from '@/utils/purchaseRecovery'
import { requireQuota, QUOTA_REASON, QUOTA_INLINE } from '@/utils/quotaContact'
// v1.13.367：拖拽收敛到公共实现（pointer 事件 + 夹边界 + 窄屏禁用）
import { useDraggable } from '@/utils/useDraggable'

const props = defineProps({
  visible: Boolean,
  map: Object
})

const emit = defineEmits(['update:visible', 'start-select', 'queried'])

const userStore = useUserStore()

// 状态
const circleCenter = ref(null)
const isSelecting = ref(false)
const quotaInfo = ref(null)  // 配额信息
const isLoading = ref(false)
// v1.13.410：一个圆一份结果（原来单条 queryResult 只能装一档）→ 与「填几个买几个」配套
const queryResults = ref([])
const activeRadius = ref(0)
/** v1.13.531：结果区当前选中的月份（月+半径一起定位；同时买两个月时用） */
const activeMonth = ref('')
const purchaseProgress = ref('')
const showConfirmDialog = ref(false)

// 本面板固定查全部服务：**严格取《联通接口调用说明文档 4.1》§1.5 的 1001~1023**。
// ⚠️ v1.13.443 修正：原清单含 1024/1025 —— 这两个编码**文档里根本不存在**（§1.5 到 1023 为止），
//   是历史上误加的；同时缺 1016（文档 = 兴趣偏好）。无效编码会原样发给上游，若上游按整单校验
//   参数（文档错误示例 code:500），「全部服务」购买会整体失败。
//   1016 仍然**不采购**：三条输出路径都没有「兴趣偏好」的渲染器（本面板 excludeServices 也排除它），
//   买了也只是一次白扣配额；等真要展示时再一并补渲染与图表。
// ⚠️ 缓存键里含 services 排序拼串（后端 findCache）⇒ 换服务集合会另生成一份缓存，
//   不同入口（门店弹窗只查 15 项）之间因此不会互相命中，属既有行为；改本清单会让历史
//   「全量」缓存不再命中，同坐标重查会重新扣 1 次配额。
const ALL_SERVICES = ['1001','1002','1003','1004','1005','1006','1007','1008','1009','1010','1011','1012','1013','1014','1015','1017','1018','1019','1020','1021','1022','1023']

// 查询表单（4个半径，单位：公里）— 从 localStorage 加载预设值
const PANEL_STORAGE_KEY = 'panel_smartsteps_radii'
function loadPanelRadii() {
  try {
    const saved = localStorage.getItem(PANEL_STORAGE_KEY)
    if (saved) return JSON.parse(saved)
  } catch {}
  return { radius1: 0.5, radius2: 1, radius3: 1.5, radius4: 2 }
}
const panelRadii = loadPanelRadii()
const queryForm = ref({
  storeName: '',
  storeType: '',
  radius1: panelRadii.radius1,
  radius2: panelRadii.radius2,
  radius3: panelRadii.radius3,
  radius4: panelRadii.radius4,
  // v1.13.531：数据年月 = 联通现行月（可清空）；过往年月 = 历史库存月（独立下拉，可清空）
  cityMonth: '',
  pastMonth: ''
})

// 半径值变化时自动保存到 localStorage
watch(
  () => [queryForm.value.radius1, queryForm.value.radius2, queryForm.value.radius3, queryForm.value.radius4],
  ([r1, r2, r3, r4]) => {
    localStorage.setItem(PANEL_STORAGE_KEY, JSON.stringify({ radius1: r1, radius2: r2, radius3: r3, radius4: r4 }))
  },
  { deep: true }
)

// v1.13.526：点位 / 半径变化 ⇒ 刷新「有货历史月」选项（无货即不显示历史分组）
watch(
  () => [circleCenter.value?.lng, circleCenter.value?.lat, queryForm.value.radius1, queryForm.value.radius2, queryForm.value.radius3, queryForm.value.radius4],
  () => { refreshHistoryMonths() }
)

// 可选月份（最近两个月，联通实测）——「数据年月」下拉只列这些现行月
const availableMonths = ref([])
// v1.13.526：历史库存月（v1.13.529 起三表全开）—— 只列当前点 + 所填半径 1km 内确有货的月；
//   无货 ⇒ 空数组 ⇒ 不显示「过往年月」下拉，用户选不到无货月。
const historyMonths = ref([])
// v1.13.530：该点附近任意半径档可售的历史月（仅用于提示当前半径选不到的月份）
const historyOffers = ref([])
// v1.13.531：数据年月与过往年月分离（各自一个下拉）：
//   · 数据年月只列现行月、默认最新月；过往年月只在有库存时出现、默认空；
//   · 两者可同时选择 ⇒ 一次下单把两个月的圆都买下来（见下方 purchaseTargets / getQuotaToUse）
const isLiveMonthSelected = computed(() => availableMonths.value.some(m => m.value === queryForm.value.cityMonth))
const isHistoryMonth = computed(() => historyMonths.value.some(m => m.value === queryForm.value.pastMonth))
const otherRadiusOffers = computed(() => {
  const known = new Set([
    ...(availableMonths.value || []).map(m => m.value),
    ...historyMonths.value.map(m => m.value)
  ])
  // 只提示「半径框能填出来」的档位（输入框 min 0.32 / max 5 公里；300 米等档既填不了也过不了面积校验）
  const usableRadii = (radii) => (radii || [])
    .map(Number)
    .filter(n => Number.isFinite(n) && n >= 320 && n <= 5000)
  return (historyOffers.value || [])
    .filter(m => m && m.value && !known.has(m.value))
    .map(m => ({ ...m, radii: usableRadii(m.radii) }))
    .filter(m => m.radii.length)
})
const formatOfferRadii = (radii) => (radii || []).map(r => String(+(Number(r) / 1000).toFixed(2))).join(' / ')
// v1.13.529：仅 admin 账号测试历史库存时免扣配额（后端同口径校验）
const isHistoryAdminFree = computed(() => isHistoryMonth.value && !!userStore.isAdmin)

// 点位 / 半径变化时刷新「有货历史月」（debounce 由 loadHistoryMonths 内的请求序号兜底）
let historyMonthReqSeq = 0
async function refreshHistoryMonths() {
  const seq = ++historyMonthReqSeq
  const c = circleCenter.value
  const radii = getRadiiInMeters()
  if (!c || !radii.length) {
    historyMonths.value = []
    historyOffers.value = []
    return
  }
  const [list, offers] = await Promise.all([
    fetchHistoryMonths({ lng: c.lng, lat: c.lat, radii }),
    fetchHistoryOffers({ lng: c.lng, lat: c.lat })
  ])
  if (seq !== historyMonthReqSeq) return
  historyMonths.value = list
  historyOffers.value = offers
  // v1.13.531：过往年月失效（半径/点位变化后不再有货）⇒ 只清空过往年月，不动数据年月
  if (queryForm.value.pastMonth && !list.some(m => m.value === queryForm.value.pastMonth)) {
    queryForm.value.pastMonth = ''
  }
  // 数据年月失效才回落最新月；用户手动清空（空串）时不自动回填
  if (queryForm.value.cityMonth && availableMonths.value.length
    && !availableMonths.value.some(m => m.value === queryForm.value.cityMonth)) {
    queryForm.value.cityMonth = availableMonths.value[0].value
  }
}

// 拖动相关（v1.13.367：改用 utils/useDraggable，与地图三个浮层同一套）
//   原来用 translate 累加 movementX —— 无边界（能拖出屏）、只有 mouse 事件（手机拖不动）。
//   ⚠️ 位置（top/right/width）改由 CSS 的 .smartsteps-panel + @media 决定：
//      窄屏下面板铺满宽度并顶到堆叠区首位，内联位置会赢过 @media ⇒ 必须走 CSS。
const panelRef = ref(null)
const {
  style: dragStyle,
  dragging: isDragging,
  onPointerDown: startDrag,
  onPointerUp: stopPanelDrag
} = useDraggable({ mode: 'right', initial: { top: 10, right: 570 }, panelRef })

const panelStyle = computed(() => ({
  ...dragStyle.value,
  zIndex: isDragging.value ? 2000 : 1001
}))

// 获取有效的半径列表（转换为米）
//   🔴 去重：4 个框允许填同一半径（如两框都是 1.00）⇒ 不去重会拿同一个圆买两遍、白扣一次配额。
//   🔴 radius4 也收：408 之前只收 1~3，只填第 4 个框时 radii=[] ⇒ 后端 400「缺少必要参数」。
function getRadiiInMeters() {
  const radii = []
  for (const v of [queryForm.value.radius1, queryForm.value.radius2, queryForm.value.radius3, queryForm.value.radius4]) {
    const m = Math.round(Number(v) * 1000)
    if (m > 0 && !radii.includes(m)) radii.push(m)
  }
  return radii
}

/**
 * v1.13.410：本次要买几个圆 = 填了几个非 0 半径（去重后）＝要扣几次配额。
 *
 * 🔴 上游 getData 请求体是 `{ codes, cityMonth, radius, polygons }` —— 一个 radius、一个点，
 *   一次调用只查一个圆。所以「一次买 4 个圆」不是一次请求，而是**逐圆下单 4 次**：
 *   每次一个 `POST /api/smartsteps/query` ⇒ 后端一行 purchases + 扣 1 次
 *   （与门店弹窗 StoreSmartstepsDialog / BatchSmartstepsDialog 同一套路）。
 * ⚠️ 命中 `smartsteps_cache`（同点位+同半径+同月+同批服务项）的圆 `quotaUsed:0` 且不写 purchases
 *   ⇒ 实际扣费 ≤ 框数；与 `/population` 的「缓存照扣 1 次」口径**有意不同**，⛔ 不要统一。
 */
function getQuotaToUse() {
  // v1.13.531：数据年月每个圆 1 次 + 过往年月每个圆 1 次（可同时买两个月）；
  //   v1.13.529：admin 测试历史库存时**过往年月部分**免配额（数据年月部分照扣）
  const perMonth = getRadiiInMeters().length
  const live = isLiveMonthSelected.value ? perMonth : 0
  const past = isHistoryMonth.value ? (isHistoryAdminFree.value ? 0 : perMonth) : 0
  return live + past
}

// 确认框计费明细：把「哪个月扣几次」写清楚，避免两个月一起买时次数对不上
const quotaBreakdown = computed(() => {
  const n = getRadiiInMeters().length
  const parts = []
  if (isLiveMonthSelected.value) parts.push(`数据年月 ${n} 个圆 × 1 次`)
  if (isHistoryMonth.value) parts.push(`过往年月 ${n} 个圆 × ${isHistoryAdminFree.value ? 0 : 1} 次`)
  return parts.join(' + ')
})
const quotaNeedDetail = computed(() => {
  if (isLiveMonthSelected.value && isHistoryMonth.value) {
    return isHistoryAdminFree.value
      ? '数据年月每个半径 1 次，过往年月每个半径 0 次（管理员测试）'
      : '每个半径在两个月各 1 次'
  }
  return '每个半径 1 次'
})

// 计算扣除后剩余次数
function getRemainingAfterUse() {
  if (!quotaInfo.value) return '-'
  return quotaInfo.value.available - getQuotaToUse()
}

/** 确认框里的半径清单：`0.50、1.00、1.50、2.00 公里（共 4 个圆）` */
const radiiConfirmText = computed(() => {
  const list = getRadiiInMeters()
  if (list.length === 0) return '未填'
  return `${list.map(m => (m / 1000).toFixed(2)).join('、')} 公里（共 ${list.length} 个圆）`
})

// 当前查看的圆（多个圆时用 radio 切换；v1.13.531：先按月份过滤）
const activeResult = computed(() => {
  const inMonth = queryResults.value.filter(r => !activeMonth.value || (r.month || '') === activeMonth.value)
  return inMonth.find(r => r.radius === activeRadius.value) || inMonth[0] || queryResults.value[0] || null
})
/** 结果里出现的月份（数据年月 / 过往年月各自一项，用于切换条） */
const resultMonthOptions = computed(() => {
  const seen = new Set()
  const out = []
  for (const item of queryResults.value) {
    const month = item.month || ''
    if (seen.has(month)) continue
    seen.add(month)
    out.push({
      month,
      label: item.isHistory ? `${item.monthLabel || month}（历史库存）` : (item.monthLabel || month)
    })
  }
  return out
})
/** 当前月份下的半径列表（一个圆一项） */
const resultRadiusOptions = computed(() => (
  queryResults.value.filter(item => !activeMonth.value || (item.month || '') === activeMonth.value)
))
function onResultMonthChange(month) {
  // 不同 Element Plus 版本 change 事件可能只带值也可能需回读 v-model：兜底用 activeMonth
  const target = month || activeMonth.value
  const first = queryResults.value.find(item => (item.month || '') === target)
  if (first) activeRadius.value = first.radius
}

function clearResults() {
  queryResults.value = []
  activeRadius.value = 0
  activeMonth.value = ''
}

// v1.13.531：确认框月份展示与购买目标（数据年月在前、过往年月在后）
const liveMonthLabel = computed(() => availableMonths.value.find(m => m.value === queryForm.value.cityMonth)?.label || '')
const historyMonthLabel = computed(() => historyMonths.value.find(m => m.value === queryForm.value.pastMonth)?.label || '')
const liveMonthConfirmLabel = computed(() => liveMonthLabel.value || '不购买')
const historyMonthConfirmLabel = computed(() => (historyMonthLabel.value ? `${historyMonthLabel.value}（历史库存）` : '不购买'))
const purchaseTargets = computed(() => {
  const out = []
  if (isLiveMonthSelected.value) {
    const m = availableMonths.value.find(x => x.value === queryForm.value.cityMonth)
    if (m) out.push({ month: m.value, label: m.label, isHistory: false })
  }
  if (isHistoryMonth.value) {
    const m = historyMonths.value.find(x => x.value === queryForm.value.pastMonth)
    if (m) out.push({ month: m.value, label: m.label, isHistory: true })
  }
  return out
})

// 是否有有效半径
const hasRadius = computed(() => getRadiiInMeters().length > 0)

// 是否可以购买：位置、半径、年月填全 **且** 可用次数够买满当前圆数。
//   ⚠️ 配额要够「填了几个圆」而不是够 1 次：否则前几个买完、后面几个在循环里被闸门拒掉，
//   用户拿到一半数据、心里没底 —— 宁可下单前拦住，让他先清框或去补额度。
const canPurchase = computed(() => {
  return !!(circleCenter.value && hasRadius.value && (isLiveMonthSelected.value || isHistoryMonth.value))
    && (quotaInfo.value?.available ?? 0) >= getQuotaToUse()
})

// 开始拖动
// 加载可选月份（优先取联通 getCityMonth 实测可用月份，失败降级本地最近两月）
async function loadAvailableMonths() {
  availableMonths.value = await fetchAvailableMonths()
  if (availableMonths.value.length > 0) {
    queryForm.value.cityMonth = availableMonths.value[0].value
  }
}

// 获取配额信息
async function loadQuota() {
  try {
    const res = await axios.get('/api/purchase/quota')
    quotaInfo.value = res.data
    // 同步到全局 store
    userStore.updateQuota(res.data)
  } catch (e) {
    console.error('加载配额失败:', e)
    quotaInfo.value = { total: 0, used: 0, available: 0 }
  }
}

// 开始选择位置
function startSelectLocation() {
  if (!props.map) return
  
  isSelecting.value = true
  props.map.getContainer().style.cursor = 'crosshair'
  
  ElMessage.info('请在地图上点击选择圆心位置')
  
  const clickHandler = (e) => {
    circleCenter.value = {
      lng: e.latlng.lng,
      lat: e.latlng.lat
    }
    
    // 显示图钉标记
    showMarker(e.latlng)
    
    // 停止选择
    stopSelectLocation()
    
    ElMessage.success(`已选择位置：${e.latlng.lng.toFixed(6)}, ${e.latlng.lat.toFixed(6)}`)
  }
  
  props.map.once('click', clickHandler)
}

function stopSelectLocation() {
  isSelecting.value = false
  if (props.map) {
    props.map.getContainer().style.cursor = ''
  }
}

// 显示图钉标记
let tempMarker = null
function showMarker(latlng) {
  if (!props.map) return
  
  // 清除之前的标记
  if (tempMarker) {
    props.map.removeLayer(tempMarker)
  }
  
  const pinIcon = L.divIcon({
    html: `<div style="
      width: 20px;
      height: 28px;
      position: relative;
      filter: drop-shadow(0 1px 2px rgba(0,0,0,0.3));
    ">
      <svg viewBox="0 0 24 40" width="20" height="28" xmlns="http://www.w3.org/2000/svg">
        <path d="M12 0C5.4 0 0 5.4 0 12c0 9 12 28 12 28s12-19 12-28c0-6.6-5.4-12-12-12z" fill="#764ba2"/>
        <circle cx="12" cy="12" r="4" fill="white"/>
      </svg>
    </div>`,
    className: '',
    iconSize: [20, 28],
    iconAnchor: [10, 28],
    popupAnchor: [0, -28]
  })
  
  tempMarker = L.marker([latlng.lat, latlng.lng], {
    icon: pinIcon,
    zIndexOffset: 1000
  }).addTo(props.map)
}

// 确认购买
function confirmPurchase() {
  if (!canPurchase.value) {
    ElMessage.warning('请先选择圆心位置、至少一个半径，并选择数据年月或过往年月')
    return
  }
  showConfirmDialog.value = true
}

/** 配额不足的行内入口：走统一引导（v1.13.217 —— 文案与联系方式收敛到 utils/quotaContact.js） */
function onQuotaShortage() {
  requireQuota(QUOTA_REASON.OWN, { own: quotaInfo.value?.available ?? 0, need: getQuotaToUse() || 1 })
}

// 执行购买并查询（v1.13.410：逐圆下单；v1.13.531：数据年月与过往年月可同时选，一次把两个月的圆都买下来）
async function executePurchase() {
  if (!circleCenter.value) return

  showConfirmDialog.value = false
  isLoading.value = true
  queryResults.value = []
  activeRadius.value = 0
  activeMonth.value = ''
  purchaseProgress.value = ''

  const radii = getRadiiInMeters()
  // v1.13.531：购买目标 = 每个所选月份 × 每个半径 = 一次请求 = 一行履历 = 1 次配额
  const targets = purchaseTargets.value

  try {
    // 刷新最新配额
    await loadQuota()

    // 配额闸门：需要够买满本次全部圆（含两个月份），不够就整体拦下并引导 —— 不半途而废
    // v1.13.529：admin 测试历史库存时过往年月部分免扣（getQuotaToUse() 已扣除该部分）
    if ((quotaInfo.value?.available ?? 0) < getQuotaToUse()) {
      await requireQuota(QUOTA_REASON.OWN, { own: quotaInfo.value?.available ?? 0, need: getQuotaToUse() || 1 })
      isLoading.value = false
      return
    }

    /**
     * 🔴 逐圆下单（v1.13.410），v1.13.531 起月份也参与：
     *   · 只选数据年月 ⇒ 与原来一致，每个半径 1 次；
     *   · 只选过往年月 ⇒ 只买过往月（非 admin 每圆 1 次；admin 测试 0 次）；
     *   · 两个都选 ⇒ 先买完数据年月的全部圆、再买过往年月的全部圆，各自落履历。
     *   上游 getData 一次只受理一个 radius + 一个 cityMonth ⇒ 一个圆一次 POST /query。
     */
    const plan = []
    for (const target of targets) {
      for (const r of radii) plan.push({ target, radius: r })
    }
    const items = []
    let quotaBlocked = ''
    for (const target of targets) {
      const targetLabel = target.isHistory ? `${target.label}（历史库存）` : target.label
      for (let i = 0; i < radii.length; i++) {
        const r = radii[i]
        purchaseProgress.value = `购买中 ${items.length + 1}/${plan.length}（${targetLabel} · ${(r / 1000).toFixed(2)} 公里）`
        try {
          // v1.13.521：改走 postSmartstepsQuery —— 附近 1km 有存档时先弹确认框（不扣费），
          //   确认后自动带 acceptNearReuse 重发；用户取消返回 cancelled:true（本圆未购买）
          const res = await postSmartstepsQuery({
            centerLng: circleCenter.value.lng,
            centerLat: circleCenter.value.lat,
            radius: r,        // 一个圆一次：本轮只查这一档
            radii: [r],       // 留痕用；后端记录口径 = 扣费口径 = 这一档
            // v1.13.529：历史月放开多码（后端按该点该月存档内容裁剪交付范围），前端照常请求全部服务
            services: ALL_SERVICES,
            // v1.13.531：按当前目标的月份下单（数据年月 / 过往年月）
            cityMonth: target.month,
            quotaUsed: 1,     // 服务端自行计量，这里只是声明
            storeName: queryForm.value.storeName,
            storeType: queryForm.value.storeType
          })
          const d = res.data || {}
          if (d.cancelled) {
            // v1.13.521：用户在「附近有存档」确认框点了取消 ⇒ 本圆不购买、不扣费
            items.push({ month: target.month, monthLabel: target.label, isHistory: target.isHistory, radius: r, ok: false, res: null, cancelled: true, error: '' })
            continue
          }
          // 🔴 v1.13.437：成功 / 无数据 / 接口失败 三态用 utils/smartstepsResult.js 判定。
          //   旧写法 `ok: !d.refunded` 把「上游失败」（也是 refunded:true）算成「无数据」，
          //   提示会变成"所选月份暂无数据" —— 把技术故障说成业务结论。
          const cls = classifyQueryResponse(d)
          items.push({ month: target.month, monthLabel: target.label, isHistory: target.isHistory, radius: r, ok: cls.ok, res: d, error: cls.detail })
        } catch (e) {
          const code = e.response?.data?.code
          // 🔴 v1.13.459 / 460：断线（无 response）与网关错误（502/503/504）**都不等于购买失败**。
          //   后端可能已提交事务并扣费（458 事故就是 499 之后 15 秒才落库）。
          //   ⇒ 先**只读回查** own 的履历；命中按成功渲染，查不到才说「结果未知」。
          //   ⛔ 绝不再发 POST /query —— 那是二次下单。
          if (isUncertainPurchaseError(e)) {
            purchaseProgress.value = recoveryProgressText()
            const rec = await attemptRecovery({
              radius: r,
              cityMonth: target.month,
              storeName: queryForm.value.storeName,
              fetchList: async () => (await axios.get('/api/purchase/history')).data?.purchases || [],
              fetchDetail: async (id) => (await axios.get(`/api/purchase/${id}`)).data
            })
            if (rec) {
              // 🔴 v1.13.460：`rec.data` 是 `GET /purchase/:id` 的**履历行**（真正的结果在
              //   `result_data` 里），而模板读的是 `res.data`。直接 `res: rec.data` 会变成
              //   「提示购买完成，结果区却写『暂无数据』」= 假成功。
              //   必须重新组装成 /query 的返回形状：data（渲染）、purchaseId（导出/跳履历）、
              //   fromCache:false（这是已购单，⛔ 不能显示「命中缓存未扣费」）。
              items.push({
                month: target.month, monthLabel: target.label, isHistory: target.isHistory,
                radius: r,
                ok: true,
                recovered: true,
                res: {
                  data: rec.data?.result_data,
                  quotaUsed: rec.data?.quota_used,
                  purchaseId: rec.data?.id ?? rec.purchaseId,
                  fromCache: false,
                  recovered: true
                }
              })
              continue
            }
            // undefined 态：error 留空串，否则会被 summarizeQueryItems 记成 failCount（重复计数）
            items.push({ month: target.month, monthLabel: target.label, isHistory: target.isHistory, radius: r, ok: false, res: null, uncertain: true, error: '' })
            continue
          }
          items.push({
            month: target.month, monthLabel: target.label, isHistory: target.isHistory,
            radius: r,
            ok: false,
            res: null,
            error: e.response?.data?.message || e.message || '请求失败'
          })
          // 配额被闸门拒掉 ⇒ 后面的圆再请求也是同样结果，直接停手并引导补额度
          if (code === QUOTA_REASON.OWN || code === QUOTA_REASON.POOL) { quotaBlocked = code; break }
        }
      }
      if (quotaBlocked) break
    }
    // 中途停手时，剩下的圆（含另一月份的圆）必须显式标成「未购买」——⛔ 静默少买比报错更难查
    for (const step of plan.slice(items.length)) {
      items.push({
        month: step.target.month, monthLabel: step.target.label, isHistory: step.target.isHistory,
        radius: step.radius,
        ok: false,
        res: null,
        error: '未购买（前面的圆已用完可用次数）'
      })
    }

    queryResults.value = items
    const firstItem = items.find(x => x.ok) || items[0]
    activeRadius.value = firstItem?.radius || 0
    activeMonth.value = firstItem?.month || ''

    await loadQuota()

    // v1.13.259：向父级上报「本次查询已走完」——供场景引导判定第 6 步完成。
    // 🔴 必须用真实结果上报，⛔ 不能以「点开面板」为完成依据。
    // ⚠️ refunded（空数据返还配额）也算完成动作：用户确实走完了流程，卡住他重试没有意义。
    emit('queried')

    const sum = summarizeQueryItems(items)
    // recoveredCount：断线但回查命中的圆（数据真实存在，只是响应丢过）
    // uncertainCount：断线且回查不到（⛔ 不能算失败 —— 失败文案会宣称"未消耗配额"）
    const { okCount, selfCacheCount, otherCacheCount, refundCount, failCount, paidCount, recoveredCount, uncertainCount, cancelledCount } = sum

    if (quotaBlocked) {
      ElMessage.warning(`已取到 ${okCount} 个圆，其余因可用次数不足未购买`)
      await requireQuota(quotaBlocked, { own: quotaInfo.value?.available ?? 0, need: 1 })
    } else if (okCount === 0) {
      // 🔴 接口失败 ≠ 该月无数据 ≠ 断线结果未知（三者下一步动作完全不同）
      const msg = emptyResultMessage({ failCount, refundCount, uncertainCount, cancelledCount })
      if (failCount > 0) ElMessage.error(msg)
      else ElMessage.warning(msg)
    } else {
      // 🔴 v1.13.463：paidCount 里已含「复用别人的缓存」的圆，算"新取数"必须再减掉。
      const freshCount = Math.max(0, paidCount - recoveredCount - otherCacheCount)
      const bits = []
      if (freshCount > 0) bits.push(`新取数 ${freshCount} 个圆`)
      if (recoveredCount > 0) bits.push(`网络中断后已确认 ${recoveredCount} 个（结果已保存）`)
      if (selfCacheCount > 0) bits.push(`我的历史数据 ${selfCacheCount} 个（不再扣费）`)
      if (otherCacheCount > 0) bits.push(`复用已有缓存 ${otherCacheCount} 个（已计费 1 次/个）`)
      if (refundCount > 0) bits.push(`无数据返还 ${refundCount} 个`)
      if (failCount > 0) bits.push(`失败 ${failCount} 个`)
      if (uncertainCount > 0) bits.push(`结果未知 ${uncertainCount} 个（请到履历确认）`)
      if (cancelledCount > 0) bits.push(`已取消 ${cancelledCount} 个（不扣费）`)
      ElMessage.success(`购买完成：${bits.join('，')}`)
    }
  } catch (e) {
    console.error('查询失败:', e)
    // v1.13.217：后端闸门拒绝时按 code 分流 —— 「平台池空」与「账号额度空」给**不同出口**
    const code = e.response?.data?.code
    if (code === QUOTA_REASON.OWN || code === QUOTA_REASON.POOL) {
      await requireQuota(code, {
        own: e.response?.data?.own,
        pool: e.response?.data?.pool,
        need: e.response?.data?.need
      })
    } else if (isUncertainPurchaseError(e)) {
      // 🔴 v1.13.459 / 460：兜底同口径 —— 断线或网关错误（502/503/504）都可能已扣费，
      //   ⛔ 不能说「查询失败」了事
      ElMessage.warning(emptyResultMessage({ uncertainCount: 1 }))
    } else {
      ElMessage.error(e.response?.data?.message || '查询失败')
    }
  } finally {
    isLoading.value = false
    purchaseProgress.value = ''
  }
}

// 格式化结果显示 - 与购买履历保持一致
function formatResultData(data) {
  if (!data) return '<p>暂无数据</p>'
  
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data)
    } catch (e) {
      return '<p>暂无数据</p>'
    }
  }
  
  if (data && data.apiResult) {
    data = data.apiResult
  }
  
  if (!data || typeof data !== 'object') return '<p>暂无数据</p>'
  if (data.error) return `<p style="color:red;">❌ ${data.error}</p>`

  let html = ''
  
  for (const [key, value] of Object.entries(data)) {
    if (key === 'error') continue
    if (excludeServices.includes(key)) continue
    
    const serviceName = getServiceName(key)
    
    // 1001 服务特殊处理
    if (key === '1001' && typeof value === 'object' && !Array.isArray(value)) {
      html += `<div class="detail-result-item">
        ${formatP0SData(value)}
      </div>`
      continue
    }
    
    // 1006 每日人流量及停留时长 - 特殊处理
    if (key === '1006' && typeof value === 'object' && !Array.isArray(value)) {
      const labelMap = {
        'day_avg_visit': '日均到访人次',
        'day_avg_total': '日均全量人次',
        'stay_30': '停留<30分钟',
        'stay_60': '停留30-60分钟',
        'stay_120': '停留1-2小时',
        'stay_240': '停留2-4小时',
        'stay_480': '停留4-8小时'
      };
      let tableHtml = '<table class="data-table"><thead><tr><th>指标</th><th class="num">数值</th></tr></thead><tbody>';
      for (const [k, v] of Object.entries(value)) {
        const label = labelMap[k] || k;
        tableHtml += `<tr><td>${label}</td><td class="num">${(v || 0).toLocaleString()}</td></tr>`;
      }
      tableHtml += '</tbody></table>';
      html += `<div class="detail-result-item">
        <h4>📊 ${serviceName}</h4>
        ${tableHtml}
      </div>`
      continue
    }
    
    // 数组格式数据
    if (Array.isArray(value)) {
      html += `<div class="detail-result-item">
        <h4>📊 ${serviceName}</h4>
        ${formatArrayData(value, key)}
      </div>`
      continue
    }
    
    // 其他服务
    if (typeof value === 'object' && !Array.isArray(value)) {
      html += `<div class="detail-result-item">
        <h4>📊 ${serviceName}</h4>
        ${formatOtherData(value, key)}
      </div>`
    } else if (typeof value === 'number') {
      html += `<div class="result-item-simple">
        <span class="result-label">${serviceName}</span>
        <span class="result-value">${value.toLocaleString()}</span>
      </div>`
    }
  }
  
  return html || '<p>暂无数据</p>'
}

// 排除的服务列表（1003 手机品牌、1008 APP 使用人数、1019 市外来源、1016 兴趣偏好：本面板均不出图/出表）
const excludeServices = ['1016', '1003', '1008', '1019']

// 服务名称映射 —— **一律以《接口调用说明文档 4.1》§1.6 的 (n) 小节标题为准**（§1.5 的表格有笔误，
// 例如把 1012 child 写成「子女预测」，而 §1.6 (12) 的字段是已婚已育/已婚未育/未婚未育 = 人生阶段）。
// ⚠️ v1.13.443 校正：1011 原写「人口婚姻状态」（文档无此指标，实为人口行业，字段 p1~p10 十个行业），
//   1004/1017/1018/1020~1023 也按文档逐条改正；1024/1025 的条目直接删除（编码不存在）。
function getServiceName(code) {
  const names = {
    '1001': '人口基础属性',
    '1002': '上网标签分布 TOP10',
    '1003': '手机品牌分布',
    '1004': 'OD 迁徙路径分析-职住职娱',
    '1005': '每小时段人口流量',
    '1006': '每日人流量及停留时长',
    '1007': '每月到达次数分布',
    '1008': 'APP 使用人数分布',
    '1009': '消费水平（富裕度指数）',
    '1010': '人口教育水平',
    '1011': '人口行业',
    '1012': '人生阶段分布',
    '1013': '综合消费能力预测',
    '1014': '网购能力预测',
    '1015': '资产预测',
    '1017': '个性化标签',
    '1018': '地产标签',
    '1019': '市外来源分布',
    '1020': '职住热力',
    '1021': 'OD 迁徙路径分析-住娱住职',
    '1022': 'OD 迁徙路径分析-访住访职',
    '1023': 'OD 迁徙路径分析-娱住'
  }
  return names[code] || `服务${code}`
}

// 1001服务数据格式化（人口基础属性）
function formatP0SData(data) {
  if (!data || typeof data !== 'object') return '<p>数据格式错误</p>'

  // 统一 1001 解析（大小写不敏感，见 utils/smartsteps1001.js）
  const p = parseP0S1001(data)
  if (!p) return '<p>暂无数据</p>'

  const visitTotal = p.visit
  const grandTotal = p.grand
  // 居住人数 = 居住人口男+女
  const dwellTotal = p.male[1] + p.female[1]
  // 工作人数 = 工作人口男+女
  const workTotal = p.male[2] + p.female[2]

  // P层级（去掉P1/P2，去掉前缀，只显示中文名称）
  const pLevels = [
    ['总人口规模', grandTotal],
    ['外省到访人数', p.out],
    ['娱乐人数', p.entertain],
    ['居住工作重合人数', p.overlap],
  ]

  // 三个大数字
  let html = `<div style="display:flex;gap:10px;margin-bottom:12px;">
    <div style="flex:1;background:#f0f2f5;border-radius:6px;padding:10px;text-align:center;">
      <div style="font-size:22px;font-weight:bold;color:#764ba2;">${visitTotal.toLocaleString()}</div>
      <div style="font-size:11px;color:#999;margin-top:2px;">到访人数</div>
    </div>
    <div style="flex:1;background:#e8f4fd;border-radius:6px;padding:10px;text-align:center;">
      <div style="font-size:22px;font-weight:bold;color: var(--brand-primary);">${dwellTotal.toLocaleString()}</div>
      <div style="font-size:11px;color:#999;margin-top:2px;">居住人数</div>
    </div>
    <div style="flex:1;background:#fce8f3;border-radius:6px;padding:10px;text-align:center;">
      <div style="font-size:22px;font-weight:bold;color:#f56c9e;">${workTotal.toLocaleString()}</div>
      <div style="font-size:11px;color:#999;margin-top:2px;">工作人数</div>
    </div>
  </div>`

  // P层级表格（表头改为"其他人口"）
  html += `<table class="data-table"><thead><tr><th>其他人口</th><th class="num">人数</th></tr></thead><tbody>`
  for (const [label, val] of pLevels) {
    html += `<tr><td>${label}</td><td class="num">${val.toLocaleString()}</td></tr>`
  }
  html += `</tbody></table>`

  // 性别分布
  const maleV = p.male[0]
  const femaleV = p.female[0]
  const maleD = p.male[1]
  const femaleD = p.female[1]
  const maleW = p.male[2]
  const femaleW = p.female[2]
  html += `<div style="font-size:12px;font-weight:bold;color:#666;margin-top:12px;margin-bottom:6px;">性别分布</div>`
  html += `<table class="data-table"><thead><tr><th>性别</th><th class="num">到访</th><th class="num">居住</th><th class="num">工作</th></tr></thead><tbody>`
  html += `<tr><td>男性人数</td><td class="num">${maleV.toLocaleString()}</td><td class="num">${maleD.toLocaleString()}</td><td class="num">${maleW.toLocaleString()}</td></tr>`
  html += `<tr><td>女性人数</td><td class="num">${femaleV.toLocaleString()}</td><td class="num">${femaleD.toLocaleString()}</td><td class="num">${femaleW.toLocaleString()}</td></tr>`
  html += `</tbody></table>`

  // 年龄分布
  html += `<div style="font-size:12px;font-weight:bold;color:#666;margin-top:12px;margin-bottom:6px;">年龄段分布</div>`
  html += `<table class="data-table"><thead><tr><th>年龄段</th><th class="num">到访</th><th class="num">居住</th><th class="num">工作</th></tr></thead><tbody>`
  for (const [label, code] of AGE_GROUPS) {
    const [v0, v1, v2] = p.ages[code] || [0, 0, 0]
    if (v0 + v1 + v2 === 0) continue
    html += `<tr><td>${label}</td><td class="num">${v0.toLocaleString()}</td><td class="num">${v1.toLocaleString()}</td><td class="num">${v2.toLocaleString()}</td></tr>`
  }
  html += `</tbody></table>`

  // 月出账金额（改为三列：到访/居住/工作）
  html += `<div style="font-size:12px;font-weight:bold;color:#666;margin-top:12px;margin-bottom:6px;">月出账金额</div>`
  html += `<table class="data-table"><thead><tr><th>话费区间</th><th class="num">到访</th><th class="num">居住</th><th class="num">工作</th></tr></thead><tbody>`
  for (const [label, suffix] of ARPU_GROUPS) {
    const [v0, v1, v2] = p.arpu[suffix] || [0, 0, 0]
    if (v0 + v1 + v2 === 0) continue
    html += `<tr><td>${label}</td><td class="num">${v0.toLocaleString()}</td><td class="num">${v1.toLocaleString()}</td><td class="num">${v2.toLocaleString()}</td></tr>`
  }
  html += `</tbody></table>`

  return html
}

// 格式化数组数据
function formatArrayData(data, serviceCode) {
  if (!Array.isArray(data) || data.length === 0) return '<p>暂无数据</p>'

  const firstItem = data[0]

  // 1002: 上网标签分布 TOP15（标签/到访/居住/工作）- 按popu_type分组合并
  if (firstItem.popu_type !== undefined && firstItem.tag_value !== undefined) {
    const typeNames = ['到访', '居住', '工作']
    const groups = { '到访': [], '居住': [], '工作': [], '其他': [] }
    
    for (const item of data) {
      if (!item || typeof item !== 'object') continue
      const typeIdx = typeof item.popu_type === 'number' ? item.popu_type : -1
      const type = typeNames[typeIdx] || '其他'
      if (!groups[type]) groups[type] = []
      groups[type].push(item)
    }
    
    // 创建标签到数值的映射
    const tagMap = new Map()
    for (const [type, items] of Object.entries(groups)) {
      if (items.length === 0) continue
      for (const item of items) {
        const tagName = item.tag_name || '-'
        if (!tagMap.has(tagName)) {
          tagMap.set(tagName, { '到访': 0, '居住': 0, '工作': 0 })
        }
        tagMap.get(tagName)[type] = item.tag_value || 0
      }
    }
    
    // 按到访人数降序排序，取前10
    const sortedTags = [...tagMap.entries()].sort((a, b) => b[1]['到访'] - a[1]['到访']).slice(0, 10)
    
    let html = `<table class="data-table"><thead><tr><th>标签</th><th class="num">到访</th><th class="num">居住</th><th class="num">工作</th></tr></thead><tbody>`
    for (const [tagName, values] of sortedTags) {
      html += `<tr><td>${tagName}</td><td class="num">${values['到访'].toLocaleString()}</td><td class="num">${values['居住'].toLocaleString()}</td><td class="num">${values['工作'].toLocaleString()}</td></tr>`
    }
    html += '</tbody></table>'
    return html
  }

  // 1005: 每小时段人口流量（时段/工作日到访/周末到访/工作日全量/周末全量）
  if (firstItem.hour_period !== undefined) {
    const hourMap = {}
    for (const item of data) {
      const h = item.hour_period
      if (!hourMap[h]) {
        hourMap[h] = { workday_visit: 0, weekend_visit: 0, workday_all: 0, weekend_all: 0 }
      }
      // day_type=0 是工作日，day_type=1 是周末
      if (item.day_type === 0) {
        hourMap[h].workday_visit = item.hour_visit
        hourMap[h].workday_all = item.hour_all
      } else {
        hourMap[h].weekend_visit = item.hour_visit
        hourMap[h].weekend_all = item.hour_all
      }
    }
    const sortedHours = Object.keys(hourMap).map(Number).sort((a, b) => a - b)
    let html = `<table class="data-table"><thead><tr><th>时段</th><th class="num">工作日到访人次</th><th class="num">周末到访人次</th><th class="num">工作日全量人次</th><th class="num">周末全量人次</th></tr></thead><tbody>`
    for (const h of sortedHours) {
      const d = hourMap[h]
      html += `<tr><td>${h}:00</td><td class="num">${d.workday_visit.toLocaleString()}</td><td class="num">${d.weekend_visit.toLocaleString()}</td><td class="num">${d.workday_all.toLocaleString()}</td><td class="num">${d.weekend_all.toLocaleString()}</td></tr>`
    }
    html += '</tbody></table>'
    return html
  }

  // 1007: 每月到达次数分布
  // 1006: 每日人流量及停留时长
  if (serviceCode === '1006' && firstItem.date !== undefined) {
    // 计算日均
    const metrics = ['day_visit', 'day_all', 'stay3', 'stay4', 'stay5', 'stay6', 'stay7']
    const avgData = {}
    for (const m of metrics) {
      avgData[m] = data.reduce((sum, item) => sum + (item[m] || 0), 0) / (data.length || 1)
    }
    
    let html = '<div style="margin-bottom:16px;">' +
      '<div style="margin-bottom:16px;">' +
        '<div style="font-size:14px;font-weight:bold;color:#333;margin-bottom:8px;">📈 日均汇总</div>' +
        '<table class="data-table">' +
          '<thead><tr><th>指标</th><th class="num">日均值</th><th class="num">月度累计</th></tr></thead>' +
          '<tbody>' +
            '<tr><td>日均到访人次</td><td class="num">' + Math.round(avgData.day_visit).toLocaleString() + '</td><td class="num">' + Math.round(avgData.day_visit * 31).toLocaleString() + '</td></tr>' +
            '<tr><td>日均全量人次</td><td class="num">' + Math.round(avgData.day_all).toLocaleString() + '</td><td class="num">' + Math.round(avgData.day_all * 31).toLocaleString() + '</td></tr>' +
            '<tr><td>日均停留<30分钟</td><td class="num">' + Math.round(avgData.stay3).toLocaleString() + '</td><td class="num">' + Math.round(avgData.stay3 * 31).toLocaleString() + '</td></tr>' +
            '<tr><td>日均停留30-60分钟</td><td class="num">' + Math.round(avgData.stay4).toLocaleString() + '</td><td class="num">' + Math.round(avgData.stay4 * 31).toLocaleString() + '</td></tr>' +
            '<tr><td>日均停留1-2小时</td><td class="num">' + Math.round(avgData.stay5).toLocaleString() + '</td><td class="num">' + Math.round(avgData.stay5 * 31).toLocaleString() + '</td></tr>' +
            '<tr><td>日均停留2-4小时</td><td class="num">' + Math.round(avgData.stay6).toLocaleString() + '</td><td class="num">' + Math.round(avgData.stay6 * 31).toLocaleString() + '</td></tr>' +
            '<tr><td>日均停留4小时以上</td><td class="num">' + Math.round(avgData.stay7).toLocaleString() + '</td><td class="num">' + Math.round(avgData.stay7 * 31).toLocaleString() + '</td></tr>' +
          '</tbody>' +
        '</table>' +
      '</div>' +
      '<div>' +
        '<div style="font-size:14px;font-weight:bold;color:#333;margin-bottom:8px;">📅 每日明细</div>' +
        '<table class="data-table">' +
          '<thead><tr><th>日期</th><th class="num">到访人次</th><th class="num">全量人次</th><th class="num">停留<30m</th><th class="num">30-60m</th><th class="num">1-2h</th><th class="num">2-4h</th><th class="num">4h+</th></tr></thead>' +
          '<tbody>'
    
    for (const item of data) {
      html += '<tr><td>' + item.date + '</td><td class="num">' + (item.day_visit||0).toLocaleString() + '</td><td class="num">' + (item.day_all||0).toLocaleString() + '</td><td class="num">' + (item.stay3||0).toLocaleString() + '</td><td class="num">' + (item.stay4||0).toLocaleString() + '</td><td class="num">' + (item.stay5||0).toLocaleString() + '</td><td class="num">' + (item.stay6||0).toLocaleString() + '</td><td class="num">' + (item.stay7||0).toLocaleString() + '</td></tr>'
    }
    html += '</tbody></table></div></div>'
    return html
  }

  if (firstItem.reach1 !== undefined) {
    const reachLabels = [
      ['1次', 'reach1'],
      ['2-4次', 'reach2'],
      ['5-10次', 'reach3'],
      ['11-20次', 'reach4'],
      ['20次以上', 'reach5']
    ]
    let html = `<table class="data-table"><thead><tr><th>月驻留次数</th><th class="num">人数</th></tr></thead><tbody>`
    for (const [label, key] of reachLabels) {
      const val = data[key] || 0
      if (val === 0) continue
      html += `<tr><td>${label}</td><td class="num">${val.toLocaleString()}</td></tr>`
    }
    html += '</tbody></table>'
    return html
  }

  // 1009: 消费水平（富裕度指数）- 合并为交叉表（与购买履历保持一致）
  if (firstItem.popu_type !== undefined && firstItem.spendpower !== undefined && firstItem.spendpower_value !== undefined) {
    const typeNames = ['到访', '居住', '工作']
    
    // 创建 spendpower 到数值的映射，按 popu_type 分列
    const spendMap = new Map()
    for (const item of data) {
      if (!item || typeof item !== 'object') continue
      const spendLevel = item.spendpower
      if (!spendMap.has(spendLevel)) {
        spendMap.set(spendLevel, { '到访': 0, '居住': 0, '工作': 0 })
      }
      const typeIdx = typeof item.popu_type === 'number' ? item.popu_type : -1
      const type = typeNames[typeIdx] || '其他'
      if (type !== '其他') {
        spendMap.get(spendLevel)[type] = item.spendpower_value || 0
      }
    }
    
    // 按消费力等级排序
    const sortedSpend = [...spendMap.entries()].sort((a, b) => a[0] - b[0])
    
    // 消费力等级标签
    const spendLabels = {
      1: '消费力指数1（最低）',
      2: '消费力指数2',
      3: '消费力指数3',
      4: '消费力指数4',
      5: '消费力指数5',
      6: '消费力指数6',
      7: '消费力指数7',
      8: '消费力指数8（最高）'
    }
    
    let html = `<table class="data-table"><thead><tr><th>消费力指数</th><th class="num">到访</th><th class="num">居住</th><th class="num">工作</th></tr></thead><tbody>`
    for (const [level, values] of sortedSpend) {
      const label = spendLabels[level] || `消费力指数${level}`
      html += `<tr><td>${label}</td><td class="num">${values['到访'].toLocaleString()}</td><td class="num">${values['居住'].toLocaleString()}</td><td class="num">${values['工作'].toLocaleString()}</td></tr>`
    }
    html += '</tbody></table>'
    return html
  }

  // 1010: 人口教育水平格式 {popu_type, fname, p0, p1, p2, p3, p4} - 合并为交叉表
  if (firstItem.popu_type !== undefined && firstItem.p0 !== undefined && firstItem.fname !== undefined) {
    const typeNames = ['到访', '居住', '工作']
    const pLabels = { 'p0': '高中及以下', 'p1': '大专', 'p2': '本科', 'p3': '硕士', 'p4': '博士' }
    const pKeys = ['p0', 'p1', 'p2', 'p3', 'p4']
    
    // 创建 fname 到数值的映射，按 popu_type 分列
    const eduMap = new Map()
    for (const item of data) {
      if (!item || typeof item !== 'object') continue
      const fname = item.fname || '-'
      if (!eduMap.has(fname)) {
        eduMap.set(fname, { '到访': {}, '居住': {}, '工作': {} })
      }
      const typeIdx = typeof item.popu_type === 'number' ? item.popu_type : -1
      const type = typeNames[typeIdx] || '其他'
      if (type !== '其他') {
        for (const pKey of pKeys) {
          if (item[pKey] !== undefined) {
            eduMap.get(fname)[type][pKey] = item[pKey] || 0
          }
        }
      }
    }
    
    let html = `<table class="data-table"><thead><tr><th>学历</th><th class="num">到访</th><th class="num">居住</th><th class="num">工作</th></tr></thead><tbody>`
    
    // 遍历所有教育等级
    for (const pKey of pKeys) {
      const label = pLabels[pKey] || pKey
      let toVisit = 0, residence = 0, work = 0
      
      // 汇总所有 fname 下的该教育等级数据
      for (const [fname, values] of eduMap) {
        toVisit += values['到访'][pKey] || 0
        residence += values['居住'][pKey] || 0
        work += values['工作'][pKey] || 0
      }
      
      html += `<tr><td>${label}</td><td class="num">${toVisit.toLocaleString()}</td><td class="num">${residence.toLocaleString()}</td><td class="num">${work.toLocaleString()}</td></tr>`
    }
    html += '</tbody></table>'
    return html
  }

  // {popu_type, fname, p1} 三档交叉表（按 fname 分组，到访/居住/工作三列）
  // ⚠️ v1.13.443：这条分支原来是给「1024 人口行业分布」写的，而 1024 是文档里不存在的编码，
  //   真实 1011 人口行业返回的是 p1~p10 十个字段（会走上面的多档分支，不进这里）。
  //   保留本分支是因为它按**数据形状**判定，对「只有 p1 一档 + fname」的返回仍是最合适的版式。
  if (firstItem.popu_type !== undefined && firstItem.p1 !== undefined && firstItem.fname !== undefined && firstItem.p2 === undefined && firstItem.p3 === undefined) {
    const typeNames = ['到访', '居住', '工作']
    
    // 按行业名称分组
    const indMap = new Map()
    for (const item of data) {
      if (!item || typeof item !== 'object') continue
      const fname = item.fname || '-'
      if (!indMap.has(fname)) {
        indMap.set(fname, { '到访': 0, '居住': 0, '工作': 0 })
      }
      const typeIdx = typeof item.popu_type === 'number' ? item.popu_type : -1
      const type = typeNames[typeIdx] || '其他'
      if (type !== '其他' && item.p1 !== undefined) {
        indMap.get(fname)[type] = item.p1
      }
    }
    
    let html = `<table class="data-table"><thead><tr><th>行业</th><th class="num">到访</th><th class="num">居住</th><th class="num">工作</th></tr></thead><tbody>`
    for (const [fname, values] of indMap) {
      html += `<tr><td>${fname}</td><td class="num">${values['到访'].toLocaleString()}</td><td class="num">${values['居住'].toLocaleString()}</td><td class="num">${values['工作'].toLocaleString()}</td></tr>`
    }
    html += '</tbody></table>'
    return html
  }

  // 1012: 人生阶段分布格式 {popu_type, fname, p1, p2, p3} - 合并为交叉表
  if (firstItem.popu_type !== undefined && firstItem.p1 !== undefined && firstItem.p2 !== undefined && firstItem.fname === '人生阶段') {
    const typeNames = ['到访', '居住', '工作']
    const pLabels = { 'p1': '已婚已育', 'p2': '已婚未育', 'p3': '未婚未育' }
    const pKeys = ['p1', 'p2', 'p3']
    
    // 按 popu_type 分列
    const stageMap = { '到访': {}, '居住': {}, '工作': {} }
    for (const item of data) {
      if (!item || typeof item !== 'object') continue
      const typeIdx = typeof item.popu_type === 'number' ? item.popu_type : -1
      const type = typeNames[typeIdx] || '其他'
      if (type !== '其他') {
        for (const pKey of pKeys) {
          stageMap[type][pKey] = item[pKey] || 0
        }
      }
    }
    
    let html = `<table class="data-table"><thead><tr><th>人生阶段</th><th class="num">到访</th><th class="num">居住</th><th class="num">工作</th></tr></thead><tbody>`
    for (const pKey of pKeys) {
      const label = pLabels[pKey] || pKey
      html += `<tr><td>${label}</td><td class="num">${(stageMap['到访'][pKey] || 0).toLocaleString()}</td><td class="num">${(stageMap['居住'][pKey] || 0).toLocaleString()}</td><td class="num">${(stageMap['工作'][pKey] || 0).toLocaleString()}</td></tr>`
    }
    html += '</tbody></table>'
    return html
  }

  // 1013: 综合消费能力预测格式 {popu_type, fname, p1, p2, p3} - 合并为交叉表
  if (firstItem.popu_type !== undefined && firstItem.p1 !== undefined && firstItem.p2 !== undefined && firstItem.p3 !== undefined && firstItem.fname === '综合消费能力预测') {
    const typeNames = ['到访', '居住', '工作']
    const pLabels = { 'p1': '消费水平高', 'p2': '消费水平中', 'p3': '消费水平低' }
    const pKeys = ['p1', 'p2', 'p3']
    
    const levelMap = { '到访': {}, '居住': {}, '工作': {} }
    for (const item of data) {
      if (!item || typeof item !== 'object') continue
      const typeIdx = typeof item.popu_type === 'number' ? item.popu_type : -1
      const type = typeNames[typeIdx] || '其他'
      if (type !== '其他') {
        for (const pKey of pKeys) {
          levelMap[type][pKey] = item[pKey] || 0
        }
      }
    }
    
    let html = `<table class="data-table"><thead><tr><th>消费能力</th><th class="num">到访</th><th class="num">居住</th><th class="num">工作</th></tr></thead><tbody>`
    for (const pKey of pKeys) {
      const label = pLabels[pKey] || pKey
      html += `<tr><td>${label}</td><td class="num">${(levelMap['到访'][pKey] || 0).toLocaleString()}</td><td class="num">${(levelMap['居住'][pKey] || 0).toLocaleString()}</td><td class="num">${(levelMap['工作'][pKey] || 0).toLocaleString()}</td></tr>`
    }
    html += '</tbody></table>'
    return html
  }

  // 1015: 资产预测 - 按fname分组，每组显示概率等级交叉表
  if (firstItem.popu_type !== undefined && firstItem.p1 !== undefined && firstItem.fname !== undefined && data.some(item => ['收入预测', '有车预测', '有房预测'].includes(item.fname))) {
    const typeNames = ['到访', '居住', '工作']
    const pLabels = { 'p1': '高概率', 'p2': '中高概率', 'p3': '中等概率', 'p4': '中低概率', 'p5': '低概率' }
    const pKeys = ['p1', 'p2', 'p3', 'p4', 'p5']
    
    // 按 fname 分组
    const grouped = {}
    for (const item of data) {
      if (!item || typeof item !== 'object') continue
      const fname = item.fname || '-'
      if (!grouped[fname]) grouped[fname] = []
      grouped[fname].push(item)
    }
    
    let html = ''
    for (const [fname, items] of Object.entries(grouped)) {
      html += `<div class="group-header">${fname}</div>`
      
      // 按 popu_type 分列
      const probMap = { '到访': {}, '居住': {}, '工作': {} }
      for (const item of items) {
        const typeIdx = typeof item.popu_type === 'number' ? item.popu_type : -1
        const type = typeNames[typeIdx] || '其他'
        if (type !== '其他') {
          for (const pKey of pKeys) {
            if (item[pKey] !== undefined) {
              probMap[type][pKey] = item[pKey]
            }
          }
        }
      }
      
      html += `<table class="data-table"><thead><tr><th>概率等级</th><th class="num">到访</th><th class="num">居住</th><th class="num">工作</th></tr></thead><tbody>`
      for (const pKey of pKeys) {
        const label = pLabels[pKey] || pKey
        html += `<tr><td>${label}</td><td class="num">${(probMap['到访'][pKey] || 0).toLocaleString()}</td><td class="num">${(probMap['居住'][pKey] || 0).toLocaleString()}</td><td class="num">${(probMap['工作'][pKey] || 0).toLocaleString()}</td></tr>`
      }
      html += '</tbody></table>'
    }
    return html
  }

  // 默认表格
  let html = `<table class="data-table"><thead><tr>`
  const headers = Object.keys(firstItem)
  for (const h of headers) {
    html += `<th>${h}</th>`
  }
  html += `</tr></thead><tbody>`
  
  for (const item of data.slice(0, 20)) {
    html += '<tr>'
    for (const h of headers) {
      const val = item[h]
      const display = typeof val === 'number' ? val.toLocaleString() : (val ?? '-')
      html += `<td class="num">${display}</td>`
    }
    html += '</tr>'
  }
    html += '</tbody></table>'
    return html
  }

// 格式化其他服务数据
function formatOtherData(data, serviceCode) {
  const groups = { '到访': {}, '居住': {}, '工作': {}, '其他': {} }
  
  for (const [key, val] of Object.entries(data)) {
    if (typeof val !== 'number') continue
    const type = getPopTypeLabel(key)
    if (type && groups[type]) {
      groups[type][key] = val
    } else {
      groups['其他'][key] = val
    }
  }
  
  let html = ''
  for (const [type, items] of Object.entries(groups)) {
    if (Object.keys(items).length === 0) continue
    const total = Object.values(items).reduce((a, b) => a + b, 0)
    const sortedItems = Object.entries(items).sort((a, b) => a[0].localeCompare(b[0]))
    
    html += `<div class="pop-group">
      <div class="group-header">${type}人口 <span class="group-total">${total.toLocaleString()}</span></div>
      <table class="data-table"><thead><tr><th>指标名称</th><th>数值</th></tr></thead><tbody>`
    for (const [key, val] of sortedItems) {
      const label = getFieldLabel(serviceCode, key)
      html += `<tr><td>${label}</td><td class="num">${val.toLocaleString()}</td></tr>`
    }
    html += '</tbody></table></div>'
  }
  return html
}

// 获取人群类型标签
function getPopTypeLabel(key) {
  const suffix = key.slice(-1)
  const map = { '0': '到访', '1': '居住', '2': '工作' }
  return map[suffix]
}

// 获取字段中文标签
function getFieldLabel(serviceCode, key) {
  const baseLabels = {
    's0': '未知年龄', 's1': '儿童/青少年', 's2': '青年', 's3': '中年', 's4': '老年', 's5': '学生', 's6': '家庭', 's7': '商务',
    'm0': '未知性别', 'm1': '男性', 'm2': '女性',
    'pop_dwell': '居住人口', 'pop_work': '工作人口', 'visit_count': '到访人次'
  }
  return baseLabels[key] || key
}

function formatValue(value) {
  if (value === null || value === undefined) return '-'
  if (typeof value === 'number') return value.toLocaleString()
  return String(value)
}

// 关闭
function close() {
  stopSelectLocation()
  if (tempMarker && props.map) {
    props.map.removeLayer(tempMarker)
    tempMarker = null
  }
  emit('update:visible', false)
}

// 监听visible变化
watch(() => props.visible, (newVal) => {
  if (!newVal) {
    stopSelectLocation()
  } else {
    // 每次打开时刷新配额
    loadQuota()
  }
})

// 生命周期
onMounted(() => {
  loadAvailableMonths()
  loadQuota()
})

onUnmounted(() => {
  stopSelectLocation()
  if (tempMarker && props.map) {
    props.map.removeLayer(tempMarker)
  }
  stopPanelDrag()
})
</script>

<style scoped>
.smartsteps-panel {
  /* v1.13.367：位置从内联 computed 搬到 CSS —— 否则内联 right:570px 会赢过下面的
     @media，窄屏（390px）下这张 340px 宽的面板左沿跑到 -520px，整张看不见。 */
  position: absolute;
  top: 10px;
  right: 570px;
  width: 340px;
  max-height: 80vh;
  background: #fff;
  border-radius: 8px;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.15);
  z-index: 1001;
  overflow: hidden;
}

/* 窄屏（≤900px，v1.13.367）：铺满宽度，压在竖排面板之上（它是表单，需要完整的宽度）。
   top 取堆叠区首位并清掉桌面用的 right 偏移。 */
@media (max-width: 900px) {
  .smartsteps-panel {
    top: var(--narrow-stack-top, 64px);
    left: 8px;
    right: 8px;
    width: auto;
    max-height: calc(100vh - 80px);
    z-index: 1006;
  }
}

.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 15px;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  color: white;
}

.panel-title {
  font-weight: bold;
  font-size: 14px;
}

.close-btn {
  background: none;
  border: none;
  color: white;
  font-size: 20px;
  cursor: pointer;
  padding: 0;
  line-height: 1;
}

.panel-content {
  padding: 15px;
  max-height: calc(80vh - 50px);
  overflow-y: auto;
}

.step-section {
  margin-bottom: 15px;
  padding-bottom: 15px;
  border-bottom: 1px solid #eee;
}

.step-title {
  font-weight: bold;
  color: #333;
  margin-bottom: 8px;
}

.step-hint {
  font-size: 12px;
  color: #999;
  margin-bottom: 8px;
}

.center-info {
  font-size: 12px;
  color: #666;
  margin-bottom: 8px;
  padding: 6px 10px;
  background: #f5f5f5;
  border-radius: 4px;
}

.radius-unit {
  margin-left: 8px;
  color: #999;
  font-size: 12px;
}

.query-info {
  font-size: 12px;
  color: #666;
  margin-top: 8px;
}

.query-info-tip {
  display: block;
  margin-top: 4px;
  color: #646a73;
}

/* 剩余次数显示 */
.quota-display {
  display: flex;
  align-items: baseline;
  gap: 4px;
  padding: 10px 0;
}

.quota-number {
  font-size: 32px;
  font-weight: bold;
  color: #764ba2;
}

.quota-label {
  font-size: 14px;
  color: #666;
}

.action-section {
  margin-top: 15px;
}

.purchase-btn {
  width: 100%;
  height: 40px;
  font-size: 15px;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  border: none;
}

.purchase-btn:hover:not(:disabled) {
  background: linear-gradient(135deg, #5a6fd6 0%, #6a4190 100%);
}

.purchase-btn:disabled {
  background: #dcdfe6 !important;
  border-color: #dcdfe6 !important;
  color: #999 !important;
  cursor: not-allowed;
  opacity: 1 !important;
}

.purchase-hint {
  margin-top: 8px;
  font-size: 12px;
  color: #e6a23c;
  text-align: center;
}

.result-section {
  margin-top: 15px;
  padding: 10px;
  background: #f9f9f9;
  border-radius: 4px;
}

.result-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
}

.result-title {
  font-weight: bold;
}

.clear-result {
  background: none;
  border: none;
  color: #999;
  cursor: pointer;
  font-size: 12px;
}

/* 多圆结果按半径切换（v1.13.410）。面板只有 340px 宽 ⇒ 按钮组必须可换行，
   否则 4 个「0.50 公里」会横向溢出、被 .panel-content 的 overflow-y 裁掉右半边。 */
.result-radius-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}

.result-radius-label {
  font-size: 12px;
  color: #646a73;
}

.result-radius-bar :deep(.el-radio-group) {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* EP 的 radio-button 靠「相邻按钮消左边框 + 只给首尾圆角」拼成一条，
   换行后就断成两段、首尾圆角对不上 ⇒ 这里改成每个按钮各自独立圆角。 */
.result-radius-bar :deep(.el-radio-button__inner) {
  border: 1px solid var(--el-border-color);
  border-radius: 4px;
}

.result-radius-bar :deep(.el-radio-button.is-active .el-radio-button__inner) {
  border-color: var(--el-color-primary);
}

/* 单圆失败 / 无数据 / 命中缓存 的说明行 */
.result-note {
  font-size: 12px;
  color: #646a73;
  line-height: 1.7;
  margin-top: 8px;
}

.result-note-error {
  color: #f56c6c;
}

.result-data {
  font-size: 13px;
}

.result-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.result-item {
  display: flex;
  justify-content: space-between;
  padding: 8px;
  background: white;
  border-radius: 4px;
  border: 1px solid #eee;
}

.result-label {
  color: #666;
}

.result-value {
  font-weight: bold;
  color: #333;
}

/* 确认对话框 */
.confirm-content {
  padding: 10px 0;
}

.confirm-content p {
  margin-bottom: 10px;
  color: #666;
}

.confirm-content ul {
  list-style: none;
  padding: 0;
  margin: 0;
}

.confirm-content li {
  padding: 8px 0;
  border-bottom: 1px solid #eee;
}

.confirm-content li:last-child {
  border-bottom: none;
}

/* 缓存说明：与门店弹窗同一条口径（/query 命中 smartsteps_cache ⇒ 不扣费、不写 purchases） */
.confirm-content li.confirm-note {
  color: #646a73;
  font-size: 12px;
  line-height: 1.7;
}

/* 结果详情样式 - 与购买履历一致 */
.detail-result-item {
  margin-bottom: 15px;
  padding: 10px;
  background: white;
  border-radius: 4px;
}

.detail-result-item h4 {
  margin: 0 0 10px 0;
  font-size: 13px;
  color: #764ba2;
}

.result-item-simple {
  display: flex;
  justify-content: space-between;
  padding: 8px;
  background: white;
  border-radius: 4px;
  border: 1px solid #eee;
  margin-bottom: 5px;
}

.pop-group {
  margin-bottom: 10px;
}

.group-header {
  font-size: 12px;
  color: #666;
  margin-bottom: 5px;
  display: flex;
  justify-content: space-between;
}

.group-total {
  font-weight: bold;
  color: #764ba2;
}

/* 数据表格样式 */
.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  margin-top: 5px;
}

.data-table th,
.data-table td {
  padding: 6px 8px;
  text-align: left;
  border: 1px solid #ebeef5;
}

.data-table th {
  background: #f5f7fa;
  color: var(--text-regular);
  font-weight: 600;
}

.data-table tbody tr:hover {
  background: #f5f7fa;
}

.data-table .num {
  text-align: right;
  font-family: 'Monaco', 'Menlo', monospace;
}
</style>
