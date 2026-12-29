import {excludedByGraduation, stopped, tuitionRoster, settlementMonthForHistory} from './graduation.js';
import { createAssigneeHandlers } from './assignees.js';
import { createJointHandlers } from './joint.js';
import { salesBreakdown, settlementDate } from './sales.js';
import { createScheduleProfiles, difficultyByName } from './difficulty.js';
import { createHash } from 'node:crypto';
import { paymentLinkKey, paymentLinkDuplicate, validatePaymentLink } from './payment-link.js';
import {
  contactChannel,
  base64Id,
  clientRequestId,
  comparePaymentsDesc,
  followup,
  followupId,
  formatDateKey,
  formatInputAt,
  formatPaidAt,
  memo,
  memoList,
  memoWarning,
  mergePayments,
  monthIndexId,
  monthName,
  number,
  paidDateKey,
  payment,
  paymentId,
  paymentKey,
  paymentMonths,
  resolveStatus,
  snapshotId,
  sortMonths,
  studentMemoId,
  studentName,
  summaryStats,
  text,
  unpaidStatus
} from './normalizers.js';

const COLLECTIONS = Object.freeze({
  followups: 'tuitionFollowups',
  contactLogs: 'tuitionContactLogs',
  payments: 'tuitionPayments',
  deletions: 'tuitionPaymentDeletions',
  paymentChanges: 'tuitionPaymentChanges',
  paymentHistory: 'tuitionPaymentHistory',
  monthIndex: 'tuitionMonthIndex',
  statusChanges: 'tuitionStatusChanges',
  guideChanges: 'tuitionGuideAmountChanges',
  studentMemos: 'tuitionStudentMemos',
  students: 'students',
  snapshots: 'tuitionMonthSnapshots',
  paymentIndexes: 'tuitionPaymentReadIndexes',
  monthlyIndexes: 'tuitionMonthlyReadIndexes'
});

const RECENT_LIMIT = 120;
const MONTH_LIMIT = 1500;
const DAILY_LIMIT = 500;

export const TUITION_READ_METHODS = new Set([
  'getTuitionAssignees', 'getTuitionJointOptions', 'previewTuitionJointPayment', 'getTuitionAccruals', 'getTuitionDifficulty', 'getTuitionIdentityLinks', 'getTuitionBootstrapData', 'getTuitionMonthSummary', 'getTuitionStudentMonthlyHistory',
  'getTuitionStudentMemoNotes', 'getTuitionGuideCalendar', 'getTuitionGuideDashboard', 'getTuitionMonthlySalesOverview', 'getTuitionTeacherSales',
  'getTuitionInactiveStudentCandidates', 'getTuitionPaymentHistory', 'getTuitionPaymentLinkHistory', 'previewTuitionPaymentLink'
]);

export const TUITION_WRITE_METHODS = new Set([
  'saveTuitionAssignees', 'batchUpdateTuitionAssignees', 'appendTuitionJointPayment', 'saveTuitionIdentityLink', 'createTuitionMonth', 'importTuitionPaymentLink',
  'saveTuitionStatusOnly', 'saveTuitionFollowup', 'saveTuitionStudentMemo',
  'saveTuitionAmountAdjustment', 'appendTuitionPaymentEntry', 'updateTuitionPaymentEntry', 'deleteTuitionPaymentEntry'
]);

export const TUITION_METHODS = new Set([...TUITION_READ_METHODS, ...TUITION_WRITE_METHODS]);

export function createTuitionHandlers({ store, readJointAccruals, loadStaffDirectory, now = () => new Date(), timeZone = 'Asia/Seoul' }) {
  if (!store) throw new TypeError('tuition store is required.');
  const nowDate = () => {
    const value = now();
    return value instanceof Date ? value : new Date(value);
  };
  const nowIso = () => nowDate().toISOString();
  const currentMonth = () => monthName(formatDateKey(nowDate(), timeZone).slice(0,7));

  const scheduleProfiles = createScheduleProfiles(store);
  const handlers = {
    ...createAssigneeHandlers({ store, loadStaffDirectory, nowIso, isActiveStudent }),
    ...createJointHandlers({ store, readJointAccruals, planPayment, nowDate, nowIso, timeZone }),
    async getTuitionDifficulty(payload = {}) {
      const month = monthName(payload.monthName);
      if (!month) return failure('정산 월을 확인해 주세요.');
      const previous = previousMonthName(month);
      const snapshot = await store.get(key(COLLECTIONS.snapshots, snapshotId(previous)));
      if (!snapshot?.success || !Array.isArray(snapshot.rows)) return {success:true, grades:{}, reason:'전월 수강료 자료가 없습니다.'};
      const isoMonth = value => '20' + value.slice(0, 5);
      const [before, after, students, links] = await Promise.all([
        scheduleProfiles(isoMonth(previous), payload.forceRefresh === true),
        scheduleProfiles(isoMonth(month), payload.forceRefresh === true),
        loadActiveStudentDocuments(store), store.list('tuitionIdentityLinks', 5000)
      ]);
      return {success:true, grades:difficultyByName(snapshot.rows, students, links, before, after)};
    },
    async getTuitionIdentityLinks() {
      return {success:true,links:await store.list('tuitionIdentityLinks',5000)};
    },
    async saveTuitionIdentityLink(payload = {}, identity = {}) {
      if(identity.role !== 'ADMIN') return failure('학생 연결은 관리자만 저장할 수 있습니다.');
      const name=studentName(payload.studentName),id=text(payload.studentId),reason=text(payload.reason);
      if(!name || name.length>100 || id.includes('/') || id.length>200) return failure('학생 정보가 올바르지 않습니다.');
      const key='tuitionIdentityLinks/'+createHash('sha256').update(name).digest('hex'),target=id?'students/'+id:'';
      return store.transaction([key,target].filter(Boolean), docs=>{
        const student=id?docs[target]:null;
        if(id && (!student || student.isAlias || String(student.identityStatus||'').toUpperCase()==='ALIAS'))return {result:failure('계정 관리의 대표 학생을 선택해 주세요.')};
        const current=docs[key]||{},updatedAt=nowIso();
        const link={studentName:name,studentId:id,updatedAt,actorName:identity.name||'',actorUid:identity.uid||'',reason};
        const auditKey='tuitionIdentityLinkHistory/'+createHash('sha256').update(name+'|'+updatedAt+'|'+(identity.uid||'')).digest('hex');
        return {writes:{[key]:link,[auditKey]:{...link,previousStudentId:current.studentId||''}},result:{success:true,link}};
      });
    },
    async previewTuitionPaymentLink(payload = {}, identity = {}) {
      return handlers.importTuitionPaymentLink({ ...payload, previewOnly: true }, identity);
    },
    async getTuitionPaymentLinkHistory(payload = {}) {
      const month = monthName(payload.monthName);
      if (!month) return failure('월 정보가 없습니다.');
      const events = await store.listWhere(COLLECTIONS.paymentHistory, 'importMonth', '==', month, 5000);
      return { success: true, truncated: events.length === 5000, events: events.map(normalizePaymentHistoryEvent).filter(Boolean).sort((a, b) => b.changedAt.localeCompare(a.changedAt)) };
    },

    async importTuitionPaymentLink(payload = {}, identity = {}) {
      const error = validatePaymentLink(payload);
      if (error) return failure(error);
      const month = monthName(payload.monthName);
      if (!month || !studentName(payload.studentName)) return failure('월 정보 또는 학생명이 없습니다.');
      if (monthName(payload.paidAt.slice(0, 7)) !== month && monthName(payload.confirmedMonth) !== month) {
        return failure('납부일과 귀속 월이 다릅니다. 해당 행의 귀속 월을 직접 선택해 주세요.');
      }
      const record = payment({ ...payload, requestId: '', source: 'desk_portal_payment_link', originMonth: month, sourceMonth: month, sourceDueMonth: month,
        importFile: text(payload.fileName, 180), importEventType: payload.status, importOriginalPaidAt: text(payload.originalPaidAt || payload.paidAt,40), importCancelledAt: text(payload.cancelledAt,40), inputAt: formatInputAt(nowDate(), timeZone), createdAt: nowIso(), updatedAt: nowIso(), paymentType: '결제링크', entryKind: 'payment', countsAsPayment: true,
        originalPaymentKey: '', revision: '', importKey: '' });
      record.importKey = paymentLinkKey(record);
      record.requestId = `link_${record.importKey}`;
      return mutatePayment({ store, action: 'append', month, record, requestId: record.requestId, identity, nowIso, nowDate, dryRun: payload.previewOnly === true });
    },

    async getTuitionBootstrapData() {
      const months = await loadMonths(store);
      if (!months.length) return failure('Firestore 수강료 월 인덱스가 비어 있습니다. 수강료 Firebase 마이그레이션을 먼저 실행해 주세요.');
      const selectedMonth = monthName(formatDateKey(nowDate(), timeZone).slice(0, 7));
      if (!months.includes(selectedMonth)) months.unshift(selectedMonth);
      const summary = await buildMonthSummary(store, { monthName: selectedMonth, months }, currentMonth());
      return { success: true, months, selectedMonth, summary };
    },

    async getTuitionMonthSummary(payload = {}) {
      const months = await loadMonths(store);
      const selectedMonth = monthName(payload.monthName) || months[0];
      if (!selectedMonth) return failure('Firestore 수강료 월 인덱스가 비어 있습니다. 수강료 Firebase 마이그레이션을 먼저 실행해 주세요.');
      return buildMonthSummary(store, { ...payload, monthName: selectedMonth, months: months.length ? months : [selectedMonth] }, currentMonth());
    },

    async getTuitionPaymentHistory(payload = {}) {
      const requested = payment(payload.payment);
      if (!requested) return failure('조회할 수납 내역을 찾을 수 없습니다.');
      const paymentIdentity = paymentHistoryIdentity(requested);
      const stableRequestId = requested.requestId;
      const [historyDocuments, changeDocuments, deletionDocuments, currentDocument] = await Promise.all([
        store.listWhere(COLLECTIONS.paymentHistory, 'paymentIdentity', '==', paymentIdentity, 5000),
        stableRequestId ? store.listWhere(COLLECTIONS.paymentChanges, 'updatedPayment.requestId', '==', stableRequestId, 5000) : [],
        stableRequestId ? store.listWhere(COLLECTIONS.deletions, 'deletedPayment.requestId', '==', stableRequestId, 5000) : [],
        store.get(key(COLLECTIONS.payments, paymentId(requested)))
      ]);
      const events = new Map();
      historyDocuments.forEach(document => {
        const event = normalizePaymentHistoryEvent(document);
        if (event) events.set(paymentHistoryEventDedupeKey(event), event);
      });
      changeDocuments.forEach(document => {
        const before = payment(document.previousPayment);
        const after = payment(document.updatedPayment);
        if (paymentHistoryIdentity(before || after) !== paymentIdentity) return;
        const event = normalizePaymentHistoryEvent({
          ...document,
          eventId: `updated_${text(document.requestId || document.id)}`,
          action: 'updated',
          paymentIdentity,
          payment: after,
          previousPayment: before
        });
        if (event) events.set(paymentHistoryEventDedupeKey(event), event);
      });
      deletionDocuments.forEach(document => {
        const deleted = payment(document.deletedPayment);
        if (paymentHistoryIdentity(deleted) !== paymentIdentity) return;
        const event = normalizePaymentHistoryEvent({
          ...document,
          eventId: `deleted_${text(document.requestId || document.id)}`,
          action: 'deleted',
          changedAt: document.deletedAt,
          paymentIdentity,
          payment: deleted
        });
        if (event) events.set(paymentHistoryEventDedupeKey(event), event);
      });
      if (![...events.values()].some(event => event.action === 'created')) {
        const earliestChange = [...events.values()].filter(event => event.previousPayment)
          .sort((left, right) => text(left.changedAt).localeCompare(text(right.changedAt)))[0];
        const initialPayment = earliestChange?.previousPayment || payment(currentDocument) || requested;
        const createdEvent = normalizePaymentHistoryEvent({
          eventId: `created_${paymentIdentity}`,
          action: 'created',
          paymentIdentity,
          changedAt: initialPayment.createdAt || initialPayment.updatedAt,
          reason: '최초 수납 입력',
          actorName: '기존 기록',
          payment: initialPayment
        });
        if (createdEvent) events.set(paymentHistoryEventDedupeKey(createdEvent), createdEvent);
      }
      return {
        success: true,
        paymentIdentity,
        historyComplete: Boolean(stableRequestId) && historyDocuments.length < 5000 && changeDocuments.length < 5000 && deletionDocuments.length < 5000,
        payment: payment(currentDocument) || requested,
        events: [...events.values()].sort((left, right) => text(right.changedAt).localeCompare(text(left.changedAt)))
      };
    },

    async createTuitionMonth(payload = {}, identity = {}) {
      const month = monthName(payload.monthName);
      const requestId = requiredRequestId(payload);
      if (!month) return failure('생성할 수강료 월 정보가 올바르지 않습니다.');
      if (!requestId) return failure('월 생성 요청 식별자가 없습니다. 다시 시도해 주세요.');

      const roster = await tuitionRoster(store, month, currentMonth(), true);
      const studentDocuments = [...roster.students.filter(isActiveStudent), ...(roster.carryRows?.([]) || [])];
      const rowsByName = new Map();
      studentDocuments.map(studentMasterTuitionRow).filter(Boolean).forEach(row => {
        if (!rowsByName.has(row.studentName)) rowsByName.set(row.studentName, row);
      });
      const rows = [...rowsByName.values()].sort((a, b) => a.studentName.localeCompare(b.studentName, 'ko'));
      const timestamp = nowIso();
      const today = formatDateKey(nowDate(), timeZone);
      const keys = {
        snapshot: key(COLLECTIONS.snapshots, snapshotId(month)),
        monthIndex: key(COLLECTIONS.monthIndex, monthIndexId(month)),
        recent: key(COLLECTIONS.paymentIndexes, 'recent'),
        payments: key(COLLECTIONS.paymentIndexes, monthPaymentIndexId(month)),
        followups: key(COLLECTIONS.monthlyIndexes, followupIndexId(month)),
        charges: key(COLLECTIONS.monthlyIndexes, `charges_${month}`)
      };
      const result = await store.transaction(Object.values(keys), documents => {
        if (documents[keys.snapshot]?.success && Array.isArray(documents[keys.snapshot].rows)) {
          return { result: { created: false } };
        }
        const stats = summaryStats(rows, []);
        const recentPayments = mergePayments(documents[keys.recent]?.payments || []);
        return {
          writes: {
            [keys.snapshot]: {
              success: true,
              selectedMonth: month,
              rows,
              payments: [],
              allPayments: recentPayments,
              todayPayments: recentPayments.filter(row => paidDateKey(row) === today),
              kpi: stats.kpi,
              chart: stats.chart,
              snapshot: {
                source: 'desk_portal_month_creation',
                computedAt: timestamp,
                schemaVersion: 'v4',
                requestId,
                actorUid: text(identity.uid),
                actorName: text(identity.name)
              }
            },
            [keys.monthIndex]: monthIndexDocument(month, timestamp, 'tuition_month_creation'),
            [keys.payments]: { monthName: month, payments: [], seeded: true, updatedAt: timestamp },
            [keys.followups]: { monthName: month, rows: [], seeded: true, updatedAt: timestamp },
            [keys.charges]: { monthName: month, rows: [], seeded: true, updatedAt: timestamp }
          },
          result: { created: true }
        };
      });
      const months = await loadMonths(store);
      const summary = await buildMonthSummary(store, { monthName: month, months }, currentMonth());
      return { ...summary, created: result.created };
    },

    async getTuitionStudentMemoNotes(payload = {}) {
      const student = studentName(payload.studentName);
      if (!student) return failure('학생명이 없습니다.');
      const document = await store.get(key(COLLECTIONS.studentMemos, studentMemoId(student))) || {};
      const memos = memoList(document.memos, nowIso);
      return { success: true, studentName: student, memos, warning: memoWarning(memos) };
    },

    async getTuitionInactiveStudentCandidates(payload = {}) {
      const keyword = text(payload.keyword || payload.studentName).toLowerCase().replace(/\s+/g, '');
      if (!keyword) return { success: true, rows: [] };
      const seen = new Set();
      const rows = (await store.list('students', 1000)).filter(s => !excludedByGraduation(s) && isInactiveStudent(s)).map(studentMasterRow)
        .filter(Boolean)
        .filter(row => [row.name, row.school, row.grade, row.registrationStatus].join('').toLowerCase().replace(/\s+/g, '').includes(keyword))
        .filter(row => {
          const key = [row.name, row.school, row.grade, row.registrationStatus].join('|');
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .sort((a, b) => a.name.localeCompare(b.name, 'ko'))
        .slice(0, 8);
      return { success: true, rows };
    },

    async getTuitionStudentMonthlyHistory(payload = {}) {
      const student = studentName(payload.studentName);
      if (!student) return failure('학생명이 없습니다.');
      const snapshots = await loadSnapshots(store);
      const settlementMonth = await settlementMonthForHistory(store, snapshots, student, currentMonth());
      const rows = snapshots.map(snapshot => {
        const row = (snapshot.rows || []).find(item => studentName(item.studentName) === student) || {};
        const payments = (snapshot.payments || []).map(payment).filter(item => item && item.studentName === student);
        const guideAmount = Math.max(0, Math.round(number(row.guideAmount)));
        const collectedAmount = payments.length
          ? Math.round(payments.reduce((sum, item) => sum - number(item.amount), 0))
          : Math.round(number(row.collectedAmount));
        const offset = snapshot.selectedMonth === settlementMonth && collectedAmount === 0;
        const outstandingAmount = offset ? 0 : Math.max(0, guideAmount - Math.max(0, collectedAmount));
        const status = offset ? '납부완료' : resolveStatus(row.unpaidStatus, guideAmount, collectedAmount);
        return {
          monthName: snapshot.selectedMonth,
          guideAmount,
          collectedAmount,
          outstandingAmount,
          contactCount: Math.max(0, Math.trunc(number(row.contactCount))),
          lastContactAt: text(row.lastContactAt),
          lastContactMemo: text(row.lastContactMemo),
          contactChannel: contactChannel(row.contactChannel),
          lastUpdatedAt: text(row.lastUpdatedAt),
          paid: status === '납부완료' || status === '이월금',
          unpaidStatus: status,
          paidDates: [...new Set(payments.map(item => item.paidAt).filter(Boolean))].sort(),
          paymentRoutes: [...new Set(payments.map(item => routeLabel(item)).filter(Boolean))]
        };
      });
      const overview = rows.reduce((stats, row) => {
        stats.totalContacts += row.contactCount;
        if (row.contactCount > 0) stats.guidedMonths += 1;
        if (row.paid) stats.paidMonths += 1; else stats.unpaidMonths += 1;
        stats.totalGuideAmount += row.guideAmount;
        stats.totalCollectedAmount += Math.max(0, row.collectedAmount);
        stats.totalOutstandingAmount += row.outstandingAmount;
        stats.maxContacts = Math.max(stats.maxContacts, row.contactCount);
        return stats;
      }, { totalMonths: rows.length, guidedMonths: 0, totalContacts: 0, paidMonths: 0, unpaidMonths: 0, totalGuideAmount: 0, totalCollectedAmount: 0, totalOutstandingAmount: 0, maxContacts: 0 });
      const [logs, changes] = await Promise.all([
        store.listWhere(COLLECTIONS.contactLogs, 'studentName', '==', student, 5000),
        store.listWhere(COLLECTIONS.statusChanges, 'studentName', '==', student, 5000)
      ]);
      const statusChanges = changes
        .filter(change => change.nextStatus && change.nextStatus !== change.previousStatus)
        .map(change => ({
          monthName: monthName(change.monthName), previousStatus: text(change.previousStatus), nextStatus: text(change.nextStatus),
          changedAt: text(change.changedAt), actorName: text(change.actorName) || text(change.actorUid)
        }))
        .sort((a, b) => b.changedAt.localeCompare(a.changedAt));
      const contacts = logs.map(log => ({ monthName: monthName(log.monthName), contactAt: text(log.contactAt),
        contactChannel: contactChannel(log.contactChannel), memo: text(log.memo, 2000), actorName: text(log.actorName),
        guideAmount: number(log.guideAmount),
        ...(log.guideAmountMode === 'add' ? { guideAmountMode: 'add', addedGuideAmount: number(log.addedGuideAmount), previousGuideAmount: number(log.previousGuideAmount) } : {}) })).sort((a,b) => b.contactAt.localeCompare(a.contactAt));
      return { success: true, studentName: student, overview, rows, contacts, contactsTruncated: logs.length === 5000, statusChanges, statusChangesTruncated: changes.length === 5000, reportIndex: reportSource(snapshots) };
    },

    async getTuitionGuideCalendar({ calendarMonth } = {}) {
      if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(calendarMonth || '')) return failure('조회할 연월을 확인해 주세요.');
      const [year, month] = calendarMonth.split('-').map(Number);
      const midnightInSeoul = monthIndex => new Date(Date.UTC(year, monthIndex, 1, -9)).toISOString();
      const logs = await store.guideContactsBetween(midnightInSeoul(month - 1), midnightInSeoul(month));
      const contacts = logs.filter(log => studentName(log.studentName)).map(log => ({
        studentName: studentName(log.studentName), monthName: monthName(log.monthName),
        contactAt: log.contactAt, contactCount: number(log.contactCount), contactChannel: text(log.contactChannel),
        guideAmount: log.guideAmount == null ? null : number(log.guideAmount), memo: text(log.memo, 2000), actorName: text(log.actorName)
      }));
      return { success: true, calendarMonth, contacts };
    },

    async getTuitionGuideDashboard() {
      const snapshots = await loadSnapshots(store);
      const studentMap = new Map();
      const overview = { totalMonths: snapshots.length, activeMonths: 0, totalContacts: 0, contactedStudents: 0, maxContacts: 0, maxMonthName: '', maxStudentName: '' };
      const months = snapshots.map(snapshot => {
        const tracked = (snapshot.rows || []).map(row => ({
          studentName: studentName(row.studentName),
          contactCount: Math.max(0, Math.trunc(number(row.contactCount))),
          guideAmount: Math.max(0, Math.round(number(row.guideAmount))),
          unpaidStatus: unpaidStatus(row.unpaidStatus),
          lastContactAt: text(row.lastContactAt),
          lastContactMemo: text(row.lastContactMemo),
          contactChannel: contactChannel(row.contactChannel)
        })).filter(row => row.studentName);
        tracked.forEach(row => {
          const current = studentMap.get(row.studentName) || { studentName: row.studentName, totalContacts: 0, monthsGuided: 0, maxContacts: 0, latestMonthName: '' };
          if (row.contactCount > 0) {
            current.totalContacts += row.contactCount;
            current.monthsGuided += 1;
            if (row.contactCount >= current.maxContacts) { current.maxContacts = row.contactCount; current.latestMonthName = snapshot.selectedMonth; }
            overview.totalContacts += row.contactCount;
            if (row.contactCount > overview.maxContacts) { overview.maxContacts = row.contactCount; overview.maxMonthName = snapshot.selectedMonth; overview.maxStudentName = row.studentName; }
          }
          studentMap.set(row.studentName, current);
        });
        const contacted = tracked.filter(row => row.contactCount > 0);
        const totalContacts = contacted.reduce((sum, row) => sum + row.contactCount, 0);
        return {
          monthName: snapshot.selectedMonth,
          trackedStudents: tracked.length,
          contactedStudents: contacted.length,
          totalContacts,
          avgContacts: contacted.length ? Math.round((totalContacts / contacted.length) * 10) / 10 : 0,
          maxContacts: contacted.reduce((max, row) => Math.max(max, row.contactCount), 0),
          totalGuideAmount: Math.round(tracked.reduce((sum, row) => sum + row.guideAmount, 0)),
          topStudents: contacted.sort(compareContacts).slice(0, 5)
        };
      });
      overview.activeMonths = months.filter(item => item.totalContacts > 0).length;
      const studentLeaders = [...studentMap.values()].filter(item => item.totalContacts > 0).sort((a, b) => b.totalContacts - a.totalContacts || b.maxContacts - a.maxContacts || a.studentName.localeCompare(b.studentName, 'ko')).slice(0, 12);
      overview.contactedStudents = studentLeaders.length;
      return { success: true, overview, months, studentLeaders, reportIndex: reportSource(snapshots) };
    },

    async getTuitionMonthlySalesOverview() {
      const months = await loadMonths(store);
      if (!months.length) return failure('수강료 월 자료가 없습니다.');
      const { briefingPayments:rows, briefingRows:roster } = await loadTuitionMonthContext(store, months);
      const breakdown = salesBreakdown(rows, roster);
      const dueMap = new Map();
      const paidMap = new Map();
      const students = new Map();
      const daily = new Map();
      const paymentCounts = new Map();
      rows.forEach(row => {
        const delta = -number(row.amount);
        if (!delta) return;
        const due = monthLabel(row.sourceDueMonth || row.sourceMonth || row.originMonth);
        const paidDate = settlementDate(row);
        const paid = paidDate.slice(2, 7);
        if (due) dueMap.set(due, (dueMap.get(due) || 0) + delta);
        if (row.countsAsPayment === false) return;
        if (paid) {
          paidMap.set(paid, (paidMap.get(paid) || 0) + delta);
          paymentCounts.set(paid, (paymentCounts.get(paid) || 0) + 1);
          if (!students.has(paid)) students.set(paid, new Map());
          const bucket = students.get(paid);
          bucket.set(row.studentName, (bucket.get(row.studentName) || 0) + delta);
        }
        if (paidDate) {
          if (!daily.has(paidDate)) daily.set(paidDate, { total: 0, paymentCount: 0, students: new Set() });
          const day = daily.get(paidDate);
          day.total += delta;
          day.paymentCount += 1;
          if (delta > 0 && row.studentName) day.students.add(row.studentName);
        }
      });
      const labels = [...new Set([...dueMap.keys(), ...paidMap.keys()])].sort();
      const paidTop10ByMonth = {};
      let defaultTopMonth = labels.at(-1) || '';
      labels.forEach(label => {
        paidTop10ByMonth[label] = [...(students.get(label) || new Map()).entries()]
          .filter(([, amount]) => amount > 0)
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ko'))
          .slice(0, 10)
          .map(([name, amount], index) => ({ rank: index + 1, studentName: name, amount: Math.round(amount) }));
        if (paidTop10ByMonth[label].length) defaultTopMonth = label;
      });
      const paidTotals = labels.map(label => Math.round(paidMap.get(label) || 0));
      const monthlyStats = labels.map((label, index) => {
        const total = paidTotals[index];
        const previous = index > 0 ? paidTotals[index - 1] : 0;
        const payerCount = [...(students.get(label) || new Map()).entries()].filter(([, amount]) => amount > 0).length;
        return {
          monthName: label,
          paidTotal: total,
          payerCount,
          paymentCount: paymentCounts.get(label) || 0,
          averagePerPayer: payerCount ? Math.round(total / payerCount) : 0,
          changePercent: index > 0 && previous > 0 ? Math.round(((total - previous) / previous) * 1000) / 10 : null
        };
      });
      const dailyPaid = [...daily.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([dateKey, item]) => ({
        dateKey,
        paidTotal: Math.round(item.total),
        payerCount: item.students.size,
        paymentCount: item.paymentCount,
        studentNames: [...item.students].sort((left, right) => left.localeCompare(right, 'ko'))
      }));
      return {
        success: true,
        labels,
        dueTotals: labels.map(label => Math.round(dueMap.get(label) || 0)),
        paidTotals,
        monthlyStats,
        dailyPaid,
        paidTop10ByMonth,
        defaultTopMonth,
        breakdown,
        availableMonths: months.map(monthLabel).sort(),
        reportIndex: {source:"cloud-run-snapshots", version:months.join("|")}
      };
    },

    async saveTuitionStudentMemo(payload = {}, identity = {}) {
      const student = studentName(payload.studentName);
      const requestId = requiredRequestId(payload);
      if (!student) return failure('학생명이 없습니다.');
      if (!requestId) return failure('저장 요청 식별자가 없습니다. 다시 시도해 주세요.');
      const documentKey = key(COLLECTIONS.studentMemos, studentMemoId(student));
      return store.transaction([documentKey], documents => {
        const current = documents[documentKey] || {};
        const memoId = `memo_${requestId}`;
        const map = { ...(current.memos || {}) };
        if (map[memoId]) {
          const memos = memoList(map, nowIso);
          return { result: { success: true, duplicate: true, studentName: student, memo: map[memoId], memos, warning: memoWarning(memos) } };
        }
        const item = memo({ id: memoId, createdAt: nowIso(), memo: payload.memo, author: payload.author || identity.name }, memoId, nowIso);
        if (!item) return { result: failure('수강료 메모를 입력해 주세요.') };
        map[memoId] = item;
        const memos = memoList(map, nowIso);
        return {
          writes: { [documentKey]: { studentName: student, updatedAt: nowIso(), memos: map } },
          result: { success: true, studentName: student, memo: item, memos, warning: memoWarning(memos) }
        };
      });
    },

    async saveTuitionStatusOnly(payload = {}, identity = {}) {
      return saveFollowupMutation({ store, payload, identity, nowIso, incrementContact: false });
    },

    async saveTuitionFollowup(payload = {}, identity = {}) {
      return saveFollowupMutation({ store, payload, identity, nowIso, incrementContact: true });
    },

    async appendTuitionPaymentEntry(payload = {}, identity = {}) {
      const month = monthName(payload.monthName);
      const student = studentName(payload.studentName);
      const requestId = requiredRequestId(payload);
      const itemName = text(payload.itemName) || '납부금액';
      const isRefund = itemName === '환불금액';
      const amount = signedTuitionAmount(payload.amount, isRefund);
      if (!month) return failure('월 정보가 없습니다.');
      if (!student) return failure('학생명이 없습니다.');
      if (!requestId) return failure('저장 요청 식별자가 없습니다. 다시 시도해 주세요.');
      const problem = paymentEntryProblem(payload, month);
      if (problem) return failure(problem);
      if (!amount) return failure('금액이 0원일 수 없습니다.');
      if (isRefund && !text(payload.issueMemo)) return failure('환불 사유를 입력해 주세요.');
      if (!text(payload.paidAt)) return failure('납부일을 입력해 주세요.');
      if (!text(payload.paymentType)) return failure('결제구분을 입력해 주세요.');
      const date = nowDate();
      const record = payment({
        ...payload,
        studentName: student,
        itemName,
        amount,
        inputAt: formatInputAt(date, timeZone),
        originMonth: month,
        sourceMonth: month,
        sourceDueMonth: month,
        requestId,
        createdAt: date.toISOString(),
        updatedAt: date.toISOString(),
        source: 'desk_portal'
      });
      return mutatePayment({ store, action: 'append', month, record, requestId, identity, nowIso, nowDate });
    },

    async deleteTuitionPaymentEntry(payload = {}, identity = {}) {
      const requestedMonth = monthName(payload.monthName);
      const requested = payment(payload.payment);
      const requestId = requiredRequestId(payload);
      const reason = text(payload.reason, 300);
      if (!requestedMonth) return failure('월 정보가 없습니다.');
      if (!requested) return failure('삭제할 수납 내역을 찾을 수 없습니다.');
      const sourceMonth = monthName(requested.sourceDueMonth || requested.sourceMonth || requested.originMonth);
      if (sourceMonth && sourceMonth !== requestedMonth) return failure('선택한 수납의 원본 월과 삭제 월이 다릅니다. 새로고침 후 다시 선택해 주세요.');
      if (!reason) return failure('삭제 사유를 입력해 주세요.');
      if (!requestId) return failure('삭제 요청 식별자가 없습니다. 다시 시도해 주세요.');
      return mutatePayment({ store, action: 'delete', month: requestedMonth, record: requested, requestId, reason, identity, nowIso, nowDate });
    },

    async updateTuitionPaymentEntry(payload = {}, identity = {}) {
      const month = monthName(payload.monthName);
      const requested = payment(payload.payment);
      const changes = payment({ ...(requested || {}), ...(payload.updatedPayment || {}) });
      const requestId = requiredRequestId(payload);
      const reason = text(payload.reason, 300);
      if (!month) return failure('월 정보가 없습니다.');
      if (!requested) return failure('수정할 수납 내역을 찾을 수 없습니다.');
      if (!changes) return failure('수정할 수납 정보를 확인해 주세요.');
      const sourceMonth = monthName(requested.sourceDueMonth || requested.sourceMonth || requested.originMonth);
      if (sourceMonth && sourceMonth !== month) return failure('선택한 수납의 원본 월과 수정 월이 다릅니다. 새로고침 후 다시 선택해 주세요.');
      if (studentName(changes.studentName) !== studentName(requested.studentName)) return failure('수납 학생은 변경할 수 없습니다.');
      if (!requestId) return failure('수정 요청 식별자가 없습니다. 다시 시도해 주세요.');
      if (!reason) return failure('수정 사유를 입력해 주세요.');
      const problem = paymentEntryProblem({ ...requested, ...payload.updatedPayment }, month, requested);
      if (problem) return failure(problem);
      if (!Math.round(Math.abs(number(changes.amount)))) return failure('금액이 0원일 수 없습니다.');
      if (!text(changes.paidAt)) return failure('납부일을 입력해 주세요.');
      if (!text(changes.paymentType)) return failure('결제구분을 입력해 주세요.');
      return updatePayment({ store, month, requested, changes, requestId, reason, identity, nowIso, nowDate });
    },

    async saveTuitionAmountAdjustment(payload = {}, identity = {}) {
      return adjustAmounts({ store, payload, identity, nowDate, nowIso, timeZone });
    }
  };

  return Object.fromEntries(Object.entries(handlers).map(([name, handler]) => [name, async (payload, identity) => {
    try { return await handler(payload, identity); }
    catch (error) { return failure(`${errorLabel(name)}: ${error.message}`); }
  }]));
}

async function buildMonthSummary(store, payload, today) {
  const month = monthName(payload.monthName);
  const months = payload.months || await loadMonths(store);
  const monthContext = payload.monthContext || await loadTuitionMonthContext(store, months);
  const snapshot = await store.get(key(COLLECTIONS.snapshots, snapshotId(month)));
  if (!snapshot?.success || !Array.isArray(snapshot.rows)) {
    return pendingSummary(month, months, 'summary-snapshot-missing', monthContext);
  }
  const noticeLogs = payload.includeNoticeDates
    ? await store.listWhere(COLLECTIONS.contactLogs, 'monthName', '==', month, 5000) : [];
  const firstNoticeDates = {};
  noticeLogs.forEach(log => {
    if (number(log.guideAmount) <= 0 || unpaidStatus(log.unpaidStatus) === '안내이전') return;
    const at = text(log.contactAt);
    if (!at || !Number.isFinite(Date.parse(at))) return;
    const name = studentName(log.studentName);
    if (!firstNoticeDates[name] || Date.parse(at) < Date.parse(firstNoticeDates[name])) firstNoticeDates[name] = at;
  });
  const previousMonth = previousMonthName(month);
  const [memoDocuments, roster, recent, monthPayments, previousMonthPayments, followups, charges] = await Promise.all([
    store.list(COLLECTIONS.studentMemos, 500),
    tuitionRoster(store, month, today, payload.forceRefresh === true),
    store.get(key(COLLECTIONS.paymentIndexes, 'recent')),
    store.get(key(COLLECTIONS.paymentIndexes, monthPaymentIndexId(month))),
    previousMonth ? store.get(key(COLLECTIONS.paymentIndexes, monthPaymentIndexId(previousMonth))) : null,
    store.get(key(COLLECTIONS.monthlyIndexes, followupIndexId(month))),
    store.get(key(COLLECTIONS.monthlyIndexes, `charges_${month}`))
  ]);
  const warnings = Object.fromEntries(memoDocuments.map(document => {
    const student = studentName(document.studentName);
    return [student, memoWarning(memoList(document.memos))];
  }).filter(([student, warning]) => student && warning.hasWarning));
  const statusFilter = text(payload.statusFilter);
  const keyword = text(payload.keyword).toLowerCase().replace(/\s+/g, '');
  const snapshotRows = roster.rows(snapshot.rows);
  const masterRows = [...roster.students.filter(isActiveStudent), ...(roster.carryRows?.(snapshotRows) || [])]
    .map(studentMasterTuitionRow).filter(Boolean);
  const previousPayments = previousMonthPaymentMetadata(previousMonthPayments?.payments || []);
  const rows = mergeStudentMasterRows(snapshotRows, masterRows).filter(row => {
    if (statusFilter && statusFilter !== '전체' && unpaidStatus(row.unpaidStatus) !== statusFilter) return false;
    if (!keyword) return true;
    return [row.studentName, row.school, row.grade].join('').toLowerCase().replace(/\s+/g, '').includes(keyword);
  }).map(row => ({
    ...row,
    autoHiddenBeforeAttendance: unpaidStatus(row.unpaidStatus) === '안내이전'
      && /^\d{4}-\d{2}-\d{2}$/.test(row.firstAttendanceDate || '')
      && month < monthName(row.firstAttendanceDate.slice(0, 7)),
    hiddenFromTuition: Boolean(row.hiddenFromTuition) || (unpaidStatus(row.unpaidStatus) === '안내이전'
      && /^\d{4}-\d{2}-\d{2}$/.test(row.firstAttendanceDate || '')
      && month < monthName(row.firstAttendanceDate.slice(0, 7))),
    firstGuideAt: [row.firstGuideAt, firstNoticeDates[studentName(row.studentName)]]
      .filter(value => value && Number.isFinite(Date.parse(value)))
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0] || '',
    previousPaymentMethod: previousPayments.methods[studentName(row.studentName)] || '',
    previousPaymentDate: previousPayments.earliestDates[studentName(row.studentName)] || '',
    tuitionMemoWarning: warnings[studentName(row.studentName)] || memoWarning([])
  }));
  const allPayments = mergePayments(snapshot.allPayments || [], recent?.payments || []);
  const payments = mergePayments(snapshot.payments || [], monthPayments?.payments || []).filter(row => !keyword || row.studentName.toLowerCase().replace(/\s+/g, '').includes(keyword));
  const todayPaymentKeys = new Set((snapshot.todayPayments || []).map(paymentKey));
  const todayPayments = allPayments.filter(row => todayPaymentKeys.has(paymentKey(row)));
  const stats = summaryStats(rows.filter(row => !row.hiddenFromTuition), payments);
  const cache = { source: 'firestore-snapshot', documentId: snapshotId(month), computedAt: text(snapshot.snapshot?.computedAt) };
  return {
    ...structuredClone(snapshot),
    success: true,
    months,
    selectedMonth: month,
    rows,
    kpi: stats.kpi,
    chart: stats.chart,
    allPayments,
    payments,
    todayPayments,
    monthAvailability: monthContext.monthAvailability,
    briefingMonths: monthContext.briefingMonths,
    briefingRows: monthContext.briefingRows,
    briefingPayments: monthContext.briefingPayments,
    tuitionMemoWarnings: warnings,
    noticeDatesTruncated: noticeLogs.length === 5000,
    cache,
    indexStatus: buildIndexStatus(month, cache, recent, monthPayments, followups, charges)
  };
}

async function saveFollowupMutation({ store, payload, identity, nowIso, incrementContact }) {
  const month = monthName(payload.monthName);
  const student = studentName(payload.studentName);
  const requestId = requiredRequestId(payload);
  if (!month) return failure('월 정보가 없습니다.');
  if (!student) return failure('학생명이 없습니다.');
  if (!requestId) return failure('저장 요청 식별자가 없습니다. 다시 시도해 주세요.');
  const keys = followupMutationKeys(month, student, requestId, incrementContact);
  return store.transaction(Object.values(keys), documents => {
    const duplicateDocument = incrementContact ? documents[keys.contactLog] : documents[keys.statusHistory];
    if (duplicateDocument) return { result: { success: true, duplicate: true, status: duplicateDocument.nextStatus || duplicateDocument.unpaidStatus, contactAt: duplicateDocument.contactAt, contactCount: duplicateDocument.contactCount, guideAmount: duplicateDocument.guideAmount } };
    const indexed = documents[keys.followupIndex]?.rows?.find(row => studentName(row.studentName) === student);
    const snapshotRow = documents[keys.snapshot]?.rows?.find(row => studentName(row.studentName) === student);
    const current = followup(documents[keys.followup]) || followup({ ...(indexed || snapshotRow), monthName: month, studentName: student });
    const timestamp = nowIso();
    const mode = payload.guideAmountMode ?? 'total';
    if (incrementContact && !['total','add'].includes(mode)) return { result: failure('안내 금액 입력 방식을 확인해 주세요.') };
    const additive = incrementContact && mode === 'add';
    // Apply deltas to the authoritative value inside the same transaction as its audit entry.
    // Older status-only clients echo the displayed total; a status change must not overwrite a concurrent addition.
    const raw = additive ? payload.addedGuideAmount : payload.guideAmount;
    const provided = raw !== null && raw !== undefined && raw !== '';
    const validAmount = (typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw))) && Number.isSafeInteger(Number(raw)) && Number(raw) >= (additive ? 1 : 0);
    if (incrementContact && (additive || provided) && !validAmount) return { result: failure('안내 금액을 원 단위 정수로 확인해 주세요.') };
    const guideAmount = additive ? current.guideAmount + Number(raw) : incrementContact && provided ? Number(raw) : current.guideAmount;
    if (!Number.isSafeInteger(guideAmount)) return { result: failure('안내 금액 합계가 입력 범위를 넘었습니다.') };
    // A drawer visibility change must preserve the status currently stored in this transaction.
    const visibilityOnly = !incrementContact && Object.hasOwn(payload, 'hiddenFromTuition') && !Object.hasOwn(payload, 'unpaidStatus');
    const status = unpaidStatus(visibilityOnly ? current.unpaidStatus : payload.unpaidStatus);
    const next = {
      ...current,
      guideAmount,
      unpaidStatus: status,
      hiddenFromTuition: incrementContact
        ? Boolean(current.hiddenFromTuition)
        : (Object.prototype.hasOwnProperty.call(payload, 'hiddenFromTuition')
            ? Boolean(payload.hiddenFromTuition)
            : Boolean(current.hiddenFromTuition)),
      firstGuideAt: current.firstGuideAt || (incrementContact && guideAmount > 0 && status !== '안내이전' ? timestamp : ''),
      lastContactAt: incrementContact ? timestamp : current.lastContactAt,
      lastContactMemo: incrementContact ? text(payload.memo, 1200) : current.lastContactMemo,
      contactChannel: incrementContact ? contactChannel(payload.contactChannel) : current.contactChannel,
      contactCount: current.contactCount + (incrementContact ? 1 : 0),
      lastUpdatedAt: timestamp
    };
    const writes = {
      [keys.followup]: { ...next, updatedAt: timestamp, source: 'desk_portal' },
      [keys.followupIndex]: updateFollowupIndex(documents[keys.followupIndex], next, timestamp),
      [keys.monthIndex]: monthIndexDocument(month, timestamp, incrementContact ? 'tuition_followup_write' : 'tuition_status_write'),
      [keys.guideHistory]: {
        monthName: month, studentName: student, previousGuideAmount: current.guideAmount,
        nextGuideAmount: guideAmount, unpaidStatus: status, changedAt: timestamp,
        ...(additive ? {guideAmountMode: mode, addedGuideAmount: Number(raw)} : {}),
        requestId, reason: text(payload.reason, 300), actorUid: text(identity.uid), actorName: text(identity.name)
      }
    };
    if (incrementContact) {
      writes[keys.contactLog] = {
        monthName: month, studentName: student, guideAmount, unpaidStatus: status,
        guideAmountMode: mode, previousGuideAmount: current.guideAmount, ...(additive ? {addedGuideAmount: Number(raw)} : {}),
        memo: next.lastContactMemo, contactChannel: next.contactChannel, contactAt: timestamp, contactCount: next.contactCount,
        requestId, actorUid: text(identity.uid), actorName: text(identity.name), source: 'desk_portal'
      };
    } else {
      writes[keys.statusHistory] = {
        monthName: month, studentName: student, previousStatus: current.unpaidStatus,
        nextStatus: status, previousHiddenFromTuition: Boolean(current.hiddenFromTuition),
        nextHiddenFromTuition: Boolean(next.hiddenFromTuition), guideAmount, contactCount: next.contactCount, changedAt: timestamp,
        requestId, actorUid: text(identity.uid), actorName: text(identity.name), source: 'desk_portal'
      };
    }
    const snapshot = updateSnapshotFollowup(documents[keys.snapshot], student, next, timestamp);
    if (snapshot) writes[keys.snapshot] = snapshot;
    return {
      writes,
      deletes: [keys.guideReport, keys.studentReport],
      result: incrementContact
        ? { success: true, guideAmount, contactAt: timestamp, contactCount: next.contactCount, sheetMirrorWarning: '', snapshotWarning: snapshot ? '' : '월별 요약 스냅샷이 없어 원장만 갱신되었습니다.' }
        : { success: true, status, hiddenFromTuition: Boolean(next.hiddenFromTuition), sheetMirrorWarning: '', snapshotWarning: snapshot ? '' : '월별 요약 스냅샷이 없어 원장만 갱신되었습니다.' }
    };
  });
}

async function mutatePayment(args) {
  const op = planPayment(args);
  return args.store.transaction(op.keys, op.mutate, op.queries);
}

// A joint payment folds multiple ordinary changes into one Firestore transaction.
function planPayment({ action, month, record, requestId, reason = '', identity, nowIso, nowDate, dryRun = false }) {
  const normalized = payment(record);
  const targetId = paymentId(normalized);
  const targetKey = key(COLLECTIONS.payments, targetId);
  const auditKey = key(COLLECTIONS.deletions, `tdel_${requestId}`);
  const historyKey = key(COLLECTIONS.paymentHistory, `tph_${action}_${requestId}`);
  const historyIdentity = paymentHistoryIdentity(normalized);
  const dailyId = dailyPaymentIndexId(paidDateKey(normalized));
  const keys = {
    payment: targetKey,
    audit: auditKey,
    history: historyKey,
    recent: key(COLLECTIONS.paymentIndexes, 'recent'),
    monthPayments: key(COLLECTIONS.paymentIndexes, monthPaymentIndexId(month)),
    dailyPayments: dailyId ? key(COLLECTIONS.paymentIndexes, dailyId) : '',
    snapshot: key(COLLECTIONS.snapshots, snapshotId(month)),
    monthIndex: key(COLLECTIONS.monthIndex, monthIndexId(month)),
    monthlyReport: reportKey('monthly_sales', 'global'),
    studentReport: reportKey('student_history', normalized.studentName)
  };
  const importing = action === 'append' && normalized.source === 'desk_portal_payment_link';
  if (action === 'append') keys.guard = key('tuitionPaymentImportGuards', paymentLinkKey({ ...normalized, approvalNo: normalized.studentName, amount: 0 }));
  if (action === 'append' && normalized.approvalNo) keys.approvalGuard = key('tuitionPaymentImportGuards', paymentLinkKey(normalized));
  if (importing) keys.importReceipt = key('tuitionPaymentImports', normalized.importKey);
  return { keys: Object.values(keys), mutate: documents => {
    if (action === 'append' && !importing) {
      const existing = paymentLinkDuplicate(normalized, (documents.__studentPayments || []).concat(documents.__approvalPayments || []).filter(row => row.source === 'desk_portal_payment_link'));
      if (existing) {
        const originalMonth = monthName(existing.sourceDueMonth || existing.sourceMonth || existing.originMonth);
        const label = originalMonth ? originalMonth.slice(0, -1) + '월에 ' : '';
        return { result: { success: true, duplicate: true, message: label + '결제링크로 이미 입력된 수납입니다.' } };
      }
    }
    if (importing) {
      if (documents[keys.importReceipt]) return { result: { success: true, duplicate: true, message: '이전에 처리한 결제입니다. 수정·삭제 후에도 다시 입력하지 않습니다.' } };
      const snapshot = documents[keys.snapshot];
      if (!snapshot?.success || !snapshot.rows?.some(row => row.studentName === normalized.studentName)) return { result: failure('선택한 월의 학생을 확인해 주세요.') };
      const candidates = [...(documents.__studentPayments || []), ...(documents.__approvalPayments || []), ...(documents[keys.monthPayments]?.payments || []), ...(snapshot.payments || []), ...(documents[keys.recent]?.payments || [])];
      if (paymentLinkDuplicate(normalized, candidates)) return { result: { success: true, duplicate: true, message: '기존 수납과 일치하여 제외했습니다.' } };
      if (dryRun) return { result: { success: true, duplicate: false } };
    }
    if (action === 'append' && documents[keys.payment]) {
      return { result: paymentResult(documents[keys.payment], true, Boolean(documents[keys.snapshot])) };
    }
    if (action === 'delete' && documents[keys.audit]?.success) {
      return { result: { success: true, duplicate: true, deletedPayment: documents[keys.audit].deletedPayment } };
    }
    const stored = action === 'delete' ? payment(documents[keys.payment]) : normalized;
    if (action === 'delete' && !stored) return { result: failure('이미 삭제되었거나 수납 내역을 찾을 수 없습니다. 새로고침 후 확인해 주세요.') };
    if (action === 'delete') {
      const revisionConflict = text(stored.revision) !== text(normalized.revision) && Boolean(stored.revision || normalized.revision);
      if (paymentKey(stored) !== paymentKey(normalized) || revisionConflict || paymentMutationFingerprint(stored) !== paymentMutationFingerprint(normalized)) {
        return { result: failure('선택한 수납 내역이 변경되었습니다. 새로고침 후 다시 선택해 주세요.') };
      }
    }
    const timestamp = nowIso();
    const writes = { [keys.monthIndex]: monthIndexDocument(month, timestamp, action === 'append' ? 'tuition_payment_write' : 'tuition_payment_delete') };
    const deletes = [keys.monthlyReport, keys.studentReport];
    if (keys.guard) writes[keys.guard] = { updatedAt: timestamp, requestId };
    if (keys.approvalGuard) writes[keys.approvalGuard] = { updatedAt: timestamp, requestId };
    if (importing) writes[keys.importReceipt] = { requestId, importedAt: timestamp, monthName: month };
    if (action === 'append') writes[keys.payment] = { ...stored, createdAt: stored.createdAt || timestamp, updatedAt: timestamp, source: stored.source || 'desk_portal' };
    else deletes.push(keys.payment);
    writes[keys.history] = {
      success: true,
      eventId: `tph_${action}_${requestId}`,
      requestId,
      paymentIdentity: historyIdentity,
      action: action === 'append' ? 'created' : 'deleted',
      changedAt: timestamp,
      reason: action === 'append' ? '수납 입력' : reason,
      previousPayment: action === 'delete' ? stored : null,
      payment: stored,
      actorUid: text(identity.uid),
      actorName: text(identity.name),
      importMonth: stored.source === 'desk_portal_payment_link' ? month : '',
      source: 'desk_portal'
    };
    const recent = changePaymentIndex(documents[keys.recent], stored, action, 'payments', RECENT_LIMIT, timestamp, { seeded: documents[keys.recent]?.seeded === true });
    const monthly = changePaymentIndex(documents[keys.monthPayments], stored, action, 'payments', MONTH_LIMIT, timestamp, { monthName: month, seeded: documents[keys.monthPayments]?.seeded === true });
    if (recent) writes[keys.recent] = recent; else deletes.push(keys.recent);
    if (monthly) writes[keys.monthPayments] = monthly; else deletes.push(keys.monthPayments);
    if (keys.dailyPayments) {
      const daily = changePaymentIndex(documents[keys.dailyPayments], stored, action, 'payments', DAILY_LIMIT, timestamp, { dateKey: paidDateKey(stored) });
      if (daily) writes[keys.dailyPayments] = daily; else deletes.push(keys.dailyPayments);
    }
    const snapshot = changeSnapshotPayment(documents[keys.snapshot], stored, action, month, nowDate());
    if (snapshot) writes[keys.snapshot] = snapshot;
    if (action === 'delete') {
      writes[keys.audit] = {
        success: true, requestId, monthName: month, reason, deletedAt: timestamp,
        deletedPayment: stored, source: 'desk_portal', actorUid: text(identity.uid), actorName: text(identity.name)
      };
    }
    const sheetMirrorWarning = action === 'delete' && stored.source && !/^desk_portal(?:_adjustment|_payment_link)?$/.test(stored.source)
      ? 'Firebase 수납 원장만 삭제했습니다. 원본 시트에서 가져온 건은 원본 시트도 별도로 확인해 주세요.' : '';
    return {
      writes,
      deletes: [...new Set(deletes.filter(Boolean))],
      result: action === 'append'
        ? paymentResult(stored, false, Boolean(snapshot))
        : { success: true, deletedPayment: stored, indexWarning: '', snapshotWarning: snapshot ? '' : '월별 요약 스냅샷이 없어 원장과 인덱스만 갱신되었습니다.', sheetMirrorWarning }
    };
  }, queries: action === 'append' ? [
    { key: '__studentPayments', collection: COLLECTIONS.payments, field: 'studentName', value: normalized.studentName },
    ...(normalized.approvalNo ? [{ key: '__approvalPayments', collection: COLLECTIONS.payments, field: 'approvalNo', value: normalized.approvalNo }] : [])
  ] : [] };
}

function signedTuitionAmount(value, isRefund) {
  const magnitude = Math.abs(number(value));
  return Number.isSafeInteger(magnitude) ? (isRefund ? magnitude : -magnitude) : 0;
}

// Accept the M/D dates in older ledgers as well as the payment form's ISO dates.
// The day of the actual payment can fall outside the tuition month.
function paymentEntryProblem(entry, month, previous = {}) {
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text(entry.amount)) || !Number.isSafeInteger(number(entry.amount))) {
    return '금액은 원 단위 정수로 입력해 주세요.';
  }
  const realDay = (year, m, d) => {
    const value = new Date(Date.UTC(year, m - 1, d));
    return value.getUTCFullYear() === year && value.getUTCMonth() === m - 1 && value.getUTCDate() === d;
  };
  const due = text(entry.dueDate);
  if (due && due !== previous.dueDate) {
    const date = due.match(/^(\d{2}|\d{4})-(\d{1,2})-(\d{1,2})(?:\s*\([^)]*\))?$/);
    if (!date || !realDay(date[1].length === 2 ? 2000 + Number(date[1]) : Number(date[1]), +date[2], +date[3]) ||
        monthName(date[1] + '-' + date[2]) !== month) return '귀속 월과 납입 기한을 확인해 주세요.';
  }
  if (entry.paidAt !== previous.paidAt) {
    const date = text(entry.paidAt).match(/^(?:(\d{4})-)?(\d{1,2})[\/.-](\d{1,2})$/);
    if (!date || !realDay(Number(date[1] || '20' + month.slice(0,2)), +date[2], +date[3])) return '납부일을 확인해 주세요.';
  }
  return '';
}

async function updatePayment({ store, month, requested, changes, requestId, reason, identity, nowIso, nowDate }) {
  const oldPaymentKey = key(COLLECTIONS.payments, paymentId(requested));
  const stableRequestId = requested.requestId || `edit_${requestId}`;
  const originalPaymentKey = requested.originalPaymentKey || paymentKey(requested);
  const next = payment({
    ...requested,
    ...changes,
    studentName: requested.studentName,
    originMonth: requested.originMonth || month,
    sourceMonth: requested.sourceMonth || month,
    sourceDueMonth: requested.sourceDueMonth || month,
    requestId: stableRequestId,
    originalPaymentKey,
    createdAt: requested.createdAt,
    updatedAt: nowIso(),
    source: requested.source || 'desk_portal'
  });
  const newPaymentKey = key(COLLECTIONS.payments, paymentId(next));
  const oldDailyId = dailyPaymentIndexId(paidDateKey(requested));
  const newDailyId = dailyPaymentIndexId(paidDateKey(next));
  const keys = {
    oldPayment: oldPaymentKey,
    newPayment: newPaymentKey,
    audit: key(COLLECTIONS.paymentChanges, `tupd_${requestId}`),
    history: key(COLLECTIONS.paymentHistory, `tph_update_${requestId}`),
    recent: key(COLLECTIONS.paymentIndexes, 'recent'),
    monthPayments: key(COLLECTIONS.paymentIndexes, monthPaymentIndexId(month)),
    oldDaily: oldDailyId ? key(COLLECTIONS.paymentIndexes, oldDailyId) : '',
    newDaily: newDailyId ? key(COLLECTIONS.paymentIndexes, newDailyId) : '',
    snapshot: key(COLLECTIONS.snapshots, snapshotId(month)),
    monthIndex: key(COLLECTIONS.monthIndex, monthIndexId(month)),
    monthlyReport: reportKey('monthly_sales', 'global'),
    guideReport: reportKey('guide_dashboard', 'global'),
    studentReport: reportKey('student_history', requested.studentName)
  };
  return store.transaction(Object.values(keys), documents => {
    if (documents[keys.audit]?.success) {
      return { result: { success: true, duplicate: true, payment: documents[keys.audit].updatedPayment } };
    }
    const requestedKey = paymentKey(requested);
    const indexed = mergePayments(
      documents[keys.monthPayments]?.payments || [],
      documents[keys.recent]?.payments || [],
      documents[keys.snapshot]?.payments || []
    ).find(row => paymentKey(row) === requestedKey);
    const stored = payment(documents[keys.oldPayment]) || indexed;
    if (!stored) return { result: failure('이미 삭제되었거나 수정할 수납 내역을 찾을 수 없습니다. 새로고침 후 확인해 주세요.') };
    const revisionConflict = text(stored.revision) !== text(requested.revision) && Boolean(stored.revision || requested.revision);
    if (paymentKey(stored) !== requestedKey || revisionConflict || paymentMutationFingerprint(stored) !== paymentMutationFingerprint(requested)) {
      return { result: failure('선택한 수납 내역이 변경되었습니다. 새로고침 후 다시 선택해 주세요.') };
    }

    const timestamp = nowIso();
    const updated = payment({
      ...stored,
      ...next,
      itemName: stored.itemName,
      amount: signedTuitionAmount(next.amount, stored.itemName === '환불금액' || stored.amount > 0),
      studentName: stored.studentName,
      requestId: stored.requestId || stableRequestId,
      originalPaymentKey: stored.originalPaymentKey || originalPaymentKey,
      revision: requestId,
      createdAt: stored.createdAt || timestamp,
      updatedAt: timestamp,
      source: stored.source || 'desk_portal'
      ,importKey: stored.importKey
      ,importFile: stored.importFile
      ,importEventType: stored.importEventType
      ,importOriginalPaidAt: stored.importOriginalPaidAt
      ,importCancelledAt: stored.importCancelledAt
    });
    if (updated.itemName === '환불금액' && !updated.issueMemo && stored.issueMemo) return { result: failure('환불 사유를 입력해 주세요.') };
    const snapshot = replaceSnapshotPayment(documents[keys.snapshot], stored, updated, month, nowDate());
    if (!snapshot) return { result: failure('월별 요약을 갱신할 수 없어 수정을 중단했습니다. 새로고침 후 다시 시도해 주세요.') };
    const writes = {
      [keys.newPayment]: updated,
      [keys.monthIndex]: monthIndexDocument(month, timestamp, 'tuition_payment_update'),
      [keys.audit]: {
        success: true, requestId, monthName: month, reason, changedAt: timestamp,
        previousPayment: stored, updatedPayment: updated, source: 'desk_portal',
        actorUid: text(identity.uid), actorName: text(identity.name)
      },
      [keys.history]: {
        success: true,
        eventId: `tph_update_${requestId}`,
        requestId,
        paymentIdentity: paymentHistoryIdentity(updated),
        importMonth: stored.source === 'desk_portal_payment_link' ? month : '',
        action: 'updated',
        changedAt: timestamp,
        reason,
        previousPayment: stored,
        payment: updated,
        actorUid: text(identity.uid),
        actorName: text(identity.name),
        source: 'desk_portal'
      },
      [keys.snapshot]: snapshot
    };
    const deletes = [keys.monthlyReport, keys.guideReport, keys.studentReport];
    if (keys.oldPayment !== keys.newPayment) deletes.push(keys.oldPayment);

    writes[keys.recent] = replacePaymentIndex(documents[keys.recent], stored, updated, 'payments', RECENT_LIMIT, timestamp, { seeded: documents[keys.recent]?.seeded === true });
    writes[keys.monthPayments] = replacePaymentIndex(documents[keys.monthPayments], stored, updated, 'payments', MONTH_LIMIT, timestamp, { monthName: month, seeded: documents[keys.monthPayments]?.seeded === true });

    if (keys.oldDaily && keys.oldDaily === keys.newDaily) {
      writes[keys.oldDaily] = replacePaymentIndex(documents[keys.oldDaily], stored, updated, 'payments', DAILY_LIMIT, timestamp, { dateKey: paidDateKey(updated) });
    } else {
      if (keys.oldDaily) {
        const oldDaily = changePaymentIndex(documents[keys.oldDaily], stored, 'delete', 'payments', DAILY_LIMIT, timestamp, { dateKey: paidDateKey(stored) });
        if (oldDaily) writes[keys.oldDaily] = oldDaily; else deletes.push(keys.oldDaily);
      }
      if (keys.newDaily) writes[keys.newDaily] = changePaymentIndex(documents[keys.newDaily], updated, 'append', 'payments', DAILY_LIMIT, timestamp, { dateKey: paidDateKey(updated) });
    }

    const sheetMirrorWarning = stored.source && !/^desk_portal(?:_adjustment|_payment_link)?$/.test(stored.source)
      ? 'Firebase 수납 원장만 수정했습니다. 원본 시트에서 가져온 건은 원본 시트도 별도로 확인해 주세요.' : '';
    return {
      writes,
      deletes: [...new Set(deletes.filter(Boolean))],
      result: {
        success: true, payment: updated, previousPayment: stored, indexWarning: '',
        snapshotWarning: '',
        sheetMirrorWarning
      }
    };
  });
}

async function adjustAmounts({ store, payload, identity, nowDate, nowIso, timeZone }) {
  const month = monthName(payload.monthName);
  const student = studentName(payload.studentName);
  const requestId = requiredRequestId(payload);
  const reason = text(payload.reason, 300);
  if (!month) return failure('월 정보가 없습니다.');
  if (!student) return failure('학생명이 없습니다.');
  if (!requestId) return failure('저장 요청 식별자가 없습니다. 다시 시도해 주세요.');
  if (!reason) return failure('수정 사유를 입력해 주세요.');
  const validWon = value => ['number','string'].includes(typeof value) &&
    /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text(value)) && Number.isSafeInteger(number(value));
  if (!validWon(payload.guideAmount) || !validWon(payload.collectedAmount)) {
    return failure('수정 요청 금액은 0원 이상, 원 단위 정수로 입력해 주세요.');
  }
  const date = nowDate();
  const localDateKey = formatDateKey(date, timeZone);
  const dailyId = dailyPaymentIndexId(localDateKey);
  const adjustment = payment({
    dueDate: `${month.replace(/s$/, '')}-01`, studentName: student, itemName: '수강료 정정',
    amount: 0, paidAt: formatPaidAt(date, timeZone), business: text(payload.business || '반포'),
    paymentType: '수강료 정정', approvalNo: 'PORTAL-ADJ', inputAt: formatInputAt(date, timeZone),
    issueMemo: `[정산 금액 수정] ${reason}`, originMonth: month, sourceMonth: month,
    sourceDueMonth: month, requestId, source: 'desk_portal_adjustment', entryKind: 'adjustment',
    countsAsPayment: false, createdAt: date.toISOString()
  });
  const keys = followupMutationKeys(month, student, requestId, false);
  Object.assign(keys, {
    payment: key(COLLECTIONS.payments, paymentId(adjustment)),
    recent: key(COLLECTIONS.paymentIndexes, 'recent'),
    monthPayments: key(COLLECTIONS.paymentIndexes, monthPaymentIndexId(month)),
    dailyPayments: key(COLLECTIONS.paymentIndexes, dailyId),
    monthlyReport: reportKey('monthly_sales', 'global')
  });
  return store.transaction(Object.values(keys), documents => {
    if (documents[keys.guideHistory]) {
      const existing = payment(documents[keys.payment]);
      return { result: { success: true, duplicate: true, guideAmount: Math.max(0, Math.round(number(payload.guideAmount))), collectedAmount: Math.max(0, Math.round(number(payload.collectedAmount))), unpaidStatus: documents[keys.guideHistory].unpaidStatus, adjustmentPayment: existing, sheetMirrorWarning: '', indexWarning: '', snapshotWarning: '' } };
    }
    const snapshot = documents[keys.snapshot];
    const row = snapshot?.rows?.find(item => studentName(item.studentName) === student);
    const current = followup(documents[keys.followup]) || {
      monthName: month, studentName: student, guideAmount: Math.max(0, Math.round(number(row?.guideAmount))),
      unpaidStatus: unpaidStatus(row?.unpaidStatus), lastContactAt: text(row?.lastContactAt),
      lastContactMemo: text(row?.lastContactMemo), contactChannel: contactChannel(row?.contactChannel),
      contactCount: Math.max(0, Math.trunc(number(row?.contactCount))), lastUpdatedAt: ''
    };
    const currentCollected = row ? Math.round(number(row.collectedAmount)) : mergePayments(documents[keys.monthPayments]?.payments || []).filter(item => item.studentName === student).reduce((sum, item) => sum - number(item.amount), 0);
    // Check the original figures inside the transaction, after recognizing a replay.
    if (payload.expectedAmounts !== undefined && (
      !snapshot?.success || payload.expectedAmounts?.guideAmount !== current.guideAmount ||
      payload.expectedAmounts?.collectedAmount !== currentCollected
    )) return { result: failure('수정 요청 이후 안내 금액이나 순수납액이 변경되었습니다. 새로고침 후 금액을 다시 확인해 주세요.') };
    const nextGuide = number(payload.guideAmount);
    const nextCollected = number(payload.collectedAmount);
    const delta = nextCollected - currentCollected;
    if (!Number.isSafeInteger(delta)) return { result: failure('수정 요청 금액의 범위를 확인해 주세요.') };
    const timestamp = nowIso();
    const review = delta < 0 && nextCollected === 0 && ['납부완료','일부완료'].includes(current.unpaidStatus);
    const status = resolveStatus(review ? '확인필요' : current.unpaidStatus, nextGuide, nextCollected);
    const next = { ...current, guideAmount: nextGuide, unpaidStatus: status, lastUpdatedAt: timestamp };
    const writes = {
      [keys.followup]: { ...next, updatedAt: timestamp, source: 'desk_portal' },
      [keys.followupIndex]: updateFollowupIndex(documents[keys.followupIndex], next, timestamp),
      [keys.monthIndex]: monthIndexDocument(month, timestamp, 'tuition_amount_adjustment'),
      [keys.guideHistory]: {
        monthName: month, studentName: student, previousGuideAmount: current.guideAmount,
        nextGuideAmount: nextGuide, unpaidStatus: status, changedAt: timestamp, requestId, reason,
        actorUid: text(identity.uid), actorName: text(identity.name), source: 'desk_portal'
      }
    };
    let adjustmentPayment = null;
    if (delta !== 0) {
      const basePayment = mergePayments(documents[keys.monthPayments]?.payments || [])
        .filter(item => item.studentName === student && item.countsAsPayment !== false && item.entryKind !== 'adjustment')
        .sort(comparePaymentsDesc)[0] || null;
      adjustmentPayment = payment({
        ...adjustment,
        amount: -delta,
        adjustmentForRequestId: basePayment?.requestId || '',
        adjustmentForPaymentKey: basePayment ? paymentKey(basePayment) : '',
        updatedAt: timestamp
      });
      writes[keys.payment] = adjustmentPayment;
      writes[keys.monthPayments] = changePaymentIndex(documents[keys.monthPayments], adjustmentPayment, 'append', 'payments', MONTH_LIMIT, timestamp, { monthName: month, seeded: documents[keys.monthPayments]?.seeded === true });
      writes[keys.dailyPayments] = changePaymentIndex(documents[keys.dailyPayments], adjustmentPayment, 'append', 'payments', DAILY_LIMIT, timestamp, { dateKey: localDateKey });
    }
    const nextSnapshot = updateSnapshotAmount(snapshot, student, nextGuide, nextCollected, status, adjustmentPayment, date);
    if (nextSnapshot) writes[keys.snapshot] = nextSnapshot;
    return {
      writes,
      deletes: [keys.guideReport, keys.studentReport, keys.monthlyReport],
      result: { success: true, guideAmount: nextGuide, collectedAmount: nextCollected, unpaidStatus: status, adjustmentPayment, sheetMirrorWarning: '', indexWarning: '', snapshotWarning: nextSnapshot ? '' : '월별 요약 스냅샷이 없어 원장과 인덱스만 갱신되었습니다.' }
    };
  });
}

function followupMutationKeys(month, student, requestId, incrementContact) {
  return {
    followup: key(COLLECTIONS.followups, followupId(month, student)),
    followupIndex: key(COLLECTIONS.monthlyIndexes, followupIndexId(month)),
    snapshot: key(COLLECTIONS.snapshots, snapshotId(month)),
    monthIndex: key(COLLECTIONS.monthIndex, monthIndexId(month)),
    contactLog: incrementContact ? key(COLLECTIONS.contactLogs, `tl_${requestId}`) : '',
    statusHistory: incrementContact ? '' : key(COLLECTIONS.statusChanges, `ts_${requestId}`),
    guideHistory: key(COLLECTIONS.guideChanges, `tg_${requestId}`),
    guideReport: reportKey('guide_dashboard', 'global'),
    studentReport: reportKey('student_history', student)
  };
}

function changeSnapshotPayment(source, row, action, month, date) {
  if (!source?.success || !Array.isArray(source.rows)) return null;
  const snapshot = structuredClone(source);
  if (action === 'append') ensureSnapshotStudentRow(snapshot, row.studentName);
  const isTarget = item => paymentKey(item) === paymentKey(row);
  snapshot.allPayments = action === 'append' ? mergePayments(row, snapshot.allPayments || []) : (snapshot.allPayments || []).filter(item => !isTarget(item));
  snapshot.payments = action === 'append' ? mergePayments(row, snapshot.payments || []) : (snapshot.payments || []).filter(item => !isTarget(item));
  snapshot.rows = snapshot.rows.map(item => {
    if (studentName(item.studentName) !== row.studentName) return item;
    const copy = { ...item };
    const delta = action === 'append' ? -number(row.amount) : number(row.amount);
    copy.collectedAmount = Math.round(number(copy.collectedAmount) + delta);
    if (row.countsAsPayment !== false && row.entryKind !== 'adjustment') {
      copy.paymentCount = Math.max(0, Math.trunc(number(copy.paymentCount)) + (action === 'append' ? 1 : -1));
    }
    const remaining = snapshot.payments.filter(paymentRow =>
      studentName(paymentRow.studentName) === row.studentName &&
      paymentRow.countsAsPayment !== false && paymentRow.entryKind !== 'adjustment'
    ).sort(comparePaymentsDesc);
    const latest = remaining[0] || {};
    copy.latestPaidAt = text(latest.paidAt);
    copy.latestBusiness = text(latest.business);
    copy.latestMethod = text(latest.paymentType);
    copy.latestCardCompany = text(latest.cardCompany);
    copy.latestApprovalNo = text(latest.approvalNo);
    copy.latestInputAt = text(latest.inputAt);
    copy.outstandingAmount = Math.max(0, Math.round(number(copy.guideAmount) - Math.max(0, number(copy.collectedAmount))));
    // Removing a payment or refunding the balance must retire a derived paid / partial label.
    const review = delta < 0 && copy.collectedAmount <= 0 && ['납부완료','일부완료'].includes(unpaidStatus(copy.unpaidStatus));
    copy.unpaidStatus = resolveStatus(review ? '확인필요' : copy.unpaidStatus, copy.guideAmount, copy.collectedAmount);
    return copy;
  });
  refreshSnapshot(snapshot, month, date);
  return snapshot;
}

function updateSnapshotFollowup(source, student, next, timestamp) {
  if (!source?.success || !Array.isArray(source.rows)) return null;
  const snapshot = structuredClone(source);
  ensureSnapshotStudentRow(snapshot, student);
  snapshot.rows = snapshot.rows.map(row => studentName(row.studentName) === student ? {
    ...row,
    guideAmount: next.guideAmount,
    unpaidStatus: next.unpaidStatus,
    firstGuideAt: next.firstGuideAt || row.firstGuideAt || '',
    lastContactAt: next.lastContactAt,
    lastContactMemo: next.lastContactMemo,
    contactChannel: next.contactChannel,
    contactCount: next.contactCount,
    hiddenFromTuition: Boolean(next.hiddenFromTuition),
    lastUpdatedAt: timestamp,
    outstandingAmount: Math.max(0, next.guideAmount - Math.max(0, number(row.collectedAmount)))
  } : row);
  refreshSnapshot(snapshot, next.monthName, new Date(timestamp));
  return snapshot;
}

function updateSnapshotAmount(source, student, guideAmount, collectedAmount, status, adjustmentPayment, date) {
  if (!source?.success || !Array.isArray(source.rows)) return null;
  let snapshot = structuredClone(source);
  if (adjustmentPayment) snapshot = changeSnapshotPayment(snapshot, adjustmentPayment, 'append', adjustmentPayment.sourceDueMonth, date);
  ensureSnapshotStudentRow(snapshot, student);
  snapshot.rows = snapshot.rows.map(row => studentName(row.studentName) === student ? {
    ...row, guideAmount, collectedAmount, outstandingAmount: Math.max(0, guideAmount - collectedAmount), unpaidStatus: status
  } : row);
  refreshSnapshot(snapshot, adjustmentPayment?.sourceDueMonth || snapshot.selectedMonth, date);
  return snapshot;
}

function refreshSnapshot(snapshot, month, date) {
  const stats = summaryStats((snapshot.rows || []).filter(row => !row.hiddenFromTuition), snapshot.payments || []);
  snapshot.kpi = stats.kpi;
  snapshot.chart = stats.chart;
  const today = formatDateKey(date);
  snapshot.todayPayments = (snapshot.allPayments || []).filter(row => paidDateKey(row) === today);
  snapshot.selectedMonth = monthName(month) || snapshot.selectedMonth;
  snapshot.snapshot = { ...(snapshot.snapshot || {}), source: 'cloud-run-transaction', computedAt: date.toISOString(), schemaVersion: 'v4' };
}

function changePaymentIndex(source, row, action, field, limit, timestamp, extras = {}) {
  const current = source?.[field] || [];
  const rows = action === 'append' ? mergePayments(row, current) : current.map(payment).filter(item => item && paymentKey(item) !== paymentKey(row)).sort(comparePaymentsDesc);
  if (!rows.length && action === 'delete') return null;
  return { ...extras, [field]: rows.slice(0, limit), updatedAt: timestamp, source: 'desk_portal' };
}

function replacePaymentIndex(source, previous, updated, field, limit, timestamp, extras = {}) {
  const withoutPrevious = changePaymentIndex(source, previous, 'delete', field, limit, timestamp, extras) || { ...extras, [field]: [] };
  return changePaymentIndex(withoutPrevious, updated, 'append', field, limit, timestamp, extras);
}

function replaceSnapshotPayment(source, previous, updated, month, date) {
  if (!source?.success || !Array.isArray(source.rows)) return null;
  const existsInMonth = (source.payments || []).some(row => paymentKey(row) === paymentKey(previous));
  const hasStudentRow = source.rows.some(row => studentName(row.studentName) === previous.studentName);
  if (!existsInMonth || !hasStudentRow) return null;
  const removed = changeSnapshotPayment(source, previous, 'delete', month, date);
  return removed ? changeSnapshotPayment(removed, updated, 'append', month, date) : null;
}

function paymentMutationFingerprint(row) {
  const normalized = payment(row) || {};
  return JSON.stringify([
    normalized.rowNumber, normalized.dueDate, normalized.studentName, normalized.itemName,
    normalized.amount, normalized.paidAt, normalized.business, normalized.paymentType,
    normalized.cardCompany, normalized.approvalNo, normalized.inputAt, normalized.issueMemo,
    normalized.originMonth, normalized.sourceMonth, normalized.sourceDueMonth,
    normalized.requestId, normalized.entryKind, normalized.countsAsPayment,
    normalized.adjustmentForRequestId, normalized.adjustmentForPaymentKey,
    normalized.originalPaymentKey, normalized.source
  ]);
}

function paymentHistoryIdentity(row) {
  const normalized = payment(row);
  return normalized ? normalized.originalPaymentKey || paymentKey(normalized) : '';
}

function normalizePaymentHistoryEvent(source = {}) {
  const current = payment(source.payment || source.updatedPayment || source.deletedPayment);
  const previous = payment(source.previousPayment);
  const action = ['created', 'updated', 'deleted'].includes(text(source.action)) ? text(source.action) : '';
  const eventId = text(source.eventId || source.id || source.requestId);
  if (!action || !eventId || !(current || previous)) return null;
  return {
    eventId,
    requestId: text(source.requestId),
    paymentIdentity: text(source.paymentIdentity) || paymentHistoryIdentity(current || previous),
    action,
    changedAt: text(source.changedAt || source.deletedAt || current?.createdAt || current?.updatedAt),
    reason: text(source.reason, 300),
    actorUid: text(source.actorUid),
    actorName: text(source.actorName) || '기존 기록',
    previousPayment: previous,
    payment: current || previous
  };
}

function paymentHistoryEventDedupeKey(event) {
  return `${event.action}:${event.requestId || event.eventId}`;
}

function updateFollowupIndex(source, row, timestamp) {
  const rows = (source?.rows || []).map(followup).filter(Boolean).filter(item => !(item.monthName === row.monthName && item.studentName === row.studentName));
  rows.push(row);
  return { monthName: row.monthName, rows, seeded: source?.seeded === true, updatedAt: timestamp, source: 'desk_portal' };
}

function paymentResult(record, duplicate, snapshotUpdated) {
  return {
    success: true, duplicate, sheetMirrorWarning: '', indexWarning: '',
    snapshotWarning: snapshotUpdated ? '' : '월별 요약 스냅샷이 없어 원장과 인덱스만 갱신되었습니다.',
    storage: { firestore: true, sheetMirror: false, indexesUpdated: true, snapshotUpdated, snapshotDeferred: !snapshotUpdated },
    payment: payment(record)
  };
}

async function loadMonths(store) {
  const indexed = await store.list(COLLECTIONS.monthIndex, 120);
  let months = sortMonths(indexed.map(item => item.monthName));
  if (!months.length) {
    const snapshots = await store.list(COLLECTIONS.snapshots, 120);
    months = sortMonths(snapshots.map(item => item.selectedMonth || item.monthName));
  }
  return months;
}

async function loadSnapshots(store) {
  const months = await loadMonths(store);
  const snapshots = await Promise.all(months.map(async month => {
    const snapshot = await store.get(key(COLLECTIONS.snapshots, snapshotId(month)));
    return snapshot?.success ? { ...structuredClone(snapshot), selectedMonth: month } : null;
  }));
  return snapshots.filter(Boolean);
}

async function loadTuitionMonthContext(store, months) {
  const normalizedMonths = sortMonths(months);
  const records = await Promise.all(normalizedMonths.map(async month => {
    const [snapshot, paymentIndex] = await Promise.all([
      store.get(key(COLLECTIONS.snapshots, snapshotId(month))),
      store.get(key(COLLECTIONS.paymentIndexes, monthPaymentIndexId(month)))
    ]);
    const rows = snapshot?.success && Array.isArray(snapshot.rows) ? snapshot.rows : [];
    const payments = mergePayments(
      snapshot?.success && Array.isArray(snapshot.payments) ? snapshot.payments : [],
      paymentIndex?.payments || []
    ).map(row => ({ ...row, sourceMonth: monthName(row.sourceMonth) || month }));
    return {
      monthName: month,
      generated: true,
      hasData: rows.length > 0 || payments.length > 0,
      rowCount: rows.length,
      paymentCount: payments.length,
      rows: rows.map(row => ({ ...structuredClone(row), sourceMonth: month })),
      payments
    };
  }));
  const briefingRecords = records.filter(record => record.hasData);
  return {
    monthAvailability: records.map(({ rows, payments, ...record }) => record),
    briefingMonths: briefingRecords.map(record => record.monthName),
    briefingRows: briefingRecords.flatMap(record => record.rows),
    briefingPayments: mergePayments(briefingRecords.flatMap(record => record.payments))
  };
}

function pendingSummary(month, months, reason, monthContext = {}) {
  const stats = summaryStats([], []);
  return {
    success: true,
    selectedMonth: month,
    months,
    ...stats,
    allPayments: [],
    todayPayments: [],
    rows: [],
    monthAvailability: monthContext.monthAvailability || [],
    briefingMonths: monthContext.briefingMonths || [],
    briefingRows: monthContext.briefingRows || [],
    briefingPayments: monthContext.briefingPayments || [],
    pendingSummary: true,
    pendingReason: reason,
    cache: { source: 'bootstrap-pending' },
    indexStatus: buildIndexStatus(month, { source: 'bootstrap-pending' })
  };
}

function buildIndexStatus(month, cache, recent, payments, followups, charges) {
  const compact = (label, document, field) => ({ label, ready: document?.seeded === true, count: Array.isArray(document?.[field]) ? document[field].length : 0, updatedAt: text(document?.updatedAt) });
  return {
    monthName: month,
    checkedAt: new Date().toISOString(),
    summary: { source: text(cache?.source || 'computed'), updatedAt: text(cache?.computedAt || cache?.updatedAt) },
    recentPayments: compact('최근 수납', recent, 'payments'),
    monthPayments: compact('월별 수납', payments, 'payments'),
    followups: compact('안내/연락', followups, 'rows'),
    charges: compact('안내금액', charges, 'rows')
  };
}

function reportSource(snapshots) {
  return { source: 'cloud-run-snapshots', version: snapshots.map(item => item.selectedMonth).join('|') };
}

function reportKey(kind, value) {
  return key(COLLECTIONS.monthlyIndexes, `report_${kind}_${Buffer.from(String(value || 'global'), 'utf8').toString('base64url').slice(0, 90)}`);
}

function followupIndexId(month) { return `followups_${monthName(month)}`; }
function monthPaymentIndexId(month) { return `payment_month_${monthName(month)}`; }
function dailyPaymentIndexId(dateKey) { return /^\d{4}-\d{2}-\d{2}$/.test(text(dateKey)) ? `daily_${dateKey.replaceAll('-', '_')}` : ''; }
function key(collection, id) { return id ? `${collection}/${id}` : ''; }
function requiredRequestId(payload) { return clientRequestId(payload.clientRequestId); }
function monthIndexDocument(month, timestamp, source) { return { monthName: month, updatedAt: timestamp, source }; }
function failure(message) { return { success: false, message }; }

function isInactiveStudent(document) {
  if (excludedByGraduation(document) || stopped(document)) return true;
  const status = text(document?.status || document?.registrationStatus || document?.enrollmentStatus).toUpperCase();
  if (/^(INACTIVE|DISABLED|DELETED|STOPPED|WITHDRAWN|PAUSED|중지|중지생|퇴원|퇴원생|휴원|휴원생|비활성|삭제)$/.test(status)) return true;
  return document?.active === false || document?.isActive === false;
}

export function isActiveStudent(document) {
  if (isInactiveStudent(document)) return false;
  const status = text(document?.status || document?.registrationStatus || document?.enrollmentStatus).toUpperCase();
  return document?.active === true
    || document?.isActive === true
    || /^(ACTIVE|REGISTERED|ENROLLED|CURRENT|재원|재원생|등록)$/.test(status);
}

async function loadActiveStudentDocuments(store) {
  if (typeof store.listWhere !== 'function') return store.list(COLLECTIONS.students, 1000);
  const activeStatuses = ['ACTIVE', 'REGISTERED', 'ENROLLED', 'CURRENT', 'RETURNING', '재원', '등록'];
  const groups = await Promise.all([
    store.listWhere(COLLECTIONS.students, 'active', '==', true, 5000),
    store.listWhere(COLLECTIONS.students, 'isActive', '==', true, 5000),
    store.listWhere(COLLECTIONS.students, 'status', 'in', activeStatuses, 5000)
  ]);
  const documents = new Map();
  groups.flat().forEach(document => {
    const id = text(document?.id || document?.studentId || document?.canonicalStudentId);
    if (id && !documents.has(id)) documents.set(id, document);
  });
  return [...documents.values()];
}

function studentMasterTuitionRow(document) {
  const name = studentName(document?.studentName || document?.name || document?.displayName);
  if (!name) return null;
  return {
    ...baseTuitionRow(name),
    studentId: text(document?.studentId || document?.id),
    firstAttendanceDate: text(document?.firstAttendanceDate),
    school: text(document?.school || document?.schoolName),
    grade: text(document?.grade || document?.gradeName),
    masterRegistrationStatus: text(document?.status || document?.registrationStatus || document?.enrollmentStatus),
    source: 'firestore-student-master'
  };
}

function baseTuitionRow(student) {
  return {
    studentName: studentName(student), school: '', grade: '', guideAmount: 0,
    collectedAmount: 0, outstandingAmount: 0, paymentCount: 0, unpaidStatus: '안내이전',
    contactCount: 0, lastContactAt: '', lastContactMemo: '', contactChannel: '', lastUpdatedAt: ''
  };
}

function ensureSnapshotStudentRow(snapshot, student) {
  const name = studentName(student);
  if (!name || snapshot.rows.some(row => studentName(row.studentName) === name)) return;
  snapshot.rows.push(baseTuitionRow(name));
}

function mergeStudentMasterRows(snapshotRows, masterRows) {
  const masterByName = new Map(masterRows.map(row => [studentName(row.studentName), row]));
  const merged = structuredClone(snapshotRows || []).map(row => {
    const master = masterByName.get(studentName(row.studentName));
    if (!master) return row;
    masterByName.delete(studentName(row.studentName));
    return {
      ...row,
      studentId: text(row.studentId) || master.studentId,
      school: text(row.school) || master.school,
      grade: text(row.grade) || master.grade,
      firstAttendanceDate: master.firstAttendanceDate || text(row.firstAttendanceDate),
      masterRegistrationStatus: master.masterRegistrationStatus || text(row.masterRegistrationStatus)
    };
  });
  return merged.concat([...masterByName.values()].sort((a, b) => a.studentName.localeCompare(b.studentName, 'ko')));
}

function studentMasterRow(document) {
  const name = studentName(document?.studentName || document?.name || document?.displayName);
  if (!name) return null;
  const registrationStatus = text(document?.status || document?.registrationStatus || document?.enrollmentStatus)
    || (document?.active === false || document?.isActive === false ? 'INACTIVE' : '');
  return {
    id: text(document?.studentId || document?.id),
    name,
    school: text(document?.school || document?.schoolName),
    grade: text(document?.grade || document?.gradeName),
    registrationStatus,
    inactive: true,
    source: 'firestore'
  };
}
function compareContacts(a, b) { return b.contactCount - a.contactCount || a.studentName.localeCompare(b.studentName, 'ko'); }
function routeLabel(row) { return text(row.paymentType) || (text(row.issueMemo).includes('현금') ? '현금' : '기타'); }

function previousMonthName(value) {
  const normalized = monthName(value);
  if (!normalized) return '';
  const [yearText, monthText] = normalized.replace(/s$/, '').split('-');
  const date = new Date(2000 + Number(yearText), Number(monthText) - 2, 1);
  return `${String(date.getFullYear()).slice(-2)}-${String(date.getMonth() + 1).padStart(2, '0')}s`;
}

function previousMonthPaymentMetadata(rows) {
  return mergePayments(rows || []).reduce((metadata, row) => {
    const student = studentName(row.studentName);
    if (!student) return metadata;
    if (!metadata.methods[student] && text(row.paymentType)) metadata.methods[student] = text(row.paymentType);
    const paidDate = paidDateKey(row);
    if (isActualPayment(row) && paidDate && (!metadata.earliestDates[student] || paidDate < metadata.earliestDates[student])) {
      metadata.earliestDates[student] = paidDate;
    }
    return metadata;
  }, { methods: {}, earliestDates: {} });
}

function isActualPayment(row) {
  return row?.countsAsPayment !== false && row?.entryKind !== 'adjustment' && number(row?.amount) < 0;
}

function monthLabel(value) {
  const normalized = monthName(value);
  return normalized ? normalized.replace(/s$/, '') : '';
}

function errorLabel(name) {
  const labels = {
    getTuitionAssignees: '담당자 조회 오류', saveTuitionAssignees: '담당자 저장 오류',
    batchUpdateTuitionAssignees: '담당자 일괄 변경 오류',
    createTuitionMonth: '수강료 월 생성 오류',
    getTuitionBootstrapData: '수강료 초기 데이터 로드 오류', getTuitionMonthSummary: '수강료 요약 조회 오류',
    getTuitionStudentMonthlyHistory: '학생 월별 이력 조회 오류', getTuitionStudentMemoNotes: '수강료 메모 조회 오류',
    getTuitionGuideCalendar: '안내 캘린더 조회 오류', getTuitionGuideDashboard: '안내 대시보드 조회 오류', getTuitionMonthlySalesOverview: '월별 매출 집계 오류',
    saveTuitionStatusOnly: '상태 저장 오류', saveTuitionFollowup: '연락기록 저장 오류',
    saveTuitionStudentMemo: '수강료 메모 저장 오류', saveTuitionAmountAdjustment: '금액 수정 오류',
    appendTuitionPaymentEntry: '수납 입력 오류', updateTuitionPaymentEntry: '수납 수정 오류', deleteTuitionPaymentEntry: '수납 삭제 오류',
    getTuitionPaymentHistory: '수납 변경 이력 조회 오류'
  };
  return labels[name] || '수강료 API 오류';
}
