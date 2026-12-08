<script setup lang="ts">
import { confirm as confirmUi } from '@/composables/useConfirm'
// 系统健康：把前端上报的自检数据变成老师/管理员看得懂的体检报告
import { ref, onMounted, computed } from 'vue'
import { useAdmin, fmtDateTime } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

const { api, loadClasses } = useAdmin()
const toast = useToast()

const days = ref(7)
const loading = ref(true)
const data = ref<any>(null)

async function load() {
  loading.value = true
  try {
    const res = await api.get('/metrics/summary', { params: { days: days.value } })
    data.value = res.data
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '自检数据加载失败')
  } finally {
    loading.value = false
  }
}

onMounted(async () => { await loadClasses(); await load() })

const countByType = computed(() => {
  const m: Record<string, number> = {}
  for (const r of data.value?.byType || []) m[r.type] = r.cnt
  return m
})
const maxDaily = computed(() => Math.max(1, ...(data.value?.daily || []).map((d: any) => d.events)))
const errors = computed(() => data.value?.errors || [])
const slow = computed(() => data.value?.slowApis || [])
const actions = computed(() => data.value?.topActions || [])
const ws = computed(() => data.value?.wsEvents || [])

async function purge() {
  if (!(await confirmUi({ message: '清理 30 天前的自检数据？不影响任何教学数据。', confirmText: '清理' }))) return
  try {
    const res = await api.post('/metrics/purge', { keepDays: 30 })
    toast.success(`已清理 ${res.data.removed} 条旧记录`)
    await load()
  } catch {
    toast.error('清理失败')
  }
}
</script>

<template>
  <div class="space-y-4">
    <div class="bg-white rounded-2xl p-4 shadow-sm flex flex-wrap items-center gap-3">
      <h2 class="font-bold">系统健康</h2>
      <span class="text-xs text-slate-400">前端自动上报：JS 错误 / 慢请求 / 断线重连 / 功能使用（只存本站，不外发）</span>
      <div class="ml-auto flex items-center gap-2">
        <div class="flex gap-1">
          <button v-for="n in [1, 7, 30]" :key="n" @click="days = n; load()"
                  class="px-2.5 py-1 rounded-lg text-xs"
                  :class="days === n ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-500'">
            {{ n === 1 ? '今天' : n + ' 天' }}
          </button>
        </div>
        <button @click="load" class="px-3 py-1.5 rounded-lg text-xs bg-slate-100 text-slate-600">刷新</button>
        <button @click="purge" class="px-3 py-1.5 rounded-lg text-xs bg-slate-100 text-slate-500">清理旧数据</button>
      </div>
    </div>

    <div v-if="loading" class="text-center text-slate-400 py-16">加载中…</div>

    <template v-else-if="data">
      <!-- KPI -->
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <div class="text-xs text-slate-400">事件总数</div>
          <div class="text-3xl font-black text-slate-800">{{ data.total }}</div>
          <div class="text-xs text-slate-400 mt-1">近 {{ data.days }} 天</div>
        </div>
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <div class="text-xs text-slate-400">JS 错误</div>
          <div class="text-3xl font-black" :class="countByType.error ? 'text-red-500' : 'text-emerald-600'">{{ countByType.error || 0 }}</div>
          <div class="text-xs text-slate-400 mt-1">{{ countByType.error ? '需要关注' : '没有报错 👍' }}</div>
        </div>
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <div class="text-xs text-slate-400">慢请求（>1.5s）</div>
          <div class="text-3xl font-black" :class="countByType.api_slow ? 'text-amber-500' : 'text-emerald-600'">{{ countByType.api_slow || 0 }}</div>
          <div class="text-xs text-slate-400 mt-1">白板卡顿线索</div>
        </div>
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <div class="text-xs text-slate-400">断线 / 重连</div>
          <div class="text-3xl font-black text-slate-800">{{ countByType.ws || 0 }}</div>
          <div class="text-xs text-slate-400 mt-1">校园网波动参考</div>
        </div>
      </div>

      <!-- 每日活跃 -->
      <div class="bg-white rounded-2xl p-5 shadow-sm">
        <h3 class="font-bold mb-3">每天的使用量（事件数 / 会话数）</h3>
        <div v-if="!data.daily.length" class="text-sm text-slate-400 py-6 text-center">还没有上报数据</div>
        <div v-else class="flex items-end gap-2 h-36">
          <div v-for="d in [...data.daily].reverse()" :key="d.day" class="flex-1 flex flex-col items-center justify-end h-full">
            <div class="text-[10px] text-slate-400 mb-1">{{ d.events }}</div>
            <div class="w-full rounded-t bg-gradient-to-t from-indigo-500 to-violet-400"
                 :style="{ height: Math.max(4, (d.events / maxDaily) * 100) + '%' }"></div>
            <div class="text-[10px] text-slate-400 mt-1">{{ d.day.slice(5) }}</div>
            <div class="text-[10px] text-slate-300">{{ d.sessions }}会话</div>
          </div>
        </div>
      </div>

      <div class="grid lg:grid-cols-2 gap-4">
        <!-- 错误 -->
        <div class="bg-white rounded-2xl p-5 shadow-sm">
          <h3 class="font-bold mb-3">最近的 JS 错误</h3>
          <div v-if="!errors.length" class="text-sm text-emerald-600 bg-emerald-50 rounded-xl px-4 py-3">✅ 没有捕获到前端报错</div>
          <div v-else class="space-y-2 max-h-64 overflow-auto">
            <div v-for="(e, i) in errors" :key="i" class="rounded-xl bg-red-50/60 px-3 py-2">
              <div class="text-sm text-red-700 font-medium break-all">{{ e.name }}</div>
              <div class="text-[11px] text-slate-400 mt-0.5 break-all">{{ e.value || '无附加信息' }}</div>
              <div class="text-[10px] text-slate-300 mt-0.5">{{ fmtDateTime(e.ts) }} · {{ e.session_id }}</div>
            </div>
          </div>
        </div>

        <!-- 慢请求 -->
        <div class="bg-white rounded-2xl p-5 shadow-sm">
          <h3 class="font-bold mb-3">慢接口 TOP</h3>
          <div v-if="!slow.length" class="text-sm text-slate-400 py-3 text-center">没有慢请求</div>
          <div v-else class="space-y-1.5">
            <div v-for="s in slow" :key="s.name" class="flex items-center gap-3 text-sm">
              <span class="flex-1 truncate text-slate-600">{{ s.name }}</span>
              <span class="font-bold text-amber-600">{{ s.cnt }} 次</span>
            </div>
          </div>
          <h3 class="font-bold mt-5 mb-2">实时连接</h3>
          <div v-if="!ws.length" class="text-sm text-slate-400">暂无记录</div>
          <div v-else class="flex flex-wrap gap-2">
            <span v-for="w in ws" :key="w.name" class="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-600 text-xs">{{ w.name }} {{ w.cnt }}</span>
          </div>
        </div>
      </div>

      <!-- 功能使用 -->
      <div class="bg-white rounded-2xl p-5 shadow-sm">
        <h3 class="font-bold mb-3">功能使用排行（判断哪些功能真的有人用）</h3>
        <div v-if="!actions.length" class="text-sm text-slate-400 py-4 text-center">还没有功能使用记录</div>
        <div v-else class="grid sm:grid-cols-2 gap-2">
          <div v-for="a in actions" :key="a.name" class="flex items-center gap-3">
            <span class="text-sm text-slate-600 flex-1 truncate">{{ a.name }}</span>
            <div class="w-24 h-2 bg-slate-100 rounded-full overflow-hidden">
              <div class="h-full bg-indigo-400" :style="{ width: Math.min(100, (a.cnt / actions[0].cnt) * 100) + '%' }"></div>
            </div>
            <span class="text-xs text-slate-500 w-10 text-right">{{ a.cnt }}</span>
          </div>
        </div>
      </div>

      <!-- 性能 -->
      <div v-if="data.perf && data.perf.length" class="bg-white rounded-2xl p-5 shadow-sm">
        <h3 class="font-bold mb-3">加载性能（毫秒，越小越好）</h3>
        <div class="grid sm:grid-cols-3 gap-3">
          <div v-for="p in data.perf" :key="p.name" class="rounded-xl bg-slate-50 p-3">
            <div class="text-xs text-slate-400">{{ p.name }}</div>
            <div class="text-xl font-black text-slate-800">{{ Math.round(p.avg) }}<span class="text-xs font-normal text-slate-400"> 平均</span></div>
            <div class="text-[11px] text-slate-400">最慢 {{ Math.round(p.max) }}ms · {{ p.cnt }} 次</div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
