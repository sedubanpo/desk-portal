import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDeskHandlers } from '../src/desk/handlers.js';

const memoActor = { uid: 'qa-admin', name: '테스트 관리자', role: 'ADMIN' };

function clone(value) { return value == null ? value : structuredClone(value); }

function memoryStore(seed = {}) {
  let root = clone(seed);
  const parts = path => String(path || '').split('/').filter(Boolean);
  const read = path => parts(path).reduce((value, key) => value && value[key], root);
  const write = (path, value) => {
    const keys = parts(path);
    if (!keys.length) { root = clone(value); return; }
    let target = root;
    keys.slice(0, -1).forEach(key => { if (!target[key] || typeof target[key] !== 'object') target[key] = {}; target = target[key]; });
    if (value === null) delete target[keys.at(-1)]; else target[keys.at(-1)] = clone(value);
  };
  return {
    get: async path => clone(read(path)),
    set: async (path, value) => { write(path, value); return clone(value); },
    remove: async path => write(path, null),
    update: async (path, updates) => Object.entries(updates).forEach(([key, value]) => write([path, key].filter(Boolean).join('/'), value)),
    transaction: async (path, update) => { const next = update(clone(read(path))); if (typeof next !== 'undefined') write(path, next); return clone(read(path)); },
    dump: () => clone(root)
  };
}

test('staff directory includes inactive and positionless accounts without private fields', async () => {
  const handlers = createDeskHandlers({
    store: memoryStore(),
    loadStaffDirectory: async () => [
      { uid: 'staff-2', name: '안종성', staffPosition: '대리', loginId: '01086262428', phone: '01086262428' },
      { uid: 'staff-1', name: '김유민', staffPosition: '주임', status: 'INACTIVE', email: 'staff@example.com' },
      { uid: 'missing-position', name: '직급없음', staffPosition: '' }
    ]
  });

  const result = await handlers.getDeskStaffDirectory();

  assert.deepEqual(result, {
    success: true,
    staff: [
      { uid: 'staff-1', name: '김유민', staffPosition: '주임', status: 'INACTIVE' },
      { uid: 'staff-2', name: '안종성', staffPosition: '대리', status: 'ACTIVE' },
      { uid: 'missing-position', name: '직급없음', staffPosition: '', status: 'ACTIVE' }
    ]
  });
});

test('schedule read preserves legacy shape and filters retired workers without mutating data', async () => {
  const store = memoryStore({ desk_portal: { monthly_schedule: { '2026-07': { entries: {
    current: { id: 'current', date: '2026-07-15', worker: '안종성', start: '14:00', end: '22:30' },
    retired: { id: 'retired', date: '2026-07-15', worker: '유지연', start: '14:00', end: '22:30' }
  } } } } });
  const handlers = createDeskHandlers({ store, now: () => '2026-07-15T00:00:00.000Z' });
  const result = await handlers.getDeskScheduleMonthData({ monthKey: '2026-07' });
  assert.equal(result.success, true);
  assert.deepEqual(result.entries.map(item => item.id), ['current']);
  assert.ok(store.dump().desk_portal.monthly_schedule['2026-07'].entries.retired, 'read path must not delete operating data');
});

test('schedule validation rejects retired workers before any write', async () => {
  const store = memoryStore();
  const result = await createDeskHandlers({ store }).saveDeskScheduleEntry({ monthKey: '2026-07', entry: { id: 'x', date: '2026-07-15', worker: '이창연', start: '10:00', end: '18:00' } });
  assert.equal(result.success, false);
  assert.match(result.message, /퇴사자/);
  assert.deepEqual(store.dump(), {});
});

test('desk writes reject unsafe RTDB record IDs before constructing storage paths', async () => {
  const store = memoryStore();
  const handlers = createDeskHandlers({ store });

  const schedule = await handlers.saveDeskScheduleEntry({
    monthKey: '2026-07', entry: { id: '../other', date: '2026-07-15', worker: '안종성', start: '10:00', end: '18:00' }
  });
  const batch = await handlers.batchUpdateDeskScheduleEntries({ monthKey: '2026-07', deleteIds: ['safe-id', '../other'] });
  const task = await handlers.saveDeskDailyJournalTask({
    dateKey: '2026-07-15', task: { id: '../other', worker: '안종성', title: '경로 검사' }
  });
  const memo = await handlers.saveDeskDailyJournalMemo({
    dateKey: '2026-07-15', memo: { id: '../other', worker: '안종성', text: '경로 검사' }
  }, memoActor);
  const request = await handlers.saveDeskAttendanceCorrectionDecision({
    monthKey: '2026-07', requestId: '../other', decision: 'APPROVED'
  });

  assert.equal(schedule.success, false);
  assert.equal(batch.success, false);
  assert.equal(task.success, false);
  assert.equal(memo.success, false);
  assert.equal(request.success, false);
  assert.deepEqual(store.dump(), {});
});

test('schedule writes retain dated versions with actor and exact day snapshots', async () => {
  const store = memoryStore({ desk_portal: { monthly_schedule: { '2026-08': { entries: {
    first: { id: 'first', date: '2026-08-01', worker: '안종성', role: '오후 데스크', start: '13:30', end: '21:00' }
  } } } } });
  let stamp = '2026-07-31T06:00:00.000Z';
  const handlers = createDeskHandlers({ store, now: () => stamp });

  const saved = await handlers.saveDeskScheduleEntry({
    monthKey: '2026-08',
    entry: { id: 'first', date: '2026-08-01', worker: '안종성', role: '오후 데스크', start: '14:00', end: '22:00' }
  }, { uid: 'manager-1', name: '예스영어학원 관리자' });
  assert.equal(saved.latestVersion.actorName, '예스영어학원 관리자');
  assert.equal(saved.latestVersion.summary, '안종성 일정 수정');

  stamp = '2026-07-31T07:00:00.000Z';
  await handlers.saveDeskScheduleEntry({
    monthKey: '2026-08',
    entry: { id: 'second', date: '2026-08-01', worker: '이민현', role: '마감 담당', start: '16:00', end: '22:30' }
  }, { uid: 'manager-2', name: '홍성우' });

  const history = await handlers.getDeskScheduleDayHistory({ dateKey: '2026-08-01' });
  assert.equal(history.versions.length, 2);
  assert.equal(history.versions[0].actorName, '홍성우');
  assert.equal(history.versions[0].entries.length, 2);
  assert.equal(history.versions[1].beforeEntries[0].start, '13:30');
  assert.equal(history.versions[1].entries[0].start, '14:00');

  const month = await handlers.getDeskScheduleMonthData({ monthKey: '2026-08' });
  assert.equal(month.latestVersions['2026-08-01'].createdAt, '2026-07-31T07:00:00.000Z');
  assert.equal(month.latestVersions['2026-08-01'].entryCount, 2);
});

test('schedule batch writes one version for each affected date', async () => {
  const store = memoryStore({ desk_portal: { monthly_schedule: { '2026-08': { entries: {
    first: { id: 'first', date: '2026-08-01', worker: '안종성', start: '13:30', end: '21:00' },
    second: { id: 'second', date: '2026-08-02', worker: '이민현', start: '16:00', end: '22:30' }
  } } } } });
  const handlers = createDeskHandlers({ store, now: () => '2026-07-31T08:00:00.000Z' });
  const result = await handlers.batchUpdateDeskScheduleEntries({
    monthKey: '2026-08',
    deleteIds: ['first', 'second'],
    entries: []
  }, { role:'ADMIN', uid: 'manager-1', name: '관리자' });
  assert.deepEqual(Object.keys(result.latestVersions).sort(), ['2026-08-01', '2026-08-02']);
  assert.equal((await handlers.getDeskScheduleDayHistory({ dateKey: '2026-08-01' })).versions[0].entries.length, 0);
  assert.equal((await handlers.getDeskScheduleDayHistory({ dateKey: '2026-08-02' })).versions[0].summary, '이민현 일정 삭제');
});

test('attendance punch, correction approval, and audit history remain linked', async () => {
  const store = memoryStore({ desk_portal: { monthly_schedule: { '2026-08': { entries: {
    shift: { id: 'shift', date: '2026-08-08', worker: '안종성', start: '09:30', end: '18:00' }
  } } } } });
  let stamp = '2026-08-08T00:31:00.000Z';
  const handlers = createDeskHandlers({ store, now: () => stamp });
  const staff = { uid: 'staff-1', name: '안종성', role: 'STAFF', staffPosition: '대리' };

  const clockIn = await handlers.saveDeskAttendancePunch({ dateKey: '2026-08-08', type: 'clockIn' }, staff);
  assert.equal(clockIn.success, true);
  assert.equal(clockIn.record.scheduledStart, '09:30');
  assert.equal(clockIn.record.clockIn, stamp);

  stamp = '2026-08-08T09:10:00.000Z';
  const clockOut = await handlers.saveDeskAttendancePunch({ dateKey: '2026-08-08', type: 'clockOut' }, staff);
  assert.equal(clockOut.record.clockOut, stamp);

  stamp = '2026-08-08T10:00:00.000Z';
  const requested = await handlers.saveDeskAttendanceCorrectionRequest({
    dateKey: '2026-08-08', requestedClockIn: '09:30', requestedClockOut: '18:00', reason: '현장 업무 후 기록'
  }, staff);
  assert.equal(requested.request.status, 'PENDING');

  stamp = '2026-08-08T10:30:00.000Z';
  const approved = await handlers.saveDeskAttendanceCorrectionDecision({
    monthKey: '2026-08', requestId: requested.request.id, decision: 'APPROVED'
  }, { uid: 'admin-1', name: '관리자', role: 'ADMIN' });
  assert.equal(approved.request.status, 'APPROVED');
  assert.equal(approved.record.corrected, true);
  assert.equal(approved.record.clockIn, '2026-08-08T00:30:00.000Z');
  assert.equal(approved.record.clockOut, '2026-08-08T09:00:00.000Z');

  const staffMonth = await handlers.getDeskAttendanceMonthData({ monthKey: '2026-08' }, staff);
  assert.equal(staffMonth.records.length, 1);
  assert.equal(staffMonth.requests.length, 1);
  assert.equal(staffMonth.audits.length, 4);
  assert.equal(staffMonth.summary[0].correctedDays, 1);
  assert.equal(staffMonth.summary[0].workedMinutes, 510);
});

test('invalid attendance and reversed corrections never change recorded working time or audit a false approval', async () => {
  const store = memoryStore();
  const handlers = createDeskHandlers({store,now:()=>'2026-08-08T04:30:00.000Z'});
  const staff = {uid:'staff-1',name:'가예시',role:'STAFF'};
  const admin = {uid:'admin',name:'검토자',role:'ADMIN'};
  const dateKey='2026-08-08', monthKey='2026-08';
  assert.equal((await handlers.saveDeskAttendancePunch({dateKey,type:'clockOut'},staff)).success,false);
  const correction={dateKey,reason:'현장 근무 시간 대조',requestedClockIn:'13:30',requestedClockOut:'21:30'};
  for (const bad of [{dateKey:'2026-02-30'},{requestedClockIn:'9:90'},{requestedClockOut:'25:00'},
    {requestedClockOut:'13:30'},{requestedClockOut:'10:00'}]) {
    assert.equal((await handlers.saveDeskAttendanceCorrectionRequest({...correction,...bad},staff)).success,false);
  }
  assert.equal((await handlers.getDeskAttendanceMonthData({monthKey},admin)).audits.length,0);
  await handlers.saveDeskAttendancePunch({dateKey,type:'clockIn'},staff);
  const pending=await handlers.saveDeskAttendanceCorrectionRequest({...correction,requestedClockIn:'',requestedClockOut:'12:00'},staff);
  const decision=await handlers.saveDeskAttendanceCorrectionDecision({monthKey,requestId:pending.request.id,decision:'APPROVED'},admin);
  assert.equal(decision.success,false);
  const report=await handlers.getDeskAttendanceMonthData({monthKey},admin);
  assert.equal(report.records[0].clockOut,'');
  assert.equal(report.requests[0].status,'PENDING');
  assert.equal(report.audits.length,2);
});


test('staff attendance reads never expose another worker', async () => {
  const store = memoryStore({ desk_portal: { staff_attendance: { '2026-08': { '2026-08-08': {
    'staff-1': { uid: 'staff-1', name: '안종성', dateKey: '2026-08-08', clockIn: '2026-08-08T00:30:00.000Z' },
    'staff-2': { uid: 'staff-2', name: '이민현', dateKey: '2026-08-08', clockIn: '2026-08-08T07:00:00.000Z' }
  } } } } });
  const result = await createDeskHandlers({ store }).getDeskAttendanceMonthData(
    { monthKey: '2026-08' },
    { uid: 'staff-1', name: '안종성', role: 'STAFF' }
  );
  assert.deepEqual(result.records.map(item => item.uid), ['staff-1']);
});

test('self-punches cannot create past or future attendance records', async () => {
  const store = memoryStore();
  const handlers = createDeskHandlers({ store, now: () => '2026-08-08T01:00:00.000Z' });
  const identity = { uid: 'staff-1', name: '안종성' };

  const past = await handlers.saveDeskAttendancePunch({ dateKey: '2026-08-07', type: 'clockIn' }, identity);
  const future = await handlers.saveDeskAttendancePunch({ dateKey: '2026-08-09', type: 'clockIn' }, identity);

  assert.equal(past.success, false);
  assert.equal(future.success, false);
  assert.match(past.message, /정정 요청/);
  assert.deepEqual(store.dump(), {});
});

test('journal task write updates the day record and pending index together', async () => {
  const store = memoryStore();
  const handlers = createDeskHandlers({ store, now: () => '2026-07-15T03:00:00.000Z' });
  const saved = await handlers.saveDeskDailyJournalTask({ dateKey: '2026-07-15', task: { id: 'task-1', worker: '안종성', title: '마감 점검' } }, {role:'ADMIN',uid:'manager-1',name:'관리자'});
  assert.equal(saved.success, true);
  assert.equal(store.dump().desk_portal.daily_journal['2026-07-15'].tasks['task-1'].title, '마감 점검');
  assert.equal(store.dump().desk_portal.daily_pending_tasks['task-1'].title, '마감 점검');

  await handlers.saveDeskDailyJournalTask({ dateKey: '2026-07-15', task: { ...saved.task, completed: true } }, { role:'ADMIN', uid: 'manager-1', name: '관리자' });
  assert.equal(store.dump().desk_portal.daily_pending_tasks?.['task-1'], undefined);
  assert.equal(store.dump().desk_portal.daily_journal['2026-07-15'].tasks['task-1'].createdByName, '관리자');
});

test('pending task read returns every assignee when the worker filter is empty', async () => {
  const store = memoryStore({ desk_portal: { daily_pending_tasks: {
    'task-on-duty': { id: 'task-on-duty', dateKey: '2026-07-14', worker: '안종성', title: '당일 담당 업무', completed: false },
    'task-off-duty': { id: 'task-off-duty', dateKey: '2026-07-13', worker: '이민현', title: '다음 근무일 확인 업무', completed: false }
  } } });
  const handlers = createDeskHandlers({ store, now: () => '2026-07-15T03:00:00.000Z' });

  const all = await handlers.getDeskDailyJournalPendingTasks({ beforeDateKey: '2026-07-15', workers: [] });
  assert.deepEqual(all.tasks.map(item => item.id).sort(), ['task-off-duty', 'task-on-duty']);

  const filtered = await handlers.getDeskDailyJournalPendingTasks({ beforeDateKey: '2026-07-15', workers: ['안종성'] });
  assert.deepEqual(filtered.tasks.map(item => item.id), ['task-on-duty']);
});

test('task ledger includes completed and soft-deleted assignment history', async () => {
  const store = memoryStore({ desk_portal: { daily_journal: {
    '2026-07-14': { tasks: { completed: { id: 'completed', worker: '안종성', title: '완료 업무', completed: true } } },
    '2026-07-15': { tasks: { pending: { id: 'pending', worker: '이민현', title: '확인 업무', progressStatus: '확인 필요', unresolvedReason: '답변 대기', nextAction: '7/16 재확인' } } }
  } } });
  const handlers = createDeskHandlers({ store, now: () => '2026-07-15T03:00:00.000Z' });

  await handlers.deleteDeskDailyJournalTask({ dateKey: '2026-07-15', id: 'pending' }, { role:'ADMIN', uid: 'admin-1', name: '관리자' });
  const ledger = await handlers.getDeskDailyJournalTaskLedger();

  assert.equal(ledger.summary.total, 2);
  assert.equal(ledger.summary.completed, 1);
  assert.equal(ledger.summary.deleted, 1);
  assert.equal(ledger.tasks.find(item => item.id === 'pending').deletedByName, '관리자');
  assert.equal(store.dump().desk_portal.daily_journal['2026-07-15'].tasks.pending.deleted, true);
  assert.equal(store.dump().desk_portal.daily_pending_tasks?.pending, undefined);
});

test('legacy branch inventory becomes one shared item with preserved branch quantities and selections', async () => {
  const store = memoryStore({ desk_portal: { supplies: {
    consumables: [
      { id: 'paper-main', itemName: '종이', productName: 'A4', branch: '본관', qty: 1, maxQty: 3, safetyQty: 1, unit: '권' },
      { id: 'paper-annex', itemName: '종이', productName: 'A4', branch: '2관', qty: 2, maxQty: 3, safetyQty: 1, unit: '권' }
    ],
    purchaseSelections: {
      'paper-main': { selected: false, requestQty: 1 },
      'paper-annex': { selected: true, requestQty: 2 }
    },
    assets: []
  } } });
  const result = await createDeskHandlers({ store }).getDeskSuppliesData();

  assert.equal(result.success, true);
  assert.equal(result.data.consumables.length, 1);
  const paper = result.data.consumables[0];
  assert.equal(paper.id, 'paper-main');
  assert.equal(paper.branchStocks['본관'].qty, 1);
  assert.equal(paper.branchStocks['2관'].qty, 2);
  assert.deepEqual(paper.branchStocks['3관'], { qty: 0, maxQty: 0, safetyQty: 0 });
  assert.equal(result.data.purchaseSelections['paper-main:3관'].selected, false);
  assert.deepEqual(result.data.purchaseSelections['paper-main:본관'], { selected: false, requestQty: 1 });
  assert.deepEqual(result.data.purchaseSelections['paper-main:2관'], { selected: true, requestQty: 2 });
});

test('supply quantity adjustment uses a transaction and records the selected branch change', async () => {
  const store = memoryStore({ desk_portal: { supplies: { consumables: [{
    id: 'paper', itemName: '종이', productName: 'A4', unit: '권',
    branchStocks: {
      '본관': { qty: 1, maxQty: 3, safetyQty: 1 },
      '2관': { qty: 1, maxQty: 3, safetyQty: 1 },
      '3관': { qty: 0, maxQty: 3, safetyQty: 1 }
    }
  }], assets: [] } } });
  let transactions = 0;
  const original = store.transaction;
  store.transaction = async (...args) => { transactions += 1; return original(...args); };
  const handlers = createDeskHandlers({ store, now: () => '2026-08-08T07:25:00.000Z' });
  const result = await handlers.adjustDeskSupplyConsumable(
    { id: 'paper', branch: '2관', delta: 9 },
    { uid: 'desk-1', name: '안종성' }
  );
  assert.equal(result.success, true);
  assert.equal(result.data.consumables[0].branchStocks['본관'].qty, 1);
  assert.equal(result.data.consumables[0].branchStocks['2관'].qty, 3);
  assert.equal(result.data.consumables[0].branchStocks['3관'].qty, 0);
  assert.deepEqual(result.data.consumables[0].changeHistory[0], {
    id: result.data.consumables[0].changeHistory[0].id,
    itemName: '종이',
    branch: '2관',
    delta: 2,
    direction: 'increase',
    beforeQty: 1,
    afterQty: 3,
    changedAt: '2026-08-08T07:25:00.000Z',
    changedBy: '안종성',
    changedByUid: 'desk-1'
  });
  assert.equal(transactions, 1);
});

test('supply quantity adjustment resolves a normalized item when the client has a legacy id', async () => {
  const store = memoryStore({ desk_portal: { supplies: { consumables: [{
    id: 'canonical-paper', itemName: '복사용지', productName: 'A4 80g', unit: '박스',
    branchStocks: {
      '본관': { qty: 2, maxQty: 5, safetyQty: 1 },
      '2관': { qty: 0, maxQty: 5, safetyQty: 1 },
      '3관': { qty: 0, maxQty: 5, safetyQty: 1 }
    }
  }], assets: [] } } });
  const handlers = createDeskHandlers({ store, now: () => '2026-08-10T01:00:00.000Z' });
  const result = await handlers.adjustDeskSupplyConsumable({
    id: 'legacy-paper-2f', itemName: '복사용지', productName: 'A4 80g', unit: '박스', branch: '2관', delta: 1
  }, { uid: 'desk-1', name: '안종성' });
  assert.equal(result.success, true);
  assert.equal(result.data.consumables[0].branchStocks['2관'].qty, 1);
});

test('supply normalization preserves favorites and caps recent change history', async () => {
  const history = Array.from({ length: 55 }, (_, index) => ({
    id: `change-${index}`,
    itemName: '종이',
    branch: '본관',
    delta: index % 2 ? -1 : 1,
    changedAt: `2026-08-${String((index % 9) + 1).padStart(2, '0')}T0${index % 9}:00:00.000Z`,
    changedBy: '관리자'
  }));
  const store = memoryStore({ desk_portal: { supplies: { consumables: [{
    id: 'paper', itemName: '종이', productName: 'A4', favorite: true, changeHistory: history,
    branchStocks: { '본관': { qty: 1, maxQty: 3, safetyQty: 1 } }
  }], assets: [] } } });
  const handlers = createDeskHandlers({ store });
  const result = await handlers.getDeskSuppliesData();
  assert.equal(result.data.consumables[0].favorite, true);
  assert.equal(result.data.consumables[0].changeHistory.length, 50);
  assert.ok(result.data.consumables[0].changeHistory[0].changedAt >= result.data.consumables[0].changeHistory[1].changedAt);
  const saved = await handlers.saveDeskSupplyConsumable({ item: {
    id: 'paper', itemName: '종이', productName: 'A4 80g',
    branchStocks: { '본관': { qty: 1, maxQty: 3, safetyQty: 1 } }
  } });
  assert.equal(saved.data.consumables[0].favorite, true);
  assert.equal(saved.data.consumables[0].changeHistory.length, 50);
});

test('full supply snapshot preserves custom purchase requests', async () => {
  const store = memoryStore();
  const handlers = createDeskHandlers({ store });
  const expectedData = (await handlers.getDeskSuppliesData()).data;
  const result = await handlers.saveDeskSuppliesSnapshot({ expectedData, data: {
    consumables: [{ id: 'paper', itemName: '종이', productName: 'A4', unit: '권', tags: ['문구', '#복사용지'], branchStocks: {
      '본관': { qty: 2, maxQty: 3, safetyQty: 1 },
      '2관': { qty: 1, maxQty: 3, safetyQty: 1 },
      '3관': { qty: 0, maxQty: 3, safetyQty: 1 }
    } }],
    assets: [{ id: 'tablet', type: '태블릿', productName: 'iPad', branch: '3관' }],
    purchaseCustomRequests: [{ id: 'custom-1', itemName: '테스트 요청', requestQty: 2 }]
  } });
  assert.equal(result.success, true);
  assert.equal(result.data.consumables[0].branchStocks['본관'].qty, 2);
  assert.equal(result.data.consumables[0].branchStocks['2관'].qty, 1);
  assert.equal(result.data.consumables[0].branchStocks['3관'].qty, 0);
  assert.deepEqual(result.data.consumables[0].tags, ['#문구', '#복사용지']);
  assert.equal(result.data.assets[0].branch, '3관');
  assert.deepEqual(result.data.purchaseCustomRequests, [{ id: 'custom-1', itemName: '테스트 요청', requestQty: 2 }]);
});

test('full supply snapshot rejects a missing or stale baseline without replacing another write', async () => {
  const store = memoryStore({ desk_portal: { supplies: { purchaseRequestNote: '기존 요청' } } });
  const handlers = createDeskHandlers({ store });
  const expectedData = (await handlers.getDeskSuppliesData()).data;
  const missing = handlers.saveDeskSuppliesSnapshot({ data: { ...expectedData, purchaseRequestNote: '저장 시도' } });
  await assert.rejects(missing, error => error.status === 409 && error.code === 'supplies_snapshot_conflict');
  await handlers.saveDeskSupplyPurchaseState({ purchaseRequestNote: '다른 사용자의 변경' });
  const stale = handlers.saveDeskSuppliesSnapshot({
    expectedData,
    data: { ...expectedData, purchaseRequestNote: '저장 시도' }
  });

  await assert.rejects(stale, error => error.status === 409 && error.code === 'supplies_snapshot_conflict');
  assert.equal((await handlers.getDeskSuppliesData()).data.purchaseRequestNote, '다른 사용자의 변경');
});

test('full supply snapshot waits for the server baseline after a cached-null transaction callback', async () => {
  let stored = { purchaseRequestNote: '서버 기준' };
  const callbacks = [];
  const store = {
    get: async () => clone(stored),
    transaction: async (_path, update) => {
      callbacks.push(update(null));
      const next = update(clone(stored));
      callbacks.push(next);
      if (typeof next !== 'undefined') stored = clone(next);
      return clone(stored);
    }
  };
  const handlers = createDeskHandlers({ store });
  const expectedData = (await handlers.getDeskSuppliesData()).data;
  const result = await handlers.saveDeskSuppliesSnapshot({
    expectedData,
    data: { ...expectedData, purchaseRequestNote: '저장 완료' }
  });

  assert.equal(callbacks[0], null);
  assert.equal(result.success, true);
  assert.equal(result.data.purchaseRequestNote, '저장 완료');
  assert.equal(stored.purchaseRequestNote, '저장 완료');
});

test('full supply snapshot keeps the server value when its retried baseline is stale', async () => {
  let stored = { purchaseRequestNote: '다른 사용자의 서버 변경' };
  const callbacks = [];
  const store = {
    get: async () => ({ purchaseRequestNote: '이전 기준' }),
    transaction: async (_path, update) => {
      callbacks.push(update(null));
      const next = update(clone(stored));
      callbacks.push(next);
      if (typeof next !== 'undefined') stored = clone(next);
      return clone(stored);
    }
  };
  const handlers = createDeskHandlers({ store });
  const expectedData = (await handlers.getDeskSuppliesData()).data;

  await assert.rejects(
    handlers.saveDeskSuppliesSnapshot({ expectedData, data: { ...expectedData, purchaseRequestNote: '유실되면 안 되는 저장' } }),
    error => error.status === 409 && error.code === 'supplies_snapshot_conflict'
  );
  assert.equal(callbacks[0], null);
  assert.equal(callbacks[1].purchaseRequestNote, '다른 사용자의 서버 변경');
  assert.equal(stored.purchaseRequestNote, '다른 사용자의 서버 변경');
});

test('recruiting month filter includes applicants by operational date fields', async () => {
  const store = memoryStore({ desk_portal: { hr_recruiting: { applicants: {
    july: { applicantName: '7월 지원자', nextContactAt: '2026-07-20', createdAt: '2026-06-01T00:00:00.000Z' },
    june: { applicantName: '6월 지원자', nextContactAt: '2026-06-20', createdAt: '2026-06-01T00:00:00.000Z' }
  } } } });
  const result = await createDeskHandlers({ store }).getDeskRecruitingApplicantsData({ monthKey: '2026-07' });
  assert.deepEqual(result.applicants.map(item => item.applicantName), ['7월 지원자']);
});

test('recruiting comments append transactionally and preserve concurrent notes', async () => {
  const store = memoryStore({ desk_portal: { hr_recruiting: { applicants: {
    applicant: { id: 'applicant', applicantName: '테스트 지원자', comments: [{ id: 'old', createdAt: '2026-07-16T01:00:00.000Z', content: '기존 메모' }] }
  } } } });
  let transactions = 0;
  const original = store.transaction;
  store.transaction = async (...args) => { transactions += 1; return original(...args); };
  const handlers = createDeskHandlers({ store, now: () => '2026-07-17T10:00:00.000Z' });
  const result = await handlers.addDeskRecruitingApplicantComment(
    { id: 'applicant', content: '새 코멘트' },
    { uid: 'staff-1', name: '테스트 근무자' }
  );
  assert.equal(result.success, true);
  assert.equal(transactions, 1);
  assert.deepEqual(result.applicant.comments.map(item => item.content), ['새 코멘트', '기존 메모']);
  assert.equal(result.comment.authorName, '테스트 근무자');
});

test('recruiting writes keep using the RTDB storage key when a legacy embedded id differs', async () => {
  const store = memoryStore({ desk_portal: { hr_recruiting: { applicants: {
    'legacy-storage-key': { id: 'embedded-applicant-id', applicantName: '레거시 지원자', subject: '수학' }
  } } } });
  const handlers = createDeskHandlers({ store, now: () => '2026-07-17T11:00:00.000Z' });
  const loaded = await handlers.getDeskRecruitingApplicantsData({});
  assert.equal(loaded.applicants[0].id, 'embedded-applicant-id');
  assert.equal(loaded.applicants[0].storageId, 'legacy-storage-key');

  const commented = await handlers.addDeskRecruitingApplicantComment({
    id: 'embedded-applicant-id', storageId: 'legacy-storage-key', content: '저장 키 확인'
  }, { uid: 'staff-1', name: '테스트 근무자' });
  assert.equal(commented.success, true);
  assert.equal(commented.applicant.storageId, 'legacy-storage-key');
  assert.equal(store.dump().desk_portal.hr_recruiting.applicants['legacy-storage-key'].comments[0].content, '저장 키 확인');
  assert.equal(store.dump().desk_portal.hr_recruiting.applicants['embedded-applicant-id'], undefined);

  const saved = await handlers.saveDeskRecruitingApplicant({ applicant: {
    ...commented.applicant, school: '수정 학교'
  } });
  assert.equal(saved.success, true);
  assert.equal(store.dump().desk_portal.hr_recruiting.applicants['legacy-storage-key'].school, '수정 학교');

  const deleted = await handlers.deleteDeskRecruitingApplicant({
    id: 'embedded-applicant-id', storageId: 'legacy-storage-key'
  });
  assert.equal(deleted.success, true);
  assert.equal(store.dump().desk_portal.hr_recruiting.applicants['legacy-storage-key'], undefined);
});

test('recruiting comments reject empty, oversized, and missing applicant writes', async () => {
  const store = memoryStore();
  const handlers = createDeskHandlers({ store });
  assert.equal((await handlers.addDeskRecruitingApplicantComment({ id: 'missing', content: '메모' })).success, false);
  assert.equal((await handlers.addDeskRecruitingApplicantComment({ id: 'missing', content: ' ' })).success, false);
  assert.equal((await handlers.addDeskRecruitingApplicantComment({ id: 'missing', content: 'x'.repeat(1001) })).success, false);
  assert.equal((await handlers.addDeskRecruitingApplicantComment({ id: 'applicant', storageId: '../invalid', content: '메모' })).success, false);
  assert.deepEqual(store.dump(), {});
});

test('portal config is proxied through an allowlisted server path', async () => {
  const store = memoryStore();
  const handlers = createDeskHandlers({ store });
  const saved = await handlers.saveDeskPortalConfig({
    scope: 'daily', key: 'memoTypes', expectedValue: null, value: [{ id: 'general', label: '일반' }]
  });
  assert.equal(saved.success, true);
  const loaded = await handlers.getDeskPortalConfig({ scope: 'daily', key: 'memoTypes' });
  assert.deepEqual(loaded.value, [{ id: 'general', label: '일반' }]);
  const denied = await handlers.saveDeskPortalConfig({ scope: 'daily', key: '../private', expectedValue: null, value: 'blocked' });
  assert.equal(denied.success, false);
  assert.equal(store.dump().private, undefined);
});

test('portal config CAS rejects missing and stale baselines without replacing a newer value', async () => {
  const store = memoryStore({ desk_portal: { daily_config: { memoTypes: [{ id: 'existing', label: '기존' }] } } });
  const handlers = createDeskHandlers({ store });
  const expectedValue = (await handlers.getDeskPortalConfig({ scope: 'daily', key: 'memoTypes' })).value;

  await assert.rejects(
    handlers.saveDeskPortalConfig({ scope: 'daily', key: 'memoTypes', value: [{ id: 'draft', label: '초안' }] }),
    error => error.status === 409 && error.code === 'portal_config_conflict'
  );
  await store.set('desk_portal/daily_config/memoTypes', [{ id: 'other', label: '다른 사용자' }]);
  await assert.rejects(
    handlers.saveDeskPortalConfig({ scope: 'daily', key: 'memoTypes', expectedValue, value: [{ id: 'draft', label: '초안' }] }),
    error => error.status === 409 && error.code === 'portal_config_conflict'
  );
  assert.deepEqual((await handlers.getDeskPortalConfig({ scope: 'daily', key: 'memoTypes' })).value, [{ id: 'other', label: '다른 사용자' }]);
});

test('portal config CAS retries a cached-null callback against the server baseline', async () => {
  let stored = [{ id: 'existing', label: '서버 기준' }];
  const callbacks = [];
  const store = {
    get: async () => clone(stored),
    transaction: async (_path, update) => {
      callbacks.push(update(null));
      const next = update(clone(stored));
      callbacks.push(next);
      if (typeof next !== 'undefined') stored = clone(next);
      return clone(stored);
    }
  };
  const handlers = createDeskHandlers({ store });
  const expectedValue = (await handlers.getDeskPortalConfig({ scope: 'daily', key: 'memoTypes' })).value;
  const result = await handlers.saveDeskPortalConfig({
    scope: 'daily', key: 'memoTypes', expectedValue, value: [{ id: 'saved', label: '저장 완료' }]
  });

  assert.equal(callbacks[0], null);
  assert.equal(result.success, true);
  assert.deepEqual(result.value, [{ id: 'saved', label: '저장 완료' }]);
  assert.deepEqual(stored, [{ id: 'saved', label: '저장 완료' }]);
});


test('staff publishes shared notices but cannot edit assignments or delete', async () => {
 const handlers=createDeskHandlers({store:memoryStore()});
 const staff={role:'STAFF',uid:'s',name:'테스트근무자'},admin={role:'ADMIN',uid:'a',name:'관리자'};
 const save=(task,who=staff)=>handlers.saveDeskDailyJournalTask({dateKey:'2026-09-14',task},who);
 const notice=await save({id:'notice',worker:'공동업무',category:'__shared__::공지',title:'공지',createdByName:'위조'});
 assert.equal(notice.success,true); assert.equal(notice.task.createdByName,staff.name);
 assert.equal((await save({...notice.task,title:'변경'})).success,false);
 assert.equal((await save({...notice.task,progressStatus:'확인 필요'})).success,false);
 assert.equal((await save({...notice.task,ackWorkers:[staff.name]})).success,true);
 assert.equal((await save({...notice.task,ackWorkers:['다른근무자']})).success,false);
 const assigned=await save({id:'assigned',worker:'다른근무자',title:'업무'},admin);
 assert.equal((await handlers.getDeskDailyJournalTaskLedger({},staff)).tasks.length,1);
 assert.equal((await save({...assigned.task,completed:true})).success,false);
 assert.equal((await handlers.deleteDeskDailyJournalTask({dateKey:'2026-09-14',id:'assigned'},staff)).success,false);
 assert.equal((await handlers.deleteDeskDailyJournalTask({dateKey:'2026-09-14',id:'assigned'},admin)).success,true);
});


test('pending journal reconciles old unindexed tasks and ignores stale completed/deleted index entries', async () => {
  const base = { worker: '안종성', title: '확인 업무', dateKey: '2026-04-01' };
  const store = memoryStore({ desk_portal: {
    daily_journal: { '2026-04-01': { tasks: {
      old: { ...base, id: 'old' }, done: { ...base, id: 'done', completed: true }, gone: { ...base, id: 'gone', deleted: true }
    } } },
    daily_pending_tasks: { done: { ...base, id: 'done' }, gone: { ...base, id: 'gone' } }
  } });
  const api = createDeskHandlers({ store });
  const result = await api.getDeskDailyJournalPendingTasks({ beforeDateKey: '2026-09-16' });
  assert.deepEqual(result.tasks.map(x => x.id), ['old']);
  const ledger = await api.getDeskDailyJournalTaskLedger();
  assert.equal(ledger.tasks.find(x => x.id === 'old').createdAt, '');
  const restored = await api.saveDeskDailyJournalTask({ dateKey: '2026-04-01', task: { ...base, id: 'gone' } }, { role: 'ADMIN' });
  assert.equal(restored.success, false);
  assert.equal(store.dump().desk_portal.daily_journal['2026-04-01'].tasks.gone.deleted, true);
});

test('new assignments use server attribution while legacy edits preserve unknown creators', async () => {
  const store = memoryStore({ desk_portal: { daily_journal: { '2026-04-01': { tasks: { old: { id: 'old', worker: '안종성', title: '기존 업무' } } } } } });
  const api = createDeskHandlers({ store, now: () => '2026-09-16T02:00:00.000Z' });
  const actor = { role: 'ADMIN', uid: 'a', name: '에스에듀' };
  const old = await api.saveDeskDailyJournalTask({ dateKey: '2026-04-01', task: { id: 'old', completed: true } }, actor);
  assert.equal(old.task.createdAt, '');
  assert.equal(old.task.createdByName, '');
  assert.equal(old.task.updatedByName, '에스에듀');
  const fresh = await api.saveDeskDailyJournalTask({ dateKey: '2026-04-01', task: { id: 'new', worker: '안종성', title: '새 업무', createdByName: 'spoof', createdAt: '2020-01-01' } }, actor);
  assert.equal(fresh.task.createdAt, '2026-09-16T02:00:00.000Z');
  assert.equal(fresh.task.createdByName, '에스에듀');
});


test('independent clients see memo create, retry, edit, delete and shared notice acknowledgements', async () => {
  const store = memoryStore();
  const a = createDeskHandlers({ store });
  const b = createDeskHandlers({ store });
  const dateKey = '2026-09-16';
  const memo = { id: 'memo-proof', worker: '안종성', text: '현장 기록', createdAt: '2026-09-16T02:00:00Z' };
  await a.saveDeskDailyJournalMemo({ dateKey, memo }, memoActor);
  await a.saveDeskDailyJournalMemo({ dateKey, memo }, memoActor);
  assert.equal((await b.getDeskDailyJournalData({ dateKey })).memos.length, 1);
  await a.saveDeskDailyJournalMemo({ dateKey, memo: { ...memo, text: '수정한 현장 기록' } }, memoActor);
  assert.equal((await b.getDeskDailyJournalData({ dateKey })).memos[0].text, '수정한 현장 기록');
  await a.deleteDeskDailyJournalMemo({ dateKey, id: memo.id }, memoActor);
  assert.equal((await b.getDeskDailyJournalData({ dateKey })).memos.length, 0);
  const notice = await a.saveDeskDailyJournalTask({ dateKey, task: { id: 'notice-proof', worker: '공동업무', category: '__shared__::공지', title: '공동 업무 확인' } }, { role: 'ADMIN', name: '에스에듀' });
  await b.saveDeskDailyJournalTask({ dateKey, task: { ...notice.task, ackWorkers: ['안종성'] } }, { role: 'STAFF', name: '안종성' });
  assert.deepEqual((await a.getDeskDailyJournalData({ dateKey })).tasks[0].ackWorkers, ['안종성']);
});

test('subscriptions preserve monthly history and isolate records with conflict protection', async () => {
  const handlers=createDeskHandlers({store:memoryStore(),now:()=> '2026-09-24T10:00:00.000Z'});
  const value={name:'ChatGPT',active:true,payments:{'2026-09':{date:'2026-09-24',amount:20,currency:'USD',status:'paid',note:'team'}}};
  const saved=await handlers.saveDeskPortalConfig({scope:'daily',key:'subscriptions/chatgpt',expectedValue:null,value},{name:'테스트 근무자'});
  assert.equal(saved.success,true);
  assert.equal(saved.value.payments['2026-09'].updatedBy,'테스트 근무자');
  await assert.rejects(handlers.saveDeskPortalConfig({scope:'daily',key:'subscriptions/chatgpt',expectedValue:null,value}), /다른 사용자/);
  const other=await handlers.saveDeskPortalConfig({scope:'daily',key:'subscriptions/firebase',expectedValue:null,value:{name:'Firebase',active:true,payments:{}}});
  assert.equal(other.success,true);
  const next=structuredClone(saved.value);next.payments['2026-10']={date:'',amount:null,currency:'KRW',status:'unknown',note:''};
  const updated=await handlers.saveDeskPortalConfig({scope:'daily',key:'subscriptions/chatgpt',expectedValue:saved.value,value:next});
  assert.equal(updated.value.payments['2026-09'].amount,20);
  assert.equal(updated.value.payments['2026-09'].updatedBy,'테스트 근무자');
  assert.equal((await handlers.getDeskPortalConfig({scope:'daily',key:'subscriptions'})).value.firebase.name,'Firebase');
});

test('subscriptions reject invalid amounts, dates, logos and root overwrites', async () => {
  const handlers=createDeskHandlers({store:memoryStore()});
  const value={name:'구독',active:true,payments:{'2026-09':{date:'2026-09-24',amount:0,currency:'KRW',status:'paid',note:''}}};
  for (const patch of [{amount:-1},{amount:0.5},{amount:'20'},{date:'2026-09-31'},{date:'2025-02-29'},{currency:'XXX'}]) {
    const bad=structuredClone(value);Object.assign(bad.payments['2026-09'],patch);
    assert.equal((await handlers.saveDeskPortalConfig({scope:'daily',key:'subscriptions/test',expectedValue:null,value:bad})).success,false);
  }
  assert.equal((await handlers.saveDeskPortalConfig({scope:'daily',key:'subscriptions/test',expectedValue:null,value:{...value,logo:'data:image/svg+xml,<svg/>'}})).success,false);
  assert.equal((await handlers.saveDeskPortalConfig({scope:'daily',key:'subscriptions',expectedValue:null,value:{}})).success,false);
  assert.equal((await handlers.saveDeskPortalConfig({scope:'daily',key:'subscriptions/test',expectedValue:null,value})).success,true);
});

test('subscription sync stores estimates separately and preserves manual precedence data', async () => {
  const store=memoryStore();
  const calls=[];
  const subscriptionBilling={
    capabilities:()=>({firebase:{mode:'google-cloud-billing-export',configured:true}}),
    sync:async input=>{calls.push(input);return {source:'google-cloud-billing-export',sourceUrl:'https://cloud.google.com/billing/docs/how-to/export-data-bigquery',payment:{date:'',amount:12000,currency:'KRW',status:'unknown',note:'',source:'google-cloud-billing-export',quality:'estimate',billingPeriod:input.month,syncedAt:'2026-09-24T10:00:00.000Z',latestExportAt:''}};}
  };
  const handlers=createDeskHandlers({store,subscriptionBilling,now:()=> '2026-09-24T10:00:00.000Z'});
  const manual={name:'Firebase',id:'firebase',active:true,integrationMode:'google-cloud-billing-export',payments:{'2026-09':{date:'2026-09-20',amount:15000,currency:'KRW',status:'paid',note:'확정 카드 결제'}}};
  const saved=await handlers.saveDeskPortalConfig({scope:'daily',key:'subscriptions/firebase',expectedValue:null,value:manual},{name:'담당자'});
  const synced=await handlers.saveDeskSubscriptionSync({serviceId:'firebase',month:'2026-09',expectedValue:saved.value},{name:'담당자'});
  assert.equal(synced.success,true);
  assert.equal(synced.value.payments['2026-09'].amount,15000);
  assert.equal(synced.value.payments['2026-09'].note,'확정 카드 결제');
  assert.equal(synced.value.linkedPayments['2026-09'].amount,12000);
  assert.equal(synced.value.sync.quality,'estimate');
  assert.deepEqual(calls,[{serviceId:'firebase',month:'2026-09'}]);
});

test('subscription sync tolerates a stale cached transaction callback before the server value', async () => {
  const base=memoryStore();
  const store={...base,transaction:async(path,update)=>{update(null);return base.transaction(path,update);}};
  const subscriptionBilling={capabilities:()=>({supabase:{mode:'supabase-management-estimate',configured:true}}),sync:async input=>({source:'supabase-management-estimate',payment:{date:'',amount:35,currency:'USD',status:'unknown',note:'official estimate',source:'supabase-management-estimate',quality:'estimate',billingPeriod:input.month,syncedAt:'2026-09-25T00:00:00.000Z',latestExportAt:''}})};
  const handlers=createDeskHandlers({store,subscriptionBilling,now:()=> '2026-09-25T00:00:00.000Z'});
  const saved=(await handlers.saveDeskPortalConfig({scope:'daily',key:'subscriptions/supabase',expectedValue:null,value:{id:'supabase',name:'Supabase',active:true,integrationMode:'supabase-management-estimate',payments:{}}})).value;
  const synced=await handlers.saveDeskSubscriptionSync({serviceId:'supabase',month:'2026-09',expectedValue:saved});
  assert.equal(synced.success,true);
  assert.equal(synced.value.linkedPayments['2026-09'].amount,35);
});

test('subscription sync excludes manual-only services, detects conflicts, and preserves last success on failure', async () => {
  const store=memoryStore();
  let fail=false;
  let calls=0;
  const subscriptionBilling={capabilities:()=>({}),sync:async input=>{calls++;if(fail)throw new Error('temporary outage');return {source:'google-cloud-billing-export',payment:{date:'',amount:20,currency:'USD',status:'unknown',note:'',source:'google-cloud-billing-export',quality:'estimate',billingPeriod:input.month,syncedAt:'2026-09-24T10:00:00.000Z',latestExportAt:''}};}};
  const handlers=createDeskHandlers({store,subscriptionBilling,now:()=> '2026-09-24T10:00:00.000Z'});
  const firebase=(await handlers.saveDeskPortalConfig({scope:'daily',key:'subscriptions/firebase',expectedValue:null,value:{id:'firebase',name:'Firebase',active:true,integrationMode:'google-cloud-billing-export',payments:{}}})).value;
  await assert.rejects(handlers.saveDeskSubscriptionSync({serviceId:'firebase',month:'2026-09',expectedValue:{...firebase,name:'stale'}}),/다른 사용자/);
  const first=await handlers.saveDeskSubscriptionSync({serviceId:'firebase',month:'2026-09',expectedValue:firebase});
  fail=true;
  const second=await handlers.saveDeskSubscriptionSync({serviceId:'firebase',month:'2026-10',expectedValue:first.value});
  assert.equal(second.success,false);
  assert.equal(second.value.linkedPayments['2026-09'].amount,20);
  assert.equal(second.value.sync.lastSuccessAt,'2026-09-24T10:00:00.000Z');
  assert.match(second.value.sync.error,/temporary outage/);
  const baemin=(await handlers.saveDeskPortalConfig({scope:'daily',key:'subscriptions/baemin',expectedValue:null,value:{id:'baemin',name:'배민클럽',active:true,integrationMode:'manual',payments:{}}})).value;
  assert.equal((await handlers.saveDeskSubscriptionSync({serviceId:'baemin',month:'2026-09',expectedValue:baemin})).success,false);
  assert.equal(calls,2);
});


test('subscription dates span reporting months and card details preserve old monthly records', async () => {
 const h=createDeskHandlers({store:memoryStore()});
 const old={date:'2025-12-31',amount:168000,currency:'KRW',status:'paid',note:'annual'};
 const value={name:'Notion',active:true,billingCycle:'yearly',paymentCard:{issuer:'shinhan',last4:'0012'},payments:{'2026-09':{...old,billingCycle:'yearly',paymentCard:{issuer:'shinhan',last4:'0012'}},'2026-10':{...old,date:'2028-02-29'}}};
 const result=await h.saveDeskPortalConfig({scope:'daily',key:'subscriptions/notion',expectedValue:null,value});
 assert.equal(result.success,true);
 assert.equal(result.value.payments['2026-09'].date,'2025-12-31');
 assert.equal(result.value.payments['2026-10'].date,'2028-02-29');
 assert.equal(result.value.paymentCard.last4,'0012');
 for(const patch of [{billingCycle:'weekly'},{paymentCard:{issuer:'fake',last4:'1234'}},{paymentCard:{issuer:'kb',last4:'1234567812345678'}},{paymentCard:{issuer:'kb',last4:'1234',number:'1234567812345678'}},{paymentCard:{issuer:'kb',last4:1234}}]){
  for(const scope of ['service','payment']){const bad=structuredClone(value);Object.assign(scope==='service'?bad:bad.payments['2026-09'],patch);assert.equal((await h.saveDeskPortalConfig({scope:'daily',key:'subscriptions/test',expectedValue:null,value:bad})).success,false);}
 }
});
test('subscription Visa card saves the suffix without changing annual amount',async()=>{
 const h=createDeskHandlers({store:memoryStore()});
 const value={name:'Visa test',active:true,payments:{'2026-09':{date:'2026-01-29',amount:168000,currency:'KRW',status:'paid',note:'annual',billingCycle:'yearly',paymentCard:{issuer:'visa',last4:'0991'}}}};
 const r=await h.saveDeskPortalConfig({scope:'daily',key:'subscriptions/visa-test',expectedValue:null,value});
 assert.equal(r.success,true);assert.equal(r.value.payments['2026-09'].amount,168000);assert.equal(r.value.payments['2026-09'].paymentCard.issuer,'visa');
});

test('toner adjustment retries a cached-null miss and commits exactly one branch history entry', async () => {
  const base=memoryStore({desk_portal:{supplies:{consumables:[{id:'custom-toner',itemName:'토너',productName:'검증용 토너',unit:'개',branchStocks:{'본관':{qty:4,maxQty:10,safetyQty:1},'2관':{qty:2,maxQty:10,safetyQty:1}}}],assets:[],purchaseRequestNote:'유지할 메모'}}});
  const original=base.transaction;
  base.transaction=async(path,update)=>{
    const first=update(null);
    assert.equal(first,null,'a cold-cache miss must not abort the Firebase transaction');
    update(clone((await base.get(path)))); // Simulate a further conflicting attempt.
    return original(path,update);
  };
  const handlers=createDeskHandlers({store:base});
  const result=await handlers.adjustDeskSupplyConsumable({id:'custom-toner',branch:'2관',delta:-1},{uid:'worker',name:'검증 근무자'});
  assert.equal(result.success,true);
  const item=result.data.consumables[0];
  assert.equal(item.branchStocks['본관'].qty,4);
  assert.equal(item.branchStocks['2관'].qty,1);
  assert.equal(item.changeHistory.length,1);
  assert.equal(item.changeHistory[0].beforeQty,2);
  assert.equal(item.changeHistory[0].afterQty,1);
  assert.equal(item.changeHistory[0].changedByUid,'worker');
  assert.equal(result.data.purchaseRequestNote,'유지할 메모');
});

test('a genuinely missing supply remains an error without changing stored inventory', async () => {
  const base=memoryStore({desk_portal:{supplies:{consumables:[{id:'other',itemName:'종이',productName:'A4',qty:3}],assets:[],purchaseRequestNote:'보존'}}});
  const before=clone(base.dump());const original=base.transaction;
  base.transaction=async(path,update)=>{assert.equal(update(null),null);return original(path,update);};
  const result=await createDeskHandlers({store:base}).adjustDeskSupplyConsumable({id:'removed-toner',branch:'본관',delta:1});
  assert.equal(result.success,false);
  assert.match(result.message,/조정할 품목/);
  assert.deepEqual(base.dump(),before);
});

test('zero maximum disables only that branch, preserves stock and excludes its purchase selection', async()=>{
 const store=memoryStore({desk_portal:{supplies:{consumables:[{id:'toner',itemName:'토너',productName:'RICOH',unit:'개',branchStocks:{'본관':{qty:3,maxQty:0,safetyQty:2},'2관':{qty:0,maxQty:5,safetyQty:1},'3관':{qty:1,maxQty:0,safetyQty:1}}}],purchaseSelections:{'toner:본관':{selected:true,requestQty:5}}}}});
 const handlers=createDeskHandlers({store});
 const data=(await handlers.getDeskSuppliesData()).data;
 assert.equal(data.consumables[0].branchStocks['본관'].maxQty,0);
 assert.equal(data.consumables[0].branchStocks['본관'].qty,3);
 assert.equal(data.purchaseSelections['toner:본관'].selected,false);
 assert.equal(data.purchaseSelections['toner:2관'].selected,true);
 const before=store.dump();
 const result=await handlers.adjustDeskSupplyConsumable({id:'toner',branch:'본관',delta:1});
 assert.equal(result.success,false);assert.match(result.message,/비활성화/);assert.deepEqual(store.dump(),before);
 const enabled=await handlers.adjustDeskSupplyConsumable({id:'toner',branch:'2관',delta:1});assert.equal(enabled.success,true);assert.equal(enabled.data.consumables[0].branchStocks['2관'].qty,1);
 const item=enabled.data.consumables[0];item.branchStocks['본관'].maxQty=5;
 const saved=await handlers.saveDeskSupplyConsumable({item});assert.equal(saved.success,true);
 const resumed=await handlers.adjustDeskSupplyConsumable({id:'toner',branch:'본관',delta:1});assert.equal(resumed.success,true);assert.equal(resumed.data.consumables[0].branchStocks['본관'].qty,4);
});

test('journal saves and reloads 01:30 records under the selected work date', async () => {
  const handlers = createDeskHandlers({ store: memoryStore(), now: () => '2026-10-11T02:00:00+09:00' });
  const memo = { id:'early-morning', dateKey:'2026-10-11', worker:'테스트', text:'마감 정리', createdAt:'2026-10-11T01:30:00', category:'일반' };
  const saved = await handlers.saveDeskDailyJournalMemo({dateKey:memo.dateKey,memo}, memoActor);
  assert.equal(saved.success,true);
  const reloaded = await handlers.getDeskDailyJournalData({dateKey:memo.dateKey});
  assert.equal(reloaded.memos.length,1);
  assert.equal(reloaded.memos[0].createdAt,memo.createdAt);
  assert.equal(reloaded.memos[0].text,memo.text);
  assert.equal((await handlers.getDeskDailyJournalData({dateKey:'2026-10-10'})).memos.length,0);
});

test('journal duration survives save, reload, edit and clearing without affecting older records', async () => {
  const handlers = createDeskHandlers({store:memoryStore()});
  const memo = {id:'duration',dateKey:'2026-10-11',worker:'테스트',text:'상담',createdAt:'2026-10-11T23:30:00',durationMinutes:90};
  await handlers.saveDeskDailyJournalMemo({dateKey:memo.dateKey,memo}, memoActor);
  let result=await handlers.getDeskDailyJournalData({dateKey:memo.dateKey});
  assert.equal(result.memos[0].durationMinutes,90);
  await handlers.saveDeskDailyJournalMemo({dateKey:memo.dateKey,memo:{...result.memos[0],text:'상담 완료'}}, memoActor);
  assert.equal((await handlers.getDeskDailyJournalData({dateKey:memo.dateKey})).memos[0].durationMinutes,90);
  await handlers.saveDeskDailyJournalMemo({dateKey:memo.dateKey,memo:{...memo,durationMinutes:0}}, memoActor);
  assert.equal((await handlers.getDeskDailyJournalData({dateKey:memo.dateKey})).memos[0].durationMinutes,0);
});

test('journal writes compare the original at commit, preserve a concurrent change and do not resurrect a deleted memo', async () => {
  const handlers = createDeskHandlers({ store:memoryStore(), now:()=> '2026-12-08T10:00:00Z' });
  const dateKey = '2026-12-08';
  const create = { id:'concurrent-memo', dateKey, worker:'시험근무', text:'원문' };
  const save = (memo,expectedVersions) => handlers.saveDeskDailyJournalMemo({ dateKey,memo,expectedVersions }, memoActor);
  const {memo:original} = await save(create,[null]);
  const first = {...original,text:'첫 번째 변경'};
  const second = {...original,text:'두 번째 변경'};
  const version = JSON.stringify(original);
  const [a,b] = await Promise.all([save(first,[version]),save(second,[version])]);
  assert.equal(a.success,true);
  assert.equal(b.journalConflict,true);
  assert.equal(b.currentMemo.text,first.text);
  assert.equal((await save(first,[version])).success,true, 'retry is accepted after a lost response');
  assert.equal((await save(second,[JSON.stringify(a.memo)])).success,true, 'an edit based on the latest record can save');
  await handlers.deleteDeskDailyJournalMemo({dateKey,id:original.id}, memoActor);
  const gone = await save(second,[version]);
  assert.equal(gone.journalConflict,true);
  assert.equal(gone.currentMemo,null);
});

test('new fourth floor starts empty, survives legacy writes and never reuses the retired stock', async () => {
  const stock = qty => ({qty, maxQty:80, safetyQty:3});
  const store = memoryStore({ desk_portal:{ supplies:{ consumables:[
    {id:'cups', itemName:'일반종이컵', productName:'180ml', unit:'줄', branchStocks:{
      '본관':stock(44), '2관':stock(3), '3관':stock(21)
    }}
  ]}}});
  const api = createDeskHandlers({store});
  const initial = (await api.getDeskSuppliesData()).data;
  assert.deepEqual(initial.consumables[0].branchStocks['2관(4층)'], {qty:0,maxQty:0,safetyQty:0});
  assert.equal(initial.purchaseSelections['cups:3관'].selected, false);
  const next = structuredClone(initial);
  delete next.consumables[0].branchStocks['3관'];
  next.consumables[0].branchStocks['2관(4층)'] = stock(7);
  next.purchaseCustomRequests = [{id:'new',itemName:'컵',branch:'2관(4층)',requestUnit:'줄',stockId:'cups',requestQty:4}];
  const saved = await api.saveDeskSuppliesSnapshot({expectedData:initial, data:next});
  assert.equal(saved.success, true);
  const update = await api.adjustDeskSupplyConsumable({id:'cups',branch:'2관(4층)',delta:1});
  assert.equal(update.data.consumables[0].changeHistory[0].branch, '2관(4층)');
  assert.equal((await api.adjustDeskSupplyConsumable({id:'cups',branch:'3관',delta:1})).success,false);
  const legacy = structuredClone(update.data);
  delete legacy.consumables[0].branchStocks['2관(4층)'];
  legacy.consumables[0].branchStocks['3관'] = stock(999);
  legacy.purchaseCustomRequests = [{id:'new', itemName:'컵', requestQty:4}];
  await api.saveDeskSuppliesSnapshot({expectedData:update.data,data:legacy});
  const actual = (await api.getDeskSuppliesData()).data;
  assert.deepEqual(actual.purchaseCustomRequests, next.purchaseCustomRequests);
  assert.deepEqual(actual.consumables[0].branchStocks, {
    '본관':stock(44),'2관':stock(3),'3관':stock(21),'2관(4층)':stock(8)
  });
});

test('shared staffing requirements require schedule rights, ordered ranges and latest version', async()=>{
  const h=createDeskHandlers({store:memoryStore()});
  const manager={role:'STAFF',permissions:{canManageSchedules:true}};
  const target={scope:'daily',key:'staffingRules'};
  const rule={weekday:0,from:570,to:780,minimum:3};
  const req={...target,expectedValue:null,value:{minimum:2,rules:[rule]}};
  await assert.rejects(h.saveDeskPortalConfig(req,{role:'STAFF'}),e=>e.status===403);
  for(const bad of [{weekday:7},{from:800},{minimum:-1},{to:1450}]){
    assert.equal((await h.saveDeskPortalConfig({...req,value:{minimum:2,rules:[{...rule,...bad}]}},manager)).success,false);
  }
  assert.equal((await h.saveDeskPortalConfig({...req,value:{minimum:2,rules:[rule,rule]}},manager)).success,false);
  assert.equal((await h.saveDeskPortalConfig(req,manager)).success,true);
  assert.deepEqual((await h.getDeskPortalConfig(target)).value,req.value);
  await assert.rejects(h.saveDeskPortalConfig(req,manager),e=>e.status===409);
  assert.equal((await h.saveDeskPortalConfig({...req,expectedValue:req.value,value:{minimum:3}},{role:'ADMIN'})).success,true);
});
test('recommendation rechecks the employee, time, unfiltered day, and conflicts inside the month transaction',async()=>{
  const entry={id:'placement',date:'2026-12-24',worker:'예시',start:'13:00',end:'15:00',role:'운영 지원'};
  const existing={...entry,id:'first',start:'10:00',end:'13:00'};
  const store=memoryStore({desk_portal:{monthly_schedule:{'2026-12':{entries:{first:existing}}}}});
  const h=createDeskHandlers({store,now:()=> '2026-12-22T05:00:00.000Z',loadStaffDirectory:async()=>[{name:'예시',status:'ACTIVE'},{name:'퇴사',status:'INACTIVE'}]});
  const target = {scope:'daily',key:'fixedSchedule'};
  const entries = ['slot_1300','slot_1400'].map(slotKey=>({worker:entry.worker,weekday:4,status:'available',slotKey}));
  async function update(expectedRevision,rows=entries,hiddenWorkers=[]) {
    return (await h.saveDeskPortalConfig({...target,expectedRevision,value:{entries:rows,hiddenWorkers}},{role:'ADMIN'})).value.revision;
  }
  const recommendation={day:[existing],rules:null,fixedRevision:await update(null)};
  const save=(changes={},guard=recommendation)=>h.saveDeskScheduleEntry({entry:{...entry,...changes},recommendation:guard},{role:'ADMIN'});
  for(const changes of [{worker:'퇴사'},{start:'12:59'},{date:'2026-12-21'},{id:'first'},{start:'16:00'}])
    assert.equal((await save(changes)).success,false);
  assert.equal((await save({},{...recommendation,day:[]})).success,false);
  assert.equal((await save({end:'15:01'})).success,false);
  assert.equal((await save({date:'2026-12-25'},{...recommendation,day:[]})).success,false);
  const changed = await update(recommendation.fixedRevision,entries.map((v,i)=>i?{...v,status:'consult'}:v));
  assert.match((await save()).message,/고정 스케줄/);
  assert.equal((await save({},{...recommendation,fixedRevision:changed})).success,false);
  const hidden = await update(changed,entries,[entry.worker]);
  assert.equal((await save({},{...recommendation,fixedRevision:hidden})).success,false);
  recommendation.fixedRevision = await update(hidden);
  assert.equal((await save({},{...recommendation,rules:{minimum:2}})).success,false);
  const result=await save();
  assert.equal(result.success,true);
  assert.ok(result.latestVersion);
  assert.equal((await save({id:'second'})).success,false);
  assert.equal((await h.getDeskScheduleMonthData({monthKey:'2026-12'})).entries.length,2);
  const blocked={...existing,unavailable:true};
  await store.set('desk_portal/monthly_schedule/2026-12/entries',{first:blocked});
  assert.equal((await save({},{...recommendation,day:[blocked]})).success,false);
});

test('fixed schedules are shared, guarded by revision and role, and survive clearing and RTDB empty arrays',async()=>{
  const store=memoryStore(), a=createDeskHandlers({store}), b=createDeskHandlers({store});
  const manager={role:'STAFF',name:'담당자',permissions:{canManageSchedules:true}};
  const target={scope:'daily',key:'fixedSchedule'};
  const entry={worker:'예시',weekday:0,slotKey:'close_2230',status:'unavailable',reason:'수업'};
  const value={entries:[entry],hiddenWorkers:['이전']};
  const req={...target,expectedRevision:null,value};
  await assert.rejects(a.getDeskPortalConfig(target,{role:'STAFF'}),e=>e.status===403);
  await assert.rejects(a.saveDeskPortalConfig(req,{role:'STAFF'}),e=>e.status===403);
  assert.equal((await b.getDeskPortalConfig(target,manager)).value,null);
  for (const change of [{weekday:7},{slotKey:'slot_2200'},{status:'maybe'},{worker:''},{reason:1},{}]){
    assert.equal((await a.saveDeskPortalConfig({...req,value:{...value,entries:[entry,{...entry,...change}]}},manager)).success,false);
  }
  const saved=(await a.saveDeskPortalConfig(req,manager)).value;
  assert.deepEqual(saved.entries,[entry]);
  assert.deepEqual(saved.hiddenWorkers,['이전']);
  assert.equal(saved.updatedBy,manager.name);
  assert.deepEqual((await b.getDeskPortalConfig(target,{role:'ADMIN'})).value,saved);
  await assert.rejects(b.saveDeskPortalConfig(req,manager),e=>e.status===409);
  const clear={...req,expectedRevision:saved.revision,value:{entries:[],hiddenWorkers:[]}};
  const blank=(await b.saveDeskPortalConfig(clear,manager)).value;
  assert.notEqual(blank.revision,saved.revision);
  await assert.rejects(a.saveDeskPortalConfig({...req,expectedRevision:saved.revision},manager),e=>e.status===409);
  await store.set('desk_portal/daily_config/fixedSchedule',{revision:blank.revision});
  assert.deepEqual((await a.getDeskPortalConfig(target,manager)).value,{revision:blank.revision,entries:[],hiddenWorkers:[]});
});

test('guarded journal deletion rejects a newer version and accepts the matching one', async () => {
  const handlers = createDeskHandlers({ store:memoryStore() });
  const dateKey='2026-12-20', id='memo-a';
  const save = text => handlers.saveDeskDailyJournalMemo({dateKey,memo:{id,worker:'가상근무자',text}}, memoActor);
  const first = await save('변경 전');
  const second = await save('변경 후');
  const remove = memo => handlers.deleteDeskDailyJournalMemo({dateKey,id,expectedVersion:JSON.stringify(memo)}, memoActor);
  assert.equal((await remove(first.memo)).journalConflict,true);
  assert.equal((await handlers.getDeskDailyJournalData({dateKey})).memos[0].text,'변경 후');
  assert.equal((await remove(second.memo)).success,true);
  assert.equal((await handlers.getDeskDailyJournalData({dateKey})).memos.length,0);
});

test('schedule: empty months stay empty, day and time validation applies to individual and batch changes', async () => {
  const store=memoryStore(), h=createDeskHandlers({store});
  const monthKey='2026-02';
  const entry={id:'x',date:'2026-02-14',worker:'예시직원',start:'13:15',end:'13:30'};
  assert.deepEqual((await h.getDeskScheduleMonthData({monthKey})).entries,[]);
  for (const change of [{end:'12:00'},{end:'13:15'},{end:'13:65'},{date:'2026-02-29'}]) {
    assert.equal((await h.saveDeskScheduleEntry({entry:{...entry,...change}})).success,false);
    assert.equal((await h.batchUpdateDeskScheduleEntries({monthKey,entries:[entry,{...entry,id:'y',...change}]})).success,false);
  }
  assert.deepEqual(store.dump(),{});
  assert.equal((await h.saveDeskScheduleEntry({entry})).success,true);
  assert.equal((await h.deleteDeskScheduleEntry({id:'x',monthKey})).success,true);
  assert.deepEqual((await h.getDeskScheduleMonthData({monthKey})).entries,[]);
});

test('schedule: moving one shift across months keeps both histories and other legacy entries', async () => {
  const old={id:'abc',date:'2026-12-31',worker:'예시직원',start:'11:10',end:'12:30'};
  const other={...old,id:'def',worker:'동료'};
  for (const source of [{abc:old,def:other},{entries:{abc:old,def:other}}]) {
    const store=memoryStore({desk_portal:{monthly_schedule:{'2026-12':source}}});
    const h=createDeskHandlers({store});
    const change={previousEntry:old,entry:{...old,date:'2027-01-02'}};
    const res=await h.saveDeskScheduleEntry(change);
    assert.equal(res.success,true);
    assert.deepEqual(Object.keys(res.latestVersions).sort(),['2026-12-31','2027-01-02']);
    const rows=async monthKey=>(await h.getDeskScheduleMonthData({monthKey})).entries.map(e=>e.id);
    assert.deepEqual(await rows('2026-12'),['def']);
    assert.deepEqual(await rows('2027-01'),['abc']);
    assert.equal((await h.saveDeskScheduleEntry({...change,entry:{...old,date:'2027-02-01'}})).success,false);
    assert.deepEqual(await rows('2027-02'),[]);
    const moved=await h.saveDeskScheduleEntry({previousEntry:res.entry,entry:{...res.entry,date:'2027-01-03'}});
    assert.equal(moved.latestVersions['2027-01-02'].entryCount,0);
    assert.equal(moved.latestVersions['2027-01-03'].entryCount,1);
  }
});

test('recruitment: stale edits and deletes cannot erase a new comment or restore a deleted application', async () => {
  let step=0;
  const h=createDeskHandlers({store:memoryStore(),now:()=>new Date(++step * 1000).toISOString()});
  const id='candidate-a';
  const first=await h.saveDeskRecruitingApplicant({applicant:{id,applicantName:'가상지원자'},expectedUpdatedAt:null});
  const expectedUpdatedAt=first.applicant.updatedAt;
  const commented=await h.addDeskRecruitingApplicantComment({id,content:'면접 확인'},{uid:'test',name:'예시직원'});
  assert.equal(commented.success,true);
  assert.equal((await h.saveDeskRecruitingApplicant({applicant:first.applicant,expectedUpdatedAt})).success,false);
  assert.equal((await h.deleteDeskRecruitingApplicant({id,expectedUpdatedAt})).success,false);
  const fresh=await h.saveDeskRecruitingApplicant({applicant:{...first.applicant,note:'확인'},expectedUpdatedAt:commented.applicant.updatedAt});
  assert.equal(fresh.applicant.comments[0].content,'면접 확인');
  assert.equal((await h.deleteDeskRecruitingApplicant({id,expectedUpdatedAt:fresh.applicant.updatedAt})).success,true);
  assert.equal((await h.saveDeskRecruitingApplicant({applicant:first.applicant,expectedUpdatedAt})).success,false);
});

test('schedule deletion checks the displayed record and a stale weekly batch leaves the whole week and history untouched', async () => {
  const store=memoryStore(), h=createDeskHandlers({store});
  const day='2026-12-20', monthKey='2026-12';
  const one={date:day,id:'x',worker:'예시가',start:'09:30',end:'16:00'};
  const two={...one,id:'y',worker:'예시나',date:'2026-12-19'};
  for (const entry of [one,two]) assert.ok((await h.saveDeskScheduleEntry({entry})).success);
  const updated={...one,end:'17:00'};
  await h.saveDeskScheduleEntry({entry:updated,previousEntry:one});
  const before=structuredClone(store.dump());
  const reviewedDays={[day]:[one],[two.date]:[two]};
  const batch={monthKey,deleteIds:['x','y'],entries:[],reviewedDays};
  assert.equal((await h.deleteDeskScheduleEntry({id:'x',monthKey,previousEntry:one})).scheduleConflict,true);
  assert.equal((await h.batchUpdateDeskScheduleEntries(batch)).scheduleConflict,true);
  assert.equal((await h.batchUpdateDeskScheduleEntries({...batch,reviewedDays:{[day]:[updated]}})).scheduleConflict,true);
  assert.deepEqual(store.dump(),before);
  reviewedDays[day]=[updated];
  assert.ok((await h.batchUpdateDeskScheduleEntries(batch)).success);
  assert.equal((await h.getDeskScheduleMonthData({monthKey})).entries.length,0);
});

test('copy across months verifies the source and a formerly empty day, regardless of display order', async () => {
  const store=memoryStore(), h=createDeskHandlers({store});
  const one={id:'source',date:'2026-12-31',worker:'예시가',start:'09:30',end:'16:00'};
  const next={...one,id:'copy',date:'2027-01-01'};
  const second={...one,id:'other',worker:'예시나'};
  const monthKey='2027-01';
  for (const entry of [one,second]) assert.ok((await h.saveDeskScheduleEntry({entry})).success);
  const reviewedDays={[one.date]:[second,one],[next.date]:[]};
  const request={monthKey,reviewedDays,entries:[next]};
  const updated={...one,note:'근무 변경'};
  await h.saveDeskScheduleEntry({entry:updated,previousEntry:one});
  assert.equal((await h.batchUpdateDeskScheduleEntries(request)).scheduleConflict,true);
  assert.equal((await h.getDeskScheduleMonthData({monthKey})).entries.length,0);
  reviewedDays[one.date]=[second,updated];
  assert.equal((await h.batchUpdateDeskScheduleEntries(request)).success,true);
  assert.equal((await h.batchUpdateDeskScheduleEntries({...request,entries:[{...next,id:'retry'}]})).scheduleConflict,true);
  assert.equal((await h.getDeskScheduleMonthData({monthKey})).entries.length,1);
});
