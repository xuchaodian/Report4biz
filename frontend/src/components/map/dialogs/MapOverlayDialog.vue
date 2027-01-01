<template>
  <el-dialog
    :model-value="visible"
    width="640px"
    class="dialog-fancy overlay-mgr-dialog"
    draggable
    append-to-body
    :close-on-click-modal="false"
    @update:model-value="$emit('update:visible', $event)"
  >
    <template #header>
      <div class="dialog-header-fancy">
        <span class="dhf-icon" style="background:#e8f1ff;color:#2563eb;"><AppIcon><Picture /></AppIcon></span>
        <div>
          <div class="dhf-title">我的叠加图</div>
          <div class="dhf-sub">上传热力图 / 地图截图，自动识别或手动配准后叠加显示；仅自己可见</div>
        </div>
      </div>
    </template>

    <!-- 数据外发开关（v1.13.541）：自动识别会把上传的图片发给火山方舟识图。
         与「AI 选址建议」共用同一个开关偏好（utils/aiEgress.js 唯一实现，⛔ 不自己读写 localStorage）。 -->
    <div class="mo-egress-bar">
      <el-switch
        v-model="aiEgressAllowed"
        size="small"
        aria-label="允许将图片发送至第三方 AI（火山方舟）自动识别定位"
      />
      <span class="mo-egress-text">允许将上传的图片发送至第三方 AI（火山方舟）自动识别地标并配准定位</span>
    </div>

    <!-- 上传区 -->
    <div class="mo-upload">
      <div class="mo-upload-row">
        <el-button type="primary" plain @click="pickFile">选择图片</el-button>
        <span class="mo-upload-file" :title="picked ? picked.name : ''">
          {{ picked ? `${picked.name}（${sizeText(picked.size)}）` : '支持 PNG / JPEG / WebP，单张 ≤ 10MB；大图上传时自动压缩' }}
        </span>
      </div>
      <div v-if="picked" class="mo-upload-row">
        <el-input
          v-model="newName"
          maxlength="60"
          clearable
          placeholder="叠加图名称（可选，默认取文件名）"
          aria-label="叠加图名称"
        />
        <el-button type="primary" :loading="uploading || locating" @click="submitUpload(true)">
          上传并自动识别定位
        </el-button>
        <el-button :loading="uploading" :disabled="locating" @click="submitUpload(false)">
          {{ coordsParsed.bounds ? '按四角坐标配准' : '上传并配准' }}
        </el-button>
        <el-button text :disabled="uploading || locating" @click="cancelPick">取消</el-button>
      </div>
      <!-- 四角坐标（v1.13.540）：粘上图片角点经纬度 ⇒ 上传即完成配准，不用再拖手柄 -->
      <div v-if="picked" class="mo-coords">
        <div class="mo-coords-head">
          <span class="mo-coords-label">四角坐标（可选）</span>
          <span class="mo-coords-tip">每行「经度, 纬度」，填任意两对角即可；不填则上传后拖手柄</span>
        </div>
        <el-input
          v-model="coordsText"
          type="textarea"
          :rows="2"
          resize="none"
          placeholder="例：左上 119.824834, 31.874901&#10;      右下 120.124345, 31.745085"
          aria-label="四角坐标（可选）"
        />
        <div v-if="coordsParsed.bounds" class="mo-coords-ok">
          已识别 {{ coordsParsed.points.length }} 个角点 → 北 {{ fmt(coordsParsed.bounds.north) }} · 南 {{ fmt(coordsParsed.bounds.south) }} · 西 {{ fmt(coordsParsed.bounds.west) }} · 东 {{ fmt(coordsParsed.bounds.east) }}
        </div>
        <div v-else-if="coordsParsed.error" class="mo-coords-err">{{ coordsParsed.error }}</div>
      </div>
      <div v-if="optimizedNote" class="mo-opt-note">{{ optimizedNote }}</div>
      <input
        ref="fileInputRef"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        class="mo-file-input"
        aria-label="选择叠加图图片"
        tabindex="-1"
        @change="onFileChange"
      />
    </div>

    <!-- 自动识别结果（v1.13.541）：只给建议四至，用户点「应用配准并定位」后才落库并 fitBounds -->
    <div
      v-if="locating || locateResult"
      class="mo-locate-panel"
      :class="{ 'is-ok': locateResult && locateResult.ok, 'is-fail': locateResult && !locateResult.ok }"
    >
      <div v-if="locating" class="mo-locate-loading">
        <el-icon class="is-loading"><Loading /></el-icon>
        <span>正在识别图中地标并匹配地图坐标（约 10~30 秒）{{ locatingName ? `：${locatingName}` : '' }}</span>
      </div>
      <template v-else-if="locateResult && locateResult.ok">
        <div class="mo-locate-head">
          <el-icon class="mo-locate-ok-icon"><CircleCheck /></el-icon>
          <span class="mo-locate-title">识别完成：{{ locateResult.overlayName }}</span>
          <span class="mo-locate-stat">
            匹配 {{ locateResult.data.matchedCount }} / {{ locateResult.data.total }} 个地标，平均残差约 {{ locateResult.data.residualMeters }} 米
          </span>
        </div>
        <div class="mo-locate-bounds">
          建议四至（GCJ-02）：北 {{ fmt(locateResult.data.bounds.north) }} · 南 {{ fmt(locateResult.data.bounds.south) }} · 西 {{ fmt(locateResult.data.bounds.west) }} · 东 {{ fmt(locateResult.data.bounds.east) }}
        </div>
        <div class="mo-locate-tags">
          <el-tag
            v-for="(l, idx) in locateResult.data.inliers"
            :key="'in' + idx"
            size="small"
            type="success"
            effect="plain"
            class="mo-locate-tag"
          >
            {{ l.name }}<span class="mo-locate-tag-r">{{ l.residualMeters }}m</span>
          </el-tag>
          <el-tag
            v-for="(l, idx) in locateResult.data.outliers"
            :key="'out' + idx"
            size="small"
            type="info"
            effect="plain"
            class="mo-locate-tag"
          >{{ l.name }}（未采用）</el-tag>
        </div>
        <div class="mo-locate-actions">
          <el-button type="primary" size="small" :loading="applyingLocate" @click="applyLocate">应用配准并定位</el-button>
          <el-button size="small" text @click="dismissLocateResult">放弃</el-button>
          <span class="mo-locate-tip">应用后可继续在地图上拖四角手柄微调</span>
        </div>
      </template>
      <template v-else-if="locateResult">
        <div class="mo-locate-fail-head">
          <el-icon class="mo-locate-fail-icon"><WarningFilled /></el-icon>
          <span class="mo-locate-title">自动识别未完成：{{ locateResult.overlayName }}</span>
        </div>
        <div class="mo-locate-fail-msg">{{ locateResult.message }}</div>
        <div class="mo-locate-actions">
          <el-button size="small" text @click="dismissLocateResult">知道了</el-button>
        </div>
      </template>
    </div>

    <!-- 我的叠加图列表：容量用量（v1.13.543，与后端上限同口径：20 张 / 50MB） -->
    <div
      class="mo-usage"
      :class="{ 'is-near': overlayUsagePercent >= 80 }"
      aria-label="叠加图存储用量"
    >
      已用 {{ overlayStore.overlays.length }}/{{ MAX_PER_USER }} 张 · {{ sizeText(overlayUsageBytes) }} / {{ MAX_TOTAL_MB }} MB
    </div>
    <div class="mo-list">
      <div v-if="overlayStore.loading && overlayStore.overlays.length === 0" class="mo-empty">加载中…</div>
      <div v-else-if="overlayStore.overlays.length === 0" class="mo-empty">
        还没有叠加图。上传一张热力图或地图截图，拖动四角手柄对齐地标即可使用。
      </div>
      <div v-for="o in overlayStore.overlays" :key="o.id" class="mo-item">
        <div class="mo-thumb">
          <img v-if="overlayStore.imageUrls[o.id]" :src="overlayStore.imageUrls[o.id]" :alt="o.name" />
          <span v-else class="mo-thumb-ph">图</span>
        </div>
        <div class="mo-main">
          <div class="mo-name-row">
            <span class="mo-name" :title="o.name">{{ o.name }}</span>
            <el-tag size="small" :type="o.hasBounds ? 'success' : 'warning'" effect="light">
              {{ o.hasBounds ? '已配准' : '未配准' }}
            </el-tag>
          </div>
          <div class="mo-meta">
            <span v-if="o.hasBounds">北 {{ fmt(o.north) }} · 南 {{ fmt(o.south) }} · 西 {{ fmt(o.west) }} · 东 {{ fmt(o.east) }}</span>
            <span v-else>尚未在地图上配准，暂不能显示</span>
          </div>
          <div class="mo-ctrl-row">
            <label class="mo-ctrl">
              <span>显示</span>
              <el-switch
                :model-value="!!o.hasBounds && o.visible"
                :disabled="!o.hasBounds"
                size="small"
                :aria-label="`显示 ${o.name}`"
                @update:model-value="(v) => toggleVisible(o, v)"
              />
            </label>
            <label class="mo-ctrl">
              <span>透明度</span>
              <el-slider
                :model-value="o.opacity"
                :min="0.1"
                :max="1"
                :step="0.05"
                size="small"
                :disabled="!o.hasBounds"
                :show-tooltip="false"
                :aria-label="`${o.name} 透明度`"
                style="width: 110px;"
                @update:model-value="(v) => changeOpacity(o, v)"
              />
              <span class="mo-opacity-val">{{ Math.round((o.opacity ?? 0) * 100) }}%</span>
            </label>
          </div>
        </div>
        <div class="mo-actions">
          <el-button
            size="small"
            type="primary"
            :loading="locating && locatingId === o.id"
            :disabled="locating && locatingId !== o.id"
            @click="runAutoLocate(o)"
          >
            自动识别
          </el-button>
          <el-button size="small" type="primary" plain :disabled="locating" @click="$emit('calibrate', o)">
            {{ o.hasBounds ? '重新配准' : '配准' }}
          </el-button>
          <el-button size="small" text @click="renameOverlay(o)">重命名</el-button>
          <el-button size="small" text type="danger" @click="deleteOverlay(o)">删除</el-button>
        </div>
      </div>
    </div>

    <template #footer>
      <span class="mo-footer-note">叠加图是个人资产，其他账号不可见</span>
      <el-button @click="$emit('update:visible', false)">关闭</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Picture, Loading, CircleCheck, WarningFilled } from '@element-plus/icons-vue'
import AppIcon from '@/components/AppIcon.vue'
import { useMapOverlayStore } from '@/stores/mapOverlay'
import { parseCornerCoords } from '@/utils/overlayBounds.js'
// v1.13.543：上传前压缩（大图 → WebP ≤4096px），控制服务器容量并加快地图叠加/缩略图加载
import { optimizeImageForUpload } from '@/utils/imageOptimize.js'
// v1.13.541：自动识别会把图片外发火山方舟 —— 知情提示 + 开关统一走 utils/aiEgress（唯一实现）
import { useAiEgressAllowed, ensureOverlayEgressConsent } from '@/utils/aiEgress'

const props = defineProps({
  visible: Boolean
})
const emit = defineEmits(['update:visible', 'calibrate', 'locate'])

const overlayStore = useMapOverlayStore()
const { aiEgressAllowed } = useAiEgressAllowed()

const fileInputRef = ref(null)
const picked = ref(null)
const newName = ref('')
const coordsText = ref('')
const uploading = ref(false)
// v1.13.541：自动识别状态（结果只给建议，确认后才落库）
const locating = ref(false)
const locatingId = ref(null)
const locatingName = ref('')
const locateResult = ref(null)
const applyingLocate = ref(false)
const opacityTimers = new Map()
const togglingIds = new Set()
// v1.13.543：上传后提示图片被自动压缩的结果（如 原 4.2MB → 0.6MB）
const optimizedNote = ref('')

const MAX_BYTES = 10 * 1024 * 1024
const ACCEPT_TYPES = ['image/png', 'image/jpeg', 'image/webp']
// ⚠️ 与后端 routes/mapOverlays.js 的 MAX_PER_USER / MAX_TOTAL_BYTES_PER_USER 保持同口径
const MAX_PER_USER = 20
const MAX_TOTAL_MB = 50

const fmt = (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : Number(v).toFixed(6))
const sizeText = (n) => {
  const v = Number(n) || 0
  if (v >= 1024 * 1024) return `${(v / 1024 / 1024).toFixed(1)} MB`
  if (v <= 0) return '0 KB'
  return `${Math.max(1, Math.round(v / 1024))} KB`
}

const coordsParsed = computed(() => parseCornerCoords(coordsText.value))
const overlayUsageBytes = computed(() =>
  overlayStore.overlays.reduce((s, o) => s + (Number(o.size) || 0), 0)
)
const overlayUsagePercent = computed(() =>
  Math.min(100, (overlayUsageBytes.value / (MAX_TOTAL_MB * 1024 * 1024)) * 100)
)

function clearPicked() {
  picked.value = null
  newName.value = ''
  coordsText.value = ''
  optimizedNote.value = ''
  if (fileInputRef.value) fileInputRef.value.value = ''
}

function pickFile() {
  fileInputRef.value?.click()
}

function onFileChange(e) {
  const file = e.target?.files?.[0]
  if (!file) return
  const typeOk = ACCEPT_TYPES.includes(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name || '')
  if (!typeOk) {
    ElMessage.warning('仅支持 PNG / JPEG / WebP 图片')
    clearPicked()
    return
  }
  if (file.size > MAX_BYTES) {
    ElMessage.warning('图片不能超过 10MB')
    clearPicked()
    return
  }
  picked.value = file
  newName.value = String(file.name || '').replace(/\.[^.]+$/, '').slice(0, 60)
}

function cancelPick() {
  clearPicked()
}

/** 自动识别的外发门禁：开关关着 ⇒ 直接拦截；首次 ⇒ 弹知情确认（取消则中止，不调模型） */
async function ensureLocateEgressConsent() {
  if (!aiEgressAllowed.value) {
    ElMessage.warning('已关闭「允许将图片发送至第三方 AI」，请打开弹窗顶部的开关后再试')
    return false
  }
  return await ensureOverlayEgressConsent()
}

/**
 * 自动识别定位（v1.13.541）：
 * @param {object} o 叠加图行
 * @param {boolean} [checkConsent=true] 上传后自动触发时为 false（上传前已过门禁）
 */
async function runAutoLocate(o, checkConsent = true) {
  if (!o || locating.value) return
  if (checkConsent && !(await ensureLocateEgressConsent())) return
  locating.value = true
  locatingId.value = o.id
  locatingName.value = o.name
  locateResult.value = null
  try {
    const res = await overlayStore.autoLocate(o.id)
    if (res.success) {
      locateResult.value = { ok: true, overlayId: o.id, overlayName: o.name, data: res.data }
      ElMessage.success('识别完成，请确认后应用配准')
    } else {
      locateResult.value = { ok: false, overlayId: o.id, overlayName: o.name, message: res.message || '自动识别失败' }
    }
  } finally {
    locating.value = false
    locatingId.value = null
    locatingName.value = ''
  }
}

function dismissLocateResult() {
  locateResult.value = null
}

/** 应用自动识别结果：写入四至并置为显示 → 关弹窗并让地图 fitBounds 到该范围 */
async function applyLocate() {
  const r = locateResult.value
  if (!r || !r.ok || applyingLocate.value) return
  const b = r.data && r.data.bounds
  if (!b) return
  applyingLocate.value = true
  try {
    const res = await overlayStore.update(r.overlayId, {
      north: b.north,
      south: b.south,
      east: b.east,
      west: b.west,
      visible: true
    })
    if (!res.success) {
      ElMessage.error(res.message || '保存配准失败')
      return
    }
    locateResult.value = null
    ElMessage.success('已自动配准并显示')
    emit('update:visible', false)
    emit('locate', res.data)
  } finally {
    applyingLocate.value = false
  }
}

async function submitUpload(autoLocate = false) {
  if (!picked.value || uploading.value || locating.value) return
  // 填了四角坐标 ⇒ 解析成四至随上传一起提交，成功后直接落图；未填 ⇒ 拖手柄配准或自动识别
  const parsed = coordsParsed.value
  if (coordsText.value.trim() && parsed.error) {
    ElMessage.warning(parsed.error)
    return
  }
  const bounds = parsed.bounds
  // 自动识别会把图片外发到第三方 AI ⇒ 上传前先过开关 + 知情确认（取消就什么都不发）
  if (autoLocate && !bounds && !(await ensureLocateEgressConsent())) return
  uploading.value = true
  try {
    // v1.13.543：上传前压缩（大图 → WebP ≤4096px）；失败/不支持则原样上传，不阻断
    let fileToUpload = picked.value
    let optNote = ''
    try {
      const opt = await optimizeImageForUpload(picked.value)
      if (opt && opt.optimized) {
        fileToUpload = opt.file
        optNote = `图片已自动优化：${sizeText(opt.originalBytes)} → ${sizeText(opt.bytes)}（${opt.width}×${opt.height}${opt.mime === 'image/webp' ? '，WebP' : ''}）`
      }
    } catch (_) { /* 优化失败 ⇒ 用原文件 */ }
    const res = await overlayStore.upload(fileToUpload, newName.value, bounds)
    if (!res.success) {
      ElMessage.error(res.message || '上传失败')
      return
    }
    const row = res.data
    clearPicked()
    if (optNote) optimizedNote.value = optNote
    await overlayStore.ensureUrl(row.id)
    const optTip = optNote ? `（${optNote}）` : ''
    if (bounds) {
      emit('update:visible', false)
      ElMessage.success(`已按四角坐标完成配准并显示${optTip}`)
      emit('locate', row)
    } else if (autoLocate) {
      // 留在弹窗内跑自动识别（结果 / 失败都显示在结果面板，用户确认后再落库）
      await runAutoLocate(row, false)
    } else {
      emit('update:visible', false)
      ElMessage.success(`上传成功，请在地图上拖动四角手柄配准${optTip}`)
      emit('calibrate', row)
    }
  } finally {
    uploading.value = false
  }
}

async function toggleVisible(o, v) {
  if (!o || !o.hasBounds || togglingIds.has(o.id)) return
  togglingIds.add(o.id)
  try {
    const res = await overlayStore.update(o.id, { visible: !!v })
    if (!res.success) ElMessage.error(res.message || '保存失败')
  } finally {
    togglingIds.delete(o.id)
  }
}

function changeOpacity(o, v) {
  // 乐观更新，滑块即时跟手；350ms 防抖再落库（同时驱动地图上的实时预览）
  o.opacity = v
  const old = opacityTimers.get(o.id)
  if (old) clearTimeout(old)
  opacityTimers.set(o.id, setTimeout(async () => {
    opacityTimers.delete(o.id)
    const res = await overlayStore.update(o.id, { opacity: o.opacity })
    if (!res.success) {
      ElMessage.error(res.message || '透明度保存失败')
      await overlayStore.fetchOverlays()
    }
  }, 350))
}

async function renameOverlay(o) {
  try {
    const { value } = await ElMessageBox.prompt('请输入新的名称', '重命名叠加图', {
      inputValue: o.name,
      confirmButtonText: '保存',
      cancelButtonText: '取消',
      inputValidator: (v) => (v && String(v).trim() ? true : '名称不能为空')
    })
    const res = await overlayStore.update(o.id, { name: String(value).trim() })
    if (!res.success) ElMessage.error(res.message || '重命名失败')
  } catch (e) { /* 取消 */ }
}

async function deleteOverlay(o) {
  try {
    await ElMessageBox.confirm(`确定删除叠加图「${o.name}」？删除后不可恢复。`, '删除叠加图', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消'
    })
  } catch (e) { return }
  const res = await overlayStore.remove(o.id)
  if (res.success) ElMessage.success('已删除')
  else ElMessage.error(res.message || '删除失败')
}

watch(() => props.visible, async (val) => {
  if (!val) {
    clearPicked()
    locateResult.value = null
    return
  }
  await overlayStore.fetchOverlays()
  for (const o of overlayStore.overlays) overlayStore.ensureUrl(o.id)
})

// 新增行（上传后）也补拉缩略图
watch(() => overlayStore.overlays.map((o) => o.id).join(','), () => {
  if (!props.visible) return
  for (const o of overlayStore.overlays) overlayStore.ensureUrl(o.id)
})

onBeforeUnmount(() => {
  for (const t of opacityTimers.values()) clearTimeout(t)
  opacityTimers.clear()
})
</script>

<style scoped>
.mo-egress-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  margin-bottom: 10px;
  background: #f6f8fc;
  border: 1px solid #e6edf8;
  border-radius: 6px;
}
.mo-egress-text {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
}
.mo-locate-panel {
  margin-bottom: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid #dbe7fb;
  background: #f8fbff;
}
.mo-locate-panel.is-ok {
  border-color: #cdeacd;
  background: #f6fbf6;
}
.mo-locate-panel.is-fail {
  border-color: #f5d3ce;
  background: #fdf7f6;
}
.mo-locate-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-regular);
}
.mo-locate-head,
.mo-locate-fail-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.mo-locate-ok-icon {
  color: #1a7f37;
  font-size: 16px;
}
.mo-locate-fail-icon {
  color: #c0392b;
  font-size: 16px;
}
.mo-locate-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.mo-locate-stat {
  font-size: 12px;
  color: var(--text-secondary);
}
.mo-locate-bounds {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-regular);
  line-height: 1.5;
  word-break: break-all;
}
.mo-locate-tags {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 96px;
  overflow-y: auto;
}
.mo-locate-tag-r {
  margin-left: 4px;
  opacity: 0.75;
  font-variant-numeric: tabular-nums;
}
.mo-locate-actions {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.mo-locate-tip {
  font-size: 12px;
  color: var(--text-secondary);
}
.mo-locate-fail-msg {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-regular);
  line-height: 1.6;
}
.mo-upload {
  border: 1px dashed #c7d7f5;
  border-radius: 8px;
  padding: 12px;
  background: #f8fbff;
  margin-bottom: 12px;
}
.mo-upload-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.mo-upload-row + .mo-upload-row {
  margin-top: 10px;
}
.mo-opt-note {
  margin-top: 8px;
  font-size: 12px;
  color: #1a7f37;
  line-height: 1.5;
}
.mo-usage {
  margin: 0 0 6px;
  text-align: right;
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.mo-usage.is-near {
  color: #b45309;
  font-weight: 600;
}
.mo-upload-file {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mo-file-input {
  display: none;
}
.mo-coords {
  margin-top: 10px;
}
.mo-coords-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin-bottom: 4px;
}
.mo-coords-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-regular);
}
.mo-coords-tip {
  font-size: 12px;
  color: var(--text-secondary);
}
.mo-coords-ok {
  margin-top: 4px;
  font-size: 12px;
  color: #1a7f37;
  line-height: 1.5;
  word-break: break-all;
}
.mo-coords-err {
  margin-top: 4px;
  font-size: 12px;
  color: #c0392b;
  line-height: 1.5;
}
.mo-list {
  max-height: 380px;
  overflow-y: auto;
  border-top: 1px solid #eef1f6;
  padding-top: 4px;
}
.mo-empty {
  padding: 24px 8px;
  text-align: center;
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.6;
}
.mo-item {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 2px;
  border-bottom: 1px solid #f0f2f5;
}
.mo-item:last-child {
  border-bottom: none;
}
.mo-thumb {
  width: 64px;
  height: 48px;
  flex-shrink: 0;
  border-radius: 6px;
  overflow: hidden;
  background: #f2f4f8;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid #e6eaf2;
}
.mo-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.mo-thumb-ph {
  font-size: 12px;
  color: var(--text-secondary);
}
.mo-main {
  flex: 1;
  min-width: 0;
}
.mo-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.mo-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 260px;
}
.mo-opacity-val {
  min-width: 34px;
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.mo-meta {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mo-ctrl-row {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 18px;
}
.mo-ctrl {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-regular);
}
.mo-actions {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
  flex-shrink: 0;
}
.mo-actions .el-button {
  margin-left: 0;
}
.mo-footer-note {
  float: left;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 32px;
}
</style>
