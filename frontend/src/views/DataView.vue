<template>
  <div class="data-view">
    <div class="data-header">
      <h2>门店管理</h2>
      <div class="header-actions">
        <el-button type="warning" style="min-width: 102px;" @click="showStoreSimilarDialog">
          <el-icon><Aim /></el-icon>相似店
        </el-button>
        <el-button type="warning" @click="showStoreRankingDialog">
          <el-icon><TrendCharts /></el-icon>门店排名
        </el-button>
        <el-button type="success" @click="showStoreCompareDialog">
          <el-icon><DataAnalysis /></el-icon>门店对比
        </el-button>
        <el-button type="primary" @click="showAddDialog">
          <el-icon><Plus /></el-icon>添加门店
        </el-button>
        <!-- trigger=click：与顶栏各下拉一致，避免触屏上「悬停需点两次」 -->
        <el-dropdown trigger="click" @command="handleImportMenuCommand">
          <el-button>
            <el-icon><Upload /></el-icon>导入门店
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="import"><el-icon><Upload /></el-icon>导入</el-dropdown-item>
              <el-dropdown-item command="importCustom"><el-icon><Upload /></el-icon>导入字段值</el-dropdown-item>
              <el-dropdown-item command="geocode"><el-icon><MapLocation /></el-icon>地址解析</el-dropdown-item>
              <el-dropdown-item command="export"><el-icon><Download /></el-icon>导出</el-dropdown-item>
              <el-dropdown-item command="dedup" divided><el-icon><Document /></el-icon>门店清洗</el-dropdown-item>
              <el-dropdown-item command="category" title="批量补「门店区分」（选址形态：商场店/临街店…）">
                <AppIcon class="icon-text"><EditPen /></AppIcon>补门店区分{{ pendingCategoryCount ? '（' + pendingCategoryCount + '）' : '' }}
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <!-- 门店体检（v1.13.291 上线，v1.13.296 由「位置体检」更名）：整页视图，与上面的动作菜单分开 -->
        <el-button @click="router.push('/store-checkup')">
          <el-icon><Aim /></el-icon>门店体检
        </el-button>
        <el-button
          v-if="selectedRows.length > 0"
          type="danger"
          @click="handleBatchDelete"
        >
          <el-icon><Delete /></el-icon>批量删除({{ selectedRows.length }})
        </el-button>
        <el-button
          v-if="selectedRows.length > 0"
          type="primary"
          @click="showBatchSmartstepsDialog = true"
        >
          <el-icon><DataAnalysis /></el-icon>批量购买({{ selectedRows.length }})
        </el-button>
        <el-button type="success" plain @click="selectedRows.length > 0 ? openSaleDialog(selectedRows) : openSaleDialogForAll()" title="有勾选时录入勾选门店，否则录入当前筛选结果">
          <AppIcon class="icon-text"><DataAnalysis /></AppIcon>销售录入{{ selectedRows.length > 0 ? '(' + selectedRows.length + ')' : '' }}
        </el-button>
        <el-button type="danger" plain @click="handleClearAll">
          <el-icon><Delete /></el-icon>全清除
        </el-button>
      </div>
    </div>

    <!-- 筛选栏 -->
    <div class="filter-bar">
      <el-input
        v-model="searchKeyword"
        placeholder="搜索门店名称/地址"
        aria-label="搜索门店名称或地址"
        style="width: 200px"
        clearable
        @input="handleSearch"
      >
        <template #prefix>
          <el-icon><Search /></el-icon>
        </template>
      </el-input>

      <el-select v-model="filterStoreType" placeholder="按门店类型" aria-label="按门店类型筛选" style="width: 150px" multiple collapse-tags collapse-tags-tooltip clearable @change="handleSearch">
        <el-option label="已开业" value="已开业" />
        <el-option label="重点候选" value="重点候选" />
        <el-option label="一般候选" value="一般候选" />
      </el-select>

      <el-select v-model="filterCity" placeholder="按城市" aria-label="按城市筛选" style="width: 150px" multiple collapse-tags collapse-tags-tooltip clearable @change="handleSearch">
        <el-option v-for="city in cityList" :key="city" :label="city" :value="city" />
      </el-select>

      <el-select v-model="filterDistrict" placeholder="按区县" aria-label="按区县筛选" style="width: 150px" multiple collapse-tags collapse-tags-tooltip clearable @change="handleSearch">
        <el-option v-for="d in districtList" :key="d" :label="d" :value="d" />
      </el-select>

      <el-select v-model="filterStoreCategory" placeholder="按门店区分" aria-label="按门店区分筛选" style="width: 160px" multiple collapse-tags collapse-tags-tooltip clearable @change="handleSearch">
        <el-option v-for="c in categoryList" :key="c" :label="c" :value="c" />
      </el-select>

      <el-select v-model="filterBrand" placeholder="按品牌" aria-label="按品牌筛选" style="width: 160px" multiple collapse-tags collapse-tags-tooltip clearable @change="handleSearch">
        <el-option v-for="b in brandList" :key="b" :label="b" :value="b" />
      </el-select>

      <el-select v-model="filterStoreStatus" placeholder="按门店状态" aria-label="按门店状态筛选" style="width: 190px" multiple collapse-tags collapse-tags-tooltip clearable @change="handleSearch">
        <el-option v-for="s in storeStatusList" :key="s" :label="s" :value="s" />
      </el-select>

      <el-select v-model="filterMallType" placeholder="按商场类型" aria-label="按商场类型筛选" style="width: 160px" multiple collapse-tags collapse-tags-tooltip clearable @change="handleSearch">
        <el-option v-for="m in mallTypeList" :key="m" :label="m" :value="m" />
      </el-select>

      <!-- v1.13.455：字段设置入口。放在筛选区末尾（跟"共 N 条"挨着），
           因为它改的是"这张表怎么看"，属于视图控制而不是数据操作 -->
      <el-button plain @click="openFieldDialog">
        <el-icon><EditPen /></el-icon>字段设置
      </el-button>

      <span class="统计">共 {{ filteredMarkers.length }} 条数据</span>
      <el-button v-if="hasActiveFilters" type="warning" plain @click="handleClearFilters">
        <el-icon><Close /></el-icon>清除筛选
      </el-button>
    </div>

    <!-- 数据表格 -->
    <!-- v1.13.177 A 档（外部审计复核）：给表格所在区域定名，读屏可跳转到「我的门店数据表」。
         ⛔ 不要写 <caption> —— el-table 的默认插槽内容会被 EP 渲染进
            <div class="hidden-columns">（display:none），并不在 <table> 元素内 ⇒ caption 完全无效 -->
    <div class="data-table" role="region" :aria-label="`我的门店数据表，共 ${filteredMarkers.length} 条`">
      <el-table
        ref="tableRef"
        :data="paginatedMarkers"
        v-loading="markerStore.loading"
        border
        stripe
        row-key="id"
        style="width: 100%"
        @selection-change="handleSelectionChange"
        @sort-change="handleSortChange"
      >
        <!-- ⛔ 不要给 selection 列补 label —— EP 对 type="selection" 走 cellForced.selection.renderHeader，
             完全不读 column.label；表头渲染的是全选 checkbox，且它自带 aria-label
             （EP i18n key el.table.selectAllLabel ⇒ 中文 locale 下为「选择所有行」）。
             补 label 既不显示也不生效。 -->
        <el-table-column type="selection" width="45" reserve-selection :selectable="(row) => !isLocked(row)" />
        <!-- v1.13.455：列由 STORE_LIST_FIELDS × 该账号的字段设置动态生成。
             ⛔ 别再往这里手写 <el-table-column> —— 手写列不受「字段设置」控制，
                用户改完显示名/藏完列会发现自己那列还在，或改名没生效。
             渲染方式按 field.render 分支（name / population / typeTag / area），
             其余走 cellText（dash:true 的字段空值显示「-」，与改造前的静态列一致）。 -->
        <el-table-column
          v-for="f in visibleListFields"
          :key="f.key"
          :prop="f.render === 'population' ? undefined : f.key"
          :label="f.label"
          :width="f.width"
          :min-width="f.minWidth"
          :align="f.align || 'left'"
          :show-overflow-tooltip="!!f.overflow"
          :sortable="f.sortable ? 'custom' : false"
        >
          <template #default="{ row }">
            <!-- 门店名称：不用 show-overflow-tooltip（会给 .cell 加 overflow:hidden，
                 名称一长就把星级与「集团下发」标签整块裁掉）⇒ flex + 自身省略号 -->
            <div v-if="f.render === 'name'" class="cell-wrap">
              <span class="cell-name" :title="row.name">{{ row.name }}</span>
              <span v-if="getStoreStars(row.name) > 0" class="store-stars">
                {{ '⭐'.repeat(getStoreStars(row.name)) }}
              </span>
              <el-tag v-if="isLocked(row)" size="small" type="info" effect="plain" class="lock-tag">
                集团下发
              </el-tag>
            </div>

            <!-- 联通人口：显示最近一次购买的数据年月，超过 12 个月加 ⏰ 提醒 -->
            <template v-else-if="f.render === 'population'">
              <template v-if="getStoreLatestMonth(row.name)">
                <el-tooltip :content="isStoreMonthExpired(row.name) ? '数据距今超过12个月，建议更新' : '最近一次购买联通人口的数据年月'" placement="top">
                  <span style="cursor: pointer;">
                    <span v-if="isStoreMonthExpired(row.name)" style="margin-right: 2px; color: #f56c6c;">⏰</span>{{ getStoreLatestMonth(row.name) }}
                  </span>
                </el-tooltip>
              </template>
              <span v-else style="color: #c0c4cc;">-</span>
            </template>

            <el-tag v-else-if="f.render === 'typeTag'" :type="getStoreTypeTag(row.store_type)">
              {{ row.store_type || '-' }}
            </el-tag>

            <template v-else-if="f.render === 'area'">{{ row.store_area ? row.store_area + '㎡' : '-' }}</template>

            <!-- v1.13.536：自定义字段（值在 row.custom_fields JSON 里，按 field_key 取）；空值统一「-」，
                 一律文本插值（设计稿 v2 §5.2：自定义值不允许原始 HTML 渲染） -->
            <template v-else-if="f.render === 'custom'">
              <el-tag
                v-if="f.defType === 'select' && customFieldText(row, f.key)"
                size="small"
                type="info"
                effect="plain"
              >{{ customFieldText(row, f.key) }}</el-tag>
              <span v-else :class="{ 'custom-empty': !customFieldText(row, f.key) }">{{ customFieldText(row, f.key) || '-' }}</span>
            </template>

            <template v-else>{{ cellText(row, f) }}</template>
          </template>
        </el-table-column>

        <!-- v1.13.362（361-A）：触控目标 20×20 → 44×44。
             class-name="op-cell" 供样式块按指针类型定位这一列（EP 会把该 class 加到 td 上）；
             :width 在触屏下收窄到 164（3×2 网格），桌面端仍是 220 —— 见 script 里 actionColWidth。
             ⚠️ 宽度必须走绑定、不能用 CSS 覆盖：EP 把列宽写成 <col> 的行内 style，CSS 压不过它。 -->
        <el-table-column label="操作" :width="actionColWidth" fixed="right" class-name="op-cell">
          <template #default="{ row }">
            <!-- v1.13.177 A 档：操作列此前只有图标、无可访问名。
                 title 保留作鼠标悬浮提示，aria-label 定可访问名（二者并存，改动面最小）。
                 锁定行不整名替换（否则「编辑/删除」的功能语义消失）⇒ 用「编辑门店（已锁定）」 -->
            <el-button type="success" link @click="openSaleDialog([row])" title="录月度销售" aria-label="录入月度销售">
              <el-icon><Money /></el-icon>
            </el-button>
            <el-button type="primary" link :disabled="isLocked(row)" :title="isLocked(row) ? LOCK_TIP : '编辑'" :aria-label="isLocked(row) ? '编辑门店（已锁定）' : '编辑门店'" @click="handleEdit(row)">
              <el-icon><Edit /></el-icon>
            </el-button>
            <el-button type="success" link @click="handleLocate(row)" title="在地图中定位" aria-label="在地图中定位该门店">
              <el-icon><Location /></el-icon>
            </el-button>
            <!-- 📋 → Document 图标（174 emoji 清扫的存量遗漏；emoji 是按钮唯一内容时读屏只念「剪贴板」） -->
            <el-button type="warning" link @click="handleViewPurchase(row)" title="查看购买记录" aria-label="查看购买记录">
              <el-icon><Document /></el-icon>
            </el-button>
            <el-button type="danger" link :disabled="isLocked(row)" :title="isLocked(row) ? LOCK_TIP : '删除'" :aria-label="isLocked(row) ? '删除门店（已锁定）' : '删除门店'" @click="handleDelete(row)">
              <el-icon><Delete /></el-icon>
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <!-- 分页 -->
    <div class="pagination-container">
      <el-pagination
        v-model:current-page="currentPage"
        v-model:page-size="pageSize"
        :total="filteredMarkers.length"
        :page-sizes="[10, 20, 50, 100]"
        layout="total, sizes, prev, pager, next, jumper"
      />
    </div>

    <!-- 添加/编辑对话框 -->
    <el-dialog
      v-model="dialogVisible"
      :title="isEdit ? '编辑门店' : '添加门店'"
      width="700px"
    >
      <el-form ref="formRef" :model="form" :rules="rules" label-width="90px">
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="门店编号" prop="store_code">
              <el-input v-model="form.store_code" placeholder="如: BJ001" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="品牌" prop="brand">
              <el-input v-model="form.brand" placeholder="品牌名称" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="门店名称" prop="name">
              <el-input v-model="form.name" placeholder="门店名称" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="门店类型" prop="store_type">
              <el-select v-model="form.store_type" placeholder="请选择" style="width: 100%">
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

        <el-divider content-position="left">经营信息</el-divider>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="开店日期" prop="open_date">
              <el-input v-model="form.open_date" placeholder="如: 2024-01-01" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="营业时间" prop="business_hours">
              <el-input v-model="form.business_hours" placeholder="如: 08:00-22:00" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="6">
            <el-form-item label="面积(㎡)" prop="store_area">
              <el-input-number v-model="form.store_area" :min="0" style="width: 100%" />
            </el-form-item>
          </el-col>
          <el-col :span="6">
            <el-form-item label="月租金(元)" prop="rent">
              <!-- 414：这里才是「月租金」的唯一录入处 ——
                   候选点位详情的「月租金」与开店测算的默认成本都从 markers.rent 取。
                   ⛔ 别改成「元/㎡/月」：那是销售预测里的单价，两者口径不同（这里是整店月租总额）。 -->
              <el-input-number v-model="form.rent" :min="0" :step="1000" style="width: 100%" />
            </el-form-item>
          </el-col>
          <el-col :span="6">
            <el-form-item label="座位数" prop="seats">
              <el-input-number v-model="form.seats" :min="0" style="width: 100%" />
            </el-form-item>
          </el-col>
          <el-col :span="6">
            <el-form-item label="门幅面积" prop="frontage">
              <el-input-number v-model="form.frontage" :min="0" style="width: 100%" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="门店区分" prop="store_category">
              <el-select v-model="form.store_category" placeholder="请选择" style="width: 100%">
                <el-option v-for="c in markerStore.storeCategories" :key="c" :label="c" :value="c" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="门店状态" prop="store_status">
              <el-input v-model="form.store_status" placeholder="门店状态" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="商场类型" prop="mall_type">
              <el-input v-model="form.mall_type" placeholder="商场类型" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="商圈类型" prop="trade_area_type">
              <el-input v-model="form.trade_area_type" placeholder="商圈类型" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="经度" prop="longitude">
              <el-input-number v-model="form.longitude" :precision="6" :step="0.001" :min="-180" :max="180" style="width: 100%" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="纬度" prop="latitude">
              <el-input-number v-model="form.latitude" :precision="6" :step="0.001" :min="-90" :max="90" style="width: 100%" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="备注" prop="description">
          <el-input v-model="form.description" type="textarea" :rows="2" placeholder="备注信息" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="handleSave">确定</el-button>
      </template>
    </el-dialog>

    <!-- 导入对话框 -->
    <el-dialog v-model="importDialogVisible" title="导入门店数据" width="500px">
      <div class="import-tips">
        <p>请上传CSV格式文件，支持以下字段：</p>
        <ul>
          <li>store_code - 门店编号</li>
          <li>brand - 品牌</li>
          <li>name - 门店名称（必填）</li>
          <li>store_type - 门店类型（已开业/重点候选/一般候选）</li>
          <li>city - 城市</li>
          <li>district - 区县</li>
          <li>address - 地址</li>
          <li>open_date - 开店日期</li>
          <li>business_hours - 营业时间</li>
          <li>store_area - 门店面积</li>
          <li>seats - 座位数</li>
          <li>frontage - 门幅面积</li>
          <li>store_category - 门店区分</li>
          <li>store_status - 门店状态（正常/闭店/停业）</li>
          <li>mall_type - 商场类型</li>
          <li>trade_area_type - 商圈类型</li>
          <li>latitude - 纬度（必填）</li>
          <li>longitude - 经度（必填）</li>
        </ul>
        <el-link type="primary" @click="downloadTemplate">下载模板</el-link>
      </div>
      <el-upload
        ref="uploadRef"
        :auto-upload="false"
        :limit="1"
        accept=".csv"
        :on-change="handleFileChange"
        drag
      >
        <el-icon class="el-icon--upload"><Upload /></el-icon>
        <div class="el-upload__text">将文件拖到此处，或<em>点击上传</em></div>
      </el-upload>
      <el-progress v-if="importing" :percentage="importProgress" :stroke-width="16" style="margin: 16px 0" :status="importProgress >= 100 ? 'success' : undefined" />
      <template #footer>
        <el-button @click="importDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="importing" @click="handleImportConfirm">确定导入</el-button>
      </template>
    </el-dialog>

    <!-- 导入自定义字段值（v1.13.537）：按门店编号/门店名匹配**已有门店**，写入 custom_fields；
         不新建门店、不改系统字段、不刷 updated_at（设计稿 v2 §6/§10.2）。 -->
    <el-dialog v-model="customImportDialogVisible" title="导入自定义字段值" width="580px">
      <template v-if="customImportStep === 1">
        <div class="import-tips">
          <p>按<b>门店编号</b>（优先）或<b>门店名称</b>匹配当前账号下已有门店，把表格里的自定义字段列写入对应门店：</p>
          <ul>
            <li>表头要有「<b>门店编号</b>」或「<b>门店名称</b>」用于定位门店（编号在库里查不到时用店名兜底）；</li>
            <li>其余列的表头写成自定义字段的<b>显示名</b>或 <code>cf_编号</code>；未识别列会忽略并提示，<b>不会</b>自动建字段；</li>
            <li>只写自定义字段值，<b>不新建门店、不改系统字段</b>；空单元格不会清空已有值；</li>
            <li>格式不符的值只跳过该值；单行自定义字段总值超 8KB 时跳过该行自定义值。</li>
          </ul>
          <el-link type="primary" @click="downloadCustomImportTemplate">下载字段导入模板</el-link>
        </div>
        <el-upload
          ref="customUploadRef"
          :auto-upload="false"
          :limit="1"
          accept=".csv"
          :on-change="handleCustomFileChange"
          drag
        >
          <el-icon class="el-icon--upload"><Upload /></el-icon>
          <div class="el-upload__text">将文件拖到此处，或<em>点击上传</em></div>
        </el-upload>
        <el-progress v-if="customImporting" :stroke-width="16" :percentage="100" :indeterminate="true" style="margin: 16px 0" />
      </template>

      <template v-else-if="customImportResult">
        <el-alert type="success" :closable="false" :title="customImportResult.message || '导入完成'" show-icon />
        <div v-if="customImportStats.length" class="ci-section">
          <div class="ci-title">处理明细</div>
          <ul class="ci-list">
            <li v-for="item in customImportStats" :key="item.key">{{ item.text }}</li>
          </ul>
        </div>
        <div v-if="customImportResult.unrecognizedColumns?.length" class="ci-section">
          <div class="ci-title">未识别列（已忽略，未建字段）</div>
          <div class="ci-chips">
            <el-tag v-for="c in customImportResult.unrecognizedColumns" :key="c" size="small" type="warning" effect="plain">{{ c }}</el-tag>
          </div>
          <div class="ci-hint">如需导入，请先到「字段设置 → 自定义字段」新增同名字段，或把表头改为字段显示名/编号。</div>
        </div>
        <div v-if="customImportResult.ignoredSystemColumns?.length" class="ci-section">
          <div class="ci-title">系统字段列（本功能不修改）</div>
          <div class="ci-chips">
            <el-tag v-for="c in customImportResult.ignoredSystemColumns" :key="c" size="small" type="info" effect="plain">{{ c }}</el-tag>
          </div>
        </div>
        <div v-if="customImportResult.duplicateColumns?.length" class="ci-section">
          <div class="ci-title">重复列（只取第一列）</div>
          <ul class="ci-list">
            <li v-for="d in customImportResult.duplicateColumns" :key="d.header">「{{ d.header }}」与「{{ d.usedHeader }}」都对应「{{ d.label }}」，已取前者</li>
          </ul>
        </div>
        <div v-if="customImportResult.byField?.errors?.length" class="ci-section">
          <div class="ci-title">格式不符的值（已跳过该值）</div>
          <ul class="ci-list">
            <li v-for="e in customImportResult.byField.errors" :key="e.label">{{ e.label }}：{{ e.count }} 个</li>
          </ul>
        </div>
        <div v-if="customImportResult.byField?.requiredMissing?.length" class="ci-section">
          <div class="ci-title">必填字段缺失提醒（已照常导入）</div>
          <ul class="ci-list">
            <li v-for="e in customImportResult.byField.requiredMissing" :key="e.label">{{ e.label }}：{{ e.count }} 行未填</li>
          </ul>
        </div>
        <div v-if="customImportResult.ambiguousSamples?.length" class="ci-section">
          <div class="ci-title">匹配到多家门店（已跳过，需人工处理）</div>
          <ul class="ci-list">
            <li v-for="a in customImportResult.ambiguousSamples" :key="a.row">第 {{ a.row }} 行：编号「{{ a.storeCode || '—' }}」/ 店名「{{ a.name || '—' }}」命中 {{ a.count }} 家</li>
          </ul>
        </div>
      </template>

      <template #footer>
        <el-button @click="customImportDialogVisible = false">{{ customImportStep === 2 ? '完成' : '取消' }}</el-button>
        <el-button v-if="customImportStep === 1" type="primary" :loading="customImporting" @click="handleCustomImportConfirm">开始导入</el-button>
      </template>
    </el-dialog>

    <!-- 地址解析对话框 -->
    <el-dialog v-model="geocodeDialogVisible" title="地址解析" width="900px" draggable>
      <!-- 步骤1：上传CSV -->
      <div v-if="geocodeStep === 1">
        <el-alert type="info" :closable="false" style="margin-bottom: 16px">
          <template #title>
            请上传含地址信息的 CSV 文件，每行一条记录，支持字段：
            <b>name（门店名称）</b>、<b>address（地址）</b>、city（城市）、district（区县）
          </template>
        </el-alert>
        <el-upload
          ref="geocodeUploadRef"
          :auto-upload="false"
          :limit="1"
          accept=".csv"
          :on-change="handleGeocodeFileChange"
          drag
        >
          <el-icon class="el-icon--upload"><Upload /></el-icon>
          <div class="el-upload__text">将文件拖到此处，或<em>点击上传</em></div>
          <template #tip>
            <div class="el-upload__tip">
              CSV 文件需包含 <b>name</b> 和 <b>address</b> 列，其他列将原样保留
            </div>
          </template>
        </el-upload>
      </div>

      <!-- 步骤2：预览解析结果 -->
      <div v-if="geocodeStep === 2">
        <el-alert type="success" :closable="false" style="margin-bottom: 12px">
          共 {{ geocodeResults.length }} 条记录，解析成功 <b>{{ geocodeSuccessCount }}</b> 条，失败 <b>{{ geocodeResults.length - geocodeSuccessCount }}</b> 条
        </el-alert>
        <el-table :data="geocodeResults" max-height="350" border stripe size="small">
          <el-table-column prop="name" label="门店名称" min-width="120" show-overflow-tooltip />
          <el-table-column prop="address" label="原始地址" min-width="180" show-overflow-tooltip />
          <el-table-column label="状态" width="80" align="center">
            <template #default="{ row }">
              <el-tag v-if="row.success" type="success" size="small">✓ 成功</el-tag>
              <el-tooltip v-else :content="row.error" placement="top">
                <el-tag type="danger" size="small">✗ 失败</el-tag>
              </el-tooltip>
            </template>
          </el-table-column>
          <el-table-column label="解析结果" min-width="200">
            <template #default="{ row }">
              <span v-if="row.success" style="color: #67c23a">
                {{ row.formatted_address || '' }}<br>
                <span style="font-size: 12px; color: #999">
                  坐标: {{ row.longitude?.toFixed(6) }}, {{ row.latitude?.toFixed(6) }}
                </span>
              </span>
              <span v-else style="color: #f56c6c; font-size: 12px">{{ row.error }}</span>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <template #footer>
        <el-button v-if="geocodeStep === 1" @click="geocodeDialogVisible = false">取消</el-button>
        <el-button v-if="geocodeStep === 1" type="primary" :disabled="!geocodeCsvFile" :loading="geocodeParsing" @click="handleParseGeocode">
          解析地址
        </el-button>
        <template v-if="geocodeStep === 2">
          <el-button @click="handleGeocodeExport">导出CSV</el-button>
          <el-button type="success" :loading="geocodeImporting" @click="handleGeocodeImport">
            导入到门店库
          </el-button>
        </template>
      </template>
    </el-dialog>

    <!-- 门店清洗（v1.13.288 更名，原「台账清洗」）：同品牌贴邻检测 → 合并 / 撤销 -->
    <el-dialog v-model="dedupVisible" title="门店清洗" width="900px" draggable :close-on-click-modal="false">
      <p class="dedup-note">
        只在<b>同一品牌</b>内判定，并按形态分三档：
        <span class="tag-hint k-duplicate">编码相同</span>同一条记录录了两遍，可合并；
        <span class="tag-hint k-dualFormat">双店型</span>编码不同且面积差 2 倍以上 ——
        同一商场里的大店（堂食）＋小店（外卖/档口），是两家真店，<b>不可合并</b>；
        <span class="tag-hint k-suspected">待确认</span>判不出来（面积缺失或相差不大），需要你看一眼。
        50~300m 的邻近门店只列出、不给合并入口；跨品牌一律不报，后端也会拒绝跨品牌合并。
      </p>

      <div v-if="dedupLoading" class="dedup-loading">
        <el-icon class="is-loading"><Loading /></el-icon> 正在检测…
      </div>

      <template v-else>
        <div class="dedup-stats">
          <span>门店记录 <b>{{ dedupStats.total || 0 }}</b></span>
          <span>可评估 <b>{{ dedupStats.valid || 0 }}</b></span>
          <span>疑似重复 <b class="warn">{{ dedupMergeableGroups }}</b> 组</span>
          <span v-if="dedupStats.dualFormatGroups">双店型 <b class="info">{{ dedupStats.dualFormatGroups }}</b> 组（不可合并）</span>
          <span>冗余记录 <b class="warn">{{ dedupStats.redundantRecords || 0 }}</b> 条</span>
          <span>去重后独立门店 <b>{{ dedupStats.distinctStores || 0 }}</b></span>
          <span v-if="dedupStats.skipped">缺坐标跳过 <b>{{ dedupStats.skipped }}</b></span>
        </div>

        <div v-if="dedupStats.truncated" class="dedup-warn">门店数过多，已跳过检测，请按城市分批处理。</div>

        <div v-if="dedupVisibleGroups.length === 0" class="dedup-empty">
          <el-empty
            :image-size="60"
            :description="dedupAllGroups.length === 0 ? '没有发现疑似重复录入' : '已把 ' + dedupAllGroups.length + ' 组标记为「两家不同门店」'"
          >
            <el-button v-if="dedupAllGroups.length > 0" size="small" @click="resetDedupIgnored">恢复这些提示</el-button>
          </el-empty>
        </div>

        <div v-else class="dedup-list">
          <div v-for="(g, gi) in dedupVisibleGroups" :key="g.key" class="dedup-group">
            <div class="dedup-group-head">
              <span class="dg-idx">{{ gi + 1 }}</span>
              <span class="dg-brand">{{ g.brand || '品牌未填' }}</span>
              <span class="dg-kind" :class="'k-' + g.kind">{{ dedupKindLabel(g.kind) }}</span>
              <span class="dg-meta">{{ g.size }} 条 · 组内最远相距 {{ g.maxDistanceM }}m</span>
            </div>
            <p v-if="g.reason" class="dg-reason">{{ g.reason }}</p>
            <label v-for="s in g.stores" :key="s.id" class="dedup-row"
                   :class="{ keep: g.mergeable && dedupChoice[g.key] === s.id, 'no-pick': !g.mergeable }">
              <input
                v-if="g.mergeable"
                type="radio"
                :name="'dedup-' + g.key"
                :value="s.id"
                :checked="dedupChoice[g.key] === s.id"
                @change="dedupChoice[g.key] = s.id"
              />
              <span class="dr-name">{{ s.name || '(未命名)' }}</span>
              <!-- 同组内城市必然相同 ⇒ 只显示区+地址，避免「上海 · 宝山区 · 上海市宝山区…」重复 -->
              <span class="dr-meta">{{ [s.district, s.address].filter(Boolean).join(' · ') || (s.city || '无地址') }}</span>
              <span class="dr-tags">
                <!-- 🔴 接口返回的是 storeCode / storeArea（camelCase），这里必须兼容两种写法，
                     否则标签永远不渲染（282 起一直静默缺失）。双店型两组常常同名，
                     编码与面积正是让用户分辨「哪家是大店」的唯一线索。 -->
                <el-tag v-if="dedupStoreCode(s)" size="small" type="success">{{ dedupStoreCode(s) }}</el-tag>
                <el-tag v-if="dedupStoreArea(s)" size="small">{{ dedupStoreArea(s) }}㎡</el-tag>
              </span>
            </label>
            <div class="dedup-group-foot">
              <span class="dg-hint">{{ g.mergeable ? '选一条保留，其余隐藏（可撤销）' : '两家并存，不提供合并' }}</span>
              <div>
                <el-button size="small" @click="ignoreDedupGroup(g)">{{ g.mergeable ? '确认是两家' : '知道了，不再提示' }}</el-button>
                <el-button v-if="g.mergeable" size="small" type="primary" :loading="dedupMergingKey === g.key" @click="mergeDedupGroup(g)">合并为一家</el-button>
              </div>
            </div>
          </div>
        </div>

        <div v-if="dedupLastMerge" class="dedup-undo">
          <el-alert type="success" :closable="false" show-icon>
            <template #title>
              已把 {{ dedupLastMerge.count }} 条合并进「{{ dedupLastMerge.label }}」
              <el-button link type="primary" size="small" @click="undoDedupMerge">撤销</el-button>
            </template>
          </el-alert>
        </div>

        <div v-if="(dedupData.nearbyPairs || []).length" class="dedup-nearby">
          <el-button link type="primary" @click="dedupShowNearby = !dedupShowNearby">
            {{ dedupShowNearby ? '收起' : '查看' }} {{ dedupData.nearbyPairs.length }} 对邻近门店（50~300m）
          </el-button>
          <div v-if="dedupShowNearby" class="dedup-pair-list">
            <div v-for="(p, pi) in dedupData.nearbyPairs" :key="pi" class="dedup-pair">
              <span class="dp-dist">{{ p.distanceM }}m</span>
              <span>{{ p.stores[0].name }}</span>
              <span class="dp-vs">↔</span>
              <span>{{ p.stores[1].name }}</span>
              <el-tag v-if="p.brandUnknown" size="small" type="warning">品牌缺失，需人工判断</el-tag>
              <el-tag v-else-if="p.kind === 'dualFormat'" size="small" type="info">双店型</el-tag>
            </div>
            <p class="dp-hint">这一档距离更像「同商圈的两家真店」，所以只列出来、不提供合并按钮。</p>
          </div>
        </div>
      </template>

      <template #footer>
        <span class="dedup-foot-note">合并只隐藏不删除、可撤销；跨品牌与「双店型」永远不会被合并（后端同样会拒绝）</span>
        <el-button @click="dedupVisible = false">关闭</el-button>
        <el-button type="primary" :loading="dedupLoading" @click="loadDedup">重新检测</el-button>
      </template>
    </el-dialog>

    <!-- 门店对比对话框 -->
    <el-dialog v-model="storeCompareVisible" :title="'半径 ' + formatKm(storeCompareRadius * 1000) + ' 门店对比'" width="900px" draggable :show-close="true" @close="storeCompareVisible = false">
      <template v-if="storeCompareStep === 1">
        <!-- v1.13.468：分析半径由「0.5 起步的数字框」改成下拉，只列**库里真有购买数据**的档位。
             原实现有两个坑：① 生产库存在 320 档，而 min=0.5/step=0.5 根本选不到它；
             ② 能选到没人买过的半径，选完进分析才发现整列「无数据」。 -->
        <div style="margin-bottom: 15px; display: flex; align-items: center; gap: 12px;">
          <span style="font-size: 13px; color: #666;">分析半径：</span>
          <el-select v-model="storeCompareRadius" size="small" placeholder="请选择半径"
            style="width: 150px;" :disabled="!storeCompareRadiusOptions.length">
            <el-option v-for="r in storeCompareRadiusOptions" :key="r" :label="formatKm(r * 1000)" :value="r" />
          </el-select>
        </div>
        <div style="margin-bottom: 12px; display: flex; align-items: center; gap: 10px;">
          <el-input v-model="storeCompareKeyword" placeholder="输入门店名称搜索" style="width: 300px;" clearable>
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
          <span style="font-size: 12px; color: #999;">请选择 2-5 家门店进行对比</span>
        </div>
        <div v-show="storeCompareSelected.length > 0" style="margin-bottom: 12px;">
          <div style="font-size: 12px; color: #666; margin-bottom: 6px;">已选择 ({{ storeCompareSelected.length }}/5)：</div>
          <el-tag v-for="store in storeCompareSelected" :key="store.id" closable @close="removeStoreCompare(store)" style="margin-right: 8px; margin-bottom: 4px;">
            {{ store.name }}
          </el-tag>
        </div>
        <div v-if="!storeCompareRadiusOptions.length" style="padding: 32px 12px; text-align: center; color: #999; font-size: 13px; border: 1px dashed #dcdfe6; border-radius: 4px;">
          当前账号还没有联通人口购买记录，请先购买或导入数据后再做对比
        </div>
        <div v-else style="max-height: 300px; overflow-y: auto; border: 1px solid #ebeef5; border-radius: 4px;">
          <div v-for="store in storeCompareFiltered" :key="store.id"
            style="display: flex; align-items: center; padding: 8px 12px; cursor: pointer; border-bottom: 1px solid #f0f0f0;"
            :style="{ background: storeCompareSelected.some(s => s.id === store.id) ? 'var(--el-color-primary-light-9)' : 'white' }"
            @click="toggleStoreCompare(store)">
            <el-button :type="storeCompareSelected.some(s => s.id === store.id) ? 'primary' : 'default'" size="small" style="margin-right: 12px;" @click.stop="toggleStoreCompare(store)">
              {{ storeCompareSelected.some(s => s.id === store.id) ? '已选' : '选择' }}
            </el-button>
            <div>
              <div style="font-size: 14px; font-weight: 500;">{{ store.name }}</div>
              <div style="font-size: 12px; color: #999;">
                {{ store.brand || '-' }} | {{ store.city || '-' }}{{ store.district ? ' ' + store.district : '' }}
              </div>
            </div>
          </div>
        </div>
        <!-- v1.13.468：点了半径就只剩「这家店买过该档」的店，必须说清被隐藏了多少，
             否则用户会以为门店丢了（3097 家门店里目前只有十几家有购买记录）。 -->
        <div v-if="storeCompareRadiusOptions.length" style="margin-top: 8px; font-size: 12px; color: #999;">
          共 {{ storeCompareFiltered.length }} 家门店<template v-if="storeCompareHiddenCount > 0">（已隐藏 {{ storeCompareHiddenCount }} 家未购买 {{ formatKm(storeCompareRadius * 1000) }} 数据）</template>
        </div>
      </template>

      <template v-if="storeCompareStep === 2">
        <div style="max-height: 550px; overflow-y: auto;">
          <div v-if="storeCompareResults.length === 0" style="text-align:center;padding:40px;color:#999;">
            暂无对比数据
          </div>
          <el-table v-else :data="storeCompareTableData" border stripe size="small" max-height="450" :header-cell-style="{ fontWeight: 'bold', color: '#333', background: '#fdf6ec', fontSize: '14px' }">
            <el-table-column label="指标" width="140" align="right">
              <template #default="{ row }">
                <span style="font-weight: bold; font-size: 14px;">{{ row.field }}</span>
              </template>
            </el-table-column>
            <el-table-column v-for="(r, idx) in storeCompareResults" :key="r.id" :label="r.name" align="right">
              <!-- v1.13.430：表头第二行 = 数据年月 + 来源（导入 / 购买）。
                   导入行来自 Excel 报表，月份是报表导出时点，不是当期；不标会被误读成同期数据。 -->
              <template #header>
                <div class="cmp-head">
                  <div class="cmp-head__name">{{ r.name }}</div>
                  <div class="cmp-head__meta">
                    <template v-if="r.hasData">
                      <div class="cmp-head__line">
                        <span>{{ r.dataMonth || '月份未标' }}</span>
                        <span class="cmp-head__dot">·</span>
                        <span :class="r.isImport ? 'cmp-src--import' : 'cmp-src--buy'">{{ r.isImport ? '导入' : '购买' }}</span>
                      </div>
                      <!-- v1.13.431：容差 ±500 米内命中了别的档 ⇒ 单独一行写「实际 X 公里」。
                           ⛔ 不要并进来源那行：`202606 · 购买 · 实际 1 公里` 在 900px 弹窗
                           （列宽约 229px）里会把三列的表头文字挤到一起，实测几乎贴边。 -->
                      <div v-if="r.radiusMismatch" class="cmp-head__line">
                        <span class="cmp-radius--actual"
                          :title="`该门店没有 ${formatKm(storeCompareRadius * 1000)} 数据，本次用的是 ${formatKm(r.actualRadiusM)} 的记录`">实际 {{ formatKm(r.actualRadiusM) }}</span>
                      </div>
                    </template>
                    <span v-else class="cmp-src--none">无购买记录</span>
                  </div>
                </div>
              </template>
              <template #default="{ row }">
                <!-- v1.13.431：文案与表头统一为「无数据」——「未购买」对「只有别的半径」是错的
                     （那家店确实买过，只是没买这一档），原因由表头与底部提示说清 -->
                <span v-if="!r.exactRadiusMatch && row.field !== '圆内门店数' && row.field !== '圆内竞品数'" style="color: #f56c6c; font-size: 12px;">无数据</span>
                <span v-else-if="row.values[idx] === '—'" style="color: #ccc;">—</span>
                <span v-else :style="{ color: getCompareCellStyle(row.nums, idx), fontWeight: 'bold', fontSize: '14px' }">
                  {{ row.values[idx] }}<span v-if="isTwoStoreCompare && row.maxIndex === idx && row.maxPct !== null && row.field !== '圆内门店数' && row.field !== '圆内竞品数'" style="color: #e64545; font-size: 12px; font-weight: bold;">（{{ row.maxPct }}%）</span>
                </span>
              </template>
            </el-table-column>
          </el-table>
          <!-- v1.13.431：原「您未购买设置半径（X公里）的联通人口数据」一刀切，把
               「没买过」（只能先购买/导入）和「只有别的半径」（改个半径就能看）说成一回事。
               现改为点名 + 原因，颜色也从错误红降为 warning（多数情况只需改半径）。 -->
          <div v-if="storeCompareMissingTip" style="margin-top: 10px; padding: 12px; background: #fdf6ec; border-radius: 4px; font-size: 13px; color: #916012; border: 1px solid #faecd8; line-height: 1.5;">
            <el-icon><WarningFilled /></el-icon> {{ storeCompareMissingTip }}
          </div>
        </div>
      </template>

      <template #footer>
        <el-button @click="storeCompareVisible = false">关闭</el-button>
        <el-button v-if="storeCompareStep === 1" type="primary" :disabled="storeCompareSelected.length < 2" :loading="storeCompareLoading" @click="startStoreCompare">开始分析</el-button>
        <el-button v-if="storeCompareStep === 2" @click="storeCompareStep = 1; storeCompareResults = []; storeCompareTableData = []">重新选择</el-button>
      </template>
    </el-dialog>

    <!-- 相似店对话框 -->
    <el-dialog v-model="storeSimilarVisible" title="相似店" width="800px" draggable :show-close="true" @close="storeSimilarVisible = false">
      <template v-if="!storeSimilarDone">
        <el-form label-width="120px" style="margin-bottom: 12px;">
          <el-form-item label="选择半径">
            <el-select v-model="storeSimilarRadius" placeholder="请选择分析半径" style="width: 200px;">
              <el-option v-for="r in storeSimilarRadiusOptions" :key="r" :label="r + '公里'" :value="r" />
            </el-select>
            <span style="margin-left: 10px; font-size: 12px; color: #999;">从购买履历中读取</span>
          </el-form-item>
          <el-form-item label="基准门店">
            <el-input v-model="storeSimilarKeyword" placeholder="输入门店名称搜索" style="width: 260px;" clearable>
              <template #prefix><el-icon><Search /></el-icon></template>
            </el-input>
            <span style="margin-left: 10px; font-size: 12px; color: #999;">选择一家门店作为相似度基准</span>
          </el-form-item>
        </el-form>
        <div style="max-height: 260px; overflow-y: auto; border: 1px solid #ebeef5; border-radius: 4px; margin-bottom: 12px;">
          <div v-for="store in storeSimilarFiltered" :key="store.id"
            style="display: flex; align-items: center; padding: 8px 12px; cursor: pointer; border-bottom: 1px solid #f0f0f0;"
            :style="{ background: storeSimilarSelected?.id === store.id ? 'var(--el-color-primary-light-9)' : 'white' }"
            @click="storeSimilarSelected = store">
            <el-button :type="storeSimilarSelected?.id === store.id ? 'primary' : 'default'" size="small" style="margin-right: 12px;">
              {{ storeSimilarSelected?.id === store.id ? '已选' : '选择' }}
            </el-button>
            <div>
              <div style="font-size: 14px; font-weight: 500;">{{ store.name }}</div>
              <div style="font-size: 12px; color: #999;">
                {{ store.brand || '-' }} | {{ store.city || '-' }}{{ store.district ? ' ' + store.district : '' }}
              </div>
            </div>
          </div>
          <div v-if="storeSimilarFiltered.length === 0" style="text-align:center;padding:24px;color:#999;font-size:13px;">无匹配门店</div>
        </div>
        <div style="font-size: 12px; color: #999;">共 {{ storeSimilarFiltered.length }} 家门店</div>
        <div v-if="storeSimilarLoading" style="text-align: center; padding: 30px;">
          <el-icon class="is-loading" style="font-size: 28px;"><Loading /></el-icon>
          <p style="margin-top: 10px; color: #666;">正在寻找相似门店...</p>
        </div>
      </template>

      <template v-if="storeSimilarDone">
        <div style="max-height: 500px; overflow-y: auto;">
          <div v-if="storeSimilarResults.length === 0" style="text-align:center;padding:40px;color:#999;">
            未找到相似门店
          </div>
          <div v-else>
            <div style="margin-bottom: 12px; padding: 10px 14px; background: #f5f7fa; border-radius: 6px; font-size: 13px; color: #666;">
              基准门店：<b style="color: #e64545;">{{ storeSimilarSelected?.name }}</b>（半径 {{ storeSimilarRadius }} 公里），按数据相似度排序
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
        <el-button v-if="!storeSimilarDone" type="primary" :disabled="!storeSimilarRadius || !storeSimilarSelected || storeSimilarLoading" :loading="storeSimilarLoading" @click="startStoreSimilar">寻找</el-button>
        <el-button v-if="storeSimilarDone" @click="resetStoreSimilar">重新选择</el-button>
      </template>
    </el-dialog>

    <!-- 门店排名对话框 -->
    <el-dialog v-model="rankingVisible" title="门店排名" width="750px" draggable :show-close="true" @close="rankingVisible = false">
      <div v-if="!rankingDone">
        <el-form label-width="120px" style="margin-bottom: 16px;">
          <el-form-item label="选择半径">
            <el-select v-model="rankingRadius" placeholder="请选择分析半径" style="width: 200px;">
              <el-option v-for="r in rankingRadiusOptions" :key="r" :label="r + '公里'" :value="r" />
            </el-select>
            <span style="margin-left: 10px; font-size: 12px; color: #999;">从购买履历中读取</span>
          </el-form-item>
        </el-form>
        <div v-if="rankingLoading" style="text-align: center; padding: 40px;">
          <el-icon class="is-loading" style="font-size: 32px;"><Loading /></el-icon>
          <p style="margin-top: 12px; color: #666;">正在计算门店排名...</p>
        </div>
      </div>

      <div v-if="rankingDone" style="max-height: 550px; overflow-y: auto;">
        <div v-for="(group, gIdx) in rankingResults" :key="gIdx" style="margin-bottom: 20px;">
          <div style="font-size: 15px; font-weight: bold; color: #333; margin-bottom: 10px; padding: 8px 12px; background: #f5f7fa; border-radius: 4px;">
            {{ group.title }}
          </div>
          <div style="display: flex; gap: 16px;">
            <div style="flex: 1;">
              <div style="font-size: 13px; font-weight: bold; color: #e64545; margin-bottom: 6px; text-align: center;">前10</div>
              <div v-for="(s, sIdx) in group.top10" :key="s.name" style="display: flex; justify-content: space-between; padding: 4px 8px; border-bottom: 1px solid #f0f0f0; font-size: 13px;">
                <span><span style="color: #999; margin-right: 6px;">{{ sIdx + 1 }}</span>{{ s.name }}</span>
                <span style="font-weight: bold; color: #e64545;">{{ s.value.toLocaleString() }}</span>
              </div>
            </div>
            <div style="flex: 1;">
              <div style="font-size: 13px; font-weight: bold; color: var(--brand-primary); margin-bottom: 6px; text-align: center;">后10</div>
              <div v-for="(s, sIdx) in group.bottom10" :key="s.name" style="display: flex; justify-content: space-between; padding: 4px 8px; border-bottom: 1px solid #f0f0f0; font-size: 13px;">
                <span><span style="color: #999; margin-right: 6px;">{{ sIdx + 1 }}</span>{{ s.name }}</span>
                <span style="font-weight: bold; color: var(--brand-primary);">{{ s.value.toLocaleString() }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <template #footer>
        <el-button @click="rankingVisible = false">关闭</el-button>
        <el-button v-if="!rankingDone" type="primary" :disabled="!rankingRadius || rankingLoading" :loading="rankingLoading" @click="startRanking">开始排名</el-button>
        <el-button v-if="rankingDone" @click="resetRanking">重新选择</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="saleDialogVisible" width="1040px" :close-on-click-modal="false">
      <template #header>
        <span class="dlg-title"><AppIcon><EditPen /></AppIcon>门店年度销售录入</span>
      </template>
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:8px;">
        <span style="font-size:13px;color:#555;">年份</span>
        <!-- A 档（v1.13.356）：旁边这个 <span>年份</span> 只是视觉像标签，没有 for/id 关联
             ⇒ 读屏只念「组合框」。补 aria-label 才是程序可读的名称 -->
        <el-select v-model="saleYear" aria-label="录入年份" style="width:110px" @change="onSaleYearChange">
          <el-option v-for="y in saleYearOptions" :key="y" :label="y + ' 年'" :value="y" />
        </el-select>
        <span style="font-size:12px;color:var(--text-secondary);">录入该店当年总销售额；同店同年重复保存将覆盖原数据</span>
      </div>
      <div style="display:flex;align-items:flex-start;gap:6px;margin-bottom:12px;padding:8px 10px;background:#f4f8ff;border-radius:6px;">
        <AppIcon style="color: var(--brand-primary);"><Lock /></AppIcon>
        <span style="font-size:12px;color:#5a6b85;line-height:1.6;">
          销售数据<b>仅您本人账号可见</b>——平台侧只统计「录入条数」、看不到金额；集团「同步下发」不含销售记录，报告与导出均不含销售额。
          <span style="color:#e6a23c;">（门店若被划拨给集团其他成员，销售记录会随门店一并转移）</span><br/>
          不便填精确值时，可切换为<b>「档位」</b>录入：只给金额区间，系统按区间中点参与测算，精度略低但不会暴露具体营业额。
        </span>
      </div>
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:12px;">
        <el-button size="small" @click="downloadSaleTemplate"><AppIcon class="icon-text"><Download /></AppIcon>下载模板</el-button>
        <el-button size="small" type="primary" plain :loading="saleImporting" @click="saleFileInput?.click()"><AppIcon class="icon-text"><Upload /></AppIcon>上传 Excel</el-button>
        <input ref="saleFileInput" type="file" accept=".xlsx,.xls" style="display:none" @change="handleSaleImport" />
        <span style="font-size:12px;color:var(--text-secondary);">按「门店编号」匹配（编号优先，名称兜底）</span>
      </div>
      <el-table :data="saleRows" max-height="360" size="small">
        <el-table-column label="门店" width="270">
          <template #default="{ row }">
            <div>{{ row.name }}</div>
            <div style="font-size:11px;color:var(--text-secondary);margin-top:2px;line-height:1.5;">
              <template v-for="(c, i) in row.yearCells" :key="c.year">
                <span :style="c.text === '-' ? '' : (c.isBand ? 'color:#e6a23c;' : 'color: var(--brand-primary);')" :title="c.title">{{ c.year }}: {{ c.text }}</span><template v-if="i < row.yearCells.length - 1"><span style="margin:0 5px;">·</span></template>
              </template>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="年销售额" width="320">
          <template #default="{ row }">
            <el-radio-group v-model="row.saleMode" size="small" style="margin-bottom:6px" @change="onSaleModeChange(row)">
              <el-radio value="exact">精确值</el-radio>
              <el-radio value="band">档位</el-radio>
            </el-radio-group>
            <el-input-number v-if="row.saleMode === 'exact'" v-model="row.salesAmount" :min="0" :controls="false" style="width:180px" placeholder="万元" />
            <el-select v-else v-model="row.salesBand" placeholder="选择金额区间" style="width:180px">
              <el-option v-for="o in SALES_BAND_OPTIONS" :key="o.value" :label="o.label" :value="o.value" />
            </el-select>
            <div v-if="row.saleMode === 'band'" style="font-size:11px;color:#e6a23c;margin-top:4px;line-height:1.4;">
              档位估值：按区间中点参与测算，精度低于精确值
            </div>
          </template>
        </el-table-column>
        <el-table-column label="面积(㎡)" width="150">
          <template #default="{ row }">
            <el-input-number v-model="row.storeArea" :min="0" :controls="false" style="width:120px" placeholder="自动带出" />
          </template>
        </el-table-column>
        <el-table-column label="外卖占比(%)" width="140">
          <template #default="{ row }">
            <el-input-number v-model="row.deliveryRatio" :min="0" :max="100" :controls="false" style="width:110px" placeholder="选填" />
          </template>
        </el-table-column>
      </el-table>
      <template #footer>
        <el-button @click="saleDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saleSubmitting" @click="submitSales">保存 {{ saleRows.length }} 条</el-button>
      </template>
    </el-dialog>

    <!-- 字段设置（v1.13.455 显示设置 + v1.13.536 自定义字段定义）。
         🔴 边界：系统字段只改「怎么显示」；自定义字段只做记录 / 展示 / 导入 / 导出，
             ⛔ 不参与体检 / 销售预测 / 开点余地 / AI（设计稿 v2 §9） -->
    <!-- ⚠️ top="6vh" + 表格 max-height：字段在 1080p 下正好一屏放完；
         不加这两个值时，小窗口（如笔记本 768 高）会把底部「保存」挤出视口，
         用户以为按钮没了（实测踩到过一次）。 -->
    <el-dialog v-model="fieldDialogVisible" title="字段设置" width="780px" top="6vh" class="dialog-fancy">
      <el-tabs v-model="fieldTab">
        <el-tab-pane label="显示设置" name="display">
          <div class="field-tip">
            这里只改<b>怎么显示</b>：改中文名、隐藏暂时不看的列、调整顺序（含自定义字段）。
            不影响导入，也不影响体检 / 销售预测 / 开点余地的计算 —— 那些按字段本身取值，改名不会让它们认不出。
          </div>
          <el-table :data="fieldDraft" size="small" border max-height="330" row-key="key">
            <el-table-column label="显示" width="64" align="center">
              <template #default="{ row }">
                <el-checkbox
                  v-model="row.visible"
                  :disabled="row.locked"
                  :aria-label="`显示「${defaultLabelOf(row.key)}」这一列`"
                />
              </template>
            </el-table-column>
            <el-table-column label="字段" width="150">
              <template #default="{ row }">
                <span>{{ defaultLabelOf(row.key) }}</span>
                <el-tag v-if="row.locked" size="small" type="info" effect="plain" class="field-lock">必显</el-tag>
                <el-tag v-else-if="row.isCustom" size="small" type="success" effect="plain" class="field-lock">自定义</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="显示名称" min-width="200">
              <template #default="{ row }">
                <el-input
                  v-model="row.label"
                  size="small"
                  maxlength="20"
                  :placeholder="defaultLabelOf(row.key)"
                  :aria-label="`「${defaultLabelOf(row.key)}」的显示名称`"
                />
              </template>
            </el-table-column>
            <el-table-column label="顺序" width="106" align="center">
              <template #default="{ $index }">
                <!-- 锁定列（门店名称）不参与换位：动它就等于把"认店"那一列挪走，
                     所以它自己和它相邻的那一项都禁用按钮（⛔ 不要只禁自己——
                     那样点相邻行仍会把锁定列挤走） -->
                <el-button
                  link
                  :disabled="$index === 0 || !!fieldDraft[$index]?.locked || !!fieldDraft[$index - 1]?.locked"
                  :aria-label="`把「${defaultLabelOf(fieldDraft[$index]?.key)}」上移`"
                  @click="moveDraft($index, -1)"
                >↑</el-button>
                <el-button
                  link
                  :disabled="$index === fieldDraft.length - 1 || !!fieldDraft[$index]?.locked || !!fieldDraft[$index + 1]?.locked"
                  :aria-label="`把「${defaultLabelOf(fieldDraft[$index]?.key)}」下移`"
                  @click="moveDraft($index, 1)"
                >↓</el-button>
              </template>
            </el-table-column>
          </el-table>
          <div class="field-tip field-tip--sub">
            自定义字段的<b>新增 / 删除 / 改类型</b>在「自定义字段」页签里，提交即生效，不受本弹窗「取消」影响。
          </div>
        </el-tab-pane>

        <el-tab-pane label="自定义字段" name="custom">
          <div class="field-tip">
            自定义字段只用于<b>记录与展示</b>（如「商场名」「月均营业额」），<b>不参与</b>体检 / 销售预测 / 开点余地 / AI 的任何计算，
            也<b>不会同步给集团 / 子公司</b>。删除字段只隐藏定义，历史数据保留、可恢复。
          </div>
          <div class="custom-toolbar">
            <el-button type="primary" size="small" @click="openDefDialog('create')">+ 新增字段</el-button>
            <el-button v-if="activeFieldDefs.length" size="small" @click="openCopyDialog">复制到其他账号</el-button>
            <el-checkbox v-model="showDeletedDefs" size="small">显示已删除字段</el-checkbox>
            <span class="custom-count">已用 {{ activeFieldDefs.length }} 个自定义字段</span>
          </div>
          <el-table :data="customDefRows" size="small" border max-height="300" row-key="key">
            <el-table-column label="显示" width="60" align="center">
              <template #default="{ row }">
                <el-checkbox
                  v-if="!row.deleted"
                  :model-value="draftVisibleOf(row.key)"
                  :aria-label="`显示「${row.label}」这一列`"
                  @update:model-value="(v) => setDraftVisible(row.key, v)"
                />
                <span v-else class="custom-empty">-</span>
              </template>
            </el-table-column>
            <el-table-column prop="label" label="字段名" min-width="150" show-overflow-tooltip />
            <el-table-column label="类型" width="76">
              <template #default="{ row }">{{ defTypeLabel(row.type) }}</template>
            </el-table-column>
            <el-table-column label="必填" width="64" align="center">
              <template #default="{ row }">{{ row.required ? '是' : '否' }}</template>
            </el-table-column>
            <!-- ⚠️ 列名不能写「操作」：touchTargetGuard 把 label="操作" 当门店主表操作列的锚点 -->
            <el-table-column label="管理" width="150">
              <template #default="{ row }">
                <template v-if="!row.deleted">
                  <el-button link type="primary" size="small" @click="openDefDialog('edit', row)">编辑</el-button>
                  <el-button link type="danger" size="small" @click="deleteDef(row)">删除</el-button>
                </template>
                <template v-else>
                  <el-tag size="small" type="info" effect="plain">已删除</el-tag>
                  <el-button link type="primary" size="small" @click="restoreDef(row)">恢复</el-button>
                </template>
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
      </el-tabs>
      <template #footer>
        <el-button @click="resetFieldDraft">恢复默认</el-button>
        <el-button @click="fieldDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="fieldSaving" @click="saveFieldPrefs">保存</el-button>
      </template>
    </el-dialog>

    <!-- 新增 / 编辑自定义字段（v1.13.536）：定义即时提交（需要服务端生成 cf_ 编号，无法等保存）；
         字段编号创建后不可改，改名只改显示名。 -->
    <el-dialog
      v-model="defDialogVisible"
      :title="defDialogMode === 'create' ? '新增自定义字段' : '编辑自定义字段'"
      width="460px"
      append-to-body
    >
      <el-form label-width="84px" @submit.prevent>
        <el-form-item label="字段名" required>
          <el-input
            v-model="defForm.label"
            maxlength="20"
            show-word-limit
            placeholder="如：商场名（不能与系统字段重名）"
          />
        </el-form-item>
        <el-form-item label="类型">
          <el-select v-model="defForm.type" style="width: 100%">
            <el-option label="文本" value="text" />
            <el-option label="数字" value="number" />
            <el-option label="日期" value="date" />
            <el-option label="下拉选择" value="select" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="defForm.type === 'select'" label="下拉选项">
          <el-input
            v-model="defForm.optionsText"
            type="textarea"
            :rows="3"
            placeholder="每行一个选项，至少 2 个、最多 30 个"
          />
        </el-form-item>
        <el-form-item label="必填">
          <el-switch v-model="defForm.required" />
          <span class="def-hint">仅作导入提醒，不会阻断导入</span>
        </el-form-item>
        <el-form-item label="说明">
          <el-input v-model="defForm.note" maxlength="120" placeholder="可选，后续导入弹窗里会显示" />
        </el-form-item>
      </el-form>
      <div class="field-tip">
        字段名保存后<b>立即生效</b>，类型只影响展示与后续导入校验；自定义字段不参与任何算法计算。
      </div>
      <template #footer>
        <el-button @click="defDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="defSaving" @click="submitDef">保存字段</el-button>
      </template>
    </el-dialog>

    <!-- 复制字段定义到其他账号（v1.13.537）：集团总部可复制给成员，管理员可复制给任意账号；
         只复制定义（字段名/类型/选项/必填/说明），⛔ 不复制任何数据值，目标端生成新 cf_ 编号。 -->
    <el-dialog v-model="copyDialogVisible" title="复制字段定义到其他账号" width="560px" append-to-body>
      <div class="field-tip">
        只复制<b>字段定义</b>（字段名 / 类型 / 下拉选项 / 必填 / 说明），<b>不复制任何数据值</b>，
        也不影响你自己的字段。目标账号已有同名字段或已达上限时会跳过并说明原因。
      </div>
      <div v-if="copyLoading" class="ci-hint">正在读取可复制账号…</div>
      <template v-else-if="copyTargets.length">
        <div class="copy-block">
          <div class="copy-label">要复制的字段（{{ copyKeys.length }}/{{ activeFieldDefs.length }}）</div>
          <el-checkbox-group v-model="copyKeys" class="copy-checks">
            <el-checkbox v-for="d in activeFieldDefs" :key="d.key" :value="d.key">{{ d.label }}</el-checkbox>
          </el-checkbox-group>
        </div>
        <div class="copy-block">
          <div class="copy-label">目标账号（{{ copyTargetIds.length }}/{{ copyTargets.length }}）</div>
          <el-checkbox-group v-model="copyTargetIds" class="copy-checks">
            <el-checkbox v-for="t in copyTargets" :key="t.id" :value="t.id">{{ t.username }}{{ t.company ? '（' + t.company + '）' : '' }}</el-checkbox>
          </el-checkbox-group>
        </div>
        <div v-if="copyResult" class="copy-result">
          <div class="ci-title">复制结果</div>
          <ul class="ci-list">
            <li v-for="r in copyResult.results" :key="r.userId">
              {{ r.username }}：新增 {{ r.added.length }} 个{{ r.skipped.length ? '，跳过 ' + r.skipped.length + ' 个' : '' }}
              <span v-if="r.skipped.length" class="ci-hint">（{{ r.skipped.slice(0, 3).map(s => s.label + '：' + s.reason).join('；') }}{{ r.skipped.length > 3 ? ' 等' : '' }}）</span>
            </li>
          </ul>
        </div>
      </template>
      <div v-else class="field-tip">
        当前账号没有可复制的目标账号（仅集团总部可复制给子公司成员，管理员可复制给任意账号）。
      </div>
      <template #footer>
        <el-button @click="copyDialogVisible = false">{{ copyResult ? '关闭' : '取消' }}</el-button>
        <el-button v-if="copyTargets.length" type="primary" :loading="copySaving" :disabled="!copyKeys.length || !copyTargetIds.length" @click="submitCopy">开始复制</el-button>
      </template>
    </el-dialog>

    <!-- 批量补门店区分（v1.13.294） -->
    <BatchCategoryDialog
      v-model="categoryDialogVisible"
      :stores="markerStore.markers"
      @done="onCategoryDone"
    />

    <!-- 批量购买对话框 -->
    <BatchSmartstepsDialog
      :visible="showBatchSmartstepsDialog"
      :stores="selectedRows"
      @update:visible="showBatchSmartstepsDialog = $event"
      @close="showBatchSmartstepsDialog = false"
    />
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, watch, nextTick } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import BatchSmartstepsDialog from '@/components/BatchSmartstepsDialog.vue'
import BatchCategoryDialog from '@/components/BatchCategoryDialog.vue'
import { Plus, Upload, Download, Search, Edit, Delete, Location, Close, MapLocation, DataAnalysis, TrendCharts, Loading, Aim, EditPen, Document, Lock } from '@element-plus/icons-vue'
import AppIcon from '@/components/AppIcon.vue'
import axios from 'axios'
import Papa from 'papaparse'
import { escapeHtml } from '@/utils/escapeHtml'
import { currentUidOr } from '@/utils/currentUser.js'
import { brandAllowed } from '@/utils/brandScope.js'
import { get1001Dict, pick1001 } from '@/utils/smartsteps1001'
import { SALES_BAND_OPTIONS, bandLabel } from '@/utils/salesBand'
import { downloadStoreTemplate, downloadSalesTemplate } from '@/utils/importTemplates.js'
// v1.13.455：列表字段设置（改名/隐藏/排序）—— 仅显示层，不进算法
import { STORE_LIST_FIELDS, mergeFieldPrefs, buildPrefsPayload, moveField, sortStoresByCode, customFieldText } from '@/utils/storeFields.js'
import { DELIVERY_RATIO_MAP } from '@/utils/storeBrand'

import { useMarkerStore } from '@/stores/marker'
import { useCompetitorStore } from '@/stores/competitor'
import { useUserStore } from '@/stores/user'

const router = useRouter()
const route = useRoute()
const markerStore = useMarkerStore()
const competitorStore = useCompetitorStore()
const userStore = useUserStore()

// ─── 操作列触控目标（v1.13.362 / 批次 361-A）──────────────────────────────
// 实测基线（生产 /data，1440×900）：5 个图标按钮各 20×20（.el-button.is-link 的 padding:2px
// + 16px 图标），间距 12px，列宽 220、内容区 196。20×20 低于 WCAG 2.5.8（AA）的 24×24。
//
// 修复分两层（样式块里实现），这里只负责「列宽」：
//  · 所有指针类型：伪元素把可点区外扩到 32×32（正好吃满 12px 间距的一半，互不重叠），
//    视觉与布局零变化 ⇒ 桌面端零回流。
//  · 主指针为触屏 (pointer: coarse)：真放大到 44×44（WCAG 2.5.5 AAA），改 3×2 网格。
//    为什么不排一行 5 个：5×44 加间距要 236+24=260 列宽，在 375px 手机上占掉 69% 屏宽；
//    横向空间比纵向稀缺 ⇒ 换成两行，列宽反而从 220 收到 164。
const ACTION_COL_WIDTH_FINE = 220
const ACTION_COL_WIDTH_COARSE = 164 // 3×44 + 2×4(gap) + 24(cell 左右 padding)
const coarsePointerMq =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(pointer: coarse)')
    : null
const isCoarsePointer = ref(coarsePointerMq ? coarsePointerMq.matches : false)
if (coarsePointerMq) {
  const onPointerKindChange = (e) => { isCoarsePointer.value = e.matches }
  // Safari < 14 只有已废弃的 addListener；两者都判，避免老 WebView 上直接抛错
  if (typeof coarsePointerMq.addEventListener === 'function') {
    coarsePointerMq.addEventListener('change', onPointerKindChange)
  } else if (typeof coarsePointerMq.addListener === 'function') {
    coarsePointerMq.addListener(onPointerKindChange)
  }
}
const actionColWidth = computed(() =>
  isCoarsePointer.value ? ACTION_COL_WIDTH_COARSE : ACTION_COL_WIDTH_FINE
)

// 门店购买次数映射 {门店名称: 购买次数}
const storePurchaseCount = ref({})

// 筛选和分页 - 使用 store 中的筛选条件（持久化）
// 使用 ref 包装 store 中的 filters，确保响应式
const searchKeyword = ref('')
const filterStoreType = ref([])
const filterCity = ref([])
const filterDistrict = ref([])
const filterStoreCategory = ref([])
const filterBrand = ref([])
const filterStoreStatus = ref([])
const filterMallType = ref([])
const currentPage = ref(1)
const pageSize = ref(20)

// localStorage 持久化（按用户隔离，userId 从 localStorage 读取保证跨刷新稳定）
const LS_KEY = () => `markerFilters_${currentUidOr('anon')}`
const SAVE_FIELDS = () => ({
  searchKeyword: searchKeyword.value,
  filterStoreType: filterStoreType.value,
  filterCity: filterCity.value,
  filterDistrict: filterDistrict.value,
  filterStoreCategory: filterStoreCategory.value,
  filterBrand: filterBrand.value,
  filterStoreStatus: filterStoreStatus.value,
  filterMallType: filterMallType.value,
  currentPage: currentPage.value
})
const saveFiltersToLS = () => localStorage.setItem(LS_KEY(), JSON.stringify(SAVE_FIELDS()))

const restoreFiltersFromLS = () => {
  const saved = localStorage.getItem(LS_KEY())
  if (!saved) return false
  try {
    const f = JSON.parse(saved)
    searchKeyword.value = f.searchKeyword || ''
    filterStoreType.value = f.filterStoreType || []
    filterCity.value = f.filterCity || []
    filterDistrict.value = f.filterDistrict || []
    filterStoreCategory.value = f.filterStoreCategory || []
    filterBrand.value = f.filterBrand || []
    filterStoreStatus.value = Array.isArray(f.filterStoreStatus) ? f.filterStoreStatus : (f.filterStoreStatus ? [f.filterStoreStatus] : [])
    filterMallType.value = f.filterMallType || []
    currentPage.value = f.currentPage || 1
    return true
  } catch { return false }
}

const clearFiltersFromLS = () => localStorage.removeItem(LS_KEY())

// 监听 store 中 filters 的外部变化
watch(() => markerStore.filters, (newFilters) => {
  searchKeyword.value = newFilters.searchKeyword
  filterStoreType.value = newFilters.filterStoreType
  filterCity.value = newFilters.filterCity
  filterDistrict.value = newFilters.filterDistrict
  filterStoreCategory.value = newFilters.filterStoreCategory
  filterBrand.value = newFilters.filterBrand
  filterStoreStatus.value = Array.isArray(newFilters.filterStoreStatus) ? newFilters.filterStoreStatus : (newFilters.filterStoreStatus ? [newFilters.filterStoreStatus] : [])
  filterMallType.value = newFilters.filterMallType
}, { deep: true })

// 同步筛选条件到 store + localStorage（持久化）
const syncFiltersToStore = () => {
  markerStore.setFilters({
    searchKeyword: searchKeyword.value,
    filterStoreType: filterStoreType.value,
    filterCity: filterCity.value,
    filterDistrict: filterDistrict.value,
    filterStoreCategory: filterStoreCategory.value,
    filterBrand: filterBrand.value,
    filterStoreStatus: filterStoreStatus.value,
    filterMallType: filterMallType.value
  })
  saveFiltersToLS()
}

// 是否有激活的筛选条件
const hasActiveFilters = computed(() => {
  return searchKeyword.value || filterStoreType.value || filterCity.value || filterDistrict.value || filterStoreCategory.value || filterBrand.value || filterStoreStatus.value.length || filterMallType.value
})

// 弹窗状态
const dialogVisible = ref(false)
const importDialogVisible = ref(false)
const isEdit = ref(false)
const saving = ref(false)
const importing = ref(false)
const importProgress = ref(0)
const editingId = ref(null)
const uploadRef = ref(null)
const uploadFile = ref(null)
const tableRef = ref(null)
const selectedRows = ref([])

// ============================================================================
// 列表字段设置（v1.13.455）：改显示名 / 隐藏 / 排序
// ----------------------------------------------------------------------------
// 🔴 边界（别越界）：这里只改「怎么显示」。不动 markers 表结构、不改导入、
//    不影响体检 / 销售预测 / 开点余地 / AI —— 那些按真实列名取值，
//    把「门店状态」改叫「营业情况」，算法读的还是 store_status。
// 配置按账号存（`marker_field_prefs` 表），因为字段显示习惯是个人偏好。
// ============================================================================
const fieldPrefs = ref([])                 // 后端返回的偏好（只含改过的字段）
const fieldDefsAll = ref([])               // 自定义字段定义（含已删除，v1.13.536）
const fieldDialogVisible = ref(false)
const fieldDraft = ref([])                 // 弹窗里编辑中的**完整**字段列表（含隐藏项）
const fieldSaving = ref(false)
const fieldTab = ref('display')            // 字段设置弹窗当前页签：display / custom
const showDeletedDefs = ref(false)         // 「自定义字段」页签是否连已删除字段一起列出

/** 未删除的自定义字段定义（渲染列 / 显示设置草稿用） */
const activeFieldDefs = computed(() => fieldDefsAll.value.filter((d) => !d.deleted))
/** 「自定义字段」页签表格：未删除在前，已删除附后（仅当勾选「显示已删除字段」） */
const customDefRows = computed(() => {
  const act = activeFieldDefs.value
  if (!showDeletedDefs.value) return act
  return [...act, ...fieldDefsAll.value.filter((d) => d.deleted)]
})

/** 合并后的**全部**字段（含 visible:false），设置弹窗要用完整列表 */
const mergedFields = computed(() => mergeFieldPrefs(fieldPrefs.value, activeFieldDefs.value))
/** 列表实际渲染的列（已按顺序、已过滤隐藏） */
const visibleListFields = computed(() => mergedFields.value.filter((f) => f.visible))

/** 单元格文本：dash 字段空值显示「-」，其余原样（与改造前静态列的行为逐列对齐） */
const cellText = (row, field) => {
  const v = row?.[field.key]
  if (v === null || v === undefined || v === '') return field.dash ? '-' : ''
  return v
}

/** 取某字段的**默认**显示名（设置弹窗里"原名字"那一列用，不能跟着输入框变；自定义字段取定义名） */
const defaultLabelOf = (key) => STORE_LIST_FIELDS.find((f) => f.key === key)?.label
  || activeFieldDefs.value.find((d) => d.key === key)?.label
  || key

const loadFieldPrefs = async () => {
  try {
    const res = await axios.get('/api/marker-fields/prefs')
    fieldPrefs.value = res.data?.fields || []
  } catch (e) {
    // 🔴 读不到就用全默认：字段设置是"锦上添花"，⛔ 绝不能因为它失败把整个列表挡住
    console.warn('[字段设置] 读取失败，回落到默认列:', e.message)
    fieldPrefs.value = []
  }
}

/** 读自定义字段定义（含已删除）；失败同样回落空数组，⛔ 不挡门店列表 */
const loadFieldDefs = async () => {
  try {
    const res = await axios.get('/api/marker-fields/defs', { params: { includeDeleted: 1 } })
    fieldDefsAll.value = Array.isArray(res.data?.fields) ? res.data.fields : []
  } catch (e) {
    console.warn('[自定义字段] 读取失败，回落为仅系统字段:', e.message)
    fieldDefsAll.value = []
  }
}

const openFieldDialog = async () => {
  // 每次打开都刷新定义（可能在别的标签页改过），再深拷贝一份草稿：
  // 改坏了点「取消」不该污染正在渲染的列
  await loadFieldDefs()
  fieldDraft.value = mergeFieldPrefs(fieldPrefs.value, activeFieldDefs.value).map((f) => ({ ...f }))
  fieldTab.value = 'display'
  fieldDialogVisible.value = true
}

const moveDraft = (index, delta) => {
  fieldDraft.value = moveField(fieldDraft.value, index, delta)
}

/** 恢复默认：草稿回到全默认（仍未落库，点保存才生效）；自定义字段定义不受影响 */
const resetFieldDraft = () => {
  fieldDraft.value = mergeFieldPrefs([], activeFieldDefs.value)
}

// ----- 自定义字段定义（v1.13.536）：新增/编辑/删除/恢复即时提交，不受字段设置弹窗「取消」影响 -----
const defDialogVisible = ref(false)
const defDialogMode = ref('create')        // create | edit
const defSaving = ref(false)
const defForm = reactive({ key: '', label: '', type: 'text', optionsText: '', required: false, note: '' })

const DEF_TYPE_LABELS = { text: '文本', number: '数字', date: '日期', select: '下拉' }
const defTypeLabel = (t) => DEF_TYPE_LABELS[t] || '文本'

const resetDefForm = () => {
  defForm.key = ''
  defForm.label = ''
  defForm.type = 'text'
  defForm.optionsText = ''
  defForm.required = false
  defForm.note = ''
}

const openDefDialog = (mode, row = null) => {
  defDialogMode.value = mode
  resetDefForm()
  if (mode === 'edit' && row) {
    defForm.key = row.key
    defForm.label = row.label
    defForm.type = row.type || 'text'
    defForm.optionsText = (row.options || []).join('\n')
    defForm.required = !!row.required
    defForm.note = row.note || ''
  }
  defDialogVisible.value = true
}

/** 草稿里某自定义字段当前是否勾选显示（「自定义字段」页签的显示勾选与「显示设置」共用同一份草稿） */
const draftVisibleOf = (key) => {
  const row = fieldDraft.value.find((f) => f.key === key)
  return row ? row.visible !== false : true
}
const setDraftVisible = (key, val) => {
  const row = fieldDraft.value.find((f) => f.key === key)
  if (row) row.visible = !!val
}

/**
 * 定义变化后同步草稿：保留草稿里未保存的勾选 / 改名 / 顺序，
 * 只把新增字段追加到末尾、把已删除字段移出、把定义侧信息（默认名/类型/选项）更新到最新。
 */
const syncDraftWithDefs = () => {
  const activeKeys = new Set(activeFieldDefs.value.map((d) => d.key))
  const next = fieldDraft.value.filter((f) => !f.isCustom || activeKeys.has(f.key))
  let maxOrder = next.reduce((m, f) => Math.max(m, Number.isFinite(Number(f.order)) ? Number(f.order) : -1), -1)
  activeFieldDefs.value.forEach((d, i) => {
    const key = String(d.key)
    const defaultLabel = String(d.label || key)
    const exist = next.find((f) => f.key === key)
    if (!exist) {
      maxOrder += 1
      next.push({
        key,
        label: defaultLabel,
        defaultLabel,
        defaultIndex: STORE_LIST_FIELDS.length + i,
        visible: true,
        order: maxOrder,
        render: 'custom',
        defType: d.type || 'text',
        options: Array.isArray(d.options) ? d.options : [],
        width: 110,
        align: d.type === 'number' ? 'right' : 'left',
        overflow: true,
        dash: true,
        isCustom: true
      })
      return
    }
    const oldDefault = exist.defaultLabel
    exist.defaultLabel = defaultLabel
    exist.defType = d.type || 'text'
    exist.options = Array.isArray(d.options) ? d.options : []
    exist.align = d.type === 'number' ? 'right' : 'left'
    // 用户没改过显示名（仍等于旧默认名）⇒ 跟着定义名走；改过名的保留用户自己的叫法
    if (!String(exist.label || '').trim() || exist.label === oldDefault) exist.label = defaultLabel
  })
  fieldDraft.value = next
}

const submitDef = async () => {
  const label = String(defForm.label || '').trim()
  if (!label) {
    ElMessage.warning('请填写字段名')
    return
  }
  const body = {
    label,
    type: defForm.type,
    required: !!defForm.required,
    note: String(defForm.note || '').trim()
  }
  if (defForm.type === 'select') {
    body.options = String(defForm.optionsText || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  }
  defSaving.value = true
  try {
    if (defDialogMode.value === 'create') {
      const res = await axios.post('/api/marker-fields/defs', body)
      const created = res.data?.field
      await loadFieldDefs()
      defDialogVisible.value = false
      syncDraftWithDefs()
      ElMessage.success(`已新增字段「${created?.label || label}」，列表末尾已加上这一列`)
    } else {
      const res = await axios.put(`/api/marker-fields/defs/${encodeURIComponent(defForm.key)}`, body)
      const updated = res.data?.field
      await loadFieldDefs()
      defDialogVisible.value = false
      syncDraftWithDefs()
      ElMessage.success(`已保存字段「${updated?.label || label}」`)
    }
  } catch (e) {
    ElMessage.error(e.response?.data?.message || '保存自定义字段失败')
  } finally {
    defSaving.value = false
  }
}

const deleteDef = async (row) => {
  try {
    await ElMessageBox.confirm(
      `确定删除自定义字段「${row.label}」吗？<br/><br/>删除后列表不再显示这一列、后续导入也不再匹配它；<b>历史数据会保留</b>，可在「显示已删除字段」里恢复。`,
      '删除字段',
      { type: 'warning', dangerouslyUseHTMLString: true, confirmButtonText: '删除', cancelButtonText: '取消' }
    )
  } catch (e) {
    return
  }
  try {
    await axios.delete(`/api/marker-fields/defs/${encodeURIComponent(row.key)}`)
    ElMessage.success('字段已删除（历史数据保留，可恢复）')
    await loadFieldDefs()
    syncDraftWithDefs()
  } catch (e) {
    ElMessage.error(e.response?.data?.message || '删除自定义字段失败')
  }
}

const restoreDef = async (row) => {
  try {
    await axios.post(`/api/marker-fields/defs/${encodeURIComponent(row.key)}/restore`)
    ElMessage.success(`已恢复字段「${row.label}」`)
    await loadFieldDefs()
    syncDraftWithDefs()
  } catch (e) {
    ElMessage.error(e.response?.data?.message || '恢复自定义字段失败')
  }
}

// ----- 复制字段定义到其他账号（v1.13.537）：只复制定义（字段名/类型/选项/必填/说明），⛔ 不复制任何值 -----
const copyDialogVisible = ref(false)
const copyLoading = ref(false)
const copySaving = ref(false)
const copyTargets = ref([])
const copyKeys = ref([])
const copyTargetIds = ref([])
const copyResult = ref(null)

const openCopyDialog = async () => {
  copyResult.value = null
  copyKeys.value = activeFieldDefs.value.map((d) => d.key)
  copyTargetIds.value = []
  copyTargets.value = []
  copyDialogVisible.value = true
  copyLoading.value = true
  try {
    const res = await axios.get('/api/marker-fields/copy-targets')
    copyTargets.value = Array.isArray(res.data?.targets) ? res.data.targets : []
  } catch (e) {
    ElMessage.error(e.response?.data?.message || '读取可复制账号失败')
  } finally {
    copyLoading.value = false
  }
}

const submitCopy = async () => {
  if (!copyKeys.value.length) {
    ElMessage.warning('请至少选择一个字段')
    return
  }
  if (!copyTargetIds.value.length) {
    ElMessage.warning('请至少选择一个目标账号')
    return
  }
  copySaving.value = true
  try {
    const res = await axios.post('/api/marker-fields/defs/copy', {
      keys: copyKeys.value,
      targetUserIds: copyTargetIds.value
    })
    copyResult.value = res.data
    ElMessage.success(res.data?.message || '复制完成')
  } catch (e) {
    ElMessage.error(e.response?.data?.message || '复制字段定义失败')
  } finally {
    copySaving.value = false
  }
}

const saveFieldPrefs = async () => {
  fieldSaving.value = true
  try {
    // 只提交与默认有差异的项（存差异 ⇒ 默认中文名将来改了老用户能跟着走）
    const payload = buildPrefsPayload(fieldDraft.value)
    await axios.put('/api/marker-fields/prefs', { fields: payload })
    // 直接用提交的快照回填，不回读接口（省一次请求；mergeFieldPrefs 会把 '' 回落成默认名）
    fieldPrefs.value = payload
    fieldDialogVisible.value = false
    ElMessage.success(payload.length ? '字段设置已保存' : '已恢复默认字段设置')
    await nextTick()
    // 列宽变了要让 EP 重新算一次布局，否则表头与内容可能错位
    try { tableRef.value?.doLayout?.() } catch (e) { /* 非致命 */ }
  } catch (e) {
    ElMessage.error(e.response?.data?.message || '保存字段设置失败')
  } finally {
    fieldSaving.value = false
  }
}

// ★ 集团下发镜像行（sync_readonly=1）：由集团账号统一维护，本账号只读（规则 4）。
//   前端置灰 + tooltip；后端 blockedBySyncLock 仍会 403 兜底（双拦截）。
//   注意：录月度销售（store_sales）是**按用户**记账的业务数据，不受只读锁限制。
const isLocked = (row) => Number(row && row.sync_readonly) === 1
const LOCK_TIP = '由集团统一维护，只读'
const showBatchSmartstepsDialog = ref(false)
// 批量补门店区分（v1.13.294）：只读镜像行不计入待补（改不了，不该催客户）
const categoryDialogVisible = ref(false)
const pendingCategoryCount = computed(() =>
  markerStore.markers.filter(m => !String(m.store_category || '').trim() && Number(m.sync_readonly) !== 1).length
)
async function onCategoryDone(updated) {
  if (updated > 0) await markerStore.fetchMarkers(true)
}













// 表单数据
const formRef = ref(null)

/**
 * 门店表单的「空值基准」—— 唯一来源。
 *
 * 🔴 415：这里原来有两份清单：`reactive({...})` 声明一份、`showAddDialog()` 里手写一份。
 * 手写那份漏了 store_area / frontage / store_status / mall_type / trade_area_type，
 * 还写着一个死键 `area`（模板绑定的是 `store_area`）。
 * 后果：**先编辑过 A 店，再点「新增」，新增的店会带着 A 店的面积/门幅/门店状态/商场类型/商圈类型**，
 * 且没有任何提示 —— 用户完全看不出来，直到报表里发现两家店一模一样。
 *
 * ⇒ 改为一处定义，form 初始化与「新增」重置共用；守卫测试
 *   `tests/storeFormReset.test.js` 断言「模板里绑定的每个 form.X 都必须在这个基准里」，
 *   以后谁加了控件忘了加初值，测试直接红。
 *
 * ⚠️ rent = 整店月租金（元/月），不是销售预测里的「元/㎡/月」单价口径。
 */
const EMPTY_STORE_FORM = {
  store_code: '',
  brand: '',
  name: '',
  // 新增默认「已开业」（与 414 之前的 showAddDialog 一致，不要改成空串 ⇒ 下拉会变成「请选择」）。
  // 后端 POST 也有 `store_type || '已开业'` 兜底，但 UI 默认值不能靠后端兜。
  store_type: '已开业',
  city: '',
  district: '',
  area_manager: '',
  phone1: '',
  store_manager: '',
  phone2: '',
  address: '',
  open_date: '',
  business_hours: '',
  store_area: null,
  seats: null,
  frontage: null,
  store_category: '',
  store_status: '',
  mall_type: '',
  trade_area_type: '',
  rent: null,
  description: '',
  latitude: 39.9042,
  longitude: 116.4074
}

const form = reactive({ ...EMPTY_STORE_FORM })

const rules = {
  name: [{ required: true, message: '请输入门店名称', trigger: 'blur' }],
  latitude: [{ required: true, message: '请输入纬度', trigger: 'blur' }],
  longitude: [{ required: true, message: '请输入经度', trigger: 'blur' }]
}

// 城市列表
const cityList = computed(() => {
  const cities = [...new Set(markerStore.markers.map(m => m.city).filter(Boolean))]
  return cities.sort()
})

// 区县列表
const districtList = computed(() => {
  const city = filterCity.value
  const districts = [...new Set(markerStore.markers.filter(m => !city || m.city === city).map(m => m.district).filter(Boolean))]
  return districts.sort()
})

// 城市切换时，清空不属于该城市的区县
watch(filterCity, (newCity) => {
  if (newCity && filterDistrict.value) {
    const districts = [...new Set(markerStore.markers.filter(m => m.city === newCity).map(m => m.district).filter(Boolean))]
    if (!districts.includes(filterDistrict.value)) {
      filterDistrict.value = ''
    }
  }
})

// 门店区分列表
const categoryList = computed(() => {
  const categories = [...new Set(markerStore.markers.map(m => m.store_category).filter(Boolean))]
  return categories.sort()
})

// 品牌列表
const brandList = computed(() => {
  const brands = [...new Set(markerStore.markers.map(m => m.brand).filter(Boolean))]
  return brands.sort()
})

// 门店状态列表
const storeStatusList = computed(() => {
  return [...new Set(markerStore.markers.map(m => m.store_status).filter(Boolean))]
})

// 商场类型列表
const mallTypeList = computed(() => {
  return [...new Set(markerStore.markers.map(m => m.mall_type).filter(Boolean))]
})

// 筛选后的数据
const filteredMarkers = computed(() => {
  return markerStore.markers.filter(marker => {
    const matchKeyword = !searchKeyword.value ||
      marker.name.toLowerCase().includes(searchKeyword.value.toLowerCase()) ||
      (marker.address && marker.address.toLowerCase().includes(searchKeyword.value.toLowerCase())) ||
      (marker.store_code && marker.store_code.toLowerCase().includes(searchKeyword.value.toLowerCase()))
    const matchType = !filterStoreType.value.length || filterStoreType.value.includes(marker.store_type)
    const matchCity = !filterCity.value.length || filterCity.value.includes(marker.city)
    const matchDistrict = !filterDistrict.value.length || filterDistrict.value.includes(marker.district)
    const matchCategory = !filterStoreCategory.value.length || filterStoreCategory.value.includes(marker.store_category)
    const matchBrand = !filterBrand.value.length || filterBrand.value.includes(marker.brand)
    const matchStoreStatus = !filterStoreStatus.value.length || filterStoreStatus.value.includes(marker.store_status)
    const matchMallType = !filterMallType.value.length || filterMallType.value.includes(marker.mall_type)
    return matchKeyword && matchType && matchCity && matchDistrict && matchCategory && matchBrand && matchStoreStatus && matchMallType
  })
})

// 排序（v1.13.535：编号列；el-table 用 sortable="custom"，只发事件不自己排）
// 🔴 不能用 EP 内置前端排序：:data 是分页后的 20 行，排完只排当前页；
//    必须作用于筛选后的整张表、再交给分页。
const sortKey = ref('')
const sortOrder = ref('')   // 'ascending' | 'descending' | ''

const sortedMarkers = computed(() => {
  if (sortKey.value !== 'store_code') return filteredMarkers.value
  return sortStoresByCode(filteredMarkers.value, sortOrder.value)
})

const handleSortChange = ({ prop, order }) => {
  // 只有编号列配置了 sortable，其它列不会触发；仍做防御，避免将来扩列时串列
  if (prop && prop !== 'store_code') return
  sortKey.value = order ? 'store_code' : ''
  sortOrder.value = order || ''
  currentPage.value = 1   // 排序换序后回第一页，否则停在第 N 页看到的已不是排头
}

// 分页数据
const paginatedMarkers = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value
  const end = start + pageSize.value
  return sortedMarkers.value.slice(start, end)
})

// 门店类型标签
const getStoreTypeTag = (type) => {
  const typeMap = {
    '已开业': 'success',
    '重点候选': 'warning',
    '一般候选': 'info'
  }
  return typeMap[type] || ''
}

// 搜索（同步筛选结果到地图）
const handleSearch = () => {
  currentPage.value = 1
  // 同步筛选条件到 store（持久化）
  syncFiltersToStore()
  // 计算可见ID
  syncVisibleIds()
}

// 同步可见ID到地图
const syncVisibleIds = () => {
  const hasFilter = searchKeyword.value || filterStoreType.value || filterCity.value ||
    filterDistrict.value || filterStoreCategory.value || filterBrand.value ||
    filterStoreStatus.value.length || filterMallType.value
  if (!hasFilter) {
    markerStore.setVisibleIds(null)  // 无筛选 → 显示全部
  } else {
    const ids = filteredMarkers.value.map(m => m.id)
    markerStore.setVisibleIds(ids)
  }
}

// 清除筛选条件
const handleClearFilters = () => {
  searchKeyword.value = ''
  filterStoreType.value = ''
  filterCity.value = ''
  filterDistrict.value = ''
  filterStoreCategory.value = ''
  filterBrand.value = ''
  filterStoreStatus.value = []
  filterMallType.value = ''
  markerStore.clearFilters()
  clearFiltersFromLS()
  currentPage.value = 1
}

// 显示添加弹窗
const showAddDialog = () => {
  isEdit.value = false
  editingId.value = null
  // ⛔ 不要在这里手写字段清单：漏一个字段就会把上一次编辑的那家店的值带进新增里。
  //    统一用 EMPTY_STORE_FORM（见其上方注释）。
  Object.assign(form, EMPTY_STORE_FORM)
  dialogVisible.value = true
}

// 编辑
const handleEdit = (row) => {
  if (isLocked(row)) { ElMessage.warning(`「${row.name}」${LOCK_TIP}`); return }
  isEdit.value = true
  editingId.value = row.id
  Object.assign(form, {
    store_code: row.store_code || '',
    brand: row.brand || '',
    name: row.name,
    store_type: row.store_type || '',
    city: row.city || '',
    district: row.district || '',
    area_manager: row.area_manager || '',
    phone1: row.phone1 || '',
    store_manager: row.store_manager || '',
    phone2: row.phone2 || '',
    address: row.address || '',
    open_date: row.open_date || '',
    business_hours: row.business_hours || '',
    store_area: row.store_area || row.area || null,
    seats: row.seats || null,
    // ⚠️ 用 ?? 不用 ||：租金 0 是有意义的（自有物业 / 免租期），
    //    `0 || null` 会把它悄悄变成空值，用户一保存租金就“消失”。
    rent: row.rent ?? null,
    store_category: row.store_category || '',
    contact_person: row.contact_person || '',
    contact_phone: row.contact_phone || '',
    description: row.description || '',
    latitude: row.latitude,
    longitude: row.longitude
  })
  dialogVisible.value = true
}

// 保存
const handleSave = async () => {
  const valid = await formRef.value.validate().catch(() => false)
  if (!valid) return

  saving.value = true
  try {
    let result
    if (isEdit.value) {
      result = await markerStore.updateMarker(editingId.value, { ...form })
    } else {
      result = await markerStore.addMarker({ ...form })
    }

    if (result.success) {
      ElMessage.success(isEdit.value ? '更新成功' : '添加成功')
      dialogVisible.value = false
    } else {
      ElMessage.error(result.message)
    }
  } finally {
    saving.value = false
  }
}

// 删除
const handleDelete = async (row) => {
  if (isLocked(row)) { ElMessage.warning(`「${row.name}」${LOCK_TIP}`); return }
  try {
    await ElMessageBox.confirm(`确定要删除门店「${row.name}」吗？`, '提示', {
      type: 'warning'
    })
    const result = await markerStore.deleteMarker(row.id)
    if (result.success) {
      ElMessage.success('删除成功')
    } else {
      ElMessage.error(result.message)
    }
  } catch {
    // 用户取消
  }
}

// 查看该门店的购买履历
const handleViewPurchase = (row) => {
  // 跳转到个人中心，并传递门店名称参数
  router.push({ path: '/account', query: { storeName: row.name } })
}

// 表格选择变化
const handleSelectionChange = (selection) => {
  selectedRows.value = selection
}

// ===== 门店月度销售录入 =====
const saleDialogVisible = ref(false)
const saleSubmitting = ref(false)
const saleRows = ref([])
const saleYear = ref(new Date().getFullYear())
const saleYearOptions = (() => {
  const cur = new Date().getFullYear()
  return [cur - 2, cur - 1, cur]
})()
/**
 * v1.13.186：构造一行录入数据。
 * `saleMode` = 'exact' | 'band'，由**已有记录**决定回显哪种模式：
 *   库里 sales_band 非空 ⇒ 上次就是档位录入，回显档位。
 *   ⛔ 不能回显成精确值 —— 否则用户一保存就把「档位」悄悄升级成精确值，属静默语义漂移。
 */
const buildSaleRow = (s, year) => {
  const rec = saleSummaryByStore[s.id]
  const exist = rec ? (rec.annual[year] || null) : null
  const band = exist ? (exist.sales_band || null) : null
  return {
    id: s.id,
    name: s.name || s.store_name || '',
    brand: s.brand || '',
    saleMode: band ? 'band' : 'exact',
    salesBand: band,
    salesAmount: (exist && !band) ? Math.round(exist.sales_amount / 10000) : null,
    storeArea: exist ? (exist.store_area || s.store_area || s.area || null) : (s.store_area || s.area || null),
    deliveryRatio: exist ? (exist.delivery_ratio ?? DELIVERY_RATIO_MAP[s.brand] ?? null) : (DELIVERY_RATIO_MAP[s.brand] ?? null),
    customerCount: null,
    yearCells: buildYearCells(s.id)
  }
}

/** 三年摘要（预计算，避免模板重复调用）；档位行加 ≈ 前缀并给完整区间 tooltip */
const buildYearCells = (storeId) => {
  const rec = saleSummaryByStore[storeId]
  return saleYearOptions.map((y) => {
    const annual = rec ? rec.annual[y] : null
    let amount = null
    let band = null
    if (annual) {
      amount = annual.sales_amount
      band = annual.sales_band || null
    } else if (rec) {
      const sum = Object.keys(rec.months)
        .filter(k => k.startsWith(y + '-'))
        .reduce((acc, k) => acc + (rec.months[k].sales_amount || 0), 0)
      if (sum > 0) amount = sum
    }
    if (!(amount > 0)) return { year: y, text: '-', isBand: false, title: '' }
    const wan = (amount / 10000).toFixed(1)
    if (band) return { year: y, text: '≈' + wan + '万', isBand: true, title: `档位估值：${bandLabel(band) || band}（按区间中点 ${wan} 万计）` }
    return { year: y, text: wan + '万', isBand: false, title: '精确录入' }
  })
}

/** 切换录入方式：清掉另一侧残留，避免「选了档位却还带着旧精确值」 */
const onSaleModeChange = (row) => {
  if (row.saleMode === 'band') row.salesAmount = null
  else row.salesBand = null
}
const openSaleDialog = (stores) => {
  if (!stores || stores.length === 0) return
  saleYear.value = new Date().getFullYear()
  saleRows.value = stores.map(s => buildSaleRow(s, saleYear.value))
  saleDialogVisible.value = true
}
// ===== 销售记录展示 =====
// 品牌 → 默认外卖占比：唯一来源在 utils/storeBrand.js（v1.13.357 抽出）
// 🔴 原先这里内嵌了一份字面量，与后端 deliveryRatio.js 构成三份副本 ⇒ 已删。
//    ⛔ 不要在本文件重新写表；tests/storeSimGuard.test.js 会判红。
const allSales = ref([])
const saleSummaryByStore = {}
const loadAllSales = async () => {
  try {
    const res = await axios.get('/api/store-sales')
    allSales.value = res.data?.sales || []
    // 按门店汇总：年度记录（month=0 优先）按年存，月度记录按 key 存（供列表展示与弹窗回显）
    const curYear = new Date().getFullYear()
    allSales.value.forEach(s => {
      if (!saleSummaryByStore[s.store_id]) saleSummaryByStore[s.store_id] = { yearTotal: 0, months: {}, annual: {} }
      const rec = saleSummaryByStore[s.store_id]
      if (s.month === 0) {
        rec.annual[s.year] = s  // 年度记录
        if (s.year === curYear) rec.yearTotal = s.sales_amount || 0
      } else {
        if (s.year === curYear) rec.yearTotal += (s.sales_amount || 0)
        rec.months[`${s.year}-${String(s.month).padStart(2, '0')}`] = s
      }
    })
  } catch (e) { console.error('销售记录加载失败:', e) }
}
// 注：原 getSaleYearAmount() 已由 buildYearCells() 取代（v1.13.186）——
// 档位录入的销售金额是【区间中点】，不再是一个可以直接显示的裸数字，
// 必须连区间一起给出（否则会把估值显示成精确值）。

// 无勾选时：录入当前筛选结果（>100 家提醒缩小范围）
// ===== Excel 批量导入 =====
const saleFileInput = ref(null)
const saleImporting = ref(false)
const downloadSaleTemplate = async () => {
  const ok = await downloadSalesTemplate()
  if (!ok) ElMessage.error('模板下载失败')
}
const handleSaleImport = async (e) => {
  const file = e.target.files?.[0]
  if (!file) return
  saleImporting.value = true
  const fd = new FormData()
  fd.append('file', file)
  try {
    const token = localStorage.getItem('token') || sessionStorage.getItem('token')
    const res = await axios.post('/api/store-sales/import', fd, { headers: { 'Content-Type': 'multipart/form-data', Authorization: 'Bearer ' + token } })
    const d = res.data
    if (d && d.success) {
      await loadAllSales()
      if (d.results && d.results.length > 0) {
        const detail = d.results.map(r => `第${r.row}行：${escapeHtml(r.reason)}`).join('<br/>')
        ElMessageBox.alert(`成功 ${d.ok}/${d.total} 条，失败 ${d.results.length} 条：<br/><br/>${detail}`, '导入报告', { dangerouslyUseHTMLString: true })
      } else {
        ElMessage.success(`导入成功 ${d.ok}/${d.total} 条`)
      }
    } else {
      ElMessage.error(d?.message || '导入失败')
    }
  } catch (err) {
    ElMessage.error('导入失败：' + (err.response?.data?.message || err.message))
  } finally {
    saleImporting.value = false
    if (saleFileInput.value) saleFileInput.value.value = ''
  }
}

// 切换年份：按新年份回显（有记录显示，无则清空）；档位记录回显为档位模式
const onSaleYearChange = () => {
  saleRows.value = saleRows.value.map(r => {
    const rec = saleSummaryByStore[r.id]
    const exist = rec ? (rec.annual[saleYear.value] || null) : null
    const band = exist ? (exist.sales_band || null) : null
    return {
      ...r,
      saleMode: band ? 'band' : 'exact',
      salesBand: band,
      salesAmount: (exist && !band) ? Math.round(exist.sales_amount / 10000) : null,
      storeArea: exist ? (exist.store_area || r.storeArea || null) : r.storeArea,
      deliveryRatio: exist ? (exist.delivery_ratio ?? DELIVERY_RATIO_MAP[r.brand] ?? null) : (DELIVERY_RATIO_MAP[r.brand] ?? null),
      yearCells: buildYearCells(r.id)
    }
  })
}
const openSaleDialogForAll = () => {
  if (!filteredMarkers.value || filteredMarkers.value.length === 0) {
    ElMessage.warning('当前没有可录入的门店')
    return
  }
  if (filteredMarkers.value.length > 100) {
    ElMessageBox.confirm(`当前筛选 ${filteredMarkers.value.length} 家门店，建议先在筛选栏缩小范围或勾选部分门店。仍要全部录入吗？`, '提示', { type: 'warning' })
      .then(() => openSaleDialog(filteredMarkers.value))
      .catch(() => {})
    return
  }
  openSaleDialog(filteredMarkers.value)
}
const submitSales = async () => {
  // v1.13.186：档位行传 salesBand（后端按区间中点落库）；精确行传 salesAmount（万元 → 元 存储）
  const items = saleRows.value.map(r => (r.saleMode === 'band'
    ? { storeId: r.id, year: saleYear.value, month: 0, salesBand: r.salesBand, storeArea: r.storeArea, deliveryRatio: r.deliveryRatio }
    : { storeId: r.id, year: saleYear.value, month: 0, salesAmount: r.salesAmount * 10000, storeArea: r.storeArea, deliveryRatio: r.deliveryRatio }
  ))
  // 逐行点名「哪一家」没填（批量录入时笼统提示很折磨）
  const badIdx = saleRows.value.findIndex((r, i) => (r.saleMode === 'band' ? !items[i].salesBand : !(items[i].salesAmount > 0)))
  if (badIdx >= 0) {
    const bad = saleRows.value[badIdx]
    ElMessage.warning(bad.saleMode === 'band'
      ? `「${bad.name}」请选择销售档位`
      : `「${bad.name}」请填写销售额（> 0），或切换为档位录入`)
    return
  }
  saleSubmitting.value = true
  try {
    const res = await axios.post('/api/store-sales', { items })
    if (res.data && res.data.success) {
      ElMessage.success(`已保存 ${res.data.ok} 条销售记录`)
      // 刷新汇总数据后保持弹窗打开并回显（三年小字与输入框即时更新）
      await loadAllSales()
      openSaleDialog(saleRows.value)
      if (saleRows.value.length > 0) tableRef.value?.clearSelection()
    } else {
      ElMessage.error(res.data?.message || '保存失败')
    }
  } catch (e) {
    ElMessage.error('保存失败：' + (e.response?.data?.message || e.message))
  } finally {
    saleSubmitting.value = false
  }
}

// 批量删除
const handleBatchDelete = async () => {
  if (selectedRows.value.length === 0) return
  // ★ 防御：只读镜像行不可删（勾选框已 :selectable 屏蔽，此处兜底）
  const deletable = selectedRows.value.filter(row => !isLocked(row))
  if (deletable.length === 0) { ElMessage.warning('所选门店均为集团下发，只读不可删除'); return }
  try {
    await ElMessageBox.confirm(`确定要删除选中的 ${deletable.length} 条门店数据吗？`, '提示', {
      type: 'warning'
    })
    const ids = deletable.map(row => row.id)
    const result = await markerStore.batchDeleteMarkers(ids)
    if (result.success) {
      ElMessage.success(result.message || `成功删除 ${result.count} 条数据`)
      tableRef.value?.clearSelection()
      selectedRows.value = []
      // 重置筛选条件
      markerStore.clearFilters()
    } else {
      ElMessage.error(result.message)
    }
  } catch {
    // 用户取消
  }
}

// 全清除（有筛选时只清筛选结果，无筛选时清全部）
const handleClearAll = async () => {
  try {
    const hasFilter = hasActiveFilters.value
    // ★ 只读镜像行不计入「待删除」，也不计入数量提示（后端同样会保留它们）
    const deletable = markerStore.markers.filter(m => !isLocked(m))
    const targetIds = hasFilter ? filteredMarkers.value.filter(m => !isLocked(m)).map(m => m.id) : null
    const count = hasFilter ? targetIds.length : deletable.length
    if (count === 0) { ElMessage.warning('没有可清除的自有门店（集团下发为只读）'); return }
    const msg = hasFilter
      ? `将删除当前筛选条件下的 ${count} 条门店数据，不可恢复！确定继续吗？`
      : `此操作将清空您所有的 ${count} 条门店数据，不可恢复！确定继续吗？`

    await ElMessageBox.confirm(msg, '危险操作',
      { type: 'warning', confirmButtonText: '确定清空', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' }
    )

    let result
    if (hasFilter && targetIds.length > 0) {
      result = await markerStore.batchDeleteMarkers(targetIds)
    } else {
      result = await markerStore.clearAllMarkers()
    }

    if (result.success) {
      ElMessage.success(result.message || `已清除 ${result.count} 条门店数据`)
      tableRef.value?.clearSelection()
      selectedRows.value = []
      if (!hasFilter) markerStore.clearFilters()
    } else {
      ElMessage.error(result.message)
    }
  } catch {}
}

// 定位
const handleLocate = (row) => {
  router.push({ path: '/', query: { lat: row.latitude, lng: row.longitude, id: row.id } })
}

// 导入菜单命令
const handleImportMenuCommand = (command) => {
  if (command === 'import') {
    handleImport()
  } else if (command === 'importCustom') {
    openCustomImport()
  } else if (command === 'geocode') {
    showGeocodeDialog()
  } else if (command === 'export') {
    handleExport()
  } else if (command === 'dedup') {
    openDedupDialog()
  } else if (command === 'category') {
    categoryDialogVisible.value = true
  }
}

// ===== 门店清洗（v1.13.285 上线，v1.13.288 更名）===============================
// 后端：GET /api/markers/duplicates → POST /api/markers/merge → POST /api/markers/unmerge
// 🔴 只在**同一品牌**内判定（同一商场双品牌同址是常态，不算重复；跨品牌合并后端会拒绝）。
// 🔴 合并是软删（后端只写 merged_into），所以必须给「撤销」入口。
const dedupVisible = ref(false)
const dedupLoading = ref(false)
const dedupMergingKey = ref('')
const dedupData = ref({ duplicateGroups: [], nearbyPairs: [], stats: {} })
const dedupChoice = reactive({})        // 组 key → 要保留的门店 id
const dedupIgnored = ref([])            // 用户点过「确认是两家」的组 key（按 uid 持久化）
const dedupLastMerge = ref(null)        // { ids, label, count }
const dedupShowNearby = ref(false)

const dedupStats = computed(() => dedupData.value.stats || {})
// 组 key ＝ 品牌 + 升序 id 列表（同一批门店即同一组，与后端返回顺序无关）
const dedupGroupKey = (g) => `${g.brand || '_'}|${g.stores.map((s) => s.id).sort((a, b) => a - b).join(',')}`
const dedupAllGroups = computed(() => (dedupData.value.duplicateGroups || []).map((g) => ({ ...g, key: dedupGroupKey(g) })))

// 定性标签（后端 classifyStoreGroup 给的 kind）
const DEDUP_KIND_LABEL = { duplicate: '编码相同', dualFormat: '双店型', suspected: '待确认' }
const dedupKindLabel = (k) => DEDUP_KIND_LABEL[k] || '待确认'
// 编码/面积取值兼容（前端历史上混用过 snake_case 与 camelCase）
const dedupStoreCode = (s) => String(s?.storeCode ?? s?.store_code ?? '').trim()
const dedupStoreArea = (s) => {
  const v = s?.storeArea ?? s?.store_area
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}
// 统计行显示「疑似重复」时只数可合并的组 —— 双店型是两家真店，不能算进重复里吓人
const dedupMergeableGroups = computed(() => {
  const n = (dedupData.value.stats || {}).mergeableGroups
  if (Number.isFinite(n)) return n
  return dedupAllGroups.value.filter((g) => g.mergeable).length
})
const dedupVisibleGroups = computed(() => dedupAllGroups.value.filter((g) => !dedupIgnored.value.includes(g.key)))

// 默认保留「信息更完整」的那条：有编码 > 有面积 > 名字更长（避免保留「文峰」这种残缺名）
const dedupCompleteness = (s) => (s.store_code ? 100 : 0) + (s.store_area ? 10 : 0) + Math.min(String(s.name || '').length, 9)
const dedupDefaultKeeper = (g) => g.stores.slice().sort((a, b) => dedupCompleteness(b) - dedupCompleteness(a))[0]?.id

// 本地忽略列表：⛔ 不走 localStorage.getItem('userId')，统一 utils/currentUser.js（防串档）
const dedupIgnoreKey = () => 'dedupIgnored_' + currentUidOr('')
const loadDedupIgnored = () => {
  try {
    const raw = localStorage.getItem(dedupIgnoreKey())
    const arr = raw ? JSON.parse(raw) : []
    dedupIgnored.value = Array.isArray(arr) ? arr : []
  } catch (e) {
    dedupIgnored.value = []
  }
}
const saveDedupIgnored = () => {
  try { localStorage.setItem(dedupIgnoreKey(), JSON.stringify(dedupIgnored.value)) } catch (e) { /* 隐私模式忽略 */ }
}

const loadDedup = async () => {
  dedupLoading.value = true
  try {
    const res = await axios.get('/api/markers/duplicates')
    dedupData.value = res.data || {}
    // 合并后分组会重算 ⇒ 选择项整体重置为「默认最完整那条」（保留用户已改的选择没有意义）
    Object.keys(dedupChoice).forEach((k) => delete dedupChoice[k])
    for (const g of dedupAllGroups.value) dedupChoice[g.key] = dedupDefaultKeeper(g)
  } catch (e) {
    ElMessage.error(e?.response?.data?.message || '检测失败，请稍后重试')
  } finally {
    dedupLoading.value = false
  }
}

const openDedupDialog = () => {
  dedupLastMerge.value = null
  dedupVisible.value = true
  loadDedupIgnored()
  loadDedup()
}

/**
 * 导入成功后主动引导「门店清洗」（v1.13.288）
 *
 * 为什么放在这一刻：门店刚进来、用户正等着看结果，此时"顺手查一下有没有贴太近的"意愿最高。
 * 只放进下拉菜单里等人自己找，绝大多数人不会去找 —— 清洗是体检的前置步骤，漏了它后面的
 * 蚕食/重叠结论都会被同址门店污染。
 *
 * ⚠️ 刻意不做成自动执行：清洗弹窗里逐组「合并/确认两家」都会改数据，
 *    必须先让用户知道要看什么，不能导入完就替他点。
 * ⚠️ 延迟 320ms：让上一个弹窗（导入/地址解析）的关闭动画走完，否则两个 overlay 会闪一下。
 */
const askCleanupAfterImport = (count) => {
  if (!count || count <= 0) return
  setTimeout(async () => {
    try {
      await ElMessageBox.confirm(
        `已导入 <b>${count}</b> 家门店。要不要现在做一次「门店清洗」？<br/>` +
        '<span style="color:var(--text-secondary);font-size:12px">只检查同品牌、位置贴得过近的门店；合并前会逐组让你确认，不会自动改动数据。</span>',
        '接着检查一下门店位置？',
        {
          dangerouslyUseHTMLString: true,
          confirmButtonText: '开始清洗',
          cancelButtonText: '暂不清洗',
          type: 'info',
          closeOnClickModal: false
        }
      )
    } catch (e) {
      return // 用户选了「暂不清洗」或直接关闭
    }
    openDedupDialog()
  }, 320)
}

const ignoreDedupGroup = (g) => {
  if (!dedupIgnored.value.includes(g.key)) dedupIgnored.value.push(g.key)
  saveDedupIgnored()
  ElMessage.info('已标记为两家不同门店，本机不再提示')
}

// 「确认是两家」是本地记住的忽略项，必须留一条回来的路（否则一旦误点就再也看不到）
const resetDedupIgnored = () => {
  dedupIgnored.value = []
  saveDedupIgnored()
  ElMessage.success('已恢复全部提示')
}

const mergeDedupGroup = async (g) => {
  if (g.mergeable === false) {
    ElMessage.warning('这一组是同一商场的两个店型，不是重复录入，不能合并')
    return
  }
  const keepId = dedupChoice[g.key]
  const keep = g.stores.find((s) => s.id === keepId)
  const mergeIds = g.stores.filter((s) => s.id !== keepId).map((s) => s.id)
  if (!keep || mergeIds.length === 0) {
    ElMessage.warning('请先选择要保留的那一条')
    return
  }
  const hiddenNames = g.stores.filter((s) => s.id !== keepId).map((s) => '「' + s.name + '」').join('、')
  try {
    await ElMessageBox.confirm(
      '保留「' + keep.name + '」，隐藏 ' + hiddenNames + '（共 ' + mergeIds.length + ' 条）。\n合并只是隐藏、不删数据，可立即撤销。',
      '合并为一家？',
      { type: 'warning', confirmButtonText: '合并', cancelButtonText: '取消' }
    )
  } catch (e) {
    return
  }

  dedupMergingKey.value = g.key
  try {
    const res = await axios.post('/api/markers/merge', { keepId, mergeIds })
    const merged = (res.data && res.data.merged) || mergeIds.length
    dedupLastMerge.value = { ids: mergeIds, label: keep.name, count: merged }
    dedupIgnored.value = dedupIgnored.value.filter((k) => k !== g.key)
    saveDedupIgnored()
    ElMessage.success('已合并 ' + merged + ' 条')
    await loadDedup()
    markerStore.fetchMarkers(true)   // 强制刷新门店列表（绕过 H2 新鲜期去重）
  } catch (e) {
    // 后端会明确拒绝：跨品牌 / 距离超限 / 被合并门店已有销售记录（409）
    ElMessage.error((e?.response?.data?.message) || '合并失败，请稍后重试')
  } finally {
    dedupMergingKey.value = ''
  }
}

const undoDedupMerge = async () => {
  const last = dedupLastMerge.value
  if (!last) return
  try {
    await axios.post('/api/markers/unmerge', { ids: last.ids })
    ElMessage.success('已撤销合并')
    dedupLastMerge.value = null
    await loadDedup()
    markerStore.fetchMarkers(true)
  } catch (e) {
    ElMessage.error((e?.response?.data?.message) || '撤销失败，请稍后重试')
  }
}

// 导入
const handleImport = () => {
  uploadFile.value = null
  importDialogVisible.value = true
}

// 文件变化
const handleFileChange = (file) => {
  uploadFile.value = file.raw
}

// 确认导入
const handleImportConfirm = async () => {
  if (!uploadFile.value) {
    ElMessage.warning('请选择文件')
    return
  }

  importing.value = true
  importProgress.value = 0
  try {
    const onProgress = (event) => {
      importProgress.value = Math.round((event.loaded / event.total) * 100)
    }
    const result = await markerStore.importMarkers(uploadFile.value, onProgress)
    if (result.success) {
      ElMessage.success(`成功导入 ${result.count} 条数据`)
      importDialogVisible.value = false
      // v1.13.288：导入完成即引导清洗（不做则同址门店会污染后续体检结论）
      askCleanupAfterImport(result.count)
    } else {
      ElMessage.error(result.message)
    }
  } finally {
    importing.value = false
  }
}

// 导出
const handleExport = async () => {
  const result = await markerStore.exportMarkers()
  if (result.success) {
    const blob = new Blob([JSON.stringify(result.data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `stores_${Date.now()}.json`
    a.click()
    URL.revokeObjectURL(url)
    ElMessage.success('导出成功')
  }
}

// 下载模板（v1.13.292：模板列改由 utils/importSpecs.js 生成，⛔ 不再在这里硬写一串列名）
// v1.13.537：带上当前账号的自定义字段（模板末尾追加 cf_* 列）；无自定义字段时与原来一致
const downloadTemplate = async () => {
  try {
    await loadFieldDefs()
    downloadStoreTemplate(activeFieldDefs.value)
  } catch (e) {
    ElMessage.error('模板下载失败')
  }
}

// ===== 导入自定义字段值（v1.13.537）：按门店编号/店名匹配已有门店，写入 custom_fields =====
const customImportDialogVisible = ref(false)
const customImportStep = ref(1)        // 1=上传 2=结果
const customImporting = ref(false)
const customImportFile = ref(null)
const customImportResult = ref(null)
const customUploadRef = ref(null)

const customImportStats = computed(() => {
  const r = customImportResult.value
  if (!r) return []
  const list = []
  const add = (key, n, text) => { if (n) list.push({ key, text }) }
  add('total', r.totalRows, `表格数据 ${r.totalRows} 行`)
  add('matched', r.matchedRows, `匹配到门店 ${r.matchedRows} 行`)
  add('fallback', r.byNameFallback, `其中按店名兜底 ${r.byNameFallback} 行`)
  add('nameonly', r.byNameOnly, `其中按店名匹配 ${r.byNameOnly} 行`)
  add('notfound', r.notFound, `未找到对应门店 ${r.notFound} 行（已跳过）`)
  add('ambiguous', r.ambiguous, `匹配到多家门店（歧义）${r.ambiguous} 行（已跳过）`)
  add('nolocator', r.noLocator, `缺少编号和店名 ${r.noLocator} 行（已跳过）`)
  add('readonly', r.readonly, `同步镜像门店 ${r.readonly} 行（只读，已跳过）`)
  add('noval', r.noValidValue, `没有可写入的值 ${r.noValidValue} 行（已跳过）`)
  add('oversize', r.oversizeRows, `自定义值超 8KB ${r.oversizeRows} 行（已跳过该行自定义值）`)
  add('dups', r.duplicateStoreRows, `同一门店出现多行 ${r.duplicateStoreRows} 行（后一行覆盖前一行）`)
  return list
})

const openCustomImport = () => {
  customImportFile.value = null
  customImportResult.value = null
  customImportStep.value = 1
  customUploadRef.value?.clearFiles?.()
  customImportDialogVisible.value = true
  loadFieldDefs()
}

const handleCustomFileChange = (file) => {
  customImportFile.value = file.raw
}

const downloadCustomImportTemplate = async () => {
  try {
    const res = await axios.get('/api/marker-fields/import-template', { responseType: 'blob' })
    const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'store-custom-fields-template.csv'
    a.click()
    URL.revokeObjectURL(url)
  } catch (e) {
    ElMessage.error('模板下载失败')
  }
}

const handleCustomImportConfirm = async () => {
  if (!customImportFile.value) {
    ElMessage.warning('请选择文件')
    return
  }
  customImporting.value = true
  try {
    const fd = new FormData()
    fd.append('file', customImportFile.value)
    const { data } = await axios.post('/api/markers/import-custom-values', fd, { timeout: 300000 })
    customImportResult.value = data
    customImportStep.value = 2
    await markerStore.fetchMarkers(true)
    ElMessage.success(data.message || '导入完成')
  } catch (e) {
    ElMessage.error(e.response?.data?.message || e.message || '导入失败')
  } finally {
    customImporting.value = false
  }
}

// ===== 地址解析 =====
// 对话框控制
const geocodeDialogVisible = ref(false)
const geocodeStep = ref(1)           // 1=上传 2=结果
const geocodeCsvFile = ref(null)      // 上传的CSV文件
const geocodeUploadRef = ref(null)
const geocodeParsing = ref(false)
const geocodeImporting = ref(false)
const geocodeResults = ref([])        // 解析结果列表
const geocodeSuccessCount = computed(() => geocodeResults.value.filter(r => r.success).length)

// 原始CSV数据（保留所有列，用于导入）
let geocodeRawData = []

const showGeocodeDialog = () => {
  geocodeDialogVisible.value = true
  geocodeStep.value = 1
  geocodeCsvFile.value = null
  geocodeResults.value = []
  geocodeRawData = []
}

const handleGeocodeFileChange = (file) => {
  geocodeCsvFile.value = file.raw
}

// 解析CSV并批量调用地理编码
const handleParseGeocode = async () => {
  if (!geocodeCsvFile.value) {
    ElMessage.warning('请先上传CSV文件')
    return
  }

  geocodeParsing.value = true
  geocodeResults.value = []
  geocodeRawData = []

  try {
    // 1. 自动识别编码：先尝试 UTF-8，若检测到乱码则改用 GBK
    const buffer = await geocodeCsvFile.value.arrayBuffer()
    let text = new TextDecoder('utf-8').decode(buffer)
    // 检测 UTF-8 乱码：U+FFFD 是 UTF-8 解码失败的替换字符，连续出现说明原本是 GBK
    // 注意：不要用 /[\x80-\xff]{3,}/ 检测连续高字节，因为中文 UTF-8 本身就是连续高字节
    const seemsGarbled = (text.match(/\ufffd/g) || []).length >= 2
    if (seemsGarbled) {
      text = new TextDecoder('gbk').decode(buffer)
    }
    const parsed = Papa.parse(text, { header: true, skipEmptyLines: true })

    if (!parsed.data || parsed.data.length === 0) {
      ElMessage.error('CSV 文件为空或格式错误')
      geocodeParsing.value = false
      return
    }

    geocodeRawData = parsed.data

    // 2. 构造地址列表
    const addresses = geocodeRawData.map((row, i) => ({
      name: row.name || row.门店名称 || `门店${i + 1}`,
      address: row.address || row.地址 || '',
      city: row.city || row.城市 || '',
      district: row.district || row.区县 || ''
    })).filter(a => a.address)

    if (addresses.length === 0) {
      ElMessage.error('未找到有效的地址数据（需包含 address 列）')
      geocodeParsing.value = false
      return
    }

    // 3. 批量调用地理编码
    const result = await markerStore.batchGeocode(addresses)

    if (!result.success) {
      ElMessage.error(result.message)
      geocodeParsing.value = false
      return
    }

    // 4. 合并结果：将地理编码结果与原始数据合并
    geocodeResults.value = result.results.map((r, i) => ({
      ...r,
      // 保留原始CSV的其他字段
      ...Object.fromEntries(
        Object.entries(geocodeRawData[i] || {})
          .filter(([k]) => !['name', 'address', 'city', 'district'].includes(k))
      )
    }))

    geocodeStep.value = 2
    ElMessage.success(`解析完成！成功 ${geocodeSuccessCount.value} 条`)
  } catch (err) {
    console.error(err)
    ElMessage.error('解析失败：' + err.message)
  } finally {
    geocodeParsing.value = false
  }
}

// 导出解析结果为CSV
const handleGeocodeExport = () => {
  if (geocodeResults.value.length === 0) return

  // 构造CSV字段
  const sample = geocodeResults.value[0]
  const fields = ['name', 'address', 'city', 'district', 'longitude', 'latitude',
    'formatted_address', ...Object.keys(sample).filter(k => !['name','address','city','district','longitude','latitude','formatted_address','success','error'].includes(k))
  ]

  const csv = Papa.unparse(geocodeResults.value.filter(r => r.success), { fields })
  // 添加 UTF-8 BOM，确保 Excel 正确识别中文
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `geocode_result_${Date.now()}.csv`
  a.click()
  URL.revokeObjectURL(url)
  ElMessage.success('导出成功')
}

// 将解析成功的记录导入门店库
const handleGeocodeImport = async () => {
  const successItems = geocodeResults.value.filter(r => r.success)
  if (successItems.length === 0) {
    ElMessage.warning('没有可导入的记录')
    return
  }

  geocodeImporting.value = true
  let importCount = 0
  let failCount = 0

  try {
    for (const item of successItems) {
      const marker = {
        name: item.name,
        address: item.address || item.formatted_address || '',
        city: item.city || '',
        district: item.district || '',
        latitude: item.latitude,
        longitude: item.longitude,
        // 从原始数据中取其他字段
        store_code: item.store_code || '',
        brand: item.brand || '',
        store_type: item.store_type || '',
        area_manager: item.area_manager || '',
        phone1: item.phone1 || '',
        store_manager: item.store_manager || '',
        phone2: item.phone2 || '',
        area: item.area ? Number(item.area) : null,
        seats: item.seats ? Number(item.seats) : null,
        rent: item.rent ? Number(item.rent) : null,
        store_category: item.store_category || '',
        contact_person: item.contact_person || '',
        contact_phone: item.contact_phone || '',
        open_date: item.open_date || '',
        business_hours: item.business_hours || '',
        description: item.description || ''
      }
      const result = await markerStore.addMarker(marker)
      if (result.success) importCount++
      else failCount++
    }
    ElMessage.success(`成功导入 ${importCount} 条${failCount > 0 ? `，失败 ${failCount} 条` : ''}`)
    geocodeDialogVisible.value = false
    markerStore.fetchMarkers(true)  // 批量导入后强制刷新（绕过 H2 新鲜期去重）
    // v1.13.288：地址解析入库后同样引导清洗（只提示、不自动执行）
    askCleanupAfterImport(importCount)
  } catch (err) {
    ElMessage.error('导入出错：' + err.message)
  } finally {
    geocodeImporting.value = false
  }
}

// 监听对话框关闭，重置状态
watch(geocodeDialogVisible, (val) => {
  if (!val) {
    setTimeout(() => {
      geocodeStep.value = 1
      geocodeCsvFile.value = null
      geocodeResults.value = []
      geocodeRawData = []
    }, 300)
  }
})

onMounted(async () => {
  console.log('🏪 DataView 已加载！', new Date().toISOString())
  // v1.13.455：字段设置与门店数据**并行**拉取（互不依赖），失败也不挡列表
  loadFieldPrefs()
  // v1.13.536：自定义字段定义同理并行拉取（失败⇒只显示系统字段，不挡列表）
  loadFieldDefs()
  loadAllSales()
  await markerStore.fetchMarkers()
  console.log('✅ 门店列表加载完成，准备获取购买次数', markerStore.markers.length, '条')
  // 恢复筛选条件：优先 localStorage（跨登录会话），否则从 store 恢复
  const restored = restoreFiltersFromLS()
  if (!restored) {
    searchKeyword.value = markerStore.filters.searchKeyword
    filterStoreType.value = markerStore.filters.filterStoreType
    filterCity.value = markerStore.filters.filterCity
    filterDistrict.value = markerStore.filters.filterDistrict
    filterStoreCategory.value = markerStore.filters.filterStoreCategory
    filterBrand.value = markerStore.filters.filterBrand
    filterStoreStatus.value = Array.isArray(markerStore.filters.filterStoreStatus) ? markerStore.filters.filterStoreStatus : (markerStore.filters.filterStoreStatus ? [markerStore.filters.filterStoreStatus] : [])
    filterMallType.value = markerStore.filters.filterMallType || ''
  }
  syncFiltersToStore()
  // 获取门店购买次数
  await fetchStorePurchaseCounts()
  console.log('✅ 购买次数获取完成')
  // 获取竞品数据（用于门店对比中的圆内竞品统计）
  await competitorStore.fetchCompetitors()
  console.log('✅ 竞品数据加载完成')

  // 检测 AI 助手传递的门店对比请求
  if (window.__pendingCompareStores) {
    const { storeIds, radius } = window.__pendingCompareStores
    window.__pendingCompareStores = null
    // 查找门店并打开对比
    const stores = markerStore.markers.filter(m => storeIds.includes(m.id))
    if (stores.length >= 2) {
      storeCompareSelected.value = stores
      // v1.13.468：AI 传的是公里（默认 2），但下拉只列有数据的档位 ⇒ 先映射到最近的一档
      storeCompareRadius.value = pickCompareRadius(radius || 2)
      // 短暂延迟后打开对话框，确保DOM已渲染
      setTimeout(() => {
        storeCompareVisible.value = true
        storeCompareStep.value = 1
        // 半径可能已被「最近档位」改写（AI 给的档位库里没有）⇒ 按最终档位再清一次已选，
        // 否则会出现「已选 3 家、2 家整列无数据」
        pruneStoreCompareSelected(storeCompareRadius.value)
      }, 500)
    }
  }

  // 检测 AI 助手传递的门店排名请求
  if (window.__pendingStoreRanking) {
    const { radius } = window.__pendingStoreRanking
    window.__pendingStoreRanking = null
    setTimeout(() => {
      showStoreRankingDialog()
      if (radius) rankingRadius.value = radius
    }, 500)
  }

  // v1.13.292：体检页 / 销售预测页的「怎么补」直接落到对应弹窗，
  // 而不是把人丢在门店列表里自己找按钮。
  // ⚠️ 先 replace 掉 query 再开弹窗：否则用户关掉弹窗一刷新，又会被弹一次。
  const q = route.query || {}
  if (q.sale === '1' || q.geocode === '1' || q.category === '1') {
    router.replace({ path: '/data' })
    await nextTick()
    if (q.category === '1') {
      categoryDialogVisible.value = true
    } else if (q.sale === '1') {
      if (filteredMarkers.value.length) openSaleDialog(filteredMarkers.value)
      else ElMessage.warning('当前没有可录入的门店')
    } else {
      geocodeDialogVisible.value = true
    }
  }
})

// 获取所有门店的购买次数与最近数据年月（批量查询，一次API调用）
async function fetchStorePurchaseCounts() {
  try {
    console.log('开始获取购买次数...')
    const res = await axios.get('/api/purchase/store-counts')
    console.log('购买次数结果:', res.data.counts)
    storePurchaseCount.value = res.data.counts || {}
  } catch (e) {
    console.error('获取购买次数失败:', e)
  }
}

// 获取门店名称的星星数量（counts[storeName] 现为 {count, latest_city_month} 对象）
function getStoreStars(storeName) {
  const info = storePurchaseCount.value[storeName]
  return (info && typeof info === 'object') ? (info.count || 0) : (info || 0)
}

// 获取门店最近数据年月（YYYYMM → YYYY年MM月）
function getStoreLatestMonth(storeName) {
  const info = storePurchaseCount.value[storeName]
  if (!info || typeof info !== 'object' || !info.latest_city_month) return null
  const m = String(info.latest_city_month)
  if (m.length !== 6) return m
  return `${m.slice(0, 4)}年${m.slice(4)}月`
}

// 判断数据年月是否过期（距今 >12 个月）
function isStoreMonthExpired(storeName) {
  const info = storePurchaseCount.value[storeName]
  if (!info || typeof info !== 'object' || !info.latest_city_month) return false
  const m = String(info.latest_city_month)
  if (m.length !== 6 || !/^\d{6}$/.test(m)) return false
  const year = parseInt(m.slice(0, 4), 10)
  const month = parseInt(m.slice(4), 10)
  if (year < 2000 || month < 1 || month > 12) return false
  const now = new Date()
  const monthsDiff = (now.getFullYear() - year) * 12 + (now.getMonth() + 1 - month)
  return monthsDiff > 12
}

// ====== 门店对比 ======
const storeCompareVisible = ref(false)
const storeCompareStep = ref(1)
const storeCompareKeyword = ref('')
const storeCompareRadius = ref(2)
const storeCompareLoading = ref(false)
const storeCompareResults = ref([])
const storeCompareTableData = ref([])
const storeCompareSelected = ref([])

/**
 * v1.13.468：该门店是否「买过」某个半径（米）。
 * 数据来自 `/api/purchase/store-counts` 的 `radii`（v1.13.468 新增字段，一次请求全量带回）。
 * ⛔ 不要在弹窗里逐店调 `/by-store/:name` —— 生产库 3000+ 门店就是 3000+ 次请求。
 * ⚠️ 判据用 ±1 米（只为吃掉公里↔米的浮点误差，例如 0.32*1000=320.00000000000006），
 *    ⛔ 不用「开始分析」里的 ±500 米容差：这里要回答的是「有没有买过这一档」，
 *    容差匹配进去的相邻档会在分析页被标成「实际 X 公里」，那正是本次要避免的。
 */
function storeHasRadius(store, radiusM) {
  const info = storePurchaseCount.value[store?.name]
  const radii = info && Array.isArray(info.radii) ? info.radii : []
  const target = Math.round(Number(radiusM))
  if (!(target > 0)) return false
  return radii.some(r => Math.abs(Math.round(Number(r)) - target) <= 1)
}

/** 分析半径下拉的选项（公里）：只取「确实有门店买过」的档位，升序 */
const storeCompareRadiusOptions = computed(() => {
  const set = new Set()
  for (const m of markerStore.markers) {
    const info = storePurchaseCount.value[m.name]
    if (info && Array.isArray(info.radii)) info.radii.forEach(r => set.add(Math.round(Number(r))))
  }
  return [...set]
    .filter(r => Number.isFinite(r) && r > 0)
    .sort((a, b) => a - b)
    .map(r => r / 1000)
})

/** 在「有数据的档位」里取离 targetKm 最近的一档（默认半径、AI 传参都走这里） */
function pickCompareRadius(targetKm) {
  const opts = storeCompareRadiusOptions.value
  const target = Number(targetKm) || 2
  if (!opts.length) return target
  return opts.reduce((best, r) => (Math.abs(r - target) < Math.abs(best - target) ? r : best), opts[0])
}

// 筛选门店列表：关键词 + **只保留买过当前半径的店**
const storeCompareFiltered = computed(() => {
  const kw = storeCompareKeyword.value.toLowerCase()
  const selectedIds = new Set(storeCompareSelected.value.map(s => s.id))
  const radiusM = Math.round(storeCompareRadius.value * 1000)
  const result = [...storeCompareSelected.value]
  markerStore.markers.forEach(s => {
    if (!selectedIds.has(s.id)) {
      if (!kw || s.name?.toLowerCase().includes(kw) || s.brand?.toLowerCase().includes(kw)) {
        // v1.13.468：没买过这一档的店不列出来 —— 选进去必然整列「无数据」
        if (!storeHasRadius(s, radiusM)) return
        result.push(s)
      }
    }
  })
  return result
})

/** v1.13.468：仅因「没有该半径数据」被隐藏的门店数（关键词筛掉的另算，避免数字对不上） */
const storeCompareHiddenCount = computed(() => {
  const kw = storeCompareKeyword.value.toLowerCase()
  const selectedIds = new Set(storeCompareSelected.value.map(s => s.id))
  const radiusM = Math.round(storeCompareRadius.value * 1000)
  if (!(radiusM > 0)) return 0
  return markerStore.markers.filter(s => {
    if (selectedIds.has(s.id)) return false
    if (kw && !(s.name?.toLowerCase().includes(kw) || s.brand?.toLowerCase().includes(kw))) return false
    return !storeHasRadius(s, radiusM)
  }).length
})

const removeStoreCompare = (store) => {
  storeCompareSelected.value = storeCompareSelected.value.filter(s => s.id !== store.id)
}

const toggleStoreCompare = (store) => {
  const idx = storeCompareSelected.value.findIndex(s => s.id === store.id)
  if (idx >= 0) {
    storeCompareSelected.value = storeCompareSelected.value.filter((_, i) => i !== idx)
  } else if (storeCompareSelected.value.length < 5) {
    storeCompareSelected.value = [...storeCompareSelected.value, { ...store }]
  }
}

/**
 * v1.13.468：切换分析半径后，把「没有该档数据」的已选门店移出已选。
 * 为什么必须清：已选门店在列表里**无条件置顶显示**，不清就会出现
 * 「已选 3 家 → 分析结果里 2 家整列无数据」，而用户以为是自己选错了店。
 */
function pruneStoreCompareSelected(radiusKm) {
  const radiusM = Math.round(Number(radiusKm) * 1000)
  if (!(radiusM > 0)) return
  const removed = storeCompareSelected.value.filter(s => !storeHasRadius(s, radiusM))
  if (!removed.length) return
  storeCompareSelected.value = storeCompareSelected.value.filter(s => storeHasRadius(s, radiusM))
  ElMessage.info(
    `已移除 ${removed.length} 家未购买 ${formatKm(radiusM)} 数据的门店：${removed.map(s => s.name).join('、')}`
  )
}

// 只在「选择门店」这一步、弹窗打开时清；关着弹窗改值（如 AI 传参）由调用方自己清，
// 否则会对着还没显示的界面弹 Toast。
watch(storeCompareRadius, (nv) => {
  if (!storeCompareVisible.value || storeCompareStep.value !== 1) return
  pruneStoreCompareSelected(nv)
})

const showStoreCompareDialog = () => {
  storeCompareStep.value = 1
  storeCompareKeyword.value = ''
  // v1.13.468：默认不再写死 2 公里 —— 库里没这档时下拉会显示空值、列表也空
  storeCompareRadius.value = pickCompareRadius(2)
  storeCompareSelected.value = []
  storeCompareResults.value = []
  storeCompareTableData.value = []
  storeCompareVisible.value = true
}

/** 半径米数 → 展示文本（320 ⇒ `0.32 公里`、500 ⇒ `0.5 公里`、1000 ⇒ `1 公里`） */
function formatKm(m) {
  const n = Number(m)
  if (!Number.isFinite(n) || n <= 0) return ''
  // v1.13.468：原实现是 `Math.round(n/100)/10`（按 100 米取整）⇒ 320 米显示成「0.3 公里」，
  //   而生产库真有 320 档。改成保留两位小数再去掉多余的 0。
  return `${Number((n / 1000).toFixed(2))} 公里`
}

// v1.13.431：未命中提示改成「点名 + 原因」，替换原来一刀切的
//   「您未购买设置半径的联通人口数据，请重新选择半径或购买数据服务」。
// 为什么要拆（两种情形的处置完全不同）：
//   · 该门店**没有任何购买履历** ⇒ 只能先购买或导入；
//   · 有履历但**只是没有这一档半径** ⇒ 可改用已有半径（表头会标出实际用的是哪档）。
// 旧文案把两种都说成「您未购买」，门店对比 3 家里 2 家有数据时会被读成「整体都没买」。
// ⚠️ 表头已经标了「无购买记录 / 实际 X 公里」，这里只说清「哪些店、为什么」，不重复数据。
const storeCompareMissingTip = computed(() => {
  // 🔴 判据是「没数据 **或** 命中的不是这一档」，⛔ 不能只写 `!r.hasData`：
  //    容差 ±500 米会让人拿 1 公里的记录顶上 0.5 公里的对比，hasData 仍为 true，
  //    只按 hasData 过滤的结果就是——表头明明标了「实际 1 公里」，底部却一个字不提。
  const miss = storeCompareResults.value.filter(r => !r.hasData || r.radiusMismatch)
  if (!miss.length) return ''
  const noRec = miss.filter(r => !r.hasAnyRecord).map(r => r.name)
  const wrongR = miss.filter(r => r.hasAnyRecord)
  const seg = []
  if (noRec.length) seg.push(`${noRec.join('、')} 无购买记录`)
  if (wrongR.length) {
    seg.push(wrongR
      .map(r => `${r.name} 仅有 ${r.availableRadii.map(formatKm).join(' / ')}`)
      .join('、'))
  }
  let advice
  if (wrongR.length && noRec.length) advice = '可改用已有半径；无记录的门店需先购买或导入数据。'
  else if (wrongR.length) advice = `可改用该门店已有半径，或购买 ${formatKm(storeCompareRadius.value * 1000)} 数据。`
  else advice = '请先购买或导入联通数据。'
  return `未命中 ${formatKm(storeCompareRadius.value * 1000)} 的购买记录：${seg.join('；')}。${advice}`
})

// 计算两点距离（Haversine公式）
function calculateDistance(lat1, lng1, lat2, lng2) {
  const R = 6371000
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLng = (lng2 - lng1) * Math.PI / 180
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2)
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

// 从 result_data 提取 1001 人口字段
function extractPopData(resultData) {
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

// 计算圆内门店数（排除当前门店）和竞品数
function countStoresInCircle(centerLat, centerLng, radiusM, excludeStoreId, storeBrand) {
  const myCount = markerStore.markers.filter(s => {
    if (s.latitude == null || s.longitude == null) return false
    if (s.id === excludeStoreId) return false // 排除当前门店自身
    return calculateDistance(centerLat, centerLng, s.latitude, s.longitude) <= radiusM
  }).length

  // v1.13.344：圆分析按「当前门店的自有品牌」取对应竞品集合；未配置 ⇒ 全量（老行为）
  // v1.13.345：归一与集合判断收敛到 utils/brandScope.js，⛔ 不再在页面内自带 norm 副本
  const scopes = competitorStore.brandScopeMap || {}
  const compCount = competitorStore.activeCompetitors.filter(c => {
    if (c.latitude == null || c.longitude == null) return false
    if (!brandAllowed(scopes, storeBrand, c.brand)) return false
    return calculateDistance(centerLat, centerLng, c.latitude, c.longitude) <= radiusM
  }).length

  return { myCount, compCount }
}

// 开始门店对比
const startStoreCompare = async () => {
  if (storeCompareSelected.value.length < 2) {
    ElMessage.warning('请至少选择2家门店')
    return
  }
  const stores = [...storeCompareSelected.value]
  storeCompareLoading.value = true
  storeCompareResults.value = []
  storeCompareTableData.value = []

  try {
    // 0.32 这类档位乘 1000 会得到 320.00000000000006 ⇒ 必须取整再参与匹配
    const radiusM = Math.round(storeCompareRadius.value * 1000)
    const results = []

    for (const store of stores) {
      const res = await axios.get(`/api/purchase/by-store/${encodeURIComponent(store.name)}`)
      const purchases = res.data?.purchases || []

      let matched = null
      let exactRadiusMatch = false
      // v1.13.431：命中记录里"真正被用上"的那一档半径（米）。
      //   容差 ±500 米 ⇒ 设 0.5 公里也可能命中 1 公里的记录，表头必须标出实际档位，
      //   否则用户以为这就是自己设的那个半径的数据（同 §6.130「说得免费、其实扣钱」同族坑）。
      let matchedRadiusM = null
      const availableRadii = new Set()
      for (const p of purchases) {
        let pRadius = p.radius
        try { pRadius = JSON.parse(p.radius) } catch (e) { }
        const radii = (Array.isArray(pRadius) ? pRadius : [pRadius])
          .map(Number).filter(Number.isFinite)
        if (!radii.length) continue
        radii.forEach(r => availableRadii.add(r))   // 红条要列「该店仅有哪几档」
        const maxR = Math.max(...radii)
        // 先尝试精确匹配半径（容差500米）
        if (Math.abs(maxR - radiusM) <= 500 || radii.some(r => Math.abs(r - radiusM) <= 500)) {
          // ⚠️ 不 break：还要走完剩余记录才能把 availableRadii 收全（旧实现在此 break）
          if (!matched) {
            matched = p
            exactRadiusMatch = true
            // 取离目标半径最近的一档 —— 多半径记录（老数据 '[1000,3000]'）里它才是真正被读的那份
            matchedRadiusM = radii.reduce(
              (best, r) => (Math.abs(r - radiusM) < Math.abs(best - radiusM) ? r : best),
              radii[0]
            )
          }
        }
      }
      console.log(`[门店对比] ${store.name}: 半径匹配=${exactRadiusMatch}, 购买记录数=${purchases.length}, radiusM=${radiusM}`)

      // v1.13.430：表头要标「数据年月 + 来源」。
      //   · 导入的 Excel 是**报表导出时点**的月份（如 202609），新购是当期月份；
      //     不标就会把两个期次并排当同期比较，看起来像"数据对不上"。
      //   · 来源由后端 `is_import` 给（result_data 里有 importMeta），
      //     ⛔ 前端不要自己解析 result_data 猜来源 —— 判据只有后端一处。
      const result = {
        id: store.id,
        name: store.name,
        brand: store.brand || '-',
        exactRadiusMatch,
        hasData: !!matched,
        dataMonth: matched?.city_month || '',
        isImport: matched ? !!matched.is_import : null,
        // v1.13.431：未命中提示要说清"是没买过，还是只有别的半径"
        hasAnyRecord: purchases.length > 0,
        actualRadiusM: matchedRadiusM,
        availableRadii: [...availableRadii].sort((a, b) => a - b),
        // 命中的是别的档（容差内但不同）⇒ 表头把实际半径标出来
        radiusMismatch: matchedRadiusM != null && Math.abs(matchedRadiusM - radiusM) > 1
      }

      // 不论是否有购买记录匹配，都先计算圆内门店/竞品数量（排除当前门店自身）
      const counts = countStoresInCircle(store.latitude, store.longitude, radiusM, store.id, store.brand)
      result.myStoreCount = counts.myCount
      result.compStoreCount = counts.compCount

      // 获取 result_data：列表接口不返回该字段，需要调详情接口
      let resultData = null
      if (matched) {
        try {
          const detailRes = await axios.get(`/api/purchase/${matched.id}`)
          resultData = detailRes.data?.result_data || null
        } catch (e) {
          console.warn('获取购买记录详情失败:', matched.id, e)
        }
      }

      if (resultData) {
        const popData = extractPopData(resultData)
        result.pop = popData || {}
      } else {
        result.pop = null
      }
      console.log(`[门店对比] ${store.name}: pop=${JSON.stringify(result.pop)}, exactRadiusMatch=${result.exactRadiusMatch}, myCount=${result.myStoreCount}`)

      results.push(result)
    }

    storeCompareResults.value = results
    console.log(`[门店对比] 结果数=${results.length}, useHeatmapStyle应当是 ${results.length >= 3}`)

    const fieldKeys = [
      { key: 'visit', label: '到访人口数' },
      { key: 'live', label: '居住人口数' },
      { key: 'work', label: '工作人口数' },
      { key: 'out', label: '外省到访人口数' },
      { key: 'entertain', label: '娱乐人数' },
      { key: '_myCount', label: '圆内门店数' },
      { key: '_compCount', label: '圆内竞品数' },
    ]

    const rows = fieldKeys.map(fk => {
      const values = results.map(r => {
        if (fk.key === '_myCount') return r.myStoreCount?.toLocaleString() || '0'
        if (fk.key === '_compCount') return r.compStoreCount?.toLocaleString() || '0'
        return r.pop ? (r.pop[fk.key]?.toLocaleString() || '—') : '—'
      })
      const nums = values.map(v => {
        const n = Number(String(v).replace(/,/g, ''))
        return isNaN(n) ? null : n
      })
      const nonNull = nums.filter(n => n !== null)
      const maxVal = nonNull.length > 0 ? Math.max(...nonNull) : null
      const maxIndex = maxVal !== null ? nums.indexOf(maxVal) : -1
      // 计算最高值比第二名高出的百分比
      let maxPct = null
      if (maxVal !== null) {
        const sorted = [...nonNull].sort((a, b) => b - a)
        const secondVal = sorted.length > 1 ? sorted[1] : null
        if (secondVal !== null && secondVal > 0) {
          maxPct = Math.round(((maxVal - secondVal) / secondVal) * 100)
        }
      }
      return { field: fk.label, values, maxIndex, nums, maxPct }
    })

    storeCompareTableData.value = rows
    storeCompareStep.value = 2
  } catch (e) {
    console.error('门店对比分析失败:', e)
    ElMessage.error('对比分析失败: ' + (e.response?.data?.message || e.message))
  } finally {
    storeCompareLoading.value = false
  }
}

// 单元格字体颜色：数值最高用红色，其余默认黑色（仅2家门店时使用）
function getCompareCellStyle(nums, idx) {
  if (!nums || nums.length === 0) return '#333'
  const validNums = nums.map(n => Math.abs(Number(n) || 0))
  const maxVal = Math.max(...validNums)
  const minVal = Math.min(...validNums)
  if (maxVal === minVal) return '#333'
  return validNums[idx] >= maxVal ? '#e64545' : '#333'
}
const isTwoStoreCompare = computed(() => storeCompareResults.value.length === 2)

// ====== 相似店 ======
const storeSimilarVisible = ref(false)
const storeSimilarRadius = ref(null)
const storeSimilarRadiusOptions = ref([])
const storeSimilarKeyword = ref('')
const storeSimilarSelected = ref(null)
const storeSimilarLoading = ref(false)
const storeSimilarDone = ref(false)
const storeSimilarResults = ref([])

// 筛选门店列表（单选）
const storeSimilarFiltered = computed(() => {
  const kw = storeSimilarKeyword.value?.toLowerCase() || ''
  return markerStore.markers.filter(s => {
    if (!kw) return true
    return (s.name || '').toLowerCase().includes(kw) || (s.brand || '').toLowerCase().includes(kw)
  })
})

const showStoreSimilarDialog = () => {
  storeSimilarRadius.value = null
  storeSimilarRadiusOptions.value = []
  storeSimilarKeyword.value = ''
  storeSimilarSelected.value = null
  storeSimilarLoading.value = false
  storeSimilarDone.value = false
  storeSimilarResults.value = []
  storeSimilarVisible.value = true
  nextTick(() => loadStoreSimilarRadiusOptions())
}

// 从购买履历读取所有可用半径（与门店排名共用逻辑）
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

// 获取指定门店在指定半径下的人口数据（无购买记录返回 null）
const fetchStorePopData = async (store, radiusM) => {
  try {
    const res = await axios.get(`/api/purchase/by-store/${encodeURIComponent(store.name)}`)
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
    const pop = extractPopData(resultData)
    if (!pop) return null
    return { visit: pop.visit || 0, live: pop.live || 0, work: pop.work || 0, out: pop.out || 0, entertain: pop.entertain || 0 }
  } catch (e) { return null }
}

// 计算两门店数据向量的相似度（欧氏距离 → 百分比）
const calcStoreSimilarity = (base, other) => {
  const keys = ['visit', 'live', 'work', 'out', 'entertain']
  // 欧氏距离（按比例缩放）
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
  const dist = Math.sqrt(sqSum / weightSum) // 0~1
  return Math.max(0, Math.round((1 - dist) * 100))
}

// 开始寻找相似店
const startStoreSimilar = async () => {
  if (!storeSimilarRadius.value) { ElMessage.warning('请选择分析半径'); return }
  if (!storeSimilarSelected.value) { ElMessage.warning('请选择基准门店'); return }
  storeSimilarLoading.value = true
  storeSimilarDone.value = false

  try {
    const radiusM = storeSimilarRadius.value * 1000
    const baseStore = storeSimilarSelected.value
    // 获取基准门店数据
    const basePop = await fetchStorePopData(baseStore, radiusM)
    if (!basePop) {
      ElMessage.warning(`基准门店「${baseStore.name}」在该半径下无购买履历数据`)
      storeSimilarLoading.value = false
      return
    }

    // 遍历其他门店（排除基准门店自身），分批并发
    const candidates = markerStore.markers.filter(s => s.id !== baseStore.id)
    const results = []
    const batchSize = 5
    for (let i = 0; i < candidates.length; i += batchSize) {
      const batch = candidates.slice(i, i + batchSize)
      const batchResults = await Promise.all(batch.map(async (store) => {
        const pop = await fetchStorePopData(store, radiusM)
        if (!pop) return null
        return {
          name: store.name,
          brand: store.brand || '-',
          city: store.city || '',
          district: store.district || '',
          visit: pop.visit, live: pop.live, work: pop.work,
          similarity: calcStoreSimilarity(basePop, pop)
        }
      }))
      results.push(...batchResults.filter(Boolean))
    }

    // 按相似度降序，取前 15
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

const resetStoreSimilar = () => {
  storeSimilarDone.value = false
  storeSimilarResults.value = []
}

// ====== 门店排名 ======
const rankingVisible = ref(false)
const rankingRadius = ref(null)
const rankingRadiusOptions = ref([])
const rankingLoading = ref(false)
const rankingDone = ref(false)
const rankingResults = ref([])

const showStoreRankingDialog = () => {
  rankingRadius.value = null
  rankingRadiusOptions.value = []
  rankingLoading.value = false
  rankingDone.value = false
  rankingResults.value = []
  rankingVisible.value = true
  // 异步读取半径选项
  nextTick(() => loadRankingRadiusOptions())
}

// 从购买履历中读取所有可用半径
const loadRankingRadiusOptions = async () => {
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
    rankingRadiusOptions.value = [...radiusSet].sort((a, b) => a - b).map(r => Math.round(r / 100) / 10)
  } catch (e) {
    console.error('获取半径选项失败:', e)
  }
}

const startRanking = async () => {
  if (!rankingRadius.value) { ElMessage.warning('请选择分析半径'); return }
  rankingLoading.value = true
  rankingDone.value = false

  try {
    const radiusM = rankingRadius.value * 1000
    const allMarkers = markerStore.markers
    const results = []

    // 并发获取所有门店的购买数据
    const batchSize = 5
    for (let i = 0; i < allMarkers.length; i += batchSize) {
      const batch = allMarkers.slice(i, i + batchSize)
      const batchResults = await Promise.all(batch.map(async (store) => {
        try {
          const res = await axios.get(`/api/purchase/by-store/${encodeURIComponent(store.name)}`)
          const purchases = res.data?.purchases || []
          // 匹配半径
          let matched = null
          for (const p of purchases) {
            let pr = p.radius
            try { pr = JSON.parse(pr) } catch (e) {}
            const radii = Array.isArray(pr) ? pr : [pr]
            if (radii.some(r => Math.abs(Number(r) - radiusM) <= 500)) { matched = p; break }
          }
          if (!matched) return null
          // 获取详情（含 result_data）
          const detailRes = await axios.get(`/api/purchase/${matched.id}`)
          const resultData = detailRes.data?.result_data
          if (!resultData) return null
          const pop = extractPopData(resultData)
          if (!pop) return null
          return { name: store.name, visit: pop.visit || 0, live: pop.live || 0, work: pop.work || 0 }
        } catch (e) { return null }
      }))
      results.push(...batchResults.filter(Boolean))
    }

    if (results.length === 0) {
      ElMessage.warning('未找到有有效人口数据的门店')
      rankingLoading.value = false
      return
    }

    // 排序并取前10/后10
    const sortBy = (field) => [...results].sort((a, b) => b[field] - a[field])

    const top10 = (arr) => arr.slice(0, Math.min(10, arr.length))
    const bottom10 = (arr) => arr.slice(-Math.min(10, arr.length)).reverse()

    const rankVisit = sortBy('visit')
    const rankLive = sortBy('live')
    const rankWork = sortBy('work')

    rankingResults.value = [
      { title: '到访人口数', top10: top10(rankVisit).map(s => ({ name: s.name, value: s.visit })), bottom10: bottom10(rankVisit).map(s => ({ name: s.name, value: s.visit })) },
      { title: '居住人口数', top10: top10(rankLive).map(s => ({ name: s.name, value: s.live })), bottom10: bottom10(rankLive).map(s => ({ name: s.name, value: s.live })) },
      { title: '工作人口数', top10: top10(rankWork).map(s => ({ name: s.name, value: s.work })), bottom10: bottom10(rankWork).map(s => ({ name: s.name, value: s.work })) }
    ]
    rankingDone.value = true
  } catch (e) {
    console.error('门店排名失败:', e)
    ElMessage.error('排名失败: ' + (e.response?.data?.message || e.message))
  } finally {
    rankingLoading.value = false
  }
}

const resetRanking = () => {
  rankingDone.value = false
  rankingResults.value = []
}
// cache-bust: v1
</script>

<style lang="scss" scoped>
/* 字段设置弹窗（v1.13.455） */
.field-tip {
  margin-bottom: 10px;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary, #606266);
  background: var(--el-color-info-light-9, #f4f4f5);
  border-radius: 6px;
}
.field-lock {
  margin-left: 6px;
}
/* v1.13.536：字段设置「自定义字段」页签与自定义列 */
.field-tip--sub {
  margin-top: 10px;
  margin-bottom: 0;
}
.custom-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
}
.custom-count {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-secondary, #6b7280);
}
.custom-empty {
  color: #c0c4cc;
}
.def-hint {
  margin-left: 10px;
  font-size: 12px;
  color: var(--text-secondary, #6b7280);
}
/* v1.13.537：导入字段值结果 & 复制字段定义弹窗 */
.ci-section {
  margin-top: 12px;
}
.ci-title {
  font-size: 13px;
  font-weight: 600;
  color: #374151;
  margin-bottom: 4px;
}
.ci-list {
  margin: 0;
  padding-left: 18px;
  font-size: 12.5px;
  line-height: 1.7;
  color: #4b5563;
}
.ci-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ci-hint {
  margin-top: 4px;
  font-size: 12px;
  color: #6b7280;
}
.copy-block {
  margin-top: 12px;
}
.copy-label {
  font-size: 13px;
  font-weight: 600;
  color: #374151;
  margin-bottom: 6px;
}
.copy-checks {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  max-height: 150px;
  overflow-y: auto;
  padding: 8px 10px;
  border: 1px solid #e5e7eb;
  border-radius: 6px;
}
.copy-checks :deep(.el-checkbox) {
  margin-right: 0;
}
.copy-result {
  margin-top: 12px;
  padding: 8px 10px;
  background: #f9fafb;
  border: 1px solid #e5e7eb;
  border-radius: 6px;
}

.data-view {
  height: 100%;
  padding: 20px;
  display: flex;
  flex-direction: column;
  background: #f5f7fa;
  overflow-y: auto;
}

.data-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;

  h2 {
    margin: 0;
    font-size: 18px;
    color: #333;
  }

  .header-actions {
    display: flex;
    gap: 10px;
  }
}

.filter-bar {
  background: white;
  padding: 15px;
  border-radius: 8px;
  margin-bottom: 15px;
  display: flex;
  align-items: center;
  gap: 15px;

  .统计 {
    margin-left: auto;
    color: #666;
    font-size: 14px;
  }
}

.data-table {
  flex: 1;
  background: white;
  border-radius: 8px;
  padding: 15px;
  overflow: auto;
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

  p {
    margin: 0 0 10px 0;
    font-weight: bold;
  }

  ul {
    margin: 0;
    padding-left: 20px;
    font-size: 13px;
    color: #666;
  }
}

.store-stars {
  flex: 0 0 auto;
  margin-left: 0;
  font-size: 12px;
}

.lock-tag {
  flex: 0 0 auto;
  height: 18px;
  padding: 0 5px;
  font-size: 11px;
  line-height: 18px;
}

/* ★ 名称单元格：flex + min-width:0 ⇒ 名称可省略号化，星级/标签永不压缩 */
.cell-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.cell-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ===== 操作列触控目标（v1.13.362 / 批次 361-A）=====
   改前（生产实测）：5 个图标按钮各 20×20、间距 12px、列宽 220 ⇒ 低于 WCAG 2.5.8(AA) 的 24×24。
   ⚠️ .op-cell 由 el-table 的 class-name 落在 <td> 上，不是本模板里的节点 ⇒ 必须 :deep()。
   ⚠️ 列宽不能在这写：EP 把宽度写成 <col style="width:220px">，行内 style 压不过 CSS，
      所以触屏收窄走 script 的 actionColWidth（164 / 220）。

   第 ① 层 · 所有指针类型：可点区 30×30（实测），视觉与布局零变化。
     按钮 20×20、间距 12px ⇒ 每侧外扩 6px 足够，相邻热区之间**还留 3px 空隙**（实测 l/r 到位，
     不相接更不重叠）。⛔ 别再加大：外扩到 8px 就会重叠，相邻两个按钮出现命中不确定区，
     比小按钮更容易误点（WCAG 2.5.8 明确要求目标之间不重叠）。
     ⚠️ 伪元素实际是 30×30 而不是 32×32 —— .el-button 有 1px 边框，绝对定位的包含块是**padding box（18px）**，
     inset:-6 ⇒ 18+12=30。已实测确认，不要按 20+12 推算。
     .el-table .cell 是 overflow:hidden ⇒ 外扩必须留在列宽内；首尾各 6px 小于 cell 的 12px padding，安全。 */
/* 🔴 选择器必须写 `td.op-cell`，不能只写 `.op-cell`：
   EP 的 class-name **同时落在表头 <th> 上**（生产实测 21 个 .op-cell ＝ 20 行 + 1 个表头），
   而 coarse 的 `display:grid` 套到 th 上会把「操作」二字塞进 44px 的第一列 —— 改成 td 后表头不受影响。 */
:deep(td.op-cell) .el-button {
  /* .el-button 基线没有 position:relative（已读 theme-chalk/el-button.css 确认），不补则伪元素跑到祖先身上 */
  position: relative;
}
:deep(td.op-cell) .el-button::after {
  content: '';
  position: absolute;
  inset: -6px;
}
/* 🔴 EP 的 .el-table .cell 带 overflow:hidden，会把伪元素在垂直方向裁到 23px 高
   （td 上下各有 8px padding，cell 只剩 23）⇒ 命中区变 30×24，正好卡在 AA 的 24 边界上，
   再差 1px 像素取整就掉到 23。操作列**没有文字**、不需要省略号裁剪，放开裁切后是 30×30。
   ⚠️ 别把这行搬到别的列 —— 需要 show-overflow-tooltip 的列靠它。 */
:deep(td.op-cell) .cell {
  overflow: visible;
}

/* 第 ② 层 · 主指针为触屏：44×44（WCAG 2.5.5 AAA），3 列 2 行。
   一行排 5 个需要 5×44+间距+padding ≈ 260 列宽，375px 手机上占 69% 屏宽；
   横向比纵向稀缺 ⇒ 换两行，列宽反而从 220 收到 164。 */
@media (pointer: coarse) {
  :deep(td.op-cell) .cell {
    display: grid;
    grid-template-columns: repeat(3, 44px);
    gap: 4px;
    justify-content: start;
  }
  :deep(td.op-cell) .el-button {
    min-width: 44px;
    height: 44px;
    /* 图标走 .el-icon{width/height:1em} ⇒ 放大 font-size 即放大图标。
       44px 框里放 16px 字标太飘（真机截图看过），20px 更协调；不影响 44×44 热区。 */
    font-size: 20px;
    /* EP 的 `.el-button + .el-button { margin-left: 12px }` 在 grid 里会把 140 的内容宽撑破 */
    margin-left: 0;
  }
  /* 已经真放大，撤销伪元素外扩 —— 否则相邻 44px 按钮的热区会互相重叠 8px */
  :deep(td.op-cell) .el-button::after {
    content: none;
  }
}
/* ===== 门店清洗（v1.13.285 上线，v1.13.288 更名）=====
   ⚠️ el-dialog 内的自建元素只用单类选择器：弹窗根节点不继承父 scopeId，
   后代选择器（如 .dedup-list .x）在部分场景会静默失效（见项目铁律）。 */
.dedup-note {
  margin: 0 0 12px;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-regular);
  background: #f5f7fa;
  border-left: 3px solid var(--brand-primary);
  border-radius: 4px;
}
.dedup-loading {
  padding: 40px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-secondary);
}
.dedup-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  margin-bottom: 10px;
  font-size: 12px;
  color: var(--text-regular);
}
.dedup-stats b {
  color: #303133;
}
.dedup-stats b.warn {
  color: #e6a23c;
}
.dedup-stats b.info {
  color: var(--el-color-primary-dark-2);
}
/* 口径说明里的行内小标签（与组头 .dg-kind 同色系） */
.tag-hint {
  display: inline-block;
  margin: 0 4px;
  padding: 0 6px;
  border-radius: 3px;
  font-size: 11px;
  line-height: 18px;
  border: 1px solid;
}
.tag-hint.k-duplicate {
  background: #fef0f0;
  color: #c45656;
  border-color: #fde2e2;
}
.tag-hint.k-dualFormat {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary-dark-2);
  border-color: var(--el-color-primary-light-8);
}
.tag-hint.k-suspected {
  background: #fdf6ec;
  color: #b88230;
  border-color: #faecd8;
}
/* 组头定性标签 */
.dg-kind {
  flex: 0 0 auto;
  padding: 0 6px;
  border-radius: 3px;
  font-size: 11px;
  line-height: 18px;
  border: 1px solid;
}
.dg-kind.k-duplicate {
  background: #fef0f0;
  color: #c45656;
  border-color: #fde2e2;
}
.dg-kind.k-dualFormat {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary-dark-2);
  border-color: var(--el-color-primary-light-8);
}
.dg-kind.k-suspected {
  background: #fdf6ec;
  color: #b88230;
  border-color: #faecd8;
}
/* 判定依据（编码 / 面积比） */
.dg-reason {
  margin: 0;
  padding: 6px 10px 2px;
  font-size: 11px;
  color: var(--text-secondary);
}
/* 双店型的行没有单选圈，缩进对齐到有圈的行的文字位置 */
.dedup-row.no-pick {
  cursor: default;
  padding-left: 30px;
  background: #fafcff;
}
.dedup-warn {
  margin-bottom: 8px;
  font-size: 12px;
  color: #f56c6c;
}
.dedup-list {
  max-height: 430px;
  overflow-y: auto;
  padding-right: 4px;
}
.dedup-group {
  margin-bottom: 10px;
  border: 1px solid #ebeef5;
  border-radius: 6px;
}
.dedup-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  font-size: 12px;
  background: #fafafa;
  border-bottom: 1px solid #ebeef5;
}
.dg-idx {
  width: 18px;
  height: 18px;
  line-height: 18px;
  text-align: center;
  border-radius: 50%;
  background: #e6a23c;
  color: #fff;
  font-size: 11px;
  flex: 0 0 auto;
}
.dg-brand {
  font-weight: 600;
  color: #303133;
}
.dg-meta {
  color: var(--text-secondary);
}
.dedup-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  font-size: 12px;
  cursor: pointer;
  border-bottom: 1px dashed #f2f6fc;
}
.dedup-row.keep {
  background: var(--el-color-primary-light-9);
}
.dr-name {
  flex: 0 0 auto;
  min-width: 120px;
  font-weight: 600;
  color: #303133;
}
.dr-meta {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dr-tags {
  flex: 0 0 auto;
  display: flex;
  gap: 4px;
}
.dedup-group-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 10px;
}
.dg-hint {
  font-size: 11px;
  color: #a8abb2;
}
.dedup-empty {
  padding: 6px 0;
}
.dedup-undo {
  margin-top: 10px;
}
.dedup-nearby {
  margin-top: 10px;
}
.dedup-pair {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 0;
  font-size: 12px;
  color: var(--text-regular);
  border-bottom: 1px dashed #f2f6fc;
}
.dp-dist {
  flex: 0 0 auto;
  min-width: 46px;
  color: var(--text-secondary);
}
.dp-vs {
  color: #c0c4cc;
}
.dp-hint {
  margin: 6px 0 0;
  font-size: 11px;
  color: #c0c4cc;
}
.dedup-foot-note {
  float: left;
  line-height: 32px;
  font-size: 11px;
  color: var(--text-secondary);
}

/* v1.13.430 门店对比表头：门店名 + 数据年月·来源 两行
   🔴 来源色必须走项目已达标的「语义文字色」（不是 el-color-warning/success 的填充色）：
      #e6a23c 白底仅 2.2:1、#67c23a 仅 2.25:1，11px 正文级文字不达 WCAG 1.4.3 的 4.5:1。
      #916012 / #14724f 是 el-tag 文字色同一套取值（5.04 / 5.48），与全站口径一致。 */
.cmp-head {
  line-height: 1.3;
  .cmp-head__name {
    font-size: 14px;
    font-weight: bold;
    color: #333;
  }
  .cmp-head__meta {
    margin-top: 2px;
    font-size: 11px;
    font-weight: normal;
    color: var(--text-secondary);
    white-space: nowrap;
  }
  .cmp-head__line {
    line-height: 1.45;
  }
  .cmp-head__dot {
    margin: 0 3px;
    color: var(--text-secondary);
  }
  .cmp-src--import {
    color: #916012;
    font-weight: 600;
  }
  .cmp-src--buy {
    color: #14724f;
    font-weight: 600;
  }
  .cmp-src--none {
    color: var(--text-secondary);
    font-style: italic;
  }
  /* 实际命中的半径（与设定档不同）：用**主文字色 + 加粗 + 虚线**，⛔ 不再加第五种语义色 ——
     表头已有导入棕 / 购买绿两种色，再添一色会抢掉"来源"的辨识度；
     加深加粗已足够让它从灰色副标题里跳出来，虚线是 title 提示的 affordance。 */
  .cmp-radius--actual {
    color: var(--text-primary);
    font-weight: 700;
    text-decoration: underline dotted;
    cursor: help;
  }
}
</style>
