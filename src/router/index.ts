import { createRouter, createWebHistory } from 'vue-router'
import Home from '@/pages/Home.vue'
import PetPreview from '@/pages/PetPreview.vue'
import Report from '@/pages/Report.vue'
// 教师后台（与教室大屏独立）

const router = createRouter({
  history: createWebHistory('/pet-garden/'),
  routes: [
    { path: '/', name: 'home', component: Home },
    { path: '/preview', name: 'preview', component: PetPreview },
    // 家长只读周报：凭 token 打开，不需要登录
    { path: '/r/:token', name: 'report', component: Report },
    // 教师后台：总览/学生/评价/报告/图鉴/设置
    {
      path: '/admin',
      component: () => import('@/admin/AdminShell.vue'),
      children: [
        { path: '', name: 'admin-dashboard', component: () => import('@/admin/AdminDashboard.vue') },
        { path: 'workbench', name: 'admin-workbench', component: () => import('@/admin/AdminWorkbench.vue') },
        { path: 'students', name: 'admin-students', component: () => import('@/admin/AdminStudents.vue') },
        { path: 'import', name: 'admin-import', component: () => import('@/admin/AdminImport.vue') },
        { path: 'roles', name: 'admin-roles', component: () => import('@/admin/AdminRoles.vue') },
        { path: 'noise', name: 'admin-noise', component: () => import('@/admin/AdminNoise.vue') },
        { path: 'rewards', name: 'admin-rewards', component: () => import('@/admin/AdminRewards.vue') },
        { path: 'comms', name: 'admin-comms', component: () => import('@/admin/AdminComms.vue') },
        { path: 'ai-console', name: 'admin-ai-console', component: () => import('@/admin/AdminAiConsole.vue') },
        { path: 'undo', name: 'admin-undo', component: () => import('@/admin/AdminUndo.vue') },
        { path: 'teachers', name: 'admin-teachers', component: () => import('@/admin/AdminTeachers.vue') },
        { path: 'users', name: 'admin-users', component: () => import('@/admin/AdminUsers.vue') },
        { path: 'students/:studentId', name: 'admin-student-360', component: () => import('@/admin/Student360.vue') },
        { path: 'students/:studentId/report', name: 'admin-student-report', component: () => import('@/admin/StudentGrowthReport.vue') },
        { path: 'groups', name: 'admin-groups', component: () => import('@/admin/AdminGroups.vue') },
        { path: 'seats', name: 'admin-seats', component: () => import('@/admin/AdminSeats.vue') },
        { path: 'duty', name: 'admin-duty', component: () => import('@/admin/AdminDuty.vue') },
        { path: 'evaluations', name: 'admin-evaluations', component: () => import('@/admin/AdminEvaluations.vue') },
        { path: 'reports', name: 'admin-reports', component: () => import('@/admin/AdminReports.vue') },
        { path: 'attendance', name: 'admin-attendance', component: () => import('@/admin/AdminAttendance.vue') },
        { path: 'comments', name: 'admin-comments', component: () => import('@/admin/AdminComments.vue') },
        { path: 'term', name: 'admin-term', component: () => import('@/admin/AdminTerm.vue') },
        { path: 'notes', name: 'admin-notes', component: () => import('@/admin/AdminNotes.vue') },
        { path: 'gallery', name: 'admin-gallery', component: () => import('@/admin/AdminGallery.vue') },
        { path: 'health', name: 'admin-health', component: () => import('@/admin/AdminHealth.vue') },
        { path: 'settings', name: 'admin-settings', component: () => import('@/admin/AdminSettings.vue') }
      ]
    }
  ]
})

export default router