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
          <div class="dhf-sub">上传热力图 / 地图截图，在图上配准后叠加显示；仅自己可见</div>
        </div>
      </div>
    </template>

    <!-- 上传区 -->
    <div class="mo-upload">
      <div class="mo-upload-row">
        <el-button type="primary" plain @click="pickFile">选择图片</el-button>
        <span class="mo-upload-file" :title="picked ? picked.name : ''">
          {{ picked ? `${picked.name}（${sizeText(picked.size)}）` : '支持 PNG / JPEG / WebP，单张 ≤ 10MB' }}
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
        <el-button type="primary" :loading="uploading" @click="submitUpload">
          {{ coordsParsed.bounds ? '上传并自动配准' : '上传并配准' }}
        </el-button>
        <el-button text @click="cancelPick">取消</el-button>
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

    <!-- 我的叠加图列表 -->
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
                :model-value="o.visible"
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
          <el-button size="small" type="primary" plain @click="$emit('calibrate', o)">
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
import { Picture } from '@element-plus/icons-vue'
import AppIcon from '@/components/AppIcon.vue'
import { useMapOverlayStore } from '@/stores/mapOverlay'
import { parseCornerCoords } from '@/utils/overlayBounds.js'

const props = defineProps({
  visible: Boolean
})
const emit = defineEmits(['update:visible', 'calibrate', 'locate'])

const overlayStore = useMapOverlayStore()

const fileInputRef = ref(null)
const picked = ref(null)
const newName = ref('')
const coordsText = ref('')
const uploading = ref(false)
const opacityTimers = new Map()

const MAX_BYTES = 10 * 1024 * 1024
const ACCEPT_TYPES = ['image/png', 'image/jpeg', 'image/webp']

const fmt = (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : Number(v).toFixed(6))
const sizeText = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

const coordsParsed = computed(() => parseCornerCoords(coordsText.value))

function clearPicked() {
  picked.value = null
  newName.value = ''
  coordsText.value = ''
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

async function submitUpload() {
  if (!picked.value || uploading.value) return
  // 填了四角坐标 ⇒ 解析成四至随上传一起提交，成功后直接落图；未填 ⇒ 走拖手柄配准
  const parsed = coordsParsed.value
  if (coordsText.value.trim() && parsed.error) {
    ElMessage.warning(parsed.error)
    return
  }
  const bounds = parsed.bounds
  uploading.value = true
  try {
    const res = await overlayStore.upload(picked.value, newName.value, bounds)
    if (!res.success) {
      ElMessage.error(res.message || '上传失败')
      return
    }
    const row = res.data
    clearPicked()
    await overlayStore.ensureUrl(row.id)
    emit('update:visible', false)
    if (bounds) {
      ElMessage.success('已按四角坐标完成配准并显示')
      emit('locate', row)
    } else {
      ElMessage.success('上传成功，请在地图上拖动四角手柄配准')
      emit('calibrate', row)
    }
  } finally {
    uploading.value = false
  }
}

async function toggleVisible(o, v) {
  const res = await overlayStore.update(o.id, { visible: v })
  if (!res.success) ElMessage.error(res.message || '保存失败')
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
