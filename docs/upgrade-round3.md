# 第三轮迭代（55 分钟）· 规格

## 调研结论
- CSV 导入：[classroomio](https://github.com/classroomio/classroomio) 的做法是"上传 → 逐行校对 → 修掉无效/重复行 → 确认导入"，并给模板下载；
  [imPress](https://gitverse.ru/docs/community/education/practical-guide/import) 明确"UTF-8、容忍 BOM、其它编码拒绝并给提示"。
  → 我们做：拖拽/选择文件 + UTF-8/GBK 自动识别 + 逐行状态（正常/文件内重复/已存在/空名/超长）+ 勾选导入 + 模板下载。
- 报告单：GradeSheetPython / QubGrades / report-card-generator 都是"一页纸 + 可打印/导出 PDF"。
  → 我们做：学生成长报告页（A4 一页），浏览器直接打印/另存 PDF，复用现有五维/趋势/观察/评语数据。
- 引导：[tour-kit](https://github.com/domidex01/tour-kit) 的结论是 12 步 tour 完成率崩塌，应"空态优先 + 渐进披露 + 持久清单"；
  [alga-psa](https://github.com/nine-minds/alga-psa) 用"实时完成度的 checklist"。
  → 我们做：后台今日工作台顶部"开学准备清单"（4 步，按真实数据判断完成度，可折叠/关闭）。

## 交付物
1. `AdminImport.vue` + 路由 `/admin/import`：文件导入与逐行校对（Agent A）
2. 成长报告：`GET /api/growth-report/:studentId` + `/admin/students/:studentId/report` 打印页（Agent B）
3. 新手清单：今日工作台顶部（Lead）

## 文件归属（防冲突）
- Agent A：`src/admin/AdminImport.vue`（新建）、`src/utils/csvImport.ts`（新建）、`src/utils/csvImport.test.ts`（新建）；路由与导航由 Lead 加
- Agent B：`server/routes/growth-report.js`（新建，Lead 已挂载）、`src/admin/StudentGrowthReport.vue`（新建）；入口按钮由 Lead 加到 Student360
- Lead：db/index/router/AdminShell/Home/Student360 入口、工作台清单、集成与发布
- 监督：只读

## 验收
- 导入：40 行 CSV（含 2 行重复、1 行空名、1 行超长）→ 预览正确标记 → 只导入合法行；GBK 文件不乱码
- 报告：任一学生可打开 A4 一页，打印预览无分页错乱
- 清单：4 步按真实数据亮灯；关闭后不再出现（localStorage）
- 全量：vitest 全绿、tsc 0、build 通过、gate 7/7
