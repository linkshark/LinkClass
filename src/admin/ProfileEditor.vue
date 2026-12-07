<script setup lang="ts">
// 档案编辑弹窗：按字段红绿灯分层（🟢 正常 / 🟡 默认打码）
// 黄灯字段只存在本地表单，保存时随档案一起落库；AI 提示词永不引用（见设计方案 §5.0）。
import { ref, computed, watch } from 'vue'
import { useAdmin } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  studentId: string
  studentName?: string
  profile?: Record<string, any> | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'saved', profile: Record<string, any>): void
}>()

const { api } = useAdmin()
const toast = useToast()

const busy = ref(false)
const err = ref('')

// 黄灯字段是否已展开（默认打码）
const reveal = ref<Record<string, boolean>>({ birthDate: false, parentContact: false, familyNote: false })

interface FormState {
  gender: string
  nickname: string
  birthDate: string
  strengths: string
  interests: string
  seatNote: string
  familyNote: string
  parentContact: string
  healthFlag: boolean
  psychFlag: boolean
  notes: string
  personality: string
  oneLiner: string
}

function pickStr(o: Record<string, any> | null | undefined, keys: string[]): string {
  if (!o) return ''
  for (let i = 0; i < keys.length; i++) {
    const v = o[keys[i]]
    if (v !== undefined && v !== null && v !== '') return String(v)
  }
  return ''
}

function pickFlag(o: Record<string, any> | null | undefined, keys: string[]): boolean {
  if (!o) return false
  for (let i = 0; i < keys.length; i++) {
    const v = o[keys[i]]
    if (v !== undefined && v !== null) return !!v && v !== 0 && v !== '0'
  }
  return false
}

function fromProfile(p: Record<string, any> | null | undefined): FormState {
  return {
    gender: pickStr(p, ['gender']),
    nickname: pickStr(p, ['nickname']),
    birthDate: pickStr(p, ['birthDate', 'birth_date']),
    strengths: pickStr(p, ['strengths']),
    interests: pickStr(p, ['interests']),
    seatNote: pickStr(p, ['seatNote', 'seat_note']),
    familyNote: pickStr(p, ['familyNote', 'family_note']),
    parentContact: pickStr(p, ['parentContact', 'parent_contact']),
    healthFlag: pickFlag(p, ['healthFlag', 'health_flag']),
    psychFlag: pickFlag(p, ['psychFlag', 'psych_flag']),
    notes: pickStr(p, ['notes']),
    personality: pickStr(p, ['personality']),
    oneLiner: pickStr(p, ['oneLiner', 'one_liner'])
  }
}

const form = ref<FormState>(fromProfile(props.profile))

// 弹窗复用时（切换学生）重置表单
watch(() => props.profile, (p) => { form.value = fromProfile(p) })

const title = computed(() => (props.studentName ? props.studentName + ' · 档案' : '学生档案'))

function mask(text: string, keep = 2): string {
  if (!text) return '未填写'
  if (text.length <= keep) return '····'
  return text.slice(0, keep) + '····'
}

function toggleReveal(k: string) {
  reveal.value[k] = !reveal.value[k]
}

function onOverlay() {
  if (!busy.value) emit('close')
}

async function save() {
  if (busy.value) return
  if (!props.studentId) {
    toast.error('缺少学生 ID')
    return
  }
  busy.value = true
  err.value = ''
  const payload = {
    gender: form.value.gender || null,
    nickname: form.value.nickname || null,
    birthDate: form.value.birthDate || null,
    strengths: form.value.strengths || null,
    interests: form.value.interests || null,
    seatNote: form.value.seatNote || null,
    familyNote: form.value.familyNote || null,
    parentContact: form.value.parentContact || null,
    healthFlag: form.value.healthFlag ? 1 : 0,
    psychFlag: form.value.psychFlag ? 1 : 0,
    notes: form.value.notes || null,
    personality: form.value.personality || null,
    oneLiner: form.value.oneLiner || null
  }
  try {
    const res = await api.put('/profile/' + props.studentId, payload)
    toast.success('档案已保存')
    const saved = (res && res.data && (res.data.profile || res.data)) || payload
    emit('saved', saved)
    emit('close')
  } catch (e: any) {
    const msg = (e && e.response && e.response.data && e.response.data.error) || '保存失败，请重试'
    err.value = String(msg)
    toast.error(String(msg))
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="fixed inset-0 bg-black/40 z-50 flex items-start justify-center p-4 overflow-auto" @click.self="onOverlay">
    <div class="bg-white rounded-2xl w-full max-w-2xl my-8 shadow-xl">
      <!-- 头部 -->
      <div class="flex items-center justify-between px-5 py-4 border-b border-slate-100">
        <div>
          <h3 class="font-bold text-slate-800">{{ title }}</h3>
          <p class="text-[11px] text-slate-400 mt-0.5">🟢 常规字段教师可见 · 🟡 敏感字段默认打码，永不进 AI 提示词</p>
        </div>
        <button class="text-slate-400 hover:text-slate-600 text-xl leading-none px-1" :disabled="busy" @click="onOverlay">×</button>
      </div>

      <div class="px-5 py-4 space-y-4 max-h-[70vh] overflow-auto">
        <!-- 🟢 基础信息 -->
        <section>
          <h4 class="text-xs font-bold text-slate-500 mb-2 flex items-center gap-1"><span>🟢</span> 基础信息</h4>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label class="block">
              <span class="text-[11px] text-slate-400">性别</span>
              <select v-model="form.gender" class="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white">
                <option value="">未填写</option>
                <option value="M">男</option>
                <option value="F">女</option>
              </select>
            </label>
            <label class="block">
              <span class="text-[11px] text-slate-400">小名 / 英文名</span>
              <input v-model="form.nickname" maxlength="30" placeholder="老师叫得出口的称呼"
                     class="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" />
            </label>
            <label class="block sm:col-span-2">
              <span class="text-[11px] text-slate-400">闪光点（观察到的小优点）</span>
              <textarea v-model="form.strengths" rows="2" maxlength="300" placeholder="例：主动帮同学捡文具；跳绳很厉害"
                        class="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"></textarea>
            </label>
            <label class="block sm:col-span-2">
              <span class="text-[11px] text-slate-400">兴趣爱好（因材施教素材）</span>
              <textarea v-model="form.interests" rows="2" maxlength="300" placeholder="例：喜欢画画、折纸、恐龙"
                        class="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"></textarea>
            </label>
            <label class="block sm:col-span-2">
              <span class="text-[11px] text-slate-400">性格特点（老师手填，最多 200 字，AI 画像会参考）</span>
              <textarea v-model="form.personality" rows="2" maxlength="200"
                        placeholder="例：开朗、愿意帮同学，但注意力和耐心还需要练习"
                        class="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"></textarea>
              <span class="text-[10px] text-slate-300">AI 只会引用这句话，不会据此推测其它性格或家庭情况</span>
            </label>
            <label class="block sm:col-span-2">
              <span class="text-[11px] text-slate-400">一句话点评（最多 60 字，会显示在学生全息视图头部）</span>
              <input v-model="form.oneLiner" maxlength="60" placeholder="例：热心的小管家"
                     class="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" />
            </label>
            <label class="block sm:col-span-2">
              <span class="text-[11px] text-slate-400">座位 / 视力 / 听力等安排备注</span>
              <textarea v-model="form.seatNote" rows="2" maxlength="300" placeholder="例：近视，建议前三排；听力需坐左侧"
                        class="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"></textarea>
            </label>
          </div>
        </section>

        <!-- 🔴 开关（只存开关不存内容） -->
        <section>
          <h4 class="text-xs font-bold text-slate-500 mb-2 flex items-center gap-1"><span>🔴</span> 留意标记（只存开关，不存内容）</h4>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label class="flex items-start gap-2 rounded-lg border border-slate-100 px-3 py-2 cursor-pointer">
              <input v-model="form.healthFlag" type="checkbox" class="mt-0.5" />
              <span>
                <span class="text-sm text-slate-700">有需要留意的健康事项</span>
                <span class="block text-[11px] text-slate-400">具体内容留在学校医务档案，本系统仅作提醒</span>
              </span>
            </label>
            <label class="flex items-start gap-2 rounded-lg border border-slate-100 px-3 py-2 cursor-pointer">
              <input v-model="form.psychFlag" type="checkbox" class="mt-0.5" />
              <span>
                <span class="text-sm text-slate-700">正在心理关注跟进中</span>
                <span class="block text-[11px] text-slate-400">不存诊断信息；仅提醒老师多留意</span>
              </span>
            </label>
          </div>
        </section>

        <!-- 🟡 黄灯字段：默认打码 -->
        <section>
          <h4 class="text-xs font-bold text-slate-500 mb-2 flex items-center gap-1"><span>🟡</span> 敏感信息（默认打码）</h4>
          <div class="space-y-3">
            <!-- 生日 -->
            <div class="block">
              <div class="flex items-center justify-between">
                <span class="text-[11px] text-slate-400">生日</span>
                <button type="button" class="text-[11px] text-indigo-500" @click="toggleReveal('birthDate')">
                  {{ reveal.birthDate ? '隐藏' : '显示' }}
                </button>
              </div>
              <input v-if="reveal.birthDate" v-model="form.birthDate" type="date"
                     class="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" />
              <div v-else class="mt-1 w-full border border-slate-100 bg-slate-50 rounded-lg px-3 py-2 text-sm text-slate-400 select-none">
                {{ mask(form.birthDate) }}
              </div>
            </div>

            <!-- 家长联系方式 -->
            <div class="block">
              <div class="flex items-center justify-between">
                <span class="text-[11px] text-slate-400">家长联系方式</span>
                <button type="button" class="text-[11px] text-indigo-500" @click="toggleReveal('parentContact')">
                  {{ reveal.parentContact ? '隐藏' : '显示' }}
                </button>
              </div>
              <input v-if="reveal.parentContact" v-model="form.parentContact" maxlength="60" placeholder="例：妈妈 138****"
                     class="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" />
              <div v-else class="mt-1 w-full border border-slate-100 bg-slate-50 rounded-lg px-3 py-2 text-sm text-slate-400 select-none">
                {{ mask(form.parentContact, 3) }}
              </div>
            </div>

            <!-- 家庭沟通要点 -->
            <div class="block">
              <div class="flex items-center justify-between">
                <span class="text-[11px] text-slate-400">家庭沟通要点</span>
                <button type="button" class="text-[11px] text-indigo-500" @click="toggleReveal('familyNote')">
                  {{ reveal.familyNote ? '隐藏' : '显示' }}
                </button>
              </div>
              <textarea v-if="reveal.familyNote" v-model="form.familyNote" rows="2" maxlength="300"
                        placeholder="只记沟通要点，不记敏感细节"
                        class="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"></textarea>
              <div v-else class="mt-1 w-full border border-slate-100 bg-slate-50 rounded-lg px-3 py-2 text-sm text-slate-400 select-none">
                {{ mask(form.familyNote) }}
              </div>
            </div>
          </div>
        </section>

        <!-- 其他备注 -->
        <section>
          <label class="block">
            <span class="text-[11px] text-slate-400">其他备注</span>
            <textarea v-model="form.notes" rows="2" maxlength="500" placeholder="任何想留给自己的话"
                      class="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"></textarea>
          </label>
        </section>

        <p v-if="err" class="text-xs text-rose-500">{{ err }}</p>
      </div>

      <!-- 底部 -->
      <div class="flex items-center justify-end gap-2 px-5 py-3 border-t border-slate-100">
        <button class="px-4 py-2 rounded-lg text-sm bg-slate-100 text-slate-600" :disabled="busy" @click="onOverlay">取消</button>
        <button class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40" :disabled="busy" @click="save">
          {{ busy ? '保存中…' : '保存档案' }}
        </button>
      </div>
    </div>
  </div>
</template>
