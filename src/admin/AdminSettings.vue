<script setup lang="ts">
import { confirm as confirmUi } from '@/composables/useConfirm'
import { useAuth } from '@/composables/useAuth'
import { ref, onMounted, computed } from 'vue'
import { useAdmin } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

const { api, classes, currentClassId, currentClass, loadClasses, selectClass } = useAdmin()
const { isGuest } = useAuth()
const toast = useToast()

const newClassName = ref('')
const renaming = ref(false)
const renameValue = ref('')
const busy = ref(false)

// ---------- AI 画像配置（可选）----------
const aiLoading = ref(true)
const aiPresets = ref<any[]>([])
const aiConfig = ref<any>(null)
const aiForm = ref({ provider: '', baseUrl: '', model: '', apiKey: '' })
const aiTesting = ref(false)
const aiTestResult = ref<any>(null)
const aiSaving = ref(false)

async function loadAI() {
  aiLoading.value = true
  try {
    const [pRes, cRes] = await Promise.all([api.get('/ai/presets'), api.get('/ai/config')])
    aiPresets.value = pRes.data.presets || []
    aiConfig.value = cRes.data
    aiForm.value = {
      provider: cRes.data.provider || '',
      baseUrl: cRes.data.baseUrl || '',
      model: cRes.data.model || '',
      apiKey: ''
    }
  } catch (e) {
    console.error('AI 配置加载失败', e)
  } finally {
    aiLoading.value = false
  }
}

function pickPreset(p: any) {
  aiForm.value.provider = p.id
  if (p.baseUrl) aiForm.value.baseUrl = p.baseUrl
  if (p.model) aiForm.value.model = p.model
  aiTestResult.value = null
}

async function testAI() {
  if (!aiForm.value.baseUrl || !aiForm.value.model) {
    toast.error('先填服务地址和模型名')
    return
  }
  if (!aiForm.value.apiKey && !aiConfig.value?.configured) {
    toast.error('先填 API Key')
    return
  }
  aiTesting.value = true
  aiTestResult.value = null
  try {
    const res = await api.post('/ai/test', {
      baseUrl: aiForm.value.baseUrl,
      model: aiForm.value.model,
      apiKey: aiForm.value.apiKey || undefined
    })
    aiTestResult.value = res.data
    if (res.data.ok) toast.success(`连接正常，${res.data.latencyMs}ms`)
    else toast.error(res.data.error || '连接失败')
  } catch (e: any) {
    aiTestResult.value = { ok: false, error: e?.response?.data?.error || '测试失败' }
    toast.error(aiTestResult.value.error)
  } finally {
    aiTesting.value = false
  }
}

async function saveAI() {
  aiSaving.value = true
  try {
    const res = await api.put('/ai/config', {
      provider: aiForm.value.provider,
      baseUrl: aiForm.value.baseUrl,
      model: aiForm.value.model,
      apiKey: aiForm.value.apiKey || undefined
    })
    aiConfig.value = res.data.config
    aiForm.value.apiKey = ''
    toast.success('AI 配置已保存')
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '保存失败')
  } finally {
    aiSaving.value = false
  }
}

async function clearAI() {
  if (!await confirmUi('停用 AI？停用后学生档案页会回到「本地可解释画像」，不影响已有数据。')) return
  try {
    const res = await api.delete('/ai/config')
    aiConfig.value = res.data.config
    aiForm.value = { provider: '', baseUrl: '', model: '', apiKey: '' }
    toast.success('已停用 AI')
  } catch {
    toast.error('操作失败')
  }
}

onMounted(() => { loadClasses(); loadAI() })

async function createClass() {
  if (!newClassName.value.trim()) return toast.error('班级名不能为空')
  busy.value = true
  try {
    const res = await api.post('/classes', { name: newClassName.value.trim() })
    await loadClasses(true)
    if (res.data?.id) selectClass(res.data.id)
    newClassName.value = ''
    toast.success('班级已创建')
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '创建失败')
  } finally { busy.value = false }
}

async function renameClass() {
  if (!currentClassId.value || !renameValue.value.trim()) return
  busy.value = true
  try {
    await api.put(`/classes/${currentClassId.value}`, { name: renameValue.value.trim() })
    await loadClasses(true)
    renaming.value = false
    toast.success('已重命名')
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '重命名失败')
  } finally { busy.value = false }
}

async function removeClass() {
  if (!currentClassId.value || !currentClass.value) return
  const ok = await confirmUi(
    `删除班级「${currentClass.value.name}」？\n\n会同时删除这个班的所有学生、积分记录、宠物与徽章，不能撤销。\n建议先做一次「备份导出」。`
  )
  if (!ok) return
  busy.value = true
  try {
    await api.delete(`/classes/${currentClassId.value}`, { data: { confirm: currentClass.value?.name || '' } })
    await loadClasses(true)
    toast.success('班级已删除')
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '删除失败')
  } finally { busy.value = false }
}

async function clearStudents() {
  if (!currentClassId.value) return
  const ok = await confirmUi(
    `清空「${currentClass.value?.name}」里的全部学生？\n\n班级和评价规则会保留；学生、记录、宠物、徽章会被删除。\n服务器会先自动存一份快照。`
  )
  if (!ok) return
  busy.value = true
  try {
    const res = await api.delete(`/classes/${currentClassId.value}/students`)
    toast.success(`已清空 ${res.data.cleared} 名学生`)
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '清空失败')
  } finally { busy.value = false }
}

async function exportBackup() {
  try {
    const res = await api.get('/backup', { responseType: 'blob' })
    const url = URL.createObjectURL(new Blob([res.data]))
    const a = document.createElement('a')
    a.href = url
    a.download = `pet-garden-backup-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    toast.success('备份已导出')
  } catch { toast.error('导出失败') }
}

const importFile = ref<HTMLInputElement | null>(null)
async function onRestoreFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const ok = await confirmUi('从备份恢复会覆盖当前账号下的全部班级与学生。服务器会自动存快照。继续？')
  if (!ok) { input.value = ''; return }
  try {
    const text = await file.text()
    const data = JSON.parse(text)
    const res = await api.post('/restore', data)
    toast.success(res.data?.message || '恢复成功')
    await loadClasses(true)
  } catch (err: any) {
    toast.error(err?.response?.data?.error || '恢复失败')
  } finally { input.value = '' }
}

// ---------- 发件邮箱（SMTP）----------
const mailLoading = ref(true)
const mailForbidden = ref(false)
const mailPresets = ref<any[]>([])
const mailConfig = ref<any>(null)
const mailForm = ref({ host: '', port: 587, secure: false, user: '', pass: '', from: '', fromName: '' })
const mailTestTo = ref('')
const mailTesting = ref(false)
const mailSaving = ref(false)
const mailTestResult = ref<any>(null)

function mailErrMsg(e: any, fallback: string): string {
  const d = e && e.response && e.response.data
  if (d && d.error) return String(d.error)
  return fallback
}

function applyMailConfig(cfg: any) {
  mailConfig.value = cfg || null
  mailForm.value = {
    host: (cfg && cfg.host) || '',
    port: (cfg && cfg.port) || 587,
    secure: !!(cfg && cfg.secure),
    user: (cfg && cfg.user) || '',
    pass: '',
    from: (cfg && cfg.from) || '',
    fromName: (cfg && cfg.fromName) || ''
  }
  if (!mailTestTo.value && cfg && cfg.from) mailTestTo.value = cfg.from
}

async function loadMail() {
  mailLoading.value = true
  mailForbidden.value = false
  try {
    const [pRes, cRes] = await Promise.all([api.get('/mail/presets'), api.get('/mail/config')])
    mailPresets.value = pRes.data.presets || []
    applyMailConfig(cRes.data)
  } catch (e: any) {
    if (e && e.response && e.response.status === 403) {
      mailForbidden.value = true
    } else {
      toast.error(mailErrMsg(e, '发件邮箱配置加载失败'))
    }
  } finally {
    mailLoading.value = false
  }
}

// 当前填写的服务器地址命中哪个预设（用来显示该服务商的说明与"去设置"链接）
const mailPresetNote = computed(() => {
  for (const p of mailPresets.value) {
    if (p && p.host && p.host === mailForm.value.host) return p
  }
  return null
})

function pickMailPreset(p: any) {
  mailForm.value.host = p.host || ''
  mailForm.value.port = p.port || 587
  mailForm.value.secure = !!p.secure
  mailTestResult.value = null
}

async function testMail() {
  const to = (mailTestTo.value || mailForm.value.from || '').trim()
  if (!to) return toast.error('先填收件邮箱')
  if (!mailConfig.value?.configured && !mailForm.value.pass) {
    return toast.error('先保存配置再测试，或直接填写授权码/应用密码')
  }
  mailTesting.value = true
  mailTestResult.value = null
  try {
    const res = await api.post('/mail/test', { to })
    const r = res.data || {}
    if (r.ok) {
      mailTestResult.value = { ok: true, text: `✓ 已发送 ${(Number(r.latencyMs || 0) / 1000).toFixed(1)}s` }
      toast.success('测试邮件已发送')
    } else {
      mailTestResult.value = { ok: false, text: r.error || '发送失败' }
      toast.error(r.error || '发送失败')
    }
  } catch (e: any) {
    const msg = mailErrMsg(e, '发送失败')
    mailTestResult.value = { ok: false, text: msg }
    toast.error(msg)
  } finally {
    mailTesting.value = false
  }
}

async function saveMail() {
  if (!mailForm.value.host.trim()) return toast.error('请填写服务器地址')
  if (!mailForm.value.user.trim()) return toast.error('请填写账号')
  if (!mailForm.value.from.trim()) return toast.error('请填写发件人地址')
  if (!mailConfig.value?.configured && !mailForm.value.pass) {
    return toast.error('首次配置需要填写授权码/应用密码')
  }
  mailSaving.value = true
  try {
    const res = await api.put('/mail/config', {
      host: mailForm.value.host.trim(),
      port: Number(mailForm.value.port) || 587,
      secure: mailForm.value.secure,
      user: mailForm.value.user.trim(),
      pass: mailForm.value.pass || undefined,
      from: mailForm.value.from.trim(),
      fromName: (mailForm.value.fromName || '').trim()
    })
    applyMailConfig(res.data.config)
    const cfg = res.data.config || {}
    if (!mailTestTo.value) mailTestTo.value = cfg.from || ''
    toast.success('发件邮箱已保存')
  } catch (e: any) {
    toast.error(mailErrMsg(e, '保存失败'))
  } finally {
    mailSaving.value = false
  }
}

async function clearMail() {
  if (!await confirmUi('清除发件邮箱配置？清除后系统将无法发送任何邮件（注册验证、周报等）。')) return
  mailSaving.value = true
  try {
    const res = await api.delete('/mail/config')
    applyMailConfig(res.data.config)
    mailTestResult.value = null
    toast.success('已清除发件邮箱配置')
  } catch (e: any) {
    toast.error(mailErrMsg(e, '清除失败'))
  } finally {
    mailSaving.value = false
  }
}

onMounted(loadMail)
</script>

<template>
  <div class="space-y-4 max-w-3xl">
    <!-- 班级 -->
    <div class="bg-white rounded-2xl p-5 shadow-sm">
      <h2 class="font-bold mb-3">班级</h2>
      <div class="space-y-2 mb-4">
        <div v-for="c in classes" :key="c.id"
             class="flex items-center gap-3 border rounded-xl px-3 py-2"
             :class="c.id === currentClassId ? 'border-indigo-300 bg-indigo-50/40' : 'border-slate-100'">
          <span class="flex-1 text-sm font-medium text-slate-700">{{ c.name }}</span>
          <span v-if="c.id === currentClassId" class="text-xs text-indigo-500">当前</span>
          <button @click="selectClass(c.id)" v-if="c.id !== currentClassId" class="text-xs px-2 py-1 rounded bg-slate-100 text-slate-600">切换</button>
        </div>
      </div>

      <div class="flex flex-wrap gap-2">
        <input v-model="newClassName" placeholder="新班级名" class="border rounded-lg px-3 py-2 text-sm w-40" />
        <button @click="createClass" :disabled="busy" class="px-3 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40">新建班级</button>
        <button v-if="currentClass" @click="renaming = !renaming; renameValue = currentClass.name"
                class="px-3 py-2 rounded-lg text-sm bg-slate-100 text-slate-600">重命名当前班级</button>
      </div>
      <div v-if="renaming" class="flex gap-2 mt-2">
        <input v-model="renameValue" class="border rounded-lg px-3 py-2 text-sm flex-1" />
        <button @click="renameClass" :disabled="busy" class="px-3 py-2 rounded-lg text-sm bg-emerald-500 text-white">保存</button>
        <button @click="renaming = false" class="px-3 py-2 rounded-lg text-sm bg-slate-100">取消</button>
      </div>
    </div>

    <!-- 数据 -->
    <div v-if="!isGuest" class="bg-white rounded-2xl p-5 shadow-sm">
      <h2 class="font-bold mb-1">数据备份与恢复</h2>
      <p class="text-xs text-slate-400 mb-3">系统每天凌晨 3:10 自动备份到服务器（保留 14 份）。这里可以随时手动导出一份存到自己电脑。</p>
      <div class="flex flex-wrap gap-2">
        <button @click="exportBackup" class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white">导出备份（JSON）</button>
        <button @click="importFile?.click()" class="px-4 py-2 rounded-lg text-sm bg-slate-100 text-slate-600">从备份恢复</button>
        <input ref="importFile" type="file" accept=".json" class="hidden" @change="onRestoreFile" />
      </div>
    </div>


    <!-- AI 画像（可选，游客不显示） -->
    <div v-if="!isGuest" class="bg-white rounded-2xl p-5 shadow-sm">
      <div class="flex flex-wrap items-center gap-2 mb-1">
        <h2 class="font-bold">AI 画像（可选）</h2>
        <span v-if="aiConfig?.configured" class="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-600">
          已启用 · {{ aiConfig.source === 'env' ? '部署环境变量' : '后台配置' }}
        </span>
        <span v-else class="text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">未启用（使用本地可解释画像）</span>
        <button v-if="aiConfig?.configured && aiConfig?.editable" @click="clearAI"
                class="ml-auto text-xs text-slate-400 hover:text-red-500">停用</button>
      </div>
      <p class="text-xs text-slate-400 mb-3">
        配好之后，「学生档案」页的 AI 画像会由大模型润色；不配也能用（本地事实拼装，零成本）。
        只上传脱敏后的事实清单，<b>姓名替换成编号，生日/家长联系方式/家庭要点/健康心理永不发送</b>。
      </p>

      <div v-if="aiConfig?.source === 'env'" class="text-xs bg-amber-50 text-amber-700 rounded-xl px-3 py-2 mb-3">
        当前由部署环境变量指定（AI_BASE_URL / AI_API_KEY / AI_MODEL），后台修改不生效。
      </div>

      <div v-if="!aiLoading" class="space-y-3">
        <div>
          <div class="text-xs text-slate-500 mb-1.5">选一个免费服务商（国内直连，免绑卡）</div>
          <div class="flex flex-wrap gap-1.5">
            <button v-for="p in aiPresets" :key="p.id" @click="pickPreset(p)"
                    :disabled="aiConfig?.source === 'env'"
                    class="px-2.5 py-1 rounded-lg text-xs border disabled:opacity-40"
                    :class="aiForm.provider === p.id ? 'border-indigo-400 bg-indigo-50 text-indigo-600' : 'border-slate-200 text-slate-600 hover:border-slate-300'">
              {{ p.name }}
            </button>
          </div>
          <p v-if="aiForm.provider" class="text-[11px] text-slate-400 mt-1">
            {{ (aiPresets.find(p => p.id === aiForm.provider) || {}).note }}
            <a v-if="(aiPresets.find(p => p.id === aiForm.provider) || {}).signup"
               :href="(aiPresets.find(p => p.id === aiForm.provider) || {}).signup" target="_blank"
               class="text-indigo-500 underline ml-1">去注册 →</a>
          </p>
        </div>

        <div class="grid sm:grid-cols-2 gap-2">
          <label class="text-xs text-slate-500">
            服务地址（Base URL）
            <input v-model="aiForm.baseUrl" :disabled="aiConfig?.source === 'env'"
                   placeholder="https://open.bigmodel.cn/api/paas/v4"
                   class="mt-1 w-full border rounded-lg px-3 py-2 text-sm disabled:bg-slate-50" />
          </label>
          <label class="text-xs text-slate-500">
            模型名
            <input v-model="aiForm.model" :disabled="aiConfig?.source === 'env'"
                   placeholder="glm-4-flash"
                   class="mt-1 w-full border rounded-lg px-3 py-2 text-sm disabled:bg-slate-50" />
          </label>
        </div>

        <label class="text-xs text-slate-500 block">
          API Key
          <input v-model="aiForm.apiKey" type="password" :disabled="aiConfig?.source === 'env'"
                 :placeholder="aiConfig?.keyMasked ? '已保存：' + aiConfig.keyMasked + '（留空则不改）' : '粘贴你的 Key'"
                 class="mt-1 w-full border rounded-lg px-3 py-2 text-sm disabled:bg-slate-50" />
        </label>

        <div class="flex flex-wrap items-center gap-2">
          <button @click="testAI" :disabled="aiTesting || aiConfig?.source === 'env'"
                  class="px-3 py-2 rounded-lg text-sm bg-slate-100 text-slate-700 disabled:opacity-40">
            {{ aiTesting ? '测试中…' : '测试连接' }}
          </button>
          <button @click="saveAI" :disabled="aiSaving || aiConfig?.source === 'env'"
                  class="px-3 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40">
            {{ aiSaving ? '保存中…' : '保存' }}
          </button>
          <span v-if="aiTestResult" class="text-xs"
                :class="aiTestResult.ok ? 'text-emerald-600' : 'text-red-500'">
            {{ aiTestResult.ok ? `✓ 连接正常 ${aiTestResult.latencyMs}ms · ${aiTestResult.model || ''}` : aiTestResult.error }}
          </span>
        </div>

        <div class="text-[11px] text-slate-400 bg-slate-50 rounded-xl px-3 py-2 leading-relaxed">
          <b>班主任 1 分钟上手</b>：① 点上面的「智谱 GLM」→ 去注册（手机号即可，免绑卡）
          ② 控制台复制 API Key ③ 粘到上面 → 测试连接 → 保存。
          免费额度用完或限流时，系统会自动回退到本地画像，不会报错。
        </div>
      </div>
      <div v-else class="text-xs text-slate-400">加载中…</div>
    </div>

    <!-- 危险区 -->
    <div v-if="!isGuest" class="bg-white rounded-2xl p-5 shadow-sm border border-red-100">
      <h2 class="font-bold text-red-600 mb-1">危险操作</h2>
      <p class="text-xs text-slate-400 mb-3">这两个操作不可撤销（服务器会留快照，但需要找管理员恢复）。</p>
      <div class="flex flex-wrap gap-2">
        <button @click="clearStudents" :disabled="busy"
                class="px-4 py-2 rounded-lg text-sm bg-amber-500 text-white disabled:opacity-40">清空本班学生（保留班级）</button>
        <button @click="removeClass" :disabled="busy"
                class="px-4 py-2 rounded-lg text-sm bg-red-500 text-white disabled:opacity-40">删除整个班级</button>
      </div>
    </div>

    <!-- 关于 -->
    <div class="bg-white rounded-2xl p-5 shadow-sm">
      <h2 class="font-bold mb-2">关于</h2>
      <ul class="text-sm text-slate-500 space-y-1">
        <li>· 数据全部保存在家里这台服务器上，不上传任何第三方，无广告、无注册。</li>
        <li>· 教室大屏用同一份数据：<code class="text-xs bg-slate-100 px-1 rounded">/pet-garden/</code></li>
        <li>· 家长周报链接 7 天自动失效，只显示单个孩子。</li>
      </ul>
    </div>

    <!-- 发件邮箱（SMTP，游客不显示） -->
    <div v-if="!isGuest" class="bg-white rounded-2xl p-5 shadow-sm">
      <div class="flex flex-wrap items-center gap-2 mb-1">
        <h2 class="font-bold">发件邮箱（SMTP）</h2>
        <span v-if="mailConfig?.configured" class="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-600">
          已配置 · {{ mailConfig.from }}
        </span>
        <span v-else class="text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">未配置</span>
        <button v-if="mailConfig?.configured" @click="clearMail" :disabled="mailSaving"
                class="ml-auto text-xs text-slate-400 hover:text-red-500 disabled:opacity-40">清除配置</button>
      </div>
      <p class="text-xs text-slate-400 mb-3">
        系统用它发送注册验证、家长周报等邮件。只保存在这台服务器上，不会外传。
      </p>

      <div class="text-[11px] bg-amber-50 text-amber-700 rounded-xl px-3 py-2 mb-3 leading-relaxed">
        <b>密码不是邮箱登录密码</b>：Outlook 需要「应用密码」；QQ / 163 需要「授权码」
        （先在邮箱网页版设置里开启 SMTP 服务，再生成授权码）。
      </div>

      <!-- 非管理员 -->
      <div v-if="mailForbidden" class="text-xs bg-slate-50 text-slate-500 rounded-xl px-3 py-2">
        仅管理员可访问（请用管理员账号登录）——当前账号只能查看其它设置。
      </div>

      <div v-else-if="mailLoading" class="text-xs text-slate-400">加载中…</div>

      <div v-else class="space-y-3">
        <!-- 服务商预设 -->
        <div>
          <div class="text-xs text-slate-500 mb-1.5">常用服务商（点一下自动填服务器/端口/加密）</div>
          <div class="flex flex-wrap gap-1.5">
            <button v-for="p in mailPresets" :key="p.id" @click="pickMailPreset(p)"
                    class="px-2.5 py-1 rounded-lg text-xs border"
                    :class="mailForm.host === p.host ? 'border-indigo-400 bg-indigo-50 text-indigo-600' : 'border-slate-200 text-slate-600 hover:border-slate-300'">
              {{ p.name }}
            </button>
          </div>
          <p v-if="mailPresetNote" class="text-[11px] text-slate-400 mt-1 leading-relaxed">
            {{ mailPresetNote.note }}
            <a v-if="mailPresetNote.signup" :href="mailPresetNote.signup" target="_blank"
               class="text-indigo-500 underline ml-1">去设置 →</a>
          </p>
        </div>

        <!-- 表单 -->
        <div class="grid sm:grid-cols-2 gap-2">
          <label class="text-xs text-slate-500">
            服务器地址
            <input v-model="mailForm.host" placeholder="smtp.qq.com"
                   class="mt-1 w-full border rounded-lg px-3 py-2 text-sm" />
          </label>
          <label class="text-xs text-slate-500">
            端口
            <input v-model.number="mailForm.port" type="number" placeholder="587"
                   class="mt-1 w-full border rounded-lg px-3 py-2 text-sm" />
          </label>
          <label class="text-xs text-slate-500">
            账号（完整邮箱）
            <input v-model="mailForm.user" placeholder="name@qq.com"
                   class="mt-1 w-full border rounded-lg px-3 py-2 text-sm" />
          </label>
          <label class="text-xs text-slate-500">
            授权码 / 应用密码
            <input v-model="mailForm.pass" type="password" autocomplete="new-password"
                   :placeholder="mailConfig?.passMasked ? '已保存 ' + mailConfig.passMasked + '（留空不修改）' : '粘贴授权码 / 应用密码'"
                   class="mt-1 w-full border rounded-lg px-3 py-2 text-sm" />
          </label>
          <label class="text-xs text-slate-500">
            发件人地址
            <input v-model="mailForm.from" placeholder="name@qq.com"
                   class="mt-1 w-full border rounded-lg px-3 py-2 text-sm" />
          </label>
          <label class="text-xs text-slate-500">
            发件人名称
            <input v-model="mailForm.fromName" placeholder="班级管理平台"
                   class="mt-1 w-full border rounded-lg px-3 py-2 text-sm" />
          </label>
        </div>

        <!-- 加密开关 -->
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" @click="mailForm.secure = !mailForm.secure"
                  class="px-3 py-1.5 rounded-lg text-xs border"
                  :class="mailForm.secure ? 'border-indigo-400 bg-indigo-50 text-indigo-600' : 'border-slate-200 text-slate-500'">
            SSL 加密：{{ mailForm.secure ? '开' : '关' }}
          </button>
          <span class="text-[11px] text-slate-400">465 端口一般开 SSL；587 端口一般关（STARTTLS 自动升级）</span>
        </div>

        <!-- 测试发送 -->
        <div class="flex flex-wrap items-center gap-2">
          <input v-model="mailTestTo" placeholder="收件邮箱（默认发件人）"
                 class="border rounded-lg px-3 py-2 text-sm w-56" />
          <button @click="testMail" :disabled="mailTesting"
                  class="px-3 py-2 rounded-lg text-sm bg-slate-100 text-slate-700 disabled:opacity-40">
            {{ mailTesting ? '发送中…' : '测试发送' }}
          </button>
          <span v-if="mailTestResult" class="text-xs"
                :class="mailTestResult.ok ? 'text-emerald-600' : 'text-red-500'">
            {{ mailTestResult.text }}
          </span>
        </div>

        <!-- 操作 -->
        <div class="flex flex-wrap items-center gap-2">
          <button @click="saveMail" :disabled="mailSaving"
                  class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40">
            {{ mailSaving ? '保存中…' : '保存' }}
          </button>
          <span class="text-[11px] text-slate-400">保存后再点「测试发送」验证一次最稳。</span>
        </div>
      </div>
    </div>
  </div>
</template>
