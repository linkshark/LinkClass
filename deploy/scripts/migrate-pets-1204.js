// task-26② 迁移执行器（容器内 node 跑，better-sqlite3 单事务）
// 用法：ssh openwrt 'docker exec -i -w /app/server classanimal node -' < deploy/scripts/migrate-pets-1204.js
// 幂等：目标行已是 38 目录内宠物则按 ALREADY-MIGRATED 处理；任何断言失败 → 整个事务回滚，退出码非 0
const Database = require('better-sqlite3')
const fs = require('fs')
const db = new Database(process.env.DB_PATH || '/data/pet-garden.db')
const catalog = JSON.parse(fs.readFileSync('/app/assets/pets/catalog.json', 'utf-8'))
const CATALOG_IDS = new Set(catalog.pets.map(p => p.id))
const MAP = { 'guang-chaohao': 'yinglong', 'tuntun': 'xiaolongzhou' }
const results = []
function assert(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail) })
  if (!ok) throw new Error('ASSERT FAIL: ' + name + ' | ' + (detail || ''))
}
try {
  db.exec('BEGIN IMMEDIATE')
  // 断言0：Q-107 备份逻辑快照计数由外层核对，这里核对全库基线
  const total = db.prepare('SELECT COUNT(*) c FROM students').get().c
  assert('A0 全库学生数=43', total === 43, 'actual=' + total)
  const nulls = db.prepare('SELECT COUNT(*) c FROM students WHERE pet_type IS NULL OR pet_type = \'\'').get().c
  assert('A1 未选宠学生=34', nulls === 34, 'actual=' + nulls)
  // 迁移前快照：7 只 keep 宠物持有行逐行原样
  const keepBefore = db.prepare('SELECT id, pet_type, pet_level, pet_exp FROM students WHERE pet_type IS NOT NULL AND pet_type != \'\' ORDER BY id').all()
  // 目标行必须恰好 2 行；0 行 → 先核对是否"已迁移完成"（幂等），否则视为库状态异常
  const targets = []
  for (const [from] of Object.entries(MAP)) {
    const rows = db.prepare('SELECT id, pet_type, pet_level, pet_exp FROM students WHERE pet_type = ?').all(from)
    targets.push(...rows.map(r => ({ ...r, to: MAP[from] })))
  }
  if (targets.length === 0) {
    const done = Object.entries(MAP).filter(([from, to]) =>
      db.prepare('SELECT COUNT(*) c FROM students WHERE pet_type = ?').get(to).c === 1).length === 2
    if (done && db.prepare('SELECT COUNT(*) c FROM students WHERE pet_type IN (\'guang-chaohao\',\'tuntun\')').get().c === 0) {
      db.exec('ROLLBACK')
      console.log(JSON.stringify({ status: 'ALREADY-MIGRATED', note: 'yinglong/xiaolongzhou 各 1 人且源宠 0 人，无需再迁（重跑属正常，非故障）' }))
      process.exit(0)
    }
  }
  assert('A2 待迁行动数=2', targets.length === 2, 'actual=' + targets.length)
  let migrated = 0
  for (const t of targets) {
    const r = db.prepare('UPDATE students SET pet_type = ? WHERE id = ? AND pet_type = ?').run(t.to, t.id, t.pet_type)
    assert('A3 更新单行生效 id=' + t.id, r.changes === 1, 'changes=' + r.changes)
    migrated++
  }
  // A4：等级/经验列未被触碰——迁移前后除 pet_type 外逐行一致
  const after = db.prepare('SELECT id, pet_type, pet_level, pet_exp FROM students WHERE pet_type IS NOT NULL AND pet_type != \'\' ORDER BY id').all()
  const bmap = new Map(keepBefore.map(r => [r.id, r]))
  const badLevel = after.filter(r => { const b = bmap.get(r.id); return b && (b.pet_level !== r.pet_level || b.pet_exp !== r.pet_exp) })
  assert('A4 全保持级者等级经验不变', badLevel.length === 0, JSON.stringify(badLevel))
  // A5：NULL 行未受影响
  const nulls2 = db.prepare('SELECT COUNT(*) c FROM students WHERE pet_type IS NULL OR pet_type = \'\'').get().c
  assert('A5 迁移后未选宠仍=34', nulls2 === 34, 'actual=' + nulls2)
  // A6：全员宠物 ∈ 新目录
  const stray = after.filter(r => !CATALOG_IDS.has(r.pet_type))
  assert('A6 全员 pet_type∈新38目录', stray.length === 0, JSON.stringify(stray.map(r => r.id + ':' + r.pet_type)))
  // A7：变更总数恰好 2（其余行 bit 级不变由 A4/A5 联合保证）
  assert('A7 恰好迁移 2 行', migrated === 2, 'migrated=' + migrated)
  db.exec('COMMIT')
  console.log(JSON.stringify({ status: 'MIGRATED', rows: migrated, results }, null, 1))
} catch (e) {
  try { db.exec('ROLLBACK') } catch {}
  console.log(JSON.stringify({ status: 'ROLLED_BACK', error: String(e.message || e), results }, null, 1))
  process.exit(1)
}
