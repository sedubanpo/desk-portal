import {createRoutineMethods} from './routines.js';
import { createRewardMethods } from './rewards.js';
import { prepareMessageTemplates } from './message-templates.js';
import { prepareResponseLog } from './response-log.js';
import { buildHubNotifications } from './hub-notifications.js';
import { createJournalTaskMethods } from './task-service.js';
import {
  canonicalWorker,
  compareApplicants,
  compareDailyMemos,
  compareDailyTasks,
  compareScheduleEntries,
  dailyMemo,
  dailyTask,
  dateKey,
  isSharedTask,
  monthKey,
  newId,
  recruitingComment,
  recruitingApplicant,
  RETIRED_WORKERS,
  rtdbKey,
  scheduleEntry,
  SUPPLY_BRANCHES,
  suppliesData,
  supplyAsset,
  supplyConsumable,
  supplySelections,
  workerKey
} from './normalizers.js';
import { ApiError } from '../http.js';

const PATHS = Object.freeze({
  schedule: 'desk_portal/monthly_schedule',
  scheduleHistory: 'desk_portal/monthly_schedule_history',
  attendance: 'desk_portal/staff_attendance',
  attendanceRequests: 'desk_portal/staff_attendance_requests',
  attendanceAudit: 'desk_portal/staff_attendance_audit',
  journal: 'desk_portal/daily_journal',
  pending: 'desk_portal/daily_pending_tasks',
  supplies: 'desk_portal/supplies',
  recruiting: 'desk_portal/hr_recruiting/applicants',
  dailyConfig: 'desk_portal/daily_config',
  tuitionConfig: 'desk_portal/tuition_config'
});

export const DESK_READ_METHODS = new Set([
  'getDeskBreakDay', 'getDeskRoutineBoard', 'getDeskOfficeHistory', 'getDeskOffice', 'getDeskRewards', 'getDeskRewardStudents',
  'getHubNotifications',
  'getDeskScheduleMonthData',
  'getDeskScheduleDayHistory',
  'getDeskAttendanceMonthData',
  'getDeskCalendarEvents',
  'getDeskDailyJournalData',
  'getDeskDailyJournalPendingTasks',
  'getDeskDailyJournalTaskLedger',
  'getDeskDailyJournalTaskHistory',
  'getDeskStaffDirectory',
  'getDeskStaffIcons',
  'getDeskCardUsageImportPreview', 'getDeskCardUsage', 'getDeskSuppliesData',
  'getDeskRecruitingApplicantsData',
  'getDeskPortalConfig',
  'getDeskSubscriptionSyncCapabilities'
]);

export const DESK_WRITE_METHODS = new Set([
  'saveDeskRoutineTemplate','deleteDeskRoutineTemplate','prepareDeskRoutineDay','updateDeskRoutineDay', 'saveDeskBreak', 'saveDeskOffice', 'saveDeskReward',
  'saveDeskScheduleEntry', 'deleteDeskScheduleEntry', 'batchUpdateDeskScheduleEntries',
  'saveDeskAttendancePunch', 'saveDeskAttendanceCorrectionRequest', 'saveDeskAttendanceCorrectionDecision',
  'saveDeskDailyJournalTask', 'deleteDeskDailyJournalTask', 'saveDeskDailyJournalMemo', 'deleteDeskDailyJournalMemo',
  'adjustDeskSupplyConsumable', 'saveDeskSupplyConsumable', 'deleteDeskSupplyConsumable',
  'importDeskCardUsage', 'saveDeskCardUsage', 'saveDeskSupplyAsset', 'deleteDeskSupplyAsset', 'saveDeskSupplyPurchaseState', 'saveDeskSuppliesSnapshot',
  'saveDeskRecruitingApplicant', 'addDeskRecruitingApplicantComment', 'deleteDeskRecruitingApplicant',
  'saveDeskPortalConfig', 'saveDeskSubscriptionSync'
]);

export const DESK_SCHEDULE_WRITE_METHODS = new Set([
  'saveDeskScheduleEntry', 'deleteDeskScheduleEntry', 'batchUpdateDeskScheduleEntries'
]);

export const DESK_ATTENDANCE_ADMIN_METHODS = new Set(['saveDeskAttendanceCorrectionDecision']);

export const DESK_METHODS = new Set([...DESK_READ_METHODS, ...DESK_WRITE_METHODS]);

function journalMemoVersion(item, id, key, now) {
  if (!item) return null;
  const row = dailyMemo(item, id, key, now());
  return JSON.stringify(Object.fromEntries(['id', 'dateKey', 'worker', 'text', 'category', 'mode',
    'highlight', 'durationMinutes', 'createdAt', 'updatedAt', 'clientOrder'].map(field => [field, row[field]])));
}

export function createDeskHandlers({ store, now = () => new Date().toISOString(), loadStaffDirectory = async () => [], loadStaffIcons = async () => [], loadRewardStudents = async () => [], subscriptionBilling = { capabilities: () => ({}), sync: async () => { throw new Error('구독 청구 연동이 설정되지 않았습니다.'); } } }) {
  if (!store) throw new TypeError('desk store is required.');

  const handlers = {
    ...createRoutineMethods({store,loadStaffDirectory,now}),
    ...createRewardMethods({store, now, loadRewardStudents}),
    async getHubNotifications(_payload = {}, identity = {}) {
      // Fixed window and verified identity; the browser cannot choose a recipient.
      const today=seoulDateKey(now());
      const dates=Array.from({length:8},(_,i)=>new Date(Date.parse(today+'T12:00:00+09:00')-i*86400000).toISOString().slice(0,10));
      const [journals,attendance,routines]=await Promise.all([
        Promise.all(dates.map(day=>handlers.getDeskDailyJournalData({dateKey:day}))),
        handlers.getDeskAttendanceMonthData({monthKey:today.slice(0,7)},identity),
        store.get('desk_portal/routine_distribution/days/'+today)
      ]);
      const routineTasks=Object.values(routines?.items||{}).filter(t=>[t.responsible,t.assistant].includes(identity.uid)).flatMap(t=>{
        const h=[...(t.history||[])].reverse().find(h=>h.action==='assign'&&h.actor.uid!==identity.uid&&[h.after?.responsible,h.after?.assistant].includes(identity.uid));
        return h?[{id:'routine:'+today+':'+t.id,assignedUid:identity.uid,title:'루틴 배정 · '+t.title,progressStatus:t.responsible===identity.uid?'책임':'보조',updatedByName:h.actor.name,updatedAt:h.at,completed:['done','excluded'].includes(t.status)}]:[];
      });
      return buildHubNotifications(identity,journals.flatMap(day=>day.tasks).concat(routineTasks),attendance,now());
    },
    async getDeskStaffIcons() {
      return { success: true, icons: await loadStaffIcons() };
    },
    async getDeskStaffDirectory() {
      const staff = (await loadStaffDirectory()).map(item => ({
        uid: String(item?.uid || '').trim(),
        name: String(item?.name || '').trim(),
        staffPosition: String(item?.staffPosition || '').trim(),
        status: String(item?.status || 'ACTIVE').trim().toUpperCase()
      })).filter(item => item.name)
        .sort((left, right) => left.name.localeCompare(right.name, 'ko'));
      return { success: true, staff };
    },

    async getDeskScheduleMonthData(payload = {}) {
      const key = monthKey(payload.monthKey);
      if (!key) return failure('monthKey가 올바르지 않습니다.');
      const stored = await store.get(`${PATHS.schedule}/${key}`);
      const source = stored?.entries && typeof stored.entries === 'object' ? stored.entries : stored;
      // Empty (including a deliberately cleared month) is valid data, not an invitation to create shifts.
      const entriesMap = source && typeof source === 'object' ? source : {};
      const entries = Object.entries(entriesMap).map(([id, item]) => scheduleEntry(item, id))
        .filter(item => !RETIRED_WORKERS.has(item.worker)).sort(compareScheduleEntries);
      const history = await store.get(`${PATHS.scheduleHistory}/${key}`) || {};
      return { success: true, monthKey: key, seeded:false, entries, latestVersions: latestScheduleVersions(history) };
    },

    async getDeskScheduleDayHistory(payload = {}) {
      const day = dateKey(payload.dateKey);
      if (!day) return failure('dateKey가 올바르지 않습니다.');
      const history = await store.get(`${PATHS.scheduleHistory}/${day.slice(0, 7)}/${day}`) || {};
      const versions = Object.entries(history)
        .map(([id, item]) => scheduleHistoryVersion(item, id))
        .filter(item => item.id && item.createdAt)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
      return { success: true, dateKey: day, versions };
    },

    async getDeskAttendanceMonthData(payload = {}, identity = {}) {
      const key = monthKey(payload.monthKey);
      if (!key) return failure('monthKey가 올바르지 않습니다.');
      const [recordTree, requestTree, auditTree] = await Promise.all([
        store.get(`${PATHS.attendance}/${key}`),
        store.get(`${PATHS.attendanceRequests}/${key}`),
        store.get(`${PATHS.attendanceAudit}/${key}`)
      ]);
      const admin = identity.role === 'ADMIN';
      const ownUid = String(identity.uid || '').trim();
      const records = flattenAttendanceRecords(recordTree, key).filter(item => admin || item.uid === ownUid);
      const requests = Object.entries(requestTree || {}).map(([id, item]) => attendanceRequest(item, id, key))
        .filter(item => item.id && (admin || item.uid === ownUid)).sort(compareAttendanceRecords);
      const audits = flattenAttendanceAudits(auditTree, key).filter(item => admin || item.uid === ownUid);
      return { success: true, monthKey: key, records, requests, audits, summary: buildAttendanceSummary(records) };
    },

    async saveDeskAttendancePunch(payload = {}, identity = {}) {
      const today = seoulDateKey(now());
      const day = dateKey(payload.dateKey || today);
      const type = payload.type === 'clockOut' ? 'clockOut' : payload.type === 'clockIn' ? 'clockIn' : '';
      if (!day) return failure('근태 일자가 올바르지 않습니다.');
      if (day !== today) return failure('출퇴근 기록은 오늘 날짜에만 입력할 수 있습니다. 정정이 필요하면 정정 요청을 등록해 주세요.');
      if (!type) return failure('출근 또는 퇴근 유형이 필요합니다.');
      const uid = String(identity.uid || '').trim();
      if (!uid) return failure('로그인 계정을 확인할 수 없습니다.');
      const path = `${PATHS.attendance}/${day.slice(0, 7)}/${day}/${uid}`;
      const before = attendanceRecord(await store.get(path), uid, day);
      if (before[type]) return failure(type === 'clockIn' ? '이미 출근 기록이 있습니다.' : '이미 퇴근 기록이 있습니다.');
      if (type === 'clockOut' && !before.clockIn) return failure('출근 기록을 먼저 확인해 주세요.');
      const schedule = await attendanceScheduleForWorker(store, day, identity);
      const stamp = now();
      if (type === 'clockOut' && Date.parse(before.clockIn) > Date.parse(stamp)) return failure('출근 기록이 현재 시각보다 늦습니다. 정정 요청을 이용해 주세요.');
      const after = attendanceRecord({
        ...before,
        uid,
        name: identity.name || before.name,
        role: identity.jobTitle || identity.position || before.role,
        dateKey: day,
        scheduledStart: schedule.start || before.scheduledStart,
        scheduledEnd: schedule.end || before.scheduledEnd,
        [type]: stamp,
        updatedAt: stamp,
        updatedByUid: uid,
        updatedByName: identity.name || identity.email || '계정 정보 없음',
        source: 'SELF_PUNCH'
      }, uid, day);
      const audit = buildAttendanceAudit({ action: type === 'clockIn' ? 'CLOCK_IN' : 'CLOCK_OUT', before, after, identity, now: stamp });
      await store.update('', {
        [path]: after,
        [`${PATHS.attendanceAudit}/${day.slice(0, 7)}/${day}/${audit.id}`]: audit
      });
      return { success: true, record: after, audit };
    },

    async saveDeskAttendanceCorrectionRequest(payload = {}, identity = {}) {
      const day = dateKey(payload.dateKey);
      const requestedClockIn = normalizeTime(payload.requestedClockIn);
      const requestedClockOut = normalizeTime(payload.requestedClockOut);
      const reason = String(payload.reason || '').trim();
      if (!day || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day) return failure('정정 일자가 올바르지 않습니다.');
      if (!String(identity.uid || '').trim()) return failure('로그인 계정을 확인할 수 없습니다.');
      if ((payload.requestedClockIn && !requestedClockIn) || (payload.requestedClockOut && !requestedClockOut)) return failure('정정할 시각을 확인해 주세요.');
      if (requestedClockIn && requestedClockOut && requestedClockOut <= requestedClockIn) return failure('퇴근은 출근보다 늦은 시각으로 입력해 주세요.');
      if (!requestedClockIn && !requestedClockOut) return failure('정정할 출근 또는 퇴근 시간을 입력해 주세요.');
      if (!reason) return failure('정정 사유를 입력해 주세요.');
      const uid = String(identity.uid || '').trim();
      const id = `attendance_request_${newId()}`;
      const stamp = now();
      const request = attendanceRequest({
        id, uid, name: identity.name || identity.email || '계정 정보 없음', dateKey: day,
        requestedClockIn, requestedClockOut, reason, status: 'PENDING',
        createdAt: stamp, updatedAt: stamp, createdByUid: uid
      }, id, day.slice(0, 7));
      const audit = buildAttendanceAudit({ action: 'CORRECTION_REQUESTED', before: {}, after: request, identity, now: stamp, reason });
      await store.update('', {
        [`${PATHS.attendanceRequests}/${day.slice(0, 7)}/${id}`]: request,
        [`${PATHS.attendanceAudit}/${day.slice(0, 7)}/${day}/${audit.id}`]: audit
      });
      return { success: true, request, audit };
    },

    async saveDeskAttendanceCorrectionDecision(payload = {}, identity = {}) {
      const key = monthKey(payload.monthKey || String(payload.dateKey || '').slice(0, 7));
      const requestId = rtdbKey(payload.requestId);
      const decision = payload.decision === 'REJECTED' ? 'REJECTED' : payload.decision === 'APPROVED' ? 'APPROVED' : '';
      if (!key || !requestId || !decision) return failure('정정 요청과 처리 결과를 확인해 주세요.');
      const requestPath = `${PATHS.attendanceRequests}/${key}/${requestId}`;
      const stored = await store.get(requestPath);
      if (!stored) return failure('정정 요청을 찾을 수 없습니다.');
      const request = attendanceRequest(stored, requestId, key);
      if (request.status !== 'PENDING') return failure('이미 처리된 정정 요청입니다.');
      const stamp = now();
      const adminNote = String(payload.adminNote || '').trim();
      const decided = { ...request, status: decision, adminNote, decidedAt: stamp, updatedAt: stamp, decidedByUid: identity.uid || '', decidedByName: identity.name || identity.email || '관리자' };
      const updates = { [requestPath]: decided };
      let record = null;
      let before = {};
      if (decision === 'APPROVED') {
        const recordPath = `${PATHS.attendance}/${key}/${request.dateKey}/${request.uid}`;
        before = attendanceRecord(await store.get(recordPath), request.uid, request.dateKey);
        record = attendanceRecord({
          ...before,
          uid: request.uid,
          name: request.name || before.name,
          dateKey: request.dateKey,
          clockIn: request.requestedClockIn ? seoulLocalTimeIso(request.dateKey, request.requestedClockIn) : before.clockIn,
          clockOut: request.requestedClockOut ? seoulLocalTimeIso(request.dateKey, request.requestedClockOut) : before.clockOut,
          corrected: true,
          correctionRequestId: request.id,
          correctionReason: request.reason,
          updatedAt: stamp,
          updatedByUid: identity.uid || '',
          updatedByName: identity.name || identity.email || '관리자',
          source: 'CORRECTION_APPROVED'
        }, request.uid, request.dateKey);
        if (record.clockIn && record.clockOut && !(Date.parse(record.clockOut) > Date.parse(record.clockIn))) {
          return failure('기존 출퇴근 기록과 합치면 퇴근이 출근보다 늦지 않습니다. 정정 시각을 확인해 주세요.');
        }
        updates[recordPath] = record;
      }
      const audit = buildAttendanceAudit({ action: decision === 'APPROVED' ? 'CORRECTION_APPROVED' : 'CORRECTION_REJECTED', before, after: record || decided, identity, now: stamp, reason: request.reason, requestId });
      updates[`${PATHS.attendanceAudit}/${key}/${request.dateKey}/${audit.id}`] = audit;
      await store.update('', updates);
      return { success: true, request: decided, record, audit };
    },

    async saveDeskScheduleEntry(payload = {}, identity = {}) {
      const entry = scheduleEntry(payload.entry, payload.entry?.id);
      const key = monthKey(payload.monthKey || entry.date.slice(0, 7));
      if (!rtdbKey(entry.id)) return failure('일정 ID가 올바르지 않습니다.');
      const invalid = validateSchedule(entry, key);
      if (invalid) return failure(invalid);
      if (payload.recommendation) return assignRecommendation({store,loadStaffDirectory,now,identity,key,entry,guard:payload.recommendation});
      const original = payload.previousEntry ? scheduleEntry(payload.previousEntry) : null;
      if (original && (original.id !== entry.id || !dateKey(original.date))) return failure('수정할 일정이 올바르지 않습니다.');
      const sourceKey = original ? original.date.slice(0,7) : key;
      const target = await scheduleBucket(store, key);
      const source = sourceKey === key ? target : await scheduleBucket(store, sourceKey);
      const old = source.rows[entry.id];
      if (original && JSON.stringify(old) !== JSON.stringify(original))
        return failure('원본 일정이 변경되거나 삭제되었습니다. 새로고침 후 다시 확인해 주세요.');
      if (source !== target && target.rows[entry.id]) return failure('선택한 월에 같은 일정이 이미 있습니다.');
      const updates = {};
      const latestVersions = {};
      const timestamp = now();
      const recordDay = (month, date, before, rows) => {
        const version = buildScheduleVersion({date, before, after:scheduleEntriesForDate(rows,date), identity, now:timestamp});
        updates[`${PATHS.scheduleHistory}/${month}/${date}/${version.id}`] = version;
        latestVersions[date] = compactScheduleVersion(version);
      };
      if (old && old.date !== entry.date) {
        const before = scheduleEntriesForDate(source.rows, old.date);
        delete source.rows[entry.id];
        if (source !== target) updates[`${source.path}/${entry.id}`] = null;
        recordDay(sourceKey,old.date,before,source.rows);
      }
      const before = scheduleEntriesForDate(target.rows, entry.date);
      target.rows[entry.id] = entry;
      updates[`${target.path}/${entry.id}`] = entry;
      recordDay(key,entry.date,before,target.rows);
      // Move across days/months and write both histories as one multi-location write.
      await store.update('', updates);
      return {success:true, monthKey:key, entry, latestVersion:latestVersions[entry.date], latestVersions};
    },

    async deleteDeskScheduleEntry(payload = {}, identity = {}) {
      const key = monthKey(payload.monthKey);
      const id = rtdbKey(payload.id);
      if (!key) return failure('monthKey가 올바르지 않습니다.');
      if (!id) return failure('삭제할 일정 ID가 없습니다.');
      const {rows:current, path} = await scheduleBucket(store, key);
      const existing = current[id];
      if (payload.previousEntry !== undefined && (!payload.previousEntry?.id ||
          JSON.stringify(existing) !== JSON.stringify(scheduleEntry(payload.previousEntry)))) return scheduleChanged();
      if (!existing) return failure('삭제할 근무 일정을 찾을 수 없습니다.');
      const before = scheduleEntriesForDate(current, existing.date);
      delete current[id];
      const after = scheduleEntriesForDate(current, existing.date);
      const version = buildScheduleVersion({ date: existing.date, before, after, identity, now: now() });
      await store.update('', {
        [`${path}/${id}`]: null,
        [`${PATHS.scheduleHistory}/${key}/${existing.date}/${version.id}`]: version
      });
      return { success: true, monthKey: key, id, latestVersion: compactScheduleVersion(version) };
    },

    async batchUpdateDeskScheduleEntries(payload = {}, identity = {}) {
      const key = monthKey(payload.monthKey);
      if (!key) return failure('monthKey가 올바르지 않습니다.');
      const requestedDeleteIds = (Array.isArray(payload.deleteIds) ? payload.deleteIds : [])
        .map(id => String(id || '').trim()).filter(Boolean);
      const deleteIds = requestedDeleteIds.map(id => rtdbKey(id));
      if (deleteIds.some(id => !id)) return failure('삭제할 일정 ID가 올바르지 않습니다.');
      const entries = (Array.isArray(payload.entries) ? payload.entries : []).map(item => scheduleEntry(item, item?.id)).filter(item => !RETIRED_WORKERS.has(item.worker));
      for (const entry of entries) {
        if (!rtdbKey(entry.id)) return failure('일정 ID가 올바르지 않습니다.');
        const invalid = validateSchedule(entry, key);
        if (invalid) return failure(invalid);
      }
      const {rows:current, path} = await scheduleBucket(store, key);
      const affectedDates = new Set();
      deleteIds.forEach(id => {
        if (current[id]?.date) affectedDates.add(current[id].date);
      });
      entries.forEach(entry => {
        if (current[entry.id]?.date) affectedDates.add(current[entry.id].date);
        affectedDates.add(entry.date);
      });
      if (payload.reviewedDays !== undefined) {
        if (deleteIds.some(id => !current[id])) return scheduleChanged();
        const conflict = await checkReviewedSchedule(store, key, current, payload.reviewedDays, affectedDates);
        if (conflict) return conflict;
      }
      const beforeByDate = Object.fromEntries([...affectedDates].map(day => [day, scheduleEntriesForDate(current, day)]));
      deleteIds.forEach(id => delete current[id]);
      entries.forEach(entry => { current[entry.id] = entry; });
      const updates = {};
      deleteIds.forEach(id => { updates[`${path}/${id}`] = null; });
      entries.forEach(entry => { updates[`${path}/${entry.id}`] = entry; });
      const latestVersions = {};
      affectedDates.forEach(day => {
        const version = buildScheduleVersion({
          date: day,
          before: beforeByDate[day] || [],
          after: scheduleEntriesForDate(current, day),
          identity,
          now: now()
        });
        updates[`${PATHS.scheduleHistory}/${key}/${day}/${version.id}`] = version;
        latestVersions[day] = compactScheduleVersion(version);
      });
      if (Object.keys(updates).length) await store.update('', updates);
      return { success: true, monthKey: key, entries, deletedIds: deleteIds, latestVersions };
    },

    async getDeskDailyJournalData(payload = {}) {
      const key = dateKey(payload.dateKey);
      if (!key) return failure('dateKey가 올바르지 않습니다.');
      const stored = await store.get(`${PATHS.journal}/${key}`) || {};
      const tasks = Object.entries(stored.tasks || {}).map(([id, item]) => dailyTask(item, id, key, "")).filter(item => !item.deleted).sort(compareDailyTasks);
      const memos = Object.entries(stored.memos || {}).map(([id, item]) => dailyMemo(item, id, key, now())).sort(compareDailyMemos);
      return { success: true, dateKey: key, tasks, memos };
    },

    async getDeskDailyJournalPendingTasks(payload = {}) {
      const before = dateKey(payload.beforeDateKey || payload.dateKey);
      if (!before) return failure('기준 날짜가 올바르지 않습니다.');
      const workers = new Set((Array.isArray(payload.workers) ? payload.workers : []).map(workerKey).filter(Boolean));
      const seen = new Set();
      const tasks = [];
      const add = (raw, id, fallbackDate) => {
        const task = dailyTask(raw, id, fallbackDate, "");
        if (!task.id || seen.has(task.id) || !task.dateKey || task.dateKey >= before || task.completed || task.deleted) return;
        if (!isSharedTask(task) && workers.size && !workers.has(workerKey(task.worker))) return;
        seen.add(task.id);
        tasks.push(task);
      };
      // Canonical journal wins over the acceleration index, including completed/deleted records.
      const [journal, indexed] = await Promise.all([store.get(PATHS.journal), store.get(PATHS.pending)]);
      const canonicalIds = new Set();
      for (const [storedDate, day] of Object.entries(journal || {})) {
        for (const [id, item] of Object.entries(day?.tasks || {})) {
          canonicalIds.add(id);
          add(item, id, storedDate);
        }
      }
      for (const [id, item] of Object.entries(indexed || {})) {
        if (!canonicalIds.has(id) && item && typeof item === 'object') add(item, id, item.dateKey);
      }
      tasks.sort(compareDailyTasks);
      return { success: true, beforeDateKey: before, includeSharedCarryover: true, tasks };
    },

    async getDeskDailyJournalTaskLedger(payload = {}) {
      const stored = await store.get(PATHS.journal) || {};
      const includeShared = Boolean(payload.includeShared);
      const includeRoutine = Boolean(payload.includeRoutine);
      const tasks = [];
      for (const [storedDate, day] of Object.entries(stored)) {
        for (const [id, raw] of Object.entries(day?.tasks || {})) {
          const task = dailyTask(raw, id, storedDate, "");
          if (!includeShared && isSharedTask(task)) continue;
          if (!includeRoutine && (task.dateKey === '2099-12-31' || workerKey(task.worker) === workerKey('루틴업무'))) continue;
          tasks.push(task);
        }
      }
      tasks.sort((left, right) => {
        const leftStamp = String(left.updatedAt || left.createdAt || left.dateKey);
        const rightStamp = String(right.updatedAt || right.createdAt || right.dateKey);
        return rightStamp.localeCompare(leftStamp) || right.id.localeCompare(left.id);
      });
      return {
        success: true,
        tasks,
        summary: {
          total: tasks.length,
          pending: tasks.filter(item => !item.completed && !item.deleted).length,
          completed: tasks.filter(item => item.completed && !item.deleted).length,
          deleted: tasks.filter(item => item.deleted).length,
          needsFollowup: tasks.filter(item => !item.completed && !item.deleted && (item.progressStatus === '확인 필요' || item.unresolvedReason || item.nextAction)).length
        }
      };
    },

    ...createJournalTaskMethods({ store, now, journalPath: PATHS.journal, pendingPath: PATHS.pending }),

    async saveDeskDailyJournalMemo(payload = {}) {
      const key = dateKey(payload.dateKey || payload.memo?.dateKey);
      if (!key) return failure('dateKey가 올바르지 않습니다.');
      const memo = dailyMemo(payload.memo, payload.memo?.id, key, now());
      if (!rtdbKey(memo.id)) return failure('기록 ID가 올바르지 않습니다.');
      if (!memo.worker) return failure('기록 근무자 이름이 필요합니다.');
      if (!memo.text) return failure('기록 내용을 입력해 주세요.');
      const path = `${PATHS.journal}/${key}/memos/${memo.id}`;
      const expected = payload.expectedVersions;
      if (expected !== undefined && (!Array.isArray(expected) || !expected.length || expected.length > 3 ||
          expected.some(value => value !== null && typeof value !== 'string'))) return failure('수정 기준이 올바르지 않습니다.');
      const version = item => journalMemoVersion(item, memo.id, key, now);
      const requested = version(memo);
      const saved = await store.transaction(path, prior => {
        if (expected && version(prior) !== requested && !expected.includes(version(prior))) return prior ?? null;
        const next = { ...memo };
        if (prior?.source === 'mini-office') {
          for (const field of ['source','startedAt','completedAt','completedBy','completedByUid']) next[field] = prior[field] || '';
        }
        return next;
      });
      if (version(saved) !== requested) {
        return { success: false, journalConflict: true, currentMemo: saved || null, message: '원본 기록이 수정되었거나 삭제되었습니다.' };
      }
      return { success: true, dateKey: key, memo: saved };
    },

    async deleteDeskDailyJournalMemo(payload = {}) {
      const key = dateKey(payload.dateKey);
      const id = rtdbKey(payload.id);
      if (!key) return failure('dateKey가 올바르지 않습니다.');
      if (!id) return failure('삭제할 기록 ID가 없습니다.');
      const expected = payload.expectedVersion;
      if (expected !== undefined && (typeof expected !== 'string' || !expected)) return failure('삭제 기준이 올바르지 않습니다.');
      const remaining = await store.transaction(`${PATHS.journal}/${key}/memos/${id}`, prior => {
        if (prior && expected !== undefined && journalMemoVersion(prior, id, key, now) !== expected) return prior;
        return null;
      });
      if (remaining) return {success:false, journalConflict:true, currentMemo:remaining, message:'삭제 전에 원본이 변경되었습니다.'};
      return { success: true, dateKey: key, id };
    },

    async getDeskSuppliesData() {
      const stored = await store.get(PATHS.supplies);
      const seeded = !stored || typeof stored !== 'object' || !Object.keys(stored).length;
      return { success: true, data: suppliesData(stored), seeded };
    },

    async adjustDeskSupplyConsumable(payload = {}, identity = {}) {
      const id = String(payload.id || '').trim();
      const itemName = String(payload.itemName || '').trim();
      const productName = String(payload.productName || '').trim();
      const unit = String(payload.unit || '').trim();
      const branch = String(payload.branch || '').trim();
      const delta = Number(payload.delta || 0);
      if (!id) return failure('품목 ID가 없습니다.');
      if (!SUPPLY_BRANCHES.includes(branch)) return failure('조정할 관 정보가 올바르지 않습니다.');
      if (!Number.isFinite(delta) || !delta) return failure('조정 수량이 없습니다.');
      if (payload.expectedQty !== undefined && (!Number.isFinite(payload.expectedQty) || payload.expectedQty < 0)) {
        return failure('기존 수량을 확인할 수 없습니다. 다시 조회해 주세요.');
      }
      let changed = false;
      let missing = false;
      let disabled = false;
      const stored = await store.transaction(PATHS.supplies, current => {
        // Firebase may first invoke this callback with a stale local cache.
        // Keep the last attempt's outcome, not an earlier cache miss.
        changed = false;
        missing = false;
        disabled = false;
        const data = suppliesData(current);
        const target = data.consumables.find(item => item.id === id) || data.consumables.find(item => (
          itemName && productName && unit &&
          item.itemName === itemName && item.productName === productName && item.unit === unit
        ));
        const stock = target?.branchStocks?.[branch];
        if (!target || !stock) {
          missing = true;
          // Returning undefined aborts before Firebase can retry with server data.
          return current ?? null;
        }
        if (stock.maxQty === 0) { disabled = true; return current ?? null; }
        const beforeQty = Number(stock.qty || 0);
        if (payload.expectedQty !== undefined && beforeQty !== payload.expectedQty) {
          changed = true;
          return current ?? null;
        }
        const afterQty = Math.max(0, Math.min(stock.maxQty, beforeQty + delta));
        const appliedDelta = afterQty - beforeQty;
        stock.qty = afterQty;
        if (appliedDelta) {
          target.changeHistory = [{
            id: `supply_change_${newId().slice(0, 12)}`,
            itemName: target.itemName,
            branch,
            delta: appliedDelta,
            direction: appliedDelta < 0 ? 'decrease' : 'increase',
            beforeQty,
            afterQty,
            changedAt: now(),
            changedBy: String(identity.name || identity.email || '계정 정보 없음').trim(),
            changedByUid: String(identity.uid || '').trim()
          }, ...(target.changeHistory || [])].slice(0, 50);
        }
        data.purchaseSelections = supplySelections(data.purchaseSelections, data.consumables);
        return data;
      });
      if (changed) return { ...failure('수량이 이미 변경되어 추가로 조정하지 않았습니다. 현재 수량을 확인해 주세요.'), conflict: true, data: suppliesData(stored) };
      if (missing) return failure('조정할 품목을 찾을 수 없습니다.');
      if (disabled) return failure('해당 관에서 비활성화된 품목입니다. 최대 수량을 1 이상으로 설정해 주세요.');
      return { success: true, data: suppliesData(stored) };
    },

    async saveDeskSupplyConsumable(payload = {}) {
      let item = supplyConsumable(payload.item, payload.item?.id);
      if (!item.itemName) return failure('품목명을 입력해 주세요.');
      if (!item.productName) return failure('제품명을 입력해 주세요.');
      const stored = await mutateSupplies(store, data => {
        const existing = data.consumables.find(entry => entry.id === item.id);
        if (existing) {
          item = supplyConsumable({
            ...item,
            branchStocks: preserveBranchStocks(item, existing, payload.item),
            favorite: typeof payload.item?.favorite === 'boolean' ? item.favorite : existing.favorite,
            changeHistory: Array.isArray(payload.item?.changeHistory) ? item.changeHistory : existing.changeHistory
          }, item.id);
        }
        data.consumables = [item, ...data.consumables.filter(existingItem => existingItem.id !== item.id)];
      });
      return { success: true, data: stored, item };
    },

    async deleteDeskSupplyConsumable(payload = {}) {
      const id = String(payload.id || '').trim();
      if (!id) return failure('삭제할 품목 ID가 없습니다.');
      const stored = await mutateSupplies(store, data => {
        data.consumables = data.consumables.filter(item => item.id !== id);
        Object.keys(data.purchaseSelections || {}).forEach(key => {
          if (key === id || key.startsWith(`${id}:`)) delete data.purchaseSelections[key];
        });
      });
      return { success: true, data: stored, id };
    },

    async saveDeskSupplyAsset(payload = {}) {
      const asset = supplyAsset(payload.asset, payload.asset?.id);
      if (!asset.type) return failure('물품 분류가 필요합니다.');
      if (!asset.productName) return failure('제품명을 입력해 주세요.');
      const stored = await mutateSupplies(store, data => { data.assets = [asset, ...data.assets.filter(item => item.id !== asset.id)]; });
      return { success: true, data: stored, asset };
    },

    async deleteDeskSupplyAsset(payload = {}) {
      const id = String(payload.id || '').trim();
      if (!id) return failure('삭제할 물품 ID가 없습니다.');
      const stored = await mutateSupplies(store, data => { data.assets = data.assets.filter(item => item.id !== id); });
      return { success: true, data: stored, id };
    },

    async saveDeskSupplyPurchaseState(payload = {}) {
      const stored = await mutateSupplies(store, data => {
        if (payload.purchaseSelections && typeof payload.purchaseSelections === 'object') data.purchaseSelections = supplySelections(payload.purchaseSelections, data.consumables);
        if (typeof payload.purchaseRequestTarget !== 'undefined') data.purchaseRequestTarget = String(payload.purchaseRequestTarget || '대표님').trim() || '대표님';
        if (typeof payload.purchaseRequestNote !== 'undefined') data.purchaseRequestNote = String(payload.purchaseRequestNote || '').trim();
      });
      return { success: true, data: stored };
    },

    async saveDeskSuppliesSnapshot(payload = {}) {
      if (!payload.data || typeof payload.data !== 'object' || Array.isArray(payload.data)) {
        return failure('저장할 소모품 데이터가 없습니다. 새로고침 후 다시 시도해 주세요.');
      }
      if (!payload.expectedData || typeof payload.expectedData !== 'object' || Array.isArray(payload.expectedData)) {
        throw supplySnapshotConflict('소모품 데이터가 최신 상태인지 확인할 수 없습니다. 새로고침 후 다시 시도해 주세요.');
      }
      const expectedData = suppliesData(payload.expectedData);
      const data = suppliesData(payload.data);
      const baseline = new Map(expectedData.consumables.map(item => [item.id, item]));
      const incoming = new Map((Array.isArray(payload.data.consumables) ? payload.data.consumables : []).map(item => [item?.id, item]));
      for (const item of data.consumables) {
        const existing = baseline.get(item.id);
        if (!existing) continue;
        const raw = incoming.get(item.id);
        item.branchStocks = preserveBranchStocks(item, existing, raw);
        const key = item.id + ':2관(4층)';
        if (!raw?.branchStocks?.['2관(4층)']) data.purchaseSelections[key] = expectedData.purchaseSelections[key];
      }
      // Older tabs strip fields unknown to their form when saving unrelated edits.
      const previousRequests = new Map(expectedData.purchaseCustomRequests.map(row => [row?.id, row]));
      for (const row of data.purchaseCustomRequests) {
        const previous = previousRequests.get(row?.id);
        if (!previous || !row || typeof row !== 'object') continue;
        for (const field of ['branch', 'requestUnit', 'stockId']) {
          if (row[field] === undefined && previous[field] !== undefined) row[field] = previous[field];
        }
      }
      let conflict = false;
      const stored = await store.transaction(PATHS.supplies, current => {
        conflict = false;
        if (canonicalJson(suppliesData(current)) !== canonicalJson(expectedData)) {
          conflict = true;
          return current;
        }
        return data;
      });
      if (conflict) throw supplySnapshotConflict('다른 사용자가 소모품 데이터를 변경했습니다. 새로고침 후 다시 시도해 주세요.');
      return { success: true, data: suppliesData(stored) };
    },

    async getDeskRecruitingApplicantsData(payload = {}) {
      const key = monthKey(payload.monthKey);
      const stored = await store.get(PATHS.recruiting) || {};
      const applicants = Object.entries(stored).map(([id, item]) => recruitingApplicant({ ...item, storageId: id }, id, now())).filter(item => !key || [item.interviewDate, item.nextContactAt, item.resumeReportedAt, item.directorRequestedAt, item.createdAt].some(value => String(value || '').slice(0, 7) === key)).sort(compareApplicants);
      return { success: true, monthKey: key, applicants };
    },

    async getDeskPortalConfig(payload = {}, identity = {}) {
      const path = portalConfigPath(payload.scope, payload.key);
      if (!path) return failure('허용되지 않은 포털 설정 경로입니다.');
      if (path === FIXED_PATH) {
        requireScheduleManager(identity);
        const value = await store.get(path);
        return { success: true, value: value ? fixedSnapshot(value) : null };
      }
      return { success: true, scope: payload.scope, key: payload.key, value: await store.get(path) };
    },

    async getDeskSubscriptionSyncCapabilities() {
      return { success: true, providers: subscriptionBilling.capabilities() };
    },

    async saveDeskSubscriptionSync(payload = {}, identity = {}) {
      const serviceId = String(payload.serviceId || '').trim();
      const month = String(payload.month || '').trim();
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(serviceId)) return failure('구독 ID가 올바르지 않습니다.');
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return failure('조회 월이 올바르지 않습니다.');
      if (serviceId === 'baemin' || serviceId.startsWith('custom-')) return failure('이 구독은 수동 입력만 지원합니다.');
      const path = `${PATHS.dailyConfig}/subscriptions/${serviceId}`;
      const current = await store.get(path);
      if (!current) return failure('먼저 구독 설정을 저장해 주세요.');
      if (!Object.hasOwn(payload, 'expectedValue') || canonicalJson(current) !== canonicalJson(payload.expectedValue)) {
        throw portalConfigConflict('다른 사용자가 구독 설정을 변경했습니다. 새로고침 후 다시 시도해 주세요.');
      }
      try {
        const result = await subscriptionBilling.sync({ serviceId, month });
        let conflict = false;
        const value = await store.transaction(path, latest => {
          conflict = canonicalJson(latest) !== canonicalJson(current);
          if (conflict) return latest;
          const next = structuredClone(latest);
          next.linkedPayments = { ...(next.linkedPayments || {}), [month]: result.payment };
          next.sync = { ...(next.sync || {}), status: 'success', source: result.source, sourceUrl: result.sourceUrl || '', billingPeriod: month, quality: result.payment.quality || 'estimate', lastAttemptAt: now(), lastSuccessAt: now(), error: '' };
          return next;
        });
        if (conflict) throw portalConfigConflict('동기화 중 다른 사용자가 구독 설정을 변경했습니다. 새로고침 후 다시 시도해 주세요.');
        return { success: true, value };
      } catch (error) {
        if (error instanceof ApiError) throw error;
        let conflict = false;
        const value = await store.transaction(path, latest => {
          conflict = canonicalJson(latest) !== canonicalJson(current);
          if (conflict) return latest;
          const next = structuredClone(latest);
          next.sync = { ...(next.sync || {}), status: 'error', billingPeriod: month, lastAttemptAt: now(), error: String(error.message || error).slice(0, 300) };
          return next;
        });
        if (conflict) throw portalConfigConflict('동기화 중 다른 사용자가 구독 설정을 변경했습니다. 새로고침 후 다시 시도해 주세요.');
        return { success: false, message: String(error.message || error), value };
      }
    },

    async saveDeskPortalConfig(payload = {}, identity = {}) {
      const path = portalConfigPath(payload.scope, payload.key);
      if (!path) return failure('허용되지 않은 포털 설정 경로입니다.');
      if (path === `${PATHS.dailyConfig}/subscriptions`) return failure('구독은 항목별로 저장해 주세요.');
      if (path === `${PATHS.dailyConfig}/responseLogs`) return failure('질문은 항목별로 저장해 주세요.');
      if (path === FIXED_PATH) return saveFixedSchedule(store, payload, identity, now);
      if (path === PATHS.dailyConfig + '/staffingRules') {
        if (identity.role !== 'ADMIN' && identity.permissions?.canManageSchedules !== true)
          throw new ApiError(403, 'schedule_access_required', '근무표 수정 권한이 필요합니다.');
        const invalid = validateStaffingRules(payload.value);
        if (invalid) return failure(invalid);
      }
      if (typeof payload.value === 'undefined') return failure('저장할 포털 설정 값이 없습니다.');
      if (!Object.hasOwn(payload, 'expectedValue') || typeof payload.expectedValue === 'undefined') {
        throw portalConfigConflict('포털 설정의 최신 상태를 확인할 수 없습니다. 새로고침 후 다시 시도해 주세요.');
      }
      if (path.startsWith(`${PATHS.dailyConfig}/subscriptions/`)) {
        const error = validateSubscription(payload.value);
        if (error) return failure(error);
      }
      let conflict = false;
      const value = await store.transaction(path, current => {
        conflict = false;
        if (canonicalJson(current ?? null) !== canonicalJson(payload.expectedValue)) {
          conflict = true;
          return current;
        }
        if (path.startsWith(`${PATHS.dailyConfig}/subscriptions/`)) {
          const next = structuredClone(payload.value);
          for (const [month, payment] of Object.entries(next.payments)) {
            if (canonicalJson(payment) !== canonicalJson(current?.payments?.[month] ?? null)) {
              payment.updatedAt = now();
              payment.updatedBy = String(identity.name || '');
            }
          }
          return next;
        }
        if (path.startsWith(`${PATHS.dailyConfig}/responseLogs/`)) return prepareResponseLog(payload.value, current, identity, now, String(payload.key).split('/').at(-1));
        if (path === `${PATHS.dailyConfig}/messageTemplates`) return prepareMessageTemplates(payload.value, current, identity, now);
        return payload.value;
      });
      if (conflict) throw portalConfigConflict('다른 사용자가 포털 설정을 변경했습니다. 새로고침 후 다시 시도해 주세요.');
      return { success: true, scope: payload.scope, key: payload.key, value };
    },

    async saveDeskRecruitingApplicant(payload = {}) {
      const applicant = recruitingApplicant(payload.applicant, payload.applicant?.id, now());
      if (!applicant.applicantName) return failure('지원자명을 입력해 주세요.');
      const storageId = recruitingStorageId(applicant.storageId || applicant.id);
      if (!storageId) return failure('지원자 저장 키가 올바르지 않습니다. 새로고침 후 다시 시도해 주세요.');
      applicant.storageId = storageId;
      const expected = payload.expectedUpdatedAt;
      const timestamp = now();
      let conflict;
      const saved = await store.transaction(`${PATHS.recruiting}/${storageId}`, current => {
        const version = current?.updatedAt || current?.createdAt;
        conflict = expected !== undefined && (expected === null ? !!current :
          !current || (version && version !== expected));
        if (conflict) return current ?? null;
        // The comment stream is written independently. A stale form must never replace it.
        return { ...applicant, updatedAt:timestamp, comments:current?.comments || [] };
      });
      if (conflict || !saved) return failure('지원자 정보가 변경되었거나 삭제되었습니다. 새로고침 후 변경 내용을 확인해 주세요.');
      return { success:true, applicant:recruitingApplicant(saved, storageId, timestamp) };
    },

    async addDeskRecruitingApplicantComment(payload = {}, identity = {}) {
      const id = String(payload.id || '').trim();
      const storageId = recruitingStorageId(payload.storageId || id);
      const content = String(payload.content || '').trim();
      if (!id) return failure('코멘트를 남길 지원자 ID가 없습니다.');
      if (!storageId) return failure('지원자 저장 키가 올바르지 않습니다. 새로고침 후 다시 시도해 주세요.');
      if (!content) return failure('코멘트 내용을 입력해 주세요.');
      if (content.length > 1000) return failure('코멘트는 1,000자 이내로 입력해 주세요.');
      const createdAt = now();
      const comment = recruitingComment({
        content,
        createdAt,
        authorUid: identity.uid,
        authorName: identity.name
      }, '', createdAt);
      const path = `${PATHS.recruiting}/${storageId}`;
      if (!await store.get(path)) return failure('지원자를 찾을 수 없습니다. 새로고침 후 다시 시도해 주세요.');
      const stored = await store.transaction(path, current => {
        if (!current || typeof current !== 'object') return null;
        const applicant = recruitingApplicant(current, storageId, createdAt);
        applicant.storageId = storageId;
        applicant.comments = [comment, ...(applicant.comments || []).filter(item => item.id !== comment.id)].slice(0, 100);
        applicant.updatedAt = createdAt;
        return applicant;
      });
      if (!stored) return failure('지원자를 찾을 수 없습니다. 새로고침 후 다시 시도해 주세요.');
      return { success: true, applicant: recruitingApplicant(stored, storageId, createdAt), comment };
    },

    async deleteDeskRecruitingApplicant(payload = {}) {
      const id = String(payload.id || '').trim();
      const storageId = recruitingStorageId(payload.storageId || id);
      if (!id) return failure('삭제할 지원자 ID가 없습니다.');
      if (!storageId) return failure('지원자 저장 키가 올바르지 않습니다. 새로고침 후 다시 시도해 주세요.');
      const remaining = await store.transaction(`${PATHS.recruiting}/${storageId}`, current => {
        const version = current?.updatedAt || current?.createdAt;
        if (version && payload.expectedUpdatedAt !== undefined && version !== payload.expectedUpdatedAt) return current;
        return null;
      });
      if (remaining) return failure('지원자 정보가 변경되어 삭제하지 않았습니다. 새로고침 후 확인해 주세요.');
      return { success: true, id, storageId };
    }
  };

  return Object.fromEntries(Object.entries(handlers).map(([name, handler]) => [name, async (payload, identity) => {
    try { return await handler(payload, identity); }
    catch (error) {
      if (error instanceof ApiError) throw error;
      return failure(`${errorPrefix(name)}: ${error.message}`);
    }
  }]));
}

const FIXED_PATH = PATHS.dailyConfig + '/fixedSchedule';
const fixedSlots = [
  ['open_0930', '09:30', '10:00'],
  ...Array.from({length:12}, (_,i) => ['slot_' + (10+i) + '00', (10+i) + ':00', (11+i) + ':00']),
  ['close_2230', '22:00', '22:30']
];
const fixedStatuses = new Set(['regular','available','partial','consult','unavailable']);

function requireScheduleManager(identity) {
  if (identity.role !== 'ADMIN' && identity.permissions?.canManageSchedules !== true)
    throw new ApiError(403, 'schedule_access_required', '근무표 수정 권한이 필요합니다.');
}

// RTDB omits empty arrays. A revision still distinguishes a cleared schedule from an uninitialized one.
function fixedSnapshot(value) {
  return { ...value, entries: value.entries ?? [], hiddenWorkers: value.hiddenWorkers ?? [] };
}

async function saveFixedSchedule(store, payload, identity, now) {
  requireScheduleManager(identity);
  const { entries, hiddenWorkers } = payload.value || {};
  if (!Array.isArray(entries) || !Array.isArray(hiddenWorkers)) return failure('고정 스케줄을 확인해 주세요.');
  const name = value => typeof value === 'string' && value.trim() && value.length <= 100 ? canonicalWorker(value) : '';
  const hidden = new Set(hiddenWorkers.map(name));
  if (hidden.has('')) return failure('숨긴 근무자 이름을 확인해 주세요.');
  const cells = new Map();
  for (const item of entries) {
    const worker = name(item?.worker);
    const { weekday, slotKey, status, reason = '' } = item || {};
    if (!worker || !Number.isInteger(weekday) || weekday < 0 || weekday > 6 ||
        !fixedSlots.some(([key]) => key === slotKey) || !fixedStatuses.has(status) || typeof reason !== 'string')
      return failure('근무자, 요일, 시간대와 상태를 확인해 주세요.');
    const id = JSON.stringify([worker, weekday, slotKey]);
    if (cells.has(id)) return failure('같은 시간대에 중복된 고정 스케줄이 있습니다.');
    cells.set(id, { worker, weekday, slotKey, status, reason:reason.trim() });
  }
  const next = {
    revision:newId(), updatedAt:now(), updatedBy:String(identity.name || ''),
    seeded:payload.seeded === true && payload.expectedRevision === null,
    entries:[...cells.values()], hiddenWorkers:[...hidden]
  };
  const saved = await store.transaction(FIXED_PATH, current =>
    (current?.revision ?? null) === payload.expectedRevision ? next : (current ?? null));
  if (saved?.revision !== next.revision)
    throw portalConfigConflict('다른 PC에서 고정 스케줄을 변경했습니다. 최신 일정과 비교해 주세요.');
  return { success:true, value:fixedSnapshot(saved) };
}

function availableInFixedSchedule(fixed, entry) {
  if (fixed.hiddenWorkers?.includes(entry.worker) || entry.start < '09:30' || entry.end > '22:30') return false;
  const day = new Date(entry.date + 'T00:00:00Z').getUTCDay();
  const cells = (fixed.entries || []).filter(e => e.worker === entry.worker && e.weekday === day);
  return fixedSlots.every(([key, from, to]) => to <= entry.start || from >= entry.end ||
    cells.some(e => e.slotKey === key && ['regular','available'].includes(e.status) && !e.reason?.includes('상주')));
}

function validateStaffingRules(value) {
  const integer=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;
  const rules=value?.rules??[];
  if(!integer(value?.minimum,1,50)||!Array.isArray(rules)||rules.length>336||
     Object.keys(value).some(k=>!['minimum','rules'].includes(k)))return '최소 인원 기준이 올바르지 않습니다.';
  const end=Array(7).fill(0);
  for(const r of rules){
    if(!integer(r?.weekday,0,6)||!integer(r.from,0,1439)||!integer(r.to,r.from+1,1440)||
       !integer(r.minimum,0,50)||Object.keys(r).length!==4)return '요일, 시간, 인원을 확인해 주세요.';
    if(r.from<end[r.weekday])return '같은 요일에 겹치는 시간 기준이 있습니다.';
    end[r.weekday]=r.to;
  }
  return '';
}

// Recommended placements must still match the full, unfiltered day at commit.
// A transaction may run more than once before the Realtime Database write wins.
async function assignRecommendation({store,loadStaffDirectory,now,identity,key,entry,guard}) {
  if(!normalizeTime(entry.start)||!normalizeTime(entry.end)||entry.start>=entry.end||
     !Array.isArray(guard.day)||!Object.hasOwn(guard,'rules')||
     Date.parse(seoulLocalTimeIso(entry.date,entry.start))<Date.parse(now()))
    return failure('배치할 날짜와 시간을 다시 확인해 주세요.');
  const [staff,config,fixed]=await Promise.all([
    loadStaffDirectory(), store.get(PATHS.dailyConfig+'/staffingRules'), store.get(FIXED_PATH)
  ]);
  if (!fixed?.revision || fixed.revision !== guard.fixedRevision || !availableInFixedSchedule(fixed,entry))
    return failure('고정 스케줄을 다시 확인해야 합니다. 추천을 다시 열어 주세요.');
  const matches=staff.filter(s=>canonicalWorker(s.name)===entry.worker);
  if(matches.length!==1||String(matches[0].status||'ACTIVE').toUpperCase()!=='ACTIVE')
    return failure('재직 중인 근무자를 확인할 수 없습니다.');
  if(canonicalJson(config??null)!==canonicalJson(guard.rules))
    return failure('최소 인원 기준이 변경되었습니다. 기준을 다시 불러와 주세요.');
  const expected=guard.day.map(row=>scheduleEntry(row,row.id)).sort(compareScheduleEntries);
  let conflict='',version;
  await store.transaction(PATHS.schedule+'/'+key,month=>{
    conflict='';
    const source=month?.entries??month??{};
    const rows=Object.fromEntries(Object.entries(source).map(([id,r])=>[id,scheduleEntry(r,id)]));
    const before=scheduleEntriesForDate(rows,entry.date);
    if(Object.hasOwn(source,entry.id)||canonicalJson(before)!==canonicalJson(expected)){
      conflict='근무표가 변경되었습니다. 새로고침 후 다시 확인해 주세요.';
      return month??null;
    }
    if(before.some(s=>s.worker===entry.worker&&(s.unavailable||s.resident||!normalizeTime(s.start)||
       !normalizeTime(s.end)||s.end<=s.start||(s.start<entry.end&&entry.start<s.end)))){
      conflict='이미 배치되었거나 근무할 수 없는 시간입니다.';
      return month;
    }
    const after=[...before,entry].sort(compareScheduleEntries);
    version=buildScheduleVersion({date:entry.date,before,after,identity,now:now()});
    return {...(month?.entries?month:{}),entries:{...source,[entry.id]:entry}};
  });
  if(conflict)return failure(conflict);
  const result={success:true,monthKey:key,entry};
  try {
    await store.set(PATHS.scheduleHistory+'/'+key+'/'+entry.date+'/'+version.id,version);
    result.latestVersion=compactScheduleVersion(version);
  } catch {
    result.warning='근무 배치는 저장됐지만 변경 이력을 남기지 못했습니다.';
  }
  return result;
}

function validateSchedule(entry, key) {
  if (!key) return 'monthKey가 올바르지 않습니다.';
  if (!entry.date || entry.date.slice(0, 7) !== key) return '근무일과 monthKey가 일치하지 않습니다.';
  const day = new Date(entry.date + 'T00:00:00Z');
  if (!dateKey(entry.date) || !Number.isFinite(day.getTime()) || day.toISOString().slice(0,10) !== entry.date) return '유효한 근무일을 입력해 주세요.';
  if (!entry.worker) return '근무자 이름이 필요합니다.';
  if (RETIRED_WORKERS.has(entry.worker)) return '퇴사자는 근무표에 저장할 수 없습니다.';
  if (!entry.resident && !entry.unavailable) {
    const start = timeMinutes(entry.start);
    const end = timeMinutes(entry.end);
    if (start === null || end === null) return '시작/종료 시간이 필요합니다.';
    if (end <= start) return '종료 시간은 시작 시간보다 늦어야 합니다.';
  }
  return '';
}

function portalConfigPath(scopeValue, keyValue) {
  const scope = String(scopeValue || '').trim();
  const key = String(keyValue || '').trim().replace(/^\/+|\/+$/g, '');
  const dailyAllowed = /^(fixedSchedule|staffingRules|subscriptions(?:\/[A-Za-z0-9_-]{1,100})?|memoTemplates|memoTypes|responseGuides|messageTemplates|responseLogs(?:\/[A-Za-z0-9_.:-]{1,160})?)$/;
  const tuitionAllowed = /^(parentReplyTemplates|carryoverSuppressions\/\d{2}-\d{2}s?)$/;
  if (scope === 'daily' && dailyAllowed.test(key)) return `${PATHS.dailyConfig}/${key}`;
  if (scope === 'tuition' && tuitionAllowed.test(key)) return `${PATHS.tuitionConfig}/${key}`;
  return '';
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function supplySnapshotConflict(message) {
  return new ApiError(409, 'supplies_snapshot_conflict', message);
}

function portalConfigConflict(message) {
  return new ApiError(409, 'portal_config_conflict', message);
}

function recruitingStorageId(value) {
  return rtdbKey(value);
}

// Normalization fills absent keys with zeros. Restore archived stock and
// protect the new floor from a snapshot sent by a previously opened portal.
function preserveBranchStocks(item, existing, raw) {
  const stocks = { ...item.branchStocks, '3관': existing.branchStocks['3관'] };
  if (!raw?.branchStocks?.['2관(4층)']) stocks['2관(4층)'] = existing.branchStocks['2관(4층)'];
  return stocks;
}

async function mutateSupplies(store, mutation) {
  const stored = await store.transaction(PATHS.supplies, current => {
    const data = suppliesData(current);
    mutation(data);
    data.purchaseSelections = supplySelections(data.purchaseSelections, data.consumables);
    return data;
  });
  return suppliesData(stored);
}

function failure(message) { return { success: false, message }; }

function scheduleChanged() {
  return { ...failure('확인한 근무표가 변경되거나 삭제되었습니다. 새로고침 후 내용을 다시 확인해 주세요.'), scheduleConflict: true };
}

// Check the days shown to the operator, including an empty destination and the source
// of a copy across months. Omission remains compatible with older, already open tabs.
async function checkReviewedSchedule(store, key, current, reviewedDays, affectedDates) {
  const invalid = () => failure('근무표의 확인 범위가 올바르지 않습니다.');
  if (!reviewedDays || typeof reviewedDays !== 'object' || Array.isArray(reviewedDays)) return invalid();
  const days = Object.keys(reviewedDays);
  if (!days.length || days.length > 7 || days.some(day => !dateKey(day) || !Array.isArray(reviewedDays[day]))) return invalid();
  if ([...affectedDates].some(day => !days.includes(day))) return scheduleChanged();
  if (new Set([key, ...days.map(day => day.slice(0, 7))]).size > 2) return invalid();
  const rowsByMonth = new Map([[key, current]]);
  for (const day of days) {
    const month = day.slice(0, 7);
    if (!rowsByMonth.has(month)) rowsByMonth.set(month, (await scheduleBucket(store, month)).rows);
    const actual = scheduleEntriesForDate(rowsByMonth.get(month), day);
    const expected = reviewedDays[day];
    if (actual.length !== expected.length) return scheduleChanged();
    const seen = new Set();
    for (const row of expected) {
      if (!row?.id || row.date !== day || seen.has(row.id)) return invalid();
      seen.add(row.id);
      const found = rowsByMonth.get(month)[row.id];
      if (!found || RETIRED_WORKERS.has(found.worker) || JSON.stringify(found) !== JSON.stringify(scheduleEntry(row))) return scheduleChanged();
    }
  }
  return null;
}

async function scheduleBucket(store, key) {
  const base = `${PATHS.schedule}/${key}`;
  const stored = await store.get(base);
  const source = stored?.entries && typeof stored.entries === 'object' ? stored.entries : stored;
  const path = source === stored && stored && Object.keys(stored).length ? base : base+'/entries';
  const rows = Object.fromEntries(Object.entries(source || {}).map(([id, item]) => {
    const entry = scheduleEntry(item, id);
    return [entry.id, entry];
  }).filter(([, item]) => item.id && item.date));
  return {rows, path};
}

function scheduleEntriesForDate(entriesMap, day) {
  return Object.values(entriesMap || {})
    .filter(item => item.date === day && !RETIRED_WORKERS.has(item.worker))
    .map(item => scheduleEntry(item, item.id))
    .sort(compareScheduleEntries);
}

function scheduleHistoryVersion(item = {}, fallbackId = '') {
  return {
    id: String(item.id || fallbackId || '').trim(),
    dateKey: dateKey(item.dateKey),
    createdAt: String(item.createdAt || '').trim(),
    actorUid: String(item.actorUid || '').trim(),
    actorName: String(item.actorName || '계정 정보 없음').trim(),
    summary: String(item.summary || '근무표 변경').trim(),
    entries: (Array.isArray(item.entries) ? item.entries : []).map(entry => scheduleEntry(entry, entry?.id)).sort(compareScheduleEntries),
    beforeEntries: (Array.isArray(item.beforeEntries) ? item.beforeEntries : []).map(entry => scheduleEntry(entry, entry?.id)).sort(compareScheduleEntries),
    changes: item.changes && typeof item.changes === 'object' ? item.changes : { added: [], updated: [], deleted: [] }
  };
}

function buildScheduleVersion({ date, before, after, identity = {}, now }) {
  const beforeMap = Object.fromEntries((before || []).map(item => [item.id, item]));
  const afterMap = Object.fromEntries((after || []).map(item => [item.id, item]));
  const added = (after || []).filter(item => !beforeMap[item.id]);
  const deleted = (before || []).filter(item => !afterMap[item.id]);
  const updated = (after || []).filter(item => beforeMap[item.id] && JSON.stringify(beforeMap[item.id]) !== JSON.stringify(item))
    .map(item => ({ before: beforeMap[item.id], after: item }));
  const total = added.length + updated.length + deleted.length;
  let summary = `근무 일정 ${total}건 변경`;
  if (total === 1 && added.length) summary = `${added[0].worker} 일정 추가`;
  if (total === 1 && updated.length) summary = `${updated[0].after.worker} 일정 수정`;
  if (total === 1 && deleted.length) summary = `${deleted[0].worker} 일정 삭제`;
  return scheduleHistoryVersion({
    id: newId(),
    dateKey: date,
    createdAt: String(now || new Date().toISOString()),
    actorUid: String(identity.uid || '').trim(),
    actorName: String(identity.name || identity.email || '계정 정보 없음').trim(),
    summary,
    entries: after,
    beforeEntries: before,
    changes: { added, updated, deleted }
  });
}

function compactScheduleVersion(version) {
  return {
    id: version.id,
    dateKey: version.dateKey,
    createdAt: version.createdAt,
    actorUid: version.actorUid,
    actorName: version.actorName,
    summary: version.summary,
    entryCount: version.entries.length
  };
}

function normalizeTime(value) {
  const time = String(value || '').trim();
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : '';
}

function seoulDateKey(value) {
  const date = new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(date);
}

function seoulLocalTimeIso(day, time) {
  const normalized = normalizeTime(time);
  return normalized ? new Date(`${day}T${normalized}:00+09:00`).toISOString() : '';
}

function attendanceRecord(item = {}, fallbackUid = '', fallbackDate = '') {
  const source = item && typeof item === 'object' ? item : {};
  return {
    uid: String(source.uid || fallbackUid || '').trim(),
    name: String(source.name || '').trim(),
    role: String(source.role || '').trim(),
    dateKey: dateKey(source.dateKey || fallbackDate),
    scheduledStart: normalizeTime(source.scheduledStart),
    scheduledEnd: normalizeTime(source.scheduledEnd),
    clockIn: String(source.clockIn || '').trim(),
    clockOut: String(source.clockOut || '').trim(),
    corrected: Boolean(source.corrected),
    correctionRequestId: String(source.correctionRequestId || '').trim(),
    correctionReason: String(source.correctionReason || '').trim(),
    source: String(source.source || '').trim(),
    updatedAt: String(source.updatedAt || '').trim(),
    updatedByUid: String(source.updatedByUid || '').trim(),
    updatedByName: String(source.updatedByName || '').trim()
  };
}

function attendanceRequest(item = {}, fallbackId = '', fallbackMonth = '') {
  const source = item && typeof item === 'object' ? item : {};
  return {
    id: String(source.id || fallbackId || '').trim(),
    uid: String(source.uid || '').trim(),
    name: String(source.name || '').trim(),
    dateKey: dateKey(source.dateKey || `${fallbackMonth}-01`),
    requestedClockIn: normalizeTime(source.requestedClockIn),
    requestedClockOut: normalizeTime(source.requestedClockOut),
    reason: String(source.reason || '').trim(),
    status: ['PENDING', 'APPROVED', 'REJECTED'].includes(source.status) ? source.status : 'PENDING',
    adminNote: String(source.adminNote || '').trim(),
    createdAt: String(source.createdAt || '').trim(),
    updatedAt: String(source.updatedAt || '').trim(),
    createdByUid: String(source.createdByUid || '').trim(),
    decidedAt: String(source.decidedAt || '').trim(),
    decidedByUid: String(source.decidedByUid || '').trim(),
    decidedByName: String(source.decidedByName || '').trim()
  };
}

function compareAttendanceRecords(left, right) {
  return String(right.dateKey || right.createdAt || '').localeCompare(String(left.dateKey || left.createdAt || '')) || String(left.name || '').localeCompare(String(right.name || ''), 'ko');
}

function flattenAttendanceRecords(tree, key) {
  const records = [];
  for (const [day, workers] of Object.entries(tree || {})) {
    for (const [uid, item] of Object.entries(workers || {})) {
      const record = attendanceRecord(item, uid, day);
      if (record.uid && record.dateKey?.startsWith(key)) records.push(record);
    }
  }
  return records.sort(compareAttendanceRecords);
}

function flattenAttendanceAudits(tree, key) {
  const audits = [];
  for (const [day, entries] of Object.entries(tree || {})) {
    for (const [id, item] of Object.entries(entries || {})) {
      if (!item || typeof item !== 'object') continue;
      audits.push({ ...item, id: String(item.id || id), dateKey: dateKey(item.dateKey || day) });
    }
  }
  return audits.filter(item => item.dateKey?.startsWith(key)).sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')));
}

function isoMinutes(value) {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date).split(':').map(Number);
  return parts[0] * 60 + parts[1];
}

function timeMinutes(value) {
  const time = normalizeTime(value);
  if (!time) return null;
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

function buildAttendanceSummary(records) {
  const grouped = new Map();
  records.forEach(record => {
    const current = grouped.get(record.uid) || { uid: record.uid, name: record.name, days: 0, completedDays: 0, lateDays: 0, earlyLeaveDays: 0, correctedDays: 0, workedMinutes: 0 };
    current.name = record.name || current.name;
    current.days += 1;
    if (record.clockIn && record.clockOut) current.completedDays += 1;
    if (record.corrected) current.correctedDays += 1;
    const clockIn = isoMinutes(record.clockIn);
    const clockOut = isoMinutes(record.clockOut);
    const scheduledStart = timeMinutes(record.scheduledStart);
    const scheduledEnd = timeMinutes(record.scheduledEnd);
    if (clockIn !== null && scheduledStart !== null && clockIn > scheduledStart) current.lateDays += 1;
    if (clockOut !== null && scheduledEnd !== null && clockOut < scheduledEnd) current.earlyLeaveDays += 1;
    if (clockIn !== null && clockOut !== null && clockOut >= clockIn) current.workedMinutes += clockOut - clockIn;
    grouped.set(record.uid, current);
  });
  return [...grouped.values()].sort((left, right) => String(left.name || '').localeCompare(String(right.name || ''), 'ko'));
}

async function attendanceScheduleForWorker(store, day, identity) {
  const entries = Object.values((await scheduleBucket(store, day.slice(0, 7))).rows);
  const names = [identity.name, identity.displayName].map(workerKey).filter(Boolean);
  return entries.find(item => item.date === day && !item.resident && !item.unavailable && names.includes(workerKey(item.worker))) || {};
}

function buildAttendanceAudit({ action, before = {}, after = {}, identity = {}, now, reason = '', requestId = '' }) {
  return {
    id: `attendance_audit_${newId()}`,
    action: String(action || '').trim(),
    dateKey: dateKey(after.dateKey || before.dateKey),
    uid: String(after.uid || before.uid || '').trim(),
    name: String(after.name || before.name || '').trim(),
    before,
    after,
    reason: String(reason || '').trim(),
    requestId: String(requestId || after.id || '').trim(),
    actorUid: String(identity.uid || '').trim(),
    actorName: String(identity.name || identity.email || '계정 정보 없음').trim(),
    createdAt: String(now || new Date().toISOString())
  };
}

function latestScheduleVersions(history) {
  return Object.fromEntries(Object.entries(history || {}).map(([day, versions]) => {
    const latest = Object.entries(versions || {}).map(([id, item]) => scheduleHistoryVersion(item, id))
      .filter(item => item.createdAt)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
    return latest ? [day, compactScheduleVersion(latest)] : null;
  }).filter(Boolean));
}

function errorPrefix(name) {
  const labels = {
    getDeskScheduleMonthData: '근무표 조회 오류', getDeskScheduleDayHistory: '근무표 버전 이력 조회 오류', saveDeskScheduleEntry: '근무표 저장 오류', deleteDeskScheduleEntry: '근무표 삭제 오류', batchUpdateDeskScheduleEntries: '근무표 일괄 업데이트 오류',
    getDeskAttendanceMonthData: '근태 현황 조회 오류', saveDeskAttendancePunch: '출퇴근 기록 오류', saveDeskAttendanceCorrectionRequest: '출퇴근 정정 요청 오류', saveDeskAttendanceCorrectionDecision: '출퇴근 정정 처리 오류',
    getDeskStaffDirectory: '실무자 아이콘 연결 정보 조회 오류', getDeskDailyJournalData: '일일 업무일지 조회 오류', getDeskDailyJournalPendingTasks: '미해결 이월 업무 조회 오류', getDeskDailyJournalTaskLedger: '업무 배정 원장 조회 오류', getDeskDailyJournalTaskHistory: '업무 변경 이력 조회 오류', saveDeskDailyJournalTask: '일일 업무 저장 오류', deleteDeskDailyJournalTask: '일일 업무 삭제 오류', saveDeskDailyJournalMemo: '근무 기록 저장 오류', deleteDeskDailyJournalMemo: '근무 기록 삭제 오류',
    getDeskSuppliesData: '소모품 데이터 조회 오류', adjustDeskSupplyConsumable: '소모품 수량 조정 오류', saveDeskSupplyConsumable: '소모품 저장 오류', deleteDeskSupplyConsumable: '소모품 삭제 오류', saveDeskSupplyAsset: '물품 저장 오류', deleteDeskSupplyAsset: '물품 삭제 오류', saveDeskSupplyPurchaseState: '구매 요청 상태 저장 오류',
    getDeskRecruitingApplicantsData: '인사 관리 조회 오류', saveDeskRecruitingApplicant: '지원자 저장 오류', addDeskRecruitingApplicantComment: '지원자 코멘트 저장 오류', deleteDeskRecruitingApplicant: '지원자 삭제 오류'
  };
  return labels[name] || '데스크 API 오류';
}

function shiftDate(key, days) {
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

function validateSubscriptionDetails(value) {
  if (value.billingCycle != null && !['unknown','monthly','yearly'].includes(value.billingCycle)) return '결제 주기가 올바르지 않습니다.';
  const card=value.paymentCard;
  if (card != null && (typeof card !== 'object' || Array.isArray(card) || !['visa','shinhan','kb','samsung','hyundai','lotte','woori','hana','nh','bc','other'].includes(card.issuer) || typeof card.last4 !== 'string' || !/^[0-9]{4}$/.test(card.last4) || Object.keys(card).some(key=>!['issuer','last4'].includes(key)))) return '카드사와 카드번호 끝 4자리를 확인해 주세요.';
  return '';
}
function validateSubscription(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '구독 정보가 올바르지 않습니다.';
  if (validateSubscriptionDetails(value)) return validateSubscriptionDetails(value);
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 60) return '구독명은 60자 이내로 입력해 주세요.';
  if (typeof value.active !== 'boolean') return '구독 사용 상태가 올바르지 않습니다.';
  if (value.plan != null && (typeof value.plan !== 'string' || value.plan.length > 100)) return '요금제는 100자 이내로 입력해 주세요.';
  if (value.logo && (typeof value.logo !== 'string' || value.logo.length > 90000 || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value.logo))) return '로고 이미지 형식이 올바르지 않습니다.';
  if (!value.payments || typeof value.payments !== 'object' || Array.isArray(value.payments)) return '월별 결제 기록이 올바르지 않습니다.';
  if (value.integrationMode != null && !['manual','google-cloud-billing-export','supabase-management-estimate'].includes(value.integrationMode)) return '구독 연동 방식이 올바르지 않습니다.';
  if (value.integrationMode === 'google-cloud-billing-export' && value.id && value.id !== 'firebase') return '이 구독은 Google Cloud 결제 내보내기를 사용할 수 없습니다.';
  if (value.integrationMode === 'supabase-management-estimate' && value.id && value.id !== 'supabase') return '이 구독은 Supabase 공식 예상 비용 연동을 사용할 수 없습니다.';
  if (value.linkedPayments != null && (typeof value.linkedPayments !== 'object' || Array.isArray(value.linkedPayments))) return '연동 결제 기록이 올바르지 않습니다.';
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > 110000) return '구독 기록 용량이 너무 큽니다.';
  for (const [month, payment] of Object.entries(value.payments)) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !payment || typeof payment !== 'object') return '결제 월이 올바르지 않습니다.';
    if (validateSubscriptionDetails(payment)) return validateSubscriptionDetails(payment);
    if (!['KRW','USD'].includes(payment.currency) || !['unknown','scheduled','paid'].includes(payment.status)) return '통화 또는 결제 상태가 올바르지 않습니다.';
    if (payment.amount != null && (typeof payment.amount !== 'number' || !Number.isFinite(payment.amount) || payment.amount < 0 || payment.amount > 999999999 || (payment.currency === 'KRW' && !Number.isInteger(payment.amount)) || Math.abs(payment.amount * 100 - Math.round(payment.amount * 100)) > 0.0001)) return '금액이 올바르지 않습니다.';
    if (typeof payment.note !== 'string' || payment.note.length > 500) return '비고는 500자 이내로 입력해 주세요.';
    if (payment.date && (!/^\d{4}-\d{2}-\d{2}$/.test(payment.date) || !Number.isFinite(Date.parse(payment.date)) || new Date(payment.date).toISOString().slice(0,10) !== payment.date)) return '결제일은 유효한 날짜여야 합니다.';
  }
  for (const [month, payment] of Object.entries(value.linkedPayments || {})) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !payment || typeof payment !== 'object') return '연동 결제 월이 올바르지 않습니다.';
    if (!['KRW','USD'].includes(payment.currency) || payment.status !== 'unknown' || !['google-cloud-billing-export','supabase-management-estimate'].includes(payment.source) || payment.quality !== 'estimate') return '연동 결제 출처가 올바르지 않습니다.';
    if (typeof payment.amount !== 'number' || !Number.isFinite(payment.amount) || payment.amount < 0 || payment.amount > 999999999 || (payment.currency === 'KRW' && !Number.isInteger(payment.amount)) || Math.abs(payment.amount * 100 - Math.round(payment.amount * 100)) > 0.0001) return '연동 금액이 올바르지 않습니다.';
    if (typeof payment.note !== 'string' || payment.note.length > 500 || typeof payment.syncedAt !== 'string' || payment.syncedAt.length > 40 || typeof payment.latestExportAt !== 'string' || payment.latestExportAt.length > 80) return '연동 결제 메타데이터가 올바르지 않습니다.';
    if (payment.billingPeriod !== month) return '연동 결제 기간이 올바르지 않습니다.';
  }
  if (value.sync != null && (typeof value.sync !== 'object' || Array.isArray(value.sync) || !['success','error'].includes(value.sync.status) || String(value.sync.error || '').length > 300 || String(value.sync.source || '').length > 80 || String(value.sync.sourceUrl || '').length > 500 || String(value.sync.billingPeriod || '').length > 7 || String(value.sync.lastAttemptAt || '').length > 40 || String(value.sync.lastSuccessAt || '').length > 40)) return '구독 동기화 상태가 올바르지 않습니다.';
  return '';
}
