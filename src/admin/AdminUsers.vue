<script setup lang="ts">
// 管理员视图：所有教师账号与其班级（仅管理员可见，非管理员 403）
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAdmin } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

interface AdminUserRow {
  id: string
  username: string
  email: string | null
  isAdmin: boolean
  emailVerified: boolean
  createdAt: number | string | null
  classCount: number
  studentCount: number
}

interface AdminClassRow {
  id: string
  name: string
  ownerName: string
  ownerEmail: string | null
  studentCount: number
  totalPoints: number
  createdAt: number | string | null
}

const { api } = useAdmin()
const toast = useToast()
const router = useRouter()

const tab = ref<'users' | 'classes'>('users')
const loading = ref(true)
const forbidden = ref(false)
const loadError = ref('')
const users = ref<AdminUserRow[]>([])
const classes = ref<AdminClassRow[]>([])

const pad = (n: number) => (n < 10 ? '0' + String(n) : String(n))

/** 时间戳/ISO 字符串 → YYYY-MM-DD HH:mm；非法值显示 — */
function fmtTs(v: number | string | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—'
  let d: Date
  if (typeof v === 'number') {
    // 兼容秒级时间戳（10 位）与毫秒级（13 位）
    d = new Date(v < 100000000000 ? v * 1000 : v)
  } else {
    d = new Date(String(v))
  }
  if (isNaN(d.getTime())) return '—'
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

function errMsg(e: any, fallback: string): string {
  const d = e && e.response && e.response.data
  if (d && d.error) return String(d.error)
  return fallback
}

async function load() {
  loading.value = true
  loadError.value = ''
  forbidden.value = false
  try {
    const [uRes, cRes] = await Promise.all([
      api.get('/admin/users'),
      api.get('/admin/all-classes')
    ])
    users.value = uRes.data.users || []
    classes.value = cRes.data.classes || []
  } catch (e: any) {
    if (e && e.response && e.response.status === 403) {
      forbidden.value = true
      users.value = []
      classes.value = []
    } else {
      loadError.value = errMsg(e, '加载失败，请稍后重试')
      toast.error(loadError.value)
    }
  } finally {
    loading.value = false
  }
}

/** 点班级名 → 回后台首页（lead 按 classId 切换当前班级） */
function openClass(c: AdminClassRow) {
  router.push({ path: '/admin', query: { classId: c.id } })
}

onMounted(load)
</script>

<template>
  <div class="space-y-4">
    <!-- 顶部：tab + 刷新 -->
    <div class="bg-white rounded-2xl p-4 shadow-sm flex flex-wrap items-center gap-2">
      <div class="flex gap-1">
        <button @click="tab = 'users'"
                class="px-3 py-1.5 rounded-lg text-sm"
                :class="tab === 'users' ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-500'">
          用户
        </button>
        <button @click="tab = 'classes'"
                class="px-3 py-1.5 rounded-lg text-sm"
                :class="tab === 'classes' ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-500'">
          全部班级
        </button>
      </div>
      <span class="text-xs text-slate-400">仅管理员可见：本平台上所有注册教师账号与其班级</span>
      <div class="ml-auto flex items-center gap-2">
        <span v-if="!loading && !forbidden && !loadError" class="text-xs text-slate-400">
          {{ users.length }} 位教师 · {{ classes.length }} 个班级
        </span>
        <button @click="load" :disabled="loading"
                class="px-3 py-1.5 rounded-lg text-xs bg-slate-100 text-slate-600 disabled:opacity-40">
          {{ loading ? '刷新中…' : '刷新' }}
        </button>
      </div>
    </div>

    <!-- 加载中 -->
    <div v-if="loading" class="text-center text-slate-400 py-16">加载中…</div>

    <!-- 403：非管理员 -->
    <div v-else-if="forbidden" class="bg-white rounded-2xl p-8 shadow-sm text-center">
      <div class="text-3xl mb-2">🔒</div>
      <div class="font-bold text-slate-700">仅管理员可访问（请用教师密码登录）</div>
      <p class="text-xs text-slate-400 mt-1.5 leading-relaxed">
        当前登录账号不是管理员。请用管理员账号登录后台后再打开本页。
      </p>
      <button @click="load" class="mt-4 px-4 py-2 rounded-lg text-xs bg-slate-100 text-slate-600">重试</button>
    </div>

    <!-- 其它错误 -->
    <div v-else-if="loadError" class="bg-white rounded-2xl p-8 shadow-sm text-center">
      <div class="text-3xl mb-2">⚠️</div>
      <div class="font-bold text-slate-700">{{ loadError }}</div>
      <button @click="load" class="mt-4 px-4 py-2 rounded-lg text-xs bg-indigo-500 text-white">重新加载</button>
    </div>

    <!-- 用户 -->
    <div v-else-if="tab === 'users'" class="bg-white rounded-2xl p-4 shadow-sm">
      <div v-if="!users.length" class="text-sm text-slate-400 bg-slate-50 rounded-xl px-4 py-6 text-center">
        还没有注册用户
      </div>
      <div v-else class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-xs text-slate-400 border-b border-slate-100">
              <th class="text-left font-normal py-2 pr-3">用户名</th>
              <th class="text-left font-normal py-2 pr-3">邮箱</th>
              <th class="text-left font-normal py-2 pr-3">角色</th>
              <th class="text-right font-normal py-2 pr-3 whitespace-nowrap">班级数</th>
              <th class="text-right font-normal py-2 pr-3 whitespace-nowrap">学生数</th>
              <th class="text-left font-normal py-2 whitespace-nowrap">注册时间</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="u in users" :key="u.id" class="border-b border-slate-50 last:border-0">
              <td class="py-2.5 pr-3">
                <div class="flex items-center gap-1.5">
                  <span class="font-medium text-slate-800">{{ u.username }}</span>
                  <span v-if="u.isAdmin"
                        class="text-[10px] px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-600 whitespace-nowrap">
                    管理员
                  </span>
                </div>
                <div v-if="u.emailVerified" class="text-[10px] text-emerald-500">邮箱已验证</div>
              </td>
              <td class="py-2.5 pr-3">
                <span v-if="u.email" class="text-slate-600 break-all">{{ u.email }}</span>
                <span v-else class="text-slate-300">—</span>
              </td>
              <td class="py-2.5 pr-3">
                <span class="text-xs px-2 py-0.5 rounded-full whitespace-nowrap"
                      :class="u.isAdmin ? 'bg-indigo-50 text-indigo-600' : 'bg-slate-100 text-slate-500'">
                  {{ u.isAdmin ? '管理员' : '教师' }}
                </span>
              </td>
              <td class="py-2.5 pr-3 text-right text-slate-700">{{ u.classCount }}</td>
              <td class="py-2.5 pr-3 text-right text-slate-700">{{ u.studentCount }}</td>
              <td class="py-2.5 text-xs text-slate-400 whitespace-nowrap">{{ fmtTs(u.createdAt) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 全部班级 -->
    <div v-else class="bg-white rounded-2xl p-4 shadow-sm">
      <div v-if="!classes.length" class="text-sm text-slate-400 bg-slate-50 rounded-xl px-4 py-6 text-center">
        还没有任何班级
      </div>
      <div v-else class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-xs text-slate-400 border-b border-slate-100">
              <th class="text-left font-normal py-2 pr-3">班级名</th>
              <th class="text-left font-normal py-2 pr-3">所属用户</th>
              <th class="text-right font-normal py-2 pr-3 whitespace-nowrap">学生数</th>
              <th class="text-right font-normal py-2 pr-3 whitespace-nowrap">积分合计</th>
              <th class="text-left font-normal py-2 whitespace-nowrap">创建时间</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in classes" :key="c.id" class="border-b border-slate-50 last:border-0">
              <td class="py-2.5 pr-3">
                <button @click="openClass(c)" title="回到后台并切换到该班级"
                        class="font-medium text-indigo-600 hover:underline text-left">
                  {{ c.name }}
                </button>
              </td>
              <td class="py-2.5 pr-3">
                <div class="text-slate-700">{{ c.ownerName || '未知' }}</div>
                <div v-if="c.ownerEmail" class="text-[11px] text-slate-400 break-all">{{ c.ownerEmail }}</div>
                <div v-else class="text-[11px] text-slate-300">—</div>
              </td>
              <td class="py-2.5 pr-3 text-right text-slate-700">{{ c.studentCount }}</td>
              <td class="py-2.5 pr-3 text-right font-medium"
                    :class="c.totalPoints < 0 ? 'text-red-500' : 'text-slate-700'">
                {{ c.totalPoints }}
              </td>
              <td class="py-2.5 text-xs text-slate-400 whitespace-nowrap">{{ fmtTs(c.createdAt) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
