<script setup lang="ts">
import { confirm as confirmUi } from '@/composables/useConfirm'
import { ref, onMounted, watch, computed } from 'vue'
import { useAdmin, fmtDateTime } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

const { api, currentClassId, loadClasses } = useAdmin()
const toast = useToast()

const tab = ref<'records' | 'rules'>('records')

// 记录
const loading = ref(true)
const records = ref<any[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = 20
const category = ref('')

// 规则
const rules = ref<any[]>([])
const newRule = ref({ name: '', points: 1, category: '学习' })
const showRuleForm = ref(false)

async function loadRecords() {
  if (!currentClassId.value) { loading.value = false; return }
  loading.value = true
  try {
    const res = await api.get('/evaluations', { params: { classId: currentClassId.value, page: page.value, pageSize } })
    let list = res.data.records || []
    if (category.value) list = list.filter((r: any) => r.category === category.value)
    records.value = list
    total.value = res.data.total || 0
  } catch (e) {
    toast.error('记录加载失败')
  } finally { loading.value = false }
}

async function loadRules() {
  try {
    const res = await api.get('/rules')
    rules.value = res.data.rules || res.data || []
  } catch (e) { /* ignore */ }
}

onMounted(async () => { await loadClasses(); await Promise.all([loadRecords(), loadRules()]) })
watch(currentClassId, () => { page.value = 1; loadRecords() })
watch(page, loadRecords)

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))

async function undo(rec: any) {
  if (!(await confirmUi({ message: `撤回「${rec.student_name} · ${rec.reason} ${rec.points > 0 ? '+' : ''}${rec.points}」？`, confirmText: '撤回' }))) return
  try {
    await api.delete(`/evaluations/${rec.id}`)
    toast.success('已撤回')
    await loadRecords()
  } catch (e) { toast.error('撤回失败') }
}

async function addRule() {
  if (!newRule.value.name.trim()) return toast.error('规则名不能为空')
  try {
    await api.post('/rules', newRule.value)
    toast.success('已添加规则')
    newRule.value = { name: '', points: 1, category: '学习' }
    showRuleForm.value = false
    await loadRules()
  } catch (e: any) { toast.error(e?.response?.data?.error || '添加失败') }
}

async function removeRule(r: any) {
  if (!(await confirmUi({ message: `删除规则「${r.name}」？（历史记录不受影响）`, danger: true, confirmText: '删除' }))) return
  try {
    await api.delete(`/rules/${r.id}`)
    toast.success('已删除')
    await loadRules()
  } catch (e: any) { toast.error(e?.response?.data?.error || '删除失败（预设规则不能删）') }
}

const categories = ['学习', '行为', '健康', '其他']
</script>

<template>
  <div class="space-y-4">
    <div class="flex gap-2">
      <button @click="tab = 'records'" class="px-4 py-2 rounded-xl text-sm font-medium"
              :class="tab === 'records' ? 'bg-indigo-500 text-white' : 'bg-white text-slate-600'">评价记录</button>
      <button @click="tab = 'rules'" class="px-4 py-2 rounded-xl text-sm font-medium"
              :class="tab === 'rules' ? 'bg-indigo-500 text-white' : 'bg-white text-slate-600'">评价规则</button>
    </div>

    <!-- 记录 -->
    <div v-if="tab === 'records'" class="bg-white rounded-2xl shadow-sm overflow-hidden">
      <div class="p-4 flex items-center gap-2 border-b border-slate-100">
        <select v-model="category" class="text-sm border rounded-lg px-3 py-1.5">
          <option value="">全部类别</option>
          <option v-for="c in categories" :key="c" :value="c">{{ c }}</option>
        </select>
        <span class="text-xs text-slate-400">共 {{ total }} 条</span>
        <button @click="loadRecords" class="ml-auto text-xs px-3 py-1.5 rounded-lg bg-slate-100">刷新</button>
      </div>
      <div v-if="loading" class="text-center text-slate-400 py-14">加载中…</div>
      <div v-else-if="!records.length" class="text-center text-slate-400 py-14">还没有记录</div>
      <table v-else class="w-full text-sm">
        <thead class="bg-slate-50 text-xs text-slate-500">
          <tr>
            <th class="text-left px-4 py-2">时间</th>
            <th class="text-left px-4 py-2">学生</th>
            <th class="text-left px-4 py-2">原因</th>
            <th class="text-left px-4 py-2">类别</th>
            <th class="text-right px-4 py-2">分值</th>
            <th class="text-right px-4 py-2">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in records" :key="r.id" class="border-t border-slate-50">
            <td class="px-4 py-2 text-xs text-slate-400">{{ fmtDateTime(r.timestamp) }}</td>
            <td class="px-4 py-2 font-medium text-slate-700">{{ r.student_name }}</td>
            <td class="px-4 py-2 text-slate-600">{{ r.reason }}</td>
            <td class="px-4 py-2"><span class="text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-500">{{ r.category }}</span></td>
            <td class="px-4 py-2 text-right font-bold" :class="r.points > 0 ? 'text-emerald-600' : 'text-red-500'">
              {{ r.points > 0 ? '+' : '' }}{{ r.points }}
            </td>
            <td class="px-4 py-2 text-right">
              <button @click="undo(r)" class="text-xs px-2 py-1 rounded-md bg-slate-100 text-slate-500 hover:text-red-500">撤回</button>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="totalPages > 1" class="flex items-center justify-between px-4 py-3 border-t border-slate-100 text-sm">
        <button :disabled="page <= 1" @click="page--" class="px-3 py-1 rounded-lg bg-slate-100 disabled:opacity-40">上一页</button>
        <span class="text-xs text-slate-400">{{ page }} / {{ totalPages }}</span>
        <button :disabled="page >= totalPages" @click="page++" class="px-3 py-1 rounded-lg bg-slate-100 disabled:opacity-40">下一页</button>
      </div>
    </div>

    <!-- 规则 -->
    <div v-else class="bg-white rounded-2xl shadow-sm p-4">
      <div class="flex items-center justify-between mb-3">
        <h2 class="font-bold">评价规则（{{ rules.length }}）</h2>
        <button @click="showRuleForm = !showRuleForm" class="px-3 py-1.5 rounded-lg text-sm bg-indigo-500 text-white">新建规则</button>
      </div>

      <div v-if="showRuleForm" class="bg-slate-50 rounded-xl p-3 mb-3 flex flex-wrap items-center gap-2">
        <input v-model="newRule.name" placeholder="规则名，如：主动帮助同学" class="border rounded-lg px-3 py-1.5 text-sm flex-1 min-w-40" />
        <input v-model.number="newRule.points" type="number" class="border rounded-lg px-3 py-1.5 text-sm w-20" />
        <select v-model="newRule.category" class="border rounded-lg px-3 py-1.5 text-sm">
          <option v-for="c in categories" :key="c" :value="c">{{ c }}</option>
        </select>
        <button @click="addRule" class="px-3 py-1.5 rounded-lg text-sm bg-emerald-500 text-white">保存</button>
      </div>

      <div class="grid md:grid-cols-2 gap-2">
        <div v-for="r in rules" :key="r.id" class="flex items-center gap-3 border border-slate-100 rounded-xl px-3 py-2">
          <span class="text-xs px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">{{ r.category }}</span>
          <span class="flex-1 text-sm text-slate-700 truncate">{{ r.name }}</span>
          <span class="font-bold text-sm" :class="r.points > 0 ? 'text-emerald-600' : 'text-red-500'">{{ r.points > 0 ? '+' : '' }}{{ r.points }}</span>
          <button v-if="r.is_custom" @click="removeRule(r)" class="text-xs text-slate-300 hover:text-red-500">删</button>
        </div>
      </div>
    </div>
  </div>
</template>
