// 实时广播模块：持有 socket.io 实例，各路由变更后调用 broadcast 推送给全部已连接客户端
// 事件约定（前端 src/composables/useRealtime.ts 消费）：
//   score          加分/扣分（含等级变化）
//   revoke         撤回评价
//   pet_changed    领养/更换宠物
//   student_added / student_updated / student_removed / students_changed
//   class_added / class_updated / class_removed
let io = null

export function setIO(instance) {
  io = instance
}

export function broadcast(event, payload) {
  if (io) {
    io.emit(event, payload)
  }
}
