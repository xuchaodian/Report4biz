/**
 * 平台热力图层前端守卫（v1.13.544）
 *
 * 背景：v1.13.538~543 的「我的叠加图」（用户自助上传 + 配准 + 自动识别）按业主决策整体替换为
 *   「平台热力图层」：admin 用离线脚本导入整城拼图，用户端只读（仅「按城市单选 + 透明度」），
 *   仅泉膳中国 org 可见（后端判定），非可见账号 /api/heatmaps 返回空数组 ⇒ 入口不渲染。
 *
 * 本文件钉死三件事：
 *   1. 旧叠加图在前端**不留任何残线**（组件/store/工具/接口/样式都删干净）；
 *   2. 用户端只读 —— MapView 不得出现任何 heatmaps 的写接口（POST/PATCH/DELETE）或 photo 上传；
 *   3. admin 管理页 + 路由 + 菜单 + 三语标题都在，且 admin 页删除有二次确认、时间走 formatUtcDateTime。
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const FRONTEND = path.join(REPO_ROOT, 'frontend')
const SRC = path.join(FRONTEND, 'src')

const read = (rel) => fs.readFileSync(path.join(FRONTEND, rel), 'utf8')
const exists = (rel) => fs.existsSync(path.join(FRONTEND, rel))

function walk(dir, exts, acc = []) {
  if (!fs.existsSync(dir)) return acc
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    const st = fs.statSync(full)
    if (st.isDirectory()) walk(full, exts, acc)
    else if (exts.some((e) => name.endsWith(e))) acc.push(full)
  }
  return acc
}

const MAPVIEW = read('src/views/MapView.vue')
const ADMIN = read('src/views/HeatmapAdminView.vue')
const STORE = read('src/stores/heatmapLayer.js')

describe('A. 旧「我的叠加图」前端残线清零', () => {
  it('A1 旧组件/store/工具文件已删除', () => {
    expect(exists('src/components/map/dialogs/MapOverlayDialog.vue')).toBe(false)
    expect(exists('src/stores/mapOverlay.js')).toBe(false)
    expect(exists('src/utils/overlayBounds.js')).toBe(false)
    expect(exists('src/utils/imageOptimize.js')).toBe(false)
  })

  it('A2 frontend/src 下不再引用旧叠加图任何符号', () => {
    const hits = []
    for (const f of walk(SRC, ['.vue', '.js'])) {
      const s = fs.readFileSync(f, 'utf8')
      if (/useMapOverlayStore|MapOverlayDialog|mapOverlays|map-overlays|overlayLocate|overlayBounds|imageOptimize|ensureOverlayEgressConsent/.test(s)) {
        hits.push(path.relative(FRONTEND, f))
      }
    }
    expect(hits).toEqual([])
  })

  it('A3 MapView 不再有配准/弹窗/快捷显隐旧逻辑与样式', () => {
    for (const k of ['overlayCalibrat', 'overlayCalib', 'openOverlayManager', 'toggleOverlayVisible', 'layer-overlay-quick', 'layer-option-overlay', 'overlay-calib-bar', 'map-user-overlay', 'visibleOverlayCount']) {
      expect(MAPVIEW, `残线：${k}`).not.toContain(k)
    }
  })
})

describe('B. 用户端只读（MapView + store）', () => {
  it('B1 MapView 接入 heatmap store，并在 initMap 拉取图层列表', () => {
    expect(MAPVIEW).toContain("import { useHeatmapLayerStore } from '@/stores/heatmapLayer'")
    expect(MAPVIEW).toContain('const heatmapStore = useHeatmapLayerStore()')
    expect(MAPVIEW).toContain('heatmapStore.fetchLayers()')
  })

  it('B2 叠加走 imageOverlay 且 interactive:false（不挡地图点击/拖拽/框选）', () => {
    const i = MAPVIEW.indexOf('L.imageOverlay(url, bounds, {')
    expect(i).toBeGreaterThan(0)
    const seg = MAPVIEW.slice(i, i + 260)
    expect(seg).toContain('interactive: false')
    expect(seg).toContain("className: 'map-heatmap-layer'")
    expect(MAPVIEW).toMatch(/:deep\(\.map-heatmap-layer\)\s*\{\s*pointer-events:\s*none;/)
  })

  it('B3 MapView 不含任何 heatmaps 写接口（用户端无上传/改/删）', () => {
    expect(MAPVIEW).not.toContain('/heatmaps/admin')
    expect(MAPVIEW).not.toMatch(/api\.(post|put|patch|delete)\(\s*[`'"]\/heatmaps/)
    expect(MAPVIEW).not.toContain('type="file"')
  })

  it('B4 图层面板：仅当后端返回图层时才渲染「平台热力」块，且透明度另显百分比（show-tooltip=false）', () => {
    expect(MAPVIEW).toContain('v-if="heatmapStore.layers.length > 0"')
    expect(MAPVIEW).toContain('class="layer-heatmap"')
    expect(MAPVIEW).toContain(':show-tooltip="false"')
    expect(MAPVIEW).toContain('heatmapOpacityPct')
    expect(MAPVIEW).toContain('aria-label="平台热力图层"')
  })

  it('B5 卸载时移除 Leaflet 层；图层列表变化会重算（下架后自动移除）', () => {
    expect(MAPVIEW).toContain('removePlatformHeatLayer()')
    expect(MAPVIEW).toMatch(/watch\(\s*\[activeHeatmapId, heatmapOpacity/)
  })

  it('B7 图层面板恢复 v1.13.538 常显样式（无折叠头/徽标/箭头），带热力块时左移避让缩放按钮', () => {
    expect(MAPVIEW).not.toContain('layerPanelExpanded')
    expect(MAPVIEW).not.toContain('layer-switcher-header')
    expect(MAPVIEW).not.toContain('layer-switcher-count')
    expect(MAPVIEW).not.toContain('layer-switcher-arrow')
    expect(MAPVIEW).not.toContain('is-expanded')
    expect(MAPVIEW).toContain('<div class="layer-switcher-title">图层</div>')
    expect(MAPVIEW).toContain("'has-heatmap': heatmapStore.layers.length > 0")
    expect(MAPVIEW).toMatch(/&\.has-heatmap\s*\{\s*right:\s*104px;/)
  })

  it('B6 store 只调只读接口：/heatmaps 列表 + /heatmaps/:id/image，图片走鉴权 blob 缓存', () => {
    expect(STORE).toContain("api.get('/heatmaps')")
    expect(STORE).toContain('`/heatmaps/${id}/image`')
    expect(STORE).toContain("responseType: 'blob'")
    expect(STORE).toContain('URL.createObjectURL')
    expect(STORE).toContain('URL.revokeObjectURL')
    expect(STORE).not.toContain('/heatmaps/admin')
    expect(STORE).not.toMatch(/api\.(post|put|patch|delete)\(/)
  })
})

describe('C. admin 管理页 + 路由 + 菜单 + i18n', () => {
  it('C1 HeatmapAdminView 走 admin 三个接口', () => {
    expect(ADMIN).toContain("api.get('/heatmaps/admin/list')")
    expect(ADMIN).toContain('api.patch(`/heatmaps/admin/${row.id}`')
    expect(ADMIN).toContain('api.delete(`/heatmaps/admin/${row.id}`)')
  })

  it('C2 删除必须二次确认；时间走 formatUtcDateTime（⛔ new Date / slice）', () => {
    expect(ADMIN).toContain('ElMessageBox.confirm(')
    expect(ADMIN).toContain("from '@/utils/datetime.js'")
    expect(ADMIN).toContain('formatUtcDateTime(')
    expect(ADMIN).not.toContain('new Date(')
  })

  it('C3 路由 /heatmaps 仅 admin（requiresAdmin + name + 标题 key）', () => {
    const r = read('src/router/index.js')
    const i = r.indexOf("path: 'heatmaps'")
    expect(i).toBeGreaterThan(0)
    const seg = r.slice(i, i + 300)
    expect(seg).toContain("name: 'Heatmaps'")
    expect(seg).toContain("import('@/views/HeatmapAdminView.vue')")
    expect(seg).toContain('requiresAdmin: true')
    expect(seg).toContain("titleKey: 'pageTitle.heatmaps'")
  })

  it('C4 MainLayout 管理员下拉有「热力图层」入口且仅 admin 可见，command 跳 /heatmaps', () => {
    const m = read('src/views/MainLayout.vue')
    const i = m.indexOf('command="heatmaps"')
    expect(i).toBeGreaterThan(0)
    const line = m.slice(m.lastIndexOf('\n', i), i)
    expect(line).toContain('v-if="userStore.isAdmin"')
    expect(m).toContain("router.push('/heatmaps')")
  })

  it('C5 三语 pageTitle.heatmaps 齐全', () => {
    expect(read('src/i18n/locales/zh.js')).toContain("heatmaps: '热力图层'")
    expect(read('src/i18n/locales/en.js')).toMatch(/heatmaps:\s*'[^']+'/)
    expect(read('src/i18n/locales/ja.js')).toMatch(/heatmaps:\s*'[^']+'/)
  })
})
