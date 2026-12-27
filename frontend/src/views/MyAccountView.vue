<template>
  <div class="account-container">
    <!-- 两步验证（v1.13.321）—— 独立组件，不把 5000 行文件撑得更大
         v1.13.327：**仅管理员可见**。
         这张卡片原本无条件渲染，普通客户进个人中心也会看到，而卡片文案写的是
         「保护**管理后台**最有效的一道防线」—— 那是给管理员场景写的，出现在客户页面上是错位
         （业主 2026-11-07 提出）。后端 4 个 /auth/2fa/* 端点同批加了 requireAdmin。
         ⚠️ `userStore.user &&` 一并要求：user 未就位时 isAdmin 暂为 false，
            否则管理员会先看不到、再"跳出来"一下。
         v1.13.328：按业主要求移到**页面最上方**（原先排在账户信息卡之后）。 -->
    <TwoFactorCard v-if="userStore.user && isAdmin" />

    <el-card class="account-card" :class="{ 'card-vip': showVipSkin }">
      <template #header>
        <!-- id 供地图页「申请开通 VIP」按钮跳转后滚动定位（v1.13.309） -->
        <div class="card-header" id="vip-apply">
          <span v-if="isVip" class="vip-badge" :class="{ 'vip-expired': vipExpired, 'vip-expiring': vipExpiring }">
            <template v-if="isTrial"><AppIcon class="icon-text"><Present /></AppIcon>VIP 试用</template><template v-else><AppIcon class="icon-text"><GoldMedal /></AppIcon>VIP 用户</template> · <template v-if="userStore.user?.vip_until">有效期至 {{ vipUntilText }}<span v-if="!vipExpired">（剩余 {{ vipDaysLeft }} 天）</span><span v-if="vipExpired">（已过期）</span></template><template v-else>长期有效</template>
          </span>
          <span v-else-if="isAdmin" class="role-badge"><AppIcon class="icon-text"><Setting /></AppIcon>管理员</span>
          <span v-else class="role-badge"><AppIcon class="icon-text"><User /></AppIcon>普通用户</span>

          <!-- v1.13.205：普通用户引导升级 VIP —— 提交申请 → 管理员审核 → 30 天 VIP 试用 -->
          <template v-if="isPlainUser && vipApplyLoaded">
            <el-button v-if="showVipApplyBtn" type="warning" size="small" @click="openVipApply">
              <AppIcon class="icon-text"><GoldMedal /></AppIcon>体验 VIP 用户
            </el-button>
            <span v-else-if="vipApply?.status === 'pending'" class="vip-apply-note is-pending">
              <el-icon class="is-loading"><Loading /></el-icon>已提交申请，等待管理员审核
            </span>
            <span v-else-if="vipApply?.status === 'approved'" class="vip-apply-note is-ok">
              试用已生效，<el-link type="success" :underline="false" @click="refreshIdentity">刷新查看</el-link>
            </span>
          </template>

          <div v-if="isPlainUser && vipApplyLoaded && vipApply?.status === 'rejected'" class="vip-apply-reject">
            <AppIcon class="icon-text"><WarningFilled /></AppIcon><span>上次申请未通过<span v-if="vipApply.review_note">：{{ vipApply.review_note }}</span>，可修改后重新提交</span>
          </div>
        </div>
      </template>

      <el-form
        ref="formRef"
        :model="form"
        :rules="rules"
        label-width="100px"
        class="account-form"
      >
        <el-form-item label="用户名">
          <el-input v-model="userStore.username" disabled />
        </el-form-item>

        <el-form-item label="公司">
          <el-input v-model="form.company" placeholder="请输入公司名称" />
        </el-form-item>

        <el-form-item label="公司Logo">
          <div style="display: flex; align-items: center; gap: 12px;">
            <div v-if="form.logoPreview" style="width: 56px; height: 56px; border: 1px solid #ebeef5; border-radius: 6px; overflow: hidden; display: flex; align-items: center; justify-content: center; background: #fff; flex-shrink: 0;">
              <img :src="form.logoPreview" style="max-width: 100%; max-height: 100%; object-fit: contain;" alt="Logo预览" />
            </div>
            <div v-else style="width: 56px; height: 56px; border: 1px dashed #dcdfe6; border-radius: 6px; display: flex; align-items: center; justify-content: center; color: #c0c4cc; font-size: 11px; flex-shrink: 0;">无Logo</div>
            <div>
              <!-- A 档（v1.13.356）：EP 的 el-upload 触发区本身就是 div[role=button][tabindex=0]，
                   里面再放 <el-button> 就是「可聚焦元素套可聚焦元素」⇒ Tab 要停两次、
                   读屏连报两层「按钮」。内部换成纯 <span> 复刻小号次要按钮样式，
                   焦点只留外层一个；视觉由 .logo-upload-trigger 保证与原按钮一致。 -->
              <el-upload
                :show-file-list="false"
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                :before-upload="handleLogoUpload"
              >
                <span class="upload-trigger is-small">上传 Logo</span>
              </el-upload>
              <div v-if="userStore.logoInherited" style="font-size: 11px; color: #e6a23c; margin-top: 4px; max-width: 320px; line-height: 1.5;">
                当前显示的是集团「{{ userStore.logoGroupName }}」的品牌 Logo（无需重复上传）；上传自己的即会改为本账号专属
              </div>
              <div v-else style="font-size: 11px; color: #999; margin-top: 4px;">PNG/JPG/WEBP/SVG，建议正方形（≤500KB）。用于 PDF 速览 / 导出报表头部</div>
            </div>
          </div>
        </el-form-item>

        <el-form-item label="邮箱" prop="email">
          <el-input v-model="form.email" placeholder="请输入新邮箱" />
        </el-form-item>

        <el-form-item label="新密码" prop="newPassword">
          <el-input
            v-model="form.newPassword"
            :type="pwdShow.newPassword ? 'text' : 'password'"
            placeholder="请输入新密码（不修改请留空）"
          >
            <template #suffix>
              <button
                type="button"
                class="pwd-toggle"
                :aria-label="pwdShow.newPassword ? $t('common.hidePassword') : $t('common.showPassword')"
                :aria-pressed="pwdShow.newPassword"
                :title="pwdShow.newPassword ? $t('common.hidePassword') : $t('common.showPassword')"
                @click="pwdShow.newPassword = !pwdShow.newPassword"
              >
                <el-icon><View v-if="!pwdShow.newPassword" /><Hide v-else /></el-icon>
              </button>
            </template>
          </el-input>
        </el-form-item>

        <el-form-item label="确认密码" prop="confirmPassword">
          <el-input
            v-model="form.confirmPassword"
            :type="pwdShow.confirmPassword ? 'text' : 'password'"
            placeholder="请再次输入新密码"
          >
            <template #suffix>
              <button
                type="button"
                class="pwd-toggle"
                :aria-label="pwdShow.confirmPassword ? $t('common.hidePassword') : $t('common.showPassword')"
                :aria-pressed="pwdShow.confirmPassword"
                :title="pwdShow.confirmPassword ? $t('common.hidePassword') : $t('common.showPassword')"
                @click="pwdShow.confirmPassword = !pwdShow.confirmPassword"
              >
                <el-icon><View v-if="!pwdShow.confirmPassword" /><Hide v-else /></el-icon>
              </button>
            </template>
          </el-input>
        </el-form-item>

        <el-form-item>
          <el-button type="primary" :loading="loading" @click="handleSubmit">
            保存修改
          </el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <!-- 两步验证已上移到页面最上方（v1.13.328），此处不再重复渲染 -->

    <!-- 剩余次数卡片 -->
    <el-card class="quota-card">
      <template #header>
        <div class="card-header">
          <span><AppIcon class="icon-text"><DataAnalysis /></AppIcon>联通人口数据配额</span>
        </div>
      </template>
      <div class="quota-content">
        <div class="quota-item">
          <span class="quota-label">剩余次数</span>
          <span class="quota-value available">{{ userStore.availableQuota }}</span>
          <span class="quota-unit">次</span>
        </div>
        <div class="quota-info">
          <p>• 1个位置 + 1个半径 + 1个年月 = 1次</p>
          <p>• 每次查询扣减1次配额</p>
          <p v-if="userStore.quota">• 当前配额: {{ userStore.quota.total }} 次（累计配额: {{ userStore.quota.cumulativeTotal }} 次）</p>
          <p v-if="userStore.quota">• 当前已使用: {{ userStore.quota.used }} 次（累计使用: {{ userStore.quota.cumulativeUsed }} 次）</p>
        </div>

        <!-- v1.13.218：低额度软提醒 ＋ 采购引导（≤ QUOTA_WARN_THRESHOLD；=0 升级为 error 色调）
             口径：阈值与文案常量全部取自 utils/quotaContact.js，⛔ 不就地硬编码数字/联系方式
             🔴 admin 排除：admin 走「平台池兜底」、根本不被自己的额度拦截，且=平台方，
             向自己（jyo@youshi-tech.com）提交采购单语义不通 ⇒ 设计文档身份表把 admin 的
             own_exhausted 记为「—（池兜底）」，与「独立账号」刻意区分。
             `userStore.user &&` 一并要求：避免 user 未就位时 isAdmin 暂判 false 导致提示条闪烁。
             回归钉子：backend/tests/quotaPurchaseGuard.test.js（② 组） -->
        <div
          v-if="quotaApplyLoaded && userStore.user && !isAdmin && userStore.availableQuota <= QUOTA_WARN_THRESHOLD"
          class="quota-warn"
          :class="{ 'is-empty': userStore.availableQuota <= 0 }"
          role="status"
        >
          <AppIcon class="quota-warn-icon"><WarningFilled /></AppIcon>
          <div class="quota-warn-text">
            <div class="qw-title">
              {{ userStore.availableQuota <= 0 ? '剩余次数已用尽' : `剩余次数不足（≤ ${QUOTA_WARN_THRESHOLD} 次）` }}
            </div>
            <div class="qw-sub">可提交采购申请，由我方与您联系；也可直接联系商务</div>
          </div>
          <el-button
            v-if="quotaApply?.status === 'pending'"
            size="small"
            plain
            @click="openQuotaApplyStatus"
          >查看申请状态</el-button>
          <el-button v-else type="primary" size="small" @click="openQuotaApply">申请采购配额</el-button>
        </div>

        <!-- 申请状态回显：pending / accepted / rejected 三态各一行 -->
        <div v-if="quotaApply?.status === 'pending'" class="quota-apply-note is-pending">
          <el-icon class="is-loading"><Loading /></el-icon>采购申请已提交，等待我方联系
        </div>
        <div v-else-if="quotaApply?.status === 'accepted'" class="quota-apply-note is-accepted">
          <AppIcon class="icon-text"><CircleCheck /></AppIcon>
          采购申请已受理，我方将与您联系；<b>充值到账后点「刷新配额」即可见</b>
        </div>
        <div v-else-if="quotaApply?.status === 'rejected'" class="quota-apply-note is-rejected">
          <AppIcon class="icon-text"><WarningFilled /></AppIcon>
          <span>上次采购申请未通过<span v-if="quotaApply.review_note">：{{ quotaApply.review_note }}</span>，可修改后重新提交</span>
        </div>

        <div class="quota-actions">
          <el-button type="text" @click="refreshQuota" :loading="quotaLoading">
            <AppIcon class="icon-text"><Refresh /></AppIcon>刷新配额
          </el-button>
          <el-button type="text" @click="showQuotaHistoryDialog">
            <AppIcon class="icon-text"><Memo /></AppIcon>充值履历
          </el-button>
          <el-button type="text" @click="showHistoryDialog">
            <AppIcon class="icon-text"><Tickets /></AppIcon>购买履历
          </el-button>
        </div>
      </div>
    </el-card>

    <!-- 购买履历对话框 -->
    <el-dialog
      v-model="historyDialogVisible"
      width="1360px"
      :close-on-click-modal="false"
      class="history-dialog dialog-fancy"
    >
      <template #header>
        <div class="dialog-header-fancy">
          <span class="dhf-icon" style="background:#e6f1fb;color:#0d579c;"><AppIcon><Tickets /></AppIcon></span>
          <div>
            <div class="dhf-title">购买履历</div>
            <div class="dhf-sub">历史查询订单与配额消耗记录</div>
          </div>
          <el-button type="primary" plain size="small" style="margin-left:auto;" @click="importDialogVisible = true">
            <AppIcon class="icon-text"><Upload /></AppIcon>导入联通 Excel
          </el-button>
        </div>
      </template>
      <!-- 筛选表单 -->
      <div class="history-filter">
        <el-input
          v-model="filterKeywords"
          placeholder="搜索门店名称"
          aria-label="搜索门店名称"
          style="width: 180px"
          clearable
          @input="handleFilterChange"
        >
          <template #prefix>
            <el-icon><Search /></el-icon>
          </template>
        </el-input>
        <el-select v-model="filterStoreType" placeholder="门店类型" aria-label="按门店类型筛选" style="width: 120px" clearable @change="handleFilterChange">
          <el-option label="已开业" value="已开业" />
          <el-option label="重点候选" value="重点候选" />
          <el-option label="一般候选" value="一般候选" />
          <el-option label="报告取数" value="报告取数" />
        </el-select>
        <!-- v1.13.530：城市/区县支持手动输入（filterable + allow-create）；区县选项随所选城市联动收窄 -->
        <el-select
          v-model="filterCity"
          placeholder="城市（可输入）"
          aria-label="按城市筛选"
          style="width: 130px"
          clearable
          filterable
          allow-create
          default-first-option
          @change="handleCityFilterChange"
        >
          <el-option v-for="city in cityOptions" :key="city" :label="city" :value="city" />
        </el-select>
        <el-select
          v-model="filterDistrict"
          placeholder="区县（可输入）"
          aria-label="按区县筛选"
          style="width: 130px"
          clearable
          filterable
          allow-create
          default-first-option
          @change="handleFilterChange"
        >
          <el-option v-for="d in districtOptions" :key="d" :label="d" :value="d" />
        </el-select>
        <el-select v-model="filterRadius" placeholder="半径" aria-label="按半径筛选" style="width: 120px" clearable @change="handleFilterChange">
          <el-option v-for="r in radiusOptions" :key="r" :label="r" :value="r" />
        </el-select>
        <el-select v-model="filterCityMonth" placeholder="数据年月" aria-label="按数据年月筛选" style="width: 130px" clearable @change="handleFilterChange">
          <el-option v-for="m in cityMonthOptions" :key="m" :label="m" :value="m" />
        </el-select>
        <!-- v1.13.157 集团可见域：「来源」筛选 —— 可见域含多个账号（集团 owner 看到子公司履历）时才出现，与「导出报表」弹窗同款 -->
        <el-select
          v-if="historySourceOptions.length > 1"
          v-model="filterSource"
          placeholder="来源"
          style="width: 140px"
          aria-label="按数据来源筛选购买履历"
          @change="handleFilterChange"
        >
          <el-option label="全部来源" value="all" />
          <el-option
            v-for="s in historySourceOptions"
            :key="s.userId"
            :label="s.isSelf ? '本账号' : s.name"
            :value="s.userId"
          />
        </el-select>
        <!-- v1.13.505：id=1 的 admin 购买履历为全量只读视图（不复制数据行） -->
        <el-tag v-if="historyAllAccess" type="info" size="small" effect="plain" title="管理员账号可查看并导出全系统用户的购买履历；只读，不影响各账号配额">
          管理员全量视图（只读）
        </el-tag>
        <el-tag v-if="historyPullOffNames.length" type="warning" size="small" effect="plain">
          已关闭共享：{{ historyPullOffNames.join('、') }}
        </el-tag>
        <!-- v1.13.440：失败/无数据的请求也写了一条 purchases（quota_used=0），
             默认不展示 ⇒ 用户以为"点了没反应是不是扣钱了"。打开后可逐条核对「未扣费」。 -->
        <el-checkbox v-model="showFailedHistory" @change="onShowFailedChange">含失败记录</el-checkbox>
        <el-button v-if="hasActiveFilters" type="warning" plain @click="resetFilters">
          <el-icon><Close /></el-icon>清除筛选
        </el-button>
        <span class="filter-count">共 {{ filteredHistoryList.length }} 条</span>
        <!-- v1.13.519：超过列表上限（后端 HISTORY_LIST_CAP=2000）时明示，避免误以为只剩这么多 -->
        <span v-if="historyTruncated" class="history-cap-tip">历史共 {{ historyTotal }} 条，仅显示最近 {{ historyList.length }} 条</span>
        <el-button type="primary" size="small" style="margin-left: 12px;" :disabled="compareSelected.length < 2" @click="openCompareDialog">
          <AppIcon class="icon-text"><DataAnalysis /></AppIcon>对比看板{{ compareSelected.length > 0 ? ` (${compareSelected.length})` : '' }}
        </el-button>
        <el-button v-if="compareSelected.length > 0" size="small" @click="clearCompareSelection">
          清空选择
        </el-button>
      </div>

      <div v-if="historyLoading" class="history-loading">
        <el-icon class="is-loading"><Loading /></el-icon>
        <span>加载中...</span>
      </div>
      <el-table
        v-else
        :data="pageHistoryList"
        stripe
        border
        size="small"
        style="width: 100%"
        :header-cell-style="{ whiteSpace: 'nowrap', padding: '8px 0', background: '#fdf6ec', color: 'var(--text-regular)', fontWeight: '600' }"
        :cell-style="{ whiteSpace: 'nowrap' }"
        @selection-change="handleCompareSelectionChange"
      >
        <!-- v1.13.440：失败行不可勾选 —— 它没有结果数据，勾进「对比看板/导出」只会得到空表 -->
        <el-table-column type="selection" width="40" :selectable="(row) => !row.is_failed" />
        <el-table-column label="订单ID" width="110" fixed>
          <template #default="{ row }">
            <span style="font-size:12px;white-space:nowrap;">{{ row.order_no || row.id }}</span>
          </template>
        </el-table-column>
        <!-- v1.13.157 集团可见域：履历混排多个账号时标出「这是谁买的」；单账号场景隐藏，不增加视觉噪音 -->
        <el-table-column v-if="historySourceOptions.length > 1" label="来源" width="120" fixed>
          <template #default="{ row }">
            <el-tag v-if="row.is_self" size="small" effect="plain" type="info">本账号</el-tag>
            <el-tag v-else size="small" effect="plain" type="success">{{ row.owner_name || '-' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="购买时间" width="135">
          <template #default="{ row }">
            <span style="font-size:12px;">{{ row.created_at ? formatUtcDateTime(row.created_at) : '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="门店名称" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">
            <span>{{ row.store_name || '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="门店类型" width="90" align="center">
          <template #default="{ row }">
            <!-- v1.13.342：报告取数不是门店购买，明确标出来源；否则会自动显示英文 'report' 且筛不到 -->
            <el-tooltip v-if="row.is_report" :content="row.source_note" placement="top">
              <el-tag size="small" type="warning" effect="plain">{{ row.store_type_label || '报告取数' }}</el-tag>
            </el-tooltip>
            <!-- v1.13.439：商圈洞察刷新同样不是门店购买（无半径、无门店指标），标出来源 -->
            <el-tooltip v-else-if="row.is_district" :content="row.source_note" placement="top">
              <el-tag size="small" type="info" effect="plain">{{ row.store_type_label || '商圈人口' }}</el-tag>
            </el-tooltip>
            <el-tag v-else-if="row.store_type" size="small">{{ row.store_type }}</el-tag>
            <span v-else>-</span>
          </template>
        </el-table-column>
        <!-- v1.13.444：「这一行是导入的还是买的」—— 与门店「已购报表」同一后端判据（IMPORT_FLAG_SQL）。
             放在「门店类型」后面，和类型标签挨在一起；宽度只给 80，所以不写长文案，靠 tooltip 解释。 -->
        <el-table-column label="获取方式" width="80" align="center">
          <template #default="{ row }">
            <el-tooltip
              :content="row.is_import ? '由联通 Excel 报表导入（非实时购买，数据月份以报表导出时点为准）' : '调用联通接口实时购买'"
              placement="top"
            >
              <el-tag size="small" effect="plain" :type="row.is_import ? 'warning' : 'info'">
                {{ row.is_import ? '导入' : '购买' }}
              </el-tag>
            </el-tooltip>
          </template>
        </el-table-column>
        <!-- v1.13.444：城市/区县合并成一列 —— 两列 155px 挤不出「获取方式」的位置，
             而这两列内容短（上海市/长宁区），合起来比拆开更好扫读。 -->
        <el-table-column label="城市 / 区县" width="150">
          <template #default="{ row }">
            <span>{{ cityDistrictText(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="半径" width="75">
          <template #default="{ row }">
            {{ row.radius_display || (row.radius ? row.radius + '米' : '-') }}
          </template>
        </el-table-column>
        <el-table-column label="数据年月" width="90" align="center">
          <template #default="{ row }">
            <template v-if="row.city_month">
              <el-tooltip :content="isCityMonthExpired(row.city_month) ? '数据距今超过12个月，建议更新' : '数据年月'" placement="top">
                <span :style="isCityMonthExpired(row.city_month) ? { color: '#f56c6c', fontWeight: 'bold', cursor: 'pointer' } : { color: '#67c23a', cursor: 'pointer' }">
                  <span v-if="isCityMonthExpired(row.city_month)" style="margin-right: 2px;">⏰</span>{{ row.city_month }}
                </span>
              </el-tooltip>
            </template>
            <span v-else>-</span>
          </template>
        </el-table-column>
        <el-table-column label="扣除次数" width="85" align="center">
          <template #default="{ row }">
            <!-- v1.13.440：失败行的 quota_used 恒为 0，直接写「未扣」比显示「-」更能消解"是不是扣了钱"的疑虑 -->
            <span v-if="row.is_failed" style="color:#14724f;font-weight:600;">未扣</span>
            <span v-else class="quota-used">{{ row.quota_used ? '-' + row.quota_used : '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column width="75" align="center">
          <template #header>
            <el-tooltip content="该记录购买后，它所属账号当时的剩余次数（来源非本账号时是对方账号的余额，不计入本公司配额）" placement="top">
              <span style="cursor: help;">剩余次数</span>
            </el-tooltip>
          </template>
          <template #default="{ row }">
            <span class="quota-remaining">{{ row.remaining ?? '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="80" fixed="right">
          <template #default="{ row }">
            <!-- 失败行没有可查看的结果（详情接口只认 active）⇒ 给出原因，别放一个点了 404 的按钮 -->
            <el-tooltip
              v-if="row.is_failed"
              content="本次请求未取到数据（上游失败或该月无数据），未扣除配额，因此没有结果可查看"
              placement="top"
            >
              <span style="color:#916012;cursor:help;">未扣费</span>
            </el-tooltip>
            <el-button v-else type="primary" link size="small" @click="viewPurchaseDetail(row)">
              查看结果
            </el-button>
          </template>
        </el-table-column>
      </el-table>
      <div style="display:flex;justify-content:flex-end;margin-top:12px;">
        <el-pagination
          v-model:current-page="historyPage"
          v-model:page-size="historyPageSize"
          :total="filteredHistoryList.length"
          :page-sizes="[20, 50, 100, 200]"
          layout="total, sizes, prev, pager, next, jumper"
          background
          small
        />
      </div>
    </el-dialog>

    <!-- 订单对比看板（v1.13.166：由「多订单同图对比」升级为 指标表 + 图表） -->
    <el-dialog v-model="compareDialogVisible" width="min(1080px, 94vw)" class="dialog-fancy" :close-on-click-modal="false" @closed="disposeCompareCharts">
      <template #header>
        <div class="dialog-header-fancy">
          <span class="dhf-icon" style="background:#e1f5ee;color:#17825d;"><AppIcon><DataAnalysis /></AppIcon></span>
          <div>
            <div class="dhf-title">订单对比看板</div>
            <div class="dhf-sub">最多 5 笔订单横向对比 · 指标表 / 人口 / 客流 / 消费</div>
          </div>
        </div>
      </template>
      <div v-if="compareLoading" style="text-align:center;padding:40px;color:var(--text-secondary);">
        <el-icon class="is-loading"><Loading /></el-icon>
        <p style="margin-top:8px;">正在加载对比数据...</p>
      </div>
      <template v-else>
        <div v-if="compareOrders.length < 2" style="text-align:center;padding:30px;color:#999;">
          请至少选择 2 笔订单进行对比（在购买履历列表勾选）
        </div>

        <template v-else>
          <!-- 口径警示：半径不一致（v1.13.166 起不再硬拦，但必须显式提醒，否则横向比大小会误导） -->
          <el-alert
            v-if="!compareRadiusCheck.consistent"
            type="warning"
            :closable="false"
            show-icon
            class="compare-warn"
          >
            <template #title>所选订单半径口径不一致（{{ compareRadiusWarnText }}）</template>
            不同半径的覆盖范围不同，人口 / 客流 / 消费的<b>绝对量不可直接比大小</b>；横向参考请优先看占比类指标（外省到访占比、高消费占比）。
          </el-alert>

          <!-- 对比订单信息 -->
          <div class="compare-orders-bar">
            <el-tag
              v-for="(item, idx) in compareRows"
              :key="item.id"
              :type="['primary','success','warning','danger','info'][idx % 5]"
              effect="light"
              closable
              @close="removeCompareOrder(item.id)"
            >
              {{ item.name }}（{{ item.radii_text }}）
            </el-tag>
            <el-button size="small" type="primary" plain @click="exportCompareCsv"><AppIcon class="icon-text"><Download /></AppIcon>导出对比表</el-button>
          </div>

          <!-- 指标对比表：每列最优高亮；缺数据显示「无数据」（不是 0） -->
          <div class="compare-table-block">
            <h4 class="compare-block-title"><AppIcon class="icon-text"><Tickets /></AppIcon>指标对比表</h4>
            <el-table :data="compareRows" size="small" border stripe style="width:100%">
              <el-table-column label="门店" min-width="150" fixed show-overflow-tooltip>
                <template #default="{ row }">
                  <div class="cmp-store">
                    <span class="cmp-store-name">{{ row.name }}</span>
                    <span class="cmp-store-sub">{{ row.subtitle }}</span>
                  </div>
                </template>
              </el-table-column>
              <el-table-column
                v-for="col in COMPARE_COLUMNS"
                :key="col.key"
                :label="col.label"
                min-width="104"
                align="right"
              >
                <template #default="{ row }">
                  <span
                    :class="{
                      'cmp-best': isBestAt(compareRows, row, col.key),
                      'cmp-radius-warn': col.key === 'radii_text' && !compareRadiusCheck.consistent
                    }"
                    :style="{ color: (row[col.key] === null || row[col.key] === undefined || row[col.key] === '') ? '#c0c4cc' : '' }"
                  >{{ compareCellText(row, col) }}</span>
                </template>
              </el-table-column>
            </el-table>
            <p class="compare-note">
              <span class="cmp-best">绿底</span> ＝ 该列最优（到访 / 居住 / 工作 / 居住+工作 / 外省占比 / 午晚餐 / 高消费占比 取最高，并列都算）；
              <span style="color:#c0c4cc;">「无数据」</span> ＝ 该订单未购买对应联通服务，<b>不等于 0</b>；
              半径 / 数据月 / 峰值时段属口径信息，不参与评比。
            </p>
          </div>

          <!-- 人口规模对比 -->
          <div class="compare-chart-block">
            <h4 class="compare-block-title" style="margin-top:18px;"><AppIcon class="icon-text"><User /></AppIcon>人口规模对比（到访/居住/工作）</h4>
            <div ref="comparePopEl" class="compare-chart-box"></div>
          </div>
          <!-- 客流活跃度对比 -->
          <div class="compare-chart-block">
            <h4 class="compare-block-title" style="margin-top:18px;">⏰ 客流活跃度对比（小时段到访）</h4>
            <div ref="compareFlowEl" class="compare-chart-box"></div>
          </div>
          <!-- 消费能力对比 -->
          <div class="compare-chart-block">
            <h4 class="compare-block-title" style="margin-top:18px;"><AppIcon class="icon-text"><Money /></AppIcon>消费水平对比（居住+工作）</h4>
            <div ref="compareConsumeEl" class="compare-chart-box"></div>
          </div>
        </template>
      </template>
      <template #footer>
        <el-button @click="compareDialogVisible = false">关闭</el-button>
      </template>
    </el-dialog>

    <!-- 充值履历对话框（管理员分配配额历史） -->
    <el-dialog v-model="quotaHistoryDialogVisible" width="700px" class="dialog-fancy" :close-on-click-modal="false">
      <template #header>
        <div class="dialog-header-fancy">
          <span class="dhf-icon" style="background:#faeeda;color:#916012;"><AppIcon><Memo /></AppIcon></span>
          <div>
            <div class="dhf-title">充值履历</div>
            <!-- v1.13.440：原先副标题写「分配 / 退款」，而负数分支实际是**管理员收回额度**，
                 与「购买失败返还配额」是两件事 —— 用户看到「退款」会以为买失败的钱回来了。 -->
            <div class="dhf-sub">管理员分配 / 收回配额记录（负数＝管理员收回，与购买失败无关）</div>
          </div>
        </div>
      </template>
      <div v-if="quotaHistoryLoading" style="text-align:center;padding:30px;color:var(--text-secondary);">加载中...</div>
      <template v-else>
        <el-table :data="quotaHistoryList" stripe border style="width:100%" :max-height="420">
          <el-table-column label="时间" width="150">
            <template #default="{ row }">
              {{ row.created_at ? formatUtcDateTime(row.created_at) : '-' }}
            </template>
          </el-table-column>
          <el-table-column label="操作" width="80" align="center">
            <template #default="{ row }">
              <el-tag :type="row.change_amount >= 0 ? 'success' : 'danger'" size="small">
                {{ row.change_amount >= 0 ? '分配' : '减少' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="变化量" width="90" align="center">
            <template #default="{ row }">
              <span :style="{ color: row.change_amount >= 0 ? '#3B6D11' : '#A32D2D', fontWeight: 600 }">
                {{ row.change_amount >= 0 ? '+' : '' }}{{ row.change_amount }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="变化前" width="80" align="center">
            <template #default="{ row }">{{ row.old_quota }}</template>
          </el-table-column>
          <el-table-column label="变化后" width="80" align="center">
            <template #default="{ row }">{{ row.new_quota }}</template>
          </el-table-column>
          <!-- v1.13.440：写入侧一直记了 operator_name，这个接口原先没 SELECT ⇒ 用户只知道"被加了 100 次"，不知道是谁加的 -->
          <el-table-column label="操作人" min-width="110" align="center">
            <template #default="{ row }">
              <el-tooltip v-if="!row.operator_name" content="早期记录未保存操作人" placement="top">
                <span style="color:#909399;">—</span>
              </el-tooltip>
              <span v-else>{{ row.operator_name }}</span>
            </template>
          </el-table-column>
        </el-table>
        <div v-if="quotaHistoryList.length === 0" style="text-align:center;padding:30px;color:var(--text-secondary);">暂无配额分配记录</div>
      </template>
    </el-dialog>

    <!-- 查看结果对话框 -->
    <el-dialog
      v-model="detailDialogVisible"
      width="95%"
      style="max-width:1400px"
      top="2vh"
      draggable
      class="detail-dialog"
    >
      <template #header>
        <div class="dialog-header-flex">
          <span>
            <AppIcon class="icon-text"><DataAnalysis /></AppIcon>查询结果详情 - {{ currentDetail?.store_name || '订单' + currentDetail?.id }}
            <!-- v1.13.157 集团可见域：打开的是子公司记录时明确标出来源（后端 /api/purchase/:id 已回传 is_self/owner_name） -->
            <el-tag v-if="currentDetail && currentDetail.is_self === false" size="small" effect="plain" type="success" style="margin-left:6px;">
              来源：{{ currentDetail.owner_name || '-' }}
            </el-tag>
          </span>
          <div class="dialog-header-actions">
            <el-button type="success" size="small" class="btn-ai-advice" @click="handleAiAdvice()" :disabled="!resultData || aiAdviceLoading">
              <AppIcon class="icon-text"><Cpu v-if="isVipUser" /><Lock v-else /></AppIcon>{{ isVipUser ? (aiAdviceHasText ? '重新生成 AI 建议' : 'AI 选址建议') : 'AI 选址建议（VIP）' }}
            </el-button>
            <el-button type="danger" size="small" @click="handleStoreScore" :disabled="detailLoading || !currentDetail">
              <AppIcon class="icon-text"><StarFilled /></AppIcon>商圈评分
            </el-button>
            <el-button type="primary" size="small" class="btn-insight" @click="handleDataInsight" :disabled="!resultData || insightLoading">
              <AppIcon v-if="!insightLoading" class="icon-text"><Refresh v-if="insights.length > 0" /><Tickets v-else /></AppIcon>{{ insightLoading ? '分析中...' : (insights.length > 0 ? '重新分析' : '数据洞察') }}
            </el-button>
            <el-button type="primary" size="small" @click="handleExportPDF" :disabled="detailLoading || !currentDetail">
              <AppIcon class="icon-text"><DocumentCopy /></AppIcon>PDF速览
            </el-button>
            <!-- v1.13.157：分享只针对自己的记录（share-token 端点仍是自身口径 user_id = ?）；
                 集团打开子公司记录时隐藏，避免「点了报记录不存在」，也防止把子公司付费数据生成公开分享链接 -->
            <el-button v-if="currentDetail?.is_self !== false" type="warning" size="small" @click="handleShareToWeChat" :disabled="detailLoading || !currentDetail">
              <AppIcon class="icon-text"><Share /></AppIcon>微信分享
            </el-button>
            <el-dropdown @command="handleExportDropdown" :disabled="detailLoading || !currentDetail" trigger="click">
              <el-button type="success" size="small">
                <AppIcon class="icon-text"><Document /></AppIcon>导出报表<el-icon><ArrowDown /></el-icon>
              </el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="excel"><AppIcon class="icon-text"><Document /></AppIcon>导出Excel</el-dropdown-item>
                  <el-dropdown-item command="pdf"><AppIcon class="icon-text"><DocumentCopy /></AppIcon>导出PDF</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </div>
      </template>
      <!-- v1.13.342：报告取数的 result_data 只有 1001 人口服务 ⇒
           详情图表 / 343 指标 / 对比看板大面积空白属正常，先说清楚，别让用户以为报表坏了。
           ⚠️ 独立 v-if（不打断下方 detailLoading → v-else-if 链），也不进 pdfContentRef。 -->
      <el-alert
        v-if="currentDetail?.is_report && !detailLoading"
        type="info"
        :closable="false"
        show-icon
        :title="`立项报告人口取数 · 服务码 ${currentDetail.services?.join('、') || '1001'}`"
        :description="currentDetail.source_note"
        style="margin-bottom:10px;"
      />
      <!-- v1.13.439：商圈刷新的详情没有半径/门店维度指标，先说清楚 -->
      <el-alert
        v-if="currentDetail?.is_district && !detailLoading"
        type="info"
        :closable="false"
        show-icon
        title="商圈洞察刷新取数 · 多边形人口"
        :description="currentDetail.source_note"
        style="margin-bottom:10px;"
      />
      <!-- v1.13.452：AI 数据外发开关（唯一实现见 utils/aiEgress.js）。
           🔴 刻意放在 pdfContentRef **外面** —— 开关进 PDF 会变成一个无意义的控件。
           与本弹窗的「AI 选址建议」按钮成对出现：关掉它按钮就调不动模型。 -->
      <div v-if="!detailLoading && currentDetail" class="ai-egress-bar">
        <el-switch v-model="aiEgressAllowed" size="small" />
        <span class="ai-egress-text">允许将本单数据发送至第三方 AI（火山方舟）用于生成建议</span>
      </div>
      <div v-if="detailLoading" class="detail-loading">
        <el-icon class="is-loading"><Loading /></el-icon>
        <span>加载中...</span>
      </div>
      <div v-else-if="currentDetail" class="detail-horizontal-layout" ref="pdfContentRef">
        <!-- 左栏：信息 + 表格 -->
        <div class="detail-left">
          <div class="detail-info">
            <p><strong>订单ID:</strong> {{ currentDetail.id }}</p>
            <p><strong>查询时间:</strong> {{ formatUtcDateTime(currentDetail.created_at) }}</p>
            <p><strong>位置:</strong> {{ currentDetail.center_lat?.toFixed(6) }}, {{ currentDetail.center_lng?.toFixed(6) }}</p>
            <p><strong>半径:</strong> {{ currentDetail.radii?.length ? currentDetail.radii.join(', ') + '米' : (currentDetail.is_district ? '—（商圈多边形，无半径）' : '—') }}</p>
            <p><strong>数据年月:</strong> {{ currentDetail.city_month }}</p>
          </div>
          <!-- 商圈评分（横向 5 指标评分卡，点击「商圈评分」按钮后显示） -->
          <div v-if="storeScoreVisible && storeScoreItems.length > 0" class="score-section">
            <h4 style="margin:0 0 10px;font-size:14px;color:#333;"><AppIcon class="icon-text"><StarFilled /></AppIcon>商圈评分</h4>
            <div v-if="storeScoreInsufficient" class="score-insufficient">
              <!-- ⚠️ 纯装饰：紧随其后的文字已表达同一信息 ⇒ 读屏忽略 -->
              <span aria-hidden="true">⚠️</span>
              <span>评分用数据不足（所在城市、不同位置、相同半径的订单少于 10 次），评分结果仅供参考</span>
            </div>
            <div class="score-grid">
              <div v-for="(item, idx) in storeScoreItems" :key="idx" class="score-card">
                <div class="score-label">{{ item.label }}</div>
                <!-- v1.13.177 A 档：容器定名，内部 ★ 全部忽略
                     —— 否则 5 个 ★ 会被读屏逐个念成「五角星」 -->
                <div class="score-stars" role="img" :aria-label="`${item.label}：${item.stars} / 5 星`">
                  <span v-for="n in 5" :key="n" class="star" aria-hidden="true" :class="{ 'star-on': n <= item.stars, 'star-off': n > item.stars }">★</span>
                </div>
                <div class="score-value">{{ item.value }}</div>
              </div>
            </div>
          </div>
          <!-- AI 选址建议 -->
          <div v-if="aiAdvice" class="ai-advice-section">
            <h4 style="margin:0 0 6px;font-size:14px;color:#333;"><AppIcon class="icon-text"><Cpu /></AppIcon>AI 选址建议</h4>
            <div v-if="aiAdviceBrand" style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">
              品牌：{{ aiAdviceBrand }} · 业态：{{ aiAdviceCategory }}<template v-if="aiAdviceFromCache"> · <span style="color:var(--el-color-success);">本地缓存（未扣 AI 次数）{{ aiAdviceTs ? '，' + formatTimestamp(aiAdviceTs) + ' 生成' : '' }}</span></template>
            </div>
            <div style="font-size:13px;line-height:1.8;white-space:pre-wrap;color:#333;">{{ aiAdvice }}</div>
          </div>
          <!-- 数据洞察 -->
          <div v-if="insights.length > 0" class="insight-section">
            <h4 style="margin:0 0 10px;font-size:14px;color:#333;"><AppIcon class="icon-text"><DataAnalysis /></AppIcon>数据洞察</h4>
            <div v-for="(item, idx) in insights" :key="idx" :class="['insight-item', 'insight-' + item.type]">
              <span class="insight-icon">{{ item.type === 'positive' ? '✅' : item.type === 'warning' ? '⚠️' : '💡' }}</span>
              <span class="insight-text">{{ item.text }}</span>
            </div>
          </div>
          <div v-if="resultData" class="detail-result">
            <div class="result-grid" v-html="sanitizeHtml(formatResultData(resultData))"></div>
          </div>
          <div v-else class="no-result">
            <p>暂无数据（该订单配额已返还）</p>
          </div>
        </div>
        <!-- 右栏：图表列表 -->
        <div class="detail-right" v-if="chartList.length > 0">
          <h4 style="margin:0 0 12px;font-size:15px;color:#333;"><AppIcon class="icon-text"><TrendCharts /></AppIcon>数据可视化</h4>
          <div v-for="item in chartList" :key="item.serviceCode" class="chart-card">
            <h5 class="chart-title">{{ item.title }}</h5>
            <div :ref="el => registerChartEl(el, item.chartKey)" class="chart-box"></div>
          </div>
        </div>
      </div>
    </el-dialog>

    <!-- 微信分享预览对话框 -->
    <el-dialog
      v-model="shareDialogVisible"
      width="420px"
      :close-on-click-modal="true"
      class="share-dialog dialog-fancy"
    >
      <template #header>
        <div class="dialog-header-fancy">
          <span class="dhf-icon" style="background:#e1f5ee;color:#17825d;"><AppIcon><ChatDotRound /></AppIcon></span>
          <div>
            <div class="dhf-title">微信分享</div>
            <div class="dhf-sub">生成分享卡片发送给好友</div>
          </div>
        </div>
      </template>
      <div class="share-preview" v-if="shareImageData">
        <img :src="shareImageData" alt="分享图片" style="width: 100%; border-radius: 6px; box-shadow: 0 2px 8px rgba(0,0,0,0.1);" />
      </div>
      <p class="share-hint">
        长按图片保存到相册，即可分享到微信
      </p>
      <template #footer>
        <div class="share-actions">
          <el-button type="primary" @click="copyImageToClipboard">
            <AppIcon class="icon-text"><DocumentCopy /></AppIcon>复制图片
          </el-button>
          <el-button @click="downloadShareImage">
            <AppIcon class="icon-text"><Download /></AppIcon>保存图片
          </el-button>
        </div>
        <p class="share-tip">电脑端：复制图片后到微信按 Ctrl+V 粘贴发送</p>
      </template>
    </el-dialog>

    <!-- 外部联通 Excel 批量导入（所有登录用户；仅能匹配本人名下门店） -->
    <!-- v1.13.205：体验 VIP 用户申请表单（公司名 / 所在部门 / 联系人 / 电子邮箱 / 联系电话） -->
    <el-dialog
      v-model="vipApplyDialogVisible"
      title="体验 VIP 用户"
      width="520px"
      class="vip-apply-dialog"
      @closed="onVipApplyClosed"
    >
      <div class="vip-apply-intro">
        <AppIcon class="icon-text"><GoldMedal /></AppIcon>
        <span>提交以下信息后，我们将为您的账号开通 <strong>30 天 VIP 试用</strong>。</span>
      </div>
      <el-form
        ref="vipApplyFormRef"
        :model="vipApplyForm"
        :rules="vipApplyRules"
        label-width="88px"
        class="vip-apply-form"
      >
        <el-form-item label="公司名" prop="company">
          <el-input v-model="vipApplyForm.company" placeholder="请输入公司名称" maxlength="100" />
        </el-form-item>
        <el-form-item label="所在部门" prop="department">
          <el-input v-model="vipApplyForm.department" placeholder="如：拓展部 / 运营部 / 市场部" maxlength="100" />
        </el-form-item>
        <el-form-item label="联系人" prop="contact_name">
          <el-input v-model="vipApplyForm.contact_name" placeholder="请输入联系人姓名" maxlength="60" />
        </el-form-item>
        <el-form-item label="电子邮箱" prop="contact_email">
          <el-input v-model="vipApplyForm.contact_email" placeholder="name@company.com" maxlength="120" />
          <!-- v1.13.206：建议公司域名邮箱（软提示，**不阻断提交**）—— 小客户常只有 QQ/163 邮箱，
               硬拦会直接丢线索；是否放行交给管理员审核时人工甄别。 -->
          <div v-if="showPublicEmailHint" class="vip-email-hint">
            <el-icon><WarningFilled /></el-icon>
            <span>建议填写公司域名邮箱，便于审核通过</span>
          </div>
        </el-form-item>
        <el-form-item label="联系电话" prop="contact_phone">
          <el-input v-model="vipApplyForm.contact_phone" placeholder="如：13800138000 / 021-12345678" maxlength="30" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="vipApplyDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="vipApplySubmitting" @click="submitVipApply">申请</el-button>
      </template>
    </el-dialog>

    <!-- v1.13.218：联通配额采购申请单（意向单；提交后我方商务线下确认合同与付款） -->
    <QuotaPurchaseDialog
      v-model="quotaApplyDialogVisible"
      :prefill="{ company: userStore.user?.company, email: userStore.user?.email }"
      @submitted="onQuotaApplySubmitted"
    />

    <PurchaseImportDialog v-model="importDialogVisible" @imported="onImportDone" />
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import echarts from '@/utils/echarts'
import { captureMapToCanvas, captureMapOnlyCanvas, captureShoppingCenterMap } from '@/utils/mapCapture'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useUserStore } from '@/stores/user'
import { requireVip } from '@/utils/vipGate'
import { formatVipUntil, vipDaysRemaining, isVipExpiredFor, isVipExpiringFor } from '@/utils/vipUntil'
import { Loading, Location, Search, Close, ArrowDown, Present, GoldMedal, Setting, DataAnalysis, Refresh, Memo, Tickets, Upload, Download, User, Money, Cpu, Lock, StarFilled, DocumentCopy, Document, Share, ChatDotRound, TrendCharts, WarningFilled, CircleCheck } from '@element-plus/icons-vue'
import AppIcon from '@/components/AppIcon.vue'
import axios from 'axios'
import { sanitizeHtml } from '@/utils/sanitizeHtml'
// v1.13.517：库里 created_at / quota_history.created_at 是 SQLite UTC 字符串，
//   ⛔ 不可直接 new Date(str)（Safari Invalid Date、Chrome 当本地时间 ⇒ 早 8 小时），统一走共享工具转本地
import { formatUtcDateTime } from '@/utils/datetime.js'
// v1.13.427：导入记录（联通 Excel 长表）→ 按报表自带中文分组，纯函数、有单测
import { get1001Dict } from '@/utils/smartsteps1001'
// v1.13.429：结果表格/图表抽成共享模块（购买履历 / 已购报表同一份实现）
import { excludeServices, getServiceName, formatP0SData, formatArrayData, formatResultData } from '@/utils/purchaseResultHtml'
import { buildChartListFrom, buildChartOption, buildImportBarOption, findFieldValue } from '@/utils/purchaseCharts'
import PurchaseImportDialog from '@/components/PurchaseImportDialog.vue'
// v1.13.329：品牌→业态解析统一走 utils/storeBrand.js（原先本文件与
// StoreSmartstepsDialog.vue 各内联一份，改一处会漂移）
import { resolveBrandCategory } from '@/utils/storeBrand.js'
import { promptCategoryIfUnmapped } from '@/utils/storeBrandPrompt.js'
// v1.13.451：同一订单的 AI 建议本地复用（与 StoreSmartstepsDialog 同一份实现）
import { readCachedAdvice, writeCachedAdvice } from '@/utils/aiAdviceCache'
// v1.13.452：AI 数据外发知情与开关（原先本入口完全没有 ⇒ 开关形同虚设，见 utils/aiEgress.js）
import { useAiEgressAllowed, ensureAiEgressConsent } from '@/utils/aiEgress'
import QuotaPurchaseDialog from '@/components/QuotaPurchaseDialog.vue'
// v1.13.321：两步验证设置卡片
import TwoFactorCard from '@/components/TwoFactorCard.vue'
import { QUOTA_WARN_THRESHOLD } from '@/utils/quotaContact'
// v1.13.166 多订单对比看板：解析器抽成单一权威模块（原先内联在本文件，新看板与图表必须同口径）
import { extractApiResult, extractPopSums, extractFlowData, extractConsumeData } from '@/utils/smartstepsExtract'
import {
  COMPARE_COLUMNS,
  buildCompareRows,
  isBestAt,
  checkRadiusConsistency,
  formatCell,
  buildCompareCsv
} from '@/utils/orderCompare'

const route = useRoute()
const router = useRouter()
const userStore = useUserStore()
const formRef = ref(null)
const loading = ref(false)

// 外部联通 Excel 批量导入
const importDialogVisible = ref(false)
const onImportDone = async () => {
  if (historyDialogVisible.value) {
    await showHistoryDialog() // 履历已开着 → 刷新列表展示新导入记录
  }
}

// ===== VIP 身份标识 =====
const isVip = computed(() => userStore.user?.role === 'vip' || userStore.user?.role === 'trial')
const isTrial = computed(() => userStore.user?.role === 'trial')
// v1.13.201：非 VIP 两态也要有身份标识 —— 此前个人中心卡片头部仅 isVip 为真才渲染，
// user / admin 该位置全空白（admin 功能上等同 VIP 却同样无标识）。文案沿用 UsersView 既有四态口径。
const isAdmin = computed(() => userStore.user?.role === 'admin')
// 是否 VIP（管理员视为 VIP，用于 AI 选址建议门禁按钮显示）
// v1.13.208：统一指向 store 的唯一判据（本处本就含 trial，但同样收敛以防再分叉）
const isVipUser = computed(() => userStore.isVipActive)
// v1.13.158：vip_until 为空的语义统一为「长期有效（不过期）」—— 与后端 ai.js 的 VIP 门禁判定
// （`!vip_until || 未过期`）保持一致。此前这三处各自把空值当「已过期/剩余 0 天」，会把
// 权限正常的账号显示成红色「已过期」，误导客户以为需要续费。
// v1.13.215：四处就地表达式收敛到 utils/vipUntil.js（单一入口），行为不变 —— 见该文件头注释。
const vipUntilText = computed(() => formatVipUntil(userStore.user?.vip_until))
const vipExpired = computed(() => isVipExpiredFor(userStore.user?.vip_until))
// 是否 30 天内到期（提醒）；无到期日 → null 表示不限（不参与提醒）
const vipDaysLeft = computed(() => vipDaysRemaining(userStore.user?.vip_until))
const vipExpiring = computed(() => isVipExpiringFor(userStore.user?.vip_until))
// v1.13.251：VIP 身份皮肤（卡片顶部金条 + 浅金描边）—— 只在「VIP/试用 且 未过期」时点亮。
// ⛔ 不能只看 isVip：已过期账号 role 仍是 vip，若照样镶金边，会与红色「已过期」徽章自相矛盾。
// ⛔ 也不能用 isVipActive：它含 admin，会把「管理员」染成 VIP，与后台 .vip-role-tag 的口径分叉。
const showVipSkin = computed(() => isVip.value && !vipExpired.value)

// ===== v1.13.205：VIP 试用申请（普通用户提交 → 管理员审核 → 30 天试用）=====
// 只在「普通用户」身份下出现入口：vip / trial 本身已是 VIP，admin 无需申请。
const isPlainUser = computed(() => userStore.user?.role === 'user')
const vipApplyDialogVisible = ref(false)
const vipApplySubmitting = ref(false)
// ⚠️ 必须等 /mine 回来再渲染入口：否则「已有 pending」的用户会先看到按钮、再被抹掉（闪烁）
const vipApplyLoaded = ref(false)
/** 本人最近一条申请：null 表示从未申请 */
const vipApply = ref(null)
const vipApplyFormRef = ref(null)
const vipApplyForm = reactive({
  company: '',
  department: '',
  contact_name: '',
  contact_email: '',
  contact_phone: ''
})
// 与服务端 routes/vipApplications.js 的校验同口径（前端先拦一道，减少无谓往返）
const vipApplyRules = {
  company: [{ required: true, message: '请输入公司名', trigger: 'blur' }],
  department: [{ required: true, message: '请输入所在部门', trigger: 'blur' }],
  contact_name: [{ required: true, message: '请输入联系人', trigger: 'blur' }],
  contact_email: [
    { required: true, message: '请输入电子邮箱', trigger: 'blur' },
    { type: 'email', message: '电子邮箱格式不正确', trigger: 'blur' }
  ],
  contact_phone: [
    { required: true, message: '请输入联系电话', trigger: 'blur' },
    { pattern: /^[0-9+\-() #转ext.]{6,24}$/i, message: '联系电话格式不正确', trigger: 'blur' }
  ]
}
// v1.13.206：电子邮箱「建议公司域名」软提示。命中下列主流免费邮箱域名 ⇒ 显示黄字提示，
// **但绝不阻断提交**（表单校验仍只查格式）——硬拦的代价是直接丢掉只有 QQ/163 邮箱的小客户，
// 而管理员审核环节本身就是人工甄别点，故这里只做引导。
const PUBLIC_EMAIL_DOMAINS = new Set([
  'qq.com', 'vip.qq.com', 'foxmail.com',
  '163.com', 'vip.163.com', '126.com', 'vip.126.com', 'yeah.net', 'yeah.com', '188.com',
  'sina.com', 'sina.cn', 'sohu.com', '21cn.com', '139.com', '189.cn', 'aliyun.com', 'tom.com',
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'icloud.com', 'me.com', 'aol.com', 'yahoo.com', 'yahoo.com.cn', 'yahoo.cn', 'ymail.com',
  'protonmail.com', 'proton.me', 'zoho.com', 'yandex.com', 'mail.ru'
])
const vipApplyEmailDomain = computed(() => {
  const v = String(vipApplyForm.contact_email || '').trim().toLowerCase()
  const at = v.lastIndexOf('@')
  return at === -1 ? '' : v.slice(at + 1)
})
const showPublicEmailHint = computed(() =>
  !!vipApplyEmailDomain.value && PUBLIC_EMAIL_DOMAINS.has(vipApplyEmailDomain.value)
)
// 未申请 / 被驳回 ⇒ 显示按钮（驳回后可改完重提）；pending / approved ⇒ 显示状态文案
const showVipApplyBtn = computed(() =>
  isPlainUser.value && vipApplyLoaded.value && (!vipApply.value || vipApply.value.status === 'rejected')
)

async function fetchVipApply() {
  try {
    // 冷启动直达 /account 时 store 里可能还没有 user ⇒ 先补一次，否则会误判成「非普通用户」而漏拉申请
    if (!userStore.user) await userStore.fetchUser()
    if (userStore.user?.role !== 'user') {
      vipApply.value = null
      return
    }
    const { data } = await axios.get('/api/vip-applications/mine')
    vipApply.value = data?.application || null
  } catch (e) {
    // 申请状态是「锦上添花」，拉不到就不展示，绝不因此阻塞个人中心
    vipApply.value = null
  } finally {
    vipApplyLoaded.value = true
  }
}

function openVipApply() {
  // 公司名/邮箱优先用账号已有信息预填（用户仍可改）
  if (!vipApplyForm.company) vipApplyForm.company = userStore.user?.company || ''
  if (!vipApplyForm.contact_email) vipApplyForm.contact_email = userStore.user?.email || ''
  vipApplyDialogVisible.value = true
}

function onVipApplyClosed() {
  vipApplyFormRef.value?.clearValidate()
}

async function submitVipApply() {
  if (!vipApplyFormRef.value) return
  try {
    await vipApplyFormRef.value.validate()
  } catch (e) {
    return // 表单校验未通过，界面上已有逐项提示
  }
  vipApplySubmitting.value = true
  try {
    const { data } = await axios.post('/api/vip-applications', { ...vipApplyForm })
    vipApply.value = data?.application || { status: 'pending' }
    vipApplyDialogVisible.value = false
    ElMessage.success(data?.message || '申请已提交，请等待管理员审核')
  } catch (error) {
    ElMessage.error(error?.response?.data?.message || '提交申请失败，请稍后重试')
  } finally {
    vipApplySubmitting.value = false
  }
}

/** 管理员通过后本地角色可能还是旧值 ⇒ 一键重拉身份 */
function refreshIdentity() {
  userStore.fetchUser()
}

// ===== v1.13.218：联通配额「采购申请单」（用户提交 → 我方联系 → 管理员受理）=====
// 与 VIP 试用申请同构：申请状态是「锦上添花」，拉不到就不展示，绝不因此阻塞个人中心。
const quotaApplyDialogVisible = ref(false)
// ⚠️ 同 vipApplyLoaded：必须等 /mine 回来再渲染提醒块，
//    否则「额度已用尽」的用户会先看不到任何入口（闪烁）
const quotaApplyLoaded = ref(false)
/** 本人最近一条采购申请：null 表示从未申请 */
const quotaApply = ref(null)

async function fetchQuotaApply() {
  try {
    const { data } = await axios.get('/api/quota-requests/mine')
    quotaApply.value = data?.request || null
  } catch (e) {
    quotaApply.value = null
  } finally {
    quotaApplyLoaded.value = true
  }
}

function openQuotaApply() {
  quotaApplyDialogVisible.value = true
}

function onQuotaApplySubmitted(request) {
  quotaApply.value = request || { status: 'pending' }
}

/**
 * 「查看申请状态」——纯文本展示。
 * ⛔ 刻意不用 HTML 渲染（公司名/用途是用户自填字段），避免任何 XSS 面；
 *    用全角间隔号串成一行，避免 ElMessageBox 把 \n 折成空白。
 */
function openQuotaApplyStatus() {
  const r = quotaApply.value || {}
  const parts = [
    `公司名：${r.company || '—'}`,
    `采购次数：${r.want_amount ?? '—'} 次`,
    `提交时间：${r.created_at ? formatUtcDateTime(r.created_at) : '—'}`,
    '状态：已提交，等待我方联系'
  ]
  ElMessageBox.alert(parts.join('　·　'), '采购申请状态', {
    confirmButtonText: '我知道了',
    type: 'info'
  }).catch(() => { /* ESC / 关闭会 reject('close')，必须吞掉 */ })
}
const quotaLoading = ref(false)

// 购买履历相关
const historyDialogVisible = ref(false)
const historyLoading = ref(false)
const historyList = ref([])
/** v1.13.440：含失败/无数据记录（`status='failed'`，恒不扣配额）—— 默认关 */
const showFailedHistory = ref(false)

// 充值履历（配额分配历史）相关
const quotaHistoryDialogVisible = ref(false)
const quotaHistoryLoading = ref(false)
const quotaHistoryList = ref([])

// 筛选相关
const filterKeywords = ref('')
const filterStoreType = ref('')
const filterCity = ref('')
const filterDistrict = ref('')
const filterRadius = ref('')
const filterCityMonth = ref('')

// v1.13.157 集团可见域：「来源」筛选
// · historySourceOptions / historyPullOffNames 由 GET /api/purchase/history 的
//   sources / blockedByPullOff 填充（后端 scopeSummary）
// · 只有「可见域含多个账号」时（集团 owner 看到子公司履历）下拉与「来源」列才出现；
//   普通账号（含子公司成员）恒为单来源 ⇒ 自动隐藏，不增加视觉噪音
const filterSource = ref('all')
const historySourceOptions = ref([])
const historyPullOffNames = ref([])
// v1.13.505：仅 id=1 的 admin 为 true（后端 historyScope 全量只读分支）
const historyAllAccess = ref(false)
// v1.13.519：列表上限截断提示（后端 HISTORY_LIST_CAP=2000；admin 全量恒不截断）
const historyTotal = ref(0)
const historyTruncated = ref(false)

// 筛选选项（从历史数据中提取）
const storeTypeOptions = ['已开业', '重点候选', '一般候选']
const cityOptions = computed(() => [...new Set(historyList.value.map(h => h.city).filter(Boolean))])
// v1.13.530：城市/区县筛选支持手动输入 —— 与购物中心筛选（v1.13.485）同口径：
//   输入值恰好等于候选里已有的名称 ⇒ 精确匹配（「城区」不会误带「宿城区」）；否则按包含匹配（「上海」命中「上海市」）。
const matchOptionFilter = (value, query, options) => {
  const q = String(query ?? '').trim()
  if (!q) return true
  const v = String(value ?? '').trim()
  if (!v) return false
  const exact = (options || []).some(o => String(o).trim() === q)
  return exact ? v === q : v.toLowerCase().includes(q.toLowerCase())
}
// 区县候选随所选城市联动（未选城市＝全部区县；手输简写同样收窄）
const districtOptions = computed(() => {
  const rows = filterCity.value
    ? historyList.value.filter(h => matchOptionFilter(h.city, filterCity.value, cityOptions.value))
    : historyList.value
  return [...new Set(rows.map(h => h.district).filter(Boolean))]
})
const radiusOptions = computed(() => [...new Set(historyList.value.map(h => h.radius_display || h.radius).filter(Boolean))])
const cityMonthOptions = computed(() => [...new Set(historyList.value.map(h => h.city_month).filter(Boolean))])

// 是否有激活的筛选条件
const hasActiveFilters = computed(() => {
  return filterKeywords.value || filterStoreType.value || filterCity.value || filterDistrict.value || filterRadius.value || filterCityMonth.value
    || (historySourceOptions.value.length > 1 && filterSource.value !== 'all')
})

// 筛选后的历史列表
const filteredHistoryList = computed(() => {
  return historyList.value.filter(h => {
    // 关键词搜索（门店名称）
    if (filterKeywords.value && !h.store_name?.toLowerCase().includes(filterKeywords.value.toLowerCase())) {
      return false
    }
    // 门店类型
    if (filterStoreType.value && (h.store_type_label || h.store_type) !== filterStoreType.value) {
      return false
    }
    // 城市（v1.13.530：支持手输简写/全称，口径见 matchOptionFilter）
    if (!matchOptionFilter(h.city, filterCity.value, cityOptions.value)) {
      return false
    }
    // 区县（v1.13.530：同上；候选已随城市联动）
    if (!matchOptionFilter(h.district, filterDistrict.value, districtOptions.value)) {
      return false
    }
    // 半径
    if (filterRadius.value && h.radius_display !== filterRadius.value && h.radius !== filterRadius.value) {
      return false
    }
    // 数据年月
    if (filterCityMonth.value && h.city_month !== filterCityMonth.value) {
      return false
    }
    // 来源（v1.13.157 集团可见域；'all' 或单来源时不生效）
    if (filterSource.value !== 'all' && Number(h.owner_user_id) !== Number(filterSource.value)) {
      return false
    }
    return true
  })
})

// 履历本地分页（单次批量可超 100 条，购买履历列表需分页浏览）
const historyPage = ref(1)
const historyPageSize = ref(20)
const pageHistoryList = computed(() => {
  const start = (historyPage.value - 1) * historyPageSize.value
  return filteredHistoryList.value.slice(start, start + historyPageSize.value)
})

// 筛选变化时重置页码
const handleFilterChange = () => {
  historyPage.value = 1
}

// v1.13.530：换城市后，原区县若在新城市下无任何匹配行则清空（联动）
const handleCityFilterChange = () => {
  const d = String(filterDistrict.value ?? '').trim()
  if (d) {
    const stillValid = historyList.value.some(h =>
      matchOptionFilter(h.city, filterCity.value, cityOptions.value) &&
      matchOptionFilter(h.district, d, districtOptions.value)
    )
    if (!stillValid) filterDistrict.value = ''
  }
  handleFilterChange()
}

// 重置筛选
const resetFilters = () => {
  filterKeywords.value = ''
  filterStoreType.value = ''
  filterCity.value = ''
  filterDistrict.value = ''
  filterRadius.value = ''
  filterCityMonth.value = ''
  filterSource.value = 'all'
  historyPage.value = 1
}

// 查看详情相关
const detailDialogVisible = ref(false)
const detailLoading = ref(false)
const currentDetail = ref(null)
const resultData = ref(null)

// 商圈评分：点击「商圈评分」按钮后显示评分卡片；storeScoreInsufficient 标记同城同半径订单 <10
const storeScoreVisible = ref(false)
const storeScoreItems = ref([])
const storeScoreInsufficient = ref(false)

// 点击「商圈评分」：提示 → 统计同城同半径订单数 → 显示评分卡（<10 笔标记数据不足）
const handleStoreScore = async () => {
  if (!currentDetail.value) return
  // 提示文案（用户确认）
  let confirmed = false
  try {
    await ElMessageBox.confirm(
      '建议所在城市、不同位置、相同半径数据查询 10 次以上使用。是否继续？',
      '商圈评分',
      { confirmButtonText: '确定', cancelButtonText: '取消', type: 'info' }
    )
    confirmed = true
  } catch (e) {
    // 用户取消
  }
  if (!confirmed) return

  // 统计同城、不同位置、相同半径的订单数（含当前订单）
  const cur = currentDetail.value
  const curCity = cur.city || cur.district || ''
  const curRadius = parseOrderRadius(cur) || []
  const curRadiusKey = [...curRadius].sort((a, b) => a - b).join(',')
  let sameCount = 0
  for (const h of historyList.value) {
    if (h.id === cur.id) continue
    const hCity = h.city || h.district || ''
    if (curCity && hCity && hCity !== curCity) continue
    const hR = parseOrderRadius(h) || []
    const hKey = [...hR].sort((a, b) => a - b).join(',')
    if (curRadiusKey && hKey !== curRadiusKey) continue
    sameCount++
  }
  sameCount += 1 // 加当前订单本身
  storeScoreInsufficient.value = sameCount < 10

  // 生成评分卡片数据（星级算法：简版——数据充足时后续可升级为相对分位法）
  try {
    storeScoreItems.value = await buildStoreScoreItems(cur.result_data, sameCount, cur.center_lat, cur.center_lng)
  } catch (e) {
    console.error('生成商圈评分失败:', e)
    storeScoreItems.value = []
  }
  storeScoreVisible.value = true
  ElMessage.success(storeScoreInsufficient.value ? '评分用数据不足，结果仅供参考' : `基于 ${sameCount} 笔同城同半径订单评分`)
}

// Haversine 距离（米）
const calcDistance = (lat1, lng1, lat2, lng2) => {
  const R = 6371000
  const rad = d => d * Math.PI / 180
  const dLat = rad(lat2 - lat1)
  const dLng = rad(lng2 - lng1)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

// 简版评分生成：人口/客流/消费基于本单 result_data 分档；竞争压力基于本地门店+竞品（2km范围）；商业成熟度需 POI（暂占位）
const buildStoreScoreItems = async (resultData, orderCount, centerLat, centerLng) => {
  const api = extractApiResult(resultData)
  const items = []

  // 1. 人口规模：居住+工作
  const pops = extractPopSums(api)
  const rwPop = pops ? (pops.live || 0) + (pops.work || 0) : 0
  const popStars = rwPop >= 20000 ? 5 : rwPop >= 10000 ? 4 : rwPop >= 5000 ? 3 : rwPop >= 2000 ? 2 : 1
  items.push({ label: '人口规模', stars: popStars, value: rwPop > 0 ? (rwPop / 10000).toFixed(1) + '万(居住+工作)' : '暂无数据' })

  // 2. 客流活跃度：工作日午晚餐时段(11-13 + 17-19 点)到访合计
  const flow = extractFlowData(api)
  const lunchDinner = (flow?.values || []).reduce((acc, v, i) => {
    const h = parseInt(flow.hours[i])
    if ((h >= 11 && h <= 13) || (h >= 17 && h <= 19)) return acc + v
    return acc
  }, 0)
  const flowStars = lunchDinner >= 8000 ? 5 : lunchDinner >= 4000 ? 4 : lunchDinner >= 2000 ? 3 : lunchDinner >= 800 ? 2 : 1
  items.push({ label: '客流活跃度', stars: flowStars, value: lunchDinner > 0 ? '午晚餐时段 ' + lunchDinner.toLocaleString() + ' 人次' : '暂无数据' })

  // 3. 消费能力：1009 spendpower 高消费段占比（spendpower ≥6）
  const cons = extractConsumeData(api)
  const totalCons = cons ? cons.low + cons.mid + cons.high : 0
  const highRatio = cons && totalCons > 0 ? cons.high / totalCons : 0
  const consStars = highRatio >= 0.5 ? 5 : highRatio >= 0.35 ? 4 : highRatio >= 0.2 ? 3 : highRatio >= 0.1 ? 2 : 1
  items.push({ label: '消费能力', stars: consStars, value: cons ? '高消费占比 ' + Math.round(highRatio * 100) + '%' : '暂无数据' })

  // 4. 商业成熟度：0.5km 内 商场/写字楼/学校/医院/酒店 POI 计数（后端高德代理）
  // 5. 竞争压力：0.5km 范围内 同品牌门店数 + 竞品门店数（反向指标，压力越大星越少）
  let poiCounts = null
  let sameBrand = 0
  let competitorCnt = 0
  try {
    const [poiRes, markersRes, competitorsRes] = await Promise.all([
      centerLat != null && centerLng != null
        ? axios.post('/api/poi/business-count', { lng: centerLng, lat: centerLat, radius: 500 })
        : Promise.resolve({ data: null }),
      axios.get('/api/markers'),
      axios.get('/api/competitors')
    ])
    if (poiRes.data && poiRes.data.success) {
      poiCounts = poiRes.data.counts
    }
    const curStoreName = currentDetail.value?.store_name || ''
    const markers = markersRes.data.markers || []
    // 先找当前订单对应的门店 marker，取其品牌
    const curMarker = markers.find(m => m.name === curStoreName)
    const curBrand = curMarker?.brand || ''
    // 我的门店：同品牌（brand 相同）且在 0.5km 内
    for (const m of markers) {
      if (!m || typeof m.latitude !== 'number' || typeof m.longitude !== 'number') continue
      if (m.name === curStoreName) continue
      if (centerLat != null && centerLng != null && calcDistance(centerLat, centerLng, m.latitude, m.longitude) <= 500) {
        // 同品牌判断：品牌字段一致（markers 有 brand 字段）
        if (curBrand && m.brand && m.brand === curBrand) sameBrand++
      }
    }
    // 竞品：0.5km 内全部计为竞争（竞品本身代表竞争压力）
    for (const c of competitorsRes.data.competitors || []) {
      if (!c || typeof c.latitude !== 'number' || typeof c.longitude !== 'number') continue
      if (centerLat != null && centerLng != null && calcDistance(centerLat, centerLng, c.latitude, c.longitude) <= 500) {
        competitorCnt++
      }
    }
  } catch (e) {
    console.error('获取POI/门店/竞品失败:', e)
  }

  // 商业成熟度星级：POI 总数分档
  if (poiCounts) {
    const poiTotal = (poiCounts.mall || 0) + (poiCounts.office || 0) + (poiCounts.school || 0) + (poiCounts.hospital || 0) + (poiCounts.hotel || 0)
    const poiStars = poiTotal >= 10 ? 5 : poiTotal >= 6 ? 4 : poiTotal >= 3 ? 3 : poiTotal >= 1 ? 2 : 1
    const detail = []
    if (poiCounts.mall) detail.push(`商场${poiCounts.mall}`)
    if (poiCounts.office) detail.push(`写字楼${poiCounts.office}`)
    if (poiCounts.school) detail.push(`学校${poiCounts.school}`)
    if (poiCounts.hospital) detail.push(`医院${poiCounts.hospital}`)
    if (poiCounts.hotel) detail.push(`酒店${poiCounts.hotel}`)
    items.push({ label: '商业成熟度', stars: poiStars, value: `0.5km内 ${detail.join(' ')}` })
  } else {
    items.push({ label: '商业成熟度', stars: 0, value: '暂无数据' })
  }

  const pressureScore = sameBrand + competitorCnt * 2 // 竞品权重更高
  const pressureStars = pressureScore <= 0 ? 5 : pressureScore <= 2 ? 4 : pressureScore <= 4 ? 3 : pressureScore <= 6 ? 2 : 1
  items.push({
    label: '竞争压力',
    stars: pressureStars,
    value: `0.5km内 同品牌${sameBrand}家 + 竞品${competitorCnt}家`
  })

  return items
}

// 图表相关
const chartList = ref([])
// 构建图表列表（v1.13.429：逻辑在 utils/purchaseCharts.js，与已购报表共用同一份）
const buildChartList = (data) => {
  chartList.value = buildChartListFrom(data)
}
const chartElMap = ref({})
const chartInst = ref({})
const pdfContentRef = ref(null)
const insights = ref([])
const insightLoading = ref(false)
let chartResizeHandler = null

// ====== 查询结果对比（多订单同图对比） ======
const compareDialogVisible = ref(false)
const compareLoading = ref(false)
const compareSelected = ref([])     // 履历列表勾选的订单（用于计数/按钮状态）
const compareOrders = ref([])       // 实际参与对比的订单（含完整数据）
const compareCharts = {}            // {key: echarts实例}
const comparePopEl = ref(null)
const compareFlowEl = ref(null)
const compareConsumeEl = ref(null)

// 勾选变化
const handleCompareSelectionChange = (rows) => {
  compareSelected.value = rows
}

const clearCompareSelection = () => {
  compareSelected.value = []
  compareOrders.value = []
}

// 打开对比对话框：加载所选订单的 result_data
// 解析订单半径（兼容 JSON 数组字符串/数字/radius_display）→ 返回归一化后的半径数组
const parseOrderRadius = (row) => {
  let raw = row.radius
  if (raw === undefined || raw === null || raw === '') {
    const rd = row.radius_display || ''
    const m = rd.match(/(\d+(?:\.\d+)?)/g)
    return m ? m.map(Number) : null
  }
  if (Array.isArray(raw)) return raw.map(Number)
  if (typeof raw === 'number') return [raw]
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed.map(Number)
    const n = Number(parsed)
    if (!isNaN(n)) return [n]
  } catch (e) {}
  const n = Number(raw)
  if (!isNaN(n)) return [n]
  return null
}

// v1.13.166：原 isSameRadius 已删除 —— 半径口径判据统一走 @/utils/orderCompare 的
// checkRadiusConsistency / radiusSignature（原先此处与看板各有一份，属分裂隐患）。

const openCompareDialog = async () => {
  if (compareSelected.value.length < 2) {
    ElMessage.warning('请至少选择 2 笔订单进行对比')
    return
  }
  // v1.13.166：补齐上限闸门。原先「最多 5 笔」只写在标题文案里、**从未真正限制**，
  //   勾 8 笔就会画出 8 条序列（图表不可读、颜色循环撞色）。看板与图表统一按 5 笔封顶。
  if (compareSelected.value.length > 5) {
    ElMessage.warning(`最多同时对比 5 笔订单（当前已选 ${compareSelected.value.length} 笔），请先取消多余勾选`)
    return
  }
  // v1.13.166：**不再硬拦「半径不一致」**。对比表天然能容纳不同半径（每行显式标注半径），
  //   硬拦反而挡掉了「同一门店 500m vs 1000m」「同城不同点位」这类最常见的对比诉求。
  //   改为：允许打开 ＋ 表上方黄色口径警示条（图上仍注明口径不同、仅供横向参考）。
  compareDialogVisible.value = true
  compareLoading.value = true
  compareOrders.value = []
  try {
    const loaded = []
    for (const row of compareSelected.value) {
      try {
        const { data } = await axios.get(`/api/purchase/${row.id}`)
        // v1.13.166：半径归一化交给 orderCompare.normalizeRadii（展示与判据同一函数，
        //   避免「文本是一种口径、判据是另一种」——本项目反复踩过的分裂坑）
        loaded.push({
          id: data.id,
          store_name: data.store_name || row.store_name || '订单' + data.id,
          city: data.city || row.city,
          district: data.district || row.district,
          store_type: data.store_type || row.store_type,
          // 后端返回 radii 数组；无则回退列表行的 radius（可能是 JSON 字符串/数字）
          radii: (Array.isArray(data.radii) && data.radii.length > 0) ? data.radii : row.radius,
          city_month: data.city_month || row.city_month,
          center_lng: data.center_lng,
          center_lat: data.center_lat,
          created_at: data.created_at || row.created_at,
          order_no: row.order_no,
          owner_name: data.owner_name || row.owner_name,
          is_self: data.is_self !== undefined ? data.is_self : row.is_self,
          quota_used: data.quota_used,
          result_data: data.result_data
        })
      } catch (e) {
        console.error('加载对比订单失败:', row.id, e)
      }
    }
    compareOrders.value = loaded
    if (loaded.length < 2) {
      ElMessage.warning('加载成功的订单不足 2 笔，无法对比')
      compareLoading.value = false
      return
    }
    // 调试：输出首个订单的 result_data 结构便于排查
    if (loaded[0]?.result_data) {
      console.log('[Compare] 首单 result_data 类型:', typeof loaded[0].result_data, 'keys:', loaded[0].result_data ? Object.keys(loaded[0].result_data).slice(0,8) : 'null')
      const api = extractApiResult(loaded[0].result_data)
      console.log('[Compare] 提取的服务数据 keys:', api ? Object.keys(api) : 'null')
      console.log('[Compare] 人口提取:', extractPopSums(api))
      console.log('[Compare] 客流提取:', extractFlowData(api))
      console.log('[Compare] 消费提取:', extractConsumeData(api))
    }
  } catch (e) {
    console.error('对比加载失败:', e)
    ElMessage.error('对比加载失败: ' + e.message)
  } finally {
    compareLoading.value = false
  }
  // 等待 loading 关闭、图表 DOM 渲染完成后再绘图
  await nextTick()
  await nextTick()
  renderCompareCharts()
}

const removeCompareOrder = (id) => {
  compareOrders.value = compareOrders.value.filter(o => o.id !== id)
  compareSelected.value = compareSelected.value.filter(s => s.id !== id)
  if (compareOrders.value.length < 2) {
    disposeCompareCharts()
    return
  }
  nextTick(() => renderCompareCharts())
}

// v1.13.166：extractApiResult / extractPopSums / extractFlowData / extractConsumeData
// 已抽到 @/utils/smartstepsExtract（单一权威）—— 本文件改为 import，勿再内联一份。

// 渲染3张对比图
const renderCompareCharts = async () => {
  disposeCompareCharts()
  const orders = compareOrders.value
  if (orders.length < 2) return

  const colorPalette = ['#2563eb', '#67c23a', '#e6a23c', '#f56c6c', '#909399']

  // 1. 人口规模对比（分组柱状图）
  const popEl = comparePopEl.value
  if (popEl) {
    const series = []
    const dims = [
      { key: 'visit', name: '到访' },
      { key: 'live', name: '居住' },
      { key: 'work', name: '工作' }
    ]
    dims.forEach((dim, di) => {
      series.push({
        name: dim.name,
        type: 'bar',
        data: orders.map(o => {
          const p = extractPopSums(extractApiResult(o.result_data))
          return p ? (p[dim.key] || 0) : 0
        }),
        itemStyle: { color: colorPalette[di] }
      })
    })
    const chart = echarts.init(popEl, null, { renderer: 'canvas', preserveDrawingBuffer: true })
    chart.setOption({
      // A 档（v1.13.356）：canvas 图无文本等价物 ⇒ 读屏读不到。开 aria 后 ECharts
      // 会自动给容器写 role="img" + 这条 description。
      aria: { enabled: true, label: { description: `人口规模对比柱状图：${orders.map(o => o.store_name).join('、')}，维度为到访 / 居住 / 工作` } },
      tooltip: { trigger: 'axis' },
      legend: { data: dims.map(d => d.name) },
      grid: { left: 80, right: 20, top: 40, bottom: 70 },
      xAxis: { type: 'category', data: orders.map(o => o.store_name), axisLabel: { interval: 0, rotate: 30, margin: 14, fontSize: 12 } },
      yAxis: { type: 'value', name: '人数' },
      series
    })
    compareCharts.pop = chart
  }

  // 2. 客流活跃度对比（多折线）
  const flowEl = compareFlowEl.value
  if (flowEl) {
    // 取第一个有客流数据的订单作为 x 轴（保护：首个订单无 1005 时）
    let flowX = []
    for (const o of orders) {
      const f = extractFlowData(extractApiResult(o.result_data))
      if (f && f.hours.length > 0) { flowX = f.hours; break }
    }
    const series = []
    orders.forEach((o, oi) => {
      const f = extractFlowData(extractApiResult(o.result_data))
      series.push({
        name: o.store_name,
        type: 'line',
        smooth: true,
        data: f ? f.values : [],
        itemStyle: { color: colorPalette[oi % 5] },
        lineStyle: { width: 2 }
      })
    })
    const chart = echarts.init(flowEl, null, { renderer: 'canvas', preserveDrawingBuffer: true })
    chart.setOption({
      // A 档（v1.13.356）：客流活跃度对比折线图补文本等价物
      aria: { enabled: true, label: { description: `客流活跃度对比折线图：${orders.map(o => o.store_name).join('、')}` } },
      tooltip: { trigger: 'axis' },
      legend: { data: orders.map(o => o.store_name), type: 'scroll' },
      grid: { left: 80, right: 20, top: 40, bottom: 60 },
      xAxis: { type: 'category', data: flowX, axisLabel: { fontSize: 11 } },
      yAxis: { type: 'value', name: '到访人次' },
      series
    })
    compareCharts.flow = chart
  }

  // 3. 消费水平对比（分组柱状图 低/中/高）
  const consumeEl = compareConsumeEl.value
  if (consumeEl) {
    const levels = [
      { key: 'low', name: '低消费' },
      { key: 'mid', name: '中消费' },
      { key: 'high', name: '高消费' }
    ]
    const series = levels.map((lv, li) => ({
      name: lv.name,
      type: 'bar',
      data: orders.map(o => {
        const c = extractConsumeData(extractApiResult(o.result_data))
        return c ? (c[lv.key] || 0) : 0
      }),
      itemStyle: { color: colorPalette[li] }
    }))
    const chart = echarts.init(consumeEl, null, { renderer: 'canvas', preserveDrawingBuffer: true })
    chart.setOption({
      // A 档（v1.13.356）：消费水平对比柱状图补文本等价物
      aria: { enabled: true, label: { description: `消费水平对比柱状图：${orders.map(o => o.store_name).join('、')}，分低 / 中 / 高三档` } },
      tooltip: { trigger: 'axis' },
      legend: { data: levels.map(l => l.name) },
      grid: { left: 80, right: 20, top: 40, bottom: 70 },
      xAxis: { type: 'category', data: orders.map(o => o.store_name), axisLabel: { interval: 0, rotate: 30, margin: 14, fontSize: 12 } },
      yAxis: { type: 'value', name: '人数' },
      series
    })
    compareCharts.consume = chart
  }
}

const disposeCompareCharts = () => {
  Object.values(compareCharts).forEach(c => c?.dispose())
  for (const k of Object.keys(compareCharts)) delete compareCharts[k]
}

// ====== v1.13.166 对比看板：指标对比表 + 口径校验 + 导出 ======

/** 对比表行（口径全部来自 @/utils/orderCompare，本组件不再自行解析） */
const compareRows = computed(() => buildCompareRows(compareOrders.value))

/** 半径口径校验：不一致时给黄色警示条（不再硬拦，见 openCompareDialog 注释） */
const compareRadiusCheck = computed(() => checkRadiusConsistency(compareOrders.value))

/** 半径不一致时的警示文案（口径分组 → '500/1000米 vs 500米'） */
const compareRadiusWarnText = computed(() =>
  compareRadiusCheck.value.groups
    .map(g => (g.signature ? g.signature.split(',').join('/') + '米' : '未知半径'))
    .join(' vs ')
)

/** 单元格文本（null → 「无数据」，绝不显示成 0） */
const compareCellText = (row, col) => formatCell(row[col.key], col.type)

/** 导出对比表为 CSV（UTF-8 BOM，Excel 打开不乱码；零新增依赖） */
const exportCompareCsv = () => {
  const rows = compareRows.value
  if (rows.length < 2) {
    ElMessage.warning('请至少保留 2 笔订单再导出')
    return
  }
  const csv = buildCompareCsv(rows, COMPARE_COLUMNS)
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `订单对比_${rows.length}笔_${new Date().toISOString().slice(0, 10)}.csv`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}


// Canvas 地图截图缓存参数（用于导出竞品地图）
const lastMapParams = ref(null)

// 注册图表DOM元素
const registerChartEl = (el, serviceCode) => {
  if (el) {
    chartElMap.value[serviceCode] = el
  }
}

// v1.13.133：密码显隐开关状态（替代 EP 的 show-password，详见 assets/main.scss .pwd-toggle）
const pwdShow = reactive({ newPassword: false, confirmPassword: false })

const form = reactive({
  email: '',
  company: '',
  logo: '',          // 存储 base64 data URL（提交用）
  logoPreview: '',   // 预览用（可能带缩放压缩）
  newPassword: '',
  confirmPassword: ''
})

const validateConfirmPassword = (rule, value, callback) => {
  if (form.newPassword && value !== form.newPassword) {
    callback(new Error('两次输入的密码不一致'))
  } else {
    callback()
  }
}

const rules = {
  email: [
    { required: true, message: '请输入邮箱', trigger: 'blur' },
    { type: 'email', message: '请输入有效的邮箱地址', trigger: 'blur' }
  ],
  newPassword: [
    { min: 6, message: '密码至少6个字符', trigger: 'blur' }
  ],
  confirmPassword: [
    { validator: validateConfirmPassword, trigger: 'blur' }
  ]
}

onMounted(async () => {
  // 填充当前邮箱和公司
  if (userStore.user?.email) {
    form.email = userStore.user.email
  }
  if (userStore.user?.company) {
    form.company = userStore.user.company
  }
  // v1.13.160：`logo` = 本人上传的原值（比对 / 提交用），`logoPreview` = 实际展示值。
  // 子公司无自有 Logo 且所属集团已上传时，logoPreview 取集团品牌 Logo（读时继承），
  // 此时 logo 仍为空 ⇒ 保存其它字段不会被误判为"改了 logo"，集团那张图也就不会被
  // 复制进本账号（否则会冻结成旧图，集团后续换 Logo 本账号再也跟不上）。
  form.logo = userStore.user?.logo || ''
  form.logoPreview = userStore.effectiveLogo || ''
  // 获取配额信息
  if (!userStore.quota) {
    await userStore.fetchQuota()
  }

  // v1.13.205：拉取本人 VIP 试用申请状态（仅普通用户会真正发请求）
  fetchVipApply()

  // v1.13.218：拉取本人配额采购申请状态（决定提醒块里是「申请采购配额」还是「查看申请状态」）
  fetchQuotaApply()

  // 检查 URL 参数：如果有 storeName / openHistory / purchase，自动打开购买履历
  const storeName = route.query.storeName
  const openHistory = route.query.openHistory
  // 🔴 v1.13.400：报告纸面的「查看全部标签」跳过来时带 `purchase=<id>`。
  //   按 id 精确打开 —— 按门店名找会命中同名多条（同一位置可能买过多次），
  //   而报告要看的正是"这一次真正用到的那条"（可能含 1005/1006/1009 等全套服务码）。
  const purchaseParam = route.query.purchase
  if (storeName || openHistory || purchaseParam) {
    // 延迟打开对话框，确保 UI 已渲染
    setTimeout(async () => {
      await showHistoryDialog()
      if (purchaseParam) {
        const idNum = Number(purchaseParam)
        if (Number.isFinite(idNum) && idNum > 0) {
          const hit = historyList.value.find(h => Number(h.id) === idNum)
          // 即使列表里没有（集团可见域/已翻页）也按 id 直接取详情
          await viewPurchaseDetail(hit || { id: idNum })
        }
      } else if (storeName && historyList.value.length > 0) {
        // 如果有该门店的记录，高亮显示
        const targetStore = historyList.value.find(h => h.store_name === storeName)
        if (targetStore) {
          viewPurchaseDetail(targetStore)
        }
      }
      // 如果只是打开购买履历（无特定门店），不自动打开详情
      // 清除 URL 参数（避免刷新后又打开）
      router.replace({ query: {} })
    }, 500)
  }
})

// 组件卸载兜底清理：若弹窗开着时切走路由，el-dialog 的 @closed 不会触发，
// 需在此释放图表实例与 resize 监听，避免累积泄漏
onUnmounted(() => {
  disposeAllCharts()
  disposeCompareCharts()
  if (chartResizeHandler) {
    window.removeEventListener('resize', chartResizeHandler)
    chartResizeHandler = null
  }
})

// 刷新配额
const refreshQuota = async () => {
  quotaLoading.value = true
  try {
    await userStore.fetchQuota()
    ElMessage.success('配额已刷新')
  } catch {
    ElMessage.error('刷新失败')
  } finally {
    quotaLoading.value = false
  }
}

// 显示充值履历对话框（管理员分配配额历史）
const showQuotaHistoryDialog = async () => {
  quotaHistoryDialogVisible.value = true
  quotaHistoryLoading.value = true
  quotaHistoryList.value = []
  try {
    const { data } = await axios.get('/api/purchase/quota-history')
    quotaHistoryList.value = data.history || []
  } catch (e) {
    console.error('加载充值履历失败:', e)
    ElMessage.error('加载充值履历失败')
    quotaHistoryList.value = []
  } finally {
    quotaHistoryLoading.value = false
  }
}

// 显示购买履历对话框
const showHistoryDialog = async () => {
  historyDialogVisible.value = true
  historyLoading.value = true
  historyPage.value = 1
  await loadPurchaseHistory()
}

/**
 * 拉取购买履历。
 * 🔴 v1.13.440：`showFailedHistory` 打开时带 `includeFailed=1` —— 失败/无数据的请求
 *   在 `purchases` 里是 `status='failed'`、`quota_used=0`，默认不显示，
 *   用户会觉得「点了 3 次只有 1 条」而怀疑被扣钱。开关打开后可逐条核对「未扣费」。
 */
const loadPurchaseHistory = async () => {
  historyLoading.value = true
  try {
    const { data } = await axios.get('/api/purchase/history', {
      params: showFailedHistory.value ? { includeFailed: 1 } : {}
    })
    historyList.value = data.purchases || []
    // v1.13.157 集团可见域：来源清单（>1 才显示「来源」筛选与列）+ 已关闭共享的成员提示
    historySourceOptions.value = data.sources || []
    historyAllAccess.value = !!data.allAccess
    historyTotal.value = Number(data.historyTotal) || historyList.value.length
    historyTruncated.value = !!data.historyTruncated
    historyPullOffNames.value = (data.blockedByPullOff || []).map(b => b.name).filter(Boolean)
    // 防御：切账号后旧选中的来源可能已不在可见域内 ⇒ 回落「全部来源」，避免筛出空列表
    if (historySourceOptions.value.length <= 1 ||
        !historySourceOptions.value.some(s => Number(s.userId) === Number(filterSource.value))) {
      filterSource.value = 'all'
    }
  } catch (e) {
    console.error('加载购买履历失败:', e)
    ElMessage.error('加载购买履历失败')
    historyList.value = []
    historySourceOptions.value = []
    historyPullOffNames.value = []
    historyAllAccess.value = false
    historyTotal.value = 0
    historyTruncated.value = false
  } finally {
    historyLoading.value = false
  }
}

// 切换「含失败记录」⇒ 重新拉取（失败行不在默认结果里，不能只靠前端过滤）
const onShowFailedChange = async () => {
  historyPage.value = 1
  await loadPurchaseHistory()
}

// 判断数据年月是否过期（YYYYMM 格式，距今 >12 个月）
const isCityMonthExpired = (cityMonth) => {
  if (!cityMonth) return false
  const m = String(cityMonth)
  if (m.length !== 6 || !/^\d{6}$/.test(m)) return false
  const year = parseInt(m.slice(0, 4), 10)
  const month = parseInt(m.slice(4), 10)
  if (year < 2000 || month < 1 || month > 12) return false
  const now = new Date()
  const monthsDiff = (now.getFullYear() - year) * 12 + (now.getMonth() + 1 - month)
  return monthsDiff > 12
}

// 格式化毫秒时间戳（仅 aiAdviceTs 用；库里 created_at 是 UTC 字符串，一律走 formatUtcDateTime，⛔ 混用）
const formatTimestamp = (ts) => {
  if (!ts) return '-'
  const date = new Date(Number(ts))
  if (isNaN(date.getTime())) return '-'
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

// v1.13.444：购买履历把「城市」「区县」并成了一列，两个字段都可能缺（报告取数/商圈行没有门店坐标）
// 后端对缺失值回的是 '-'，所以这里先归一化再拼，避免出现「- / -」或「上海市 / -」。
const cityDistrictText = (row) => {
  const city = row?.city && row.city !== '-' ? row.city : ''
  const district = row?.district && row.district !== '-' ? row.district : ''
  if (city && district) return `${city} / ${district}`
  return city || district || '-'
}

// 查看购买详情
const viewPurchaseDetail = async (row) => {
  detailDialogVisible.value = true
  detailLoading.value = true
  currentDetail.value = null
  resultData.value = null
  chartList.value = []
  disposeAllCharts()
  // v1.13.451：换订单必须先清掉上一单的 AI 建议 —— 否则 A 单的结论会挂在 B 单头上
  aiAdvice.value = ''
  aiAdviceBrand.value = ''
  aiAdviceCategory.value = ''
  aiAdviceFromCache.value = false
  aiAdviceTs.value = 0
  
  try {
    const { data } = await axios.get(`/api/purchase/${row.id}`)
    currentDetail.value = data
    resultData.value = data.result_data
    // v1.13.451：同一单此前生成过建议 ⇒ 打开即展示，省掉一次重复计费调用
    const cachedBrand = resolveBrandCategory(data.store_name || '', data.city || '').brand
    const cached = readCachedAdvice(data.id, cachedBrand)
    if (cached) {
      aiAdvice.value = cached.text
      aiAdviceBrand.value = cached.brand || cachedBrand
      aiAdviceCategory.value = cached.category || ''
      aiAdviceFromCache.value = true
      aiAdviceTs.value = cached.ts || 0
    }
    // 填充图表列表
    buildChartList(data.result_data)
    // 调试：输出 monthly_reach_count 的结构
    console.log('result_data keys:', data.result_data ? Object.keys(data.result_data) : 'null')
    if (data.result_data?.apiResult) {
      const apiResult = data.result_data.apiResult
      for (const key of Object.keys(apiResult)) {
        const val = apiResult[key]
        if (Array.isArray(val) && val.length > 0) {
          console.log(`apiResult.${key} 第一条数据 keys:`, Object.keys(val[0]))
        }
      }
    }
  } catch (e) {
    console.error('加载详情失败:', e)
    ElMessage.error('加载详情失败: ' + (e.response?.data?.message || e.message))
    // 关闭对话框而不是让它显示空白内容
    detailDialogVisible.value = false
    return
  } finally {
    detailLoading.value = false
  }
}

// 格式化单个字段值
const formatDetailValue = (value) => {
  if (value === null || value === undefined) return '-'
  if (typeof value === 'number') return value.toLocaleString()
  if (typeof value === 'string') return value
  if (typeof value === 'object') {
    if (Array.isArray(value) && value.length > 0) {
      const first = value[0]
      if (Array.isArray(first) && first.length >= 3) {
        return `[网格数据: ${value.length}个点]`
      }
    }
    return '<详情>'
  }
  return String(value)
}


/** 转义：label/分类来自用户 Excel，进 v-html 前一律转义（sanitizeHtml 之外再兜一道） */
/**
 * 导入记录左栏
 *  - 键名能还原成系统标准结构的码（1002/1005~1007/1009~1015，见 utils/reportRows.js）
 *    ⇒ 直接调用 formatArrayData，版式与「报告取数」记录完全一致
 *  - 认不出的码 ⇒ 退回「分类 + 中文含义」两列表（v1.13.427 的行为）
 */
/**
 * 导入记录右栏
 *  - 标准结构：逐条照抄系统 buildChartList 的标题与 chartKey，数据走 compatData
 *  - 认不出的码：仍用「分类(+人群)」横条图兜底
 */
/** 导入记录的条形图配置（数字统一「万」口径，与其它图一致） */
// Logo 上传处理：读取文件 → 压缩到 ≤400px → base64 data URL
const handleLogoUpload = (file) => {
  if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(file.type)) {
    ElMessage.warning('仅支持 PNG/JPG/WEBP/SVG 图片')
    return false
  }
  if (file.size > 2 * 1024 * 1024) {
    ElMessage.warning('图片不能超过 2MB')
    return false
  }

  const reader = new FileReader()
  reader.onload = (e) => {
    const img = new Image()
    img.onload = () => {
      // 压缩：最长边 ≤ 400px，保持比例
      const MAX = 400
      let { width, height } = img
      if (width > MAX || height > MAX) {
        const ratio = Math.min(MAX / width, MAX / height)
        width = Math.round(width * ratio)
        height = Math.round(height * ratio)
      }
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0, width, height)
      const dataUrl = canvas.toDataURL('image/png')
      form.logo = dataUrl
      form.logoPreview = dataUrl
    }
    img.onerror = () => ElMessage.error('图片读取失败')
    img.src = e.target.result
  }
  reader.onerror = () => ElMessage.error('文件读取失败')
  reader.readAsDataURL(file)
  return false
}

const handleSubmit = async () => {
  try {
    await formRef.value.validate()
  } catch {
    return
  }

  if (!form.email && !form.newPassword && form.company === userStore.user?.company && form.logo === (userStore.user?.logo || '')) {
    ElMessage.warning('请至少修改一项信息')
    return
  }

  loading.value = true

  try {
    const updateData = {}
    if (form.email) {
      updateData.email = form.email
    }
    if (form.newPassword) {
      updateData.password = form.newPassword
    }
    if (form.company !== undefined) {
      updateData.company = form.company
    }
    if (form.logo !== (userStore.user?.logo || '')) {
      updateData.logo = form.logo
    }

    const { data } = await axios.put('/api/users/me', updateData)

    // v1.13.150：改密码会让服务端作废该账号**全部**旧 token（含本机这枚）。
    // 后端在回执里补发一枚按新版本号重签的 token —— 必须先落地再 fetchUser，
    // 否则下面这步会拿旧 token 去打 /me 而 401，把刚改完密码的用户弹出登录页。
    if (data.token) userStore.applyToken(data.token)

    // 更新本地用户信息
    await userStore.fetchUser()

    ElMessage.success(data.message || '修改成功')

    // 清空密码字段
    form.newPassword = ''
    form.confirmPassword = ''
  } catch (error) {
    ElMessage.error(error.response?.data?.message || '修改失败')
  } finally {
    loading.value = false
  }
}

// ====== 图表相关函数 ======

// 监听图表列表变化，初始化图表
watch(chartList, (newList) => {
  if (newList.length > 0) {
    nextTick(() => initAllCharts())
  }
})

// 弹窗关闭时销毁图表
watch(detailDialogVisible, (visible) => {
  if (!visible) {
    disposeAllCharts()
    if (chartResizeHandler) {
      window.removeEventListener('resize', chartResizeHandler)
      chartResizeHandler = null
    }
  } else {
    // 弹窗打开时注册 resize 监听
    chartResizeHandler = () => {
      Object.values(chartInst.value).forEach(c => c?.resize())
    }
    window.addEventListener('resize', chartResizeHandler)
  }
})

// 销毁所有图表实例
const disposeAllCharts = () => {
  Object.values(chartInst.value).forEach(c => c?.dispose())
  chartInst.value = {}
  chartElMap.value = {}
}

// 初始化所有图表
const initAllCharts = () => {
  if (!resultData.value) return
  
  let apiResult = resultData.value
  if (typeof apiResult === 'string') {
    try { apiResult = JSON.parse(apiResult) } catch (e) { return }
  }
  if (apiResult && apiResult.apiResult) {
    apiResult = apiResult.apiResult
  }
  if (!apiResult || typeof apiResult !== 'object') return

  for (const item of chartList.value) {
    const dom = chartElMap.value[item.chartKey]
    if (!dom) continue
    const rawData = apiResult[item.serviceCode]
    // 导入记录两种图数据来源：
    //   compatData = 按报表键名还原的标准结构（走系统原 buildChartOption）
    //   importBars = 认不出的码，用横条图兜底
    if (!item.compatData && !item.importBars && !rawData) continue

    // 单个图表渲染失败不影响其他图表（防止未注册类型等异常中断循环）
    try {
      const option = item.compatData
        ? buildChartOption(item.serviceCode, item.compatData, item.chartKey)
        : item.importBars
          ? buildImportBarOption(item)
          : buildChartOption(item.serviceCode, rawData, item.chartKey)
      if (!option) continue
      // A 档（v1.13.356）：这里是「数据洞察」卡片列表里所有图表的统一出口，
      // 在这注入 aria 一处覆盖全部；ECharts 会把 role="img" + 描述写到容器上。
      option.aria = { enabled: true, label: { description: `数据图表：${item.title}` } }
      
      const chart = echarts.init(dom, null, { renderer: 'canvas', preserveDrawingBuffer: true })
      chart.setOption(option)
      chartInst.value[item.chartKey] = chart
    } catch (e) {
      console.warn(`[图表渲染失败] ${item.title}:`, e)
    }
  }
}

// 通用: 人群画像分组柱状图 (popu_type = 1/2 到访/居住，多个数值字段)
const buildPopBarOption = (data, fieldLabels, fieldKeys, title) => {
  if (!Array.isArray(data) || data.length === 0) return null
  const popTypes = ['1', '2']
  const popLabels = ['到访', '居住']
  
  const series = popTypes.map((pt, idx) => ({
    name: popLabels[idx],
    type: 'bar',
    data: fieldKeys.map(k => {
      const found = data.find(d => String(d.popu_type) === pt)
      return found ? (found[k] || 0) : 0
    })
  }))
  
  return {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { data: popLabels, bottom: 0 },
    grid: { left: '3%', right: '4%', bottom: '18%', top: '3%', containLabel: true },
    xAxis: { type: 'category', data: fieldLabels, axisLabel: { rotate: 20, fontSize: 10 } },
    yAxis: { type: 'value' },
    series
  }
}

// 1009-a 消费水平 - 居住+工作（垂直分组柱状图）
// 1009-b 消费水平 - 到访（水平柱状图，单色浅橙黄）
// 1010-a 教育水平 - 居住+工作（垂直分组柱状图）
// 1010-b 教育水平 - 到访（水平柱状图，珊瑚粉单色）
// 1011-a 行业分布 - 居住+工作（垂直分组柱状图）
// 1011-b 行业分布 - 到访（水平柱状图，珊瑚橙单色）
// 1012 人生阶段分布 - 三饼并排（到访/居住/工作）
// 1013 综合消费能力预测 - 三饼并排（到访/居住/工作）
// 1014 网购能力预测 - 已隐藏

// 1015 资产预测 - 按人群类型生成3张图表
// AI 选址建议（品牌 → 业态映射 + 调用豆包）
const aiAdvice = ref('')
const aiAdviceLoading = ref(false)
const aiAdviceBrand = ref('')
const aiAdviceCategory = ref('')
// v1.13.451：本次展示的建议是否来自本地缓存（true ⇒ 未产生任何 AI 调用费用）
const aiAdviceFromCache = ref(false)
const aiAdviceTs = ref(0)
/** 是否已有「可用」建议（排除「思考中 / 失败」占位）——决定按钮文案 */
const aiAdviceHasText = computed(() => {
  const t = String(aiAdvice.value || '')
  return !!t && !t.startsWith('🧠') && !t.startsWith('⚠️')
})
// v1.13.452：数据外发开关（与门店弹窗共用 localStorage 键，「关了就是关了」）
const { aiEgressAllowed } = useAiEgressAllowed()
// 品牌 → 业态 的映射表与提取函数已抽到 utils/storeBrand.js（v1.13.329）
// 🔴 原先这里与 StoreSmartstepsDialog.vue 各有一份、内容重复 ⇒ 改一处会漂移。
//    业务口径：按**门店品牌**识别业态，⛔ 不读账户公司名（同公司可有不同业态的品牌）。

// 提炼联通数据摘要（供 AI 分析，避免传原始 JSON 浪费 token）
function buildDataSummary(data) {
  const lines = []
  try {
    // 1001 人口结构
    if (data['1001'] && typeof data['1001'] === 'object') {
      const p0 = findFieldValue(data['1001'], /^P0_SUM\d*$/i)
      const p1 = findFieldValue(data['1001'], /^P1_SUM\d*$/i)
      const p2 = findFieldValue(data['1001'], /^P2_SUM\d*$/i)
      const p3 = findFieldValue(data['1001'], /^P3_SUM\d*$/i)
      const total = p0 + p1 + p2 + p3
      if (total > 0) {
        lines.push(`人口总数 ${total}，居住占比 ${Math.round(p1 / total * 100)}%，工作占比 ${Math.round(p2 / total * 100)}%，到访占比 ${Math.round(p3 / total * 100)}%`)
        const male0 = findFieldValue(data['1001'], /^MALE0_SUM\d*$/i)
        const female0 = findFieldValue(data['1001'], /^FEMALE0_SUM\d*$/i)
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
// 处理 AI 选址建议
const handleAiAdvice = async () => {
  // VIP 门禁：AI 选址建议仅 VIP 用户可用（管理员视为 VIP）
  // v1.13.214：拦截后的引导收敛到 utils/vipGate.js（已在个人中心时只做就地指路，不再跳转）
  if (!(await requireVip('aiAdvice'))) return
  if (!resultData.value) {
    ElMessage.info('暂无数据可供分析')
    return
  }
  if (aiAdviceLoading.value) return

  // ① 品牌与业态（v1.13.329）—— **按门店品牌识别，⛔ 不用账户公司名**
  //    同一家公司可能经营业态完全不同的品牌（食其家＝日式牛肉饭 vs 滨寿司＝回转寿司），
  //    用公司名会把它们混成一类。解析逻辑统一在 utils/storeBrand.js（⛔ 不要在这里内联）。
  //    白名单命中直接用；未命中先让用户补一句业态，取消就中止、不扣 AI 额度。
  //    ⚠️ 必须放在 `aiAdviceLoading = true` **之前**：确认弹框会阻塞，
  //       先置 loading 会让按钮一直转圈、用户以为已经在分析。
  const storeName = currentDetail.value?.store_name || ''
  const city = currentDetail.value?.city || ''
  const { brand, category, mapped } = resolveBrandCategory(storeName, city)

  // ② v1.13.451 缓存复用（与 StoreSmartstepsDialog 同一口径）：
  //    打开订单时已把缓存填进 aiAdvice ⇒ 此时点按钮＝「重新生成」，必须真调一次；
  //    没有内容时先查缓存，命中即展示 —— 0 次模型调用、0 元。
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

  // ③ v1.13.452：到这里才确定要真调模型 ⇒ 校验外发开关与知情确认。
  //    🔴 这一段原先在本入口**完全缺失**：用户在门店弹窗关掉开关后，从购买履历照样能发。
  //    放在缓存判定之后 —— 命中缓存没有任何外发，不该被开关拦下、更不该弹知情框。
  if (!aiEgressAllowed.value) {
    ElMessage.warning('已关闭「允许发送数据至第三方 AI」，可在详情页重新开启后再试')
    return
  }
  if (!(await ensureAiEgressConsent())) return

  let finalCategory = category
  if (!mapped) {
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
    const radiusText = currentDetail.value?.radii?.length ? currentDetail.value.radii.join('米, ') + '米' : ''
    // 周边环境要素：查询中心坐标 + 半径（供后端统计竞品/购物中心/我的门店/地铁站）
    const centerLat = currentDetail.value?.center_lat
    const centerLng = currentDetail.value?.center_lng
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
    // v1.13.451：真拿到内容才记本地（占位/失败文案绝不入缓存，否则下次打开等于把失败固化成结论）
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

// ====== 数据洞察 ======

const handleDataInsight = async () => {
  if (!resultData.value) return
  insightLoading.value = true
  insights.value = []
  await nextTick()
  
  try {
    let apiResult = resultData.value
    if (typeof apiResult === 'string') apiResult = JSON.parse(apiResult)
    if (apiResult?.apiResult) apiResult = apiResult.apiResult
    if (!apiResult || typeof apiResult !== 'object') {
      insights.value = [{ type: 'info', text: '暂无足够数据进行分析' }]
      return
    }
    
    const result = []
    
    // 1001 全量人口分析
    if (apiResult['1001'] && typeof apiResult['1001'] === 'object') {
      const d = apiResult['1001']
      const v = (k) => findFieldValue(d, new RegExp('^' + k + '\\d*$', 'i'))
      const visitPop = v('P0_SUM')
      const livePop = v('P1_SUM')
      const workPop = v('P2_SUM')
      const outPop = v('P3_SUM')
      
      if (livePop > 0 || workPop > 0) {
        const ratio = livePop / (workPop || 1)
        if (ratio > 3) result.push({ type: 'positive', text: `🏠 商圈类型识别：居住人口是工作人口的${ratio.toFixed(1)}倍，属于居住型商圈，适合社区服务、生活配套类业态` })
        else if (ratio < 0.5) result.push({ type: 'warning', text: `💼 商圈类型识别：工作人口是居住人口的${(1/ratio).toFixed(1)}倍，属于商务型商圈，适合快餐、便利类业态` })
        else result.push({ type: 'info', text: `⚖️ 商圈类型识别：居住与工作人口相对均衡（${livePop.toLocaleString()} : ${workPop.toLocaleString()}），属于混合型商圈` })
      }
      if (outPop > livePop * 0.3) {
        result.push({ type: 'info', text: `🚶 外部吸引力：外省到访人口占居住人口${(outPop/livePop*100).toFixed(0)}%，该区域有较强的跨区域吸引力` })
      }
      // 性别分析
      const maleV = v('MALE0_SUM') + v('MALE1_SUM')
      const femV = v('FEMALE0_SUM') + v('FEMALE1_SUM')
      if (maleV + femV > 0) {
        const mp = (maleV / (maleV + femV) * 100).toFixed(0)
        result.push({ type: 'info', text: `👫 性别比例：男性 ${mp}% / 女性 ${(100-parseInt(mp))}%` })
      }
    }
    
    // 1005 小时段分析
    if (Array.isArray(apiResult['1005']) && apiResult['1005'].length > 0) {
      const data = apiResult['1005']
      const weekdays = data.filter(d => d.day_type === 0)
      if (weekdays.length > 0) {
        const peak = [...weekdays].sort((a, b) => (b.hour_visit || 0) - (a.hour_visit || 0))[0]
        if (peak) result.push({ type: 'positive', text: `⏰ 客流高峰：工作日的 ${peak.hour_period}点 到访人次最高（${peak.hour_visit?.toLocaleString() || 0}人），适合在此时段重点运营` })
      }
    }
    
    // 1010 教育水平
    if (Array.isArray(apiResult['1010']) && apiResult['1010'].length > 0) {
      const visit = apiResult['1010'].find(d => d.popu_type === 0)
      if (visit) {
        const total = (visit.p0||0)+(visit.p1||0)+(visit.p2||0)+(visit.p3||0)+(visit.p4||0)
        if (total > 0) {
          const college = ((visit.p2||0)+(visit.p3||0)+(visit.p4||0))/total*100
          result.push({ type: college > 50 ? 'positive' : 'info',
            text: `🎓 学历分析：本科及以上占比 ${college.toFixed(0)}%，客群${college > 50 ? '素质较高，适合中高端定位' : '以基础学历为主'}` })
        }
      }
    }
    
    // 1009 消费水平
    if (Array.isArray(apiResult['1009']) && apiResult['1009'].length > 0) {
      const visit = apiResult['1009'].filter(d => d.popu_type === 0)
      if (visit.length > 0) {
        const total = visit.reduce((s, d) => s + (d.spendpower_value || 0), 0)
        const high = visit.filter(d => d.spendpower >= 5).reduce((s, d) => s + (d.spendpower_value || 0), 0)
        if (total > 0) {
          const hp = high/total*100
          result.push({ type: hp > 40 ? 'positive' : 'info',
            text: `💰 消费力分析：中高消费人群占比 ${hp.toFixed(0)}%${hp > 40 ? '，消费潜力充足' : '，消费力偏保守'}` })
        }
      }
    }
    
    // 1006 停留时长
    if (Array.isArray(apiResult['1006']) && apiResult['1006'].length > 0) {
      const data = apiResult['1006']
      const totalStay = data.reduce((s, d) => s + (d.stay1||0)+(d.stay2||0)+(d.stay3||0)+(d.stay4||0)+(d.stay5||0), 0)
      const longStay = data.reduce((s, d) => s + (d.stay4||0)+(d.stay5||0), 0)
      if (totalStay > 0) {
        const lp = longStay/totalStay*100
        result.push({ type: lp > 30 ? 'positive' : 'info',
          text: `⏳ 停留时长：${lp > 30 ? `${lp.toFixed(0)}%的顾客停留超过2小时，适合体验式消费业态` : '顾客以短时停留为主，适合快节奏消费业态'}` })
      }
    }
    
    // 1011 行业分布
    if (Array.isArray(apiResult['1011']) && apiResult['1011'].length > 0) {
      const visit = apiResult['1011'].filter(d => d.popu_type === 0)
      if (visit.length > 0) {
        const sectors = ['p1','p2','p3','p4','p5','p6','p7','p8','p9','p10']
        const maxS = sectors.map(k => ({ key: k, val: visit.reduce((s,d) => s+(d[k]||0), 0) }))
          .sort((a,b) => b.val - a.val)[0]
        if (maxS && maxS.val > 0) {
          const pLabels = {p1:'金融',p2:'医疗',p3:'公务员',p4:'白领',p5:'工人',p6:'教师',p7:'农民',p8:'网约车',p9:'外卖',p10:'快递'}
          result.push({ type: 'info', text: `🧑‍💼 从业分析：到访人群中占比最高的行业是「${pLabels[maxS.key] || maxS.key}」` })
        }
      }
    }
    
    if (result.length === 0) {
      result.push({ type: 'info', text: '当前数据维度有限，无法生成有意义的分析建议' })
    }
    insights.value = result
  } catch (e) {
    console.error('数据分析失败:', e)
    insights.value = [{ type: 'warning', text: '数据分析失败: ' + e.message }]
  } finally {
    insightLoading.value = false
  }
}

// 导出报表下拉菜单处理
const handleExportDropdown = (command) => {
  if (command === 'excel') {
    handleExportExcel()
  } else if (command === 'pdf') {
    handleExportPDFAsReport()
  }
}

// 导出报表PDF：后端生成Excel后再用LibreOffice转为PDF
const handleExportPDFAsReport = async () => {
  if (!currentDetail.value) {
    ElMessage.info('暂无数据可导出')
    return
  }
  try {
    ElMessage.info('正在生成报表PDF，请稍候...')
    const id = currentDetail.value.id

    // 1. 获取地图数据和截图（同导出Excel）
    let competitorScreenshot = null
    let shoppingCenterScreenshot = null
    let mapScreenshot = null
    let centerLat = null
    let centerLng = null
    let actualRadius = 3000

    try {
      const [compResp, shopResp] = await Promise.all([
        axios.get(`/api/purchase/${id}/competitors-for-map`),
        axios.get(`/api/purchase/${id}/shopping-centers-for-map`)
      ])
      const mapData = compResp.data
      const shopData = shopResp.data
      centerLat = mapData.center.lat
      centerLng = mapData.center.lng
      actualRadius = Array.isArray(currentDetail.value.radii) ? currentDetail.value.radii[0] : 3000

      if (mapData.competitors && mapData.competitors.length > 0) {
        competitorScreenshot = await captureMapToCanvas(centerLat, centerLng, 3000, mapData.competitors, 14)
      } else {
        competitorScreenshot = await captureMapToCanvas(centerLat, centerLng, 3000, [], 14)
      }

      try {
        const centerList = (shopData.centers && Array.isArray(shopData.centers)) ? shopData.centers : []
        shoppingCenterScreenshot = await captureShoppingCenterMap(centerLat, centerLng, centerList, 14)
      } catch (scErr) { console.warn('购物中心截图失败:', scErr) }

      try {
        mapScreenshot = await captureMapOnlyCanvas(centerLat, centerLng, actualRadius)
      } catch (mErr) { console.warn('地图截图失败:', mErr) }
    } catch (mapErr) {
      console.warn('地图数据获取失败:', mapErr)
    }

    // 生成文件名用半径字符串
    const radiiStr = Array.isArray(currentDetail.value?.radii) 
      ? currentDetail.value.radii.join('_') + '米' 
      : (currentDetail.value?.radii || '未知') + '米'

    // 2. 调用PDF导出API（后端生成Excel后转为PDF）
    const response = await axios.post(`/api/purchase/${id}/export-pdf-report`, {
      competitorScreenshot,
      shoppingCenterScreenshot,
      mapScreenshot,
      filename: `${currentDetail.value.store_name || '门店'}_${radiiStr}_${currentDetail.value.city_month || ''}_报表`
    }, { responseType: 'blob' })

    // 3. 下载PDF
    const disposition = response.headers['content-disposition']
    let pdfName = `${currentDetail.value.store_name || '门店'}_${radiiStr}_${currentDetail.value.city_month || ''}_报表.pdf`
    if (disposition) {
      const match = disposition.match(/filename\*=UTF-8''([^;]+)/)
      if (match) pdfName = decodeURIComponent(match[1])
    }
    const url = window.URL.createObjectURL(new Blob([response.data]))
    const link = document.createElement('a')
    link.href = url
    link.download = pdfName
    link.click()
    window.URL.revokeObjectURL(url)

    ElMessage.success('报表PDF导出成功')
  } catch (e) {
    console.error('报表PDF导出失败:', e)
    ElMessage.error('报表PDF导出失败: ' + (e.response?.data?.message || e.message))
  }
}

// ====== PDF 导出 ======
// 生成 PDF 报告 Logo 区：插入到「订单信息」右侧，与订单信息并排显示
// 返回 { host, infoEl, hostOriginalDisplay, infoElOriginalFlex } 用于 finally 还原
const buildPdfReportHeader = () => {
  const container = pdfContentRef.value
  if (!container) return null
  const infoEl = container.querySelector('.detail-info')
  if (!infoEl) return null
  // v1.13.160：优先用预览值（含集团继承 / 本次新上传但尚未保存的图），
  // 再退到本人自有值，最后退到 store 的 effectiveLogo —— 保证子公司导出的
  // 报表头部也能带上集团品牌 Logo。
  const logo = form.logoPreview || form.logo || userStore.effectiveLogo
  const company = form.company || userStore.user?.company || ''
  // 既无 Logo 也无公司名，则不插入
  if (!logo && !company) return null

  // 给 .detail-info 临时加 position:relative，让 logoWrap 绝对定位锚定其右上角
  const infoElOriginalPosition = infoEl.style.position
  infoEl.style.position = 'relative'

  // logoWrap 用绝对定位：top:12px right:12px 与 .detail-info 内边距对齐，垂直居中于 infoEl 上半区
  const logoWrap = document.createElement('div')
  logoWrap.id = 'pdf-report-logo-wrap'
  logoWrap.style.cssText = 'position:absolute;top:12px;right:12px;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;padding:0;min-width:120px;max-width:160px;'
  if (logo) {
    const img = document.createElement('img')
    img.src = logo
    img.alt = 'Logo'
    img.style.cssText = 'max-height:60px;max-width:140px;object-fit:contain;'
    logoWrap.appendChild(img)
  }
  if (company) {
    const name = document.createElement('span')
    name.style.cssText = 'font-size:13px;font-weight:bold;color:#333;margin-top:6px;text-align:center;'
    name.textContent = company
    logoWrap.appendChild(name)
  }
  infoEl.appendChild(logoWrap)

  // 返回还原所需句柄
  return { infoEl, infoElOriginalPosition }
}

const handleExportPDF = async () => {
  if (!pdfContentRef.value) return
  const reportHeader = buildPdfReportHeader()
  try {
    ElMessage.info('正在生成PDF，请稍候...')
    // 确保所有图表已渲染
    Object.values(chartInst.value).forEach(c => c?.resize())
    await nextTick()
    
    const { default: html2canvas } = await import('html2canvas')
    const { jsPDF } = await import('jspdf')
    
    const canvas = await html2canvas(pdfContentRef.value, {
      useCORS: true,
      scale: 2,       // 2倍清晰度，配合JPEG压缩控制文件大小
      backgroundColor: '#ffffff',
      logging: false
    })
    
    // JPEG 6成质量 —— 图表/表格以纯色为主，压缩效率高
    const imgData = canvas.toDataURL('image/jpeg', 0.6)
    const imgWidth = 210 // A4 纵向宽度 210mm
    const imgHeight = (canvas.height * imgWidth) / canvas.width
    
    // 纵向单页，按内容高度自定义页面尺寸
    const pdf = new jsPDF({
      orientation: 'p',
      unit: 'mm',
      format: [imgWidth, imgHeight + 10] // +10mm 留白边
    })
    
    pdf.addImage(imgData, 'JPEG', 0, 5, imgWidth, imgHeight)
    
    // 文件名：门店名称_半径_数据年月
    const storeName = currentDetail.value?.store_name?.replace(/[/\\:]/g, '_') || '未知门店'
    const radii = Array.isArray(currentDetail.value?.radii) 
      ? currentDetail.value.radii.join('_') + '米' 
      : (currentDetail.value?.radii || '未知') + '米'
    const cityMonth = currentDetail.value?.city_month || '未知年月'
    pdf.save(`${storeName}_${radii}_${cityMonth}.pdf`)
    ElMessage.success('PDF 导出成功')
  } catch (e) {
    console.error('PDF导出失败:', e)
    ElMessage.error('PDF导出失败: ' + e.message)
  } finally {
    // 移除临时 Logo 区，还原 .detail-info 原 position
    const wrap = document.getElementById('pdf-report-logo-wrap')
    if (wrap && wrap.parentNode) {
      wrap.parentNode.removeChild(wrap)
    }
    if (reportHeader) {
      reportHeader.infoEl.style.position = reportHeader.infoElOriginalPosition
    }
  }
}

// ====== 微信分享 ======
const shareDialogVisible = ref(false)
const shareImageData = ref(null)

const handleShareToWeChat = async () => {
  if (!pdfContentRef.value) return
  ElMessage.info('正在生成分享图片...')
  try {
    const { default: html2canvas } = await import('html2canvas')
    const canvas = await html2canvas(pdfContentRef.value, {
      useCORS: true,
      scale: 2,
      backgroundColor: '#ffffff',
      logging: false
    })
    shareImageData.value = canvas.toDataURL('image/png')
    shareDialogVisible.value = true
  } catch (e) {
    console.error('生成分享图片失败:', e)
    ElMessage.error('生成分享图片失败: ' + e.message)
  }
}

const copyImageToClipboard = async () => {
  if (!shareImageData.value) return
  try {
    // Base64 → Blob
    const res = await fetch(shareImageData.value)
    const blob = await res.blob()
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': blob })
    ])
    ElMessage.success({
      message: '图片已复制，请到微信电脑版按 Ctrl+V 粘贴发送',
      duration: 5000
    })
  } catch (e) {
    console.error('复制图片失败:', e)
    ElMessage.error('复制图片失败，请尝试保存后再分享')
  }
}

const downloadShareImage = () => {
  if (!shareImageData.value) return
  const link = document.createElement('a')
  const storeName = (currentDetail.value?.store_name || '数据').replace(/[/\\:]/g, '_')
  link.download = storeName + '_联通人口数据.png'
  link.href = shareImageData.value
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

// ====== 纯 Canvas 绘制地图截图（替代 Leaflet + html2canvas） ======

// 经纬度 → 瓦片坐标（与 Leaflet/OSM 一致）
// 包装函数（兼容旧调用方式）
const captureHiddenMap = async () => {
  if (!lastMapParams.value) {
    console.warn('[导出截图] 无渲染参数')
    return null
  }
  const { centerLat, centerLng, radius, competitors } = lastMapParams.value
  return captureMapToCanvas(centerLat, centerLng, radius, competitors, 14)
}

// 挂载到全局，供其他组件（如门店联通人口结果框导出）复用截图能力
window.__captureMapToCanvas = captureMapToCanvas
window.__captureMapOnlyCanvas = captureMapOnlyCanvas
window.__captureShoppingCenterMap = captureShoppingCenterMap

// 导出Excel（含竞品地图截图）
const handleExportExcel = async () => {
  if (!currentDetail.value) {
    ElMessage.info('暂无数据可导出')
    return
  }
  try {
    ElMessage.info('正在生成Excel报表，请稍候...')
    const id = currentDetail.value.id

    // 1. 获取竞品和购物中心数据
    let competitorScreenshot = null
    let shoppingCenterScreenshot = null
    let mapScreenshot = null
    let centerLat = null
    let centerLng = null

    try {
      // 并发请求两个API
      const [compResp, shopResp] = await Promise.all([
        axios.get(`/api/purchase/${id}/competitors-for-map`),
        axios.get(`/api/purchase/${id}/shopping-centers-for-map`)
      ])
      const mapData = compResp.data
      const shopData = shopResp.data
      centerLat = mapData.center.lat
      centerLng = mapData.center.lng

      // 缓存竞品渲染参数
      lastMapParams.value = {
        centerLat, centerLng,
        radius: mapData.radius,
        competitors: mapData.competitors
      }

      // 渲染竞品地图截图
      if (mapData.competitors && mapData.competitors.length > 0) {
        competitorScreenshot = await captureMapToCanvas(centerLat, centerLng, 3000, mapData.competitors, 14)
      } else {
        competitorScreenshot = await captureMapToCanvas(centerLat, centerLng, 3000, [], 14)
      }
      console.log('✅ 竞品地图截图:', competitorScreenshot ? competitorScreenshot.length + '字节' : '失败')

      // 渲染购物中心地图截图（独立try-catch，不影响竞品）
      try {
        const centerList = (shopData.centers && Array.isArray(shopData.centers)) ? shopData.centers : []
        shoppingCenterScreenshot = await captureShoppingCenterMap(centerLat, centerLng, centerList, 14)
      } catch (scErr) {
        console.warn('购物中心截图失败:', scErr)
      }
      console.log('✅ 购物中心地图截图:', shoppingCenterScreenshot ? shoppingCenterScreenshot.length + '字节' : '无数据')

      // 渲染地图截图（仅门店位置+半径，使用购买履历的实际半径）
      try {
        const actualRadius = Array.isArray(currentDetail.value.radii) ? currentDetail.value.radii[0] : 3000
        mapScreenshot = await captureMapOnlyCanvas(centerLat, centerLng, actualRadius)
      } catch (mapErr) {
        console.warn('地图截图失败:', mapErr)
      }
      console.log('✅ 地图截图:', mapScreenshot ? mapScreenshot.length + '字节' : '无数据')
    } catch (mapErr) {
      console.warn('地图数据获取失败:', mapErr)
    }

    // 4. 调用导出API（带截图→新POST接口；回退→原GET接口）
    let response
    if (competitorScreenshot || shoppingCenterScreenshot) {
      console.log('[导出] 发送带截图的POST请求...')
      response = await axios.post(`/api/purchase/${id}/export-map-excel`, {
        competitorScreenshot,
        shoppingCenterScreenshot,
        mapScreenshot
      }, {
        responseType: 'blob'
      })
      console.log('[导出] POST请求成功')
    } else {
      console.log('[导出] 回退到普通GET导出')
      ElMessage.info('地图截图生成失败，将使用普通报表导出')
      response = await axios.get(`/api/purchase/${id}/export-excel`, {
        responseType: 'blob'
      })
    }

    // 5. 下载文件
    const disposition = response.headers['content-disposition']
    let fileName = `${currentDetail.value.store_name || '门店'}_${currentDetail.value.city_month || ''}_商圈数据.xlsx`
    if (disposition) {
      const match = disposition.match(/filename\*=UTF-8''([^;]+)/)
      if (match) {
        fileName = decodeURIComponent(match[1])
      }
    }
    const url = window.URL.createObjectURL(new Blob([response.data]))
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    link.click()
    window.URL.revokeObjectURL(url)
    ElMessage.success('Excel导出成功')
  } catch (e) {
    console.error('导出Excel失败:', e)
    ElMessage.error(e.response?.data?.message || '导出Excel失败')
  }
}
</script>

<style lang="scss" scoped>
.account-container {
  padding: 20px;
  height: 100%;
  overflow-y: auto;
  background: #f5f7fa;
}

.account-card {
  max-width: 600px;
  margin: 0 auto 20px auto;

  /* v1.13.251：VIP 身份皮肤 —— 顶部金条 + 浅金描边 + 暖色阴影，仅 VIP/试用且未过期时生效。
     el-card 自带 overflow:hidden ⇒ 金条在圆角处会被自然裁切，无需额外圆角处理。
     ⚠️ 颜色刻意与 .vip-badge 的金（#8a5e00）分工：此处是「装饰性浅金」，不承载文字，
        故不受 vipColorUnifyGuard 约束（它只断言徽章/角色标签的文字与底色）。 */
  &.card-vip {
    position: relative;
    border-color: #ecd9ae;
    box-shadow: 0 2px 18px rgba(160, 120, 40, 0.10);

    &::before {
      content: '';
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      height: 3px;
      background: linear-gradient(90deg, #d4a349, #f2cc85, #d4a349);
      z-index: 2;
    }
  }

  .card-header {
    font-size: 18px;
    font-weight: 600;
    display: flex;
    align-items: center;
    /* v1.13.205：原为 space-between —— 彼时头部只有身份徽章一个子元素，左对齐与两端对齐视觉等价。
       现旁边要挂「体验 VIP 用户」按钮与申请状态/驳回理由，继续用 space-between 会把按钮推到卡片
       最右侧，与「紧贴普通用户徽章」的需求相反。改为左对齐 + 允许换行，长文案自动折到下一行。 */
    justify-content: flex-start;
    flex-wrap: wrap;
    gap: 10px;
  }
  /* v1.13.212：VIP 金统一到「深金」；v1.13.252 起由「浅金底 + 深金字」改为「实心深金底 + 白字」。
     ⛔ 不要退回 #b8860b（on 浅金底仅 3.05:1，且它本身过亮，在任何浅底都到不了 4.5）。
     ✅ 白字压渐变两端均达标：#ffffff on #8a5e00 = 5.68:1 / on #6f4a00 = 7.30:1。
     ⚠️ vipColorUnifyGuard 会**实算渐变里每一个色标**的对比度 ⇒ 不得为好看加更亮的色标
        （试过 #9a6b00：白字仅 4.46:1，差 0.04 就红）。
     与后台 UsersView 的 `.vip-role-tag` 同色，见 vipColorUnifyGuard.test.js。 */
  .vip-badge {
    font-size: 14px;
    font-weight: 600;
    color: #ffffff;
    background: linear-gradient(135deg, #8a5e00, #6f4a00);
    border: 1px solid #6f4a00;
    border-radius: 20px;
    padding: 3px 12px;
    white-space: nowrap;
    box-shadow: 0 2px 8px rgba(111, 74, 0, 0.22);
  }
  .vip-badge .app-icon {
    color: #ffffff;
    /* 尺寸 token 只有 14/16/20/26 四档，此处需 18px 随徽章文字放大，故直接覆盖 .app-icon--md */
    font-size: 18px;
  }
  /* v1.13.212：两态的**文字色**一并拉到达标 —— 原 #f56c6c(2.61:1) / #e6a23c(2.04:1)
     都不过 WCAG AA。改用 main.scss a11y B 档（v1.13.176）给 el-tag 定下的同款
     达标值（#b91c1c 5.83:1 / #916012 5.04:1）⇒ 全站红/橙告警一个口径。
     浅底（bg）与描边（border-color）一字不动，视觉仍是「轻量状态标记」。 */
  .vip-badge.vip-expired {
    color: #b91c1c;
    background: #fef0f0;
    border-color: #fbc4c4;
  }
  .vip-badge.vip-expiring {
    color: #916012;
    background: #fdf6ec;
    border-color: #f5dab1;
  }
  /* v1.13.212：图标随状态变色。原先 `.vip-badge .app-icon` 是**无条件**深金
     ⇒「已过期」态底色/文字/边框都转红了，图标却还顶着金字。
     权重 (0,4,0) > 上方无条件那条的 (0,3,0)，与书写顺序无关，恒生效。
     颜色取同态文字同一个值（WCAG 1.4.11 非文本对比 ≥3:1）。 */
  .vip-badge.vip-expired .app-icon {
    color: #b91c1c;
  }
  .vip-badge.vip-expiring .app-icon {
    color: #916012;
  }
  /* v1.13.201：非 VIP 身份标识（普通用户 / 管理员）—— 中性灰，不抢 VIP 金色；
     红色语义保留给 .vip-badge.vip-expired 的「已过期」警示，此处刻意不用红。 */
  .role-badge {
    font-size: 14px;
    font-weight: 600;
    color: var(--text-regular);
    background: #f4f4f5;
    border: 1px solid #e9e9eb;
    border-radius: 20px;
    padding: 3px 12px;
    white-space: nowrap;
  }
  .role-badge .app-icon {
    color: var(--text-regular);
    font-size: 18px;
  }
  /* v1.13.205：VIP 试用申请的状态文案与驳回提示 */
  .vip-apply-note {
    font-size: 13px;
    font-weight: 400;
    color: var(--text-secondary);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    line-height: 1.6;
  }
  .vip-apply-note.is-pending { color: #e6a23c; }
  .vip-apply-note.is-ok { color: #67c23a; }
  /* width:100% ⇒ 在 .card-header 的 flex 行里强制独占一行，不被徽章挤在右侧 */
  .vip-apply-reject {
    width: 100%;
    font-size: 12px;
    font-weight: 400;
    color: #f56c6c;
    line-height: 1.6;
    display: flex;
    align-items: flex-start;
    gap: 4px;
  }
}

/* v1.13.207：VIP 申请弹窗 —— intro 提示语与表单之间的行间距。
   基线实测：intro bottom=196 / 首个输入框 top=197 ⇒ 实际间距仅 1px，视觉上完全贴合。
   取 18px 与 el-form-item 之间的默认间距同节奏。
   ⚠️ 本元素由本组件模板直写（el-dialog 内容区）⇒ 自带 data-v-*，单类选择器即可命中；
      与 el-form 相邻时会有 margin 折叠，但 form margin-top=0 ⇒ max(18,0)=18 照常生效。 */
.vip-apply-intro {
  margin-bottom: 18px;
}

/* v1.13.206：VIP 申请弹窗内 —— 电子邮箱「建议公司域名」软提示。
   ⚠️ 必须用单类选择器：el-dialog 的 class 落在 .el-dialog 上、不继承父组件 scopeId，
      若写成 .vip-apply-dialog .vip-email-hint 会因 data-v-* 落不到而**静默失效**（铁律 §6.35）。 */
.vip-email-hint {
  flex: 1 0 100%;
  margin-top: 4px;
  font-size: 12px;
  font-weight: 400;
  line-height: 1.6;
  color: #e6a23c;
  display: flex;
  align-items: flex-start;
  gap: 4px;
}

/* v1.13.218：配额「低额度提醒 ＋ 采购引导」（个人中心配额卡内）。
   ⚠️ 本节元素全部由本组件模板直写（不经 el-dialog）⇒ 自带 data-v-*，单类选择器可命中。
   🔴 210/212 教训：容器一旦带状态修饰类，图标必须**为每个状态各写一条**选择器，
      否则图标只走无条件规则 ⇒ 不跟变、零报错。下面 .is-empty 的图标色就是为此单列。 */
.quota-warn {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  padding: 12px 14px;
  border-radius: 8px;
  background: #fdf6ec;
  border: 1px solid #f5dab1;

  &.is-empty {
    background: #fef0f0;
    border-color: #fbc4c4;
  }
}

.quota-warn-icon {
  font-size: 18px;
  color: #e6a23c;
  flex: 0 0 auto;
}

/* 🔴 状态修饰类：必须显式再写一条，图标才会跟着变色 */
.quota-warn.is-empty .quota-warn-icon {
  color: #f56c6c;
}

.quota-warn-text {
  flex: 1 1 auto;
  min-width: 0;

  .qw-title {
    font-size: 13px;
    font-weight: 600;
    color: #b88230;
    line-height: 1.5;
  }

  .qw-sub {
    font-size: 12px;
    color: var(--text-secondary);
    line-height: 1.5;
  }
}

/* 🔴 同理：标题也要按状态各写一条 */
.quota-warn.is-empty .quota-warn-text .qw-title {
  color: #c45656;
}

.quota-apply-note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-bottom: 12px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-secondary);

  &.is-pending { color: #e6a23c; }
  &.is-accepted { color: #529b2e; }
  &.is-rejected { color: #c45656; }

  b {
    font-weight: 600;
  }
}

.account-form {
  padding: 20px 0;
}

.quota-card {
  max-width: 600px;
  margin: 0 auto;
  
  .card-header {
    font-size: 18px;
    font-weight: 600;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
}

.quota-content {
  padding: 10px 0;
}

.quota-item {
  display: flex;
  align-items: baseline;
  gap: 4px;
  margin-bottom: 16px;
  padding: 16px;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  border-radius: 8px;
  color: white;
}

.quota-label {
  font-size: 14px;
  color: rgba(255, 255, 255, 0.9);
}

.quota-value {
  font-size: 48px;
  font-weight: bold;
  
  &.available {
    color: #fff;
  }
}

.quota-unit {
  font-size: 16px;
  color: rgba(255, 255, 255, 0.9);
}

.quota-info {
  margin-bottom: 16px;

  p {
    margin: 8px 0;
    font-size: 13px;
    color: #666;
  }
}

.quota-actions {
  display: flex;
  gap: 16px;
  align-items: center;
}

.history-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 40px;
  color: #666;
}

.location-cell {
  display: flex;
  align-items: center;
  gap: 6px;
}

.coord-icon {
  cursor: pointer;
  color: var(--text-secondary);
  &:hover {
    color: var(--brand-primary);
  }
}

.quota-used {
  color: #f56c6c;
  font-weight: 600;
}

.quota-remaining {
  color: #67c23a;
  font-weight: 600;
}

.history-dialog {
  .el-dialog__body {
    padding: 16px 20px;
  }
}

.history-filter {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 16px;
  padding: 12px;
  background: #f5f7fa;
  border-radius: 6px;
  align-items: center;

  .filter-count {
    margin-left: auto;
    color: #666;
    font-size: 13px;
  }

  /* v1.13.519：履历超过列表上限时的截断提示 */
  .history-cap-tip {
    margin-left: 8px;
    color: #b88230;
    font-size: 12px;
    white-space: nowrap;
  }
}

.detail-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 40px;
  color: #666;
}

/* v1.13.452：AI 数据外发开关条（在 pdfContentRef 之外，⛔ 不会进导出 PDF） */
.ai-egress-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  padding: 6px 10px;
  background: #f5f7fa;
  border-radius: 6px;
}
.ai-egress-text {
  font-size: 12px;
  color: var(--text-secondary);
}

.detail-content {
  max-height: 60vh;
  overflow-y: auto;
}

.detail-info {
  padding: 12px;
  background: #f5f7fa;
  border-radius: 6px;
  margin-bottom: 16px;
  
  p {
    margin: 8px 0;
    font-size: 14px;
    color: #666;
  }
}

/* 商圈评分（方案A：订单信息下方横向评分卡） */
.score-section {
  margin-bottom: 16px;
  padding: 12px;
  background: #fffdf6;
  border: 1px solid #f0e6c8;
  border-radius: 8px;
}

.score-insufficient {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  margin-bottom: 12px;
  background: #fdf0e3;
  border: 1px solid #f5d6a8;
  border-radius: 6px;
  font-size: 13px;
  color: #b07d2b;
}

/* 订单对比看板（v1.13.166） */
.compare-chart-block {
  margin-bottom: 8px;
}

.compare-chart-box {
  width: 100%;
  height: 360px;
  border: 1px solid #ebeef5;
  border-radius: 8px;
  background: #fff;
}

/* 半径口径不一致的警示条 */
.compare-warn {
  margin-bottom: 12px;
}

/* 订单标签行 + 导出按钮 */
.compare-orders-bar {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  margin-bottom: 14px;
}

/* 指标对比表 */
.compare-table-block {
  margin-bottom: 6px;
}

.compare-block-title {
  margin: 0 0 8px;
  font-size: 14px;
  color: #333;
}

/* 门店单元格：名称 + 城市/区县 两行 */
.cmp-store {
  display: flex;
  flex-direction: column;
  line-height: 1.35;
}

.cmp-store-name {
  font-weight: 600;
  color: #303133;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cmp-store-sub {
  font-size: 11px;
  color: var(--text-secondary);
}

/* 该列最优（并列都高亮）—— 与商圈对比弹窗的 .dv-best 同一视觉语言 */
.cmp-best {
  background: #e1f5ee;
  color: #0f6e56 !important;
  font-weight: 600;
  border-radius: 4px;
  padding: 1px 5px;
  display: inline-block;
}

/* 半径列：口径不一致时标黄，提示「这一列不是同一把尺子」 */
.cmp-radius-warn {
  background: #fdf0e3;
  color: #b07d2b !important;
  border-radius: 4px;
  padding: 1px 5px;
  display: inline-block;
}

.compare-note {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.7;
}

.score-grid {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.score-card {
  flex: 1;
  min-width: 100px;
  max-width: 180px;
  padding: 10px;
  background: #fff;
  border: 1px solid #f0f0f0;
  border-radius: 8px;
  text-align: center;
}

.score-label {
  font-size: 13px;
  font-weight: bold;
  color: #333;
  margin-bottom: 6px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.score-stars {
  font-size: 16px;
  line-height: 1;
  margin-bottom: 6px;
  letter-spacing: 2px;
}

.star-on { color: #f7ba2a; }
.star-off { color: #e0e0e0; }

.score-value {
  font-size: 12px;
  color: #999;
}

.detail-result :deep(h4) {
  margin: 16px 0 12px 0;
  color: #333;
  font-size: 15px;
}

.result-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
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
.detail-result :deep(.data-table) {
  width: 100%;
  border-collapse: collapse !important;
  margin: 8px 0;
  font-size: 13px;
  border: 1px solid #ddd !important;
}

.detail-result :deep(.data-table th),
.detail-result :deep(.data-table td) {
  padding: 10px 12px;
  border: 1px solid #ddd !important;
}

.detail-result :deep(.data-table th) {
  background: #f8f5fa;
  color: #764ba2;
  font-weight: 600;
}

.detail-result :deep(.data-table td) {
  background: #fff;
  color: #333;
}

.detail-result :deep(.data-table tr:hover td) {
  background: #f9f9ff;
}

.detail-result :deep(.data-table td.num) {
  text-align: right;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

/* 横向对比表格样式 */
.detail-result :deep(.data-table.cross-table th),
.detail-result :deep(.data-table.cross-table td) {
  text-align: center;
  padding: 10px 16px;
  min-width: 80px;
}

/* 指标名称列右对齐 */
.detail-result :deep(.data-table.cross-table th:first-child),
.detail-result :deep(.data-table.cross-table td:first-child) {
  text-align: right;
  font-weight: 600;
  color: #764ba2;
  min-width: 180px;
}

/* 到访/居住/工作数据列宽度加大 */
.detail-result :deep(.data-table.cross-table th:not(:first-child)),
.detail-result :deep(.data-table.cross-table td:not(:first-child)) {
  min-width: 100px;
}

.detail-result :deep(.data-table.cross-table th) {
  background: linear-gradient(180deg, #f8f5fa, #f0e8f5);
}

.detail-result :deep(.data-table.cross-table .total-row td) {
  background: #f8f5fa;
  font-weight: 600;
  border-top: 2px solid #ddd;
}

/* 单列值样式（合并单元格） */
.detail-result :deep(.data-table td.single-value) {
  text-align: center !important;
  background: linear-gradient(90deg, #f8f5fa, #fff, #f8f5fa);
  font-weight: 600;
  color: #764ba2;
}

.detail-result :deep(.data-table tr.total-row td) {
  background: linear-gradient(90deg, #f8f0ff, #fff, #f8f0ff);
  font-weight: 600;
  color: #764ba2;
}

.group-header {
  font-weight: 600;
  color: #764ba2;
  margin-bottom: 8px;
  padding: 4px 8px;
  background: linear-gradient(90deg, #f8f0ff, #fff);
  border-radius: 4px;
  display: flex;
  justify-content: space-between;
}

.group-total {
  color: #333;
  font-size: 14px;
}

/* 资产预测各部分背景色 */
.asset-section {
  margin-bottom: 12px;
  padding: 8px;
  border-radius: 6px;
}

.asset-section .data-table {
  margin-bottom: 0;
}

.asset-section .group-header {
  margin-bottom: 8px;
}

/* 收入预测 - 蓝色调 */
.asset-income {
  background: linear-gradient(135deg, #e6f3ff 0%, #b3d9ff 100%);
  border: 1px solid #8bc8ff;
}

/* 有车预测 - 浅绿色调 */
.asset-car {
  background: linear-gradient(135deg, #e6ffe6 0%, #b3ffb3 100%);
  border: 1px solid #8cff8c;
}

/* 有房预测 - 浅黄色调 */
.asset-house {
  background: linear-gradient(135deg, #fffbe6 0%, #fff3b3 100%);
  border: 1px solid #ffd966;
}

/* 资产表格表头颜色调整 */
.asset-section :deep(.data-table th) {
  background: rgba(255, 255, 255, 0.6);
}

/* ====== 图表双栏布局 ====== */

.detail-dialog {
  .el-dialog__header {
    padding-bottom: 8px;
  }
  .el-dialog__body {
    padding: 12px 20px;
  }
}

.dialog-header-flex {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  padding-right: 10px;
}

.dialog-header-actions {
  display: flex;
  gap: 8px;
}

/* 数据洞察按钮 - 珊瑚粉 */
.btn-insight {
  --el-button-bg-color: #f08080;
  --el-button-border-color: #f08080;
  --el-button-hover-bg-color: #e06060;
  --el-button-hover-border-color: #e06060;
  --el-button-active-bg-color: #d05050;
  --el-button-active-border-color: #d05050;
}

/* 数据洞察样式 */
.insight-section {
  margin-bottom: 16px;
  padding: 12px;
  background: #f9f8ff;
  border: 1px solid #e8e0f0;
  border-radius: 8px;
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
.insight-item:last-child { margin-bottom: 0; }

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

.insight-icon { flex-shrink: 0; font-size: 15px; }
.insight-text { color: #333; }

.detail-horizontal-layout {
  display: flex;
  gap: 20px;
  min-height: 400px;
}

.detail-left {
  flex: 1;
  min-width: 0;
  overflow-x: auto;
}
.detail-right {
  width: 520px;
  flex-shrink: 0;
  border-left: 1px solid #ebeef5;
  padding-left: 20px;
}

.chart-card {
  margin-bottom: 16px;
  border: 1px solid #e8e8e8;
  border-radius: 8px;
  padding: 12px;
  background: #fafafa;
  transition: box-shadow 0.2s;
  &:hover {
    box-shadow: 0 2px 8px rgba(0,0,0,0.06);
  }
}

.chart-title {
  margin: 0 0 8px;
  font-size: 13px;
  color: var(--text-regular);
  font-weight: 600;
}

.chart-box {
  width: 100%;
  height: 280px;
}

@media (max-width: 1100px) {
  .detail-horizontal-layout {
    flex-direction: column;
  }
  .detail-right {
    width: 100%;
    border-left: none;
    padding-left: 0;
  }
}

/* ====== 微信分享弹窗 ====== */
.share-dialog {
  :deep(.el-dialog__body) {
    max-height: 70vh;
    overflow-y: auto;
  }
}
.share-preview {
  padding: 0;
  text-align: center;
}
.share-hint {
  text-align: center;
  color: #999;
  font-size: 13px;
  margin: 12px 0 0;
}
.share-actions {
  display: flex;
  justify-content: center;
  gap: 10px;
  margin-bottom: 8px;
}
.share-tip {
  text-align: center;
  color: #bbb;
  font-size: 11px;
  margin: 0;
}
</style>
