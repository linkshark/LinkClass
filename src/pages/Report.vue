<script setup lang="ts">
// 家长只读周报页：凭 token 打开，无需登录，不含任何其他学生信息。
// 设计目标：手机上也能看清、能截图发群、能打印。
import { ref, onMounted, computed } from 'vue'
import { useRoute } from 'vue-router'

const route = useRoute()
const loading = ref(true)
const error = ref('')
const report = ref<any>(null)
const expiresAt = ref(0)

const base = (import.meta as any).env.BASE_URL || '/pet-garden/'

async function load() {
  loading.value = true
  error.value = ''
  try {
    const res = await fetch(`${base}api/share/${route.params.token}`)
    const data = await res.json()
    if (!res.ok) {
      error.value = data?.error || '链接不可用'
    } else {
      report.value = data.report
      expiresAt.value = data.expiresAt
    }
  } catch (e) {
    console.error(e)
    error.value = '网络异常，请稍后再试'
  } finally {
    loading.value = false
  }
}

onMounted(load)

const fmtDate = (ts: number) => {
  const d = new Date(ts)
  return `${d.getMonth() + 1}月${d.getDate()}日`
}
const fmtTime = (ts: number) => {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
const expireText = computed(() => (expiresAt.value ? `${fmtDate(expiresAt.value)} 前有效` : ''))
const cats = computed(() => {
  const src = report.value?.byCategory || {}
  return Object.entries(src).map(([k, v]) => ({ name: k, value: v as number })).filter((x) => x.value !== 0)
})
const maxCat = computed(() => Math.max(1, ...cats.value.map((c) => Math.abs(c.value))))
const petImg = computed(() => {
  const p = report.value?.pet
  if (!p) return ''
  return `${base}pets/${p.id}/lv${p.levelNow}.png`
})

// ===== 成长档案（家长侧只展示 🟢 字段）=====
// 兼容后端两种返回形状：report.profile/observations/dimensions 或 report.growth.{...}；
// 字段缺失时整卡不渲染，不报错、不出空壳。
function dimLevel(d: { score: number; hasData: boolean }): string {
  if (!d || !d.hasData) return '数据不足'
  if (d.score >= 80) return '相对较多'
  if (d.score >= 50) return '中等'
  if (d.score > 0) return '相对较少'
  return '刚刚起步'
}

const DIM_META = [
  { key: 'moral', label: '品德' },
  { key: 'academic', label: '学业' },
  { key: 'physical', label: '身心' },
  { key: 'aesthetic', label: '审美' },
  { key: 'labor', label: '劳动' }
]
const growth = computed(() => {
  const r: any = report.value || {}
  const g = r.growth || r
  const profile = g.profile || g
  const observations = Array.isArray(g.observations) ? g.observations.slice(0, 5) : []
  const dims = g.dimensions || {}
  const dimList = DIM_META.map((d) => {
    const item = dims[d.key] || {}
    const score = Number(item.score)
    return {
      key: d.key,
      label: d.label,
      hasData: !!item.hasData,
      score: isNaN(score) ? 0 : Math.max(0, Math.min(100, score))
    }
  })
  const hasDims = dimList.some((d) => d.hasData)
  return {
    nickname: profile.nickname || '',
    strengths: profile.strengths || '',
    interests: profile.interests || '',
    observations,
    dimList,
    hasAny: !!(profile.nickname || profile.strengths || profile.interests) || observations.length > 0 || hasDims
  }
})
</script>

<template>
  <div class="min-h-screen bg-gradient-to-b from-amber-50 via-orange-50 to-rose-50 py-6 px-3">
    <div class="max-w-md mx-auto">
      <div v-if="loading" class="text-center text-gray-500 py-20">加载中…</div>

      <div v-else-if="error" class="bg-white rounded-3xl p-8 text-center shadow-xl">
        <div class="text-5xl mb-3">🔒</div>
        <p class="text-gray-700 font-medium">{{ error }}</p>
        <p class="text-sm text-gray-400 mt-2">如需查看孩子最近表现，请联系班主任重新获取链接。</p>
      </div>

      <template v-else-if="report">
        <!-- 头部 -->
        <div class="bg-white rounded-3xl shadow-xl overflow-hidden mb-4">
          <div class="bg-gradient-to-r from-orange-400 via-orange-400 to-pink-500 px-6 py-5 text-white">
            <div class="text-xs opacity-90 mb-1">班级管理平台 · 成长周报</div>
            <div class="flex items-end justify-between">
              <div>
                <div class="text-3xl font-black">{{ report.student.name }}</div>
                <div class="text-sm opacity-95 mt-1">
                  {{ fmtDate(report.range.start) }} — {{ fmtDate(report.range.end) }}
                </div>
              </div>
              <div class="text-right">
                <div class="text-4xl font-black leading-none">{{ report.weekPoints > 0 ? '+' : '' }}{{ report.weekPoints }}</div>
                <div class="text-xs opacity-90">本周积分</div>
              </div>
            </div>
          </div>

          <!-- 宠物 -->
          <div v-if="report.pet" class="px-6 py-5 flex items-center gap-4">
            <div class="w-24 h-24 shrink-0 rounded-2xl bg-gradient-to-br from-orange-50 to-pink-50 flex items-center justify-center">
              <img :src="petImg" class="w-20 h-20 object-contain" alt="" />
            </div>
            <div class="flex-1 min-w-0">
              <div class="text-xs text-gray-400">TA 的宠物</div>
              <div class="font-black text-gray-800 text-lg truncate">{{ report.pet.name }}</div>
              <div class="text-sm text-gray-500">
                {{ report.pet.stage }} · Lv.{{ report.pet.levelNow }}
                <span v-if="report.pet.levelUp" class="ml-1 text-green-600 font-bold">↑ 本周升级</span>
              </div>
              <div class="mt-2">
                <div class="flex justify-between text-[11px] text-gray-400 mb-1">
                  <span>成长值</span>
                  <span>{{ report.pet.progress.current }}/{{ report.pet.progress.required }}</span>
                </div>
                <div class="h-2 bg-gray-100 rounded-full overflow-hidden">
                  <div class="h-full bg-gradient-to-r from-amber-300 to-orange-400" :style="{ width: report.pet.progress.percentage + '%' }"></div>
                </div>
              </div>
              <div v-if="report.pet.nextStage" class="text-[11px] text-gray-400 mt-1">下一形态：{{ report.pet.nextStage }}</div>
            </div>
          </div>
        </div>

        <!-- 一句话点评 -->
        <div class="bg-white rounded-3xl shadow-lg px-6 py-4 mb-4">
          <div class="text-xs text-gray-400 mb-1">本周小结（自动）</div>
          <p class="text-gray-800 leading-relaxed">{{ report.note }}</p>
        </div>

        <!-- 分类分布 -->
        <div v-if="cats.length" class="bg-white rounded-3xl shadow-lg px-6 py-5 mb-4">
          <div class="text-xs text-gray-400 mb-3">本周表现分布</div>
          <div v-for="c in cats" :key="c.name" class="mb-2.5">
            <div class="flex justify-between text-sm mb-1">
              <span class="text-gray-700">{{ c.name }}</span>
              <span class="font-bold" :class="c.value >= 0 ? 'text-green-600' : 'text-red-500'">{{ c.value > 0 ? '+' : '' }}{{ c.value }}</span>
            </div>
            <div class="h-1.5 bg-gray-100 rounded-full overflow-hidden">
              <div class="h-full rounded-full" :class="c.value >= 0 ? 'bg-green-400' : 'bg-red-400'"
                   :style="{ width: Math.round(Math.abs(c.value) / maxCat * 100) + '%' }"></div>
            </div>
          </div>
        </div>

        <!-- 明细 -->
        <div class="bg-white rounded-3xl shadow-lg px-6 py-5 mb-4">
          <div class="text-xs text-gray-400 mb-3">本周记录（{{ report.recordCount }} 条）</div>
          <div v-if="!report.records.length" class="text-gray-400 text-sm py-3 text-center">本周还没有记录</div>
          <div v-for="(r, i) in report.records" :key="i" class="flex items-center gap-3 py-2 border-b border-gray-50 last:border-0">
            <span class="w-12 text-center text-sm font-black rounded-lg py-0.5"
                  :class="r.points >= 0 ? 'text-green-600 bg-green-50' : 'text-red-500 bg-red-50'">
              {{ r.points > 0 ? '+' : '' }}{{ r.points }}
            </span>
            <span class="flex-1 text-gray-700 text-sm truncate">{{ r.reason }}</span>
            <span class="text-[11px] text-gray-400 whitespace-nowrap">{{ fmtTime(r.timestamp) }}</span>
          </div>
        </div>

        <!-- 老师评语 -->
        <div v-if="report.latestComment" class="bg-white rounded-3xl shadow-lg px-6 py-5 mb-4">
          <div class="flex items-center justify-between mb-2">
            <div class="text-xs text-gray-400">老师评语</div>
            <span class="text-[11px] px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-500">{{ report.latestComment.period }}</span>
          </div>
          <p class="text-gray-800 leading-relaxed whitespace-pre-wrap">{{ report.latestComment.content }}</p>
        </div>

        <!-- 成长档案（仅老师确认过的 🟢 内容；全部缺失时整卡不渲染） -->
        <div v-if="growth.hasAny" class="bg-white rounded-3xl shadow-lg px-6 py-5 mb-4">
          <div class="text-xs text-gray-400 mb-3">成长档案</div>

          <div v-if="growth.nickname" class="mb-2 text-sm text-gray-700">
            <span class="text-xs text-gray-400 mr-2">小名</span>{{ growth.nickname }}
          </div>
          <div v-if="growth.strengths" class="mb-2">
            <div class="text-xs text-gray-400 mb-0.5">闪光点</div>
            <p class="text-sm text-gray-800 leading-relaxed">{{ growth.strengths }}</p>
          </div>
          <div v-if="growth.interests" class="mb-2">
            <div class="text-xs text-gray-400 mb-0.5">兴趣</div>
            <p class="text-sm text-gray-800 leading-relaxed">{{ growth.interests }}</p>
          </div>

          <!-- 五维简版（横向进度条，不引图表库） -->
          <div v-if="growth.dimList.some(d => d.hasData)" class="mt-4">
            <div class="text-xs text-gray-400 mb-2">五维关注分布 <span class="text-[10px] text-gray-300">（与全班相比的相对位置，不做排名）</span></div>
            <div v-for="d in growth.dimList" :key="d.key" class="mb-2">
              <div class="flex justify-between text-xs mb-0.5">
                <span class="text-gray-600">{{ d.label }}</span>
                <span class="text-gray-400">{{ dimLevel(d) }}</span>
              </div>
              <div class="h-1.5 bg-gray-100 rounded-full overflow-hidden">
                <div class="h-full rounded-full"
                     :class="d.hasData ? 'bg-gradient-to-r from-amber-300 to-orange-400' : 'bg-gray-200'"
                     :style="{ width: (d.hasData ? d.score : 0) + '%' }"></div>
              </div>
            </div>
          </div>

          <!-- 最近积极观察 -->
          <div v-if="growth.observations.length" class="mt-4">
            <div class="text-xs text-gray-400 mb-1.5">最近观察</div>
            <div v-for="(o, i) in growth.observations" :key="i" class="flex items-start gap-2 py-1">
              <span class="text-[11px] text-gray-400 whitespace-nowrap pt-0.5">{{ fmtTime(o.ts) }}</span>
              <span class="text-[13px] text-gray-700 leading-snug">{{ o.content }}</span>
            </div>
          </div>

          <p class="text-[11px] text-gray-400 mt-3">与全班同学相比的相对位置（不做排名）· 仅展示老师确认过的内容</p>
        </div>

        <!-- 近 30 天考勤（只报异常，避免"出勤 0"这种误导） -->
        <div v-if="report.attendance" class="bg-white rounded-3xl shadow-lg px-6 py-4 mb-4">
          <div class="text-xs text-gray-400 mb-2">近 30 天考勤</div>
          <p v-if="!report.attendance.late && !report.attendance.leave && !report.attendance.absent"
             class="text-sm text-emerald-600 bg-emerald-50 rounded-xl px-3 py-2">
            ✅ 没有迟到、请假或缺勤记录
          </p>
          <div v-else class="flex flex-wrap gap-2">
            <span v-if="report.attendance.late" class="px-3 py-1.5 rounded-xl bg-amber-50 text-amber-700 text-sm">
              迟到 <b>{{ report.attendance.late }}</b> 次
            </span>
            <span v-if="report.attendance.leave" class="px-3 py-1.5 rounded-xl bg-sky-50 text-sky-700 text-sm">
              请假 <b>{{ report.attendance.leave }}</b> 次
            </span>
            <span v-if="report.attendance.absent" class="px-3 py-1.5 rounded-xl bg-rose-50 text-rose-700 text-sm">
              缺勤 <b>{{ report.attendance.absent }}</b> 次
            </span>
          </div>
          <p class="text-[11px] text-gray-400 mt-1.5">仅统计老师登记过的日期</p>
        </div>

        <!-- 对比（只给平均值，不给名次） -->
        <div class="bg-white rounded-3xl shadow-lg px-6 py-4 mb-4">
          <div class="flex justify-between text-sm text-gray-600">
            <span>班级本周人均 <b class="text-gray-800">{{ report.classAvg }}</b> 分</span>
            <span>上周 TA 得了 <b class="text-gray-800">{{ report.prevWeekPoints }}</b> 分</span>
          </div>
        </div>

        <p class="text-center text-[11px] text-gray-400 pb-6">
          {{ expireText }} · 本页只显示 {{ report.student.name }} 的记录，不含其他同学
        </p>
      </template>
    </div>
  </div>
</template>
