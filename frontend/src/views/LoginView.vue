<template>
  <div class="auth-container">
    <!-- 背景轮播：合作公司 GIS 人流分析可视化截图（四页共用组件） -->
    <AuthBackground />

    <!-- 右上角工具栏：使用手册 + 语言切换（v1.13.512） -->
    <div class="login-topbar">
      <!-- 使用手册原在卡片底部，v1.13.512 移到语言切换左侧；新开标签，保留登录页 -->
      <a class="login-top-link" href="/help/" target="_blank" rel="noopener">使用手册</a>

      <!-- 语言切换（右上角） -->
      <div class="login-lang">
        <el-dropdown trigger="click" @command="(lang) => setAppLocale(lang)">
          <span class="login-lang-trigger" :aria-label="$t('common.switchLanguage')">
            <el-icon><ChatLineRound /></el-icon>
            <span>{{ langShort }}</span>
          </span>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="zh">中文</el-dropdown-item>
              <el-dropdown-item command="ja">日本語</el-dropdown-item>
              <el-dropdown-item command="en">English</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </div>

    <!-- v1.13.513：登录卡片 + 卡片外「官方主页」入口成组，整体在 .auth-container 内居中。
         官方主页按钮位于 AuthCard 外部正下方、与卡片同宽，不占登录表单空间。 -->
    <div class="login-card-wrap">
      <!-- :show-icp="false"：登录页不显示备案号（v1.13.359）。合规展示位由官网首页页脚承担，
           其余认证页（注册/找回/重置/404）仍默认显示，详见 AuthCard.vue 注释。 -->
      <AuthCard
        :title="$t('login.title')"
        :subtitle="$t('login.subtitle')"
        :show-icp="false"
      >
        <el-form
          v-if="!needTotp"
          ref="formRef"
          :model="form"
          :rules="rules"
          class="login-form"
          @submit.prevent="handleLogin"
          @validate="onValidate"
        >
          <!-- E1（v1.13.358）：EP 2.13.7 的 form-item 不写 role，校验错误对读屏完全不可感知
               （实测：.el-form-item__error 无 role/aria-live，input 无 aria-invalid/aria-describedby）。
               role 是属性、不能用 CSS 补，只能在 Vue 侧自己加：
                 · role="alert" 活区负责「出错瞬间主动播报」
                 · aria-describedby 指向每字段的隐藏错误文本，负责「聚焦时能听到原因」
               ⚠️ 活区必须用 clip 隐藏，⛔ 不能用 display:none / visibility:hidden
                  （把元素移出无障碍树 = 活区失效，loginA11yGuard 钉住）。 -->
          <div class="sr-only" role="alert" aria-live="assertive">{{ liveErr }}</div>

          <el-form-item prop="username">
            <el-input
              v-model="form.username"
              :placeholder="$t('login.username')"
              :aria-label="$t('login.usernameLabel')"
              v-bind="fieldAria('username')"
              name="username"
              autocomplete="username"
              size="large"
              :prefix-icon="User"
            />
            <!-- ⭐ 用 #error 插槽接管 EP 的默认错误节点：给了插槽 EP 就不再渲染自己那个
                 <div class="el-form-item__error">（form-item...lang.mjs:271-274），
                 所以文案只有**一份**，且我们能给它 id 供 aria-describedby 指过去。
                 ⛔ 两个都留 = 读屏把同一句错误念两遍（实测踩过）。 -->
            <template #error="{ error }">
              <div :id="errId('username')" class="el-form-item__error">{{ error }}</div>
            </template>
          </el-form-item>

          <el-form-item prop="password">
            <el-input
              v-model="form.password"
              :type="pwdShow.password ? 'text' : 'password'"
              :placeholder="$t('login.password')"
              :aria-label="$t('login.passwordLabel')"
              v-bind="fieldAria('password')"
              name="password"
              autocomplete="current-password"
              size="large"
              :prefix-icon="Lock"
              @keyup.enter="handleLogin"
            >
              <template #suffix>
                <button
                  type="button"
                  class="pwd-toggle"
                  :aria-label="pwdShow.password ? $t('common.hidePassword') : $t('common.showPassword')"
                  :aria-pressed="pwdShow.password"
                  :title="pwdShow.password ? $t('common.hidePassword') : $t('common.showPassword')"
                  @click="pwdShow.password = !pwdShow.password"
                >
                  <el-icon><View v-if="!pwdShow.password" /><Hide v-else /></el-icon>
                </button>
              </template>
            </el-input>
            <template #error="{ error }">
              <div :id="errId('password')" class="el-form-item__error">{{ error }}</div>
            </template>
          </el-form-item>

          <div class="login-forgot">
            <router-link to="/forgot-password">{{ $t('login.forgot') }}</router-link>
          </div>

          <el-form-item>
            <el-button
              type="primary"
              size="large"
              :loading="userStore.loading"
              class="auth-submit"
              @click="handleLogin"
            >
              {{ $t('login.submit') }}
            </el-button>
          </el-form-item>
        </el-form>

        <!-- 两步验证第二步（v1.13.321）
             ⚠️ v-if / v-else 必须**紧邻**：中间插任何元素都会让 v-else 失配。 -->
        <el-form v-else class="login-form" @submit.prevent="handleTotp">
          <p class="totp-hint">{{ $t('login.totpHint') }}</p>
          <el-form-item>
            <el-input
              v-model="totpCode"
              size="large"
              maxlength="10"
              :placeholder="$t('login.totpPlaceholder')"
              :aria-label="$t('login.totpLabel')"
              autocomplete="one-time-code"
              :prefix-icon="Key"
              @keyup.enter="handleTotp"
            />
          </el-form-item>
          <el-form-item>
            <el-button
              type="primary"
              size="large"
              :loading="userStore.loading"
              class="auth-submit"
              @click="handleTotp"
            >
              {{ $t('login.totpSubmit') }}
            </el-button>
          </el-form-item>
          <div class="totp-back">
            <el-button link @click="backToPassword">{{ $t('login.totpBack') }}</el-button>
          </div>
        </el-form>

        <template #footer>
          <div class="login-footer-links">
            <span>{{ $t('login.noAccount') }}</span>
            <router-link to="/register">{{ $t('login.register') }}</router-link>
          </div>
        </template>
      </AuthCard>

      <!-- 直达官网首页 https://www.mka-online.cn/；用 <a> 保证原生链接语义与键盘可达，
           同窗跳转（不用 target=_blank）。aria-label 以可见文案开头（WCAG 2.5.3）。
           浅色磨砂白底 + 主色字，与白卡同宽成组但位于卡片外。 -->
      <a
        class="login-home-btn"
        href="https://www.mka-online.cn/"
        :title="$t('login.officialHomeTitle')"
        :aria-label="$t('login.officialHomeAria')"
      >
        <el-icon><House /></el-icon>
        <span>{{ $t('login.officialHome') }}</span>
      </a>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { User, Lock, ChatLineRound, Key, House } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { setAppLocale } from '@/i18n'
import AuthBackground from '@/components/AuthBackground.vue'
import AuthCard from '@/components/AuthCard.vue'
import { useFormErrorA11y } from '@/utils/useFormErrorA11y'

const { t, locale } = useI18n()
// 语言按钮缩写：中 / 日 / EN
const langShort = computed(() => {
  if (locale.value === 'ja') return '日'
  if (locale.value === 'en') return 'EN'
  return '中'
})
// rules 里的校验消息需要响应语言
const rules = reactive({
  username: [{ required: true, message: () => t('login.username'), trigger: 'blur' }],
  password: [{ required: true, message: () => t('login.password'), trigger: 'blur' }]
})
import { useUserStore } from '@/stores/user'

const router = useRouter()
const userStore = useUserStore()
const formRef = ref(null)

// v1.13.133：密码显隐开关状态 —— 替代 EP 自带的 show-password（其开关是 <i>，无 role/
// tabindex/aria-label，键盘不可达）。详见 assets/main.scss 的 .pwd-toggle 注释。
const pwdShow = reactive({ password: false })

const form = reactive({
  username: '',
  password: ''
})

/* ===== 校验错误的可访问性（E1 / v1.13.358，v1.13.361 抽为共用 composable）=====
   EP 的 form-item 只把错误渲染成一个无 role 的 div，读屏既不会主动播报、
   聚焦时也拿不到原因。实现见 utils/useFormErrorA11y.js（注册/找回/重置三页同款复用）：
     · ⛔ 不自己编文案（两套文案必然与 EP 可视错误漂移）
     · 消息本身已走 rules 里的 t()，语言切换自动跟随
     · 前缀固定 'login' ⇒ 生成的 login-err-* 与 358 完全一致，既有守卫不受影响 */
const { liveErr, onValidate, errId, fieldAria } = useFormErrorA11y(['username', 'password'], 'login')

// 背景轮播逻辑已抽到 components/AuthBackground.vue（v1.13.151），四页共用

// 两步验证第二步（v1.13.321）
// needTotp 为真时密码已验过，但**还没登录**（后端只发了 5 分钟票据）
const needTotp = ref(false)
const totpCode = ref('')
const totpTicket = ref('')
const totpUsername = ref('')

const handleLogin = async () => {
  const valid = await formRef.value.validate().catch(() => false)
  if (!valid) return

  const result = await userStore.login(form.username, form.password)
  if (result.success) {
    ElMessage.success(t('login.success'))
    // 管理员账号定位为运维入口（用户管理），登录后直接落地「用户管理」
    router.push(userStore.isAdmin ? '/users' : '/')
    return
  }
  // 🔴 开了两步验证：不是失败，是「还差一步」。绝不能在这里提示"登录失败"把人劝退。
  if (result.needTotp) {
    totpTicket.value = result.ticket
    totpUsername.value = result.username || form.username
    totpCode.value = ''
    needTotp.value = true
    return
  }
  ElMessage.error(result.message)
}

const handleTotp = async () => {
  const code = totpCode.value.trim()
  if (!code) {
    ElMessage.warning(t('login.totpPlaceholder'))
    return
  }

  const result = await userStore.loginTotp(totpTicket.value, code)
  if (result.success) {
    ElMessage.success(result.message || t('login.success'))
    // 用恢复码登录 ⇒ 提醒立刻补一组（这是 Telegram/Google 一致的提示口径）
    if (result.usedRecovery) {
      ElMessage.warning(`该恢复码已作废，还剩 ${result.remainingRecoveryCodes ?? 0} 张，建议尽快重新生成`)
    }
    router.push(userStore.isAdmin ? '/users' : '/')
    return
  }
  // 票据过期（5 分钟）⇒ 退回第一步，让用户重新输密码换票
  if (/超时|重新登录/.test(result.message || '')) {
    needTotp.value = false
    totpCode.value = ''
    ElMessage.warning(result.message)
    return
  }
  ElMessage.error(result.message)
}

const backToPassword = () => {
  needTotp.value = false
  totpCode.value = ''
  totpTicket.value = ''
}
</script>

<style lang="scss" scoped>
/* 容器（.auth-container）与主按钮（.auth-submit）样式在 assets/main.scss —— 四页共用 */

/* E1（v1.13.358）：活区的视觉隐藏类已提升为全局 `.sr-only`（v1.13.361），
   与注册/找回/重置三页共用同一份实现；语义与原先的 .login-sr-only 完全等价。 */

.login-topbar {
  position: fixed;
  top: 20px;
  right: 24px;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 10px;
}
/* 右上角「使用手册」：与 .login-lang-trigger 同规格（半透明深底 + 白字 + 细白边），
   背景 0.32 保证照片背景下文字对比度；键盘焦点给醒目的白色轮廓。 */
.login-top-link {
  display: flex;
  align-items: center;
  color: rgba(255, 255, 255, 0.95);
  background: rgba(0, 0, 0, 0.32);
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 6px;
  padding: 6px 12px;
  font-size: 13px;
  line-height: 18px;
  text-decoration: none;
  cursor: pointer;
  transition: all 0.2s;

  &:hover {
    color: #fff;
    background: rgba(0, 0, 0, 0.48);
    border-color: rgba(255, 255, 255, 0.55);
  }

  &:focus-visible {
    outline: 2px solid #fff;
    outline-offset: 2px;
  }
}
.login-lang {
  /* 定位交给 .login-topbar，保持与使用手册同行右对齐 */
}

/* v1.13.513：卡片 + 卡片外官方主页按钮成组，整体由 margin:auto 双轴居中；
   与 .auth-card 同宽（420px / 窄屏 calc(100% - 24px)），矮视口下整组可完整滚动。 */
.login-card-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  width: 420px;
  max-width: calc(100% - 24px);
  margin: auto;
  /* 🔴 AuthBackground 蒙层 z-index:1（pointer-events:none）会盖住未定位的卡片外按钮，
     使其视觉压暗但点击仍穿透；wrapper 提到与 .auth-card 同层 z-index:2。 */
  position: relative;
  z-index: 2;

  /* AuthCard 自带 420px / max-width / margin:auto，在 wrapper 内改为填满且由 wrapper 统一居中 */
  :deep(.auth-card) {
    width: 100%;
    max-width: none;
    margin: 0;
  }
}

/* 卡片正下方「官方主页」次级入口：浅色磨砂白底 + 主色字，与白卡同宽成组，
   靠 14px 深色间隙和独立圆角明确区分「卡片外」；深底白字在深色照片背景上文字偏淡，故不采用。 */
a.login-home-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 40px;
  border: 1px solid rgba(37, 99, 235, 0.38);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.94);
  color: var(--brand-primary);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.25);
  font-size: 14px;
  text-decoration: none;
  cursor: pointer;
  transition: all 0.2s;

  &:hover {
    background: #f0f6ff;
    border-color: var(--brand-primary);
  }

  &:focus-visible {
    outline: 2px solid #fff;
    outline-offset: 2px;
  }
}
.login-lang-trigger {
  display: flex;
  align-items: center;
  gap: 5px;
  color: rgba(255, 255, 255, 0.9);
  background: rgba(0, 0, 0, 0.25);
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: 6px;
  padding: 6px 12px;
  font-size: 13px;
  line-height: 18px;
  cursor: pointer;
  transition: all 0.2s;
}
.login-lang-trigger:hover {
  background: rgba(0, 0, 0, 0.4);
  border-color: rgba(255, 255, 255, 0.5);
}

/* 两步验证（v1.13.321）：提示文案要压在验证码输入框上方，说明"为什么突然要输码" */
.totp-hint {
  margin: 0 0 14px;
  font-size: 13px;
  line-height: 1.6;
  color: #5a6b80;
  background: #f2f7fd;
  border-left: 3px solid var(--brand-primary);
  border-radius: 4px;
  padding: 9px 12px;
}
.totp-back {
  text-align: center;
  margin-top: -6px;
}

.login-forgot {
  text-align: right;
  margin: -6px 0 14px;

  a {
    color: var(--brand-primary);
    font-size: 13px;
    /* v1.13.173（WCAG 1.4.1 不能仅靠颜色区分）：原静置态 text-decoration:none，
       与周围内容仅靠颜色区分 ⇒ 改为常显 1px 下划线 + 3px 偏移；悬停加粗到 2px 作反馈。
       与 AuthCard.vue 页脚链接同规格（.auth-card__footer :deep(a)）。 */
    text-decoration: underline;
    text-decoration-thickness: 1px;
    text-underline-offset: 3px;

    &:hover {
      text-decoration-thickness: 2px;
    }
  }
}
</style>
