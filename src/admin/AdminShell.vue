<script setup lang="ts">
// 教师后台外壳：左侧导航 + 顶栏（班级切换 / 教师状态）
// 与教室大屏（/）完全独立，互不影响。
import { ref, onMounted, computed, watch } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import { useAdmin } from '@/admin/useAdmin'
import { useAuth } from '@/composables/useAuth'
import AuthModal from '@/components/AuthModal.vue'

const { classes, currentClassId, loadClasses, selectClass } = useAdmin()
const { isGuest, logout } = useAuth()

const showAuth = ref(false)
const booting = ref(true)
const mobileNav = ref(false)
const route = useRoute()

const nav = [
  { path: '/admin', name: '总览', icon: '📊' },
  { path: '/admin/students', name: '学生管理', icon: '👥' },
  { path: '/admin/groups', name: '小组', icon: '🧩' },
  { path: '/admin/seats', name: '座位', icon: '🪑' },
  { path: '/admin/duty', name: '值日', icon: '🧹' },
  { path: '/admin/attendance', name: '考勤请假', icon: '📋' },
  { path: '/admin/evaluations', name: '评价与规则', icon: '⭐' },
  { path: '/admin/comments', name: '评语库', icon: '✍️' },
  { path: '/admin/notes', name: '班级记事', icon: '📔' },
  { path: '/admin/term', name: '学期归档', icon: '🗄️' },
  { path: '/admin/reports', name: '报告中心', icon: '📄' },
  { path: '/admin/gallery', name: '宠物图鉴', icon: '🐾' },
  { path: '/admin/health', name: '系统健康', icon: '🩺' },
  { path: '/admin/settings', name: '系统设置', icon: '⚙️' }
]

const activeName = computed(() => {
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

function onLoggedIn() {
  showAuth.value = false
  loadClasses(true)
}

// 保险：一旦拿到教师身份，任何残留在屏幕上的登录弹窗都必须关掉
watch(isGuest, (guest) => {
  if (!guest) showAuth.value = false
})
</script>

<template>
  <div class="min-h-screen bg-slate-100 text-slate-800">
    <!-- 未登录：教师密码门 -->
    <div v-if="isGuest" class="min-h-screen flex items-center justify-center p-6">
      <div class="bg-white rounded-3xl shadow-xl p-8 w-full max-w-md text-center">
        <div class="text-5xl mb-3">🔐</div>
        <h1 class="text-2xl font-black mb-2">教师后台</h1>
        <p class="text-sm text-slate-500 mb-6">这里可以管理学生、查看数据、生成报告。需要教师密码。</p>
        <button
          @click="showAuth = true"
          class="w-full py-3 rounded-2xl bg-gradient-to-r from-indigo-500 to-violet-500 text-white font-bold"
        >输入教师密码</button>
        <router-link to="/" class="block mt-4 text-sm text-slate-400 hover:text-slate-600">← 返回教室大屏</router-link>
      </div>
    </div>

    <template v-else>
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

          <nav class="flex-1 py-3">
            <router-link
              v-for="item in nav"
              :key="item.path"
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
          </nav>

          <div class="px-5 py-4 border-t border-white/10 text-xs">
            <router-link to="/" class="block text-slate-400 hover:text-white mb-2">← 教室大屏</router-link>
            <button @click="logout()" class="text-slate-400 hover:text-red-300">退出教师模式</button>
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
                  <option v-for="c in classes" :key="c.id" :value="c.id">{{ c.name }}</option>
                </select>
                <span v-else class="text-sm text-slate-400">还没有班级</span>
                <span class="hidden sm:inline-flex items-center gap-1 text-xs text-emerald-600 bg-emerald-50 px-2 py-1 rounded-full">
                  ● 教师模式
                </span>
              </div>
            </div>
          </header>

          <main class="p-4 lg:p-6">
            <div v-if="booting" class="text-center text-slate-400 py-20">加载中…</div>
            <RouterView v-else />
          </main>
        </div>
      </div>

      <!-- 移动端遮罩 -->
      <div v-if="mobileNav" class="fixed inset-0 bg-black/30 z-20 lg:hidden" @click="mobileNav = false"></div>
    </template>

    <AuthModal :show="showAuth" initial-mode="teacher" @close="showAuth = false" @login="onLoggedIn" />
  </div>
</template>
