<template>
  <div class="shopping-center-view">
    <el-tabs v-model="scActiveTab" class="sc-tabs">
      <el-tab-pane label="购物中心" name="centers">
        <div class="data-header">
      <h2>购物中心<span class="sc-version-badge" title="购物中心数据最近更新时间：2026年12月5日">2026年12月5日更新</span></h2>
      <div class="header-actions">
        <el-button type="success" @click="openShoppingCenterCompare">
          <el-icon><DataAnalysis /></el-icon>常住人口对比
        </el-button>
        <el-button v-if="userStore.isAdmin" type="primary" @click="showAddDialog">
          <el-icon><Plus /></el-icon>添加
        </el-button>
        <el-button v-if="userStore.isAdmin" @click="handleImport">
          <el-icon><Upload /></el-icon>导入
        </el-button>
        <el-button v-if="userStore.isAdmin" @click="handleExport">
          <el-icon><Download /></el-icon>导出
        </el-button>
        <el-button
          v-if="userStore.isAdmin && selectedRows.length > 0"
          type="danger"
          @click="handleBatchDelete"
        >
          <el-icon><Delete /></el-icon>批量删除({{ selectedRows.length }})
        </el-button>
        <el-button v-if="userStore.isAdmin" type="danger" plain @click="handleClearAll">
          <el-icon><Delete /></el-icon>全清除
        </el-button>
      </div>
    </div>

    <div class="filter-bar">
      <el-input
        v-model="searchKeyword"
        placeholder="搜索名称/地址/编号"
        aria-label="搜索购物中心名称、地址或编号"
        style="width: 200px"
        clearable
        @input="handleSearch"
      >
        <template #prefix>
          <el-icon><Search /></el-icon>
        </template>
      </el-input>

      <!-- v1.13.484：城市 / 区县清单太大（359 城 / 2,000+ 区县）⇒ 改成「可手动输入」：
           filterable 负责在长列表里边打边筛，allow-create 允许输入不在清单里的写法
           （如「上海」代替「上海市」），后端 city/district 走 LIKE 一并兜住 -->
      <el-select
        v-model="filterCity"
        placeholder="按城市（可输入）"
        aria-label="按城市筛选，可手动输入"
        style="width: 150px"
        clearable
        filterable
        allow-create
        default-first-option
        :reserve-keyword="false"
        @change="handleCityChange"
      >
        <el-option v-for="city in cityList" :key="city" :label="city" :value="city" />
      </el-select>

      <el-select
        v-model="filterDistrict"
        placeholder="按区县（可输入）"
        aria-label="按区县筛选，可手动输入"
        style="width: 150px"
        clearable
        filterable
        allow-create
        default-first-option
        :reserve-keyword="false"
        @change="handleDistrictChange"
      >
        <el-option v-for="d in districtList" :key="d" :label="d" :value="d" />
      </el-select>

      <!-- v1.13.480：商圈下拉的选项来自服务端 filterOptions.tradeArea（全站取前 300、带城市时按城市收窄），
           ⛔ 不要改成从 store 全量 de-dup —— 8,410 个唯一值会把这个下拉卡死
           v1.13.484：现在按「城市 + 区县」两级收窄；换城市/区县时旧商圈必须清掉（见 handleCityChange） -->
      <el-select v-model="filterTradeArea" placeholder="按商圈" aria-label="按商圈筛选" style="width: 120px" clearable filterable @change="handleSearch">
        <el-option v-for="t in tradeAreaOptions" :key="t" :label="t" :value="t" />
      </el-select>

      <el-select v-model="filterCategory" placeholder="按分类" aria-label="按分类筛选" style="width: 140px" clearable @change="handleSearch">
        <el-option v-for="c in categoryList" :key="c" :label="c" :value="c" />
      </el-select>

      <el-input-number
        v-model="filterStarsMin"
        placeholder="星级≥"
        aria-label="最低星级"
        :min="0"
        :max="5"
        :precision="1"
        :step="0.5"
        controls-position="right"
        style="width: 130px"
        clearable
        @input="handleNumericInput"
        @change="flushNumericSearch"
      />

      <el-input-number
        v-model="filterCommentsMin"
        placeholder="评论数≥"
        aria-label="最少评论数"
        :min="0"
        :step="100"
        controls-position="right"
        style="width: 140px"
        clearable
        @input="handleNumericInput"
        @change="flushNumericSearch"
      />

      <!-- v1.13.484：增量 / 面积三档筛选。手输即生效（:controls="false" 省出输入宽度）。
           🔴 增量可以输负数：看「近半年掉得最多的」就打 -100，
              故 ⛔ 不要给 growth 设 :min="0"（后端 thresholdOrNull 也只把「空」当不筛）。
           🔴 为什么用 #prefix 而不是只靠 placeholder：placeholder 在**填了值之后就消失**，
              一排「200」「20.0」谁也认不出是哪个条件（截图为证）。prefix 常显，空/满都不丢语义。
           🔴 v1.13.485：@input 走 400ms debounce 即时筛（边打边筛），@change 只做「失焦兜底 + 签名去重」。 -->
      <el-input-number
        v-model="filterGrowthMin"
        aria-label="近6月评论增量不低于"
        :controls="false"
        :value-on-clear="null"
        style="width: 136px"
        @input="handleNumericInput"
        @change="flushNumericSearch"
      >
        <template #prefix><span class="filt-prefix">近6月≥</span></template>
      </el-input-number>

      <el-input-number
        v-model="filterGrowthYearMin"
        aria-label="近1年评论增量不低于"
        :controls="false"
        :value-on-clear="null"
        style="width: 136px"
        @input="handleNumericInput"
        @change="flushNumericSearch"
      >
        <template #prefix><span class="filt-prefix">近1年≥</span></template>
      </el-input-number>

      <el-input-number
        v-model="filterAreaMin"
        aria-label="商业面积不低于（万㎡）"
        :min="0"
        :precision="1"
        :controls="false"
        :value-on-clear="null"
        style="width: 148px"
        @input="handleNumericInput"
        @change="flushNumericSearch"
      >
        <template #prefix><span class="filt-prefix">面积≥</span></template>
        <template #suffix><span class="filt-prefix">万㎡</span></template>
      </el-input-number>

      <span class="统计">共 {{ scTableTotal }} 条数据</span>
      <!-- v1.13.485：城市 / 区县「恰好等于库内名称 ⇒ 精确，否则包含」。落到包含匹配时必须说出来，
           否则用户打「兴安」看到 兴安盟 + 大兴安岭地区 会以为数据不准。 -->
      <span v-if="fuzzyFilterHint" class="filt-hint" :title="fuzzyFilterHintTitle">{{ fuzzyFilterHint }}</span>
      <el-button v-if="hasActiveFilters" type="warning" plain @click="handleClearFilters">
        <el-icon><Close /></el-icon>清除筛选
      </el-button>
    </div>

    <!-- v1.13.177 A 档：区域定名（⛔ 不用 caption，见 DataView 同名注释） -->
    <div class="data-table" role="region" aria-label="购物中心数据表">
      <el-table
        ref="tableRef"
        :data="scTableData"
        v-loading="scTableLoading"
        border
        stripe
        row-key="id"
        style="width: 100%"
        @selection-change="handleSelectionChange"
        @sort-change="handleSortChange"
      >
        <el-table-column v-if="userStore.isAdmin" type="selection" width="45" reserve-selection />
        <el-table-column prop="name" label="名称" min-width="160" show-overflow-tooltip />
        <el-table-column prop="store_category" label="分类" width="100" />
        <el-table-column prop="city" label="城市" width="88" />
        <el-table-column prop="district" label="区县" width="88" />
        <!-- v1.13.480：商圈（trade_area）是本期新增的筛选维度，19,958 行里 100% 有值 -->
        <el-table-column prop="trade_area" label="商圈" width="100" show-overflow-tooltip />
        <el-table-column prop="address" label="地址" min-width="140" show-overflow-tooltip />
        <el-table-column prop="stars" label="星级" width="76" align="center">
          <template #default="{ row }">
            <span v-if="row.stars">⭐ {{ row.stars }}</span>
            <span v-else>-</span>
          </template>
        </el-table-column>
        <el-table-column prop="comments" label="评论数" width="96" align="right" sortable="custom">
          <template #default="{ row }">
            {{ row.comments ? row.comments.toLocaleString() : '-' }}
          </template>
        </el-table-column>
        <!-- 近 6 月增量 = 当期 − 2026-06 期；两期缺一就是「无趋势数据」⇒ 显示 -，⛔ 不要算成 0 -->
        <el-table-column prop="growth" label="近6月增量" width="116" align="right" sortable="custom">
          <template #default="{ row }">
            <span v-if="rowGrowth(row) === null" style="color: var(--text-secondary)">-</span>
            <span v-else :style="{ color: growthColor(rowGrowth(row)), fontWeight: rowGrowth(row) > 0 ? '600' : 'normal' }">
              {{ formatGrowth(rowGrowth(row)) }}
            </span>
          </template>
        </el-table-column>
        <!-- v1.13.484：近 1 年增量 = 当期 − 2025-12 期。与「近6月」共用同一套缺值语义（null ⇒ -） -->
        <el-table-column prop="growth1y" label="近1年增量" width="116" align="right" sortable="custom">
          <template #default="{ row }">
            <span v-if="rowGrowthYear(row) === null" style="color: var(--text-secondary)">-</span>
            <span v-else :style="{ color: growthColor(rowGrowthYear(row)), fontWeight: rowGrowthYear(row) > 0 ? '600' : 'normal' }">
              {{ formatGrowth(rowGrowthYear(row)) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column prop="open_time" label="开业" width="106" sortable="custom">
          <template #default="{ row }">
            <span v-if="row.open_time">{{ row.open_time }}</span>
            <span v-else style="color: var(--text-secondary)">-</span>
          </template>
        </el-table-column>
        <el-table-column prop="area_wan" label="面积(万㎡)" width="120" align="right" sortable="custom">
          <template #default="{ row }">
            <span v-if="row.area_wan">{{ row.area_wan }}</span>
            <span v-else style="color: var(--text-secondary)">-</span>
          </template>
        </el-table-column>
        <el-table-column prop="floor" label="楼层" width="110" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.floor">{{ row.floor }}</span>
            <span v-else style="color: var(--text-secondary)">-</span>
          </template>
        </el-table-column>
        <el-table-column prop="rank_info" label="榜单" min-width="120" show-overflow-tooltip />
        <el-table-column label="操作" :width="userStore.isAdmin ? 150 : 90" fixed="right">
          <template #default="{ row }">
            <el-button type="primary" link @click="openDetail(row)" title="查看详情" aria-label="查看购物中心详情与评论趋势">
              <el-icon><View /></el-icon>
            </el-button>
            <!-- v1.13.177 A 档：此前 3 个按钮零可访问名 -->
            <template v-if="userStore.isAdmin">
              <el-button type="primary" link @click="handleEdit(row)" title="编辑" aria-label="编辑购物中心">
                <el-icon><Edit /></el-icon>
              </el-button>
              <el-button type="danger" link @click="handleDelete(row)" title="删除" aria-label="删除购物中心">
                <el-icon><Delete /></el-icon>
              </el-button>
            </template>
            <el-button type="success" link @click="handleLocate(row)" title="在地图中定位" aria-label="在地图中定位该购物中心">
              <el-icon><Location /></el-icon>
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <div class="pagination-container">
      <el-pagination
        v-model:current-page="currentPage"
        v-model:page-size="pageSize"
        :total="scTableTotal"
        :page-sizes="[10, 20, 50, 100]"
        layout="total, sizes, prev, pager, next, jumper"
        @current-change="loadShoppingCenterTable"
        @size-change="loadShoppingCenterTable"
      />
    </div>

    <!-- 添加/编辑对话框 -->
    <el-dialog v-model="dialogVisible" :title="isEdit ? '编辑购物中心' : '添加购物中心'" width="680px">
      <el-form ref="formRef" :model="form" :rules="rules" label-width="80px">
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="编号" prop="store_code">
              <el-input v-model="form.store_code" placeholder="如: SC001" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="名称" prop="name">
              <el-input v-model="form.name" placeholder="购物中心名称" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="分类" prop="store_category">
              <el-select v-model="form.store_category" placeholder="请选择" style="width: 100%" allow-create filterable>
                <el-option v-for="c in storeCategoryOptions" :key="c" :label="c" :value="c" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="状态" prop="status">
              <el-select v-model="form.status" placeholder="请选择" style="width: 100%">
                <el-option v-for="s in statusList" :key="s" :label="s" :value="s" />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-divider content-position="left">地址信息</el-divider>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="城市" prop="city">
              <el-input v-model="form.city" placeholder="如: 北京市" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="区县" prop="district">
              <el-input v-model="form.district" placeholder="如: 朝阳区" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="地址" prop="address">
          <el-input v-model="form.address" placeholder="详细地址" />
        </el-form-item>
        <!-- v1.13.481：商圈 + 楼层。商圈是 19,958 行里填充率 100% 的筛选维度（下拉前 300），
             这里不设下拉：全站 8,410 个取值，输入比选更快；填错只会影响这一条的筛选归属。 -->
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="商圈" prop="trade_area">
              <el-input v-model="form.trade_area" placeholder="如: 青年路（留空=暂无）" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="楼层" prop="floor">
              <el-input v-model="form.floor" placeholder="如: -1层至5层（留空=暂无）" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="纬度" prop="latitude">
              <el-input-number v-model="form.latitude" :precision="6" :step="0.001" :min="-90" :max="90" style="width: 100%" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="经度" prop="longitude">
              <el-input-number v-model="form.longitude" :precision="6" :step="0.001" :min="-180" :max="180" style="width: 100%" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-divider content-position="left">附加信息</el-divider>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="星级" prop="stars">
              <el-input-number v-model="form.stars" :precision="1" :step="0.5" :min="0" :max="5" style="width: 100%" placeholder="0~5" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="评论数" prop="comments">
              <el-input-number v-model="form.comments" :precision="0" :min="0" style="width: 100%" placeholder="评论数量" />
            </el-form-item>
          </el-col>
        </el-row>
        <!-- v1.13.481：开业时间 / 商业面积（万㎡）。⛔ 面积单位不是 ㎡：
             江南环球港 38、长沙 IFS 24.6 已用官方口径交叉验证，填 380000 会变成 38 万×万㎡。 -->
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="开业" prop="open_time">
              <el-date-picker v-model="form.open_time" type="date" value-format="YYYY-MM-DD"
                placeholder="留空 = 暂无" style="width: 100%" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="面积" prop="area_wan">
              <el-input-number v-model="form.area_wan" :precision="2" :min="0" :controls="false"
                :value-on-clear="null" placeholder="单位: 万㎡" style="width: 100%" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="榜单" prop="rank_info">
          <el-input v-model="form.rank_info" type="textarea" :rows="2" placeholder="如: 大众点评必吃榜、米其林推荐等" />
        </el-form-item>
        <!-- v1.13.481：三期历史评论（评论活跃度趋势）。缺值走 null ⇒ 详情抽屉/列表显示「-」，
             ⛔ 不要折成 0，否则「无数据」会被读成「评论为零」。
             🔴 布局用**一个 form-item 包三格 + 每格上方小标题**：3 个独立 el-form-item（span=8）时，
             标签列宽仍取全表单的 80px，左缘会比其它字段多缩进一个 gutter（截图实测错位），
             与「表单标签统一右对齐」的版式冲突。三格各自 aria-label 保证可访问名。 -->
        <el-form-item label="历史评论">
          <div class="sc-trend-row">
            <div class="sc-trend-cell">
              <span class="sc-trend-cap">2026-06</span>
              <el-input-number v-model="form.comments_202606" :precision="0" :min="0" :controls="false"
                :value-on-clear="null" placeholder="--" aria-label="2026年6月评论数" style="width: 100%" />
            </div>
            <div class="sc-trend-cell">
              <span class="sc-trend-cap">2025-12</span>
              <el-input-number v-model="form.comments_202512" :precision="0" :min="0" :controls="false"
                :value-on-clear="null" placeholder="--" aria-label="2025年12月评论数" style="width: 100%" />
            </div>
            <div class="sc-trend-cell">
              <span class="sc-trend-cap">2025-06</span>
              <el-input-number v-model="form.comments_202506" :precision="0" :min="0" :controls="false"
                :value-on-clear="null" placeholder="--" aria-label="2025年6月评论数" style="width: 100%" />
            </div>
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="handleSave">确定</el-button>
      </template>
    </el-dialog>

    <!-- 导入对话框 -->
    <el-dialog v-model="importDialogVisible" title="导入购物中心数据" width="560px">
      <div class="import-tips">
        <p>请上传 CSV 文件（UTF-8），列为系统字段名即可，同时兼容中文表头：</p>
        <ul class="import-fields">
          <li><b>store_code</b> 编号 · <b>name</b> 名称（必填）</li>
          <li><b>store_category</b> 分类 · <b>city</b> 城市 · <b>district</b> 区县</li>
          <li><b>trade_area</b> 商圈 · <b>address</b> 地址</li>
          <li><b>stars</b> 星级 · <b>comments</b> 当期评论数</li>
          <li><b>comments_202606</b> / <b>comments_202512</b> / <b>comments_202506</b> 历史三期评论数</li>
          <li><b>open_time</b> 开业时间 · <b>area_wan</b> 商业面积（<b>万㎡</b>）· <b>floor</b> 楼层区间</li>
          <li><b>rank_info</b> 榜单 · <b>latitude</b> 纬度（必填）· <b>longitude</b> 经度（必填）</li>
        </ul>
        <el-link type="primary" @click="downloadTemplate">下载模板</el-link>
      </div>
      <el-upload ref="uploadRef" :auto-upload="false" :limit="1" accept=".csv" :on-change="handleFileChange" drag>
        <el-icon class="el-icon--upload"><Upload /></el-icon>
        <div class="el-upload__text">将文件拖到此处，或<em>点击上传</em></div>
      </el-upload>
      <!-- v1.13.480：默认「追加」（老 /import 语义，不动现有数据）；
           勾选后走 /import-replace：事务内备份旧表 → 清空 → 全量写入 -->
      <el-checkbox v-model="importReplaceAll" class="import-replace-toggle">
        替换全部数据（先清空现有 {{ scTableTotal }} 条，服务端同事务留一份备份表）
      </el-checkbox>
      <el-alert v-if="importReplaceAll" type="warning" :closable="false" show-icon style="margin-top: 8px">
        <template #title>替换不可在页面上撤销：旧数据只会留在一张备份表里，需要恢复得走接口或找管理员</template>
      </el-alert>
      <el-progress v-if="importing" :percentage="importProgress" :stroke-width="16" style="margin: 16px 0" :status="importProgress >= 100 ? 'success' : undefined" />
      <template #footer>
        <el-button @click="importDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="importing" @click="handleImportConfirm">
          {{ importReplaceAll ? '替换导入' : '确定导入' }}
        </el-button>
      </template>
    </el-dialog>

    <!-- 详情抽屉（v1.13.480）：全字段 + 四期评论趋势 -->
    <el-drawer
      v-model="detailVisible"
      :title="detailRow ? detailRow.name : '购物中心详情'"
      size="560px"
      @opened="renderDetailChart"
    >
      <div v-if="detailRow" class="sc-detail">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="编号">{{ detailRow.store_code || '-' }}</el-descriptions-item>
          <el-descriptions-item label="分类">{{ detailRow.store_category || '-' }}</el-descriptions-item>
          <el-descriptions-item label="城市">{{ detailRow.city || '-' }}</el-descriptions-item>
          <el-descriptions-item label="区县">{{ detailRow.district || '-' }}</el-descriptions-item>
          <el-descriptions-item label="商圈">{{ detailRow.trade_area || '-' }}</el-descriptions-item>
          <el-descriptions-item label="星级">{{ detailRow.stars || '-' }}</el-descriptions-item>
          <el-descriptions-item label="地址" :span="2">{{ detailRow.address || '-' }}</el-descriptions-item>
          <el-descriptions-item label="开业">{{ detailRow.open_time || '-' }}</el-descriptions-item>
          <el-descriptions-item label="面积">{{ detailRow.area_wan ? detailRow.area_wan + ' 万㎡' : '-' }}</el-descriptions-item>
          <el-descriptions-item label="楼层" :span="2">{{ detailRow.floor || '-' }}</el-descriptions-item>
          <el-descriptions-item label="榜单" :span="2">{{ detailRow.rank_info || '-' }}</el-descriptions-item>
        </el-descriptions>

        <div class="sc-detail-chart-head">
          <span>评论数趋势</span>
          <span v-if="detailGrowthText" class="sc-detail-growth">{{ detailGrowthText }}</span>
          <el-button size="small" text :disabled="!hasTrendData" @click="exportDetailChart">
            <el-icon><Download /></el-icon> 导出图片
          </el-button>
        </div>
        <!-- ⚠️ 容器必须始终在 DOM 里（v-show 而非 v-if）：抽屉动画期间尺寸从 0 变正，
             靠 ResizeObserver + canRender 补画；v-if 会在动画中点掉容器 -->
        <div v-show="hasTrendData" ref="detailChartRef" style="width: 100%; height: 260px"></div>
        <el-empty v-if="!hasTrendData" description="四期评论数不完整，无法生成趋势" :image-size="80" />
      </div>
    </el-drawer>

    <!-- 人口对比对话框 -->
    <el-dialog v-model="compareVisible" title="商场常住人口对比" width="900px" draggable :show-close="true">
      <div v-if="compareStep === 1">
        <el-form label-width="100px" style="margin-bottom: 16px;">
          <el-form-item label="分析半径">
            <el-input-number v-model="compareRadius" :min="0.5" :max="10" :step="0.5" />
            <span style="margin-left: 8px;">公里</span>
          </el-form-item>
        </el-form>
        <el-alert type="info" :closable="false" style="margin-bottom: 12px">
          <template #title>请选择 2-5 家购物中心进行人口对比分析</template>
        </el-alert>
        <div style="display: flex; gap: 16px; margin-bottom: 16px;">
          <el-input v-model="compareSearchKeyword" placeholder="输入购物中心名称搜索" style="width: 300px;" clearable>
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
        </div>
        <div v-show="compareSelectedList.length > 0" style="margin-bottom: 12px;">
          <div style="font-size: 12px; color: #666; margin-bottom: 6px;">已选择 ({{ compareSelectedList.length }}/5)：</div>
          <el-tag v-for="s in compareSelectedList" :key="s.id" closable @close="removeCompareItem(s)" style="margin-right: 8px; margin-bottom: 4px;">
            {{ s.name }}
          </el-tag>
        </div>
        <div style="max-height: 280px; overflow-y: auto; border: 1px solid #ebeef5; border-radius: 4px;">
          <div v-for="item in filteredCompareList" :key="item.id"
            style="display: flex; align-items: center; padding: 8px 12px; border-bottom: 1px solid #ebeef5; cursor: pointer;"
            :style="{ background: compareSelectedList.some(s => s.id === item.id) ? 'var(--el-color-primary-light-9)' : 'white' }"
            @click="toggleCompareItem(item)">
            <el-button :type="compareSelectedList.some(s => s.id === item.id) ? 'primary' : 'default'" size="small" style="margin-right: 12px;" @click.stop="toggleCompareItem(item)">
              {{ compareSelectedList.some(s => s.id === item.id) ? '已选' : '选择' }}
            </el-button>
            <div style="flex: 1;">
              <div style="font-weight: 500;">{{ item.name }}</div>
              <div style="font-size: 12px; color: #999;">{{ item.city }} {{ item.district }} | {{ item.store_category || '-' }}</div>
            </div>
          </div>
        </div>
        <div style="margin-top: 8px; font-size: 12px; color: #999;">共 {{ filteredCompareList.length }} 家购物中心</div>
      </div>

      <div v-if="compareStep === 2" style="max-height: 600px; overflow-y: auto;">
        <div v-if="compareResults.length === 2" style="display: flex; gap: 16px; margin-bottom: 16px;">
          <div style="flex: 1;">
            <el-table :data="compareTableData" border stripe size="small" max-height="400">
              <el-table-column prop="field" label="字段" width="120" fixed />
              <el-table-column v-for="(r, idx) in compareResults" :key="r.id" :label="r.name" align="right">
                <template #default="{ row }">
                  <span :style="{ color: row.maxIndex === idx ? '#f56c6c' : '#333', fontWeight: row.maxIndex === idx ? 'bold' : 'normal' }">
                    {{ row.values[idx] }}
                  </span>
                  <span v-if="row.diffs[idx]" style="color: var(--text-secondary); font-size: 11px; margin-left: 4px;">{{ row.diffs[idx] }}</span>
                </template>
              </el-table-column>
            </el-table>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;">
            <span style="font-size:13px;color:var(--text-secondary);">对比柱状图</span>
            <el-button size="small" text @click="exportCompareChart">
              <el-icon><Download /></el-icon> 导出图片
            </el-button>
          </div>
          <div style="width: 450px; height: 400px;" ref="chartRef"></div>
        </div>
        <div v-else style="margin-bottom: 16px;">
          <div style="display: flex; gap: 16px;">
            <div style="flex: 1;">
              <el-table :data="compareTableData" border stripe size="small" max-height="400">
                <el-table-column prop="field" label="字段" width="120" fixed />
                <el-table-column v-for="(r, idx) in compareResults" :key="r.id" :label="r.name" align="center">
                  <template #default="{ row }">
                    <div :style="getHeatmapCellStyle(row.nums, idx)" style="padding: 4px 8px; border-radius: 4px; font-weight: 500;">
                      {{ row.values[idx] }}
                    </div>
                  </template>
                </el-table-column>
              </el-table>
            </div>
            <div style="width: 120px; padding: 20px 10px;">
              <div style="font-size: 12px; color: #666; margin-bottom: 8px; text-align: center;">数值大小</div>
              <div style="width: 100%; height: 200px; border-radius: 4px; overflow: hidden; background: linear-gradient(to bottom, #d7191c, #fdae61, #ffffbf, #abdda4, #2b83f6);"></div>
              <div style="display: flex; justify-content: space-between; font-size: 11px; color: #666; margin-top: 4px;"><span>高</span><span>低</span></div>
            </div>
          </div>
        </div>
      </div>

      <template #footer>
        <el-button @click="compareVisible = false">关闭</el-button>
        <el-button v-if="compareStep === 1" type="primary" :disabled="compareSelectedList.length < 2" :loading="compareLoading" @click="startCompare">开始分析</el-button>
        <el-button v-if="compareStep === 2" @click="compareStep = 1">重新选择</el-button>
      </template>
    </el-dialog>
      </el-tab-pane>
      <el-tab-pane name="tenants">
        <template #label>
          <span class="sc-tab-label">商场餐饮商户<el-tag
            class="sc-beta-tag"
            type="warning"
            size="small"
            effect="plain"
            disable-transitions
            title="该功能仍在测试中，数据与交互可能调整"
          >BETA</el-tag></span>
        </template>
        <div class="data-header">
          <h2>商场餐饮商户</h2>
          <div class="header-actions">
            <div style="display:flex;gap:8px;align-items:center">
            <el-button type="success" @click="openTenantCompare"><el-icon><DataAnalysis /></el-icon>商场商户对比</el-button>
            <el-upload
              v-if="userStore.isAdmin"
              accept=".csv"
              :show-file-list="false"
              :http-request="handleTenantUpload"
            >
              <!-- A 档（v1.13.356）：内层改纯 span（原 <el-button :loading> ⇒ 嵌套交互）。
                   loading 态用 EP 自带的 .is-loading 旋转图标复刻，视觉与原按钮一致 -->
              <span class="upload-trigger is-primary">
                <el-icon v-if="tenantImporting" class="is-loading"><Loading /></el-icon>
                <el-icon v-else><Upload /></el-icon>{{ tenantImporting ? '导入中...' : '导入CSV' }}
              </span>
            </el-upload>
            <el-button v-if="userStore.isAdmin" type="danger" @click="handleClearAllTenants"><el-icon><Delete /></el-icon>全清除</el-button>
            <span v-if="tenantImportProgress > 0 && tenantImporting" style="font-size:12px;color:var(--text-secondary)">{{ tenantImportProgress }}%</span>
            </div>
          </div>
        </div>
        <div class="filter-bar">
          <el-select v-model="tenantFilterMallId" placeholder="按商场" aria-label="按商场筛选（商户列表）" style="width:200px" clearable filterable>
            <el-option v-for="m in tenantMallOptions" :key="m.id" :label="`${m.label}（${m.count}）`" :value="m.id" />
          </el-select>
          <el-input v-model="tenantKeyword" placeholder="搜索商场/商户名称" aria-label="搜索商场或商户名称" style="width:200px" clearable>
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
          <el-select v-model="tenantFilterCity" placeholder="按城市" aria-label="按城市筛选（商户列表）" style="width:120px" clearable>
            <el-option v-for="c in tenantCityOptions" :key="c" :label="c" :value="c" />
          </el-select>
          <el-select v-model="tenantFilterDistrict" placeholder="按区县" aria-label="按区县筛选（商户列表）" style="width:120px" clearable>
            <el-option v-for="d in tenantDistrictOptions" :key="d" :label="d" :value="d" />
          </el-select>
          <el-select v-model="tenantFilterBizCircle" placeholder="按商圈" aria-label="按商圈筛选（商户列表）" style="width:120px" clearable>
            <el-option v-for="b in tenantBizCircleOptions" :key="b" :label="b" :value="b" />
          </el-select>
          <el-select v-model="tenantFilterType" placeholder="按类型" aria-label="按类型筛选（商户列表）" style="width:120px" clearable>
            <el-option v-for="t in tenantTypeOptions" :key="t" :label="t" :value="t" />
          </el-select>
          <el-select v-model="tenantFilterClassification" placeholder="按归类" aria-label="按归类筛选（商户列表）" style="width:120px" clearable>
            <el-option v-for="c in tenantClassificationOptions" :key="c" :label="c" :value="c" />
          </el-select>
          <span class="统计">共 {{ tenantMallCount }} 家商场 ｜ {{ tenantTotal }} 家商户</span>
          <el-button v-if="hasTenantFilter" type="warning" plain @click="clearTenantFilters"><el-icon><Close /></el-icon>清除筛选</el-button>
        </div>
        <div class="data-table">
          <el-table :data="tenantData" stripe border size="small" style="width:100%" v-loading="tenantLoading" @sort-change="onTenantSort">
            <el-table-column prop="商场名称" label="商场" min-width="120" sortable="custom" />
            <el-table-column prop="商户名称" label="商户" min-width="200" />
            <el-table-column prop="商户类型" label="类型" min-width="80" />
            <el-table-column prop="归类" label="归类" min-width="60" />
            <el-table-column prop="所在楼层" label="楼层" min-width="80" />
            <el-table-column prop="评论数" label="评论数" min-width="60" align="right" />
            <el-table-column prop="星级" label="星级" min-width="50" align="right" />
            <el-table-column prop="价格" label="价格" min-width="50" align="right" />
            <el-table-column prop="城市" label="城市" min-width="50" />
            <el-table-column prop="区县" label="区县" min-width="70" />
            <el-table-column prop="商圈" label="商圈" min-width="80" />
            <el-table-column prop="地址" label="地址" min-width="260" />
            <el-table-column prop="数据出处" label="数据源" min-width="50" />
            <el-table-column prop="数据年月" label="数据年月" min-width="60" />
          </el-table>
        </div>
        <div class="pagination-container" v-if="tenantTotal > 0">
          <el-pagination
            v-model:current-page="tenantCurrentPage"
            v-model:page-size="tenantPageSize"
            :total="tenantTotal"
            :page-sizes="[10, 20, 50, 100]"
            layout="total, sizes, prev, pager, next, jumper"
            @current-change="loadTenants"
            @size-change="loadTenants"
          />
        </div>
        <div v-if="tenantData.length === 0" style="text-align:center;padding:40px;color:var(--text-secondary)">暂无数据</div>

    <!-- 商场商户对比对话框 -->
    <el-dialog v-model="tcVisible" title="商场商户对比" width="900px" draggable :show-close="true">
      <div v-if="tcStep === 1">
        <!-- 选择商场 -->
        <el-input v-model="tcSearchKeyword" placeholder="搜索商场名称" style="width:300px" clearable />
        <div v-show="tcSelectedList.length > 0" style="margin-bottom:12px">
          <div style="font-size:12px;color:#666;margin-bottom:6px">已选择 ({{ tcSelectedList.length }}/5)：</div>
          <el-tag v-for="id in tcSelectedList" :key="id" closable @close="tcRemoveItem(id)" style="margin-right:8px;margin-bottom:4px">{{ tcMallLabel(id) }}</el-tag>
        </div>
        <div style="max-height:350px;overflow-y:auto;border:1px solid #ebeef5;border-radius:4px;padding:8px">
          <!-- v1.13.483：按 mallId 选（⛔ 按名称：同名跨城的「宝龙广场」会被合并成一家） -->
          <div v-for="m in tcFilteredMallList" :key="m.id"
            :style="{ display:'flex', alignItems:'center', padding:'6px 8px', cursor:'pointer', borderBottom:'1px solid #f5f5f5', background: tcSelectedList.includes(m.id) ? 'var(--el-color-primary-light-9)' : 'white' }"
            @click="tcToggleItem(m.id)">
            <el-button :type="tcSelectedList.includes(m.id) ? 'primary' : 'default'" size="small" style="margin-right:12px">
              {{ tcSelectedList.includes(m.id) ? '已选' : '选择' }}
            </el-button>
            <span>{{ m.label }}</span>
            <span style="margin-left:auto;font-size:12px;color:var(--text-secondary)">{{ m.count }} 家商户</span>
          </div>
          <div v-if="tcFilteredMallList.length === 0" style="text-align:center;padding:20px;color:var(--text-secondary)">未找到匹配的商场</div>
        </div>
        <!-- 选择类型 -->
        <div style="margin-top:16px">
          <div style="font-size:13px;color:#666;margin-bottom:8px">选择对比分类（勾选后只对比这些分类，不选则对比全部）</div>
          <el-select v-model="tcSelectedTypes" multiple placeholder="选择分类" style="width:100%" collapse-tags collapse-tags-tooltip :max-collapse-tags="5">
            <el-option v-for="t in tcClassificationOptions" :key="t" :label="t" :value="t" />
          </el-select>
        </div>
      </div>
      <div v-if="tcStep === 2">
        <el-table :data="tcTransposedData" border stripe size="small" style="width:100%" :header-cell-style="{ background: '#f0f5ff', color: '#303133', fontWeight: 600 }">
          <el-table-column prop="分类" label="分类" min-width="120" />
          <el-table-column v-for="id in tcSelectedList" :key="id" :label="tcMallLabel(id)" align="right" min-width="100">
            <template #default="{ row }">
              <span :style="row[id] === row._max ? 'color:#e74c3c;font-weight:700' : ''">{{ row[id] }}</span>
            </template>
          </el-table-column>
        </el-table>
        <div style="margin-top:16px">
          <div style="font-size:13px;color:#666;margin-bottom:8px">分类占比饼图：</div>
          <el-select v-model="tcChartMall" placeholder="选择商场查看分类占比" style="width:300px">
            <el-option v-for="id in tcSelectedList" :key="id" :label="tcMallLabel(id)" :value="id" />
          </el-select>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span style="font-weight:600;font-size:14px;">商户类型分布</span>
          <el-button size="small" text @click="exportTenantChart">
            <el-icon><Download /></el-icon> 导出图片
          </el-button>
        </div>
        <div ref="tcChartRef" style="width:100%;height:350px;margin-top:12px"></div>
      </div>
      <template #footer>
        <el-button @click="tcVisible = false">关闭</el-button>
        <el-button v-if="tcStep === 2" @click="tcStep = 1">重新选择</el-button>
        <el-button v-if="tcStep === 1" type="primary" :disabled="tcSelectedList.length < 2" :loading="tcLoading" @click="tcStartCompare">开始对比</el-button>
      </template>
    </el-dialog>
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Plus, Upload, Loading, Download, Search, Edit, Delete, Location, Close, DataAnalysis, WarningFilled, View } from '@element-plus/icons-vue'
import { useShoppingCenterStore } from '@/stores/shoppingCenterStore'
import { useUserStore } from '@/stores/user'
import { formatNumber } from '@/utils/populationStats'
import { commentGrowth, formatGrowth, growthColor } from '@/utils/commentGrowth'
import echarts from '@/utils/echarts'
import { exportChartImage } from '@/utils/chartExport'

const userStore = useUserStore()
const store = useShoppingCenterStore()
const router = useRouter()
// 统一鉴权请求头（mall-tenants 等接口后端已要求 JWT）
const scAuthHeaders = (isJson = false) => {
  const token = userStore.token
  const headers = token ? { 'Authorization': `Bearer ${token}` } : {}
  if (isJson) headers['Content-Type'] = 'application/json'
  return headers
}
const scActiveTab = ref('centers')
const tenantData = ref([])
const tenantTotal = ref(0)
const tenantMallCount = ref(0)
const tenantKeyword = ref('')
// v1.13.483：按商场精确筛选（mallId = 购物中心 store_code；⛔ 按名称会撞同名商场）
const tenantFilterMallId = ref('')
const tenantFilterCity = ref('')
const tenantFilterDistrict = ref('')
const tenantFilterBizCircle = ref('')
const tenantFilterType = ref('')
const tenantFilterClassification = ref('')
const tenantSortBy = ref('')
const tenantSortOrder = ref('')
const tenantCurrentPage = ref(1)
const tenantPageSize = ref(20)
const tenantLoading = ref(false)
const tenantImporting = ref(false)
const tenantImportProgress = ref(0)

// 商户筛选下拉选项（从服务端返回）
const tenantCityOptions = ref([])
const tenantDistrictOptions = ref([])
const tenantBizCircleOptions = ref([])
const tenantTypeOptions = ref([])
const tenantClassificationOptions = ref([])
// 商场下拉（带 id / 商户数，来自 /options，打开 Tab 时拉一次）
const tenantMallOptions = ref([])

// 是否有激活的筛选条件
const hasTenantFilter = computed(() =>
  tenantKeyword.value || tenantFilterMallId.value || tenantFilterCity.value || tenantFilterDistrict.value ||
  tenantFilterBizCircle.value || tenantFilterType.value || tenantFilterClassification.value
)

const storeCategoryOptions = ['购物中心', '百货商场', '奥特莱斯', '社区商业', '街边商业', '专业市场']
const statusList = ['正常', '关注', '暂停', '关闭']

const searchKeyword = ref('')
const filterCity = ref('')
const filterDistrict = ref('')
const filterCategory = ref('')
const filterTradeArea = ref('')
const tradeAreaOptions = ref([])   // 服务端 filterOptions.tradeArea（前 300 / 当前城市）
const filterStarsMin = ref('')  // 最小星级筛选
const filterCommentsMin = ref('')  // 最小评论数筛选
// v1.13.484：增量 / 面积三档（≥ 语义，手输）。
// 🔴 初值用 null 而不是 ''：el-input-number 的模型约定是「数字或 null」，
//   且 0 是**合法阈值**（「近6月增量≥0」= 只看没掉的），所以判空⛔ 不能用 `!value`。
const filterGrowthMin = ref(null)      // 近 6 月增量 ≥
const filterGrowthYearMin = ref(null)  // 近 1 年增量 ≥
const filterAreaMin = ref(null)        // 面积 ≥（万㎡）
const currentPage = ref(1)
const pageSize = ref(20)
// v1.13.480：表格排序走服务端（19,958 行不能在前端排）。白名单在后端 SORTABLE 里。
const scSortBy = ref('')
const scSortOrder = ref('')

const syncFiltersToStore = () => {
  store.setFilters({
    searchKeyword: searchKeyword.value,
    filterCity: filterCity.value,
    filterDistrict: filterDistrict.value,
    filterCategory: filterCategory.value,
    filterStarsMin: filterStarsMin.value,
    filterCommentsMin: filterCommentsMin.value
  })
  // 同步筛选结果到 visibleIds，用于地图图层联动
  // 🔴 v1.13.481：筛出 0 条时必须传**空数组**，不能传 null —— MapView 侧语义是
  //   「null = 未筛选（显示全部）、[] = 0 条」，传 null 会让「筛不到任何商场」变成
  //   「地图上 19,958 个点全亮」，与表格的 0 条完全矛盾。
  const filteredIds = filteredList.value.map(item => item.id)
  store.setVisibleIds(filteredIds)
}

/** 近 6 月评论增量：两期任一为空都算「无趋势数据」⇒ null（⛔ 不要回落成 0，那会读成「停滞」） */
const rowGrowth = (row) => commentGrowth(row, '6m')
/** 近 1 年评论增量（当期 − 2025-12 期），缺值语义同上 */
const rowGrowthYear = (row) => commentGrowth(row, '1y')

const handleSortChange = ({ prop, order }) => {
  // 'growth' 不是数据库列，由后端 SORTABLE 翻成 (comments - comments_202606)
  scSortBy.value = order ? prop : ''
  scSortOrder.value = order === 'ascending' ? 'asc' : order === 'descending' ? 'desc' : ''
  currentPage.value = 1
  loadShoppingCenterTable()
}

const dialogVisible = ref(false)
const importDialogVisible = ref(false)
const isEdit = ref(false)
const saving = ref(false)
const importing = ref(false)
const importProgress = ref(0)
const importReplaceAll = ref(false)  // v1.13.480：勾选后才走 /import-replace
const editingId = ref(null)
const uploadRef = ref(null)
const uploadFile = ref(null)
const tableRef = ref(null)
const selectedRows = ref([])

const formRef = ref(null)
// v1.13.481：补齐 202612 期 7 个新字段 —— 479 只做了「导入 + 列表 + 详情」，
// 编辑弹窗还是老 12 列，管理员改不了商圈/开业/面积/楼层/三期评论。
// ⚠️ 三期评论与面积缺值是 **null 而不是 0**（0 会被读成「评论为零 / 面积为零」）。
const form = reactive({
  store_code: '', name: '', store_category: '', status: '正常',
  city: '', district: '', trade_area: '', address: '',
  stars: 0, comments: 0, rank_info: '',
  open_time: '', area_wan: null, floor: '',
  comments_202606: null, comments_202512: null, comments_202506: null,
  latitude: 39.9042, longitude: 116.4074
})

const rules = {
  name: [{ required: true, message: '请输入名称', trigger: 'blur' }],
  latitude: [{ required: true, message: '请输入纬度', trigger: 'blur' }],
  longitude: [{ required: true, message: '请输入经度', trigger: 'blur' }]
}

const cityList = computed(() => [...new Set(store.shoppingCenters.map(s => s.city).filter(Boolean))].sort())
// v1.13.484：城市已改「可手动输入」⇒ 区县清单按「包含」收窄（打「上海」也要出「闵行区」等）
const districtList = computed(() => {
  const city = (filterCity.value || '').trim()
  return [...new Set(store.shoppingCenters
    .filter(s => !city || (s.city || '').includes(city))
    .map(s => s.district).filter(Boolean))].sort()
})

// 🔴🔴 v1.13.484：城市 / 区县 / 商圈改成**显式级联**，不再靠 watch。
//   为什么：`@change` 与 watch(pre) 在同一 tick 里的执行顺序是「handler 先、watch 后」，
//   旧实现（watch 里清 filterTradeArea）会让第一个请求仍带着**旧商圈**发出，
//   结果是「换了城市 ⇒ 0 条」，而 watch 清完值又不会触发第二次请求（用户看到的是假空集）。
//   1.3 的原始现象（上海 + 闵行区还列出全上海商圈）也在这条链上：后端只按城市收窄商圈。
const handleCityChange = () => {
  // 换城市：区县与商圈都属于上一级，必须一起清（否则 district LIKE 会把结果筛成 0）
  filterDistrict.value = ''
  filterTradeArea.value = ''
  handleSearch()
}
const handleDistrictChange = () => {
  // 商圈按「城市 + 区县」两级收窄（后端 filterOptions.tradeArea），换区县后旧商圈必不属于新区县
  filterTradeArea.value = ''
  handleSearch()
}
const categoryList = computed(() => [...new Set(store.shoppingCenters.map(s => s.store_category).filter(Boolean))].sort())

/**
 * ≥ 阈值判据（与后端 `x IS NOT NULL AND x >= ?` 等价）
 * raw = 输入框里的原始值：null / '' / 非数字 ⇒ 不筛
 * val = 行上的数值（null = 无数据）⇒ 永不属于任何「≥ 数字」的结果集
 */
const numOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

const gteFilter = (raw, val) => {
  if (raw === null || raw === undefined || raw === '') return true
  const n = Number(raw)
  if (!Number.isFinite(n)) return true
  return val !== null && val >= n
}

const filteredList = computed(() => {
  // 仅用于 visibleIds 同步（基于 store 全量数据）
  // 🔴 v1.13.480：这里每条判据都必须与后端 `GET /` 的 WHERE 逐条对齐，
  //   否则「表格筛出 N 条、地图亮另一批点」。为此 store 的 light 拉取刻意保留了
  //   address / store_code / trade_area / area_wan / 三期评论（见 shoppingCenterStore）。
  // 🔴 v1.13.484：城市 / 区县从「等值」改成「包含」（与后端 LIKE 一致）。
  // 🔴🔴 v1.13.485：再加一层「恰好等于库内名称 ⇒ 精确」（与后端 textFilterClause 等价）。
  //   判据来源必须是 store 里真实存在过的取值，⛔ 不要用 `endsWith('市')` 之类猜「像不像全名」；
  //   否则「兴安」（兴安盟 / 大兴安岭地区）这类子串城市会与后端筛出不同的行。
  const kw = (searchKeyword.value || '').trim().toLowerCase()
  const city = (filterCity.value || '').trim()
  const district = (filterDistrict.value || '').trim()
  const exactCity = !!city && store.shoppingCenters.some(i => (i.city || '') === city)
  const exactDistrict = !!district && store.shoppingCenters.some(i => (i.district || '') === district)
  return store.shoppingCenters.filter(item => {
    const matchKeyword = !kw ||
      (item.name || '').toLowerCase().includes(kw) ||
      (item.address || '').toLowerCase().includes(kw) ||
      (item.store_code || '').toLowerCase().includes(kw)
    const matchCity = !city || (exactCity ? (item.city || '') === city : (item.city || '').includes(city))
    const matchDistrict = !district || (exactDistrict ? (item.district || '') === district : (item.district || '').includes(district))
    const matchTradeArea = !filterTradeArea.value || item.trade_area === filterTradeArea.value
    const matchCategory = !filterCategory.value || item.store_category === filterCategory.value
    const matchStars = gteFilter(filterStarsMin.value, numOrNull(item.stars))
    const matchComments = gteFilter(filterCommentsMin.value, numOrNull(item.comments))
    const matchGrowth = gteFilter(filterGrowthMin.value, rowGrowth(item))
    const matchGrowthYear = gteFilter(filterGrowthYearMin.value, rowGrowthYear(item))
    const matchArea = gteFilter(filterAreaMin.value, numOrNull(item.area_wan))
    return matchKeyword && matchCity && matchDistrict && matchTradeArea && matchCategory &&
      matchStars && matchComments && matchGrowth && matchGrowthYear && matchArea
  })
})

// 购物中心表格数据（服务端分页）
const scTableData = ref([])
const scTableTotal = ref(0)
const scTableLoading = ref(false)
// v1.13.485：后端回传的「这次城市/区县是精确还是包含匹配」，用于在统计行右侧说明成因
const matchMode = ref({ city: '', district: '' })
const loadShoppingCenterTable = async () => {
  scTableLoading.value = true
  try {
    const params = new URLSearchParams({
      page: currentPage.value, pageSize: pageSize.value,
      keyword: searchKeyword.value, city: filterCity.value,
      district: filterDistrict.value, category: filterCategory.value,
      tradeArea: filterTradeArea.value,
      sortBy: scSortBy.value, sortOrder: scSortOrder.value,
      starsMin: filterStarsMin.value || '', commentsMin: filterCommentsMin.value || '',
      // 🔴 v1.13.484：⚠️ 不能用 `|| ''` —— 阈值 0 是合法筛选（「增量≥0」= 只看没掉的），
      //   `0 || ''` 会把它吞成「不筛」，前端显示已筛、后端全量返回。
      growthMin: filterGrowthMin.value ?? '',
      growthYearMin: filterGrowthYearMin.value ?? '',
      areaMin: filterAreaMin.value ?? ''
    })
    const token = sessionStorage.getItem('token')
    const r = await fetch(`/api/shopping-centers?${params}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
    const d = await r.json()
    if (d.success) {
      scTableData.value = d.data
      scTableTotal.value = d.total
      matchMode.value = d.matchMode || { city: '', district: '' }
      // v1.13.480：商圈下拉用服务端的频次前 300（带 city 时按城市收窄），
      //   本地 de-dup 会得到 8,410 项，下拉直接卡死。
      if (d.filterOptions) tradeAreaOptions.value = d.filterOptions.tradeArea || []
    }
    else if (d.shoppingCenters) { scTableData.value = d.shoppingCenters; scTableTotal.value = d.shoppingCenters.length }
  } catch(e) { console.error('[ShoppingCenter] 加载失败:', e) }
  finally { scTableLoading.value = false }
}

// v1.13.484：新增三档筛选后，判「是否有筛选」也要把 0 当有效值（⛔ 不能只看 truthy）
const isFilterSet = (v) => v !== null && v !== undefined && v !== ''
const hasActiveFilters = computed(() => !!(
  searchKeyword.value || filterCity.value || filterDistrict.value || filterTradeArea.value ||
  filterCategory.value || isFilterSet(filterStarsMin.value) || isFilterSet(filterCommentsMin.value) ||
  isFilterSet(filterGrowthMin.value) || isFilterSet(filterGrowthYearMin.value) || isFilterSet(filterAreaMin.value)
))

const handleSearch = () => {
  currentPage.value = 1
  syncFiltersToStore()
  loadShoppingCenterTable()
}

// 🔴🔴 v1.13.485：五个数值筛选（星级 / 评论数 / 近6月 / 近1年 / 面积）改「边打边筛」。
//   原来只有 `@change`，而 el-input-number 的 change **只在失焦 / 回车 / 点上下箭头时**触发 ——
//   用户打完「200」看着表格没动，只会认为筛选坏了（484 上线实测就踩到这个，`press Tab` 甚至不触发 blur）。
//   ⚠️⛔ 不能直接 `@input="handleSearch"`：EP 2.13.7 的 handleInput 是**先 emit('input')、
//     后 emit('update:modelValue')** ⇒ 在 input 处理器里同步读 ref 拿到的是**上一个**字符，
//     打「200」会依次按 2 / 20 去筛（多两次请求、还会闪出错误的条数）。
//     所以必须 setTimeout 到下一拍之后读（那时 ref 已是稳定值）。
const NUMERIC_DEBOUNCE_MS = 400
let numericTimer = null
let lastNumericSig = ''
// 清空筛选期间压住数值框带出来的 change（见 handleClearFilters 的说明）
let clearingNumeric = false
const numericSig = () => [filterStarsMin, filterCommentsMin, filterGrowthMin, filterGrowthYearMin, filterAreaMin]
  .map(r => (r.value ?? '')).join('|')
const clearNumericTimer = () => { if (numericTimer) { clearTimeout(numericTimer); numericTimer = null } }
// debounce 落地后、用户接着失焦还会来一次 @change（值没变）⇒ 用签名去重，避免「输一次发两个请求」
const flushNumericSearch = () => {
  clearNumericTimer()
  if (clearingNumeric) return
  const sig = numericSig()
  if (sig === lastNumericSig) return
  lastNumericSig = sig
  handleSearch()
}
const handleNumericInput = () => {
  clearNumericTimer()
  numericTimer = setTimeout(() => { numericTimer = null; flushNumericSearch() }, NUMERIC_DEBOUNCE_MS)
}

// v1.13.485：城市 / 区县落到「包含匹配」时才提示（精确匹配是用户预期，不必解释）
const fuzzyFilterHint = computed(() => {
  const parts = []
  if (matchMode.value.city === 'fuzzy') parts.push('城市')
  if (matchMode.value.district === 'fuzzy') parts.push('区县')
  return parts.length ? `（${parts.join(' / ')}按包含匹配）` : ''
})
const fuzzyFilterHintTitle = '输入值与库内名称不完全一致，因此按包含匹配（会带上名称包含该文字的其他城市/区县）；输入完整名称即为精确匹配'

// 🔴🔴 v1.13.485：`el-input-number` 的「未提交原始文本」会压过 modelValue ——
//   在框里打完数字**没失焦**就点「清除筛选」：model 已置 null（后端也确实按「不筛」返回了全量），
//   但框里仍显示旧数字（displayValue 优先取 data.userInput，见 EP 的 watch(modelValue)：
//   `if (data.userInput === null && ...)` 才跟随 props）。更糟的是这段旧文本会在下一次
//   失焦 / 重挂时当 change 提交，把刚清掉的筛选项**悄悄装回去** —— 用户看到「清空了却恒 0 条」。
//   实测复现：输 999 不失焦 → 点清除 → 总数先回 571、随后又一个提升到 1 条（growthMin=999）。
//   修法：清空前**先把焦点所在的数值框 blur 掉**（blur ⇒ EP 的 setCurrentValue 会把 userInput 归 null，
//   display 之后才跟随 props），⛔ 不要用「换 key 重挂」：被移除的焦点元素会补发一次 change，
//   反而把旧值装回 model（同一 bug 换了个触发点）。
const blurActiveNumeric = () => {
  const ae = document.activeElement
  if (ae && typeof ae.blur === 'function' && ae.closest && ae.closest('.el-input-number')) ae.blur()
}

const handleClearFilters = () => {
  clearNumericTimer()
  // ① 提交掉挂着的未提交文本，并压住它带出来的那次 change（否则清空前会多发一个旧值请求）
  clearingNumeric = true
  blurActiveNumeric()
  lastNumericSig = ''
  searchKeyword.value = ''
  filterCity.value = ''
  filterDistrict.value = ''
  filterTradeArea.value = ''
  filterCategory.value = ''
  filterStarsMin.value = ''
  filterCommentsMin.value = ''
  filterGrowthMin.value = null
  filterGrowthYearMin.value = null
  filterAreaMin.value = null
  scSortBy.value = ''
  scSortOrder.value = ''
  tableRef.value?.clearSort?.()
  store.clearFilters()
  store.setVisibleIds(null)  // 清除地图筛选
  currentPage.value = 1
  loadShoppingCenterTable()
  currentPage.value = 1
  // ② change 可能被排到下一个 tick（Vue 事件队列），压到下一拍末才放开
  nextTick(() => { clearingNumeric = false })
}

const showAddDialog = () => {
  isEdit.value = false
  editingId.value = null
  Object.assign(form, {
    store_code: '', name: '', store_category: '', status: '正常',
    city: '', district: '', trade_area: '', address: '',
    stars: 0, comments: 0, rank_info: '',
    open_time: '', area_wan: null, floor: '',
    comments_202606: null, comments_202512: null, comments_202506: null,
    latitude: 39.9042, longitude: 116.4074
  })
  dialogVisible.value = true
}

const handleEdit = (row) => {
  isEdit.value = true
  editingId.value = row.id
  // ⚠️ v1.13.481：7 个新字段逐个显式给值。用 `row.x || ''` 会把 0 和 null 混为一谈
  //   （面积 0 与「无数据」不同），所以数值列走 ?? null。
  Object.assign(form, {
    store_code: row.store_code || '', name: row.name,
    store_category: row.store_category || '',
    status: row.status || '正常',
    city: row.city || '', district: row.district || '',
    trade_area: row.trade_area || '',
    address: row.address || '',
    stars: row.stars || 0, comments: row.comments || 0,
    rank_info: row.rank_info || '',
    open_time: row.open_time || '',
    area_wan: row.area_wan ?? null,
    floor: row.floor || '',
    comments_202606: row.comments_202606 ?? null,
    comments_202512: row.comments_202512 ?? null,
    comments_202506: row.comments_202506 ?? null,
    latitude: row.latitude, longitude: row.longitude
  })
  dialogVisible.value = true
}

const handleSave = async () => {
  const valid = await formRef.value.validate().catch(() => false)
  if (!valid) return
  saving.value = true
  try {
    let result
    if (isEdit.value) {
      result = await store.updateShoppingCenter(editingId.value, { ...form })
    } else {
      result = await store.addShoppingCenter({ ...form })
    }
    if (result.success !== false) {
      ElMessage.success(isEdit.value ? '更新成功' : '添加成功')
      dialogVisible.value = false
      // 🔴 v1.13.481：480 起表格走**服务端分页**（scTableData），store.updateShoppingCenter
      //   只改 store 里那份 light 数组 ⇒ 表格不刷新就看不到刚改的值。新增的行按
      //   created_at DESC 落在第 1 页，所以新增后回第 1 页。
      if (!isEdit.value) currentPage.value = 1
      await loadShoppingCenterTable()
      store.fetchShoppingCenters(true)  // 地图打点用的是 store 里的 light 数据，也要同步
    } else {
      ElMessage.error(result.message)
    }
  } finally {
    saving.value = false
  }
}

const handleDelete = async (row) => {
  try {
    await ElMessageBox.confirm(`确定要删除「${row.name}」吗？`, '提示', { type: 'warning' })
    const result = await store.deleteShoppingCenter(row.id)
    if (result.success !== false) {
      ElMessage.success('删除成功')
    } else {
      ElMessage.error(result.message)
    }
  } catch {}
}

const handleSelectionChange = (selection) => { selectedRows.value = selection }

const handleBatchDelete = async () => {
  if (selectedRows.value.length === 0) return
  try {
    await ElMessageBox.confirm(`确定要删除选中的 ${selectedRows.value.length} 条数据吗？`, '提示', { type: 'warning' })
    const ids = selectedRows.value.map(row => row.id)
    const result = await store.batchDeleteShoppingCenters(ids)
    if (result.success) {
      ElMessage.success(`成功删除 ${result.count} 条数据`)
      tableRef.value?.clearSelection()
      selectedRows.value = []
      store.clearFilters()
      searchKeyword.value = ''
      filterCity.value = ''
      filterDistrict.value = ''
      filterCategory.value = ''
    } else {
      ElMessage.error(result.message)
    }
  } catch {}
}

const handleLocate = (row) => {
  router.push({ path: '/', query: { lat: row.latitude, lng: row.longitude, id: row.id, type: 'shoppingCenter' } })
}

const handleClearAll = async () => {
  try {
    await ElMessageBox.confirm(
      '此操作将清空所有购物中心数据，不可恢复！确定继续吗？',
      '危险操作',
      { type: 'warning', confirmButtonText: '确定清空', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' }
    )
    const result = await store.clearAllShoppingCenters()
    if (result.success) {
      ElMessage.success(`已清空 ${result.count} 条购物中心数据`)
      tableRef.value?.clearSelection()
      selectedRows.value = []
    } else {
      ElMessage.error(result.message)
    }
  } catch {}
}

const handleImport = () => {
  uploadFile.value = null
  importReplaceAll.value = false
  importProgress.value = 0
  importDialogVisible.value = true
}
const handleFileChange = (file) => { uploadFile.value = file.raw }

const handleImportConfirm = async () => {
  if (!uploadFile.value) { ElMessage.warning('请选择文件'); return }

  // v1.13.480：替换是**物理删除现有全部数据**，必须在点击后二次确认，且条数写进文案
  if (importReplaceAll.value) {
    try {
      await ElMessageBox.confirm(
        `将先删除现有 ${scTableTotal.value} 条购物中心数据，再写入文件里的全部记录。\n` +
        '服务端会在同一个事务里把旧表复制到备份表 shopping_centers_bak_prev；' +
        '本操作不可在页面上撤销。确定继续吗？',
        '替换全部数据',
        { type: 'warning', confirmButtonText: '确定替换', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' }
      )
    } catch { return }
  }

  importing.value = true
  importProgress.value = 0
  try {
    const onProgress = (event) => {
      importProgress.value = Math.round((event.loaded / event.total) * 100)
    }
    const result = importReplaceAll.value
      ? await store.replaceShoppingCenters(uploadFile.value, onProgress)
      : await store.importShoppingCenters(uploadFile.value, onProgress)
    if (result.success !== false) {
      // 导入结果里带着「跳过几条、为什么跳过」，一并摊给用户（19,958 行里必然有几条脏数据）
      const warn = Array.isArray(result.warnings) && result.warnings.length
        ? `；${result.warnings.slice(0, 3).join('；')}${result.warnings.length > 3 ? ` 等 ${result.warnings.length} 条提示` : ''}`
        : ''
      ElMessage.success((result.message || '导入成功') + warn)
      importDialogVisible.value = false
      uploadFile.value = null
      uploadRef.value?.clearFiles?.()
      scSortBy.value = ''
      scSortOrder.value = ''
      tableRef.value?.clearSort?.()
      currentPage.value = 1
      await store.fetchShoppingCenters(true)  // 导入后强制刷新（绕过 H2 新鲜期去重）
      await loadShoppingCenterTable()
    } else {
      ElMessage.error(result.message)
    }
  } finally {
    importing.value = false
  }
}

const handleExport = async () => {
  const result = await store.exportShoppingCenters()
  if (result.success !== false) {
    const blob = new Blob([JSON.stringify(result.data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `shopping_centers_${Date.now()}.json`
    a.click()
    URL.revokeObjectURL(url)
    ElMessage.success('导出成功')
  }
}

const downloadTemplate = () => {
  // v1.13.480：模板与导入解析器（后端 FIELD_ALIASES）保持 18 列一致。
  // ⚠️ area_wan 的单位是**万㎡**（不是 ㎡）：江南环球港 38、长沙 IFS 24.6 已用官方口径交叉验证过。
  const template = `store_code,name,store_category,city,district,trade_area,address,stars,comments,comments_202606,comments_202512,comments_202506,open_time,area_wan,floor,rank_info,latitude,longitude
SC001,某购物中心,购物中心,北京市,朝阳区,朝阳大悦城,示例地址,4.5,12000,11500,10800,10000,2010-05-01,23.0,-1层至11层,大众点评必吃榜,39.9088,116.4610`
  const blob = new Blob([template], { type: 'text/csv' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'shopping_center_template.csv'
  a.click()
  URL.revokeObjectURL(url)
}

onMounted(() => {
  store.fetchShoppingCenters()
  // 进入页面时重置筛选条件，避免管理员的筛选状态影响其他用户
  searchKeyword.value = ''
  filterCity.value = ''
  filterDistrict.value = ''
  filterTradeArea.value = ''
  filterCategory.value = ''
  filterStarsMin.value = ''
  filterCommentsMin.value = ''
  scSortBy.value = ''
  scSortOrder.value = ''
  store.clearFilters()
  store.setVisibleIds(null)  // 重置地图图层显示
  loadShoppingCenterTable()
})

// ===== 详情抽屉 + 四期评论趋势（v1.13.480）=====
const detailVisible = ref(false)
const detailRow = ref(null)
const detailChartRef = ref(null)
let detailChart = null

// 四期口径与数据源一致：202612 期 CSV 的 comments_202506/202512/202606 + 当期 comments。
// ⚠️ 2026-09 那期库里没有 ⇒ 不要凭空插一个中间点，否则趋势线会在无数据处捏造拐点。
const DETAIL_PERIODS = [
  { label: '2025年6月', key: 'comments_202506' },
  { label: '2025年12月', key: 'comments_202512' },
  { label: '2026年6月', key: 'comments_202606' },
  { label: '2026年12月', key: 'comments' },
]

const detailPoints = computed(() => {
  const r = detailRow.value
  if (!r) return []
  return DETAIL_PERIODS.map(p => ({ label: p.label, value: numOrNull(r[p.key]) }))
})
// 少于 2 个真实点就画不出趋势（单点连不成线）⇒ 显示空态，⛔ 不要用 0 补位
const hasTrendData = computed(() => detailPoints.value.filter(p => p.value !== null).length >= 2)

const detailGrowthText = computed(() => {
  const r = detailRow.value
  if (!r) return ''
  const parts = []
  const cur = numOrNull(r.comments)
  const p6 = numOrNull(r.comments_202606)
  const p12 = numOrNull(r.comments_202512)
  const fmt = (d) => (d > 0 ? `+${d.toLocaleString()}` : d.toLocaleString())
  if (cur !== null && p6 !== null) parts.push(`近 6 月 ${fmt(cur - p6)}`)
  if (cur !== null && p12 !== null) parts.push(`近 12 月 ${fmt(cur - p12)}`)
  return parts.join(' · ')
})

const canRenderDetail = (el) => !!el && el.clientWidth > 0 && el.clientHeight > 0

// 抽屉关着时容器是 0×0（display:none / 动画中）⇒ init 会得到一张 0×0 画布，
// 之后不切 Tab、不缩放就永远是空白。与 v1.13.476 的 SnapshotMonitorPanel 同一坑，
// 修法照搬：init 前卡尺寸 + ResizeObserver 盯容器「由 0 变正」时补画。
const detailHostRenderers = new WeakMap()
let detailHostObserver = null
const observeDetailHost = (el, fn) => {
  if (!el) return
  detailHostRenderers.set(el, fn)
  if (!detailHostObserver) {
    detailHostObserver = new ResizeObserver((entries) => {
      for (const en of entries) {
        const render = detailHostRenderers.get(en.target)
        if (!render) continue
        if (en.target.clientWidth === 0 || en.target.clientHeight === 0) continue
        render()
      }
    })
  }
  detailHostObserver.observe(el)
}

const renderDetailChart = () => {
  const el = detailChartRef.value
  if (!el) return
  if (!canRenderDetail(el)) return
  if (detailChart && detailChart.getDom() !== el) { detailChart.dispose(); detailChart = null }
  if (!detailChart) detailChart = echarts.init(el)
  else if (detailChart.getWidth() !== el.clientWidth) detailChart.resize()
  observeDetailHost(el, renderDetailChart)

  const pts = detailPoints.value
  if (pts.filter(p => p.value !== null).length < 2) return
  const row = detailRow.value || {}
  const labels = pts.map(p => p.label)
  const values = pts.map(p => p.value)

  detailChart.setOption({
    // A 档（v1.13.356）：canvas 没有文本等价物，开 aria 并给 description
    aria: {
      enabled: true,
      label: {
        description: `${row.name || ''} 评论数趋势：` +
          pts.filter(p => p.value !== null).map(p => `${p.label} ${p.value}`).join('，')
      }
    },
    grid: { left: 8, right: 16, top: 24, bottom: 8, containLabel: true },
    tooltip: {
      trigger: 'axis',
      formatter: (params) => {
        const p = params[0]
        const i = p.dataIndex
        const prev = i > 0 ? values[i - 1] : null
        let s = `<b>${p.axisValue}</b><br/>评论数：<b>${p.value === null ? '无数据' : p.value.toLocaleString()}</b>`
        if (p.value !== null && prev !== null && prev !== undefined) {
          const d = p.value - prev
          s += `<br/><span style="color:var(--text-secondary);font-size:12px;">较上期 ${d > 0 ? '+' : ''}${d.toLocaleString()}</span>`
        }
        return s
      }
    },
    xAxis: { type: 'category', data: labels, boundaryGap: false, axisLabel: { fontSize: 11 } },
    yAxis: {
      type: 'value',
      axisLabel: { fontSize: 11, formatter: (v) => (v >= 10000 ? `${(v / 10000).toFixed(1)}万` : v) },
      splitLine: { lineStyle: { type: 'dashed' } },
    },
    series: [{
      type: 'line',
      data: values,
      connectNulls: false,
      smooth: false,
      symbolSize: 7,
      lineStyle: { width: 2, color: '#2563eb' },
      itemStyle: { color: '#2563eb' },
      areaStyle: { color: 'rgba(37,99,235,0.10)' },
      label: { show: true, position: 'top', fontSize: 11, formatter: (p) => (p.value === null ? '' : p.value.toLocaleString()) },
    }],
  }, true)
}

const openDetail = (row) => {
  detailRow.value = row
  detailVisible.value = true
  // @opened 才是尺寸可靠的时机；这里补一次是为了「二次打开」时容器已存在、能立刻画上
  nextTick(() => renderDetailChart())
}

const exportDetailChart = () => {
  exportChartImage(detailChart, `评论趋势-${detailRow.value?.name || '购物中心'}`)
}

// ===== 商场常住人口对比 =====
const compareVisible = ref(false)
const compareStep = ref(1)
const compareSearchKeyword = ref('')
const compareRadius = ref(2)
const compareLoading = ref(false)
const compareResults = ref([])
const compareTableData = ref([])
const chartRef = ref(null)
let compareChart = null
const compareSelectedList = ref([])

const filteredCompareList = computed(() => {
  const kw = compareSearchKeyword.value.toLowerCase()
  const selectedIds = new Set(compareSelectedList.value.map(s => s.id))
  const result = [...compareSelectedList.value]
  store.shoppingCenters.forEach(m => {
    if (!selectedIds.has(m.id)) {
      if (!kw || m.name?.toLowerCase().includes(kw) || m.brand?.toLowerCase().includes(kw)) {
        result.push(m)
      }
    }
  })
  return result
})

const removeCompareItem = (item) => {
  compareSelectedList.value = compareSelectedList.value.filter(s => s.id !== item.id)
}

const toggleCompareItem = (item) => {
  const idx = compareSelectedList.value.findIndex(s => s.id === item.id)
  if (idx >= 0) {
    compareSelectedList.value = compareSelectedList.value.filter((_, i) => i !== idx)
  } else if (compareSelectedList.value.length < 5) {
    compareSelectedList.value = [...compareSelectedList.value, { ...item }]
  }
}

const openShoppingCenterCompare = () => {
  compareStep.value = 1
  compareSearchKeyword.value = ''
  compareRadius.value = 2
  compareSelectedList.value = []
  compareResults.value = []
  compareTableData.value = []
  compareVisible.value = true
}

const startCompare = async () => {
  if (compareSelectedList.value.length < 2) {
    ElMessage.warning('请至少选择2家购物中心')
    return
  }
  const items = [...compareSelectedList.value]
  compareLoading.value = true
  compareResults.value = []
  compareTableData.value = []

  try {
    const token = userStore.token
    const listRes = await fetch(`/api/shapefiles`, { headers: { 'Authorization': `Bearer ${token}` } })
    const listData = await listRes.json()
    const shapefiles = Array.isArray(listData) ? listData : (listData.data || [])

    if (shapefiles.length === 0) {
      ElMessage.warning('没有找到上传的shp数据文件')
      compareLoading.value = false
      return
    }

    const radiusMeters = compareRadius.value * 1000
    const results = []

    for (const item of items) {
      const lat = item.latitude
      const lng = item.longitude
      if (!lat || !lng) { ElMessage.warning(`"${item.name}" 缺少坐标`); continue }

      // === 从 MapView 复制城市提取 + shapefile 匹配逻辑 ===
      const extractCityFromStore = (s) => {
        if (s.city && s.city.trim()) return s.city.trim()
        const cityMatch = s.name?.match(/^([\u4e00-\u9fa5]+)/)
        if (cityMatch) return cityMatch[1]
        return null
      }
      const findShapefileForCity = (cityName, allSf) => {
        if (!cityName) return allSf[0]
        let matched = allSf.find(sf => sf.city === cityName)
        if (matched) return matched
        matched = allSf.find(sf =>
          (sf.city && sf.city.includes(cityName)) || (cityName.includes(sf.city))
        )
        if (matched) return matched
        console.warn(`未找到城市[${cityName}]对应的shapefile，使用第一个: ${allSf[0].name}`)
        return allSf[0]
      }

      const storeCity = extractCityFromStore(item)
      const targetSf = findShapefileForCity(storeCity, shapefiles)

      const sfRes = await fetch(`/api/shapefiles/${targetSf.id}`, { headers: { 'Authorization': `Bearer ${token}` } })
      const sfData = await sfRes.json()
      const geojson = sfData.data?.geojson || sfData.geojson

      let statField = null
      if (geojson?.features?.length > 0) {
        const props = geojson.features[0].properties || {}
        for (const [key, val] of Object.entries(props)) {
          if (key !== 'RecID') {
            const numVal = Number(val)
            if (!isNaN(numVal) && Number.isInteger(numVal)) { statField = key; break }
          }
        }
      }

      if (!statField) { ElMessage.warning(`"${item.name}" 对应的数据文件未找到有效统计字段`); continue }

      const res = await fetch('/api/shapefiles/calculate-population', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ lat, lng, radius: radiusMeters, fieldName: statField, city: targetSf.city })
      })
      if (!res.ok) throw new Error(`API错误: ${res.status}`)
      const apiResult = await res.json()
      console.log(`[人口对比] ${item.name}: total=${apiResult.data.total}, count=${apiResult.data.count}, fields=${Object.keys(apiResult.data.allFields || {})}`)
      results.push({
        ...item, city: storeCity, shapefileName: targetSf.name,
        total: apiResult.data.total, statField,
        allFields: apiResult.data.allFields
      })
    }

    if (results.length < 2) { ElMessage.warning('有效购物中心数量不足'); compareLoading.value = false; return }

    compareResults.value = results
    const primaryField = results[0].statField
    const excludeFields = ['RecID', 'recid', 'FID', 'fid', 'id', 'ID', 'OBJECTID', 'Shape_Area', 'Shape_Length']
    const fieldNames = [primaryField, ...Object.keys(results[0].allFields || {}).filter(k => k !== primaryField && !excludeFields.includes(k))]

    compareTableData.value = fieldNames.map(field => {
      const values = results.map(r => field === r.statField ? formatNumber(r.total) : formatNumber(r.allFields?.[field] || 0))
      const nums = results.map(r => field === r.statField ? r.total : (r.allFields?.[field] || 0))
      const maxVal = Math.max(...nums)
      const maxIndex = nums.indexOf(maxVal)
      const diffs = nums.map((v, i) => i === maxIndex ? '' : '-' + formatNumber(Math.abs(v - maxVal)))
      return { field, values, nums, maxIndex, diffs }
    })

    compareStep.value = 2
    if (results.length === 2) { await nextTick(); renderCompareChart() }

  } catch (e) {
    console.error('人口对比分析失败:', e)
    ElMessage.error('分析失败：' + e.message)
  } finally {
    compareLoading.value = false
  }
}

const renderCompareChart = () => {
  if (!chartRef.value || compareResults.value.length !== 2) return
  if (compareChart) compareChart.dispose()
  compareChart = echarts.init(chartRef.value)
  const [r1, r2] = compareResults.value
  const uniqueFields = [...new Set(compareResults.value.flatMap(r => [r.statField, ...Object.keys(r.allFields || {})]))].filter(f => f !== 'RecID')

  // 计算差异值
  const diffMap = {}
  uniqueFields.forEach(f => {
    const v1 = f === r1.statField ? r1.total : (r1.allFields?.[f] || 0)
    const v2 = f === r2.statField ? r2.total : (r2.allFields?.[f] || 0)
    diffMap[f] = { v1, v2, diff: v1 - v2, pct: v2 ? (((v1 - v2) / v2) * 100).toFixed(1) : '∞' }
  })

  compareChart.setOption({
    // A 档（v1.13.356）：对比柱状图补文本等价物。ECharts 开了 aria 会自动给容器
    // 写 role="img" + 这条 description，读屏才能读到图里讲了什么。
    aria: { enabled: true, label: { description: `商场对比柱状图：${r1.name} 与 ${r2.name}，共 ${uniqueFields.length} 项指标` } },
    title: { text: `${r1.name} vs ${r2.name}`, left: 'center', textStyle: { fontSize: 14, fontWeight: 'bold' } },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params) => {
        const field = params[0].axisValue
        const d = diffMap[field] || {}
        let r = `<b>${field}</b><br/>`
        params.forEach(p => {
          r += `${p.marker} ${p.seriesName}: <b>${formatNumber(p.value)}</b><br/>`
        })
        if (d.diff !== undefined) {
          const absDiff = Math.abs(d.diff)
          const sign = d.diff >= 0 ? '+' : ''
          r += `<hr style="margin:4px 0;border:none;border-top:1px solid #eee;"/>`
          r += `<span style="color:var(--text-secondary);font-size:12px;">差值: ${sign}${formatNumber(absDiff)}</span><br/>`
          r += `<span style="color:var(--text-secondary);font-size:12px;">差异率: ${d.pct}%</span>`
        }
        return r
      }
    },
    legend: { data: [r1.name, r2.name], bottom: 0 },
    grid: { left: '3%', right: '4%', bottom: '15%', top: '15%', containLabel: true },
    xAxis: { type: 'category', data: uniqueFields, axisLabel: { rotate: 15, fontSize: 11 } },
    yAxis: { type: 'value', axisLabel: { formatter: (val) => val >= 10000 ? (val / 10000) + '万' : val } },
    series: [
      {
        name: r1.name, type: 'bar', barGap: '5%',
        itemStyle: {
          color: '#2563eb',
          emphasis: { color: '#6692f1', shadowBlur: 8, shadowColor: 'rgba(37,99,235,0.4)' }
        },
        data: uniqueFields.map(f => f === r1.statField ? r1.total : (r1.allFields?.[f] || 0)),
        label: { show: true, position: 'top', formatter: (p) => formatNumber(p.value), fontSize: 10 },
        emphasis: { itemStyle: { color: '#6692f1' } }
      },
      {
        name: r2.name, type: 'bar', barGap: '5%',
        itemStyle: {
          color: '#67C23A',
          emphasis: { color: '#85ce61', shadowBlur: 8, shadowColor: 'rgba(103,194,58,0.4)' }
        },
        data: uniqueFields.map(f => f === r2.statField ? r2.total : (r2.allFields?.[f] || 0)),
        label: { show: true, position: 'top', formatter: (p) => formatNumber(p.value), fontSize: 10 },
        emphasis: { itemStyle: { color: '#85ce61' } }
      }
    ]
  })
}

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

// 窗口resize时重绘图表
const onCompareResize = () => { if (compareChart) compareChart.resize() }
window.addEventListener('resize', onCompareResize)

// ====== 商场商户功能 ======
const loadTenants = async () => {
  tenantLoading.value = true
  try {
    const params = new URLSearchParams({
      page: tenantCurrentPage.value,
      pageSize: tenantPageSize.value,
      mallId: tenantFilterMallId.value,
      keyword: tenantKeyword.value,
      city: tenantFilterCity.value,
      district: tenantFilterDistrict.value,
      bizCircle: tenantFilterBizCircle.value,
      type: tenantFilterType.value,
      classification: tenantFilterClassification.value,
      sortBy: tenantSortBy.value,
      sortOrder: tenantSortOrder.value
    })
    const r = await fetch('/api/mall-tenants?' + params.toString(), { headers: scAuthHeaders() })
    const d = await r.json()
    if (d.success) {
      tenantData.value = d.data
      tenantTotal.value = d.total
      tenantMallCount.value = d.mallCount || 0
      if (d.filterOptions) {
        tenantCityOptions.value = d.filterOptions.city || []
        tenantDistrictOptions.value = d.filterOptions.district || []
        tenantBizCircleOptions.value = d.filterOptions.bizCircle || []
        tenantTypeOptions.value = d.filterOptions.type || []
        tenantClassificationOptions.value = d.filterOptions.classification || []
      }
    } else console.warn('[Tenants] 加载失败:', d)
  } catch(e) { console.error('[Tenants] 加载失败:', e) }
  finally { tenantLoading.value = false }
}

// 清除筛选
const clearTenantFilters = () => {
  tenantKeyword.value = ''
  tenantFilterMallId.value = ''
  tenantFilterCity.value = ''
  tenantFilterDistrict.value = ''
  tenantFilterBizCircle.value = ''
  tenantFilterType.value = ''
  tenantFilterClassification.value = ''
  tenantSortBy.value = ''
  tenantSortOrder.value = ''
}

const onTenantSort = ({ prop, order }) => {
  tenantSortBy.value = prop || ''
  tenantSortOrder.value = order === 'ascending' ? 'asc' : order === 'descending' ? 'desc' : ''
  tenantCurrentPage.value = 1
  loadTenants()
}

const handleTenantUpload = async (options) => {
  const file = options.file
  tenantImporting.value = true
  tenantImportProgress.value = 0
  try {
    // 模拟进度
    const progressInterval = setInterval(() => {
      tenantImportProgress.value = Math.min(tenantImportProgress.value + 5, 90)
    }, 200)
    const formData = new FormData()
    formData.append('file', file)
    const r = await fetch('/api/mall-tenants/import', { method: 'POST', body: formData, headers: scAuthHeaders() })
    clearInterval(progressInterval)
    tenantImportProgress.value = 100
    const d = await r.json()
    if (d.success) { setTimeout(() => { ElMessage.success(d.message || '导入成功'); loadTenants(); tenantImportProgress.value = 0; tenantImporting.value = false }, 300) }
    else { ElMessage.error(d.message || '导入失败'); tenantImporting.value = false; tenantImportProgress.value = 0 }
  } catch (e) {
    ElMessage.error('导入失败: ' + e.message)
    tenantImporting.value = false
    tenantImportProgress.value = 0
  }
}

// 全清除
const handleClearAllTenants = async () => {
  try {
    await ElMessageBox.confirm('确定要清除所有商户数据吗？此操作不可恢复！', '警告', {
      type: 'warning', confirmButtonText: '确定清空', cancelButtonText: '取消'
    })
    const r = await fetch('/api/mall-tenants', { method: 'DELETE', headers: scAuthHeaders() })
    const d = await r.json()
    if (d.success) { ElMessage.success('已清除所有数据'); loadTenants() }
    else { ElMessage.error(d.message || '清除失败') }
  } catch (e) { if (e !== 'cancel') console.error(e) }
}

// 商场下拉（按 mallId 筛选用；526 项带 search，一次拉完不分页）
const loadTenantOptions = async () => {
  try {
    const r = await fetch('/api/mall-tenants/options', { headers: scAuthHeaders() })
    const d = await r.json()
    if (d.success && Array.isArray(d.data?.malls)) tenantMallOptions.value = d.data.malls
  } catch (e) { console.error('[Tenants] 选项加载失败:', e) }
}

// Tab 切换自动加载
watch(scActiveTab, (tab) => {
  if (tab === 'tenants') { tenantCurrentPage.value = 1; loadTenantOptions(); loadTenants() }
})

// ====== 商场商户对比 ======
const tcVisible = ref(false)
const tcStep = ref(1)
const tcSearchKeyword = ref('')
const tcSelectedList = ref([])
const tcSelectedTypes = ref([])
const tcClassificationOptions = ref([])
const tcLoading = ref(false)
const tcCompareData = ref([])
const tcChartMall = ref('')
const tcChartRef = ref(null)
let tcChartInstance = null

// 监听选择的商场变化，更新饼图
watch(tcChartMall, (mall) => {
  if (!mall || !tcCompareData.value.length) return
  nextTick(() => renderTcPieChart(mall))
})

// 渲染分类占比饼图
const renderTcPieChart = (mallId) => {
  const raw = tcCompareData.value
  const mallData = raw.find(r => r.mallId === mallId)
  const mall = tcMallLabel(mallId)
  if (!mallData || !mallData.分类型) return
  if (!tcChartRef.value) return
  if (!tcChartInstance) tcChartInstance = echarts.init(tcChartRef.value)
  const data = Object.entries(mallData.分类型)
    .filter(([_, count]) => count > 0)
    .map(([name, count]) => ({ name, value: count }))
    .sort((a, b) => b.value - a.value)
  const total = data.reduce((s, d) => s + d.value, 0)
  tcChartInstance.setOption({
    // A 档（v1.13.356）：业态分类型饼图补文本等价物
    aria: { enabled: true, label: { description: `${mall} 业态分布：${data.map(d => `${d.name} ${d.value} 家`).join('，')}` } },
    title: { text: mall, left: 'center', textStyle: { fontSize: 14 } },
    tooltip: {
      trigger: 'item',
      formatter: (p) => `<b>${p.name}</b><br/>数量: <b>${p.value}</b> 家<br/>占比: <b>${p.percent}%</b>`
    },
    series: [{
      type: 'pie', radius: ['30%', '60%'], center: ['50%', '55%'],
      data,
      label: {
        formatter: (p) => {
          const pct = ((p.value / total) * 100).toFixed(1)
          return `${p.name}\n${pct}%`
        },
        fontSize: 11
      },
      emphasis: {
        label: { fontSize: 13, fontWeight: 'bold' },
        itemStyle: { shadowBlur: 12, shadowColor: 'rgba(0,0,0,0.4)' }
      }
    }]
  })
  // 点击饼图扇区，跳转到指定分类
  tcChartInstance.off('click')
  tcChartInstance.on('click', (params) => {
    tenantFilterType.value = params.name
    tenantCurrentPage.value = 1
    loadTenants()
    ElMessage.info(`已筛选"${params.name}"分类的商户`)
  })
}

// 转置对比数据：行=分类，列=商场
const tcTransposedData = computed(() => {
  const raw = tcCompareData.value
  if (!raw.length) return []
  const allTypes = new Set()
  for (const r of raw) {
    allTypes.add('商户总数')
    if (r.分类型) Object.keys(r.分类型).forEach(k => allTypes.add(k))
  }
  const types = tcSelectedTypes.value.length > 0 ? tcSelectedTypes.value : [...allTypes].sort()
  // 确保"商户总数"排在最前面
  const sortedTypes = ['商户总数', ...types.filter(t => t !== '商户总数')]

  return sortedTypes.map(type => {
    const row = { 分类: type }
    let maxVal = -1
    for (const r of raw) {
      let val = type === '商户总数' ? r['商户总数'] : (r.分类型?.[type] ?? 0)
      // v1.13.483：列 key 用 mallId（同名跨城两家「宝龙广场」不会被压成一列）
      row[r.mallId || r['商场名称']] = val
      if (val > maxVal) maxVal = val
    }
    row._max = maxVal
    return row
  })
})

const tcFilteredMallList = computed(() => {
  const kw = tcSearchKeyword.value.trim().toLowerCase()
  return kw ? tcMallList.value.filter(m => m.label.toLowerCase().includes(kw) || m.name.toLowerCase().includes(kw)) : tcMallList.value
})

// v1.13.483：对比按商场ID（= store_code），⛔ 按名称 —— 同名跨城会被合并成一家
const tcMallList = ref([])
const tcMallLabel = (id) => {
  const m = tcMallList.value.find(x => x.id === id)
  if (m) return m.label
  // options 拉失败时回落：compare 返回里自带 label
  const r = tcCompareData.value.find(x => x.mallId === id)
  return r ? (r.label || r['商场名称'] || id) : id
}
const tcLoadMallList = async () => {
  try {
    const r = await fetch('/api/mall-tenants/options', { headers: scAuthHeaders() })
    const d = await r.json()
    if (d.success) {
      tcMallList.value = d.data.malls || (d.data.mallNames || []).map(n => ({ id: n, name: n, label: n, count: 0 }))
      tcClassificationOptions.value = d.data.classifications || d.data.types || []
    }
  } catch(e) { console.error('[TenantCompare] 加载失败:', e) }
}

const openTenantCompare = () => {
  tcStep.value = 1
  tcSelectedList.value = []
  tcSelectedTypes.value = []
  tcCompareData.value = []
  tcVisible.value = true
  tcLoadMallList()
}

const tcToggleItem = (id) => {
  const idx = tcSelectedList.value.indexOf(id)
  if (idx >= 0) tcSelectedList.value.splice(idx, 1)
  else if (tcSelectedList.value.length < 5) tcSelectedList.value.push(id)
}

const tcRemoveItem = (id) => {
  const idx = tcSelectedList.value.indexOf(id)
  if (idx >= 0) tcSelectedList.value.splice(idx, 1)
}

const tcStartCompare = async () => {
  tcLoading.value = true
  try {
    const params = new URLSearchParams({
      mallIds: tcSelectedList.value.join(','),
      types: tcSelectedTypes.value.join(','),
      byClassification: 'true'
    })
    const r = await fetch('/api/mall-tenants/compare?' + params.toString(), { headers: scAuthHeaders() })
    const d = await r.json()
    if (d.success) {
      tcCompareData.value = d.data
      tcStep.value = 2
      // 自动选择第一个商场并渲染饼图
      nextTick(() => {
        tcChartMall.value = tcSelectedList.value[0] || ''
      })
    } else ElMessage.error(d.message || '对比失败')
  } catch(e) { ElMessage.error('对比失败: ' + e.message) }
  finally { tcLoading.value = false }
}

// 窗口resize时重绘饼图
const onTcResize = () => { if (tcChartInstance) tcChartInstance.resize() }
window.addEventListener('resize', onTcResize)

// 筛选变化时重置商户翻页到第1页并重新加载
watch([tenantKeyword, tenantFilterCity, tenantFilterDistrict, tenantFilterBizCircle, tenantFilterType, tenantFilterClassification, tenantFilterMallId], (newVals, oldVals) => {
  // 城市变化时清除区县和商圈
  if (newVals[1] !== oldVals[1]) {
    tenantFilterDistrict.value = ''
    tenantFilterBizCircle.value = ''
  }
  // 区县变化时清除商圈
  if (newVals[2] !== oldVals[2]) {
    tenantFilterBizCircle.value = ''
  }
  tenantCurrentPage.value = 1
  loadTenants()
})

// 导出对比柱状图
const exportCompareChart = () => {
  exportChartImage(compareChart, '门店对比图表')
}

// 导出商户类型饼图
const exportTenantChart = () => {
  exportChartImage(tcChartInstance, '商户类型分布')
}

// 组件卸载时释放图表实例与事件监听，避免长会话内存/监听累积泄漏
onUnmounted(() => {
  if (compareChart) { compareChart.dispose(); compareChart = null }
  if (tcChartInstance) { tcChartInstance.dispose(); tcChartInstance = null }
  if (detailChart) { detailChart.dispose(); detailChart = null }
  if (detailHostObserver) { detailHostObserver.disconnect(); detailHostObserver = null }
  window.removeEventListener('resize', onCompareResize)
  window.removeEventListener('resize', onTcResize)
})
</script>

<style lang="scss" scoped>
.shopping-center-view {
  height: 100%;
  padding: 20px;
  display: flex;
  flex-direction: column;
  background: #f5f7fa;
  overflow-y: auto;
}
.sc-tabs {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.sc-tabs :deep(.el-tabs__content) {
  flex: 1;
  overflow: auto;
}
.sc-tabs :deep(.el-tab-pane) {
  height: 100%;
  display: flex;
  flex-direction: column;
}
.data-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
  /* v1.13.490：标题用 flex 居中对齐 —— 右侧版本标识走 vertical-align:middle 时实测比标题中线低 2.3px */
  h2 { margin: 0; font-size: 18px; color: #333; display: flex; align-items: center; }
  .header-actions { display: flex; gap: 10px; }
}
/* v1.13.490：购物中心标题右侧的数据版本标识（弱化显示，不抢标题层级） */
.sc-version-badge {
  margin-left: 8px;
  padding: 1px 6px;
  font-size: 12px;
  font-weight: 400;
  color: var(--text-secondary);
  background: #f5f7fa;
  border: 1px solid #e4e7ed;
  border-radius: 4px;
  white-space: nowrap;
}
/* v1.13.490：「商场餐饮商户」tab 的 BETA 标识。tab 高度由内容决定，
   ⛔ 不收紧 tag 高度与字号会把 tab 撑高、和相邻 tab 不对齐。 */
.sc-tab-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.sc-beta-tag {
  height: 16px;
  line-height: 14px;
  padding: 0 5px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.3px;
  border-radius: 3px;
}
.filter-bar {
  background: white;
  padding: 15px;
  border-radius: 8px;
  margin-bottom: 15px;
  display: flex;
  align-items: center;
  gap: 15px;
  flex-wrap: wrap;
  .统计 { margin-left: auto; color: #666; font-size: 14px; }
}
/* v1.13.484：数值筛选的常显前缀（「近6月≥」「面积≥」…）。
   ⛔ 别改回只靠 placeholder —— 填了值 placeholder 就消失，一排数字认不出含义。 */
.filt-prefix {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}
/* v1.13.485：城市/区县落到「包含匹配」时的说明（跟在「共 N 条数据」后面，只在该状态下出现） */
.filt-hint {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  cursor: help;
}
.data-table {
  flex: 1;
  background: white;
  border-radius: 8px;
  padding: 15px;
  overflow: auto;
}
/* v1.13.484（需求 1.5）：表头一律单行显示。
   Element Plus 的 th .cell 默认允许折行 —— 列加到 16 列后「面积(万㎡)」「近6月增量」
   会被断成两行，表头高度参差、还挤掉数据行的可用高度。列宽已按字宽放大，
   配合 nowrap 才能既不折行也不裁字（.el-table__header 是 thead 的类名，
   拖拽列宽后 EP 会重建表头，样式靠 :deep 仍然生效）。 */
.data-table :deep(.el-table__header th .cell) {
  white-space: nowrap;
}
.pagination-container {
  margin-top: 15px;
  display: flex;
  justify-content: flex-end;
}
.import-tips {
  margin-bottom: 20px;
  padding: 15px;
  background: #f5f7fa;
  border-radius: 4px;
  p { margin: 0 0 10px 0; font-weight: bold; }
  ul { margin: 0; padding-left: 20px; font-size: 13px; color: #666; }
}
/* v1.13.480：18 个字段挤成 7 行，标签用 b 提亮，避免整块黑字看不清 */
.import-fields {
  list-style: none;
  padding-left: 0 !important;
  li { line-height: 1.9; }
  b { color: #303133; font-weight: 600; }
}
.import-replace-toggle {
  display: block;
  margin-top: 16px;
  font-weight: 600;
}
.sc-detail-chart-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 18px 0 6px;
  font-size: 14px;
  font-weight: 600;
  color: #303133;
  .sc-detail-growth {
    font-size: 12px;
    font-weight: 400;
    color: var(--text-secondary);
  }
  .el-button { margin-left: auto; }
}

/* v1.13.481：编辑弹窗「历史评论」三格 —— 每格上方小标题，三格等宽。
   ⚠️ 不要改成 3 个 el-form-item(span=8)：那个写法下标签列仍占 80px 且首列多一个 gutter 缩进，
      标签左缘与其它字段对不齐（v1.13.481 首版截图实测）。 */
.sc-trend-row {
  display: flex;
  gap: 12px;
  width: 100%;
}
.sc-trend-cell {
  flex: 1 1 0;
  min-width: 0;
}
.sc-trend-cap {
  display: block;
  margin-bottom: 2px;
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary);
}
</style>
