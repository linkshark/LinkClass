import { ref, computed } from 'vue'
import { useAuth } from '@/composables/useAuth'

export interface AdminClass {
  id: string
  name: string
  // 管理员视图才有：班级归属与"是否我的班"
  ownerName?: string
  ownerEmail?: string | null
  isMine?: boolean
  user_id?: string
}

const classes = ref<AdminClass[]>([])
const currentClassId = ref<string>(localStorage.getItem('admin-class-id') || '')
const loadingClasses = ref(false)

export function useAdmin() {
  const { api } = useAuth()

  const currentClass = computed(() => classes.value.find((c) => c.id === currentClassId.value) || null)

  async function loadClasses(force = false) {
    if (classes.value.length && !force) return classes.value
    loadingClasses.value = true
    try {
      const res = await api.get('/classes')
      classes.value = res.data.classes || []
      if (!currentClassId.value || !classes.value.some((c) => c.id === currentClassId.value)) {
        if (classes.value.length) selectClass(classes.value[0].id)
      }
      return classes.value
    } finally {
      loadingClasses.value = false
    }
  }

  function selectClass(id: string) {
    currentClassId.value = id
    localStorage.setItem('admin-class-id', id)
  }

  return { classes, currentClassId, currentClass, loadClasses, selectClass, loadingClasses, api }
}

// 通用格式化
export function fmtDateTime(ts?: number | null): string {
  if (!ts) return '—'
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function fmtDate(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

export function daysAgoText(days?: number | null): string {
  if (days === null || days === undefined) return '从未'
  if (days <= 0) return '今天'
  return `${days} 天前`
}
