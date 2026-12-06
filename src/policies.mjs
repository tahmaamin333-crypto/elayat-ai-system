// سياسات الحوكمة: ما يحتاج موافقة بشرية إلزامية (القسم 10 من المواصفات).
export const SENSITIVE_ACTIONS = new Set([
  "content.publish",          // نشر الأخبار والقرارات الرسمية
  "results.publish",          // إعلان النتائج أو تغييرها
  "student.data.edit",        // تعديل بيانات الطلاب
  "staff.data.edit",          // تعديل بيانات العاملين
  "schools.edit",             // تعديل دليل المدارس المنشور
  "resources.publish",        // نشر مواد تعليمية
  "videos.publish",           // نشر فيديو في المكتبة
  "data.delete",              // حذف البيانات أو الملفات المهمة
  "permissions.change",       // تغيير الصلاحيات أو إعدادات الأمان
  "security.settings.change", // تغيير إعدادات الأمان
  "production.deploy",        // النشر إلى بيئة الإنتاج
  "bulk.message",             // إرسال رسائل جماعية
]);

export const SAFE_ACTIONS = new Set([
  "report.generate", "content.draft", "faq.answer", "link.check", "site.inspect",
  "schools.validate", "resources.classify", "videos.classify", "seo.audit",
  "security.scan", "tests.run", "analytics.read", "task.create", "ticket.classify",
]);

export function requiresApproval(action) { return SENSITIVE_ACTIONS.has(action); }

export function agentCan(agent, action) {
  if (!agent) return false;
  const can = (agent.can || []).some((p) => p === action || (p.endsWith(".*") && action.startsWith(p.slice(0, -1))));
  const cannot = (agent.cannot || []).some((p) => p === action || (p.endsWith(".*") && action.startsWith(p.slice(0, -1))));
  return can && !cannot;
}

export const MAX_ATTEMPTS = 3;
