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

// 身份变化（游客→登录/注册、退出）时，必须丢掉按旧身份拉到的班级缓存，
// 否则 loadClasses 的 `classes.length && !force` 短路会一直显示演示班。
// 这里用"加载时的身份版本号"比对，而不是 watch：
// watch 依赖组件挂载时机（注册发生在首页时后台组件没挂载，watcher 绑不上），比对则每次都生效。
let loadedAuthVersion = -1

export function useAdmin() {
  const { api, authVersion } = useAuth()

  const currentClass = computed(() => classes.value.find((c) => c.id === currentClassId.value) || null)

  async function loadClasses(force = false) {
    // 身份变过 → 旧缓存作废（游客的演示班不能带进登录态）
    const loadingFor = authVersion.value
    const stale = loadedAuthVersion !== loadingFor
    if (stale) {
      classes.value = []
      currentClassId.value = localStorage.getItem('admin-class-id') || ''
    }
    if (classes.value.length && !force) return classes.value
    loadingClasses.value = true
    try {
      const res = await api.get('/classes')
      // 竞态防护：请求飞行期间身份若又变了，这份响应属于旧身份，不能回填
      if (loadingFor !== authVersion.value) return classes.value
      loadedAuthVersion = loadingFor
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
