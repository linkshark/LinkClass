// QA WS 验证脚本：本地 :3102 全链路
import { io } from 'socket.io-client'

const BASE = 'http://localhost:3102/pet-garden/api'
const H = { 'Authorization': 'Bearer guest', 'Content-Type': 'application/json' }
const results = []
const log = (name, pass, detail) => { results.push({ name, pass, detail }); console.log(`${pass ? '✅' : '❌'} ${name}: ${detail}`) }

const socket = io('http://localhost:3102', { path: '/pet-garden/socket.io', transports: ['websocket', 'polling'] })
const events = []
for (const ev of ['score', 'revoke', 'pet_changed', 'students_changed', 'class_added']) {
  socket.on(ev, (p) => events.push({ ev, p, at: Date.now() }))
}
await new Promise(r => socket.on('connect', r))
log('WS 连接', true, `sid=${socket.id}`)

// 建测试数据
const cls = await (await fetch(`${BASE}/classes`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'QA WS 验证班' }) })).json()
const stuA = await (await fetch(`${BASE}/students`, { method: 'POST', headers: H, body: JSON.stringify({ classId: cls.id, name: '甲同学', studentNo: '01' }) })).json()
const stuB = await (await fetch(`${BASE}/students`, { method: 'POST', headers: H, body: JSON.stringify({ classId: cls.id, name: '乙同学', studentNo: '02' }) })).json()
await fetch(`${BASE}/students/${stuA.id}/pet`, { method: 'PUT', headers: H, body: JSON.stringify({ petType: 'shiba' }) })

// T1: +2 计分 → score 事件 ≤2s
let t0 = Date.now()
await fetch(`${BASE}/evaluations`, { method: 'POST', headers: H, body: JSON.stringify({ classId: cls.id, studentId: stuA.id, points: 2, reason: '测试规则', category: '学习' }) })
await new Promise(r => setTimeout(r, 1500))
const scoreEvt = events.find(e => e.ev === 'score' && e.p.studentId === stuA.id)
log('T1 计分→WS 事件', scoreEvt && (scoreEvt.at - t0) <= 2000, scoreEvt ? `延迟 ${scoreEvt.at - t0}ms, payload: ${JSON.stringify({ delta: scoreEvt.p.delta, studentName: scoreEvt.p.studentName, totalPoints: scoreEvt.p.totalPoints, levelChanged: scoreEvt.p.levelChanged, graduated: scoreEvt.p.graduated })}` : '未收到 score 事件')

// T2: -3 扣分 → score 事件 delta=-3
events.length = 0
t0 = Date.now()
await fetch(`${BASE}/evaluations`, { method: 'POST', headers: H, body: JSON.stringify({ classId: cls.id, studentId: stuA.id, points: -3, reason: '捣乱', category: '行为' }) })
await new Promise(r => setTimeout(r, 1500))
const negEvt = events.find(e => e.ev === 'score' && e.p.delta === -3)
log('T2 扣分→WS 事件', !!negEvt, negEvt ? `delta=${negEvt.p.delta}, totalPoints=${negEvt.p.totalPoints}` : '未收到')

// T3: 撤回 -3（指定学生）→ revoke 事件 + exp 重算（total 应=2, exp 应=2，task-10 验证）
events.length = 0
t0 = Date.now()
await fetch(`${BASE}/evaluations/latest?classId=${cls.id}&studentId=${stuA.id}`, { method: 'DELETE', headers: H })
await new Promise(r => setTimeout(r, 1500))
const revEvt = events.find(e => e.ev === 'revoke' && e.p.studentId === stuA.id)
log('T3 撤回→WS 事件', !!revEvt, revEvt ? `studentId 定向✓, totalPoints=${revEvt.p.totalPoints}, exp=${revEvt.p.exp}, levelChanged=${revEvt.p.levelChanged}` : '未收到 revoke 事件')
const stuNow = await (await fetch(`${BASE}/students/classes/${cls.id}/students`, { headers: H })).json()
const a = stuNow.students.find(s => s.id === stuA.id)
log('T3b task-10 exp 一致性', a.total_points === a.pet_exp, `total=${a.total_points}, exp=${a.pet_exp}`)

// T4: 宠物更换 → pet_changed
events.length = 0
t0 = Date.now()
await fetch(`${BASE}/students/${stuB.id}/pet`, { method: 'PUT', headers: H, body: JSON.stringify({ petType: 'white-tiger' }) }).catch(() => {})
await new Promise(r => setTimeout(r, 1500))
const petEvt = events.find(e => e.ev === 'pet_changed' && e.p.studentId === stuB.id)
log('T4 换宠→WS 事件', !!petEvt, petEvt ? `petType=${petEvt.p.petType}` : '未收到 pet_changed（可能 white-tiger 无效，检查 pet 列表）')

// T5: 批量导入 → students_changed
events.length = 0
t0 = Date.now()
await fetch(`${BASE}/students/import`, { method: 'POST', headers: H, body: JSON.stringify({ classId: cls.id, students: [{ name: '丙同学', studentNo: '03' }] }) })
await new Promise(r => setTimeout(r, 1500))
const impEvt = events.find(e => e.ev === 'students_changed' || e.ev === 'student_added')
log('T5 导入→WS 事件', !!impEvt, impEvt ? `${impEvt.ev}` : '未收到')

// 清理测试班（此时带记录，顺带验证删班——旧 bug 场景）
events.length = 0
const del = await fetch(`${BASE}/classes/${cls.id}`, { method: 'DELETE', headers: H })
log('T6 带记录删班（task-17 场景）', del.status === 200, `HTTP ${del.status}${del.status !== 200 ? '（task-17 未修，本地旧路由）' : ''}`)

const failed = results.filter(r => !r.pass)
console.log(`\n===== 结果: ${results.length - failed.length}/${results.length} 通过 =====`)
socket.close()
process.exit(failed.length ? 1 : 0)
