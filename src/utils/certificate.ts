// 奖状生成（纯 canvas，无第三方依赖）
// 后台和教室端共用；Chromium 60-80 兼容（不用 roundRect 等新 API）
export interface CertificateOptions {
  name: string
  title: string
  reason: string
  subtitle?: string
  petName?: string | null
  date?: Date
}

export function downloadCertificate(opt: CertificateOptions): void {
  const W = 1000
  const H = 700
  const cv = document.createElement('canvas')
  cv.width = W
  cv.height = H
  const ctx = cv.getContext('2d')
  if (!ctx) return

  // 背景
  const g = ctx.createLinearGradient(0, 0, W, H)
  g.addColorStop(0, '#fff7ed')
  g.addColorStop(0.5, '#ffe4e6')
  g.addColorStop(1, '#eef2ff')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, W, H)

  // 双边框
  ctx.strokeStyle = '#6366f1'
  ctx.lineWidth = 10
  ctx.strokeRect(28, 28, W - 56, H - 56)
  ctx.strokeStyle = '#a5b4fc'
  ctx.lineWidth = 3
  ctx.strokeRect(48, 48, W - 96, H - 96)

  // 角花
  const corner = (x: number, y: number, sx: number, sy: number) => {
    ctx.beginPath()
    ctx.strokeStyle = '#818cf8'
    ctx.lineWidth = 4
    ctx.moveTo(x + sx * 46, y)
    ctx.lineTo(x, y)
    ctx.lineTo(x, y + sy * 46)
    ctx.stroke()
  }
  corner(64, 64, 1, 1)
  corner(W - 64, 64, -1, 1)
  corner(64, H - 64, 1, -1)
  corner(W - 64, H - 64, -1, -1)

  ctx.textAlign = 'center'

  // 标题
  ctx.fillStyle = '#4338ca'
  ctx.font = 'bold 58px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillText(opt.title, W / 2, 150)

  // 副标题（班级名）
  if (opt.subtitle) {
    ctx.font = '24px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.fillStyle = '#6366f1'
    ctx.fillText(opt.subtitle, W / 2, 196)
  }

  // 姓名
  ctx.fillStyle = '#312e81'
  ctx.font = 'bold 84px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillText(opt.name, W / 2, 330)

  // 事由（自动换行）
  ctx.fillStyle = '#3730a3'
  ctx.font = '30px "PingFang SC", "Microsoft YaHei", sans-serif'
  wrapText(ctx, opt.reason, W / 2, 402, W - 260, 44)

  // 宠物
  if (opt.petName) {
    ctx.fillStyle = '#6366f1'
    ctx.font = '26px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.fillText('TA 的伙伴：' + opt.petName, W / 2, 520)
  }

  // 日期
  const d = opt.date || new Date()
  ctx.fillStyle = '#4f46e5'
  ctx.font = '24px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillText(`${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`, W / 2, 610)

  const link = document.createElement('a')
  link.download = `${opt.title}-${opt.name}.png`
  link.href = cv.toDataURL('image/png')
  link.click()
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number, lineHeight: number) {
  let line = ''
  let yy = y
  for (const ch of text) {
    if (ctx.measureText(line + ch).width > maxWidth) {
      ctx.fillText(line, x, yy)
      line = ch
      yy += lineHeight
    } else {
      line += ch
    }
  }
  if (line) ctx.fillText(line, x, yy)
}
