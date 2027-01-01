<template>
  <div class="map-view">
    <!-- 左上角地址检索框 -->
    <AddressSearchPanel
      :results="searchResults"
      @search="searchAddress"
      @search-enter="handleEnterSearch"
      @select-result="goToLocation"
    />

    <!-- 周边检索面板 -->
    <PoiSearchPanel
      v-model:expanded="poiSearchExpanded"
      v-model:keyword="poiKeywords"
      @circle-search="startCircleSearch"
      @polygon-search="startPolygonSearch"
      @viewport-search="startViewportSearch"
      @clear-search="clearPoiSearch"
    />

    <!-- 商圈工具面板 -->
    <BusinessCirclePanel
      v-model:expanded="businessCircleExpanded"
      :active-tool="activeTool"
      :potential-visible="potentialVisible"
      :env-score-active="envScorePickMode"
      @set-tool="setTool"
      @env-score="startEnvScore"
      @population-dist="openPopulationDistribution"
      @population-hd-dist="openHdPopulationDistribution"
      @population-compare="openPopulationCompare"
      @toggle-smartsteps="smartstepsVisible = !smartstepsVisible"
      @toggle-potential="potentialVisible = !potentialVisible"
    />



    <!-- 显示门店 + 门店工具 -->
    <StoreControlPanel
      v-model:toggle-expanded="storeToggleExpanded"
      v-model:tools-expanded="storeToolsExpanded"
      v-model:show-business="showBusinessLayer"
      v-model:show-competitor="showCompetitorLayer"
      v-model:show-brand="showBrandStoreLayer"
      v-model:show-center="showShoppingCenterLayer"
      v-model:store-status-filter="myStoreStatusFilter"
      v-model:brand-selection="brandLayerSelection"
      v-model:brand-pop-visible="brandPopVisible"
      :brand-options="brandLayerOptions"
      :brand-initialized="brandStoreStore.layerBrandsInitialized"
      :active-tool="activeTool"
      :store-search-visible="storeSearchVisible"
      :district-visible="districtVisible"
      :commerce-visible="commerceVisible"
      :show-store-circles="showStoreCircles"
      :show-heatmap="showHeatmap"
      :show-cluster="showCluster"
      @set-tool="setTool"
      @toggle-store-search="storeSearchVisible = !storeSearchVisible"
      @toggle-district="districtVisible = !districtVisible"
      @toggle-commerce="commerceVisible = !commerceVisible"
      @toggle-store-circles="toggleStoreCircles"
      @toggle-heatmap="toggleHeatmap"
      @toggle-cluster="toggleCluster"
    />

    <!-- 工具栏 - 右上角收起/展开 -->
    <MapToolbar
      v-model:expanded="toolbarExpanded"
      :active-tool="activeTool"
      :city-trade-area-layer-active="cityTradeAreaLayer !== null"
      :measurement-result="measurementResult"
      @set-tool="setTool"
      @open-city-trade-area="openCityTradeArea"
      @clear-drawings="clearDrawings"
    />

    <!-- 全显示 / 聚合 切换（v1.13.454）：右下角、全屏按钮正上方
         为什么放这里：聚合与否是「怎么看这张图」的高频操作，原先只有「显示门店」抽屉里
         那个「聚合显示」（而且语义不同，是跨图层统一聚合），抽屉默认收起根本没人找得到。
         与全屏按钮同一列、同一套蓝，形成「视图控制」一族。
         🔴 同样必须 absolute + bottom（理由见下方 .map-nav-toggle 注释）。
         ⚠️ 数值推导：全屏按钮 bottom:183 + 自身高 34 + 间距 8 = **225**。
            以后改全屏按钮的位置/高度，这一行要同步改，否则两个按钮会叠在一起。 -->
    <button
      class="map-nav-toggle map-points-toggle"
      type="button"
      :aria-pressed="showAllPoints"
      :title="showAllPoints
        ? '当前：全显示（逐点渲染）· 点击改为聚合显示'
        : '当前：聚合显示 · 点击展开全部点位'"
      @click="toggleShowAllPoints"
    >
      <el-icon><View v-if="showAllPoints" /><Grid v-else /></el-icon>
      <span>{{ showAllPoints ? '全显示' : '聚合' }}</span>
    </button>

    <!-- 全屏切换（v1.13.326）：右下角、缩放控件「+ −」正上方
         🔴 与缩放/图层切换共用同一个坐标参考系（.map-view 是 relative）⇒
            用 absolute + bottom 定位，顶栏收起（地图变高）时它自动跟着往上贴，
            ⛔ 不能改回 fixed（fixed 只认视口，会脱离右下这一列）。
         常驻可见：收起后顶栏里的「我的账户/退出登录」全都不可达，
         这是唯一能回去的入口，⛔ 不能藏进任何菜单。 -->
    <button
      class="map-nav-toggle"
      type="button"
      :aria-pressed="uiStore.navCollapsed"
      :title="(uiStore.navCollapsed ? $t('nav.showNavHint') : $t('nav.fullscreenHint')) + '（快捷键 F）'"
      @click="uiStore.toggleNav()"
    >
      <el-icon><FullScreen /></el-icon>
      <span>{{ uiStore.navCollapsed ? $t('nav.showNav') : $t('nav.fullscreenMap') }}</span>
    </button>

    <!-- 场景引导（v1.13.256）：数据就绪后才出现 ⇒ 与 OnboardingGuide（数据准备向导）天然互斥 -->
    <SceneGuide
      :done="sceneDone"
      :vip-active="userStore.isVipActive"
      :has-data="sceneHasData"
      @action="runSceneAction"
    />

    <!-- 城市商圈选择对话框 -->
    <CityTradeAreaDialog
      v-model:visible="cityTradeAreaVisible"
      :loading="cityTradeAreaLoading"
      :grouped-cities="groupedTradeAreaCities"
      @confirm="onCityTradeAreaConfirm"
    />

    <!-- 网点优化模式选择对话框 -->
    <el-dialog v-model="storeCircleModeDialogVisible" title="网点优化" width="380px" :close-on-click-modal="false">
      <div style="padding: 10px 0; display: flex; flex-direction: column; gap: 12px;">
        <el-button size="large" style="height:48px; font-size:15px;" @click="selectStoreCircleMode('overlap')">
          <el-icon style="margin-right:6px;"><Connection /></el-icon>自家相互蚕食
        </el-button>
        <el-button size="large" style="height:48px; font-size:15px;" @click="selectStoreCircleMode('competition')">
          <el-icon style="margin-right:6px;"><DataLine /></el-icon>周边竞争强度
        </el-button>
        <el-button size="large" style="height:48px; font-size:15px;" @click="selectStoreCircleMode('track')">
          <el-icon style="margin-right:6px;"><Aim /></el-icon>竞争门店追踪
        </el-button>
        <!-- 机会区分析（v1.7.36 开发后暂隐藏，保留代码便于恢复） -->
        <!--
        <el-button size="large" style="height:48px; font-size:15px;" @click="selectStoreCircleMode('opportunity')">
          <el-icon style="margin-right:6px;"><MapLocation /></el-icon>机会区分析
        </el-button>
        -->
      </div>
    </el-dialog>

    <!-- 门店商圈半径设置对话框 -->
    <el-dialog v-model="storeCircleDialogVisible" :title="storeCircleDialogTitle" width="420px" :close-on-click-modal="false">
      <div style="padding: 10px 0;">
        <p style="margin-bottom:12px;font-size:14px;color:var(--text-regular);">
          {{ storeCircleMode === 'overlap'
            ? '为地图上可见的「我的门店」生成半径圆，按重叠率着色（竞品/品牌门店/购物中心不参与）'
            : storeCircleMode === 'track'
              ? '以指定竞争品牌的门店为中心，分析半径内的我的门店与其他竞品情况'
              : storeCircleMode === 'opportunity'
                ? '在当前地图视野内扫描竞品密度，识别竞品稀疏的机会区（0 成本）'
              : '为地图上所有可见门店生成半径圆，按竞争关系着色' }}
        </p>
        <el-form label-width="80px">
          <el-form-item :label="storeCircleMode === 'opportunity' ? '网格大小(km)' : '半径(km)'">
            <el-input-number v-model="storeCircleRadius" :min="0.5" :max="10" :step="0.5" :precision="1" style="width:200px" />
          </el-form-item>
          <template v-if="storeCircleMode === 'opportunity'">
            <el-form-item label="分析品牌">
              <div style="width:100%;">
                <el-select v-model="opportunityBrand" clearable placeholder="不限（全量竞品）" style="width:200px">
                  <el-option v-for="b in opportunityBrandOptions" :key="b" :label="b" :value="b" />
                </el-select>
                <div style="font-size:12px;color:var(--text-secondary);margin-top:4px;line-height:1.4;">按该自有品牌的竞品映射统计；不选或未配置＝全量</div>
              </div>
            </el-form-item>
            <el-form-item label="密度阈值">
              <el-input-number v-model="opportunityDensityThreshold" :min="1" :max="20" :step="1" style="width:200px" />
              <span style="margin-left:8px;font-size:12px;color:var(--text-secondary);">网格内竞品≤该值视为机会区</span>
            </el-form-item>
            <el-form-item label="数据范围">
              <el-radio-group v-model="opportunityScope">
                <el-radio value="viewport">当前视野</el-radio>
                <el-radio value="city">全城</el-radio>
              </el-radio-group>
            </el-form-item>
          </template>
          <template v-if="storeCircleMode === 'overlap'">
            <el-form-item label="高阈值(%)">
              <el-input-number v-model="overlapHighThreshold" :min="10" :max="100" :step="5" style="width:200px" />
            </el-form-item>
            <el-form-item label="低阈值(%)">
              <el-input-number v-model="overlapLowThreshold" :min="1" :max="95" :step="5" style="width:200px" />
            </el-form-item>
          </template>
          <template v-if="storeCircleMode === 'track'">
            <el-form-item label="竞争品牌">
              <div style="width:100%;">
                <el-select v-model="trackBrand" placeholder="请选择要追踪的竞争品牌" style="width:200px" clearable filterable>
                  <el-option v-for="b in competitionBrandList" :key="b" :label="b" :value="b" />
                </el-select>
                <!-- v1.13.434：选完就把口径说清楚（我的门店只看哪个自有品牌、其他竞品算哪些） -->
                <div v-if="trackScopeText"
                  :style="{ fontSize: '12px', lineHeight: 1.5, marginTop: '4px', color: trackScope.scoped ? 'var(--text-secondary)' : '#916012' }">
                  {{ trackScopeText }}
                </div>
              </div>
            </el-form-item>
          </template>
          <template v-if="storeCircleMode === 'competition'">
            <!-- 竞争品牌多选（独立表单项，位于"显示分类"之上） -->
            <el-form-item label="竞争品牌">
              <div style="width:100%;">
                <el-select v-model="competitionBrands" placeholder="不选 = 统计全部竞品" style="width:100%" multiple collapse-tags collapse-tags-tooltip clearable>
                  <el-option v-for="b in competitionBrandList" :key="b" :label="b" :value="b" />
                </el-select>
                <div style="font-size:12px;color:var(--text-secondary);margin-top:4px;">仅统计所选品牌的竞品门店，不选则统计全部</div>
                <!-- v1.13.435：多品牌时每个圈按本店品牌取池，数字之间不可横向比较，必须写明 -->
                <div v-if="competitionScopedBrands.length >= 2" style="font-size:12px;color:#916012;margin-top:4px;line-height:1.5;">
                  本账号有 {{ competitionScopedBrands.length }} 个品牌配置了竞品映射：每个圈按「该门店自己的品牌」取竞品，
                  不同品牌之间数字不可横向比较；无法按品牌取池的门店画灰虚线并标注「不适用」。
                </div>
              </div>
            </el-form-item>
            <el-form-item v-if="competitionBrands.length > 0" label="数量筛选">
              <div style="width:100%;">
                <div v-for="b in competitionBrands" :key="b" style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
                  <span style="font-size:13px;color:#333;min-width:70px;">{{ b }}</span>
                  <el-select v-model="competitionBrandCmp[b]" size="small" style="width:100px">
                    <el-option value="any" label="不限" />
                    <el-option value="eq" label="恰好" />
                    <el-option value="lte" label="不超过" />
                    <el-option value="gte" label="不少于" />
                  </el-select>
                  <el-input-number v-model="competitionBrandLimits[b]" :min="0" :max="50" :step="1" size="small" style="width:110px" :disabled="competitionBrandCmp[b] === 'any'" />
                  <span style="font-size:12px;color:var(--text-secondary);">家</span>
                </div>
                <div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">仅显示圈内该品牌数量满足条件的门店（多品牌需同时满足；不限 = 只过滤品牌不筛数量）</div>
              </div>
            </el-form-item>
          </template>
        </el-form>
        <!-- 分类筛选勾选框 -->
        <div style="margin-top:12px;padding:0 10px;">
          <div style="font-size:13px;font-weight:600;color:#333;margin-bottom:8px;">显示分类</div>
          <template v-if="storeCircleMode === 'overlap'">
            <el-checkbox v-model="storeCircleFilters.overlap.overlapHigh" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#f56c6c;"></span>
                重叠率 ≥{{ overlapHighThreshold }}%
              </span>
            </el-checkbox>
            <el-checkbox v-model="storeCircleFilters.overlap.overlapMid" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#e6a23c;"></span>
                {{ overlapLowThreshold }}% ≤ 重叠率 &lt; {{ overlapHighThreshold }}%
              </span>
            </el-checkbox>
            <el-checkbox v-model="storeCircleFilters.overlap.overlapLow" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#409eff;"></span>
                0 &lt; 重叠率 &lt; {{ overlapLowThreshold }}%
              </span>
            </el-checkbox>
            <el-checkbox v-model="storeCircleFilters.overlap.overlapNone" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#909399;"></span>
                无重叠
              </span>
            </el-checkbox>
          </template>
          <template v-else-if="storeCircleMode === 'competition'">
            <el-checkbox v-model="storeCircleFilters.competition.noMyNoComp" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#f59e0b;"></span>
                无我的门店 + 无竞品
              </span>
            </el-checkbox>
            <el-checkbox v-model="storeCircleFilters.competition.hasMyNoComp" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#409eff;"></span>
                有我的门店 + 无竞品
              </span>
            </el-checkbox>
            <el-checkbox v-model="storeCircleFilters.competition.noMyHasComp" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#ff69b4;"></span>
                无我的门店 + 有竞品
              </span>
            </el-checkbox>
            <el-checkbox v-model="storeCircleFilters.competition.hasMyHasComp" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#67c23a;"></span>
                有我的门店 + 有竞品
              </span>
            </el-checkbox>
          </template>
          <template v-else-if="storeCircleMode === 'track'">
            <!-- 竞争追踪：4分类 -->
            <el-checkbox v-model="storeCircleFilters.track.noMyNoOther" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#f59e0b;"></span>
                无我的门店 + 无其他竞品
              </span>
            </el-checkbox>
            <el-checkbox v-model="storeCircleFilters.track.hasMyNoOther" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#409eff;"></span>
                有我的门店 + 无其他竞品
              </span>
            </el-checkbox>
            <el-checkbox v-model="storeCircleFilters.track.noMyHasOther" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#ff69b4;"></span>
                无我的门店 + 有其他竞品
              </span>
            </el-checkbox>
            <el-checkbox v-model="storeCircleFilters.track.hasMyHasOther" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#67c23a;"></span>
                有我的门店 + 有其他竞品
              </span>
            </el-checkbox>
          </template>
          <template v-else-if="storeCircleMode === 'opportunity'">
            <!-- 机会区分析：3 个密度分级 -->
            <el-checkbox v-model="storeCircleFilters.opportunity.lowDensity" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#67c23a;"></span>
                机会区（竞品≤{{ opportunityDensityThreshold }}）
              </span>
            </el-checkbox>
            <el-checkbox v-model="storeCircleFilters.opportunity.mediumDensity" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#e6a23c;"></span>
                中密度区
              </span>
            </el-checkbox>
            <el-checkbox v-model="storeCircleFilters.opportunity.highDensity" style="display:block;margin-bottom:6px;font-size:13px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#f56c6c;"></span>
                高密度区
              </span>
            </el-checkbox>
            <div style="font-size:12px;color:var(--text-secondary);margin-top:6px;">密度分级基于当前竞品数据相对分位，纯本地计算 0 成本</div>
          </template>
        </div>
      </div>
      <template #footer>
        <el-button @click="storeCircleDialogVisible = false">取消</el-button>
        <el-button type="primary" @click="applyStoreCircles">生成</el-button>
      </template>
    </el-dialog>

    <!-- 竞品雷达下钻（周边竞争强度增强）：点击竞争强度圆圈弹出 -->
    <el-dialog v-model="competitionRadarVisible" width="720px" :close-on-click-modal="false" @closed="disposeRadarCharts">
      <template #header>
        <span class="dlg-title"><AppIcon><Compass /></AppIcon>竞品雷达</span>
      </template>
      <template #default>
        <div v-if="competitionRadarData" class="radar-drilldown">
          <div class="radar-head">
            <div>
              <b style="font-size:15px;">{{ competitionRadarData.name }}</b>
              <el-tag size="small" style="margin-left:8px;">{{ competitionRadarData.type || '门店' }}</el-tag>
            </div>
            <div class="radar-head-meta">
              <span>半径 <b>{{ competitionRadarData.radiusKm }}km</b></span>
              <span>圈内竞品 <b :style="{ color: '#f56c6c' }">{{ competitionRadarData.total }}</b> 家</span>
              <span>品牌 <b>{{ competitionRadarData.brandCount }}</b> 个</span>
              <span>平均距离 <b>{{ competitionRadarData.avgDist }}m</b></span>
              <span>最密集方向 <b>{{ competitionRadarData.mostDenseDir }}</b></span>
              <span class="radar-threat" :style="{ background: competitionRadarData.threatColor }">
                威胁等级：{{ competitionRadarData.threatLevel }}
              </span>
            </div>
          </div>
          <div class="radar-charts">
            <div class="radar-chart-box">
              <div class="radar-chart-title">品牌构成（雷达图）</div>
              <div ref="radarChartRef" style="width:100%;height:300px;"></div>
            </div>
            <div class="radar-chart-box">
              <div class="radar-chart-title">8 方向分布（最密红色）</div>
              <div ref="directionChartRef" style="width:100%;height:300px;"></div>
            </div>
          </div>
        </div>
      </template>
    </el-dialog>

    <!-- 门店商圈图例（可拖拽面板，内联样式绕过 scoped CSS） -->
    <div v-if="storeCircleLegendVisible && storeCircleLegendItems.length > 0"
      class="store-circle-legend-panel"
      :style="[{
        position: 'absolute',
        background: '#fff',
        borderRadius: '8px',
        border: '1px solid #ddd',
        boxShadow: '0 2px 12px rgba(0,0,0,0.18)',
        zIndex: 10000,
        minWidth: '150px',
        pointerEvents: 'auto',
        display: 'block'
      }, legendPanelStyle]"
    >
      <div
        @pointerdown="onLegendDragStart"
        :style="{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 10px 4px',
          fontSize: '13px',
          fontWeight: 600,
          color: '#333',
          cursor: 'move',
          userSelect: 'none',
          touchAction: 'none'
        }"
      >
        <span>{{ storeCircleMode === 'overlap' ? '重合度图例' : storeCircleMode === 'track' ? '竞争门店追踪图例' : storeCircleMode === 'opportunity' ? '机会区分析图例' : '竞争关系图例' }}</span>
        <el-button link size="small" @click="onStoreCircleLegendClose" title="关闭图例" aria-label="关闭图例">
          <el-icon><Close /></el-icon>
        </el-button>
      </div>
      <!-- v1.13.434：追踪模式两套口径（我的门店＝该自有品牌；其他竞品＝该映射内），必须写在图例上 -->
      <div v-if="storeCircleMode === 'track' && trackScopeLegendText"
        :title="trackScopeText"
        :style="{ padding: '0 10px 6px', fontSize: '11px', lineHeight: 1.5, maxWidth: '240px', whiteSpace: 'normal',
                  color: trackScope.scoped ? 'var(--text-secondary)' : '#916012' }">
        {{ trackScopeLegendText }}
      </div>
      <div :style="{ padding: '4px 10px 10px' }">
        <template v-if="storeCircleMode === 'competition' || storeCircleMode === 'track'">
          <!-- 竞争关系/追踪模式：可展开城市分布 -->
          <div v-for="(item, idx) in storeCircleLegendItems" :key="idx">
            <div
              :style="{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0', cursor: 'pointer', userSelect: 'none' }"
              @click="toggleLegendCategory(item.key)"
            >
              <span
                :style="{
                  background: item.color,
                  width: '14px',
                  height: '14px',
                  borderRadius: '50%',
                  flexShrink: 0,
                  border: '1px solid rgba(0,0,0,0.1)',
                  display: 'inline-block'
                }"
              ></span>
              <span :style="{ color: '#555', fontSize: '12px', lineHeight: 1.6 }">{{ item.label }}</span>
              <span :style="{ marginLeft: 'auto', color: 'var(--text-secondary)', fontSize: '11px' }">{{ getCategoryTotal(item.key) }}家</span>
              <span :style="{ color: '#c0c4cc', fontSize: '10px', transform: expandedLegendCategory === item.key ? 'rotate(90deg)' : 'none', transition: 'transform 0.2s' }">▶</span>
            </div>
            <div v-if="expandedLegendCategory === item.key" :style="{ padding: '2px 0 6px 22px' }">
              <div
                v-for="(count, city) in competitionCityStats[item.key] || {}"
                :key="city"
                :style="{ display: 'flex', alignItems: 'center', gap: '6px', padding: '3px 6px', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', color: 'var(--text-regular)' }"
                @mouseover="$event.currentTarget.style.background = '#f5f7fa'"
                @mouseout="$event.currentTarget.style.background = 'transparent'"
                @click="locateCompetitionCity(item.key, city)"
              >
                <el-icon style="font-size:12px;color: var(--brand-primary);"><Location /></el-icon>
                <span>{{ city }}</span>
                <span :style="{ marginLeft: 'auto', color: 'var(--text-secondary)' }">{{ count }}家</span>
                <el-icon style="font-size:11px;color:#c0c4cc;"><ArrowRight /></el-icon>
              </div>
              <div v-if="Object.keys(competitionCityStats[item.key] || {}).length === 0" :style="{ fontSize: '12px', color: '#c0c4cc', padding: '2px 0' }">暂无</div>
            </div>
          </div>
        </template>
        <template v-else>
          <!-- 相互蚕食（重叠度）模式：可折叠展开门店列表，支持复制 -->
          <div v-for="(item, idx) in storeCircleLegendItems" :key="idx">
            <div
              :style="{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0', cursor: 'pointer', userSelect: 'none' }"
              @click="toggleLegendCategory(item.key)"
            >
              <span
                :style="{
                  background: item.color,
                  width: '14px',
                  height: '14px',
                  borderRadius: '50%',
                  flexShrink: 0,
                  border: '1px solid rgba(0,0,0,0.1)',
                  display: 'inline-block'
                }"
              ></span>
              <span :style="{ color: '#555', fontSize: '12px', lineHeight: 1.6 }">{{ item.label }}</span>
              <span :style="{ marginLeft: 'auto', color: 'var(--text-secondary)', fontSize: '11px' }">{{ item.count !== undefined ? item.count + '格' : (item.stores ? item.stores.length : 0) + '家' }}</span>
              <span :style="{ color: '#c0c4cc', fontSize: '10px', transform: expandedLegendCategory === item.key ? 'rotate(90deg)' : 'none', transition: 'transform 0.2s' }">▶</span>
            </div>
            <div v-if="expandedLegendCategory === item.key" :style="{ padding: '2px 0 6px 22px' }">
              <div :style="{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px' }">
                <span :style="{ fontSize: '11px', color: 'var(--text-secondary)' }">门店列表（{{ (item.stores || []).length }}家）</span>
                <el-button link size="small" type="primary" :style="{ fontSize: '11px' }" @click="copyOverlapStores(item)">
                  <el-icon style="margin-right:2px;"><CopyDocument /></el-icon>复制
                </el-button>
              </div>
              <div
                v-for="(sname, si) in item.stores"
                :key="si"
                :style="{ display: 'flex', alignItems: 'center', gap: '6px', padding: '2px 0', fontSize: '12px', color: 'var(--text-regular)' }"
              >
                <span :style="{ width: '4px', height: '4px', borderRadius: '50%', background: item.color, flexShrink: 0 }"></span>
                <span :style="{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }">{{ sname }}</span>
              </div>
              <div v-if="!item.stores || item.stores.length === 0" :style="{ fontSize: '12px', color: '#c0c4cc', padding: '2px 0' }">暂无</div>
            </div>
          </div>
        </template>
      </div>
    </div>

    <!-- 定位门店面板（4种门店类型，可拖拽） -->
    <div v-if="storeSearchVisible" class="store-search-panel" :style="searchPanelStyle">
      <div class="store-search-header" @pointerdown="onSearchPanelDragStart">
        <span class="store-search-title">
          <el-icon><Search /></el-icon>
          定位门店
        </span>
        <el-button link @click="storeSearchVisible = false" title="关闭" aria-label="关闭定位门店面板">
          <el-icon><Close /></el-icon>
        </el-button>
      </div>
      <div class="store-search-input-wrap">
        <el-input
          v-model="storeSearchKeyword"
          placeholder="输入名称、地址、品牌关键词…"
          clearable
          @input="onStoreSearch"
          @clear="onStoreSearch"
        >
          <template #prefix>
            <el-icon><Search /></el-icon>
          </template>
        </el-input>
      </div>
      <el-tabs v-model="searchTabActive" class="store-search-tabs">
        <el-tab-pane label="我的门店" name="marker">
          <div class="store-search-filters">
            <el-select v-model="markerFilterStoreType" placeholder="门店类型" style="width:90px" size="small" clearable @change="onStoreSearch">
              <el-option label="已开业" value="已开业" /><el-option label="重点候选" value="重点候选" /><el-option label="一般候选" value="一般候选" />
            </el-select>
            <el-select v-model="markerFilterCity" placeholder="城市" style="width:100px" size="small" clearable @change="onStoreSearch">
              <el-option v-for="c in markerCityList" :key="c" :label="c" :value="c" />
            </el-select>
            <el-select v-model="markerFilterDistrict" placeholder="区县" style="width:100px" size="small" clearable @change="onStoreSearch">
              <el-option v-for="d in markerDistrictList" :key="d" :label="d" :value="d" />
            </el-select>
            <el-select v-model="markerFilterBrand" placeholder="品牌" style="width:90px" size="small" clearable @change="onStoreSearch">
              <el-option v-for="b in markerBrandList" :key="b" :label="b" :value="b" />
            </el-select>
            <el-select v-model="markerFilterStoreStatus" placeholder="状态" style="width:80px" size="small" clearable @change="onStoreSearch">
              <el-option v-for="s in markerStoreStatusList" :key="s" :label="s" :value="s" />
            </el-select>
          </div>
          <div class="store-search-list">
            <div v-if="locateResults.marker.length === 0" class="store-search-empty">{{ storeSearchKeyword ? '未找到相关门店' : '请输入关键词搜索' }}</div>
            <div v-for="s in locateResults.marker" :key="'m'+s.id" class="store-search-item" @click="locateStore(s, 'marker')">
              <div class="store-search-name">{{ s.name }}</div>
              <div class="store-search-sub"><span v-if="s.brand">{{ s.brand }}</span><span v-if="s.city">{{ s.city }}</span><span v-if="s.district">{{ s.district }}</span></div>
              <div v-if="s.address" class="store-search-addr">{{ s.address }}</div>
            </div>
          </div>
        </el-tab-pane>
        <el-tab-pane label="竞品门店" name="competitor">
          <div class="store-search-filters">
            <el-select v-model="compFilterCity" placeholder="城市" style="width:120px" size="small" clearable @change="onStoreSearch">
              <el-option v-for="c in compCityList" :key="c" :label="c" :value="c" />
            </el-select>
            <el-select v-model="compFilterDistrict" placeholder="区县" style="width:120px" size="small" clearable @change="onStoreSearch">
              <el-option v-for="d in compDistrictList" :key="d" :label="d" :value="d" />
            </el-select>
            <el-select v-model="compFilterBrand" placeholder="品牌" style="width:100px" size="small" clearable @change="onStoreSearch">
              <el-option v-for="b in compBrandList" :key="b" :label="b" :value="b" />
            </el-select>
            <el-select v-model="compFilterReviews" placeholder="评论数" style="width:100px" size="small" clearable @change="onStoreSearch">
              <el-option v-for="r in reviewRangeOptions" :key="r.value" :label="r.label" :value="r.value" />
            </el-select>
          </div>
          <div class="store-search-list">
            <div v-if="locateResults.competitor.length === 0" class="store-search-empty">{{ storeSearchKeyword ? '未找到相关门店' : '请输入关键词搜索' }}</div>
            <div v-for="s in locateResults.competitor" :key="'c'+s.id" class="store-search-item" @click="locateStore(s, 'competitor')">
              <div class="store-search-name">{{ s.name }}</div>
              <div class="store-search-sub"><span v-if="s.brand">{{ s.brand }}</span><span v-if="s.city">{{ s.city }}</span><span v-if="s.district">{{ s.district }}</span></div>
              <div v-if="s.address" class="store-search-addr">{{ s.address }}</div>
            </div>
          </div>
        </el-tab-pane>
        <el-tab-pane label="品牌门店" name="brand">
          <div class="store-search-filters">
            <el-select v-model="brandFilterCity" placeholder="城市" style="width:120px" size="small" clearable @change="onStoreSearch">
              <el-option v-for="c in brandCityList" :key="c" :label="c" :value="c" />
            </el-select>
            <el-select v-model="brandFilterDistrict" placeholder="区县" style="width:120px" size="small" clearable @change="onStoreSearch">
              <el-option v-for="d in brandDistrictList" :key="d" :label="d" :value="d" />
            </el-select>
            <el-select v-model="brandFilterBrand" placeholder="品牌" style="width:100px" size="small" clearable @change="onStoreSearch">
              <el-option v-for="b in brandBrandList" :key="b" :label="b" :value="b" />
            </el-select>
          </div>
          <div class="store-search-list">
            <div v-if="locateResults.brand.length === 0" class="store-search-empty">{{ storeSearchKeyword ? '未找到相关门店' : '请输入关键词搜索' }}</div>
            <div v-for="s in locateResults.brand" :key="'b'+s.id" class="store-search-item" @click="locateStore(s, 'brand')">
              <div class="store-search-name">{{ s.name }}</div>
              <div class="store-search-sub"><span v-if="s.brand">{{ s.brand }}</span><span v-if="s.city">{{ s.city }}</span><span v-if="s.district">{{ s.district }}</span></div>
              <div v-if="s.address" class="store-search-addr">{{ s.address }}</div>
            </div>
          </div>
        </el-tab-pane>
        <el-tab-pane label="购物中心" name="shopping">
          <div class="store-search-filters">
            <el-select v-model="shopFilterCity" placeholder="城市" style="width:140px" size="small" clearable @change="onStoreSearch">
              <el-option v-for="c in shopCityList" :key="c" :label="c" :value="c" />
            </el-select>
            <el-select v-model="shopFilterDistrict" placeholder="区县" style="width:140px" size="small" clearable @change="onStoreSearch">
              <el-option v-for="d in shopDistrictList" :key="d" :label="d" :value="d" />
            </el-select>
            <el-select v-model="shopFilterReviews" placeholder="评论数" style="width:100px" size="small" clearable @change="onStoreSearch">
              <el-option v-for="r in reviewRangeOptions" :key="r.value" :label="r.label" :value="r.value" />
            </el-select>
          </div>
          <div class="store-search-list">
            <div v-if="locateResults.shopping.length === 0" class="store-search-empty">{{ storeSearchKeyword ? '未找到相关门店' : '请输入关键词搜索' }}</div>
            <div v-for="s in locateResults.shopping" :key="'s'+s.id" class="store-search-item" @click="locateStore(s, 'shopping')">
              <div class="store-search-name">{{ s.name }}</div>
              <div class="store-search-sub"><span v-if="s.city">{{ s.city }}</span><span v-if="s.district">{{ s.district }}</span></div>
              <div v-if="s.address" class="store-search-addr">{{ s.address }}</div>
            </div>
          </div>
        </el-tab-pane>
      </el-tabs>
    </div>

    <!-- 查询行政界面板（可拖拽，样式同定位门店） -->
    <div v-if="districtVisible" class="store-search-panel" :style="searchPanelStyle">
      <div class="store-search-header" @pointerdown="onSearchPanelDragStart">
        <span class="store-search-title">
          <el-icon><Flag /></el-icon>
          查询行政界
        </span>
        <el-button link @click="districtVisible = false" title="关闭" aria-label="关闭查询行政界面板">
          <el-icon><Close /></el-icon>
        </el-button>
      </div>
      <div class="store-search-input-wrap">
        <el-input
          v-model="districtKeyword"
          placeholder="输入城市或区县名称（如 上海）"
          clearable
          @keyup.enter="searchDistrict"
        >
          <template #prefix>
            <el-icon><Search /></el-icon>
          </template>
        </el-input>
        <el-button type="primary" :loading="districtLoading" @click="searchDistrict" style="margin-top:8px; width:100%">
          查询边界
        </el-button>
      </div>
      <div class="store-search-list">
        <div v-if="districtResult" class="district-info">
          <div class="district-info-header">
            <el-icon><Flag /></el-icon>
            <strong>{{ districtResult.cityName ? districtResult.cityName + districtResult.name : districtResult.name }}</strong>
            <span v-if="!districtResult.cityName" class="district-level-tag">{{ levelTagOf(districtResult) }}</span>
          </div>
          <div class="district-info-meta">
            行政面积: {{ districtResult.area || '-' }} 平方公里
          </div>
          <div v-if="districtStoreCounts" class="district-store-counts">
            <div class="district-count-row">
              <span class="district-count-label">我的门店：</span>
              <span class="district-count-num">{{ districtStoreCounts.myStores.total }}家<template v-if="districtStoreCounts.myStores.closed > 0">（其中停业：{{ districtStoreCounts.myStores.closed }}家）</template></span>
            </div>
            <div class="district-count-row">
              <span class="district-count-label">竞品门店：</span>
              <span class="district-count-num">{{ Object.values(districtStoreCounts.competitors).reduce((a, b) => a + b, 0) }}家</span>
              <!-- v1.13.432：数字变小必须可解释，否则用户以为「竞品丢了」 -->
              <span v-if="districtStoreCounts.compScope?.scoped" class="scope-hint" title="已按「我的门店 → 品牌竞品映射」筛选；未配置映射的品牌仍按全部竞品计">（按品牌映射）</span>
            </div>
            <div v-for="(count, brand) in districtStoreCounts.competitors" :key="brand" class="district-count-row district-count-sub">
              <span class="district-count-label">&nbsp;&nbsp;* {{ brand }}</span>
              <span class="district-count-num">{{ count }}家</span>
            </div>
            <div class="district-count-row">
              <span class="district-count-label">购物中心：</span>
              <span class="district-count-num">{{ districtStoreCounts.shoppingCenters }}家</span>
            </div>
          </div>
        </div>
        <div v-if="districtResult && districtResult.boundaries.length > 0" class="district-actions-row">
          <el-button size="small" type="danger" plain @click="clearDistrictBoundary" style="flex:1">清除边界</el-button>
        </div>
        <div v-if="districtError" class="district-error">{{ districtError }}</div>
      </div>
    </div>

    <!-- 按商圈查询面板 -->
    <div v-if="commerceVisible" class="store-search-panel" :style="searchPanelStyle">
      <div class="store-search-header" @pointerdown="onSearchPanelDragStart">
        <span class="store-search-title">
          <el-icon><Shop /></el-icon>
          按商圈查询
        </span>
        <el-button link @click="commerceVisible = false" title="关闭" aria-label="关闭按商圈查询面板">
          <el-icon><Close /></el-icon>
        </el-button>
      </div>
      <div class="store-search-input-wrap">
        <el-input
          v-model="commerceKeyword"
          placeholder="输入商圈名称（如 徐家汇）"
          clearable
          @keyup.enter="searchCommerce"
        >
          <template #prefix>
            <el-icon><Search /></el-icon>
          </template>
        </el-input>
        <el-button type="primary" :loading="commerceLoading" @click="searchCommerce" style="margin-top:8px; width:100%">
          查询
        </el-button>
      </div>
      <div class="store-search-list">
        <!-- 查询结果 -->
        <div v-if="commerceResult" class="district-info">
          <div class="district-info-header">
            <el-icon><Shop /></el-icon>
            <strong>{{ commerceResult.keyword }}</strong>
            <span class="commerce-match-count">匹配 {{ commerceResult.total }} 个</span>
          </div>
          <!-- 面积 -->
          <div v-if="commerceArea" class="district-info-meta">
            面积: {{ commerceArea }} 平方公里
          </div>
          <!-- 门店统计 -->
          <div v-if="commerceStoreCounts" class="district-store-counts">
            <div class="district-count-row">
              <span class="district-count-label">我的门店：</span>
              <span class="district-count-num">{{ commerceStoreCounts.myStores.total }}家
                <template v-if="commerceStoreCounts.myStores.closed > 0">
                  （其中停业：{{ commerceStoreCounts.myStores.closed }}家）
                </template>
              </span>
            </div>
            <div class="district-count-row">
              <span class="district-count-label">竞品门店：</span>
              <span class="district-count-num">{{ Object.values(commerceStoreCounts.competitors).reduce((a, b) => a + b, 0) }}家</span>
              <!-- v1.13.432：商圈面统计已改为复用 /api/district/store-counts，口径与行政区面板一致 -->
              <span v-if="commerceStoreCounts.compScope?.scoped" class="scope-hint" title="已按「我的门店 → 品牌竞品映射」筛选；未配置映射的品牌仍按全部竞品计">（按品牌映射）</span>
            </div>
            <div v-for="(count, brand) in commerceStoreCounts.competitors" :key="brand" class="district-count-row district-count-sub">
              <span class="district-count-label">&nbsp;&nbsp;* {{ brand }}</span>
              <span class="district-count-num">{{ count }}家</span>
            </div>
            <div class="district-count-row">
              <span class="district-count-label">购物中心：</span>
              <span class="district-count-num">{{ commerceStoreCounts.shoppingCenters }}家</span>
            </div>
          </div>
        </div>
        <div v-if="commerceNoResult" class="district-error">未找到匹配的商圈</div>
        <!-- 清除图层按钮 -->
        <div v-if="commerceLayerItems.length > 0" class="district-actions-row">
          <el-button size="small" type="danger" plain @click="clearCommerceLayer" style="flex:1">清除图层</el-button>
        </div>
        <div v-if="commerceError" class="district-error">{{ commerceError }}</div>
      </div>
    </div>


    <!-- 开店余地对话框 -->
    <el-dialog v-model="potentialVisible" width="600px" class="dialog-fancy" :close-on-click-modal="false" draggable @opened="onPotentialOpened">
      <template #header>
        <div class="dialog-header-fancy">
          <span class="dhf-icon" style="background:#faeeda;color:#916012;"><AppIcon><MapLocation /></AppIcon></span>
          <div>
            <div class="dhf-title">开店余地分析</div>
            <div class="dhf-sub">按门店 / 竞品 / 人口条件筛选区域</div>
          </div>
        </div>
      </template>
      <el-form label-width="120px">
        <el-form-item label="选择城市">
          <el-select v-model="potentialCity" placeholder="请选择城市" style="width:100%" filterable @change="onPotentialCityChange">
            <el-option-group v-for="group in groupedPotentialCities" :key="group.letter" :label="group.letter">
              <el-option v-for="c in group.cities" :key="c" :label="c" :value="c" />
            </el-option-group>
          </el-select>
        </el-form-item>
        <el-form-item label="半径(km)">
          <el-input-number v-model="potentialRadius" :min="0.1" :max="10" :step="0.1" :controls="false" style="width:100%" />
        </el-form-item>
        <el-form-item>
          <template #label>
            <span title="只统计「已开业」且在营的门店（闭店/停业等状态不计入）">我的门店数</span>
          </template>
          <div style="display:flex;gap:8px;width:100%">
            <el-select v-model="potentialMyStoreOp" placeholder="运算符" style="width:78px;flex-shrink:0">
              <el-option label="不限" value="any" />
              <el-option label=">" value=">" />
              <el-option label=">=" value=">=" />
              <el-option label="<" value="<" />
              <el-option label="<=" value="<=" />
              <el-option label="=" value="=" />
            </el-select>
            <el-input v-model="potentialMyStoreVal" type="number" placeholder="数量" :disabled="potentialMyStoreOp === 'any'" style="flex:1;min-width:0" />
            <el-select v-model="potentialMyBrands" multiple collapse-tags collapse-tags-tooltip placeholder="全部品牌"
              title="不选＝全部品牌；可多选，多选为并集" style="width:130px;flex-shrink:0" clearable>
              <el-option v-for="b in potentialMyBrandOptions" :key="b" :label="b" :value="b" />
            </el-select>
          </div>
        </el-form-item>
        <el-form-item label="分析品牌">
          <div style="width:100%">
            <el-select v-model="potentialBrand" clearable placeholder="不限（全量竞品）" style="width:100%" filterable>
              <el-option v-for="b in potentialAnalyzeBrandOptions" :key="b" :label="b" :value="b" />
            </el-select>
            <div style="font-size:12px;color:var(--text-secondary);margin-top:4px;line-height:1.4;">
              按该自有品牌的「品牌 → 竞品」映射统计竞品；不选或该品牌未配置映射＝全量
            </div>
            <div v-if="potentialScopeEmpty" style="font-size:12px;color:#e6a23c;margin-top:4px;line-height:1.4;">
              该品牌配置的竞品集合为空 ⇒ 竞品数恒为 0，请先到「竞品门店」页检查映射配置
            </div>
            <div v-if="potentialBrandRequired && !potentialBrand" style="font-size:12px;color:#916012;margin-top:4px;line-height:1.4;">
              本账号有 {{ competitionScopedBrands.length }} 个品牌配置了竞品映射，口径不同（全量≈竞品库里占比最大的那个品牌），请先选择分析品牌
            </div>
          </div>
        </el-form-item>
        <el-form-item label="竞品门店数">
          <div style="display:flex;gap:8px;width:100%">
            <el-select v-model="potentialCompOp" placeholder="运算符" style="width:78px;flex-shrink:0">
              <el-option label="不限" value="any" />
              <el-option label=">" value=">" />
              <el-option label=">=" value=">=" />
              <el-option label="<" value="<" />
              <el-option label="<=" value="<=" />
              <el-option label="=" value="=" />
            </el-select>
            <el-input v-model="potentialCompVal" type="number" placeholder="数量" :disabled="potentialCompOp === 'any'" style="flex:1;min-width:0" />
            <el-select v-model="potentialCompBrands" multiple collapse-tags collapse-tags-tooltip placeholder="全部品牌"
              title="不选＝全部品牌；可多选，多选为并集" style="width:130px;flex-shrink:0" clearable>
              <el-option v-for="b in potentialCompBrandOptions" :key="b" :label="b" :value="b" />
            </el-select>
          </div>
        </el-form-item>
        <el-form-item label="其他品牌1">
          <div style="display:flex;gap:8px;width:100%">
            <el-select v-model="potentialOther1Name" placeholder="品牌" clearable filterable :disabled="!potentialCity" style="flex:1;min-width:0">
              <el-option v-for="b in potentialBrandOptions" :key="b.brand" :label="`${b.brand}（${b.count}家）`" :value="b.brand" />
            </el-select>
            <el-select v-model="potentialOther1Op" placeholder="运算符" style="width:78px;flex-shrink:0">
              <el-option label=">" value=">" />
              <el-option label=">=" value=">=" />
              <el-option label="<" value="<" />
              <el-option label="<=" value="<=" />
              <el-option label="=" value="=" />
            </el-select>
            <el-input v-model="potentialOther1Val" type="number" placeholder="数量" style="width:70px;flex-shrink:0" />
          </div>
        </el-form-item>
        <el-form-item label="其他品牌2">
          <div style="display:flex;gap:8px;width:100%">
            <el-select v-model="potentialOther2Name" placeholder="品牌" clearable filterable :disabled="!potentialCity" style="flex:1;min-width:0">
              <el-option v-for="b in potentialBrandOptions" :key="b.brand" :label="`${b.brand}（${b.count}家）`" :value="b.brand" />
            </el-select>
            <el-select v-model="potentialOther2Op" placeholder="运算符" style="width:78px;flex-shrink:0">
              <el-option label=">" value=">" />
              <el-option label=">=" value=">=" />
              <el-option label="<" value="<" />
              <el-option label="<=" value="<=" />
              <el-option label="=" value="=" />
            </el-select>
            <el-input v-model="potentialOther2Val" type="number" placeholder="数量" style="width:70px;flex-shrink:0" />
          </div>
        </el-form-item>
        <el-form-item label="人口数量1">
          <div style="display:flex;gap:8px;width:100%">
            <el-select v-model="potentialCond1Field" placeholder="字段" style="flex:1;min-width:0" @change="onPotentialFieldChange(1)" @click="loadPotentialFields">
              <el-option v-for="f in potentialNumericFields" :key="f" :label="f" :value="f" />
            </el-select>
            <el-select v-model="potentialCond1Op" placeholder="运算符" style="width:78px;flex-shrink:0">
              <el-option label=">" value=">" />
              <el-option label=">=" value=">=" />
              <el-option label="<" value="<" />
              <el-option label="<=" value="<=" />
              <el-option label="=" value="=" />
            </el-select>
            <el-input v-model="potentialCond1Val" type="number" placeholder="值" style="flex:1;min-width:0" />
          </div>
        </el-form-item>
                <el-form-item label="人口数量2">
          <div style="display:flex;gap:8px;width:100%">
            <el-select v-model="potentialCond2Field" placeholder="字段" style="flex:1;min-width:0" clearable @click="loadPotentialFields">
              <el-option v-for="f in potentialNumericFields" :key="f" :label="f" :value="f" />
            </el-select>
            <el-select v-model="potentialCond2Op" placeholder="运算符" style="width:78px;flex-shrink:0" :disabled="!potentialCond2Field">
              <el-option label=">" value=">" />
              <el-option label=">=" value=">=" />
              <el-option label="<" value="<" />
              <el-option label="<=" value="<=" />
              <el-option label="=" value="=" />
            </el-select>
            <el-input v-model="potentialCond2Val" type="number" placeholder="值" style="flex:1;min-width:0" :disabled="!potentialCond2Field" />
          </div>
        </el-form-item>
      </el-form>
      <el-alert v-if="potentialDegraded.length" type="warning" :closable="false" show-icon style="margin-top:10px">
        <template #title>
          <span style="font-weight:600">{{ potentialDegraded.some(d => d.reason !== 'truncated') ? '以下品牌条件未生效（结果可能偏多）' : '以下品牌数据不完整（计数可能偏低）' }}</span>
        </template>
        <div v-for="d in potentialDegraded" :key="d.name" style="line-height:1.7">{{ d.name }}：{{ d.message }}</div>
      </el-alert>
      <template #footer>
        <el-button @click="potentialVisible = false">取消</el-button>
        <el-button type="primary" :loading="potentialLoading" :disabled="potentialBrandRequired && !potentialBrand" @click="calculatePotential">开始分析</el-button>
      </template>
    </el-dialog>
    
    <!-- 地图容器 -->
    <div id="map" class="map-container" />

    <!-- 整城网格分级图例（v1.13.266） -->
    <div v-if="gridMeta" class="grid-legend" :style="gridLegendStyle">
      <!-- v1.13.268：标题栏即可拖动（拖到左下/右上都不挡地图），位置按容器坐标保存 -->
      <div class="grid-legend-head" title="按住可拖动" @pointerdown="onGridLegendDragStart">
        <span class="grid-legend-grip" aria-hidden="true">⋮⋮</span>
        <span class="grid-legend-city">{{ gridMeta.city }}{{ gridMeta.district ? ' · ' + gridMeta.district : ' · 整城' }}</span>
        <i class="grid-legend-close" role="button" tabindex="0" aria-label="关闭图例"
           @pointerdown.stop @click="clearCityGridLayer" @keydown.enter="clearCityGridLayer">✕</i>
      </div>
      <div class="grid-legend-sub">
        {{ gridMeta.field }} · {{ gridMeta.mode === 'custom' ? '设置值域' : '等值均分' }} · {{ gridMeta.count }} 格
      </div>
      <div v-for="(r, i) in gridLegendRanges" :key="i" class="grid-legend-row">
        <i class="grid-legend-swatch" :style="{ background: r.color }"></i>
        <span class="grid-legend-range">{{ r.lo }} ~ {{ r.hi }}</span>
        <em class="grid-legend-count">{{ r.count }}</em>
      </div>
      <div class="grid-legend-note">
        分级基于当前所选范围，跨区县颜色不可直接比较
        <template v-if="gridMeta.outOfRange"><br />另有 {{ gridMeta.outOfRange }} 格超出设定值域（未着色）</template>
        <template v-if="!gridMeta.tips"><br />网格较多，已关闭悬浮提示</template>
      </div>
    </div>

    <!-- 地图加载骨架屏 -->
    <div v-if="mapLoading" class="map-loading-overlay">
      <div class="map-loading-content">
        <div class="map-loading-spinner"></div>
        <div class="map-loading-text">地图加载中...</div>
        <div class="map-loading-skeleton">
          <div class="skeleton-bar skeleton-bar-1"></div>
          <div class="skeleton-bar skeleton-bar-2"></div>
          <div class="skeleton-bar skeleton-bar-3"></div>
        </div>
      </div>
    </div>

    <!-- 坐标显示 -->
    <div class="coordinate-display">
      <span v-if="currentCityName" class="city-name">
        <el-icon><Location /></el-icon>
        {{ currentCityName }}
      </span>
      <span v-if="currentCoords">
        &nbsp;|&nbsp;经度: {{ currentCoords.lng.toFixed(6) }}&nbsp;&nbsp;
        纬度: {{ currentCoords.lat.toFixed(6) }}
      </span>
    </div>

    <!-- 图层控制面板 - 右下角（v1.13.539：可折叠，默认收起；展开后显示底图与叠加图入口） -->
    <div class="layer-switcher" :class="{ 'is-expanded': layerPanelExpanded }">
      <button
        type="button"
        class="layer-switcher-header"
        :aria-expanded="layerPanelExpanded"
        aria-controls="layer-options-body"
        :title="layerPanelExpanded ? '收起图层选项' : '展开图层选项'"
        @click="layerPanelExpanded = !layerPanelExpanded"
      >
        <span class="layer-switcher-title">图层</span>
        <span
          v-if="!layerPanelExpanded && visibleOverlayCount > 0"
          class="layer-switcher-count"
          aria-hidden="true"
        >{{ visibleOverlayCount }}</span>
        <span class="layer-switcher-arrow" :class="{ expanded: layerPanelExpanded }" aria-hidden="true">▼</span>
      </button>
      <div v-show="layerPanelExpanded" id="layer-options-body" class="layer-options-body">
        <div class="layer-options">
          <div
            class="layer-option"
            :class="{ active: baseMapType === 'vec' }"
            @click="baseMapType = 'vec'"
          >
            <img src="/高德地图.jpeg" alt="高德" style="filter:grayscale(1);" />
            <span>黑白</span>
          </div>
          <div
            class="layer-option"
            :class="{ active: baseMapType === 'tencent' }"
            @click="baseMapType = 'tencent'"
          >
            <img src="/腾讯地图.jpeg" alt="腾讯" />
            <span>标准</span>
          </div>
          <div
            class="layer-option"
            :class="{ active: baseMapType === 'img' }"
            @click="baseMapType = 'img'"
          >
            <img src="/影像地图.jpeg" alt="影像" />
            <span>影像</span>
          </div>
          <!-- 我的叠加图（v1.13.538）：用户自上传热力图/截图，仅自己可见 -->
          <div
            class="layer-option layer-option-overlay"
            :class="{ active: visibleOverlayCount > 0 }"
            role="button"
            tabindex="0"
            title="我的叠加图（自上传热力图图层，仅自己可见）"
            @click="openOverlayManager"
            @keydown.enter.prevent="openOverlayManager"
            @keydown.space.prevent="openOverlayManager"
          >
            <div class="layer-option-icon" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                width="22"
                height="22"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
                focusable="false"
              >
                <path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z" />
                <path d="M2 12l8.58 3.91a2 2 0 0 0 1.66 0L22 12" />
                <path d="M2 17l8.58 3.91a2 2 0 0 0 1.66 0L22 17" />
              </svg>
            </div>
            <span>叠加图</span>
            <span v-if="visibleOverlayCount > 0" class="layer-option-badge">{{ visibleOverlayCount }}</span>
          </div>
        </div>
        <!-- v1.13.543：叠加图快捷显隐（B 方案）——只列「显示中」的；已隐藏折叠成一行可展开；
             未配准的只在底部提示去弹窗配准。图片多了也不占面板。 -->
        <div
          v-if="boundOverlayCount > 0 || unboundOverlayCount > 0"
          class="layer-overlay-quick"
          role="group"
          aria-label="我的叠加图显隐"
        >
          <div v-if="boundOverlayCount > 0" class="layer-overlay-head">
            <span class="layer-overlay-head-title">我的叠加图</span>
            <button
              type="button"
              class="layer-overlay-all"
              :disabled="overlayToggleAllBusy"
              :aria-label="overlayAllLabel"
              :title="overlayAllLabel"
              @click="toggleAllOverlays"
            >{{ overlayAllLabel }}</button>
          </div>
          <button
            v-for="o in visibleOverlayRows"
            :key="'oq' + o.id"
            type="button"
            class="layer-overlay-row"
            aria-pressed="true"
            :aria-label="overlayQuickAria(o)"
            :title="overlayQuickTitle(o)"
            @click="toggleOverlayVisible(o)"
          >
            <span class="layer-overlay-eye" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
                focusable="false"
              >
                <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </span>
            <span class="layer-overlay-name">{{ o.name }}</span>
            <span class="layer-overlay-state">{{ overlayQuickState(o) }}</span>
          </button>
          <button
            v-if="hiddenOverlayCount > 0"
            type="button"
            class="layer-overlay-hidden-toggle"
            :aria-expanded="overlayHiddenExpanded"
            aria-controls="layer-overlay-hidden-list"
            :aria-label="overlayHiddenAria"
            @click="overlayHiddenExpanded = !overlayHiddenExpanded"
          >
            <span>已隐藏 {{ hiddenOverlayCount }} 张</span>
            <span class="layer-overlay-hidden-arrow" :class="{ expanded: overlayHiddenExpanded }" aria-hidden="true">▾</span>
          </button>
          <div v-show="overlayHiddenExpanded" id="layer-overlay-hidden-list" class="layer-overlay-hidden-list">
            <button
              v-for="o in hiddenOverlayRows"
              :key="'oh' + o.id"
              type="button"
              class="layer-overlay-row is-off"
              aria-pressed="false"
              :aria-label="overlayQuickAria(o)"
              :title="overlayQuickTitle(o)"
              @click="toggleOverlayVisible(o)"
            >
              <span class="layer-overlay-eye" aria-hidden="true">
                <svg
                  viewBox="0 0 24 24"
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
                  <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
                  <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
                  <path d="m2 2 20 20" />
                </svg>
              </span>
              <span class="layer-overlay-name">{{ o.name }}</span>
              <span class="layer-overlay-state">{{ overlayQuickState(o) }}</span>
            </button>
          </div>
          <button
            v-if="unboundOverlayCount > 0"
            type="button"
            class="layer-overlay-unbound"
            :aria-label="`未配准叠加图 ${unboundOverlayCount} 张，打开叠加图管理去配准`"
            @click="openOverlayManager"
          >未配准 {{ unboundOverlayCount }} 张 · 去配准</button>
        </div>
      </div>
    </div>

    <!-- 我的叠加图：管理弹窗 + 配准浮条（v1.13.538） -->
    <MapOverlayDialog
      v-model:visible="overlayDialogVisible"
      @calibrate="startOverlayCalibrate"
      @locate="locateOverlay"
    />

    <div v-if="overlayCalibrating" class="overlay-calib-bar" role="region" aria-label="叠加图配准">
      <div class="ocb-head">
        <span class="ocb-tag">配准中</span>
        <span class="ocb-title" :title="overlayCalibrating.name">{{ overlayCalibrating.name }}</span>
        <label class="ocb-opacity">
          <span>透明度</span>
          <el-slider
            v-model="overlayCalibrating.opacity"
            :min="0.1"
            :max="1"
            :step="0.05"
            size="small"
            :show-tooltip="false"
            aria-label="叠加图透明度"
            style="width: 110px;"
          />
        </label>
        <el-button size="small" text @click="fitOverlayCalibToView">适配当前视野</el-button>
        <el-button size="small" @click="cancelOverlayCalibrate">取消</el-button>
        <el-button size="small" type="primary" :loading="overlaySaving" @click="saveOverlayCalibrate">保存配准</el-button>
      </div>
      <div class="ocb-coords">
        <label class="ocb-field">
          <span>北纬</span>
          <el-input-number v-model="overlayCalibrating.north" size="small" :controls="false" :precision="6" :step="0.001" aria-label="北纬" />
        </label>
        <label class="ocb-field">
          <span>南纬</span>
          <el-input-number v-model="overlayCalibrating.south" size="small" :controls="false" :precision="6" :step="0.001" aria-label="南纬" />
        </label>
        <label class="ocb-field">
          <span>西经</span>
          <el-input-number v-model="overlayCalibrating.west" size="small" :controls="false" :precision="6" :step="0.001" aria-label="西经" />
        </label>
        <label class="ocb-field">
          <span>东经</span>
          <el-input-number v-model="overlayCalibrating.east" size="small" :controls="false" :precision="6" :step="0.001" aria-label="东经" />
        </label>
      </div>
      <div class="ocb-hint">拖动图像四角手柄对齐地图地标，或直接改四至坐标（GCJ-02）；完成后点「保存配准」</div>
    </div>

    <!-- AI 助手 -->
    <AiAssistant
      ref="aiAssistantRef"
      :context="aiContext"
      @execute="handleAiExecute"
    />

    <!-- POI搜索结果 -->
    <PoiResultPanel
      :visible="poiResultVisible"
      :pois="poiResults"
      :map="map"
      @close="closePoiResults"
    />

    <!-- 联通人口面板（M1：异步组件，首次打开才加载；everOpened 保证打开后常驻，保留拖动位置等状态） -->
    <SmartstepsPanel
      v-if="smartstepsEverOpened"
      :visible="smartstepsVisible"
      :map="map"
      @update:visible="smartstepsVisible = $event"
      @queried="sceneDone.smartsteps = true"
    />

    <!-- 门店联通人口对话框（M1：异步组件，首次打开才加载） -->
    <StoreSmartstepsDialog
      v-if="storeSmartstepsEverOpened"
      :visible="storeSmartstepsVisible"
      :store="selectedStoreForSmartsteps"
      @update:visible="storeSmartstepsVisible = $event"
    />

    <!-- 相似店对话框（从门店弹窗进入，基准门店固定） -->
    <el-dialog v-model="storeSimilarVisible" width="760px" class="dialog-fancy" draggable :show-close="true" @close="resetStoreSimilarDialog">
      <template #header>
        <div class="dialog-header-fancy">
          <span class="dhf-icon" style="background:#eeedfe;color:#2d259d;"><AppIcon><Search /></AppIcon></span>
          <div>
            <div class="dhf-title">相似店</div>
            <div class="dhf-sub">同商圈同类型的相似门店</div>
          </div>
        </div>
      </template>
      <template v-if="!storeSimilarDone">
        <div style="margin-bottom: 14px; padding: 10px 14px; background: #f5f7fa; border-radius: 6px; font-size: 13px; color: #666;">
          基准门店：<b style="color: #e64545;">{{ storeSimilarBaseName }}</b>
        </div>
        <div style="margin-bottom: 12px; display: flex; align-items: center; gap: 12px;">
          <span style="font-size: 13px; color: #666;">分析半径：</span>
          <el-select v-model="storeSimilarRadius" placeholder="请选择分析半径" style="width: 180px;">
            <el-option v-for="r in storeSimilarRadiusOptions" :key="r" :label="r + '公里'" :value="r" />
          </el-select>
          <span style="font-size: 12px; color: #999;">从购买履历中读取</span>
        </div>
        <div v-if="storeSimilarLoading" style="text-align: center; padding: 30px;">
          <el-icon class="is-loading" style="font-size: 28px;"><Loading /></el-icon>
          <p style="margin-top: 10px; color: #666;">正在寻找相似门店...</p>
        </div>
      </template>

      <template v-if="storeSimilarDone">
        <div style="max-height: 480px; overflow-y: auto;">
          <div v-if="storeSimilarResults.length === 0" style="text-align:center;padding:40px;color:#999;">
            未找到相似门店
          </div>
          <div v-else>
            <div style="margin-bottom: 12px; padding: 10px 14px; background: #f5f7fa; border-radius: 6px; font-size: 13px; color: #666;">
              基准门店：<b style="color: #e64545;">{{ storeSimilarBaseName }}</b>（半径 {{ storeSimilarRadius }} 公里），共 {{ storeSimilarResults.length }} 家相似门店
            </div>
            <div v-for="(r, rIdx) in storeSimilarResults" :key="r.name"
              style="display: flex; align-items: center; padding: 10px 14px; border-bottom: 1px solid #f0f0f0;"
              :style="{ background: rIdx === 0 ? '#fdf6ec' : 'white' }">
              <span style="width: 28px; font-size: 15px; font-weight: bold; color: #e64545;">{{ rIdx + 1 }}</span>
              <div style="flex: 1;">
                <div style="font-size: 14px; font-weight: 500;">{{ r.name }}</div>
                <div style="font-size: 12px; color: #999;">
                  到访 {{ (r.visit || 0).toLocaleString() }} · 居住 {{ (r.live || 0).toLocaleString() }} · 工作 {{ (r.work || 0).toLocaleString() }}
                </div>
              </div>
              <div style="text-align: right;">
                <div style="font-size: 16px; font-weight: bold; color: #e64545;">{{ r.similarity }}%</div>
                <div style="font-size: 11px; color: #999;">相似度</div>
              </div>
            </div>
          </div>
        </div>
      </template>

      <template #footer>
        <el-button @click="storeSimilarVisible = false">关闭</el-button>
        <el-button v-if="!storeSimilarDone" type="primary" :disabled="!storeSimilarRadius || storeSimilarLoading" :loading="storeSimilarLoading" @click="startStoreSimilarFromMap">寻找</el-button>
        <el-button v-if="storeSimilarDone" @click="resetStoreSimilarDialog">重新选择</el-button>
      </template>
    </el-dialog>

    <!-- POI位置选择提示 -->
    <div v-if="poiPickLocationMode" class="poi-pick-location-overlay">
      <div class="poi-pick-location-hint">
        <el-icon><LocationFilled /></el-icon>
        <span>请在地图上点击选择搜索中心点</span>
        <el-button size="small" text @click="cancelPoiPickLocation">取消</el-button>
      </div>
    </div>

    <!-- 环境打分卡选点提示 -->
    <div v-if="envScorePickMode" class="poi-pick-location-overlay">
      <div class="poi-pick-location-hint">
        <el-icon><Star /></el-icon>
        <span>请在地图上点击要评估的位置</span>
        <el-button size="small" text @click="cancelEnvScorePick">取消</el-button>
      </div>
    </div>

    <!-- 地图右键菜单 -->
    <div v-if="contextMenu.visible" class="map-context-menu" :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }" @click.stop>
      <div class="map-context-menu-item" @click="contextMenuAction('addstore')">
        <el-icon><Location /></el-icon>
        <span>添加门店</span>
      </div>
      <!-- v1.13.343：候选点位收紧为仅管理员可见（与 MainLayout 下拉、路由 meta 同源判据） -->
      <div class="map-context-menu-item" @click="contextMenuAction('candidate')">
        <el-icon><Flag /></el-icon>
        <span>加入候选点位</span>
      </div>
      <div class="map-context-menu-item" @click="contextMenuAction('locate')">
        <el-icon><Search /></el-icon>
        <span>定位门店</span>
      </div>
      <div class="map-context-menu-divider"></div>
      <div class="map-context-menu-item" @click="contextMenuAction('clear')">
        <el-icon><Delete /></el-icon>
        <span>清除绘制</span>
      </div>
      <div class="map-context-menu-item" @click="contextMenuAction('circle')">
        <el-icon><Coordinate /></el-icon>
        <span>商圈内点位</span>
      </div>
      <div class="map-context-menu-item" @click="contextMenuAction('envscore')">
        <el-icon><Star /></el-icon>
        <span>周边商业配套</span>
      </div>
      <div class="map-context-menu-item" @click="contextMenuAction('population')">
        <el-icon><DataAnalysis /></el-icon>
        <span>常住人口分布</span>
      </div>
      <!-- v1.13.227：高精人口分布（250m 网格）—— 仅管理员可见 -->
      <div v-if="userStore.isAdmin" class="map-context-menu-item" @click="contextMenuAction('populationHd')">
        <el-icon><DataAnalysis /></el-icon>
        <span>高精人口分布</span>
      </div>
      <div class="map-context-menu-item" @click="contextMenuAction('smartsteps')">
        <el-icon><DataAnalysis /></el-icon>
        <span>联通人口</span>
      </div>
      <div class="map-context-menu-divider"></div>
      <div class="map-context-menu-item" @click="contextMenuAction('lockmap')">
        <el-icon><Lock v-if="!mapLocked" /><Unlock v-else /></el-icon>
        <span>{{ mapLocked ? '解锁地图（图标可移动）' : '锁定地图（拖动不误触图标）' }}</span>
      </div>
    </div>

    <!-- 常住人口分布：二选一（v1.13.267）-->
    <el-dialog v-model="popModeVisible" title="常住人口分布" width="420px" class="dialog-fancy">
      <div class="pop-mode-list">
        <div class="pop-mode-card" role="button" tabindex="0"
             @click="choosePopCity" @keydown.enter="choosePopCity">
          <span class="pop-mode-icon"><AppIcon><MapLocation /></AppIcon></span>
          <div class="pop-mode-text">
            <div class="pop-mode-title">选择城市</div>
            <div class="pop-mode-sub">查看城市或区县的人口分布</div>
          </div>
        </div>
        <div class="pop-mode-card" role="button" tabindex="0"
             @click="choosePopMap" @keydown.enter="choosePopMap">
          <span class="pop-mode-icon"><AppIcon><Aim /></AppIcon></span>
          <div class="pop-mode-text">
            <div class="pop-mode-title">地图选点</div>
            <div class="pop-mode-sub">查看具体位置的人口分布</div>
          </div>
        </div>
      </div>
    </el-dialog>

    <!-- 整城 1km 网格分级（v1.13.266）-->
    <el-dialog v-model="gridDialogVisible" title="按城市查看常住人口分布" width="460px"
               top="5vh" class="dialog-fancy" :close-on-click-modal="false"
               :modal="gridForm.mode !== 'custom'">
      <el-form label-width="88px">
        <el-form-item label="城市">
          <el-select v-model="gridForm.city" filterable style="width:100%" @change="onGridCityChange"
                     aria-label="选择城市">
            <el-option v-for="c in gridCities" :key="c.city"
                       :label="`${c.city}（${c.featureCount} 格）`" :value="c.city" />
          </el-select>
        </el-form-item>
        <el-form-item label="区县">
          <el-select v-model="gridForm.district" filterable clearable placeholder="全部区县（整城）"
                     style="width:100%" :loading="gridDistrictsLoading" aria-label="选择区县"
                     @change="onGridTargetChange">
            <el-option v-for="d in gridDistricts" :key="d" :label="d" :value="d" />
          </el-select>
        </el-form-item>
        <el-form-item label="统计字段">
          <el-select v-model="gridForm.field" filterable style="width:100%" aria-label="选择统计字段"
                     @change="onGridTargetChange">
            <el-option v-for="f in gridFields" :key="f" :label="f" :value="f" />
          </el-select>
        </el-form-item>
        <el-form-item label="分级方式">
          <el-radio-group v-model="gridForm.mode" @change="onGridModeChange">
            <el-radio value="equal">等值均分</el-radio>
            <el-radio value="custom">设置值域</el-radio>
          </el-radio-group>
        </el-form-item>
        <!-- 设置值域（v1.13.270）：6 档 = 7 个边界，相邻档共用 -->
        <el-form-item v-if="gridForm.mode === 'custom'" label="档位区间">
          <div class="grid-breaks">
            <div v-for="i in 6" :key="i" class="grid-breaks-row">
              <span class="grid-breaks-idx">{{ i }}</span>
              <!-- 第 1 档下限可编辑；其余档的下限＝上一档上限（只读，避免同一值绑两个输入框） -->
              <el-input-number v-if="i === 1" :key="'lb' + gridBreaksRev" :model-value="gridBreaks[0]"
                               size="small" :controls="false"
                               class="grid-breaks-input" aria-label="值域下限"
                               @update:model-value="v => setGridBreak(0, v)" />
              <span v-else class="grid-breaks-bound">{{ gridBreaks[i - 1] }}</span>
              <span class="grid-breaks-tilde">~</span>
              <el-input-number :key="'ub' + gridBreaksRev + '-' + i" :model-value="gridBreaks[i]"
                               size="small" :controls="false"
                               class="grid-breaks-input" aria-label="档位上限"
                               @update:model-value="v => setGridBreak(i, v)" />
            </div>
            <div class="grid-breaks-foot">
              <el-button size="small" text type="primary" :disabled="!gridProbeMeta && !gridMeta"
                         @click="fillBreaksEvenly(gridProbeMeta || gridMeta)">按数据范围等分</el-button>
              <span v-if="gridProbeLoading && !gridBreaks.length" class="grid-breaks-loading">
                正在读取该范围的数值区间…
              </span>
              <span v-else-if="gridBreakErr" class="grid-breaks-err">{{ gridBreakErr }}</span>
            </div>
          </div>
        </el-form-item>
        <el-form-item label="设置色块">
          <el-select v-model="gridForm.scheme" style="width:100%" aria-label="设置色块">
            <el-option v-for="(v, k) in POPULATION_COLOR_SCHEMES" :key="k" :label="v.name" :value="k">
              <span class="grid-scheme-opt">
                <span class="grid-scheme-name">{{ v.name }}</span>
                <span class="grid-scheme-bar" :style="{ background: 'linear-gradient(90deg,' + v.colors6.join(',') + ')' }"></span>
              </span>
            </el-option>
          </el-select>
        </el-form-item>
      </el-form>
      <p class="grid-dialog-hint">
        等值均分＝按数据范围自动等宽分 6 档；设置值域＝自己填 6 档区间（左闭右开，最后一档闭合）。<br />
        点「显示」后弹窗会关闭以查看地图；再调值域可重新打开（上次的选择与值域会保留）。
      </p>
      <template #footer>
        <el-button @click="gridDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="gridLoading" @click="applyCityGrid">显示</el-button>
      </template>
    </el-dialog>

    <!-- 周边环境打分卡弹窗 -->
    <el-dialog v-model="envScoreDialogVisible" width="560px" class="dialog-fancy" :close-on-click-modal="false" draggable @closed="clearEnvScoreLayer">
      <template #header>
        <div class="dialog-header-fancy">
          <span class="dhf-icon" style="background:#e6f1fb;color:#0d579c;"><AppIcon><OfficeBuilding /></AppIcon></span>
          <div>
            <div class="dhf-title">周边环境打分卡</div>
            <div class="dhf-sub">8 类商业配套 · 高德 POI 免费评估</div>
          </div>
        </div>
      </template>
      <div v-if="envScoreLoading" style="text-align:center;padding:40px;color:var(--text-secondary);">
        <el-icon class="is-loading"><Loading /></el-icon>
        <p style="margin-top:8px;">正在评估周边环境...</p>
      </div>
      <template v-else-if="envScoreData">
        <!-- 综合分 -->
        <div style="display:flex;align-items:center;gap:16px;padding:14px;background:#f5f7fa;border-radius:8px;margin-bottom:14px;">
          <div style="text-align:center;flex-shrink:0;">
            <div style="font-size:32px;font-weight:600;color: var(--brand-primary);line-height:1;">{{ envScoreTotal.toFixed(1) }}</div>
            <div style="font-size:11px;color:var(--text-secondary);margin-top:4px;">综合分 / 5.0</div>
          </div>
          <div style="flex:1;">
            <div style="font-size:14px;font-weight:600;color:#333;">{{ envScoreLevel }}</div>
            <div style="font-size:12px;color:var(--text-secondary);margin-top:4px;">
              位置：{{ envScorePoint?.lat?.toFixed(5) }}, {{ envScorePoint?.lng?.toFixed(5) }} · 半径 {{ envScoreRadius }}m
            </div>
          </div>
          <el-radio-group v-model="envScoreRadius" size="small" @change="fetchEnvScore">
            <el-radio-button :value="500">500m</el-radio-button>
            <el-radio-button :value="1000">1km</el-radio-button>
            <el-radio-button :value="2000">2km</el-radio-button>
          </el-radio-group>
        </div>
        <!-- v1.13.262：降级提示 —— 让用户知道分数为什么偏低，⛔ 不要默默给个低分 -->
        <div v-if="envScoreDegraded" style="margin:0 0 12px;padding:8px 10px;background:#fdf6ec;border:1px solid #faecd8;border-radius:6px;font-size:12px;color:#b88230;line-height:1.6;">
          部分类目因查询频率限制未取到{{ envScoreData?.degradedKeys?.length ? `（${envScoreData.degradedKeys.join('、')}）` : '' }}，综合分偏低、仅供参考。稍后重新点选即可重试。
        </div>
        <!-- 8 项指标 -->
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <div v-for="item in envScoreItems" :key="item.key" style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:#fafafa;border:0.5px solid #ebeef5;border-radius:6px;">
            <span style="width:52px;font-size:12px;color:var(--text-regular);flex-shrink:0;">{{ item.label }}</span>
            <span v-if="item.count === null" style="color:#c0c4cc;font-size:12px;">—— 未取到</span>
            <template v-else>
              <span style="color:#ba7517;font-size:13px;letter-spacing:1px;white-space:nowrap;">{{ '★'.repeat(item.stars) }}<span style="color:#ddd;">{{ '★'.repeat(5 - item.stars) }}</span></span>
              <span style="margin-left:auto;font-size:12px;color:var(--text-secondary);">{{ item.count }}个</span>
            </template>
          </div>
        </div>
        <div style="font-size:11px;color:#c0c4cc;margin-top:10px;">
          数据来源：高德地图 POI · 免费 · {{ envScoreDegraded ? '本次含缺失类目，未写入缓存' : '已缓存 24h' }}
        </div>
      </template>
      <template v-else>
        <div style="text-align:center;padding:30px;color:#999;">暂无数据</div>
      </template>
    </el-dialog>

    <!-- 缩放控件容器 -->
    <div class="zoom-control-container">
      <div class="zoom-in" @click="zoomIn">+</div>
      <div class="zoom-line"></div>
      <div class="zoom-out" @click="zoomOut">−</div>
    </div>

    <!-- 添加/编辑门店对话框 -->
    <el-dialog
      v-model="markerDialogVisible"
      :title="editingMarker ? '编辑门店' : '添加门店'"
      width="700px"
      draggable :show-close="true"
      @close="onMarkerDialogClose"
    >
      <el-form ref="markerFormRef" :model="markerForm" :rules="markerRules" label-width="90px">
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="门店编号" prop="store_code">
              <el-input v-model="markerForm.store_code" placeholder="如: BJ001" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="品牌" prop="brand">
              <el-input v-model="markerForm.brand" placeholder="品牌名称" />
            </el-form-item>
          </el-col>
        </el-row>
        
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="门店名称" prop="name">
              <el-input v-model="markerForm.name" placeholder="门店名称" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="门店类型" prop="store_type">
              <el-select v-model="markerForm.store_type" placeholder="请选择" style="width: 100%">
                <el-option label="已开业" value="已开业" />
                <el-option label="重点候选" value="重点候选" />
                <el-option label="一般候选" value="一般候选" />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-divider content-position="left">地址信息</el-divider>
        
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="城市" prop="city">
              <el-input v-model="markerForm.city" placeholder="如: 北京市" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="区县" prop="district">
              <el-input v-model="markerForm.district" placeholder="如: 朝阳区" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="地址" prop="address">
          <el-input v-model="markerForm.address" placeholder="详细地址" />
        </el-form-item>

        <el-divider content-position="left">经营信息</el-divider>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="开店日期" prop="open_date">
              <el-input v-model="markerForm.open_date" placeholder="如: 2024-01-01" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="营业时间" prop="business_hours">
              <el-input v-model="markerForm.business_hours" placeholder="如: 08:00-22:00" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="面积(㎡)" prop="store_area">
              <el-input-number v-model="markerForm.store_area" :min="0" style="width: 100%" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="座位数" prop="seats">
              <el-input-number v-model="markerForm.seats" :min="0" style="width: 100%" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="门幅面积" prop="frontage">
              <el-input-number v-model="markerForm.frontage" :min="0" style="width: 100%" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="门店区分" prop="store_category">
              <el-select v-model="markerForm.store_category" placeholder="请选择" style="width: 100%">
                <el-option v-for="c in markerStore.storeCategories" :key="c" :label="c" :value="c" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="门店状态" prop="store_status">
              <el-input v-model="markerForm.store_status" placeholder="门店状态" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="商场类型" prop="mall_type">
              <el-input v-model="markerForm.mall_type" placeholder="商场类型" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="商圈类型" prop="trade_area_type">
              <el-input v-model="markerForm.trade_area_type" placeholder="商圈类型" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="坐标">
          <el-input :model-value="`${markerForm.latitude?.toFixed(6)}, ${markerForm.longitude?.toFixed(6)}`" disabled />
        </el-form-item>

        <el-form-item label="备注" prop="description">
          <el-input v-model="markerForm.description" type="textarea" :rows="2" placeholder="备注信息" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="markerDialogVisible = false">取消</el-button>
        <el-button type="primary" @click="saveMarker">确定</el-button>
      </template>
    </el-dialog>

    <!-- 绘制圆形对话框 -->
    <el-dialog
      v-model="circleDialogVisible"
      :title="isPopulationMode ? (circleDialogMode === 'population_hd' ? '高精人口分布' : '常住人口分布') : '设置圆形半径'"
      :width="circleDialogWidth"
      :show-close="true"
      draggable
      @close="closeCircleDialog"
    >
      <!-- label-width 92：'时间档(分钟)' 实测文字宽 77px，标签列还需留 12px 内边距，
           80px 会让它折成「时间档(分 / 钟)」两行（v1.13.305 实测） -->
      <el-form :model="circleForm" label-width="92px">
        <el-form-item label="圆心坐标">
          <el-input v-model="circleForm.centerText" disabled />
          <!-- v1.13.311（方案 A）：沿用上次圆心时必须**明说**，并给一个「重新选点」出口。
               客户得知道自己改的是哪个点 —— 否则改完档位数字变了，会被当成系统乱算。 -->
          <div v-if="isPopulationMode" style="width:100%;display:flex;align-items:center;gap:8px;margin-top:2px;font-size:12px;">
            <span v-if="popCenterReused" style="color:#e6a23c;">沿用上次分析的圆心（可直接改档位后重算）</span>
            <el-button link type="primary" size="small" style="padding:0;" @click="repickPopCenter">重新选点</el-button>
          </div>
        </el-form-item>
        <el-form-item v-if="isPopulationMode" label="范围口径">
          <el-radio-group v-model="popScopeMode">
            <el-radio value="circle">半径圆</el-radio>
            <el-radio value="drive">驾车可达（分钟）</el-radio>
            <el-radio value="walk">步行可达（分钟）</el-radio>
          </el-radio-group>
          <!-- v1.13.307：每日配额（免费/试用 5 次、VIP 30 次、admin 不限）——付费前必明「消耗/剩余」 -->
          <div v-if="(popScopeMode === 'drive' || popScopeMode === 'walk') && isoUsage" style="font-size: 12px; color: var(--text-regular); margin-top: 4px;">
            今日剩余
            <b>{{ isoUsage.limit == null ? '不限' : isoUsage.remaining }}</b>
            <template v-if="isoUsage.limit != null"> / {{ isoUsage.limit }} 次</template>
            <span style="color: var(--text-secondary);">（每分析一次消耗 1 次）</span>
          </div>
          <div v-if="popScopeMode === 'drive' || popScopeMode === 'walk'" style="font-size: 12px; color: var(--text-secondary); margin-top: 4px;">
            按真实路网探测{{ popScopeMode === 'walk' ? '步行' : '驾车' }}耗时（24 个方向），连成可达范围；
            <b>{{ popScopeMode === 'walk' ? '按常规步行路线估算' : '按常规路况估算' }}，不等于导航 App 的实时时长</b>
          </div>
        </el-form-item>
        <el-form-item v-if="isPopulationMode && (popScopeMode === 'drive' || popScopeMode === 'walk')" label="时间档(分钟)">
          <div style="display:flex;gap:8px;width:100%;">
            <el-input-number v-model="driveMinutes.m1" :min="1" :max="30" :step="1" style="flex:1" placeholder="第一档" />
            <el-input-number v-model="driveMinutes.m2" :min="1" :max="30" :step="1" style="flex:1" placeholder="留空则不算" />
            <el-input-number v-model="driveMinutes.m3" :min="1" :max="30" :step="1" style="flex:1" placeholder="留空则不算" />
          </div>
          <div style="font-size: 12px; color: var(--text-secondary); margin-top: 4px;">
            三档共用同一批探测（不多花配额）；{{ popScopeMode === 'walk' ? '步行建议 10 / 20 / 30 分钟（10 分钟约 600m）' : '驾车建议 5 / 10 / 15 分钟' }}
          </div>
        </el-form-item>
        <el-form-item v-if="popScopeMode === 'circle'" label="半径1">
          <el-input-number
            v-model="circleForm.radius"
            :min="1"
            :max="50000"
            style="width: 100%;"
            placeholder="第一圈半径"
          />
        </el-form-item>
        <el-form-item v-if="popScopeMode === 'circle'" label="半径2">
          <el-input-number
            v-model="circleForm.radius2"
            :min="1"
            :max="50000"
            style="width: 100%;"
            placeholder="留空则不显示"
            clearable
          />
        </el-form-item>
        <el-form-item v-if="popScopeMode === 'circle'" label="半径3">
          <el-input-number
            v-model="circleForm.radius3"
            :min="1"
            :max="50000"
            style="width: 100%;"
            placeholder="留空则不显示"
            clearable
          />
        </el-form-item>
        <el-form-item v-if="popScopeMode === 'circle'" label="单位">
          <el-radio-group v-model="circleForm.unit">
            <el-radio value="km" checked>公里</el-radio>
            <el-radio value="m">米</el-radio>
          </el-radio-group>
        </el-form-item>
        <!-- 数据文件选择（仅高精人口分布）—— hd 文件的 city 为 NULL，无法按城市自动匹配 -->
        <el-form-item v-if="circleDialogMode === 'population_hd'" label="数据文件">
          <el-select
            v-model="selectedHdShapefileId"
            placeholder="选择高精度人口数据文件"
            style="width: 100%;"
            :disabled="hdShapefileOptions.length === 0"
          >
            <el-option
              v-for="f in hdShapefileOptions"
              :key="f.id"
              :label="f.name + '（' + (f.featureCount || 0).toLocaleString() + ' 格）'"
              :value="f.id"
            />
          </el-select>
          <div v-if="hdShapefileOptions.length === 0" style="font-size: 12px; color: #999; margin-top: 4px;">
            {{ populationFieldLoading ? `正在扫描数据文件... (已用 ${loadingElapsedSeconds} 秒)` : '暂无高精度人口数据' }}
          </div>
          <div style="font-size: 12px; color: #e6a23c; margin-top: 4px;">
            250m 网格数据量大（单城约 10 万格），建议半径 ≤ 5km，且每次仅算一个文件
          </div>
        </el-form-item>
        <!-- 统计字段选择（人口类模式共用） -->
        <el-form-item v-if="isPopulationMode" label="统计字段">
          <el-select
            v-model="selectedPopulationField"
            placeholder="选择统计字段"
            style="width: 100%;"
            :disabled="populationFieldOptions.length === 0"
          >
            <el-option
              v-for="field in populationFieldOptions"
              :key="field"
              :label="field"
              :value="field"
            />
          </el-select>
          <div v-if="populationFieldOptions.length === 0" style="font-size: 12px; color: #999; margin-top: 4px;">
            {{ populationFieldLoading ? `正在扫描数据文件... (已用 ${loadingElapsedSeconds} 秒)` : '正在扫描数据文件...' }}
          </div>
        </el-form-item>
        <!-- 色块方案选择（人口类模式共用） -->
        <el-form-item v-if="isPopulationMode" label="设置色块">
          <el-select v-model="populationColorScheme" placeholder="选择色块方案" style="width: 100%;">
            <el-option
              v-for="(scheme, key) in POPULATION_COLOR_SCHEMES"
              :key="key"
              :label="scheme.name"
              :value="key"
            >
              <span style="display:flex;align-items:center;gap:8px;">
                <span>{{ scheme.name }}</span>
                <span style="display:inline-flex;gap:2px;margin-left:auto;">
                  <span v-for="(c, ci) in scheme.colors" :key="ci"
                    :style="{ display:'inline-block', width:'14px', height:'14px', borderRadius:'2px', background:c, flexShrink:0 }"
                  ></span>
                </span>
              </span>
            </el-option>
          </el-select>
        </el-form-item>
        <!-- 数值分级方式（v1.13.301）：决定图例上写的区间宽窄 -->
        <el-form-item v-if="isPopulationMode" label="数值分级">
          <el-select v-model="popColorMode" style="width: 100%;">
            <el-option value="equal" label="等值均分（每档跨度相等，图例可直接读区间）" />
            <el-option value="quantile" label="等频分档（每档格数相等，长尾数据层次更分明）" />
          </el-select>
          <div style="font-size: 12px; color: var(--text-secondary); margin-top: 4px;">
            等值均分下每档宽度 = （最大值 − 最小值）÷ 5；等频分档按格数均分，档与档的数值跨度不等
          </div>
        </el-form-item>
        <!-- 网格数字标签（v1.13.300）：色块看分布、读数再开标签；关闭即时生效，不重跑分析 -->
        <el-form-item v-if="isPopulationMode" label="网格标签">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <el-switch
              v-model="popLabelVisible"
              active-text="显示"
              inactive-text="隐藏"
              inline-prompt
              aria-label="在地图上显示网格数字标签"
            />
            <span style="font-size:12px;color:var(--text-secondary);">
              关掉只留色块（放大到 12 级以上才显示，本来就挤）
            </span>
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="closeCircleDialog">取消</el-button>
        <el-button type="primary" @click="isPopulationMode ? analyzePopulationDistribution() : analyzeCircleStores()">
          {{ isPopulationMode ? '分析' : '确定' }}
        </el-button>
      </template>
    </el-dialog>

    <!-- v1.13.308：常用范围（把手调过的可达范围存下来，下次直接载入）
         🔴 只对 VIP 及以上开放：保存/载入不经探测，而探测才是签发 scopeId 的地方，
            免费档一旦能载入就等于「探一次、无限次查人口」，每日 5 次的闸门当场作废。
            后端同样有 403 need_vip 兜底，⛔ 不能只靠这里隐藏。 -->
    <el-dialog v-model="customRangeDialogVisible" title="载入常用范围" width="480px" append-to-body>
      <div v-if="customRangeLoading" class="cr-empty">加载中…</div>
      <div v-else-if="!customRangeList.length" class="cr-empty">
        还没有保存过范围。<br>
        先分析出可达范围，点统计面板上的「保存」即可。
      </div>
      <div v-else class="cr-list">
        <div v-for="r in customRangeList" :key="r.id" class="cr-item">
          <div class="cr-main" @click="applyCustomRange(r.id)">
            <div class="cr-name">{{ r.name }}</div>
            <div class="cr-meta">
              {{ r.mode === 'walk' ? '步行' : '驾车' }} · {{ r.minutes.join(' / ') }} 分钟
              <span v-if="r.fieldName"> · {{ r.fieldName }}</span>
            </div>
            <div class="cr-time">{{ r.createdAt }}</div>
          </div>
          <button type="button" class="cr-del" title="删除这个范围" @click.stop="deleteCustomRange(r.id)">删除</button>
        </div>
      </div>
      <template #footer>
        <el-button @click="customRangeDialogVisible = false">关闭</el-button>
      </template>
    </el-dialog>

    <!-- 圆形内门店分析结果对话框 -->
    <el-dialog
      v-model="circleAnalysisVisible"
      :title="circleAnalysisTitle"
      width="600px" :show-close="true"
    >
      <div v-if="circleAnalysisData.myStores.length === 0 && circleAnalysisData.competitorStores.length === 0" class="analysis-empty">
        <el-empty description="圆形范围内没有门店" />
      </div>
      <div v-else class="analysis-content">
        <div v-if="circleAnalysisData.myStores.length > 0" class="analysis-section">
          <div class="analysis-section-title">
            <el-icon><Location /></el-icon>
            我的门店
            <template v-if="circleAnalysisData.myStoresByRadius.length > 1">
              <span v-for="(item, idx) in circleAnalysisData.myStoresByRadius" :key="idx" style="margin-left:4px;">
                <el-tag size="small">{{ item.radius }}{{ item.unit === 'km' ? 'km' : 'm' }}:{{ item.count }}家</el-tag>
              </span>
            </template>
            <template v-else>
              ({{ circleAnalysisData.myStores.length }}家)
            </template>
          </div>
          <el-table :data="circleAnalysisData.myStores" size="small" max-height="200">
            <el-table-column prop="name" label="门店名称" />
            <el-table-column prop="brand" label="品牌" />
            <el-table-column prop="distance" label="到圆心距离" width="120">
              <template #default="{ row }">
                {{ row.distance < 1000 ? `${row.distance.toFixed(0)}米` : `${(row.distance / 1000).toFixed(2)}公里` }}
              </template>
            </el-table-column>
          </el-table>
        </div>
        <div v-if="circleAnalysisData.competitorStores.length > 0" class="analysis-section">
          <div class="analysis-section-title">
            <el-icon><DataLine /></el-icon>
            竞品门店
            <template v-if="circleAnalysisData.competitorStoresByRadius.length > 1">
              <span v-for="(item, idx) in circleAnalysisData.competitorStoresByRadius" :key="idx" style="margin-left:4px;">
                <el-tag size="small">{{ item.radius }}{{ item.unit === 'km' ? 'km' : 'm' }}:{{ item.count }}家</el-tag>
              </span>
            </template>
            <template v-else>
              ({{ circleAnalysisData.competitorStores.length }}家)
            </template>
          </div>
          <el-table :data="circleAnalysisData.competitorStores" size="small" max-height="200">
            <el-table-column prop="name" label="门店名称" />
            <el-table-column prop="brand" label="品牌" />
            <el-table-column prop="distance" label="到圆心距离" width="120">
              <template #default="{ row }">
                {{ row.distance < 1000 ? `${row.distance.toFixed(0)}米` : `${(row.distance / 1000).toFixed(2)}公里` }}
              </template>
            </el-table-column>
          </el-table>
        </div>
      </div>
      <template #footer>
        <el-button @click="closeAnalysisDialog">关闭</el-button>
        <el-button type="primary" @click="showCircleOnMap">显示地图</el-button>
        <el-button type="danger" plain @click="clearCircleAnalysisOnMap">清除地图显示</el-button>
      </template>    </el-dialog>

    <!-- 人口对比对话框 -->
    <el-dialog v-model="populationCompareVisible" width="900px" class="dialog-fancy" draggable :show-close="true">
      <template #header>
        <div class="dialog-header-fancy">
          <span class="dhf-icon" style="background:#e6f1fb;color:#0d579c;"><AppIcon><User /></AppIcon></span>
          <div>
            <div class="dhf-title">人口对比分析</div>
            <div class="dhf-sub">多门店人口指标横向对比</div>
          </div>
        </div>
      </template>
      <!-- 步骤1：选择门店和设置参数 -->
      <div v-if="compareStep === 1">
        <el-form label-width="100px" style="margin-bottom: 16px;">
          <el-form-item label="分析半径">
            <el-input-number v-model="compareRadius" :min="0.5" :max="10" :step="0.5" />
            <span style="margin-left: 8px;">公里</span>
          </el-form-item>
        </el-form>

        <el-alert type="info" :closable="false" style="margin-bottom: 12px">
          <template #title>
            请选择 2-5 家门店进行人口对比分析
          </template>
        </el-alert>

        <div style="display: flex; gap: 16px; margin-bottom: 16px;">
          <el-input
            v-model="compareSearchKeyword"
            placeholder="输入门店名称搜索"
            style="width: 300px;"
            clearable
          >
            <template #prefix>
              <el-icon><Search /></el-icon>
            </template>
          </el-input>
        </div>

        <!-- 已选择的门店（始终渲染，只是隐藏） -->
        <div v-show="selectedCompareStoresState.list.length > 0" style="margin-bottom: 12px;">
          <div style="font-size: 12px; color: #666; margin-bottom: 6px;">已选择 ({{ selectedCompareStoresState.list.length }}/5)：</div>
          <el-tag
            v-for="store in selectedCompareStoresState.list"
            :key="store.id"
            closable
            @close="removeCompareStore(store)"
            style="margin-right: 8px; margin-bottom: 4px;"
          >
            {{ store.name }}
          </el-tag>
        </div>

        <!-- 门店列表 -->
        <div style="max-height: 280px; overflow-y: auto; border: 1px solid #ebeef5; border-radius: 4px;">
          <div
            v-for="store in filteredCompareStores"
            :key="store.id"
            style="display: flex; align-items: center; padding: 8px 12px; border-bottom: 1px solid #ebeef5; cursor: pointer;"
            :style="{ background: selectedCompareStoresState.list.some(s => s.id === store.id) ? 'var(--el-color-primary-light-9)' : 'white' }"
            @click="toggleCompareStore(store)"
          >
            <el-button
              :type="selectedCompareStoresState.list.some(s => s.id === store.id) ? 'primary' : 'default'"
              size="small"
              style="margin-right: 12px;"
              @click.stop="toggleCompareStore(store)"
            >
              {{ selectedCompareStoresState.list.some(s => s.id === store.id) ? '已选' : '选择' }}
            </el-button>
            <div style="flex: 1;">
              <div style="font-weight: 500;">{{ store.name }}</div>
              <div style="font-size: 12px; color: #999;">{{ store.brand }} | {{ store.city }} {{ store.district }}</div>
            </div>
          </div>
        </div>

        <div style="margin-top: 8px; font-size: 12px; color: #999;">
          共 {{ filteredCompareStores.length }} 家门店
        </div>
      </div>

      <!-- 步骤2：显示对比结果 -->
      <div v-if="compareStep === 2" style="max-height: 600px; overflow-y: auto;">
        <!-- 2家门店：表格 + 柱状图 -->
        <div v-if="compareResults.length === 2" style="display: flex; gap: 16px; margin-bottom: 16px;">
          <div style="flex: 1;">
            <el-table
              :data="compareTableData"
              border
              stripe
              size="small"
              max-height="400"
            >
              <el-table-column prop="field" label="字段" width="120" fixed />
              <el-table-column
                v-for="(store, idx) in compareResults"
                :key="store.id"
                :label="store.name"
                align="right"
              >
                <template #default="{ row }">
                  <span :style="{ color: row.maxIndex === idx ? '#f56c6c' : '#333', fontWeight: row.maxIndex === idx ? 'bold' : 'normal' }">
                    {{ row.values[idx] }}
                  </span>
                  <span v-if="row.diffs[idx]" style="color: var(--text-secondary); font-size: 11px; margin-left: 4px;">
                    {{ row.diffs[idx] }}
                  </span>
                </template>
              </el-table-column>
            </el-table>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;">
            <span style="font-size:13px;color:var(--text-secondary);">对比柱状图</span>
            <el-button size="small" text @click="exportBarChart">
              <el-icon><Download /></el-icon> 导出图片
            </el-button>
          </div>
          <div style="width: 450px; height: 400px;" ref="barChartRef"></div>
        </div>

        <!-- 3家及以上门店：表格热力图 -->
        <div v-else style="margin-bottom: 16px;">
          <div style="display: flex; gap: 16px;">
            <div style="flex: 1;">
              <el-table
                :data="compareTableData"
                border
                stripe
                size="small"
                max-height="400"
              >
                <el-table-column prop="field" label="字段" width="120" fixed />
                <el-table-column
                  v-for="(store, idx) in compareResults"
                  :key="store.id"
                  :label="store.name"
                  align="center"
                >
                  <template #default="{ row }">
                    <div
                      :style="getHeatmapCellStyle(row.nums, idx)"
                      style="padding: 4px 8px; border-radius: 4px; font-weight: 500;"
                    >
                      {{ row.values[idx] }}
                    </div>
                  </template>
                </el-table-column>
              </el-table>
            </div>
            <div style="width: 120px; padding: 20px 10px;">
              <div style="font-size: 12px; color: #666; margin-bottom: 8px; text-align: center;">数值大小</div>
              <div
                style="width: 100%; height: 200px; border-radius: 4px; overflow: hidden;"
                :style="{ background: 'linear-gradient(to bottom, #d7191c, #fdae61, #ffffbf, #abdda4, #2b83f6)' }"
              ></div>
              <div style="display: flex; justify-content: space-between; font-size: 11px; color: #666; margin-top: 4px;">
                <span>高</span>
                <span>低</span>
              </div>
            </div>
          </div>
          <div style="margin-top: 12px; padding: 8px 12px; background: #f5f7fa; border-radius: 4px; font-size: 12px; color: #666;">
            <div style="display: flex; gap: 16px;">
              <span><span style="display: inline-block; width: 16px; height: 16px; background: #2b83f6; border-radius: 2px; vertical-align: middle; margin-right: 4px;"></span>数值较低</span>
              <span><span style="display: inline-block; width: 16px; height: 16px; background: #ffffbf; border-radius: 2px; vertical-align: middle; margin-right: 4px;"></span>数值中等</span>
              <span><span style="display: inline-block; width: 16px; height: 16px; background: #d7191c; border-radius: 2px; vertical-align: middle; margin-right: 4px;"></span>数值最高</span>
            </div>
          </div>
        </div>

        <div v-if="compareResults.length === 2" style="margin-top: 16px; text-align: center;">
          <div style="font-size: 14px; font-weight: bold; margin-bottom: 8px;">
            {{ compareResults[0].name }} vs {{ compareResults[1].name }}
          </div>
          <div style="font-size: 12px; color: #666;">
            <span :style="{ color: compareResults[0].total > compareResults[1].total ? '#f56c6c' : '#67c23a', fontWeight: 'bold' }">
              {{ compareResults[0].total > compareResults[1].total ? compareResults[0].name : compareResults[1].name }}
            </span>
            总体人口优势
            <span style="color: #f56c6c; font-weight: bold;">
              {{ Math.abs(compareResults[0].total - compareResults[1].total).toLocaleString() }}
            </span>
            人
          </div>
        </div>
      </div>

      <template #footer>
        <el-button @click="populationCompareVisible = false">关闭</el-button>
        <el-button v-if="compareStep === 1" type="primary" :disabled="selectedCompareStoresState.list.length < 2" :loading="compareLoading" @click="startPopulationCompare">
          开始分析
        </el-button>
        <el-button v-if="compareStep === 2" @click="compareStep = 1">
          重新选择
        </el-button>
      </template>
    </el-dialog>


  </div>
</template>

<script setup>
import { ref, shallowRef, reactive, computed, onMounted, onUnmounted, watch, nextTick, defineAsyncComponent } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
// 按需导入：ElMessage/ElMessageBox 通过JS调用，需显式加载CSS
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/message-box/style/css'
import {
  Location, Connection, Coordinate, Crop, FullScreen,
  Delete, View, Grid, DataLine, DataAnalysis, Aim, Search, Flag, Shop, ArrowLeft, Collection, LocationFilled, Edit, Close, CopyDocument, Loading, MapLocation, Lock, Unlock,
  Compass, OfficeBuilding, User
} from '@element-plus/icons-vue'
import AppIcon from '@/components/AppIcon.vue'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import 'leaflet.markercluster'
import 'leaflet.markercluster/dist/MarkerCluster.css'
import 'leaflet.markercluster/dist/MarkerCluster.Default.css'
import 'leaflet.heat'
import { useMarkerStore } from '@/stores/marker'
import { useCompetitorStore } from '@/stores/competitor'
import { useBrandIconStore } from '@/stores/brandIcon'
import { useBrandStoreStore } from '@/stores/brandStore'
import { useShoppingCenterStore } from '@/stores/shoppingCenterStore'
import { useMapOverlayStore } from '@/stores/mapOverlay'
// v1.13.322：地图页「收起顶部导航」状态（MainLayout 切换，本页据此重算容器尺寸）
import { useUiStore } from '@/stores/ui'
import { useUserStore } from '@/stores/user'
import { currentUidOr } from '@/utils/currentUser.js'
import { scopeBrandsFor, groupByBrand, compPointsForBrand, normBrand, resolveBrandOwners } from '@/utils/brandScope.js'
import { authHeaders } from '@/utils/authHeaders.js'
import { saveDraggedPosition } from '@/utils/mapMarkerDrag.js'
import { commentGrowth, commentGrowthPct, formatGrowth, formatGrowthPct, growthColor } from '@/utils/commentGrowth.js'
import AiAssistant from '@/components/AiAssistant.vue'
import PoiResultPanel from '@/components/PoiResultPanel.vue'
import PoiSearchPanel from '@/components/map/PoiSearchPanel.vue'
import BusinessCirclePanel from '@/components/map/BusinessCirclePanel.vue'
// M1（v1.13.107）：重弹窗改异步组件——SmartstepsPanel(1411 行) / StoreSmartstepsDialog(2815 行)
// 原先静态 import 会一并打进 MapView 首屏 chunk；改为首次打开时才拉取各自 chunk。
const SmartstepsPanel = defineAsyncComponent(() => import('@/components/SmartstepsPanel.vue'))
const StoreSmartstepsDialog = defineAsyncComponent(() => import('@/components/StoreSmartstepsDialog.vue'))
import MapToolbar from '@/components/map/MapToolbar.vue'
import AddressSearchPanel from '@/components/map/AddressSearchPanel.vue'
import StoreControlPanel from '@/components/map/StoreControlPanel.vue'
import CityTradeAreaDialog from '@/components/map/dialogs/CityTradeAreaDialog.vue'
import MapOverlayDialog from '@/components/map/dialogs/MapOverlayDialog.vue'
import SceneGuide from '@/components/guide/SceneGuide.vue'
import { trackStepDone } from '@/utils/sceneTrack.js'
import { requireVip } from '@/utils/vipGate'
import { executeTool } from '@/utils/aiExecutor'
import {
  createCustomIcon, createSvgIcon, createBrandImageIcon, createMallBrandIcon, svgMarkerStyles, getCategoryIcon, getStatusColor, getStoreTypeColor, getStoreTypeBorderColor, isStoreClosed,
  calculateDistance, formatDistance, calculateArea, formatArea
} from '@/utils/map'
import { mallBrandIconUrl } from '@/utils/mallBrandIcons'
import axios from 'axios'
import { bandLabel } from '@/utils/salesBand'
import echarts from '@/utils/echarts'
// M1（v1.13.107）：turf 按函数引入——`import * as turf from '@turf/turf'` 会把整个 turf 包
// （约 200 个 CJS 子模块，Rollup 无法 tree-shake CJS）打进 vendor-maps。
// v1.13.432：本文件最后一个 turf 用法（商圈面「点面统计」前端的自研实现）已改为
//   直接调后端 `/api/district/store-counts` ⇒ turfPoly / turfPt / turfPointInPoly 全部下线，
//   turf 依赖从 vendor-maps 里彻底移除（⛔ 再引入前先想清楚：还有没有后端能算的现成接口）。
import { formatNumber } from '@/utils/populationStats'
// v1.13.228：分年龄字段判定抽到单一入口（面板过滤 + 未来对比面板复用）
import { isAgeGroupField } from '@/utils/ageField'
// v1.13.229：字段展示顺序抽到单一入口（业主指定序）
import { sortByPopulationPriority } from '@/utils/populationFieldOrder'
import { get1001Dict, pick1001 } from '@/utils/smartsteps1001'
import { handleApiError } from '@/utils/errorHandler'
import { exportChartImage } from '@/utils/chartExport'
// v1.13.367：三套拖拽（检索面板 / 门店商圈图例 / 网格图例）统一走这一个实现
//   ⇒ pointer 事件（触屏可拖）+ 夹边界（拖不出屏）+ 窄屏自动禁用
import { useDraggable } from '@/utils/useDraggable'
// 注意：public目录的中文名图片会被Vite直接复制到dist根目录

const markerStore = useMarkerStore()
const competitorStore = useCompetitorStore()
const brandIconStore = useBrandIconStore()
const brandStoreStore = useBrandStoreStore()
const shoppingCenterStore = useShoppingCenterStore()
const userStore = useUserStore()
const route = useRoute()
const router = useRouter()

// 鉴权请求头（登录后带 JWT；本页均在 MainLayout 登录守卫内，token 存在）
function authHeader() {
  return { Authorization: `Bearer ${userStore.token}` }
}

// AI 助手
const aiAssistantRef = ref(null)

// 性能优化：内存泄漏预防
const cleanupResources = {
  timers: new Set(),
  abortControllers: new Set(),
  eventListeners: []
}

// 安全的定时器封装
const createSafeTimeout = (callback, delay) => {
  const timer = setTimeout(() => {
    callback()
    cleanupResources.timers.delete(timer)
  }, delay)
  cleanupResources.timers.add(timer)
  return timer
}

const clearAllTimers = () => {
  cleanupResources.timers.forEach(timer => {
    clearTimeout(timer)
    clearInterval(timer)
  })
  cleanupResources.timers.clear()
}

const aiContext = computed(() => ({
  markers_count: markerStore.markers.length,
  competitors_count: competitorStore.activeCompetitors.length,
  cities: [...new Set(markerStore.markers.map(m => m.city).filter(Boolean))].slice(0, 10),
  brands: [...new Set(markerStore.markers.map(m => m.brand).filter(Boolean))].slice(0, 10)
}))

// 品牌图标映射 brand -> iconUrl
//
// v1.13.191：改走 store 的 `byBrand`（唯一口径：我 > 集团 > admin）。
// 原来是 `forEach` 覆盖 ⇒「最后一条胜」，与「设置图标」页的 `.find()`（第一条胜）
// 不一致 —— 同一品牌谁生效取决于 SQL 返回顺序（碰运气）。详见 utils/brandIcons.js。
const brandIconMap = computed(() => {
  const map = {}
  for (const [brand, icon] of Object.entries(brandIconStore.byBrand)) {
    map[brand] = `/uploads/brand-icons/${icon.filename}`
  }
  return map
})

// 地图实例
let map = null

// ── 顶部导航收起 ⇒ 容器变大 ⇒ 必须让 Leaflet 重算（v1.13.322）─────────────
// 🔴 顶栏有 180ms 的 height 过渡，这期间容器尺寸一直在变。
//    只调一次 invalidateSize 会留下「地图右/下边缘一条空白」或瓦片错位 ——
//    Leaflet 的经典症状。所以分几次调（0/100/220/340ms），覆盖整个过渡。
// ⚠️ `pan:false` 必须带：默认会为了保持中心点而平移，全屏切换时地图会"自己动一下"。
const uiStore = useUiStore()
watch(
  () => uiStore.navCollapsed,
  () => {
    ;[0, 100, 220, 340].forEach((delay) => {
      setTimeout(() => { if (map) map.invalidateSize({ pan: false }) }, delay)
    })
  }
)
let tileLayer = null
let businessLayer = null
let competitorLayer = null  // 竞品门店图层
let brandStoreLayer = null  // 品牌门店图层
let brandMarkerMap = {}     // 品牌门店ID到marker的映射
let myStoreMarkerMap = {}   // 我的门店ID到marker的映射（v1.13.103 H1：businessLayer 聚合化后 locateStore 经此取 marker）
let shoppingCenterLayer = null  // 购物中心图层
let shoppingCenterMarkerMap = {}  // 购物中心ID到marker的映射
let allStoreClusterGroup = null  // 所有门店统一聚合图层
let heatmapLayer = null
let drawnItems = null
let analysisCircleLayer = null  // 圆形分析专用图层
let storeCircleLayer = null     // 门店商圈圆形图层
let shapefileQueryLayer = null  // Shapefile检索高亮图层
let measureLine = null
let measureArea = null
let measurePoints = []
let measureAreaPoints = []      // 测面专用点数组
let measureAreaPolygon = null   // 测面 polygon
let measureAreaLabel = null     // 测面面积标签
let circleSearchActive = false  // 防止重复触发半径搜索

// 测量工具专用图层
let measureLayerGroup = null     // 所有测量元素的容器
let measurePreviewLine = null    // 鼠标移动时的预览线
let measureDotMarkers = []       // 各点的圆点标记
let measureLabelMarkers = []     // 各点的距离标签

// 状态变量
const activeTool = ref('')
const toolbarExpanded = ref(false) // 默认收起

// ===== 场景引导（v1.13.256）=====
/**
 * 各步骤完成状态。🔴 只能由**真实操作结果**置位（见下方 5 处 sceneDone.xxx = true），
 * ⛔ 绝不以「点过按钮」为完成依据 —— 否则引导变成自欺，用户还是不会用。
 * 配置与文案见 utils/sceneGuides.js。
 */
const sceneDone = reactive({
  cityArea: false,
  population: false,
  competition: false,
  potential: false,
  overlap: false,
  smartsteps: false,  // v1.13.259：第 6 步「联通人口终验」（按次付费）
  // v1.13.260：场景二「单店评估」—— key 刻意与网点规划不共用（两场景进度独立）
  siteLocate: false,
  siteEnv: false,
  siteCircle: false,
  siteRival: false
})

// ===== 完成率埋点（v1.13.264）=====
// 🔴 唯一上报入口：监听 sceneDone 的**置位**，与「真实结果」同一时刻发生。
//    ⛔ 不要在 10 处置位点各写一行 trackStepDone（漏一处就少一步数据），
//       也不要挂到按钮 @click（点了没结果也会打勾，数据变假）。
// ⚠️ 对 reactive 对象 deep watch 时 newVal === oldVal（同一引用），
//    所以必须自己留快照比对 —— 别指望 watch 的第二个参数。
let __doneSnap = { ...sceneDone }
watch(sceneDone, () => {
  for (const k of Object.keys(sceneDone)) {
    if (sceneDone[k] && !__doneSnap[k]) trackStepDone(k)
  }
  __doneSnap = { ...sceneDone }
}, { deep: true })
// 数据未就绪（一处都没有）时不显示入口 ⇒ 此时应走 OnboardingGuide 的数据准备流程
const sceneHasData = computed(() =>
  markerStore.markers.length > 0 || competitorStore.competitors.length > 0)
// 城市商圈
const cityTradeAreaVisible = ref(false)
const cityTradeAreaLoading = ref(false)
const cityTradeAreaList = ref([])       // [{ name, ids: [], count }]
let cityTradeAreaLayer = null           // Leaflet 图层组
const CITY_TRADE_AREA_COLORS = ['#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4', '#FFEAA7', '#DDA0DD', '#98D8C8', '#F7DC6F', '#BB8FCE', '#85C1E9']

// 城市分级（与 ShapefileView 保持一致）
const CITY_TIERS = {
  '一线城市': ['北京', '上海', '广州', '深圳'],
  '新一线城市': ['成都', '杭州', '重庆', '武汉', '苏州', '西安', '南京', '长沙', '郑州', '天津', '合肥', '青岛', '东莞', '宁波', '佛山']
}
function getCityTier(name) {
  if (!name) return '二三线城市'
  for (const [tier, cities] of Object.entries(CITY_TIERS)) {
    if (cities.some(city => name.includes(city))) return tier
  }
  return '二三线城市'
}
// 按城市等级分组的商圈城市列表
const groupedTradeAreaCities = computed(() => {
  const groups = { '一线城市': [], '新一线城市': [], '二三线城市': [] }
  cityTradeAreaList.value.forEach(city => {
    const tier = getCityTier(city.name)
    groups[tier].push(city)
  })
  return groups
})
const showHeatmap = ref(false)
const showCluster = ref(false)
const showStoreCircles = ref(false)
const storeCircleMode = ref('overlap')     // 'overlap'=门店重合度, 'competition'=门店竞争数
const storeCircleRadius = ref(1)
const overlapHighThreshold = ref(60)   // 高重叠阈值(%)，可手动设置
const overlapLowThreshold = ref(30)    // 低重叠阈值(%)，可手动设置
const storeCircleDialogVisible = ref(false)
const storeCircleModeDialogVisible = ref(false)
const storeCircleLegendItems = ref([])   // 门店商圈图例
const storeCircleLegendVisible = ref(false)  // 图例弹窗可见性
// 门店商圈分类筛选（默认全选）
// 🔴 v1.13.435：默认值只写这一处。`selectStoreCircleMode` 每次开弹窗会重置筛选，
//   原先在那边又手写了一份 4 键对象 ⇒ 新增的 `notApplicable` 被静默抹掉，
//   灰圈既不画、图例也不列（实测：387 家滨寿司以外的门店凭空消失）。
const CIRCLE_FILTER_DEFAULTS = {
  overlap: { overlapHigh: true, overlapMid: true, overlapLow: true, overlapNone: true },
  competition: { noMyNoComp: true, hasMyNoComp: true, noMyHasComp: true, hasMyHasComp: true, notApplicable: true },
  track: { noMyNoOther: true, hasMyNoOther: true, noMyHasOther: true, hasMyHasOther: true },
  opportunity: { lowDensity: true, mediumDensity: true, highDensity: true }
}
const storeCircleFilters = ref({
  overlap: { ...CIRCLE_FILTER_DEFAULTS.overlap },
  competition: { ...CIRCLE_FILTER_DEFAULTS.competition },
  track: { ...CIRCLE_FILTER_DEFAULTS.track },
  opportunity: { ...CIRCLE_FILTER_DEFAULTS.opportunity }
})
// 机会区分析参数
const opportunityDensityThreshold = ref(2)   // 网格内竞品 ≤ 该值 → 机会区
const opportunityScope = ref('viewport')     // 'viewport'=当前视野, 'city'=全城
// v1.13.345：机会区网格没有「门店主体」，无法按店分池 ⇒ 必须显式选分析品牌。
//   ⛔ 不隐式继承竞品页的 filters.myBrand：否则换个页面回来结果就变了却不知道为什么。
//   空 = 全量；选了但该品牌未配置映射 ⇒ 仍全量（与后端「未配置＝全量」一致）。
const opportunityBrand = ref('')
const opportunityBrandOptions = computed(() => competitorStore.myBrands || [])
let opportunityLayer = null                  // 机会区网格图层
// 竞争追踪：指定竞争品牌（单选）
const trackBrand = ref('')
const storeCircleDialogTitle = computed(() => {
  if (storeCircleMode.value === 'overlap') return '我的门店重叠度'
  if (storeCircleMode.value === 'track') return '设置竞争门店追踪半径'
  if (storeCircleMode.value === 'opportunity') return '机会区分析设置'
  return '设置竞争分析半径'
})
// 竞争品牌多选（空数组 = 统计全部竞品）
const competitionBrands = ref([])
// 按品牌数量筛选：{ 品牌: 数量 }，仅比较方式为 eq/lte/gte 时生效
const competitionBrandLimits = ref({})
// 比较方式：'any'=不限(默认) 'eq'=恰好等于 'lte'=不超过 'gte'=不少于
const competitionBrandCmp = ref({})
// 品牌移除时清理残留的筛选配置；新选中品牌默认「不限」（仅做品牌过滤，不筛数量）
watch(competitionBrands, (val) => {
  const limits = competitionBrandLimits.value
  for (const k of Object.keys(limits)) {
    if (!val.includes(k)) delete limits[k]
  }
  const cmps = competitionBrandCmp.value
  for (const k of Object.keys(cmps)) {
    if (!val.includes(k)) delete cmps[k]
  }
  for (const b of val) {
    if (limits[b] === undefined) limits[b] = 2
    if (cmps[b] === undefined) cmps[b] = 'any'
  }
})
const competitionBrandList = computed(() => {
  // v1.13.345：优先用全量竞品品牌（GET /competitors 的 brandScope.competitorBrands）。
  //   竞品池被「分析品牌」收窄后，下拉若只取池内品牌，就会选不到被映射排除的品牌
  //   （追踪模式会误报「没有找到品牌 X 的门店」）。
  const full = competitorStore.competitorBrands || []
  if (full.length) return [...full].sort()
  const brands = new Set()
  competitorStore.activeCompetitors.forEach(c => { if (c.brand) brands.add(c.brand) })
  return [...brands].sort()
})

// ── v1.13.434：竞争门店追踪的「品牌口径」——由映射反推，不再让用户选 ──────────
//   选「寿司郎」时用户真正要问的是「我的寿司店（滨寿司）在这附近有没有位置」，
//   而不是「我这个集团有没有店」。原实现两处都没带品牌：
//     ① 我的门店＝全品牌 ⇒ 1 公里内的食其家被算成「已覆盖」；
//     ② 其他竞品＝除追踪品牌外**全量** ⇒ 麦当劳/肯德基也进「其他竞品」。
//   实测 uid=26 的 117 个寿司郎圆心：现在绿色（有我的+有竞品）62 家，
//   按滨寿司口径只有 19 家是真的，53% 的圈分类会变。
//   🔴 反查而非新增下拉：映射本身就表达了「滨寿司 → 寿司郎」这层归属关系，
//      再让用户选一次只会多一处可以对不上的口径。
//   🔴 值为 null（显式全量 / mode='all'）**不构成归属声明** —— 它表示「该品牌不筛选」，
//      若把它算成「所有竞品都归它」，反查会给每个品牌都命中，等于没收窄。
const trackScope = computed(() => {
  const brand = trackBrand.value
  const scopeMap = competitorStore.brandScopeMap || {}
  const empty = { scoped: false, ownBrands: [], compBrands: [], explicitAll: [] }
  if (!brand) return { ...empty, reason: 'none' }
  const { ownBrands, compBrands } = resolveBrandOwners(scopeMap, brand)
  // 「显式全量」的品牌不构成归属声明，单独收集用于提示文案
  const explicitAll = Object.entries(scopeMap).filter(([, v]) => v === null).map(([k]) => k)
  if (!ownBrands.length) return { ...empty, explicitAll, reason: explicitAll.length ? 'explicit_all' : 'no_map' }
  return { scoped: true, ownBrands, compBrands, explicitAll }
})

// 供弹窗与图例共用的一句话口径说明（⛔ 只在图例里藏一句，弹窗也得看得见）
const trackScopeText = computed(() => {
  const s = trackScope.value
  if (!trackBrand.value) return ''
  if (s.scoped) {
    const others = s.compBrands.length ? s.compBrands.join('、') : '无（该映射只含该品牌）'
    return `按「${s.ownBrands.join('、')}」的映射统计：我的门店仅计该品牌；其他竞品＝${others}`
  }
  if (s.reason === 'explicit_all') {
    return `自有品牌「${s.explicitAll.join('、')}」设为「不筛选」，无法据此归属 ⇒ 本次按全量竞品统计`
  }
  return `「${trackBrand.value}」不在任何自有品牌的竞品映射中 ⇒ 本次按全量竞品统计`
})

// 图例用的短版：品牌清单会把面板撑到 500px+ 挡住地图 ⇒ 清单进 title，正文只留口径结论。
// （实测：完整句 517px 宽，压到 240px 内换行后不再遮图）
const trackScopeLegendText = computed(() => {
  const s = trackScope.value
  if (!trackBrand.value) return ''
  if (s.scoped) {
    return `口径：我的门店＝${s.ownBrands.join('、')}；其他竞品＝该映射内 ${s.compBrands.length} 个品牌`
  }
  return '口径：全量竞品（该品牌无可用映射）'
})

// v1.13.435：账号里**真正会收窄**的品牌（映射是非空数组）。
//   显式全量（`null`）/ 显式空集（`[]`）不计 —— 选它们与「不选」的结果相同，
//   拿它们去拦人只会多一次无意义的点击。
const competitionScopedBrands = computed(() => {
  const map = competitorStore.brandScopeMap || {}
  return Object.keys(map).filter((k) => Array.isArray(map[k]) && map[k].length > 0)
})

// v1.13.435：开店余地的圆心是网格，没有「这家店自己的品牌」可继承。
//   账号有 ≥2 个已配映射的品牌时，「不限（全量）」并不中性 ——
//   实测 uid=26 的竞品库里肯德基+麦当劳占 70%，全量约等于食其家的视角（滨寿司点位 1km 内 11 vs 1）⇒ 必须显式选。
const potentialBrandRequired = computed(() => competitionScopedBrands.value.length >= 2)
// 竞争数结果：城市分布统计 + 门店坐标（用于图例展开定位）
const competitionCityStats = ref({})       // { filterKey: { city: count } }
const competitionStoreResults = ref([])    // [{ lat, lng, city, filterKey, name, _type }]
const expandedLegendCategory = ref(null)   // 当前展开的图例分类 key
const toggleLegendCategory = (key) => {
  expandedLegendCategory.value = expandedLegendCategory.value === key ? null : key
}

// ===== 周边竞争强度增强：竞品雷达下钻 =====
const competitionRadarVisible = ref(false)
const competitionRadarData = ref(null)
const radarChartRef = ref(null)
const directionChartRef = ref(null)
let radarChart = null
let directionChart = null

const DIRECTION_NAMES = ['北', '东北', '东', '东南', '南', '西南', '西', '西北']

// 点击竞争强度圆圈 → 计算该店半径内的竞品雷达数据（品牌构成/8方向/威胁评级）
function openCompetitionRadar(lat, lng, radiusM, store) {
  let allComps = []
  if (competitorStore.activeCompetitors) {
    allComps = competitorStore.activeCompetitors
    if (competitorStore.visibleIds !== null && competitorStore.visibleIds !== undefined) {
      allComps = allComps.filter(c => competitorStore.visibleIds.includes(c.id))
    }
    // 按选择的竞争品牌过滤（与竞争强度画圈口径一致）
    if (competitionBrands.value.length > 0) {
      allComps = allComps.filter(c => competitionBrands.value.includes(c.brand))
    }
  }
  const compPoints = allComps.filter(s => s.latitude && s.longitude)

  // v1.13.345：与「门店竞争数」画圈同源 —— 按该门店自身自有品牌取竞品集合。
  //   未配置 ⇒ 保持全量；显式空集 ⇒ 空数组（雷达显示 0 家，⛔ 不回落全量）。
  let radarPoints = compPoints
  if (store && store._type === '我的门店' && store.brand) {
    const radarScopeMap = competitorStore.brandScopeMap || {}
    if (scopeBrandsFor(radarScopeMap, store.brand) !== null) {
      radarPoints = compPointsForBrand(groupByBrand(compPoints), radarScopeMap, store.brand) || []
    }
  }

  const brands = {}
  const dirs = [0, 0, 0, 0, 0, 0, 0, 0]
  let total = 0
  let distSum = 0
  for (const p of radarPoints) {
    const d = calculateDistance(lat, lng, p.latitude, p.longitude)
    if (d > 0 && d <= radiusM) {
      total++
      const brand = p.brand || '未知品牌'
      brands[brand] = (brands[brand] || 0) + 1
      // 方位角：0°=正北，顺时针
      const dLat = p.latitude - lat
      const dLng = (p.longitude - lng) * Math.cos(lat * Math.PI / 180)
      let angle = Math.atan2(dLng, dLat) * 180 / Math.PI
      if (angle < 0) angle += 360
      dirs[Math.round(angle / 45) % 8]++
      distSum += d
    }
  }
  const brandCount = Object.keys(brands).length
  const avgDist = total > 0 ? Math.round(distSum / total) : 0

  // 威胁评级：数量 × 品牌数 × 距离加权
  let threatLevel = '低'
  let threatColor = '#67c23a'
  if (total >= 8 || (brandCount >= 3 && total >= 5)) { threatLevel = '高'; threatColor = '#f56c6c' }
  else if (total >= 3 || (brandCount >= 2 && total >= 2)) { threatLevel = '中'; threatColor = '#e6a23c' }

  const brandData = Object.entries(brands).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value).slice(0, 10)
  const mostDenseDir = total > 0 ? DIRECTION_NAMES[dirs.indexOf(Math.max(...dirs))] : '-'

  competitionRadarData.value = {
    name: store.name || '未知门店',
    type: store._type || '',
    lat, lng,
    radiusKm: (radiusM / 1000).toFixed(1),
    brands: brandData,
    directions: dirs,
    total, brandCount, avgDist,
    threatLevel, threatColor,
    mostDenseDir
  }
  competitionRadarVisible.value = true
  // el-dialog 默认懒挂载，body 在 visible=true 后才渲染，echarts init 时容器尺寸为 0
  // 必须 nextTick 等容器完成布局，再渲染 + resize 自适应真实尺寸
  nextTick(() => {
    renderRadarCharts()
    radarChart && radarChart.resize()
    directionChart && directionChart.resize()
  })
}

// 渲染竞品雷达图（品牌雷达 + 8方向玫瑰）
function renderRadarCharts() {
  const data = competitionRadarData.value
  if (!data) return
  if (radarChartRef.value) {
    if (radarChart) radarChart.dispose()
    radarChart = echarts.init(radarChartRef.value)
    const brands = data.brands.length > 0 ? data.brands : [{ name: '无竞品', value: 0 }]
    const maxV = Math.max(...brands.map(b => b.value), 1)
    // 品牌名截断（>2 字符取前 2 字，避免雷达图轴标签重叠/裁切）
    const shortName = (s) => String(s || '').replace(/品牌$/, '').slice(0, 2) || '?'
    radarChart.setOption({
      // A 档（v1.13.356）：canvas 图没有文本等价物 ⇒ 读屏完全读不到。
      // 开 ECharts 自带的 aria 后，渲染时它会自动给容器写 role="img" + 这条 description。
      aria: { enabled: true, label: { description: `竞品品牌雷达图：${brands.map(b => `${b.name} ${b.value} 家`).join('，')}` } },
      backgroundColor: 'transparent',
      tooltip: { trigger: 'item' },
      radar: {
        indicator: brands.map(b => ({ name: `${shortName(b.name)} ${b.value}`, max: maxV })),
        radius: '65%',
        center: ['50%', '52%'],
        splitArea: { areaStyle: { color: ['rgba(37,99,235,0.03)', 'rgba(37,99,235,0.08)'] } },
        axisName: { color: '#303133', fontSize: 11, lineHeight: 14 }
      },
      series: [{
        type: 'radar',
        symbol: 'circle',
        symbolSize: 5,
        data: [{ value: brands.map(b => b.value), name: '竞品数量', areaStyle: { color: 'rgba(37,99,235,0.35)' }, lineStyle: { color: '#2563eb', width: 2 }, itemStyle: { color: '#2563eb' } }]
      }]
    })
  }
  if (directionChartRef.value) {
    if (directionChart) directionChart.dispose()
    directionChart = echarts.init(directionChartRef.value)
    const maxDir = Math.max(...data.directions, 1)
    // 8 方向玫瑰图：angleAxis=类目(8 方向围成圆) / radiusAxis=数值轴(数量)
    // 数据按"8 方向"顺序保证顺时针排列（北→东北→东→...）
    const seriesData = data.directions.map((v, i) => ({ value: v, name: DIRECTION_NAMES[i] }))
    const maxV = Math.max(...data.directions, 1)
    directionChart.setOption({
      // A 档（v1.13.356）：同上，方位玫瑰图补文本等价物
      aria: { enabled: true, label: { description: `竞品方位分布：${data.directions.map((v, i) => `${DIRECTION_NAMES[i]} ${v} 家`).join('，')}` } },
      backgroundColor: 'transparent',
      tooltip: { trigger: 'item', formatter: '{b}: {c} 家' },
      angleAxis: {
        type: 'category',
        data: DIRECTION_NAMES,
        startAngle: 90,  // 0°=北（顶部）
        axisLabel: { color: '#606266', fontSize: 11 },
        axisLine: { show: false },
        axisTick: { show: false }
      },
      radiusAxis: { type: 'value', max: maxV, axisLabel: { color: '#909399', fontSize: 10 }, splitLine: { lineStyle: { color: 'rgba(0,0,0,0.06)' } } },
      polar: { radius: '60%' },
      series: [{
        type: 'bar',
        data: seriesData,
        coordinateSystem: 'polar',
        barWidth: 18,
        itemStyle: { color: (params) => params.value > 0 && params.value === maxV ? '#f56c6c' : '#2563eb' }
      }]
    })
  }
}
// ===== 周边竞争强度增强 END =====
// 竞品雷达弹窗关闭时销毁图表
function disposeRadarCharts() {
  if (radarChart) { radarChart.dispose(); radarChart = null }
  if (directionChart) { directionChart.dispose(); directionChart = null }
}
// 复制相互蚕食（重叠度）分类下的门店列表
const copyOverlapStores = async (item) => {
  const stores = item.stores || []
  if (stores.length === 0) {
    ElMessage.info('该分类下暂无门店')
    return
  }
  const text = stores.join('\n')
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success(`已复制 ${stores.length} 家门店名称`)
  } catch (e) {
    // 剪贴板 API 不可用时降级：创建临时 textarea
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      document.body.removeChild(ta)
      ElMessage.success(`已复制 ${stores.length} 家门店名称`)
    } catch (e2) {
      ElMessage.error('复制失败，请手动选择复制')
    }
  }
}
const getCategoryTotal = (key) => {
  const cities = competitionCityStats.value[key]
  if (!cities) return 0
  return Object.values(cities).reduce((a, b) => a + b, 0)
}
// 定位到某分类某城市的门店
const locateCompetitionCity = (filterKey, city) => {
  const matched = competitionStoreResults.value.filter(r => r.filterKey === filterKey && r.city === city)
  if (matched.length === 0) { ElMessage.warning('该城市暂无此分类的门店'); return }
  const bounds = L.latLngBounds(matched.map(r => [r.lat, r.lng]))
  try { map.fitBounds(bounds, { padding: [80, 80], maxZoom: 13 }) } catch (_) {
    map.setView([matched[0].lat, matched[0].lng], 12)
  }
  ElMessage.success(`${city} 有 ${matched.length} 家「${filterKeyLabel(filterKey)}」`)
}
const filterKeyLabel = (key) => {
  const map = {
    noMyNoComp: '无我的门店+无竞品',
    hasMyNoComp: '有我的门店+无竞品',
    noMyHasComp: '无我的门店+有竞品',
    hasMyHasComp: '有我的门店+有竞品',
    noMyNoOther: '无我的门店+无其他竞品',
    hasMyNoOther: '有我的门店+无其他竞品',
    noMyHasOther: '无我的门店+有其他竞品',
    hasMyHasOther: '有我的门店+有其他竞品'
  }
  return map[key] || key
}

// 重叠率阈值持久化（localStorage，按用户隔离）
const OVERLAP_THRESHOLD_KEY = () => `overlapThresholds_${userStore.user?.id || 'anon'}`
const saveOverlapThresholds = () => {
  try {
    localStorage.setItem(OVERLAP_THRESHOLD_KEY(), JSON.stringify({
      high: overlapHighThreshold.value,
      low: overlapLowThreshold.value
    }))
  } catch (_) {}
}
const restoreOverlapThresholds = () => {
  try {
    const saved = localStorage.getItem(OVERLAP_THRESHOLD_KEY())
    if (!saved) return
    const t = JSON.parse(saved)
    if (t.high && t.low) {
      overlapHighThreshold.value = t.high
      overlapLowThreshold.value = t.low
    }
  } catch (_) {}
}

// ── 图层显示状态持久化（v1.13.237）────────────────────────────────
// 🔴 背景（业主 2026-10-17 报障）：MapView **没有 keep-alive** ⇒ 切到别的页面再回来，
//    组件重建、这些 ref 回到写死的默认值 ⇒ 用户勾的「竞品门店」等图层会自己关掉。
// 🔒 口径：localStorage **按 uid 隔离**（⛔ 禁裸 key —— 同一浏览器多账号会串档，
//    见 utils/currentUser.js 的事故说明）；**登出不清**（设备级偏好，与
//    myStoreStatusFilter / mapLocked 同属 stores/user.js 的「刻意保留」清单）。
const LAYER_PREF_KEY = () => `mapLayerPrefs_${currentUidOr('anon')}`
function readLayerPrefs() {
  try {
    const o = JSON.parse(localStorage.getItem(LAYER_PREF_KEY()) || '{}')
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {}
  } catch (_) { return {} }
}
const _layerPrefs = readLayerPrefs()
// 只认真正的布尔值；字段缺失/类型不对 ⇒ 用默认值（避免旧数据把图层搞成意外状态）
const boolPref = (v, dflt) => (typeof v === 'boolean' ? v : dflt)

const showBusinessLayer = ref(boolPref(_layerPrefs.business, true))
// 我的门店状态筛选（all/open/closed）—— 同样按 uid 隔离；读不到新键时兼容旧的全局键
const myStoreStatusFilter = ref(
  localStorage.getItem(`myStoreStatusFilter_${currentUidOr('anon')}`) ||
  localStorage.getItem('myStoreStatusFilter') ||
  'all'
)
watch(myStoreStatusFilter, () => {
  localStorage.setItem(`myStoreStatusFilter_${currentUidOr('anon')}`, myStoreStatusFilter.value)
  loadMarkers()
})
const showStoreLayers = ref(true)       // 总开关：控制竞品+品牌图层整体显示
const showCompetitorLayer = ref(boolPref(_layerPrefs.competitor, false))  // 竞品图层（默认隐藏）
const showBrandStoreLayer = ref(boolPref(_layerPrefs.brand, false))       // 品牌门店图层（默认隐藏）
const brandPopVisible = ref(false)      // v1.13.196：「显示品牌」浮层受控可见（首次打开开关时主动弹出）
const showShoppingCenterLayer = ref(boolPref(_layerPrefs.center, false))  // 购物中心图层（默认隐藏）
// v1.13.454：「全显示 / 聚合」二态开关（右下角，全屏按钮正上方）
//   聚合（默认）＝各图层沿用自适应策略（我的门店恒聚合；竞品/品牌/购物中心 >500 才聚合）
//   全显示＝所有已开启图层统一换成 L.layerGroup() 逐点渲染，一家一家都看得见（密集区查重时用）
//   ⚠️ 与抽屉里那个「聚合显示」（showCluster＝跨图层统一聚合）**互斥**：
//      统一聚合本质仍是聚合，开全显示时会被自动关掉。
//   ⚠️ 默认必须是 false：全显示在密集城区会明显拖慢拖动，不能当默认档。
const showAllPoints = ref(boolPref(_layerPrefs.pointsAll, false))
// 任一开关变化 ⇒ 整体落盘（结构简单、读取一次到位）
watch([showBusinessLayer, showCompetitorLayer, showBrandStoreLayer, showShoppingCenterLayer, showAllPoints], () => {
  try {
    localStorage.setItem(LAYER_PREF_KEY(), JSON.stringify({
      business: showBusinessLayer.value,
      competitor: showCompetitorLayer.value,
      brand: showBrandStoreLayer.value,
      center: showShoppingCenterLayer.value,
      pointsAll: showAllPoints.value,
    }))
  } catch (_) { /* 配额满 / 隐私模式：静默降级，不影响使用 */ }
})
// ── 我的叠加图（v1.13.538）：用户自上传热力图/截图 + 配准 ──────────────────
// 数据按 user_id 隔离（服务端保证）；图片走鉴权 blob URL（store 缓存）。
// 入口＝右下「图层」面板第 4 格「叠加图」→ 管理弹窗（上传/显隐/透明度/删除/配准）。
// 配准形态：地图上临时层 = 预览图（可改透明度）+ 蓝色虚线框 + 4 个可拖拽角手柄，
//   拖动角手柄（或直接改四至数值）实时改 bounds，保存后写库并转为常规 imageOverlay。
const layerPanelExpanded = ref(false) // 右下「图层」面板：默认折叠，点标题展开（v1.13.539）
const overlayStore = useMapOverlayStore()
const overlayDialogVisible = ref(false)
const overlayCalibrating = ref(null)   // { id, name, north, south, east, west, opacity }
const overlaySaving = ref(false)
const overlayLayers = new Map()        // id → L.imageOverlay（已保存、显示中的）
let overlayCalibGroup = null           // 配准中的临时图层组
let overlayCalibImage = null
let overlayCalibRect = null
let overlayCalibMarkers = null
let overlayCalibNatural = null         // { w, h } 原图像素尺寸
let overlayCalibSeq = 0                // 配准启动序号：防并发/连点导致旧临时图层组被覆盖后留在图上

const visibleOverlayCount = computed(() =>
  overlayStore.overlays.filter((o) => o.visible && o.hasBounds).length
)
// v1.13.543（B 方案）：快捷区只展示「显示中」的行；已隐藏的折叠成一行可展开；未配准只在底部提示
const overlayHiddenExpanded = ref(false)
const overlayToggleAllBusy = ref(false)
const boundOverlays = computed(() => overlayStore.overlays.filter((o) => o.hasBounds))
const boundOverlayCount = computed(() => boundOverlays.value.length)
const visibleOverlayRows = computed(() => boundOverlays.value.filter((o) => o.visible))
const hiddenOverlayRows = computed(() => boundOverlays.value.filter((o) => !o.visible))
const hiddenOverlayCount = computed(() => hiddenOverlayRows.value.length)
const unboundOverlayCount = computed(() => overlayStore.overlays.filter((o) => !o.hasBounds).length)
const overlayAllLabel = computed(() => (visibleOverlayRows.value.length > 0 ? '全部隐藏' : '全部显示'))
const overlayHiddenAria = computed(() => (
  overlayHiddenExpanded.value
    ? '收起已隐藏的叠加图'
    : `展开已隐藏的叠加图 ${hiddenOverlayCount.value} 张`
))
watch(hiddenOverlayCount, (n) => {
  if (n === 0) overlayHiddenExpanded.value = false
})

function hasOverlayBounds(o) {
  return !!o && !!o.hasBounds &&
    [o.north, o.south, o.east, o.west].every((v) => v !== null && v !== undefined && Number.isFinite(Number(v)))
}

function openOverlayManager() {
  overlayDialogVisible.value = true
}

// v1.13.542：图层面板「快捷显隐」——业主反馈配准后图层一直显示、找不到隐藏入口（管理弹窗里的「显示」开关
// 藏得深，直觉上会去点图层面板的「叠加图」格）。这里在图层面板逐条列出叠加图，点一行即隐藏/显示。
function overlayQuickState(o) {
  if (!o || !o.hasBounds) return '未配准'
  return o.visible ? '显示中' : '已隐藏'
}
function overlayQuickAria(o) {
  const name = (o && o.name) || '叠加图'
  if (!o || !o.hasBounds) return `${name}：未配准，暂不能显示`
  return `${o.visible ? '隐藏' : '显示'}叠加图 ${name}`
}
function overlayQuickTitle(o) {
  if (!o || !o.hasBounds) return '尚未在地图上配准，暂不能显示'
  return o.visible ? '点击隐藏' : '点击显示'
}
const overlayToggleBusy = new Set()
async function toggleOverlayVisible(o) {
  if (!o || !o.hasBounds || overlayToggleBusy.has(o.id)) return
  overlayToggleBusy.add(o.id)
  try {
    const res = await overlayStore.update(o.id, { visible: !o.visible })
    if (!res || !res.success) ElMessage.error((res && res.message) || '切换显示失败')
  } finally {
    overlayToggleBusy.delete(o.id)
  }
}

/** v1.13.543：一键全部隐藏（有显示中的时）/ 全部显示（全隐藏时）。只动已配准的叠加图 */
async function toggleAllOverlays() {
  if (overlayToggleAllBusy.value) return
  const hideAll = visibleOverlayRows.value.length > 0
  const targets = (hideAll ? visibleOverlayRows.value : hiddenOverlayRows.value).slice()
  if (!targets.length) return
  overlayToggleAllBusy.value = true
  try {
    const results = await Promise.all(targets.map((o) => overlayStore.update(o.id, { visible: !hideAll })))
    const failed = results.filter((r) => !r || !r.success).length
    if (failed > 0) ElMessage.error(`有 ${failed} 张叠加图${hideAll ? '隐藏' : '显示'}失败，请重试`)
    else if (hideAll) overlayHiddenExpanded.value = false
  } finally {
    overlayToggleAllBusy.value = false
  }
}

function removeOverlayCalibLayer() {
  if (overlayCalibImage && map) {
    try { if (map.hasLayer(overlayCalibImage)) map.removeLayer(overlayCalibImage) } catch (_) { /* 忽略 */ }
  }
  if (overlayCalibGroup && map) {
    try { if (map.hasLayer(overlayCalibGroup)) map.removeLayer(overlayCalibGroup) } catch (_) { /* 忽略 */ }
  }
  overlayCalibGroup = null
  overlayCalibImage = null
  overlayCalibRect = null
  overlayCalibMarkers = null
}

/** 同步「已保存且可见」的叠加图到地图（幂等：已有则改 bounds/opacity，不再则移除） */
async function syncOverlayLayers() {
  if (!map) return
  const rows = overlayStore.overlays
  const activeIds = new Set()
  for (const o of rows) {
    if (!hasOverlayBounds(o) || !o.visible) continue
    if (overlayCalibrating.value && overlayCalibrating.value.id === o.id) continue   // 配准中由临时层接管
    activeIds.add(o.id)
    const bounds = [[o.south, o.west], [o.north, o.east]]
    const layer = overlayLayers.get(o.id)
    if (layer) {
      try { layer.setBounds(bounds); layer.setOpacity(o.opacity) } catch (_) { /* 忽略 */ }
      continue
    }
    const url = await overlayStore.ensureUrl(o.id)
    if (!url || !map) continue
    // await 期间状态可能已变（被删 / 关闭显示 / 进入配准）⇒ 重新核对
    const still = overlayStore.overlays.find((x) => x.id === o.id)
    if (!still || !still.visible || !hasOverlayBounds(still)) continue
    if (overlayCalibrating.value && overlayCalibrating.value.id === o.id) continue
    if (overlayLayers.has(o.id)) continue
    const lyr = L.imageOverlay(url, bounds, {
      opacity: still.opacity,
      interactive: false,      // 不挡地图点击/拖拽/框选
      className: 'map-user-overlay'
    }).addTo(map)
    overlayLayers.set(o.id, lyr)
  }
  for (const [id, lyr] of [...overlayLayers.entries()]) {
    if (!activeIds.has(id)) {
      try { map.removeLayer(lyr) } catch (_) { /* 忽略 */ }
      overlayLayers.delete(id)
    }
  }
}

// 列表/显隐/透明度/四至/配准态任一变化 ⇒ 重算（同步函数幂等，条数一般就几张）
watch(
  () =>
    overlayStore.overlays
      .map((o) => `${o.id}:${o.visible ? 1 : 0}:${o.opacity}:${o.north}:${o.south}:${o.east}:${o.west}`)
      .join('|') + `#${overlayCalibrating.value ? overlayCalibrating.value.id : ''}`,
  () => { syncOverlayLayers() }
)

function loadImageNaturalSize(url) {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve({ w: img.naturalWidth || 0, h: img.naturalHeight || 0 })
    img.onerror = () => resolve({ w: 0, h: 0 })
    img.src = url
  })
}

/** 以当前视野中心放一张「占视野 60%」的初始图（保持原图宽高比，像素空间计算） */
function boundsFittedToView(natural) {
  if (!map) return null
  const size = map.getSize()
  const nw = natural && natural.w > 0 ? natural.w : 1
  const nh = natural && natural.h > 0 ? natural.h : 1
  const scale = Math.min((size.x * 0.6) / nw, (size.y * 0.6) / nh)
  const w = Math.max(40, nw * scale)
  const h = Math.max(40, nh * scale)
  const cx = size.x / 2
  const cy = size.y / 2
  const tl = map.containerPointToLatLng([cx - w / 2, cy - h / 2])
  const br = map.containerPointToLatLng([cx + w / 2, cy + h / 2])
  return { north: tl.lat, west: tl.lng, south: br.lat, east: br.lng }
}

function overlayCornerIcon(name) {
  const cursorMap = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize' }
  return L.divIcon({
    className: 'overlay-calib-handle-wrap',
    html: `<div class="overlay-calib-handle" style="cursor:${cursorMap[name] || 'move'};"></div>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9]
  })
}

function syncCalibMarkers() {
  const c = overlayCalibrating.value
  if (!overlayCalibMarkers || !c) return
  const pos = { nw: [c.north, c.west], ne: [c.north, c.east], se: [c.south, c.east], sw: [c.south, c.west] }
  for (const k of Object.keys(overlayCalibMarkers)) {
    try { overlayCalibMarkers[k].setLatLng(pos[k]) } catch (_) { /* 忽略 */ }
  }
}

/** 把 overlayCalibrating 的当前值落到临时图层（预览图 / 虚线框 / 角手柄） */
function applyOverlayCalibLayers() {
  const c = overlayCalibrating.value
  if (!c || !map) return
  const { north, south, east, west, opacity } = c
  if (![north, south, east, west, opacity].every((v) => v !== null && v !== '' && Number.isFinite(Number(v)))) return
  if (!(north > south && east > west)) return   // 输入中间态非法：保持上一次有效画面
  const bounds = [[south, west], [north, east]]
  if (overlayCalibImage) {
    overlayCalibImage.setBounds(bounds)
    overlayCalibImage.setOpacity(opacity)
  }
  if (overlayCalibRect) overlayCalibRect.setBounds(bounds)
  syncCalibMarkers()
}

watch(overlayCalibrating, () => { applyOverlayCalibLayers() }, { deep: true })

/** 按四角坐标上传并配准完成后（v1.13.540）：把地图视野移到该叠加图范围 */
function locateOverlay(overlay) {
  if (!map || !overlay || !overlay.hasBounds) return
  try {
    const b = L.latLngBounds([overlay.south, overlay.west], [overlay.north, overlay.east])
    if (b.isValid()) map.fitBounds(b, { padding: [40, 40] })
  } catch (_) { /* 视野调整失败不影响图层显示 */ }
}

async function startOverlayCalibrate(overlay) {
  if (!map || !overlay) return
  const seq = ++overlayCalibSeq
  overlayDialogVisible.value = false
  removeOverlayCalibLayer()
  overlayCalibrating.value = null
  const url = await overlayStore.ensureUrl(overlay.id)
  if (seq !== overlayCalibSeq) return   // 期间又发起了新的配准/退出 ⇒ 本次作废，避免旧临时层残留
  if (!url) { ElMessage.error('叠加图图片加载失败'); return }
  overlayCalibNatural = await loadImageNaturalSize(url)
  if (seq !== overlayCalibSeq) return
  const b = hasOverlayBounds(overlay)
    ? { north: overlay.north, south: overlay.south, east: overlay.east, west: overlay.west }
    : boundsFittedToView(overlayCalibNatural)
  if (!b) return
  // 双保险：等图期间若已存在临时层（重复触发/退出后重入）先清干净，否则旧组会成为无人引用的孤儿层留在图上
  removeOverlayCalibLayer()
  overlayCalibrating.value = {
    id: overlay.id,
    name: overlay.name,
    north: b.north, south: b.south, east: b.east, west: b.west,
    opacity: Number.isFinite(Number(overlay.opacity)) ? Number(overlay.opacity) : 0.85
  }
  // 构建临时图层（watch 会把它从常规显示层摘掉）
  overlayCalibGroup = L.layerGroup().addTo(map)
  overlayCalibImage = L.imageOverlay(url, [[b.south, b.west], [b.north, b.east]], {
    opacity: overlayCalibrating.value.opacity,
    interactive: false,
    className: 'map-user-overlay'
  }).addTo(overlayCalibGroup)
  overlayCalibRect = L.rectangle([[b.south, b.west], [b.north, b.east]], {
    color: '#2563eb', weight: 1.5, dashArray: '6 4', fill: false, interactive: false
  }).addTo(overlayCalibGroup)
  overlayCalibMarkers = {}
  const corners = { nw: [b.north, b.west], ne: [b.north, b.east], se: [b.south, b.east], sw: [b.south, b.west] }
  for (const k of Object.keys(corners)) {
    const mk = L.marker(corners[k], { icon: overlayCornerIcon(k), draggable: true, autoPan: true, zIndexOffset: 1000 })
    mk.on('drag', (ev) => {
      const cur = overlayCalibrating.value
      if (!cur) return
      const ll = ev.target.getLatLng()
      const minSpan = 1e-6
      if (k.includes('n')) cur.north = Math.max(ll.lat, cur.south + minSpan)
      else cur.south = Math.min(ll.lat, cur.north - minSpan)
      if (k.includes('w')) cur.west = Math.min(ll.lng, cur.east - minSpan)
      else cur.east = Math.max(ll.lng, cur.west + minSpan)
    })
    mk.addTo(overlayCalibGroup)
    overlayCalibMarkers[k] = mk
  }
  ElMessage.info('拖动四角手柄对齐地图地标，完成后点「保存配准」')
}

function fitOverlayCalibToView() {
  const c = overlayCalibrating.value
  if (!c || !map) return
  const b = boundsFittedToView(overlayCalibNatural)
  if (!b) return
  c.north = b.north
  c.south = b.south
  c.east = b.east
  c.west = b.west
}

async function exitOverlayCalibrate() {
  overlayCalibSeq++
  removeOverlayCalibLayer()
  overlayCalibrating.value = null
  overlayCalibNatural = null
  await syncOverlayLayers()
}

function cancelOverlayCalibrate() {
  exitOverlayCalibrate()
}

async function saveOverlayCalibrate() {
  const c = overlayCalibrating.value
  if (!c || overlaySaving.value) return
  const nums = [c.north, c.south, c.east, c.west, c.opacity]
  if (!nums.every((v) => v !== null && v !== '' && Number.isFinite(Number(v)))) {
    ElMessage.warning('请填写完整的四至坐标与透明度')
    return
  }
  if (!(Number(c.north) > Number(c.south))) { ElMessage.warning('北纬必须大于南纬'); return }
  if (!(Number(c.east) > Number(c.west))) { ElMessage.warning('东经必须大于西经'); return }
  if (Number(c.opacity) < 0.1 || Number(c.opacity) > 1) { ElMessage.warning('透明度需在 0.1 ~ 1 之间'); return }
  overlaySaving.value = true
  try {
    const res = await overlayStore.update(c.id, {
      north: Number(c.north), south: Number(c.south), east: Number(c.east), west: Number(c.west),
      opacity: Number(c.opacity), visible: true
    })
    if (!res.success) { ElMessage.error(res.message || '保存配准失败'); return }
    await exitOverlayCalibrate()
    ElMessage.success('配准已保存')
  } finally {
    overlaySaving.value = false
  }
}

const storeToggleExpanded = ref(false) // 显示门店面板展开/收起
const storeToolsExpanded = ref(false) // 门店工具面板展开/收起
const layerOpacity = ref(1)
const baseMapType = ref('vec')
const currentCoords = ref(null)
const measurementResult = ref('')
const districtVisible = ref(false)
const districtKeyword = ref('')
const districtLoading = ref(false)
const districtResult = ref(null)
/**
 * 能级标签文案（v1.13.309）
 * 原来只判 city / district，其余一律写「省」—— 上海、北京、天津、重庆的 level
 * 也是 'province'，于是面板上出现「上海市 [省]」，客户第一眼就觉得系统不懂地理。
 */
function levelTagOf(d) {
  if (!d) return ''
  if (d.level === 'city') return '市'
  if (d.level === 'district') return '区'
  if (/^(北京|上海|天津|重庆)/.test(String(d.name || ''))) return '直辖市'
  return '省'
}
const districtError = ref('')
const districtStoreCounts = ref(null)
let districtLayer = null  // Leaflet polygon layer

// 按商圈查询
const commerceVisible = ref(false)
const commerceKeyword = ref('')
const commerceLoading = ref(false)
const commerceResult = ref(null)
const commerceNoResult = ref(false)
const commerceError = ref('')
const commerceLayerItems = ref([])

// 开店余地
// 数值解析已并入 calculatePotential 内的 numOrNull（v1.13.243）：无效值一律不参与筛选，
// 不再有"兜底默认值"—— 兜底成 1 会让空值悄悄变成"≥1 家店"。
const potentialVisible = ref(false)
const populationCities = ref([])
const potentialCity = ref('')
const potentialRadius = ref(1.0)
const potentialMyStoreOp = ref('any')  // 默认「不限」：⛔ 别用 '>' 1，会悄悄筛掉结果
const potentialMyStoreVal = ref(1)
const potentialCompOp = ref('any')  // 默认「不限」
const potentialCompVal = ref(1)
// 品牌筛选（我的门店/竞品，可多选）
const potentialMyBrands = ref([])
const potentialCompBrands = ref([])
const potentialMyBrandOptions = computed(() => [...new Set(markerStore.markers.map(m => m.brand).filter(Boolean))])

// ── v1.13.346：「分析品牌」（自有）—— 决定竞品按哪套映射口径统计 ──────────
//   为什么必须显式选：开店余地的圆心是网格、不是门店，没有「这家店自己的品牌」可继承；
//   若隐式拿竞品页选中的品牌，换个页面回来结果就变了却不知道为什么（同机会区的既有约定）。
//   ⛔ 不传 ⇒ 后端 resolveCompBrands 返回 null ⇒ 全量，老行为逐字节不变。
const potentialBrand = ref('')
const potentialAnalyzeBrandOptions = computed(() => {
  const fromStore = competitorStore.myBrands || []
  const fromMarkers = markerStore.markers.map(m => m.brand).filter(Boolean)
  // 后端口径优先；为空（如尚未导入竞品）时回退到「我的门店」里出现过的品牌
  return [...new Set(fromStore.length ? fromStore : fromMarkers)].sort()
})

// 竞争品牌选项：
//   · 基础池取**全量** `competitorBrands`——⛔ 不能用 activeCompetitors：竞品页选了品牌后
//     共享池会被收窄，这里选项就会缺品牌（与 345 修竞争追踪下拉是同一个坑）。
//   · 选了「分析品牌」且该品牌已配映射 ⇒ 只列映射内的品牌。
//     🔴 否则用户会勾到映射外的品牌，与后端 compBrandSql 取交集 ⇒ 网格内竞品恒 0，
//        看起来像「这片区域没有竞品」——比报错更危险。
const potentialCompBrandOptions = computed(() => {
  const full = competitorStore.competitorBrands || []
  const base = full.length
    ? [...full].sort()
    : [...new Set(competitorStore.activeCompetitors.map(c => c.brand).filter(Boolean))].sort()
  const allowed = scopeBrandsFor(competitorStore.brandScopeMap || {}, potentialBrand.value)
  if (allowed === null) return base
  const keys = new Set(allowed.map(normBrand))
  return base.filter(b => keys.has(normBrand(b)))
})

// 🔴 映射被配成「显式空集」时，竞争品牌下拉会是空的、后端统计恒为 0。
//   用户看到「0 家竞品」极可能当成好消息（和信号灯空集不许变绿是同一类坑）⇒ 必须显式提示。
const potentialScopeEmpty = computed(() => {
  if (!potentialBrand.value) return false
  const allowed = scopeBrandsFor(competitorStore.brandScopeMap || {}, potentialBrand.value)
  return Array.isArray(allowed) && allowed.length === 0
})

// 切换「分析品牌」必须清空已勾选的竞争品牌：
//   上一个品牌勾的竞品名会残留，而新品牌的映射里未必有它 ⇒ 交集恒 0 的静默错误。
watch(potentialBrand, () => {
  potentialCompBrands.value = []
})
// 其他品牌（v1.13.255：改查平台品牌库 brand_stores，不再走高德 —— 下拉按城市动态加载）
const potentialBrandOptions = ref([])
const potentialOther1Name = ref('')
const potentialOther1Op = ref('>')
const potentialOther1Val = ref(1)
const potentialOther2Name = ref('')
const potentialOther2Op = ref('>')
const potentialOther2Val = ref(1)
const potentialNumericFields = ref([])
const potentialCond1Field = ref('')
const potentialCond1Op = ref('>')
const potentialCond1Val = ref(null)
const potentialCond2Field = ref('')
const potentialCond2Op = ref('>')
const potentialCond2Val = ref(null)
const potentialLoading = ref(false)
const potentialResults = ref([])
// 开店余地：其他品牌检索降级说明（取不到数据 ⇒ 条件未生效，必须在弹窗里明示）
const potentialDegraded = ref([])
let potentialLayer = null

// 常用汉字拼音首字母映射表
const pinyinMap = {
  '上': 'S', '北': 'B', '广': 'G', '深': 'S', '成': 'C',
  '杭': 'H', '重': 'C', '武': 'W', '苏': 'S', '西': 'X',
  '南': 'N', '长': 'C', '郑': 'Z', '天': 'T', '合': 'H',
  '青': 'Q', '东': 'D', '宁': 'N', '佛': 'F', '昆': 'K',
  '福': 'F', '厦': 'X', '海': 'H', '贵': 'G', '太': 'T',
  '济': 'J', '哈': 'H', '沈': 'S', '大': 'D', '兰': 'L',
  '拉': 'L', '银': 'Y', '乌': 'W', '桂': 'G',
  '珠': 'Z', '中': 'Z', '浦': 'P', '月': 'Y', '彭': 'P',
  '桃': 'T', '周': 'Z',
  // 补充缺失的城市首字
  '咸': 'X', '宜': 'Y', '绵': 'M',
  '潍': 'W', '淄': 'Z', '芜': 'W', '蚌': 'B', '邯': 'H',
  '洛': 'L', '襄': 'X', '岳': 'Y',
  '泉': 'Q', '绍': 'S', '温': 'W', '嘉': 'J', '盐': 'Y',
  '镇': 'Z', '扬': 'Y', '徐': 'X', '连': 'L', '赣': 'G',
  '莞': 'D', '惠': 'H', '肇': 'Z', '汕': 'S', '湛': 'Z',
  '茂': 'M', '椰': 'Y', '遵': 'Z'
}
// 获取汉字拼音首字母
function getFirstLetter(char) {
  return pinyinMap[char] || char
}
// 按拼音首字母分组的城市列表
const groupedPotentialCities = computed(() => {
  const groups = {}
  for (const city of populationCities.value) {
    const firstLetter = getFirstLetter(city[0])
    if (!groups[firstLetter]) groups[firstLetter] = []
    groups[firstLetter].push(city)
  }
  return Object.keys(groups).sort().map(letter => ({
    letter,
    cities: groups[letter]
  }))
})

const commerceArea = ref(null)
const commerceStoreCounts = ref(null)
let commerceLayer = null

const markerDialogVisible = ref(false)
const editingMarker = ref(null)
const markerFormRef = ref(null)
const currentMarkerStyle = ref('store') // 当前图标样式

// 绘制圆形相关
const circleDialogVisible = ref(false)
// 'stores'=商圈内点位, 'population'=常住人口分布, 'population_hd'=高精人口分布（250m 网格，仅管理员）
const circleDialogMode = ref('stores')
// v1.13.227：人口类模式的**统一判据** —— 模板与逻辑一律用它，⛔ 别再散写 `=== 'population'`。
//   （漏一处就会出现「hd 模式下少个表单项」这类静默缺陷，与 214 门禁分叉同构）
const isPopulationMode = computed(() => circleDialogMode.value === 'population' || circleDialogMode.value === 'population_hd')
// v1.13.227：高精人口数据文件列表 —— hd 文件的 city 为 NULL（生产实测 id=65 上海），
//   无法沿用「按城市自动匹配」，故改为下拉选文件（当前仅 1 个，自动选中）。
const hdShapefileOptions = ref([])      // [{ id, name, featureCount }]
const selectedHdShapefileId = ref(null)
const circleForm = reactive({
  center: null,
  centerText: '',
  radius: 2,
  radius2: null,
  radius3: null,
  unit: 'km'
})

// 色块方案预设
// ⚠️ 每套都带两组色阶：
//   `colors`  = **5 档**，给「地图选点」的圆形热力分档用（原有，⛔ 不要改长度）
//   `colors6` = **6 档**，给「选择城市」的整城网格分级用（v1.13.269 新增）
//   两者共用同一套 name，下拉里只出现一次，用户不必理解两套档数差异。
const POPULATION_COLOR_SCHEMES = {
  'blue-green-yellow-orange-red': {
    name: '蓝-绿-黄-橙-红（默认）',
    colors: ['#2b83f6', '#abdda4', '#ffffbf', '#fdae61', '#d7191c'],
    colors6: ['#4575b4', '#91bfdb', '#e0f3f8', '#fee090', '#fc8d59', '#d73027'],
    gradient: 'to bottom, #d7191c, #fdae61, #ffffbf, #abdda4, #2b83f6'
  },
  'blue-tone': {
    name: '蓝色调',
    colors: ['#deebf7', '#9ecae1', '#6baed6', '#3182bd', '#08519c'],
    colors6: ['#eff3ff', '#bdd7e7', '#6baed6', '#3182bd', '#2171b5', '#08519c'],
    gradient: 'to bottom, #08519c, #3182bd, #6baed6, #9ecae1, #deebf7'
  },
  'purple-tone': {
    name: '紫色调',
    colors: ['#efedf5', '#dadaeb', '#bcbddc', '#807dba', '#54278f'],
    colors6: ['#f2f0f7', '#dadaeb', '#bcbddc', '#9e9ac8', '#807dba', '#54278f'],
    gradient: 'to bottom, #54278f, #807dba, #bcbddc, #dadaeb, #efedf5'
  },
  'mono-orange': {
    name: '橙色调',
    colors: ['#fef0d9', '#fdd49e', '#fdbb84', '#fc8d59', '#d7301f'],
    colors6: ['#fff5eb', '#fee6ce', '#fdd0a2', '#fdae6b', '#e6550d', '#a63603'],
    gradient: 'to bottom, #d7301f, #fc8d59, #fdbb84, #fdd49e, #fef0d9'
  },
  'green-tone': {
    name: '绿色调',
    colors: ['#e5f5e0', '#a1d99b', '#74c476', '#31a354', '#006d2c'],
    colors6: ['#edf8e9', '#c7e9c0', '#a1d99b', '#74c476', '#31a354', '#006d2c'],
    gradient: 'to bottom, #006d2c, #31a354, #74c476, #a1d99b, #e5f5e0'
  }
}
const populationColorScheme = ref('blue-green-yellow-orange-red')
// v1.13.301：数值分级方式
//   equal    = 等值均分（每档数值跨度相等）—— 图例能直接写「0 ~ 4,800」这种区间，客户最认
//   quantile = 等频分档（每档格数相等）—— 原来的做法，数据长尾时层次更分明，但区间不等宽
const popColorMode = ref('equal')
// v1.13.302：范围口径
//   circle = 半径圆（原有，按公里）
//   drive  = 驾车可达（径向探测真实路网耗时后连成多边形；仅管理员试运行）
const popScopeMode = ref('circle')
const driveMinutes = reactive({ m1: 10, m2: null, m3: null })
// v1.13.307：可达范围的每日配额与范围凭证（业主 2026-11-01 定「免费给图、付费给数」）
//   isoUsage    今日已用/上限/余量（后台按天落库，重启不清零）
//   popScopeId  本次探测签发的凭证 —— 免费档查人口总数必须回传，否则后端 403 need_scope
//   popBandAreas 档位 → 面积 km²（免费面板要显示面积，它不属于「数」）
const isoUsage = ref(null)
let popScopeId = ''
let popBandAreas = {}
// v1.13.303：可达范围的手工微调
//   popEditMode      编辑模式开关（面板上的「编辑范围」）
//   popBandPolygons  当前这一轮的范围多边形（分钟 → GeoJSON），编辑后原地改写
//   popBandsEdited   这批范围是否被人改过；true 时重新分析**不再探测**，直接用手调结果
//   bandLayerRefs    分钟 → Leaflet polygon 图层，拖动顶点时实时改形状用
const popEditMode = ref(false)
let popBandPolygons = {}
// v1.13.310：手调**不再是整批概念** —— 客户可以只调 10 分钟那一档，然后去改 20 分钟。
//   popEditedBands 记录「哪几档被手调过」，popBandsEdited 只是它非空的派生值（保留旧名兼容）。
//   🔴 没有这个列表就只能整批判断，结果是「新增一档 ⇒ 全量重探 ⇒ 手调被静默覆盖」（310 修的就是这个）。
let popEditedBands = []
let popBandsEdited = false        // 派生值：popEditedBands 非空
// 这批形状的来源 —— 'edited' 是刚拖过顶点，'loaded' 是从「常用范围」载入的。
// 面板要分开说：客户载入后看到「范围已手调」会以为是自己这轮拖出来的。
let popBandsSource = ''
let popBandsCenter = null      // 手调范围对应的圆心，换点即作废
let popBandsMode = 'drive'     // 手调范围对应的出行方式（步行/驾车形状完全不同，⛔ 不能混用）
// v1.13.308：上一轮各档的完整结果（radiusResults 快照）。
// 手调顶点时只有被拖的那一档需要重算，其余档直接从这里复用 ——
// 否则 hd 模式每档都要 parse 100MB，拖一次等 20~30 秒。
// 🔴 只在「同一圆心 + 同一出行方式 + 同字段」时才可复用，见 analyzePopulationDistribution 的校验。
let popLastResults = null
// v1.13.308：常用范围（把含手调的范围存下来，下次直接载入）
// 🔴 仅 VIP 及以上：保存/载入不经探测 ⇒ 免费档能载入就等于绕过 scopeId 与每日次数
const customRangeDialogVisible = ref(false)
const customRangeList = ref([])
const customRangeLoading = ref(false)
const bandLayerRefs = {}
// 顶点手柄与编辑动作句柄：面板按钮在 setTimeout 里绑定，拿不到 analyze 的闭包，故挂到组件级
let isoVertexMarkers = []
let isoEditActions = null      // { build, clear } —— 每轮分析重新赋值
let isoEditApplying = false    // 重算进行中，防止连续拖点把请求叠起来
// 非人口模式（圆形内门店分析等）仍只认半径圆 ⇒ 进来就切回去，
// ⛔ 否则「驾车可达」会把半径输入 v-if 掉，弹窗只剩圆心坐标 + 单位
watch(circleDialogMode, (m) => {
  if (m !== 'population' && m !== 'population_hd') popScopeMode.value = 'circle'
})
// v1.13.304：切到步行时给一组合理默认（10/20/30 分钟）——步行 10 分钟≈600m，用驾车的 5/10/15 太小；
// 用户已经填过第二三档就不动，⛔ 不要把人家输的数字冲掉
watch(popScopeMode, (m) => {
  if (m === 'walk' && !driveMinutes.m2 && !driveMinutes.m3) {
    driveMinutes.m2 = 20
    driveMinutes.m3 = 30
  }
  // 切到可达口径时刷新一次余量（让「今日剩余 X/Y」在点分析之前就是准的）
  if (m === 'drive' || m === 'walk') loadIsoUsage()
})

/**
 * 拉今日可达范围余量（v1.13.307）
 * ⚠️ 失败只吞掉：它是提示信息，⛔ 不能因为它挂了就让人没法分析。
 */
async function loadIsoUsage() {
  try {
    const r = await fetch('/api/shapefiles/isochrone/usage', {
      headers: { Authorization: `Bearer ${userStore.token}` }
    })
    const d = await r.json()
    if (d?.success) {
      isoUsage.value = { tier: d.tier, limit: d.limit, used: d.used, remaining: d.remaining }
    }
  } catch (e) {
    console.warn('读取可达范围余量失败（忽略）:', e?.message)
  }
}

// 打开人口弹窗时也刷一次（用户可能一进来就直接是「驾车」口径，不触发 popScopeMode 的 watch）
watch(circleDialogVisible, (v) => {
  if (v && isPopulationMode.value) loadIsoUsage()
})

// ===== v1.13.308：常用范围（保存 / 载入）=====

/**
 * 免费档面板的「申请开通 VIP」入口（v1.13.309）
 *
 * 背景：307 上线后免费档只有一句不可点的「升级后可见」—— 拦住了，但没有出口，
 *   等于「只拦不卖」。这里把出口接上，复用已有的 /api/vip-applications 链路，
 *   ⛔ 不另做一套申请表单（字段校验、审核流都在 MyAccountView 那边，抄一份必然漂移）。
 *
 * 🔴 trial 用户不显示这个按钮：VIP 申请页对 role !== 'user' 是不渲染表单的，
 *   给试用用户一个点进去没东西的按钮，比不给更糟。
 */
async function openVipApply() {
  let rec = null
  try {
    const r = await fetch('/api/vip-applications/mine', {
      headers: { Authorization: `Bearer ${userStore.token}` }
    })
    const d = await r.json()
    rec = d?.application || null
  } catch (e) {
    // 状态查不到就照常引导过去，⛔ 不要因为一个附带信息把主路径堵死
  }

  if (rec?.status === 'pending') {
    ElMessage.info('你的 VIP 申请正在审核中，通过后即可查看完整数据')
    return
  }
  if (rec?.status === 'approved') {
    ElMessage.success('你的 VIP 申请已通过 —— 刷新页面即可看到完整数据')
    return
  }

  router.push('/account')
  // 表单是 el-dialog 触发的，等个人中心渲染完再滚过去（直接给锚点会因为异步渲染落空）
  setTimeout(() => {
    document.getElementById('vip-apply')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, 600)
}

/** 拉列表（不含多边形本体） */
async function loadCustomRangeList() {
  customRangeLoading.value = true
  try {
    const r = await fetch('/api/shapefiles/custom-ranges', {
      headers: { Authorization: `Bearer ${userStore.token}` }
    })
    const d = await r.json()
    if (r.status === 403) {
      ElMessage.warning('常用范围仅 VIP 可用')
      customRangeList.value = []
      return
    }
    customRangeList.value = d?.data || []
  } catch (e) {
    console.warn('读取常用范围失败:', e?.message)
    customRangeList.value = []
  } finally {
    customRangeLoading.value = false
  }
}

/** 打开载入对话框 */
async function openCustomRanges() {
  customRangeDialogVisible.value = true
  await loadCustomRangeList()
}

/**
 * 保存当前范围（含手调结果）。
 * @param {{ bands: object, mode: string, lat: number, lng: number, fieldName: string }} payload
 *        —— 由统计面板构建处传入（那里能拿到本轮真正的 bandPolygons，⛔ 不要在这里读组件状态，
 *           否则「改了还没重算」的中间态会被存成另一个形状）
 */
async function saveCustomRange(payload) {
  if (!payload || !Object.keys(payload.bands || {}).length) {
    ElMessage.warning('当前没有可保存的范围')
    return
  }
  let name
  try {
    const res = await ElMessageBox.prompt('给这个范围起个名字（下次从「载入」里选）', '保存常用范围', {
      confirmButtonText: '保存',
      cancelButtonText: '取消',
      inputValue: `${payload.mode === 'walk' ? '步行' : '驾车'} · ${Object.keys(payload.bands).join('/')} 分钟`,
      inputValidator: (v) => (String(v || '').trim() ? true : '名称不能为空'),
      inputErrorMessage: '名称不能为空'
    })
    name = res.value
  } catch (e) {
    return   // 用户取消
  }
  try {
    const r = await fetch('/api/shapefiles/custom-ranges', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userStore.token}` },
      body: JSON.stringify({
        name: String(name).trim(),
        mode: payload.mode,
        centerLat: payload.lat,
        centerLng: payload.lng,
        fieldName: payload.fieldName,
        bands: payload.bands
      })
    })
    const d = await r.json()
    if (!r.ok || !d.success) throw new Error(d.error || '保存失败')
    ElMessage.success('已保存，下次可从「载入」里直接调出')
  } catch (e) {
    ElMessage.error(e?.message || '保存失败')
  }
}

/** 删除一个常用范围 */
async function deleteCustomRange(id) {
  try {
    await ElMessageBox.confirm('删除后不可恢复，确定删除这个范围？', '删除常用范围', {
      confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning'
    })
  } catch (e) {
    return
  }
  try {
    const r = await fetch(`/api/shapefiles/custom-ranges/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userStore.token}` }
    })
    const d = await r.json()
    if (!r.ok || !d.success) throw new Error(d.error || '删除失败')
    ElMessage.success('已删除')
    await loadCustomRangeList()
  } catch (e) {
    ElMessage.error(e?.message || '删除失败')
  }
}

/**
 * 载入：把圆心/口径/时间档/多边形整套换掉，然后走正常分析链路。
 * 🔴 关键一步是 popBandsEdited = true —— 让 analyze 跳过路网探测直接用这套形状，
 *   否则会重新探测、把客户存下来的形状冲掉（还白花高德调用）。
 * 🔴 必须清掉 popLastResults：换点换形状后，上一轮的人口数字不能再复用。
 */
async function applyCustomRange(id) {
  try {
    const r = await fetch(`/api/shapefiles/custom-ranges/${id}`, {
      headers: { Authorization: `Bearer ${userStore.token}` }
    })
    const d = await r.json()
    if (!r.ok || !d.success) throw new Error(d.error || '载入失败')
    const item = d.data
    const mins = Object.keys(item.bands || {}).map(Number).filter(n => n > 0).sort((a, b) => a - b)
    if (!mins.length) throw new Error('这个范围没有可用的档位')

    circleForm.center = { lat: Number(item.centerLat), lng: Number(item.centerLng) }
    if (item.fieldName) selectedPopulationField.value = item.fieldName
    popScopeMode.value = item.mode === 'walk' ? 'walk' : 'drive'
    driveMinutes.m1 = mins[0] ?? null
    driveMinutes.m2 = mins[1] ?? null
    driveMinutes.m3 = mins[2] ?? null

    popBandPolygons = {}
    for (const k of mins) {
      const poly = item.bands[String(k)]
      if (poly) popBandPolygons[k] = poly
    }
    popBandsEdited = true
    // 载入的范围视为「全部档位已固定」：客户选的就是这套形状，改档位时同样不该被重探覆盖
    popEditedBands = mins.slice()
    popBandsSource = 'loaded'
    popBandsCenter = { lat: Number(item.centerLat), lng: Number(item.centerLng) }
    popBandsMode = item.mode === 'walk' ? 'walk' : 'drive'
    popLastResults = null      // 换了点与形状，旧结果一律作废

    customRangeDialogVisible.value = false
    ElMessage.info(`已载入「${item.name}」，按当前数据重算…`)
    await analyzePopulationDistribution()
  } catch (e) {
    ElMessage.error(e?.message || '载入失败')
  }
}

// 弹窗宽度
// 🔴 人口模式**不再按口径分别给宽度**：曾经是「驾车 560 / 步行落回 420（按半径个数算）」，
//   结果点「步行可达」弹窗当场缩窄 140px，范围口径那三个选项立刻折成两行 —— 视觉上像弹窗在抖。
//   现在给一个统一宽度，「半径圆 / 驾车可达（分钟）/ 步行可达（分钟）」一行摆得下：
//   3 个 el-radio 实测约 94 + 164 + 164 = 422px，加 label(80) 与弹窗内边距(40) ⇒ 至少需 542px。
//   640px 留出余量；窄屏（分屏 / 小笔记本）按 92vw 收，⛔ 不要让固定像素把弹窗顶到屏幕外。
const POP_DIALOG_WIDTH = 640
const circleDialogWidth = computed(() => {
  if (!isPopulationMode.value) return '420px'
  const vwLimit = Math.round(window.innerWidth * 0.92)
  return Math.min(POP_DIALOG_WIDTH, vwLimit) + 'px'
})

// 圆形内门店分析相关
const circleAnalysisVisible = ref(false)
const circleAnalysisData = reactive({
  myStores: [],
  competitorStores: [],
  myStoresFull: [],  // 完整数据（含经纬度）
  competitorStoresFull: [],
  myStoresByRadius: [],  // 各半径内门店数
  competitorStoresByRadius: []  // 各半径内竞品数
})
const circleAnalysisTitle = ref('圆形内门店分析')

// 商圈人口分布相关
let populationLayerGroup = null  // 人口分布图层组
// M2（v1.13.107）：人口网格分帧渲染令牌——每次发起新渲染自增，使仍在 rAF 队列中的旧渲染循环作废
let populationRenderToken = 0
let tempPopulationMarker = null   // 人口分布临时圆心标记
let currentStatsPanelMarker = null  // 当前统计面板标记
const populationFieldOptions = ref([])  // 可选的统计字段列表
const selectedPopulationField = ref('')  // 用户选择的统计字段
const populationAnalysisCompleted = ref(false)  // 标记分析是否已完成
// v1.13.300：网格数字标签显隐（弹窗里的开关）。与「zoom < 12 自动隐藏」正交，
// 各用一个容器类，互不覆盖（见 main.scss 的 .pop-labels-off）。
const popLabelVisible = ref(true)

/** 把「显示网格数字标签」落到地图容器的类上：O(1)，不重建图层、不重跑分析 */
function applyPopLabelVisibility() {
  if (!map || typeof map.getContainer !== 'function') return
  const el = map.getContainer()
  if (!el) return
  el.classList.toggle('pop-labels-off', !popLabelVisible.value)
}
watch(popLabelVisible, applyPopLabelVisibility)
const populationFieldLoading = ref(false)  // 是否正在加载字段
const loadingElapsedSeconds = ref(0)      // 加载已用时间（秒）
// 商圈人口加载定时器：提升为模块级，便于组件卸载时清理（原为 openPopulationDistribution 内局部变量，加载中切走路由会泄漏）
let loadingTimer = null

// UI增强：地图加载状态
const mapLoading = ref(true)

// UI增强：键盘快捷键
const handleKeyDown = (e) => {
  const key = e.key
  const isCtrlOrCmd = e.ctrlKey || e.metaKey

  // Escape：关闭弹出面板
  if (key === 'Escape') {
    storeSearchVisible.value = false
    districtVisible.value = false
    commerceVisible.value = false
    storeCircleDialogVisible.value = false
    storeCircleModeDialogVisible.value = false
    cityTradeAreaVisible.value = false
    potentialVisible.value = false
    return
  }

  // Ctrl+F / Cmd+F：聚焦搜索
  if ((isCtrlOrCmd && key === 'f') || (isCtrlOrCmd && key === 'F')) {
    e.preventDefault()
    const searchInput = document.querySelector('.search-body input')
    if (searchInput) searchInput.focus()
    return
  }

  // Ctrl+K / Cmd+K：切换工具箱
  if (isCtrlOrCmd && key === 'k') {
    e.preventDefault()
    toolbarExpanded.value = !toolbarExpanded.value
    return
  }

  // R：半径圆搜索（需已输入关键词）
  if (key === 'r' || key === 'R') {
    if (document.activeElement?.tagName === 'INPUT') return // 不在输入框中触发
    startCircleSearch()
    return
  }

  // Q：清除绘制
  if (key === 'q' || key === 'Q') {
    if (document.activeElement?.tagName === 'INPUT') return
    clearDrawings()
  }
}

// 商圈内点位相关
let tempCircleMarker = null  // 商圈内点位临时圆心标记

// POI搜索结果
const poiResultVisible = ref(false)
const poiResults = ref([])
const poiMarkers = shallowRef([])
let poiCenterMarker = null    // POI中心点标记
let poiRadiusCircle = null   // POI搜索半径圆
let poiCenterPoint = null     // POI中心点坐标

// 联通人口面板
const smartstepsVisible = ref(false)
// M1（v1.13.107）：异步弹窗「是否曾打开过」——首次打开时才挂载（触发 chunk 按需加载），
// 之后保持挂载（配合组件内部 v-if/v-model 显隐），避免每次开关都重建、丢失拖动位置等状态。
const smartstepsEverOpened = ref(false)
watch(smartstepsVisible, (v) => { if (v) smartstepsEverOpened.value = true })

// 门店联通人口对话框
const storeSmartstepsVisible = ref(false)
// M1（v1.13.107）：同上——首次打开才挂载异步组件（父组件先设 selectedStoreForSmartsteps 再置 visible，
// 组件挂载时 store 已就绪，其 immediate watcher 会正常加载月份/配额/履历）
const storeSmartstepsEverOpened = ref(false)
watch(storeSmartstepsVisible, (v) => { if (v) storeSmartstepsEverOpened.value = true })
const selectedStoreForSmartsteps = ref(null)

// 周边检索面板
const poiSearchExpanded = ref(false)
const poiKeywords = ref('')

// 商圈工具面板
const businessCircleExpanded = ref(false)

// 半径圆搜索状态
const pendingCircleSearch = ref(null) // { lat, lng }

// 多边形搜索状态
const pendingPolygonSearch = ref(false)
let tempPolygonLayer = null
let tempPolygonPoints = []
let tempPolygonMarker = null
let poiSearchRadius = 2000    // POI搜索半径（米）
let updateMarkers = null      // 标记更新函数

// 多边形点击处理函数（全局定义，以便在 finishPolygonSearch 中正确移除监听）
const addPolygonPoint = (e) => {
  tempPolygonPoints.push(e.latlng)
  tempPolygonLayer.setLatLngs(tempPolygonPoints)
  if (updateMarkers) updateMarkers()
  // 每次点击后更新按钮位置
  if (completeBtnElement) {
    const bounds = L.latLngBounds(tempPolygonPoints)
    const center = bounds.getCenter()
    const point = map.latLngToContainerPoint(center)
    completeBtnElement.style.top = `${Math.max(80, point.y - 100)}px`
    completeBtnElement.style.left = `${Math.min(point.x - 50, window.innerWidth - 150)}px`
    completeBtnElement.style.right = 'auto'
  }
}

// 地图右键菜单状态
const contextMenu = reactive({ visible: false, x: 0, y: 0, latlng: null })
let onMapContextMenuRef = null  // document 捕获级右键监听引用（用于卸载时移除）
const hideContextMenu = () => { contextMenu.visible = false }
// 🔒 地图锁定：开启后拖动地图时即使碰到图标也无视（图标不可拖动，地图正常拖动）
const mapLocked = ref(localStorage.getItem('mapLocked') === '1')

// ════════════════════════════════════════════════════════════════════════════
// 图标拖拽落点 · 统一出口（v1.13.469 修 bug）
// ----------------------------------------------------------------------------
// 🔴 旧写法是「await store.updateX(...) 之后无条件 ElMessage.success」：
//    集团/子公司成员名下的门店是**只读镜像行**（`sync_readonly = 1`），后端按规则 4
//    返回 403 ⇒ 前端却弹「坐标已更新」，刷新后位置复原 = 用户看到的「拖了但改不了」。
// 🔴 失败必须三步齐：① 回滚图标到 `row` 上的坐标 ② 显示后端 message（含「请先脱离同步」）
//    ③ ⛔ 不许弹成功。判定与回滚口径全在 `utils/mapMarkerDrag.js`（可单测）。
// ════════════════════════════════════════════════════════════════════════════
const applyMarkerDrag = async ({ marker, row, confirmText, okText, save }) => {
  const res = await saveDraggedPosition({
    latlng: marker.getLatLng(),
    row,
    save,
    locked: mapLocked.value,
    // 只读镜像行走不到这里（helper 内部跳过确认框，直接交由后端给权威文案）
    confirm: () => ElMessageBox.confirm(confirmText, '确认移动', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning'
    }).then(() => true).catch(() => false)
  })

  if (res.status === 'ok') {
    ElMessage.success(okText)
    return res
  }
  if (res.status === 'noop') return res

  // 回滚：helper 只在成功时推进 row 坐标，所以这里拿到的仍是原位置
  marker.setLatLng([Number(row.latitude), Number(row.longitude)])
  if (res.status === 'locked') {
    ElMessage.info('地图已锁定，已忽略图标拖动（地图右键菜单可解锁）')
  } else if (res.status === 'cancel') {
    ElMessage.info('已取消移动')
  } else {
    ElMessage.error(res.message || '坐标更新失败')
  }
  return res
}
// 切换所有 marker 的可拖动状态（锁定 → 全部 disable，拖动地图碰到图标也无视）
const applyMapLockToMarkers = () => {
  const layers = [businessLayer, competitorLayer, brandStoreLayer, shoppingCenterLayer, allStoreClusterGroup]
  layers.forEach(layer => {
    if (!layer || typeof layer.eachLayer !== 'function') return
    layer.eachLayer((m) => {
      if (m && m.dragging) {
        if (mapLocked.value) m.dragging.disable()
        else m.dragging.enable()
      }
    })
  })
}
const toggleMapLock = () => {
  mapLocked.value = !mapLocked.value
  localStorage.setItem('mapLocked', mapLocked.value ? '1' : '0')
  applyMapLockToMarkers()
  ElMessage.success(mapLocked.value ? '地图已锁定：拖动地图碰到图标也无视，可正常拖动地图' : '地图已解锁：图标可正常拖动')
}
// 右键菜单动作分发
const contextMenuAction = (action) => {
  hideContextMenu()
  switch (action) {
    case 'addstore': setTool('marker'); break  // 与门店工具面板「添加门店」一致：进入选点模式
    case 'candidate': addCandidateFromMap(); break  // v1.13.424：恢复所有登录用户（v1.13.335 右键点预填坐标）
    case 'locate': storeSearchVisible.value = !storeSearchVisible.value; break  // 与门店工具面板「定位门店」一致：切换定位门店搜索面板
    case 'clear': clearDrawings(); break
    case 'circle': setTool('circle'); break
    case 'envscore': startEnvScore(); break
    case 'population': openPopulationDistribution(); break
    case 'populationHd': openHdPopulationDistribution(); break
    case 'smartsteps': smartstepsVisible.value = !smartstepsVisible.value; break
    case 'lockmap': toggleMapLock(); break
  }
}

/**
 * 「加入候选点位」（v1.13.335）
 * 只把右键那一点带到候选点位页并**预填坐标**，新建动作在那边完成 ——
 * ⛔ 不在 MapView 里再写一套新建表单（那会把「候选点位」的校验/流水逻辑复制到第二处）。
 * 🔴 坐标用 toFixed(6)（约 0.1m）：Leaflet 给的是双精度，直接传会出现 20 位小数。
 */
const addCandidateFromMap = () => {
  const ll = contextMenu.latlng
  if (!ll) return
  router.push({
    path: '/candidates',
    query: { lat: ll.lat.toFixed(6), lng: ll.lng.toFixed(6), source: 'map' }
  })
}

// POI位置选择模式（用户需点击地图）
const poiPickLocationMode = ref(false)
const poiPendingSearch = ref(null) // 待执行的搜索参数

// 周边环境打分卡：选点模式 + 结果弹窗
const envScorePickMode = ref(false)
const envScoreDialogVisible = ref(false)
const envScoreLoading = ref(false)
const envScoreRadius = ref(500)
const envScoreData = ref(null)          // { counts, total }
const envScorePoint = ref(null)         // { lat, lng }
let envScoreLayer = null                // 地图图标 + 半径圆图层

const circleAnalysisParams = reactive({
  center: null,
  radius: 0
})

// 分析圆形内的门店
const analyzeCircleStores = () => {
  if (!circleForm.center) return
  
  // 计算所有半径（米）
  const radii = [circleForm.radius]
  if (circleForm.radius2 !== null && circleForm.radius2 !== undefined && circleForm.radius2 !== '') {
    radii.push(circleForm.radius2)
  }
  if (circleForm.radius3 !== null && circleForm.radius3 !== undefined && circleForm.radius3 !== '') {
    radii.push(circleForm.radius3)
  }
  
  const radiiMeters = radii.map(r => circleForm.unit === 'km' ? r * 1000 : r)
  const maxRadius = Math.max(...radiiMeters)

  const centerLat = circleForm.center.lat
  const centerLng = circleForm.center.lng

  // 获取可见的我的门店数据
  let myStoresData = markerStore.markers
  if (markerStore.visibleIds !== null && markerStore.visibleIds !== undefined) {
    myStoresData = markerStore.markers.filter(m => markerStore.visibleIds.includes(m.id))
  }

  // 分析我的门店（按最大半径过滤，包含所有圈内门店）
  const filteredMyStores = myStoresData
    .filter(store => {
      const distance = calculateDistance(centerLat, centerLng, store.latitude, store.longitude)
      return distance <= maxRadius
    })
  circleAnalysisData.myStoresFull = filteredMyStores
  circleAnalysisData.myStores = filteredMyStores
    .map(store => ({
      name: store.name,
      brand: store.brand || '-',
      distance: calculateDistance(centerLat, centerLng, store.latitude, store.longitude)
    }))
    .sort((a, b) => a.distance - b.distance)

  // 获取可见的竞品门店数据
  let competitorData = competitorStore.activeCompetitors
  if (competitorStore.visibleIds !== null && competitorStore.visibleIds !== undefined) {
    competitorData = competitorStore.activeCompetitors.filter(c => competitorStore.visibleIds.includes(c.id))
  }

  // 分析竞品门店（按最大半径过滤）
  const filteredCompetitorStores = competitorData
    .filter(store => {
      const distance = calculateDistance(centerLat, centerLng, store.latitude, store.longitude)
      return distance <= maxRadius
    })
  circleAnalysisData.competitorStoresFull = filteredCompetitorStores
  circleAnalysisData.competitorStores = filteredCompetitorStores
    .map(store => ({
      name: store.name,
      brand: store.brand || '-',
      distance: calculateDistance(centerLat, centerLng, store.latitude, store.longitude)
    }))
    .sort((a, b) => a.distance - b.distance)

  // 设置分析结果对话框标题
  const radiusText = radii.map(r => circleForm.unit === 'km' ? `${r}公里` : `${r}米`).join('/')
  circleAnalysisTitle.value = `半径${radiusText}圆形内门店分析`

  // 按各半径分别统计数量
  const myCounts = radiiMeters.map(r =>
    filteredMyStores.filter(s => calculateDistance(centerLat, centerLng, s.latitude, s.longitude) <= r).length
  )
  circleAnalysisData.myStoresByRadius = radii.map((r, i) => ({
    radius: r,
    unit: circleForm.unit,
    count: myCounts[i]
  }))
  const compCounts = radiiMeters.map(r =>
    filteredCompetitorStores.filter(s => calculateDistance(centerLat, centerLng, s.latitude, s.longitude) <= r).length
  )
  circleAnalysisData.competitorStoresByRadius = radii.map((r, i) => ({
    radius: r,
    unit: circleForm.unit,
    count: compCounts[i]
  }))

  // 保存分析参数（所有半径）
  circleAnalysisParams.center = { lat: centerLat, lng: centerLng }
  circleAnalysisParams.radii = radiiMeters
  circleAnalysisParams.radius = maxRadius  // 保持向后兼容

  // 关闭圆形设置对话框
  circleDialogVisible.value = false
  
  circleAnalysisVisible.value = true
  sceneDone.siteCircle = true   // v1.13.260 单店评估第3步：圆形内门店分析完成
}

// 关闭圆形对话框
const closeCircleDialog = () => {
  circleDialogVisible.value = false
  // 清除临时图钉标记
  if (tempPopulationMarker) {
    map.removeLayer(tempPopulationMarker)
    tempPopulationMarker = null
  }
  // 如果人口分析已完成，则不清除图层组（由分析函数处理）
  if (populationAnalysisCompleted.value) {
    populationAnalysisCompleted.value = false
    console.log('分析已完成，跳过清除人口分布图层')
    return
  }
  // 清除人口分布图层（半径圆、多边形、统计面板等）
  if (map && populationLayerGroup) {
    map.removeLayer(populationLayerGroup)
    populationLayerGroup = null
  }
}

// v1.13.227：临时圆心图钉（常住人口分布 / 高精人口分布 共用）
//   —— 抽成单一函数，避免两处拷贝各自漂移（项目铁律：共用片段必抽单一实现）
function showTempCenterMarker(latlng) {
  if (!map) return null
  const pinIcon = L.divIcon({
    html: `<div style="
      width: 16px;
      height: 22px;
      position: relative;
      filter: drop-shadow(0 1px 2px rgba(0,0,0,0.3));
    ">
      <svg viewBox="0 0 24 40" width="16" height="22" xmlns="http://www.w3.org/2000/svg">
        <path d="M12 0C5.4 0 0 5.4 0 12c0 9 12 28 12 28s12-19 12-28c0-6.6-5.4-12-12-12z" fill="#ef4444"/>
        <circle cx="12" cy="12" r="4" fill="white"/>
      </svg>
    </div>`,
    className: '',
    iconSize: [16, 22],
    iconAnchor: [8, 22],
    popupAnchor: [0, -22]
  })
  return L.marker([latlng.lat, latlng.lng], {
    icon: pinIcon,
    zIndexOffset: 1000,
    isCenterMarker: true  // 自定义属性，用于识别圆心标记
  }).addTo(map)
}

// 常住人口分布入口（v1.13.267）：先让用户二选一
//   选择城市 = 直接铺整个行政区（区县可选）的 1km 网格
//   地图选点 = 原流程（圆心＋半径统计）
// ⚠️ 关掉弹窗＝"什么都没选"（⛔ 不要当成取消后自动走某一路，那是替用户做决定）。
// v1.13.267：从 ElMessageBox 换成**两张选项卡片** —— 原来两个按钮只有文字，
//   用户看不出「选择城市」和「地图选点」到底差在哪，得点进去才知道。
//   卡片带图标 + 一句副标题，选择成本更低。
const popModeVisible = ref(false)
const openPopulationDistribution = () => {
  if (!map) return
  businessCircleExpanded.value = false   // 先收起商圈工具面板，免得和弹窗叠在一起
  popModeVisible.value = true
}
const choosePopCity = () => {
  popModeVisible.value = false
  openCityGridDialog()
}
const choosePopMap = () => {
  popModeVisible.value = false
  openCirclePopulationDistribution()
}

// ═══ v1.13.311（方案 A）：让「只改参数」不必重新选点 ═══
// 🔴 310 的真机结论（附录 §6.84.9）：客户手调了 10 分钟那档、想把 15 改成 20 再看，
//   旧入口必须先「点地图选点」才出表单；而分析之后地图会移动（缩放/平移），
//   同一个屏幕像素落在不同经纬度 ⇒ sameCenter（1e-7 度 ≈ 1cm）恒 false ⇒ 手调形状必然作废。
//   ⇒ 根因不在「改档位」，而在**入口强制重新选点**。现改为：手上有上次圆心就直接用它开弹窗，
//     另给「重新选点」按钮；客户什么都不点也能改时间档 / 换字段 / 换口径后重算。
const popCenterReused = ref(false)   // 本次弹窗的圆心是「沿用上次」而非刚点选的

/** 有可沿用的上次圆心？（成功分析过一次就会记 popBandsCenter，圆 / 驾车 / 步行都记） */
const canReusePopCenter = () => !!(map && popBandsCenter &&
  Number.isFinite(Number(popBandsCenter.lat)) && Number.isFinite(Number(popBandsCenter.lng)))

/**
 * 圆心已定 —— 写坐标、打图钉、开弹窗（「点地图选点」与「沿用上次」两条路共用）
 * ⚠️ 抽成单一实现：这两条路以前各写一遍，图钉 / 坐标格式稍一漂移就会出现
 *   「沿用圆心打开的那种没有图钉」这类不对称。
 */
const openCircleDialogAt = (latlng, reused = false) => {
  if (!map || !latlng) return
  circleForm.center = { lat: Number(latlng.lat), lng: Number(latlng.lng) }
  circleForm.centerText = `${circleForm.center.lng.toFixed(6)}, ${circleForm.center.lat.toFixed(6)}`
  if (tempPopulationMarker) {
    map.removeLayer(tempPopulationMarker)
    tempPopulationMarker = null
  }
  tempPopulationMarker = showTempCenterMarker(circleForm.center)
  popCenterReused.value = !!reused
  circleDialogVisible.value = true
}

/** 弹窗里的「重新选点」：关弹窗回到选点模式（重新走一遍入口，⛔ 不拿弹窗里改过的值凑） */
const repickPopCenter = () => {
  if (!map) return
  popCenterReused.value = false
  circleDialogVisible.value = false
  if (circleDialogMode.value === 'population_hd') openHdPopulationDistribution({ forcePick: true })
  else openCirclePopulationDistribution({ forcePick: true })
}

/**
 * 加载统计字段（人口类两条入口共用）
 * 🔴 hd **不得**调 `/:id/fields` —— 该接口内部会 JSON.parse 整个 geojson，
 *   对 95MB 的 hd 文件等于在「扫字段」阶段就再吃 ~372MB 内存（实测）。
 *   列表接口已返回解析好的 field_names，直接用。
 */
const loadPopulationFields = async (isHd, opts = {}) => {
  // 「沿用上次圆心」重开弹窗时，要尽量保住客户上次选的统计字段 / 数据文件，
  // 否则他每改一次时间档就得重新挑一遍字段（挑错了也不报错，只会给出别的口径的数字）。
  const preferField = opts.preferField || ''
  if (loadingTimer) { clearInterval(loadingTimer); loadingTimer = null }
  populationFieldLoading.value = true
  loadingElapsedSeconds.value = 0
  loadingTimer = setInterval(() => { loadingElapsedSeconds.value++ }, 1000)
  try {
    const listRes = await fetch(`/api/shapefiles?category=${isHd ? 'population_hd' : 'population'}`, {
      headers: { Authorization: `Bearer ${userStore.token}` }
    })
    const listData = await listRes.json()
    const shapefiles = Array.isArray(listData) ? listData : (listData.data || [])

    const allFields = new Set()
    if (isHd) {
      hdShapefileOptions.value = shapefiles.map(sf => ({
        id: sf.id,
        name: sf.name,
        featureCount: sf.feature_count,
        fieldNames: Array.isArray(sf.field_names) ? sf.field_names : []
      }))
      if (hdShapefileOptions.value.length > 0 && !selectedHdShapefileId.value) {
        selectedHdShapefileId.value = hdShapefileOptions.value[0].id
      }
      hdShapefileOptions.value.forEach(sf => (sf.fieldNames || []).forEach(f => allFields.add(f)))
    } else {
      // 只探前 5 个文件的字段（各城市字段同构），每个 2s 超时 —— 别为了列字段把整库拖慢
      const filePromises = shapefiles.slice(0, 5).map(async (sf) => {
        const controller = new AbortController()
        const timeoutId = setTimeout(() => controller.abort(), 2000)
        try {
          const sfRes = await fetch(`/api/shapefiles/${sf.id}/fields`, {
            headers: { Authorization: `Bearer ${userStore.token}` },
            signal: controller.signal
          })
          clearTimeout(timeoutId)
          const sfData = await sfRes.json()
          return (sfData.success && sfData.data && sfData.data.numericFields) || []
        } catch (e) {
          clearTimeout(timeoutId)
          console.warn(`获取 ${sf.name} 字段列表失败:`, e)
          return []
        }
      })
      const results = await Promise.allSettled(filePromises)
      results.forEach(r => { if (r.status === 'fulfilled') r.value.forEach(f => allFields.add(f)) })
    }

    // 过滤 RecID；hd 无「常住人口」，等价语义是「居住人数」⇒ 两类各用各的优先级
    // ⚠️ ⛔ 不要合并成同一个优先级表：population 若也含「居住人数」，合并会把默认字段改掉
    const priority = isHd ? ['居住人数', '常住人口'] : ['常住人口']
    const filteredFields = Array.from(allFields)
      .filter(f => f !== 'RecID')
      .sort((a, b) => {
        const ia = priority.indexOf(a), ib = priority.indexOf(b)
        if (ia === -1 && ib === -1) return 0
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib)
      })

    populationFieldOptions.value = filteredFields
    if (filteredFields.length > 0) {
      selectedPopulationField.value =
        (preferField && filteredFields.includes(preferField) ? preferField : '') ||
        filteredFields.find(f => priority.includes(f)) || filteredFields[0]
    }
    console.log(`人口字段加载完成（${isHd ? 'hd' : '1km'}），共 ${filteredFields.length} 个，默认: ${selectedPopulationField.value}`)
  } catch (e) {
    console.error('加载统计字段失败:', e)
  } finally {
    populationFieldLoading.value = false
    if (loadingTimer) { clearInterval(loadingTimer); loadingTimer = null }
  }
}

// 地图选点（原流程，逻辑一行未改，仅改名）
const openCirclePopulationDistribution = async (opts = {}) => {
  if (!map) {
    console.error('地图对象未初始化')
    return
  }

  // 重开弹窗前记下上次选的统计字段，加载完再尽量还原（见 loadPopulationFields 的 preferField）
  const prevField = selectedPopulationField.value

  // 关闭商圈工具面板
  businessCircleExpanded.value = false

  // 设置为人口分布模式
  circleDialogMode.value = 'population'

  // 重置表单
  circleForm.center = null
  circleForm.centerText = ''
  circleForm.radius = 2
  circleForm.radius2 = null
  circleForm.radius3 = null
  circleForm.unit = 'km'

  // 重置字段选项
  populationFieldOptions.value = []
  selectedPopulationField.value = ''

  // 清除之前的人口分布图层
  if (populationLayerGroup) {
    map.removeLayer(populationLayerGroup)
    populationLayerGroup = null
  }

  // 🔴 v1.13.311（方案 A）：手上有上次圆心 ⇒ 不再逼客户重选点，直接开弹窗。
  //   重选点必然伴随地图位移（分析会缩放/平移），坐标一变 sameCenter 就不成立、手调形状作废。
  //   ⚠️ 表单仍要先重置：否则上一轮的时间档 / 半径会串到这一次。
  //   opts.forcePick = 客户点了「重新选点」，此时必须回到选点模式（⛔ 不能又沿用）。
  if (!opts.forcePick && canReusePopCenter()) {
    openCircleDialogAt(popBandsCenter, true)
    // 视野回到圆心：上次看的位置可能已经不在屏幕内
    map.setView([Number(popBandsCenter.lat), Number(popBandsCenter.lng)], map.getZoom(), { animate: false })
    ElMessage.info('已沿用上次分析的圆心，可直接改档位后重算；要换位置点「重新选点」')
    loadPopulationFields(false, { preferField: prevField })
    return
  }

  // 立即显示提示和设置光标，不等待字段加载
  ElMessage.info('请在地图上点击选择圆心位置')

  // 设置鼠标为十字光标
  const originalCursor = map.getContainer().style.cursor
  map.getContainer().style.cursor = 'crosshair'

  // 异步加载统计字段选项（不阻塞用户选点）
  // 点选新位置时也尽量还原上次的统计字段：换位置通常是想看同一口径，不该让人重挑一遍
  loadPopulationFields(false, { preferField: prevField })

  // 清除之前的临时标记
  if (tempPopulationMarker) {
    map.removeLayer(tempPopulationMarker)
    tempPopulationMarker = null
  }

  // 添加一次性地图点击监听
  map.once('click', (e) => {
    // 恢复原始光标
    map.getContainer().style.cursor = originalCursor
    openCircleDialogAt(e.latlng, false)
    ElMessage.success(`已选择位置：${circleForm.centerText}`)
  })
}

// ===== 整城 1km 网格分级（v1.13.266）=====
// 数据来自 `/api/shapefiles/population-grid/` 三个接口：后端已按 6 档算好 `b`（档位）与 `v`（数值），
// 前端只负责着色与图例 —— ⛔ 不要在前端重算分档（口径必须与后端一致，两边各算必分叉）。
// 默认色块＝「橙色调」的 6 档（与 261~268 版的观感一致，⛔ 别随手改默认值）
const GRID_DEFAULT_SCHEME = 'mono-orange'
const GRID_COLORS = POPULATION_COLOR_SCHEMES[GRID_DEFAULT_SCHEME].colors6
// 实际渲染用的色块：**在点「显示」时**按 gridForm.scheme 定格，
// 之后即使改下拉也不影响已铺好的图层（图例必须与图层同源，⛔ 不要在渲染时直接读表单）
const gridColors = ref([...GRID_COLORS])
const GRID_TIP_MAX = 20000        // 超过就关掉悬浮提示（7.5 万个 tooltip 会拖垮交互）
const GRID_RENDER_CHUNK = 1200    // 分帧渲染粒度（与人口分布同一思路，避免主线程长阻塞）

const gridDialogVisible = ref(false)
const gridCities = ref([])
const gridDistricts = ref([])
const gridFields = ref([])
const gridForm = reactive({ city: '', district: '', field: '', mode: 'equal', scheme: GRID_DEFAULT_SCHEME })
const gridDistrictsLoading = ref(false)
const gridLoading = ref(false)
const gridMeta = ref(null)

// ===== 自定义值域（v1.13.270）=====
// 「设置值域」= 用户自己填 6 档的数值区间。6 档 ⇒ 7 个边界，相邻档共用边界，
// 所以界面上是 6 行「下限 ~ 上限」，但只改一个数会同时影响两行（同一个数组元素）。
// 🔴 **不重新请求后端**：数据（含原始数值 v）已经在内存里，
//    改值域只重算档位 + 改样式 ⇒ 秒级反馈。否则重庆整城每改一个数就要等 4 秒。
// ⚠️ 落档逻辑必须与后端 `gridBinOf`（routes/shapefiles.js）**逐字一致**：
//    左闭右开、最后一档闭合。两边分叉会导致图例档位数与格子颜色对不上。
const gridBreaks = ref([])        // 7 个边界值；空数组＝尚未设定
const gridBreakErr = ref('')      // 值域校验错误提示
// 🔴 整体替换 gridBreaks 时（如点「按数据范围等分」），el-input-number 内部
//    displayValue 不会跟着 prop 刷新（用户刚输入过的框会保留旧值，实测复现）。
//    用一个递增版本号作 key，强制重建输入框 —— 比逐个 setCurrentValue 省事且可靠。
const gridBreaksRev = ref(0)
// ===== 自动探测数值范围（v1.13.271）=====
// 用户事先不知道所选城市/区县的 min/max，所以选完就静默探一次 metaOnly（几百字节），
// 自动把 7 个边界填好。⚠️ 不带 features ⇒ 不占用带宽；后端会把完整结果一起缓存，
// 所以之后点「显示/应用值域」只需要下载，CPU 已经算过了。
const gridProbeMeta = ref(null)      // 探测到的 meta（含 min/max/breaks）
const gridProbeLoading = ref(false)
const gridBreaksTouched = ref(false) // 用户手动改过值域 ⇒ 不再自动覆盖
// 🔴 值域是为「哪个城市|区县|字段」算出来的。不匹配就必须重填 ——
//    否则会出现「整城数据按上一个区县的值域着色」：实测业主看到
//    「7344 格 + 73 格超出值域」（7344+73=7417＝上海整城，值域却是闵行区的 0~38213）。
const gridBreaksKey = ref('')
let gridProbeToken = 0
let gridProbeTimer = null

// 最近一次成功渲染的原始要素（保留 properties.v），供本地重算
let gridRawFeatures = null
let gridRawMeta = null
let gridRawKey = ''               // 城市|区县|字段，用于判断"能否复用已下载数据"

const gridTargetKey = () => `${gridForm.city}|${gridForm.district}|${gridForm.field}`

const gridBreaksValid = computed(() => {
  const b = gridBreaks.value
  if (!Array.isArray(b) || b.length !== 7) return false
  for (let i = 0; i < 7; i++) {
    if (!Number.isFinite(Number(b[i]))) return false
  }
  for (let i = 1; i < 7; i++) {
    if (Number(b[i]) <= Number(b[i - 1])) return false
  }
  return true
})

// 当前值域是否适配当前所选范围（城市/区县/字段）
const gridBreaksMatchesTarget = computed(() =>
  gridBreaks.value.length === 7 && gridBreaksKey.value === gridTargetKey())

// 把数值落到 6 档之一；返回 -1 表示超出设定值域（不着色）
// 🔴 与后端 gridBinOf 的 equal 分支同口径：左闭右开，最后一档闭合
const binOfBreaks = (v, breaks) => {
  const n = breaks.length - 1
  if (v < breaks[0] || v > breaks[n]) return -1
  for (let i = 0; i < n; i++) {
    if (i === n - 1) return v <= breaks[i + 1] ? i : -1
    if (v >= breaks[i] && v < breaks[i + 1]) return i
  }
  return -1
}

// 用给定 meta 的 min/max 等分填满 7 个边界（"按数据范围等分"与首次载入都用它）
const fillBreaksEvenly = (meta) => {
  if (!meta || !Number.isFinite(Number(meta.min)) || !Number.isFinite(Number(meta.max))) return false
  const min = Number(meta.min), max = Number(meta.max)
  const step = (max - min) / 6
  const arr = []
  for (let i = 0; i <= 6; i++) {
    // 整数数据取整，避免输入框里出现 12615.833333
    arr.push(Number.isInteger(min) && Number.isInteger(max) ? Math.round(min + step * i) : Number((min + step * i).toFixed(2)))
  }
  arr[0] = min
  arr[6] = max
  // 取整后可能出现相邻相等（min==max 或范围极小）⇒ 退回未取整值，保证严格递增
  for (let i = 1; i < 7; i++) {
    if (arr[i] <= arr[i - 1]) { arr[i] = Number((arr[i - 1] + (step || 1)).toFixed(2)) }
  }
  arr[6] = Math.max(arr[6], arr[5] + 1)
  gridBreaks.value = arr
  gridBreaksKey.value = gridTargetKey()   // 记下这批值域属于哪个范围
  gridBreaksRev.value++      // 强制重建输入框（见 gridBreaksRev 注释）
  gridBreakErr.value = ''
  return true
}

const setGridBreak = (idx, val) => {
  gridBreaksTouched.value = true   // 手动改过 ⇒ 后续切换城市也不静默覆盖
  const next = [...gridBreaks.value]
  next[idx] = val === null || val === undefined || val === '' ? null : Number(val)
  gridBreaks.value = next
  // 即时校验，让用户在点按钮前就看到问题
  if (next.some(x => !Number.isFinite(Number(x)))) { gridBreakErr.value = '有空白或非数字值'; return }
  for (let i = 1; i < next.length; i++) {
    if (Number(next[i]) <= Number(next[i - 1])) { gridBreakErr.value = `第 ${i} 个边界必须大于前一个`; return }
  }
  gridBreakErr.value = ''
}

// 静默探测该范围的数值区间（只拿 meta）
const probeGridMeta = async () => {
  if (!gridForm.city || !gridForm.field) return
  const token = ++gridProbeToken
  gridProbeLoading.value = true
  try {
    const q = new URLSearchParams({
      city: gridForm.city, field: gridForm.field, mode: 'equal', metaOnly: '1'
    })
    if (gridForm.district) q.set('district', gridForm.district)
    const r = await gridFetch(`/api/shapefiles/population-grid/data?${q.toString()}`)
    if (token !== gridProbeToken) return          // 已有更新的探测 ⇒ 丢弃本次结果
    if (!r.meta) return
    gridProbeMeta.value = r.meta
    if (!gridBreaksTouched.value) fillBreaksEvenly(r.meta)
  } catch (e) {
    // 静默失败：用户点「应用值域」时还会走完整请求，那里会给出明确报错
  } finally {
    if (token === gridProbeToken) gridProbeLoading.value = false
  }
}

const scheduleProbe = (delay = 450) => {
  if (gridProbeTimer) clearTimeout(gridProbeTimer)
  gridProbeTimer = setTimeout(() => { gridProbeTimer = null; probeGridMeta() }, delay)
}

// 城市/区县/字段变了 ⇒ 旧值域作废（不同范围内的 min/max 完全不同，留着会误导）
const onGridTargetChange = () => {
  gridBreaksTouched.value = false
  gridBreaks.value = []
  gridProbeMeta.value = null
  gridBreakErr.value = ''
  scheduleProbe()
}

const onGridModeChange = (mode) => {
  if (mode !== 'custom') return
  // 只有「用户改过」且「值域属于当前范围」才不覆盖；
  // 换了范围（重开对话框 / 换城市）⇒ 必须重填，否则会拿旧范围的值域去套新数据
  if (gridBreaksTouched.value && gridBreaksMatchesTarget.value) return
  // ① 当前图上就有同目标的数据 ⇒ 直接用它的 min/max
  if (gridRawMeta && gridRawKey && gridRawKey === gridTargetKey()) {
    if (!gridBreaks.value.length) fillBreaksEvenly(gridRawMeta)
    return
  }
  // ② 已经探测过 ⇒ 用探测结果
  if (gridProbeMeta.value) {
    if (!gridBreaks.value.length) fillBreaksEvenly(gridProbeMeta.value)
    return
  }
  // ③ 都还没有 ⇒ 立刻探测（值域区会显示「正在读取…」）
  probeGridMeta()
}

// 本地重算：只改 properties.b 与样式，⛔ 不重建图层（7.5 万格重建要好几秒）
const applyCustomBreaks = () => {
  if (!gridRawFeatures || !gridLayer) return false
  if (!gridBreaksValid.value) return false
  const breaks = gridBreaks.value.map(Number)
  const colors = gridColors.value
  const bins = new Array(6).fill(0)
  let below = 0, above = 0

  for (const f of gridRawFeatures) {
    const v = Number(f.properties?.v)
    if (!Number.isFinite(v)) { f.properties.b = -1; continue }
    if (v < breaks[0]) { below++; f.properties.b = -1; continue }
    if (v > breaks[6]) { above++; f.properties.b = -1; continue }
    const b = binOfBreaks(v, breaks)
    f.properties.b = b
    if (b >= 0) bins[b]++
  }

  // 逐个**多边形**改样式；超值域的移出所属批次组
  //   ⛔ 不要用 gridLayer.eachLayer —— 那拿到的是批次 layerGroup（没有 feature），
  //      会把全部格子判成超范围并清空（v1.13.270~273 的真凶，canvas 采样全 0）。
  //   ⛔ 也不要设 fillOpacity:0 代替移除 —— canvas 仍会命中 tooltip，
  //      用户会 hover 到看不见的格子却弹出数值。
  for (const item of gridPolyLayers) {
    const l = item.layer
    const b = l.feature?.properties?.b
    if (typeof b === 'number' && b >= 0) {
      l.setStyle({ color: 'rgba(255,255,255,0.35)', weight: 0.3, fillColor: colors[b] || colors[0], fillOpacity: 0.78 })
      if (l.__gridHidden) { item.group.addLayer(l); l.__gridHidden = false }
    } else {
      l.setStyle({ weight: 0, fillOpacity: 0 })
      if (!l.__gridHidden) { item.group.removeLayer(l); l.__gridHidden = true }
    }
  }

  gridMeta.value = {
    ...gridRawMeta,
    mode: 'custom',
    breaks,
    bins,
    outOfRange: below + above,
    belowCount: below,
    aboveCount: above,
    count: bins.reduce((a, b) => a + b, 0)
  }
  return true
}

let gridLayer = null
let gridRenderToken = 0
// 🔴 分帧渲染时每批是 `L.geoJSON(...)` 整体，`gridLayer.eachLayer()` 拿到的是 **layerGroup**，
//    不是多边形 ⇒ `layer.feature` 为 undefined，会被当成「超出值域」全部移除（实测 canvas 全空）。
//    所以必须自己记下真正的多边形引用及其所属批次组。
let gridPolyLayers = []   // [{ layer, group }]
let gridCanvasRenderer = null

const gridFetch = async (url) => {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${userStore.token}` } })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.message || `请求失败（${res.status}）`)
  return data
}

const applyGridFields = (c) => {
  const fs = (c && c.fields) || []
  gridFields.value = fs
  gridForm.field = fs.includes('常住人口') ? '常住人口' : (fs[0] || '')
}

const loadGridDistricts = async (city) => {
  gridDistricts.value = []
  if (!city) return
  gridDistrictsLoading.value = true
  try {
    const r = await gridFetch(`/api/shapefiles/population-grid/districts?city=${encodeURIComponent(city)}`)
    gridDistricts.value = r.districts || []
  } catch (e) {
    ElMessage.warning('区县列表加载失败：' + e.message)
  } finally {
    gridDistrictsLoading.value = false
  }
}

const openCityGridDialog = async () => {
  if (!map) return
  businessCircleExpanded.value = false
  // v1.13.273：**保留上次的选择**（城市/区县/字段/分级方式/值域）。
  //   因为「显示」后弹窗会关闭，用户想微调值域就得重开 —— 每次都清空会让人抓狂。
  //   数据一致性由 gridBreaksKey 兜底（换目标时值域自动作废，见 applyCityGrid）。
  const restoring = !!gridForm.city
  if (!restoring) {
    gridForm.city = ''
    gridForm.district = ''
    gridForm.field = ''
    gridForm.mode = 'equal'
    gridForm.scheme = GRID_DEFAULT_SCHEME
    gridFields.value = []
    gridDistricts.value = []
    gridBreaks.value = []
    gridBreaksKey.value = ''
    gridBreaksTouched.value = false
    gridProbeMeta.value = null
    gridBreakErr.value = ''
  }
  gridDialogVisible.value = true
  try {
    const r = await gridFetch('/api/shapefiles/population-grid/cities')
    gridCities.value = r.data || []
    if (!gridCities.value.length) {
      ElMessage.warning('暂无 1km 网格数据')
      return
    }
    if (restoring) {
      // 恢复上次选择：城市仍存在则重载区县列表；值域不属当前目标就清掉重探
      const keep = gridCities.value.find(c => c.city === gridForm.city)
      if (!keep) { gridForm.city = '' }
      if (gridForm.city) {
        applyGridFields(keep)
        await loadGridDistricts(gridForm.city)
        if (!gridBreaksMatchesTarget.value) {
          gridBreaks.value = []
          gridBreaksTouched.value = false
          gridProbeMeta.value = null
        }
        if (!gridBreaks.value.length) scheduleProbe(300)
        return
      }
    }
    const first = gridCities.value.find(c => c.city === '上海') || gridCities.value[0]
    gridForm.city = first.city
    applyGridFields(first)
    await loadGridDistricts(first.city)
    scheduleProbe(600)      // 预热：让用户切到「设置值域」时立刻有数（小城市 0.2s）
  } catch (e) {
    ElMessage.error('城市列表加载失败：' + e.message)
  }
}

const onGridCityChange = async (city) => {
  const c = gridCities.value.find(x => x.city === city)
  applyGridFields(c)
  gridForm.district = ''
  await loadGridDistricts(city)
  onGridTargetChange()      // 换城市 ⇒ 值域重填（见 onGridTargetChange 注释）
}

const clearCityGridLayer = () => {
  gridRenderToken++          // 作废仍在跑的分帧循环
  if (map && gridLayer) map.removeLayer(gridLayer)
  gridLayer = null
  gridPolyLayers = []
  gridMeta.value = null
}

// 🔴 返回 Promise：分帧渲染是**异步**的（每帧 1200 格），收尾时才写 gridMeta。
//    调用方必须 await 之后再做「按值域重算」，否则 applyCustomBreaks 设的
//    mode:'custom' 会被收尾的 {...meta}（mode:'equal'）覆盖 ⇒ 图例显示等值均分
//    但区间其实是值域（v1.13.271 真机撞到，v1.13.270 就已存在）。
const renderCityGrid = (meta, geojson, targetKey) => new Promise((resolve) => {
  if (!map) { resolve(null); return }
  clearCityGridLayer()
  const token = ++gridRenderToken
  if (!gridCanvasRenderer) gridCanvasRenderer = L.canvas({ padding: 0.4 })

  const group = L.featureGroup().addTo(map)
  gridLayer = group
  const feats = geojson.features || []
  // 留存原始要素（含 properties.v）⇒「设置值域」时直接本地重算，⛔ 不再请求后端
  gridRawFeatures = feats
  gridRawMeta = meta
  gridRawKey = targetKey || gridTargetKey()
  const withTip = feats.length <= GRID_TIP_MAX
  const colors = gridColors.value   // 定格色块（见 applyCityGrid 注释）

  const styleFn = (f) => {
    const b = f.properties?.b ?? 0
    return {
      color: 'rgba(255,255,255,0.35)',
      weight: 0.3,
      fillColor: colors[b] || colors[0],
      fillOpacity: 0.78
    }
  }
  const onEach = withTip
    ? (f, layer) => { layer.bindTooltip(`${f.properties?.v} 人`, { sticky: true }) }
    : undefined

  let i = 0
  const step = () => {
    // 被作废（换了城市/关了图层）⇒ 也要 resolve，否则调用方 await 会挂死
    if (token !== gridRenderToken) { resolve(null); return }
    const end = Math.min(i + GRID_RENDER_CHUNK, feats.length)
    const batch = L.geoJSON(
      { type: 'FeatureCollection', features: feats.slice(i, end) },
      { renderer: gridCanvasRenderer, style: styleFn, onEachFeature: onEach }
    ).addTo(group)
    // 记下每个多边形及其所属批次组（局部改样式 / 暂时移除都要靠它）
    batch.eachLayer(pl => gridPolyLayers.push({ layer: pl, group: batch }))
    i = end
    if (i < feats.length) { requestAnimationFrame(step); return }
    const b = group.getBounds()
    if (b && b.isValid()) map.fitBounds(b, { padding: [24, 24] })
    gridMeta.value = { ...meta, tips: withTip }
    resolve(gridMeta.value)
  }
  step()
})

const applyCityGrid = async () => {
  if (!gridForm.city || !gridForm.field) {
    ElMessage.warning('请选择城市与统计字段')
    return
  }
  const key = gridTargetKey()

  if (gridForm.mode === 'custom') {
    // 🔴 值域属于别的范围（换城市/区县/字段后没重填）⇒ 直接作废，别拿去套新数据
    if (gridBreaks.value.length && !gridBreaksMatchesTarget.value) {
      gridBreaks.value = []
      gridBreaksTouched.value = false
      gridBreakErr.value = ''
    }
    // 🔴 有值域就必须有效：⛔ 不能无效时静默退化成等值均分（用户会以为值域生效了）
    if (gridBreaks.value.length && !gridBreaksValid.value) {
      ElMessage.warning(gridBreakErr.value || '值域需 7 个递增数值')
      return
    }
  }

  // ① 设置值域 + 同城同区同字段的数据已在内存 ⇒ **纯本地重算**（秒级，不重新下载）
  //    ⚠️ 算完必须**关弹窗**：值域模式下弹窗有 6 行输入，实测高 763px，
  //       在 900px 视口里几乎盖满地图（只剩底部 ~90px）⇒ 用户以为「没显示网格」。
  //       v1.13.273 起：按钮统一叫「显示」，点完就关，行为与等值均分完全一致；
  //       想再调就重开对话框（表单状态会保留，见 openCityGridDialog）。
  if (gridForm.mode === 'custom' && gridLayer && gridRawFeatures && gridRawKey === key) {
    gridColors.value = [...(POPULATION_COLOR_SCHEMES[gridForm.scheme]?.colors6 || GRID_COLORS)]
    const ok = applyCustomBreaks()
    if (ok) {
      gridDialogVisible.value = false
      // 用**全部**多边形的范围定位（gridLayer.getBounds 只算还在组里的，
      // 值域收窄时会被裁小，导致地图缩得太近）
      const b = gridLayer.getBounds()
      if (b && b.isValid()) map.fitBounds(b, { padding: [24, 24] })
      ElMessage.success(`已按设定值域着色（${gridMeta.value.count} 格${gridMeta.value.outOfRange ? '，' + gridMeta.value.outOfRange + ' 格超出值域' : ''}）`)
    }
    return
  }

  const bigCity = (gridCities.value.find(c => c.city === gridForm.city)?.featureCount || 0) > 20000
  if (bigCity && !gridForm.district) {
    ElMessage.info('该城市网格较多（约 ' + (gridCities.value.find(c => c.city === gridForm.city)?.featureCount || 0) + ' 个），渲染会稍慢；选到区县更快')
  }
  gridLoading.value = true
  try {
    // ⚠️ 一律按 equal 取数：后端只负责「取全部网格 + 附带原始数值 v」，
    //    分档在前端做（见 applyCustomBreaks）⇒ 后端零改动，且改值域不用重新请求
    const q = new URLSearchParams({ city: gridForm.city, field: gridForm.field, mode: 'equal' })
    if (gridForm.district) q.set('district', gridForm.district)
    const r = await gridFetch(`/api/shapefiles/population-grid/data?${q.toString()}`)
    // 先把色块定格再关弹窗：图例与图层必须用同一组颜色
    gridColors.value = [...(POPULATION_COLOR_SCHEMES[gridForm.scheme]?.colors6 || GRID_COLORS)]
    await renderCityGrid(r.meta, r.geojson, key)

    // 两种分级方式行为一致：算完关弹窗，让用户直接看到地图
    gridDialogVisible.value = false
    if (gridForm.mode === 'custom') {
      if (!gridBreaks.value.length) fillBreaksEvenly(r.meta)
      if (gridBreaksValid.value) applyCustomBreaks()
      ElMessage.success(`已按设定值域着色（${gridMeta.value?.count ?? r.meta.count} 格${gridMeta.value?.outOfRange ? '，' + gridMeta.value.outOfRange + ' 格超出值域' : ''}）`)
    } else {
      ElMessage.success(`已渲染 ${r.meta.count} 个 1km 网格`)
    }
  } catch (e) {
    ElMessage.error('加载网格失败：' + e.message)
  } finally {
    gridLoading.value = false
  }
}


// ===== 网格图例可拖动（v1.13.268；v1.13.367 迁到 useDraggable）=====
// 这套原本是「三套拖拽里唯一写对的」（pointer + 夹边界），现已与检索面板、门店商圈图例
// 统一到 utils/useDraggable.js —— 三处行为一致，改一处三处同时生效。
// 📌 位置用**容器坐标**（相对 offsetParent）保存，⛔ 不用 clientX/Y 直接存 ——
//    后者会把「相对视口」和「相对容器」混在一起，导航栏收起（地图变高）后就飘。
// 初始 null ⇒ 交给 CSS 默认（右下角）；拖过一次才钉 left/top。
const {
  style: gridLegendStyle,
  onPointerDown: onGridLegendDragStart,
  onPointerUp: stopGridLegendDrag
} = useDraggable({
  mode: 'left',
  initial: null,
  panelSelector: '.grid-legend'
})

// 图例区间：等值均分用**左闭右开**（整数数据下右端减 1，避免相邻两档都写同一个边界值）
const gridLegendRanges = computed(() => {
  const m = gridMeta.value
  if (!m || !Array.isArray(m.breaks)) return []
  // 等值均分 + 整数数据 ⇒ 图例按「左闭右开」显示成整数区间：
  //   下界取 ≥lo 的最小整数（ceil），上界取 <hi 的最大整数（ceil(hi)-1），最后一档闭合。
  // ⚠️ 只影响**显示**；落档用的是后端的精确值（见 gridBinOf）——⛔ 不要拿显示值去判档。
  // 整数口径（左闭右开减 1）只在「数据本身是整数」时启用：
  //   · 等值均分：后端算出的 breaks 带小数（如 6368.83）⇒ 判 **min/max** 是否整数
  //   · 设置值域：用户填的就是边界 ⇒ 判 **7 个边界**是否整数
  // ⚠️ 两种模式判据不同 —— 之前统一判 breaks，导致等值均分图例退化成「0 ~ 6368.8」。
  const intMode = m.mode === 'custom'
    ? (m.breaks || []).every(x => Number.isInteger(x))
    : (Number.isInteger(m.min) && Number.isInteger(m.max))
  const fmt = (x) => (Number.isInteger(x) ? String(x) : (Math.round(x * 10) / 10).toString())
  const out = []
  for (let i = 0; i < m.classes; i++) {
    const lo = m.breaks[i]
    const hi = m.breaks[i + 1]
    const last = i === m.classes - 1
    let loShow = lo
    let hiShow = hi
    if (intMode) {
      loShow = Math.ceil(lo)
      hiShow = last ? hi : Math.ceil(hi) - 1
      if (hiShow < loShow) hiShow = loShow   // 空档（分界重复）时退化为单点
    }
    out.push({ lo: fmt(loShow), hi: fmt(hiShow), count: (m.bins && m.bins[i]) || 0, color: gridColors.value[i] || GRID_COLORS[i] })
  }
  return out
})

// v1.13.227：高精人口分布（250m 网格）—— 仅管理员。
// 与 openPopulationDistribution 同构，差异三点：① category='population_hd'；
// ② 必须选单个数据文件（hd 文件 city 为 NULL，无法自动匹配）；③ 计算串行（见 analyzePopulationDistribution）。
const openHdPopulationDistribution = async (opts = {}) => {
  if (!map) return

  // 关闭商圈工具面板
  businessCircleExpanded.value = false

  circleDialogMode.value = 'population_hd'

  // 沿用时要保住上次选的字段与数据文件（hd 有多个城市文件，选错文件 = 换了一座城）
  const prevField = selectedPopulationField.value
  const prevHdId = selectedHdShapefileId.value

  // 重置表单
  circleForm.center = null
  circleForm.centerText = ''
  circleForm.radius = 2
  circleForm.radius2 = null
  circleForm.radius3 = null
  circleForm.unit = 'km'

  // 重置字段与文件选项
  populationFieldOptions.value = []
  selectedPopulationField.value = ''
  hdShapefileOptions.value = []
  selectedHdShapefileId.value = null

  // 清除之前的人口分布图层与临时标记
  if (populationLayerGroup) {
    map.removeLayer(populationLayerGroup)
    populationLayerGroup = null
  }
  if (tempPopulationMarker) {
    map.removeLayer(tempPopulationMarker)
    tempPopulationMarker = null
  }

  // 🔴 v1.13.311（方案 A）：与常住人口同一套 —— 有上次圆心就直接开弹窗，不再逼客户重选点
  //   （原因见 openCirclePopulationDistribution 上方注释与附录 §6.84.9）
  if (!opts.forcePick && canReusePopCenter()) {
    openCircleDialogAt(popBandsCenter, true)
    map.setView([Number(popBandsCenter.lat), Number(popBandsCenter.lng)], map.getZoom(), { animate: false })
    ElMessage.info('已沿用上次分析的圆心，可直接改档位后重算；要换位置点「重新选点」')
    loadPopulationFields(true, { preferField: prevField }).then(() => {
      // 文件列表回来后还原上次选的那个（只在这个 id 仍然存在时）
      if (prevHdId && hdShapefileOptions.value.some(o => o.id === prevHdId)) {
        selectedHdShapefileId.value = prevHdId
      }
    })
    return
  }

  ElMessage.info('请在地图上点击选择圆心位置')

  const originalCursor = map.getContainer().style.cursor
  map.getContainer().style.cursor = 'crosshair'

  // 异步加载 hd 文件列表 + 字段（不阻塞用户点地图）
  loadPopulationFields(true, { preferField: prevField })

  // 添加一次性地图点击监听
  map.once('click', (e) => {
    map.getContainer().style.cursor = originalCursor
    openCircleDialogAt(e.latlng, false)
    ElMessage.success(`已选择位置：${circleForm.centerText}`)
  })
}

// 门店popup"人口分布"按钮 - 直接以门店坐标为圆心打开对话框
// v1.13.312：新增 opts.scope / opts.minutes（AI 操作助手用），默认仍是圆模式
const openStorePopulationDistribution = async (lat, lng, radius = 2, opts = {}) => {
  if (!map) return

  // 关闭商圈工具面板
  businessCircleExpanded.value = false

  // 设置为人口分布模式
  circleDialogMode.value = 'population'

  // 🔴🔴 v1.13.312：**必须先重置范围口径**。
  //   `popScopeMode` 是弹窗的全局状态 —— 客户上次选过「驾车可达」就会一直留着；
  //   而本入口传进来的 radius 只写进 `circleForm.radius`（圆模式字段），
  //   驾车口径下既不显示也不生效 ⇒ 客户/AI 说「半径 2 公里」，弹出来跑的是
  //   **驾车 10 分钟**，数字对不上且不报任何错（2026-11-03 审计坐实）。
  //   ⚠️ 这也是 AI 助手触发人口分析的唯一路径（store_population_distribution）。
  //   ⛔ 别删这行「重置」，它比 opts 支持更重要：不传 opts 时也必须回到圆模式。
  const wantReach = opts.scope === 'drive' || opts.scope === 'walk'
  popScopeMode.value = wantReach ? opts.scope : 'circle'
  if (wantReach) {
    // 时间档：调用方给了就用，没给则沿用弹窗里现有的三档（默认 10 分钟）
    const mins = Array.isArray(opts.minutes)
      ? opts.minutes.map(Number).filter(m => Number.isFinite(m) && m > 0).slice(0, 3)
      : []
    if (mins.length) {
      driveMinutes.m1 = mins[0]
      driveMinutes.m2 = mins[1] ?? null
      driveMinutes.m3 = mins[2] ?? null
    }
  }

  // 直接使用门店坐标作为圆心（不需要点击地图）
  circleForm.center = { lat, lng }
  circleForm.centerText = `${lng.toFixed(6)}, ${lat.toFixed(6)}`
  circleForm.radius = typeof radius === 'number' && radius > 0 ? radius : 2
  circleForm.radius2 = null
  circleForm.radius3 = null
  circleForm.unit = 'km'

  // 重置字段选项
  populationFieldOptions.value = []
  selectedPopulationField.value = ''
  populationFieldLoading.value = false
  loadingElapsedSeconds.value = 0

  // 清除之前的人口分布图层
  if (populationLayerGroup) {
    map.removeLayer(populationLayerGroup)
    populationLayerGroup = null
  }

  // 清除之前的临时标记
  if (tempPopulationMarker) {
    map.removeLayer(tempPopulationMarker)
    tempPopulationMarker = null
  }

  // 加载统计字段选项（与「常住人口分布」入口共用同一实现，⛔ 别再各写一份：
  //   三份拷贝各自漂移过一次，表现是「同样点人口分布，这个入口能选到字段、那个不能」）
  loadPopulationFields(false)

  // 直接打开对话框（无需点击地图）
  // ⚠️ 这条入口的圆心来自门店坐标，不是「沿用上次」⇒ 必须清掉沿用标记，
  //   否则弹窗会写着「沿用上次分析的圆心」，而实际用的是这家店的坐标。
  popCenterReused.value = false
  circleDialogVisible.value = true
}

// 门店popup"联通人口"按钮 - 打开联通人口对话框
const openStoreSmartsteps = (storeId, opts = {}) => {
  // 关闭其他面板
  smartstepsVisible.value = false
  businessCircleExpanded.value = false

  // 查找门店数据
  const store = markerStore.markers.find(m => m.id === storeId)
  if (!store) {
    ElMessage.error('未找到门店信息')
    return
  }

  // v1.13.499：AI 指令入口带 locate=true ⇒ 地图跳到该店（只移动视图，⛔ 不筛选/不改 visibleIds）
  if (opts.locate && map && store.latitude && store.longitude) {
    map.flyTo([store.latitude, store.longitude], 16, { animate: true, duration: 0.8 })
  }

  // 设置选中的门店并打开对话框
  selectedStoreForSmartsteps.value = {
    id: store.id,
    name: store.name,
    latitude: store.latitude,
    longitude: store.longitude
  }
  storeSmartstepsVisible.value = true
}

// ====== 相似店（从门店弹窗进入，基准门店固定为当前门店） ======
const storeSimilarVisible = ref(false)
const storeSimilarBaseId = ref(null)
const storeSimilarBaseName = ref('')
const storeSimilarRadius = ref(null)
const storeSimilarRadiusOptions = ref([])
const storeSimilarLoading = ref(false)
const storeSimilarDone = ref(false)
const storeSimilarResults = ref([])

// 从购买履历读取所有可用半径（与 /data 相似店一致）
const loadStoreSimilarRadiusOptions = async () => {
  try {
    const res = await axios.get('/api/purchase/store-counts')
    const counts = res.data.counts || {}
    const storeNames = Object.keys(counts)
    const radiusSet = new Set()
    for (const name of storeNames.slice(0, 50)) {
      try {
        const r = await axios.get(`/api/purchase/by-store/${encodeURIComponent(name)}`)
        for (const p of (r.data?.purchases || [])) {
          let pr = p.radius
          try { pr = JSON.parse(pr) } catch (e) {}
          const radii = Array.isArray(pr) ? pr : [pr]
          radii.forEach(rd => { const n = Number(rd); if (n > 0) radiusSet.add(n) })
        }
      } catch (e) {}
    }
    storeSimilarRadiusOptions.value = [...radiusSet].sort((a, b) => a - b).map(r => Math.round(r / 100) / 10)
  } catch (e) {
    console.error('获取半径选项失败:', e)
  }
}

// 从 result_data 提取 1001 人口字段（与 /data 一致）
const extractPopDataFromMap = (resultData) => {
  // 统一 1001 解析（大小写不敏感，见 utils/smartsteps1001.js）
  const d = get1001Dict(resultData)
  if (!d) return null
  return {
    visit: pick1001(d, 'P0_SUM', null),
    live: pick1001(d, 'P1_SUM', null),
    work: pick1001(d, 'P2_SUM', null),
    out: pick1001(d, 'P3_SUM', null),
    entertain: pick1001(d, 'P4_SUM', null)
  }
}

// 获取指定门店在指定半径下的人口数据
const fetchStorePopDataFromMap = async (storeName, radiusM) => {
  try {
    const res = await axios.get(`/api/purchase/by-store/${encodeURIComponent(storeName)}`)
    const purchases = res.data?.purchases || []
    let matched = null
    for (const p of purchases) {
      let pr = p.radius
      try { pr = JSON.parse(pr) } catch (e) {}
      const radii = Array.isArray(pr) ? pr : [pr]
      if (radii.some(r => Math.abs(Number(r) - radiusM) <= 500)) { matched = p; break }
    }
    if (!matched) return null
    const detailRes = await axios.get(`/api/purchase/${matched.id}`)
    const resultData = detailRes.data?.result_data
    if (!resultData) return null
    const pop = extractPopDataFromMap(resultData)
    if (!pop) return null
    return { visit: pop.visit || 0, live: pop.live || 0, work: pop.work || 0, out: pop.out || 0, entertain: pop.entertain || 0 }
  } catch (e) { return null }
}

// 相似度计算（欧氏距离归一化）
const calcStoreSimilarityFromMap = (base, other) => {
  const keys = ['visit', 'live', 'work', 'out', 'entertain']
  let sqSum = 0
  let weightSum = 0
  for (const k of keys) {
    const b = base[k] || 0
    const o = other[k] || 0
    const maxV = Math.max(b, o)
    if (maxV <= 0) continue
    const diff = Math.abs(b - o) / maxV
    sqSum += diff * diff
    weightSum += 1
  }
  if (weightSum === 0) return 0
  const dist = Math.sqrt(sqSum / weightSum)
  return Math.max(0, Math.round((1 - dist) * 100))
}

// 门店popup"相似店"按钮 - 以当前门店为基准，寻找数据相似的门店
const openStoreSimilarStores = (storeId) => {
  const store = markerStore.markers.find(m => m.id === storeId)
  if (!store) {
    ElMessage.error('未找到门店信息')
    return
  }
  storeSimilarBaseId.value = store.id
  storeSimilarBaseName.value = store.name
  storeSimilarRadius.value = null
  storeSimilarRadiusOptions.value = []
  storeSimilarLoading.value = false
  storeSimilarDone.value = false
  storeSimilarResults.value = []
  storeSimilarVisible.value = true
  loadStoreSimilarRadiusOptions()
}

const startStoreSimilarFromMap = async () => {
  if (!storeSimilarRadius.value) { ElMessage.warning('请选择分析半径'); return }
  storeSimilarLoading.value = true
  storeSimilarDone.value = false

  try {
    const radiusM = storeSimilarRadius.value * 1000
    const baseStore = markerStore.markers.find(m => m.id === storeSimilarBaseId.value)
    if (!baseStore) { ElMessage.error('未找到基准门店'); return }

    const basePop = await fetchStorePopDataFromMap(baseStore.name, radiusM)
    if (!basePop) {
      ElMessage.warning(`基准门店「${baseStore.name}」在该半径下无购买履历数据`)
      storeSimilarLoading.value = false
      return
    }

    const candidates = markerStore.markers.filter(s => s.id !== baseStore.id)
    const results = []
    const batchSize = 5
    for (let i = 0; i < candidates.length; i += batchSize) {
      const batch = candidates.slice(i, i + batchSize)
      const batchResults = await Promise.all(batch.map(async (store) => {
        const pop = await fetchStorePopDataFromMap(store.name, radiusM)
        if (!pop) return null
        return {
          name: store.name,
          brand: store.brand || '-',
          visit: pop.visit, live: pop.live, work: pop.work,
          similarity: calcStoreSimilarityFromMap(basePop, pop)
        }
      }))
      results.push(...batchResults.filter(Boolean))
    }

    results.sort((a, b) => b.similarity - a.similarity)
    storeSimilarResults.value = results.slice(0, 15)
    storeSimilarDone.value = true
    if (results.length === 0) {
      ElMessage.info('未找到在相同半径下有购买履历的其他门店')
    }
  } catch (e) {
    console.error('寻找相似店失败:', e)
    ElMessage.error('寻找相似店失败: ' + (e.response?.data?.message || e.message))
  } finally {
    storeSimilarLoading.value = false
  }
}

const resetStoreSimilarDialog = () => {
  storeSimilarVisible.value = false
  storeSimilarDone.value = false
  storeSimilarResults.value = []
}

// 门店popup"竞品分布"按钮 - 以门店坐标为圆心分析周边竞品
const openStoreCompetitors = (lat, lng) => {
  if (!map) return
  businessCircleExpanded.value = false
  circleDialogMode.value = 'stores'
  // 🔴 v1.13.302：这是「半径圆」路径，必须把口径切回 circle ——
  //   否则上一轮选了「驾车可达」，这里的半径输入会被 v-if 藏掉，弹窗变成空白表单。
  popScopeMode.value = 'circle'
  circleForm.center = { lat, lng }
  circleForm.centerText = `${lng.toFixed(6)}, ${lat.toFixed(6)}`
  circleForm.radius = 2
  circleForm.radius2 = null
  circleForm.radius3 = null
  circleForm.unit = 'km'
  circleDialogVisible.value = true
}

// 门店popup"周边检索"按钮 - 以门店坐标为圆心进行POI检索
const openStorePoiSearch = async (lat, lng) => {
  if (!map) return
  try {
    const { value: keyword } = await ElMessageBox.prompt('请输入搜索关键词', '周边检索', {
      confirmButtonText: '下一步',
      cancelButtonText: '取消',
      inputValue: '餐饮',
      inputPlaceholder: '如：咖啡厅、餐厅'
    })
    if (!keyword || !keyword.trim()) return

    const { value: radiusKm } = await ElMessageBox.prompt('请输入搜索半径（公里）', '设置半径', {
      confirmButtonText: '搜索',
      cancelButtonText: '取消',
      inputValue: '2',
      inputPattern: /^\d+(\.\d+)?$/,
      inputErrorMessage: '请输入有效的数字'
    })
    if (!radiusKm) return

    const radiusM = Math.round(parseFloat(radiusKm) * 1000)

    // 清除之前的POI标记
    poiResultVisible.value = false
    poiMarkers.value.forEach(m => map.removeLayer(m))
    poiMarkers.value = []
    if (poiCenterMarker) { map.removeLayer(poiCenterMarker); poiCenterMarker = null }
    if (poiRadiusCircle) { map.removeLayer(poiRadiusCircle); poiRadiusCircle = null }
    if (tempCircleMarker) { map.removeLayer(tempCircleMarker); tempCircleMarker = null }

    // 绘制半径圆（紫色虚线）
    poiRadiusCircle = L.circle([lat, lng], {
      radius: radiusM,
      color: '#6366f1',
      fillColor: '#6366f1',
      fillOpacity: 0.1,
      weight: 2,
      dashArray: '5, 5'
    }).addTo(map)
    poiRadiusCircle.on('click', () => { poiResultVisible.value = true })

    // 执行API搜索
    const loadingMsg = ElMessage({ type: 'loading', message: '搜索中...', duration: 0 })
    const response = await fetch('/api/poi/around', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ lng, lat, radius: radiusM, keywords: keyword.trim() })
    })
    const result = await response.json()
    loadingMsg.close()

    if (result.error) { ElMessage.error(result.error); return }

    poiResults.value = result.pois || []
    poiResultVisible.value = true
    showPoiOnMap(result.pois, lat, lng, radiusM)
    ElMessage.success(`找到 ${result.pois ? result.pois.length : 0} 个结果`)
  } catch (err) {
    if (err === 'cancel') return
    console.error('[Store PoiSearch]', err)
    const errMsg = err.message || (typeof err === 'string' ? err : '请检查网络连接或稍后重试')
    ElMessage.error(`搜索失败：${errMsg}`)
  }
}

/**
 * 🔴🔴 铁律（v1.13.184 立）：Leaflet 动态拼的 HTML 里 **绝对禁止写内联事件属性**（`onclick` / `onerror` / `onload` …）。
 *
 * 为什么：主站 nginx 自 v1.13.139 起下发 CSP `script-src 'self'`（既无 `'unsafe-inline'`、也无 `'unsafe-hashes'`）。
 * 按 CSP 规范，这会拦掉**所有内联事件处理器** —— 浏览器在「给元素设置内联事件属性」这一步就直接拒绝编译，于是：
 *   · DOM 上 `onclick` 属性**看起来还在**（`hasAttribute('onclick') === true`）
 *   · 但 `el.onclick` 恒为 `null`，点击**什么都不发生**
 *   · 页面无报错、无提示，只有控制台一条 `securitypolicyviolation` —— **极难排查**
 * 实测（生产 mka-online.cn）：同样两个按钮，`addEventListener` 版点一次 fired=1；
 * `innerHTML` 内联版点一次 fired=0 且 `typeof el.onclick === 'object'`（即 null）。
 * 受影响面：本文件 7 个门店弹窗按钮 + 测量结果标签的 ❌（v1.13.139~v1.13.183 期间全部失效）。
 *
 * ⇒ 统一改法：动态 HTML 只输出 `data-*` 属性，事件由**地图容器级委托**在此统一分发。
 *   Leaflet 的 `disableClickPropagation()` 只拦 `mousedown/touchstart/dblclick/contextmenu`，
 *   **不拦 `click`** ⇒ 弹窗/图钉里的 click 仍会冒泡到 `.leaflet-container`，委托成立。
 *   ⛔ 别去给 CSP 加 `'unsafe-inline'` / `'unsafe-hashes'`：那是把整站 XSS 防线拆掉来换几个按钮。
 *
 * @param {MouseEvent} e 地图容器（.leaflet-container）上的 click
 */
function onLeafletHtmlClick(e) {
  const t = e.target
  if (!t || typeof t.closest !== 'function') return

  // ① 门店弹窗的 7 个按钮：编辑 / 删除 / 联通人口 / 相似店 / 人口分布 / 竞品分布 / 周边检索
  const btn = t.closest('button[data-store-act]')
  if (btn) {
    const act = btn.getAttribute('data-store-act')
    const id = Number(btn.getAttribute('data-store-id'))
    const lat = parseFloat(btn.getAttribute('data-store-lat'))
    const lng = parseFloat(btn.getAttribute('data-store-lng'))
    switch (act) {
      case 'edit': return editMarker(id)
      case 'delete': return deleteMarker(id)
      case 'smartsteps': return openStoreSmartsteps(id)
      case 'similar': return openStoreSimilarStores(id)
      case 'population': return openStorePopulationDistribution(lat, lng)
      case 'competitors': return openStoreCompetitors(lat, lng)
      case 'poi': return openStorePoiSearch(lat, lng)
      default: return
    }
  }

  // ② 测量结果标签上的 ❌：一键清除距离线段与测量结果（等价于原 window.clearMeasureResult）
  if (t.closest('[data-measure-act="clear"]')) {
    clearDrawings()
    measurementResult.value = ''
    activeTool.value = ''
  }
}

// 门店评分表（从门店popup调用）
// ====== 共用门店弹窗HTML（三处统一，改一处即全部生效） ======
function getStorePopupHtml(markerData) {
  const isClosed = isStoreClosed(markerData.store_status)
  return `
    <div style="min-width: 232px; font-size: 13px;${isClosed ? ' opacity: 0.6;' : ''}">
      <h4 style="margin: 0 0 8px 0; color: #333;">${markerData.brand || ''} ${markerData.name}</h4>
      <p style="margin: 4px 0;"><strong>编号:</strong> ${markerData.store_code || '-'}</p>
      <p style="margin: 4px 0;"><strong>类型:</strong> <span style="color: ${markerData.store_type === '已开业' ? '#67c23a' : markerData.store_type === '重点候选' ? '#f56c6c' : '#e6a23c'}">${markerData.store_type || '-'}</span></p>
      <p style="margin: 4px 0;"><strong>门店状态:</strong> ${markerData.store_status || '-'}</p>
      <p style="margin: 4px 0;"><strong>商场类型:</strong> ${markerData.mall_type || '-'}</p>
      <p style="margin: 4px 0;"><strong>商圈类型:</strong> ${markerData.trade_area_type || '-'}</p>
      ${markerData.store_area ? `<p style="margin: 4px 0;"><strong>面积:</strong> ${markerData.store_area}㎡</p>` : ''}
      ${markerData.seats ? `<p style="margin: 4px 0;"><strong>座位:</strong> ${markerData.seats}个</p>` : ''}
      ${markerData.frontage ? `<p style="margin: 4px 0;"><strong>门幅面积:</strong> ${markerData.frontage}㎡</p>` : ''}
      ${markerData.open_date ? `<p style="margin: 4px 0;"><strong>开业:</strong> ${markerData.open_date}</p>` : ''}
      ${markerData.business_hours ? `<p style="margin: 4px 0;"><strong>营业:</strong> ${markerData.business_hours}</p>` : ''}
      ${markerData.description ? `<p style="margin: 4px 0;"><strong>备注:</strong> ${markerData.description}</p>` : ''}
      <div id="store-sales-${markerData.id}" style="margin: 8px 0 2px; padding: 6px 8px; background: #f5f7fa; border-radius: 6px; font-size: 12px; color: var(--text-secondary);">销售数据加载中…</div>
      <div style="margin-top: 10px; display: flex; gap: 6px; flex-wrap: wrap;">
        <button type="button" data-store-act="edit" data-store-id="${markerData.id}" style="padding: 4px 10px; cursor: pointer; background: #2563eb; color: white; border: none; border-radius: 4px; font-size: 12px;">编辑</button>
        <button type="button" data-store-act="delete" data-store-id="${markerData.id}" style="padding: 4px 10px; cursor: pointer; background: #b0b0b0; color: white; border: none; border-radius: 4px; font-size: 12px;">删除</button>
        <button type="button" data-store-act="smartsteps" data-store-id="${markerData.id}" style="padding: 4px 10px; cursor: pointer; background: #e07070; color: white; border: none; border-radius: 4px; font-size: 12px;">联通人口</button>
        <button type="button" data-store-act="similar" data-store-id="${markerData.id}" style="padding: 4px 10px; cursor: pointer; background: #e6a23c; color: white; border: none; border-radius: 4px; font-size: 12px;">相似店</button>
        <button type="button" data-store-act="population" data-store-lat="${markerData.latitude}" data-store-lng="${markerData.longitude}" style="padding: 4px 10px; cursor: pointer; background: #1abc9c; color: white; border: none; border-radius: 4px; font-size: 12px;">人口分布</button>
        <button type="button" data-store-act="competitors" data-store-lat="${markerData.latitude}" data-store-lng="${markerData.longitude}" style="padding: 4px 10px; cursor: pointer; background: #1abc9c; color: white; border: none; border-radius: 4px; font-size: 12px;">竞品分布</button>
        <button type="button" data-store-act="poi" data-store-lat="${markerData.latitude}" data-store-lng="${markerData.longitude}" style="padding: 4px 10px; cursor: pointer; background: #6366f1; color: white; border: none; border-radius: 4px; font-size: 12px;">周边检索</button>
      </div>
      </div>
    </div>`
}

// 为门店 popup 异步加载月度销售数据（本年累计 + 近12月迷你条形 + 坪效）
async function loadStoreSalesIntoPopup(storeId) {
  try {
    const res = await axios.get(`/api/store-sales/stores/${storeId}/history?months=12`)
    const d = res.data
    const el = document.getElementById(`store-sales-${storeId}`)
    if (!el) return
    if (!d || !d.success) { el.innerHTML = '📊 销售数据加载失败'; return }
    // v1.13.186：admin 查非自己名下门店时，后端只回答「有没有记录」、不回金额
    if (d.restricted) {
      el.innerHTML = `<div style="color:var(--text-secondary);">🔒 销售数据仅门店归属账号可见${d.recordCount > 0 ? `（该店有 ${d.recordCount} 条记录）` : ''}</div>`
      return
    }
    const has = (d.series || []).filter(s => s.salesAmount != null)
    // 仅有年度记录（month=0 按年录入）：直接显示年度销售额
    if (has.length === 0) {
      if (d.annual && d.annual.salesAmount) {
        const a = d.annual
        // v1.13.186：档位录入时金额是【区间中点】⇒ 显示 ≈ 并给出区间，⛔ 不可当精确值展示
        const bl = a.band ? bandLabel(a.band) : null
        el.innerHTML = bl
          ? `<div style="font-weight:500;color:#333;">📊 ${a.year} 年销售额 ≈¥${(a.salesAmount / 10000).toFixed(1)}万</div><div style="font-size:11px;color:#e6a23c;margin-top:2px;">档位估值：${bl}</div>`
          : `<div style="font-weight:500;color:#333;">📊 ${a.year} 年销售额 ¥${(a.salesAmount / 10000).toFixed(1)}万</div>`
      } else {
        el.innerHTML = '📊 暂无销售记录'
      }
      return
    }
    const max = Math.max(...has.map(s => s.salesAmount), 1)
    const anyBand = d.series.some(s => s.band)
    let html = `<div style="font-weight:500;color:#333;">📊 本年累计 ¥${(d.yearTotal / 10000).toFixed(1)}万${anyBand ? '<span style="font-size:11px;color:#e6a23c;font-weight:400;">（含档位估值）</span>' : ''}</div>`
    html += `<div style="display:flex;align-items:flex-end;gap:3px;height:34px;margin-top:6px;">`
    d.series.forEach(s => {
      const filled = s.salesAmount != null
      const h = filled ? Math.max(5, Math.round(s.salesAmount / max * 30)) : 2
      const bl = s.band ? bandLabel(s.band) : null
      const tip = `${s.year}-${String(s.month).padStart(2, '0')}：${filled ? (bl ? `档位估值 ${bl}（≈¥${Number(s.salesAmount).toLocaleString()}）` : '¥' + Number(s.salesAmount).toLocaleString()) : '无'}`
      html += `<div title="${tip}" style="width:14px;height:${h}px;background:${filled ? (s.band ? '#e6a23c' : '#409eff') : '#e3e6ea'};border-radius:2px;flex-shrink:0;"></div>`
    })
    html += `</div>`
    el.innerHTML = html
  } catch (e) {
    const el = document.getElementById(`store-sales-${storeId}`)
    if (el) el.innerHTML = '📊 暂无月度销售记录'
  }
}

// 为门店标记添加购买履历检查
function addStorePopupHistoryCheck(marker, storeName) {
  marker.on('popupopen', async () => {
    try {
      const res = await axios.get(`/api/purchase/by-store/${encodeURIComponent(storeName)}`)
      const hasHistory = (res.data?.purchases || []).length > 0
      if (hasHistory) {
        const titleEl = marker.getPopup().getElement()?.querySelector('h4')
        if (titleEl && !titleEl.querySelector('.star-icon')) {
          // v1.13.105 S-H3d：不用 innerHTML 重拼（会把既有 h4 文本再次当 HTML 解析 → 门店名等用户可控文本可注入脚本）；
          // insertAdjacentHTML 仅解析新增片段（我们控制的静态 span），既有文本保持文本节点。
          titleEl.insertAdjacentHTML('afterbegin', '<span class="star-icon" role="img" aria-label="该门店有购买记录" title="该门店有购买记录">⭐</span> ')
        }
      }
    } catch (e) {
      // 忽略购买履历查询失败
    }
  })
}

// 检查门店是否有购买履历
const storeHasPurchaseHistory = async (storeName) => {
  try {
    const res = await axios.get(`/api/purchase/by-store/${encodeURIComponent(storeName)}`)
    return (res.data?.purchases || []).length > 0
  } catch (e) {
    return false
  }
}

// 识别多边形要素的中心点
const getFeatureCenter = (feature) => {
  const geom = feature.geometry
  if (!geom) return null
  
  let coords = []
  if (geom.type === 'Polygon') {
    coords = geom.coordinates[0]
  } else if (geom.type === 'MultiPolygon') {
    coords = geom.coordinates[0][0]
  } else {
    return null
  }
  
  if (!coords || coords.length === 0) return null
  
  const lng = coords.reduce((sum, c) => sum + c[0], 0) / coords.length
  const lat = coords.reduce((sum, c) => sum + c[1], 0) / coords.length
  return { lat, lng }
}

// 自动识别整数型统计字段（返回所有符合条件的字段列表）
const findAllIntegerFields = (features) => {
  if (!features || features.length === 0) return []
  
  const fieldCount = {}  // 统计每个字段出现整数值的次数
  
  // 检查前20个要素
  const sampleSize = Math.min(20, features.length)
  for (let i = 0; i < sampleSize; i++) {
    const props = features[i].properties || {}
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === '') continue
      
      // 检查是否为整数（允许0和负数）
      const num = parseFloat(value)
      if (!isNaN(num) && Number.isInteger(num)) {
        fieldCount[key] = (fieldCount[key] || 0) + 1
      }
    }
  }
  
  // 找到所有出现次数>=50%的整数型字段
  const validFields = []
  for (const [field, count] of Object.entries(fieldCount)) {
    if (count >= sampleSize * 0.5) {
      validFields.push(field)
    }
  }
  
  return validFields
}

// 获取单个整数型字段（兼容旧函数）
const findIntegerField = (features) => {
  const fields = findAllIntegerFields(features)
  return fields.length > 0 ? fields[0] : null
}

// WGS84转GCJ-02 (标准算法)
const wgs84ToGcj02 = (lng, lat) => {
  const PI = 3.1415926535897932384626
  const a = 6378245.0
  const ee = 0.00669342162296594323
  
  let dLat = transformLat(lng - 105.0, lat - 35.0)
  let dLng = transformLng(lng - 105.0, lat - 35.0)
  
  const radLat = lat / 180.0 * PI
  let magic = Math.sin(radLat)
  magic = 1 - ee * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  
  dLng = (dLng * 180.0) / (a / sqrtMagic * Math.cos(radLat) * PI)
  dLat = (dLat * 180.0) / (a * (1 - ee) / (magic * sqrtMagic) * PI)
  
  const mgLat = lat + dLat
  const mgLng = lng + dLng
  
  return [mgLng, mgLat]
}

const transformLat = (x, y) => {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
  ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0
  ret += (20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin(y / 3.0 * Math.PI)) * 2.0 / 3.0
  ret += (160.0 * Math.sin(y / 12.0 * Math.PI) + 320.0 * Math.sin(y * Math.PI / 30.0)) * 2.0 / 3.0
  return ret
}

const transformLng = (x, y) => {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
  ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0
  ret += (20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin(x / 3.0 * Math.PI)) * 2.0 / 3.0
  ret += (150.0 * Math.sin(x / 12.0 * Math.PI) + 300.0 * Math.sin(x / 30.0 * Math.PI)) * 2.0 / 3.0
  return ret
}

// 转换坐标数组
const transformCoords = (coords) => {
  if (typeof coords[0] === 'number') {
    const [gcjLng, gcjLat] = wgs84ToGcj02(coords[0], coords[1])
    return [gcjLng, gcjLat]
  } else {
    return coords.map(c => transformCoords(c))
  }
}

// 🔴🔴 v1.13.478：calculate-population 的失败原因翻译。必须看 body.code，⛔ 不能只看状态码 ——
//   同一个 429 在本系统里既可能是 calc_busy（人口计算互斥锁），也可能是 rate（限流 10 分钟）；
//   503 是解析前 RSS 自检（server_memory_pressure）；只有 AbortError 才是真的「超时」。
//   ⛔ 不要再把提示写死成「多为超时」：用户会往网络、半径、数据量方向排查，全部跑偏。
//   （缺陷报告 §7.5：429 / 503 / 403 / 400 四类来源，见 shapefiles.js 1284-1300）
const calcFailureCause = (status, code) => {
  switch (code) {
    case 'calc_busy': return '计算排队冲突（同一份人口数据正在计算，请稍等再试）'
    case 'server_memory_pressure': return '服务器内存紧张，请稍后再试'
    case 'admin_only': return '高精度人口数据仅管理员可用'
    case 'shapefile_required': return '高精度人口数据缺少数据文件标识'
    case 'rate': return '操作过于频繁，请稍后再试'
    default: break
  }
  if (status === 429) return '请求过于频繁，请稍后再试'
  if (status === 503) return '服务器繁忙，请稍后再试'
  if (status === 401 || status === 403) return '登录状态失效或无权访问该数据'
  if (status === 400) return '请求参数不合法'
  if (status >= 500) return '服务端错误'
  return `请求失败（HTTP ${status}）`
}

// 分析人口分布 - 调用后端API（统一使用按面积比例计算）
const analyzePopulationDistribution = async (opts = {}) => {
  console.log('analyzePopulationDistribution开始执行')
  console.log('地图对象:', !!map, '地图ID:', map?._leaflet_id)
  console.log('圆心位置:', circleForm.center)
  console.log('选定字段:', selectedPopulationField.value)
  
  if (!circleForm.center) {
    ElMessage.warning('请先在地图上点击选择位置')
    return
  }

  if (!selectedPopulationField.value) {
    ElMessage.warning('请等待数据文件扫描完成')
    return
  }

  // 🔴🔴 v1.13.227：高精人口（250m 网格）—— 必须单文件 + **串行**。
  //   生产实测该文件 95MB，JSON.parse 增量 rss ≈ 372MB；若沿用下方的 Promise.all 并行 3 个半径，
  //   峰值将达 ~1.1GB，与常驻 681MB 叠加 ⇒ **必 OOM**（且 OOM 波及所有用户，不只管理员）。
  const isHd = circleDialogMode.value === 'population_hd'
  const calcCategory = isHd ? 'population_hd' : 'population'
  const hdShapefileId = isHd ? selectedHdShapefileId.value : null
  if (isHd && !hdShapefileId) {
    ElMessage.warning('请先选择高精度人口数据文件')
    return
  }

  // 检查地图对象是否有效
  if (!map || !map.getCenter) {
    console.error('地图对象无效，无法进行分析')
    ElMessage.error('地图未初始化，请刷新页面重试')
    return
  }

  // v1.13.302：范围口径 —— 半径圆 / 驾车可达
  // 驾车模式下 allRadiiMeters 里装的是**分钟数**（不是米），下游只当「档位键」用，
  // 展示文案一律走 bandLabel()，⛔ 不要在别处写死 (k/1000)km。
  // v1.13.304：驾车 / 步行共用同一条「可达范围」链路，只换高德出行方式与半径阶梯
  const travelMode = popScopeMode.value === 'walk' ? 'walk' : 'drive'
  const isReach = popScopeMode.value === 'drive' || popScopeMode.value === 'walk'
  // v1.13.307：可达口径必须有「档位/余额」才知道该走免费面板还是付费面板，
  //   没拉到就先拉一次（失败也只是退回付费面板，不会崩）
  if (isReach && !isoUsage.value) await loadIsoUsage()
  const bandPolygons = {}   // drive 模式：分钟 → GeoJSON Polygon
  const bandAreas = {}      // v1.13.307：分钟 → 面积 km²（免费档面板只给面积与人口总数）
  // v1.13.303：上一轮被人手调过 ⇒ 这一轮直接沿用它，⛔ 不再探测（否则会把客户改的形状冲掉）。
  // 🔴 必须同时校验「圆心没变」：换了位置还沿用旧形状，等于把 A 地的范围画到 B 地上。
  const c0 = circleForm.center
  const sameCenter = !!(popBandsCenter && c0 &&
    Math.abs(popBandsCenter.lat - c0.lat) < 1e-7 && Math.abs(popBandsCenter.lng - c0.lng) < 1e-7)
  const reuseEdited = isReach && popBandsEdited && sameCenter && popBandsMode === travelMode
  if (reuseEdited) {
    Object.assign(bandPolygons, popBandPolygons)
    Object.assign(bandAreas, popBandAreas)
  }

  try {
    const panelId = 'panel-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9) // 唯一ID用于关闭按钮

    // 添加超时控制（总超时30秒）
    // hd 单文件 95MB 且串行执行，给足 3 分钟；常规仍 30s；驾车多一段路网探测，再放宽到 4 分钟
    const globalTimeout = isReach ? 240000 : (isHd ? 180000 : 30000)
    const startGlobalTime = Date.now()
    const checkTimeout = () => {
      if (Date.now() - startGlobalTime > globalTimeout) {
        throw new Error('分析超时，请缩小范围或减少半径数量')
      }
    }

    // 收集档位：圆模式是半径（米），驾车模式是时间档（分钟）
    const allRadiiMeters = []
    if (isReach) {
      const mins = [driveMinutes.m1, driveMinutes.m2, driveMinutes.m3]
        .map(Number)
        .filter(m => Number.isFinite(m) && m > 0)
      const uniq = [...new Set(mins)].sort((a, b) => a - b)
      if (!uniq.length) {
        ElMessage.warning('请至少设置一个时间档（分钟）')
        return
      }
      allRadiiMeters.push(...uniq)
    } else {
      if (circleForm.radius) {
        allRadiiMeters.push(circleForm.unit === 'km' ? circleForm.radius * 1000 : circleForm.radius)
      }
      if (circleForm.radius2) {
        allRadiiMeters.push(circleForm.unit === 'km' ? circleForm.radius2 * 1000 : circleForm.radius2)
      }
      if (circleForm.radius3) {
        allRadiiMeters.push(circleForm.unit === 'km' ? circleForm.radius3 * 1000 : circleForm.radius3)
      }
      if (allRadiiMeters.length === 0) {
        ElMessage.warning('请至少设置一个半径')
        return
      }
    }

    const maxRadiusMeters = Math.max(...allRadiiMeters)
    /** 档位文案：驾车模式是「10 分钟」，圆模式是「2.0km」 */
    const bandLabel = (k) => (isReach ? `${k} 分钟` : `${(k / 1000).toFixed(1)}km`)

    // 🔴🔴 v1.13.310：裁掉这一轮不再需要的档位。
    //   bandPolygons 是从上一轮快照 Object.assign 来的；客户把「15 分钟」改成「20 分钟」后，
    //   旧的 15 仍留在对象里 ⇒ 重绘时会画出一条**多余的可达范围轮廓**（数字表里却没有它），
    //   客户会以为是系统算错了。手调档列表同步裁剪：被删掉的档位不该再算「已手调」。
    for (const k of Object.keys(bandPolygons)) {
      if (!allRadiiMeters.includes(Number(k))) delete bandPolygons[k]
    }
    for (const k of Object.keys(bandAreas)) {
      if (!allRadiiMeters.includes(Number(k))) delete bandAreas[k]
    }
    /**
     * 本轮仍然有效的手调档位（客户可能把手调过的那个档位删掉了）
     * 🔴 v1.13.310：圆心或出行方式变了（reuseEdited=false）⇒ 上一轮的手调记录**全部作废**，
     *   否则 A 点手调的那一档标记会被带到 B 点，面板写着「10 分钟已手调」而形状其实是机器算的。
     */
    if (!reuseEdited && popBandsEdited) {
      popEditedBands = []
      popBandsEdited = false
      popBandsSource = ''
    }
    const editedBandsInScope = popEditedBands.filter(m => allRadiiMeters.includes(m))

    // 🔴🔴 v1.13.308：手调顶点后**只重算被拖的那一档**。
    //   hd 模式每档都要 parse 100MB 的 geojson（约 7~10s），三档串行就是 20~30 秒，
    //   拖一次顶点等半分钟，客户会以为页面卡死（303 上线后实测）。
    //   其余档的形状与数字都没变，直接沿用上一轮结果（popLastResults）。
    //   ⚠️ 只在「手调触发」时才允许复用：重新选点 / 换出行方式 / 换字段必须全量，
    //     否则会把 A 点的数套到 B 点上（这类错不会报错，只会给出一个错的结论）。
    const onlyBands = Array.isArray(opts.onlyBands)
      ? opts.onlyBands.map(Number).filter(m => allRadiiMeters.includes(m))
      : []
    // 🔴 复用前必须确认「同一批结果」：口径（圆/驾车/步行）与统计字段任一不同都不能搬，
    //   否则会把上次「驾车 + 常住人口」的数字塞进这次「步行 + 0-14 岁」的档位里。
    //   圆心由 popBandsCenter 管（不在本次 opts 里），它是探测层就已经校验过的前提。
    const sameCtx = popLastResults &&
      popLastResults.mode === (isReach ? travelMode : 'circle') &&
      popLastResults.fieldName === selectedPopulationField.value &&
      popLastResults.category === calcCategory
    const reuseBands = onlyBands.length && sameCtx ? onlyBands : null
    // 实际要发请求的档位（复用档不请求，省掉那几次 100MB 解析）
    const bandsToCalc = reuseBands || allRadiiMeters
    const centerLat = circleForm.center.lat
    const centerLng = circleForm.center.lng
    const fieldName = selectedPopulationField.value

    ElMessage.info(isReach ? `正在探测${travelMode === 'walk' ? '步行' : '驾车'}可达范围...` : '正在计算人口分布...')

    // 获取所有shapefile
    const listRes = await fetch(`/api/shapefiles?category=${calcCategory}`, {
      headers: { Authorization: `Bearer ${userStore.token}` }
    })
    const listData = await listRes.json()
    const shapefiles = Array.isArray(listData) ? listData : (listData.data || [])
    console.log(`获取到${shapefiles.length}个shapefile（${calcCategory}）:`, shapefiles.map(s => ({ id: s.id, name: s.name, city: s.city })))

    if (shapefiles.length === 0) {
      ElMessage.warning('没有找到上传的数据文件')
      return
    }

    // v1.13.302：驾车可达 —— 先探路网耗时，拿到每档的多边形
    // 🔴 这一步在「取网格数据」之前做：探测失败就没必要再去解析 95MB 的 hd 文件
    // v1.13.303：如果这批范围已经被手工微调过（popBandsEdited），就跳过探测直接重算 ——
    //   否则每拖一次顶点都会把客户改的形状冲掉、还白花 3 次高德调用。
    if (isReach) {
      // 🔴🔴 v1.13.310：只探「手上还没有形状」的档位。
      //   原来这里请求的是 allRadiiMeters（全部档），而 bandPolygons 里已经有手调结果 ⇒
      //   返回的多边形会把手调档**逐档覆盖**，并且把 popBandsEdited 清零、全程无提示：
      //   客户只是想把 15 分钟改成 20 分钟，结果手调好的 10 分钟轮廓变回去了。
      //   现在 toProbe 只含缺的档，已有形状（手调 / 载入 / 刚探过）一律不动。
      const toProbe = allRadiiMeters.filter(m => !bandPolygons[m])
      if (!toProbe.length) {
        // 全部档都有形状：手调的直接沿用，不必花高德调用
        if (editedBandsInScope.length) ElMessage.info('按你手调过的范围重算…')
      } else {
      const ctrl = new AbortController()
      const tid = setTimeout(() => ctrl.abort(), 60000)
      let bandRes
      try {
        const resp = await fetch('/api/shapefiles/isochrone', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userStore.token}` },
          body: JSON.stringify({ lng: centerLng, lat: centerLat, minutes: toProbe, mode: travelMode }),
          signal: ctrl.signal
        })
        bandRes = await resp.json()
      } finally {
        clearTimeout(tid)
      }
      if (!bandRes?.success) {
        throw new Error(bandRes?.error || '驾车可达范围计算失败')
      }
      for (const b of bandRes.bands || []) {
        bandPolygons[b.minutes] = b.polygon
        bandAreas[b.minutes] = b.areaKm2
      }
      // v1.13.307：凭证与余量随响应回来 —— 凭证要在后面查人口时回传（免费档硬门禁）
      popScopeId = bandRes.scopeId || ''
      popBandAreas = { ...bandAreas }
      if (bandRes.usage) isoUsage.value = bandRes.usage
      const miss = allRadiiMeters.filter(m => !bandPolygons[m])
      if (miss.length) throw new Error(`未能生成 ${miss.join('/')} 分钟的可达范围，请稍后重试`)
      // 快照只保留本轮实际档位；手调档仍然有效时**绝不能清掉标记**（310 之前就是在这里清掉的）
      popBandPolygons = {}
      for (const m of allRadiiMeters) {
        if (bandPolygons[m]) popBandPolygons[m] = bandPolygons[m]
      }
      popEditedBands = editedBandsInScope
      popBandsEdited = popEditedBands.length > 0
      if (!popBandsEdited) popBandsSource = ''
      popBandsCenter = { lat: centerLat, lng: centerLng }
      popBandsMode = travelMode
      const fullSpan = toProbe.length === allRadiiMeters.length
      ElMessage.success(
        `${fullSpan ? '路网探测完成' : '补齐 ' + toProbe.map(bandLabel).join(' / ')}：` +
        `${bandRes.meta.probes} 个探测点 / ${bandRes.meta.calls} 次调用，${(bandRes.meta.elapsedMs / 1000).toFixed(1)}s`
      )
      }
    }

    // 每个半径的匹配结果
    const radiusResults = {}  // key: radiusInMeters

    // 并行调用所有半径的API（优化性能）
    const allMatchingFeatures = []  // 存储所有匹配的特征（用于绘制）
    console.log(`开始并行调用${allRadiiMeters.length}个半径的API`)
    
    // 为每个半径创建API调用Promise
    const doCalc = async (r) => {
      checkTimeout() // 检查超时
      console.log(`调用API: radius=${r}m, field=${fieldName}, category=${calcCategory}`)
      const startTime = Date.now()
      
      try {
        // 使用AbortController添加超时控制
        // 🔴 v1.13.306：可达范围必须给足 —— 常住模式没有 shapefileId，后端每档都要扫全部城市文件
        //   （实测单档 4s）；15s 的超时在 3 档并发时会掐掉最大的那一档，
        //   而掐掉的结果会被显示成「0 人」（实测 15 分钟档就是这么变成 0 的）。
        const controller = new AbortController()
        const timeoutId = setTimeout(() => controller.abort(), isHd ? 60000 : (isReach ? 120000 : 15000))
        
        const response = await fetch('/api/shapefiles/calculate-population', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${userStore.token}`
          },
          body: JSON.stringify({
            lat: centerLat,
            lng: centerLng,
            // 驾车模式传多边形（后端用它代替圆做网格求交）；圆模式仍传半径
            ...(isReach ? { polygon: bandPolygons[r] } : { radius: r }),
            // 🔴 v1.13.307：免费档靠这张凭证才能拿到人口总数（后端校验多边形逐点一致）
            ...(isReach && popScopeId ? { scopeId: popScopeId } : {}),
            fieldName: fieldName,
            category: calcCategory,
            // 🔴 hd 必传 shapefileId（后端护栏①）：既命中 hd 文件，也保证只解析 1 个文件
            ...(hdShapefileId ? { shapefileId: hdShapefileId } : {})
            // 不再传递city参数，后端自动处理
          }),
          signal: controller.signal
        })
        
        clearTimeout(timeoutId)
        const apiTime = Date.now() - startTime
        console.log(`半径${r}m API响应时间: ${apiTime}ms, 状态: ${response.status}`)

        if (!response.ok) {
          // 🔴 v1.13.478：必须读 body 拿 code。原来这里只 console.warn 状态码就 return，
          //   业务层拿不到任何失败原因，于是把所有失败都写死成「多为超时」（缺陷报告 §3.3）。
          const body = await response.json().catch(() => null)
          const cause = calcFailureCause(response.status, body?.code)
          console.warn(`半径${r}m API调用失败: ${response.status} ${response.statusText} code=${body?.code || '-'} ⇒ ${cause}`)
          return { radius: r, success: false, status: response.status, code: body?.code || '', cause }
        }

        const apiResult = await response.json()
        console.log(`半径${r}m API结果:`, apiResult)
        
        if (apiResult.success && apiResult.data) {
          return { radius: r, success: true, data: apiResult.data }
        } else {
          return { radius: r, success: false, error: apiResult.error }
        }
      } catch (error) {
        const apiTime = Date.now() - startTime
        if (error.name === 'AbortError') {
          console.warn(`半径${r}m API调用超时 (${apiTime}ms)`)
        } else {
          console.error(`半径${r}m API调用异常:`, error)
        }
        return {
          radius: r,
          success: false,
          error: error.message,
          // v1.13.478：只有 AbortError 才是真的超时（AbortController 到点），其余是网络/解析异常
          cause: error.name === 'AbortError' ? '计算超时' : '网络或请求异常',
        }
      }
    }
    
    // 🔴🔴 v1.13.227：hd 模式**必须串行** —— 并发会让 95MB 的解析内存叠加（实测 372MB/次），
    //   2 个并发即 ~1.4GB ⇒ OOM。⛔ 不要把这里改回 Promise.all。
    // 🔴 v1.13.306：**可达范围同样串行** —— 常住模式每档都要把 20 个城市文件走一遍（实测 4s/档），
    //   3 档并发会在单核上互相抢 CPU，最慢的一档被判超时 ⇒ 页面显示「0 人」（实测踩到）。
    //   串行后 3 档约 12s，每档都拿满 CPU，结果稳定。
    // 🔴🔴 v1.13.477：**普通「半径圆」也纳入串行** —— 后端 cat:population 是**全站一把锁**
    //   （shapefiles.js:1284 has → 429 calc_busy），3 档并发必有一档撞锁；前端又把 429 当普通失败、
    //   提示写死「多为超时」、失败档画成红色「失败」⇒ 用户看到「有半径没结果」，重试才恢复。
    //   实测 3 档并发恒为 1 档 429（v1.13.454/476 线上复现）；串行后 3 档合计不到 1 秒
    //   （慢城市 4s/档 ≈ 12s），仍在单档 15s 与全局 30s 两道阈值内。
    // ⛔ 不要再拆回 Promise.all —— 要并发只能等后端支持「一次请求多档」（缺陷报告 §7.3 方案 C）。
    // v1.13.308：这里用 bandsToCalc（手调时只有被拖的那一档），不是 allRadiiMeters
    // v1.13.478：该档失败原因（米数 ⇒ cause），供下面提示与图表 tooltip 共用
    const bandFailReasons = {}
    const apiResults = []
    for (const r of bandsToCalc) {
      checkTimeout()
      apiResults.push(await doCalc(r))
    }
    console.log('所有API调用完成:', apiResults)

    // 🔴 v1.13.306：失败的档位必须留痕。以前某档失败时 `radiusResults[r]` 根本不存在，
    //   表格按 0 渲染 ⇒ 客户看到「15 分钟 0 人」，会当成「那个方向真的没人」。
    //   ⛔ 宁可显示「失败」，也不能把失败画成 0。
    const failedBands = bandsToCalc.filter(m => !apiResults.some(x => x.radius === m && x.success))
    const failedBandsText = failedBands.map(b => bandLabel(b)).join('、')
    // 🔴 v1.13.478：原因按 code 分类（缺陷报告 §7.5），⛔ 不再一律写「多为超时」；
    //   同时记进 bandFailReasons，图表里两处「失败」单元格的 tooltip 直接引用。
    failedBands.forEach(b => {
      const hit = apiResults.find(x => x.radius === b && !x.success)
      bandFailReasons[b] = hit?.cause || '未知原因'
    })
    if (failedBands.length) {
      const causeText = [...new Set(failedBands.map(b => bandFailReasons[b]))].join('；')
      ElMessage.warning(`${failedBandsText} 计算失败：${causeText}。该档显示「失败」不写 0，可重试该档`)
    }
    
    // 处理API结果
    apiResults.forEach(result => {
      if (result.success && result.data) {
        const r = result.radius
        const data = result.data
        
        if (!radiusResults[r]) {
          radiusResults[r] = { matchingData: [], allFields: {}, apiTotal: 0, apiAllFields: {} }
        }
        
        // 使用API返回的总计（与常住人口对比一致）
        radiusResults[r].apiTotal = data.total || 0
        
        // 使用API返回的其他字段总计
        if (data.allFields) {
          for (const [key, val] of Object.entries(data.allFields)) {
            radiusResults[r].apiAllFields[key] = val
          }
        }
        
        // 注意：这里不再加载和绘制多边形，因为API已经返回了总计
        // 如果需要绘制多边形，需要单独加载shapefile数据
        console.log(`半径${r}m: API总计=${data.total || 0}, 字段数=${Object.keys(data.allFields || {}).length}`)
        // 如果API返回了匹配的要素，直接使用它们
        if (data.matchedFeatures && data.matchedFeatures.length > 0) {
          console.log(`半径${r}m: API返回了${data.matchedFeatures.length}个匹配要素，直接用于绘制`)
          radiusResults[r].matchingData = data.matchedFeatures.map(mf => ({
            feature: mf.feature,
            value: mf.value,
            originalValue: mf.value,
            intersectionRatio: mf.coverageRatio,
            fieldName: fieldName,
            shapefileName: mf.feature.properties?.shapefileName || '未知',
            geom: mf.geom
          }))
        }
      }
    })
    
    // v1.13.308：手调时没重新请求的档位，把上一轮结果原样搬回来。
    // 🔴 必须整块复用（含 matchingData / apiAllFields）：下游的着色分级、图例刻度、
    //   面板每一列都读这些字段，少搬一个就会出现「某档有数字但图例没它」这类半截状态。
    if (reuseBands) {
      for (const m of allRadiiMeters) {
        if (reuseBands.includes(m)) continue
        const prev = popLastResults.radiusResults?.[m]
        if (prev) radiusResults[m] = prev
      }
    }

    // 记录本轮完整结果，供下一次「手调只重算一档」复用。
    // ⚠️ 有失败档时不记：否则下次复用会把「缺一档」的半截结果搬回来，
    //    而 failedBands 只在当轮提示过一次，后面就再没人知道那档是空的。
    if (!failedBands.length) {
      popLastResults = {
        radiusResults,
        fieldName,
        category: calcCategory,
        mode: isReach ? travelMode : 'circle'
      }
    }

    // 🔴 v1.13.311（方案 A）：本轮圆心必须记下来，**圆模式也记**。
    //   原来只有可达范围分支写 popBandsCenter ⇒ 只做过半径圆分析的客户，
    //   下次想「同一位置换个半径再看」仍被逼着重选点，而重选点会让地图位置漂移，
    //   结果就是「明明没换地方，两次数字却不一样」。
    //   ⚠️ 只在至少一档成功时写：全失败时记下这个点反而会让下次静默沿用一堆空结果。
    if (apiResults.some(x => x.success)) {
      popBandsCenter = { lat: centerLat, lng: centerLng }
    }

    // 对于最大半径，如果需要绘制多边形，则加载shapefile数据
    if (maxRadiusMeters > 0 && radiusResults[maxRadiusMeters]?.apiTotal > 0 && 
        (!radiusResults[maxRadiusMeters].matchingData || radiusResults[maxRadiusMeters].matchingData.length === 0)) {
      console.log('加载最大半径的shapefile数据用于绘制多边形')
      try {
        // 只加载第一个shapefile用于绘制（简化）
        const sf = shapefiles[0]
        if (sf) {
          const sfRes = await fetch(`/api/shapefiles/${sf.id}`, {
            headers: { Authorization: `Bearer ${userStore.token}` }
          })
          const sfData = await sfRes.json()
          const geojson = sfData.data?.geojson || sfData.geojson
          
          if (geojson && geojson.features) {
            const features = geojson.features || []
            console.log(`加载了${features.length}个特征用于绘制`)
            
            // 为绘制收集匹配的特征
            features.forEach(feature => {
              const geom = feature.geometry
              const props = feature.properties || {}
              const rawValue = parseInt(props[fieldName]) || 0
              
              if (rawValue > 0 && isPolygonIntersectsCircle(geom, centerLat, centerLng, maxRadiusMeters)) {
                allMatchingFeatures.push({
                  feature, value: rawValue, geom, props
                })
                
                // 添加到matchingData用于绘制
                if (!radiusResults[maxRadiusMeters].matchingData) {
                  radiusResults[maxRadiusMeters].matchingData = []
                }
                radiusResults[maxRadiusMeters].matchingData.push({
                  feature, value: rawValue, originalValue: rawValue,
                  intersectionRatio: 1, fieldName, shapefileName: sf.name, geom
                })
                
                // 仅在无API字段数据时收集原始值（用于回退显示）
                const hasApiFields = radiusResults[maxRadiusMeters].apiAllFields && Object.keys(radiusResults[maxRadiusMeters].apiAllFields).length > 0
                if (!hasApiFields) {
                  for (const [key, val] of Object.entries(props)) {
                    if (val !== null && val !== undefined && Number.isInteger(Number(val))) {
                      if (!radiusResults[maxRadiusMeters].allFields[key]) {
                        radiusResults[maxRadiusMeters].allFields[key] = { total: 0, originalTotal: 0 }
                      }
                      const numVal = Number(val)
                      radiusResults[maxRadiusMeters].allFields[key].total += numVal
                      radiusResults[maxRadiusMeters].allFields[key].originalTotal += numVal
                    }
                  }
                }
              }
            })
          }
        }
      } catch (e) {
        console.error('加载shapefile用于绘制失败:', e)
        // 即使绘制失败，仍然可以使用API数据
      }
    }

    // 检查是否有数据
    console.log('半径结果统计:', Object.entries(radiusResults).map(([r, data]) => ({
      radius: r,
      matchingCount: data.matchingData?.length || 0,
      apiTotal: data.apiTotal || 0,
      hasApiFields: !!data.apiAllFields && Object.keys(data.apiAllFields).length > 0
    })))
    const hasData = Object.values(radiusResults).some(r => (r.matchingData?.length || 0) > 0 || (r.apiTotal || 0) > 0)
    if (!hasData) {
      console.warn('在所有设置的范围内没有找到有效数据')
      ElMessage.warning('在所有设置的范围内没有找到有效数据')
      return
    }
    console.log('找到数据，准备绘制图层')

    // 清除之前的人口分布图层
    console.log('清除之前的人口分布图层，populationLayerGroup:', !!populationLayerGroup)
    // 清除统计面板标记
    if (currentStatsPanelMarker && map.hasLayer(currentStatsPanelMarker)) {
      map.removeLayer(currentStatsPanelMarker)
      console.log('已移除旧统计面板')
    }
    currentStatsPanelMarker = null
    if (populationLayerGroup) {
      map.removeLayer(populationLayerGroup)
      console.log('已移除旧图层组')
    }
    console.log('创建新图层组，地图对象:', !!map)
    populationLayerGroup = L.featureGroup().addTo(map)
    console.log('图层组创建成功:', !!populationLayerGroup)
    console.log('图层组已添加到地图:', map.hasLayer(populationLayerGroup))

    // ========================================================================
    // v1.13.307「免费给图、付费给数」：免费 / 试用档到此收尾
    //   · 只画可达范围**轮廓线**（⛔ 不上色 —— 色块就是人口分布，等于把数送出去）
    //   · 只给「面积 + 人口总数」（业主 2026-11-01 定，分年龄段/逐格/竞品都不给）
    //   · 面板给升级说明与今日剩余次数
    // 🔴 必须在这里 return：下面「加载 shapefile 几何用于绘制」会把整份 geojson
    //    下发到浏览器，客户拿它自己能算出任意统计 ⇒ 门禁等于没有。
    // ========================================================================
    if (isoUsage.value?.tier === 'free') {
      const freeRadii = [...allRadiiMeters].sort((a, b) => a - b)
      const freePanelId = 'panel-free-' + Date.now()
      const fmtN = (n) => Number(n || 0).toLocaleString('zh-CN')

      freeRadii.forEach((k, i) => {
        const poly = bandPolygons[k]
        if (!poly || !Array.isArray(poly.coordinates?.[0])) return
        const latlngs = poly.coordinates[0].map(c => [c[1], c[0]])
        populationLayerGroup.addLayer(L.polygon(latlngs, {
          color: '#333333', fill: false, weight: i === 0 ? 4 : 3, opacity: 0.9,
          dashArray: i === 0 ? null : '8 6'
        }))
      })

      const u = isoUsage.value
      let h = `<div style="background:rgba(255,255,255,0.95);border:2px solid #333;border-radius:8px;padding:8px;box-shadow:0 2px 8px rgba(0,0,0,0.3);cursor:grab;user-select:none;position:relative;">`
      h += `<div style="font-size:12px;font-weight:bold;color:#333;margin-bottom:4px;border-bottom:1px solid #eee;padding-bottom:4px;display:flex;justify-content:space-between;align-items:center;">`
      h += `<span>📊 人口分布分析</span>`
      h += `<button id="${freePanelId}-close" type="button" style="background:none;border:none;cursor:pointer;font-size:14px;color:#999;padding:0;width:16px;height:16px;" title="关闭">×</button>`
      h += `</div>`
      h += `<div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;">时间档（${travelMode === 'walk' ? '步行' : '驾车'}）: ${freeRadii.map(k => k + ' 分钟').join(' / ')}</div>`
      h += `<table style="width:100%;border-collapse:collapse;font-size:10px;white-space:nowrap;">`
      h += `<tr style="background:#f5f7fa;"><th style="padding:4px 6px;text-align:left;border:1px solid #dcdfe6;">档位</th><th style="padding:4px 6px;text-align:right;border:1px solid #dcdfe6;">面积</th><th style="padding:4px 6px;text-align:right;border:1px solid #dcdfe6;">${fieldName}</th></tr>`
      freeRadii.forEach(k => {
        const area = popBandAreas[k]
        const total = radiusResults[k]?.apiTotal
        h += `<tr><td style="padding:4px 6px;border:1px solid #dcdfe6;">${k} 分钟</td>`
        h += `<td style="padding:4px 6px;text-align:right;border:1px solid #dcdfe6;">${area == null ? '—' : area + ' km²'}</td>`
        h += `<td style="padding:4px 6px;text-align:right;border:1px solid #dcdfe6;font-weight:bold;${total == null ? 'color:#f56c6c;' : ''}">${total == null ? '失败' : fmtN(total)}</td></tr>`
      })
      h += `</table>`
      h += `<div style="margin-top:6px;padding-top:5px;border-top:1px dashed #e4e7ed;font-size:11px;color:var(--text-regular);line-height:1.6;">`
      h += `网格着色与色阶图例、分年龄段人口、网格数字标签、手动微调范围 —— <b>升级后可见</b>`
      // v1.13.309：原来这里只有一句不可点的文字，等于「只拦不卖」——
      // 免费用户看到限制却没有任何动作可做，转化链路是断的。
      // ⚠️ trial 不给按钮：VIP 申请页对 role !== 'user' 不渲染表单，点进去是空的。
      if (userStore.user?.role !== 'trial') {
        h += `<div style="margin-top:5px;"><button id="${freePanelId}-vip" type="button" style="width:100%;background:#1f6fd0;border:none;border-radius:4px;color:#fff;font-size:11px;padding:5px 0;cursor:pointer;line-height:1.5;" title="提交 VIP 试用申请：管理员审核通过后 30 天内可用全部功能">申请开通 VIP（30 天试用）</button></div>`
      }
      h += `</div>`
      h += `<div style="margin-top:3px;font-size:11px;color:var(--text-secondary);">今日剩余 ${u.limit == null ? '不限' : u.remaining + ' / ' + u.limit} 次 · 本次已消耗 1 次</div>`
      h += `<div style="margin-top:6px;padding-top:4px;border-top:1px dashed #eee;font-size:11px;color:var(--text-secondary);text-align:center;">📋 可拖动调整位置</div>`
      h += `</div>`

      const freePanel = L.marker([centerLat, centerLng + 0.003], {
        icon: L.divIcon({ className: 'draggable-panel', html: h, iconSize: [260, 'auto'], iconAnchor: [0, 0] }),
        draggable: true
      })
      freePanel.setZIndexOffset(10000)
      populationLayerGroup.addLayer(freePanel)
      currentStatsPanelMarker = freePanel
      setTimeout(() => {
        const btn = document.getElementById(`${freePanelId}-close`)
        if (btn) {
          btn.onclick = (ev) => {
            ev.stopPropagation()
            if (populationLayerGroup && populationLayerGroup.hasLayer(freePanel)) {
              populationLayerGroup.removeLayer(freePanel)
            }
          }
        }
        // v1.13.309：升级入口 —— 已提交过就先说状态，别让客户重复填表
        const vipBtn = document.getElementById(`${freePanelId}-vip`)
        if (vipBtn) {
          vipBtn.onclick = (ev) => {
            ev.stopPropagation()
            openVipApply()
          }
        }
      }, 0)

      ElMessage.success(`已画出 ${travelMode === 'walk' ? '步行' : '驾车'}可达范围（免费版：面积 + 人口总数）`)
      return
    }

    // 绘制多边形（基于最大半径数据做颜色分级）
    const maxRadiusData = radiusResults[maxRadiusMeters] || { matchingData: [], allFields: {} }
    const scheme = POPULATION_COLOR_SCHEMES[populationColorScheme.value] || POPULATION_COLOR_SCHEMES['blue-green-yellow-orange-red']
    const colors = scheme.colors
    const allValues = maxRadiusData.matchingData.map(d => d.value)

    const getQuantile = (arr, q) => {
      if (arr.length === 0) return 0
      const sorted = [...arr].sort((a, b) => a - b)
      const pos = (sorted.length - 1) * q
      const base = Math.floor(pos)
      const rest = pos - base
      if (sorted[base + 1] !== undefined) return sorted[base] + rest * (sorted[base + 1] - sorted[base])
      return sorted[base]
    }

    // v1.13.301：分级（等值均分 / 等频分档）
    // 🔴 图例与色块**必须同源**：图例上写「0 ~ 4,800」，色块就得按 4,800 分档；
    //    否则图例只是装饰，客户照着念会得出相反的结论。
    const binCount = colors.length
    const vmin = allValues.length ? Math.min(...allValues) : 0
    const vmax = allValues.length ? Math.max(...allValues) : 0
    let breakpoints
    if (popColorMode.value === 'equal') {
      const span = vmax - vmin
      const step = span > 0 ? span / binCount : 0
      breakpoints = Array.from({ length: binCount + 1 }, (_, i) => vmin + step * i)
      breakpoints[binCount] = vmax   // 消掉浮点误差，最后一档上界就是真实最大值
    } else {
      breakpoints = [0, 0.2, 0.4, 0.6, 0.8, 1].map(q => getQuantile(allValues, q))
    }

    /** 值 → 档位下标（右闭合，与改版前 `value <= thresholds[i]` 口径一致） */
    const binIndexOf = (value) => {
      const last = binCount - 1
      if (!Number.isFinite(value)) return 0
      for (let i = 0; i < last; i++) {
        if (value <= breakpoints[i + 1]) return i
      }
      return last
    }
    const getColorByValue = (value) => colors[binIndexOf(value)]

    // 每档格数：等值均分时一眼能看出数据偏斜（低档塞满、高档个位数）
    const binCounts = new Array(binCount).fill(0)
    allValues.forEach(v => { binCounts[binIndexOf(v)] += 1 })
    /** 刻度文案：过万折成「1.2万」，否则千分位 */
    const fmtTick = (v) => {
      if (!Number.isFinite(v)) return '—'
      if (Math.abs(v) >= 10000) {
        const w = v / 10000
        return (Math.abs(w) >= 100 ? String(Math.round(w)) : w.toFixed(1).replace(/\.0$/, '')) + '万'
      }
      return Math.round(v).toLocaleString()
    }

    // 使用API返回的总计（与常住人口对比一致），回退到前端总计
    const apiGrandTotal = maxRadiusData.apiTotal || 0
    const frontendGrandTotal = allValues.reduce((s, v) => s + v, 0)
    const grandTotal = apiGrandTotal > 0 ? apiGrandTotal : frontendGrandTotal

    // 绘制所有半径圆（黑色加粗实线边框）——圆列表提前排序，供分帧渲染的收尾回调使用
    const sortedRadii = [...allRadiiMeters].sort((a, b) => b - a)

    // 绘制多边形（v1.13.107 M2：分帧渲染）
    // 人口网格可达数千个多边形 + 标签，原同步 forEach 会长时间阻塞主线程（地图数秒无响应）；
    // 改为每帧最多渲染 POP_RENDER_CHUNK 个，把主线程交还给地图交互。
    console.log(`开始绘制多边形，共${maxRadiusData.matchingData.length}个`)
    const POP_RENDER_CHUNK = 150

    // v1.13.230：网格标签度量按数据源分档 ——
    //   高精度人口是 **250m 网格**，单元格物理边长只有常住人口（1km 网格）的 1/4
    //   （zoom 15 @上海 ≈ 4.1 m/px ⇒ 250m ≈ 61px 宽、1km ≈ 244px 宽），
    //   沿用 11px 字号 + 60px 宽的标签会溢出到相邻网格、密集区彼此压盖。
    //   ⇒ hd 模式整体缩小：字号 11→9px、内边距 2/6→1/3px、外框 60×20→40×16px。
    //   ⭐ iconAnchor 恒由 size 折半推出（居中不变式）⇒ ⛔ 别再手写锚点常数，否则标签会偏离网格中心。
    //   ⚠️ 想再调大小：只改这一处（两个模式的取值都集中在此）。
    const POP_LABEL_METRICS = isHd
      ? { fontSize: 9, padding: '1px 3px', radius: 3, shadow: '0 1px 2px rgba(0,0,0,0.25)', size: [40, 16] }
      : { fontSize: 11, padding: '2px 6px', radius: 4, shadow: '0 1px 3px rgba(0,0,0,0.3)', size: [60, 20] }
    const [popLabelW, popLabelH] = POP_LABEL_METRICS.size
    const popRenderToken = ++populationRenderToken   // 新一轮渲染作废旧循环
    let polygonCount = 0
    let labelCount = 0

    // 半径圆与多边形同处 overlay pane（SVG），需「后加」才能绘制在多边形之上，
    // 故放入分帧渲染的收尾回调，保持与原同步实现一致的视觉层级。
    // ===== v1.13.303：可达范围的顶点编辑 =====
    // 只做「拖顶点」：客户的实际诉求是「这条边弯得不对」，不是要一个 GIS 编辑器，
    // 所以插点/删点先不做。拖动时实时改多边形，松手后按新形状重算。
    const clearIsoVertices = () => {
      isoVertexMarkers.forEach((m) => {
        if (populationLayerGroup && populationLayerGroup.hasLayer(m)) populationLayerGroup.removeLayer(m)
      })
      isoVertexMarkers = []
    }

    const buildIsoVertices = () => {
      clearIsoVertices()
      if (!isReach) return
      sortedRadii.forEach((k) => {
        const poly = bandPolygons[k]
        const ring = poly?.coordinates?.[0]
        if (!Array.isArray(ring) || ring.length < 4) return
        const verts = ring.slice(0, ring.length - 1).map(c => [Number(c[0]), Number(c[1])])
        verts.forEach((v, vi) => {
          const marker = L.marker([v[1], v[0]], {
            draggable: true,
            keyboard: false,   // 🔴 铁律：L.marker 必 keyboard:false，否则方向键会误拖
            zIndexOffset: 6000,
            icon: L.divIcon({
              className: 'iso-vertex',
              html: '<div class="iso-vertex-dot"></div>',
              iconSize: [10, 10],
              iconAnchor: [5, 5]
            })
          })
          marker.on('drag', () => {
            const cur = marker.getLatLng()
            verts[vi] = [cur.lng, cur.lat]
            poly.coordinates[0] = [...verts, verts[0]]
            const layer = bandLayerRefs[k]
            if (layer) layer.setLatLngs([...verts, verts[0]].map(p => [p[1], p[0]]))
          })
          marker.on('dragend', () => { applyEditedBands(k) })
          populationLayerGroup.addLayer(marker)
          isoVertexMarkers.push(marker)
        })
      })
      ElMessage.info('拖动蓝点微调范围，松手后按新形状重算')
    }

    /** 松手后：把当前形状存成「手调版」，再复用整条重算链路（取数 → 重绘 → 面板） */
    const applyEditedBands = async (editedBand = null) => {
      if (isoEditApplying) return
      isoEditApplying = true
      try {
        popBandPolygons = JSON.parse(JSON.stringify(bandPolygons))
        // 记下「这一档」被手调了（v1.13.310：可以只调其中一档，其余档改档位时不该被牵连）
        if (Number.isFinite(Number(editedBand)) && !popEditedBands.includes(Number(editedBand))) {
          popEditedBands.push(Number(editedBand))
        }
        popBandsEdited = popEditedBands.length > 0
        popBandsSource = 'edited'
        popBandsCenter = { lat: circleForm.center.lat, lng: circleForm.center.lng }
        popBandsMode = travelMode
        // v1.13.308：只重算被拖的那一档（hd 每档要 parse 100MB，三档串行 20~30 秒）。
        // 其余档的形状与数字都没变，analyzePopulationDistribution 会从 popLastResults 里复用。
        const onlyBands = Number.isFinite(Number(editedBand)) ? [Number(editedBand)] : []
        await analyzePopulationDistribution(onlyBands.length ? { onlyBands } : {})
      } catch (e) {
        console.error('[iso-edit] 重算失败', e)
        ElMessage.error(e?.message || '按手调范围重算失败，请重试')
      } finally {
        isoEditApplying = false
      }
    }

    isoEditActions = { build: buildIsoVertices, clear: clearIsoVertices }

    const drawRadiusRings = () => {
      if (popRenderToken !== populationRenderToken) return
      console.log(`多边形绘制完成: ${polygonCount}个多边形, ${labelCount}个标签`)
      if (isReach) {
        // 驾车可达：画每档的时间多边形（外档虚线，避免几条实线叠成一团）
        sortedRadii.forEach((k, i) => {
          const poly = bandPolygons[k]
          if (!poly || !Array.isArray(poly.coordinates?.[0])) return
          const latlngs = poly.coordinates[0].map(c => [c[1], c[0]])
          const layer = L.polygon(latlngs, {
            color: '#333333',
            fill: false,
            weight: i === 0 ? 4 : 3,
            opacity: 0.9,
            dashArray: i === 0 ? null : '8 6'
          })
          populationLayerGroup.addLayer(layer)
          bandLayerRefs[k] = layer
        })
        if (popEditMode.value) buildIsoVertices()
        return
      }
      sortedRadii.forEach((r) => {
        const circle = L.circle([centerLat, centerLng], {
          radius: r,
          color: '#333333',
          fillColor: 'transparent',
          fillOpacity: 0,
          weight: 4,
          dashArray: null
        })
        populationLayerGroup.addLayer(circle)
      })
    }

    const popRenderItems = maxRadiusData.matchingData
    if (popRenderItems.length > 0) {
      let popRenderIdx = 0
      const renderPopulationChunk = () => {
        if (popRenderToken !== populationRenderToken) return  // 已被新一轮渲染取代
        const chunkEnd = Math.min(popRenderIdx + POP_RENDER_CHUNK, popRenderItems.length)
        for (; popRenderIdx < chunkEnd; popRenderIdx++) {
          const data = popRenderItems[popRenderIdx]
          const index = popRenderIdx
          const { feature, value } = data
          const props = feature.properties || {}
          const rawValue = parseInt(props[fieldName]) || 0  // 原始shapefile值
          const color = getColorByValue(rawValue)

          // === v1.13.315：网格按**整格**绘制，⛔ 不再按范围裁剪 ===
          // 🔴 业主 2026-11-04 明确要求：「地图上显示的网格，不要切割网格」。
          //   314 曾把 `data.geom`（后端返回的「格子 ∩ 统计范围」）拿来绘制，
          //   结果贴边的那半格被切成圆弧碎片 —— 看着像"不规则的色斑"，不像网格。
          //   ⇒ 现改用 `feature.geometry`（原始整格）：只要与范围相交就整块上色。
          // 🔴🔴 **统计口径一个字都没改**：`value` 仍是 fieldValue × coverageRatio（面积加权），
          //   整格显示只是"可视化更清楚"，不代表把范围外的格子计入总量。
          //   ⛔ 别因为「整格都画了」就把 value 改成整格原值 —— 那是把 3km 圆算成 7×7 方块。
          // ⚠️ 布局差异：`feature.geometry` 天然是 Polygon/MultiPolygon 单层，
          //   仍走下面的多环/多块分支（hd 逐格可能就是 MultiPolygon）。
          const geom = (feature && feature.geometry) || data.geom
          const toLatLngs = ring => ring.map(c => [c[1], c[0]])
          const shapes = []
          if (geom && geom.type === 'Polygon') {
            shapes.push(geom.coordinates.map(toLatLngs).filter(r => r.length >= 3))
          } else if (geom && geom.type === 'MultiPolygon') {
            for (const part of geom.coordinates) {
              const rings = part.map(toLatLngs).filter(r => r.length >= 3)
              if (rings.length) shapes.push(rings)
            }
          }

          if (shapes.length > 0) {
            const popupHtml = `
              <div style="font-size: 12px; min-width: 140px;">
                <strong>${props.name || props.NAME || `区域 ${index + 1}`}</strong><br/>
                <span style="color: #666;">${fieldName}:</span>
                <strong style="color: #e6a23c;">${rawValue.toLocaleString()}</strong><br/>
                <span style="color: #999; font-size: 11px;">
                  占比: ${(value / (grandTotal || 1) * 100).toFixed(1)}%
                </span>
              </div>
            `
            for (const shape of shapes) {
              const polygon = L.polygon(shape, {
                color: '#888', weight: 1, fillColor: color, fillOpacity: 0.7
              })
              polygon.bindPopup(popupHtml)
              populationLayerGroup.addLayer(polygon)
              polygonCount++
            }

            // 添加标签
            // v1.13.315：改回整格显示后，标签落在**整格**包围盒中心，与色块范围一致。
            //   （314 时代画的是裁剪几何，标签必须跟着裁剪形状走，否则数字会飘到圆外；
            //     现在整格上色，若仍按裁剪几何取中心反而偏向圆边一侧、看着更歪。）
            //   取环顶点包围盒中心（不用顶点均值：顶点在凹多边形一侧密集时会偏）。
            let polyCenter = null
            let bestRing = null
            for (const shape of shapes) {
              const r = shape[0]
              if (r && (!bestRing || r.length > bestRing.length)) bestRing = r
            }
            if (bestRing && bestRing.length >= 3) {
              let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity
              for (const [la, ln] of bestRing) {
                if (la < minLat) minLat = la
                if (la > maxLat) maxLat = la
                if (ln < minLng) minLng = ln
                if (ln > maxLng) maxLng = ln
              }
              polyCenter = { lat: (minLat + maxLat) / 2, lng: (minLng + maxLng) / 2 }
            }
            if (!polyCenter) polyCenter = getFeatureCenter(feature)
            // v1.13.317：**只要格子画出来了就挂标签**（业主 2026-11-04：
            //   「与范围关联到的网格，只要是显示在地图上了，就都显示网格的标签」）。
            //   314 曾按「覆盖率 ≥ 0.5」过滤，理由是细条格子（宽十几像素）挂 90px 的标签
            //   会飘到范围外、看着像「圆外也有人口」。该前提已不成立：
            //   316 起格子整块上色、标签落**整格**包围盒中心，不可能飘出格子。
            //   ⚠️ 数字仍是整格原始值（未按比例折算），与统计口径无关 ——
            //     贴边格子标签显示整格人口、参与 total 的是加权值，这个差异本来就存在。
            if (polyCenter) {
              let displayValue = rawValue
              if (displayValue >= 10000) displayValue = (displayValue / 10000).toFixed(1) + '万'
              else if (rawValue >= 1000) displayValue = rawValue.toLocaleString()

              const labelMarker = L.marker([polyCenter.lat, polyCenter.lng], {
                icon: L.divIcon({
                  className: 'population-label',
                  html: `<div style="
                    background: rgba(255,255,255,0.9);
                    border: 1px solid ${color};
                    border-radius: ${POP_LABEL_METRICS.radius}px;
                    padding: ${POP_LABEL_METRICS.padding};
                    font-size: ${POP_LABEL_METRICS.fontSize}px;
                    font-weight: bold;
                    color: #333;
                    white-space: nowrap;
                    box-shadow: ${POP_LABEL_METRICS.shadow};
                    text-align: center;
                  ">${displayValue}</div>`,
                  iconSize: [popLabelW, popLabelH],
                  iconAnchor: [popLabelW / 2, popLabelH / 2]
                })
              })
              populationLayerGroup.addLayer(labelMarker)
              labelCount++
            }
          }
        }
        if (popRenderIdx < popRenderItems.length) requestAnimationFrame(renderPopulationChunk)
        else drawRadiusRings()
      }
      requestAnimationFrame(renderPopulationChunk)
    } else {
      drawRadiusRings()
    }

    // 圆心标记 - 创建更显眼的永久标记
    console.log('处理圆心标记，tempPopulationMarker:', !!tempPopulationMarker)
    // 不移除临时标记，让它保持在地图上
    // if (tempPopulationMarker) {
    //   console.log('移除临时人口分布标记，替换为永久圆心标记')
    //   map.removeLayer(tempPopulationMarker)
    //   tempPopulationMarker = null
    // }
    
    // 圆心标记处理：如果临时标记存在，使用临时标记（图钉图标）；否则创建图钉标记
    if (tempPopulationMarker) {
      // 将临时标记从地图移除，然后添加到图层组中
      map.removeLayer(tempPopulationMarker)
      populationLayerGroup.addLayer(tempPopulationMarker)
      tempPopulationMarker = null
      console.log('临时标记（图钉图标）已转移到图层组中')
    } else {
      // 创建图钉图标作为圆心标记（使用与临时标记相同的样式）
      // v1.13.137：图钉资源本地化（原为 unpkg CDN，外网抖动会导致图钉裂图）
      const pinIcon = L.icon({
        iconUrl: '/vendor/leaflet/images/marker-icon.png',
        iconRetinaUrl: '/vendor/leaflet/images/marker-icon-2x.png',
        shadowUrl: '/vendor/leaflet/images/marker-shadow.png',
        iconSize: [25, 41],
        iconAnchor: [12, 41],
        popupAnchor: [1, -34],
        shadowSize: [41, 41]
      })
      const centerMarker = L.marker([centerLat, centerLng], {
        icon: pinIcon,
        zIndexOffset: 1000,
        isCenterMarker: true  // 自定义属性，用于识别圆心标记
      })
      populationLayerGroup.addLayer(centerMarker)
      console.log('创建图钉图标作为圆心标记')
    }

    // 格式化数字（显示完整数值，不缩写万）
    const formatNumber = (num) => {
      return Math.round(num).toLocaleString()
    }

    // 计算面板位置（多边形最右边的点，如果无多边形则使用圆心右侧）
    let panelLatLng
    if (maxRadiusData.matchingData.length > 0) {
      const allPoints = []
      maxRadiusData.matchingData.forEach(data => {
        // v1.13.315：与绘制同源 —— 用整格几何算最右点；否则面板会贴到裁剪碎片的边上
        const geom = (data.feature && data.feature.geometry) || data.geom
        if (geom.type === 'Polygon') {
          geom.coordinates[0].forEach(c => allPoints.push([c[1], c[0]]))
        } else if (geom.type === 'MultiPolygon') {
          geom.coordinates.forEach(poly => poly[0].forEach(c => allPoints.push([c[1], c[0]])))
        }
      })
      let rightMostLng = centerLng
      let rightMostLat = centerLat
      allPoints.forEach(p => {
        if (p[1] > rightMostLng) {
          rightMostLng = p[1]
          rightMostLat = p[0]
        }
      })
      panelLatLng = [rightMostLat, rightMostLng + 0.003]
      console.log('基于多边形计算面板位置:', panelLatLng)
    } else {
      // 无多边形，将面板放在圆心右侧
      panelLatLng = [centerLat, centerLng + 0.01]
      console.log('无多边形，使用圆心右侧面板位置:', panelLatLng)
    }
    // 确保坐标有效
    if (isNaN(panelLatLng[0]) || isNaN(panelLatLng[1])) {
      console.warn('面板坐标无效，使用默认位置')
      panelLatLng = [centerLat, centerLng + 0.01]
    }

    // 收集所有字段（排除RecID和fieldName），优先使用API返回的字段
    const allFieldNames = new Set()
    sortedRadii.forEach(r => {
      const data = radiusResults[r]
      if (data && data.apiAllFields) {
        Object.keys(data.apiAllFields).forEach(k => {
          if (k !== 'RecID' && k !== fieldName) {
            allFieldNames.add(k)
          }
        })
      }
      // 如果API字段为空，回退到原始字段（用于绘制）
      if (data && data.allFields && Object.keys(data.apiAllFields || {}).length === 0) {
        Object.keys(data.allFields).forEach(k => {
          if (k !== 'RecID' && k !== fieldName) {
            allFieldNames.add(k)
          }
        })
      }
    })
    // v1.13.228：过滤「分年龄人口」字段（判据见 utils/ageField.js）—— hd 带 24 个，面板纵向过长显示不全
    // v1.13.229：排序改为**业务优先级序**（顺序表见 utils/populationFieldOrder.js），⛔ 不再是字母序
    const fieldList = sortByPopulationPriority(
      Array.from(allFieldNames).filter(f => !isAgeGroupField(f))
    )

    // 构建统计面板HTML
    let statsHtml = `<div style="background:rgba(255,255,255,0.95);border:2px solid #333;border-radius:8px;padding:8px;box-shadow:0 2px 8px rgba(0,0,0,0.3);cursor:grab;user-select:none;position:relative;">`
    statsHtml += `<div style="font-size:12px;font-weight:bold;color:#333;margin-bottom:6px;border-bottom:1px solid #eee;padding-bottom:4px;display:flex;justify-content:space-between;align-items:center;">`
    statsHtml += `<span>📊 人口分布分析</span>`
    // 在标题下方显示设置的半径
    const radiiLabels = isReach
      ? [...sortedRadii].sort((a, b) => a - b).map(m => `${m} 分钟`).join(' / ')
      : [circleForm.radius, circleForm.radius2, circleForm.radius3]
        .filter(r => r && r > 0)
        .map(r => r + circleForm.unit)
        .join(' / ')
    /**
     * 范围来源标记（v1.13.310）
     * 之前只有「（范围已手调）」一种说法，部分手调时客户会以为全部档都改过。
     * 现在分三态：载入 / 全部手调 / 部分手调（点名是哪几档）。
     */
    const bandSourceText = () => {
      if (popBandsSource === 'loaded') return '（自定义范围）'
      const edited = popEditedBands.filter(m => allRadiiMeters.includes(m))
      if (!edited.length) return ''
      if (edited.length === allRadiiMeters.length) return '（范围已手调）'
      return `（${edited.map(bandLabel).join(' / ')}已手调）`
    }
    if (radiiLabels) {
      statsHtml += `<div style="font-size:11px;color:var(--text-secondary);margin-top:1px;">${isReach ? `时间档（${travelMode === 'walk' ? '步行' : '驾车'}）` : '半径'}: ${radiiLabels}${isReach && popBandsEdited ? `<span style="color:#e6a23c;">${bandSourceText()}</span>` : ''}</div>`
    }
    // v1.13.300：面板里的「数字标签」开关 ——
    // 弹窗里的开关只赶得上「分析前」，重新打开弹窗会把图层清掉（openHdPopulationDistribution 开头就 removeLayer），
    // 所以「看着图太挤想关掉」这个最常发生的场景，必须有一个不用重跑分析的入口。
    // ⚠️ 不能塞进标题栏：面板宽 220px，标题「人口分布分析」会被挤成两行（实测）。
    statsHtml += `<button id="close-stats-panel-${panelId}" style="background:none;border:none;cursor:pointer;font-size:14px;color:#999;padding:0;width:16px;height:16px;display:flex;align-items:center;justify-content:center;" title="关闭">×</button>`
    statsHtml += `</div>`

    // v1.13.300：数字标签开关（单独一行，标题栏放不下见上）
    // v1.13.303：驾车模式再加一个「编辑范围」——拖顶点微调后松手即重算
    statsHtml += `<div style="display:flex;align-items:center;justify-content:flex-end;gap:6px;font-size:11px;color:var(--text-secondary);margin:0 0 4px;">`
    if (isReach) {
      statsHtml += `<button id="toggle-iso-edit-${panelId}" type="button" style="background:none;border:1px solid #dcdfe6;border-radius:3px;cursor:pointer;font-size:11px;color:#1f6fd0;padding:0 6px;line-height:15px;" title="拖动蓝色顶点微调可达范围，松手自动重算">${popEditMode.value ? '完成编辑' : '编辑范围'}</button>`
    }
    statsHtml += `数字标签`
    statsHtml += `<button id="toggle-pop-labels-${panelId}" type="button" style="background:none;border:1px solid #dcdfe6;border-radius:3px;cursor:pointer;font-size:11px;color:var(--text-regular);padding:0 6px;line-height:15px;" title="在地图上显示/隐藏网格数字标签">${popLabelVisible.value ? '隐藏' : '显示'}</button>`
    statsHtml += `</div>`

    // v1.13.308：常用范围（保存 / 载入）
    // 🔴 只给 VIP 及以上：保存和载入都不经过探测，而探测才是签发 scopeId 的地方。
    //   免费档若能载入历史范围，就等于拿着一条存下来的轮廓反复查人口，每日 5 次当场失效。
    //   后端 403 need_vip 是兜底，这里只是不给按钮。
    const canUseRanges = isReach && isoUsage.value && isoUsage.value.tier !== 'free'
    if (canUseRanges) {
      statsHtml += `<div style="display:flex;align-items:center;justify-content:flex-end;gap:6px;font-size:11px;color:var(--text-secondary);margin:0 0 4px;">常用范围`
      statsHtml += `<button id="save-range-${panelId}" type="button" style="background:none;border:1px solid #dcdfe6;border-radius:3px;cursor:pointer;font-size:11px;color:var(--text-regular);padding:0 6px;line-height:15px;" title="把当前范围（含手调结果）存下来，下次直接载入">保存</button>`
      statsHtml += `<button id="load-range-${panelId}" type="button" style="background:none;border:1px solid #dcdfe6;border-radius:3px;cursor:pointer;font-size:11px;color:var(--text-regular);padding:0 6px;line-height:15px;" title="载入之前保存过的范围（会按当前数据重算）">载入</button>`
      statsHtml += `</div>`
    }

    // v1.13.301：色阶图例 —— 关掉网格数字后，客户靠它读「这个颜色大概是多少」
    // 🔴 刻度与色块同源（上面的 breakpoints / getColorByValue），⛔ 不许另算一套
    // ⚠️ 必须放在表格**上方**：字段一多表格就有 400+ px，图例放底部会被挤出屏幕（实测 220×464 面板）
    statsHtml += `<div style="border:1px solid #ebeef5;border-radius:4px;padding:4px 5px;margin-bottom:5px;background:#fafbfc;">`
    statsHtml += `<div style="font-size:11px;color:var(--text-regular);font-weight:bold;margin-bottom:3px;">色阶 · ${fieldName}（${popColorMode.value === 'equal' ? '等值均分' : '等频分档'}）</div>`
    statsHtml += `<div style="display:flex;height:11px;border-radius:2px;overflow:hidden;border:1px solid #dcdfe6;">`
    colors.forEach((c, i) => {
      const lo = breakpoints[i]
      const hi = breakpoints[i + 1]
      statsHtml += `<div style="flex:1;background:${c};" title="${fmtTick(lo)} ~ ${fmtTick(hi)}（${binCounts[i]} 格）"></div>`
    })
    statsHtml += `</div>`
    // 每档格数（等值均分下能一眼看出数据偏斜：低档塞满、高档个位数）
    statsHtml += `<div style="display:flex;font-size:11px;color:var(--text-secondary);margin-top:1px;">`
    binCounts.forEach(n => { statsHtml += `<div style="flex:1;text-align:center;">${n}</div>` })
    statsHtml += `</div>`
    // 6 个边界刻度
    statsHtml += `<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-regular);margin-top:1px;">`
    breakpoints.forEach(b => { statsHtml += `<span>${fmtTick(b)}</span>` })
    statsHtml += `</div>`
    statsHtml += `<div style="font-size:11px;color:var(--text-secondary);margin-top:1px;">${allValues.length} 格参与分级 · 色块下方数字为该档格数</div>`
    statsHtml += `</div>`

    // 表头（表格可滚动：字段多时不让整个面板长出屏幕）
    const tableMaxH = Math.max(160, window.innerHeight - 330)
    statsHtml += `<div style="max-height:${tableMaxH}px;overflow-y:auto;">`
    statsHtml += `<table style="width:100%;border-collapse:collapse;font-size:10px;white-space:nowrap;">`
    statsHtml += `<tr style="background:#f5f7fa;">`
    statsHtml += `<th style="padding:4px 6px;text-align:left;border:1px solid #dcdfe6;">字段</th>`
    sortedRadii.forEach(r => {
      statsHtml += `<th style="padding:4px 6px;text-align:right;border:1px solid #dcdfe6;color:#666;">${bandLabel(r)}</th>`
    })
    statsHtml += `</tr>`

    // 选定字段行（使用API返回的总计，与常住人口对比一致）
    statsHtml += `<tr style="background:#eaf0fd;">`
    statsHtml += `<td style="padding:4px 6px;border:1px solid #dcdfe6;font-weight:bold;">${fieldName}</td>`
    sortedRadii.forEach(r => {
      const data = radiusResults[r]
      // 🔴 v1.13.306：该档没结果＝那一次调用失败了 ⇒ 写「失败」，⛔ 不写 0
      if (!data) {
        statsHtml += `<td style="padding:4px 6px;text-align:right;border:1px solid #dcdfe6;color:#f56c6c;" title="${bandFailReasons[r] || '该档计算失败'}">失败</td>`
        return
      }
      // 优先使用API返回的总计，回退到前端计算的总计
      const apiTotal = data?.apiTotal || 0
      const frontendTotal = data ? data.matchingData.map(d => d.value).reduce((s, v) => s + v, 0) : 0
      console.log(`[dialog] radius=${r}m field=${fieldName} apiTotal=${apiTotal} frontendTotal=${frontendTotal}`)
      const displayTotal = apiTotal > 0 ? apiTotal : frontendTotal
      statsHtml += `<td style="padding:4px 6px;text-align:right;border:1px solid #dcdfe6;font-weight:bold;">${formatNumber(displayTotal)}</td>`
    })
    statsHtml += `</tr>`

    // 其他字段行（优先使用API返回的字段总计，与常住人口对比一致）
    fieldList.forEach(field => {
      statsHtml += `<tr>`
      statsHtml += `<td style="padding:4px 6px;border:1px solid #dcdfe6;color:var(--text-regular);">${field}</td>`
      sortedRadii.forEach(r => {
        const data = radiusResults[r]
        if (!data) {
          statsHtml += `<td style="padding:4px 6px;text-align:right;border:1px solid #dcdfe6;color:#f56c6c;" title="${bandFailReasons[r] || '该档计算失败'}">失败</td>`
          return
        }
        // 优先使用API返回的字段值，回退到前端计算的字段值
        const apiVal = data?.apiAllFields?.[field] || 0
        const frontendVal = data?.allFields?.[field]?.total || 0
        console.log(`[dialog] radius=${r}m field=${field} apiVal=${apiVal} frontendVal=${frontendVal}`)
        const displayVal = apiVal > 0 ? apiVal : frontendVal
        statsHtml += `<td style="padding:4px 6px;text-align:right;border:1px solid #dcdfe6;">${formatNumber(displayVal)}</td>`
      })
      statsHtml += `</tr>`
    })

    statsHtml += `</table>`
    statsHtml += `</div>`

    statsHtml += `<div style="margin-top:6px;padding-top:4px;border-top:1px dashed #eee;font-size:11px;color:var(--text-secondary);text-align:center;">📋 可拖动调整位置</div>`
    statsHtml += `</div>`

    // 添加可拖动的统计面板
    const radiusCount = sortedRadii.length
    const panelWidth = radiusCount >= 3 ? 380 : radiusCount >= 2 ? 320 : 220
    const panelMarker = L.marker([panelLatLng[0], panelLatLng[1]], {
      icon: L.divIcon({
        className: 'draggable-panel',
        html: statsHtml,
        iconSize: [panelWidth, 'auto'],
        iconAnchor: [0, 0]
      }),
      draggable: true
    })
    panelMarker.on('dragend', (e) => {
      console.log('面板拖动到:', e.target.getLatLng())
    })
    // 面板置顶：提高 zIndexOffset，避免门店图标多时遮挡面板
    panelMarker.setZIndexOffset(10000)
    populationLayerGroup.addLayer(panelMarker)
    currentStatsPanelMarker = panelMarker

    // 绑定关闭按钮事件
    setTimeout(() => {
      // v1.13.300：数字标签即时显隐（只切容器类，不重跑分析、不重建图层）
      const labelBtn = document.getElementById(`toggle-pop-labels-${panelId}`)
      if (labelBtn) {
        labelBtn.onclick = (event) => {
          event.stopPropagation()
          popLabelVisible.value = !popLabelVisible.value
          labelBtn.textContent = popLabelVisible.value ? '隐藏' : '显示'
        }
      }
      // v1.13.303：编辑范围开关（只有驾车模式渲染了这个按钮）
      const editBtn = document.getElementById(`toggle-iso-edit-${panelId}`)
      if (editBtn) {
        editBtn.onclick = (event) => {
          event.stopPropagation()
          popEditMode.value = !popEditMode.value
          editBtn.textContent = popEditMode.value ? '完成编辑' : '编辑范围'
          if (popEditMode.value) isoEditActions?.build()
          else isoEditActions?.clear()
        }
      }
      // v1.13.308：常用范围 —— 保存/载入（仅 VIP 及以上才渲染了这两个按钮）
      const saveRangeBtn = document.getElementById(`save-range-${panelId}`)
      if (saveRangeBtn) {
        saveRangeBtn.onclick = (event) => {
          event.stopPropagation()
          // 🔴 传本轮真正的形状：bandPolygons 已被手调结果覆盖（applyEditedBands 同步过），
          //    ⛔ 不要在这里重新探测或回读 popBandPolygons（那是上次分析的快照）
          const bands = {}
          for (const m of allRadiiMeters) {
            if (bandPolygons[m]) bands[m] = bandPolygons[m]
          }
          saveCustomRange({ bands, mode: travelMode, lat: centerLat, lng: centerLng, fieldName })
        }
      }
      const loadRangeBtn = document.getElementById(`load-range-${panelId}`)
      if (loadRangeBtn) {
        loadRangeBtn.onclick = (event) => {
          event.stopPropagation()
          openCustomRanges()
        }
      }
      const closeBtn = document.getElementById(`close-stats-panel-${panelId}`)
      if (closeBtn) {
        closeBtn.onclick = (event) => {
          event.stopPropagation() // 防止事件冒泡触发地图点击
          // 恢复地图光标样式
          if (map) map.getContainer().style.cursor = ''
          // 确保商圈人口分布对话框关闭
          circleDialogVisible.value = false
          console.log('关闭按钮点击，隐藏统计面板和网格，保留圆心标记和半径圆')
          // 1. 统计面板将随图层组一起隐藏，无需单独移除
          // 注意：panelMarker已在populationLayerGroup中，隐藏图层组即可隐藏面板
          // currentStatsPanelMarker 保持不变，以便后续引用
          
          // 2. 隐藏网格和统计面板，但保留圆心标记和半径圆
          if (populationLayerGroup && map.hasLayer(populationLayerGroup)) {
            // 找到圆心标记图层（通过自定义属性 isCenterMarker）
            let centerMarker = null
            // 找到所有半径圆图层（L.circle实例）
            const radiusCircles = []
            const layers = populationLayerGroup.getLayers ? populationLayerGroup.getLayers() : []
            layers.forEach(layer => {
              // 检查是否为圆心标记（通过自定义属性）
              if (layer.options && layer.options.isCenterMarker === true) {
                centerMarker = layer
              }
              // 检查是否为半径圆（L.circle实例）
              if (layer instanceof L.Circle) {
                radiusCircles.push(layer)
              }
            })
            
            // 将圆心标记从图层组中移除，并单独添加到地图上
            if (centerMarker) {
              populationLayerGroup.removeLayer(centerMarker)
              centerMarker.addTo(map)
              // 绑定点击事件：点击时重新显示网格和统计面板
              centerMarker.off('click') // 移除之前的点击事件
              centerMarker.on('click', () => {
                console.log('圆心标记被点击，重新显示网格和统计面板')
                // 将图层组添加到地图（显示网格和统计面板）
                if (populationLayerGroup && !map.hasLayer(populationLayerGroup)) {
                  populationLayerGroup.addTo(map)
                }
                // 恢复地图光标样式
                if (map) map.getContainer().style.cursor = ''
                // 确保对话框关闭
                circleDialogVisible.value = false
              })
            }
            
            // 将半径圆从图层组中移除，并单独添加到地图上（始终显示）
            radiusCircles.forEach(circle => {
              populationLayerGroup.removeLayer(circle)
              circle.addTo(map)
            })
            
            // 从地图上移除图层组（隐藏网格和统计面板）
            map.removeLayer(populationLayerGroup)
          }
          
          // 3. 重置分析完成标志，以便后续操作
          populationAnalysisCompleted.value = false
        }
      } else {
        console.warn('未找到关闭按钮')
      }
    }, 100)

    // 关闭对话框
    populationAnalysisCompleted.value = true  // 标记分析已完成，防止closeCircleDialog清除图层组
    circleDialogVisible.value = false
    businessCircleExpanded.value = false

    // 调整视图到覆盖区域
    console.log('调整地图视图')
    try {
      const circleBounds = L.circle([centerLat, centerLng], { radius: maxRadiusMeters }).getBounds()
      console.log('圆形边界:', circleBounds)
      
      // 如果多边形数量为0，直接使用圆形边界，避免图层边界计算错误
      if (maxRadiusData.matchingData.length === 0) {
        console.log('多边形数量为0，直接使用圆形边界调整视图')
        map.fitBounds(circleBounds, { padding: [50, 50] })
      } else {
        // 安全获取图层边界：检查populationLayerGroup是否存在且有图层
        let layerBounds = null
        if (populationLayerGroup && typeof populationLayerGroup.getBounds === 'function') {
          console.log('图层组存在，检查图层...')
          const layers = populationLayerGroup.getLayers ? populationLayerGroup.getLayers() : []
          console.log('图层组中的图层数量:', layers.length)
          if (layers && layers.length > 0) {
            console.log('尝试获取图层组边界...')
            try {
              layerBounds = populationLayerGroup.getBounds()
              console.log('图层组边界获取成功:', layerBounds)
            } catch (e) {
              console.warn('获取图层边界失败:', e)
              // 尝试手动计算边界
              console.log('尝试手动计算边界...')
              try {
                let bounds = null
                layers.forEach(layer => {
                  if (layer && typeof layer.getBounds === 'function') {
                    const layerBound = layer.getBounds()
                    if (layerBound && layerBound.isValid && layerBound.isValid()) {
                      if (!bounds) bounds = layerBound
                      else bounds.extend(layerBound)
                    }
                  }
                })
                if (bounds) {
                  layerBounds = bounds
                  console.log('手动计算边界成功:', layerBounds)
                }
              } catch (e2) {
                console.warn('手动计算边界也失败:', e2)
              }
            }
          } else {
            console.log('图层组中没有图层，跳过获取边界')
          }
        }
        console.log('图层边界:', layerBounds)
        console.log('图层边界是否有效:', layerBounds && layerBounds.isValid && layerBounds.isValid())
        console.log('地图当前视图:', map.getCenter(), '缩放级别:', map.getZoom())
        
        if (layerBounds && layerBounds.isValid && layerBounds.isValid()) {
          console.log('调整视图到图层边界')
          map.fitBounds(layerBounds, { padding: [50, 50] })
        } else {
          console.log('调整视图到圆形边界')
          map.fitBounds(circleBounds, { padding: [50, 50] })
        }
      }
      console.log('视图调整后:', map.getCenter(), '缩放级别:', map.getZoom())
    } catch (e) {
      console.error('视图调整失败:', e)
      console.log('回退到默认视图')
      map.setView([centerLat, centerLng], 12)
    }

    console.log(`分析完成: 找到 ${grandTotal.toLocaleString()}（${fieldName}），共 ${allValues.length} 个多边形`)
    ElMessage.success(`找到 ${grandTotal.toLocaleString()}（${fieldName}），共 ${allValues.length} 个多边形`)
    sceneDone.population = true

  } catch (error) {
    console.error('分析人口分布失败:', error)
    ElMessage.error('分析失败：' + error.message)
  }
  console.log('analyzePopulationDistribution函数执行结束')
}

// 检测点是否在圆形内（使用球面距离）
const isPointInCircle = (pointLat, pointLng, centerLat, centerLng, radius) => {
  return calculateDistance(centerLat, centerLng, pointLat, pointLng) <= radius
}

// 检测多边形是否与圆相交
const isPolygonIntersectsCircle = (geom, centerLat, centerLng, radius) => {
  let polygons = []
  
  if (geom.type === 'Polygon') {
    polygons = geom.coordinates
  } else if (geom.type === 'MultiPolygon') {
    polygons = geom.coordinates.flat()
  } else {
    return false
  }
  
  for (const ring of polygons) {
    for (const coord of ring) {
      // 检查多边形的每个顶点是否在圆内
      const [lng, lat] = coord
      if (isPointInCircle(lat, lng, centerLat, centerLng, radius)) {
        return true
      }
    }
    
    // 检查圆心是否在多边形内（射线法）
    if (isPointInPolygon(centerLng, centerLat, ring)) {
      return true
    }
  }
  
  // 检查多边形边是否与圆相交
  for (const ring of polygons) {
    for (let i = 0; i < ring.length - 1; i++) {
      const [lng1, lat1] = ring[i]
      const [lng2, lat2] = ring[i + 1]
      if (isLineIntersectsCircle(lat1, lng1, lat2, lng2, centerLat, centerLng, radius)) {
        return true
      }
    }
  }
  
  return false
}

// 检测圆心是否在多边形内（射线法）
const isPointInPolygon = (x, y, ring) => {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) {
      inside = !inside
    }
  }
  return inside
}

// 检测线段是否与圆相交
const isLineIntersectsCircle = (lat1, lng1, lat2, lng2, centerLat, centerLng, radius) => {
  // Haversine距离函数内联
  const dist = (p1lat, p1lng, p2lat, p2lng) => {
    const R = 6371000
    const dLat = (p2lat - p1lat) * Math.PI / 180
    const dLng = (p2lng - p1lng) * Math.PI / 180
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(p1lat * Math.PI / 180) * Math.cos(p2lat * Math.PI / 180) *
              Math.sin(dLng / 2) * Math.sin(dLng / 2)
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  }
  
  // 检查线段两个端点是否在圆内
  if (dist(lat1, lng1, centerLat, centerLng) <= radius) return true
  if (dist(lat2, lng2, centerLat, centerLng) <= radius) return true
  
  // 检查线段是否穿过圆的边界
  const d = dist(lat1, lng1, lat2, lng2)
  if (d === 0) return false
  
  // 计算线段到圆心的最近点
  const t = Math.max(0, Math.min(1, 
    ((centerLat - lat1) * (lat2 - lat1) + (centerLng - lng1) * (lng2 - lng1)) / 
    (Math.pow(lat2 - lat1, 2) + Math.pow(lng2 - lng1, 2))
  ))
  const closestLat = lat1 + t * (lat2 - lat1)
  const closestLng = lng1 + t * (lng2 - lng1)
  
  return dist(closestLat, closestLng, centerLat, centerLng) <= radius
}

// 关闭分析对话框（同时关闭圆形设置对话框）
const closeAnalysisDialog = () => {
  circleAnalysisVisible.value = false
  circleDialogVisible.value = false
}

// 在地图上显示分析圆形和门店
const showCircleOnMap = () => {
  if (!map || !circleAnalysisParams.center || !circleAnalysisParams.radius) return

  // 关闭对话框
  circleAnalysisVisible.value = false

  // 清除之前的分析图层
  if (analysisCircleLayer) {
    map.removeLayer(analysisCircleLayer)
  }
  analysisCircleLayer = new L.LayerGroup()
  analysisCircleLayer.addTo(map)

  // 绘制所有半径圆
  const radii = circleAnalysisParams.radii || [circleAnalysisParams.radius]
  radii.forEach((r, idx) => {
    const circle = L.circle([circleAnalysisParams.center.lat, circleAnalysisParams.center.lng], {
      radius: r,
      color: '#f56c6c',
      fillColor: '#f56c6c',
      fillOpacity: 0.1 + idx * 0.05,
      weight: 2
    })
    circle.bindTooltip(`半径${r >= 1000 ? (r / 1000) + 'km' : r + 'm'}`, { sticky: true })
    analysisCircleLayer.addLayer(circle)
  })

  // 绘制圆心标记
  const centerMarker = L.marker([circleAnalysisParams.center.lat, circleAnalysisParams.center.lng], {
    icon: L.divIcon({
      className: '',
      html: `<div style="background:#fff;color:#f56c6c;width:14px;height:14px;border:2px solid #f56c6c;border-radius:50%;box-shadow:0 0 4px rgba(0,0,0,0.3);"></div>`,
      iconSize: [14, 14],
      iconAnchor: [7, 7]
    })
  })
  analysisCircleLayer.addLayer(centerMarker)

  // 如果"我的门店"图层已开启，则不重复显示（避免标记重叠）
  const showMyStores = !showBusinessLayer.value
  
  // 添加圆形内的我的门店标记（如果图层未开启则显示）
  if (showMyStores) {
    circleAnalysisData.myStoresFull.forEach((store, index) => {
      // 优先使用品牌图标，否则使用当前图标样式
      const brandIconUrl = brandIconMap.value[store.brand]
      const icon = brandIconUrl 
        ? createBrandImageIcon(brandIconUrl, false, null, null, store.brand) 
        : createCustomIcon(getStatusColor(store.store_type), currentMarkerStyle.value)
      const marker = L.marker([store.latitude, store.longitude], { icon })
      marker.bindPopup(`<b>${store.name}</b><br>品牌: ${store.brand || '-'}<br>距圆心: ${store.distance < 1000 ? `${store.distance.toFixed(0)}米` : `${(store.distance / 1000).toFixed(2)}公里`}`)
      analysisCircleLayer.addLayer(marker)
    })
  }

  // 添加圆形内的竞品门店标记
  const competitorBrandColors = {
    '大米先生': '#e6a23c',
    '谷田稻香': '#f56c6c',
    '吉野家': '#409eff',
    '老乡鸡': '#67c23a',
    '米村拌饭': '#9c27b0',
    '其他': '#ff9800'
  }
  const getCompBrandColor = (brand) => {
    if (!brand) return competitorBrandColors['其他']
    for (const key in competitorBrandColors) {
      if (brand.includes(key) || key.includes(brand)) {
        return competitorBrandColors[key]
      }
    }
    return competitorBrandColors['其他']
  }

  circleAnalysisData.competitorStoresFull.forEach((store) => {
    const brandColor = getCompBrandColor(store.brand)
    // 优先使用品牌图标，否则使用颜色圆点图标
    const brandIconUrl = brandIconMap.value[store.brand]
    const icon = brandIconUrl ? createBrandImageIcon(brandIconUrl, false, null, null, store.brand) : createSvgIcon(brandColor, 'dot', 1.2)
    const marker = L.marker([store.latitude, store.longitude], { icon })
    marker.bindPopup(`<b>${store.name}</b><br>品牌: ${store.brand || '-'}<br>距圆心: ${store.distance < 1000 ? `${store.distance.toFixed(0)}米` : `${(store.distance / 1000).toFixed(2)}公里`}`)
    analysisCircleLayer.addLayer(marker)
  })

  // 调整视图以包含所有元素（根据是否显示我的门店来决定）
  const myStorePoints = showMyStores 
    ? circleAnalysisData.myStoresFull.map(s => [s.latitude, s.longitude])
    : []
  const allPoints = [
    [circleAnalysisParams.center.lat, circleAnalysisParams.center.lng],
    ...myStorePoints,
    ...circleAnalysisData.competitorStoresFull.map(s => [s.latitude, s.longitude])
  ]
  if (allPoints.length > 1) {
    map.fitBounds(L.latLngBounds(allPoints), { padding: [50, 50] })
  } else {
    map.setView([circleAnalysisParams.center.lat, circleAnalysisParams.center.lng], 14)
  }

  ElMessage.success('已在地图上显示分析结果')
}

// 清除地图上的分析圆形、圆心与门店标记
const clearCircleAnalysisOnMap = () => {
  if (!map) return
  if (analysisCircleLayer) {
    try { map.removeLayer(analysisCircleLayer) } catch(e) {}
    analysisCircleLayer = null
  }
  circleAnalysisVisible.value = false
  circleDialogVisible.value = false
  ElMessage.success('已清除地图上的分析圆形与标记')
}

// 图标样式选项
const markerStyleOptions = [
  { value: 'store', label: '店铺', icon: '🏪' },
  { value: 'pin', label: '图钉', icon: '📍' },
  { value: 'dot', label: '圆点', icon: '🔵' },
  { value: 'diamond', label: '菱形', icon: '🔷' },
  { value: 'flag', label: '旗帜', icon: '🚩' },
  { value: 'star', label: '星形', icon: '⭐' }
]

// 地址搜索结果
const searchResults = ref([])
let searchMarkersLayer = null  // 地址搜索结果标记图层

// 当前城市名称
const currentCityName = ref('')

// 点位表单 - 门店管理
const markerForm = reactive({
  // 基础信息
  store_code: '',
  brand: '',
  name: '',
  store_type: '',
  // 地址信息
  city: '',
  district: '',
  area_manager: '',
  phone1: '',
  store_manager: '',
  phone2: '',
  address: '',
  // 经营信息
  open_date: '',
  business_hours: '',
  store_area: null,
  seats: null,
  frontage: null,
  store_category: '',
  store_status: '',
  mall_type: '',
  trade_area_type: '',
  description: '',
  // 系统字段
  latitude: 0,
  longitude: 0,
  status: '正常'
})

const markerRules = {
  name: [{ required: true, message: '请输入门店名称', trigger: 'blur' }],
  store_type: [{ required: true, message: '请选择门店类型', trigger: 'change' }]
}

// 底图瓦片配置
const baseMapTiles = {
  vec: {
    url: 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=7&x={x}&y={y}&z={z}',
    subdomains: [1, 2, 3, 4]
  },
  img: {
    url: 'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
    subdomains: [1, 2, 3, 4]
  },
  tencent: {
    url: 'https://rt{s}.map.gtimg.com/realtimerender?z={z}&x={x}&y={y}&type=vector&style=0',
    subdomains: ['0', '1', '2', '3']
  }
}

// 腾讯地图专用TileLayer（处理Y轴转换：TMS坐标系 y = 2^z - 1 - leaflet_y）
L.TencentTileLayer = L.TileLayer.extend({
  getTileUrl: function(tilePoint) {
    const z = tilePoint.z
    const x = tilePoint.x
    const y = Math.pow(2, z) - 1 - tilePoint.y
    const s = this._getSubdomain(tilePoint)
    const url = this._url
      .replace('{s}', s)
      .replace('{z}', z)
      .replace('{x}', x)
      .replace('{y}', y)
    return url
  }
})

L.tencentTileLayer = function(url, options) {
  return new L.TencentTileLayer(url, options)
}

// 默认位置（北京）
const DEFAULT_LAT = 39.9042
const DEFAULT_LNG = 116.4074
const DEFAULT_CITY = '北京市'

// 获取IP位置 - 通过后端接口（避免浏览器混合内容限制）
// PC端固定场所使用，localStorage 缓存30天，避免每次登录都定位
const IP_LOC_CACHE_KEY = '__ip_location'
const IP_LOC_CACHE_TTL = 30 * 24 * 60 * 60 * 1000 // 30天

const getLocationByIP = async () => {
  // 长期缓存：30天内不重复请求定位（使用场所固定）
  try {
    const cached = localStorage.getItem(IP_LOC_CACHE_KEY)
    if (cached) {
      const parsed = JSON.parse(cached)
      if (parsed.lat && parsed.lng && parsed.expireAt > Date.now()) {
        console.log('[IP定位] 使用长期缓存:', parsed.city)
        return parsed
      }
    }
  } catch (_) {}

  try {
    // 通过后端 /api/geocode/ip-location 获取位置
    // 后端会调用 HTTP 版本的 ip-api.com，不受浏览器 HTTPS 限制
    // v1.13.281：该路由已挂 authenticate（原先裸调服务端高德 key）⇒ 这里必须自带 token
    const response = await fetch('/api/geocode/ip-location', {
      headers: { 'Authorization': 'Bearer ' + (sessionStorage.getItem('token') || '') }
    })
    const data = await response.json()
    
    if (data.success && data.lat && data.lng) {
      console.log('[IP定位] 成功，位置:', data.city, '坐标:', data.lat, data.lng)
      const result = {
        lat: data.lat,
        lng: data.lng,
        city: data.city || DEFAULT_CITY,
        expireAt: Date.now() + IP_LOC_CACHE_TTL
      }
      // 写入长期缓存（30天）
      localStorage.setItem(IP_LOC_CACHE_KEY, JSON.stringify(result))
      return result
    } else {
      console.log('[IP定位] 后端返回失败:', data.message)
    }
  } catch (error) {
    console.log('[IP定位] 后端接口失败:', error.message)
  }
  
  console.log('[IP定位] 失败，使用默认位置')
  return null
}

// 浏览器定位（HTML5 Geolocation，更精准）
const getLocationByBrowser = () => {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve(null)
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords
        console.log('[浏览器定位] 成功:', latitude, longitude)
        resolve({ lat: latitude, lng: longitude, city: '' })
      },
      () => {
        console.log('[浏览器定位] 被拒绝或失败')
        resolve(null)
      },
      { timeout: 5000, enableHighAccuracy: false }
    )
  })
}

// 初始化地图
const initMap = async () => {
  // v1.13.103 H2：IP 定位不再无条件串行阻塞首屏——给 1.5s 上限：
  // 命中 30 天缓存（通常 <50ms）→ 地图直接以 IP 城市为中心创建；
  // 无缓存且后端慢 → 1.5s 后照常以默认中心建图（不白屏干等），
  // 后端返回后写入 localStorage，下次进入即命中缓存
  const IP_WAIT_MS = 1500
  const ipLocation = await Promise.race([
    getLocationByIP(),
    new Promise((resolve) => { setTimeout(() => resolve(null), IP_WAIT_MS) })
  ])

  // 初始中心：IP定位坐标（无缓存时后端可能耗时，但比浏览器定位快）
  const centerLat = ipLocation ? ipLocation.lat : DEFAULT_LAT
  const centerLng = ipLocation ? ipLocation.lng : DEFAULT_LNG
  const currentCity = ipLocation ? ipLocation.city : DEFAULT_CITY

  // 更新城市显示
  currentCityName.value = currentCity

  // 主地图 - 使用简化的投影（适合国内地图）
  // 高德/腾讯/影像地图都使用GCJ-02坐标系
  // 检查 DOM 容器是否存在（组件可能已卸载）
  const mapContainer = document.getElementById('map')
  if (!mapContainer) {
    console.warn('[MapView] #map 容器不存在，跳过地图初始化')
    return
  }
  map = L.map('map', {
    center: [centerLat, centerLng],
    zoom: 12,
    zoomControl: false,
    // 关键：设置适合中国地图的坐标系统
    zoomSnap: 0.5,
    worldCopyJump: false
  })

  // 加载底图
  loadBaseMap()

  // 浏览器定位（后台执行，不阻塞地图初始化；授权后自动平移地图到精确位置）
  getLocationByBrowser().then((browserLocation) => {
    if (browserLocation && map) {
      map.setView([browserLocation.lat, browserLocation.lng], Math.max(map.getZoom(), 12))
      console.log('[浏览器定位] 地图已平移到精确位置')
    }
  })

  // 初始化绘制层
  drawnItems = new L.FeatureGroup()
  map.addLayer(drawnItems)

  // 鼠标移动显示坐标（M3 v1.13.107：节流 ~100ms）
  // 原实现每次 mousemove（~60 次/秒）都写 currentCoords 触发 Vue 重渲染，拖拽时明显掉帧；
  // 坐标显示对 100ms 节流无感知。
  let lastCoordTs = 0
  map.on('mousemove', (e) => {
    const now = performance.now()
    if (now - lastCoordTs < 100) return
    lastCoordTs = now
    currentCoords.value = e.latlng
  })

  // L1（v1.13.109）：人口网格标签低 zoom 隐藏
  // 标签是数千个 HTML divIcon，低 zoom 时互相重叠、无参考价值，却持续参与布局/绘制；
  // 给地图容器切一个 CSS 类（O(1)）即可批量隐藏，zoom 回升后立即恢复，无需重建图层。
  const POP_LABEL_MIN_ZOOM = 12
  const updatePopLabelVisibility = () => {
    if (!map || !map.getContainer) return
    const el = map.getContainer()
    if (!el) return
    el.classList.toggle('pop-labels-hidden', map.getZoom() < POP_LABEL_MIN_ZOOM)
  }
  map.on('zoomend', updatePopLabelVisibility)
  updatePopLabelVisibility()
  // v1.13.300：组件重挂载后恢复「用户手动隐藏标签」的状态（容器类会被复用，需重新落一次）
  applyPopLabelVisibility()

      // 地图点击事件（在map创建完成后立即绑定，避免async竞态问题）
  map.on('click', handleMapClick)
  // 地图右键菜单：document 捕获阶段监听（捕获先于任何 stopPropagation 执行，
  // 彻底规避 Leaflet 内部元素对 contextmenu 的 stopPropagation 拦截）
  const mapContainerEl = map.getContainer()

  // v1.13.184：Leaflet 动态 HTML（门店弹窗 7 按钮 / 测量标签 ❌）的统一事件委托落点。
  // 见 onLeafletHtmlClick() 头部的铁律说明 —— 动态 HTML 一律输出 data-* 属性，禁止内联 on*。
  // 容器元素会被复用（map.remove() 只清空子节点，不销毁容器本身），
  // 故用标记位防重复绑定，否则组件二次挂载会把同一个 click 双触发。
  if (!mapContainerEl.__r4bLeafletDelegated) {
    mapContainerEl.__r4bLeafletDelegated = true
    mapContainerEl.addEventListener('click', onLeafletHtmlClick)
  }

  const onMapContextMenu = (ev) => {
    // 只响应地图区域内的右键（含地图内部 panes/marker）
    if (!mapContainerEl.contains(ev.target) && ev.target !== mapContainerEl) return
    ev.preventDefault()
    ev.stopPropagation()
    // 用 clientX/Y 减去容器左上角，精确换算容器内坐标（不依赖 offsetX，避免子元素偏移误差）
    const rect = mapContainerEl.getBoundingClientRect()
    contextMenu.latlng = map.containerPointToLatLng([ev.clientX - rect.left, ev.clientY - rect.top])
    // 菜单 fixed 定位（相对浏览器窗口），直接用 clientX/clientY
    let x = ev.clientX
    let y = ev.clientY
    // 边界修正：菜单宽约 140px 高约 170px
    const winW = window.innerWidth
    const winH = window.innerHeight
    if (x + 145 > winW) x = winW - 150
    if (y + 180 > winH) y = winH - 185
    contextMenu.x = x
    contextMenu.y = y
    contextMenu.visible = true
  }
  document.addEventListener('contextmenu', onMapContextMenu, true)
  onMapContextMenuRef = onMapContextMenu
  // 点击地图任意处隐藏右键菜单（用 click 而非 mousedown，避免右键自身触发）
  map.on('click', hideContextMenu)
  // 双击通过两次click间隔自己判断（Leaflet的dblclick事件不可靠）

  // 地图加载完成后修正尺寸（解决容器隐藏后显示的定位问题）
  setTimeout(() => {
    if (map) map.invalidateSize({ pan: false })
  }, 100)

  // v1.13.193：恢复「显示品牌」图层勾选（按 userId 命名，纯本地同步读、无网络）。
  // 必须放在拉数据之前，否则品牌门店会先按「全部」渲染再跳变。
  brandStoreStore.initLayerBrands()

  // 【性能优化】首屏只 await「必需」的请求（v1.13.365）
  //
  // 购物中心（7208 条 / 485KB / 实测 3.3s）原在此处 await，是首屏最大的一笔；
  // 但它**不参与任何分析链路** —— 不进 aiContext、不进圆分析、不进竞争强度，
  // 只用于图层渲染与筛选下拉 ⇒ 挪到 loadMarkers 之后后台拉，首屏不再等它。
  //
  // 🔴🔴 竞品与品牌门店**必须留在这个 await 里**，⛔ 别图省事一起摘出去：
  //   MapView 有 20 余处在「图层开关打开之前」就读它们 ——
  //   aiContext.competitors_count 直接送 AI 选址（:2008）、圆分析竞争强度（:3259）、
  //   机会品牌与竞争雷达的品牌选项（:2201/:2553）、竞争强度与网点优化推演（:8775 起）、
  //   竞品/品牌门店的筛选下拉（:10441 起）。
  //   数据未到时读到空数组**不是空态**，而是「周边无竞品」「圈内 0 家竞品」这种
  //   **反向业务结论** —— 比慢几秒严重得多。守卫 mapFirstPaintPrefetchGuard.test.js
  //   把这条顺序钉死了。
  await Promise.all([
    markerStore.fetchMarkers(),
    competitorStore.fetchCompetitors(),
    brandStoreStore.fetchBrandStores(),
    brandIconStore.fetchBrandIcons()
  ])

  // 只渲染我的门店（默认可见），其余图层懒加载
  await loadMarkers(true)  // true = 跳过 fetch（数据已并行拉取）
  // 竞品、品牌门店、购物中心由用户切换开关时懒加载

  // 如果初始状态是聚合模式，需要构建聚合图层
  if (showCluster.value) {
    buildAllStoreCluster()
  }

  // v1.13.365：购物中心数据后台补齐（刻意不 await）。
  // 到货后只有两种情况需要就地重建：①用户在这一两秒内已经把图层开关打开；
  // ②处于聚合模式（统一聚合把三类点画在一起）。否则什么都不做 ——
  // 图层开关的 watch 会在打开时按需渲染（见下方 showShoppingCenterLayer 的 watch）。
  shoppingCenterStore.fetchShoppingCenters().then(() => {
    // 图层已建好（用户在这一两秒内就切了开关，走的是下方 watch 那条路）⇒ 就地补显隐，
    // 该函数末尾会连带重建聚合。
    // 否则若处于聚合模式，购物中心的点也进了统一聚合 ⇒ 需要重建。
    if (showShoppingCenterLayer.value && shoppingCenterLayer) updateShoppingCenterDisplay()
    else if (showCluster.value) buildAllStoreCluster()
  }).catch(() => {
    // 兜底防止 unhandled rejection：目前 _fetchShoppingCenters 自己吞异常并回落成空数组，
    // 但这条链是 fire-and-forget，将来那儿一改就会变成控制台红字。
  })

  // 我的叠加图（v1.13.538）：本人私有图层，后台拉取后同步到地图（不阻塞首屏）
  overlayStore.fetchOverlays().then(() => { syncOverlayLayers() })
}

// 地址搜索（使用高德地图API，支持模糊检索）
const searchTimerRef = ref(null)

/**
 * 检索结果排序：**当前视野内的优先**（v1.13.286）
 *
 * 背景：高德/腾讯的建议接口都是全国范围的，用户在「上海」搜「人民广场」时，
 * 排在前面的可能是别的城市的同名地点，一选中地图就跳到外地去了。
 *
 * 为什么不按「城市」判：城市边界数据不在前端，服务端 /suggest 也只回 district（区）
 * 不回 city。而「当前视野」在选址场景里本来就是「当前城市」的更准确等价物 ——
 * 用户看着哪片区域，就想在那片区域里找。
 *
 * 排序规则：视野内 → 视野外；同组内按到地图中心的距离，仍相同则保持原顺序（稳定）。
 * 视野内一个都没有（如在上海搜「天安门」）⇒ 保持接口原顺序 ⇒ 自然会跳到有结果的城市。
 */
const rankResultsByCurrentView = (results) => {
  if (!map || !Array.isArray(results) || results.length < 2) {
    return { ranked: results, inViewCount: 0 }
  }
  let bounds, center
  try {
    bounds = map.getBounds()
    center = map.getCenter()
  } catch (e) {
    return { ranked: results, inViewCount: 0 }
  }
  const cosLat = Math.cos((center.lat * Math.PI) / 180)
  const items = results.map((r, i) => {
    const lat = parseFloat(r.lat)
    const lon = parseFloat(r.lon)
    const valid = !Number.isNaN(lat) && !Number.isNaN(lon)
    const inView = valid && bounds.contains([lat, lon])
    // 粗略的「度距离」，只用于同一个视野分组内排序，不需要换算成米
    const dist = valid ? (lat - center.lat) ** 2 + ((lon - center.lng) * cosLat) ** 2 : Infinity
    return { r, inView, dist, i }
  })
  const inViewCount = items.filter((x) => x.inView).length
  // 🔴 v1.13.287 修：视野内**一个都没有**时，必须保持上游顺序，不许按距离重排。
  //   实测反例：在上海搜「天安门」，高德/腾讯已经把北京天安门排在第一位，
  //   但按「到地图中心距离」重排后，江阴的「华西公园-天安门」、厦门的「同安影视城-天安门」
  //   这两个仿建景点（更近）会顶到最前 —— 地图随即跳到无锡，把上游的城市优先彻底覆盖掉。
  //   只有当有结果落在当前视野里时，才有资格把它们提上来（同组内再按距离）。
  if (inViewCount === 0) return { ranked: results, inViewCount: 0 }

  items.sort((a, b) => {
    if (a.inView !== b.inView) return a.inView ? -1 : 1
    if (a.dist !== b.dist) return a.dist - b.dist
    return a.i - b.i
  })
  return { ranked: items.map((x) => x.r), inViewCount }
}

/**
 * 决定「把地图缩放到前几条结果」（v1.13.286）
 *
 * 视野内有命中 ⇒ 只框这批（用户就在这座城市，不要出城）。
 * 视野内一个都没有（如在上海搜「天安门」）⇒ 框「首个结果周边 0.5°（≈50km）」的同类结果。
 * ⚠️ 这一步不能省：直接把所有结果 fitBounds，北京+上海会被一起框进去 ⇒ 缩成全国视图，
 *    既看不清也违背「跳到有结果的城市」的初衷。
 */
/**
 * 取「当前地图中心所在城市」（v1.13.287）
 *
 * 为什么要城市名：服务端 /suggest 用 city 做「优先但不限定」的偏置，
 * 这是实测下来唯一既能让「上海搜寿司郎」出上海门店、又不会让「上海搜天安门」
 * 只出「天安中心/天安广场」这种同名小店的参数（citylimit=true 会误杀连锁 POI）。
 *
 * 成本：只有**搜索时**才调，且前端按 0.02°（≈2km）网格缓存，后端另有 24h 缓存。
 * ⛔ 反查失败就当没有城市（退化成纯距离偏置），绝不阻断搜索。
 */
let cityLookupCache = { key: '', city: '' }
const lookupCityName = async (center) => {
  if (!center) return ''
  const key = center.lng.toFixed(2) + ',' + center.lat.toFixed(2)
  if (cityLookupCache.key === key) return cityLookupCache.city
  try {
    const res = await fetch(`/api/geocode/regeo?lng=${center.lng.toFixed(6)}&lat=${center.lat.toFixed(6)}`, {
      headers: { 'Authorization': 'Bearer ' + (sessionStorage.getItem('token') || '') }
    })
    const d = await res.json()
    const city = d && d.success && d.city ? String(d.city) : ''
    cityLookupCache = { key, city }
    return city
  } catch (e) {
    cityLookupCache = { key, city: '' }
    return ''
  }
}
const searchAddress = async (keyword) => {
  if (!keyword || !keyword.trim()) {
    searchResults.value = []
    clearSearchMarkers()
    return
  }

  // 清除之前的定时器，实现防抖
  if (searchTimerRef.value) {
    clearTimeout(searchTimerRef.value)
    cleanupResources.timers.delete(searchTimerRef.value)
  }

  searchTimerRef.value = createSafeTimeout(async () => {
    try {
      const kw = keyword.trim()
      // 使用后端搜索建议API
      // v1.13.281：该路由已挂 authenticate ⇒ 裸 fetch 必须自带 token
      // v1.13.287：带上当前地图中心做「就近偏置」。🔴 这一步不能省 ——
      //   服务端不做偏置时高德按全国相关度返回，在上海搜「寿司郎」给的是
      //   北京/武汉/深圳/宁波的门店，**一条本城都没有**，前端再怎么排序也排不出来。
      const center = map ? map.getCenter() : null
      const qs = new URLSearchParams({ keyword: kw })
      if (center) {
        qs.set('lng', center.lng.toFixed(6))
        qs.set('lat', center.lat.toFixed(6))
      }
      // 城市优先：上海搜「寿司郎」必须出上海门店（纯距离偏置会给出宁波等外地店，
      // 而纯全国相关度排序一条本城的都没有）。反查失败则不传 city，退化为就近偏置。
      const cityName = await lookupCityName(center)
      if (cityName) qs.set('city', cityName)
      const response = await fetch(`/api/geocode/suggest?${qs.toString()}`, {
        headers: { 'Authorization': 'Bearer ' + (sessionStorage.getItem('token') || '') }
      })
      const data = await response.json()
      if (data.success && data.results && data.results.length > 0) {
        // v1.13.286：当前视野内的结果排前面（否则搜同名词会被带到外地城市）
        const { ranked, inViewCount } = rankResultsByCurrentView(data.results)
        searchResults.value = ranked
        // 缩放：视野内有命中 → 只框这一批（不出城）；全在视野外 → 落到首个结果（城市级）。
        // ⛔ 不能把所有结果一起 fitBounds，否则搜「天安门」会把北京+福建+上海一起框成全国视图。
        drawSearchMarkers(ranked, inViewCount)
      } else {
        searchResults.value = []
        clearSearchMarkers()
      }
    } catch (error) {
      console.error('搜索错误:', error)
      searchResults.value = []
      clearSearchMarkers()
    }
  }, 300) // 300ms 防抖
}

// 在地图上绘制搜索结果标记
// inViewCount：前 N 条是「当前视野内」的结果（v1.13.286）。有视野内结果时，
// 只把这一批缩放进视野 —— 否则搜「人民广场」会把北京的同名点也算进 bounds，地图被拉成全国视图。
const drawSearchMarkers = (results, inViewCount = 0) => {
  clearSearchMarkers()
  // 清除旧的高亮标记
  if (window._searchHighlightMarker && map) {
    map.removeLayer(window._searchHighlightMarker)
    window._searchHighlightMarker = null
  }
  if (!map || !results || results.length === 0) return

  searchMarkersLayer = L.featureGroup().addTo(map)

  results.forEach((result, idx) => {
    if (!result.lat || !result.lon) return
    const lat = parseFloat(result.lat)
    const lon = parseFloat(result.lon)
    if (isNaN(lat) || isNaN(lon)) return

    const marker = L.marker([lat, lon], {
      title: result.name || result.display_name || '',
      icon: L.divIcon({
        className: 'search-result-marker',
        html: `<div style="
          width:28px;height:28px;border-radius:50%;
          background:#409eff;color:#fff;
          display:flex;align-items:center;justify-content:center;
          font-size:12px;font-weight:bold;
          box-shadow:0 2px 6px rgba(64,158,255,0.4);
          border:2px solid #fff;
          cursor:pointer;
        ">${idx + 1}</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      })
    })
      .bindTooltip(result.name || result.display_name || '', {
        direction: 'top',
        offset: [0, -14],
        className: 'search-tooltip'
      })
      .on('click', () => {
        goToLocation(result)
      })

    searchMarkersLayer.addLayer(marker)
  })

  // 缩放策略（v1.13.287 定稿）：
  //   ① 有结果落在当前视野里 ⇒ 只框这一批（用户就在这儿找，别把镜头拉走）；
  //   ② 结果全在视野外 ⇒ 直接落到**第一个结果**（z13 城市级）。
  // 🔴 绝不能「框全部结果」：搜「天安门」时结果散在北京/福建/上海，框全部会缩成全国视图
  //    （实测两次），既看不清也违背「跳到有结果的城市」。
  if (results.length > 0) {
    try {
      if (inViewCount > 0) {
        const focusLayer = L.featureGroup()
        let added = 0
        searchMarkersLayer.eachLayer((layer) => {
          if (added < inViewCount) {
            focusLayer.addLayer(layer)
            added += 1
          }
        })
        const bounds = (focusLayer.getLayers().length ? focusLayer : searchMarkersLayer).getBounds()
        if (bounds && bounds.isValid()) {
          map.fitBounds(bounds, { padding: [60, 60], maxZoom: 15 })
        }
      } else {
        const first = results.find((r) => !Number.isNaN(parseFloat(r.lat)) && !Number.isNaN(parseFloat(r.lon)))
        if (first) map.setView([parseFloat(first.lat), parseFloat(first.lon)], 13)
      }
    } catch (_) {}
  }
}

// 清除搜索结果标记
// 🔴 v1.13.286：同时移除「红色定位标签」（window._searchHighlightMarker）。
//   原来只清图层 ⇒ 点输入框右侧 ✕ 清空列表后，地图上那个标签还留着，用户以为没清干净。
//   注意 drawSearchMarkers 开头也会调本函数 ⇒ 换关键词时旧标签一并消失，属预期。
const clearSearchMarkers = () => {
  if (searchMarkersLayer && map) {
    map.removeLayer(searchMarkersLayer)
    searchMarkersLayer = null
  }
  if (window._searchHighlightMarker && map) {
    map.removeLayer(window._searchHighlightMarker)
    window._searchHighlightMarker = null
  }
}

// 回车键直接跳转到第一个结果
const handleEnterSearch = () => {
  if (searchResults.value.length > 0) {
    goToLocation(searchResults.value[0])
  }
}

// 跳转到搜索位置（高亮目标标记）
const goToLocation = (result) => {
  if (map && result.lat && result.lon) {
    map.setView([parseFloat(result.lat), parseFloat(result.lon)], 16)
    // 在目标位置添加高亮标记（始终显示，不自动移除）
    const marker = L.marker([parseFloat(result.lat), parseFloat(result.lon)], {
      icon: L.divIcon({
        className: 'search-highlight-marker',
        html: '<div style="background:#f56c6c;color:white;padding:6px 12px;border-radius:6px;font-size:13px;font-weight:600;box-shadow:0 3px 10px rgba(245,108,108,0.5);border:2px solid #fff;white-space:nowrap;">📍 ' + (result.name || result.display_name || '搜索结果') + '</div>',
        iconSize: ['auto', 34],
        iconAnchor: ['auto', 17]
      })
    }).addTo(map)
    // map操作不移除，搜索了新地点后自动覆盖
    window._searchHighlightMarker = marker
    sceneDone.siteLocate = true   // v1.13.260 单店评估第1步：地址搜索成功定位
  }
}

// 缩放控制
const zoomIn = () => {
  if (map) map.zoomIn()
}

const zoomOut = () => {
  if (map) map.zoomOut()
}

// 加载底图
const loadBaseMap = () => {
  if (!map) return
  try {
    if (tileLayer) {
      map.removeLayer(tileLayer)
    }
    const config = baseMapTiles[baseMapType.value]
    
    // 腾讯地图使用自定义TileLayer处理Y轴转换
    // 高德地图添加className用于CSS灰度处理
    const tileClassName = baseMapType.value === 'vec' ? 'gaode-gray-tiles' : ''
    if (baseMapType.value === 'tencent') {
      tileLayer = L.tencentTileLayer(config.url, {
        subdomains: config.subdomains,
        maxZoom: 18,
        minZoom: 3,
        className: tileClassName
      })
    } else {
      tileLayer = L.tileLayer(config.url, {
        subdomains: config.subdomains,
        maxZoom: 18,
        minZoom: 3,
        className: tileClassName
      })
    }
    map.addLayer(tileLayer)
    
    // 底图切换后修正地图尺寸
    setTimeout(() => {
      if (map) map.invalidateSize({ pan: false })
    }, 100)
  } catch (e) {
    console.error('[loadBaseMap] 加载底图失败:', e)
  }
}

// 监控底图切换
watch(baseMapType, loadBaseMap)

/**
 * 按当前显示模式创建点位图层宿主（v1.13.454）
 *
 * · 全显示模式（`showAllPoints`）：一律 `L.layerGroup()` —— 逐点渲染，点了就看得见。
 * · 聚合模式：沿用原有自适应策略 —— `count > 500` 才聚合；少量点本来就该逐点，
 *   聚成气泡反而多一次点击才能看到是哪家店。
 *
 * 🔴 为什么把阈值策略收进一个函数：原先是 **6 处**各写一遍
 *    `dataToShow.length > 500 ? cluster : layerGroup`。加「全显示」若逐处改，
 *    必然漏掉一两处，症状是「切了全显示，某个图层还是气泡」——而且只在特定开关组合下复现，
 *    极难排查。⛔ 以后新增点位图层也必须走本函数，不要再就地写三元表达式。
 *
 * @param {number} count 该图层本次要渲染的点数
 * @returns {L.LayerGroup|L.MarkerClusterGroup}
 */
function createPointLayerHost(count) {
  if (showAllPoints.value) return L.layerGroup()
  return count > 500
    ? L.markerClusterGroup({ chunkedLoading: true, spiderfyOnMaxZoom: true, showCoverageOnHover: false, maxClusterRadius: 50 })
    : L.layerGroup()
}

/**
 * 「我的门店」图层的宿主（v1.13.456）
 *
 * 🔴 与 `createPointLayerHost` 的关键区别：**不看点数，聚合模式下无条件聚合**。
 *    · 本图层从 v1.13.103 起就是无条件 cluster（原 1904 家逐点渲染卡顿才改的），
 *      「>500 才聚合」那条自适应只适用于竞品 / 品牌门店 / 购物中心（少量点时逐点更直观）。
 *    · 454 的 bug 正是把本图层也塞进了 `createPointLayerHost` ⇒ **≤500 家门店的账号**
 *      从「全显示」切回「聚合」时，宿主被建成 `L.layerGroup()` ⇒ 地图上不聚合，
 *      而刷新走 `loadMarkers` 又是无条件 cluster ⇒ 表现为「要刷新一次才聚合」。
 *    · `disableClusteringAtZoom: 17` 必须保留：首屏就是这个配置（17 级起逐点显示），
 *      换宿主时若丢掉它，切一次模式后高缩放下的行为就和首屏不一致。
 *
 * ⛔ 不要再把这段三元表达式抄回 `loadMarkers` / `reloadBusinessLayer`（曾经三处各写一遍）。
 */
function createBusinessLayerHost() {
  if (showAllPoints.value) return L.layerGroup()
  return L.markerClusterGroup({
    chunkedLoading: true,
    spiderfyOnMaxZoom: true,
    showCoverageOnHover: false,
    maxClusterRadius: 50,
    disableClusteringAtZoom: 17
  })
}

// 加载点位
const loadMarkers = async (skipFetch = false) => {
  // 确保地图已初始化
  if (!map) {
    console.log('[loadMarkers] 地图未初始化，跳过')
    return
  }
  
  console.log('=== loadMarkers 开始 ===')
  if (!skipFetch) {
    await markerStore.fetchMarkers()
  }
  console.log('门店数据:', markerStore.markers)

  // 清除原有图层
  if (businessLayer) {
    try { map.removeLayer(businessLayer) } catch(e) {}
  }
  if (heatmapLayer) {
    try { map.removeLayer(heatmapLayer) } catch(e) {}
  }

  // 根据 visibleIds 过滤可见数据
  const visibleIds = markerStore.visibleIds
  let dataToShow = (visibleIds === null || visibleIds === undefined)
    ? markerStore.markers
    : markerStore.markers.filter(m => visibleIds.includes(m.id))

  // 门店状态筛选（在营/候选/在营+候选/停业）——统一走 filterStoreByStatus（与网点优化一致）
  if (myStoreStatusFilter.value !== 'all') {
    dataToShow = dataToShow.filter(filterStoreByStatus)
  }

  // 创建点位图层（v1.13.103 H1：升级为 markerClusterGroup 聚合——
  // 原 L.layerGroup() 默认逐点渲染 1904 家门店，日常拖动地图卡顿；
  // 聚合配置对齐竞品/品牌图层（chunkedLoading 分帧 + spiderfy），
  // popup/拖拽编辑等原事件全部保留，拖拽需在单点展开（高 zoom）时操作）
  // v1.13.454：全显示模式改回 L.layerGroup()（用户显式选择才走这条路，见 showAllPoints 说明）
  // v1.13.456：改走 createBusinessLayerHost —— 「我的门店」聚合是无条件的，⛔ 不套 >500 阈值
  businessLayer = createBusinessLayerHost()
  myStoreMarkerMap = {}  // 重建时清空映射

  console.log('开始创建标记点, 数量:', dataToShow.length)

  dataToShow.forEach(markerData => {
    console.log('创建标记:', markerData.name, '坐标:', markerData.latitude, markerData.longitude)
    // 闭店门店图标变灰色
    const isClosed = isStoreClosed(markerData.store_status)
    // 候选门店（重点候选/一般候选）半透明虚线显示，便于与已开业区分
    const isCandidate = markerData.store_type === '重点候选' || markerData.store_type === '一般候选'
    const brandIconUrl = brandIconMap.value[markerData.brand]
    const icon = brandIconUrl
      ? createBrandImageIcon(brandIconUrl, isClosed, getStoreTypeBorderColor(markerData.store_type), null, markerData.brand)
      : createSvgIcon(isClosed ? '#909399' : getStoreTypeColor(markerData.store_type), currentMarkerStyle.value)
    icon.options.className = 'custom-svg-marker' + (isCandidate && !isClosed ? ' candidate-marker' : '')

    const marker = L.marker([markerData.latitude, markerData.longitude], {
      icon,
      draggable: !mapLocked.value
    })

    marker.bindPopup(getStorePopupHtml(markerData))

    // popup打开时检查是否有购买履历并更新显示
    addStorePopupHistoryCheck(marker, markerData.name)

    // popup打开时加载月度销售数据（本年累计 + 近12月趋势 + 坪效）
    marker.on('popupopen', () => { loadStoreSalesIntoPopup(markerData.id) })

    // 拖拽开始 - 阻止地图拖动
    marker.on('mousedown', (e) => {
      // 停止事件传播，防止触发地图拖动
      L.DomEvent.stopPropagation(e)
    })

    // 拖拽结束更新坐标
    marker.on('dragend', (e) => applyMarkerDrag({
      marker: e.target,
      row: markerData,
      confirmText: `确定要移动"${markerData.name}" 到新位置吗？`,
      okText: '坐标已更新',
      save: (lat, lng) => markerStore.updateMarker(markerData.id, { latitude: lat, longitude: lng })
    }))

    marker._storeId = markerData.id
    myStoreMarkerMap[markerData.id] = marker
    businessLayer.addLayer(marker)
  })

  // 热力图（经典样式：蓝→红）
  const heatmapData = dataToShow.map(m => [m.latitude, m.longitude, 1])
  heatmapLayer = L.heatLayer(heatmapData, { radius: 40, blur: 10, maxZoom: 17, max: 1.0, minOpacity: 0.5, gradient: { 0.2: '#0066ff', 0.4: '#00ddff', 0.6: '#44dd44', 0.8: '#ffcc00', 1.0: '#ff3300' } })

  // 根据显示模式添加图层
  updateLayerDisplay()

  // 确保竞品图层在门店图层下方（如果竞品图层已创建）
  if (competitorLayer && map.hasLayer(competitorLayer)) {
    updateCompetitorDisplay()
  }
}

// 构建所有门店统一聚合图层
const buildAllStoreCluster = () => {
  console.log('[聚合] buildAllStoreCluster 开始')
  console.log('[聚合] 当前选择: 我的门店=', showBusinessLayer.value, '竞品=', showCompetitorLayer.value, '品牌门店=', showBrandStoreLayer.value, '购物中心=', showShoppingCenterLayer.value)
  if (!map) return
  
  if (allStoreClusterGroup) {
    try { map.removeLayer(allStoreClusterGroup) } catch(e) {}
  }
  
  allStoreClusterGroup = L.markerClusterGroup({
    chunkedLoading: true,
    spiderfyOnMaxZoom: true,
    showCoverageOnHover: false
  })
  
  let totalCount = 0
  
  // 1. 我的门店（只有开关开启时才聚合）
  if (showBusinessLayer.value && markerStore.markers && markerStore.markers.length > 0) {
    const visibleIds = markerStore.visibleIds
    const data = (visibleIds && Array.isArray(visibleIds) && visibleIds.length > 0)
      ? markerStore.markers.filter(m => visibleIds.includes(m.id))
      : markerStore.markers
    console.log('[聚合] 我的门店:', data.length)
    data.forEach(m => {
      if (m.latitude && m.longitude) {
        const isClosed = isStoreClosed(m.store_status)
        const brandIconUrl = brandIconMap.value[m.brand]
        const icon = brandIconUrl ? createBrandImageIcon(brandIconUrl, isClosed, getStoreTypeBorderColor(m.store_type), null, m.brand) : createSvgIcon(isClosed ? '#909399' : getStoreTypeColor(m.store_type), 'dot', 1.2)
        const marker = L.marker([m.latitude, m.longitude], { icon })
        marker.bindPopup(`
          <div style="min-width: 200px; font-size: 13px;">
            <h4 style="margin: 0 0 6px 0; color: #333;">${m.brand || ''} ${m.name}</h4>
            <p style="margin: 3px 0;"><strong>类型:</strong> ${m.store_type || '-'}</p>
            <p style="margin: 3px 0;"><strong>门店状态:</strong> ${m.store_status || '-'}</p>
            <p style="margin: 3px 0;"><strong>商场类型:</strong> ${m.mall_type || '-'}</p>
            <p style="margin: 3px 0;"><strong>商圈类型:</strong> ${m.trade_area_type || '-'}</p>
            ${m.store_area ? `<p style="margin: 3px 0;"><strong>面积:</strong> ${m.store_area}㎡</p>` : ''}
            ${m.seats ? `<p style="margin: 3px 0;"><strong>座位:</strong> ${m.seats}个</p>` : ''}
          </div>
        `)
        allStoreClusterGroup.addLayer(marker)
        totalCount++
      }
    })
  }
  
  // 2. 竞品门店（只有开关开启时才聚合）
  if (showCompetitorLayer.value && competitorStore.activeCompetitors && competitorStore.activeCompetitors.length > 0) {
    const brandColors = { '大米先生': '#e6a23c', '谷田稻香': '#f56c6c', '吉野家': '#409eff', '老乡鸡': '#67c23a', '米村拌饭': '#9c27b0', '其他': '#ff9800' }
    const getBrandColor = (brand) => {
      if (!brand) return brandColors['其他']
      for (const key in brandColors) { if (brand.includes(key) || key.includes(brand)) return brandColors[key] }
      return brandColors['其他']
    }
    const visibleIds = competitorStore.visibleIds
    const data = (visibleIds && Array.isArray(visibleIds) && visibleIds.length > 0)
      ? competitorStore.activeCompetitors.filter(c => visibleIds.includes(c.id))
      : competitorStore.activeCompetitors
    console.log('[聚合] 竞品门店:', data.length)
    data.forEach(c => {
      if (c.latitude && c.longitude) {
        const brandIconUrl = brandIconMap.value[c.brand]
        const icon = brandIconUrl ? createBrandImageIcon(brandIconUrl, false, null, null, c.brand) : createSvgIcon(getBrandColor(c.brand), 'dot', 1.2)
        const marker = L.marker([c.latitude, c.longitude], { icon })
        marker.bindPopup(`<div style="color:${getBrandColor(c.brand)}"><b>竞品</b><br/>${c.brand || ''} ${c.name}<br/>${(c.city || '') + (c.district || '') + (c.address || '-')}</div>`)
        allStoreClusterGroup.addLayer(marker)
        totalCount++
      }
    })
  }
  
  // 3. 品牌门店（只有开关开启时才聚合）
  if (showBrandStoreLayer.value && brandStoreStore.brandStores && brandStoreStore.brandStores.length > 0) {
    // v1.13.193：可见域走 store 的单一口径。
    // ⚠️ 原实现在 visibleIds 为空数组时当作「无筛选 ⇒ 显示全部」，与建图层处（空数组 = 0 条）
    //    不一致 ⇒ 统一为「空数组 = 0 条」。
    // 🔴 顺带修 bug：原 `store.brand` 引用了本作用域不存在的变量（本回调形参是 s）——
    //    只要该品牌有图标（brandIconUrl 为真）即抛 ReferenceError，聚合视图下品牌门店
    //    整体丢失。生产 6 个品牌全有图标 ⇒ 必然触发。
    const data = brandStoreStore.visibleStores
    console.log('[聚合] 品牌门店:', data.length)
    data.forEach(s => {
      if (s.latitude && s.longitude) {
        const brandColor = s.icon_color || '#888888'
        const brandIconUrl = brandIconMap.value[s.brand]
        const icon = brandIconUrl ? createBrandImageIcon(brandIconUrl, false, null, null, s.brand) : createSvgIcon(brandColor, 'dot', 1.2)
        const marker = L.marker([s.latitude, s.longitude], { icon })
        marker.bindPopup(`<div style="color:${brandColor}"><b>品牌门店</b><br/>${s.brand || ''} ${s.name}<br/>${(s.city || '') + (s.district || '') + (s.address || '-')}</div>`)
        allStoreClusterGroup.addLayer(marker)
        totalCount++
      }
    })
  }
  
  // 4. 购物中心（只有开关开启时才聚合）
  if (showShoppingCenterLayer.value && shoppingCenterStore.shoppingCenters && shoppingCenterStore.shoppingCenters.length > 0) {
    const visibleIds = shoppingCenterStore.visibleIds
    const data = (visibleIds && Array.isArray(visibleIds) && visibleIds.length > 0)
      ? shoppingCenterStore.shoppingCenters.filter(s => visibleIds.includes(s.id))
      : shoppingCenterStore.shoppingCenters
    console.log('[聚合] 购物中心:', data.length)
    data.forEach(s => {
      if (s.latitude && s.longitude) {
        const icon = createShoppingCenterIcon(s, '#9370db')
        const marker = L.marker([s.latitude, s.longitude], { icon })
        marker.bindPopup(buildShoppingCenterPopup(s))
        allStoreClusterGroup.addLayer(marker)
        totalCount++
      }
    })
  }
  
  console.log('[聚合] 总计:', totalCount)
}

// 重载门店图层（供 watcher 调用）
const reloadBusinessLayer = () => {
  if (!map) {
    console.log('[reloadBusinessLayer] 地图未初始化，跳过')
    return
  }
  if (!businessLayer) return
  const wasOnMap = map.hasLayer(businessLayer)
  try { map.removeLayer(businessLayer) } catch(e) {}
  // 重新构建图层（从 store 取最新数据+过滤）
  const visibleIds = markerStore.visibleIds
  const dataToShow = (visibleIds === null || visibleIds === undefined)
    ? markerStore.markers
    : markerStore.markers.filter(m => visibleIds.includes(m.id))

  // v1.13.454：全显示模式下这里也必须换成 L.layerGroup() ——
  //   否则「切了全显示 → 门店筛选/可见集一变 → 又退回气泡」，用户会以为按钮失灵。
  // v1.13.456：统一走 createBusinessLayerHost（聚合模式下无条件聚合，不套 >500 阈值）
  businessLayer = createBusinessLayerHost()
  myStoreMarkerMap = {}  // 重建时清空映射
  dataToShow.forEach(markerData => {
    const isClosed = isStoreClosed(markerData.store_status)
    const brandIconUrl = brandIconMap.value[markerData.brand]
    const icon = brandIconUrl
      ? createBrandImageIcon(brandIconUrl, isClosed, getStoreTypeBorderColor(markerData.store_type), null, markerData.brand)
      : createSvgIcon(isClosed ? '#909399' : getStoreTypeColor(markerData.store_type), currentMarkerStyle.value)
    const marker = L.marker([markerData.latitude, markerData.longitude], { icon, draggable: !mapLocked.value })
    marker.bindPopup(getStorePopupHtml(markerData))
    // 拖拽开始 - 阻止地图拖动
    marker.on('mousedown', (e) => {
      L.DomEvent.stopPropagation(e)
    })
    marker.on('dragend', (e) => applyMarkerDrag({
      marker: e.target,
      row: markerData,
      confirmText: `确定要移动"${markerData.name}" 到新位置吗？`,
      okText: '坐标已更新',
      save: (lat, lng) => markerStore.updateMarker(markerData.id, { latitude: lat, longitude: lng })
    }))
    marker._storeId = markerData.id
    myStoreMarkerMap[markerData.id] = marker
    businessLayer.addLayer(marker)
  })

  // 热力图模式下重新构建（统一由buildAllStoreHeatmap处理）
  if (showHeatmap.value) {
    buildAllStoreHeatmap()
  }
  
  if (wasOnMap) {
    if (showHeatmap.value && heatmapLayer) {
      map.addLayer(heatmapLayer)
    } else {
      map.addLayer(businessLayer)
    }
  }
  updateLayerDisplay()
}

// 加载竞品门店
const loadCompetitors = async (skipFetch = false) => {
  // 确保地图已初始化
  if (!map) {
    console.log('[loadCompetitors] 地图未初始化，跳过')
    return
  }
  
  if (!skipFetch) {
    await competitorStore.fetchCompetitors()
  }
  console.log('竞品数据:', competitorStore.activeCompetitors)
  console.log('竞品数量:', competitorStore.activeCompetitors?.length || 0)

  // 清除原有竞品图层
  if (competitorLayer) {
    map.removeLayer(competitorLayer)
    competitorLayer = null
  }

  // 如果没有竞品数据，跳过
  if (!competitorStore.activeCompetitors || competitorStore.activeCompetitors.length === 0) {
    console.log('没有竞品数据')
    return
  }

  // 根据 visibleIds 过滤
  const visibleIds = competitorStore.visibleIds
  const dataToShow = (visibleIds === null || visibleIds === undefined)
    ? competitorStore.activeCompetitors
    : competitorStore.activeCompetitors.filter(c => visibleIds.includes(c.id))

  // 创建竞品图层（超过 500 条自动聚合，避免大量 marker 导致卡顿）
  competitorLayer = createPointLayerHost(dataToShow.length)

  // 竞品品牌颜色映射（避免暗色系，使用鲜艳颜色）
  const brandColors = {
    '大米先生': '#e6a23c',   // 橙色
    '谷田稻香': '#f56c6c',   // 红色
    '吉野家': '#409eff',     // 蓝色
    '老乡鸡': '#67c23a',     // 绿色
    '米村拌饭': '#9c27b0',   // 紫色
    '其他': '#ff9800'        // 橙色
  }

  // 根据品牌获取颜色
  const getBrandColor = (brand) => {
    if (!brand) return brandColors['其他']
    // 遍历品牌映射查找匹配
    for (const key in brandColors) {
      if (brand.includes(key) || key.includes(brand)) {
        return brandColors[key]
      }
    }
    return brandColors['其他']
  }

  dataToShow.forEach(comp => {
    console.log('创建竞品标记:', comp.name, comp.latitude, comp.longitude)
    // 有品牌图标优先用图片图标，否则用颜色圆点
    const brandColor = getBrandColor(comp.brand)
    const brandIconUrl = brandIconMap.value[comp.brand]
    const icon = brandIconUrl
      ? createBrandImageIcon(brandIconUrl, false, null, null, comp.brand)
      : createSvgIcon(brandColor, 'dot', 1.2)

    const marker = L.marker([comp.latitude, comp.longitude], {
      icon,
      draggable: !mapLocked.value
    })

    marker.bindPopup(`
      <div style="min-width: 200px; font-size: 13px;">
        <h4 style="margin: 0 0 8px 0; color: ${brandColor};">🏪 ${comp.brand || ''} ${comp.name}</h4>
        <p style="margin: 4px 0;"><strong>类型:</strong> <span style="color: ${brandColor};">竞品</span></p>
        <p style="margin: 4px 0;"><strong>编号:</strong> ${comp.store_code || '-'}</p>
        <p style="margin: 4px 0;"><strong>地址:</strong> ${(comp.city || '') + (comp.district || '') + (comp.address || '-')}</p>
        ${comp.contact_person ? `<p style="margin: 4px 0;"><strong>联系人:</strong> ${comp.contact_person} ${comp.contact_phone || ''}</p>` : ''}
        ${comp.description ? `<p style="margin: 4px 0;"><strong>备注:</strong> ${comp.description}</p>` : ''}
      </div>
    `)

    // 拖拽开始 - 阻止地图拖动
    marker.on('mousedown', (e) => {
      L.DomEvent.stopPropagation(e)
    })

    // 拖拽结束更新坐标
    marker.on('dragend', (e) => applyMarkerDrag({
      marker: e.target,
      row: comp,
      confirmText: `确定要移动竞品 "${comp.name}" 到新位置吗？`,
      okText: '竞品坐标已更新',
      save: (lat, lng) => competitorStore.updateCompetitor(comp.id, { latitude: lat, longitude: lng })
    }))

    competitorLayer.addLayer(marker)
  })

  console.log('竞品图层创建完成, competitorLayer:', !!competitorLayer)
  // 根据显示模式添加竞品图层
  updateCompetitorDisplay()
}

// 重载竞品图层（供 watcher 调用）
const reloadCompetitorLayer = () => {
  if (!map || !competitorStore.activeCompetitors || competitorStore.activeCompetitors.length === 0) return
  const visibleIds = competitorStore.visibleIds
  const dataToShow = (visibleIds === null || visibleIds === undefined)
    ? competitorStore.activeCompetitors
    : competitorStore.activeCompetitors.filter(c => visibleIds.includes(c.id))

  const wasOnMap = map.hasLayer(competitorLayer)
  if (competitorLayer) { try { map.removeLayer(competitorLayer) } catch(e) {} }

  competitorLayer = createPointLayerHost(dataToShow.length)
  const brandColors = {
    '大米先生': '#e6a23c', '谷田稻香': '#f56c6c', '吉野家': '#409eff',
    '老乡鸡': '#67c23a', '米村拌饭': '#9c27b0', '其他': '#ff9800'
  }
  const getBrandColor = (brand) => {
    if (!brand) return brandColors['其他']
    for (const key in brandColors) {
      if (brand.includes(key) || key.includes(brand)) return brandColors[key]
    }
    return brandColors['其他']
  }

  dataToShow.forEach(comp => {
    const brandColor = getBrandColor(comp.brand)
    const brandIconUrl = brandIconMap.value[comp.brand]
    const icon = brandIconUrl
      ? createBrandImageIcon(brandIconUrl, false, null, null, comp.brand)
      : createSvgIcon(brandColor, 'dot', 1.2)
    const marker = L.marker([comp.latitude, comp.longitude], { icon, draggable: !mapLocked.value })
    marker.bindPopup(`<div style="min-width:200px;font-size:13px;"><h4 style="margin:0 0 8px 0;color:${brandColor};">🏪 ${comp.brand || ''} ${comp.name}</h4><p style="margin:4px 0;"><strong>类型:</strong> <span style="color:${brandColor};">竞品</span></p><p style="margin:4px 0;"><strong>地址:</strong> ${(comp.city || '') + (comp.district || '') + (comp.address || '-')}</p></div>`)
    // 拖拽开始 - 阻止地图拖动
    marker.on('mousedown', (e) => {
      L.DomEvent.stopPropagation(e)
    })
    marker.on('dragend', (e) => applyMarkerDrag({
      marker: e.target,
      row: comp,
      confirmText: `确定要移动竞品 "${comp.name}" 到新位置吗？`,
      okText: '竞品坐标已更新',
      save: (lat, lng) => competitorStore.updateCompetitor(comp.id, { latitude: lat, longitude: lng })
    }))
    competitorLayer.addLayer(marker)
  })

  if (wasOnMap && showCompetitorLayer.value) {
    map.addLayer(competitorLayer)
    competitorLayer.bringToBack()
  }
}

// 竞品开关切换处理
const onCompetitorToggleChange = (value) => {
  console.log('竞品开关切换:', value)
  updateCompetitorDisplay()
}

// 更新竞品图层显示
const updateCompetitorDisplay = () => {
  console.log('updateCompetitorDisplay called, showCompetitorLayer:', showCompetitorLayer.value)
  
  if (!map) {
    console.log('地图未初始化')
    return
  }
  
  if (!competitorLayer) {
    console.log('竞品图层未创建，跳过')
    return
  }

  if (showCompetitorLayer.value) {
    // 直接添加图层，不管之前状态如何
    try {
      map.addLayer(competitorLayer)
      console.log('竞品图层已添加')
      
      // 确保竞品在门店下方
      if (businessLayer && map.hasLayer(businessLayer)) {
        try {
          competitorLayer.bringToBack()
        } catch (e) {
          console.log('bringToBack 失败（非致命）:', e.message)
        }
      }
    } catch (e) {
      console.log('添加图层失败:', e.message)
    }
  } else {
    // 直接移除图层
    try {
      map.removeLayer(competitorLayer)
      console.log('竞品图层已移除')
    } catch (e) {
      console.log('移除图层失败:', e.message)
    }
  }
  
  // 聚合模式下同步更新聚合图层
  if (showCluster.value) buildAllStoreCluster()
}

// 加载品牌门店
const loadBrandStores = async (skipFetch = false) => {
  // 确保地图已初始化
  if (!map) {
    console.log('[loadBrandStores] 地图未初始化，跳过')
    return
  }
  
  if (!skipFetch) {
    await brandStoreStore.fetchBrandStores()
  }
  console.log('品牌门店数据:', brandStoreStore.brandStores)

  if (brandStoreLayer) {
    map.removeLayer(brandStoreLayer)
    brandStoreLayer = null
  }

  if (!brandStoreStore.brandStores || brandStoreStore.brandStores.length === 0) {
    console.log('没有品牌门店数据')
    return
  }

  // v1.13.193：可见域走 store 的单一口径（visibleIds ∩ 图层品牌勾选）
  const dataToShow = brandStoreStore.visibleStores

  brandStoreLayer = createPointLayerHost(dataToShow.length)
  brandMarkerMap = {}  // 清空映射表

  dataToShow.forEach(store => {
    const brandIconUrl = brandIconMap.value[store.brand]
    const icon = brandIconUrl
      ? createBrandImageIcon(brandIconUrl, false, null, null, store.brand)
      : createSvgIcon(store.icon_color || '#409eff', 'diamond', 1)

    const marker = L.marker([store.latitude, store.longitude], { icon, draggable: !mapLocked.value })

    marker.bindPopup(`
      <div style="min-width: 200px; font-size: 13px;">
        <h4 style="margin: 0 0 8px 0; color: ${store.icon_color || '#409eff'};">🏪 ${store.brand || ''} ${store.name}</h4>
        <p style="margin: 4px 0;"><strong>类型:</strong> <span style="color: ${store.icon_color || '#409eff'};">品牌门店</span></p>
        <p style="margin: 4px 0;"><strong>编号:</strong> ${store.store_code || '-'}</p>
        <p style="margin: 4px 0;"><strong>地址:</strong> ${(store.city || '') + (store.district || '') + (store.address || '-')}</p>
        ${store.contact_person ? `<p style="margin: 4px 0;"><strong>联系人:</strong> ${store.contact_person} ${store.contact_phone || ''}</p>` : ''}
        ${store.description ? `<p style="margin: 4px 0;"><strong>备注:</strong> ${store.description}</p>` : ''}
      </div>
    `)

    // 拖拽开始 - 阻止地图拖动
    marker.on('mousedown', (e) => {
      L.DomEvent.stopPropagation(e)
    })

    marker.on('dragend', (e) => applyMarkerDrag({
      marker: e.target,
      row: store,
      confirmText: `确定要移动品牌门店 "${store.name}" 到新位置吗？`,
      okText: '品牌门店坐标已更新',
      save: (lat, lng) => brandStoreStore.updateBrandStore(store.id, { latitude: lat, longitude: lng })
    }))

    brandStoreLayer.addLayer(marker)
    brandMarkerMap[store.id] = marker  // 保存到映射表
  })

  updateBrandStoreDisplay()
}

// 重载品牌门店图层（供 watcher 调用）
const reloadBrandStoreLayer = () => {
  if (!map || !brandStoreStore.brandStores || brandStoreStore.brandStores.length === 0) return
  // v1.13.193：可见域走 store 的单一口径
  const dataToShow = brandStoreStore.visibleStores

  const wasOnMap = map.hasLayer(brandStoreLayer)
  if (brandStoreLayer) { try { map.removeLayer(brandStoreLayer) } catch(e) {} }

  brandStoreLayer = createPointLayerHost(dataToShow.length)
  brandMarkerMap = {}

  dataToShow.forEach(store => {
    const brandIconUrl = brandIconMap.value[store.brand]
    const icon = brandIconUrl
      ? createBrandImageIcon(brandIconUrl, false, null, null, store.brand)
      : createSvgIcon(store.icon_color || '#409eff', 'diamond', 1)
    const marker = L.marker([store.latitude, store.longitude], { icon, draggable: !mapLocked.value })
    marker.bindPopup(`<div style="min-width:200px;font-size:13px;"><h4 style="margin:0 0 8px 0;color:${store.icon_color || '#409eff'};">🏪 ${store.brand || ''} ${store.name}</h4><p style="margin:4px 0;"><strong>类型:</strong> <span style="color:${store.icon_color || '#409eff'};">品牌门店</span></p><p style="margin:4px 0;"><strong>地址:</strong> ${(store.city || '') + (store.district || '') + (store.address || '-')}</p></div>`)
    // 拖拽开始 - 阻止地图拖动
    marker.on('mousedown', (e) => {
      L.DomEvent.stopPropagation(e)
    })
    marker.on('dragend', (e) => applyMarkerDrag({
      marker: e.target,
      row: store,
      confirmText: `确定要移动品牌门店 "${store.name}" 到新位置吗？`,
      okText: '品牌门店坐标已更新',
      save: (lat, lng) => brandStoreStore.updateBrandStore(store.id, { latitude: lat, longitude: lng })
    }))
    brandStoreLayer.addLayer(marker)
    brandMarkerMap[store.id] = marker
  })

  if (wasOnMap && showBrandStoreLayer.value) {
    map.addLayer(brandStoreLayer)
    brandStoreLayer.bringToBack()
  }
}

// 品牌门店开关切换处理
const onBrandStoreToggleChange = () => {
  updateBrandStoreDisplay()
}

// 更新品牌门店图层显示
const updateBrandStoreDisplay = () => {
  if (!map) return
  if (!brandStoreLayer) return

  if (showBrandStoreLayer.value) {
    try { map.addLayer(brandStoreLayer) } catch(e) {}
    try { brandStoreLayer.bringToBack() } catch(e) {}
  } else {
    try { map.removeLayer(brandStoreLayer) } catch(e) {}
  }
  
  // 聚合模式下同步更新聚合图层
  if (showCluster.value) buildAllStoreCluster()
}

// ===== 购物中心图标按商业面积分档缩放（v1.13.489）=====
// area_wan 单位「万㎡」；⛔ 空值/null 不参与分档，保持 1.0（渲染依赖列缺失不能当成小商场）
// 分档：≥10 万㎡ ⇒ 1.4×（放大）；<2 万㎡ ⇒ 0.7×（缩小）；2~10 万㎡ ⇒ 1.0（不变）
const mallSizeScale = (store) => {
  const raw = store && store.area_wan
  // ⛔ 空串必须先拦：Number('') === 0，会把「面积缺失」误判成 <2 万㎡ 而缩小
  if (raw === null || raw === undefined || raw === '') return 1.0
  const area = Number(raw)
  if (!Number.isFinite(area)) return 1.0
  if (area >= 10) return 1.4
  if (area < 2) return 0.7
  return 1.0
}

// ===== 购物中心图标 —— 唯一真源（v1.13.498）=====
// brand 命中 7 个已收录品牌 ⇒ 用品牌 logo 针形图标；其余仍走原商场 SVG。
// 🔴 三处消费（聚合打点 / 加载图层 / 重载图层）必须全走这里，⛔ 各写各的（同 popup 的坑）。
// fallbackColor：聚合视图原本固定用紫色 '#9370db'，⛔ 别借这次改造悄悄改成绿色。
const createShoppingCenterIcon = (store, fallbackColor = '#e6a23c') => {
  const scale = mallSizeScale(store)
  const color = (store && store.icon_color) || fallbackColor
  const url = mallBrandIconUrl(store && store.brand)
  return url ? createMallBrandIcon(url, color, scale) : createSvgIcon(color, 'mall', scale)
}

// ===== 购物中心 popup —— 唯一真源（v1.13.484）=====
// 三处消费：聚合模式打点（聚合后展开的单点）/ 加载图层 / 重载图层。
// 旧实现把 popup 字符串写了三遍，内容还不一致（聚合版只有名称+地址，重载版缺编号/分类/榜单）
// ⇒ 这次要加「近6月增量 / 近1年增量」，三份各改一遍必然漏。统一走这里。
const buildShoppingCenterPopup = (store) => {
  const color = store.icon_color || '#e6a23c'
  const g6 = commentGrowth(store, '6m')
  const g12 = commentGrowth(store, '1y')
  const p6 = commentGrowthPct(store, '6m')
  const p12 = commentGrowthPct(store, '1y')
  // 需求 2：两档增量紧跟「评论数」下方。无趋势数据给 `-`，⛔ 不要折成 0（0 会被读成「持平」）
  // 百分比按「增量÷基期」增长率显示；基期缺失/为 0 ⇒ 只显示数值、不显示括号百分比。
  const growthLine = (label, v, pct) => {
    const pctText = pct === null ? '' : ` <span style="font-weight:400;">(${formatGrowthPct(pct)})</span>`
    return `<p style="margin: 4px 0;"><strong>${label}:</strong> <span style="color: ${growthColor(v)};${v !== null && v > 0 ? 'font-weight: 600;' : ''}">${formatGrowth(v)}</span>${pctText}</p>`
  }
  // 面积 / 开业时间 / 楼层：⛔ 不默认显示，有值才显示（与「榜单」同一口径）。
  // 面积 0 是合法值 ⇒ 判空用 != null 而不是 `if (store.area_wan)`。
  const areaVal = store.area_wan
  const hasArea = areaVal !== null && areaVal !== undefined && areaVal !== ''
  return `<div style="min-width: 200px; font-size: 13px;">
        <h4 style="margin: 0 0 8px 0; color: ${color};">🏬 ${store.name}</h4>
        <p style="margin: 4px 0;"><strong>类型:</strong> <span style="color: ${color};">购物中心</span></p>
        <p style="margin: 4px 0;"><strong>地址:</strong> ${(store.city || '') + (store.district || '') + (store.address || '-')}</p>
        ${hasArea ? `<p style="margin: 4px 0;"><strong>面积（万m2）:</strong> ${Number(areaVal).toLocaleString()}</p>` : ''}
        ${store.open_time ? `<p style="margin: 4px 0;"><strong>开业时间:</strong> ${store.open_time}</p>` : ''}
        ${store.floor ? `<p style="margin: 4px 0;"><strong>楼层:</strong> ${store.floor}</p>` : ''}
        ${store.stars ? `<p style="margin: 4px 0;"><strong>星级:</strong> ⭐ ${store.stars}</p>` : ''}
        ${store.comments ? `<p style="margin: 4px 0;"><strong>评论数:</strong> ${Number(store.comments).toLocaleString()}</p>` : ''}${growthLine('近6月增量', g6, p6)}${growthLine('近1年增量', g12, p12)}
        ${store.rank_info ? `<p style="margin: 4px 0;"><strong>榜单:</strong> ${store.rank_info}</p>` : ''}
      </div>`
}

// 加载购物中心
const loadShoppingCenters = async (skipFetch = false) => {
  if (!map) {
    console.log('[loadShoppingCenters] 地图未初始化，跳过')
    return
  }
  
  if (!skipFetch) {
    await shoppingCenterStore.fetchShoppingCenters()
  }
  console.log('购物中心数据:', shoppingCenterStore.shoppingCenters)

  if (shoppingCenterLayer) {
    map.removeLayer(shoppingCenterLayer)
    shoppingCenterLayer = null
  }

  if (!shoppingCenterStore.shoppingCenters || shoppingCenterStore.shoppingCenters.length === 0) {
    console.log('没有购物中心数据')
    return
  }

  const visibleIds = shoppingCenterStore.visibleIds
  const dataToShow = (visibleIds === null || visibleIds === undefined)
    ? shoppingCenterStore.shoppingCenters
    : shoppingCenterStore.shoppingCenters.filter(s => visibleIds.includes(s.id))

  shoppingCenterLayer = createPointLayerHost(dataToShow.length)
  shoppingCenterMarkerMap = {}

  dataToShow.forEach(store => {
    const icon = createShoppingCenterIcon(store)

    const popupContent = buildShoppingCenterPopup(store)

    const marker = L.marker([store.latitude, store.longitude], { icon, draggable: !mapLocked.value })
    marker.bindPopup(popupContent)

    // 拖拽开始 - 阻止地图拖动
    marker.on('mousedown', (e) => {
      L.DomEvent.stopPropagation(e)
    })

    marker.on('dragend', (e) => applyMarkerDrag({
      marker: e.target,
      row: store,
      confirmText: `确定要移动购物中心 "${store.name}" 到新位置吗？`,
      okText: '购物中心坐标已更新',
      save: (lat, lng) => shoppingCenterStore.updateShoppingCenter(store.id, { latitude: lat, longitude: lng })
    }))

    shoppingCenterLayer.addLayer(marker)
    shoppingCenterMarkerMap[store.id] = marker
  })

  updateShoppingCenterDisplay()
}

// 重载购物中心图层
const reloadShoppingCenterLayer = () => {
  if (!map || !shoppingCenterStore.shoppingCenters || shoppingCenterStore.shoppingCenters.length === 0) return
  const visibleIds = shoppingCenterStore.visibleIds
  const dataToShow = (visibleIds === null || visibleIds === undefined)
    ? shoppingCenterStore.shoppingCenters
    : shoppingCenterStore.shoppingCenters.filter(s => visibleIds.includes(s.id))

  const wasOnMap = map.hasLayer(shoppingCenterLayer)
  if (shoppingCenterLayer) { try { map.removeLayer(shoppingCenterLayer) } catch(e) {} }

  shoppingCenterLayer = createPointLayerHost(dataToShow.length)
  shoppingCenterMarkerMap = {}

  dataToShow.forEach(store => {
    const icon = createShoppingCenterIcon(store)
    const marker = L.marker([store.latitude, store.longitude], { icon, draggable: !mapLocked.value })
    marker.bindPopup(buildShoppingCenterPopup(store))
    marker.on('mousedown', (e) => { L.DomEvent.stopPropagation(e) })
    marker.on('dragend', (e) => applyMarkerDrag({
      marker: e.target,
      row: store,
      confirmText: `确定要移动购物中心 "${store.name}" 到新位置吗？`,
      okText: '购物中心坐标已更新',
      save: (lat, lng) => shoppingCenterStore.updateShoppingCenter(store.id, { latitude: lat, longitude: lng })
    }))
    shoppingCenterLayer.addLayer(marker)
    shoppingCenterMarkerMap[store.id] = marker
  })

  if (wasOnMap && showShoppingCenterLayer.value) {
    map.addLayer(shoppingCenterLayer)
    shoppingCenterLayer.bringToBack()
  }
}

// 更新购物中心图层显示
const updateShoppingCenterDisplay = () => {
  if (!map || !shoppingCenterLayer) return

  if (showShoppingCenterLayer.value) {
    try { map.addLayer(shoppingCenterLayer) } catch(e) {}
    try { shoppingCenterLayer.bringToBack() } catch(e) {}
  } else {
    try { map.removeLayer(shoppingCenterLayer) } catch(e) {}
  }
  
  // 聚合模式下同步更新聚合图层
  if (showCluster.value) buildAllStoreCluster()
}

const updateLayerDisplay = () => {
  if (!map) return

  console.log('[updateLayerDisplay] showCluster:', showCluster.value, 'showHeatmap:', showHeatmap.value)

  // 移除所有业务图层
  try {
    if (businessLayer && map.hasLayer(businessLayer)) map.removeLayer(businessLayer)
    if (allStoreClusterGroup && map.hasLayer(allStoreClusterGroup)) map.removeLayer(allStoreClusterGroup)
    if (heatmapLayer && map.hasLayer(heatmapLayer)) map.removeLayer(heatmapLayer)
    // 聚合或热力图模式下隐藏其他门店图层
    if (showCluster.value || showHeatmap.value) {
      if (competitorLayer && map.hasLayer(competitorLayer)) map.removeLayer(competitorLayer)
      if (brandStoreLayer && map.hasLayer(brandStoreLayer)) map.removeLayer(brandStoreLayer)
      if (shoppingCenterLayer && map.hasLayer(shoppingCenterLayer)) map.removeLayer(shoppingCenterLayer)
    }
  } catch(e) {}

  // 聚合模式优先显示聚合图层
  if (showCluster.value && allStoreClusterGroup) {
    console.log('[updateLayerDisplay] 显示聚合图层')
    try { map.addLayer(allStoreClusterGroup) } catch(e) {}
    return
  }

  // 热力图模式显示热力图
  if (showHeatmap.value && heatmapLayer) {
    console.log('[updateLayerDisplay] 显示热力图')
    try { map.addLayer(heatmapLayer) } catch(e) {}
    return
  }

  // 关闭聚合/热力图模式后，重新添加独立图层
  if (showCompetitorLayer.value && competitorLayer) {
    try { map.addLayer(competitorLayer) } catch(e) {}
  }
  if (showBrandStoreLayer.value && brandStoreLayer) {
    try { map.addLayer(brandStoreLayer) } catch(e) {}
  }
  if (showShoppingCenterLayer.value && shoppingCenterLayer) {
    try { map.addLayer(shoppingCenterLayer) } catch(e) {}
  }

  if (!showBusinessLayer.value) {
    console.log('[updateLayerDisplay] showBusinessLayer为false，直接返回')
    return
  }

  if (businessLayer) {
    console.log('[updateLayerDisplay] 显示普通门店图层')
    try { map.addLayer(businessLayer) } catch(e) {}
  }

  // 确保图层顺序正确
  try {
    if (competitorLayer && map.hasLayer(competitorLayer)) competitorLayer.bringToBack()
    if (brandStoreLayer && map.hasLayer(brandStoreLayer)) brandStoreLayer.bringToBack()
    if (shoppingCenterLayer && map.hasLayer(shoppingCenterLayer)) shoppingCenterLayer.bringToBack()
  } catch(e) {}
}

// 监控竞品图层开关（懒加载）
watch(showCompetitorLayer, async (newVal) => {
  if (newVal && !competitorLayer) {
    console.log('[懒加载] 竞品图层未创建，开始渲染...')
    await loadCompetitors(true)
  }
  updateCompetitorDisplay()
})

// 监控品牌门店图层开关（懒加载）
watch(showBrandStoreLayer, async (newVal) => {
  if (newVal && !brandStoreLayer) {
    console.log('[懒加载] 品牌门店图层未创建，开始渲染...')
    await loadBrandStores(true)
  }
  updateBrandStoreDisplay()
})

// 监控购物中心图层开关（懒加载）
watch(showShoppingCenterLayer, async (newVal) => {
  if (newVal && !shoppingCenterLayer) {
    console.log('[懒加载] 购物中心图层未创建，开始渲染...')
    // v1.13.365：**不再传 skipFetch**。
    // 购物中心数据已从首屏 await 里挪到后台拉（见 initMap 末尾），所以这里不能再假设
    // 「数据已就绪」—— 否则用户在数据到达前切开关会渲染出 0 条，且没有后续触发点。
    // 不传参时 loadShoppingCenters 会先 await fetchShoppingCenters()；store 内有
    // in-flight 合并与 60s 新鲜期去重，重复调用幂等，在途请求直接复用同一个 promise。
    // ⚠️ 与之并列的竞品(:8019)/品牌门店(:8028) 仍传 true —— 那两份数据仍在首屏 await 内，
    //    传参是为了避免重复请求，语义不同，⛔ 不要一并改掉。
    await loadShoppingCenters()
  }
  updateShoppingCenterDisplay()
})

// 监听各 store 的 visibleIds 变化，联动地图筛选显示
watch(() => markerStore.visibleIds, () => {
  if (map) reloadBusinessLayer()
})
watch(() => competitorStore.visibleIds, () => {
  if (map) reloadCompetitorLayer()
  if (showCluster.value) buildAllStoreCluster()
})
// v1.13.193：visibleIds（定位门店筛选）与 layerBrands（图层品牌勾选）任一变化都重载
watch([() => brandStoreStore.visibleIds, () => brandStoreStore.layerBrands], () => {
  if (map) reloadBrandStoreLayer()
  if (showCluster.value) buildAllStoreCluster()
})

// v1.13.193：品牌全不选 ⇒ 自动关闭「品牌门店」图层开关
// （避免出现「开关是开的、地图上却什么都没有」的困惑）
// v1.13.196：加两个前提，避免与「首次打开自动弹层」打架——
//   ① 浮层打开中不关：首次打开开关会写入空数组以阻止「默认显示全部」，此时不能把用户刚开的图层关掉；
//   ② 浮层关闭时单独判一次：首次打开后一个都没勾就把浮层关掉 ⇒ 把开关也收回去。
const closeBrandLayerIfEmptySelection = () => {
  const v = brandStoreStore.layerBrands
  if (Array.isArray(v) && v.length === 0 && showBrandStoreLayer.value && !brandPopVisible.value) {
    showBrandStoreLayer.value = false
    ElMessage.info('未选择任何品牌，已关闭「品牌门店」图层')
  }
}
watch(() => brandStoreStore.layerBrands, closeBrandLayerIfEmptySelection)
watch(brandPopVisible, closeBrandLayerIfEmptySelection)
watch(() => shoppingCenterStore.visibleIds, () => {
  if (map) reloadShoppingCenterLayer()
  if (showCluster.value) buildAllStoreCluster()
})

// 监听门店开关变化，聚合/热力图模式下重新构建
watch([showBusinessLayer, showCompetitorLayer, showBrandStoreLayer, showShoppingCenterLayer], () => {
  if (showCluster.value) {
    buildAllStoreCluster()
    updateLayerDisplay()
  } else if (showHeatmap.value) {
    buildAllStoreHeatmap()
    updateLayerDisplay()
  }
})

// 监控图层显示状态（不包括竞品开关，由 @change 事件处理）
watch([showBusinessLayer, showHeatmap, showCluster, layerOpacity], () => {
  if (showCluster.value) buildAllStoreCluster()
  else if (showHeatmap.value) buildAllStoreHeatmap()
  updateLayerDisplay()
  // 只在非聚合模式下对 businessLayer 调用 setStyle（markerClusterGroup 不支持此方法）
  if (businessLayer && !showCluster.value && businessLayer.setStyle) {
    businessLayer.setStyle({ opacity: layerOpacity.value, fillOpacity: layerOpacity.value * 0.3 })
  }
})

// 设置工具
const setTool = (tool) => {
  if (activeTool.value === tool) {
    // 再次点击同一工具 → 取消当前测量，不清空 drawnItems（保留已完成的结果）
    activeTool.value = ''
    if (map) map.getContainer().style.cursor = ''
    if (tool === 'measure') stopMeasure()
    if (tool === 'area') stopAreaMeasure()
    measurePoints = []
    measurementResult.value = ''
    return
  }
  // 切换工具时清理上一个测量状态
  if (activeTool.value === 'measure') stopMeasure()
  if (activeTool.value === 'area') stopAreaMeasure()
  // 重新选择同一工具时不清空 drawnItems（drawnItems 由 clearDrawings 统一清空）
  activeTool.value = tool

  // 提示用户下一步操作
  if (tool === 'circle') {
    ElMessage.info('请在地图上点击选择圆心位置')
  }

  // 设置光标
  if (['marker', 'polyline', 'polygon', 'rectangle', 'circle', 'measure', 'area'].includes(tool)) {
    map.getContainer().style.cursor = 'crosshair'
  }
}

// 地图点击处理（通过两次click间隔自己判断双击，绕过Leaflet的dblclick限制）
let lastClickTime = 0
const handleMapClick = (e) => {
  // 叠加图配准中：忽略地图点击（避免误触其它画点工具；角手柄拖拽走 marker 自身的 drag 事件）
  if (overlayCalibrating.value) return

  // 环境打分卡选点模式
  if (envScorePickMode.value) {
    envScorePoint.value = { lat: e.latlng.lat, lng: e.latlng.lng }
    envScorePickMode.value = false
    if (map) map.getContainer().style.cursor = ''
    drawEnvScoreLayer()
    fetchEnvScore()
    return
  }

  // POI位置选择模式
  if (poiPickLocationMode.value && poiPendingSearch.value) {
    cancelPoiPickLocation()
    executePoiSearchAtLocation(e.latlng.lat, e.latlng.lng)
    return
  }
  
  if (!activeTool.value || !map) return

  const now = Date.now()
  const isDoubleClick = (now - lastClickTime) < 300  // 300ms内连续点击视为双击
  lastClickTime = now

  console.log('DEBUG click 触发, activeTool=', activeTool.value, 'isDoubleClick=', isDoubleClick)

  if (isDoubleClick && (activeTool.value === 'measure' || activeTool.value === 'area')) {
    // 双击 → 结束测量
    if (activeTool.value === 'measure') {
      finishMeasure()
    } else if (activeTool.value === 'area') {
      // 直接把图层从map移到drawnItems，不要调用stopAreaMeasure（它会清null）
      if (measureAreaPolygon) {
        map.removeLayer(measureAreaPolygon)
        drawnItems.addLayer(measureAreaPolygon)
        measureAreaPolygon = null  // 必须设为null，否则下次测量会错误移除drawnItems中的面
      }
      if (measureAreaLabel) {
        map.removeLayer(measureAreaLabel)
        drawnItems.addLayer(measureAreaLabel)
        measureAreaLabel = null  // 必须设为null
      }
      measureAreaPoints = []
      activeTool.value = ''
      measurementResult.value = ''
    }
    return
  }

  // 单击 → 执行对应工具
  if (activeTool.value !== 'measure') {
    executeClick(e)
  } else {
    // 测距工具也用延迟防止意外
    handleMeasure(e.latlng.lat, e.latlng.lng)
  }
}

const executeClick = (e) => {
  const { lat, lng } = e.latlng

  switch (activeTool.value) {
    case 'marker':
      markerForm.latitude = lat
      markerForm.longitude = lng
      showAddMarkerPin(lat, lng)
      markerDialogVisible.value = true
      break

    case 'measure':
      handleMeasure(lat, lng)
      break

    case 'area':
      handleAreaMeasure(lat, lng)
      break

    case 'polyline':
      handleDrawPolyline(lat, lng)
      break

    case 'polygon':
      handleDrawPolygon(lat, lng)
      break

    case 'rectangle':
      handleDrawRectangle(e)
      break

    case 'circle':
      handleDrawCircle(e)
      break
  }
}

// ============ 测量距离（仿高德地图多段累计测距）============

// 计算累计总距离（米）
const getTotalDistance = (points) => {
  let total = 0
  for (let i = 1; i < points.length; i++) {
    total += calculateDistance(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1])
  }
  return total
}

// 清空测量图层
const clearMeasureLayers = () => {
  if (measureLayerGroup) {
    measureLayerGroup.clearLayers()
  }
  if (measurePreviewLine) {
    map.removeLayer(measurePreviewLine)
    measurePreviewLine = null
  }
  measureDotMarkers = []
  measureLabelMarkers = []
}

// 停止测量（取消，不保留结果）
const stopMeasure = () => {
  map.off('mousemove', onMeasureMouseMove)
  if (measureLayerGroup) map.removeLayer(measureLayerGroup)
  if (measurePreviewLine) { map.removeLayer(measurePreviewLine); measurePreviewLine = null }
  measurePoints = []
  measureDotMarkers = []
  measureLabelMarkers = []
  measureLayerGroup = null
  measurementResult.value = ''
  if (map) map.getContainer().style.cursor = ''
}

// 停止测面
const stopAreaMeasure = () => {
  if (measureAreaPolygon) { map.removeLayer(measureAreaPolygon); measureAreaPolygon = null }
  if (measureAreaLabel) { map.removeLayer(measureAreaLabel); measureAreaLabel = null }
  measureAreaPoints = []
  measurementResult.value = ''
}

// 鼠标移动预览线
const onMeasureMouseMove = (e) => {
  if (measurePoints.length === 0) return
  const last = measurePoints[measurePoints.length - 1]
  const cur = [e.latlng.lat, e.latlng.lng]

  if (measurePreviewLine) map.removeLayer(measurePreviewLine)
  measurePreviewLine = L.polyline([last, cur], {
    color: '#3388ff',
    weight: 2,
    dashArray: '6, 6',
    opacity: 0.8
  }).addTo(map)

  // 更新提示
  const dist = calculateDistance(last[0], last[1], cur[0], cur[1])
  const total = getTotalDistance(measurePoints) + dist
  measurementResult.value = `当前段: ${formatDistance(dist)} | 总计: ${formatDistance(total)} | 双击结束`
}

// 点击添加测量点
const handleMeasure = (lat, lng) => {
  // 初始化图层组
  if (!measureLayerGroup) {
    measureLayerGroup = L.layerGroup().addTo(map)
  }

  measurePoints.push([lat, lng])
  const idx = measurePoints.length - 1

  // 画点（圆点）
  const dot = L.circleMarker([lat, lng], {
    radius: idx === 0 ? 6 : 5,
    color: '#fff',
    weight: 2,
    fillColor: idx === 0 ? '#3388ff' : '#ff6b6b',
    fillOpacity: 1
  }).addTo(measureLayerGroup)
  measureDotMarkers.push(dot)

  if (idx === 0) {
    // 第一个点：仅提示
    measurementResult.value = '单击添加点，双击结束测量'
    // 注册鼠标移动预览
    map.on('mousemove', onMeasureMouseMove)

    // 起点标签
    const startLabel = L.marker([lat, lng], {
      icon: L.divIcon({
        className: '',
        html: `<div style="background:#fff;color:#333;padding:3px 7px;border-radius:3px;font-size:11px;white-space:nowrap;border:1px solid #ccc;box-shadow:0 1px 4px rgba(0,0,0,0.2);display:inline-block;">起点</div>`,
        iconSize: null,
        iconAnchor: [-8, 10]
      }),
      interactive: false
    }).addTo(measureLayerGroup)
    measureLabelMarkers.push(startLabel)
  } else {
    // 画线段
    const segment = L.polyline([measurePoints[idx - 1], measurePoints[idx]], {
      color: '#3388ff',
      weight: 3,
      opacity: 0.9
    }).addTo(measureLayerGroup)

    // 本段距离 & 累计
    const segDist = calculateDistance(
      measurePoints[idx - 1][0], measurePoints[idx - 1][1],
      lat, lng
    )
    const totalDist = getTotalDistance(measurePoints)

    // 节点标签
    const label = L.marker([lat, lng], {
      icon: L.divIcon({
        className: '',
        html: `<div style="background:#fff;color:#333;padding:3px 7px;border-radius:3px;font-size:11px;white-space:nowrap;border:1px solid #ccc;box-shadow:0 1px 4px rgba(0,0,0,0.2);line-height:1.6;display:inline-block;">
          <div>${formatDistance(segDist)}</div>
          <div style="color:#555;font-size:10px;">累计 ${formatDistance(totalDist)}</div>
        </div>`,
        iconSize: null,
        iconAnchor: [-8, 10]
      }),
      interactive: false
    }).addTo(measureLayerGroup)
    measureLabelMarkers.push(label)

    measurementResult.value = `已量 ${formatDistance(totalDist)} | 单击继续添加点 | 双击结束`
  }
}

// 双击结束测量
const finishMeasure = () => {
  if (measurePoints.length < 2) {
    stopMeasure()
    activeTool.value = ''
    return
  }

  // 停止预览
  map.off('mousemove', onMeasureMouseMove)
  if (measurePreviewLine) { map.removeLayer(measurePreviewLine); measurePreviewLine = null }

  const totalDist = getTotalDistance(measurePoints)

  // 终点标记
  if (measureLayerGroup) {
    const last = measurePoints[measurePoints.length - 1]
    L.circleMarker(last, {
      radius: 7,
      color: '#fff',
      weight: 2,
      fillColor: '#ff4500',
      fillOpacity: 1
    }).addTo(measureLayerGroup)

    L.marker(last, {
      icon: L.divIcon({
        className: '',
        html: `<div style="display:flex;align-items:center;gap:6px;background:#fff;color:#333;padding:4px 10px;border-radius:3px;font-size:12px;font-weight:bold;white-space:nowrap;border:1px solid var(--brand-primary);box-shadow:0 1px 4px rgba(0,0,0,0.2);">
          总计: ${formatDistance(totalDist)}
          <span data-measure-act="clear" aria-hidden="true" style="cursor:pointer;color:#f56c6c;font-weight:bold;line-height:1;" title="清除测量结果">❌</span>
        </div>`,
        iconSize: null,
        // 总计标签显示在终点右上方，避免与终点右下角的"段距离/累计"节点标签重叠
        iconAnchor: [16, -32]
      }),
      interactive: true
    }).addTo(measureLayerGroup)
  }

  measurementResult.value = `测量完成，总距离: ${formatDistance(totalDist)}`

  // drawnItems 保留测量结果
  if (drawnItems && measureLayerGroup) {
    // 将测量图层移入 drawnItems（清除时统一清）
    drawnItems.addLayer(measureLayerGroup)
    measureLayerGroup = null
  }

  measurePoints = []
  measureDotMarkers = []
  measureLabelMarkers = []
  activeTool.value = ''
  map.getContainer().style.cursor = ''

  setTimeout(() => { measurementResult.value = '' }, 4000)
}

// 测量面积
const handleAreaMeasure = (lat, lng) => {
  console.log('DEBUG handleAreaMeasure clicked, lat=', lat, 'lng=', lng, 'areaPoints=', measureAreaPoints.length)
  measureAreaPoints.push([lat, lng])
  const n = measureAreaPoints.length

  if (n < 3) {
    measurementResult.value = `已选择 ${n} 个点，还需 ${3 - n} 个`
    return
  }

  // 双击结束逻辑在 handleMapClick 内通过300ms间隔判断，不再单独绑定

  // 计算面积
  const area = calculateArea(measureAreaPoints.map(p => ({ lat: p[0], lng: p[1] })))
  const areaStr = formatArea(area)
  measurementResult.value = `面积: ${areaStr} | 单击继续加点 | 双击结束`

  // 绘制 polygon
  if (measureAreaPolygon) map.removeLayer(measureAreaPolygon)
  measureAreaPolygon = L.polygon(measureAreaPoints, {
    color: '#409eff',
    fillColor: '#409eff',
    fillOpacity: 0.2,
    weight: 2
  }).addTo(map)

  // 在 polygon 中心显示面积标签
  if (measureAreaLabel) map.removeLayer(measureAreaLabel)
  const center = measureAreaPolygon.getBounds().getCenter()
  measureAreaLabel = L.marker(center, {
    icon: L.divIcon({
      className: '',
      html: `<div style="background:#fff;color:#333;padding:5px 12px;border-radius:4px;font-size:13px;font-weight:bold;white-space:nowrap;border:1px solid var(--brand-primary);box-shadow:0 2px 6px rgba(0,0,0,0.2);display:inline-block;">
        面积: ${areaStr}
      </div>`,
      iconSize: null,
      iconAnchor: [0, 0]
    }),
    interactive: false
  }).addTo(map)
}

// 绘制折线
const handleDrawPolyline = (lat, lng) => {
  measurePoints.push([lat, lng])

  if (measurePoints.length === 1) {
    measurementResult.value = '继续点击添加点，右键结束'
  }

  if (measurePoints.length >= 2) {
    if (measureLine) map.removeLayer(measureLine)
    measureLine = L.polyline(measurePoints, {
      color: '#409eff',
      weight: 3
    }).addTo(map)

    drawnItems.addLayer(measureLine)
  }

  map.once('contextmenu', () => {
    measurePoints = []
    measurementResult.value = ''
    activeTool.value = ''
  })
}

// 绘制多边形
const handleDrawPolygon = (lat, lng) => {
  measurePoints.push([lat, lng])

  if (measurePoints.length < 3) {
    measurementResult.value = `已选择 ${measurePoints.length} 个点，还需 ${3 - measurePoints.length} 个`
  }

  if (measurePoints.length >= 3) {
    if (measureArea) map.removeLayer(measureArea)
    measureArea = L.polygon(measurePoints, {
      color: '#409eff',
      fillColor: '#409eff',
      fillOpacity: 0.3
    }).addTo(map)

    drawnItems.addLayer(measureArea)
    measurePoints = []
    measurementResult.value = ''
    activeTool.value = ''
  }
}

// 绘制矩形
const handleDrawRectangle = (e) => {
  if (!map) return
  const bounds = L.latLngBounds(e.latlng, e.latlng)
  const rect = L.rectangle(bounds, {
    color: '#409eff',
    fillColor: '#409eff',
    fillOpacity: 0.3
  }).addTo(map)
  drawnItems.addLayer(rect)
  activeTool.value = ''
  measurementResult.value = ''
}

// 绘制圆形
const handleDrawCircle = (e) => {
  if (!map) return
  
  // 清除之前的临时标记
  if (tempCircleMarker) {
    map.removeLayer(tempCircleMarker)
    tempCircleMarker = null
  }
  
  // 记录圆心，打开对话框让用户设置半径
  circleForm.center = e.latlng
  circleForm.centerText = `${e.latlng.lat.toFixed(6)}, ${e.latlng.lng.toFixed(6)}`
  circleForm.radius = 2
  circleForm.radius2 = null
  circleForm.radius3 = null
  circleForm.unit = 'km'
  
  // 显示小图钉标记
  const pinIcon = L.divIcon({
    html: `<div style="
      width: 16px;
      height: 22px;
      position: relative;
      filter: drop-shadow(0 1px 2px rgba(0,0,0,0.3));
    ">
      <svg viewBox="0 0 24 40" width="16" height="22" xmlns="http://www.w3.org/2000/svg">
        <path d="M12 0C5.4 0 0 5.4 0 12c0 9 12 28 12 28s12-19 12-28c0-6.6-5.4-12-12-12z" fill="#409eff"/>
        <circle cx="12" cy="12" r="4" fill="white"/>
      </svg>
    </div>`,
    className: '',
    iconSize: [16, 22],
    iconAnchor: [8, 22],
    popupAnchor: [0, -22]
  })
  
  tempCircleMarker = L.marker([e.latlng.lat, e.latlng.lng], {
    icon: pinIcon,
    zIndexOffset: 1000
  }).addTo(map)
  
  circleDialogVisible.value = true
}

// 确认绘制圆形
const confirmDrawCircle = () => {
  if (!circleForm.center) return
  // 转换半径单位
  let radius = circleForm.radius
  if (circleForm.unit === 'km') {
    radius = radius * 1000  // 公里转米
  }
  // 绘制圆形
  const circle = L.circle(circleForm.center, {
    radius: radius,
    color: '#409eff',
    fillColor: '#409eff',
    fillOpacity: 0.3
  }).addTo(map)
  drawnItems.addLayer(circle)
  
  // 移除蓝色小图钉，用黑色圆圈替代圆心
  if (tempCircleMarker) {
    map.removeLayer(tempCircleMarker)
    tempCircleMarker = null
  }
  
  // 在圆心添加黑色圆圈
  const centerIcon = L.circleMarker(circleForm.center, {
    radius: 8,
    color: '#000',
    fillColor: '#fff',
    fillOpacity: 1,
    weight: 3
  }).addTo(map)
  drawnItems.addLayer(centerIcon)
  
  circleDialogVisible.value = false
  activeTool.value = ''
  measurementResult.value = ''
  ElMessage.success(`已绘制圆形，半径 ${circleForm.radius}${circleForm.unit === 'm' ? '米' : '公里'}`)
}

// 构建所有门店热力图
const buildAllStoreHeatmap = () => {
  console.log('[热力图] buildAllStoreHeatmap 开始')
  console.log('[热力图] 当前选择: 我的门店=', showBusinessLayer.value, '竞品=', showCompetitorLayer.value, '品牌门店=', showBrandStoreLayer.value, '购物中心=', showShoppingCenterLayer.value)
  
  if (!map) return
  
  // 移除旧热力图
  if (heatmapLayer) {
    try { map.removeLayer(heatmapLayer) } catch(e) {}
  }
  
  const hmData = []
  
  // 1. 我的门店（只有开关开启时才包含）
  if (showBusinessLayer.value && markerStore.markers && markerStore.markers.length > 0) {
    const visibleIds = markerStore.visibleIds
    const data = (visibleIds && Array.isArray(visibleIds) && visibleIds.length > 0)
      ? markerStore.markers.filter(m => visibleIds.includes(m.id))
      : markerStore.markers
    data.forEach(m => {
      if (m.latitude && m.longitude) {
        hmData.push([m.latitude, m.longitude, 1])
      }
    })
    console.log('[热力图] 我的门店:', data.length)
  }
  
  // 2. 竞品门店（只有开关开启时才包含）
  if (showCompetitorLayer.value && competitorStore.activeCompetitors && competitorStore.activeCompetitors.length > 0) {
    const visibleIds = competitorStore.visibleIds
    const data = (visibleIds && Array.isArray(visibleIds) && visibleIds.length > 0)
      ? competitorStore.activeCompetitors.filter(c => visibleIds.includes(c.id))
      : competitorStore.activeCompetitors
    data.forEach(c => {
      if (c.latitude && c.longitude) {
        hmData.push([c.latitude, c.longitude, 1])
      }
    })
    console.log('[热力图] 竞品门店:', data.length)
  }
  
  // 3. 品牌门店（只有开关开启时才包含）
  if (showBrandStoreLayer.value && brandStoreStore.brandStores && brandStoreStore.brandStores.length > 0) {
    // v1.13.193：可见域走 store 的单一口径（同聚合：空数组 = 0 条）
    const data = brandStoreStore.visibleStores
    data.forEach(s => {
      if (s.latitude && s.longitude) {
        hmData.push([s.latitude, s.longitude, 1])
      }
    })
    console.log('[热力图] 品牌门店:', data.length)
  }
  
  // 4. 购物中心（只有开关开启时才包含）
  if (showShoppingCenterLayer.value && shoppingCenterStore.shoppingCenters && shoppingCenterStore.shoppingCenters.length > 0) {
    const visibleIds = shoppingCenterStore.visibleIds
    const data = (visibleIds && Array.isArray(visibleIds) && visibleIds.length > 0)
      ? shoppingCenterStore.shoppingCenters.filter(s => visibleIds.includes(s.id))
      : shoppingCenterStore.shoppingCenters
    data.forEach(s => {
      if (s.latitude && s.longitude) {
        hmData.push([s.latitude, s.longitude, 1])
      }
    })
    console.log('[热力图] 购物中心:', data.length)
  }
  
  console.log('[热力图] 总计:', hmData.length)
  
  if (hmData.length > 0) {
    heatmapLayer = L.heatLayer(hmData, { radius: 40, blur: 10, maxZoom: 17, max: 1.0, minOpacity: 0.5, gradient: { 0.2: '#0066ff', 0.4: '#00ddff', 0.6: '#44dd44', 0.8: '#ffcc00', 1.0: '#ff3300' } })
  }
}

// 切换热力图
const toggleHeatmap = () => {
  if (!map) return
  showHeatmap.value = !showHeatmap.value
  console.log('[toggleHeatmap] showHeatmap:', showHeatmap.value)
  
  if (showHeatmap.value) {
    showCluster.value = false
    console.log('[toggleHeatmap] 构建热力图')
    buildAllStoreHeatmap()
    if (heatmapLayer) {
      try { map.addLayer(heatmapLayer) } catch(e) {}
    }
    try {
      if (businessLayer && map.hasLayer(businessLayer)) {
        heatmapLayer.bringToBack()
      }
    } catch(e) {}
  } else {
    try {
      if (heatmapLayer && map.hasLayer(heatmapLayer)) map.removeLayer(heatmapLayer)
    } catch(e) {}
  }
  
  // 更新图层显示
  updateLayerDisplay()
}

// 切换聚合
const toggleCluster = () => {
  console.log('[toggleCluster] 开始, 当前showCluster:', showCluster.value)
  showCluster.value = !showCluster.value
  console.log('[toggleCluster] 切换后showCluster:', showCluster.value)
  if (showCluster.value) {
    showHeatmap.value = false
    console.log('[toggleCluster] 开始构建聚合图层')
    buildAllStoreCluster()
  }
  // 无论开启还是关闭聚合，都需要更新图层显示
  console.log('[toggleCluster] 调用updateLayerDisplay')
  updateLayerDisplay()
}

// ============================================================================
// 「全显示 / 聚合」切换（v1.13.454）
// ----------------------------------------------------------------------------
// 与上方 toggleCluster（统一聚合）不是一回事：
//   toggleCluster  = 把**多个图层**合并成一个聚合组（跨类型，气泡混在一起）
//   toggleShowAllPoints = 把**每个图层**的聚合宿主换成 L.layerGroup，逐点渲染，一个点都不合并
// 业主需求原话：「让用户可以根据需要选择全显示或聚合」。
//
// 🔴 阈值为什么是 5000：生产实测点量 —— 我的门店 3085 / 竞品 16676 / 品牌门店 35685 /
//    购物中心 7208，全开约 6.2 万。leaflet 逐点渲染在 3k 量级还能拖得动（v1.13.103 之前
//    就是 1904 家逐点跑的），上万点开始明显掉帧，6 万点基本卡死。
//    所以不是禁止，而是**让用户看见代价再决定**（业主选了「作用于所有已开启图层」）。
// ============================================================================
const ALL_POINTS_WARN_THRESHOLD = 5000

/**
 * 统计当前**已开启**图层的点数，供切换前的风险提示使用。
 * ⚠️ 这里取的是"将要渲染的点数"（经 visibleIds 筛选后），不是库里总数 ——
 *    品牌门店库里 3.5 万，用户只筛了 20 个品牌时不该报 3.5 万吓人。
 */
const countPointsForAllMode = () => {
  const parts = []
  let total = 0
  const push = (label, n) => {
    const v = Number(n) || 0
    if (v > 0) { parts.push(`${label} ${v.toLocaleString()}`); total += v }
  }
  // ⚠️ 空数组 ≠ 全显：各 load 函数里是 `visibleIds == null ? all : filter(ids)`
  //    ⇒ `[]` 表示「一个都不可见」，必须报 0，⛔ 不能因为 length 为 0 就回退成总数。
  const effective = (vis, arr) => {
    if (Array.isArray(vis)) return vis.length
    return Array.isArray(arr) ? arr.length : 0
  }

  if (showBusinessLayer.value) push('我的门店', effective(markerStore.visibleIds, markerStore.markers))
  if (showCompetitorLayer.value) push('竞品', effective(competitorStore.visibleIds, competitorStore.activeCompetitors))
  if (showBrandStoreLayer.value) {
    push('品牌门店', Array.isArray(brandStoreStore.visibleStores)
      ? brandStoreStore.visibleStores.length
      : effective(null, brandStoreStore.brandStores))
  }
  if (showShoppingCenterLayer.value) push('购物中心', effective(shoppingCenterStore.visibleIds, shoppingCenterStore.shoppingCenters))
  return { total, parts }
}

/**
 * 就地换容器的重建（v1.13.454）—— 只把已有 marker 搬进新宿主，**不重建 marker、不重新取数**
 *
 * 🔴 为什么不去走「重跑 loadXXX」那条路：
 *   ① 会重新 new 一遍几千个 marker + 重绑 popup / drag 事件，切一次模式要几百毫秒；
 *   ② 更要命的是**守卫冲突**：`tests/mapFirstPaintPrefetchGuard.test.js` 钉死了
 *      「购物中心图层**全文件 0 处**传 skipFetch」「竞品 / 品牌门店各**恰好 1 处**」——
 *      那条规则是为防「数据还没到就 skipFetch ⇒ 渲染 0 条且无后续触发点」。
 *      重建路径本来就不需要取数，搬容器才是正解，⛔ 别为了省事去动那条边界。
 *      （⚠️ 连注释里都别写出那些调用的字面量 —— 那条守卫是按字符串计数，写进注释就多算一处。）
 *   ③ marker 对象复用 ⇒ `myStoreMarkerMap` / 各 MarkerMap 里的引用继续有效（无需重建映射）。
 *
 * @param {L.LayerGroup|L.MarkerClusterGroup} oldLayer 现有图层
 * @param {boolean} isBusiness 是否「我的门店」图层 —— 它聚合是无条件的，⛔ 不能套 >500 阈值
 * @returns {L.LayerGroup|L.MarkerClusterGroup} 换好容器的新图层（原显隐状态被保留）
 */
const rehostLayer = (oldLayer, isBusiness = false) => {
  if (!oldLayer || !map) return oldLayer
  const children = typeof oldLayer.getLayers === 'function' ? oldLayer.getLayers() : []
  if (!children.length) return oldLayer   // 空图层不用换（下次 load 天然用新模式）
  // v1.13.456：门店图层走专用工厂（无条件聚合），其余图层才用「>500 才聚合」的自适应
  const next = isBusiness ? createBusinessLayerHost() : createPointLayerHost(children.length)
  const wasOnMap = map.hasLayer(oldLayer)
  if (wasOnMap) {
    try { map.removeLayer(oldLayer) } catch (e) { /* 已移除 */ }
  }
  // ⚠️ 直接 next.addLayer(child)：Leaflet 的 marker 不记录"父 group"，
  //    同一个 marker 可以先后属于多个 group，只要当刻只有新 group 在图上即可。
  children.forEach((child) => {
    try { next.addLayer(child) } catch (e) { /* 单个 marker 异常不拖垮整层 */ }
  })
  if (wasOnMap) {
    try { map.addLayer(next) } catch (e) { /* ignore */ }
  }
  return next
}

/**
 * 就地重建所有已加载的点位图层 —— 让 createPointLayerHost 按新模式重新选宿主。
 * 只处理「已经建好的图层」：没开的、没数据的层不动（它们下次 load 时天然用新模式）。
 */
const rebuildPointLayers = () => {
  if (businessLayer) businessLayer = rehostLayer(businessLayer, true)   // 门店：无条件聚合
  if (competitorLayer) competitorLayer = rehostLayer(competitorLayer)
  if (brandStoreLayer) brandStoreLayer = rehostLayer(brandStoreLayer)
  if (shoppingCenterLayer) shoppingCenterLayer = rehostLayer(shoppingCenterLayer)
  updateLayerDisplay()
}

const toggleShowAllPoints = async () => {
  if (!map) return
  const next = !showAllPoints.value

  if (next) {
    const { total, parts } = countPointsForAllMode()
    if (total > ALL_POINTS_WARN_THRESHOLD) {
      try {
        await ElMessageBox.confirm(
          `当前已开启图层共 <b>${total.toLocaleString()}</b> 个点位（${parts.join('、')}）。`
          + '全部逐点渲染会明显拖慢地图拖动，建议先在「显示门店」里关掉暂时不看的图层。'
          + '<br/><br/>仍要展开全部点位吗？',
          '全部展开可能卡顿',
          {
            confirmButtonText: '仍要展开',
            cancelButtonText: '取消',
            type: 'warning',
            dangerouslyUseHTMLString: true
          }
        )
      } catch (e) { return }   // 取消 ⇒ 保持原状，⛔ 不要"先切了再说"
    }
    // 与「统一聚合」「热力图」互斥：两者都是把点合并/铺满的渲染，与逐点显示不能共存
    if (showCluster.value) showCluster.value = false
    if (showHeatmap.value) {
      showHeatmap.value = false
      try { if (heatmapLayer && map.hasLayer(heatmapLayer)) map.removeLayer(heatmapLayer) } catch (e) {}
    }
  }

  showAllPoints.value = next
  rebuildPointLayers()
  ElMessage.success(next ? '已切换为全显示：点位逐个渲染，一家一家都看得见' : '已切换为聚合显示')
}

// 门店商圈：点击切换显示
const toggleStoreCircles = () => {
  if (showStoreCircles.value) {
    showStoreCircles.value = false
    storeCircleLegendItems.value = []
    storeCircleLegendVisible.value = false
    if (storeCircleLayer) {
      try { map.removeLayer(storeCircleLayer) } catch(e) {}
      storeCircleLayer = null
    }
  } else {
    storeCircleMode.value = 'overlap'
    storeCircleRadius.value = 1
    storeCircleModeDialogVisible.value = true
  }
}

// 选择门店商圈模式
const selectStoreCircleMode = (mode) => {
  storeCircleMode.value = mode
  storeCircleModeDialogVisible.value = false
  // 重置筛选为全选
  // 🔴 一律从 CIRCLE_FILTER_DEFAULTS 复制：⛔ 别再手写字面量（新增分类会被静默丢掉）
  if (mode === 'overlap') {
    storeCircleFilters.value.overlap = { ...CIRCLE_FILTER_DEFAULTS.overlap }
    restoreOverlapThresholds()  // 恢复上次设置的重叠率阈值
  } else if (mode === 'track') {
    storeCircleFilters.value.track = { ...CIRCLE_FILTER_DEFAULTS.track }
  } else if (mode === 'opportunity') {
    storeCircleFilters.value.opportunity = { ...CIRCLE_FILTER_DEFAULTS.opportunity }
    opportunityDensityThreshold.value = 2
    opportunityScope.value = 'viewport'
  } else {
    storeCircleFilters.value.competition = { ...CIRCLE_FILTER_DEFAULTS.competition }
  }
  storeCircleDialogVisible.value = true
}

// 门店状态筛选（与地图渲染/网点优化统一口径）：在营=已开业非候选；候选=重点候选/一般候选；在营+候选=非闭店；停业=闭店类
const filterStoreByStatus = (m) => {
  const f = myStoreStatusFilter.value
  if (f === 'all') return true
  const closed = isStoreClosed(m.store_status)
  const isCandidate = m.store_type === '重点候选' || m.store_type === '一般候选'
  if (f === 'closed') return closed
  if (f === 'candidate') return !closed && isCandidate
  if (f === 'open_candidate') return !closed
  return !closed && !isCandidate // 在营
}

// 应用门店商圈（生成圆形）
const applyStoreCircles = () => {
  storeCircleDialogVisible.value = false
  if (!map) { ElMessage.warning('地图未初始化'); return }
  if (storeCircleLayer) {
    try { map.removeLayer(storeCircleLayer) } catch(e) {}
    storeCircleLayer = null
  }
  let allStores = []

  // 1. 我的门店（开关开启且可见 + 门店状态筛选：与地图显示一致，停业/未显示门店不参与计算）
  if (showBusinessLayer.value && markerStore.markers) {
    let ms = markerStore.markers
    if (markerStore.visibleIds !== null && markerStore.visibleIds !== undefined) {
      ms = ms.filter(m => markerStore.visibleIds.includes(m.id))
    }
    ms = ms.filter(filterStoreByStatus)
    ms.forEach(m => {
      if (m.latitude && m.longitude) {
        // v1.13.345：带上 brand —— 网点优化要按「每家门店自己的品牌」取竞品集合
        allStores.push({ latitude: m.latitude, longitude: m.longitude, name: m.name, _type: '我的门店', city: m.city || '', brand: m.brand || '' })
      }
    })
  }

  // 2. 竞品门店（开关开启且可见）
  if (showCompetitorLayer.value && competitorStore.activeCompetitors) {
    let cs = competitorStore.activeCompetitors
    if (competitorStore.visibleIds !== null && competitorStore.visibleIds !== undefined) {
      cs = cs.filter(c => competitorStore.visibleIds.includes(c.id))
    }
    cs.forEach(c => {
      if (c.latitude && c.longitude) {
        allStores.push({ latitude: c.latitude, longitude: c.longitude, name: c.name, _type: '竞品', city: c.city || '' })
      }
    })
  }

  // 3. 品牌门店（开关开启且可见）
  if (showBrandStoreLayer.value && brandStoreStore.brandStores) {
    // v1.13.193：可见域走 store 的单一口径（含图层品牌勾选）
    const bs = brandStoreStore.visibleStores
    bs.forEach(b => {
      if (b.latitude && b.longitude) {
        allStores.push({ latitude: b.latitude, longitude: b.longitude, name: b.name, _type: '品牌门店', city: b.city || '' })
      }
    })
  }

  // 4. 购物中心（开关开启且可见）
  if (showShoppingCenterLayer.value && shoppingCenterStore.shoppingCenters) {
    let sc = shoppingCenterStore.shoppingCenters
    if (shoppingCenterStore.visibleIds !== null && shoppingCenterStore.visibleIds !== undefined) {
      sc = sc.filter(s => shoppingCenterStore.visibleIds.includes(s.id))
    }
    sc.forEach(s => {
      if (s.latitude && s.longitude) {
        allStores.push({ latitude: s.latitude, longitude: s.longitude, name: s.name, _type: '购物中心', city: s.city || '' })
      }
    })
  }

  const validStores = allStores
  if (validStores.length === 0) {
    ElMessage.warning('没有可见的门店数据')
    return
  }
  const radiusM = storeCircleRadius.value * 1000
  const R = radiusM
  const R2 = R * R

  if (storeCircleMode.value === 'opportunity') {
    // ==== 机会区分析模式：网格扫描竞品密度（0 成本，纯本地计算） ====
    // 竞品数据（不受显示开关影响，确保分析完整；按可见过滤）
    let allComps = []
    if (competitorStore.activeCompetitors) {
      allComps = competitorStore.activeCompetitors
      if (competitorStore.visibleIds !== null && competitorStore.visibleIds !== undefined) {
        allComps = allComps.filter(c => competitorStore.visibleIds.includes(c.id))
      }
    }
    const compPoints = allComps.filter(c => c.latitude && c.longitude)
    // v1.13.345：网格没有门店主体 ⇒ 按对话框里显式选择的「分析品牌」收窄。
    //   未选 / 该品牌未配置映射 ⇒ 全量；显式空集 ⇒ 空数组 ⇒ 直接提示无数据（⛔ 不回落全量）。
    let oppPoints = compPoints
    if (opportunityBrand.value) {
      const oppScopeMap = competitorStore.brandScopeMap || {}
      if (scopeBrandsFor(oppScopeMap, opportunityBrand.value) !== null) {
        oppPoints = compPointsForBrand(groupByBrand(compPoints), oppScopeMap, opportunityBrand.value) || []
      }
    }
    if (oppPoints.length === 0) {
      ElMessage.warning('没有竞品门店数据，无法分析机会区')
      return
    }

    // 确定扫描范围：当前视野（默认）或全部竞品外扩
    let bounds
    if (opportunityScope.value === 'viewport') {
      const b = map.getBounds()
      bounds = { minLat: b.getSouth(), maxLat: b.getNorth(), minLng: b.getWest(), maxLng: b.getEast() }
    } else {
      let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity
      oppPoints.forEach(c => {
        if (c.latitude < minLat) minLat = c.latitude
        if (c.latitude > maxLat) maxLat = c.latitude
        if (c.longitude < minLng) minLng = c.longitude
        if (c.longitude > maxLng) maxLng = c.longitude
      })
      const pad = 0.05
      bounds = { minLat: minLat - pad, maxLat: maxLat + pad, minLng: minLng - pad, maxLng: maxLng + pad }
    }

    // 网格化：1 度经度 ≈ 111km×cos(lat)，1 度纬度 ≈ 111km
    const gridKm = storeCircleRadius.value || 1
    const avgLat = (bounds.minLat + bounds.maxLat) / 2
    const latStep = gridKm / 111
    const lngStep = gridKm / (111 * Math.cos(avgLat * Math.PI / 180))

    // 统计每个网格的竞品数
    const gridCounts = {}
    oppPoints.forEach(c => {
      const gi = Math.floor(c.latitude / latStep)
      const gj = Math.floor(c.longitude / lngStep)
      const key = gi + '_' + gj
      gridCounts[key] = (gridCounts[key] || 0) + 1
    })

    // 计算全部网格的竞品数（含 0 竞品网格），用于分位分级
    const allCounts = []
    for (let gi = Math.floor(bounds.minLat / latStep); gi <= Math.floor(bounds.maxLat / latStep); gi++) {
      for (let gj = Math.floor(bounds.minLng / lngStep); gj <= Math.floor(bounds.maxLng / lngStep); gj++) {
        const key = gi + '_' + gj
        allCounts.push({ gi, gj, count: gridCounts[key] || 0 })
      }
    }
    if (allCounts.length > 400) {
      ElMessage.warning(`扫描区域过大（${allCounts.length} 个网格），请缩小视野或调大网格大小`)
      return
    }

    // 密度分级：0=机会区(≤阈值)，1=中密度(≤2×阈值)，2=高密度(>2×阈值)
    const threshold = opportunityDensityThreshold.value || 2
    const layer = L.layerGroup().addTo(map)
    const oppFilters = storeCircleFilters.value.opportunity
    let oppCount = 0, midCount = 0, highCount = 0

    allCounts.forEach(({ gi, gj, count }) => {
      const lat = (gi + 0.5) * latStep
      const lng = (gj + 0.5) * lngStep
      // 网格中心在视野外跳过（避免边缘半格）
      if (opportunityScope.value === 'viewport') {
        if (lat < bounds.minLat || lat > bounds.maxLat || lng < bounds.minLng || lng > bounds.maxLng) return
      }
      let color, level
      if (count <= threshold) {
        color = '#67c23a'; level = 'lowDensity'; oppCount++
      } else if (count <= threshold * 2) {
        color = '#e6a23c'; level = 'mediumDensity'; midCount++
      } else {
        color = '#f56c6c'; level = 'highDensity'; highCount++
      }
      if (!oppFilters[level]) return
      const rect = L.rectangle([[lat - latStep / 2, lng - lngStep / 2], [lat + latStep / 2, lng + lngStep / 2]], {
        color: color,
        weight: 1,
        fillColor: color,
        fillOpacity: count === 0 ? 0.25 : 0.4,
        interactive: false
      })
      rect.bindTooltip(`竞品 ${count} 家`, { permanent: false, direction: 'center' })
      layer.addLayer(rect)
    })

    // 图例
    const legendMap = [
      { key: 'lowDensity', color: '#67c23a', label: `机会区（竞品≤${threshold}）`, count: oppCount },
      { key: 'mediumDensity', color: '#e6a23c', label: `中密度区（${threshold}~${threshold * 2}）`, count: midCount },
      { key: 'highDensity', color: '#f56c6c', label: `高密度区（>${threshold * 2}）`, count: highCount }
    ]
    storeCircleLegendItems.value = legendMap
      .filter(item => oppFilters[item.key])
      .map(item => ({ key: item.key, color: item.color, label: item.label, stores: [], count: item.count }))
    storeCircleLegendVisible.value = true
    storeCircleLayer = layer
    expandedLegendCategory.value = null
    ElMessage.success(`分析完成：机会区 ${oppCount} 个网格、中密度 ${midCount} 个、高密度 ${highCount} 个（0 成本）`)
    return
  }

  if (storeCircleMode.value === 'competition') {
    // ==== 门店竞争数模式 ====
    // 竞争计算使用全量"我的门店"和"竞品"数据（不受显示开关影响，确保分析完整）
    let allMyStores = []
    if (markerStore.markers) {
      allMyStores = markerStore.markers
      if (markerStore.visibleIds !== null && markerStore.visibleIds !== undefined) {
        allMyStores = allMyStores.filter(m => markerStore.visibleIds.includes(m.id))
      }
    }
    let allComps = []
    if (competitorStore.activeCompetitors) {
      allComps = competitorStore.activeCompetitors
      if (competitorStore.visibleIds !== null && competitorStore.visibleIds !== undefined) {
        allComps = allComps.filter(c => competitorStore.visibleIds.includes(c.id))
      }
      // 按选择的竞争品牌过滤（空 = 全部）
      if (competitionBrands.value.length > 0) {
        allComps = allComps.filter(c => competitionBrands.value.includes(c.brand))
      }
    }
    const myStorePoints = allMyStores.filter(s => s.latitude && s.longitude).map(s => ({ lat: s.latitude, lng: s.longitude }))
    // 注意: compPoints 必须保留 brand 字段 —— 数量筛选按品牌统计 brandCounts[b]
    // (此前 map 成 {lat,lng} 丢弃 brand → p.brand 恒为 undefined → brandCounts['大米先生']=0
    //  → eq 全筛掉(0结果)/lte 全放行/gte 全筛掉, 筛选形同虚设, v1.13.80-dev 已实测复现)
    const compPoints = allComps.filter(s => s.latitude && s.longitude).map(s => ({ lat: s.latitude, lng: s.longitude, brand: s.brand }))

    // v1.13.345：按「每家门店自己的自有品牌」分池取竞品（344 遗留：原先是竞品页选中品牌的全局口径）
    //   · 只有「我的门店」分池；竞品/品牌门店/购物中心作圆心时不筛（否则会把自己排除）
    //   · 未配置 ⇒ 直接用全量数组（不复制）；显式空集 ⇒ 空数组 ⇒ 圈内竞品恒 0（⛔ 不得回退全量）
    //   · 预分组 groupByBrand，避免每店对全量竞品重复做归一
    const scopeMap = competitorStore.brandScopeMap || {}
    const hasMapping = Object.keys(scopeMap).length > 0
    const compsByBrand = groupByBrand(compPoints)
    const poolCache = new Map()
    const scopedBrandKeys = new Set()
    // v1.13.435：返回 { points, gap, scope }
    //   gap 非空 ⇒ 「本次给不出竞品数」，⛔ 不能当 0 家 —— 0 会被着成「无竞品」＝绿灯，
    //   而那正是最误导的结论（条件不成立 ≠ 这块地没人竞争）。
    const compPoolFor = (store) => {
      if (!store || store._type !== '我的门店') return { points: compPoints, gap: '', scope: 'other' }
      const key = String(store.brand || '')
      // 只有「账号本来就配了映射」时，空品牌才是问题；零映射的老账号仍走全量（老行为不变）
      if (!key) return hasMapping ? { points: null, gap: '门店未填品牌', scope: 'none' } : { points: compPoints, gap: '', scope: 'full' }
      if (poolCache.has(key)) return poolCache.get(key)
      const allowed = scopeBrandsFor(scopeMap, key)
      let out
      if (allowed === null) {
        out = { points: compPoints, gap: '', scope: 'full' }
      } else if (allowed.length === 0) {
        out = { points: null, gap: `「${key}」的竞品映射为空`, scope: 'none' }
      } else {
        const pool = compPointsForBrand(compsByBrand, scopeMap, key)
        // 勾选的「竞争品牌」∩ 该店映射 = ∅ ⇒ 条件不成立（⛔ 不是 0 家）
        out = (competitionBrands.value.length > 0 && pool.length === 0)
          ? { points: null, gap: `所选竞争品牌不在「${key}」映射内`, scope: 'none' }
          : { points: pool, gap: '', scope: 'mapped' }
        if (out.scope === 'mapped') scopedBrandKeys.add(key)
      }
      poolCache.set(key, out)
      return out
    }

    storeCircleLayer = L.layerGroup().addTo(map)
    const compFilters = storeCircleFilters.value.competition
    let drawnCount = 0
    let gapCount = 0
    // 重置城市分布统计
    const stats = { noMyNoComp: {}, hasMyNoComp: {}, noMyHasComp: {}, hasMyHasComp: {}, notApplicable: {} }
    const results = []
    validStores.forEach((store) => {
      // 计算该店半径内有多少"其他"我的门店和竞品（排除圆心门店自身，d>0）
      let myCount = 0
      let compCount = 0
      const brandCounts = {}
      const { points: compPool, gap, scope } = compPoolFor(store)
      for (const p of myStorePoints) {
        const d = calculateDistance(store.latitude, store.longitude, p.lat, p.lng)
        if (d > 0 && d <= radiusM) myCount++
      }
      if (gap) {
        // 条件不成立：画灰虚线单独一类，⛔ 不落进任何「无竞品」档
        const gapCity = store.city || '未知'
        results.push({ lat: store.latitude, lng: store.longitude, city: gapCity, filterKey: 'notApplicable', name: store.name, _type: store._type })
        stats.notApplicable[gapCity] = (stats.notApplicable[gapCity] || 0) + 1
        gapCount++
        if (compFilters.notApplicable === false) return
        drawnCount++
        const gapCircle = L.circle([store.latitude, store.longitude], {
          radius: radiusM, color: '#909399', fillColor: '#909399',
          fillOpacity: 0.05, weight: 2, dashArray: '5,5'
        })
        gapCircle.bindTooltip(`[${store._type}] ${store.name || '未知'} - 不适用：${gap}（我的:${myCount}）`, { sticky: true })
        storeCircleLayer.addLayer(gapCircle)
        return
      }
      for (const p of compPool) {
        const d = calculateDistance(store.latitude, store.longitude, p.lat, p.lng)
        if (d > 0 && d <= radiusM) {
          compCount++
          const b = p.brand || '未知品牌'
          brandCounts[b] = (brandCounts[b] || 0) + 1
        }
      }
      // 按品牌数量筛选：仅绘制圈内该品牌数量满足条件的门店（多品牌需同时满足；any=只过滤品牌不筛数量）
      const limits = competitionBrandLimits.value
      const cmps = competitionBrandCmp.value
      let brandFilterPass = true
      for (const b of competitionBrands.value) {
        const cmp = cmps[b] || 'any'
        if (cmp === 'any') continue
        const n = brandCounts[b] || 0
        const lim = limits[b] ?? 2
        if (cmp === 'eq' && n !== lim) { brandFilterPass = false; break }
        if (cmp === 'lte' && n > lim) { brandFilterPass = false; break }
        if (cmp === 'gte' && n < lim) { brandFilterPass = false; break }
      }
      if (!brandFilterPass) return   // 不满足数量筛选 → 该圈不绘制

      let color
      let label
      let filterKey
      // v1.13.435：跨品牌标注 —— 每个圈按本店品牌取池，数字之间不可横向比较，
      //   所以圈上直接写明「按哪个品牌的口径」。未配置映射的圈不标（与老行为一致）。
      const scopeTag = scope === 'mapped' ? `（${store.brand}口径）` : ''
      if (myCount === 0 && compCount === 0) {
        color = '#f59e0b'    // 橙色：无门店无竞品
        label = `我的:${myCount} 竞品:${compCount}${scopeTag}`
        filterKey = 'noMyNoComp'
      } else if (myCount > 0 && compCount === 0) {
        color = '#409eff'    // 蓝色：有门店无竞品
        label = `我的:${myCount} 竞品:${compCount}${scopeTag}`
        filterKey = 'hasMyNoComp'
      } else if (myCount === 0 && compCount > 0) {
        color = '#ff69b4'    // 粉色：无门店有竞品
        label = `我的:${myCount} 竞品:${compCount}${scopeTag}`
        filterKey = 'noMyHasComp'
      } else {
        color = '#67c23a'    // 绿色：既有门店又有竞品
        label = `我的:${myCount} 竞品:${compCount}${scopeTag}`
        filterKey = 'hasMyHasComp'
      }

      // 记录分类+城市（供图例城市分布统计与定位）
      const city = store.city || '未知'
      results.push({ lat: store.latitude, lng: store.longitude, city, filterKey, name: store.name, _type: store._type })
      stats[filterKey][city] = (stats[filterKey][city] || 0) + 1

      // 根据筛选条件决定是否绘制
      if (!compFilters[filterKey]) return
      drawnCount++

      const circle = L.circle([store.latitude, store.longitude], {
        radius: radiusM,
        color: color,
        fillColor: color,
        fillOpacity: 0.12,
        weight: 2
      })
      circle.bindTooltip(`[${store._type}] ${store.name || '未知'} - ${label}`, { sticky: true })
      circle.on('click', () => openCompetitionRadar(store.latitude, store.longitude, radiusM, store))
      storeCircleLayer.addLayer(circle)
    })
    competitionCityStats.value = stats
    competitionStoreResults.value = results
    expandedLegendCategory.value = null
    showStoreCircles.value = true
    // 构建图例——只显示已勾选的项
    const compLegendMap = [
      { key: 'noMyNoComp', color: '#f59e0b', label: '无我的门店 + 无竞品' },
      { key: 'hasMyNoComp', color: '#409eff', label: '有我的门店 + 无竞品' },
      { key: 'noMyHasComp', color: '#ff69b4', label: '无我的门店 + 有竞品' },
      { key: 'hasMyHasComp', color: '#67c23a', label: '有我的门店 + 有竞品' },
      { key: 'notApplicable', color: '#909399', label: '不适用（无法按品牌取竞品池）' }
    ]
    // `!== false`：老状态的筛选对象可能缺键（历史遗留），缺键视为可见 ⛔ 不是隐藏
    storeCircleLegendItems.value = compLegendMap.filter(item => compFilters[item.key] !== false).map(item => ({ key: item.key, color: item.color, label: item.label }))
    storeCircleLegendVisible.value = true
    console.log('[legend] competition mode - visibility set to', storeCircleLegendVisible.value, 'items:', storeCircleLegendItems.value.length)
    const totalInFilter = drawnCount
    ElMessage.success(`已为 ${totalInFilter} 家门店生成 ${storeCircleRadius.value}km 竞争分析${scopedBrandKeys.size ? `（${scopedBrandKeys.size} 个自有品牌已按映射取竞品）` : ''}${gapCount ? `；${gapCount} 家不适用（灰圈，原因见 tip）` : ''}${drawnCount + gapCount < validStores.length ? `（${validStores.length - drawnCount - gapCount} 家因品牌数量筛选未显示）` : ''}`)
    sceneDone.competition = true
    return
  }

  if (storeCircleMode.value === 'track') {
    // ==== 竞争追踪模式：以指定竞争品牌门店为中心 ====
    if (!trackBrand.value) {
      ElMessage.warning('请选择要追踪的竞争品牌')
      storeCircleDialogVisible.value = true
      return
    }

    // 圆心：指定品牌的竞品门店（可见过滤）
    let trackStores = []
    if (competitorStore.activeCompetitors) {
      // v1.13.434：与「排除追踪品牌」同一套归一比较，⛔ 别一边精确一边归一（会漏掉变体写法）
      const trackKey = normBrand(trackBrand.value)
      trackStores = competitorStore.activeCompetitors.filter(c => normBrand(c.brand) === trackKey)
      if (competitorStore.visibleIds !== null && competitorStore.visibleIds !== undefined) {
        trackStores = trackStores.filter(c => competitorStore.visibleIds.includes(c.id))
      }
    }
    trackStores = trackStores.filter(c => c.latitude && c.longitude)
    if (trackStores.length === 0) {
      ElMessage.warning(`没有找到品牌「${trackBrand.value}」的门店`)
      storeCircleDialogVisible.value = true
      return
    }

    // 我的门店（可见过滤）
    let allMyStores = []
    if (markerStore.markers) {
      allMyStores = markerStore.markers
      if (markerStore.visibleIds !== null && markerStore.visibleIds !== undefined) {
        allMyStores = allMyStores.filter(m => markerStore.visibleIds.includes(m.id))
      }
    }
    // v1.13.434：按反查到的自有品牌收窄 —— 追踪寿司郎时，食其家不算「我的门店」
    const tScope = trackScope.value
    if (tScope.scoped) {
      const ownKeys = new Set(tScope.ownBrands.map(normBrand))
      allMyStores = allMyStores.filter(s => ownKeys.has(normBrand(s.brand)))
    }
    const myStorePoints = allMyStores.filter(s => s.latitude && s.longitude).map(s => ({ lat: s.latitude, lng: s.longitude }))

    // 其他竞品（排除指定品牌，可见过滤）
    let otherComps = []
    if (competitorStore.activeCompetitors) {
      // 🔴 v1.13.434：原为精确串比较 `c.brand !== trackBrand`，品牌名有空格/大小写差异会漏
      const trackKey = normBrand(trackBrand.value)
      otherComps = competitorStore.activeCompetitors.filter(c => normBrand(c.brand) !== trackKey)
      if (competitorStore.visibleIds !== null && competitorStore.visibleIds !== undefined) {
        otherComps = otherComps.filter(c => competitorStore.visibleIds.includes(c.id))
      }
      // 收窄到「该自有品牌映射内」的竞品（⛔ 不收窄 ⇒ 麦当劳/肯德基也进「其他竞品」）
      if (tScope.scoped) {
        const compKeys = new Set(tScope.compBrands.map(normBrand))
        otherComps = otherComps.filter(c => compKeys.has(normBrand(c.brand)))
      }
    }
    // 反查不到映射时按全量算，但必须明示（⛔ 静默给一个「什么都算进来」的图）
    if (!tScope.scoped) {
      ElMessage.warning({ message: trackScopeText.value + '（结果会偏多）', duration: 6000, showClose: true })
    }
    const otherCompPoints = otherComps.filter(s => s.latitude && s.longitude).map(s => ({ lat: s.latitude, lng: s.longitude }))

    storeCircleLayer = L.layerGroup().addTo(map)
    const trackFilters = storeCircleFilters.value.track
    let drawnCount = 0
    const stats = { noMyNoOther: {}, hasMyNoOther: {}, noMyHasOther: {}, hasMyHasOther: {} }
    const results = []
    trackStores.forEach((store) => {
      // 半径内我的门店数（排除自身，自身是竞品不在myStorePoints）
      let myCount = 0
      let compCount = 0
      for (const p of myStorePoints) {
        const d = calculateDistance(store.latitude, store.longitude, p.lat, p.lng)
        if (d > 0 && d <= radiusM) myCount++
      }
      for (const p of otherCompPoints) {
        const d = calculateDistance(store.latitude, store.longitude, p.lat, p.lng)
        if (d > 0 && d <= radiusM) compCount++
      }

      let color
      let label
      let filterKey
      if (myCount === 0 && compCount === 0) {
        color = '#f59e0b'    // 橙色：无我的门店无其他竞品
        label = `我的:${myCount} 其他竞品:${compCount}`
        filterKey = 'noMyNoOther'
      } else if (myCount > 0 && compCount === 0) {
        color = '#409eff'    // 蓝色：有我的门店无其他竞品
        label = `我的:${myCount} 其他竞品:${compCount}`
        filterKey = 'hasMyNoOther'
      } else if (myCount === 0 && compCount > 0) {
        color = '#ff69b4'    // 粉色：无我的门店有其他竞品
        label = `我的:${myCount} 其他竞品:${compCount}`
        filterKey = 'noMyHasOther'
      } else {
        color = '#67c23a'    // 绿色：有我的门店有其他竞品
        label = `我的:${myCount} 其他竞品:${compCount}`
        filterKey = 'hasMyHasOther'
      }

      const city = store.city || '未知'
      results.push({ lat: store.latitude, lng: store.longitude, city, filterKey, name: store.name, _type: store._type })
      stats[filterKey][city] = (stats[filterKey][city] || 0) + 1

      // 根据筛选条件决定是否绘制
      if (!trackFilters[filterKey]) return
      drawnCount++
      const circle = L.circle([store.latitude, store.longitude], {
        radius: radiusM,
        color: color,
        fillColor: color,
        fillOpacity: 0.12,
        weight: 2
      })
      circle.bindTooltip(`[${store._type}] ${store.name || '未知'} - ${label}`, { sticky: true })
      storeCircleLayer.addLayer(circle)
    })
    competitionCityStats.value = stats
    competitionStoreResults.value = results
    expandedLegendCategory.value = null
    showStoreCircles.value = true
    const trackLegendMap = [
      { key: 'noMyNoOther', color: '#f59e0b', label: '无我的门店 + 无其他竞品' },
      { key: 'hasMyNoOther', color: '#409eff', label: '有我的门店 + 无其他竞品' },
      { key: 'noMyHasOther', color: '#ff69b4', label: '无我的门店 + 有其他竞品' },
      { key: 'hasMyHasOther', color: '#67c23a', label: '有我的门店 + 有其他竞品' }
    ]
    storeCircleLegendItems.value = trackLegendMap.filter(item => trackFilters[item.key]).map(item => ({ key: item.key, color: item.color, label: item.label }))
    storeCircleLegendVisible.value = true
    ElMessage.success(`已为 ${trackBrand.value} 的 ${drawnCount} 家门店生成 ${storeCircleRadius.value}km 竞争门店追踪${drawnCount < trackStores.length ? `（${trackStores.length - drawnCount} 家因筛选未显示）` : ''}`)
    sceneDone.siteRival = true    // v1.13.260 单店评估第4步：竞争追踪生成
    return
  }

  // ==== 门店重合度模式（4档分类，阈值可手动设置） ====
  // 阈值校验：高阈值必须大于低阈值
  const highPct = overlapHighThreshold.value
  const lowPct = overlapLowThreshold.value
  if (highPct <= lowPct) {
    ElMessage.warning('高阈值必须大于低阈值')
    storeCircleDialogVisible.value = true
    return
  }
  const highRatio = highPct / 100
  const lowRatio = lowPct / 100

  // 🔴 v1.13.435：蚕食＝我的门店之间互相吃掉。原来用 validStores（四图层合并）算重叠矩阵，
  //   只要开着竞品图层，竞品圆就被算成「蚕食」——名字叫「自家相互蚕食」，算的却不是自家。
  //   品牌门店/购物中心同理剔除；跨品牌（食其家↔滨寿司）仍计入，属集团层面蚕食。
  const overlapStores = validStores.filter(s => s._type === '我的门店')
  if (overlapStores.length < 2) {
    ElMessage.warning('可见的「我的门店」少于 2 家，无法计算重叠度')
    return
  }

  // 计算任意两个门店之间的距离
  const distMatrix = overlapStores.map((a, i) =>
    overlapStores.map((b, j) => {
      if (i === j) return Infinity
      const dlat = (a.latitude - b.latitude) * Math.PI / 180
      const dlon = (a.longitude - b.longitude) * Math.PI / 180
      const lat1 = a.latitude * Math.PI / 180
      const lat2 = b.latitude * Math.PI / 180
      const aa = Math.sin(dlat/2) * Math.sin(dlat/2) +
                 Math.cos(lat1) * Math.cos(lat2) * Math.sin(dlon/2) * Math.sin(dlon/2)
      return 2 * 6371000 * Math.atan2(Math.sqrt(aa), Math.sqrt(1-aa))
    })
  )

  // 计算每个门店的最大重叠百分比（4档着色）
  const circleColors = overlapStores.map((store, idx) => {
    let maxOverlap = 0
    for (let j = 0; j < overlapStores.length; j++) {
      if (idx === j) continue
      const d = distMatrix[idx][j]
      if (d >= 2 * R) continue // 不重叠
      const overlapArea = 2 * R2 * Math.acos(d / (2 * R)) - (d / 2) * Math.sqrt(4 * R2 - d * d)
      const overlapPct = overlapArea / (Math.PI * R2)
      if (overlapPct > maxOverlap) maxOverlap = overlapPct
    }
    if (maxOverlap >= highRatio) return '#f56c6c'  // 高重叠：≥高阈值
    if (maxOverlap >= lowRatio) return '#e6a23c'   // 中重叠：低阈值~高阈值
    if (maxOverlap > 0) return '#409eff'           // 低重叠：0~低阈值
    return '#909399'                               // 无重叠
  })

  storeCircleLayer = L.layerGroup().addTo(map)
  const overlapFilters = storeCircleFilters.value.overlap
  let drawnCount = 0
  overlapStores.forEach((store, idx) => {
    const color = circleColors[idx]
    // 根据筛选条件决定是否绘制
    let filterKey
    if (color === '#f56c6c') filterKey = 'overlapHigh'
    else if (color === '#e6a23c') filterKey = 'overlapMid'
    else if (color === '#409eff') filterKey = 'overlapLow'
    else filterKey = 'overlapNone'
    if (!overlapFilters[filterKey]) return
    drawnCount++

    const circle = L.circle([store.latitude, store.longitude], {
      radius: radiusM,
      color: color,
      fillColor: color,
      fillOpacity: 0.12,
      weight: 2
    })
    circle.bindTooltip(`[${store._type}] ${store.name || '未知'} - ${storeCircleRadius.value}km`, { sticky: true })
    storeCircleLayer.addLayer(circle)
  })
  showStoreCircles.value = true
  // 构建图例——只显示已勾选的项，并附带各分类下的门店列表（供展开/复制）
  const overlapLegendMap = [
    { key: 'overlapHigh', color: '#f56c6c', label: `重叠率 ≥${highPct}%` },
    { key: 'overlapMid', color: '#e6a23c', label: `${lowPct}% ≤ 重叠率 < ${highPct}%` },
    { key: 'overlapLow', color: '#409eff', label: `0 < 重叠率 < ${lowPct}%` },
    { key: 'overlapNone', color: '#909399', label: '无重叠' }
  ]
  // 将门店按重叠档位分组（使用 overlapStores 与 circleColors 一一对应）
  const overlapGroups = {}
  overlapStores.forEach((store, idx) => {
    const color = circleColors[idx]
    const key = overlapLegendMap.find(m => m.color === color)?.key || 'overlapNone'
    if (!overlapGroups[key]) overlapGroups[key] = []
    overlapGroups[key].push(store.name || '未知门店')
  })
  storeCircleLegendItems.value = overlapLegendMap
    .filter(item => overlapFilters[item.key])
    .map(item => ({ key: item.key, color: item.color, label: item.label, stores: overlapGroups[item.key] || [] }))
  storeCircleLegendVisible.value = true
  saveOverlapThresholds()  // 保存本次设置的重叠率阈值
  console.log('[legend] overlap mode - visibility set to', storeCircleLegendVisible.value, 'items:', storeCircleLegendItems.value.length)
  ElMessage.success(`已为 ${drawnCount} 家「我的门店」生成 ${storeCircleRadius.value}km 重叠圈（仅门店之间，含跨品牌）${drawnCount < overlapStores.length ? `（${overlapStores.length - drawnCount} 家因筛选未显示）` : ''}`)
  sceneDone.overlap = true
}

// 城市商圈
const openCityTradeArea = async () => {
  if (cityTradeAreaLayer) {
    // 已显示，点击时清除
    map.removeLayer(cityTradeAreaLayer)
    cityTradeAreaLayer = null
    return
  }
  cityTradeAreaVisible.value = true
  cityTradeAreaLoading.value = true
  cityTradeAreaList.value = []
  try {
    const res = await fetch(`/api/shapefiles?category=other`, {
      headers: { Authorization: `Bearer ${userStore.token}` }
    })
    const json = await res.json()
    const files = json.data || []
    // 按城市分组：从文件名提取城市名（如"上海商圈"->"上海"、"上海.zip"->"上海"）
    const cityMap = {}
    files.forEach(f => {
      // 用 shapefile name 中的城市名
      // ⚠️ 必须同时剥掉 .zip 后缀：存量 16 城的 name 是「上海.zip」，
      // 漏了就会在弹窗里显示成「上海.zip（151 个商圈）」（v1.13.276 修）
      let cityName = f.name.replace(/商圈/g, '').replace(/区域/g, '').replace(/\.zip$/i, '').trim()
      if (!cityName) cityName = f.name
      if (!cityMap[cityName]) {
        cityMap[cityName] = { name: cityName, ids: [], count: 0 }
      }
      cityMap[cityName].ids.push(f.id)
      // ⚠️ 弹窗里写的是「N 个商圈」，所以必须累加**要素数**而不是文件数：
      //    每城恰好 1 个 zip，用 files.length 会让每个城市都显示「1 个商圈」
      //    （上海实际 177 个）。v1.13.276 修。
      cityMap[cityName].count += (f.feature_count || 0)
    })
    cityTradeAreaList.value = Object.values(cityMap)
  } catch (e) {
    console.error('[cityTradeArea] 获取城市列表失败:', e)
    ElMessage.error('获取城市商圈数据失败')
  } finally {
    cityTradeAreaLoading.value = false
  }
}

// 城市商圈 - 对话框确认
const onCityTradeAreaConfirm = (selectedCities) => {
  loadCityTradeArea(selectedCities)
}

const loadCityTradeArea = async (selectedCities) => {
  if (!map) { ElMessage.warning('地图未初始化'); return }
  cityTradeAreaVisible.value = false
  cityTradeAreaLoading.value = true
  // 清除已有图层
  if (cityTradeAreaLayer) {
    map.removeLayer(cityTradeAreaLayer)
    cityTradeAreaLayer = null
  }
  try {
    // 先获取所有 other 类 shapefile
    const listRes = await fetch(`/api/shapefiles?category=other`, {
      headers: { Authorization: `Bearer ${userStore.token}` }
    })
    const listJson = await listRes.json()
    const allFiles = listJson.data || []
    // 筛选出选中城市对应的文件
    const cityFileIds = []
    cityTradeAreaList.value.forEach(city => {
      if (selectedCities.includes(city.name)) {
        cityFileIds.push(...city.ids)
      }
    })
    if (cityFileIds.length === 0) {
      ElMessage.warning('请选择至少一个城市')
      return
    }
    // 逐个获取完整 GeoJSON
    cityTradeAreaLayer = L.layerGroup().addTo(map)
    let totalFeatures = 0
    for (let i = 0; i < cityFileIds.length; i++) {
      const fid = cityFileIds[i]
      const res = await fetch(`/api/shapefiles/${fid}`, {
        headers: { Authorization: `Bearer ${userStore.token}` }
      })
      const json = await res.json()
      const geojson = json.data?.geojson
      if (!geojson || !geojson.features) continue
      const colorIdx = i % CITY_TRADE_AREA_COLORS.length
      const fillColor = CITY_TRADE_AREA_COLORS[colorIdx]
      const borderColor = fillColor
      const NAME_FIELDS = ['名称', 'name', 'Name', 'NAME']
      const layer = L.geoJSON(geojson, {
        style: {
          color: borderColor,
          weight: 2,
          fillColor: fillColor,
          fillOpacity: 0.15
        },
        onEachFeature: (feature, featureLayer) => {
          let name = ''
          for (const field of NAME_FIELDS) {
            if (feature.properties && feature.properties[field]) {
              name = feature.properties[field]
              break
            }
          }
          if (name) {
            featureLayer.bindTooltip(name, { sticky: true })
          }
        }
      })
      cityTradeAreaLayer.addLayer(layer)
      totalFeatures += geojson.features.length
    }
    ElMessage.success(`已显示 ${selectedCities.length} 个城市的 ${totalFeatures} 个商圈面`)
    sceneDone.cityArea = true
  } catch (e) {
    console.error('[cityTradeArea] 加载商圈数据失败:', e)
    handleApiError(e, { context: '加载商圈数据' })
  } finally {
    cityTradeAreaLoading.value = false
  }
}

/**
 * 场景引导的动作分发（v1.13.256）。
 * 🔴 只做「把人送到正确的入口」，**不在这里重新实现业务逻辑** —— 全部转调已有方法。
 * 🔴 开店余地是 VIP 门禁功能：必须走 utils/vipGate.js 的 requireVip（单一入口），
 *    ⛔ 不能直接置 potentialVisible = true，否则绕过门禁。
 */
const runSceneAction = async (action) => {
  switch (action) {
    case 'cityArea':
      openCityTradeArea()
      break
    case 'population':
      // ⚠️ 引导第 2 步的完成判据是「圆心＋半径跑出结果」（sceneDone.population），
      //    所以这里**必须直达地图选点**；若走二选一弹窗，用户选了「选择城市」就永远打不了勾。
      openCirclePopulationDistribution()
      break
    case 'competition':
      selectStoreCircleMode('competition')
      break
    case 'potential':
      if (!(await requireVip('openingRoom'))) return
      potentialVisible.value = true
      break
    case 'overlap':
      selectStoreCircleMode('overlap')
      break
    case 'smartsteps':
      // v1.13.259：只负责打开面板 —— 真正扣配额发生在面板内的查询（且查询前有确认框）。
      // ⛔ 本处不做任何计费/确认，避免与面板内的付费确认重复弹两次。
      smartstepsVisible.value = true
      break
    // ===== 场景二「单店评估」（v1.13.260）=====
    // ⚠️ 第 1 步 siteLocate 是 observeOnly，没有按钮，不会走到这里。
    case 'siteEnv':
      startEnvScore()
      break
    case 'siteCircle':
      setTool('circle')
      break
    case 'siteRival':
      selectStoreCircleMode('track')
      break
    default:
      console.warn('[场景引导] 未知动作：' + action)
  }
}

// 图例弹窗关闭时同步清除商圈圆形
const onStoreCircleLegendClose = () => {
  showStoreCircles.value = false
  storeCircleLegendItems.value = []
  storeCircleLegendVisible.value = false
  if (storeCircleLayer) {
    try { map.removeLayer(storeCircleLayer) } catch(e) {}
    storeCircleLayer = null
  }
}

// 清除绘制
const clearDrawings = () => {
  if (!map) {
    console.log('[clearDrawings] 地图未初始化')
    return
  }
  if (activeTool.value === 'measure') stopMeasure()
  if (activeTool.value === 'area') stopAreaMeasure()
  try {
    if (measureLine) { map.removeLayer(measureLine); measureLine = null }
    if (measureArea) { map.removeLayer(measureArea); measureArea = null }
    if (measureLayerGroup) { map.removeLayer(measureLayerGroup); measureLayerGroup = null }
    if (drawnItems) drawnItems.clearLayers()
    // 清除临时圆心图钉（商圈内点位/商圈人口分布选点后未确认留下的）
    if (tempCircleMarker) {
      map.removeLayer(tempCircleMarker)
      tempCircleMarker = null
    }
    if (tempPopulationMarker) {
      map.removeLayer(tempPopulationMarker)
      tempPopulationMarker = null
    }
    // 清除分析圆形图层
    if (analysisCircleLayer) {
      map.removeLayer(analysisCircleLayer)
      analysisCircleLayer = null
    }
    // 清除门店商圈圆形
    if (storeCircleLayer) {
      map.removeLayer(storeCircleLayer)
      storeCircleLayer = null
    }
    showStoreCircles.value = false
    storeCircleLegendItems.value = []
    storeCircleLegendVisible.value = false
    // 清除Shapefile检索高亮图层
    if (shapefileQueryLayer) {
      map.removeLayer(shapefileQueryLayer)
      shapefileQueryLayer = null
    }
    // 清除行政边界图层
    if (districtLayer) {
      map.removeLayer(districtLayer)
      districtLayer = null
    }
    // 清除商圈查询图层
    if (potentialLayer) {
      map.removeLayer(potentialLayer)
      potentialLayer = null
    }
    if (commerceLayer) {
      map.removeLayer(commerceLayer)
      commerceLayer = null
    }
    // 清除城市商圈图层
    if (cityTradeAreaLayer) {
      map.removeLayer(cityTradeAreaLayer)
      cityTradeAreaLayer = null
    }
    // 清除多边形图层
    if (tempPolygonLayer) {
      map.removeLayer(tempPolygonLayer)
      tempPolygonLayer = null
    }
    if (tempPolygonMarker) {
      map.removeLayer(tempPolygonMarker)
      tempPolygonMarker = null
    }
    tempPolygonPoints = []
  } catch (e) {
    console.error('[clearDrawings] 清除图层失败:', e)
  }
  measurePoints = []
  measureAreaPoints = []
  measurementResult.value = ''
  districtResult.value = null
  districtError.value = ''
  districtStoreCounts.value = null
  commerceLayerItems.value = []
  commerceResult.value = null
  commerceNoResult.value = false
  commerceError.value = ''
  commerceArea.value = null
  commerceStoreCounts.value = null
  potentialResults.value = []
  activeTool.value = ''
  ElMessage.success('已清除')
}

// 查询行政边界
const searchDistrict = async () => {
  if (!districtKeyword.value.trim()) {
    ElMessage.warning('请输入城市或区县名称')
    return
  }
  districtLoading.value = true
  districtResult.value = null
  districtError.value = ''
  try {
    const res = await fetch(`/api/district/boundary?keywords=${encodeURIComponent(districtKeyword.value.trim())}`)
    const data = await res.json()
    if (data.success && data.data && data.data.boundaries.length > 0) {
      districtResult.value = data.data

      // 清除旧的行政边界图层
      if (districtLayer) {
        map.removeLayer(districtLayer)
        districtLayer = null
      }

      // 在地图上绘制边界
      const polygons = data.data.boundaries.map(coords =>
        L.polygon(coords, {
          color: '#e74c3c',
          weight: 2.5,
          opacity: 0.8,
          fillColor: '#e74c3c',
          fillOpacity: 0.08
        })
      )
      districtLayer = L.featureGroup(polygons).addTo(map)

      // 缩放到边界范围
      const bounds = districtLayer.getBounds()
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [40, 40] })
      }

      ElMessage.success(`已显示「${data.data.name}」行政边界`)
      
      // 如果是从城市数据页跳转来，额外显示统计数据弹窗
      if (window._pendingCityStats) {
        var cityN = window._pendingCityStats; delete window._pendingCityStats
        fetch('/api/city-data/' + encodeURIComponent(cityN)).then(function(r){return r.json()}).then(function(cd){
          if (!cd.success || !cd.data) return
          var d = cd.data
          var html = '<div style="font-size:13px;line-height:1.8;min-width:200px"><h3 style="margin:0 0 8px;font-size:15px;border-bottom:1px solid #eee;padding-bottom:6px">' + (d['城市']||'') + ' ' + (d['年份']||'') + '</h3>'
          if (d['GDP(亿元)']) html += '<div>GDP: ' + d['GDP(亿元)'].toLocaleString() + ' 亿</div>'
          if (d['增速(%)']) html += '<div>增速: ' + d['增速(%)'] + '%</div>'
          if (d['人均GDP(元)']) html += '<div>人均GDP: ' + d['人均GDP(元)'].toLocaleString() + ' 元</div>'
          if (d['年末常住人口(万人)']) html += '<div>常住人口: ' + d['年末常住人口(万人)'].toLocaleString() + ' 万</div>'
          if (d['城镇居民人均可支配收入(元)']) html += '<div>人均可支配收入: ' + d['城镇居民人均可支配收入(元)'].toLocaleString() + ' 元</div>'
          if (d['社会消费品零售总额(亿元)']) html += '<div>社零总额: ' + d['社会消费品零售总额(亿元)'].toLocaleString() + ' 亿</div>'
          html += '</div>'
          L.popup({maxWidth:360}).setLatLng(districtLayer.getBounds().getCenter()).setContent(html).openOn(map)
          // 绑定到边界图层，点击可重新打开
          window._cityStatsHtml = html
          districtLayer.eachLayer(function(layer){
            layer.off('click')
            layer.on('click', function(){
              L.popup({maxWidth:360}).setLatLng(layer.getBounds().getCenter()).setContent(window._cityStatsHtml).openOn(map)
            })
          })
        }).catch(function(e){console.error('[CityData] 弹窗失败:',e)})
      }

      // 从后端统计边界内门店数量
      try {
        const countRes = await fetch('/api/district/store-counts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${sessionStorage.getItem('token')}` },
          body: JSON.stringify({ boundaries: data.data.boundaries })
        })
        const countData = await countRes.json()
        if (countData.success) districtStoreCounts.value = countData.data
      } catch (e) {
        console.error('[District] 门店统计请求失败:', e)
      }
    } else {
      districtError.value = data.error || '未找到该行政区划的边界数据'
      ElMessage.warning(districtError.value)
    }
  } catch (e) {
    console.error('[District] 查询失败:', e)
    districtError.value = '查询失败: ' + e.message
    handleApiError(e, { context: '行政边界查询' })
  } finally {
    districtLoading.value = false
  }
}


// 清除行政边界
const clearDistrictBoundary = () => {
  if (districtLayer && map) {
    map.removeLayer(districtLayer)
    districtLayer = null
  }
  districtResult.value = null
  districtError.value = ''
}

// 按商圈查询
const searchCommerce = async () => {
  if (!commerceKeyword.value.trim()) {
    ElMessage.warning('请输入商圈名称')
    return
  }
  commerceLoading.value = true
  commerceResult.value = null
  commerceNoResult.value = false
  commerceError.value = ''
  try {
    // 先清除旧图层
    if (commerceLayer && map) {
      map.removeLayer(commerceLayer)
      commerceLayer = null
    }
    commerceLayerItems.value = []

    const res = await fetch('/api/shapefiles/search-commerce', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify({ keyword: commerceKeyword.value.trim() })
    })
    const data = await res.json()
    if (data.success && data.data.features.length > 0) {
      commerceResult.value = data.data
      commerceLoading.value = false

      // 在地图上绘制商圈多边形
      const polygons = []
      commerceLayerItems.value = data.data.features

      for (const item of data.data.features) {
        const feature = item.feature
        const props = feature.properties || {}
        const name = props[item.shapefileField] || '未知'
        const coords = feature.geometry.coordinates

        if (feature.geometry.type === 'Polygon') {
          const latlngs = coords[0].map(c => [c[1], c[0]])
          const poly = L.polygon(latlngs, {
            color: '#ff6600',
            weight: 3,
            opacity: 0.8,
            fillColor: '#ff6600',
            fillOpacity: 0.1,
            interactive: false
          })
          poly.bindTooltip(name, { permanent: false, direction: 'center', className: 'commerce-tooltip' })
          polygons.push(poly)
        } else if (feature.geometry.type === 'MultiPolygon') {
          for (const polyCoords of coords) {
            const latlngs = polyCoords[0].map(c => [c[1], c[0]])
            const poly = L.polygon(latlngs, {
              color: '#ff6600',
              weight: 3,
              opacity: 0.8,
              fillColor: '#ff6600',
              fillOpacity: 0.1,
              interactive: false
            })
            poly.bindTooltip(name, { permanent: false, direction: 'center', className: 'commerce-tooltip' })
            polygons.push(poly)
          }
        }
      }

      if (polygons.length > 0 && map) {
        commerceLayer = L.featureGroup(polygons).addTo(map)
        const bounds = commerceLayer.getBounds()
        if (bounds.isValid()) {
          map.fitBounds(bounds, { padding: [40, 40] })
        }

        // 提取边界坐标用于门店统计（Leaflet格式 [[lat,lng],...]）
        const boundaries = []
        for (const item of data.data.features) {
          const feature = item.feature
          const coords = feature.geometry.coordinates
          if (feature.geometry.type === 'Polygon') {
            boundaries.push(coords[0].map(c => [c[1], c[0]]))
          } else if (feature.geometry.type === 'MultiPolygon') {
            for (const polyCoords of coords) {
              boundaries.push(polyCoords[0].map(c => [c[1], c[0]]))
            }
          }
        }

        // 计算面积（球面近似）
        if (boundaries.length > 0) {
          const flatCoords = boundaries.flat()
          if (flatCoords.length >= 3) {
            // v1.13.233：改用 utils/map 的 calculateArea（收 {lat,lng}）—— 消重
            //   （原局部 calculatePolygonArea 收 [lng,lat]，公式严格相同；已数值验证显示值不变）
            // ⚠️ flatCoords 已是 [lat, lng]（上游 boundaries 做过 c[1],c[0] 交换）⇒ 直接构造对象
            const areaSqm = calculateArea(flatCoords.map(p => ({ lat: p[0], lng: p[1] })))
            commerceArea.value = Math.round(areaSqm / 10000) / 100  // 平方米 → 平方公里，保留2位
          }
        }

        // 查询商圈内门店统计 —— 复用后端 /api/district/store-counts（v1.13.432）
        // 🔴 原实现是前端自己拉 /api/markers + /api/competitors + /api/shopping-centers 再 turf 点面：
        //    ① `GET /api/competitors` 在**不传 myBrand** 时按「未配置」处理 ⇒ 竞品全量，
        //       与仪表盘/立项报告（按品牌映射收窄）对不上 —— 配了映射的人在这里仍看到麦当劳/肯德基；
        //    ② 点面统计后端已有一份（pointInPoly），前端再写一份必然漂移。
        //    现在只调一个接口：口径与行政区面板完全一致，compScope 也一并带回供 UI 标注。
        try {
          const token = sessionStorage.getItem('token')
          const countRes = await fetch('/api/district/store-counts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
            body: JSON.stringify({ boundaries })
          })
          const countData = await countRes.json()
          if (countData.success) commerceStoreCounts.value = countData.data
        } catch (e) {
          console.error('[Commerce] 门店统计请求失败:', e)
        }
      }
      ElMessage.success(`找到 ${data.data.total} 个匹配商圈`)
    } else {
      commerceNoResult.value = true
      ElMessage.info('未找到匹配的商圈')
    }
  } catch (e) {
    console.error('[Commerce] 查询失败:', e)
    commerceError.value = '查询失败: ' + e.message
    handleApiError(e, { context: '商圈查询' })
  } finally {
    commerceLoading.value = false
  }
}

// 清除商圈图层
const clearCommerceLayer = () => {
  if (commerceLayer && map) {
    map.removeLayer(commerceLayer)
    commerceLayer = null
  }
  commerceLayerItems.value = []
  commerceResult.value = null
  commerceNoResult.value = false
  commerceError.value = ''
  commerceArea.value = null
  commerceStoreCounts.value = null
}




// 开店余地：加载城市列表
const loadPotentialCities = async () => {
  try {
    const res = await fetch('/api/shapefiles?category=population', { headers: authHeader() })
    const data = await res.json()
    if (data && data.data) {
      let cities = data.data.map(f => {
        const name = f.name || ''
        return name.replace('1km网格人口.zip', '').replace('.zip', '')
      }).filter(c => c && /[\u4e00-\u9fa5]/.test(c))
      cities = [...new Set(cities)]
      // 按拼音排序
      cities.sort((a, b) => a.localeCompare(b, 'zh-CN'))
      populationCities.value = cities
    }
  } catch(e) {
    console.error('[Potential] 加载城市列表失败:', e)
  }
}

// 开店余地：加载该城市在品牌库中有数据的品牌（v1.13.255）
// ⚠️ 其他品牌已不走高德 —— 下拉只列库里有的品牌，避免「选了却查不到」。
const loadPotentialBrands = async () => {
  if (!potentialCity.value) { potentialBrandOptions.value = []; return }
  try {
    const res = await fetch('/api/brand-stores/city-brands?city=' + encodeURIComponent(potentialCity.value), { headers: authHeader() })
    const data = await res.json()
    potentialBrandOptions.value = data.success ? (data.data || []) : []
  } catch (e) {
    console.error('[Potential] 加载城市品牌清单失败:', e)
    potentialBrandOptions.value = []
  }
}

// 弹窗打开：城市列表 + 该城市的品牌清单（城市可能是上次选好的）
const onPotentialOpened = () => {
  loadPotentialCities()
  loadPotentialBrands()
  // 恰 1 个品牌配了映射 ⇒ 直接选中它（老行为是留空＝全量，会把该品牌的竞品映射白白浪费掉）
  if (!potentialBrand.value && competitionScopedBrands.value.length === 1) {
    potentialBrand.value = competitionScopedBrands.value[0]
  }
}

// 城市切换 ⇒ 旧品牌在新城市可能没有数据，一律清空重选
const onPotentialCityChange = () => {
  potentialOther1Name.value = ''
  potentialOther2Name.value = ''
  loadPotentialBrands()
}

// 开店余地：加载字段列表（点击下拉时触发）
const loadPotentialFields = async () => {
  if (!potentialCity.value || potentialNumericFields.value.length > 0) return
  try {
    const res = await fetch('/api/shapefiles?category=population', { headers: authHeader() })
    const data = await res.json()
    const file = (data.data || []).find(f => (f.name || '').includes(potentialCity.value))
    if (file) {
      const fieldsRes = await fetch('/api/shapefiles/' + file.id + '/fields', { headers: authHeader() })
      const fieldsData = await fieldsRes.json()
      if (fieldsData.success) {
        potentialNumericFields.value = fieldsData.data.numericFields || []
      }
    }
  } catch(e) {
    console.error('[Potential] 加载字段失败:', e)
  }
}

// 开店余地：城市切换时加载字段
const onPotentialFieldChange = async (idx) => {
  if (!potentialCity.value) return
  try {
    const res = await fetch('/api/shapefiles?category=population', { headers: authHeader() })
    const data = await res.json()
    const file = (data.data || []).find(f => (f.name || '').includes(potentialCity.value))
    if (file) {
      const fieldsRes = await fetch('/api/shapefiles/' + file.id + '/fields', { headers: authHeader() })
      const fieldsData = await fieldsRes.json()
      if (fieldsData.success) {
        potentialNumericFields.value = fieldsData.data.numericFields || []
      }
    }
  } catch(e) {
    console.error('[Potential] 加载字段失败:', e)
  }
}

// 开店余地：开始分析
const calculatePotential = async () => {
  if (!potentialCity.value) { ElMessage.warning('请选择城市'); return }
  // v1.13.435：按钮已置灰，这里再兜一层（回车/脚本触发也要拦住）
  if (potentialBrandRequired.value && !potentialBrand.value) {
    ElMessage.warning('请先选择「分析品牌」—— 本账号有多个品牌的竞品映射，全量口径不代表任何一个品牌')
    return
  }
  potentialLoading.value = true
  potentialDegraded.value = []
  try {
    // 清除旧图层
    if (potentialLayer && map) {
      map.removeLayer(potentialLayer)
      potentialLayer = null
    }
    // 🔴 v1.13.243：条件有效性校验 —— 没填有效数值的条件**一律不参与**，
    //    ⛔ 绝不能让空值被兜底成 1（那等于悄悄按"≥1 家店"在筛）；缺项就提示并中止。
    const numOrNull = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null }
    const problems = []

    const myOp = potentialMyStoreOp.value || 'any'
    const myVal = myOp === 'any' ? null : numOrNull(potentialMyStoreVal.value)
    if (myOp !== 'any' && myVal === null) problems.push('「我的门店数」未填数量（可将运算符改为「不限」）')

    const compOp = potentialCompOp.value || 'any'
    const compVal = compOp === 'any' ? null : numOrNull(potentialCompVal.value)
    if (compOp !== 'any' && compVal === null) problems.push('「竞品门店数」未填数量（可将运算符改为「不限」）')

    const buildOther = (name, op, val, label) => {
      const n = String(name || '').trim()
      if (!n) return null                                  // 没填品牌名 ⇒ 该条件不参与
      const v = numOrNull(val)
      if (v === null) { problems.push(label + '「' + n + '」未填数量'); return null }
      return { name: n, op: op || '>', val: v }
    }
    const other1 = buildOther(potentialOther1Name.value, potentialOther1Op.value, potentialOther1Val.value, '其他品牌1')
    const other2 = buildOther(potentialOther2Name.value, potentialOther2Op.value, potentialOther2Val.value, '其他品牌2')

    // 人口条件：选了字段却没填数值 ⇒ 视为无效（避免空值被当作 0 参与比较）
    const conditions = []
    const condPairs = [
      [potentialCond1Field.value, potentialCond1Val.value, potentialCond1Op.value, '人口数量1'],
      [potentialCond2Field.value, potentialCond2Val.value, potentialCond2Op.value, '人口数量2']
    ]
    for (const [field, rawVal, op, label] of condPairs) {
      if (!field) continue                                 // 没选字段 ⇒ 该条件不参与
      const v = numOrNull(rawVal)
      if (v === null) { problems.push(label + '「' + field + '」未填数值'); continue }
      conditions.push({ field, operator: op || '>', value: v })
    }

    if (problems.length) {
      ElMessage.warning({ message: '请补全或清空这些条件：' + problems.join('；'), duration: 6000, showClose: true })
      return
    }
    const res = await fetch('/api/shapefiles/calculate-potential', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify({
        cityName: potentialCity.value,
        radius: potentialRadius.value,
        myStoreOp: myOp,
        myStoreVal: myVal,
        competitorOp: compOp,
        competitorVal: compVal,
        myStoreBrands: potentialMyBrands.value,
        compBrands: potentialCompBrands.value,
        // v1.13.346：自有品牌 → 后端 resolveCompBrands 把竞品集合收窄到映射内
        //   （未选 / 未配置 ⇒ 后端返回 null ⇒ 全量，老行为不变）
        myBrand: potentialBrand.value,
        otherBrand1: other1,
        otherBrand2: other2,
        conditions
      })
    })
    const data = await res.json()
    if (!data.success) {
      ElMessage.error(data.error || '分析失败')
      return
    }
    // 🔴 降级可见：这些品牌没取到数据，其条件未生效 —— 必须明说
    potentialDegraded.value = data.data.degraded || []
    if (potentialDegraded.value.length) {
      ElMessage.warning({
        message: potentialDegraded.value.map(d => '「' + d.name + '」' + d.message).join('；'),
        duration: 8000,
        showClose: true
      })
    }
    if (data.data.matched > 0) {
      potentialResults.value = data.data.results
      sceneDone.potential = true
      // 在地图上显示符合条件的圆
      const circles = []
      for (const r of data.data.results) {
        const circle = L.circle([r.center[1], r.center[0]], {
          radius: r.radius * 1000,
          color: '#67c23a',
          weight: 2,
          opacity: 0.7,
          fillColor: '#67c23a',
          fillOpacity: 0.12,
          interactive: false
        })
        // v1.13.254：truncated 时 count 只是**下限**（高德单次最多取回约 500 条），
        // 若直接显示数字会被误读成精确值 ⇒ 加 "≥"。
        const otherText = (r.otherStores || []).map(o => {
          if (o.count == null) return o.name + ':未取到'
          return o.name + ':' + (o.reason === 'truncated' ? '≥' + o.count : o.count)
        }).join(' ')
        circle.bindTooltip('门店:' + r.myStores + ' 竞品:' + r.competitors + (otherText ? ' ' + otherText : ''), {
          permanent: false, direction: 'center', className: 'potential-tooltip'
        })
        circles.push(circle)
      }
      if (circles.length > 0 && map) {
        potentialLayer = L.featureGroup(circles).addTo(map)
        map.fitBounds(potentialLayer.getBounds(), { padding: [40, 40] })
      }
      ElMessage.success('找到 ' + data.data.matched + ' 个符合条件的区域')
    } else {
      ElMessage.info('未找到符合条件的区域')
    }
  } catch(e) {
    console.error('[Potential] 计算失败:', e)
    ElMessage.error('分析失败: ' + e.message)
  } finally {
    potentialLoading.value = false
  }
}

// 清除开店余地图层
const clearPotentialLayer = () => {
  if (potentialLayer && map) {
    map.removeLayer(potentialLayer)
    potentialLayer = null
  }
  potentialResults.value = []
  potentialDegraded.value = []
}

// 切换图标样式
const changeMarkerStyle = (style) => {
  currentMarkerStyle.value = style
  loadMarkers() // 重新加载标记以应用新样式
  ElMessage.success(`已切换为${markerStyleOptions.find(s => s.value === style)?.label}样式`)
}

// 处理Shapefile检索结果高亮显示（稳定版）
let shapefileProcessing = false  // 防止重复处理

const handleShapefileQuery = (event) => {
  try {
    const { id, name, geojson, matched, displayFields } = event.detail

    // 首先检查 map 是否存在
    if (!map) {
      console.log('[Shapefile Query] 地图未初始化，等待...')
      setTimeout(() => {
        if (map) {
          handleShapefileQuery(event)
        } else {
          ElMessage.warning('地图初始化失败，请刷新页面')
        }
      }, 2000)
      return
    }

    // 防止重复处理
    if (shapefileProcessing) {
      return
    }

    // 检查数据
    if (!geojson || typeof geojson !== 'object') {
      ElMessage.error('Shapefile 数据格式错误')
      return
    }

    const features = geojson.features || []
    if (features.length === 0) {
      ElMessage.warning('没有匹配的要素')
      return
    }

    // 清除之前的高亮图层
    if (shapefileQueryLayer) {
      try {
        map.removeLayer(shapefileQueryLayer)
      } catch (e) {
        console.error('[Shapefile Query] 清除旧图层失败:', e)
      }
      shapefileQueryLayer = null
    }

    // 标记开始处理
    shapefileProcessing = true
    ElMessage.info(`正在加载 ${features.length} 个要素...`)

    // 创建图层组（必须用 featureGroup 才能调用 getBounds）
    shapefileQueryLayer = L.featureGroup()

    // 使用递归分批处理，每批10个，避免阻塞
    const BATCH_SIZE = 10
    let currentIndex = 0

    const processBatch = () => {
      // 确保 map 仍然存在
      if (!map) {
        console.log('[Shapefile Query] 地图已失效，停止处理')
        shapefileProcessing = false
        return
      }

      if (currentIndex >= features.length) {
        // 全部处理完成，调整视图
        shapefileProcessing = false

        // 确保图层已添加到地图
        try {
          if (!map.hasLayer(shapefileQueryLayer)) {
            shapefileQueryLayer.addTo(map)
          }
        } catch (e) {
          console.error('[Shapefile Query] 添加图层失败:', e)
        }

        // 调整视图
        setTimeout(() => {
          try {
            if (map && shapefileQueryLayer) {
              const bounds = shapefileQueryLayer.getBounds()
              if (bounds && bounds.isValid && bounds.isValid()) {
                map.fitBounds(bounds, { padding: [50, 50], maxZoom: 14 })
              } else {
                console.warn('[Shapefile Query] bounds无效')
              }
            }
          } catch (e) {
            console.error('[Shapefile Query] 调整视图失败:', e)
          }
        }, 100)

        ElMessage.success(`已高亮显示 "${name}" 中的 ${matched} 个匹配要素（橙色边界线）`)
        return
      }

      // 处理当前批次
      const endIndex = Math.min(currentIndex + BATCH_SIZE, features.length)

      for (let i = currentIndex; i < endIndex; i++) {
        const feature = features[i]
        const geometry = feature.geometry
        if (!geometry) continue

        try {
          const coords = geometry.coordinates
          const geomType = geometry.type
          const props = feature.properties || {}

          // 构建属性显示文本
          const propsText = Object.entries(props)
            .filter(([_, v]) => v !== null && v !== undefined && v !== '')
            .slice(0, 8)
            .map(([k, v]) => `<b>${k}</b>: ${v}`)
            .join('<br>')

          const addPolygon = (ring, featureProps) => {
            try {
              const latlngs = ring.map(coord => L.latLng(coord[1], coord[0]))
              if (latlngs.length < 3) return

              // 加粗边界线：weight 从 2 改为 5
              const polyline = L.polyline(latlngs, {
                color: '#ff6600',
                weight: 5,
                opacity: 0.9
              })

              polyline.bindPopup(`
                <div style="font-size:12px; max-width: 280px;">
                  <b style="color:#e6a23c;">${name}</b><br>
                  <hr style="margin: 6px 0;">
                  ${propsText}
                </div>
              `)

              shapefileQueryLayer.addLayer(polyline)

              // 在 Polygon 中心位置显示数值
              const polygon = L.polygon(latlngs)
              const center = polygon.getBounds().getCenter()

              // 只显示检索条件中指定的字段（displayFields）
              let displayValues = []

              if (displayFields && displayFields.length > 0) {
                // 用户指定了显示字段，只显示这些字段
                displayValues = displayFields
                  .filter(field => field in (featureProps || {}))
                  .map(field => {
                    const v = featureProps[field]
                    if (v === null || v === undefined || v === '') return null
                    // 显示文本字段（名称等）原文
                    if (typeof v === 'string' && isNaN(Number(v))) {
                      return `${field}: ${v}`
                    }
                    // 显示数字字段
                    const num = typeof v === 'number' ? v : Number(v)
                    if (isNaN(num)) return null
                    return `${field}: ${Math.round(num)}`
                  })
                  .filter(v => v !== null)
              } else {
                // 没有指定字段，回退到显示所有数值字段
                displayValues = Object.entries(featureProps || {})
                  .filter(([_, v]) => {
                    if (v === null || v === undefined || v === '') return false
                    if (typeof v === 'number' && !isNaN(v)) return true
                    if (typeof v === 'string') {
                      const num = Number(v)
                      return !isNaN(num) && v.trim() !== ''
                    }
                    return false
                  })
                  .slice(0, 3)
                  .map(([k, v]) => {
                    const num = typeof v === 'number' ? v : Number(v)
                    return `${k}: ${Math.round(num)}`
                  })
              }

              if (displayValues.length > 0) {
                const numericValue = displayValues.join('<br>')
                const labelIcon = L.divIcon({
                  className: 'shapefile-query-label',
                  html: `<div style="
                    background: rgba(255, 102, 0, 0.85);
                    color: white;
                    padding: 6px 10px;
                    border-radius: 4px;
                    font-size: 13px;
                    font-weight: bold;
                    text-align: center;
                    white-space: nowrap;
                    box-shadow: 0 2px 6px rgba(0,0,0,0.3);
                    line-height: 1.5;
                    min-width: 80px;
                  ">${numericValue}</div>`,
                  iconSize: [140, 50],
                  iconAnchor: [70, 25]
                })
                const labelMarker = L.marker(center, { icon: labelIcon })
                shapefileQueryLayer.addLayer(labelMarker)
              }
            } catch (e) {
              console.error('[Shapefile Query] 添加多边形失败:', e)
            }
          }

          if (geomType === 'Polygon') {
            coords.forEach(ring => addPolygon(ring, props))
          } else if (geomType === 'MultiPolygon') {
            coords.forEach(polygon => polygon.forEach(ring => addPolygon(ring, props)))
          }
        } catch (e) {
          console.error('[Shapefile Query] 处理 feature 失败:', e)
        }
      }

      currentIndex = endIndex

      // 使用 requestAnimationFrame 让浏览器喘口气，然后继续下一批
      if (currentIndex < features.length) {
        requestAnimationFrame(() => {
          setTimeout(processBatch, 50)
        })
      } else {
        // 最后一帧
        requestAnimationFrame(() => {
          processBatch()
        })
      }
    }

    // 延迟开始处理，确保地图已准备好
    setTimeout(processBatch, 500)

  } catch (error) {
    shapefileProcessing = false
    console.error('[Shapefile Query] 显示失败:', error)
    ElMessage.error('显示失败: ' + error.message)
  }
}

// ===== 定位门店检索 =====
const storeSearchVisible = ref(false)
const storeSearchKeyword = ref('')
const searchTabActive = ref('marker')  // marker | competitor | brand | shopping
const locateResults = ref({ marker: [], competitor: [], brand: [], shopping: [] })
// 拖拽（v1.13.367）：收敛到 utils/useDraggable.js —— pointer 事件（触屏可拖）+ 夹边界（拖不出屏）
//   · 三个面板（定位门店 / 查询行政界 / 按商圈查询）共用同一份位置，所以用 panelSelector
//     而不是 ref：谁被按下就找谁（一个 ref 只能挂一个元素）。
//   · 窄屏（≤900px）下面板改为铺满宽度，位置由 CSS 接管 ⇒ useDraggable 内部会自动禁用。
const {
  style: searchPanelStyle,
  onPointerDown: onSearchPanelDragStart,
  onPointerUp: stopSearchPanelDrag
} = useDraggable({
  mode: 'right',
  initial: { top: 60, right: 180 },
  panelSelector: '.store-search-panel'
})

// 门店商圈图例拖拽（同上，走 useDraggable；初始化位置 14/100 保持原样）
const {
  style: legendPanelStyle,
  onPointerDown: onLegendDragStart,
  onPointerUp: stopLegendDrag
} = useDraggable({
  mode: 'left',
  initial: { top: 100, left: 14 },
  panelSelector: '.store-circle-legend-panel'
})

// 各标签页独立筛选条件
// 我的门店
const markerFilterStoreType = ref('')
const markerFilterCity = ref('')
const markerFilterDistrict = ref('')
const markerFilterBrand = ref('')
const markerFilterStoreStatus = ref('')
// 竞品门店
const compFilterCity = ref('')
const compFilterDistrict = ref('')
const compFilterBrand = ref('')
const compFilterReviews = ref('')
// 品牌门店
const brandFilterCity = ref('')
const brandFilterDistrict = ref('')
const brandFilterBrand = ref('')
// 购物中心
const shopFilterCity = ref('')
const shopFilterDistrict = ref('')
const shopFilterReviews = ref('')

// 评论数筛选范围
const reviewRangeOptions = [
  { label: '< 100', value: '<100' },
  { label: '100-500', value: '100-500' },
  { label: '500-1000', value: '500-1000' },
  { label: '1000-5000', value: '1000-5000' },
  { label: '5000+', value: '5000+' },
]

// 各门店筛选列表
const markerCityList = computed(() => [...new Set(markerStore.markers.map(m => m.city).filter(Boolean))].sort())
const markerDistrictList = computed(() => {
  const city = markerFilterCity.value
  return [...new Set(markerStore.markers.filter(m => !city || m.city === city).map(m => m.district).filter(Boolean))].sort()
})
const markerBrandList = computed(() => [...new Set(markerStore.markers.map(m => m.brand).filter(Boolean))].sort())
const markerStoreStatusList = computed(() => [...new Set(markerStore.markers.map(m => m.store_status).filter(Boolean))].sort())

const compCityList = computed(() => [...new Set(competitorStore.activeCompetitors.map(m => m.city).filter(Boolean))].sort())
const compDistrictList = computed(() => {
  const city = compFilterCity.value
  return [...new Set(competitorStore.activeCompetitors.filter(m => !city || m.city === city).map(m => m.district).filter(Boolean))].sort()
})
const compBrandList = computed(() => [...new Set(competitorStore.activeCompetitors.map(m => m.brand).filter(Boolean))].sort())

const brandCityList = computed(() => [...new Set(brandStoreStore.brandStores.map(m => m.city).filter(Boolean))].sort())
const brandDistrictList = computed(() => {
  const city = brandFilterCity.value
  return [...new Set(brandStoreStore.brandStores.filter(m => !city || m.city === city).map(m => m.district).filter(Boolean))].sort()
})
const brandBrandList = computed(() => [...new Set(brandStoreStore.brandStores.map(m => m.brand).filter(Boolean))].sort())

// v1.13.193：图层「显示品牌」复选框选项（品牌 + 门店数 + 图标），按门店数降序（大品牌在前更好判断）
const brandLayerOptions = computed(() => {
  const counts = new Map()
  for (const s of brandStoreStore.brandStores) {
    if (!s.brand) continue
    counts.set(s.brand, (counts.get(s.brand) || 0) + 1)
  }
  return [...counts.entries()]
    .map(([brand, count]) => ({ brand, count, icon: brandIconMap.value[brand] || '' }))
    .sort((a, b) => b.count - a.count)
})

// 当前勾选的品牌（layerBrands 为 null ⇒ 全部；与面板双向绑定）
const brandLayerSelection = computed({
  get: () => (brandStoreStore.layerBrands === null || brandStoreStore.layerBrands === undefined)
    ? brandLayerOptions.value.map(o => o.brand)
    : brandStoreStore.layerBrands,
  set: (v) => brandStoreStore.setLayerBrands(v)
})

const shopCityList = computed(() => [...new Set(shoppingCenterStore.shoppingCenters.map(m => m.city).filter(Boolean))].sort())
const shopDistrictList = computed(() => {
  const city = shopFilterCity.value
  return [...new Set(shoppingCenterStore.shoppingCenters.filter(m => !city || m.city === city).map(m => m.district).filter(Boolean))].sort()
})

// 城市切换时清理区县（每个标签页独立）
watch(markerFilterCity, (nc) => { if (nc && markerFilterDistrict.value && !markerDistrictList.value.includes(markerFilterDistrict.value)) markerFilterDistrict.value = '' })
watch(compFilterCity, (nc) => { if (nc && compFilterDistrict.value && !compDistrictList.value.includes(compFilterDistrict.value)) compFilterDistrict.value = '' })
watch(brandFilterCity, (nc) => { if (nc && brandFilterDistrict.value && !brandDistrictList.value.includes(brandFilterDistrict.value)) brandFilterDistrict.value = '' })
watch(shopFilterCity, (nc) => { if (nc && shopFilterDistrict.value && !shopDistrictList.value.includes(shopFilterDistrict.value)) shopFilterDistrict.value = '' })

// ===== 通用搜索函数 =====
const filterByKw = (items, kw) => {
  if (!kw) return items.slice(0, 50)
  return items.filter(m => (
    m.name?.toLowerCase().includes(kw) ||
    m.brand?.toLowerCase().includes(kw) ||
    m.address?.toLowerCase().includes(kw) ||
    m.city?.toLowerCase().includes(kw) ||
    m.district?.toLowerCase().includes(kw) ||
    m.store_code?.toLowerCase().includes(kw)
  )).slice(0, 50)
}

// 评论数范围过滤（兼容竞品的 reviews 字段和购物中心的 comments 字段）
const filterByReviews = (items, range) => {
  if (!range) return items
  const [min, max] = range.split('-').map(Number)
  return items.filter(i => {
    // 竞品用 reviews，购物中心用 comments
    const v = Number(i.reviews ?? i.comments) || 0
    if (range === '<100') return v < 100
    if (range === '5000+') return v >= 5000
    return v >= min && v <= max
  })
}

// 模糊检索：并行搜索4种门店类型（各自独立筛选）
const onStoreSearch = () => {
  const kw = storeSearchKeyword.value.trim().toLowerCase()

  // 我的门店（独立筛选）
  let m = markerStore.markers
  if (markerFilterStoreType.value) m = m.filter(i => i.store_type === markerFilterStoreType.value)
  if (markerFilterCity.value) m = m.filter(i => i.city === markerFilterCity.value)
  if (markerFilterDistrict.value) m = m.filter(i => i.district === markerFilterDistrict.value)
  if (markerFilterBrand.value) m = m.filter(i => i.brand === markerFilterBrand.value)
  if (markerFilterStoreStatus.value) m = m.filter(i => i.store_status === markerFilterStoreStatus.value)
  locateResults.value.marker = filterByKw(m, kw)

  // 竞品门店（独立筛选）
  let c = competitorStore.activeCompetitors
  if (compFilterCity.value) c = c.filter(i => i.city === compFilterCity.value)
  if (compFilterDistrict.value) c = c.filter(i => i.district === compFilterDistrict.value)
  if (compFilterBrand.value) c = c.filter(i => i.brand === compFilterBrand.value)
  if (compFilterReviews.value) c = filterByReviews(c, compFilterReviews.value)
  locateResults.value.competitor = filterByKw(c, kw)

  // 品牌门店（独立筛选）
  let b = brandStoreStore.brandStores
  if (brandFilterCity.value) b = b.filter(i => i.city === brandFilterCity.value)
  if (brandFilterDistrict.value) b = b.filter(i => i.district === brandFilterDistrict.value)
  if (brandFilterBrand.value) b = b.filter(i => i.brand === brandFilterBrand.value)
  locateResults.value.brand = filterByKw(b, kw)

  // 购物中心（独立筛选）
  let s = shoppingCenterStore.shoppingCenters
  if (shopFilterCity.value) s = s.filter(i => i.city === shopFilterCity.value)
  if (shopFilterDistrict.value) s = s.filter(i => i.district === shopFilterDistrict.value)
  if (shopFilterReviews.value) s = filterByReviews(s, shopFilterReviews.value)
  locateResults.value.shopping = filterByKw(s, kw)

  // 同步地图显示（仅我的门店）
  const hasFilters = kw || markerFilterStoreType.value || markerFilterCity.value || markerFilterDistrict.value ||
    markerFilterBrand.value || markerFilterStoreStatus.value
  if (hasFilters) {
    const allFiltered = markerStore.markers.filter(i => {
      if (kw && !(i.name?.toLowerCase().includes(kw) || i.brand?.toLowerCase().includes(kw) ||
        i.address?.toLowerCase().includes(kw) || i.city?.toLowerCase().includes(kw) ||
        i.district?.toLowerCase().includes(kw) || i.store_code?.toLowerCase().includes(kw))) return false
      if (markerFilterStoreType.value && i.store_type !== markerFilterStoreType.value) return false
      if (markerFilterCity.value && i.city !== markerFilterCity.value) return false
      if (markerFilterDistrict.value && i.district !== markerFilterDistrict.value) return false
      if (markerFilterBrand.value && i.brand !== markerFilterBrand.value) return false
      if (markerFilterStoreStatus.value && i.store_status !== markerFilterStoreStatus.value) return false
      return true
    })
    markerStore.setVisibleIds(allFiltered.map(m => m.id))
  } else {
    markerStore.setVisibleIds(null)
  }

  // 同步地图显示 - 竞品门店
  const compFilterActive = kw || compFilterCity.value || compFilterDistrict.value || compFilterBrand.value || compFilterReviews.value
  if (compFilterActive) {
    competitorStore.setVisibleIds(competitorStore.activeCompetitors.filter(i => {
      if (kw && !(i.name?.toLowerCase().includes(kw) || i.brand?.toLowerCase().includes(kw) ||
        i.address?.toLowerCase().includes(kw) || i.city?.toLowerCase().includes(kw) ||
        i.district?.toLowerCase().includes(kw) || i.store_code?.toLowerCase().includes(kw))) return false
      if (compFilterCity.value && i.city !== compFilterCity.value) return false
      if (compFilterDistrict.value && i.district !== compFilterDistrict.value) return false
      if (compFilterBrand.value && i.brand !== compFilterBrand.value) return false
      if (compFilterReviews.value && !filterByReviews([i], compFilterReviews.value).length) return false
      return true
    }).map(m => m.id))
    if (map && showCompetitorLayer.value) reloadCompetitorLayer()
  } else {
    competitorStore.setVisibleIds(null)
    if (map && showCompetitorLayer.value) reloadCompetitorLayer()
  }

  // 同步地图显示 - 品牌门店
  const brandFilterActive = kw || brandFilterCity.value || brandFilterDistrict.value || brandFilterBrand.value
  if (brandFilterActive) {
    brandStoreStore.setVisibleIds(brandStoreStore.brandStores.filter(i => {
      if (kw && !(i.name?.toLowerCase().includes(kw) || i.brand?.toLowerCase().includes(kw) ||
        i.address?.toLowerCase().includes(kw) || i.city?.toLowerCase().includes(kw) ||
        i.district?.toLowerCase().includes(kw) || i.store_code?.toLowerCase().includes(kw))) return false
      if (brandFilterCity.value && i.city !== brandFilterCity.value) return false
      if (brandFilterDistrict.value && i.district !== brandFilterDistrict.value) return false
      if (brandFilterBrand.value && i.brand !== brandFilterBrand.value) return false
      return true
    }).map(m => m.id))
  } else {
    brandStoreStore.setVisibleIds(null)
  }

  // 同步地图显示 - 购物中心
  const shopFilterActive = kw || shopFilterCity.value || shopFilterDistrict.value || shopFilterReviews.value
  if (shopFilterActive) {
    shoppingCenterStore.setVisibleIds(shoppingCenterStore.shoppingCenters.filter(i => {
      if (kw && !(i.name?.toLowerCase().includes(kw) || i.address?.toLowerCase().includes(kw) ||
        i.city?.toLowerCase().includes(kw) || i.district?.toLowerCase().includes(kw))) return false
      if (shopFilterCity.value && i.city !== shopFilterCity.value) return false
      if (shopFilterDistrict.value && i.district !== shopFilterDistrict.value) return false
      if (shopFilterReviews.value && !filterByReviews([i], shopFilterReviews.value).length) return false
      return true
    }).map(m => m.id))
    if (map && showShoppingCenterLayer.value) reloadShoppingCenterLayer()
  } else {
    shoppingCenterStore.setVisibleIds(null)
    if (map && showShoppingCenterLayer.value) reloadShoppingCenterLayer()
  }
}

// 点击门店跳转到地图（支持4种类型）
const locateStore = (store, type) => {
  if (!store.latitude || !store.longitude) {
    ElMessage.warning('该门店没有坐标信息')
    return
  }
  map.flyTo([store.latitude, store.longitude], 16, { animate: true, duration: 0.8 })
  // 根据类型找到对应 marker 打开 popup
  if (type === 'marker') {
    // v1.13.103 H1：businessLayer 已聚合化（markerClusterGroup 无 eachLayer）→ 经 myStoreMarkerMap 定位，
    // 聚合态需先 zoomToShowLayer 展开该点再 openPopup
    const mk = myStoreMarkerMap[store.id]
    if (mk && businessLayer && typeof businessLayer.zoomToShowLayer === 'function') {
      businessLayer.zoomToShowLayer(mk, () => mk.openPopup())
    } else if (mk) {
      mk.openPopup()
    }
  } else if (type === 'brand' && brandMarkerMap[store.id]) {
    brandMarkerMap[store.id].openPopup()
  } else if (type === 'shopping' && shoppingCenterMarkerMap[store.id]) {
    shoppingCenterMarkerMap[store.id].openPopup()
  }
  // 竞品门店没有 marker map，先跳转位置即可
}

// 定位数据范围（保留供 AI 助手使用）
const fitBounds = () => {
  if (markerStore.markers.length === 0) {
    ElMessage.warning('暂无点位数据')
    return
  }

  const bounds = L.latLngBounds(
    markerStore.markers.map(m => [m.latitude, m.longitude])
  )
  map.fitBounds(bounds, { padding: [50, 50] })
}

// ===== AI 助手 Function Calling 执行器（委托给 aiExecutor.js） =====
const handleAiExecute = async (toolCall) => {
  try {
    const result = await executeTool(toolCall.name, toolCall.args, {
      map,
      router, // v1.13.449：三个导航分支共用真实 router，⛔ 不靠 window 全局假钩子
      markerStore, competitorStore, brandStoreStore, shoppingCenterStore,
      showCompetitorLayer, showBrandStoreLayer, showShoppingCenterLayer, showBusinessLayer,
      showHeatmap, showCluster,
      toggleHeatmap, toggleCluster, clearDrawings, setTool,
      openStoreSmartsteps
    })
    
    // 需要用户选择位置
    if (result?.require_user_location) {
      poiPendingSearch.value = {
        keywords: result.keywords,
        radius: result.radius
      }
      poiPickLocationMode.value = true
      
      // 在AI对话框中显示提示
      if (aiAssistantRef.value) {
        const hintMsg = result.location_hint 
          ? `无法定位"${result.location_hint}"，请在地图上点击选择搜索中心点`
          : '请在地图上点击选择搜索中心点'
        aiAssistantRef.value.addFeedback(hintMsg)
      }
      
      // 显示提示消息
      if (result.location_hint) {
        ElMessage.warning(`无法定位"${result.location_hint}"，请在地图上点击选择搜索中心点`)
      } else {
        ElMessage.info('请在地图上点击选择搜索中心点')
      }
      return
    }
    
    if (result?.message) {
      if (result.success === false) ElMessage.warning(result.message)
      else ElMessage.success(result.message)
    }
    
    // 处理POI搜索结果
    if (result?.type === 'poi') {
      poiResults.value = result.pois || []
      poiResultVisible.value = true
      
      // 如果有搜索中心点，先 flyTo 过去让用户感知到"已定位到目标地点"
      if (result.centerLat && result.centerLng) {
        map.flyTo([result.centerLat, result.centerLng], 15, { animate: true, duration: 1.2 })
        // 短暂延迟后再展示完整范围（含所有POI结果）
        setTimeout(() => {
          showPoiOnMap(result.pois, result.centerLat, result.centerLng, result.radius)
        }, 1300)
      } else {
        showPoiOnMap(result.pois, result.centerLat, result.centerLng, result.radius)
      }
    }
  } catch (err) {
    console.error('[AI Execute]', err)
    // 静默失败：只打印日志，不弹出 toast，避免与成功的工具调用产生混乱提示
  }
}

// 在地图上显示POI标记
const showPoiOnMap = (pois, centerLat, centerLng, radius) => {
  try {
    console.log('[showPoiOnMap] 调用参数:', { pois: pois?.length, centerLat, centerLng, radius })
  
  // 清除之前的POI标记
  console.log('[showPoiOnMap] 清除旧标记，当前数量:', poiMarkers.value.length)
  poiMarkers.value.forEach(m => {
    try {
      map.removeLayer(m)
    } catch (e) {
      console.warn('[showPoiOnMap] 移除标记失败:', e)
    }
  })
  poiMarkers.value = []
  
  // 清除之前的中心点标记和半径圆
  if (poiCenterMarker) {
    try {
      map.removeLayer(poiCenterMarker)
    } catch (e) {
      console.warn('[showPoiOnMap] 移除中心点标记失败:', e)
    }
    poiCenterMarker = null
  }
  if (poiRadiusCircle) {
    try {
      map.removeLayer(poiRadiusCircle)
    } catch (e) {
      console.warn('[showPoiOnMap] 移除半径圆失败:', e)
    }
    poiRadiusCircle = null
  }
  
  if (!pois || pois.length === 0) {
    console.log('[showPoiOnMap] 没有POI数据')
    return
  }
  
  const bounds = []
  
  // 如果提供了中心点，绘制中心点标记和半径圆
  console.log('[showPoiOnMap v3] 检查中心点条件:', { centerLat, centerLng, condition: !!(centerLat && centerLng) })
  if (centerLat && centerLng) {
    poiCenterPoint = { lat: centerLat, lng: centerLng }
    poiSearchRadius = radius || 2000
    console.log('[showPoiOnMap v3] 绘制紫色虚线大圆，半径:', poiSearchRadius, '米')
    
    // 绘制搜索半径圆（紫色虚线大圆）
    poiRadiusCircle = L.circle([centerLat, centerLng], {
      radius: poiSearchRadius,
      color: '#6366f1',
      fillColor: '#6366f1',
      fillOpacity: 0.1,
      weight: 2,
      dashArray: '5, 5'
    }).addTo(map)
    
    // 点击半径圆显示POI结果面板
    poiRadiusCircle.on('click', () => {
      poiResultVisible.value = true
    })
    
    // 绘制中心点标记（红色图钉）
    poiCenterMarker = L.marker([centerLat, centerLng], {
      icon: L.divIcon({
        className: 'poi-center-icon',
        html: `<div style="position:relative;width:32px;height:40px;">
          <svg width="32" height="40" viewBox="0 0 32 40" style="filter:drop-shadow(0 2px 4px rgba(0,0,0,0.4));">
            <path d="M16 0C7.163 0 0 7.163 0 16c0 12 16 24 16 24s16-12 16-24C32 7.163 24.837 0 16 0z" fill="#ef4444" stroke="#fff" stroke-width="2"/>
            <circle cx="16" cy="16" r="6" fill="#fff"/>
          </svg>
        </div>`,
        iconSize: [32, 40],
        iconAnchor: [16, 40]
      })
    }).addTo(map)
    
    // 点击圆心标记显示POI结果面板
    poiCenterMarker.on('click', () => {
      poiResultVisible.value = true
    })
    
    bounds.push([centerLat, centerLng])
  }
  
  pois.forEach((poi, index) => {
    if (!poi.location) return
    const [lng, lat] = poi.location.split(',').map(Number)
    if (isNaN(lat) || isNaN(lng)) return
    
    bounds.push([lat, lng])
    
    const icon = L.divIcon({
      html: `<div style="background:#6366f1;color:#fff;padding:4px 8px;border-radius:12px;font-size:11px;font-weight:500;box-shadow:0 2px 8px rgba(0,0,0,0.2);white-space:nowrap;">${index + 1}</div>`,
      className: 'poi-marker-icon',
      iconSize: [24, 24],
      iconAnchor: [12, 12]
    })
    
    const marker = L.marker([lat, lng], { icon }).addTo(map)
    marker.bindPopup(`
      <div style="min-width:180px;">
        <div style="font-weight:600;font-size:14px;margin-bottom:4px;">${poi.name}</div>
        <div style="color:#666;font-size:12px;margin-bottom:2px;">${poi.address || ''}</div>
        <div style="color:#999;font-size:11px;">${poi.city}${poi.district}</div>
        ${poi.distance ? `<div style="color:#f56c6c;font-size:11px;margin-top:4px;">距中心: ${poi.distance}米</div>` : ''}
        ${poi.tel ? `<div style="color: var(--brand-primary);font-size:11px;margin-top:2px;">电话：${poi.tel}</div>` : ''}
      </div>
    `)
    
    poiMarkers.value.push(marker)
  })
  
  // 调整视野（包含中心点和所有POI，同时确保显示完整的圆）
  if (bounds.length > 0) {
    let targetBounds
    
    // 如果有圆心，创建包含圆范围的边界框
    if (centerLat && centerLng && radius) {
      const circleBounds = L.circle([centerLat, centerLng], { radius }).getBounds()
      if (bounds.length === 1) {
        // 只有圆心一个点，直接使用圆的范围
        try { map.fitBounds(circleBounds, { padding: [50, 50] }) } catch (_) {}
        return
      } else {
        // 合并 POI 边界和圆的边界
        const poiBounds = L.latLngBounds(bounds)
        targetBounds = circleBounds.extend(poiBounds)
      }
    } else {
      targetBounds = L.latLngBounds(bounds)
    }
    
    if (bounds.length === 1 && !radius) {
      try { map.setView(bounds[0], 15) } catch (_) {}
    } else {
      try { map.fitBounds(targetBounds, { padding: [50, 50] }) } catch (_) {}
    }
  }
  } catch (e) {
    console.warn('[showPoiOnMap] 显示POI标记时出错:', e)
  }
}

// ===== 周边环境打分卡 =====
const ENV_DIMENSIONS = [
  { key: 'mall', label: '购物中心', weight: 0.25 },
  { key: 'restaurant', label: '餐饮', weight: 0.25 },
  { key: 'office', label: '写字楼', weight: 0.15 },
  { key: 'school', label: '学校', weight: 0.10 },
  { key: 'hospital', label: '医院', weight: 0.10 },
  { key: 'hotel', label: '酒店', weight: 0.05 },
  { key: 'bank', label: '银行', weight: 0.05 },
  { key: 'transit', label: '地铁/公交', weight: 0.05 }
]

// 各维度星级分档（500m 基准；radius 越大阈值按比例放大）
const envStarRule = (key, count, radius) => {
  const k = radius / 500
  const t = (n) => Math.max(1, Math.round(n * k))
  switch (key) {
    case 'mall': return count >= t(5) ? 5 : count >= t(3) ? 4 : count >= t(2) ? 3 : count >= t(1) ? 2 : 1
    case 'restaurant': return count >= t(30) ? 5 : count >= t(15) ? 4 : count >= t(5) ? 3 : count >= t(1) ? 2 : 1
    case 'office': return count >= t(10) ? 5 : count >= t(5) ? 4 : count >= t(2) ? 3 : count >= t(1) ? 2 : 1
    case 'school': return count >= t(5) ? 5 : count >= t(3) ? 4 : count >= t(2) ? 3 : count >= t(1) ? 2 : 1
    case 'hospital': return count >= t(2) ? 5 : count >= t(1) ? 4 : 1
    case 'hotel': return count >= t(5) ? 5 : count >= t(3) ? 4 : count >= t(1) ? 3 : 1
    case 'bank': return count >= t(5) ? 5 : count >= t(3) ? 4 : count >= t(1) ? 3 : 1
    case 'transit': return count >= t(2) ? 5 : count >= t(1) ? 4 : 1
    default: return 1
  }
}

// 开始周边商业配套：进入选点模式（十字光标）
const startEnvScore = () => {
  if (!map) { ElMessage.warning('地图未初始化'); return }
  // 清除旧图层
  if (envScoreLayer) {
    try { map.removeLayer(envScoreLayer) } catch(e) {}
    envScoreLayer = null
  }
  envScoreData.value = null
  envScorePoint.value = null
  envScorePickMode.value = true
  envScoreDialogVisible.value = false
  map.getContainer().style.cursor = 'crosshair'
  ElMessage.info('请在地图上点击要评估的位置')
}

// 取消选点模式（恢复光标，清理图层）
const cancelEnvScorePick = () => {
  envScorePickMode.value = false
  envScorePoint.value = null
  if (map) map.getContainer().style.cursor = ''
  if (envScoreLayer) {
    try { map.removeLayer(envScoreLayer) } catch(e) {}
    envScoreLayer = null
  }
}

// 关闭打分卡弹窗后清理地图上的位置图标与半径圆
const clearEnvScoreLayer = () => {
  if (envScoreLayer) {
    try { map.removeLayer(envScoreLayer) } catch(e) {}
    envScoreLayer = null
  }
  envScoreData.value = null
  envScorePoint.value = null
}

// 绘制地图图标 + 半径圆
const drawEnvScoreLayer = () => {
  if (!map || !envScorePoint.value) return
  if (envScoreLayer) {
    try { map.removeLayer(envScoreLayer) } catch(e) {}
    envScoreLayer = null
  }
  const { lat, lng } = envScorePoint.value
  const group = L.layerGroup().addTo(map)
  // 地图图标（红色定位点）
  const icon = L.divIcon({
    className: 'env-score-icon',
    html: '<div style="width:22px;height:22px;background:#409eff;border:3px solid #fff;border-radius:50%;box-shadow:0 2px 6px rgba(0,0,0,0.35);"></div>',
    iconSize: [22, 22],
    iconAnchor: [11, 11]
  })
  L.marker([lat, lng], { icon }).addTo(group)
  // 半径圆
  L.circle([lat, lng], {
    radius: envScoreRadius.value,
    color: '#409eff',
    weight: 1.5,
    fillColor: '#409eff',
    fillOpacity: 0.08,
    interactive: false
  }).addTo(group)
  envScoreLayer = group
}

// 获取打分数据
const fetchEnvScore = async () => {
  if (!envScorePoint.value) return
  drawEnvScoreLayer()  // 半径切换时同步重绘圆
  envScoreLoading.value = true
  envScoreDialogVisible.value = true
  try {
    const { data } = await axios.post('/api/poi/environment-score', {
      lng: envScorePoint.value.lng,
      lat: envScorePoint.value.lat,
      radius: envScoreRadius.value
    })
    if (data.success) {
      envScoreData.value = data
      sceneDone.siteEnv = true      // v1.13.260 单店评估第2步：配套评分出结果
    } else {
      envScoreData.value = null
      ElMessage.error(data.error || '评估失败')
    }
  } catch (e) {
    envScoreData.value = null
    ElMessage.error('评估失败: ' + (e.response?.data?.error || e.message))
  } finally {
    envScoreLoading.value = false
  }
}

// 打分卡各项（含星级）
const envScoreItems = computed(() => {
  if (!envScoreData.value?.counts) return []
  return ENV_DIMENSIONS.map(d => {
    // 🔴 v1.13.262：区分「0 家」（真的没有）与「null」（限流没取到）。
    //    ⛔ 不要写 `|| 0` —— 那会把未取到的类目算成 0 家，评分偏低且用户无从察觉。
    const raw = envScoreData.value.counts[d.key]
    const known = raw !== null && raw !== undefined
    const n = known ? Number(raw) : 0
    return {
      key: d.key,
      label: d.label,
      count: known ? n : null,
      stars: known ? envStarRule(d.key, n, envScoreRadius.value) : 0
    }
  })
})

/** 本次结果是否因限流降级（部分类目未取到） */
const envScoreDegraded = computed(() => !!envScoreData.value?.degraded)

// 综合分（星级×权重加权）
const envScoreTotal = computed(() => {
  const items = envScoreItems.value
  if (items.length === 0) return 0
  let sum = 0
  items.forEach(item => {
    const dim = ENV_DIMENSIONS.find(d => d.key === item.key)
    sum += item.stars * (dim?.weight || 0)
  })
  return sum
})

// 综合评语
const envScoreLevel = computed(() => {
  const s = envScoreTotal.value
  if (s >= 4.5) return '优秀 · 商业配套非常完善'
  if (s >= 3.5) return '良好 · 商业配套较完善'
  if (s >= 2.5) return '中等 · 商业配套一般'
  return '较差 · 商业配套不足'
})

// 开始半径圆搜索
const startCircleSearch = () => {
  if (circleSearchActive) {
    ElMessage.warning('搜索正在进行中，请稍候')
    return
  }
  if (!poiKeywords.value.trim()) {
    ElMessage.warning('请输入搜索关键词')
    return
  }
  
  // 清除之前的搜索结果（地图上的标记）
  poiResultVisible.value = false
  poiMarkers.value.forEach(m => map.removeLayer(m))
  poiMarkers.value = []
  if (poiCenterMarker) {
    map.removeLayer(poiCenterMarker)
    poiCenterMarker = null
  }
  if (poiRadiusCircle) {
    map.removeLayer(poiRadiusCircle)
    poiRadiusCircle = null
  }
  
  circleSearchActive = true
  
  // 关闭面板
  poiSearchExpanded.value = false
  
  // 提示用户点击地图
  ElMessage.info('请在地图上点击选择圆心位置')
  
  // 设置鼠标为十字光标
  const originalCursor = map.getContainer().style.cursor
  map.getContainer().style.cursor = 'crosshair'
  
  // 清除之前的临时标记
  if (tempCircleMarker) {
    map.removeLayer(tempCircleMarker)
    tempCircleMarker = null
  }
  
  // =============================================
  // 半径圆搜索功能 - 2026-04-04 FIX v3
  // =============================================
  // 监听地图点击
  map.once('click', async (e) => {
    // 恢复原始光标
    map.getContainer().style.cursor = originalCursor
    
    const { lat, lng } = e.latlng
    console.log('[Circle Search v3] 点击地图, 坐标:', lat, lng)
    
    // 临时标记圆心
    tempCircleMarker = L.circle([lat, lng], {
      radius: 50,
      color: '#f59e0b',
      fillColor: '#fbbf24',
      fillOpacity: 0.3,
      weight: 2
    }).addTo(map)
    
    // 弹出半径输入框
    let radiusKm = null
    try {
      const { value } = await ElMessageBox.prompt('请输入搜索半径（公里）', '设置半径', {
        confirmButtonText: '搜索',
        cancelButtonText: '取消',
        inputValue: '2',
        inputPattern: /^\d+(\.\d+)?$/,
        inputErrorMessage: '请输入有效的数字'
      })
      console.log('[Circle Search] ElMessageBox 确认, value:', value)
      radiusKm = parseFloat(value) || 2
    } catch (err) {
      console.log('[Circle Search] ElMessageBox 取消或错误:', err)
      radiusKm = null
    }
    
    // 清除临时标记
    if (tempCircleMarker) {
      map.removeLayer(tempCircleMarker)
      tempCircleMarker = null
    }
    
    if (radiusKm === null) {
      circleSearchActive = false
      return
    }
    
    const radiusM = Math.round(radiusKm * 1000)
    console.log('[Circle Search v2] 用户输入半径:', radiusKm, '公里 =', radiusM, '米')
    
    // 清除临时圆
    if (tempCircleMarker) {
      map.removeLayer(tempCircleMarker)
      tempCircleMarker = null
    }
    
    // 立即绘制正确的搜索范围圆（紫色虚线），使用全局变量
    if (poiRadiusCircle) {
      map.removeLayer(poiRadiusCircle)
    }
    poiRadiusCircle = L.circle([lat, lng], {
      radius: radiusM,
      color: '#6366f1',
      fillColor: '#6366f1',
      fillOpacity: 0.1,
      weight: 2,
      dashArray: '5, 5'
    }).addTo(map)
    console.log('[Circle Search] 已绘制搜索圆，半径:', radiusM, '米')
    
    // 执行周边搜索
    try {
      console.log('[Circle Search] 开始请求 API, 关键词:', poiKeywords.value.trim())
      const loadingMsg = ElMessage({ type: 'loading', message: '搜索中...', duration: 0 })
      const response = await fetch('/api/poi/around', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          lng,
          lat,
          radius: radiusM,
          keywords: poiKeywords.value.trim()
        })
      })
      const result = await response.json()
      loadingMsg.close()
      
      if (result.error) {
        ElMessage.error(result.error)
        circleSearchActive = false
        return
      }
      
      poiResults.value = result.pois || []
      poiResultVisible.value = true
      // 显示结果，包含中心点和半径
      showPoiOnMap(result.pois, lat, lng, radiusM)
      ElMessage.success(`找到 ${result.pois ? result.pois.length : 0} 个结果`)
      circleSearchActive = false
    } catch (err) {
      loadingMsg.close()
      console.error('[Circle Search]', err)
      const errMsg = err.message || (typeof err === 'string' ? err : '请检查网络连接或稍后重试')
      ElMessage.error(`搜索失败：${errMsg}`)
      circleSearchActive = false
    }
  })
}

// 开始多边形搜索
const startPolygonSearch = () => {
  if (!poiKeywords.value.trim()) {
    ElMessage.warning('请输入搜索关键词')
    return
  }
  
  // 清除之前的搜索结果（地图上的标记）
  poiResultVisible.value = false
  poiMarkers.value.forEach(m => map.removeLayer(m))
  poiMarkers.value = []
  if (poiCenterMarker) {
    map.removeLayer(poiCenterMarker)
    poiCenterMarker = null
  }
  if (poiRadiusCircle) {
    map.removeLayer(poiRadiusCircle)
    poiRadiusCircle = null
  }
  
  // 关闭面板
  poiSearchExpanded.value = false
  
  // 清除之前的临时元素
  if (tempPolygonLayer) {
    map.removeLayer(tempPolygonLayer)
    tempPolygonLayer = null
  }
  if (tempPolygonMarker) {
    map.removeLayer(tempPolygonMarker)
    tempPolygonMarker = null
  }
  tempPolygonPoints = []
  
  // 提示用户
  ElMessage.info('请在地图上点击绘制多边形（至少3个点），完成后点击确定')
  
  // 创建临时多边形层
  tempPolygonLayer = L.polygon([], {
    color: '#10b981',
    fillColor: '#34d399',
    fillOpacity: 0.2,
    weight: 2,
    dashArray: '5, 5'
  }).addTo(map)
  
  // 点击已绘制的多边形可重新显示POI结果面板
  tempPolygonLayer.on('click', () => {
    poiResultVisible.value = true
  })
  
  // 设置十字光标
  map.getContainer().style.cursor = 'crosshair'
  
  // 临时标记点
  updateMarkers = () => {
    if (tempPolygonMarker) {
      map.removeLayer(tempPolygonMarker)
      tempPolygonMarker = null
    }
    if (tempPolygonPoints.length > 0) {
      const markers = tempPolygonPoints.map((p, i) => 
        L.circleMarker(p, { radius: 6, color: '#10b981', fillColor: '#fff', fillOpacity: 1 })
          .bindPopup(`点${i + 1}`)
      )
      tempPolygonMarker = L.layerGroup(markers).addTo(map)
    }
  }
  
  // 监听地图点击
  map.on('click', addPolygonPoint)
  
  // 显示完成按钮
  showPolygonCompleteButton()
}

let completeBtn = null
let completeBtnElement = null
const showPolygonCompleteButton = () => {
  console.log('[Polygon Search] 显示完成按钮')
  // 先移除旧的按钮
  if (completeBtn) {
    map.removeControl(completeBtn)
    completeBtn = null
  }
  if (completeBtnElement && completeBtnElement.parentNode) {
    completeBtnElement.parentNode.removeChild(completeBtnElement)
    completeBtnElement = null
  }
  
  // 创建按钮
  completeBtnElement = document.createElement('button')
  completeBtnElement.id = 'polygon-complete-btn'
  completeBtnElement.textContent = '完成绘制'
  completeBtnElement.style.cssText = `
    position: fixed !important;
    background: #10b981 !important;
    color: white !important;
    border: none !important;
    padding: 12px 24px !important;
    border-radius: 6px !important;
    cursor: pointer !important;
    font-size: 15px !important;
    font-weight: bold !important;
    box-shadow: 0 4px 12px rgba(16, 185, 129, 0.5) !important;
    z-index: 999999 !important;
  `
  
  // 使用 addEventListener 确保点击有效
  completeBtnElement.addEventListener('click', (e) => {
    console.log('[Polygon Search] 按钮被点击')
    e.stopPropagation()
    e.preventDefault()
    finishPolygonSearch()
  })
  
  document.body.appendChild(completeBtnElement)
  
  // 计算多边形中心，动态定位按钮
  if (tempPolygonPoints.length >= 2) {
    // 计算多边形边界
    const bounds = L.latLngBounds(tempPolygonPoints)
    const center = bounds.getCenter()
    // 将地图中心坐标转换为屏幕像素位置
    const point = map.latLngToContainerPoint(center)
    // 按钮放在中心点偏上，避免遮挡多边形
    completeBtnElement.style.top = `${Math.max(80, point.y - 100)}px`
    completeBtnElement.style.left = `${Math.min(point.x - 50, window.innerWidth - 150)}px`
    completeBtnElement.style.right = 'auto'
  } else {
    // 默认位置
    completeBtnElement.style.top = '80px'
    completeBtnElement.style.right = '20px'
    completeBtnElement.style.left = 'auto'
  }
  
  console.log('[Polygon Search] 按钮已添加到body')
}

const finishPolygonSearch = async () => {
  // 移除点击监听
  map.off('click', addPolygonPoint)
  
  // 恢复光标
  map.getContainer().style.cursor = ''
  
  // 移除完成按钮
  if (completeBtn) {
    map.removeControl(completeBtn)
    completeBtn = null
  }
  if (completeBtnElement) {
    document.body.removeChild(completeBtnElement)
    completeBtnElement = null
  }
  
  if (tempPolygonPoints.length < 3) {
    ElMessage.warning('多边形至少需要3个点')
    // 清除临时元素
    if (tempPolygonLayer) { map.removeLayer(tempPolygonLayer); tempPolygonLayer = null }
    if (tempPolygonMarker) { map.removeLayer(tempPolygonMarker); tempPolygonMarker = null }
    tempPolygonPoints = []
    return
  }
  
  // 清除临时标记
  if (tempPolygonMarker) {
    map.removeLayer(tempPolygonMarker)
    tempPolygonMarker = null
  }
  
  // 构建多边形坐标数组（后端期望 [{lng, lat}, ...] 格式）
  const polygonCoords = tempPolygonPoints.map(p => ({ lng: p.lng, lat: p.lat }))
  
  // 执行多边形搜索
  let loadingMsg = null
  try {
    loadingMsg = ElMessage({ type: 'loading', message: '搜索中...', duration: 0 })
    const response = await fetch('/api/poi/polygon', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        coordinates: polygonCoords,
        keywords: poiKeywords.value.trim()
      })
    })
    const result = await response.json()
    loadingMsg.close()
    
    if (result.error) {
      ElMessage.error(result.error)
      return
    }
    
    poiResults.value = result.pois || []
    poiResultVisible.value = true
    // 多边形搜索不在地图上显示中心点和半径圆
    showPoiOnMap(result.pois, null, null, null)
    ElMessage.success(`找到 ${result.pois ? result.pois.length : 0} 个结果`)
  } catch (err) {
    if (loadingMsg) loadingMsg.close()
    console.error('[Polygon Search]', err)
    const errMsg = err.message || (typeof err === 'string' ? err : '请检查网络连接或稍后重试')
    ElMessage.error(`搜索失败：${errMsg}`)
  }
}

// 关闭POI结果面板（只隐藏面板，保留地图上的显示）
const closePoiResults = () => {
  poiResultVisible.value = false
}

// 清除POI搜索结果（清除地图上的所有显示）
const clearPoiSearch = () => {
  // 隐藏结果面板
  poiResultVisible.value = false
  poiResults.value = []
  
  // 清除地图上的POI标记
  poiMarkers.value.forEach(m => map.removeLayer(m))
  poiMarkers.value = []
  
  // 清除中心点标记和半径圆
  if (poiCenterMarker) {
    map.removeLayer(poiCenterMarker)
    poiCenterMarker = null
  }
  if (poiRadiusCircle) {
    map.removeLayer(poiRadiusCircle)
    poiRadiusCircle = null
  }
  
  // 清除多边形图层
  if (tempPolygonLayer) {
    map.removeLayer(tempPolygonLayer)
    tempPolygonLayer = null
  }
  if (tempPolygonMarker) {
    map.removeLayer(tempPolygonMarker)
    tempPolygonMarker = null
  }
  tempPolygonPoints = []
  
  poiCenterPoint = null
  poiSearchRadius = 2000
  
  // 重置搜索状态
  circleSearchActive = false
  polygonSearchActive = false
}

// 视野内搜索：将当前地图视口四角转为多边形，调 polygon API
const startViewportSearch = () => {
  if (!poiKeywords.value.trim()) {
    ElMessage.warning('请输入搜索关键词')
    return
  }
  if (!map) {
    ElMessage.warning('地图未加载')
    return
  }

  // 获取当前视口边界
  const bounds = map.getBounds()
  const sw = bounds.getSouthWest()
  const nw = { lat: bounds.getNorth(), lng: bounds.getWest() }
  const ne = bounds.getNorthEast()
  const se = { lat: bounds.getSouth(), lng: bounds.getEast() }

  // 构建多边形：西北→东北→东南→西南（高德要求逆时针或顺时针闭合）
  const coords = [nw, ne, se, sw]

  // 关闭面板
  poiSearchExpanded.value = false

  // 清除旧结果
  poiResultVisible.value = false
  poiResults.value = []
  poiMarkers.value.forEach(m => map.removeLayer(m))
  poiMarkers.value = []
  if (poiCenterMarker) { map.removeLayer(poiCenterMarker); poiCenterMarker = null }
  if (poiRadiusCircle) { map.removeLayer(poiRadiusCircle); poiRadiusCircle = null }
  if (tempPolygonLayer) { map.removeLayer(tempPolygonLayer); tempPolygonLayer = null }
  if (tempPolygonMarker) { map.removeLayer(tempPolygonMarker); tempPolygonMarker = null }
  tempPolygonPoints = []

  // 在视口边缘画个虚线框提示用户搜索范围
  const viewportLayer = L.polygon(coords, {
    color: '#6366f1', fillColor: '#6366f1', fillOpacity: 0.08, weight: 2, dashArray: '5, 5'
  }).addTo(map)
  viewportLayer.on('click', () => { poiResultVisible.value = true })
  tempPolygonLayer = viewportLayer

  // 执行搜索
  executeViewportSearch(coords)
}

const executeViewportSearch = async (coords) => {
  let loadingMsg = null
  try {
    loadingMsg = ElMessage({ type: 'loading', message: '视野内搜索中...', duration: 0 })
    const response = await fetch('/api/poi/polygon', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        coordinates: coords.map(p => ({ lng: p.lng, lat: p.lat })),
        keywords: poiKeywords.value.trim()
      })
    })
    const result = await response.json()
    loadingMsg.close()

    if (result.error) {
      ElMessage.error(result.error)
      return
    }

    poiResults.value = result.pois || []
    poiResultVisible.value = true
    showPoiOnMap(result.pois, null, null, null)
    ElMessage.success(`找到 ${result.pois ? result.pois.length : 0} 个结果`)
  } catch (err) {
    if (loadingMsg) loadingMsg.close()
    const errMsg = err.message || '请检查网络连接或稍后重试'
    ElMessage.error(`搜索失败：${errMsg}`)
  }
}

// POI位置选择模式：在地图上选点后执行搜索
const executePoiSearchAtLocation = async (lat, lng) => {
  const pending = poiPendingSearch.value
  if (!pending) return
  
  try {
    const response = await fetch('/api/poi/around', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        lng,
        lat,
        radius: pending.radius || 2000,
        keywords: pending.keywords
      })
    })
    const result = await response.json()
    
    if (result.error) {
      ElMessage.error(result.error)
      return
    }
    
    poiResults.value = result.pois || []
    poiResultVisible.value = true
    showPoiOnMap(result.pois, lat, lng, pending.radius || 2000)
    ElMessage.success(`在指定位置周边找到 ${result.count} 个POI`)
  } catch (err) {
    console.error('[POI Search]', err)
    ElMessage.error('POI搜索失败')
  } finally {
    poiPendingSearch.value = null
    poiPickLocationMode.value = false
  }
}

// 取消POI位置选择模式
const cancelPoiPickLocation = () => {
  poiPickLocationMode.value = false
  poiPendingSearch.value = null
  if (map) map.getContainer().style.cursor = ''
}

// 保存点位
const saveMarker = async () => {
  const valid = await markerFormRef.value.validate().catch(() => false)
  if (!valid) return

  let result
  if (editingMarker.value) {
    result = await markerStore.updateMarker(editingMarker.value, { ...markerForm })
  } else {
    result = await markerStore.addMarker({ ...markerForm })
  }

  if (result.success) {
    ElMessage.success(editingMarker.value ? '更新成功' : '添加成功')
    removeAddMarkerPin()
    markerDialogVisible.value = false
    loadMarkers()
    resetMarkerForm()
  } else {
    ElMessage.error(result.message)
  }
}

// ===== 添加门店图钉预览 =====
let addMarkerPin = null  // 预览图钉 marker

const showAddMarkerPin = (lat, lng) => {
  // 清除旧的预览图钉
  removeAddMarkerPin()

  // SVG 图钉图标（红色）
  const pinSvg = encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="40" viewBox="0 0 32 40">
    <defs>
      <filter id="pshadow">
        <feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="rgba(0,0,0,0.35)"/>
      </filter>
    </defs>
    <path d="M16 2C9.37 2 4 7.37 4 14c0 9 12 24 12 24S28 23 28 14C28 7.37 22.63 2 16 2z"
      fill="#ff4444" stroke="#cc0000" stroke-width="1.5" filter="url(#pshadow)"/>
    <circle cx="16" cy="14" r="5" fill="white" opacity="0.9"/>
  </svg>`)

  const icon = L.divIcon({
    html: `<div class="add-marker-pin-wrapper"><img src="data:image/svg+xml,${pinSvg}" width="32" height="40" /></div>`,
    className: '',
    iconSize: [32, 40],
    iconAnchor: [16, 40],
  })

  addMarkerPin = L.marker([lat, lng], { icon, zIndexOffset: 9999 }).addTo(map)
}

const removeAddMarkerPin = () => {
  if (addMarkerPin && map) {
    map.removeLayer(addMarkerPin)
    addMarkerPin = null
  }
}

// 对话框关闭（取消/×）时移除预览图钉
const onMarkerDialogClose = () => {
  if (!editingMarker.value) {
    removeAddMarkerPin()
  }
}

// 重置表单
const resetMarkerForm = () => {
  editingMarker.value = null
  Object.assign(markerForm, {
    store_code: '',
    brand: '',
    name: '',
    store_type: '',
    city: '',
    district: '',
    area_manager: '',
    phone1: '',
    store_manager: '',
    phone2: '',
    address: '',
    open_date: '',
    business_hours: '',
    area: null,
    seats: null,
    rent: null,
    store_category: '',
    store_status: '',
    mall_type: '',
    trade_area_type: '',
    contact_person: '',
    contact_phone: '',
    description: '',
    latitude: 0,
    longitude: 0,
    status: '正常'
  })
}

// 编辑门店
const editMarker = async (id) => {
  const marker = markerStore.markers.find(m => m.id === id)
  if (!marker) return

  editingMarker.value = id
  Object.assign(markerForm, {
    store_code: marker.store_code || '',
    brand: marker.brand || '',
    name: marker.name,
    store_type: marker.store_type || '',
    city: marker.city || '',
    district: marker.district || '',
    area_manager: marker.area_manager || '',
    phone1: marker.phone1 || '',
    store_manager: marker.store_manager || '',
    phone2: marker.phone2 || '',
    address: marker.address || '',
    open_date: marker.open_date || '',
    business_hours: marker.business_hours || '',
    area: marker.area || null,
    seats: marker.seats || null,
    rent: marker.rent || null,
    store_category: marker.store_category || '',
    store_status: marker.store_status || '',
    mall_type: marker.mall_type || '',
    trade_area_type: marker.trade_area_type || '',
    contact_person: marker.contact_person || '',
    contact_phone: marker.contact_phone || '',
    description: marker.description || '',
    latitude: marker.latitude,
    longitude: marker.longitude,
    status: marker.status || '正常'
  })
  markerDialogVisible.value = true
}

// 删除点位
// v1.13.185：补二次确认。后端 `DELETE /api/markers/:id` 是【硬删除且无级联】，而弹窗里的
// 「删除」按钮此前**无任何确认**直接调用（v1.13.184 真机验证时曾因此误删生产 1 行门店 10249）。
// ⚠️ 反查不到门店名时【也必须】弹确认框 —— 绝不能因「取不到名字」就跳过确认。
const deleteMarker = async (id) => {
  const target = markerStore.markers.find((m) => Number(m.id) === Number(id))
  const label = target && target.name ? `「${target.name}」` : '该门店'
  // 只读镜像行（集团下发）后端会拒删，先本地拦一道，避免用户白点一次
  if (target && Number(target.sync_readonly) === 1) {
    ElMessage.warning(`${label}由集团统一维护，只读`)
    return
  }
  try {
    await ElMessageBox.confirm(`确定要删除门店${label}吗？删除后不可恢复。`, '提示', {
      type: 'warning',
      confirmButtonText: '确定删除',
      cancelButtonText: '取消'
    })
  } catch {
    return // 用户取消
  }
  const result = await markerStore.deleteMarker(id)
  if (result.success) {
    ElMessage.success('删除成功')
    loadMarkers()
  } else {
    ElMessage.error(result.message)
  }
}


// 人口对比相关
const populationCompareVisible = ref(false)
const compareStep = ref(1)
const compareSearchKeyword = ref('')
const compareRadius = ref(2)
const compareLoading = ref(false)
const compareResults = ref([])
const compareTableData = ref([])
const barChartRef = ref(null)
let barChart = null
// 直接存储选中的门店对象
const selectedCompareStoresState = reactive({ list: [] })
const selectedCompareStores = computed(() => selectedCompareStoresState.list)

// 调试 watch（开发时启用）
// watch(() => selectedCompareStoresState.list.length, (newLen, oldLen) => {
  // console.log('list length changed:', oldLen, '->', newLen)
// })

// 人口对比 - 筛选门店
const filteredCompareStores = computed(() => {
  const kw = compareSearchKeyword.value.toLowerCase()
  const selectedIds = new Set(selectedCompareStoresState.list.map(s => s.id))
  
  // 先把已选门店放进去
  const result = [...selectedCompareStoresState.list]
  
  // 再添加匹配的门店（去重）
  markerStore.markers.forEach(m => {
    if (!selectedIds.has(m.id)) {
      if (!kw || m.name?.toLowerCase().includes(kw) || m.brand?.toLowerCase().includes(kw)) {
        result.push(m)
      }
    }
  })
  
  return result
})

// 移除已选门店
const removeCompareStore = (store) => {
  selectedCompareStoresState.list = selectedCompareStoresState.list.filter(s => s.id !== store.id)
}

// 切换门店选择状态
const toggleCompareStore = (store) => {
  const idx = selectedCompareStoresState.list.findIndex(s => s.id === store.id)
  if (idx >= 0) {
    // 已选中，取消选择
    selectedCompareStoresState.list = selectedCompareStoresState.list.filter((_, i) => i !== idx)
  } else {
    // 未选中，添加到已选（最多5家）
    if (selectedCompareStoresState.list.length < 5) {
      selectedCompareStoresState.list = [...selectedCompareStoresState.list, { ...store }]
    }
  }
}

// 显示人口对比对话框
const showPopulationCompareDialog = () => {
  compareStep.value = 1
  compareSearchKeyword.value = ''
  compareRadius.value = 2
  selectedCompareStoresState.list = []
  compareResults.value = []
  compareTableData.value = []
  populationCompareVisible.value = true
}

// 打开人口对比对话框
const openPopulationCompare = () => {
  showPopulationCompareDialog()
}

// 开始人口对比分析
const startPopulationCompare = async () => {
  if (selectedCompareStoresState.list.length < 2) {
    ElMessage.warning('请至少选择2家门店')
    return
  }
  const storesToCompare = [...selectedCompareStoresState.list]

  compareLoading.value = true
  compareResults.value = []
  compareTableData.value = []

  try {
    // 获取所有shapefile
    const listRes = await fetch(`/api/shapefiles?category=population`, {
      headers: { Authorization: `Bearer ${userStore.token}` }
    })
    const listData = await listRes.json()
    const shapefiles = Array.isArray(listData) ? listData : (listData.data || [])

    if (shapefiles.length === 0) {
      ElMessage.warning('没有找到上传的数据文件，请先上传shp文件')
      compareLoading.value = false
      return
    }

    // 简化：从门店对象提取城市名
    const extractCityFromStore = (store) => {
      // 优先使用city字段
      if (store.city && store.city.trim()) {
        return store.city.trim()
      }
      // 尝试从name或其他字段提取城市
      const cityMatch = store.name?.match(/^([\u4e00-\u9fa5]+)/)
      if (cityMatch) return cityMatch[1]
      return null
    }

    // 根据城市选择对应的shapefile（优先精确匹配，其次模糊匹配）
    const findShapefileForCity = (city, allShapefiles) => {
      if (!city) return allShapefiles[0] // 没有城市信息时使用第一个

      // 从 shapefile 名称中提取城市名（"杭州1km网格人口.zip" → "杭州"）
      const shapefileCityMap = allShapefiles.map(sf => {
        const nameCity = sf.name?.replace(/1km网格人口.*$/i, '').trim()
        return { ...sf, _cityName: nameCity }
      })

      // 标准化门店城市名（去掉"市""省"后缀，如 "杭州市" → "杭州"）
      const normalizeCity = (c) => c.replace(/[市县区省]$/, '').trim()

      const normalizedStoreCity = normalizeCity(city)

      // 1. 精确匹配 shapefile 名称中的城市名
      let matched = shapefileCityMap.find(sf =>
        sf._cityName && normalizeCity(sf._cityName) === normalizedStoreCity
      )
      if (matched) return matched

      // 2. 模糊匹配：门店城市包含在shapefile城市中，或反过来
      matched = shapefileCityMap.find(sf =>
        sf._cityName && (sf._cityName.includes(city) || city.includes(sf._cityName))
      )
      if (matched) return matched

      // 3. 使用第一个（兜底）
      console.warn(`未找到城市[${city}]对应的shapefile，使用第一个: ${allShapefiles[0].name}`)
      return allShapefiles[0]
    }

    const radiusMeters = compareRadius.value * 1000

    // 🔴🔴 v1.13.478：⛔ 这里原来是 storePromises + Promise.all 并行 —— 同城多门店共用
    //   `id:<shapefileId>` 一把锁（shapefiles.js:1284），除第一家外基本全 429；而 Promise.all
    //   没有 catch，任一 reject 就让整张对比表根本生成不出来（缺陷报告 §6）。
    //   改串行：每家的锁窗口互不重叠，失败只跳过该家并在末尾提示，不再整表崩。
    //   ⚠️ N 家门店的总耗时变成 N × 单档（上海 60~200ms，慢城市 ~4s），5 家最坏约 20s。
    const storeList = storesToCompare
      .filter(store => {
        if (!store.latitude || !store.longitude) {
          ElMessage.warning(`门店 "${store.name}" 缺少坐标信息`)
          return false
        }
        return true
      })
    const computeOne = async (store) => {
        const lat = store.latitude
        const lng = store.longitude

        // 提取门店城市名
        const storeCity = extractCityFromStore(store)
        
        // 根据城市选择shapefile
        const targetShapefile = findShapefileForCity(storeCity, shapefiles)
        const sfId = targetShapefile.id
        
        // 从 shapefile 元数据中读取字段名（避免下载全量 GeoJSON，节省 6MB+）
        const fieldNames = targetShapefile.field_names || []
        // 选择第一个非 RecID 的字段作为统计字段
        const statField = fieldNames.find(f => f !== 'RecID' && f !== 'recid' && f !== 'FID') || fieldNames[0]
        
        if (!statField) {
          console.warn(`门店 "${store.name}" 未找到有效统计字段，跳过`)
          return null
        }
        
        console.log(`计算人口: 门店=${store.name}, 城市=${storeCity}, 使用shapefile=${targetShapefile.name}, 字段=${statField}`)
        
        // 调用后端计算API
        const response = await fetch('/api/shapefiles/calculate-population', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${userStore.token}`
          },
          body: JSON.stringify({
            lat,
            lng,
            radius: radiusMeters,
            fieldName: statField,
            shapefileId: sfId // 传给后端过滤，只处理此shapefile
          })
        })
        
        if (!response.ok) {
          throw new Error(`后端计算API错误: ${response.status}`)
        }
        
        const apiResult = await response.json()
        const result = apiResult.data
        console.log(`  -> 结果: total=${result.total}, count=${result.count}`)
        return {
          ...store,
          city: storeCity,
          shapefileName: targetShapefile.name,
          total: result.total,
          statField,
          allFields: result.allFields
        }
    }

    // v1.13.478：串行 await，单家失败只跳过（不再整体 reject）
    const allResults = []
    const failedStores = []
    for (const store of storeList) {
      try {
        const r = await computeOne(store)
        if (r) allResults.push(r)
      } catch (e) {
        console.warn(`门店 "${store.name}" 人口计算失败，已跳过：`, e?.message)
        failedStores.push(store.name)
      }
    }
    if (failedStores.length) {
      ElMessage.warning(`${failedStores.length} 家门店人口计算失败已跳过：${failedStores.join('、')}；可稍后重试`)
    }

    if (allResults.length < 2) {
      ElMessage.warning('有效门店数量不足，请检查门店坐标')
      compareLoading.value = false
      return
    }

    compareResults.value = allResults

    // 获取第一个结果使用的统计字段名（用于表格显示）
    const primaryStatField = allResults[0].statField

    // 构建对比表格数据（排除RecID字段）
    const excludeFields = ['RecID', 'recid', 'FID', 'fid', 'id', 'ID', 'OBJECTID', 'Shape_Area', 'Shape_Length']
    const fieldNames = [primaryStatField, ...Object.keys(allResults[0].allFields || {}).filter(k => 
      k !== primaryStatField && !excludeFields.includes(k)
    )]
    compareTableData.value = fieldNames.map(field => {
      const values = allResults.map(r => {
        if (field === r.statField) return formatNumber(r.total)
        return formatNumber(r.allFields?.[field] || 0)
      })

      const nums = allResults.map(r => {
        if (field === r.statField) return r.total
        return r.allFields?.[field] || 0
      })

      const maxVal = Math.max(...nums)
      const maxIndex = nums.indexOf(maxVal)
      // 差值：最高值显示为空，其他显示与最高值的差距
      const diffs = nums.map((v, i) => {
        if (i === maxIndex) return ''  // 最高值不显示差值
        return '-' + formatNumber(Math.abs(v - maxVal))
      })

      return {
        field,
        values,
        nums,
        maxIndex,
        diffs
      }
    })

    compareStep.value = 2

    // 仅2家门店时渲染柱状图
    if (allResults.length === 2) {
      await nextTick()
      renderBarChart()
    }

  } catch (e) {
    console.error('人口对比分析失败:', e)
    ElMessage.error('分析失败：' + e.message)
  } finally {
    compareLoading.value = false
  }
}


/**
 * 均值虚线（markLine）的标签样式 —— v1.13.350
 *
 * 🔴 position 必须是 inside*：echarts 默认的 `'end'` 把标签画在虚线**右端外侧**，而本图
 *    grid.right 只有 4%（且 containLabel）⇒ 绘图区右边缘几乎贴着画布右边界，标签被整体
 *    裁掉，用户只看到两条虚线却读不到数值。`'start'` 同理会溢出左侧（也只有 3% 余量）。
 * 🔴 数值必须换算「万」：y 轴刻度就是万（见 yAxis.axisLabel.formatter），标签若用原始
 *    数值（73700）会与刻度单位不一致，逼用户心算。
 * 🔴 两处 series 必须共用本函数，⛔ 不许各自内联 —— 改一处忘一处必然漂移（历史上
 *    `'均值: {c}'` 就是这么复制成两遍的）。
 */
const avgLineLabelStyle = (color) => ({
  position: 'insideEndTop',
  distance: 4,
  fontSize: 10,
  color,
  backgroundColor: 'rgba(255, 255, 255, 0.85)',
  padding: [2, 4],
  borderRadius: 3,
  formatter: (p) => {
    const v = Number(p.value)
    if (!Number.isFinite(v)) return '均值: -'
    return '均值: ' + (Math.abs(v) >= 10000 ? (v / 10000).toFixed(2) + '万' : Math.round(v))
  }
})

// 渲染柱状图（仅2家门店时使用）
const renderBarChart = () => {
  if (!barChartRef.value || compareResults.value.length !== 2) return

  if (barChart) {
    barChart.dispose()
  }

  barChart = echarts.init(barChartRef.value)

  const [r1, r2] = compareResults.value
  const uniqueFields = compareResults.value.flatMap(r => [r.statField, ...Object.keys(r.allFields || {})])
  const fields = [...new Set(uniqueFields)].filter(f => f !== 'RecID')

  const option = {
    // A 档（v1.13.356）：两店对比柱状图补文本等价物（原来只有 title 是文字，canvas 内容读屏读不到）
    aria: { enabled: true, label: { description: `门店对比柱状图：${r1.name} 与 ${r2.name}，共 ${fields.length} 项指标` } },
    title: {
      text: `${r1.name} vs ${r2.name}`,
      left: 'center',
      textStyle: { fontSize: 14, fontWeight: 'bold' }
    },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params) => {
        let result = `<b>${params[0].axisValue}</b><br/>`
        params.forEach(p => {
          result += `${p.marker} ${p.seriesName}: <b>${formatNumber(p.value)}</b><br/>`
        })
        // 计算差值
        if (params.length === 2) {
          const diff = params[0].value - params[1].value
          const pct = params[1].value ? ((diff / params[1].value) * 100).toFixed(1) : '∞'
          const sign = diff >= 0 ? '+' : ''
          result += `<hr style="margin:4px 0;border:none;border-top:1px solid #eee;"/>`
          result += `<span style="color:var(--text-secondary);font-size:12px;">差值: ${sign}${formatNumber(Math.abs(diff))}</span><br/>`
          result += `<span style="color:var(--text-secondary);font-size:12px;">差异率: ${pct}%</span>`
        }
        return result
      }
    },
    legend: {
      data: [r1.name, r2.name],
      bottom: 0
    },
    grid: {
      left: '3%',
      right: '4%',
      bottom: '15%',
      top: '15%',
      containLabel: true
    },
    xAxis: {
      type: 'category',
      data: fields,
      axisLabel: { rotate: 15, fontSize: 11 }
    },
    yAxis: {
      type: 'value',
      axisLabel: {
        formatter: (val) => {
          if (val >= 10000) return (val / 10000) + '万'
          return val
        }
      }
    },
    series: [
      {
        name: r1.name,
        type: 'bar',
        barGap: '5%',
        itemStyle: {
          color: '#2563eb',
          emphasis: { color: '#6692f1' }
        },
        data: fields.map(f => f === r1.statField ? r1.total : (r1.allFields?.[f] || 0)),
        label: { show: true, position: 'top', formatter: (p) => formatNumber(p.value), fontSize: 10 },
        emphasis: { itemStyle: { color: '#6692f1' } },
        markLine: {
          silent: true,
          lineStyle: { type: 'dashed', color: '#2563eb', width: 1.5 },
          data: [{ type: 'average', name: '平均值' }],
          label: avgLineLabelStyle('#2563eb')
        }
      },
      {
        name: r2.name,
        type: 'bar',
        barGap: '5%',
        itemStyle: {
          color: '#67C23A',
          emphasis: { color: '#85ce61' }
        },
        data: fields.map(f => f === r2.statField ? r2.total : (r2.allFields?.[f] || 0)),
        label: { show: true, position: 'top', formatter: (p) => formatNumber(p.value), fontSize: 10 },
        emphasis: { itemStyle: { color: '#85ce61' } },
        markLine: {
          silent: true,
          lineStyle: { type: 'dashed', color: '#67C23A', width: 1.5 },
          data: [{ type: 'average', name: '平均值' }],
          label: avgLineLabelStyle('#67C23A')
        }
      }
    ]
  }

  barChart.setOption(option)
}

// 导出对比图表为图片
const exportBarChart = () => {
  if (compareResults.value.length === 2) {
    const [r1, r2] = compareResults.value
    exportChartImage(barChart, `${r1.name}_vs_${r2.name}_对比`)
  } else {
    exportChartImage(barChart, '门店对比图表')
  }
}

// 窗口大小变化时重绘柱状图
const handleResize = () => {
  if (barChart) {
    barChart.resize()
  }
}

onMounted(() => {
  window.addEventListener('resize', handleResize)
  // 注册键盘快捷键
  document.addEventListener('keydown', handleKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('resize', handleResize)
  document.removeEventListener('keydown', handleKeyDown)
  if (onMapContextMenuRef) {
    document.removeEventListener('contextmenu', onMapContextMenuRef, true)
    onMapContextMenuRef = null
  }
})

// 暴露给window供弹窗调用
// 强制引用POI搜索函数，确保打包时不被移除
window.__poiSearchDebug = { startCircleSearch, startPolygonSearch, poiSearchExpanded, poiKeywords }

// 导出POI搜索函数供模板使用
const _poiFunctions = { startCircleSearch, startPolygonSearch }

onMounted(() => {
  // 测量结果标签上的 ❌：一键清除距离线段与测量结果
  window.clearMeasureResult = () => {
    clearDrawings()
    measurementResult.value = ''
    activeTool.value = ''
  }
  window.editMarkerExternal = editMarker
  window.deleteMarkerExternal = deleteMarker
  window.openStorePopulationDistribution = openStorePopulationDistribution
  window.openStoreSmartsteps = openStoreSmartsteps
  window.openStoreSimilarStores = openStoreSimilarStores
  window.openStoreCompetitors = openStoreCompetitors
  window.openStorePoiSearch = openStorePoiSearch
  window.storeHasPurchaseHistory = storeHasPurchaseHistory

  // 暴露Shapefile检索结果显示函数
  window.handleShapefileQueryFromGlobal = () => {
    if (window.shapefileQueryResult) {
      if (map) {
        handleShapefileQuery({ detail: window.shapefileQueryResult })
        delete window.shapefileQueryResult
        return true
      } else {
        console.log('[Shapefile Query] 地图未就绪，等待...')
        return false
      }
    }
    return false
  }

  // 等待DOM渲染完成后初始化地图
  nextTick(async () => {
    // 确保 initMap 完成（使用 await）
    await initMap()
    mapLoading.value = false  // 地图加载完成

    console.log('[MapView] 地图初始化完成')

    // 检查是否有门店跳转参数
    const { lat, lng, id, type } = route.query

    // 延迟处理，等待点位数据加载
    setTimeout(() => {
      if (!map) {
        console.error('[MapView] 地图未初始化')
        return
      }
      
      if (lat && lng) {
        // 跳转到指定位置
        try {
          map.setView([parseFloat(lat), parseFloat(lng)], 16)
          ElMessage.success('已跳转到门店位置')

          // 如果是品牌门店，打开 popup
          if (type === 'brandStore' && id && brandMarkerMap[id]) {
            brandMarkerMap[id].openPopup()
          }
        } catch (e) {
          console.error('[MapView] 跳转位置失败:', e)
        }
      }

      // 检查是否有Shapefile检索结果需要显示
      // 只有在地图完全准备好后才处理
      if (window.shapefileQueryResult && map) {
        try {
          handleShapefileQuery({ detail: window.shapefileQueryResult })
        } catch (e) {
          console.error('[MapView] 处理Shapefile结果失败:', e)
          ElMessage.error('显示检索结果失败')
        }
        // 清除全局变量避免重复显示
        delete window.shapefileQueryResult
      }
      
      // 从城市数据页跳转，自动显示城市行政边界及统计数据
      var cityToShow = sessionStorage.getItem('cityData_target')
      if (cityToShow) {
        sessionStorage.removeItem('cityData_target')
        window._pendingCityStats = cityToShow
        // 用已有的按行政界查询功能
        districtKeyword.value = cityToShow
        searchDistrict()
      }
    }, 500)  // 减少等待时间，因为 initMap 已经 await 了
  })
})

onUnmounted(() => {
  // 我的叠加图（v1.13.538）：移除叠加层与配准临时层（blob URL 由 store 跨页面复用，不在此 revoke）
  for (const lyr of overlayLayers.values()) {
    try { if (map) map.removeLayer(lyr) } catch (_) { /* 忽略 */ }
  }
  overlayLayers.clear()
  overlayCalibSeq++
  removeOverlayCalibLayer()
  overlayCalibrating.value = null

  // 清理地图资源
  if (map) map.remove()
  
  // 清理 ECharts 实例
  if (barChart) {
    barChart.dispose()
    barChart = null
  }
  
  // 清理所有定时器
  clearAllTimers()

  // 清理商圈人口字段加载轮询定时器（加载中切走路由时兜底，防持续泄漏）
  if (loadingTimer) {
    clearInterval(loadingTimer)
    loadingTimer = null
  }
  
  // 清理所有 AbortController
  cleanupResources.abortControllers.forEach(controller => {
    if (!controller.signal.aborted) {
      controller.abort()
    }
  })
  cleanupResources.abortControllers.clear()
  
  // 清理拖拽事件监听器（v1.13.367：三套拖拽统一走 useDraggable，各自暴露 stop）
  //   ⚠️ 只在「正在拖动时切走路由」才会真的摘到监听，其余情况是幂等的空操作。
  stopSearchPanelDrag()
  stopLegendDrag()
  stopGridLegendDrag()
  
  // 清理动态创建的 DOM 元素事件监听器
  if (completeBtnClickHandler && completeBtnElement) {
    completeBtnElement.removeEventListener('click', completeBtnClickHandler)
  }
  
  // 清理全局变量
  delete window.editMarkerExternal
  delete window.deleteMarkerExternal
  delete window.openStorePopulationDistribution
  delete window.openStoreSmartsteps
  delete window.openStoreSimilarStores
  delete window.openStoreCompetitors
  delete window.openStorePoiSearch
  delete window.handleShapefileQueryFromGlobal
  delete window.__poiSearchDebug
  delete window.clearMeasureResult
  
  shapefileProcessing = false
  
  // 清理存储的临时数据
  sessionStorage.removeItem('cityData_target')
})

// 热力图单元格样式（常住人口对比使用）
function getHeatmapCellStyle(nums, idx) {
  if (!nums || nums.length === 0) return { background: '#f5f5f5', color: '#333' }
  const validNums = nums.map(n => Math.abs(Number(n) || 0))
  const maxVal = Math.max(...validNums)
  const minVal = Math.min(...validNums)
  const range = maxVal - minVal
  if (range === 0) return { background: '#e0e0e0', color: '#333' }
  const normalized = (validNums[idx] - minVal) / range
  const r = Math.round(43 + (215 - 43) * normalized)
  const g = Math.round(131 + (25 - 131) * normalized)
  const b = Math.round(246 + (28 - 246) * normalized)
  const brightness = (r * 299 + g * 587 + b * 114) / 1000
  return { background: `rgb(${r}, ${g}, ${b})`, color: brightness > 150 ? '#333' : '#fff' }
}
</script>

<style lang="scss" scoped>
// 全局面板展开/收起过渡
:global(.panel-slide-enter-active),
:global(.panel-slide-leave-active) {
  transition: opacity 0.2s ease, max-height 0.25s ease;
  max-height: 400px;
  overflow: hidden;
}
:global(.panel-slide-enter-from),
:global(.panel-slide-leave-to) {
  opacity: 0;
  max-height: 0;
}

// 地图加载骨架屏
.map-loading-overlay {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background: #f0f2f5;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 999;
}

.map-loading-content {
  text-align: center;
}

.map-loading-spinner {
  width: 40px;
  height: 40px;
  border: 3px solid #e0e0e0;
  border-top-color: var(--brand-primary);
  border-radius: 50%;
  animation: map-loading-spin 0.8s linear infinite;
  margin: 0 auto 16px;
}

@keyframes map-loading-spin {
  to { transform: rotate(360deg); }
}

.map-loading-text {
  font-size: 14px;
  color: var(--text-secondary);
  margin-bottom: 20px;
}

.map-loading-skeleton {
  width: 240px;
  margin: 0 auto;
}

.skeleton-bar {
  height: 12px;
  background: linear-gradient(90deg, #e8e8e8 25%, #f5f5f5 50%, #e8e8e8 75%);
  background-size: 200% 100%;
  animation: skeleton-shimmer 1.5s infinite;
  border-radius: 4px;
  margin-bottom: 10px;
}

.skeleton-bar-1 { width: 80%; }
.skeleton-bar-2 { width: 60%; }
.skeleton-bar-3 { width: 70%; }

@keyframes skeleton-shimmer {
  0% { background-position: -200% 0; }
  100% { background-position: 200% 0; }
}

.map-view {
  width: 100%;
  height: 100%;
  position: relative;

  /* ===== 窄屏浮层纵向堆叠参数（v1.13.367）=====
     桌面是一横排（地址框 + 4 个面板 + 工具栏，从 right:15 排到 right:560），需要 ≥910px
     才不打架；手机上（390px）它们会互相压住、甚至左沿跑到屏幕外（拖都拖不回来）。
     窄屏改为「地址框占满一行 + 其余面板在右侧竖着排」，坐标全部由下面两个变量推导，
     避免每个组件各写一个魔法数、改一个忘一个。
     ⚠️ 收起态面板高度 ≈ 44px（header padding 10+10 + 行高 20 + 边框 2+2）⇒ 步长 50 留 6px 缝。
        改任一面板的 header padding 就必须同步调这个步长，否则会叠在一起。
     📌 变量定义在 .map-view 上（不是 :root）：子组件是它的后代，CSS 变量照常继承；
        scoped 只影响选择器匹配，不影响继承。 */
  --narrow-stack-top: 64px;   /* 地址框之下第一个（门店工具） */
  --narrow-stack-step: 50px;  /* 每个面板占的纵向步长 */
}

// 圆形内门店分析
.analysis-empty {
  padding: 20px 0;
}

.analysis-content {
  .analysis-section {
    margin-bottom: 16px;

    &:last-child {
      margin-bottom: 0;
    }

    .analysis-section-title {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 14px;
      font-weight: 600;
      color: var(--brand-primary);
      margin-bottom: 10px;
      padding-bottom: 8px;
      border-bottom: 1px solid #eee;
    }
  }
}

// 图标样式选择器
.marker-style-selector {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
  
  .style-option {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 8px 4px;
    border-radius: 6px;
    cursor: pointer;
    transition: all 0.2s;
    border: 1px solid #eee;
    
    &:hover {
      background: #f5f7fa;
      border-color: var(--brand-primary);
    }
    
    &.active {
      background: var(--el-color-primary-light-9);
      border-color: var(--brand-primary);
      color: var(--brand-primary);
    }
    
    .style-icon {
      font-size: 20px;
      margin-bottom: 4px;
    }
    
    span:last-child {
      font-size: 12px;
    }
  }
}

// SVG 图标容器样式
:deep(.custom-svg-marker) {
  background: transparent !important;
  border: none !important;
}

.custom-marker-svg {
  filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.2));
  transition: transform 0.2s;
  
  &:hover {
    transform: scale(1.1);
  }
}

.map-container {
  width: 100%;
  height: 100%;
}

.coordinate-display {
  position: absolute;
  bottom: 10px;
  left: 10px;
  background: rgba(255, 255, 255, 0.9);
  padding: 6px 12px;
  border-radius: 4px;
  font-size: 12px;
  color: #666;
  z-index: 1000;
  display: flex;
  align-items: center;

  .city-name {
    color: var(--brand-primary);
    font-weight: 500;
    display: flex;
    align-items: center;
    gap: 4px;
  }
}

.layer-switcher {
  position: absolute;
  bottom: 10px;
  right: 10px;
  background: white;
  border-radius: 6px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
  z-index: 1000;
  overflow: hidden;

  /* v1.13.543：展开后内容变高，会向上盖到右侧的缩放按钮（+/-，right:10）与「全屏地图」悬浮按钮
     （right:10，宽 ~92），被它们压住「全部隐藏」与状态文字 ⇒ 展开时整体左移避让 */
  &.is-expanded {
    right: 104px;
  }

  .layer-switcher-header {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-height: 30px;
    padding: 6px 10px;
    margin: 0;
    border: 0;
    background: transparent;
    font-family: inherit;
    line-height: 1.2;
    text-align: left;
    cursor: pointer;
    user-select: none;

    &:hover {
      background: #f5f7fb;
    }

    &:focus-visible {
      outline: 2px solid var(--brand-primary);
      outline-offset: -2px;
    }
  }

  .layer-switcher-title {
    font-size: 12px;
    color: var(--text-regular);
  }

  .layer-switcher-count {
    min-width: 16px;
    height: 16px;
    line-height: 16px;
    padding: 0 4px;
    border-radius: 8px;
    background: var(--brand-primary);
    color: #fff;
    font-size: 10px;
    text-align: center;
  }

  .layer-switcher-arrow {
    font-size: 10px;
    color: var(--text-secondary);
    transition: transform 0.2s;
    transform: rotate(-90deg);
  }

  .layer-switcher-arrow.expanded {
    transform: rotate(0deg);
  }

  .layer-options {
    display: flex;
    padding: 6px;
    border-top: 1px solid #eee;

    .layer-option {
      width: 52px;
      height: 52px;
      margin-right: 6px;
      border-radius: 4px;
      overflow: hidden;
      cursor: pointer;
      border: 2px solid transparent;
      position: relative;

      &:last-child {
        margin-right: 0;
      }

      &:hover {
        border-color: var(--brand-primary);
      }

      &.active {
        border-color: var(--brand-primary);
      }

      img {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }

      span {
        position: absolute;
        bottom: 0;
        left: 0;
        right: 0;
        background: rgba(0, 0, 0, 0.5);
        color: white;
        font-size: 10px;
        text-align: center;
        padding: 2px 0;
      }
    }
  }

  /* v1.13.542：叠加图快捷显隐（图层面板内逐条开关）；v1.13.543 改 B 方案（只列显示中 + 已隐藏折叠 + 全部隐藏/显示） */
  .layer-overlay-quick {
    padding: 4px 6px 6px;
    border-top: 1px solid #f0f2f5;
    max-height: 200px;
    overflow-y: auto;
  }

  .layer-overlay-row {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-height: 26px;
    padding: 3px 4px;
    margin: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    font-family: inherit;
    font-size: 12px;
    line-height: 1.3;
    color: var(--text-regular);
    text-align: left;
    cursor: pointer;

    &:hover {
      background: #f5f7fb;
    }

    &:focus-visible {
      outline: 2px solid var(--brand-primary);
      outline-offset: -2px;
    }

    &.is-off .layer-overlay-name,
    &.is-off .layer-overlay-eye {
      color: var(--text-secondary);
    }

    &.is-unbound {
      cursor: default;

      &:hover {
        background: transparent;
      }
    }
  }

  .layer-overlay-eye {
    flex-shrink: 0;
    width: 16px;
    height: 16px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--brand-primary);

    svg {
      display: block;
    }
  }

  .layer-overlay-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .layer-overlay-state {
    flex-shrink: 0;
    font-size: 10px;
    color: var(--text-secondary);
  }

  /* v1.13.543：标题行 + 全部隐藏/显示 + 已隐藏折叠行 + 未配准提示行 */
  .layer-overlay-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 2px 4px 4px;
  }

  .layer-overlay-head-title {
    font-size: 11px;
    font-weight: 600;
    color: var(--text-secondary);
  }

  .layer-overlay-all {
    min-height: 24px;
    padding: 2px 4px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    font-family: inherit;
    font-size: 11px;
    line-height: 1.3;
    color: var(--brand-primary);
    cursor: pointer;

    &:hover {
      background: #eef4ff;
    }

    &:disabled {
      opacity: 0.5;
      cursor: default;
      background: transparent;
    }

    &:focus-visible {
      outline: 2px solid var(--brand-primary);
      outline-offset: -2px;
    }
  }

  .layer-overlay-hidden-toggle {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    width: 100%;
    min-height: 26px;
    padding: 3px 4px;
    margin: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    font-family: inherit;
    font-size: 12px;
    line-height: 1.3;
    color: var(--text-secondary);
    text-align: left;
    cursor: pointer;

    &:hover {
      background: #f5f7fb;
    }

    &:focus-visible {
      outline: 2px solid var(--brand-primary);
      outline-offset: -2px;
    }
  }

  .layer-overlay-hidden-arrow {
    flex-shrink: 0;
    font-size: 10px;
    transition: transform 0.15s;

    &.expanded {
      transform: rotate(180deg);
    }
  }

  .layer-overlay-unbound {
    display: block;
    width: 100%;
    min-height: 26px;
    padding: 3px 4px;
    margin: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    font-family: inherit;
    font-size: 11px;
    line-height: 1.3;
    color: var(--text-secondary);
    text-align: left;
    cursor: pointer;

    &:hover {
      color: var(--brand-primary);
      background: #f5f7fb;
    }

    &:focus-visible {
      outline: 2px solid var(--brand-primary);
      outline-offset: -2px;
    }
  }
}

/* v1.13.367：删掉了 .smartsteps-float-btn（无任何模板引用，联通人口入口早已收进
   「商圈工具」面板）。留着的唯一效果是每次几何审计都报一条「右溢出 310px」的假警报。
   ⛔ 不要按这条注释把它加回来 —— 要加浮动按钮，请用 .store-tools-panel 那种竖排面板。 */

// 显示门店开关 - 样式参考地图工具箱
// 自定义缩放控件 - 在图层控制上方
.zoom-control-container {
  position: absolute;
  bottom: 110px;
  right: 10px;
  background: white;
  border-radius: 6px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
  z-index: 1001;
  overflow: hidden;
  display: flex;
  flex-direction: column;

  .zoom-in,
  .zoom-out {
    width: 32px;
    height: 32px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    font-size: 18px;
    color: #333;
    font-weight: bold;
    background: white;
    transition: background 0.2s;

    &:hover {
      background: #f5f5f5;
    }
  }

  .zoom-line {
    width: 32px;
    height: 1px;
    background: #eee;
  }
}

:deep(.custom-div-icon) {
  background: transparent;
  border: none;
}

// Shapefile 检索结果数值标签
:global(.shapefile-query-label) {
  background: transparent !important;
  border: none !important;
}

// 地图瓦片灰度效果（只针对高德地图，保留marker图标）
:deep(.gaode-gray-tiles) {
  img {
    filter: grayscale(100%) brightness(1.05);
  }
}

/* 门店检索浮层
   ⚠️ 位置（top/right）由 useDraggable 以内联 style 提供，⛔ 这里不要写 top/right 默认值：
      内联会赢，写了也白写，反而误导下一个人「CSS 里改过怎么没反应」。 */
.store-search-panel {
  position: absolute;
  width: 360px;
  max-height: 520px;
  background: #fff;
  border-radius: 12px;
  box-shadow: 0 4px 20px rgba(0,0,0,0.15);
  z-index: 1200;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* 窄屏（≤900px）：面板铺满宽度、固定在地址框之下。
   三个面板共用同一个位置状态，所以这里一次覆盖三个。
   v1.13.367 之前：width 360 + right 180 ⇒ 需要 540px 视口，390px 手机上左沿跑到
   -150px（内容被裁、拖也拖不回来）。 */
@media (max-width: 900px) {
  .store-search-panel {
    top: var(--narrow-stack-top, 64px);
    left: 8px;
    right: 8px;
    width: auto;
    /* 视口矮（横屏 390px 高）时面板要能在内部滚动，不然下半截永远够不到 */
    max-height: calc(100vh - 80px);
  }
}

.store-search-tabs {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;

  :deep(.el-tabs__header) {
    margin: 0;
    padding: 0 12px;
  }

  :deep(.el-tabs__content) {
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: column;

    .el-tab-pane {
      flex: 1;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
  }

  .store-search-filters {
    padding: 4px 12px 8px;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    border-bottom: 1px solid #f0f0f0;
  }

  .store-search-list {
    flex: 1;
    overflow-y: auto;
    padding: 0 8px 8px;
  }
}

.store-search-header {
  display: flex;
  align-items: center;
  padding: 12px 14px 10px;
  border-bottom: 1px solid #eee;
  gap: 6px;
  cursor: grab;
  user-select: none;
  /* ⚠️ 触摸必须在把手上关掉浏览器手势，否则 pointermove 会被「页面滚动」抢走而 cancel，
     表现就是「手机上按下去纹丝不动」（v1.13.367） */
  touch-action: none;
}

.store-search-title {
  flex: 1;
  font-weight: 600;
  font-size: 14px;
  color: #333;
  display: flex;
  align-items: center;
  gap: 5px;
}

.store-search-input-wrap {
  padding: 10px 12px 4px;
}

.store-search-filters {
  padding: 4px 12px 8px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  border-bottom: 1px solid #f0f0f0;
}

.store-search-list {
  flex: 1;
  overflow-y: auto;
  padding: 0 8px 8px;
}

.store-search-empty {
  text-align: center;
  color: #999;
  font-size: 13px;
  padding: 24px 0;
}

.store-search-item {
  padding: 10px 8px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.15s;
  border-bottom: 1px solid #f5f5f5;
}

.store-search-item:last-child {
  border-bottom: none;
}

.store-search-item:hover {
  background: #f0f7ff;
}

.store-search-name {
  font-weight: 500;
  font-size: 13px;
  color: #222;
  margin-bottom: 3px;
}

.store-search-sub {
  font-size: 12px;
  color: #888;
  display: flex;
  gap: 6px;
}

.store-search-sub span::after {
  content: '·';
  margin-left: 6px;
  color: #ccc;
}

.store-search-sub span:last-child::after {
  content: '';
}

.store-search-addr {
  font-size: 11px;
  color: #aaa;
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 添加门店图钉预览动画 */
.add-marker-pin-wrapper {
  animation: pin-drop 0.35s cubic-bezier(0.34, 1.56, 0.64, 1);
  transform-origin: bottom center;
  display: block;
}

@keyframes pin-drop {
  0%   { transform: translateY(-28px) scale(0.7); opacity: 0.4; }
  60%  { transform: translateY(4px) scale(1.05); opacity: 1; }
  80%  { transform: translateY(-3px) scale(0.97); }
  100% { transform: translateY(0) scale(1); opacity: 1; }
}
/* ===== 全屏切换：右下角、缩放控件「+ −」正上方（v1.13.326）=====
   🔴 必须用 absolute + bottom，**不是 fixed**：
      与 `.zoom-control-container`(bottom:110) / `.layer-switcher`(bottom:10)
      共用同一个坐标参考系（.map-view 是 relative）。顶栏收起时容器变高，
      按钮自动跟着往上走，永远贴着缩放控件；fixed 只认视口，会脱离这一列。
   ⚠️ 数值推导：缩放 bottom:110 + 高 65 + 间距 8 = **183**。
      以后改缩放控件的高度/位置，这一行要同步改，否则按钮会压住「+ −」。 */
.map-nav-toggle {
  position: absolute;
  right: 10px;
  bottom: 183px;
  z-index: 1001;          /* 与缩放同级；高于 .grid-legend(1000) */
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 34px;
  padding: 0 12px;
  font-size: 12px;
  font-weight: 600;
  font-family: inherit;
  line-height: 1;
  color: #fff;
  /* 与「地图工具箱」同一套蓝 ⇒ 视觉上是一族；在白色面板群里足够突出 */
  background: linear-gradient(135deg, var(--brand-primary) 0%, var(--el-color-primary-dark-2) 100%);
  border: none;
  border-radius: 8px;
  box-shadow: 0 4px 14px rgba(var(--el-color-primary-rgb), 0.45);
  cursor: pointer;
  white-space: nowrap;
  transition: filter 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease;
}
.map-nav-toggle:hover {
  filter: brightness(1.08);
  box-shadow: 0 6px 18px rgba(var(--el-color-primary-rgb), 0.55);
  transform: translateY(-1px);
}
.map-nav-toggle:active {
  transform: translateY(0);
  filter: brightness(0.96);
}
.map-nav-toggle:focus-visible {
  outline: 2px solid var(--brand-primary);
  outline-offset: 2px;
}
.map-nav-toggle .el-icon {
  font-size: 15px;
  flex-shrink: 0;
}

/* ===== 全显示 / 聚合（v1.13.454）：叠在全屏按钮正上方 =====
   复用 .map-nav-toggle 的配色/圆角/热区，只改纵向位置。
   ⚠️ 225 = 全屏按钮 bottom(183) + 高(34) + 间距(8)。
   ⛔ 不要用 transform 上移来代替 bottom —— 顶栏收起时容器高度变化，
      只有 absolute+bottom 才能跟着缩放控件走。 */
.map-points-toggle {
  bottom: 225px;
}
/* 全显示是"非默认、有性能代价"的状态 ⇒ 用描边式（白底蓝字）与全屏按钮区分开，
   避免两个实心蓝按钮并排让人分不清哪个是当前激活状态。 */
.map-points-toggle[aria-pressed="true"] {
  color: var(--brand-primary);
  background: #fff;
  border: 1px solid var(--brand-primary);
  box-shadow: 0 2px 10px rgba(var(--el-color-primary-rgb), 0.28);
}
.map-points-toggle[aria-pressed="true"]:hover {
  filter: none;
  background: rgba(var(--el-color-primary-rgb), 0.06);
  box-shadow: 0 4px 14px rgba(var(--el-color-primary-rgb), 0.36);
}

/* ===== 整城网格分级图例（v1.13.266）===== */
.grid-legend {
  position: absolute;
  right: 12px;
  bottom: 64px;
  z-index: 1000;
  width: 186px;
  padding: 8px 10px;
  background: #fff;
  border-radius: 8px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
  font-size: 11px;
  color: #303133;
}
.grid-legend-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 2px;
  /* v1.13.268：整条标题是拖拽把手 */
  cursor: move;
  user-select: none;
  touch-action: none;   /* 触屏拖动时不要触发页面滚动 */
}
.grid-legend-grip {
  color: #c8cbd0;
  letter-spacing: -2px;
  font-size: 11px;
  line-height: 1;
  flex-shrink: 0;
}
.grid-legend-city {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.grid-legend-close {
  margin-left: auto;
  font-style: normal;
  color: var(--text-secondary);
  cursor: pointer;
  line-height: 1;
  padding: 0 2px;
  flex-shrink: 0;
}
.grid-legend-close:hover { color: #303133; }
.grid-legend-sub {
  color: var(--text-secondary);
  margin-bottom: 6px;
}
.grid-legend-row {
  display: flex;
  align-items: center;
  gap: 6px;
  line-height: 16px;
}
.grid-legend-swatch {
  width: 14px;
  height: 10px;
  border-radius: 2px;
  flex-shrink: 0;
}
.grid-legend-range { flex: 1; }
.grid-legend-count {
  font-style: normal;
  color: #c0c4cc;
  font-size: 10px;
}
.grid-legend-note {
  margin-top: 6px;
  padding-top: 5px;
  border-top: 1px solid #f0f0f0;
  color: #b0b3b8;
  font-size: 10px;
  line-height: 1.5;
}
/* ===== 设置值域：6 行「下限 ~ 上限」（v1.13.270）===== */
.grid-breaks { width: 100%; }
.grid-breaks-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}
.grid-breaks-idx {
  width: 15px;
  height: 15px;
  line-height: 15px;
  text-align: center;
  border-radius: 3px;
  background: #fff4e6;
  color: #ff8800;
  font-size: 10px;
  font-weight: 600;
  flex-shrink: 0;
}
.grid-breaks-input { width: 96px; }
.grid-breaks-bound {
  width: 96px;
  text-align: right;
  color: #a8abb2;
  font-size: 12px;
  flex-shrink: 0;
  overflow: hidden;
}
.grid-breaks-tilde {
  color: #c0c4cc;
  font-size: 11px;
  flex-shrink: 0;
}
.grid-breaks-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
  flex-wrap: wrap;
}
.grid-breaks-err {
  color: #f56c6c;
  font-size: 11px;
  line-height: 1.4;
}
.grid-breaks-loading {
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1.4;
}

/* 设置色块下拉里的渐变小条（v1.13.269） */
.grid-scheme-opt {
  display: flex;
  align-items: center;
  gap: 8px;
  /* 右侧留出 Element Plus 选中勾的位置，否则色条会被勾压住（实测挤在一起） */
  padding-right: 20px;
}
.grid-scheme-name { flex: 1; }
.grid-scheme-bar {
  width: 66px;
  height: 10px;
  border-radius: 2px;
  border: 1px solid #ebeef5;
  flex-shrink: 0;
}
.grid-dialog-hint {
  margin: 0 0 0 88px;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.7;
}

/* ===== 常住人口分布 二选一卡片（v1.13.267）===== */
.pop-mode-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pop-mode-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid #ebeef5;
  border-radius: 10px;
  background: #fff;
  cursor: pointer;
  transition: border-color .2s, background .2s, box-shadow .2s;
}
.pop-mode-card:hover {
  border-color: #ff8800;
  background: #fff8f0;
  box-shadow: 0 2px 10px rgba(255, 136, 0, 0.15);
}
.pop-mode-card:focus-visible {
  outline: 2px solid #ff8800;
  outline-offset: 2px;
}
.pop-mode-icon {
  width: 36px;
  height: 36px;
  border-radius: 9px;
  background: #fff4e6;
  color: #ff8800;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
  flex-shrink: 0;
}
.pop-mode-title {
  font-size: 14px;
  font-weight: 600;
  color: #303133;
  transition: color .2s;
}
.pop-mode-card:hover .pop-mode-title { color: #ff8800; }
.pop-mode-sub {
  font-size: 12px;
  color: var(--text-secondary);
  margin-top: 3px;
  line-height: 1.5;
}

/* v1.13.308：常用范围列表（载入对话框） */
.cr-empty {
  padding: 18px 8px;
  text-align: center;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.7;
}
.cr-list {
  max-height: 320px;
  overflow-y: auto;
}
.cr-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid #ebeef5;
  border-radius: 4px;
  margin-bottom: 6px;
  transition: border-color .15s, background .15s;
}
.cr-item:hover {
  border-color: #c6e2ff;
  background: #f5faff;
}
.cr-main {
  flex: 1;
  min-width: 0;
  cursor: pointer;
}
.cr-name {
  font-size: 13px;
  color: #303133;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cr-meta {
  font-size: 12px;
  color: var(--text-regular);
  margin-top: 2px;
}
.cr-time {
  font-size: 11px;
  color: #a8abb2;
  margin-top: 1px;
}
.cr-del {
  flex-shrink: 0;
  background: none;
  border: 1px solid #dcdfe6;
  border-radius: 3px;
  color: var(--text-secondary);
  font-size: 11px;
  padding: 2px 7px;
  cursor: pointer;
}
.cr-del:hover {
  border-color: #f56c6c;
  color: #f56c6c;
}

/* v1.13.309：以下样式原先写在样式块**结束标签之后**，从未被 SCSS 编译 ⇒ 查询行政界信息面板、POI 选点提示、商圈竞品清单一律裸样式渲染。此处移回生效位置。 */
/* POI位置选择提示 */
.poi-pick-location-overlay {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  z-index: 1002;
  pointer-events: none;
}

.poi-pick-location-hint {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  background: rgba(var(--el-color-primary-rgb), 0.95);
  color: white;
  border-radius: 8px;
  font-size: 14px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3);
  pointer-events: auto;

  .el-icon {
    font-size: 18px;
    animation: poi-pulse 1.5s ease-in-out infinite;
  }

  span {
    flex: 1;
  }

  .el-button {
    color: white;
    padding: 2px 8px;

    &:hover {
      background: rgba(255, 255, 255, 0.2);
    }
  }
}

@keyframes poi-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.7; transform: scale(1.1); }
}

/* 查询行政界 - 结果信息 */
.district-info {
  padding: 10px 12px;
}
.district-info-header {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  margin-bottom: 6px;
}
.district-level-tag {
  font-size: 11px;
  color: #fff;
  background: #e74c3c;
  padding: 1px 6px;
  border-radius: 3px;
  margin-left: auto;
}
.district-info-meta {
  font-size: 12px;
  color: #888;
  line-height: 1.6;
  padding-left: 22px;
}
.district-actions-row {
  display: flex;
  gap: 8px;
  padding: 0 12px 10px;
}
.district-store-counts {
  padding: 6px 12px 10px;
  border-top: 1px solid #f0f0f0;
}
.district-count-row {
  display: flex;
  justify-content: space-between;
  padding: 4px 0;
  font-size: 13px;
}
.district-count-label {
  color: #666;
}
.district-count-num {
  font-weight: 600;
  color: var(--brand-primary);
}
/* v1.13.432：竞品数按品牌映射收窄后的口径说明（数字变小必须有解释） */
.scope-hint {
  font-size: 11px;
  font-weight: 400;
  color: var(--text-secondary);
  margin-left: 2px;
  cursor: help;
}
.district-count-sub {
  font-size: 12px;
  padding: 2px 0;
}
.district-count-sub .district-count-num {
  color: #666;
}
.district-error {
  padding: 10px 12px;
  color: #dc2626;
  font-size: 13px;
}

/* 商圈查询样式 */
.commerce-match-count {
  font-size: 12px;
  color: var(--text-secondary);
  margin-left: 8px;
  font-weight: normal;
}
.commerce-list {
  margin-top: 8px;
  max-height: 300px;
  overflow-y: auto;
}
.commerce-item {
  padding: 8px 0;
  border-bottom: 1px solid #f0f0f0;
  font-size: 13px;
}
.commerce-item:last-child {
  border-bottom: none;
}
.commerce-item-name {
  font-weight: 500;
  color: #303133;
}
.commerce-item-source {
  color: var(--text-secondary);
  font-size: 12px;
  margin-top: 2px;
}

/* 门店商圈图例 - 自定义可拖拽面板（参照 store-search-panel 模式） */
.store-circle-legend-panel {
  position: absolute;
  background: #fff;
  border: 1px solid #ddd;
  border-radius: 8px;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.18);
  z-index: 10000;
  min-width: 150px;
  pointer-events: auto;
}
.store-circle-legend-panel .legend-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px 4px;
  font-size: 13px;
  font-weight: 600;
  color: #333;
  cursor: move;
  user-select: none;
}
.store-circle-legend-panel .legend-panel-body {
  padding: 4px 10px 10px;
}
.store-circle-legend-panel .legend-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 0;
}
.store-circle-legend-panel .legend-color {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  flex-shrink: 0;
  border: 1px solid rgba(0,0,0,0.1);
}
.store-circle-legend-panel .legend-label {
  color: #555;
  font-size: 12px;
  line-height: 1.6;
}


/* ── 我的叠加图（v1.13.538）────────────────────────────────────────── */
.layer-switcher .layer-options .layer-option-overlay {
  background: #f3f6fb;

  .layer-option-icon {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--brand-primary);
    font-size: 22px;

    svg {
      display: block;
    }
  }

  .layer-option-badge {
    position: absolute;
    top: 1px;
    right: 1px;
    bottom: auto;
    left: auto;
    min-width: 16px;
    height: 16px;
    line-height: 16px;
    padding: 0 4px;
    border-radius: 8px;
    background: var(--brand-primary);
    color: #fff;
    font-size: 10px;
    text-align: center;
  }
}

.overlay-calib-bar {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 1100;
  width: min(820px, calc(100% - 24px));
  background: #fff;
  border: 1px solid #dbe6fb;
  border-radius: 10px;
  box-shadow: 0 6px 24px rgba(15, 35, 80, 0.18);
  padding: 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;

  .ocb-head {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .ocb-tag {
    font-size: 12px;
    font-weight: 600;
    color: #fff;
    background: var(--brand-primary);
    border-radius: 4px;
    padding: 2px 8px;
    flex-shrink: 0;
  }

  .ocb-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--text-primary);
    max-width: 220px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    margin-right: auto;
  }

  .ocb-opacity {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--text-regular);
  }

  .ocb-coords {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
  }

  .ocb-field {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--text-regular);

    .el-input-number {
      width: 118px;
    }
  }

  .ocb-hint {
    font-size: 12px;
    color: var(--text-secondary);
    line-height: 1.4;
  }
}

:deep(.overlay-calib-handle) {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #fff;
  border: 3px solid var(--brand-primary);
  box-shadow: 0 1px 4px rgba(15, 35, 80, 0.35);
  box-sizing: border-box;
}

:deep(.map-user-overlay) {
  pointer-events: none;
}

</style>
