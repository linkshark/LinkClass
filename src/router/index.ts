import { createRouter, createWebHistory } from 'vue-router'
import Home from '@/pages/Home.vue'
import PetPreview from '@/pages/PetPreview.vue'
import Report from '@/pages/Report.vue'
// 教师后台（与教室大屏独立）
import AdminShell from '@/admin/AdminShell.vue'
import AdminDashboard from '@/admin/AdminDashboard.vue'
import AdminStudents from '@/admin/AdminStudents.vue'
import AdminGroups from '@/admin/AdminGroups.vue'
import AdminSeats from '@/admin/AdminSeats.vue'
import AdminDuty from '@/admin/AdminDuty.vue'
import AdminEvaluations from '@/admin/AdminEvaluations.vue'
import AdminReports from '@/admin/AdminReports.vue'
import AdminGallery from '@/admin/AdminGallery.vue'
import AdminSettings from '@/admin/AdminSettings.vue'
import AdminAttendance from '@/admin/AdminAttendance.vue'
import AdminComments from '@/admin/AdminComments.vue'
import AdminTerm from '@/admin/AdminTerm.vue'
import AdminNotes from '@/admin/AdminNotes.vue'
import AdminHealth from '@/admin/AdminHealth.vue'
import Student360 from '@/admin/Student360.vue'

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
      component: AdminShell,
      children: [
        { path: '', name: 'admin-dashboard', component: AdminDashboard },
        { path: 'students', name: 'admin-students', component: AdminStudents },
        { path: 'students/:studentId', name: 'admin-student-360', component: Student360 },
        { path: 'groups', name: 'admin-groups', component: AdminGroups },
        { path: 'seats', name: 'admin-seats', component: AdminSeats },
        { path: 'duty', name: 'admin-duty', component: AdminDuty },
        { path: 'evaluations', name: 'admin-evaluations', component: AdminEvaluations },
        { path: 'reports', name: 'admin-reports', component: AdminReports },
        { path: 'attendance', name: 'admin-attendance', component: AdminAttendance },
        { path: 'comments', name: 'admin-comments', component: AdminComments },
        { path: 'term', name: 'admin-term', component: AdminTerm },
        { path: 'notes', name: 'admin-notes', component: AdminNotes },
        { path: 'gallery', name: 'admin-gallery', component: AdminGallery },
        { path: 'health', name: 'admin-health', component: AdminHealth },
        { path: 'settings', name: 'admin-settings', component: AdminSettings }
      ]
    }
  ]
})

export default router