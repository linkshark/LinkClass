// csvImport 纯逻辑单测：编码（UTF-8 / GBK / BOM）、四种分隔符、表头跳过、四种非法状态、正常行
import { describe, it, expect } from 'vitest'
import {
  decodeFileBuffer,
  parseStudentCsv,
  buildTemplateCsv,
  classifyNames,
  NAME_MAX_LENGTH
} from './csvImport'

/** 把字节数组转成 ArrayBuffer（测试里构造「上传的文件内容」） */
function toBuffer(bytes: number[]): ArrayBuffer {
  const u = new Uint8Array(bytes.length)
  u.set(bytes)
  return u.buffer as ArrayBuffer
}

function utf8Buffer(text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text)
  return toBuffer(Array.from(encoded))
}

// GBK 字节：张三 = D5 C5 C8 FD，学号 = D1 A7 BA C5，李四 = C0 EE CB C4
const GBK_ZHANGSAN = [0xd5, 0xc5, 0xc8, 0xfd]

describe('decodeFileBuffer 编码识别', () => {
  it('UTF-8 正常解码', () => {
    const res = decodeFileBuffer(utf8Buffer('张三,001\n李四,002'))
    expect(res.encoding).toBe('utf-8')
    expect(res.text).toContain('张三')
    expect(res.text).toContain('李四')
  })

  it('UTF-8 带 BOM 时去掉 BOM', () => {
    const res = decodeFileBuffer(utf8Buffer('\uFEFF姓名,学号\n张三,001'))
    expect(res.encoding).toBe('utf-8')
    expect(res.text.charAt(0)).toBe('姓')
    expect(res.text.indexOf('\uFEFF')).toBe(-1)
  })

  it('GBK 文件自动识别为 gbk 且中文不乱码', () => {
    // "张三,001\n李四,002" 的 GBK 字节
    const bytes = GBK_ZHANGSAN.concat(
      [0x2c, 0x30, 0x30, 0x31, 0x0a],
      [0xc0, 0xee, 0xcb, 0xc4],
      [0x2c, 0x30, 0x30, 0x32]
    )
    const res = decodeFileBuffer(toBuffer(bytes))
    expect(res.encoding).toBe('gbk')
    expect(res.text).toBe('张三,001\n李四,002')
    expect(res.text.indexOf('\uFFFD')).toBe(-1)
  })

  it('空文件返回空串', () => {
    const res = decodeFileBuffer(new ArrayBuffer(0))
    expect(res.text).toBe('')
    expect(res.encoding).toBe('utf-8')
  })
})

describe('分隔符识别', () => {
  it('逗号', () => {
    const rows = parseStudentCsv('张三,001\n李四,002')
    expect(rows.map((r) => [r.name, r.studentNo])).toEqual([
      ['张三', '001'],
      ['李四', '002']
    ])
  })

  it('制表符（从 Excel 复制）', () => {
    const rows = parseStudentCsv('张三\t001\n李四\t002')
    expect(rows.map((r) => [r.name, r.studentNo])).toEqual([
      ['张三', '001'],
      ['李四', '002']
    ])
  })

  it('分号', () => {
    const rows = parseStudentCsv('张三;001\n李四;002')
    expect(rows.map((r) => [r.name, r.studentNo])).toEqual([
      ['张三', '001'],
      ['李四', '002']
    ])
  })

  it('连续空格', () => {
    const rows = parseStudentCsv('张三   001\n李四   002')
    expect(rows.map((r) => [r.name, r.studentNo])).toEqual([
      ['张三', '001'],
      ['李四', '002']
    ])
  })

  it('首行出现次数最多的分隔符胜出（表头逗号 + 数据制表符也能兜住）', () => {
    const rows = parseStudentCsv('姓名,学号\n张三\t001')
    expect(rows).toHaveLength(1)
    expect(rows[0].name).toBe('张三')
    expect(rows[0].studentNo).toBe('001')
  })
})

describe('表头跳过', () => {
  it('中文表头「姓名,学号」跳过且行号保持原文件 1 基', () => {
    const rows = parseStudentCsv('姓名,学号\n张三,001\n李四,002')
    expect(rows).toHaveLength(2)
    expect(rows[0].line).toBe(2)
    expect(rows[1].line).toBe(3)
  })

  it('「名字;编号」也能识别为表头', () => {
    const rows = parseStudentCsv('名字;编号\n张三;001')
    expect(rows).toHaveLength(1)
    expect(rows[0].name).toBe('张三')
  })

  it('英文表头 name,no 也能识别', () => {
    const rows = parseStudentCsv('name,no\nTom,001')
    expect(rows).toHaveLength(1)
    expect(rows[0].name).toBe('Tom')
  })

  it('首行不是表头时不跳过（Nora 含 no 字母但不是表头）', () => {
    const rows = parseStudentCsv('Nora,001\nTom,002')
    expect(rows).toHaveLength(2)
    expect(rows[0].name).toBe('Nora')
    expect(rows[0].status).toBe('ok')
  })

  it('「学生,编号」这类表头能识别，但数据行「学生7」不会被误判成表头', () => {
    const headerRows = parseStudentCsv('学生\t编号\n张三\t001')
    expect(headerRows).toHaveLength(1)
    expect(headerRows[0].name).toBe('张三')

    const dataRows = parseStudentCsv('学生7,2024007\n学生8,2024008')
    expect(dataRows).toHaveLength(2)
    expect(dataRows.map((r) => r.name)).toEqual(['学生7', '学生8'])
    expect(dataRows.map((r) => r.status)).toEqual(['ok', 'ok'])
  })
})

describe('逐行状态判定', () => {
  it('正常行（无表头、无学号）', () => {
    const rows = parseStudentCsv('张三\n李四,002')
    expect(rows[0]).toMatchObject({ line: 1, name: '张三', studentNo: '', status: 'ok' })
    expect(rows[1]).toMatchObject({ line: 2, name: '李四', studentNo: '002', status: 'ok' })
  })

  it('空名 → empty（含仅有学号的行）', () => {
    const rows = parseStudentCsv('张三,001\n,002')
    expect(rows[1].status).toBe('empty')
    expect(rows[1].name).toBe('')
    expect(rows[1].message).toBeTruthy()
  })

  it('超长 → tooLong（超过 20 字）', () => {
    const longName = '张'.repeat(NAME_MAX_LENGTH + 1)
    const rows = parseStudentCsv(`${longName},001`)
    expect(rows[0].status).toBe('tooLong')
  })

  it('刚好 20 字不算超长', () => {
    const name = '张'.repeat(NAME_MAX_LENGTH)
    const rows = parseStudentCsv(`${name},001`)
    expect(rows[0].status).toBe('ok')
  })

  it('文件内重名 → 只标后面的行（不区分大小写、去首尾空格）', () => {
    const rows = parseStudentCsv('张三,001\n 张三 ,002\n李四,003')
    expect(rows.map((r) => r.status)).toEqual(['ok', 'dupInFile', 'ok'])

    const en = parseStudentCsv('Tom,001\ntom ,002')
    expect(en.map((r) => r.status)).toEqual(['ok', 'dupInFile'])
  })

  it('与班级已有学生重名 → dupExisting（不区分大小写、去首尾空格）', () => {
    const rows = parseStudentCsv(' 张三 ,001\n李四,002', { existingNames: ['张三', 'Tom'] })
    expect(rows[0].status).toBe('dupExisting')

    const en = parseStudentCsv('Tom,001', { existingNames: ['tom'] })
    expect(en[0].status).toBe('dupExisting')
  })

  it('返回全部行（含非法行）', () => {
    const text = '姓名,学号\n张三,001\n,002\n' + '张'.repeat(NAME_MAX_LENGTH + 1) + ',003\n张三,004'
    const rows = parseStudentCsv(text)
    expect(rows).toHaveLength(4)
    expect(rows.map((r) => r.status)).toEqual(['ok', 'empty', 'tooLong', 'dupInFile'])
    expect(rows.map((r) => r.line)).toEqual([2, 3, 4, 5])
  })

  it('文末空行不算数据行，中间空行算空名', () => {
    expect(parseStudentCsv('张三,001\n李四,002\n')).toHaveLength(2)
    const rows = parseStudentCsv('张三,001\n\n李四,002')
    expect(rows).toHaveLength(3)
    expect(rows[1].status).toBe('empty')
  })

  it('学号在前、姓名在后时自动换位', () => {
    const rows = parseStudentCsv('001,张三')
    expect(rows[0].name).toBe('张三')
    expect(rows[0].studentNo).toBe('001')
  })

  it('只有单个空格分隔且末段是数字时也能拆（带空格的外文姓名不拆）', () => {
    const rows = parseStudentCsv('张三 001')
    expect(rows[0].name).toBe('张三')
    expect(rows[0].studentNo).toBe('001')

    const en = parseStudentCsv('Mary Jane')
    expect(en[0].name).toBe('Mary Jane')
    expect(en[0].studentNo).toBe('')
  })

  it('容忍文本里残留的 BOM 与 CRLF', () => {
    const rows = parseStudentCsv('\uFEFF姓名,学号\r\n张三,001\r\n')
    expect(rows).toHaveLength(1)
    expect(rows[0].name).toBe('张三')
  })

  it('空文本返回空数组', () => {
    expect(parseStudentCsv('')).toEqual([])
    expect(parseStudentCsv('   \n  \n')).toEqual([])
  })
})

describe('classifyNames（页面编辑后复用同一套规则）', () => {
  it('按顺序判定并与 existingNames 比对', () => {
    const result = classifyNames(['张三', '', '张三', '李四'], { existingNames: ['李四'] })
    expect(result.map((r) => r.status)).toEqual(['ok', 'empty', 'dupInFile', 'dupExisting'])
  })
})

describe('buildTemplateCsv', () => {
  it('带 BOM 的示例模板，且能被自己解析成 2 行正常数据', () => {
    const csv = buildTemplateCsv()
    expect(csv.charAt(0)).toBe('\uFEFF')
    expect(csv).toContain('姓名,学号')

    const rows = parseStudentCsv(csv)
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.status)).toEqual(['ok', 'ok'])
    expect(rows[0].name).toBe('张三')
    expect(rows[0].studentNo).toBeTruthy()
  })
})
