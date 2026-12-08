// M1 payload 全字段核对（生产）
import { io } from 'socket.io-client'

const BASE = 'https://pet.19960311.xyz/pet-garden/api'
const H = { 'Authorization': 'Bearer guest', 'Content-Type': 'application/json' }
const results = []
const log = (name, pass, detail) => { results.push({ name, pass }); console.log(`${pass ? '✅' : '❌'} ${name}: ${detail}`) }

const socket = io('https://pet.19960311.xyz', { path: '/pet-garden/socket.io', transports: ['websocket'] })
const events = []
for (const ev of ['score', 'revoke', 'pet_changed', 'students_changed']) socket.on(ev, p => events.push({ ev, p, at: Date.now() }))
await new Promise(r => setTimeout(r, 1500))
log('WS 连接', socket.connected, `connected=${socket.connected}`)

const cls = await (await fetch(`${BASE}/classes`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'QA M1 门禁班' }) })).json()
const stu = await (await fetch(`${BASE}/students`, { method: 'POST', headers: H, body: JSON.stringify({ classId: cls.id, name: 'M1测试生', studentNo: '01' }) })).json()
await fetch(`${BASE}/students/${stu.id}/pet`, { method: 'PUT', headers: H, body: JSON.stringify({ petType: 'shiba' }) })

// +40 → 期望 levelChanged (Lv1→Lv2, 阈值 40)
let t0 = Date.now()
await fetch(`${BASE}/evaluations`, { method: 'POST', headers: H, body: JSON.stringify({ classId: cls.id, studentId: stu.id, points: 40, reason: '满分奖励', category: '学习' }) })
await new Promise(r => setTimeout(r, 2000))
const up = events.find(e => e.ev === 'score' && e.p.studentId === stu.id && e.p.delta === 40)
if (up) {
  const f = up.p
  const fields = { studentId: f.studentId, studentName: f.studentName, delta: f.delta, ruleId: f.ruleId, ruleName: f.ruleName, totalPoints: f.totalPoints, exp: f.exp, oldLevel: f.oldLevel, newLevel: f.newLevel, levelChanged: f.levelChanged, graduated: f.graduated, ts: f.ts }
  const missing = Object.entries(fields).filter(([k, v]) => v === undefined).map(([k]) => k)
  log('payload 全字段（score 升级）', missing.length === 0 && f.levelChanged === true && f.oldLevel === 1 && f.newLevel === 2, missing.length ? `缺: ${missing}` : JSON.stringify({ delta: f.delta, ruleName: f.ruleName, total: f.totalPoints, exp: f.exp, lv: `${f.oldLevel}→${f.newLevel}`, changed: f.levelChanged, grad: f.graduated, ts: f.ts ? '有' : '缺' }))
  log('升级事件时延', (up.at - t0) <= 2000, `${up.at - t0}ms`)
} else log('payload 全字段（score 升级）', false, '未收到 delta=40 事件: ' + JSON.stringify(events.map(e => ({ ev: e.ev, d: e.p.delta }))))

// -5 扣分
events.length = 0
t0 = Date.now()
await fetch(`${BASE}/evaluations`, { method: 'POST', headers: H, body: JSON.stringify({ classId: cls.id, studentId: stu.id, points: -5, reason: '捣乱', category: '行为' }) })
await new Promise(r => setTimeout(r, 2000))
const neg = events.find(e => e.ev === 'score' && e.p.delta === -5)
log('扣分事件（负 delta）', !!neg && neg.p.totalPoints === 35, neg ? `delta=-5, totalPoints=${neg.p.totalPoints}, 时延 ${neg.at - t0}ms` : '未收到')

// 撤回（定向 studentId）
events.length = 0
t0 = Date.now()
await fetch(`${BASE}/evaluations/latest?classId=${cls.id}&studentId=${stu.id}`, { method: 'DELETE', headers: H })
await new Promise(r => setTimeout(r, 2000))
const rev = events.find(e => e.ev === 'revoke' && e.p.studentId === stu.id)
log('撤回定向事件', !!rev && rev.p.delta === 5 && rev.p.totalPoints === 40, rev ? `delta=${rev.p.delta}(应=+5 回退), totalPoints=${rev.p.totalPoints}, 时延 ${rev.at - t0}ms` : '未收到 revoke')

const failed = results.filter(r => !r.pass)
console.log(`\n===== M1 payload 门禁: ${results.length - failed.length}/${results.length} 通过 =====`)
socket.close()
process.exit(failed.length ? 1 : 0)
