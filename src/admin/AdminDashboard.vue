<script setup lang="ts">
import { ref, watch, onMounted, computed } from 'vue'
import { useAdmin, fmtDateTime, daysAgoText } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

const { api, currentClassId, loadClasses } = useAdmin()
const toast = useToast()

const loading = ref(true)
const error = ref('')
const data = ref<any>(null)

async function load() {
  if (!currentClassId.value) {
    loading.value = false
    return
  }
  loading.value = true
  error.value = ''
  try {
    const res = await api.get(`/admin/overview/${currentClassId.value}`)
    data.value = res.data
  } catch (e: any) {
    console.error('总览加载失败:', e)
    error.value = e?.response?.data?.error || '加载失败'
  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  await loadClasses()
  await load()
})
watch(currentClassId, load)

const maxTrend = computed(() => Math.max(1, ...(data.value?.trend || []).map((t: any) => t.records)))
const maxCat = computed(() => Math.max(1, ...(data.value?.categories || []).map((c: any) => c.cnt)))

// 快速补一次关注（数量最少的那个学生）
async function quickCare(stu: { id: string; name: string }) {
  if (!currentClassId.value) return
  try {
    await api.post('/evaluations', {
      classId: currentClassId.value,
      studentId: stu.id,
      points: 1,
      reason: '课堂积极发言',
      category: '学习'
    })
    toast.success(`${stu.name} +1`)
    await load()
  } catch (e) {
    toast.error('操作失败，请重试')
  }
}
</script>

<template>
  <div>
    <div v-if="!currentClassId" class="text-center text-slate-400 py-20">
      还没有班级，先去「系统设置」创建一个班级。
    </div>

    <div v-else-if="loading" class="text-center text-slate-400 py-20">加载中…</div>

    <div v-else-if="error" class="bg-red-50 text-red-600 rounded-2xl p-4">{{ error }}</div>

    <div v-else-if="data" class="space-y-5">
      <!-- KPI -->
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <div class="text-xs text-slate-400">学生</div>
          <div class="text-3xl font-black text-slate-800">{{ data.summary.students }}</div>
          <div class="text-xs text-slate-400 mt-1">已领养 {{ data.summary.adopted }} · 毕业 {{ data.summary.graduated }}</div>
        </div>
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <div class="text-xs text-slate-400">本周覆盖</div>
          <div class="text-3xl font-black" :class="data.summary.coveragePct >= 70 ? 'text-emerald-600' : 'text-amber-500'">
            {{ data.summary.coveragePct }}<span class="text-base">%</span>
          </div>
          <div class="text-xs text-slate-400 mt-1">{{ data.summary.seenThisWeek }} / {{ data.summary.students }} 人被记录</div>
        </div>
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <div class="text-xs text-slate-400">本周记录</div>
          <div class="text-3xl font-black text-slate-800">{{ data.summary.weekRecords }}</div>
          <div class="text-xs text-slate-400 mt-1">日均 {{ (data.summary.weekRecords / 7).toFixed(1) }} 条</div>
        </div>
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <div class="text-xs text-slate-400">本周积分</div>
          <div class="text-3xl font-black text-indigo-600">{{ data.summary.weekPoints }}</div>
          <div class="text-xs text-slate-400 mt-1">人均 {{ data.summary.avgPerStudent }}</div>
        </div>
      </div>

      <!-- 今日考勤 -->
      <div v-if="data.todayAttendance" class="bg-white rounded-2xl p-4 shadow-sm flex flex-wrap items-center gap-4">
        <div class="font-bold text-sm">今日考勤</div>
        <span class="text-xs px-2 py-1 rounded-lg bg-emerald-50 text-emerald-600">出勤 {{ data.todayAttendance.present }}</span>
        <span class="text-xs px-2 py-1 rounded-lg bg-amber-50 text-amber-600">迟到 {{ data.todayAttendance.late }}</span>
        <span class="text-xs px-2 py-1 rounded-lg bg-sky-50 text-sky-600">请假 {{ data.todayAttendance.leave }}</span>
        <span class="text-xs px-2 py-1 rounded-lg bg-rose-50 text-rose-600">缺勤 {{ data.todayAttendance.absent }}</span>
        <router-link to="/admin/attendance" class="ml-auto text-xs text-indigo-500 hover:underline">去登记 →</router-link>
      </div>

      <!-- 趋势 -->
      <div class="bg-white rounded-2xl p-5 shadow-sm">
        <div class="flex items-center justify-between mb-4">
          <h2 class="font-bold">近 8 周趋势</h2>
          <span class="text-xs text-slate-400">柱=记录条数，下方=当周覆盖人数</span>
        </div>
        <div class="flex items-end gap-2 h-40">
          <div v-for="(t, i) in data.trend" :key="i" class="flex-1 flex flex-col items-center justify-end h-full">
            <div class="text-[10px] text-slate-500 mb-1">{{ t.records }}</div>
            <div
              class="w-full rounded-t-md bg-gradient-to-t from-indigo-500 to-violet-400 transition-all"
              :style="{ height: Math.max(4, (t.records / maxTrend) * 100) + '%' }"
            ></div>
            <div class="text-[10px] text-slate-400 mt-1 truncate w-full text-center">{{ t.label }}</div>
            <div class="text-[10px] text-slate-400">{{ t.covered }}人</div>
          </div>
        </div>
      </div>

      <div class="grid lg:grid-cols-2 gap-5">
        <!-- 分类 -->
        <div class="bg-white rounded-2xl p-5 shadow-sm">
          <h2 class="font-bold mb-4">本周评价分布</h2>
          <div v-if="!data.categories.length" class="text-sm text-slate-400 py-6 text-center">本周还没有评价</div>
          <div v-for="c in data.categories" :key="c.category" class="mb-3">
            <div class="flex justify-between text-sm mb-1">
              <span class="text-slate-600">{{ c.category }}</span>
              <span class="text-slate-500">{{ c.cnt }} 条 · {{ c.pts }} 分</span>
            </div>
            <div class="h-2 bg-slate-100 rounded-full overflow-hidden">
              <div class="h-full bg-indigo-400 rounded-full" :style="{ width: (c.cnt / maxCat) * 100 + '%' }"></div>
            </div>
          </div>
        </div>

        <!-- 宠物系列 -->
        <div class="bg-white rounded-2xl p-5 shadow-sm">
          <h2 class="font-bold mb-4">宠物系列分布</h2>
          <div v-if="!data.series.length" class="text-sm text-slate-400 py-6 text-center">还没有人领养宠物</div>
          <div class="flex flex-wrap gap-2">
            <span v-for="s in data.series" :key="s.name" class="px-3 py-1.5 rounded-xl bg-slate-50 text-sm text-slate-600">
              {{ s.name }} <b class="text-slate-800">{{ s.count }}</b>
            </span>
          </div>
          <div class="mt-5">
            <h3 class="text-sm font-bold mb-2">本周进步最多</h3>
            <div v-if="!data.topMovers.length" class="text-xs text-slate-400">暂无数据</div>
            <div v-for="m in data.topMovers" :key="m.name" class="flex items-center justify-between text-sm py-1">
              <span class="text-slate-600">{{ m.name }}</span>
              <span class="font-bold" :class="m.delta > 0 ? 'text-emerald-600' : 'text-slate-400'">
                {{ m.delta > 0 ? '+' : '' }}{{ m.delta }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div class="grid lg:grid-cols-2 gap-5">
        <!-- 需要关注 -->
        <div class="bg-white rounded-2xl p-5 shadow-sm">
          <div class="flex items-center justify-between mb-3">
            <h2 class="font-bold">本周还没被看见</h2>
            <span class="text-xs text-slate-400">{{ data.summary.silentThisWeek }} 人</span>
          </div>
          <div v-if="!data.needsAttention.length" class="text-sm text-emerald-600 bg-emerald-50 rounded-xl px-4 py-3">
            ✅ 全班本周都被记录过
          </div>
          <div v-else class="space-y-1.5">
            <div v-for="s in data.needsAttention" :key="s.id" class="flex items-center gap-3 bg-slate-50 rounded-xl px-3 py-2">
              <span class="flex-1 text-sm font-medium text-slate-700 truncate">{{ s.name }}</span>
              <span class="text-xs text-slate-400">{{ daysAgoText(s.daysSince) }}</span>
              <button @click="quickCare(s)" class="text-xs px-2 py-1 rounded-lg bg-white border border-indigo-200 text-indigo-600 hover:bg-indigo-50">+1</button>
            </div>
          </div>
        </div>

        <!-- 最近动态 -->
        <div class="bg-white rounded-2xl p-5 shadow-sm">
          <h2 class="font-bold mb-3">最近评价</h2>
          <div v-if="!data.recent.length" class="text-sm text-slate-400 py-6 text-center">还没有评价记录</div>
          <div v-for="r in data.recent" :key="r.id" class="flex items-center gap-3 py-1.5 border-b border-slate-50 last:border-0">
            <span class="w-11 text-center text-xs font-bold rounded-md py-0.5"
                  :class="r.points >= 0 ? 'text-emerald-600 bg-emerald-50' : 'text-red-500 bg-red-50'">
              {{ r.points > 0 ? '+' : '' }}{{ r.points }}
            </span>
            <span class="text-sm text-slate-700 flex-1 truncate">{{ r.student_name }} · {{ r.reason }}</span>
            <span class="text-[11px] text-slate-400">{{ fmtDateTime(r.timestamp) }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
