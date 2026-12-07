<template>
  <el-dialog
    v-model="dialogVisible"
    title="联通人口数据｜批量"
    width="550px"
    draggable
    @close="onClose"
  >
    <div class="store-list" v-if="localStores.length > 0">
      <div class="store-list-header">已选门店（{{ localStores.length }}家）</div>
      <div class="store-names">
        <el-tag
          v-for="s in localStores"
          :key="s.id"
          size="small"
          class="store-tag"
          closable
          @close="removeStore(s.id)"
        >{{ s.name }}</el-tag>
      </div>
    </div>

    <el-form :model="queryForm" label-width="80px" size="small" style="margin-top: 15px;">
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
      <el-form-item label="数据年月">
        <el-select v-model="queryForm.cityMonth" placeholder="选择月份" style="width: 100%;">
          <el-option
            v-for="month in availableMonths"
            :key="month.value"
            :label="month.label"
            :value="month.value"
          />
        </el-select>
      </el-form-item>
    </el-form>

    <div class="query-info">
      <span>单位: 公里 ｜ 半径范围: 0.32~5 公里 ｜ 数据月份以联通已产出月份为准（通常滞后1~2个月）</span>
      <!-- v1.13.447：批量与门店/自由圈选同口径（一圆一次）。
           上界原是 10 公里 —— 但后端面积校验 0.3~80 km² ⇒ 半径上限 5.046km，
           选 6~10 公里的圆一律 400；而下限靠 el-input-number 挡，前端原先没有任何面积预校验。 -->
      <span class="query-info-tip">每家店按填写的每个半径各买 1 次（一圆一次、各扣 1 次）；不需要的框请留空或填 0</span>
    </div>

    <div class="quota-section">
      <div class="quota-label">剩余次数</div>
      <div class="quota-display" v-if="quotaInfo">
        <span class="quota-number">{{ quotaInfo.available }}</span>
        <span class="quota-label">次</span>
      </div>
      <div class="quota-display" v-else>
        <span class="quota-number">-</span>
        <span class="quota-label">次</span>
      </div>
      <!-- v1.13.217：配额不足时的统一引导。⚠️ 「购买」按钮是 `:disabled="!canQuery"`，
           而 canQuery 含 `available > 0` ⇒ 配额为 0 时按钮会被**静默禁用**，
           原先只写在 handler 里的提示**根本显示不出来** ⇒ 必须在此处内联给出出路。 -->
      <div
        v-if="quotaInfo && quotaInfo.available <= 0"
        style="color: #f56c6c; font-size: 12px; margin-top: 6px; line-height: 1.7;"
      >{{ QUOTA_INLINE.prefix }}<el-button type="primary" link size="small" @click="onQuotaShortage">{{ QUOTA_INLINE.action }}</el-button>{{ QUOTA_INLINE.suffix }}</div>
    </div>

    <!-- 🔴 v1.13.459：断线对账要等 8 秒（后端事务常常 15 秒级才提交）。
         不给文案 ⇒ 用户以为卡住，关弹窗再点一次购买 = 双倍扣费。 -->
    <div v-if="recovering" class="recovery-tip" role="status">
      <el-icon class="is-loading recovery-tip-icon"><Loading /></el-icon>
      <span>{{ recoveryProgressText() }}</span>
    </div>

    <template #footer>
      <el-button
        v-if="exportAvailable"
        type="success"
        :loading="exporting"
        @click="exportExcel"
      >
        <el-icon style="margin-right: 4px;"><Download /></el-icon>导出合并 Excel
      </el-button>
      <el-button @click="dialogVisible = false">取消</el-button>
      <el-button 
        type="primary" 
        @click="handlePurchase"
        :disabled="!canQuery || isLoading"
        :loading="isLoading"
      >
        {{ recovering ? '核对中…' : (isLoading ? '查询中...' : '购买') }}
      </el-button>
    </template>
  </el-dialog>

  <!-- 确认对话框 -->
  <el-dialog
    v-model="showConfirm"
    title="确认订单"
    width="450px"
  >
    <div class="confirm-content">
      <p>您即将为 <strong>{{ localStores.length }}</strong> 家门店批量购买联通人口数据：</p>
      <ul>
        <li><strong>门店数:</strong> {{ localStores.length }}家</li>
        <li><strong>查询半径:</strong> {{ getRadiiDisplay() }}</li>
        <li><strong>数据年月:</strong> {{ selectedMonthLabel }}</li>
        <li><strong>预计消耗:</strong> {{ getTotalQuota() }}次（{{ localStores.length }}家 × {{ getQuotaPerStore() }}个半径）</li>
      </ul>
    </div>
    <template #footer>
      <el-button @click="showConfirm = false">取消</el-button>
      <el-button type="primary" @click="executeBatchQuery" :loading="isLoading">
        确认购买
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref, computed, watch, nextTick } from 'vue'
import { ElMessage } from 'element-plus'
import { Download, Loading } from '@element-plus/icons-vue'
import axios from 'axios'
import { fetchAvailableMonths } from '@/utils/smartstepsMonths'
// 🔴 v1.13.437：三态判定统一（原先把「接口失败」和「该月无数据」都算成 failCount，
//   最后提示"所选月份数据全部为空"—— 接口挂了却说是没数据）
import { classifyQueryResponse } from '@/utils/smartstepsResult'
import { isUncertainPurchaseError, reconcileUncertain, recoveryProgressText, RECOVERY_TOTAL_WAIT_MS } from '@/utils/purchaseRecovery'
import { requireQuota, QUOTA_REASON, QUOTA_INLINE } from '@/utils/quotaContact'

const props = defineProps({
  visible: Boolean,
  stores: { type: Array, default: () => [] }
})

const emit = defineEmits(['update:visible', 'close'])

const dialogVisible = computed({
  get: () => props.visible,
  set: (val) => emit('update:visible', val)
})

const queryForm = ref({ radius1: 1, radius2: 0, radius3: 0, cityMonth: '' })
const localStores = ref([])
// 从props同步门店列表，开启时拷贝一份用于本地编辑
watch(() => props.stores, (val) => {
  localStores.value = [...val]
}, { immediate: true })

function removeStore(id) {
  localStores.value = localStores.value.filter(s => s.id !== id)
}
const availableMonths = ref([])
const quotaInfo = ref(null)
const isLoading = ref(false)
// 🔴 v1.13.459：断线后回查履历时置 true —— 这 8 秒界面必须明说在核对，
//   否则用户以为卡死 → 关弹窗重点购买 → 双倍扣费。
const recovering = ref(false)
const showConfirm = ref(false)
const exportAvailable = ref(false)   // 本次批量购买成功后开放导出
const exporting = ref(false)
const exportPayload = ref(null)      // 快照：导出时精确对应本次购买组合（防表单被改）

// 计算属性
const canQuery = computed(() => {
  const hasRadius = queryForm.value.radius1 > 0 || queryForm.value.radius2 > 0 || queryForm.value.radius3 > 0
  return hasRadius && queryForm.value.cityMonth && quotaInfo.value?.available > 0
})

const selectedMonthLabel = computed(() => {
  const month = availableMonths.value.find(m => m.value === queryForm.value.cityMonth)
  return month ? month.label : ''
})

function getQuotaPerStore() {
  let count = 0
  if (queryForm.value.radius1 > 0) count++
  if (queryForm.value.radius2 > 0) count++
  if (queryForm.value.radius3 > 0) count++
  return count
}

function getTotalQuota() {
  return getQuotaPerStore() * localStores.value.length
}

function getRadiiDisplay() {
  const radii = []
  if (queryForm.value.radius1 > 0) radii.push(`${queryForm.value.radius1}公里`)
  if (queryForm.value.radius2 > 0) radii.push(`${queryForm.value.radius2}公里`)
  if (queryForm.value.radius3 > 0) radii.push(`${queryForm.value.radius3}公里`)
  return radii.length > 0 ? radii.join(', ') : '无'
}

function getRadiiInMeters() {
  const radii = []
  if (queryForm.value.radius1 > 0) radii.push(Math.round(queryForm.value.radius1 * 1000))
  if (queryForm.value.radius2 > 0) radii.push(Math.round(queryForm.value.radius2 * 1000))
  if (queryForm.value.radius3 > 0) radii.push(Math.round(queryForm.value.radius3 * 1000))
  return radii
}

// 加载可选月份（优先取联通 getCityMonth 实测可用月份，失败降级本地最近两月）
async function loadAvailableMonths() {
  availableMonths.value = await fetchAvailableMonths()
  if (availableMonths.value.length > 0) queryForm.value.cityMonth = availableMonths.value[0].value
}

async function loadQuota() {
  try {
    const res = await axios.get('/api/purchase/quota')
    quotaInfo.value = res.data
  } catch (e) {
    quotaInfo.value = { total: 0, used: 0, available: 0 }
  }
}

/** 配额不足的行内入口：走统一引导（v1.13.217 —— 文案与联系方式收敛到 utils/quotaContact.js） */
function onQuotaShortage() {
  requireQuota(QUOTA_REASON.OWN, { own: quotaInfo.value?.available ?? 0, need: getTotalQuota() || 1 })
}

// 点击购买：先检查配额，再弹出确认
async function handlePurchase() {
  const total = getTotalQuota()
  if (!quotaInfo.value || quotaInfo.value.available < total) {
    await requireQuota(QUOTA_REASON.OWN, { own: quotaInfo.value?.available ?? 0, need: total || 1 })
    return
  }
  showConfirm.value = true
}

// 按门店×半径逐次请求，每次1个半径，确保购买履历中每条记录对应一个半径
async function executeBatchQuery() {
  showConfirm.value = false
  isLoading.value = true

  try {
    const radii = getRadiiInMeters()
    let successCount = 0
    let selfCacheCount = 0  // v1.13.463：命中**自己**的历史数据（0 扣费）
    let otherCacheCount = 0 // v1.13.463：复用别人的缓存（照扣 1 次，没打上游）
    let emptyCount = 0      // 该月无数据（已返还配额）
    let apiFailCount = 0    // 接口失败（有 response 的业务失败，未扣配额）
    let recoveredCount = 0  // 断线但回查命中（数据在库里，只是响应丢过）
    let uncertainCount = 0  // 断线且回查不到（⛔ 不算接口失败 —— 那会宣称"未消耗配额"）
    const pendingRecovery = []   // 断线项：循环结束后一次性对账

    for (const store of localStores.value) {
      for (const r of radii) {
        try {
          const res = await axios.post('/api/smartsteps/query', {
            centerLng: store.longitude,
            centerLat: store.latitude,
            radius: r,
            radii: [r],
            services: ['1001','1003','1005','1006','1007','1008','1009','1010','1011','1012','1013','1014','1015','1019'],
            cityMonth: queryForm.value.cityMonth,
            quotaUsed: 1,
            storeName: store.name,
            storeType: store.store_type || '已开业'
          })
          const cls = classifyQueryResponse(res.data)
          if (cls.apiFailed) {
            console.log(`[批量购买] ${store.name} 半径${r}m: 接口失败（未扣配额）`, cls.detail)
            apiFailCount++
          } else if (cls.refunded) {
            console.log(`[批量购买] ${store.name} 半径${r}m: 暂无数据（已返还配额）`)
            emptyCount++
          } else {
            // v1.13.463：0 扣费只有「命中自己的历史数据」；复用别人的缓存照样扣了 1 次
            if (res.data?.fromCache) selfCacheCount++
            else if (res.data?.cacheOwner === 'other') otherCacheCount++
            successCount++
          }
        } catch (e) {
          console.error(`[批量购买] ${store.name} 半径${r}m 失败:`, e)
          // 🔴 v1.13.459：断线（无 response）≠ 接口失败。后端可能已扣费并落库，
          //   这里只记账，**循环结束后统一回查一次**（逐项等 8 秒会把批量拖死）。
          // 🔴 v1.13.459 / 460：断线（无 response）与网关错误（502/503/504）都不能断言失败 ——
          //   后端可能已提交并扣费。这里只记账，**循环结束后统一回查一次**（逐项等会把批量拖死）。
          if (isUncertainPurchaseError(e)) {
            pendingRecovery.push({ index: pendingRecovery.length, storeName: store.name, radius: r })
            continue
          }
          apiFailCount++
        }
      }
    }

    // ── 断线对账（只读）──────────────────────────────────────────────
    // 后端事务常在断线后 15 秒级才提交 ⇒ 等**累计时长**（460：16 秒）再取一次履历，
    // 按「店名+半径+账期」认领。⛔ 绝不再发 POST /query（二次下单）。
    if (pendingRecovery.length > 0) {
      recovering.value = true
      try {
        await new Promise((resolve) => setTimeout(resolve, RECOVERY_TOTAL_WAIT_MS))
        const hist = await axios.get('/api/purchase/history')
        const { hits, misses } = reconcileUncertain(pendingRecovery, hist.data?.purchases || [], {
          cityMonth: queryForm.value.cityMonth
        })
        recoveredCount = hits.length
        successCount += hits.length
        uncertainCount = misses.length
      } catch (err) {
        console.warn('[批量购买] 断线对账失败（按未知处理）:', err)
        uncertainCount = pendingRecovery.length
      } finally {
        recovering.value = false
      }
    }

    if (uncertainCount > 0) {
      // 🔴 v1.13.459：断线未确认的项**可能已经扣费**，⛔ 绝不能断言"没花钱"
      const bits = []
      if (successCount > 0) bits.push(`成功 ${successCount} 次`)
      if (recoveredCount > 0) bits.push(`其中 ${recoveredCount} 次网络中断后已确认（结果已保存）`)
      bits.push(`${uncertainCount} 次结果未知（服务端可能已生成并扣费，请先到「我的账号·购买履历」确认，勿重复下单）`)
      if (emptyCount > 0) bits.push(`无数据 ${emptyCount} 次（已返还）`)
      if (apiFailCount > 0) bits.push(`接口异常 ${apiFailCount} 次（未扣配额）`)
      ElMessage.warning(`批量购买结果待确认：${bits.join('，')}`)
      loadQuota()
      if (successCount > 0) {
        exportPayload.value = {
          stores: localStores.value.map(s => ({ name: s.name, lng: s.longitude, lat: s.latitude })),
          radii: radii,
          cityMonth: queryForm.value.cityMonth
        }
        exportAvailable.value = true
      }
    } else if (successCount > 0) {
      const bits = [`成功 ${successCount} 次`]
      const freshCount = Math.max(0, successCount - recoveredCount - selfCacheCount - otherCacheCount)
      if (freshCount > 0) bits.push(`其中新取数 ${freshCount} 次`)
      if (selfCacheCount > 0) bits.push(`我的历史数据 ${selfCacheCount} 次（不再扣费）`)
      if (otherCacheCount > 0) bits.push(`复用已有缓存 ${otherCacheCount} 次（已计费 1 次/次）`)
      if (recoveredCount > 0) bits.push(`网络中断后已确认 ${recoveredCount} 次`)
      if (emptyCount > 0) bits.push(`无数据 ${emptyCount} 次（不消耗配额）`)
      if (apiFailCount > 0) bits.push(`接口失败 ${apiFailCount} 次（未扣配额）`)
      ElMessage.success(`批量查询完成：${bits.join('，')}`)
      loadQuota()
      // 快照本次组合 → 开放「导出合并 Excel」
      exportPayload.value = {
        stores: localStores.value.map(s => ({ name: s.name, lng: s.longitude, lat: s.latitude })),
        radii: radii,
        cityMonth: queryForm.value.cityMonth
      }
      exportAvailable.value = true
    } else if (apiFailCount > 0) {
      // 🔴 接口异常必须报错让人重试，⛔ 不能说成"数据全部为空"
      ElMessage.error(emptyCount > 0
        ? `批量查询失败：${apiFailCount} 次接口异常（未扣配额）、${emptyCount} 次无数据（已返还），请稍后重试`
        : `批量查询失败：${apiFailCount} 次接口异常，未消耗配额，请稍后重试`)
      loadQuota()
    } else if (emptyCount > 0) {
      ElMessage.warning('批量查询完成，所选月份数据全部为空，配额已全部返还')
      loadQuota()
    } else {
      ElMessage.error('全部查询失败')
    }
  } catch (e) {
    ElMessage.error('批量查询失败: ' + e.message)
  } finally {
    isLoading.value = false
    recovering.value = false
  }
}

// 导出合并 Excel：把本次批量购买的每个「门店×半径」购买履历渲染成一张 xlsx（内容=查询结果详情页）
// 数据源为已购买履历（purchases.result_data），不重复调用联通 API、不消耗配额
async function exportExcel() {
  if (!exportPayload.value) return
  exporting.value = true
  try {
    const payload = exportPayload.value
    const res = await axios.post('/api/purchase/export-merged', payload, { responseType: 'blob', timeout: 120000 })
    const fileName = `批量购买_${payload.cityMonth}_${payload.stores.length}店${payload.radii.length}半径.xlsx`
    const url = URL.createObjectURL(res.data)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    ElMessage.success(`已导出 ${fileName}（含 ${payload.stores.length * payload.radii.length} 个门店×半径组合）`)
  } catch (e) {
    ElMessage.error('导出失败: ' + (e.response?.data?.message || e.message))
  } finally {
    exporting.value = false
  }
}

function onClose() {
  exportAvailable.value = false
  exportPayload.value = null
  emit('close')
}

watch(() => props.visible, (val) => {
  if (val) {
    nextTick(() => {
      loadAvailableMonths()
      loadQuota()
    })
  }
}, { immediate: true })
</script>

<style scoped>
.store-list {
  padding: 10px 15px;
  background: #f5f7fa;
  border-radius: 4px;
  margin-bottom: 10px;
}
.store-list-header {
  font-size: 13px;
  color: #666;
  margin-bottom: 8px;
}
.store-names {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.store-tag {
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.query-info {
  font-size: 12px;
  color: #666;
  margin-bottom: 15px;
}
.query-info-tip {
  display: block;
  margin-top: 4px;
  color: #646a73;
}
.quota-section {
  padding: 10px 0;
  border-top: 1px solid #eee;
}
.quota-label {
  font-size: 13px;
  color: #666;
  margin-bottom: 4px;
}
.quota-number {
  font-size: 28px;
  font-weight: bold;
  color: var(--brand-primary);
}
.quota-display .quota-label {
  font-size: 14px;
  color: #999;
  margin-left: 4px;
}
/* v1.13.459：核对期间的可见提示（8 秒级等待，不能只有 spinner） */
.recovery-tip {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 12px;
  padding: 8px 10px;
  background: var(--el-color-primary-light-9);
  border: 1px solid var(--el-color-primary-light-7);
  border-left: 3px solid var(--brand-primary);
  border-radius: 4px;
  color: #333;
  font-size: 12px;
  line-height: 1.6;
}
.recovery-tip-icon {
  flex-shrink: 0;
  font-size: 14px;
  color: var(--brand-primary);
}
.confirm-content ul {
  padding-left: 20px;
  line-height: 2;
}
</style>
