<script setup lang="ts">
// 教师后台外壳：左侧导航 + 顶栏（班级切换 / 教师状态）
// 与教室大屏（/）完全独立，互不影响。
import { ref, onMounted, computed, watch } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import { useAdmin } from '@/admin/useAdmin'
import { useAuth } from '@/composables/useAuth'

const { classes, currentClassId, loadClasses, selectClass } = useAdmin()

// 演示班标记：班级名含「演示」且当前是游客身份（双条件，避免误伤真实班级）
const isDemoClass = (c: any) => !!c && isGuest.value && String(c.name || '').indexOf('演示') >= 0
// 管理员：班级选择器标出归属（「妈妈的班（mama）」），避免误操作到别人班
const classLabel = (c: any) => {
  const name = String(c.name || '')
  // 演示班在选项里带 🎭，提示这是示例班级而不是自己的班
  const label = isDemoClass(c) ? name + ' 🎭' : name
  if (!isAdmin.value) return label
  return c.isMine ? label : `${label}（${c.ownerName || '他人'}）`
}
const currentClassTarget = computed(() => classes.value.find((c) => c.id === currentClassId.value) || null)
const isDemoCurrent = computed(() => isDemoClass(currentClassTarget.value))
const { isGuest, isAdmin, logout, authVersion } = useAuth()

const showAuth = ref(false)
const booting = ref(true)
const mobileNav = ref(false)
const route = useRoute()

const nav = [
  { path: '/admin', name: '总览', icon: '📊', group: '日常' },
  { path: '/admin/workbench', name: '今日工作台', icon: '☀️', group: '日常' },
  { path: '/admin/students', name: '学生管理', icon: '👥', group: '日常' },
  { path: '/admin/import', name: '导入名单', icon: '📥', group: '日常' },
  { path: '/admin/comms', name: '家校沟通', icon: '💬', group: '日常' },
  { path: '/admin/groups', name: '小组', icon: '🧩', group: '班务' },
  { path: '/admin/roles', name: '班委职责', icon: '🎖️', group: '班务' },
  { path: '/admin/seats', name: '座位', icon: '🪑', group: '班务' },
    { path: '/admin/duty', name: '值日', icon: '🧹', group: '班务' },
  { path: '/admin/noise', name: '噪音管理', icon: '🔇', group: '班务' },
  { path: '/admin/attendance', name: '考勤请假', icon: '📋', group: '班务' },
  { path: '/admin/rewards', name: '奖励兑换', icon: '🎁', group: '班务' },
  { path: '/admin/evaluations', name: '评价与规则', icon: '⭐', group: '评价' },
  { path: '/admin/comments', name: '评语库', icon: '✍️', group: '评价' },
  { path: '/admin/ai-console', name: 'AI 助手', icon: '🤖', group: '评价' },
  { path: '/admin/notes', name: '班级记事', icon: '📔', group: '档案' },
  { path: '/admin/term', name: '学期归档', icon: '🗄️', group: '档案' },
  { path: '/admin/reports', name: '报告中心', icon: '📄', group: '档案' },
  { path: '/admin/gallery', name: '宠物图鉴', icon: '🐾', group: '档案' },
  { path: '/admin/undo', name: '撤销中心', icon: '↩️', group: '系统' },
  { path: '/admin/teachers', name: '协作者', icon: '🧑‍🏫', group: '系统', hideForGuest: true },
  { path: '/admin/users', name: '用户管理', icon: '🛡️', group: '系统', adminOnly: true },
  { path: '/admin/health', name: '系统健康', icon: '🩺', group: '系统' },
  { path: '/admin/settings', name: '系统设置', icon: '⚙️', group: '系统' }
]

const visibleNav = computed(() => nav.filter((n: any) => (!n.adminOnly || isAdmin.value) && (!n.hideForGuest || !isGuest.value)))


const activeName = computed(() => {
  // 学生全息视图是「学生管理」的子路由，但标题应显示档案，避免老师以为还在列表页
  if (route.name === 'admin-student-360') return '学生档案'
  if (route.name === 'admin-student-report') return '成长报告'
  const hit = [...nav].reverse().find((n) => route.path === n.path || route.path.startsWith(n.path + '/'))
  return hit?.name || '总览'
})

onMounted(async () => {
  try {
    await loadClasses(true)
  } catch (e) {
    console.error('后台初始化失败:', e)
  } finally {
    booting.value = false
  }
})

// 登录态变化（如 401 被登出）后重新拉班级：否则页面会停在"还没有班级"空态，需要手动刷新
watch(authVersion, () => {
  loadClasses(true)
})


// 保险：一旦拿到教师身份，任何残留在屏幕上的登录弹窗都必须关掉
watch(isGuest, (guest) => {
  if (!guest) showAuth.value = false
})
</script>

<template>
  <div class="min-h-screen bg-slate-100 text-slate-800">
      <div class="flex min-h-screen">
        <!-- 侧边栏 -->
        <aside
          class="fixed lg:static z-30 inset-y-0 left-0 w-60 bg-slate-900 text-slate-300 flex flex-col transition-transform"
          :class="mobileNav ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'"
        >
          <div class="px-5 py-5 border-b border-white/10">
            <div class="flex items-center gap-2">
              <span class="text-2xl">🐾</span>
              <div>
                <div class="font-black text-white leading-tight">班级管理平台</div>
                <div class="text-[11px] text-slate-400">班主任管理平台</div>
              </div>
            </div>
          </div>

          <nav class="flex-1 py-3 overflow-y-auto">
            <template v-for="(item, idx) in visibleNav" :key="item.path">
              <div v-if="idx === 0 || visibleNav[idx - 1].group !== item.group"
                   class="px-5 pt-3 pb-1 text-[10px] tracking-wider text-slate-500">{{ item.group }}</div>
            <router-link
              :to="item.path"
              class="flex items-center gap-3 px-5 py-2.5 text-sm transition-colors"
              :class="activeName === item.name
                ? 'bg-indigo-500/15 text-white border-r-2 border-indigo-400'
                : 'hover:bg-white/5 hover:text-white'"
              @click="mobileNav = false"
            >
              <span class="text-base">{{ item.icon }}</span>
              <span class="font-medium">{{ item.name }}</span>
            </router-link>
            </template>
          </nav>

          <div class="px-5 py-4 border-t border-white/10 text-xs">
            <router-link to="/" class="block text-slate-400 hover:text-white mb-2">← 教室大屏</router-link>
            <button @click="logout()" class="text-slate-400 hover:text-red-300">退出{{ isGuest ? '演示' : '教师' }}模式</button>
          </div>
        </aside>

        <!-- 主体 -->
        <div class="flex-1 min-w-0">
          <header class="sticky top-0 z-20 bg-white/90 backdrop-blur border-b border-slate-200">
            <div class="px-4 lg:px-6 h-14 flex items-center gap-3">
              <button class="lg:hidden text-slate-500 text-xl" @click="mobileNav = !mobileNav">☰</button>
              <h1 class="font-bold text-slate-800">{{ activeName }}</h1>

              <div class="ml-auto flex items-center gap-2">
                <select
                  v-if="classes.length"
                  :value="currentClassId"
                  @change="selectClass(($event.target as HTMLSelectElement).value)"
                  class="text-sm border border-slate-200 rounded-lg px-3 py-1.5 bg-white"
                >
                  <option v-for="c in classes" :key="c.id" :value="c.id">{{ classLabel(c) }}</option>
                </select>
                <span v-else class="text-sm text-slate-400">还没有班级</span>
                <!-- 顶栏班级名旁的演示徽章：避免老师以为进错了班 -->
                <span v-if="isDemoCurrent" class="bg-sky-100 text-sky-700 text-[11px] px-2 py-0.5 rounded-full">🎭 演示班</span>
                <span class="hidden sm:inline-flex items-center gap-1 text-xs px-2 py-1 rounded-full"
                      :class="isAdmin ? 'text-amber-700 bg-amber-50' : 'text-emerald-600 bg-emerald-50'">
                  {{ isGuest ? '● 演示模式' : (isAdmin ? '● 管理员' : '● 教师模式') }}
                </span>
              </div>
            </div>
          </header>

          <!-- 管理员模式横幅：明确当前在谁的班里操作 -->
          <div v-if="isAdmin" class="bg-amber-50 border-b border-amber-100 px-4 lg:px-6 py-2 text-xs text-amber-800 flex flex-wrap items-center gap-2">
            <span class="font-bold">🛡️ 管理员模式</span>
            <span>可查看和管理所有老师的班级</span>
            <span v-if="currentClassTarget" class="px-2 py-0.5 rounded-full bg-white/70 border border-amber-200">
              当前：{{ currentClassTarget.name }}
              <template v-if="!currentClassTarget.isMine"> · 属于 {{ currentClassTarget.ownerName || '其他老师' }}</template>
              <template v-else> · 我的班级</template>
            </span>
            <router-link to="/admin/users" class="ml-auto text-amber-700 underline">用户与班级总览 →</router-link>
          </div>

          <!-- 游客演示横幅 -->
          <div v-if="isGuest" class="bg-sky-50 border-b border-sky-100 px-4 lg:px-6 py-2 text-xs text-sky-800 flex flex-wrap items-center gap-2">
            <span class="font-bold">👀 演示模式</span>
            <span>这是示例班级，<b>可以随便加分、记录、试用全部功能</b>，不会影响真实数据</span>
            <button @click="logout" class="ml-auto text-sky-700 underline">注册自己的班级（退出后点右上角登录）</button>
          </div>
          <!-- 管理员横幅 -->
          <div v-if="isAdmin" class="bg-amber-50 border-b border-amber-100 px-4 lg:px-6 py-2 text-xs text-amber-800 flex flex-wrap items-center gap-2">
            <span class="font-bold">🛡️ 管理员模式</span>
            <span>可查看和管理所有老师的班级</span>
            <span v-if="currentClassTarget" class="px-2 py-0.5 rounded-full bg-white/70 border border-amber-200">
              当前：{{ currentClassTarget.name }}
              <template v-if="!currentClassTarget.isMine"> · 属于 {{ currentClassTarget.ownerName || '其他老师' }}</template>
              <template v-else> · 我的班级</template>
            </span>
            <router-link to="/admin/users" class="ml-auto text-amber-700 underline">用户与班级总览 →</router-link>
          </div>

          <main class="p-4 lg:p-6">
            <div v-if="booting" class="text-center text-slate-400 py-20">加载中…</div>
            <RouterView v-else />
          </main>
        </div>
      </div>

      <!-- 移动端遮罩 -->
      <div v-if="mobileNav" class="fixed inset-0 bg-black/30 z-20 lg:hidden" @click="mobileNav = false"></div>

    <!-- 只有还是游客时才可能渲染登录弹窗：拿到教师身份后结构上直接卸载，杜绝"僵尸弹窗" -->
  </div>
</template>
