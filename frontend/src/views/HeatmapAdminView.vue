<template>
  <div class="heatmap-admin">
    <div class="ha-head">
      <div class="ha-head-left">
        <h2>热力图层</h2>
        <span class="ha-sub">平台级热力图（集团共享，用户端只读）</span>
      </div>
      <div class="ha-stats">
        <span class="stat-item">图层 <strong>{{ layers.length }}</strong></span>
        <span class="stat-divider" />
        <span class="stat-item">占用 <strong>{{ totalMB }} MB</strong></span>
        <span class="stat-divider" />
        <span class="stat-item">用户可见 <strong>{{ visibleCount }}</strong></span>
        <el-button size="small" :loading="loading" @click="load">刷新</el-button>
      </div>
    </div>

    <el-alert type="info" :closable="false" show-icon class="ha-tip">
      <template #title>上传入口是离线脚本（不在本页）</template>
      <template #default>
        <div class="ha-tip-body">
          用美团热力截屏工具导出整城图片后，在开发机执行：
          <code>node backend/scripts/import-heatmap.mjs &lt;工具输出目录|zip&gt; --server &lt;地址&gt; --user &lt;admin&gt; --password &lt;密码&gt;</code>
          同一城市重复导入会覆盖旧图（只保留最新一期）；「下架」后用户端不可见但图片保留，可随时重新上架。
        </div>
      </template>
    </el-alert>

    <el-table
      v-loading="loading"
      :data="layers"
      size="small"
      border
      stripe
      class="ha-table"
      empty-text="还没有热力图层，请用导入脚本上传"
    >
      <el-table-column label="城市" width="110">
        <template #default="{ row }">
          <span class="city">{{ row.cityName }}</span>
        </template>
      </el-table-column>

      <el-table-column label="省份" width="100">
        <template #default="{ row }">{{ row.province || '-' }}</template>
      </el-table-column>

      <el-table-column label="期数" width="110">
        <template #default="{ row }">{{ row.period || '-' }}</template>
      </el-table-column>

      <el-table-column label="网格" width="126">
        <template #default="{ row }">{{ row.cols }} × {{ row.rows }}（{{ row.tileCount }} 张）</template>
      </el-table-column>

      <el-table-column label="尺寸" width="110">
        <template #default="{ row }">{{ row.width }} × {{ row.height }}</template>
      </el-table-column>

      <el-table-column label="大小" width="90">
        <template #default="{ row }">{{ fmtBytes(row.bytes) }}</template>
      </el-table-column>

      <el-table-column label="四至（北 / 南 / 东 / 西）" min-width="260">
        <template #default="{ row }">
          <span class="bounds" :title="boundsFull(row)">{{ boundsShort(row) }}</span>
        </template>
      </el-table-column>

      <el-table-column label="更新时间" width="150">
        <template #default="{ row }">{{ formatUtcDateTime(row.updatedAt) }}</template>
      </el-table-column>

      <el-table-column label="上架" width="120">
        <template #default="{ row }">
          <span class="vis-cell">
            <el-switch
              :model-value="row.visible"
              :loading="busyId === row.id"
              :aria-label="`${row.cityName} 热力图层上架状态`"
              @change="(v) => toggleVisible(row, v)"
            />
            <span class="vis-text" :class="{ off: !row.visible }">{{ row.visible ? '上架' : '已下架' }}</span>
          </span>
        </template>
      </el-table-column>

      <el-table-column label="操作" width="90" fixed="right">
        <template #default="{ row }">
          <el-button
            type="danger"
            link
            size="small"
            :loading="busyId === row.id"
            :aria-label="`删除 ${row.cityName} 热力图层`"
            @click="removeLayer(row)"
          >删除</el-button>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<script setup>
/**
 * 平台热力图层管理（v1.13.544）—— 仅 admin
 *
 * 数据源（后端全部 requireAdmin）：
 *   GET    /api/heatmaps/admin/list      → { success, layers[], totalBytes }
 *   PATCH  /api/heatmaps/admin/:id       → { visible } 上下架（下架后用户端不可见，读图 404）
 *   DELETE /api/heatmaps/admin/:id       → 删行 + 删磁盘图片
 * 导入不走本页：admin 在开发机跑 backend/scripts/import-heatmap.mjs（POST /api/heatmaps/admin/import）。
 */
import { ref, computed, onMounted } from 'vue'
import api from '@/utils/api.js'
import { ElMessage, ElMessageBox } from 'element-plus'
import { formatUtcDateTime } from '@/utils/datetime.js'

const layers = ref([])
const totalBytes = ref(0)
const loading = ref(false)
const busyId = ref(null)

const visibleCount = computed(() => layers.value.filter((r) => r.visible).length)
const totalMB = computed(() => (Number(totalBytes.value || 0) / 1024 / 1024).toFixed(1))

function fmtBytes(n) {
  const b = Number(n || 0)
  if (!b) return '-'
  if (b >= 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(b / 1024))} KB`
}

const boundsShort = (row) => {
  const b = row.bounds || {}
  const f = (v) => (Number.isFinite(Number(v)) ? Number(v).toFixed(4) : '-')
  return `${f(b.north)} / ${f(b.south)} / ${f(b.east)} / ${f(b.west)}`
}
const boundsFull = (row) => {
  const b = row.bounds || {}
  return `N ${b.north}  S ${b.south}  E ${b.east}  W ${b.west}`
}

const errMsg = (e, fallback) => (e && e.response && e.response.data && e.response.data.message) || fallback

async function load() {
  loading.value = true
  try {
    const res = await api.get('/heatmaps/admin/list')
    if (res && res.success) {
      layers.value = Array.isArray(res.layers) ? res.layers : []
      totalBytes.value = Number(res.totalBytes || 0)
    } else {
      ElMessage.error((res && res.message) || '获取热力图层失败')
    }
  } catch (e) {
    ElMessage.error(errMsg(e, '获取热力图层失败'))
  } finally {
    loading.value = false
  }
}

async function toggleVisible(row, value) {
  if (!row || busyId.value) return
  busyId.value = row.id
  try {
    const res = await api.patch(`/heatmaps/admin/${row.id}`, { visible: !!value })
    if (res && res.success) {
      row.visible = !!(res.layer ? res.layer.visible : value)
      ElMessage.success(row.visible ? '已上架' : '已下架（用户端不可见）')
    } else {
      ElMessage.error((res && res.message) || '操作失败')
    }
  } catch (e) {
    ElMessage.error(errMsg(e, '操作失败'))
  } finally {
    busyId.value = null
  }
}

async function removeLayer(row) {
  if (!row || busyId.value) return
  try {
    await ElMessageBox.confirm(
      `确认删除「${row.cityName}」的热力图层？删除后用户端立即不可见，磁盘图片同时删除，不可恢复。`,
      '删除热力图层',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }
    )
  } catch (e) {
    return
  }
  busyId.value = row.id
  try {
    const res = await api.delete(`/heatmaps/admin/${row.id}`)
    if (res && res.success) {
      ElMessage.success('已删除')
      await load()
    } else {
      ElMessage.error((res && res.message) || '删除失败')
    }
  } catch (e) {
    ElMessage.error(errMsg(e, '删除失败'))
  } finally {
    busyId.value = null
  }
}

onMounted(load)
</script>

<style scoped>
.heatmap-admin {
  padding: 20px 24px;
  height: 100%;
  overflow-y: auto;
  box-sizing: border-box;
  background: #f5f7fa;
}

.ha-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.ha-head-left {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.ha-head-left h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--text-primary);
}

.ha-sub {
  font-size: 12px;
  color: var(--text-secondary);
}

.ha-stats {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  color: var(--text-regular);
}

.ha-stats .stat-divider {
  width: 1px;
  height: 12px;
  background: #dcdfe6;
}

.ha-stats .stat-item strong {
  color: var(--brand-primary);
  font-variant-numeric: tabular-nums;
}

.ha-tip {
  margin-bottom: 12px;
}

.ha-tip-body {
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-regular);
}

.ha-tip-body code {
  display: inline-block;
  padding: 1px 6px;
  margin: 2px 0;
  border-radius: 3px;
  background: #f3f5f9;
  color: var(--text-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  word-break: break-all;
}

.ha-table .city {
  font-weight: 600;
  color: var(--text-primary);
}

.ha-table .bounds {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: var(--text-regular);
}

.vis-cell {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.vis-text {
  font-size: 12px;
  color: var(--brand-primary);
}

.vis-text.off {
  color: var(--text-secondary);
}
</style>
