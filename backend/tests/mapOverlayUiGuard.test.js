/**
 * 我的叠加图（v1.13.538）前端接线守卫
 *
 * 守卫点：
 *   A 入口与交互：MapView 图层第 4 格 → 弹窗；配准浮条含四至输入 + 保存/取消；配准中屏蔽地图点击
 *   B 渲染：L.imageOverlay 必须 interactive:false（不挡地图点击）；四角手柄 draggable；bounds GCJ-02
 *   C 私有性：图片走鉴权 blob（store responseType:'blob'），绝不出现 /uploads/ 直链
 *   D 删除二次确认；上传不用 el-upload（避免嵌套交互）；aria-label 齐备
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8')

const map = read('frontend/src/views/MapView.vue')
const dialog = read('frontend/src/components/map/dialogs/MapOverlayDialog.vue')
const store = read('frontend/src/stores/mapOverlay.js')

describe('A. 入口与配准交互', () => {
  it('A1 MapView 引入弹窗与 store；图层第 4 格「叠加图」打开管理弹窗', () => {
    expect(map).toContain("import MapOverlayDialog from '@/components/map/dialogs/MapOverlayDialog.vue'")
    expect(map).toContain("import { useMapOverlayStore } from '@/stores/mapOverlay'")
    expect(map).toContain('layer-option-overlay')
    expect(map).toContain('@click="openOverlayManager"')
    expect(map).toContain('<MapOverlayDialog')
    expect(dialog).toContain("emit('calibrate'")
  })

  it('A2 配准浮条：四至可精确输入（GCJ-02）+ 透明度 + 保存/取消/适配视野', () => {
    expect(map).toContain('overlay-calib-bar')
    for (const k of ['north', 'south', 'west', 'east']) {
      expect(map).toContain(`v-model="overlayCalibrating.${k}"`)
    }
    expect(map).toContain('@click="saveOverlayCalibrate"')
    expect(map).toContain('@click="cancelOverlayCalibrate"')
    expect(map).toContain('@click="fitOverlayCalibToView"')
    expect(map).toContain('GCJ-02')
  })

  it('A3 配准中屏蔽地图点击（避免误触画点工具）', () => {
    const i = map.indexOf('const handleMapClick = (e) => {')
    expect(i).toBeGreaterThan(-1)
    const head = map.slice(i, i + 400)
    expect(head).toContain('if (overlayCalibrating.value) return')
  })

  it('A4 保存前校验北>南 / 东>西 / 透明度范围', () => {
    const fn = map.slice(map.indexOf('async function saveOverlayCalibrate'))
    expect(fn).toContain('北纬必须大于南纬')
    expect(fn).toContain('东经必须大于西经')
    expect(fn).toContain('overlayStore.update(c.id')
  })
  it('A5 图层面板可折叠（默认收起，aria-expanded 同步）；叠加图按钮为叠层 SVG 图标', () => {
    expect(map).toContain('layer-switcher-header')
    expect(map).toContain(':aria-expanded="layerPanelExpanded"')
    expect(map).toContain('@click="layerPanelExpanded = !layerPanelExpanded"')
    expect(map).toContain('v-show="layerPanelExpanded"')
    expect(map).toMatch(/const layerPanelExpanded = ref\(false\)/)
    const i = map.indexOf('class="layer-option layer-option-overlay"')
    expect(i).toBeGreaterThan(-1)
    const seg = map.slice(i, i + 1800)
    expect(seg).toContain('<svg')
    expect(seg).toContain('stroke="currentColor"')
    expect(seg).not.toContain('<Picture')
  })

  it('A6 图层面板内叠加图快捷显隐（v1.13.542）：逐条列出、点一行即 update visible', () => {
    expect(map).toContain('layer-overlay-quick')
    expect(map).toContain('@click="toggleOverlayVisible(o)"')
    const i = map.indexOf('async function toggleOverlayVisible')
    expect(i).toBeGreaterThan(-1)
    const seg = map.slice(i, i + 520)
    expect(seg).toContain('o.hasBounds')
    expect(seg).toContain('overlayStore.update(o.id, { visible: !o.visible })')
    expect(map).toContain('overlayQuickState(o)')
    expect(map).toContain('overlayQuickAria(o)')
    expect(map).toContain("return o.visible ? '显示中' : '已隐藏'")
    const qi = map.indexOf('class="layer-overlay-quick"')
    expect(qi).toBeGreaterThan(-1)
    const qseg = map.slice(qi, qi + 5200)
    expect(qseg).toContain('aria-hidden="true"')
    expect(qseg).toContain('stroke="currentColor"')
    expect(qseg).toContain('focusable="false"')
  })

  it('A7 快捷显隐 B 方案（v1.13.543）：只列显示中 + 已隐藏折叠 + 未配准提示 + 全部隐藏/显示', () => {
    // 仅渲染「已配准且显示中」的行；已隐藏折叠成一行；未配准不占快捷开关
    expect(map).toContain('v-for="o in visibleOverlayRows"')
    expect(map).toContain('v-for="o in hiddenOverlayRows"')
    expect(map).toContain('v-if="hiddenOverlayCount > 0"')
    expect(map).toContain('已隐藏 {{ hiddenOverlayCount }} 张')
    expect(map).toContain(':aria-expanded="overlayHiddenExpanded"')
    expect(map).toContain('aria-controls="layer-overlay-hidden-list"')
    expect(map).toContain('id="layer-overlay-hidden-list"')
    expect(map).toContain('v-if="unboundOverlayCount > 0"')
    expect(map).toContain('未配准 {{ unboundOverlayCount }} 张 · 去配准')
    // 列表只遍历 visibleOverlayRows / hiddenOverlayRows，不再遍历整表
    expect(map).not.toContain('v-for="o in overlayStore.overlays"')
    // 全部隐藏 / 全部显示
    expect(map).toContain('@click="toggleAllOverlays"')
    expect(map).toContain('{{ overlayAllLabel }}')
    expect(map).toContain("o.visible ? '显示中' : '已隐藏'")
    const comp = map.slice(map.indexOf('const overlayHiddenExpanded = ref(false)'))
    expect(comp).toContain("visibleOverlayRows.value.length > 0 ? '全部隐藏' : '全部显示'")
    expect(comp).toContain('o.hasBounds')
    const fn = map.slice(map.indexOf('async function toggleAllOverlays'))
    const seg = fn.slice(0, 900)
    expect(seg).toContain('overlayToggleAllBusy')
    expect(seg).toContain('Promise.all')
    expect(seg).toContain('overlayStore.update(o.id, { visible: !hideAll })')
    expect(seg).toContain('overlayHiddenExpanded.value = false')
    // 已隐藏清零时自动收起
    expect(comp).toContain('watch(hiddenOverlayCount')
    expect(comp).toContain('if (n === 0) overlayHiddenExpanded.value = false')
  })
})

describe('B. 地图渲染', () => {
  it('B1 常规叠加层用 L.imageOverlay 且 interactive:false（不挡点击）', () => {
    expect(map).toMatch(/L\.imageOverlay\(url, bounds, \{\s*opacity: still\.opacity,\s*interactive: false/)
    expect(map).toContain('className: \'map-user-overlay\'')
    expect(map).toContain('syncOverlayLayers')
  })

  it('B2 配准角手柄 draggable，四角名 nw/ne/se/sw 齐备', () => {
    expect(map).toContain('draggable: true')
    expect(map).toContain('nw: [b.north, b.west], ne: [b.north, b.east], se: [b.south, b.east], sw: [b.south, b.west]')
    expect(map).toContain("mk.on('drag'")
  })

  it('B3 初始化地图后后台拉取本人叠加图并同步；卸载时清理图层', () => {
    expect(map).toContain('overlayStore.fetchOverlays().then(() => { syncOverlayLayers() })')
    expect(map).toContain('overlayLayers.clear()')
    expect(map).toContain('removeOverlayCalibLayer()')
  })

  it('B4 配准启动防并发 + 清理双保险：旧临时层不会成孤儿留在图上（v1.13.542）', () => {
    const i = map.indexOf('async function startOverlayCalibrate')
    const seg = map.slice(i, map.indexOf('function fitOverlayCalibToView', i))
    expect(seg).toContain('const seq = ++overlayCalibSeq')
    expect(seg).toContain('if (seq !== overlayCalibSeq) return')
    const createAt = seg.indexOf('overlayCalibGroup = L.layerGroup().addTo(map)')
    expect(createAt).toBeGreaterThan(-1)
    const lastClean = seg.lastIndexOf('removeOverlayCalibLayer()', createAt)
    // 建组前必须清理一次（在 await ensureUrl / loadImageNaturalSize 之后）
    expect(lastClean).toBeGreaterThan(seg.indexOf('await overlayStore.ensureUrl'))
    expect(lastClean).toBeLessThan(createAt)
    // 再建组前不得先覆盖 overlayCalibrating（否则旧组已脱离引用）
    expect(seg.lastIndexOf('overlayCalibrating.value = {', createAt)).toBeGreaterThan(lastClean)
    const j = map.indexOf('async function exitOverlayCalibrate')
    expect(map.slice(j, j + 200)).toContain('overlayCalibSeq++')
    expect(map).toContain('overlayCalibSeq++\n  removeOverlayCalibLayer()')
    // removeOverlayCalibLayer 直接兜底摘掉预览图（不只依赖 layerGroup.onRemove）
    const k = map.indexOf('function removeOverlayCalibLayer')
    const rm = map.slice(k, k + 520)
    expect(rm).toContain('map.hasLayer(overlayCalibImage)')
    expect(rm).toContain('map.hasLayer(overlayCalibGroup)')
  })
})

describe('C. 私有性：图片只走鉴权 blob', () => {
  it('C1 store 用鉴权接口读图（responseType blob），不拼 /uploads/ 直链', () => {
    expect(store).toContain("api.get('/map-overlays')")
    expect(store).toContain('responseType: \'blob\'')
    expect(store).toContain('/image`')
    expect(store).toContain('URL.createObjectURL')
    expect(store).toContain('URL.revokeObjectURL')
    // ⛔ 不允许出现指向公开 /uploads/ 的 URL 字面量（注释里说明「为何不行」不算）
    const stripJs = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(stripJs(store)).not.toMatch(/['"`]\/uploads\//)
    expect(stripJs(store)).not.toContain('/uploads/')
    expect(dialog).not.toContain('/uploads/')
    expect(map).not.toContain('/uploads/map-overlays')
  })

  it('C2 换账号时重置（按 uid 检测）并 revoke 旧 blob', () => {
    expect(store).toContain("currentUidOr('anon')")
    expect(store).toContain('ownerUid !== uid')
    expect(store).toContain('reset()')
  })
})

describe('D. 弹窗交互与无障碍', () => {
  it('D1 删除前必须 ElMessageBox.confirm，且在 store.remove 之前', () => {
    const i = dialog.indexOf('async function deleteOverlay')
    const body = dialog.slice(i, dialog.indexOf('watch(() => props.visible', i))
    const c = body.indexOf('ElMessageBox.confirm')
    const r = body.indexOf('overlayStore.remove')
    expect(c).toBeGreaterThan(-1)
    expect(r).toBeGreaterThan(c)
  })

  it('D2 不用 el-upload（防嵌套交互）；文件选择为单文件 + 类型/大小前置校验', () => {
    expect(dialog).not.toContain('<el-upload')
    expect(dialog).toContain('type="file"')
    expect(dialog).toContain('image/png,image/jpeg,image/webp')
    expect(dialog).toContain('10 * 1024 * 1024')
    expect(dialog).toContain('仅支持 PNG / JPEG / WebP 图片')
  })

  it('D3b 点「配准/重新配准」先关弹窗（遮罩会挡住地图拖拽）；透明度滑条旁显百分比', () => {
    // 真机踩坑：弹窗的 .el-overlay 会遮住地图，角手柄 elementFromPoint 命中遮罩 ⇒ 拖不动
    const i = map.indexOf('async function startOverlayCalibrate')
    expect(i).toBeGreaterThan(-1)
    const head = map.slice(i, i + 400)
    const closeAt = head.indexOf('overlayDialogVisible.value = false')
    expect(closeAt).toBeGreaterThan(-1)
    expect(closeAt).toBeLessThan(head.indexOf('removeOverlayCalibLayer()'))
    // 滑条 :show-tooltip="false" ⇒ 数值要显式显示，否则用户看不到当前透明度
    expect(dialog).toContain('mo-opacity-val')
    expect(dialog).toContain('Math.round((o.opacity ?? 0) * 100)')
  })

  it('D3c 上传区有四角坐标输入（可选）：解析成四至随上传提交；带坐标不进退配准态而直接 fitBounds', () => {
    expect(dialog).toContain('aria-label="四角坐标（可选）"')
    expect(dialog).toContain('parseCornerCoords')
    expect(dialog).toContain("emit('locate', row)")
    expect(dialog).toContain('coordsParsed')
    expect(store).toContain('async function upload(file, name, bounds)')
    expect(store).toContain("fd.append(k, String(bounds[k]))")
    expect(map).toContain('@locate="locateOverlay"')
    expect(map).toContain('function locateOverlay(')
    // 定位要在 fitBounds 前校验 hasBounds
    const i = map.indexOf('function locateOverlay(')
    const seg = map.slice(i, i + 420)
    expect(seg).toContain('overlay.hasBounds')
    expect(seg).toContain('fitBounds')
  })

  it('D4 自动识别定位（v1.13.541）：外发开关+知情在前；结果只给建议，确认后才 update+fitBounds', () => {
    // 外发控制：唯一实现 utils/aiEgress（⛔ 不许自己读写 localStorage 键）
    expect(dialog).toContain("from '@/utils/aiEgress'")
    expect(dialog).toContain('useAiEgressAllowed()')
    expect(dialog).toContain('ensureOverlayEgressConsent')
    expect(dialog).toContain('aria-label="允许将图片发送至第三方 AI（火山方舟）自动识别定位"')
    expect(dialog).not.toMatch(/getItem\(\s*['"]aiEgressAllowed_v1/)
    expect(dialog).not.toMatch(/setItem\(\s*['"]aiEgressAllowed_v1/)
    // 门禁顺序：先开关/知情，再调模型
    const iGate = dialog.indexOf('async function ensureLocateEgressConsent')
    expect(iGate).toBeGreaterThan(-1)
    const gate = dialog.slice(iGate, iGate + 420)
    expect(gate).toContain('aiEgressAllowed.value')
    expect(gate).toContain('ensureOverlayEgressConsent()')
    const iRun = dialog.indexOf('async function runAutoLocate')
    const run = dialog.slice(iRun, dialog.indexOf('function dismissLocateResult', iRun))
    expect(run.indexOf('ensureLocateEgressConsent()')).toBeGreaterThan(-1)
    expect(run.indexOf('overlayStore.autoLocate')).toBeGreaterThan(run.indexOf('ensureLocateEgressConsent()'))
    // 结果面板 + 确认落库（⛔ 自动识别接口本身不写库，必须用户点「应用配准并定位」）
    expect(dialog).toContain('mo-locate-panel')
    expect(dialog).toContain('应用配准并定位')
    const iApply = dialog.indexOf('async function applyLocate')
    const apply = dialog.slice(iApply, dialog.indexOf('async function submitUpload', iApply))
    expect(apply).toContain('overlayStore.update(')
    expect(apply.indexOf('emit(\'locate\', res.data)')).toBeGreaterThan(apply.indexOf('overlayStore.update('))
    // 上传按钮显式传参（⛔ @click="submitUpload" 会把 MouseEvent 当 autoLocate=true）
    expect(dialog).toContain('@click="submitUpload(true)"')
    expect(dialog).toContain('@click="submitUpload(false)"')
    expect(dialog).not.toContain('@click="submitUpload"')
    // store 走自动识别接口，超时放宽到 120s（视觉识别要 10~30s）
    expect(store).toContain('async function autoLocate(id, city)')
    expect(store).toContain('/map-overlays/${id}/auto-locate`')
    expect(store).toContain('timeout: 120000')
  })

  it('D5 后端自动识别路由：登录态+归属校验+外发留痕+限频，且不写库', () => {
    const route = read('backend/src/routes/mapOverlays.js')
    expect(route).toContain("router.post('/:id/auto-locate'")
    const i = route.indexOf("router.post('/:id/auto-locate'")
    const body = route.slice(i, route.indexOf("router.put('/:id'", i))
    expect(body).toContain('getOwnRow(req.params.id, userId)')
    expect(body).toContain('ai_egress_log')
    expect(body).toContain('overlay-locate')
    expect(body).toContain('overLimit(')
    expect(body).toContain('recognizeAndLocate(')
    // ⛔ 自动识别只给建议：路由内不得出现写 map_overlays 的 SQL
    expect(body).not.toMatch(/UPDATE\s+map_overlays/i)
    expect(body).not.toMatch(/INSERT\s+INTO\s+map_overlays/i)
    // 外发留痕必须在调用模型之前
    expect(body.indexOf('ai_egress_log')).toBeLessThan(body.indexOf('await recognizeAndLocate('))
  })

  it('D3 名称输入与开关/透明度有可访问名称', () => {
    expect(dialog).toContain('aria-label="叠加图名称"')
    expect(dialog).toContain(':aria-label="`显示 ${o.name}`"')
    expect(dialog).toContain(':aria-label="`${o.name} 透明度`"')
    expect(map).toContain('aria-label="叠加图透明度"')
    expect(map).toContain('aria-label="北纬"')
    expect(dialog).toContain('aria-label="选择叠加图图片"')
  })

  it('D7 上传前图片优化 + 容量用量（v1.13.543）', () => {
    expect(dialog).toContain("from '@/utils/imageOptimize.js'")
    expect(dialog).toContain('optimizeImageForUpload(picked.value)')
    // 先优化、再上传
    const i = dialog.indexOf('async function submitUpload')
    const seg = dialog.slice(i, dialog.indexOf('async function toggleVisible', i))
    expect(seg.indexOf('optimizeImageForUpload(')).toBeGreaterThan(-1)
    expect(seg.indexOf('overlayStore.upload(fileToUpload')).toBeGreaterThan(seg.indexOf('optimizeImageForUpload('))
    expect(seg).toContain('opt.optimized')
    expect(seg).toContain('optimizedNote')
    // 失败退回原文件（不阻断上传）
    expect(seg).toContain('catch (_)')
    // 容量上限展示：与后端 MAX_PER_USER / MAX_TOTAL_BYTES_PER_USER 同口径
    expect(dialog).toContain('mo-usage')
    expect(dialog).toContain('const MAX_PER_USER = 20')
    expect(dialog).toContain('const MAX_TOTAL_MB = 50')
    expect(dialog).toContain('overlayUsageBytes')
    expect(dialog).toContain('Number(o.size)')
    const route = read('backend/src/routes/mapOverlays.js')
    expect(route).toContain('export const MAX_TOTAL_BYTES_PER_USER')
    expect(route).toContain('50 * 1024 * 1024')
    expect(route).toContain('size: rowFileSize(row)')
    expect(route).toContain("SELECT file_key FROM map_overlays WHERE user_id = ?")
  })

  it('D6 弹窗「显示」开关：未配准恒显示为关；点击防重入（v1.13.542）', () => {
    // 未配准行 DB 里 visible 默认为 1 ⇒ 原样绑 o.visible 会显示「开着但点不动」，改为 hasBounds && visible
    expect(dialog).toContain(':model-value="!!o.hasBounds && o.visible"')
    const i = dialog.indexOf('async function toggleVisible')
    expect(i).toBeGreaterThan(-1)
    const seg = dialog.slice(i, i + 420)
    expect(seg).toContain('togglingIds')
    expect(seg).toContain('o.hasBounds')
    expect(seg).toContain('overlayStore.update(o.id, { visible: !!v })')
  })
})
