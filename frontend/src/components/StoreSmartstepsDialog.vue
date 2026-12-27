<template>
  <el-dialog
    v-model="dialogVisible"
    title="联通人口数据"
    width="500px"
    draggable
    @close="onClose"
  >
    <div class="store-info" v-if="storeInfo">
      <div class="store-name-row">
        <span class="store-name">{{ storeInfo.name }}</span>
        <span v-if="storePurchases.length > 0" class="has-history" role="img" aria-label="该门店有购买记录" title="该门店有购买记录">⭐</span>
      </div>
      <div class="store-position">
        位置: {{ storeInfo.latitude.toFixed(6) }}, {{ storeInfo.longitude.toFixed(6) }}
      </div>
    </div>

    <!-- 已购报表按钮 -->
    <div v-if="storePurchases.length > 0" class="history-section">
      <el-button type="warning" size="small" @click="showHistoryDialog">
        <AppIcon class="icon-text"><Tickets /></AppIcon>已购报表 ({{ storePurchases.length }})
      </el-button>
    </div>
    <div v-else class="history-section">
      <span class="no-history">该门店暂无购买记录</span>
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
        <div v-if="!isLiveMonthSelected && !isHistoryMonth" style="color: var(--text-secondary); font-size: 12px; margin-top: 4px; line-height: 1.5;">
          数据年月与过往年月至少选择一项（可只买其中一个月）
        </div>
      </el-form-item>
      <!-- v1.13.531：过往年月单独下拉（仅该门店该半径确有库存时显示）；可与数据年月同时选，一次下单买两个月 -->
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
      <!-- v1.13.530：附近其它半径档另有历史库存的提示（历史月按同半径严格匹配，当前半径选不到时告知怎么选） -->
      <div v-if="otherRadiusOffers.length" class="history-offer-hint" style="color: var(--text-secondary); font-size: 12px; margin: 0 0 12px 0; line-height: 1.6;">
        附近其它半径档另有历史库存：
        <span v-for="(m, idx) in otherRadiusOffers" :key="m.value">{{ idx ? '；' : '' }}{{ m.label }}（{{ formatOfferRadii(m.radii) }}档）</span>
        —— 将对应半径框填为该数值即可选择购买（其它不需要的半径请填 0）。
      </div>
    </el-form>

    <div class="query-info">
      <span>单位: 公里 ｜ 半径范围: 0.32~5 公里 ｜ 数据月份以联通已产出月份为准（通常滞后1~2个月）</span>
      <!-- v1.13.409：4 个框各对应一个圆，填几个就买几个（一圆一次、各扣 1 次）。
           老文案是 408 的「只查第一个非 0 的半径」—— 那时后端一次只发一个圆，
           后来改成前端逐圆下单（与 BatchSmartstepsDialog 同一套路），必须同步改口。 -->
      <span class="query-info-tip">填几个半径就买几个圆（一圆一次、各扣 1 次）；不需要的框请留空或填 0</span>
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
      <!-- v1.13.217：配额不足时的统一引导。⚠️ 「查询」按钮是 `:disabled="!canQuery"`，
           而 canQuery 含 `available > 0` ⇒ 配额为 0 时按钮会被**静默禁用**，
           原先只写在 handler 里的提示**根本显示不出来** ⇒ 必须在此处内联给出出路。 -->
      <div
        v-if="quotaInfo && getQuotaToUse() > 0 && quotaInfo.available <= 0"
        style="color: #f56c6c; font-size: 12px; margin-top: 6px; line-height: 1.7;"
      >{{ QUOTA_INLINE.prefix }}<el-button type="primary" link size="small" @click="onQuotaShortage">{{ QUOTA_INLINE.action }}</el-button>{{ QUOTA_INLINE.suffix }}</div>
      <!-- v1.13.409：有次数但**不够买满当前填的圆数**时，按钮同样会被静默禁用
           （canQuery 要求 available ≥ 圆数）⇒ 必须说清「差几次、怎么减」，否则用户只会看到一个灰按钮。 -->
      <div
        v-else-if="quotaInfo && quotaInfo.available < getQuotaToUse()"
        style="color: #e6a23c; font-size: 12px; margin-top: 6px; line-height: 1.7;"
      >本次需扣 {{ getQuotaToUse() }} 次（{{ quotaNeedDetail }}），当前只剩 {{ quotaInfo.available }} 次 —— 请减少半径框，或<el-button type="primary" link size="small" @click="onQuotaShortage">补充次数</el-button></div>
    </div>

    <!-- 查询结果对话框 -->
    <el-dialog
      v-model="showQueryResultDialog"
      :title="`${storeInfo?.name || ''} - 查询结果`"
      width="800px"
      draggable
      append-to-body
      class="query-result-dialog"
    >
      <template #header>
        <span>{{ storeInfo?.name || '' }} - 查询结果</span>
        <span style="float:right;margin-right:28px;">
          <el-button type="success" size="small" :loading="exportingExcel" :disabled="!queryPurchaseId" @click="handleExportExcelResult" style="margin-right:8px;">
            <AppIcon class="icon-text"><Document /></AppIcon>导出Excel
          </el-button>
          <el-button type="danger" size="small" :loading="exportingPdf" :disabled="!queryPurchaseId" @click="handleExportPDFResult">
            <AppIcon class="icon-text"><DocumentCopy /></AppIcon>PDF报表
          </el-button>
        </span>
      </template>
      <div v-if="resultMonthOptions.length > 1" class="result-radius-bar">
        <span class="result-radius-label">数据年月：</span>
        <el-radio-group v-model="activeMonth" size="small" @change="onResultMonthChange">
          <el-radio-button
            v-for="opt in resultMonthOptions"
            :key="opt.month"
            :value="opt.month"
          >
            {{ opt.label }}
          </el-radio-button>
        </el-radio-group>
      </div>
      <div v-if="queryResults.length > 1" class="result-radius-bar">
        <span class="result-radius-label">查询半径：</span>
        <el-radio-group v-model="activeRadius" size="small">
          <el-radio-button
            v-for="item in resultRadiusOptions"
            :key="item.month + '|' + item.radius"
            :value="item.radius"
          >
            {{ (item.radius / 1000).toFixed(2) }} 公里{{ item.ok ? '' : '（未取到）' }}
          </el-radio-button>
        </el-radio-group>
        <span class="result-radius-hint">导出 / PDF 只导当前选中的月份与半径</span>
      </div>
      <div v-if="activeResult" class="result-dialog-content">
        <div v-if="activeResult.error" class="no-result">
          <p>该半径取数失败：{{ activeResult.error }}</p>
        </div>
        <div v-else-if="activeResult.res && activeResult.res.refunded" class="no-result">
          <p>该半径所选月份暂无数据，配额已返还</p>
        </div>
        <div v-else class="result-dialog-data" v-html="sanitizeHtml(formatResult(activeResult.res))"></div>
      </div>
      <div v-else class="no-result">
        <p>暂无查询结果</p>
      </div>
      <template #footer>
        <el-button @click="showQueryResultDialog = false">关闭</el-button>
      </template>
    </el-dialog>

    <template #footer>
      <el-button @click="dialogVisible = false">取消</el-button>
      <el-button 
        type="primary" 
        @click="handleQuery"
        :disabled="!canQuery || isLoading"
        :loading="isLoading"
      >
        {{ isLoading ? (purchaseProgress || '查询中...') : (getQuotaToUse() > 1 ? `购买（${getQuotaToUse()} 次）` : '购买') }}
      </el-button>
    </template>
  </el-dialog>

  <!-- 购买确认对话框 -->
  <el-dialog
    v-model="showConfirmDialog"
    title="确认订单"
    width="400px"
  >
    <div class="confirm-content">
      <p>您即将购买联通人口数据查询服务：</p>
      <ul>
        <li><strong>门店:</strong> {{ storeInfo?.name }}</li>
        <li><strong>圆心位置:</strong> {{ storeInfo?.latitude.toFixed(6) }}, {{ storeInfo?.longitude.toFixed(6) }}</li>
        <li><strong>查询半径:</strong> {{ radiiConfirmText }}</li>
        <li><strong>数据年月:</strong> {{ liveMonthConfirmLabel }}</li>
        <li v-if="historyMonths.length"><strong>过往年月:</strong> {{ historyMonthConfirmLabel }}</li>
        <li v-if="isHistoryMonth" class="confirm-note"><strong>历史库存:</strong> 该月为历史存档数据（内容与可提供项目以该月存档为准），按 1 次配额/圆计费。</li>
        <li v-if="isHistoryAdminFree" class="confirm-note"><strong>管理员测试:</strong> 历史库存本次不扣除配额。</li>
        <li><strong>本次扣除:</strong> {{ getQuotaToUse() }}次<span v-if="quotaBreakdown">（{{ quotaBreakdown }}）</span></li>
        <li><strong>扣除后剩余:</strong> {{ getRemainingAfterUse() }}次</li>
        <li class="confirm-note">同门店、同月份，此前<strong>自己</strong>买过的半径会命中缓存：不扣配额、不再生成新履历；命中<strong>别人</strong>的同参数数据仍按 1 次计费。</li>
      </ul>
    </div>
    <template #footer>
      <el-button @click="showConfirmDialog = false">取消</el-button>
      <el-button type="primary" @click="executeQuery($event)" :loading="isLoading">
        确认购买
      </el-button>
    </template>
  </el-dialog>

  <!-- 历史报表对话框 -->
  <el-dialog
    v-model="showPurchaseHistoryDialog"
    :title="`${storeInfo?.name || ''} - 购买履历`"
    width="700px"
    draggable
  >
    <div v-if="selectedPurchase">
      <el-descriptions :column="2" border>
        <el-descriptions-item label="数据年月">
          {{ selectedPurchase.city_month }}
          <el-tooltip v-if="selectedPurchase.is_import" content="由 Excel 报表导入：不扣配额，数据年月＝报表导出时点" placement="top">
            <el-tag size="small" type="warning" effect="plain" style="margin-left:6px;">导入</el-tag>
          </el-tooltip>
        </el-descriptions-item>
        <el-descriptions-item label="购买时间">{{ formatUtcDateTime(selectedPurchase.created_at) }}</el-descriptions-item>
        <el-descriptions-item label="门店类型">{{ selectedPurchase.store_type }}</el-descriptions-item>
        <!-- v1.13.183：同列表列，改用 radius_display（原来渲染 '[2000]' 原始串） -->
        <el-descriptions-item label="半径">{{ selectedPurchase.radius_display || (selectedPurchase.radius ? selectedPurchase.radius + '米' : '-') }}</el-descriptions-item>
      </el-descriptions>
      <div style="margin-top: 15px;">
        <el-button type="primary" @click="loadPurchaseDetail(selectedPurchase.id)">查看详情</el-button>
      </div>
    </div>
    <div v-else>
      <p style="color: #666; margin-bottom: 15px;">请选择要查看的购买记录：</p>
      <el-table :data="storePurchases" @row-click="selectPurchase" stripe highlight-current-row>
        <el-table-column v-if="hasMultiSourcePurchases" label="来源" width="120">
          <template #default="{ row }">
            <el-tag v-if="row.is_self" size="small" effect="plain" type="info">本账号</el-tag>
            <el-tag v-else size="small" effect="plain" type="success">{{ row.owner_name || '-' }}</el-tag>
          </template>
        </el-table-column>
        <!-- v1.13.445：标出「这行是 Excel 导入的」—— 后端 /by-store 早在 430 就回了 is_import，
             前端一直没读 ⇒ 导入行和真购买行长得一模一样，用户会以为这家店花了 N 次配额。
             弹窗只有 700px、列宽已经吃满，所以不加新列，把 tag 塞进「数据年月」里（100→110，
             「购买时间」150→140 抵消）。 -->
        <el-table-column label="数据年月" width="110">
          <template #default="{ row }">
            <span>{{ row.city_month || '-' }}</span>
            <el-tooltip v-if="row.is_import" content="由 Excel 报表导入：不扣配额，数据年月＝报表导出时点" placement="top">
              <el-tag size="small" type="warning" effect="plain" style="margin-left:4px;">导入</el-tag>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column prop="created_at" label="购买时间" width="140" :formatter="(row) => formatUtcDateTime(row.created_at)" />
        <el-table-column prop="store_type" label="门店类型" width="100" />
        <!-- v1.13.183：原来直接 prop="radius" ⇒ 渲染 purchases.radius 原始 JSON 串 '[2000]'。
             改用后端补出的 radius_display（与「购买履历」页 / MainLayout 同一写法）。 -->
        <el-table-column label="半径" min-width="130">
          <template #default="{ row }">
            <span style="white-space:nowrap;">{{ row.radius_display || (row.radius ? row.radius + '米' : '-') }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="80">
          <template #default="{ row }">
            <el-button link type="primary" @click.stop="selectedPurchase = row">查看</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>
  </el-dialog>

  <!-- 历史详情对话框 -->
  <el-dialog
    v-model="showHistoryDetailDialog"
    :title="currentDetail?.store_name || storeInfo?.name || '订单' + currentDetail?.id"
    width="1180px"
    top="4vh"
    draggable
  >
    <template #header>
      <div class="dialog-header-flex">
        <span><AppIcon class="icon-text"><DataAnalysis /></AppIcon>查询结果详情 - {{ currentDetail?.store_name || storeInfo?.name || '' }}</span>
        <div class="dialog-header-actions">
          <el-button type="success" size="small" class="btn-ai-advice" :loading="aiAdviceLoading" @click="handleAiAdvice()">
            <AppIcon class="icon-text"><Cpu v-if="isVipUser" /><Lock v-else /></AppIcon>{{ isVipUser ? (aiAdviceHasText ? '重新生成 AI 建议' : 'AI 选址建议') : 'AI 选址建议（VIP）' }}
          </el-button>
          <el-button type="primary" size="small" class="btn-insight" @click="handleDataInsight">
            <AppIcon v-if="!insightLoading" class="icon-text"><Refresh v-if="insights.length > 0" /><Tickets v-else /></AppIcon>{{ insightLoading ? '分析中...' : (insights.length > 0 ? '重新分析' : '数据洞察') }}
          </el-button>
        </div>
      </div>
    </template>
    <div v-if="detailLoading" class="detail-loading">
      <el-icon class="is-loading"><Loading /></el-icon>
      <span>加载中...</span>
    </div>
    <div v-else-if="currentDetail" class="detail-content">
      <div class="detail-info">
        <p><strong>订单ID:</strong> {{ currentDetail.id }}</p>
        <p><strong>查询时间:</strong> {{ formatUtcDateTime(currentDetail.created_at) }}</p>
        <p><strong>位置:</strong> {{ currentDetail.center_lat?.toFixed(6) }}, {{ currentDetail.center_lng?.toFixed(6) }}</p>
        <p><strong>半径:</strong> {{ currentDetail.radii?.join(', ') }}米</p>
        <p><strong>数据年月:</strong> {{ currentDetail.city_month }}</p>
        <p style="display:flex;align-items:center;gap:6px;margin-top:4px;">
          <el-switch v-model="aiEgressAllowed" size="small" />
          <span style="font-size:12px;color:var(--text-secondary);">允许将本单数据发送至第三方 AI（火山方舟）用于生成建议</span>
        </p>
      </div>
      <!-- AI 选址建议 -->
      <div v-if="aiAdvice" class="ai-advice-section">
        <h4><AppIcon class="icon-text"><Cpu /></AppIcon>AI 选址建议</h4>
        <div class="ai-advice-meta" v-if="aiAdviceBrand">
          <el-tag size="small" type="success">{{ aiAdviceBrand }}</el-tag>
          <el-tag v-if="aiAdviceCategory" size="small" type="warning">{{ aiAdviceCategory }}</el-tag>
          <el-tag v-if="aiAdviceFromCache" size="small" type="info">本地缓存 · 未扣 AI 次数</el-tag>
          <span v-if="aiAdviceFromCache && aiAdviceTs" class="ai-advice-cache-time">{{ formatTimestamp(aiAdviceTs) }} 生成</span>
        </div>
        <div class="ai-advice-content">{{ aiAdvice }}</div>
      </div>
      <!-- 数据洞察 -->
      <div v-if="insights.length > 0" class="insight-section">
        <h4><AppIcon class="icon-text"><DataAnalysis /></AppIcon>数据洞察</h4>
        <div v-for="(item, idx) in insights" :key="idx" :class="['insight-item', 'insight-' + item.type]">
          <span class="insight-icon">{{ item.type === 'positive' ? '✅' : item.type === 'warning' ? '⚠️' : '💡' }}</span>
          <span class="insight-text">{{ item.text }}</span>
        </div>
      </div>
      <!-- v1.13.429：与「购买履历 → 查询结果详情」同一套设计：左侧表格 + 右侧图表 -->
      <div class="detail-result" v-if="resultData">
        <h4><AppIcon class="icon-text"><DataAnalysis /></AppIcon>人口概览</h4>
        <div class="result-two-col">
          <div class="result-grid" v-html="sanitizeHtml(formatResultData(resultData))"></div>
          <div class="result-charts" v-if="chartList.length">
            <div v-for="c in chartList" :key="c.chartKey" class="chart-card">
              <div class="chart-title">{{ c.title }}</div>
              <div class="chart-box" :ref="(el) => setChartEl(c.chartKey, el)"></div>
            </div>
          </div>
        </div>
      </div>
      <div v-else class="no-result">
        <p>暂无数据（该订单配额已返还）</p>
      </div>
    </div>
  </el-dialog>
</template>

<script setup>
import { ref, computed, watch, nextTick } from 'vue'
import { captureMapToCanvas, captureMapOnlyCanvas, captureShoppingCenterMap } from '@/utils/mapCapture'
import { ElMessage } from 'element-plus'
import { Loading, Tickets, Document, DocumentCopy, Cpu, Lock, Refresh, DataAnalysis } from '@element-plus/icons-vue'
import AppIcon from '@/components/AppIcon.vue'
import { useUserStore } from '@/stores/user'
import { requireVip } from '@/utils/vipGate'
import axios from 'axios'
import { fetchAvailableMonths, fetchHistoryMonths, fetchHistoryOffers } from '@/utils/smartstepsMonths'
import { sanitizeHtml } from '@/utils/sanitizeHtml'
// v1.13.517：purchases.created_at 是 SQLite UTC 字符串，统一走共享工具转本地（⛔ 直接 new Date 会早 8 小时）
import { formatUtcDateTime } from '@/utils/datetime.js'
import * as echarts from 'echarts'
// v1.13.429：表格/图表与购买履历共用同一套实现，避免两处设计漂移
import { formatResultData } from '@/utils/purchaseResultHtml'
import { buildChartListFrom, buildChartOption, buildImportBarOption } from '@/utils/purchaseCharts'
import { parseP0S1001, get1001Dict, pick1001, AGE_GROUPS, ARPU_GROUPS } from '@/utils/smartsteps1001'
// 🔴 v1.13.437：成功 / 无数据 / 接口失败 三态的**唯一**判定（三个购买弹窗共用）
import { classifyQueryResponse, summarizeQueryItems, emptyResultMessage } from '@/utils/smartstepsResult'
// v1.13.521：1km 附近存档确认流程（P1 探针）—— 确认后带 acceptNearReuse 重发
import { postSmartstepsQuery } from '@/utils/nearReuseConfirm'
import { isUncertainPurchaseError, matchRecentPurchase, recoveryProgressText } from '@/utils/purchaseRecovery'
import { requireQuota, QUOTA_REASON, QUOTA_INLINE } from '@/utils/quotaContact'
// v1.13.329：品牌→业态解析统一走 utils/storeBrand.js（原先本组件与 MyAccountView.vue
// 各内联一份，改一处会漂移）。未收录品牌会先弹框让用户补业态，避免让模型瞎猜还照扣 Token。
import { resolveBrandCategory } from '@/utils/storeBrand.js'
import { promptCategoryIfUnmapped } from '@/utils/storeBrandPrompt.js'
// v1.13.451：同一订单的 AI 建议本地复用（按 uid + 订单 id 存），避免重复点击重复计费
import { readCachedAdvice, writeCachedAdvice } from '@/utils/aiAdviceCache'
// v1.13.452：AI 数据外发知情与开关（与购买履历详情共用同一份实现）
import { useAiEgressAllowed, ensureAiEgressConsent } from '@/utils/aiEgress'

const userStore = useUserStore()
// VIP 用户（管理员视为 VIP；VIP 试用 trial 同权）
// v1.13.208：改用 userStore.isVipActive 单一判据 —— 原先就地判 vip/admin，**漏了 trial**，
//   导致试用用户看到的仍是「AI 选址建议（VIP）」锁定态。详见 stores/user.js 的注释。
const isVipUser = computed(() => userStore.isVipActive)

// 门店弹窗默认服务码（v1.13.529 起历史月不再收窄为 ['1001']，由后端按存档内容裁剪）
const STORE_SERVICE_CODES = ['1001','1002','1003','1005','1006','1007','1008','1009','1010','1011','1012','1013','1014','1015','1019']

const props = defineProps({
  visible: Boolean,
  store: Object,  // 门店对象，包含 latitude, longitude, name
  /**
   * 预填「半径1」（**米**）。v1.13.407 起初步分析也从这里取数：
   * 用户在报告里看的是 3km，点进来第一个框就必须是 3km —— 否则他看到的是
   * 上次记住的 0.5/1/1.5/2km，圆和报告不是一个，取回来的数也没法跟报告对照。
   *
   * 🔴 只覆盖 radius1，⛔ 不动 4 个框的结构，也⛔ 不清掉其余 3 个（它们本来就是
   *    「一次查多个候选半径」的用法，业主 11-23 明确要求保留）。
   * 🔴 0 / 负数 / NaN ⇒ 不预填，走 localStorage 记忆的默认值（地图页进来的老行为）。
   */
  presetRadius: { type: Number, default: 0 }
})

const emit = defineEmits(['update:visible', 'close'])

// 对话框状态
const dialogVisible = computed({
  get: () => props.visible,
  set: (val) => emit('update:visible', val)
})

// 门店信息
const storeInfo = ref(null)

// 查询表单 — 从 localStorage 加载预设半径值
const STORAGE_KEY = 'store_smartsteps_radii'
function loadSavedRadii() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved) return JSON.parse(saved)
  } catch {}
  return { radius1: 0.5, radius2: 1, radius3: 1.5, radius4: 2 } // 默认
}
const savedRadii = loadSavedRadii()
const queryForm = ref({
  radius1: savedRadii.radius1,
  radius2: savedRadii.radius2,
  radius3: savedRadii.radius3,
  radius4: savedRadii.radius4,
  // v1.13.531：数据年月 = 联通现行月（可清空）；过往年月 = 历史库存月（独立下拉，可清空）
  cityMonth: '',
  pastMonth: ''
})

// 半径值变化时自动保存到 localStorage
watch(
  () => [queryForm.value.radius1, queryForm.value.radius2, queryForm.value.radius3, queryForm.value.radius4],
  ([r1, r2, r3, r4]) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ radius1: r1, radius2: r2, radius3: r3, radius4: r4 }))
    // v1.13.526：半径变化 ⇒ 重新判定哪些历史月有货（无货即不显示）
    refreshHistoryMonths()
  },
  { deep: true }
)

// 可选月份（联通实测最近两月）——「数据年月」下拉只列这些现行月
const availableMonths = ref([])
// v1.13.526：历史库存月（v1.13.529 起三表全开）—— 只列该门店坐标 + 当前半径 1km 内确有货的月
const historyMonths = ref([])
// v1.13.530：该点附近任意半径档可售的历史月（仅用于提示当前半径选不到的月份）
const historyOffers = ref([])
// v1.13.531：数据年月与过往年月分离（各自一个下拉）：
//   · 数据年月只列现行月、默认最新月；过往年月只在有库存时出现、默认空；
//   · 两者可同时选择 ⇒ 一次下单把两个月的圆都买下来（见下方 purchaseTargets / getQuotaToUse）
const isLiveMonthSelected = computed(() => availableMonths.value.some(m => m.value === queryForm.value.cityMonth))
const isHistoryMonth = computed(() => historyMonths.value.some(m => m.value === queryForm.value.pastMonth))
// 当前可选月/当前半径历史月都选不到的月份 ⇒ 展示「其它半径档另有库存」提示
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

let historyMonthReqSeq = 0
async function refreshHistoryMonths() {
  const seq = ++historyMonthReqSeq
  const st = storeInfo.value
  const lng = Number(st?.longitude)
  const lat = Number(st?.latitude)
  const radii = getRadiiInMeters()
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || !lng || !lat || !radii.length) {
    historyMonths.value = []
    historyOffers.value = []
    return
  }
  const [list, offers] = await Promise.all([
    fetchHistoryMonths({ lng, lat, radii }),
    fetchHistoryOffers({ lng, lat })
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
const quotaInfo = ref(null)
const isLoading = ref(false)
/**
 * 多半径结果（v1.13.409）：**一个元素 = 一个圆 = 一次请求 = 一行 purchases**。
 * 结构 `{ radius, ok, res, error }`；`ok=false` 表示这次没取到（接口失败或空数据返还）。
 */
const queryResults = ref([])
/** 结果框里当前选中的半径（米）；只有 1 个圆时不显示切换条 */
const activeRadius = ref(0)
/** v1.13.531：结果框里当前选中的月份（月+半径一起定位；同时买两个月时用） */
const activeMonth = ref('')
/** 按钮上的进度文案（逐圆下单时显示「购买中 2/4（1.00 公里）」） */
const purchaseProgress = ref('')
const showConfirmDialog = ref(false)
const showQueryResultDialog = ref(false) // 新增：查询结果对话框
/** 当前选中月份 + 半径的那条结果（v1.13.531：多月份时先按月份过滤） */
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
/** 当前选中半径对应的 purchase 记录 ID（导出 / PDF 只导这一档） */
const queryPurchaseId = computed(() => activeResult.value?.res?.purchaseId || null)
const exportingExcel = ref(false)
const exportingPdf = ref(false)

// 门店购买履历
const storePurchases = ref([])
/**
 * v1.13.156 集团可见域：集团账号打开门店时，履历里混有**子公司**的记录。
 * 只有跨账号时才显示「来源」列 —— 单账号场景保持原样，不增加视觉噪音。
 */
const hasMultiSourcePurchases = computed(() => {
  const ids = new Set(storePurchases.value.map(p => Number(p.owner_user_id) || 0))
  return ids.size > 1
})
const showPurchaseHistoryDialog = ref(false)
const selectedPurchase = ref(null)
const showHistoryDetailDialog = ref(false)

// 查看详情相关（与MyAccountView保持一致）
const detailLoading = ref(false)
const currentDetail = ref(null)
const resultData = ref(null)

// 数据洞察
const insights = ref([])
const insightLoading = ref(false)

// AI 选址建议（品牌 → 业态映射 + 调用豆包）
const aiAdvice = ref('')
const aiAdviceLoading = ref(false)
const aiAdviceBrand = ref('')
const aiAdviceCategory = ref('')
// v1.13.451：本次展示的建议是否来自本地缓存（true ⇒ 未产生任何 AI 调用费用）
const aiAdviceFromCache = ref(false)
const aiAdviceTs = ref(0)
/**
 * 是否已有「可用」建议 —— 决定按钮文案是「AI 选址建议」还是「重新生成」。
 * ⚠️ 必须排除占位文案：「🧠 思考中」正在跑、「⚠️ 失败」要重试，
 *    这两种都不能算"已有建议"，否则按钮写着「重新生成」但点了也没东西可再生成。
 */
const aiAdviceHasText = computed(() => {
  const t = String(aiAdvice.value || '')
  return !!t && !t.startsWith('🧠') && !t.startsWith('⚠️')
})
// 品牌 → 业态 的映射表与提取函数已抽到 utils/storeBrand.js（v1.13.329）
// 🔴 原先这里与 MyAccountView.vue 各有一份、内容重复 ⇒ 改一处会漂移。
//    业务口径：按**门店品牌**识别业态，⛔ 不读账户公司名（同公司可有不同业态的品牌）。

// 提炼联通数据摘要（供 AI 分析，避免传原始 JSON 浪费 token）
function buildDataSummary(data) {
  const lines = []
  try {
    // 1001 人口结构
    if (data['1001'] && typeof data['1001'] === 'object') {
      const d1001 = get1001Dict(data['1001'])
      const p0 = pick1001(d1001, 'P0_SUM')
      const p1 = pick1001(d1001, 'P1_SUM')
      const p2 = pick1001(d1001, 'P2_SUM')
      const p3 = pick1001(d1001, 'P3_SUM')
      const total = p0 + p1 + p2 + p3
      if (total > 0) {
        lines.push(`人口总数 ${total}，居住占比 ${Math.round(p1 / total * 100)}%，工作占比 ${Math.round(p2 / total * 100)}%，到访占比 ${Math.round(p3 / total * 100)}%`)
        const male0 = pick1001(d1001, 'MALE0_SUM')
        const female0 = pick1001(d1001, 'FEMALE0_SUM')
        if (male0 > 0 && female0 > 0) lines.push(`性别比 男:女 = ${Math.round(male0 / female0 * 100)}:100`)
      }
    }
    // 1005 客流时段
    if (data['1005'] && Array.isArray(data['1005']) && data['1005'].length > 0) {
      const weekdays = data['1005'].filter(d => d.day_type === 0)
      const weekends = data['1005'].filter(d => d.day_type === 1)
      if (weekdays.length > 0) {
        const peak = weekdays.reduce((max, d) => (d.hour_visit || 0) > (max.hour_visit || 0) ? d : max, weekdays[0])
        lines.push(`工作日客流高峰 ${peak.hour_period} 点`)
      }
      if (weekends.length > 0) {
        const peak = weekends.reduce((max, d) => (d.hour_visit || 0) > (max.hour_visit || 0) ? d : max, weekends[0])
        lines.push(`周末客流高峰 ${peak.hour_period} 点`)
      }
    }
    // 1010 教育水平
    if (data['1010'] && Array.isArray(data['1010']) && data['1010'].length > 0) {
      const visit = data['1010'].find(d => String(d.popu_type) === '0')
      if (visit) {
        const college = (visit.p2 || 0) + (visit.p3 || 0) + (visit.p4 || 0)
        const total = (visit.p0 || 0) + (visit.p1 || 0) + college
        if (total > 0) lines.push(`本科及以上学历占比 ${Math.round(college / total * 100)}%`)
      }
    }
    // 1009 消费水平
    if (data['1009'] && Array.isArray(data['1009']) && data['1009'].length > 0) {
      const spend = data['1009'].filter(d => String(d.popu_type) === '0')
      const high = spend.filter(d => Number(d.level) >= 6)
      const totalVal = spend.reduce((s, d) => s + (Number(d.pop_value) || 0), 0)
      const highVal = high.reduce((s, d) => s + (Number(d.pop_value) || 0), 0)
      if (totalVal > 0) lines.push(`高消费人群（指数6-8）占比 ${Math.round(highVal / totalVal * 100)}%`)
    }
    // 1011 行业分布
    if (data['1011'] && Array.isArray(data['1011']) && data['1011'].length > 0) {
      const visit = data['1011'].find(d => String(d.popu_type) === '0')
      if (visit) {
        const labels = ['金融', '医疗', '公务员', '白领职员', '工人服务', '教师', '农民', '网约车', '外卖员', '快递员']
        const keys = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10']
        let maxV = 0, maxI = -1
        keys.forEach((k, i) => { const v = Number(visit[k]) || 0; if (v > maxV) { maxV = v; maxI = i } })
        if (maxI >= 0) lines.push(`到访人群行业占比最高：${labels[maxI]}`)
      }
    }
    // 1006 停留时长
    if (data['1006'] && Array.isArray(data['1006']) && data['1006'].length > 0) {
      let long = 0, t = 0
      data['1006'].forEach(d => {
        t += (d.stay1 || 0) + (d.stay2 || 0) + (d.stay3 || 0) + (d.stay4 || 0) + (d.stay5 || 0)
        long += (d.stay4 || 0) + (d.stay5 || 0)
      })
      if (t > 0) lines.push(`长时间停留（2小时+）占比 ${Math.round(long / t * 100)}%`)
    }
  } catch (e) { /* 提炼失败忽略 */ }
  return lines.length > 0 ? lines.join('；') : ''
}
// 4C-D4：第三方 AI 数据外发知情与开关
// v1.13.452：实现收敛到 utils/aiEgress.js —— 购买履历入口（MyAccountView）原先完全没做，
//   同一个键、同一句文案、同一套"只问一次"逻辑，两处必须共用（⛔ 别在本组件再写一份）。
const { aiEgressAllowed } = useAiEgressAllowed()

// 处理 AI 选址建议
const handleAiAdvice = async () => {
  // VIP 门禁：AI 选址建议仅 VIP 用户可用（管理员视为 VIP；试用 trial 同权）
  // v1.13.208：统一走 store 判据 —— 原先漏 trial ⇒ 试用用户点击恒被拦。
  // v1.13.214：拦截后的引导（「前往个人中心申请」）收敛到 utils/vipGate.js 单一入口
  if (!(await requireVip('aiAdvice'))) return
  if (!resultData.value) {
    ElMessage.info('暂无数据可供分析')
    return
  }
  if (aiAdviceLoading.value) return

  // ① 品牌与业态（v1.13.329）—— 与购买履历详情弹窗共用同一份解析逻辑（utils/storeBrand.js）
  //    **按门店品牌识别，⛔ 不用账户公司名**（同公司可能经营业态完全不同的品牌）。
  //    纯本地查表，不花钱，所以放在缓存判定之前 —— 缓存 key 要带品牌才能判命中。
  const storeName = props.store?.name || currentDetail.value?.store_name || ''
  const city = currentDetail.value?.city || props.store?.city || ''
  const { brand, category, mapped } = resolveBrandCategory(storeName, city)

  // ② v1.13.451 缓存复用：**先看本地有没有这一单的建议**。
  //    · 打开订单时 loadPurchaseDetail 已把缓存填进 aiAdvice ⇒ 这里的「已有内容」意味着
  //      用户是按了「重新生成」，必须真调一次（否则按钮成了假动作）；
  //    · 没有内容时先查缓存：命中就直接展示，**0 次 AI 调用、0 元、0 数据外发**，
  //      因此也不能弹「数据外发」知情框（根本没发出去）。
  const purchaseId = currentDetail.value?.id ?? null
  const regenerate = !!aiAdvice.value
  if (!regenerate && purchaseId != null) {
    const cached = readCachedAdvice(purchaseId, brand)
    if (cached) {
      aiAdvice.value = cached.text
      aiAdviceBrand.value = cached.brand || brand
      aiAdviceCategory.value = cached.category || category
      aiAdviceFromCache.value = true
      aiAdviceTs.value = cached.ts || 0
      ElMessage.success('已复用本单此前生成的 AI 建议（未重复消耗 AI 次数）')
      return
    }
  }

  // ③ 到这里才确定要真调模型 ⇒ 才需要外发知情与开关校验
  // 4C-D4：数据外发知情与开关校验
  if (!aiEgressAllowed.value) {
    ElMessage.warning('已关闭「允许发送数据至第三方 AI」，可在详情页重新开启后再试')
    return
  }
  if (!(await ensureAiEgressConsent())) return

  let finalCategory = category
  if (!mapped) {
    // 白名单未命中 ⇒ 先让用户补业态；取消就中止、不扣 AI 额度。
    // ⚠️ 必须在 `aiAdviceLoading = true` 之前：确认弹框阻塞时会一直转圈。
    finalCategory = await promptCategoryIfUnmapped(brand)
    if (!finalCategory) return
  }
  aiAdviceBrand.value = brand
  aiAdviceCategory.value = finalCategory

  aiAdviceLoading.value = true
  aiAdviceFromCache.value = false
  aiAdviceTs.value = 0
  aiAdvice.value = ''
  try {
    let data = resultData.value
    if (typeof data === 'string') { try { data = JSON.parse(data) } catch (e) { data = null } }
    if (data && data.apiResult) data = data.apiResult
    if (!data || typeof data !== 'object') {
      ElMessage.warning('暂无足够数据进行分析')
      return
    }
    // 数据摘要
    const summary = buildDataSummary(data)
    const radiusText = currentDetail.value?.radii?.length ? currentDetail.value.radii.join('米, ') + '米' : props.store?.radius || ''
    // 周边环境要素：查询中心坐标 + 半径（供后端统计竞品/购物中心/我的门店/地铁站）
    const centerLat = currentDetail.value?.center_lat ?? props.store?.latitude
    const centerLng = currentDetail.value?.center_lng ?? props.store?.longitude
    const radii = currentDetail.value?.radii || []
    const firstRadius = radii.length ? Number(radii[0]) || 1000 : 1000
    // 调用后端 AI（流式：点击后立即显示"思考中"，随后循序渐进式逐字显示）
    aiAdvice.value = '🧠 AI 正在思考中，请稍候…'
    const token = localStorage.getItem('token') || sessionStorage.getItem('token')
    const res = await fetch('/api/ai/site-advice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
      body: JSON.stringify({ storeName, brand, category: finalCategory, city, radius: radiusText, dataSummary: summary, lat: centerLat, lng: centerLng, radiusMeters: firstRadius, radii, stream: true })
    })
    if (!res.ok) {
      const j = await res.json().catch(() => ({}))
      throw new Error(j.message || 'AI 服务不可用')
    }
    if (!res.body) {
      const j = await res.json().catch(() => ({}))
      aiAdvice.value = j.reply || '（AI 未返回内容）'
    } else {
      // SSE 流式解析：逐块 append（打字机效果）
      // ★ 关键：不要一进入流式就清空 aiAdvice —— 那会让区块 v-if 变 false、整段消失，
      //   用户会误以为「AI 建议中断了 / 没在执行」。保留「思考中」占位，
      //   直到首个增量真正到达再清空替换，保证弹窗内全程连续显示。
      let gotFirst = false
      const reader = res.body.getReader()
      const decoder = new TextDecoder('utf-8')
      let buf = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let i
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim()
          buf = buf.slice(i + 1)
          if (line.startsWith('data:')) {
            const payload = line.slice(5).trim()
            if (payload === '[DONE]') continue
            try {
              const chunk = JSON.parse(payload)
              const delta = chunk.choices?.[0]?.delta?.content
              if (delta) {
                if (!gotFirst) { gotFirst = true; aiAdvice.value = '' }
                aiAdvice.value += delta
              }
            } catch (e) { /* 忽略解析失败 */ }
          }
        }
      }
      if (!gotFirst) aiAdvice.value = '（AI 未返回内容）'
    }
    // v1.13.451：真拿到内容才记本地 —— 下次打开同一单直接复用，省一次调用。
    // 🔴 占位文案（未返回内容）绝不入缓存：否则下次打开会显示一句"AI 未返回内容"，
    //    还得靠用户手动点「重新生成」，等于把失败固化成了结论。
    const finalText = String(aiAdvice.value || '').trim()
    if (finalText && !finalText.startsWith('（AI 未返回内容）') && !finalText.startsWith('🧠')) {
      if (writeCachedAdvice(purchaseId, { text: finalText, brand, category: finalCategory })) {
        aiAdviceTs.value = Date.now()
      }
    }
  } catch (e) {
    console.error('AI 选址建议失败:', e)
    const failMsg = e.message || '请稍后重试'
    // 失败时给出明确反馈：否则区块会一直停在「思考中」，同样让人误以为仍在进行
    aiAdvice.value = '⚠️ AI 建议生成失败：' + failMsg
    ElMessage.error('AI 选址建议失败：' + failMsg)
  } finally {
    aiAdviceLoading.value = false
  }
}

// 计算属性
// v1.13.217：把「参数是否填全」与「配额是否够」拆开 —— 原先二者揉进同一个 canQuery，
//   导致配额为 0 时只会弹一句「请设置查询参数或检查配额」，用户无从判断缺的是什么、下一步做什么。
const hasQueryParams = computed(() => {
  const hasRadius = getRadiiInMeters().length > 0
  // v1.13.531：数据年月或过往年月至少选一个
  return !!(hasRadius && (isLiveMonthSelected.value || isHistoryMonth.value))
})
// 配额要够「填了几个圆」，不是够 1 次就行 —— 否则前几个买完，后面几个在循环里被闸门拒掉，
// 用户拿到的是一半数据、心里没底。宁可下单前拦住，让他先清框或去补额度。
const canQuery = computed(() => hasQueryParams.value && (quotaInfo.value?.available ?? 0) >= getQuotaToUse())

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

/**
 * 本次要买几个圆（v1.13.409 起 = 填了几个非 0 半径）。
 *
 * 🔴 上游 getData 的请求体是 `{ codes, cityMonth, radius, polygons }` —— **一个 radius、
 *   一个点**，一次调用只查一个圆。所以「一次买 4 个圆」不是一次请求，而是**逐圆下单 4 次**：
 *   每次一个 `POST /api/smartsteps/query` ⇒ 后端一行 `purchases` + 扣 1 次
 *   （`QUOTA_UNIT = 1`，防改包）。前端用 `BatchSmartstepsDialog` 同一套路（那里是
 *   门店×半径，这里是单店×半径）。
 *
 * ⚠️ 与服务码无关：`codes` 是一次请求里拼成一包发出去的，15 个服务码同价。
 * ⚠️ 命中 `smartsteps_cache` 的圆直接免费返回 ⇒ 实际扣费 ≤ 框数，确认框里已写明。
 */
const purchaseRadii = computed(() => getRadiiInMeters())

// 本次扣除次数 = 数据年月每个圆 1 次 + 过往年月每个圆 1 次（v1.13.531 可同时买两个月）
//   v1.13.529：admin 测试历史库存时**过往年月部分**免配额（数据年月部分照扣）
function getQuotaToUse() {
  const perMonth = purchaseRadii.value.length
  const live = isLiveMonthSelected.value ? perMonth : 0
  const past = isHistoryMonth.value ? (isHistoryAdminFree.value ? 0 : perMonth) : 0
  return live + past
}

// 确认框计费明细：把「哪个月扣几次」写清楚，避免两个月一起买时次数对不上
const quotaBreakdown = computed(() => {
  const n = purchaseRadii.value.length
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

/**
 * 有效半径（米），按半径1→4 顺序收集并去重。
 *
 * 🔴 v1.13.408：原来只收 radius1~3，**把半径4 吞掉了** ⇒ 只填第 4 个框时 `radii = []`
 *   ⇒ 请求里 `radius: radii[0]` 是 undefined ⇒ 后端 400「缺少必要参数」，
 *   而前端校验 `hasQueryParams` 是通过的 —— 用户填满了框、按钮能点、结果报参数缺失。
 *   4 个框是业主明确要保留的（「不要动」），那就不能有一个被静默忽略。
 *
 * 🔴 去重：初步分析进来会把半径1 预填成报告半径（如 1.00），而 localStorage 里半径2
 *   的旧值往往也是 1 ⇒ 不去重就会拿同一个圆买两遍、白扣一次配额。
 */
function getRadiiInMeters() {
  const radii = []
  for (const v of [queryForm.value.radius1, queryForm.value.radius2, queryForm.value.radius3, queryForm.value.radius4]) {
    const m = Math.round(Number(v) * 1000)
    if (m > 0 && !radii.includes(m)) radii.push(m)
  }
  return radii
}

/** 确认框里的半径清单：`0.50、1.00、1.50、2.00 公里（共 4 个圆）` */
const radiiConfirmText = computed(() => {
  const list = purchaseRadii.value
  if (list.length === 0) return '未填'
  const text = list.map(m => (m / 1000).toFixed(2)).join('、')
  return `${text} 公里（共 ${list.length} 个圆）`
})

// 加载可选月份（v1.13.104 修正：与 SmartstepsPanel/BatchSmartstepsDialog 同源——
// 调联通 getCityMonth 实测可用月，截取最近 2 个月（API 仅受理数据最新月为锚的过往 2 个月，
// 如最新 202607 则可选 7月/6月；6 月等次新真实月可选，5 月及更早不可选）。
// 历史版本曾以日历月 −1/−2 推算导致显示 8月7月（8 月无数据）、以及回溯展开 12 个月（无数据月可选），均已废弃）
async function loadAvailableMonths() {
  const months = await fetchAvailableMonths()
  availableMonths.value = months
  if (months.length > 0) {
    queryForm.value.cityMonth = months[0].value
  }
}

// 加载配额
async function loadQuota() {
  try {
    const res = await axios.get('/api/purchase/quota')
    quotaInfo.value = res.data
  } catch (e) {
    console.error('加载配额失败:', e)
    quotaInfo.value = { total: 0, used: 0, available: 0 }
  }
}

// 加载门店购买履历
async function loadStorePurchases() {
  if (!storeInfo.value?.name) {
    storePurchases.value = []
    return
  }
  try {
    const res = await axios.get(`/api/purchase/by-store/${encodeURIComponent(storeInfo.value.name)}`)
    storePurchases.value = res.data?.purchases || []
  } catch (e) {
    console.error('加载购买履历失败:', e)
    storePurchases.value = []
  }
}

// 🔴 v1.13.458 断线恢复：响应丢了 ≠ 没买成功
//   2026-12-06 youshi 在星空广场店买 500m/202610：nginx 记 499（客户端先断开），
//   后端 15 秒后照常提交（active、quota_used=1、缓存已写、池 -1），前端却弹「购买失败」。
//   ⛔ 本函数只读「履历 + 详情」两个接口，**绝不重发 /query**（那才是真的重复下单）。
async function recoverLostPurchase({ radius, cityMonth }) {
  if (!storeInfo.value?.name) return null
  try {
    const listRes = await axios.get(`/api/purchase/by-store/${encodeURIComponent(storeInfo.value.name)}`)
    const hit = matchRecentPurchase(listRes.data?.purchases || [], { radius, cityMonth })
    if (!hit) return null
    const { data } = await axios.get(`/api/purchase/${hit.id}`)
    return data
  } catch (err) {
    console.warn('断线恢复回查失败:', err)
    return null
  }
}

// 显示历史对话框
async function showHistoryDialog() {
  // 先加载该门店的购买履历
  await loadStorePurchases()
  
  if (storePurchases.value.length === 1) {
    // 只有一条记录，直接加载详情并显示
    loadPurchaseDetail(storePurchases.value[0].id)
  } else if (storePurchases.value.length > 1) {
    // 多条记录，显示选择列表
    selectedPurchase.value = null
    showPurchaseHistoryDialog.value = true
  } else {
    // 没有记录
    ElMessage.info('该门店暂无购买记录')
  }
}

// 选择购买记录
function selectPurchase(row) {
  selectedPurchase.value = row
}

// ====== 详情右侧图表（v1.13.429，与购买履历同一套）======
const chartList = ref([])
const chartEls = new Map()
let chartInsts = {}

function setChartEl(key, el) {
  if (el) chartEls.set(key, el)
  else chartEls.delete(key)
}

function disposeCharts() {
  Object.values(chartInsts).forEach((c) => c?.dispose())
  chartInsts = {}
  chartEls.clear()
}

function initCharts() {
  if (!resultData.value) return
  let api = resultData.value
  if (typeof api === 'string') {
    try { api = JSON.parse(api) } catch (e) { return }
  }
  if (api && api.apiResult) api = api.apiResult
  if (!api || typeof api !== 'object') return

  for (const item of chartList.value) {
    const dom = chartEls.get(item.chartKey)
    if (!dom) continue
    const raw = api[item.serviceCode]
    if (!item.compatData && !item.importBars && !raw) continue
    try {
      const option = item.compatData
        ? buildChartOption(item.serviceCode, item.compatData, item.chartKey)
        : item.importBars
          ? buildImportBarOption(item)
          : buildChartOption(item.serviceCode, raw, item.chartKey)
      if (!option) continue
      option.aria = { enabled: true, label: { description: `数据图表：${item.title}` } }
      const chart = echarts.init(dom, null, { renderer: 'canvas', preserveDrawingBuffer: true })
      chart.setOption(option)
      chartInsts[item.chartKey] = chart
    } catch (e) {
      console.warn(`[图表渲染失败] ${item.title}:`, e)
    }
  }
}

// chartList 与 detailLoading 任一变化都重试：详情面板是 v-else-if="!detailLoading" 才挂载的，
// 只在 chartList 变化时初始化会撞上"DOM 还没挂"，导致整列空白。
watch([chartList, detailLoading], () => {
  if (detailLoading.value || chartList.value.length === 0) return
  nextTick(() => initCharts())
})

watch(showHistoryDetailDialog, (visible) => {
  if (!visible) {
    disposeCharts()
    chartList.value = []
  }
})

// 加载购买详情（与MyAccountView保持一致）
async function loadPurchaseDetail(id) {
  showPurchaseHistoryDialog.value = false
  showHistoryDetailDialog.value = true
  detailLoading.value = true
  currentDetail.value = null
  resultData.value = null
  chartList.value = []
  insights.value = []
  // v1.13.451：换订单必须先清掉上一单的 AI 建议。
  // 🔴 原实现完全不清 ⇒ 从 A 单切到 B 单，弹窗里继续显示 A 的人口分析结论，
  //    用户没有理由怀疑它，会直接当成 B 单的结论（比不显示更糟）。
  aiAdvice.value = ''
  aiAdviceBrand.value = ''
  aiAdviceCategory.value = ''
  aiAdviceFromCache.value = false
  aiAdviceTs.value = 0

  try {
    const { data } = await axios.get(`/api/purchase/${id}`)
    currentDetail.value = data
    resultData.value = data.result_data
    chartList.value = buildChartListFrom(data.result_data)
    // v1.13.451：同一单此前生成过建议 ⇒ 打开即展示，不再让用户为同一份数据付第二次钱。
    // 判据带品牌：门店改了品牌/业态口径时旧结论不可信，宁可让用户重新生成。
    const cachedBrand = resolveBrandCategory(data.store_name || props.store?.name || '', data.city || props.store?.city || '').brand
    const cached = readCachedAdvice(data.id, cachedBrand)
    if (cached) {
      aiAdvice.value = cached.text
      aiAdviceBrand.value = cached.brand || cachedBrand
      aiAdviceCategory.value = cached.category || ''
      aiAdviceFromCache.value = true
      aiAdviceTs.value = cached.ts || 0
    }
  } catch (e) {
    console.error('加载详情失败:', e)
    ElMessage.error('加载详情失败: ' + (e.response?.data?.message || e.message))
    showHistoryDetailDialog.value = false
    return
  } finally {
    detailLoading.value = false
  }
}

// v1.13.429：结果表格改为共享模块（与「购买履历 → 查询结果详情」同一份实现）

// 格式化毫秒时间戳（仅 aiAdviceTs 用；库里 UTC 字符串走 formatUtcDateTime，⛔ 混用）
function formatTimestamp(ts) {
  if (!ts) return '-'
  const d = new Date(Number(ts))
  if (isNaN(d.getTime())) return '-'
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

/** 配额不足的行内入口：走统一引导（v1.13.217 —— 文案与联系方式收敛到 utils/quotaContact.js） */
function onQuotaShortage() {
  // 需要的是「本次要买的圆数」，不是恒定 1 次（409 起可一次买多个圆）
  requireQuota(QUOTA_REASON.OWN, { own: quotaInfo.value?.available ?? 0, need: getQuotaToUse() || 1 })
}

// 查询按钮点击
function handleQuery() {
  if (!canQuery.value) {
    // 分流：参数没填 ≠ 配额不足 —— 只有后者才该给采购出口
    if (!hasQueryParams.value) {
      ElMessage.warning('请设置查询半径，并至少选择数据年月或过往年月之一')
      return
    }
    requireQuota(QUOTA_REASON.OWN, { own: quotaInfo.value?.available ?? 0, need: getQuotaToUse() || 1 })
    return
  }
  showConfirmDialog.value = true
}

// 生成模拟数据（用于测试，不消耗配额）
function generateMockData() {
  // 模拟API返回的数据结构
  // 1001 人口基础属性 - 使用 formatP0SData 期望的字段名
  const p0Sum = 15000
  const pallSum = 45000
  const p3Sum = 3000
  const p4Sum = 2000
  const p5Sum = 1000
  const male0Sum = 8000
  const female0Sum = 7000
  const male1Sum = 6000
  const female1Sum = 5000
  const male2Sum = 4000
  const female2Sum = 3000

  // 年龄组字段 age0_0006, age1_0006, age2_0006 等
  const ageGroups = [
    ['0-6岁', '0006'], ['6-12岁', '0612'], ['12-15岁', '1215'], ['15-18岁', '1518'],
    ['19-24岁', '1924'], ['25-29岁', '2529'], ['30-34岁', '3034'], ['35-39岁', '3539'],
    ['40-44岁', '4044'], ['45-49岁', '4549'], ['50-54岁', '5054'], ['55-59岁', '5559'],
    ['60-64岁', '6064'], ['65-69岁', '6569'], ['70岁+', '70up']
  ]
  const ageData = {}
  for (const [label, code] of ageGroups) {
    // 生成随机但合理的数据
    ageData[`age0_${code}`] = Math.floor(Math.random() * 2000) + 500  // 到访
    ageData[`age1_${code}`] = Math.floor(Math.random() * 1500) + 300  // 居住
    ageData[`age2_${code}`] = Math.floor(Math.random() * 1000) + 200  // 工作
  }

  // 月出账金额字段 arpu0_50, arpu1_50, arpu2_50 等
  const arpuGroups = [
    ['50元以下', '50'], ['50-100元', '100'], ['100-150元', '150'],
    ['150-200元', '200'], ['200-250元', '250'], ['250元以上', 'up']
  ]
  const arpuData = {}
  for (const [label, suffix] of arpuGroups) {
    arpuData[`arpu0_${suffix}`] = Math.floor(Math.random() * 3000) + 1000  // 到访
    arpuData[`arpu1_${suffix}`] = Math.floor(Math.random() * 2000) + 500   // 居住
    arpuData[`arpu2_${suffix}`] = Math.floor(Math.random() * 1500) + 300   // 工作
  }

  // 1005 每小时段人口流量 - 使用用户提供的示例数据
  const hourData = []
  // 用户提供的正确表格数据（0-23点）
  const workdayVisit = [5416, 4867, 4769, 4718, 4760, 4885, 5113, 5631, 5718, 5692, 5796, 6537, 7511, 7125, 6659, 6611, 7154, 8176, 9213, 9233, 8695, 7729, 6771, 5937]
  const weekendVisit = [5251, 4739, 4596, 4550, 4531, 4510, 4719, 4998, 5326, 5743, 6462, 7140, 7838, 7748, 7570, 7598, 8068, 8924, 9696, 9440, 8637, 7605, 6679, 5872]
  const workdayAll = [20894, 19623, 19851, 19613, 19300, 19471, 19910, 20755, 19877, 19840, 18532, 21048, 22640, 20267, 19754, 19389, 20578, 23056, 23359, 22687, 22717, 22113, 21543, 19907]
  const weekendAll = [19954, 18946, 18970, 18963, 18632, 18712, 19028, 19305, 19740, 19541, 19938, 20807, 21719, 20992, 20095, 19888, 20665, 22105, 23196, 22720, 22287, 21544, 20944, 19336]
  for (let hour = 0; hour < 24; hour++) {
    // 工作日 (day_type = 0)
    hourData.push({
      hour_period: hour,
      day_type: 0,
      hour_visit: workdayVisit[hour],
      hour_all: workdayAll[hour]
    })
    // 周末 (day_type = 1)
    hourData.push({
      hour_period: hour,
      day_type: 1,
      hour_visit: weekendVisit[hour],
      hour_all: weekendAll[hour]
    })
  }

  // 1006 每日人流量及停留时长 - 生成31天数据（20260301-20260331）
  const dailyData1006 = []
  // 使用用户提供的日均值
  const dayVisitAvg = 38094
  const dayAllAvg = 75279
  const stay1Avg = 16309
  const stay2Avg = 21191
  const stay3Avg = 12830
  const stay4Avg = 9101
  const stay5Avg = 15846
  
  for (let day = 1; day <= 31; day++) {
    const dateStr = `202603${day.toString().padStart(2, '0')}`
    dailyData1006.push({
      date: dateStr,
      day_visit: dayVisitAvg,
      day_all: dayAllAvg,
      stay1: stay1Avg,
      stay2: stay2Avg,
      stay3: stay3Avg,
      stay4: stay4Avg,
      stay5: stay5Avg
    })
  }

  // 1007 每月到达次数分布 - 生成单列表格数据
  const monthlyReachData = [
    { reach1: 148854, reach2: 77753, reach3: 24244, reach4: 8098, reach5: 29905 }
  ]

  return {
    '1001': {
      p0_sum: p0Sum,
      pall_sum: pallSum,
      p3_sum: p3Sum,
      p4_sum: p4Sum,
      p5_sum: p5Sum,
      male0_sum: male0Sum,
      female0_sum: female0Sum,
      male1_sum: male1Sum,
      female1_sum: female1Sum,
      male2_sum: male2Sum,
      female2_sum: female2Sum,
      ...ageData,
      ...arpuData
    },
    '1005': hourData,
    '1006': dailyData1006,
    '1007': monthlyReachData,
    '1009': [
      // 消费力指数1
      { level: '1', pop_value: 1000, popu_type: 0 },
      { level: '1', pop_value: 600, popu_type: 1 },
      { level: '1', pop_value: 400, popu_type: 2 },
      // 消费力指数2
      { level: '2', pop_value: 1500, popu_type: 0 },
      { level: '2', pop_value: 900, popu_type: 1 },
      { level: '2', pop_value: 600, popu_type: 2 },
      // 消费力指数3
      { level: '3', pop_value: 2000, popu_type: 0 },
      { level: '3', pop_value: 1200, popu_type: 1 },
      { level: '3', pop_value: 800, popu_type: 2 },
      // 消费力指数4
      { level: '4', pop_value: 1800, popu_type: 0 },
      { level: '4', pop_value: 1080, popu_type: 1 },
      { level: '4', pop_value: 720, popu_type: 2 },
      // 消费力指数5
      { level: '5', pop_value: 1200, popu_type: 0 },
      { level: '5', pop_value: 720, popu_type: 1 },
      { level: '5', pop_value: 480, popu_type: 2 },
      // 消费力指数6
      { level: '6', pop_value: 800, popu_type: 0 },
      { level: '6', pop_value: 480, popu_type: 1 },
      { level: '6', pop_value: 320, popu_type: 2 },
      // 消费力指数7
      { level: '7', pop_value: 400, popu_type: 0 },
      { level: '7', pop_value: 240, popu_type: 1 },
      { level: '7', pop_value: 160, popu_type: 2 },
      // 消费力指数8
      { level: '8', pop_value: 200, popu_type: 0 },
      { level: '8', pop_value: 120, popu_type: 1 },
      { level: '8', pop_value: 80, popu_type: 2 }
    ],
    '1010': [
      // 到访人口 (popu_type: 0)
      { popu_type: 0, p0: 65387, p1: 2025, p2: 133910, p3: 18653, p4: 755 },
      // 居住人口 (popu_type: 1)
      { popu_type: 1, p0: 6523, p1: 0, p2: 12695, p3: 1874, p4: 82 },
      // 工作人口 (popu_type: 2)
      { popu_type: 2, p0: 2950, p1: 0, p2: 4973, p3: 417, p4: 208 }
    ],
    '1012': [
      // 到访人口 (popu_type: 0)
      { popu_type: 0, p1: 108403, p2: 33503, p3: 78824 },
      // 居住人口 (popu_type: 1)
      { popu_type: 1, p1: 9339, p2: 2225, p3: 9610 },
      // 工作人口 (popu_type: 2)
      { popu_type: 2, p1: 3914, p2: 1306, p3: 3328 }
    ],
    '1013': [
      // 到访人口 (popu_type: 0)
      { popu_type: 0, p1: 15432, p2: 103781, p3: 101517 },
      // 居住人口 (popu_type: 1)
      { popu_type: 1, p1: 1117, p2: 9070, p3: 10987 },
      // 工作人口 (popu_type: 2)
      { popu_type: 2, p1: 473, p2: 4413, p3: 3662 }
    ],
    '1011': [
      // 人口行业分布 - 到访人口 (popu_type: 0)
      { popu_type: 0, p1: 2604, p2: 3139, p3: 9482, p4: 36966, p5: 13206, p6: 33767, p7: 50043, p8: 54545, p9: 3643, p10: 13335 },
      // 人口行业分布 - 居住人口 (popu_type: 1)
      { popu_type: 1, p1: 414, p2: 410, p3: 2791, p4: 3248, p5: 1021, p6: 4206, p7: 5755, p8: 2247, p9: 305, p10: 777 },
      // 人口行业分布 - 工作人口 (popu_type: 2)
      { popu_type: 2, p1: 75, p2: 294, p3: 519, p4: 1306, p5: 770, p6: 1277, p7: 1617, p8: 1502, p9: 418, p10: 770 }
    ],
    '1015': [
      // 收入预测 (fname: 'income')
      { fname: 'income', popu_type: 0, p1: 33141, p2: 18566, p3: 38303, p4: 15755, p5: 114965 },
      { fname: 'income', popu_type: 1, p1: 2142, p2: 1531, p3: 3508, p4: 1011, p5: 12982 },
      { fname: 'income', popu_type: 2, p1: 705, p2: 686, p3: 1642, p4: 421, p5: 5094 },
      // 有房预测 (fname: 'house')
      { fname: 'house', popu_type: 0, p1: 13793, p2: 52521, p3: 26669, p4: 44704, p5: 83043 },
      { fname: 'house', popu_type: 1, p1: 1557, p2: 5400, p3: 1450, p4: 4573, p5: 8194 },
      { fname: 'house', popu_type: 2, p1: 663, p2: 1611, p3: 715, p4: 2325, p5: 3234 },
      // 有车预测 (fname: 'car')
      { fname: 'car', popu_type: 0, p1: 38034, p2: 78945, p3: 10645, p4: 23049, p5: 70057 },
      { fname: 'car', popu_type: 1, p1: 3454, p2: 6535, p3: 1128, p4: 1222, p5: 8835 },
      { fname: 'car', popu_type: 2, p1: 1196, p2: 2864, p3: 469, p4: 904, p5: 3115 }
    ]
  }
}

// 执行查询（v1.13.409：填几个半径就逐圆买几次；v1.13.531：数据年月与过往年月可同时选，一次把两个月的圆都买下来）
async function executeQuery(event) {
  if (!storeInfo.value) return

  showConfirmDialog.value = false
  isLoading.value = true
  queryResults.value = []
  activeRadius.value = 0
  activeMonth.value = ''
  purchaseProgress.value = ''

  // 检查是否按下了Shift键（测试模式）
  const isTestMode = event && event.shiftKey
  const radii = getRadiiInMeters()
  // v1.13.531：购买目标 = 每个所选月份 × 每个半径 = 一次请求 = 一行履历 = 1 次配额
  const targets = purchaseTargets.value

  try {
    if (isTestMode) {
      // 测试模式：使用模拟数据，不消耗配额
      await new Promise(resolve => setTimeout(resolve, 800)) // 模拟网络延迟
      const mock = []
      const mockTargets = targets.length ? targets : [{ month: queryForm.value.cityMonth, label: '', isHistory: false }]
      for (const t of mockTargets) {
        for (const r of radii) {
          mock.push({ month: t.month, monthLabel: t.label, isHistory: !!t.isHistory, radius: r, ok: true, res: { data: generateMockData(), quotaUsed: 0 } })
        }
      }
      queryResults.value = mock
      activeRadius.value = queryResults.value[0]?.radius || 0
      activeMonth.value = queryResults.value[0]?.month || ''
      ElMessage.success('测试模式：使用模拟数据（不消耗配额）')
    } else {
      /**
       * 🔴 逐圆下单（v1.13.409），v1.13.531 起月份也参与：
       *   · 只选数据年月 ⇒ 与原来一致，每个半径 1 次；
       *   · 只选过往年月 ⇒ 只买过往月（非 admin 每圆 1 次；admin 测试 0 次）；
       *   · 两个都选 ⇒ 先买完数据年月的全部圆、再买过往年月的全部圆，各自落履历。
       *   上游 getData 一次只受理一个 radius + 一个 cityMonth ⇒ 一个圆一次 POST /query。
       * ⚠️ 不复用后端一次循环：超时/部分失败要能说清是哪个「月 + 半径」。
       */
      const plan = []
      for (const target of targets) {
        for (const r of radii) plan.push({ target, radius: r })
      }
      const items = []
      let quotaBlocked = ''
      let recoveredCount = 0
      let uncertainCount = 0
      for (const target of targets) {
        const targetLabel = target.isHistory ? `${target.label}（历史库存）` : target.label
        for (let i = 0; i < radii.length; i++) {
          const r = radii[i]
          purchaseProgress.value = `购买中 ${items.length + 1}/${plan.length}（${targetLabel} · ${(r / 1000).toFixed(2)} 公里）`
          try {
            // v1.13.521：改走 postSmartstepsQuery —— 附近 1km 有存档时先弹确认框（不扣费），
            //   确认后自动带 acceptNearReuse 重发；用户取消返回 cancelled:true（本圆未购买）
            const res = await postSmartstepsQuery({
              centerLng: storeInfo.value.longitude,
              centerLat: storeInfo.value.latitude,
              radius: r,
              radii: [r],
              // 请求全部23个服务（1002 上网标签分布：结果框不展示，但报表导出需要）
              // v1.13.529：历史月放开多码（后端按该点该月存档内容裁剪交付范围），前端照常请求全部服务
              services: STORE_SERVICE_CODES,
              // v1.13.531：按当前目标的月份下单（数据年月 / 过往年月）
              cityMonth: target.month,
              quotaUsed: 1,
              storeName: storeInfo.value.name,
              storeType: storeInfo.value.store_type || '已开业'
            })
            const d = res.data || {}
            if (d.cancelled) {
              // v1.13.521：用户在「附近有存档」确认框点了取消 ⇒ 本圆不购买、不扣费
              items.push({ month: target.month, monthLabel: target.label, isHistory: target.isHistory, radius: r, ok: false, res: null, cancelled: true, error: '' })
              continue
            }
            // 🔴 v1.13.437：三态判定走 utils/smartstepsResult.js（旧 `!refunded` 把接口失败说成无数据）
            const cls = classifyQueryResponse(d)
            items.push({ month: target.month, monthLabel: target.label, isHistory: target.isHistory, radius: r, ok: cls.ok, res: d, error: cls.detail })
          } catch (e) {
            const code = e.response?.data?.code
            // 🔴 v1.13.458 / 460：断线（无 response）与网关错误（502/503/504）≠ 购买失败。
            //   后端可能已提交事务并扣费 ⇒ 先回查履历；命中就按成功渲染，未命中才说「结果未知」。
            if (isUncertainPurchaseError(e)) {
              // 🔴 v1.13.459：本入口只立即回查一次（不等 8 秒 ⇒ 文案不写秒数），
              //   但必须让用户看到「在核对」而不是「购买失败」。
              purchaseProgress.value = recoveryProgressText(0)
              const rec = await recoverLostPurchase({ radius: r, cityMonth: target.month })
              if (rec) {
                recoveredCount++
                items.push({
                  month: target.month, monthLabel: target.label, isHistory: target.isHistory,
                  radius: r,
                  ok: true,
                  recovered: true,
                  res: {
                    data: rec.result_data,
                    quotaUsed: rec.quota_used,
                    purchaseId: rec.id,
                    fromCache: false,
                    recovered: true
                  }
                })
                continue
              }
              uncertainCount++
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
      // 中途停手时，剩下未买的圆（含另一月份的圆）必须显式标成「未购买」——⛔ 静默少买比报错更难查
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

      const sum = summarizeQueryItems(items)
      const { okCount, selfCacheCount, otherCacheCount, refundCount, failCount, paidCount, cancelledCount } = sum

      if (quotaBlocked) {
        ElMessage.warning(`已取到 ${okCount} 个圆，其余因可用次数不足未购买`)
        await requireQuota(quotaBlocked, { own: quotaInfo.value?.available ?? 0, need: 1 })
      } else if (okCount === 0) {
        // 🔴 接口失败 ≠ 该月无数据 ≠ 断线结果未知（三者的下一步动作完全不同）
        const msg = emptyResultMessage({ failCount, refundCount, uncertainCount, cancelledCount })
        if (failCount > 0) ElMessage.error(msg)
        else ElMessage.warning(msg)
      } else {
        const bits = []
        // 🔴 v1.13.463：paidCount 已含「复用别人的缓存」，算新取数要再减掉
        const freshCount = Math.max(0, paidCount - recoveredCount - otherCacheCount)
        if (freshCount > 0) bits.push(`新取数 ${freshCount} 个圆`)
        if (recoveredCount > 0) bits.push(`服务端已生成 ${recoveredCount} 个（响应中断，未重复扣费）`)
        if (selfCacheCount > 0) bits.push(`我的历史数据 ${selfCacheCount} 个（不再扣费）`)
        if (otherCacheCount > 0) bits.push(`复用已有缓存 ${otherCacheCount} 个（已计费 1 次/个）`)
        if (refundCount > 0) bits.push(`无数据返还 ${refundCount} 个`)
        if (failCount > 0) bits.push(`失败 ${failCount} 个`)
        if (uncertainCount > 0) bits.push(`结果未知 ${uncertainCount} 个（请到履历确认）`)
        if (cancelledCount > 0) bits.push(`已取消 ${cancelledCount} 个（不扣费）`)
        ElMessage.success(`购买完成：${bits.join('，')}`)
      }
    }
    
    // 显示查询结果对话框
    showQueryResultDialog.value = true
  } catch (e) {
    console.error('查询失败:', e)
    // v1.13.217：后端闸门现在带 code（own_quota_exhausted / pool_quota_exhausted）⇒ 按 code 分流，
    //   把「本账号额度空」（可采购）与「平台池空」（买也没用，须我方补上游额度）分开引导。
    const code = e.response?.data?.code
    if (code === QUOTA_REASON.OWN || code === QUOTA_REASON.POOL) {
      await requireQuota(code, { own: quotaInfo.value?.available ?? 0, need: 1 })
    } else if (isUncertainPurchaseError(e)) {
      // 🔴 v1.13.458 / 460：兜底同样的口径 —— 断线或网关错误（502/503/504）都可能已扣费，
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

// ===== 查询结果导出 Excel / PDF（复用公共截图引擎） =====
const exportCaptureCompetitors = async (centerLat, centerLng, radius, competitors) => {
  try {
    return await captureMapToCanvas(centerLat, centerLng, radius, competitors || [], 14)
  } catch (e) { console.warn('竞品截图失败:', e) }
  return null
}

const exportCaptureShopping = async (centerLat, centerLng, centers) => {
  try {
    return await captureShoppingCenterMap(centerLat, centerLng, centers || [], 14)
  } catch (e) { console.warn('购物中心截图失败:', e) }
  return null
}

const exportCaptureMapOnly = async (centerLat, centerLng, radius) => {
  try {
    return await captureMapOnlyCanvas(centerLat, centerLng, radius)
  } catch (e) { console.warn('地图截图失败:', e) }
  return null
}

// 从 queryPurchaseId 拉取详情并导出
const exportResultReport = async (type) => {
  if (!queryPurchaseId.value) {
    ElMessage.info('本次查询未生成记录，无法导出')
    return null
  }
  try {
    const { data } = await axios.get(`/api/purchase/${queryPurchaseId.value}`)
    currentDetail.value = data
    return data
  } catch (e) {
    ElMessage.error('获取查询详情失败: ' + (e.response?.data?.message || e.message))
    return null
  }
}

const handleExportExcelResult = async () => {
  exportingExcel.value = true
  try {
    ElMessage.info('正在生成Excel报表，请稍候...')
    const detail = await exportResultReport('excel')
    if (!detail) return
    const id = queryPurchaseId.value

    // 获取地图数据并截图
    let competitorScreenshot = null, shoppingCenterScreenshot = null, mapScreenshot = null
    try {
      const [compResp, shopResp] = await Promise.all([
        axios.get(`/api/purchase/${id}/competitors-for-map`),
        axios.get(`/api/purchase/${id}/shopping-centers-for-map`)
      ])
      const mapData = compResp.data
      const centerLat = mapData.center.lat
      const centerLng = mapData.center.lng
      competitorScreenshot = await exportCaptureCompetitors(centerLat, centerLng, 3000, mapData.competitors)
      try {
        const centerList = (shopResp.data.centers && Array.isArray(shopResp.data.centers)) ? shopResp.data.centers : []
        shoppingCenterScreenshot = await exportCaptureShopping(centerLat, centerLng, centerList)
      } catch (scErr) { console.warn('购物中心截图失败:', scErr) }
      try {
        const actualRadius = Array.isArray(detail.radii) ? detail.radii[0] : 3000
        mapScreenshot = await exportCaptureMapOnly(centerLat, centerLng, actualRadius)
      } catch (mErr) { console.warn('地图截图失败:', mErr) }
    } catch (mapErr) { console.warn('地图数据获取失败:', mapErr) }

    let response
    if (competitorScreenshot || shoppingCenterScreenshot) {
      response = await axios.post(`/api/purchase/${id}/export-map-excel`, {
        competitorScreenshot, shoppingCenterScreenshot, mapScreenshot
      }, { responseType: 'blob' })
    } else {
      response = await axios.get(`/api/purchase/${id}/export-excel`, { responseType: 'blob' })
    }

    const disposition = response.headers['content-disposition']
    let fileName = `${detail.store_name || '门店'}_${detail.city_month || ''}_商圈数据.xlsx`
    if (disposition) {
      const match = disposition.match(/filename\*=UTF-8''([^;]+)/)
      if (match) fileName = decodeURIComponent(match[1])
    }
    const url = window.URL.createObjectURL(new Blob([response.data]))
    const link = document.createElement('a')
    link.href = url; link.download = fileName; link.click()
    window.URL.revokeObjectURL(url)
    ElMessage.success('Excel导出成功')
  } catch (e) {
    console.error('导出Excel失败:', e)
    ElMessage.error(e.response?.data?.message || '导出Excel失败')
  } finally {
    exportingExcel.value = false
  }
}

const handleExportPDFResult = async () => {
  exportingPdf.value = true
  try {
    ElMessage.info('正在生成报表PDF，请稍候...')
    const detail = await exportResultReport('pdf')
    if (!detail) return
    const id = queryPurchaseId.value

    let competitorScreenshot = null, shoppingCenterScreenshot = null, mapScreenshot = null
    try {
      const [compResp, shopResp] = await Promise.all([
        axios.get(`/api/purchase/${id}/competitors-for-map`),
        axios.get(`/api/purchase/${id}/shopping-centers-for-map`)
      ])
      const mapData = compResp.data
      const centerLat = mapData.center.lat
      const centerLng = mapData.center.lng
      competitorScreenshot = await exportCaptureCompetitors(centerLat, centerLng, 3000, mapData.competitors)
      try {
        const centerList = (shopResp.data.centers && Array.isArray(shopResp.data.centers)) ? shopResp.data.centers : []
        shoppingCenterScreenshot = await exportCaptureShopping(centerLat, centerLng, centerList)
      } catch (scErr) { console.warn('购物中心截图失败:', scErr) }
      try {
        const actualRadius = Array.isArray(detail.radii) ? detail.radii[0] : 3000
        mapScreenshot = await exportCaptureMapOnly(centerLat, centerLng, actualRadius)
      } catch (mErr) { console.warn('地图截图失败:', mErr) }
    } catch (mapErr) { console.warn('地图数据获取失败:', mapErr) }

    const radiiStr = Array.isArray(detail.radii) ? detail.radii.join('_') + '米' : (detail.radii || '未知') + '米'
    const response = await axios.post(`/api/purchase/${id}/export-pdf-report`, {
      competitorScreenshot, shoppingCenterScreenshot, mapScreenshot,
      filename: `${detail.store_name || '门店'}_${radiiStr}_${detail.city_month || ''}_报表`
    }, { responseType: 'blob' })

    const disposition = response.headers['content-disposition']
    let pdfName = `${detail.store_name || '门店'}_${radiiStr}_${detail.city_month || ''}_报表.pdf`
    if (disposition) {
      const match = disposition.match(/filename\*=UTF-8''([^;]+)/)
      if (match) pdfName = decodeURIComponent(match[1])
    }
    const url = window.URL.createObjectURL(new Blob([response.data]))
    const link = document.createElement('a')
    link.href = url; link.download = pdfName; link.click()
    window.URL.revokeObjectURL(url)
    ElMessage.success('报表PDF导出成功')
  } catch (e) {
    console.error('报表PDF导出失败:', e)
    ElMessage.error('报表PDF导出失败: ' + (e.response?.data?.message || e.message))
  } finally {
    exportingPdf.value = false
  }
}

// 格式化结果 - 与已购报表弹窗样式一致
function formatResult(data) {
  if (!data) return '<p>暂无数据</p>'
  
  // 使用与已购报表弹窗相同的格式化函数
  // 如果data包含data属性（查询结果结构），使用它
  const resultData = data.data || data
  
  // 调用已购报表弹窗的格式化函数
  return formatResultData(resultData)
}

// 关闭
function onClose() {
  queryResults.value = []
  activeRadius.value = 0
  activeMonth.value = ''
  emit('close')
}

// ====== 数据洞察函数 ======

// 处理数据洞察
const handleDataInsight = async () => {
  if (!resultData.value) {
    ElMessage.info('暂无数据可供分析')
    return
  }
  insightLoading.value = true
  insights.value = []

  try {
    let data = resultData.value
    if (typeof data === 'string') {
      try { data = JSON.parse(data) } catch (e) { data = null }
    }
    if (data && data.apiResult) {
      data = data.apiResult
    }
    if (!data || typeof data !== 'object') {
      insights.value = [{ type: 'info', text: '暂无足够数据进行分析' }]
      return
    }

    const result = []

    // 1001 全量人口分析
    if (data['1001'] && typeof data['1001'] === 'object') {
      const d1001 = get1001Dict(data['1001'])
      const p0 = pick1001(d1001, 'P0_SUM')
      const p1 = pick1001(d1001, 'P1_SUM')
      const p2 = pick1001(d1001, 'P2_SUM')
      const p3 = pick1001(d1001, 'P3_SUM')
      const total = p0 + p1 + p2 + p3
      if (total > 0) {
        const liveRatio = Math.round((p1 / total) * 100)
        const workRatio = Math.round((p2 / total) * 100)
        const outPopRatio = Math.round((p3 / total) * 100)
        const male0 = pick1001(d1001, 'MALE0_SUM')
        const female0 = pick1001(d1001, 'FEMALE0_SUM')
        if (liveRatio > 40) {
          result.push({ type: 'positive', text: `居住人口占比 ${liveRatio}%，该区域为高密度居住区，适合面向居民的生活服务类业态` })
        } else if (workRatio > 40) {
          result.push({ type: 'positive', text: `工作人口占比 ${workRatio}%，该区域为商务办公区，适合面向白领的餐饮/零售业态` })
        } else {
          result.push({ type: 'info', text: `居住人口 ${liveRatio}% / 工作人口 ${workRatio}%，属于混合型商圈` })
        }
        if (outPopRatio > 15) {
          result.push({ type: 'warning', text: `外省到访人口占比 ${outPopRatio}%，区域跨省吸引力较强` })
        }
        if (male0 > 0 && female0 > 0) {
          const genderRatio = Math.round((male0 / female0) * 100)
          if (genderRatio > 120) {
            result.push({ type: 'info', text: `男性到访比例 ${genderRatio}%，以男性客流为主` })
          } else if (genderRatio < 80) {
            result.push({ type: 'info', text: `女性到访比例 ${Math.round((female0 / male0) * 100)}%，以女性客流为主` })
          }
        }
      }
    }

    // 1005 小时段分析
    if (data['1005'] && Array.isArray(data['1005']) && data['1005'].length > 0) {
      const weekdays = data['1005'].filter(d => d.day_type === 0)
      if (weekdays.length > 0) {
        const peak = weekdays.reduce((max, d) => (d.hour_visit || 0) > (max.hour_visit || 0) ? d : max, weekdays[0])
        if (peak) {
          result.push({ type: 'positive', text: `工作日客流高峰在 ${peak.hour_period} 点，建议在该时段加大推广力度` })
        }
      }
    }

    // 1010 教育水平分析
    if (data['1010'] && Array.isArray(data['1010']) && data['1010'].length > 0) {
      const visit = data['1010'].find(d => String(d.popu_type) === '0')
      if (visit) {
        const p2 = visit.p2 || 0; const p3 = visit.p3 || 0; const p4 = visit.p4 || 0
        const college = p2 + p3 + p4
        const total = (visit.p0 || 0) + (visit.p1 || 0) + college
        if (total > 0) {
          const collegeRatio = Math.round((college / total) * 100)
          if (collegeRatio > 50) {
            result.push({ type: 'positive', text: `本科及以上学历占比 ${collegeRatio}%，高学历人群集聚区域` })
          } else if (collegeRatio > 30) {
            result.push({ type: 'info', text: `本科及以上学历占比 ${collegeRatio}%，教育水平中等偏上` })
          }
        }
      }
    }

    // 1009 消费水平分析
    if (data['1009'] && Array.isArray(data['1009']) && data['1009'].length > 0) {
      const highSpend = data['1009'].filter(d => Number(d.level) >= 6 && String(d.popu_type) === '0')
      const totalSpend = data['1009'].filter(d => String(d.popu_type) === '0')
      if (totalSpend.length > 0) {
        const highTotal = highSpend.reduce((s, d) => s + (Number(d.pop_value) || 0), 0)
        const totalVal = totalSpend.reduce((s, d) => s + (Number(d.pop_value) || 0), 0)
        if (totalVal > 0) {
          const highRatio = Math.round((highTotal / totalVal) * 100)
          if (highRatio > 30) {
            result.push({ type: 'positive', text: `高消费人群（指数6-8）占比 ${highRatio}%，消费力强劲` })
          }
        }
      }
    }

    // 1006 停留时长分析
    if (data['1006'] && Array.isArray(data['1006']) && data['1006'].length > 0) {
      let stayLong = 0, stayTotal = 0
      data['1006'].forEach(d => {
        stayTotal += (d.stay1 || 0) + (d.stay2 || 0) + (d.stay3 || 0) + (d.stay4 || 0) + (d.stay5 || 0)
        stayLong += (d.stay4 || 0) + (d.stay5 || 0)
      })
      if (stayTotal > 0) {
        const longStayRatio = Math.round((stayLong / stayTotal) * 100)
        if (longStayRatio > 40) {
          result.push({ type: 'positive', text: `长时间停留（2小时以上）占比 ${longStayRatio}%，属于高粘性客流` })
        } else if (longStayRatio > 20) {
          result.push({ type: 'info', text: `长时间停留（2小时以上）占比 ${longStayRatio}%，客流粘性中等` })
        }
      }
    }

    // 1011 行业分布分析
    if (data['1011'] && Array.isArray(data['1011']) && data['1011'].length > 0) {
      const visit = data['1011'].find(d => String(d.popu_type) === '0')
      if (visit) {
        const industryLabels = ['金融从业者', '医务人员', '公务员&事业单位', '白领及一般职员', '工人及服务业人员', '教师', '农民及其他', '网约车司机', '外卖员', '快递员']
        const industryKeys = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10']
        let maxVal = 0, maxIdx = -1
        industryKeys.forEach((k, i) => {
          const val = Number(visit[k]) || 0
          if (val > maxVal) { maxVal = val; maxIdx = i }
        })
        if (maxIdx >= 0) {
          result.push({ type: 'info', text: `到访人群中占比最高的行业为"${industryLabels[maxIdx]}"` })
        }
      }
    }

    insights.value = result.length > 0 ? result : [{ type: 'info', text: '暂无足够数据进行分析' }]
  } catch (e) {
    console.error('数据洞察分析失败:', e)
    insights.value = [{ type: 'info', text: '数据分析时发生错误，请稍后重试' }]
  } finally {
    insightLoading.value = false
  }
}

/**
 * 把 `presetRadius`（米）写进「半径1」框。
 *
 * ⚠️ 只在传了正数时生效；否则保持 localStorage 记着的那组（地图页的老行为）。
 * ⚠️ 四舍五入到 2 位小数再 clamp：输入框是 `step=0.01 / precision=2`，
 *    直接塞 0.30000000000000004 这种浮点值会让 el-input-number 显示成一长串。
 */
function applyPresetRadius() {
  const m = Number(props.presetRadius)
  if (!Number.isFinite(m) || m <= 0) return
  queryForm.value.radius1 = Math.min(5, Math.max(0.32, Math.round(m / 10) / 100))
}

// 监听store变化
// 监听 store 变化，初始化门店信息
watch(() => props.store, (newStore) => {
  if (newStore) {
    storeInfo.value = { ...newStore }
    queryForm.value.pastMonth = ''
    applyPresetRadius()
    // 在 nextTick 后加载数据，确保 DOM 已更新
    nextTick(() => {
      loadAvailableMonths().then(() => refreshHistoryMonths())
      loadQuota()
      loadStorePurchases()
    })
  }
}, { immediate: true })
</script>

<style scoped>
.store-info {
  padding: 10px 15px;
  background: #f5f7fa;
  border-radius: 4px;
  margin-bottom: 15px;
}

.store-name {
  font-weight: bold;
  font-size: 15px;
  color: #333;
  margin-bottom: 4px;
}

.store-position {
  font-size: 12px;
  color: #666;
}

.radius-unit {
  margin-left: 8px;
  color: #999;
  font-size: 12px;
}

.query-info {
  font-size: 12px;
  color: #666;
  margin-bottom: 15px;
}

/* v1.13.408：4 个半径框只取 1 个圆 —— 这句必须看得清（12px 用 #646a73 而不是 #909399，
   #909399 在白底只有 2.85:1，不达 AA）。 */
.query-info-tip {
  display: block;
  margin-top: 4px;
  color: #646a73;
}

/* 确认框里「同门店同月份买过的半径命中缓存不扣费」—— 说明性文字，不能用浅灰 */
.confirm-note {
  color: #646a73;
  font-size: 12px;
  line-height: 1.7;
}

.quota-section {
  padding: 10px 0;
  border-top: 1px solid #eee;
}

.quota-label {
  font-size: 12px;
  color: #666;
  margin-bottom: 5px;
}

.quota-display {
  display: flex;
  align-items: baseline;
  gap: 4px;
}

.quota-number {
  font-size: 28px;
  font-weight: bold;
  color: #764ba2;
}

.quota-label {
  font-size: 14px;
  color: #666;
}

.result-dialog-content {
  max-height: 70vh;
  overflow-y: auto;
}

/* 多半径结果切换条（v1.13.409）：一个圆一套数据，导出/PDF 只导当前选中的这一档 */
.result-radius-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-bottom: 8px;
  margin-bottom: 6px;
  border-bottom: 1px dashed #e4e7ed;
}

.result-radius-label {
  font-size: 13px;
  /* 364 文本层级：regular 已下沉到 #4b5563（⛔ 不许硬写 #606266） */
  color: #4b5563;
}

.result-radius-hint {
  font-size: 12px;
  /* 次要文字：#909399 对白底只有 3.08:1，本文件统一用 #646a73 */
  color: #646a73;
}

.no-result {
  text-align: center;
  padding: 30px;
  color: #999;
}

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

.store-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.has-history {
  font-size: 16px;
  cursor: pointer;
}

.history-section {
  margin-bottom: 15px;
  padding: 10px;
  background: #fff8e6;
  border-radius: 4px;
  text-align: center;
}

.no-history {
  color: #999;
  font-size: 13px;
}

.loading {
  text-align: center;
  padding: 40px;
  color: #999;
}

/* 详情对话框样式（与MyAccountView保持一致） */
.detail-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 40px;
  color: #666;
}

.detail-content {
  max-height: 70vh;
  overflow-y: auto;
}

.detail-info {
  padding: 12px;
  background: #f5f7fa;
  border-radius: 6px;
  margin-bottom: 16px;
}

.detail-info p {
  margin: 8px 0;
  font-size: 14px;
  color: #666;
}

.detail-result h4 {
  margin: 16px 0 12px 0;
  color: #333;
  font-size: 15px;
}

.result-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* v1.13.429：与「购买履历 → 查询结果详情」同款两栏（左表 / 右图） */
.result-two-col {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.result-charts {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.chart-card {
  border: 1px solid var(--border-color, #e4e7ed);
  border-radius: 6px;
  padding: 8px 10px;
  background: var(--bg-card, #fff);
}
.chart-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary, #303133);
  margin-bottom: 6px;
}
.chart-box {
  width: 100%;
  height: 220px;
}
@media (max-width: 900px) {
  .result-two-col { grid-template-columns: 1fr; }
}

.result-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 12px;
  background: #fff;
  border: 1px solid #eee;
  border-radius: 4px;
}

.result-label {
  color: #764ba2;
  font-weight: 600;
  font-size: 13px;
}

.result-value {
  color: #333;
  font-weight: 500;
}

.no-result {
  text-align: center;
  padding: 30px;
  color: #999;
}

.pop-group {
  margin-bottom: 16px;
  padding-bottom: 12px;
  border-bottom: 1px dashed #eee;
}

.pop-group:last-child {
  border-bottom: none;
}

/* 表格样式 - 使用 :deep() 穿透 v-html */
.result-dialog-content :deep(.data-table) {
  width: 100%;
  border-collapse: collapse !important;
  margin: 8px 0;
  font-size: 13px;
  border: 1px solid #ddd !important;
}

.result-dialog-content :deep(.data-table th),
.result-dialog-content :deep(.data-table td) {
  padding: 10px 12px;
  border: 1px solid #ddd !important;
}

.result-dialog-content :deep(.data-table th) {
  background: #f8f5fa !important;
  color: #764ba2 !important;
  font-weight: 600 !important;
}

.result-dialog-content :deep(.data-table td) {
  background: #fff !important;
  color: #333 !important;
}

.result-dialog-content :deep(.data-table tr:hover td) {
  background: #f9f9ff !important;
}

.result-dialog-content :deep(.data-table td.num) {
  text-align: right !important;
  font-family: 'Monaco', 'Menlo', monospace !important;
}

.result-dialog-content :deep(.detail-result) {
  margin-bottom: 16px;
}

.result-dialog-content :deep(.detail-result h4) {
  margin: 16px 0 10px 0;
  color: #333;
  font-size: 15px;
}

.result-dialog-content :deep(.pop-group) {
  margin-bottom: 16px;
}

.result-dialog-content :deep(.group-header) {
  font-weight: 600;
  color: #764ba2;
  margin-bottom: 8px;
}

.result-dialog-content :deep(.group-total) {
  float: right;
  color: #764ba2;
}

/* 已购报表弹窗表格样式 */
.detail-content :deep(.data-table) {
  width: 100%;
  border-collapse: collapse !important;
  margin: 8px 0;
  font-size: 13px;
  border: 1px solid #ddd !important;
}

.detail-content :deep(.data-table th),
.detail-content :deep(.data-table td) {
  padding: 10px 12px;
  border: 1px solid #ddd !important;
}

.detail-content :deep(.data-table th) {
  background: #f8f5fa !important;
  color: #764ba2 !important;
  font-weight: 600 !important;
}

.detail-content :deep(.data-table td) {
  background: #fff !important;
  color: #333 !important;
}

.detail-content :deep(.data-table tr:hover td) {
  background: #f9f9ff !important;
}

.detail-content :deep(.data-table td.num) {
  text-align: right !important;
  font-family: 'Monaco', 'Menlo', monospace !important;
}

.detail-content :deep(.detail-result) {
  margin-bottom: 16px;
}

.detail-content :deep(.detail-result h4) {
  margin: 16px 0 10px 0;
  color: #333;
  font-size: 15px;
}

.detail-content :deep(.pop-group) {
  margin-bottom: 16px;
}

.detail-content :deep(.group-header) {
  font-weight: 600;
  color: #764ba2;
  margin-bottom: 8px;
}

/* ====== 数据洞察样式（从 MyAccountView 移植）====== */

.dialog-header-flex {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 16px;
  font-weight: 600;
}

.dialog-header-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.btn-insight {
  --el-button-bg-color: #f08080;
  --el-button-border-color: #f08080;
  --el-button-hover-bg-color: #e06060;
  --el-button-hover-border-color: #e06060;
  --el-button-active-bg-color: #d05050;
  --el-button-active-border-color: #d05050;
}

/* 洞察区域 */
.insight-section {
  margin-bottom: 16px;
  padding: 12px;
  background: #f9f8ff;
  border: 1px solid #e8e0f0;
  border-radius: 8px;
}

/* AI 选址建议区 */
.ai-advice-section {
  margin-bottom: 16px;
  padding: 12px;
  background: linear-gradient(135deg, #f0f9eb 0%, #fdf6ec 100%);
  border: 1px solid #e1f3d8;
  border-radius: 8px;
}
.ai-advice-section h4 {
  margin: 0 0 8px 0;
  font-size: 14px;
  color: #333;
}
.ai-advice-meta {
  display: flex;
  gap: 6px;
  margin-bottom: 8px;
}
/* v1.13.451：缓存生成时间（与 tag 同一行右侧，弱化处理） */
.ai-advice-cache-time {
  align-self: center;
  font-size: 12px;
  color: var(--text-secondary);
}
.ai-advice-content {
  font-size: 13px;
  line-height: 1.8;
  color: #303133;
  white-space: pre-wrap;
  word-break: break-word;
  background: rgba(255, 255, 255, 0.7);
  border-radius: 6px;
  padding: 10px;
}

.insight-section h4 {
  margin: 0 0 10px 0;
  font-size: 14px;
  color: #333;
}

.insight-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  margin-bottom: 6px;
  border-radius: 6px;
  font-size: 13px;
  line-height: 1.5;
}

.insight-item:last-child {
  margin-bottom: 0;
}

.insight-positive {
  background: #f0f9eb;
  border-left: 3px solid #67c23a;
}

.insight-warning {
  background: #fef0f0;
  border-left: 3px solid #f56c6c;
}

.insight-info {
  background: var(--el-color-primary-light-9);
  border-left: 3px solid var(--brand-primary);
}

.insight-icon {
  flex-shrink: 0;
  font-size: 15px;
}

.insight-text {
  color: #333;
}

</style>