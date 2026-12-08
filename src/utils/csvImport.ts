// 学生名单 CSV 导入的纯逻辑：编码识别 / 分隔符识别 / 表头跳过 / 逐行状态判定
// 参考 classroomio 的「上传 → 核对 → 确认」与 imPress 的编码规则（UTF-8、容忍 BOM、其它编码提示）
// 注意：本文件不依赖 DOM，可单测；兼容 Chromium 60-80（不用 replaceAll / structuredClone / Array.at）

export type RowStatus = 'ok' | 'empty' | 'tooLong' | 'dupInFile' | 'dupExisting'

export interface ParsedRow {
  line: number // 原文件行号（1 基）
  name: string
  studentNo: string
  status: RowStatus
  message?: string
}

/** 姓名最长允许的字数（按 Unicode 字符数算，不按 UTF-16 码元） */
export const NAME_MAX_LENGTH = 20
/** 单文件行数提示阈值（超过只提示，不截断） */
export const MAX_ROWS_HINT = 1000

const BOM = '\uFEFF'

function stripBom(text: string): string {
  return text.charAt(0) === BOM ? text.slice(1) : text
}

/**
 * 解码上传文件：先按 UTF-8 解码，出现替换字符（\uFFFD）说明不是 UTF-8，改用 GBK 重试。
 * 去掉 BOM。返回纯文本与命中的编码，供界面显示「UTF-8 / GBK」。
 */
export function decodeFileBuffer(buf: ArrayBuffer): { text: string; encoding: 'utf-8' | 'gbk' } {
  const bytes = new Uint8Array(buf)
  if (!bytes.length) return { text: '', encoding: 'utf-8' }

  let utf8 = ''
  try {
    utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  } catch (e) {
    utf8 = ''
  }

  // 没有替换字符 → 认为就是 UTF-8（TextDecoder 默认会吃掉 UTF-8 BOM，这里再兜一次）
  if (utf8.indexOf('\uFFFD') === -1) {
    return { text: stripBom(utf8), encoding: 'utf-8' }
  }

  // 出现乱码 → 按 GBK 重试（浏览器与 Node 均内置 gbk 解码器）
  try {
    const gbk = new TextDecoder('gbk').decode(bytes)
    return { text: stripBom(gbk), encoding: 'gbk' }
  } catch (e) {
    return { text: stripBom(utf8), encoding: 'utf-8' }
  }
}

/** 统一比较键：去首尾空格 + 小写（姓名去重不区分大小写） */
function normalizeKey(name: string): string {
  return String(name == null ? '' : name).trim().toLowerCase()
}

/** 按 Unicode 字符数统计长度，避免 emoji / 生僻字被算成 2 */
function charLength(s: string): number {
  return Array.from(s).length
}

type Delimiter = 'tab' | 'comma' | 'semicolon' | 'space'

function countMatches(line: string, re: RegExp): number {
  const found = line.match(re)
  return found ? found.length : 0
}

/** 取首行出现次数最多的分隔符（逗号 / 制表符 / 分号 / 连续空格） */
function detectDelimiter(firstLine: string): Delimiter {
  const counts: { kind: Delimiter; n: number }[] = [
    { kind: 'tab', n: countMatches(firstLine, /\t/g) },
    { kind: 'comma', n: countMatches(firstLine, /,/g) },
    { kind: 'semicolon', n: countMatches(firstLine, /;/g) },
    { kind: 'space', n: countMatches(firstLine, /[ \u3000]{2,}/g) }
  ]
  let best: Delimiter = 'comma'
  let max = 0
  for (const c of counts) {
    if (c.n > max) {
      max = c.n
      best = c.kind
    }
  }
  return max > 0 ? best : 'comma'
}

/** 去掉字段两侧空白与包裹的英文双引号 */
function cleanField(field: string): string {
  let s = String(field == null ? '' : field).trim()
  if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') {
    s = s.slice(1, -1).trim()
  }
  return s
}

function splitByKind(line: string, kind: Delimiter): string[] {
  if (kind === 'tab') return line.split('\t')
  if (kind === 'semicolon') return line.split(';')
  if (kind === 'space') return line.split(/[ \u3000]{2,}/)
  return line.split(',')
}

/**
 * 切分一行。正常用识别出的分隔符；若该行没有这个分隔符但含其它明确分隔符，兜底切分，
 * 避免「表头是逗号、数据是制表符」这类混合文件整行塞进姓名。
 */
function splitLine(line: string, kind: Delimiter): string[] {
  let parts = splitByKind(line, kind)
  if (parts.length <= 1) {
    if (/\t/.test(line)) parts = line.split('\t')
    else if (/;/.test(line)) parts = line.split(';')
    else if (/,/.test(line)) parts = line.split(',')
    else if (/[ \u3000]{2,}/.test(line)) parts = line.split(/[ \u3000]{2,}/)
    else {
      // 最后兜底：「张三 001」这类单个空格分隔（仅当末段是纯数字，避免拆坏带空格的外文姓名）
      const m = /^(\S+)[ \u3000]+(\d+)$/.exec(line.trim())
      if (m) parts = [m[1], m[2]]
    }
  }
  return parts.map(cleanField)
}

/** 表头标签：整字段精确匹配才算，避免数据行「学生7」被误当表头 */
const HEADER_LABELS = [
  '姓名',
  '名字',
  '学生',
  '学生姓名',
  '学生名字',
  '学号',
  '学籍号',
  '编号',
  '序号',
  'name',
  'student',
  'student name',
  'student no',
  'studentname',
  'studentno',
  'no',
  'id'
]

function normalizeLabel(s: string): string {
  return String(s == null ? '' : s)
    .trim()
    .toLowerCase()
    .replace(/[\s:：.。,，;；、\-]+$/g, '')
}

/** 判断首行是否为表头：字段命中 姓名/名字/学生/学号/编号，或英文 name/student/no/id */
function isHeaderLine(fields: string[], raw: string): boolean {
  if (!raw.trim()) return false
  const first = normalizeLabel(fields[0] || '')
  if (first && HEADER_LABELS.indexOf(first) >= 0) return true
  // 多列表头，例如「1,姓名,学号」
  for (let i = 0; i < fields.length; i++) {
    const v = normalizeLabel(fields[i])
    if (v === '姓名' || v === '名字' || v === '学号' || v === '编号' || v === '学生姓名') return true
  }
  return false
}

function isAllDigits(s: string): boolean {
  return s.length > 0 && /^\d+$/.test(s)
}

/**
 * 批量判定姓名状态（文件内重名只标后面的行；与班级已有重名标 dupExisting）。
 * parseStudentCsv 与页面「编辑后重新校验」共用这一份规则，避免两处逻辑走样。
 */
export function classifyNames(
  names: string[],
  opts: { existingNames?: string[] } = {}
): { status: RowStatus; message: string }[] {
  const existing = new Set<string>()
  const given = opts.existingNames || []
  for (let i = 0; i < given.length; i++) {
    const key = normalizeKey(given[i])
    if (key) existing.add(key)
  }

  const seen = new Set<string>()
  const result: { status: RowStatus; message: string }[] = []
  for (let i = 0; i < names.length; i++) {
    const name = String(names[i] == null ? '' : names[i]).trim()
    const key = name ? normalizeKey(name) : ''
    let status: RowStatus = 'ok'
    let message = ''

    if (!name) {
      status = 'empty'
      message = '姓名为空'
    } else if (charLength(name) > NAME_MAX_LENGTH) {
      status = 'tooLong'
      message = `姓名超过 ${NAME_MAX_LENGTH} 字`
    } else if (key && seen.has(key)) {
      status = 'dupInFile'
      message = '文件内重名'
    } else if (key && existing.has(key)) {
      status = 'dupExisting'
      message = '班级中已存在'
    }

    if (key) seen.add(key)
    result.push({ status, message })
  }
  return result
}

/**
 * 解析学生名单文本。返回全部数据行（含非法行），行号保持原文件 1 基行号，
 * 首行表头会跳过（不计入返回值）。空白行按「空名」保留，仅去掉文末多余空行。
 */
export function parseStudentCsv(text: string, opts: { existingNames?: string[] } = {}): ParsedRow[] {
  const normalized = stripBom(String(text == null ? '' : text)).replace(/\r\n?/g, '\n')
  const rawLines = normalized.split('\n')

  // 文末空行（常见于文件尾换行）不算数据行
  while (rawLines.length > 0 && rawLines[rawLines.length - 1].trim() === '') rawLines.pop()
  if (rawLines.length === 0) return []

  // 首个非空行决定分隔符与是否有表头
  let firstIndex = -1
  for (let i = 0; i < rawLines.length; i++) {
    if (rawLines[i].trim() !== '') {
      firstIndex = i
      break
    }
  }
  if (firstIndex === -1) return []

  const delimiter = detectDelimiter(rawLines[firstIndex])
  const hasHeader = isHeaderLine(splitLine(rawLines[firstIndex], delimiter), rawLines[firstIndex])

  const picked: { line: number; name: string; studentNo: string }[] = []
  for (let i = firstIndex; i < rawLines.length; i++) {
    if (hasHeader && i === firstIndex) continue
    const fields = splitLine(rawLines[i], delimiter)
    let name = fields[0] || ''
    let studentNo = fields[1] || ''
    // 兼容「学号在前、姓名在后」的表格
    if (isAllDigits(name) && studentNo && !isAllDigits(studentNo)) {
      const tmp = name
      name = studentNo
      studentNo = tmp
    }
    picked.push({ line: i + 1, name, studentNo })
  }

  const classified = classifyNames(
    picked.map((p) => p.name),
    opts
  )

  const rows: ParsedRow[] = []
  for (let i = 0; i < picked.length; i++) {
    const c = classified[i]
    rows.push({
      line: picked[i].line,
      name: picked[i].name,
      studentNo: picked[i].studentNo,
      status: c.status,
      message: c.message || undefined
    })
  }
  return rows
}

/** 下载用的示例模板：带 BOM 的 UTF-8，Excel 打开不乱码 */
export function buildTemplateCsv(): string {
  const lines = ['姓名,学号', '张三,20240101', '李四,20240102']
  return BOM + lines.join('\r\n') + '\r\n'
}
