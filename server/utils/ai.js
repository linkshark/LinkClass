// AI 调用统一入口（2026-12-07）
// 目标：让班主任在自己后台点点鼠标就能用上 AI，而不是改环境变量、跑命令行。
//
// 配置优先级：环境变量（部署级）> settings 表（后台可视化配置）> 未配置
// 支持的"免费主力"：
//   · 智谱 GLM-4-Flash / GLM-4.7-Flash —— 永久免费、免绑卡、国内直连、OpenAI 兼容
//   · 硅基流动 SiliconFlow —— 新用户 2000 万 Token，聚合多模型
//   · 阿里云百炼 DashScope 兼容模式 —— 新户每模型 100 万 Token（90 天）
//   · ModelScope 魔搭 —— 每日免费额度
//   · 本地 Ollama（Mac/PC 上跑 qwen2.5:3b 之类）—— 零费用、数据不出门
// 安全边界：只传脱敏后的事实清单；生日/家长联系方式/家庭要点/健康心理永不进入提示词。
import { db } from '../db.js'

export const PRESETS = [
  {
    id: 'zhipu',
    name: '智谱 GLM（推荐·永久免费）',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    note: '国内直连、免绑卡；GLM-4-Flash / GLM-4.7-Flash 官方标价免费，限流 30 并发',
    signup: 'https://open.bigmodel.cn/',
    free: true
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    note: '新用户送 2000 万 Token；一个 Key 调多家开源模型',
    signup: 'https://cloud.siliconflow.cn/',
    free: true
  },
  {
    id: 'dashscope',
    name: '阿里云百炼（通义千问）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-turbo',
    note: '新用户每模型约 100 万 Token、90 天有效；需阿里云实名',
    signup: 'https://bailian.console.aliyun.com/',
    free: true
  },
  {
    id: 'modelscope',
    name: '魔搭 ModelScope',
    baseUrl: 'https://api-inference.modelscope.cn/v1',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    note: '每日免费推理额度；需魔搭账号绑阿里云',
    signup: 'https://modelscope.cn/',
    free: true
  },
  {
    id: 'ollama',
    name: '本地 Ollama（零费用·数据不出门）',
    baseUrl: 'http://192.168.1.100:11434/v1',
    model: 'qwen2.5:3b',
    note: '在你自己电脑跑模型；把 baseUrl 改成那台机器的地址即可',
    signup: 'https://ollama.com/',
    free: true
  },
  {
    id: 'custom',
    name: '自定义（任意 OpenAI 兼容）',
    baseUrl: '',
    model: '',
    note: '兼容 /chat/completions 的任何服务都能填',
    signup: '',
    free: false
  }
]

const KEYS = {
  base_url: 'ai_base_url',
  api_key: 'ai_api_key',
  model: 'ai_model',
  provider: 'ai_provider'
}

function readSetting(key) {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
    return row ? String(row.value) : ''
  } catch {
    return ''
  }
}

function writeSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value)
}

/** 当前生效配置；source 标明来自 env / db / none */
export function resolveAIConfig() {
  const envBase = String(process.env.AI_BASE_URL || '').trim()
  const envKey = String(process.env.AI_API_KEY || '').trim()
  const envModel = String(process.env.AI_MODEL || '').trim()

  const envReady = !!(envBase && envKey)
  const dbBase = readSetting(KEYS.base_url).trim()
  const dbKey = readSetting(KEYS.api_key).trim()
  const dbModel = readSetting(KEYS.model).trim()
  const dbProvider = readSetting(KEYS.provider).trim()

  if (envReady) {
    return {
      configured: true,
      source: 'env',
      baseUrl: envBase.replace(/\/+$/, ''),
      apiKey: envKey,
      model: envModel || 'glm-4-flash',
      provider: 'env'
    }
  }
  if (dbBase && dbKey) {
    return {
      configured: true,
      source: 'db',
      baseUrl: dbBase.replace(/\/+$/, ''),
      apiKey: dbKey,
      model: dbModel || 'glm-4-flash',
      provider: dbProvider || 'custom'
    }
  }
  return { configured: false, source: 'none', baseUrl: '', apiKey: '', model: '', provider: dbProvider || '' }
}

/** 给前端看的安全视图：永不返回完整 key */
export function publicAIConfig() {
  const cfg = resolveAIConfig()
  return {
    configured: cfg.configured,
    source: cfg.source,
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    keyMasked: cfg.apiKey ? maskKey(cfg.apiKey) : '',
    // 后台可编辑的是 db 层；env 存在时说明被部署配置覆盖
    editable: cfg.source !== 'env'
  }
}

export function maskKey(key) {
  const k = String(key || '')
  if (!k) return ''
  if (k.length <= 8) return '****'
  return k.slice(0, 4) + '****' + k.slice(-4)
}

export function saveAIConfig({ baseUrl, apiKey, model, provider }) {
  if (baseUrl !== undefined) writeSetting(KEYS.base_url, String(baseUrl || '').trim())
  if (model !== undefined) writeSetting(KEYS.model, String(model || '').trim())
  if (provider !== undefined) writeSetting(KEYS.provider, String(provider || '').trim())
  // key 只在传了非空值时覆盖，避免"保存其他字段时把 key 清空"
  if (apiKey !== undefined && String(apiKey || '').trim()) {
    writeSetting(KEYS.api_key, String(apiKey).trim())
  }
  return resolveAIConfig()
}

export function clearAIConfig() {
  for (const k of Object.values(KEYS)) {
    try {
      db.prepare('DELETE FROM settings WHERE key = ?').run(k)
    } catch {
      /* 忽略 */
    }
  }
}

const TIMEOUT_MS = 20000

/**
 * 调 OpenAI 兼容端点。返回 { ok, content, model, latencyMs, status, error }
 * 不抛异常，方便上层统一降级到本地画像。
 */
export async function chatCompletion({ system, user, temperature = 0.4, maxTokens = 800, timeoutMs = TIMEOUT_MS, cfg }) {
  const conf = cfg || resolveAIConfig()
  if (!conf.configured) {
    return { ok: false, reason: 'not_configured', error: '未配置 AI 服务' }
  }
  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    // Ollama 的 OpenAI 兼容层也接受 /v1/chat/completions；部分服务 baseUrl 已经带 /v1
    const url = `${conf.baseUrl.replace(/\/+$/, '')}/chat/completions`
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${conf.apiKey}`
      },
      body: JSON.stringify({
        model: conf.model,
        temperature,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user }
        ]
      }),
      signal: controller.signal
    })
    const latencyMs = Date.now() - started

    if (!resp.ok) {
      let detail = ''
      try {
        const body = await resp.json()
        detail = body?.error?.message || body?.message || ''
      } catch {
        /* 忽略 */
      }
      return {
        ok: false,
        reason: 'http_' + resp.status,
        status: resp.status,
        latencyMs,
        error: explainHTTP(resp.status, detail),
        detail
      }
    }

    // 有些网络/网关会返回 200 + 纯文本（实测 GitHub Models 在国内被伪造成 "OK"）
    const ctype = String(resp.headers.get('content-type') || '')
    if (!/json/i.test(ctype)) {
      let raw = ''
      try { raw = (await resp.text()).slice(0, 60) } catch { /* 忽略 */ }
      return {
        ok: false,
        reason: 'not_json',
        latencyMs,
        error: `服务地址返回的不是 AI 接口数据（${ctype || '未知类型'}：${raw || '空'}）。多半是地址填错，或该域名在当前网络被拦截——建议换成国内的智谱 GLM`
      }
    }
    const data = await resp.json()
    const content = data?.choices?.[0]?.message?.content
    if (typeof content !== 'string' || !content.trim()) {
      return { ok: false, reason: 'empty', latencyMs, error: 'AI 返回内容为空' }
    }
    return { ok: true, content: content.trim(), model: data?.model || conf.model, latencyMs }
  } catch (error) {
    const latencyMs = Date.now() - started
    const aborted = error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')
    return {
      ok: false,
      reason: aborted ? 'timeout' : 'network',
      latencyMs,
      error: aborted
        ? `AI 服务超过 ${Math.round(timeoutMs / 1000)} 秒没有响应（国内网络偶发，可稍后重试）`
        : `连不上 AI 服务：请检查服务地址是否可访问（常见原因：地址写错、内网 Ollama 没开、公司网络限制）。原始信息：${error && error.message ? error.message : '网络错误'}`
    }
  } finally {
    clearTimeout(timer)
  }
}

/** 把 HTTP 错误翻译成班主任能看懂的话 */
export function explainHTTP(status, detail) {
  const d = String(detail || '')
  if (status === 401 || status === 403) {
    return '密钥不对或没有权限：请检查 API Key 是否复制完整（注意前后空格）'
  }
  if (status === 429) {
    return '调用太频繁/免费额度用完了：等一会儿再试，或换一个模型'
  }
  if (status === 404) {
    return '找不到这个模型：模型名可能写错了，或该账号没有这个模型的权限'
  }
  if (status === 400) {
    return d ? `请求被拒绝：${d}` : '请求被拒绝（可能是模型名或参数不对）'
  }
  if (status >= 500) {
    return 'AI 服务端出错了（不是你的问题），稍后重试'
  }
  return `AI 服务返回 ${status}${d ? '：' + d : ''}`
}

/** 连通性自检：最小一次对话，验证 baseUrl + key + model 三者都对 */
export async function testConnection(cfgOverride) {
  const result = await chatCompletion({
    system: '你是连接测试助手，只回复两个字：正常。',
    user: '请回复：正常',
    temperature: 0,
    maxTokens: 20,
    timeoutMs: 15000,
    cfg: cfgOverride
  })
  return result
}
