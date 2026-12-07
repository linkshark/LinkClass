<script setup lang="ts">
// 出勤月历热力：网格实现（兼容 Chromium 60+，无 SVG 依赖）
// 四色：出勤/迟到/请假/缺勤；无记录为浅灰。
import { computed } from 'vue'

type AttendanceStatus = 'present' | 'late' | 'leave' | 'absent' | 'none'

interface HeatmapDay {
  date: string // YYYY-MM-DD
  status: string
}

const props = withDefaults(defineProps<{
  days: HeatmapDay[]
}>(), {
  days: () => []
})

const STATUS_META: Record<AttendanceStatus, { label: string; cell: string; dot: string }> = {
  present: { label: '出勤', cell: 'bg-emerald-400', dot: 'bg-emerald-400' },
  late: { label: '迟到', cell: 'bg-amber-400', dot: 'bg-amber-400' },
  leave: { label: '请假', cell: 'bg-sky-400', dot: 'bg-sky-400' },
  absent: { label: '缺勤', cell: 'bg-rose-400', dot: 'bg-rose-400' },
  none: { label: '无记录', cell: 'bg-slate-100', dot: 'bg-slate-100' }
}

const ORDER: AttendanceStatus[] = ['present', 'late', 'leave', 'absent', 'none']

const WEEK_LABELS = ['一', '二', '三', '四', '五', '六', '日']

function normStatus(raw: string): AttendanceStatus {
  const t = String(raw || '').trim()
  if (!t) return 'none'
  if (/迟到|late/i.test(t)) return 'late'
  if (/请假|事假|病假|leave/i.test(t)) return 'leave'
  if (/缺勤|absent|旷课|未到/i.test(t)) return 'absent'
  if (/出勤|正常|准时|present/i.test(t)) return 'present'
  return 'none'
}

interface Cell {
  empty: boolean
  date: string
  day: number
  status: AttendanceStatus
  cls: string
  label: string
}

const cells = computed<Cell[]>(() => {
  const list = (props.days || [])
    .filter((d) => !!d && !!d.date)
    .slice()
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  if (!list.length) return []

  const parts = list[0].date.split('-')
  const y = Number(parts[0]) || 1970
  const m = Number(parts[1]) || 1
  const d0 = Number(parts[2]) || 1
  // 周一为一周起点：getDay() 0=周日 → 偏移 (getDay()+6)%7
  const offset = (new Date(y, m - 1, d0).getDay() + 6) % 7

  const out: Cell[] = []
  for (let i = 0; i < offset; i++) {
    out.push({ empty: true, date: '', day: 0, status: 'none', cls: '', label: '' })
  }
  for (let i = 0; i < list.length; i++) {
    const it = list[i]
    const status = normStatus(it.status)
    const meta = STATUS_META[status]
    const dd = Number(it.date.slice(8, 10))
    out.push({
      empty: false,
      date: it.date,
      day: isFinite(dd) ? dd : 0,
      status,
      cls: meta.cell,
      label: meta.label
    })
  }
  while (out.length % 7 !== 0) {
    out.push({ empty: true, date: '', day: 0, status: 'none', cls: '', label: '' })
  }
  return out
})

const monthText = computed(() => {
  const months: string[] = []
  const list = props.days || []
  for (let i = 0; i < list.length; i++) {
    const d = list[i]
    if (!d || !d.date) continue
    const key = d.date.slice(0, 7)
    if (months.indexOf(key) === -1) months.push(key)
  }
  if (!months.length) return ''
  return months
    .map((k) => {
      const p = k.split('-')
      return (Number(p[1]) || 0) + '月'
    })
    .join(' / ')
})

const counts = computed(() => {
  const base: Record<string, number> = { present: 0, late: 0, leave: 0, absent: 0, none: 0 }
  const list = props.days || []
  for (let i = 0; i < list.length; i++) {
    const s = normStatus(list[i].status)
    base[s] = (base[s] || 0) + 1
  }
  return base
})

function cellTitle(c: Cell): string {
  if (c.empty) return ''
  return c.date + ' · ' + c.label
}
</script>

<template>
  <div>
    <div v-if="!cells.length" class="h-[120px] rounded-xl border border-dashed border-slate-200 flex items-center justify-center text-xs text-slate-400">
      近 30 天暂无考勤记录
    </div>

    <template v-else>
      <div class="flex items-center justify-between mb-1">
        <span class="text-[11px] text-slate-400">{{ monthText }}</span>
        <span class="text-[11px] text-slate-400">近 {{ days.length }} 天</span>
      </div>

      <div class="max-w-[248px]">
        <div class="grid grid-cols-7 gap-1 text-[9px] text-slate-400 text-center mb-0.5">
          <span v-for="w in WEEK_LABELS" :key="w">{{ w }}</span>
        </div>

        <div class="grid grid-cols-7 gap-1">
          <div
            v-for="(c, i) in cells"
            :key="'c-' + i"
            class="aspect-square rounded-[4px]"
            :class="c.empty ? '' : c.cls"
            :title="cellTitle(c)"
          >
            <span v-if="!c.empty && c.status !== 'none'" class="flex items-center justify-center h-full text-[8px] text-white/90 font-medium">
              {{ c.day }}
            </span>
            <span v-else-if="!c.empty" class="flex items-center justify-center h-full text-[8px] text-slate-400">
              {{ c.day }}
            </span>
          </div>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-3 mt-2 text-[10px] text-slate-500">
        <span v-for="s in ORDER" :key="s" class="flex items-center gap-1">
          <i class="inline-block w-2.5 h-2.5 rounded-[3px]" :class="STATUS_META[s].dot"></i>
          {{ STATUS_META[s].label }}<template v-if="s !== 'none'"> {{ counts[s] }}</template>
        </span>
      </div>
    </template>
  </div>
</template>
