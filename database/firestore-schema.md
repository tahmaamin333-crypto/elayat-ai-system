# مخطط Firestore

كل مستند له `id` و`created_at` و`updated_at` (ISO strings). الأسماء بالإنجليزية لتطابق الكود.

## الحوكمة والمهام
- `tasks`: `title, kind, agent_id, payload, note, requested_by, idempotency_key, status (pending|running|retrying|awaiting_approval|done|failed|rejected), attempts, result, error, approval_id, artifact, execution`
- `approvals`: `task_id, action, title, detail, requested_by, status (pending|approved|rejected), decision_by, decision_note, decided_at`
- `settings`: مستند واحد `emergency_stop` بحقول `enabled, at, by, note`
- `agent_state`: مستند لكل وكيل `enabled, by`
- `agents_log`: سجل تشغيل الوكلاء (اختياري، للتقارير الطويلة)

## الذكاء الاصطناعي
- `ai_calls`: `kind, provider, model, actor, inputTokens, outputTokens, usd, latencyMs, attempt, ok, error`
- `ai_usage`: مستند لكل يوم/مزود `calls, inputTokens, outputTokens, usd, day, provider, model`

## المحتوى والخدمات
- `videos`: `title, subject, grade, term, teacher, rights (owned|permitted|licensed|youtube), source, src|video_id, license, offline, note`
- `video_progress`: لكل مستخدم/جهاز `video_id, position_s, duration_s, updated_at`
- `content_drafts`: مسودات الأخبار/الإعلانات قبل الاعتماد
- `tickets`: الشكاوى والاستفسارات المصنّفة

## بيانات الموقع (مرجع للقراءة)
- `schools`: 243 مدرسة من `schools-directory.json` بعد اعتماد الإدارة
- `news`, `resources`, `forms` — تُنسخ من ملفات الموقع عند المزامنة

## قواعد أساسية
- فصل بيانات المستخدمين عن سجلات الوكلاء (مجموعات مختلفة، وقواعد وصول مختلفة).
- لا كتابة من العميل إلا لمستندات `video_progress` الخاصة بالمستخدم نفسه.
- كل الكتابات الإدارية تمر عبر حساب الخدمة (السيرفر/الأكشنز) فقط.
