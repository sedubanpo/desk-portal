import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTuitionHandlers } from '../src/tuition/handlers.js';
import { followupId, paidDateKey, paymentId, snapshotId, studentMemoId } from '../src/tuition/normalizers.js';

function clone(value) { return value == null ? value : structuredClone(value); }

function nestedValue(source, path) {
  return String(path || '').split('.').reduce((value, part) => value && value[part], source);
}

function memoryStore(seed = {}) {
  const documents = new Map(Object.entries(seed).map(([key, value]) => [key, clone(value)]));
  let transactions = 0;
  const listDocuments = collection => [...documents.entries()]
    .filter(([key]) => key.startsWith(`${collection}/`))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => ({ id: key.slice(collection.length + 1), ...clone(value) }));
  return {
    get: async key => clone(documents.get(key) || null),
    list: async (collection, limit = 1000) => listDocuments(collection).slice(0, limit),
    listWhere: async (collection, field, operator, value, limit = 1000) => listDocuments(collection).filter(document => {
      const documentValue = nestedValue(document, field);
      if (operator === '==') return documentValue === value;
      if (operator === 'in') return Array.isArray(value) && value.includes(documentValue);
      throw new Error(`unsupported memoryStore operator: ${operator}`);
    }).slice(0, limit),
    transaction: async (keys, mutate, queries = []) => {
      transactions += 1;
      const current = Object.fromEntries([...new Set(keys.filter(Boolean))].map(key => [key, clone(documents.get(key) || null)]));
      queries.forEach(query => { current[query.key] = listDocuments(query.collection).filter(row => nestedValue(row, query.field) === query.value); });
      const change = await mutate(current);
      Object.entries(change?.writes || {}).forEach(([key, value]) => documents.set(key, clone(value)));
      (change?.deletes || []).forEach(key => documents.delete(key));
      return clone(change?.result);
    },
    dump: () => Object.fromEntries([...documents.entries()].map(([key, value]) => [key, clone(value)])),
    transactionCount: () => transactions
  };
}

function tuitionSeed() {
  const month = '26-07s';
  const payment = {
    dueDate: '26-07-01', studentName: '김재희', itemName: '납부금액', amount: -100000,
    paidAt: '7/14', business: '반포', paymentType: '신한카드', approvalNo: '1234',
    inputAt: '7/14 12:00', originMonth: month, sourceMonth: month, sourceDueMonth: month,
    requestId: 'existing-payment', source: 'desk_portal'
  };
  const previousPayment = {
    dueDate: '26-06-01', studentName: '김재희', itemName: '납부금액', amount: -90000,
    paidAt: '6/14', business: '반포', paymentType: '계좌이체', approvalNo: 'prev-1',
    inputAt: '6/14 12:00', originMonth: '26-06s', sourceMonth: '26-06s', sourceDueMonth: '26-06s',
    requestId: 'previous-payment', source: 'desk_portal'
  };
  return {
    month,
    payment,
    documents: {
      'tuitionMonthIndex/tmi_26-07s': { monthName: month },
      [`tuitionMonthSnapshots/${snapshotId(month)}`]: {
        success: true,
        selectedMonth: month,
        rows: [{
          studentName: '김재희', school: '교육청', grade: '3', guideAmount: 100000,
          collectedAmount: 100000, outstandingAmount: 0, paymentCount: 1, unpaidStatus: '납부완료',
          contactCount: 0, lastContactAt: '', lastContactMemo: '', lastUpdatedAt: ''
        }],
        payments: [payment], allPayments: [payment], todayPayments: [payment],
        snapshot: { source: 'migration', computedAt: '2026-07-14T00:00:00.000Z', schemaVersion: 'v4' }
      },
      'tuitionPaymentReadIndexes/recent': { payments: [payment], seeded: true },
      'tuitionPaymentReadIndexes/payment_month_26-07s': { monthName: month, payments: [payment], seeded: true },
      'tuitionPaymentReadIndexes/payment_month_26-06s': { monthName: '26-06s', payments: [previousPayment], seeded: true },
      'tuitionPaymentReadIndexes/daily_2026_07_14': { dateKey: '2026-07-14', payments: [payment] },
      [`tuitionPayments/${paymentId(payment)}`]: payment
    }
  };
}

test('paid date parsing preserves full ISO dates before short month-day formats', () => {
  assert.equal(paidDateKey({ sourceDueMonth: '26-08s', paidAt: '2026-08-28', studentName: '김재희', amount: -1 }), '2026-08-28');
  assert.equal(paidDateKey({ sourceDueMonth: '26-08s', paidAt: '7/31', studentName: '김재희', amount: -1 }), '2026-07-31');
  assert.equal(paidDateKey({ sourceDueMonth: '25-12s', paidAt: '1/1', inputAt: '2026-01-01 09:00', studentName: '김재희', amount: -1 }), '2026-01-01');
});

test('monthly sales overview exposes monthly growth, payer counts, and daily actual receipts', async () => {
  const seed = tuitionSeed();
  const second = {
    ...seed.payment,
    requestId: 'second-payment', studentName: '이서준', amount: -50000,
    paidAt: '2026-07-15', inputAt: '7/15 12:00', approvalNo: '5678'
  };
  const august = {
    ...seed.payment,
    requestId: 'august-payment', amount: -180000,
    paidAt: '2026-08-03', inputAt: '8/3 12:00', approvalNo: 'aug-1',
    sourceDueMonth: '26-08s', sourceMonth: '26-08s', originMonth: '26-08s'
  };
  seed.documents['tuitionMonthSnapshots/tm_26-07s'].payments = [seed.payment, second];
  seed.documents['tuitionMonthIndex/tmi_26-08s'] = { monthName: '26-08s' };
  seed.documents['tuitionMonthSnapshots/tm_26-08s'] = { success: true, selectedMonth: '26-08s', rows: [], payments: [august], allPayments: [august] };

  const result = await createTuitionHandlers({ store: memoryStore(seed.documents) }).getTuitionMonthlySalesOverview();

  assert.equal(result.success, true);
  assert.deepEqual(result.labels, ['26-07', '26-08']);
  assert.deepEqual(result.paidTotals, [150000, 180000]);
  assert.deepEqual(result.monthlyStats.map(item => ({ payerCount: item.payerCount, paymentCount: item.paymentCount, changePercent: item.changePercent })), [
    { payerCount: 2, paymentCount: 2, changePercent: null },
    { payerCount: 1, paymentCount: 1, changePercent: 20 }
  ]);
  assert.deepEqual(result.dailyPaid, [
    { dateKey: '2026-07-14', paidTotal: 100000, payerCount: 1, paymentCount: 1, studentNames: ['김재희'] },
    { dateKey: '2026-07-15', paidTotal: 50000, payerCount: 1, paymentCount: 1, studentNames: ['이서준'] },
    { dateKey: '2026-08-03', paidTotal: 180000, payerCount: 1, paymentCount: 1, studentNames: ['김재희'] }
  ]);
});

test('monthly sales daily payer names exclude refund-only students', async () => {
  const seed = tuitionSeed();
  const refund = {
    ...seed.payment,
    requestId: 'refund-only', studentName: '환불학생', amount: 50000,
    paidAt: '2026-07-15', inputAt: '2026-07-15 12:00', approvalNo: 'refund-1'
  };
  seed.documents['tuitionMonthSnapshots/tm_26-07s'].payments = [seed.payment, refund];

  const result = await createTuitionHandlers({ store: memoryStore(seed.documents) }).getTuitionMonthlySalesOverview();

  assert.deepEqual(result.dailyPaid, [
    { dateKey: '2026-07-14', paidTotal: 100000, payerCount: 1, paymentCount: 1, studentNames: ['김재희'] },
    { dateKey: '2026-07-15', paidTotal: -50000, payerCount: 0, paymentCount: 1, studentNames: [] }
  ]);
});

test('month summary reads the snapshot and attaches student memo warnings', async () => {
  const seed = tuitionSeed();
  const earlierPayment = {
    ...seed.documents['tuitionPaymentReadIndexes/payment_month_26-06s'].payments[0],
    requestId: 'previous-earlier-payment', paidAt: '6/03', inputAt: '6/03 09:00', paymentType: '현금', approvalNo: 'prev-0'
  };
  const refund = {
    ...earlierPayment,
    requestId: 'previous-refund', paidAt: '6/01', inputAt: '6/01 09:00', paymentType: '환불', approvalNo: 'refund-0', amount: 90000
  };
  const adjustment = {
    ...earlierPayment,
    requestId: 'previous-adjustment', paidAt: '6/02', inputAt: '6/02 09:00', paymentType: '수강료 정정', approvalNo: 'PORTAL-ADJ', amount: -1000, countsAsPayment: false
  };
  seed.documents['tuitionPaymentReadIndexes/payment_month_26-06s'].payments.push(earlierPayment, refund, adjustment);
  const memoKey = `tuitionStudentMemos/${studentMemoId('김재희')}`;
  seed.documents[memoKey] = { studentName: '김재희', memos: { 'memo-1': { id: 'memo-1', createdAt: '2026-07-14T01:00:00.000Z', memo: '안내 보류', author: '관리자' } } };
  const result = await createTuitionHandlers({ store: memoryStore(seed.documents) }).getTuitionMonthSummary({ monthName: seed.month });
  assert.equal(result.success, true);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].tuitionMemoWarning.latestMemo, '안내 보류');
  assert.equal(result.rows[0].previousPaymentMethod, '계좌이체');
  assert.equal(result.rows[0].previousPaymentDate, '2026-06-03');
  assert.equal(result.cache.source, 'firestore-snapshot');
});

test('month summary prefers corrected recent payments over stale cross-month snapshot entries', async () => {
  const seed = tuitionSeed();
  const corrected = { ...seed.payment, amount: -80000, revision: 'correction-1', updatedAt: '2026-07-15T04:30:00.000Z' };
  seed.documents['tuitionMonthIndex/tmi_26-08s'] = { monthName: '26-08s' };
  seed.documents[`tuitionMonthSnapshots/${snapshotId('26-08s')}`] = {
    success: true,
    selectedMonth: '26-08s',
    rows: [],
    payments: [],
    allPayments: [seed.payment],
    todayPayments: [seed.payment]
  };
  seed.documents['tuitionPaymentReadIndexes/recent'] = { payments: [corrected], seeded: true };

  const result = await createTuitionHandlers({ store: memoryStore(seed.documents) })
    .getTuitionMonthSummary({ monthName: '26-08s' });

  assert.equal(result.success, true);
  assert.equal(result.allPayments.find(row => row.requestId === seed.payment.requestId)?.amount, -80000);
  assert.equal(result.allPayments.find(row => row.requestId === seed.payment.requestId)?.revision, 'correction-1');
  assert.equal(result.todayPayments.length, 1);
  assert.equal(result.todayPayments[0].amount, -80000);
});

test('legacy payment correction keeps one stable identity across month summaries', async () => {
  const seed = tuitionSeed();
  const legacy = { ...seed.payment };
  delete legacy.requestId;
  delete seed.documents[`tuitionPayments/${paymentId(seed.payment)}`];
  seed.documents[`tuitionPayments/${paymentId(legacy)}`] = legacy;
  seed.documents['tuitionPaymentReadIndexes/recent'].payments = [legacy];
  seed.documents['tuitionPaymentReadIndexes/payment_month_26-07s'].payments = [legacy];
  seed.documents['tuitionMonthSnapshots/tm_26-07s'].payments = [legacy];
  seed.documents['tuitionMonthSnapshots/tm_26-07s'].allPayments = [legacy];
  seed.documents['tuitionMonthSnapshots/tm_26-07s'].todayPayments = [legacy];
  seed.documents['tuitionMonthIndex/tmi_26-08s'] = { monthName: '26-08s' };
  seed.documents['tuitionMonthSnapshots/tm_26-08s'] = {
    success: true, selectedMonth: '26-08s', rows: [], payments: [],
    allPayments: [legacy], todayPayments: [legacy]
  };
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({ store, now: () => new Date('2026-07-15T04:30:00.000Z') });

  const corrected = await handlers.updateTuitionPaymentEntry({
    monthName: seed.month,
    payment: legacy,
    updatedPayment: { ...legacy, amount: -80000 },
    reason: '레거시 수납 금액 정정',
    clientRequestId: 'legacy-correction'
  }, { uid: 'staff-1', name: '관리자' });
  const august = await handlers.getTuitionMonthSummary({ monthName: '26-08s' });

  assert.equal(corrected.success, true, JSON.stringify(corrected));
  assert.equal(august.allPayments.length, 1);
  assert.equal(august.allPayments[0].amount, -80000);
  assert.equal(august.todayPayments.length, 1);
  assert.equal(august.todayPayments[0].amount, -80000);
});

test('month summary exposes every generated month with data for cross-month briefing', async () => {
  const seed = tuitionSeed();
  const augustPayment = {
    dueDate: '26-08-01', studentName: '신유진', itemName: '납부금액', amount: -200000,
    paidAt: '7/31', business: '반포', paymentType: '현장카드', approvalNo: 'aug-1',
    inputAt: '7/31 15:00', originMonth: '26-08s', sourceMonth: '26-08s', sourceDueMonth: '26-08s',
    requestId: 'august-payment', source: 'desk_portal'
  };
  seed.documents['tuitionMonthIndex/tmi_26-08s'] = { monthName: '26-08s' };
  seed.documents[`tuitionMonthSnapshots/${snapshotId('26-08s')}`] = {
    success: true,
    selectedMonth: '26-08s',
    rows: [{
      studentName: '신유진', school: '세화여고', grade: '2', guideAmount: 200000,
      collectedAmount: 200000, outstandingAmount: 0, paymentCount: 1, unpaidStatus: '납부완료',
      contactCount: 1, lastContactAt: '2026-07-31T05:00:00.000Z', lastContactMemo: '', lastUpdatedAt: ''
    }],
    payments: [augustPayment],
    allPayments: [augustPayment],
    todayPayments: [augustPayment]
  };
  seed.documents['tuitionPaymentReadIndexes/payment_month_26-08s'] = {
    monthName: '26-08s', payments: [augustPayment], seeded: true
  };
  const septemberPayment = {
    dueDate: '26-09-01', studentName: '김도현', itemName: '납부금액', amount: -1400000,
    paidAt: '2026-08-28', business: '반포', paymentType: '결제링크', approvalNo: 'sep-1',
    inputAt: '2026-08-28 16:25', originMonth: '26-09s', sourceMonth: '26-09s', sourceDueMonth: '26-09s',
    requestId: 'september-payment', source: 'desk_portal'
  };
  seed.documents['tuitionMonthIndex/tmi_26-09s'] = { monthName: '26-09s' };
  seed.documents[`tuitionMonthSnapshots/${snapshotId('26-09s')}`] = {
    success: true,
    selectedMonth: '26-09s',
    rows: [{
      studentName: '김도현', school: '서울고', grade: '2', guideAmount: 1400000,
      collectedAmount: 1400000, outstandingAmount: 0, paymentCount: 1, unpaidStatus: '납부완료',
      contactCount: 1, lastContactAt: '2026-08-28T07:25:00.000Z', lastContactMemo: '', lastUpdatedAt: ''
    }],
    payments: [septemberPayment], allPayments: [septemberPayment], todayPayments: [septemberPayment]
  };
  seed.documents['tuitionPaymentReadIndexes/payment_month_26-09s'] = {
    monthName: '26-09s', payments: [septemberPayment], seeded: true
  };

  const result = await createTuitionHandlers({ store: memoryStore(seed.documents) })
    .getTuitionMonthSummary({ monthName: '26-08s' });

  assert.equal(result.success, true);
  assert.deepEqual(result.briefingMonths, ['26-09s', '26-08s', '26-07s']);
  assert.deepEqual(result.briefingPayments.map(row => row.requestId).sort(), ['august-payment', 'existing-payment', 'september-payment']);
  assert.deepEqual(result.briefingRows.map(row => row.sourceMonth).sort(), ['26-07s', '26-08s', '26-09s']);
  assert.equal(result.briefingPayments.find(row => row.requestId === 'september-payment')?.paidAt, '2026-08-28');
  assert.equal(result.briefingPayments.find(row => row.requestId === 'september-payment')?.inputAt, '2026-08-28 16:25');
  assert.equal(result.monthAvailability.find(item => item.monthName === '26-08s')?.hasData, true);
  assert.equal(result.monthAvailability.find(item => item.monthName === '26-07s')?.hasData, true);
});

test('month summary merges newly registered active students without reviving inactive students', async () => {
  const seed = tuitionSeed();
  seed.documents['students/new-active'] = {
    studentId: 'new-active', studentName: '신유진', school: '세화여고', grade: '2',
    status: 'ACTIVE', active: true, isActive: true
  };
  seed.documents['students/stopped'] = {
    studentId: 'stopped', studentName: '이중지', school: '반포중', grade: '2',
    status: 'STOPPED', active: false, isActive: false
  };
  const result = await createTuitionHandlers({ store: memoryStore(seed.documents) })
    .getTuitionMonthSummary({ monthName: seed.month });
  assert.equal(result.success, true);
  assert.deepEqual(result.rows.map(row => row.studentName), ['김재희', '신유진']);
  assert.equal(result.rows[1].studentId, 'new-active');
  assert.equal(result.rows[1].school, '세화여고');
  assert.equal(result.rows[1].grade, '2');
  assert.equal(result.rows[1].guideAmount, 0);
  assert.equal(result.rows[1].collectedAmount, 0);
  assert.equal(result.rows[1].outstandingAmount, 0);
  assert.equal(result.rows[1].unpaidStatus, '안내이전');
  assert.equal(result.kpi.totalStudents, 2);
});

test('creating a tuition month seeds active students and never overwrites an existing month', async () => {
  const seed = tuitionSeed();
  seed.documents['students/active-a'] = {
    studentId: 'active-a', studentName: '신유진', school: '세화여고', grade: '2',
    status: 'ACTIVE', active: true
  };
  seed.documents['students/active-b'] = {
    studentId: 'active-b', studentName: '송태영', school: '세화고', grade: '1',
    status: '등록', active: true
  };
  seed.documents['students/stopped'] = {
    studentId: 'stopped', studentName: '이중지', status: 'STOPPED', active: false
  };
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({ store, now: () => new Date('2026-07-28T06:00:00.000Z') });

  const created = await handlers.createTuitionMonth({
    monthName: '26-08s',
    clientRequestId: 'create-26-08'
  }, { uid: 'staff-1', name: '관리자' });
  assert.equal(created.success, true);
  assert.equal(created.created, true);
  assert.equal(created.selectedMonth, '26-08s');
  assert.deepEqual(created.months, ['26-08s', '26-07s']);
  assert.deepEqual(created.rows.map(row => row.studentName), ['송태영', '신유진']);
  assert.equal(created.rows.every(row => row.guideAmount === 0 && row.unpaidStatus === '안내이전'), true);
  assert.equal(created.allPayments.length, 1);
  assert.equal(store.dump()['tuitionPaymentReadIndexes/payment_month_26-08s'].seeded, true);

  const existingSnapshot = store.dump()[`tuitionMonthSnapshots/${snapshotId('26-08s')}`];
  existingSnapshot.rows[0].guideAmount = 999;
  const repeatedStore = memoryStore({
    ...store.dump(),
    [`tuitionMonthSnapshots/${snapshotId('26-08s')}`]: existingSnapshot
  });
  const repeated = await createTuitionHandlers({ store: repeatedStore }).createTuitionMonth({
    monthName: '26-08s',
    clientRequestId: 'create-26-08-again'
  });
  assert.equal(repeated.success, true);
  assert.equal(repeated.created, false);
  assert.equal(repeatedStore.dump()[`tuitionMonthSnapshots/${snapshotId('26-08s')}`].rows[0].guideAmount, 999);
});

test('active student queries find a canonical record beyond the first 1000 alias documents', async () => {
  const seed = tuitionSeed();
  for (let index = 0; index < 1001; index += 1) {
    const id = `ROW-${String(index).padStart(4, '0')}`;
    seed.documents[`students/${id}`] = {
      studentId: id, studentName: `과거별칭${index}`, status: 'MERGED',
      identityStatus: 'ALIAS', isAlias: true
    };
  }
  seed.documents['students/student_216f618b10487bec1f77e52c'] = {
    studentId: 'student_216f618b10487bec1f77e52c', studentName: '송태영', school: '세화고', grade: '1',
    status: 'ACTIVE', active: true, isActive: true, identityStatus: 'CANONICAL'
  };
  const result = await createTuitionHandlers({ store: memoryStore(seed.documents) })
    .getTuitionMonthSummary({ monthName: seed.month, keyword: '송태영' });
  assert.equal(result.success, true);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].studentName, '송태영');
  assert.equal(result.rows[0].school, '세화고');
  assert.equal(result.rows[0].grade, '1');
  assert.equal(result.rows[0].unpaidStatus, '안내이전');
});

test('inactive student search reads Firestore student records only', async () => {
  const store = memoryStore({
    'students/inactive-1': { studentName: '이중지', school: '반포중', grade: '2', status: 'STOPPED' },
    'students/active-1': { studentName: '이재원', school: '반포중', grade: '2', status: 'ACTIVE' }
  });
  const result = await createTuitionHandlers({ store }).getTuitionInactiveStudentCandidates({ keyword: '이' });
  assert.equal(result.success, true);
  assert.deepEqual(result.rows.map(row => row.name), ['이중지']);
  assert.equal(result.rows[0].source, 'firestore');
});

test('payment append updates the ledger, indexes, and snapshot in one transaction and replays duplicates', async () => {
  const seed = tuitionSeed();
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({ store, now: () => new Date('2026-07-15T03:30:00.000Z') });
  const payload = {
    monthName: seed.month, studentName: '김재희', dueDate: '26-07-01', amount: -50000,
    paidAt: '7/15', business: '반포', paymentType: '결제링크', cardCompany: '현대카드', approvalNo: '5678',
    clientRequestId: 'append-1'
  };
  const first = await handlers.appendTuitionPaymentEntry(payload, { uid: 'staff-1', name: '관리자' });
  const second = await handlers.appendTuitionPaymentEntry(payload, { uid: 'staff-1', name: '관리자' });
  assert.equal(first.success, true);
  assert.equal(second.duplicate, true);
  assert.equal(store.transactionCount(), 2);
  const dump = store.dump();
  assert.equal(dump['tuitionMonthSnapshots/tm_26-07s'].rows[0].collectedAmount, 150000);
  assert.equal(dump['tuitionMonthSnapshots/tm_26-07s'].payments.length, 2);
  assert.equal(dump['tuitionMonthSnapshots/tm_26-07s'].rows[0].latestCardCompany, '현대카드');
  assert.equal(dump['tuitionPaymentReadIndexes/payment_month_26-07s'].payments.length, 2);
  assert.equal(dump['tuitionPaymentReadIndexes/daily_2026_07_15'].payments.length, 1);
  assert.ok(dump['tuitionPayments/tp_append-1']);
  assert.equal(dump['tuitionPayments/tp_append-1'].paymentType, '결제링크');
  assert.equal(dump['tuitionPayments/tp_append-1'].cardCompany, '현대카드');
});

test('first payment before attendance materializes the registered student in the selected month', async () => {
  const seed = tuitionSeed();
  seed.documents['students/new-registration'] = { studentName: '신유진', active: true, firstAttendanceDate: '2026-08-02' };
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({ store, now: () => new Date('2026-07-15T03:30:00.000Z') });
  const readStudent = async () => (await handlers.getTuitionMonthSummary({ monthName: seed.month, keyword: '신유진' })).rows[0];
  assert.equal((await readStudent()).autoHiddenBeforeAttendance, true);
  const result = await handlers.appendTuitionPaymentEntry({
    monthName: seed.month, studentName: '신유진', dueDate: '26-07-01', amount: -200000,
    paidAt: '7/15', business: '반포', paymentType: '신한카드', approvalNo: '9999',
    clientRequestId: 'new-student-payment'
  }, { uid: 'staff-1', name: '관리자' });
  assert.equal(result.success, true, JSON.stringify(result));
  const row = store.dump()['tuitionMonthSnapshots/tm_26-07s'].rows.find(item => item.studentName === '신유진');
  assert.equal(row.collectedAmount, 200000);
  assert.equal(row.paymentCount, 1);
  assert.equal(row.unpaidStatus, '납부완료');
  const after = await readStudent();
  assert.equal(after.hiddenFromTuition, false);
  assert.equal(after.firstAttendanceDate, '2026-08-02');
  assert.equal(after.collectedAmount, 200000);
});

test('payment delete writes an audit record and removes the payment everywhere atomically', async () => {
  const seed = tuitionSeed();
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({ store, now: () => new Date('2026-07-15T04:00:00.000Z') });
  const result = await handlers.deleteTuitionPaymentEntry({
    monthName: seed.month,
    payment: seed.payment,
    reason: '중복 입력',
    clientRequestId: 'delete-1'
  }, { uid: 'staff-1', name: '관리자' });
  assert.equal(result.success, true);
  const dump = store.dump();
  assert.equal(dump[`tuitionPayments/${paymentId(seed.payment)}`], undefined);
  assert.equal(dump['tuitionMonthSnapshots/tm_26-07s'].payments.length, 0);
  assert.equal(dump['tuitionMonthSnapshots/tm_26-07s'].rows[0].collectedAmount, 0);
  assert.equal(dump['tuitionMonthSnapshots/tm_26-07s'].rows[0].unpaidStatus, '확인필요');
  assert.equal(dump['tuitionPaymentReadIndexes/payment_month_26-07s'], undefined);
  assert.equal(dump['tuitionPaymentDeletions/tdel_delete-1'].reason, '중복 입력');
});

test('payment update replaces one ledger entry and recalculates every payment index and snapshot', async () => {
  const seed = tuitionSeed();
  seed.documents['tuitionMonthlyReadIndexes/report_monthly_sales_Z2xvYmFs'] = { success: true };
  seed.documents['tuitionMonthlyReadIndexes/report_guide_dashboard_Z2xvYmFs'] = { success: true };
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({ store, now: () => new Date('2026-07-15T04:30:00.000Z') });
  const payload = {
    monthName: seed.month,
    payment: seed.payment,
    updatedPayment: {
      ...seed.payment,
      amount: -80000,
      paidAt: '7/15',
      paymentType: '서울페이',
      approvalNo: 'corrected-1'
    },
    reason: '승인 금액 오입력 정정',
    clientRequestId: 'update-1'
  };

  const first = await handlers.updateTuitionPaymentEntry(payload, { uid: 'staff-1', name: '관리자' });
  const second = await handlers.updateTuitionPaymentEntry(payload, { uid: 'staff-1', name: '관리자' });
  assert.equal(first.success, true, JSON.stringify(first));
  assert.equal(second.duplicate, true);

  const dump = store.dump();
  const snapshot = dump['tuitionMonthSnapshots/tm_26-07s'];
  assert.equal(snapshot.rows[0].collectedAmount, 80000);
  assert.equal(snapshot.rows[0].outstandingAmount, 20000);
  assert.equal(snapshot.rows[0].paymentCount, 1);
  assert.equal(snapshot.rows[0].unpaidStatus, '일부완료');
  assert.equal(snapshot.payments.length, 1);
  assert.equal(snapshot.payments[0].amount, -80000);
  assert.equal(snapshot.payments[0].paymentType, '서울페이');
  assert.equal(dump['tuitionPaymentReadIndexes/recent'].payments[0].amount, -80000);
  assert.equal(dump['tuitionPaymentReadIndexes/payment_month_26-07s'].payments[0].amount, -80000);
  assert.equal(dump['tuitionPaymentReadIndexes/daily_2026_07_14'], undefined);
  assert.equal(dump['tuitionPaymentReadIndexes/daily_2026_07_15'].payments[0].approvalNo, 'corrected-1');
  assert.equal(dump['tuitionPaymentChanges/tupd_update-1'].reason, '승인 금액 오입력 정정');
  assert.equal(dump['tuitionPaymentChanges/tupd_update-1'].previousPayment.amount, -100000);
  assert.equal(dump['tuitionMonthlyReadIndexes/report_monthly_sales_Z2xvYmFs'], undefined);
  assert.equal(dump['tuitionMonthlyReadIndexes/report_guide_dashboard_Z2xvYmFs'], undefined);
});

test('payment update ignores harmless canonical timestamp drift from the monthly snapshot', async () => {
  const seed = tuitionSeed();
  const canonicalKey = `tuitionPayments/${paymentId(seed.payment)}`;
  seed.documents[canonicalKey] = {
    ...seed.payment,
    createdAt: '2026-07-14T03:00:00.000Z',
    updatedAt: '2026-07-14T03:00:00.055Z'
  };
  seed.documents['tuitionMonthSnapshots/tm_26-07s'].payments[0] = {
    ...seed.payment,
    createdAt: '2026-07-14T03:00:00.000Z',
    updatedAt: '2026-07-14T03:00:00.000Z'
  };
  const requested = seed.documents['tuitionMonthSnapshots/tm_26-07s'].payments[0];
  const store = memoryStore(seed.documents);
  const result = await createTuitionHandlers({ store, now: () => new Date('2026-07-15T04:30:00.000Z') })
    .updateTuitionPaymentEntry({
      monthName: seed.month,
      payment: requested,
      updatedPayment: { ...requested, amount: -80000 },
      reason: '승인 금액 정정',
      clientRequestId: 'timestamp-drift-update'
    }, { uid: 'staff-1', name: '관리자' });

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.payment.amount, -80000);
  assert.equal(store.dump()['tuitionMonthSnapshots/tm_26-07s'].rows[0].collectedAmount, 80000);
});

test('payment update rejects semantic drift even when the legacy payment has no revision', async () => {
  const seed = tuitionSeed();
  const canonicalKey = `tuitionPayments/${paymentId(seed.payment)}`;
  seed.documents[canonicalKey] = {
    ...seed.payment,
    entryKind: 'adjustment',
    countsAsPayment: false,
    source: 'desk_portal_adjustment'
  };
  const store = memoryStore(seed.documents);
  const result = await createTuitionHandlers({ store })
    .updateTuitionPaymentEntry({
      monthName: seed.month,
      payment: seed.payment,
      updatedPayment: { ...seed.payment, amount: -80000 },
      reason: '오래 열린 화면의 정정',
      clientRequestId: 'semantic-drift-update'
    }, { uid: 'staff-1', name: '관리자' });

  assert.equal(result.success, false);
  assert.match(result.message, /변경되었습니다/);
  assert.equal(store.dump()['tuitionMonthSnapshots/tm_26-07s'].rows[0].paymentCount, 1);
});

test('payment delete rejects a stale row after a concurrent correction', async () => {
  const seed = tuitionSeed();
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({ store, now: () => new Date('2026-07-15T04:30:00.000Z') });
  const corrected = await handlers.updateTuitionPaymentEntry({
    monthName: seed.month,
    payment: seed.payment,
    updatedPayment: { ...seed.payment, amount: -80000, paidAt: '7/15' },
    reason: '결제 금액 정정',
    clientRequestId: 'delete-race-update'
  }, { uid: 'staff-1', name: '관리자' });
  const deleted = await handlers.deleteTuitionPaymentEntry({
    monthName: seed.month,
    payment: seed.payment,
    reason: '오래 열린 화면에서 삭제',
    clientRequestId: 'stale-delete'
  }, { uid: 'staff-2', name: '다른 관리자' });
  const dump = store.dump();

  assert.equal(corrected.success, true, JSON.stringify(corrected));
  assert.equal(deleted.success, false);
  assert.match(deleted.message, /변경되었습니다/);
  assert.equal(dump[`tuitionPayments/${paymentId(corrected.payment)}`].amount, -80000);
  assert.equal(dump['tuitionPaymentReadIndexes/daily_2026_07_15'].payments.length, 1);
});

test('payment history includes the original input and timestamped correction details', async () => {
  const seed = tuitionSeed();
  seed.documents[`tuitionPayments/${paymentId(seed.payment)}`] = {
    ...seed.payment,
    createdAt: '2026-07-14T03:00:00.000Z',
    updatedAt: '2026-07-14T03:00:00.000Z'
  };
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({ store, now: () => new Date('2026-07-15T04:30:00.000Z') });
  const corrected = await handlers.updateTuitionPaymentEntry({
    monthName: seed.month,
    payment: seed.payment,
    updatedPayment: { ...seed.payment, amount: -80000, paymentType: '서울페이' },
    reason: '결제 금액과 수단 정정',
    clientRequestId: 'history-update-1'
  }, { uid: 'staff-1', name: '관리자' });
  const history = await handlers.getTuitionPaymentHistory({ payment: corrected.payment });

  assert.equal(corrected.success, true, JSON.stringify(corrected));
  assert.equal(history.success, true, JSON.stringify(history));
  assert.deepEqual(history.events.map(event => event.action), ['updated', 'created']);
  assert.equal(history.events[0].changedAt, '2026-07-15T04:30:00.000Z');
  assert.equal(history.events[0].actorName, '관리자');
  assert.equal(history.events[0].reason, '결제 금액과 수단 정정');
  assert.equal(history.events[0].previousPayment.amount, -100000);
  assert.equal(history.events[0].payment.amount, -80000);
  assert.equal(history.events[1].changedAt, '2026-07-14T03:00:00.000Z');
  assert.equal(history.events[1].actorName, '기존 기록');
  assert.equal(history.historyComplete, true);
});

test('payment history finds the matching legacy audit beyond the first 500 global documents', async () => {
  const seed = tuitionSeed();
  for (let index = 0; index < 501; index += 1) {
    seed.documents[`tuitionPaymentChanges/a-${String(index).padStart(3, '0')}`] = {
      requestId: `other-${index}`,
      previousPayment: { ...seed.payment, requestId: `other-${index}`, studentName: `다른학생${index}` },
      updatedPayment: { ...seed.payment, requestId: `other-${index}`, studentName: `다른학생${index}` }
    };
  }
  seed.documents['tuitionPaymentChanges/z-target'] = {
    requestId: 'legacy-target-update',
    changedAt: '2026-07-15T04:30:00.000Z',
    reason: '기존 수정 기록',
    actorName: '관리자',
    previousPayment: seed.payment,
    updatedPayment: { ...seed.payment, amount: -80000 }
  };
  const store = memoryStore(seed.documents);
  const history = await createTuitionHandlers({ store }).getTuitionPaymentHistory({ payment: seed.payment });

  assert.equal(history.success, true, JSON.stringify(history));
  assert.deepEqual(history.events.map(event => event.action), ['updated', 'created']);
  assert.equal(history.events[0].payment.amount, -80000);
});

test('payment update rejects a stale editor even after an A to B to A correction cycle', async () => {
  const seed = tuitionSeed();
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({ store, now: () => new Date('2026-07-15T04:40:00.000Z') });
  const first = await handlers.updateTuitionPaymentEntry({
    monthName: seed.month,
    payment: seed.payment,
    updatedPayment: { ...seed.payment, amount: -80000 },
    reason: '첫 번째 정정',
    clientRequestId: 'update-current'
  }, { uid: 'staff-1', name: '관리자' });
  const reverted = await handlers.updateTuitionPaymentEntry({
    monthName: seed.month,
    payment: first.payment,
    updatedPayment: { ...first.payment, amount: -100000 },
    reason: '원래 금액으로 재정정',
    clientRequestId: 'update-reverted'
  }, { uid: 'staff-1', name: '관리자' });
  const stale = await handlers.updateTuitionPaymentEntry({
    monthName: seed.month,
    payment: seed.payment,
    updatedPayment: { ...seed.payment, amount: -70000 },
    reason: '오래 열린 화면의 정정',
    clientRequestId: 'update-stale'
  }, { uid: 'staff-2', name: '다른 관리자' });

  assert.equal(first.success, true);
  assert.equal(reverted.success, true);
  assert.equal(stale.success, false);
  assert.match(stale.message, /변경되었습니다/);
  assert.equal(store.dump()['tuitionMonthSnapshots/tm_26-07s'].rows[0].collectedAmount, 100000);
  assert.equal(store.dump()['tuitionPaymentChanges/tupd_update-stale'], undefined);
});

test('payment update rejects a selected month that differs from the payment source month', async () => {
  const seed = tuitionSeed();
  const store = memoryStore(seed.documents);
  const result = await createTuitionHandlers({ store }).updateTuitionPaymentEntry({
    monthName: '26-08s',
    payment: seed.payment,
    updatedPayment: { ...seed.payment, amount: -80000 },
    reason: '잘못된 월 요청',
    clientRequestId: 'update-wrong-month'
  }, { uid: 'staff-1', name: '관리자' });

  assert.equal(result.success, false);
  assert.match(result.message, /원본 월과 수정 월/);
  assert.equal(store.dump()['tuitionMonthSnapshots/tm_26-07s'].rows[0].collectedAmount, 100000);
  assert.equal(store.dump()['tuitionMonthSnapshots/tm_26-08s'], undefined);
});

test('payment delete rejects a selected month that differs from the payment source month', async () => {
  const seed = tuitionSeed();
  const store = memoryStore(seed.documents);
  const result = await createTuitionHandlers({ store }).deleteTuitionPaymentEntry({
    monthName: '26-08s',
    payment: seed.payment,
    reason: '잘못된 월 요청',
    clientRequestId: 'delete-wrong-month'
  }, { uid: 'staff-1', name: '관리자' });

  assert.equal(result.success, false);
  assert.match(result.message, /원본 월과 삭제 월/);
  assert.equal(store.dump()[`tuitionPayments/${paymentId(seed.payment)}`].amount, -100000);
  assert.equal(store.dump()['tuitionMonthSnapshots/tm_26-07s'].rows[0].collectedAmount, 100000);
  assert.equal(store.dump()['tuitionPaymentDeletions/tdel_delete-wrong-month'], undefined);
});

test('payment update aborts without writes when the monthly snapshot cannot be updated', async () => {
  const seed = tuitionSeed();
  delete seed.documents['tuitionMonthSnapshots/tm_26-07s'];
  const store = memoryStore(seed.documents);
  const result = await createTuitionHandlers({ store }).updateTuitionPaymentEntry({
    monthName: seed.month,
    payment: seed.payment,
    updatedPayment: { ...seed.payment, amount: -80000 },
    reason: '스냅샷 누락 검증',
    clientRequestId: 'update-without-snapshot'
  }, { uid: 'staff-1', name: '관리자' });

  assert.equal(result.success, false);
  assert.match(result.message, /수정을 중단/);
  assert.equal(store.dump()[`tuitionPayments/${paymentId(seed.payment)}`].amount, -100000);
  assert.equal(store.dump()['tuitionPaymentReadIndexes/payment_month_26-07s'].payments[0].amount, -100000);
  assert.equal(store.dump()['tuitionPaymentChanges/tupd_update-without-snapshot'], undefined);
});

test('payment update aborts when the target is missing from the source month payment list', async () => {
  const seed = tuitionSeed();
  seed.documents['tuitionMonthSnapshots/tm_26-07s'].payments = [];
  const store = memoryStore(seed.documents);
  const result = await createTuitionHandlers({ store }).updateTuitionPaymentEntry({
    monthName: seed.month,
    payment: seed.payment,
    updatedPayment: { ...seed.payment, amount: -80000 },
    reason: '부분 스냅샷 검증',
    clientRequestId: 'update-partial-snapshot'
  }, { uid: 'staff-1', name: '관리자' });

  assert.equal(result.success, false);
  assert.match(result.message, /수정을 중단/);
  assert.equal(store.dump()[`tuitionPayments/${paymentId(seed.payment)}`].amount, -100000);
  assert.equal(store.dump()['tuitionMonthSnapshots/tm_26-07s'].rows[0].collectedAmount, 100000);
  assert.equal(store.dump()['tuitionPaymentChanges/tupd_update-partial-snapshot'], undefined);
});

test('followup retries do not increment contact count twice', async () => {
  const seed = tuitionSeed();
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({ store, now: () => new Date('2026-07-15T05:00:00.000Z') });
  const payload = { monthName: seed.month, studentName: '김재희', guideAmount: 100000, unpaidStatus: '안내완료', contactChannel: '카톡', memo: '문자 안내', clientRequestId: 'followup-1' };
  const first = await handlers.saveTuitionFollowup(payload, { uid: 'staff-1', name: '관리자' });
  const second = await handlers.saveTuitionFollowup(payload, { uid: 'staff-1', name: '관리자' });
  assert.equal(first.success, true, JSON.stringify(first));
  assert.equal(first.contactCount, 1);
  assert.equal(second.duplicate, true);
  const dump = store.dump();
  assert.equal(dump[`tuitionFollowups/${followupId(seed.month, '김재희')}`].contactCount, 1);
  assert.equal(dump[`tuitionFollowups/${followupId(seed.month, '김재희')}`].contactChannel, '카톡');
  assert.equal(dump['tuitionMonthSnapshots/tm_26-07s'].rows[0].contactCount, 1);
  assert.equal(dump['tuitionMonthSnapshots/tm_26-07s'].rows[0].contactChannel, '카톡');
  assert.equal(dump['tuitionContactLogs/tl_followup-1'].contactChannel, '카톡');
});

test('first status save for a master-only student materializes a snapshot row', async () => {
  const seed = tuitionSeed();
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({ store, now: () => new Date('2026-07-15T05:00:00.000Z') });
  const result = await handlers.saveTuitionStatusOnly({
    monthName: seed.month, studentName: '신유진', guideAmount: 0,
    unpaidStatus: '안내완료', clientRequestId: 'new-student-status'
  }, { uid: 'staff-1', name: '관리자' });
  assert.equal(result.success, true, JSON.stringify(result));
  const row = store.dump()['tuitionMonthSnapshots/tm_26-07s'].rows.find(item => item.studentName === '신유진');
  assert.equal(row.guideAmount, 0);
  assert.equal(row.unpaidStatus, '안내완료');
});

test('tuition detail visibility persists in the monthly snapshot and excludes hidden students from KPIs', async () => {
  const seed = tuitionSeed();
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({ store, now: () => new Date('2026-07-15T05:20:00.000Z') });
  const saved = await handlers.saveTuitionStatusOnly({
    monthName: seed.month,
    studentName: '김재희',
    guideAmount: 100000,
    unpaidStatus: '납부완료',
    hiddenFromTuition: true,
    clientRequestId: 'hide-student-1'
  }, { uid: 'staff-1', name: '관리자' });
  assert.equal(saved.success, true);
  assert.equal(saved.hiddenFromTuition, true);
  assert.equal(store.dump()['tuitionMonthSnapshots/tm_26-07s'].rows[0].hiddenFromTuition, true);

  const summary = await handlers.getTuitionMonthSummary({ monthName: seed.month });
  assert.equal(summary.rows[0].hiddenFromTuition, true);
  assert.equal(summary.kpi.totalStudents, 0);
});

test('amount adjustment records only the collected delta and keeps snapshot totals consistent', async () => {
  const seed = tuitionSeed();
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({ store, now: () => new Date('2026-07-15T06:00:00.000Z') });
  const result = await handlers.saveTuitionAmountAdjustment({
    monthName: seed.month,
    studentName: '김재희',
    guideAmount: 120000,
    collectedAmount: 120000,
    reason: '금액 정정',
    clientRequestId: 'adjust-1'
  }, { uid: 'staff-1', name: '관리자' });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.adjustmentPayment.amount, -20000);
  assert.equal(result.adjustmentPayment.entryKind, 'adjustment');
  assert.equal(result.adjustmentPayment.countsAsPayment, false);
  assert.equal(result.adjustmentPayment.adjustmentForRequestId, 'existing-payment');
  const dump = store.dump();
  assert.equal(dump['tuitionMonthSnapshots/tm_26-07s'].rows[0].guideAmount, 120000);
  assert.equal(dump['tuitionMonthSnapshots/tm_26-07s'].rows[0].collectedAmount, 120000);
  assert.equal(dump['tuitionPayments/tp_adjust-1'].amount, -20000);
  assert.equal(dump['tuitionPayments/tp_adjust-1'].countsAsPayment, false);
  assert.equal(dump['tuitionPaymentReadIndexes/recent'].payments.length, 1);
  assert.equal(dump['tuitionPaymentReadIndexes/payment_month_26-07s'].payments.length, 2);
  assert.equal(dump['tuitionMonthSnapshots/tm_26-07s'].rows[0].paymentCount, 1);
});

test('amount corrections require integer won and compare both displayed balances before posting the difference', async () => {
  const seed = tuitionSeed();
  const store = memoryStore(seed.documents);
  const api = createTuitionHandlers({store});
  const expectedAmounts = {guideAmount:100000, collectedAmount:100000};
  const request = {
    monthName:seed.month, studentName:seed.payment.studentName, clientRequestId:'balance-correction',
    guideAmount:100000, collectedAmount:0, expectedAmounts, reason:'수납액 대조'
  };
  const before = structuredClone(store.dump());
  for (const field of ['guideAmount','collectedAmount']) {
    for (const value of [null, '', '10,00', -1, true, 10.5, '1e4', 1e25]) {
      const result = await api.saveTuitionAmountAdjustment({...request,[field]:value});
      assert.equal(result.success,false,field+' '+value);
    }
    const stale = await api.saveTuitionAmountAdjustment({...request,expectedAmounts:{...expectedAmounts,[field]:50000}});
    assert.match(stale.message,/변경되었습니다/);
  }
  assert.deepEqual(store.dump(),before);
  const saved=await api.saveTuitionAmountAdjustment(request);
  assert.equal(saved.success,true);
  assert.equal(saved.unpaidStatus,'확인필요');
  assert.equal(saved.adjustmentPayment.amount,100000);
  const after=structuredClone(store.dump());
  assert.equal((await api.saveTuitionAmountAdjustment(request)).duplicate,true);
  assert.deepEqual(store.dump(),after);
});


test('first amount adjustment for a master-only student materializes a snapshot row', async () => {
  const seed = tuitionSeed();
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({ store, now: () => new Date('2026-07-15T06:00:00.000Z') });
  const result = await handlers.saveTuitionAmountAdjustment({
    monthName: seed.month, studentName: '신유진', guideAmount: 300000, collectedAmount: 0,
    reason: '신규생 안내금액 등록', clientRequestId: 'new-student-adjustment'
  }, { uid: 'staff-1', name: '관리자' });
  assert.equal(result.success, true, JSON.stringify(result));
  const row = store.dump()['tuitionMonthSnapshots/tm_26-07s'].rows.find(item => item.studentName === '신유진');
  assert.equal(row.guideAmount, 300000);
  assert.equal(row.collectedAmount, 0);
  assert.equal(row.outstandingAmount, 300000);
});

test('student history returns only that students contact events with trusted saved actors', async () => {
  const store = memoryStore({
    'tuitionContactLogs/a':{studentName:'가학생',monthName:'26-09s',contactAt:'2026-09-12T10:00:00Z',contactChannel:'전화',memo:'두 번째',actorName:'담당자'},
    'tuitionContactLogs/b':{studentName:'나학생',monthName:'26-09s',contactAt:'2026-09-13T10:00:00Z',memo:'다른 학생'},
    'tuitionContactLogs/c':{studentName:'가학생',monthName:'26-08s',contactAt:'2026-08-12T10:00:00Z',contactChannel:'문자',memo:'첫 기록',actorName:'이전 담당자'}
  });
  const result=await createTuitionHandlers({store}).getTuitionStudentMonthlyHistory({studentName:'가학생'});
  assert.equal(result.success,true);assert.equal(result.contacts.length,2);assert.equal(result.contacts[0].actorName,'담당자');assert.equal(result.contacts[1].memo,'첫 기록');assert.equal(result.contactsTruncated,false);
});
test('student history exposes recorded status transitions with their original actor, month and time', async () => {
  const seed = tuitionSeed();
  const store = memoryStore(seed.documents);
  const changedAt = '2026-07-04T11:13:29.665Z';
  const handlers = createTuitionHandlers({store, now: () => new Date(changedAt)});
  const save = (student, id) => handlers.saveTuitionStatusOnly({
    studentName: student, monthName: seed.month, unpaidStatus: '이월금', clientRequestId: id
  }, {uid:'staff-1', name:'담당자'});
  for (const [name,id] of [['테스트학생','first'],['테스트학생','repeat'],['다른학생','other']]) {
    assert.equal((await save(name,id)).success,true);
  }
  const result = await handlers.getTuitionStudentMonthlyHistory({studentName:'테스트학생'});
  assert.deepEqual(result.statusChanges, [{monthName:seed.month, previousStatus:'안내이전',
    nextStatus:'이월금', changedAt, actorName:'담당자'}]);
  assert.equal(result.statusChangesTruncated,false);
  assert.equal(result.contacts.length,0);
});

test('identity links require administrator, reject aliases and retain audit without changing student or ledger',async()=>{
 const store=memoryStore({'students/real':{name:'정승현',gender:'male'},'students/alias':{isAlias:true}});
 const h=createTuitionHandlers({store});
 assert.equal((await h.saveTuitionIdentityLink({studentName:'정승현',studentId:'real'},{role:'STAFF'})).success,false);
 assert.equal((await h.saveTuitionIdentityLink({studentName:'정승현',studentId:'alias'},{role:'ADMIN'})).success,false);
 assert.equal((await h.saveTuitionIdentityLink({studentName:'정승현',studentId:'missing'},{role:'ADMIN'})).success,false);
 assert.equal((await h.saveTuitionIdentityLink({studentName:'정승현',studentId:'real'},{role:'ADMIN',uid:'admin',name:'관리자'})).success,true);
 assert.equal((await h.getTuitionIdentityLinks()).links[0].studentId,'real');
 assert.deepEqual(store.dump()['students/real'],{name:'정승현',gender:'male'});
 assert.ok(Object.keys(store.dump()).some(k=>k.startsWith('tuitionIdentityLinkHistory/')));
 assert.equal((await h.saveTuitionIdentityLink({studentName:'정승현',studentId:''},{role:'ADMIN'})).success,true);
 assert.equal((await h.getTuitionIdentityLinks()).links[0].studentId,'');
});

test('monthly notice dates use earliest actual notice in that month, not latest contact or another month', async () => {
  const seed = tuitionSeed();
  const log = (monthName, contactAt, guideAmount = 100000, unpaidStatus = '안내완료') => ({ monthName, studentName: '김재희', contactAt, guideAmount, unpaidStatus });
  seed.documents['tuitionContactLogs/old'] = log('26-06s', '2026-06-01T00:00:00Z');
  seed.documents['tuitionContactLogs/zero'] = log(seed.month, '2026-07-01T00:00:00Z', 0);
  seed.documents['tuitionContactLogs/before'] = log(seed.month, '2026-07-02T00:00:00Z', 100000, '안내이전');
  seed.documents['tuitionContactLogs/first'] = log(seed.month, '2026-07-03T23:00:00Z');
  seed.documents['tuitionContactLogs/latest'] = log(seed.month, '2026-07-10T00:00:00Z');
  const handlers = createTuitionHandlers({ store: memoryStore(seed.documents) });
  const result = await handlers.getTuitionMonthSummary({ monthName: seed.month, includeNoticeDates: true });
  assert.equal(result.success, true);
  assert.equal(result.rows.find(row => row.studentName === '김재희').firstGuideAt, '2026-07-03T23:00:00Z');
  assert.equal(result.noticeDatesTruncated, false);
});

test('bootstrap selects Seoul current month instead of a pre-created future month', async () => {
  const seed = tuitionSeed();
  seed.documents['tuitionMonthIndex/future'] = {monthName:'26-08s'};
  const result = await createTuitionHandlers({store:memoryStore(seed.documents),now:()=>new Date('2026-06-30T15:30:00Z')}).getTuitionBootstrapData();
  assert.equal(result.selectedMonth,'26-07s');
  assert.equal(result.summary.selectedMonth,'26-07s');
});

test('before-attendance unnotified rows are hidden without mutating the ledger', async () => {
  const seed = tuitionSeed();
  const snapshot = seed.documents[`tuitionMonthSnapshots/${snapshotId(seed.month)}`];
  snapshot.rows = [
    {studentName:'등원전',unpaidStatus:'안내이전'},
    {studentName:'안내완료학생',unpaidStatus:'안내완료'},
    {studentName:'당월등원',unpaidStatus:'안내이전'},
    {studentName:'날짜없음',unpaidStatus:'안내이전'}
  ];
  for (const [name,date] of [['등원전','2026-08-01'],['안내완료학생','2026-08-01'],['당월등원','2026-07-31'],['날짜없음','']]) seed.documents['students/'+name]={name,active:true,firstAttendanceDate:date};
  const store=memoryStore(seed.documents);
  const result=await createTuitionHandlers({store}).getTuitionMonthSummary({monthName:seed.month});
  assert.equal(result.rows.find(r=>r.studentName==='등원전').hiddenFromTuition,true);
  for(const name of ['안내완료학생','당월등원','날짜없음'])assert.equal(result.rows.find(r=>r.studentName===name).hiddenFromTuition,false);
  assert.equal(store.transactionCount(),0);
});

test('manual tuition entries always use the selected direction on create and edit', async () => {
  for (const isRefund of [false, true]) {
    for (const input of [20000, -20000]) {
      const seed = tuitionSeed();
      const store = memoryStore(seed.documents);
      const handlers = createTuitionHandlers({ store });
      const itemName = isRefund ? '환불금액' : '납부금액';
      const expected = isRefund ? 20000 : -20000;
      const payload = {
        monthName: seed.month, studentName: '김재희', itemName, amount: input,
        paidAt: '2026-07-16', paymentType: '계좌이체', clientRequestId: 'manual'
      };
      if (isRefund) assert.equal((await handlers.appendTuitionPaymentEntry(payload)).success, false);
      payload.issueMemo = isRefund ? '중도 퇴원' : '';
      assert.equal((await handlers.appendTuitionPaymentEntry({ ...payload, amount: 0 })).success, false);
      const created = await handlers.appendTuitionPaymentEntry(payload);
      assert.equal(created.success, true);
      const stored = store.dump()['tuitionPayments/tp_manual'];
      assert.equal(stored.amount, expected);
      const edited = await handlers.updateTuitionPaymentEntry({
        monthName: seed.month, payment: stored, updatedPayment: { amount: input * 2 },
        reason: '금액 정정', clientRequestId: 'edit-manual'
      });
      assert.equal(edited.success, true);
      assert.equal(edited.payment.amount, expected * 2);
      assert.equal(edited.payment.itemName, itemName);
      assert.equal(store.dump()['tuitionMonthSnapshots/tm_26-07s'].rows[0].collectedAmount, 100000 - expected * 2);
    }
  }
});

test('editing an imported cancellation keeps its refund direction and original item', async () => {
  const seed = tuitionSeed();
  const handlers = createTuitionHandlers({ store: memoryStore(seed.documents) });
  const payload = {monthName: seed.month, studentName: '김재희', paidAt: '2026-07-16',
    amount: 20000, approvalNo: '12341234', cardCompany: '현대카드', status: '환불',
    originalPaidAt: '2026-07-15', cancelledAt: '2026-07-16', itemName: '7월 수강료'};
  const created = await handlers.importTuitionPaymentLink(payload);
  assert.equal(created.success, true, JSON.stringify(created));
  const result = await handlers.updateTuitionPaymentEntry({ monthName: seed.month, payment: created.payment,
    updatedPayment: {amount: -18000}, reason: '금액 정정', clientRequestId: 'edit-import' });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.payment.amount, 18000);
  assert.equal(result.payment.itemName, payload.itemName);
});

test('closing groups match paid month across due dates, methods, refunds and grade levels', async () => {
  const seed = tuitionSeed();
  const snapshot = seed.documents['tuitionMonthSnapshots/tm_26-07s'];
  snapshot.rows = [{studentName:'가',school:'서초고',grade:3},{studentName:'나',school:'서초중학교',grade:3}];
  snapshot.payments = ['결제링크','현금','서울페이','계좌이체','제로페이','현장카드','미정'].map((type,i)=>({
    ...seed.payment, requestId:'txn-'+i, studentName:i===0?'가':i<5?'나':'다', paidAt:'2026-08-01', paymentType:type, amount:i===5?300:-1000
  }));
  snapshot.payments.push({...snapshot.payments[0],requestId:'adjust',entryKind:'adjustment',amount:-500},
    {...snapshot.payments[0],requestId:'undated',paidAt:'',inputAt:'2026-08-01',amount:-100});
  const {breakdown,monthlyStats} = await createTuitionHandlers({store:memoryStore(seed.documents)}).getTuitionMonthlySalesOverview();
  const report=breakdown.months['26-08'];
  assert.equal(report.total.net,5700);
  assert.equal(report.total.count,7);
  assert.equal(report.methods.cash.net,4000);
  assert.equal(report.methods.card.refunds,300);
  assert.equal(report.methods.unknown.net,1000);
  assert.equal(report.grades['고3'].net,1000);
  assert.equal(report.grades['중3'].net,4000);
  assert.equal(report.grades['기타'].net,700);
  const day = report.days['2026-08-01'];
  assert.equal(day.entries.length,7);
  assert.equal(day.entries.reduce((sum, entry) => sum + entry.amount, 0), day.net);
  assert.deepEqual(day.entries.find(entry => entry.amount < 0), {student:'다', method:'card', tender:'현장카드', amount:-300});
  assert.equal(day.net,5700);
  assert.equal(breakdown.undated,1);
  assert.equal(monthlyStats.find(m=>m.monthName==='26-08').paidTotal,5700);
});

test('additive contact uses the stored monthly guide and replays each delta once', async () => {
  const seed=tuitionSeed(),store=memoryStore(seed.documents),api=createTuitionHandlers({store});
  const base={monthName:seed.month,studentName:'김재희',unpaidStatus:'안내완료',guideAmountMode:'add'};
  async function add(id,value) {return api.saveTuitionFollowup({...base,addedGuideAmount:value,clientRequestId:id},{uid:'staff',name:'담당'});}
  assert.equal((await add('add1',25000)).guideAmount,125000);
  assert.equal((await add('add2',5000)).guideAmount,130000);
  const replay=await add('add1',25000);
  assert.equal(replay.duplicate,true);
  assert.equal(replay.guideAmount,125000);
  await api.saveTuitionStatusOnly({...base,guideAmountMode:undefined,guideAmount:100000,clientRequestId:'status-echo'},{uid:'staff'});
  const row=store.dump()[`tuitionMonthSnapshots/${snapshotId(seed.month)}`].rows[0];
  assert.deepEqual([row.guideAmount,row.outstandingAmount,row.contactCount],[130000,30000,2]);
  const history=await api.getTuitionStudentMonthlyHistory({studentName:base.studentName});
  const record=history.contacts.find(c=>c.addedGuideAmount===25000);
  assert.deepEqual([record.guideAmountMode,record.previousGuideAmount,record.guideAmount],['add',100000,125000]);
  assert.equal((await api.saveTuitionFollowup({...base,guideAmountMode:'total',guideAmount:90000,clientRequestId:'total1'},{})).guideAmount,90000);
  assert.equal((await api.saveTuitionFollowup({...base,guideAmountMode:'total',guideAmount:0,clientRequestId:'zero'},{})).guideAmount,0);
});

test('additions preserve a migrated index, reject invalid deltas, and stay within the selected month', async () => {
  const seed=tuitionSeed();
  seed.documents['tuitionMonthlyReadIndexes/followups_'+seed.month]={rows:[{monthName:seed.month,studentName:'김재희',guideAmount:70000,contactCount:3}]};
  const store=memoryStore(seed.documents),api=createTuitionHandlers({store});
  const base={monthName:seed.month,studentName:'김재희',guideAmountMode:'add',clientRequestId:'delta',unpaidStatus:'안내완료'};
  for(const bad of [0,-200,1.5,undefined,'',true,'10.5',Number.MAX_SAFE_INTEGER]){
    assert.equal((await api.saveTuitionFollowup({...base,addedGuideAmount:bad},{})).success,false);
  }
  const res=await api.saveTuitionFollowup({...base,addedGuideAmount:'25000'},{});
  assert.deepEqual([res.guideAmount,res.contactCount],[95000,4]);
  const newMonth=await api.saveTuitionFollowup({...base,monthName:'26-08s',addedGuideAmount:25000,clientRequestId:'delta-other-month'},{});
  assert.equal(newMonth.guideAmount,25000);
});

test('hiding and restoring from the drawer preserve the authoritative notice, contact count and status',async()=>{
  const seed=tuitionSeed(),store=memoryStore(seed.documents);
  const api=createTuitionHandlers({store,now:()=>new Date('2026-07-15T05:20:00Z')});
  const student='김재희',base={monthName:seed.month,studentName:student};
  const current=()=>store.dump()['tuitionMonthSnapshots/tm_26-07s'].rows.find(r=>r.studentName===student);
  await api.saveTuitionStatusOnly({...base,unpaidStatus:'납부예정',clientRequestId:'drawer-status'});
  const before=current();
  for(const hidden of [true,false]){
    const res=await api.saveTuitionStatusOnly({...base,hiddenFromTuition:hidden,clientRequestId:'drawer-'+hidden});
    assert.equal(res.success,true);
    const row=current();assert.equal(row.hiddenFromTuition,hidden);
    for(const field of ['guideAmount','collectedAmount','unpaidStatus','contactCount'])assert.equal(row[field],before[field]);
    assert.equal(row.unpaidStatus,'납부예정');
  }
});

test('guide calendar reads the actual Seoul contact month across billing months and the year boundary', async () => {
  const calls = [];
  const log = { studentName:'표본', monthName:'27-01s', contactAt:'2026-11-30T15:00:00.000Z', guideAmount:0, actorUid:'private' };
  const api = createTuitionHandlers({store:{async guideContactsBetween(start,end){calls.push([start,end]);return [log];}}});
  const result = await api.getTuitionGuideCalendar({calendarMonth:'2026-12'});
  assert.deepEqual(calls,[['2026-11-30T15:00:00.000Z','2026-12-31T15:00:00.000Z']]);
  assert.equal(result.contacts.length,1);
  assert.equal(result.contacts[0].monthName,'27-01s');
  assert.equal(result.contacts[0].guideAmount,0);
  assert.equal('actorUid' in result.contacts[0],false);
  assert.equal((await api.getTuitionGuideCalendar({calendarMonth:'2026-13'})).success,false);
  assert.equal(calls.length,1);
});

function jointFixture() {
  const monthName = '26-11s', snap = 'tuitionMonthSnapshots/'+snapshotId(monthName);
  const students = [{name:'예시가',id:'one'},{name:'예시나',id:'two'}];
  const byName = {
    예시가:{studentId:'one',siblingIds:['two'],incurred:881251,incurredExact:881250.5,opening:100000},
    예시나:{studentId:'two',incurred:3289375,opening:0}
  };
  const store = memoryStore({[snap]:{success:true,selectedMonth:monthName,rows:students.map((s,i)=>({
    studentName:s.name,collectedAmount:i?0:200000,guideAmount:1100
  })),payments:[],allPayments:[]}});
  const handlers = createTuitionHandlers({store,readJointAccruals:async()=>({success:true,monthName,byName})});
  const input = {studentName:'예시가',students,monthName,business:'반포',paidAt:'2026-12-22',
    lines:[5070000,300000,5000000,3070000].map((amount,i)=>({amount,paymentType:i<2?'현장카드':'현금',
      approvalNo:i<2?'AB00'+i:'',cardCompany:i<2?'예시카드':''})),clientRequestId:'1'.repeat(32)};
  return {handlers,input,byName,store,snap};
}

test('joint receipts preserve each tender, the actual balances and every ledger projection atomically',async()=>{
  const {handlers:h,input,store,snap} = jointFixture();
  const options = await h.getTuitionJointOptions(input);
  assert.equal(options.people[1].related,true);
  assert.deepEqual(options.people.map(p=>p.due),[781251,3289375]);
  assert.equal(options.people[0].incurred,881250.5);
  const preview = await h.previewTuitionJointPayment(input);
  assert.equal(preview.success,true,preview.message);
  assert.equal(preview.plan.total,13440000);
  assert.equal(preview.plan.excess,9369374);
  const firstCarry = Math.round(9369374*881250.5/(881250.5+3289375));
  assert.deepEqual(preview.plan.people.map(p=>p.balanceAfter),[-firstCarry,firstCarry-9369374]);
  assert.deepEqual(preview.plan.people.map(p=>p.applied),[781251,3289375]);
  assert.equal(preview.plan.credit,'monthly-incurred');
  assert.equal(store.transactionCount(),0);
  input.digest=preview.digest;
  const saved = await h.appendTuitionJointPayment(input,{uid:'staff'});
  assert.equal(saved.success,true,saved.message);
  const output=store.dump();
  const docs = prefix=>Object.entries(output).filter(([k])=>k.startsWith(prefix+'/')).map(([,v])=>v);
  const receipts = docs('tuitionPayments');
  assert.equal(receipts.length,5);
  assert.equal(docs('tuitionPaymentHistory').length,5);
  assert.equal(docs('tuitionJointPayments')[0].actorUid,'staff');
  assert.ok(receipts.every(p=>p.issueMemo.startsWith('[공동수납 #11111111 ') && p.studentId && p.sourceDueMonth==='26-11s'));
  assert.deepEqual(input.lines.map((_,i)=>receipts.filter(r=>r.jointLine===i+1).reduce((a,r)=>a-r.amount,0)),input.lines.map(l=>l.amount));
  assert.deepEqual(output[snap].rows.map(p=>p.collectedAmount),preview.plan.people.map(p=>p.collected+p.amount));
  for (const key of ['recent','daily_2026_12_22','payment_month_26-11s'])
    assert.equal(output['tuitionPaymentReadIndexes/'+key].payments.reduce((a,p)=>a-p.amount,0),13440000);
  assert.equal((await h.appendTuitionJointPayment(input)).duplicate,true);
  input.clientRequestId='2'.repeat(32);
  input.digest=(await h.previewTuitionJointPayment(input)).digest;
  assert.match((await h.appendTuitionJointPayment(input)).message,/기존 원장/);
  assert.deepEqual(store.dump(),output);
});

test('joint preview fails closed for unknown balances, changed amounts, duplicate students and duplicate authorizations',async()=>{
  const {handlers:h,input,byName,store} = jointFixture();
  const original=store.dump();
  input.lines=[{amount:100001,paymentType:'현금'}];
  const preview=await h.previewTuitionJointPayment(input);
  assert.equal(preview.plan.people.reduce((a,p)=>a+p.amount,0),100001);
  assert.ok(preview.plan.people.every(p=>Math.abs(p.amount-100001*p.due/preview.plan.due)<1));
  assert.equal((await h.previewTuitionJointPayment({...input,students:[input.students[0],input.students[0]]})).success,false);
  const card={amount:10000,paymentType:'현장카드',approvalNo:'123-456'};
  assert.equal((await h.previewTuitionJointPayment({...input,lines:[card,{...card,approvalNo:'123456'}]})).success,false);
  byName.예시나.incurred++;
  assert.equal((await h.appendTuitionJointPayment({...input,digest:preview.digest})).success,false);
  byName.예시가.opening=null;
  assert.equal((await h.previewTuitionJointPayment(input)).success,false);
  assert.deepEqual(store.dump(),original);
});

test('joint overage uses incurred tuition alone, independent of opening, prior receipts and the initiating sibling',async()=>{
  const {handlers:h,input,byName}=jointFixture();
  // Prior credit and carry can invert which student owes more.
  Object.assign(byName.예시가,{incurred:300000,incurredExact:300000,opening:-50000});
  Object.assign(byName.예시나,{incurred:100000,opening:250000});
  input.lines=[{paymentType:'현금',amount:500001}];
  input.students[1].automatic=true;
  const {plan}=await h.previewTuitionJointPayment(input);
  assert.deepEqual(plan.people.map(p=>p.applied),[50000,350000]);
  assert.deepEqual(plan.people.map(p=>p.carry),[75001,25000]);
  assert.deepEqual(plan.people.map(p=>p.amount),[125001,375000]);
  assert.equal(plan.people.reduce((sum,p)=>sum+p.amount,0),500001);
  byName.예시가.siblingIds=[];
  assert.match((await h.appendTuitionJointPayment({...input,digest:'0'.repeat(64)})).message,/보호자 연락처/);
  input.students[1].automatic=false;
  byName.예시가.incurredExact=100000;
  const one=(await h.previewTuitionJointPayment(input)).plan;
  input.students.reverse();
  input.studentName=input.students[0].name;
  const two=(await h.previewTuitionJointPayment(input)).plan;
  assert.deepEqual(one.people.map(p=>p.amount),two.people.map(p=>p.amount).reverse());
  assert.deepEqual(one.people.map(p=>p.carry),[75001,75000]);
});

test('joint receipts do not allocate excess to a sibling with zero lessons or invent a ratio',async()=>{
  const {handlers:h,input,byName}=jointFixture();
  byName.예시가.incurredExact=0;
  const {plan}=await h.previewTuitionJointPayment(input);
  assert.equal(plan.people[0].carry,0);
  assert.equal(plan.people[1].carry,plan.excess);
  byName.예시나.incurred=0;
  byName.예시나.opening=20000;
  assert.match((await h.previewTuitionJointPayment(input)).message,/모두 0원/);
  input.lines=[{paymentType:'현금',amount:20000}];
  assert.equal((await h.previewTuitionJointPayment(input)).plan.people[1].applied,20000);
});

test('three siblings and multiple tenders preserve each won on both axes',async()=>{
  const {handlers:h,input,byName}=jointFixture();
  byName.예시다={studentId:'three',incurred:120000,opening:-5000};
  input.students.push({name:'예시다',id:'three'});
  for (const amount of [1,901,4185624,4185625,4185626,4185627,10000000]) {
    input.lines=[{paymentType:'현금',amount},{paymentType:'계좌이체',amount:1}];
    const {plan}=await h.previewTuitionJointPayment(input);
    assert.equal(plan.people.reduce((sum,p)=>sum+p.carry,0),plan.excess);
    assert.equal(plan.people.reduce((sum,p)=>sum+p.applied,0),Math.min(plan.total,plan.due));
    for (const line of plan.lines) assert.equal(line.parts.reduce((a,b)=>a+b,0),line.amount);
    plan.people.forEach((p,i)=>assert.equal(plan.lines.reduce((sum,l)=>sum+l.parts[i],0),p.amount));
  }
});

test('student assignees persist across months, reject stale changes, and leave ledger and difficulty intact', async () => {
  const snapshot = 'tuitionMonthSnapshots/' + snapshotId('26-11s');
  const before = { rows: [{ studentName: '학생가', studentId: 's1', difficulty: 'A', guideAmount: 90000 }] };
  const staff = [
    { uid: 'u1', name: '담당가', role: 'STAFF', status: 'ACTIVE', staffPosition: '사원', email: 'private' },
    { uid: 'u2', name: '담당나', role: 'DESK' },
    { uid: 'u3', name: '퇴직', role: 'STAFF', status: 'INACTIVE' },
    { uid: 'u4', name: '강사', role: 'TEACHER' },
    { uid: 'u5', name: '관리', role: 'ADMIN' }
  ];
  const store = memoryStore({
    [snapshot]: before,
    'students/s1': { name: '학생가', active: true },
    'students/s2': { name: '학생나', active: true },
    ...Object.fromEntries(staff.map(user => ['users/' + user.uid, user]))
  });
  const api = createTuitionHandlers({ store, loadStaffDirectory: async () => staff });
  const query = { monthName: '26-11s' };
  const initial = await api.getTuitionAssignees(query);
  assert.deepEqual(initial.staff.map(s => s.uid), ['u1', 'u2']);
  assert.equal(initial.staff[0].email, undefined);
  const input = { ...query, studentName: '학생가', studentId: 's1', revision: 0, uids: ['u2','u1','u1'] };
  const save = changes => api.saveTuitionAssignees({ ...input, ...changes }, { uid: 'editor', name: '담당가' });
  for (const uids of [['u3'], ['u4'], ['u5'], ['missing'], ['users/u1'], null, 'u1']) {
    assert.equal((await save({ uids })).success, false);
  }
  assert.equal((await save({ studentId: 's2' })).success, false);
  assert.deepEqual(await save({}), { success: true, uids: ['u1', 'u2'], revision: 1 });
  assert.equal((await save({ uids: [] })).stale, true);
  const next = await api.getTuitionAssignees({ monthName: '26-12s' });
  assert.deepEqual(next.rows.find(row => row.studentId === 's1').uids, ['u1', 'u2']);
  assert.deepEqual(next.rows.find(row => row.studentId === 's2').uids, []);
  staff[0].status = 'INACTIVE';
  assert.equal((await api.getTuitionAssignees(query)).staff.find(u => u.uid === 'u1').active, false);
  assert.deepEqual(await save({ revision: 1, uids: [] }), { success: true, uids: [], revision: 2 });
  assert.equal((await save({ revision: 2 })).success, false);
  assert.deepEqual(await store.get(snapshot), before);
  const events = await store.list('tuitionAssigneeHistory');
  assert.equal(events.length, 2);
  assert.equal(events[0].actorUid, 'editor');
  assert.deepEqual(events.find(e => e.revision === 2).previousUids, ['u1', 'u2']);
});

test('tuition assignees respect ambiguous names, linked students and account changes at commit', async () => {
  const input = { monthName: '26-12s', studentName: '동명', studentId: 's1', revision: 0, uids: ['u1'] };
  const store = memoryStore({
    ['tuitionMonthSnapshots/' + snapshotId(input.monthName)]: { rows: [{ studentName: '동명' }] },
    'students/s1': { name: '동명', active: true }, 'students/s2': { name: '동명', active: true },
    'users/u1': { role: 'TEACHER' }
  });
  const api = createTuitionHandlers({ store, loadStaffDirectory: async () => [{ uid: 'u1', role: 'STAFF', name: '직원' }] });
  assert.equal((await api.getTuitionAssignees(input)).rows[0].studentId, '');
  assert.match((await api.saveTuitionAssignees(input)).message, /학생 연결/);
  await store.transaction([], () => ({ writes: { 'tuitionIdentityLinks/link': { studentName: '동명', studentId: 's1' } } }));
  assert.equal((await api.getTuitionAssignees(input)).rows[0].studentId, 's1');
  assert.match((await api.saveTuitionAssignees(input)).message, /데스크 직원/);
  assert.deepEqual(await store.list('tuitionStudentAssignees'), []);
});

test('batch assignees add, replace, remove and clear across a selection in one transaction per edit', async () => {
  const staff = ['a','b','c'].map(uid => ({uid, name:'직원' + uid, role:'STAFF', status:'ACTIVE'}));
  const store = memoryStore({
    ...Object.fromEntries(staff.map(u => ['users/' + u.uid, u])),
    'students/p1': {name:'학생가', active:true},
    'students/p2': {name:'학생나', active:true},
    'students/p3': {name:'학생다', active:true},
    'tuitionStudentAssignees/p1': {studentId:'p1', uids:['a','left'], revision:1},
    'tuitionStudentAssignees/p3': {studentId:'p3', uids:['c'], revision:3}
  });
  const api = createTuitionHandlers({store, loadStaffDirectory:async () => staff});
  const targets = [{studentName:'학생가', studentId:'p1', revision:1}, {studentName:'학생나', studentId:'p2', revision:0}];
  const save = async (mode, uids) => {
    const result = await api.batchUpdateTuitionAssignees({monthName:'26-12s', targets, mode, uids}, {uid:'tester'});
    assert.equal(result.success, true, result.message);
    for (const row of result.changes) targets.find(t => t.studentId === row.studentId).revision = row.revision;
    return result.changes.map(r => r.uids);
  };
  assert.deepEqual(await save('add', ['a','b','a']), [['a','b','left'], ['a','b']]);
  assert.equal(store.transactionCount(), 1);
  assert.deepEqual(await save('add', ['a']), []);
  assert.deepEqual(await save('remove', ['left']), [['a','b']]);
  assert.deepEqual(await save('replace', ['c','b']), [['b','c'], ['b','c']]);
  assert.deepEqual(await save('remove', ['c']), [['b'], ['b']]);
  assert.deepEqual(await save('clear', []), [[], []]);
  assert.deepEqual(await store.get('tuitionStudentAssignees/p3'), {studentId:'p3', uids:['c'], revision:3});
  const history = await store.list('tuitionAssigneeHistory');
  assert.equal(history.length, 9);
  assert.equal(new Set(history.map(r => r.batchId)).size, 5);
  assert.ok(history.every(h => h.actorUid === 'tester'));
  const nextMonth = await api.getTuitionAssignees({monthName:'27-01s'});
  assert.deepEqual(nextMonth.rows.find(r => r.studentId === 'p1').uids, []);
});

test('batch assignees reject a late conflict, ambiguous targets and invalid modes without partial writes', async () => {
  const staff = {uid:'a', name:'가', role:'STAFF', status:'ACTIVE'};
  const store = memoryStore({
    'students/s1': {name:'가', active:true}, 'students/s2': {name:'나', active:true},
    'users/a': staff, 'tuitionStudentAssignees/s2': {studentId:'s2', uids:['z'], revision:3}
  });
  const before = store.dump();
  const api = createTuitionHandlers({store, loadStaffDirectory:async () => [staff]});
  const a = {studentName:'가', studentId:'s1', revision:0}, b = {studentName:'나', studentId:'s2', revision:3};
  const save = changes => api.batchUpdateTuitionAssignees({monthName:'26-11s', mode:'replace', uids:['a'], targets:[a,b], ...changes});
  assert.equal((await save({targets:[a,{...b,revision:2}]})).stale, true);
  for (const change of [
    {targets:[a,a]}, {targets:[a,{...b,studentName:'가'}]}, {targets:[]}, {targets:[null]},
    {mode:'unknown'}, {uids:[]}, {mode:'clear',uids:['a']}, {mode:'remove',uids:[]},
    {mode:'add',uids:['invalid']}, {uids:['a/other']}, {uids:['a','missing']}
  ]) assert.equal((await save(change)).success, false);
  assert.deepEqual(store.dump(), before);
});

test('batch assignment resolves the directory once for a hundred students and skips unchanged rows', async () => {
  const targets = Array.from({length:100}, (_,i) => ({ studentId:'p'+i, studentName:'학생'+i, revision:0 }));
  const staff = {uid:'staff',name:'직원',role:'DESK'};
  const store = memoryStore({
    'users/staff':staff,
    ...Object.fromEntries(targets.map(t => ['students/' + t.studentId, {name:t.studentName, active:true}]))
  });
  let reads = 0;
  const api = createTuitionHandlers({store,loadStaffDirectory:async () => {reads++; return [staff];}});
  const result = await api.batchUpdateTuitionAssignees({monthName:'26-12s',mode:'add',uids:['staff'],targets});
  assert.equal(result.changes.length,100);
  assert.equal(reads,1);
  assert.equal(store.transactionCount(),1);
  assert.equal((await store.list('tuitionAssigneeHistory')).length,100);
});

test('invalid currency and calendar values never mutate the payment ledger or its indexes', async () => {
  const seed = tuitionSeed();
  const store = memoryStore(seed.documents);
  const handlers = createTuitionHandlers({store});
  const before = store.dump();
  for (const [i, patch] of [
    {amount:'32,00'}, {amount:1500.65}, {amount:'1e5'}, {amount:Number.MAX_SAFE_INTEGER + 1},
    {paidAt:'2026-02-29'}, {paidAt:'9/31'}, {dueDate:'2026-06-01'}, {dueDate:'26-07-32'}
  ].entries()) {
    const proposed = { ...seed.payment, ...patch };
    const append = await handlers.appendTuitionPaymentEntry({...proposed, monthName:seed.month, clientRequestId:'invalid-append-'+i});
    const edit = await handlers.updateTuitionPaymentEntry({payment:seed.payment, updatedPayment:proposed, reason:'오입력',
      monthName:seed.month, clientRequestId:'invalid-edit-'+i});
    assert.equal(append.success,false,JSON.stringify(patch));
    assert.equal(edit.success,false,JSON.stringify(patch));
  }
  assert.deepEqual(store.dump(),before);
});

test('a later full refund, partial refund or removal of a receipt recalculates the displayed billing status', async () => {
  for (const action of ['refund','partial','remove','credit']) {
    const seed = tuitionSeed();
    const key = 'tuitionMonthSnapshots/tm_26-07s';
    if(action==='credit') seed.documents[key].rows[0].unpaidStatus='이월금';
    const store = memoryStore(seed.documents);
    const handlers = createTuitionHandlers({store,now:()=>new Date('2026-08-05T01:00:00Z')});
    const actor = {uid:'qa',name:'검증'};
    const request = {monthName:seed.month,clientRequestId:'qa-request-'+action};
    const result = action==='remove'
      ? await handlers.deleteTuitionPaymentEntry({...request,payment:seed.payment,reason:'중복 확인'},actor)
      : await handlers.appendTuitionPaymentEntry({...request,studentName:seed.payment.studentName,amount:action==='partial'?20000:100000,
          itemName:'환불금액',issueMemo:'변경 확인',dueDate:'2026-07-01',paidAt:'2026-08-04',paymentType:'현금',business:'반포'},actor);
    assert.equal(result.success,true,result.message);
    const [row]=store.dump()[key].rows;
    assert.equal(row.guideAmount,100000);
    assert.equal(row.collectedAmount,action==='partial'?80000:0);
    assert.equal(row.outstandingAmount,action==='partial'?20000:100000);
    assert.equal(row.unpaidStatus,action==='credit'?'이월금':action==='partial'?'일부완료':'확인필요');
  }
});

test('rollover uses current status and verified Intranet opening, preserves receipts, older rows, unresolved balances and unrelated names', async () => {
  const seed=tuitionSeed(), month='27-01s', prior='26-12s', docs=seed.documents;
  const statuses=['PAUSED','STOPPED','GRADUATED','일시 정지','졸업','중지','ACTIVE','RETURNING','PAUSED','STOPPED','PAUSED','PAUSED','PAUSED','PAUSED','ACTIVE','ACTIVE'];
  const rows=statuses.map((status,i)=>{
    const id='s'+i, name=i===11||i===12?'동명이인':'예시'+i;
    docs['students/'+id]={name,status,active:i===0||i===6,updatedAt:'2026-12-25T07:00:00Z'};
    return {studentName:name,studentId:id,masterRegistrationStatus:'ACTIVE',unpaidStatus:'안내이전',guideAmount:0,collectedAmount:0};
  });
  docs['students/s9'].statusChangedAt='2026-12-31T15:01:00Z';
  docs['students/s14'].graduation={automatic:true,year:2026,stage:'HIDDEN',hidden:true};
  docs['students/s15'].graduation={automatic:true,year:2026,stage:'RETAINED',hidden:false};
  rows[15].hiddenFromTuition=true;
  docs['tuitionIdentityLinks/conflict']={studentId:'s6',studentName:rows[10].studentName};
  rows[11].studentId='';
  rows.splice(12,1);
  const payment={...seed.payment,requestId:'separate-receipt',studentName:'예시0',sourceMonth:month,sourceDueMonth:month,originMonth:month};
  for (const m of [month,prior]) {
    docs['tuitionMonthIndex/tmi_'+m]={monthName:m};
    docs['tuitionMonthSnapshots/'+snapshotId(m)]={success:true,selectedMonth:m,rows:clone(rows),payments:[payment],allPayments:[payment]};
  }
  const store=memoryStore(docs), before=store.dump();
  const balances=new Map(statuses.map((_,i)=>['s'+i,0]));
  balances.set('s1',1); balances.set('s2',85000); balances.set('s3',-250); balances.set('s8',null); balances.delete('s13');
  store.readRosterBalances=async ({monthName})=>({openings:monthName===month?balances:new Map(),settled:new Map()});
  const api=createTuitionHandlers({store,now:()=>new Date('2026-12-29T07:30Z')});
  const summary=await api.getTuitionMonthSummary({monthName:month});
  assert.equal(summary.success,true,summary.message);
  const names=summary.rows.map(row=>row.studentName);
  for (const i of [0,3,4,5,14]) assert.ok(!names.includes('예시'+i),i);
  for (const i of [1,2,6,7,8,9,10,13,15]) assert.ok(names.includes('예시'+i),i);
  assert.ok(names.includes('동명이인'));
  assert.equal(summary.rows.find(r=>r.studentId==='s15').hiddenFromTuition,false);
  assert.equal(summary.kpi.totalStudents,names.length);
  assert.ok(summary.payments.some(p=>p.studentName==='예시0'));
  assert.ok(summary.allPayments.some(p=>p.studentName==='예시0'));
  assert.ok((await api.getTuitionBootstrapData()).summary.rows.some(r=>r.studentId==='s0'));
  assert.equal((await api.getTuitionMonthSummary({monthName:month,keyword:'예시0'})).rows.length,0);
  balances.set('s0',500);
  assert.ok((await api.getTuitionMonthSummary({monthName:month,forceRefresh:true})).rows.some(r=>r.studentId==='s0'));
  assert.deepEqual(store.dump(),before);
});

test('new month includes only verified positive inactive carryovers and dynamically drops settled balances',async()=>{
  const docs=tuitionSeed().documents;
  for(const [id,status] of [['a','PAUSED'],['b','STOPPED'],['c','GRADUATED'],['d','ACTIVE']]) {
    docs['students/'+id]={name:'표본'+id,status,updatedAt:'2026-12-22T08:00Z'};
  }
  const store=memoryStore(docs),balances=new Map([['a',0],['b',12500],['c',0]]);
  store.readRosterBalances=async()=>({openings:balances,settled:new Map()});
  const api=createTuitionHandlers({store,now:()=>new Date('2026-12-29T02:00Z')});
  const monthName='27-01s';
  const made=await api.createTuitionMonth({monthName,clientRequestId:'create-new-year'});
  assert.equal(made.success,true,made.message);
  assert.deepEqual(made.rows.map(r=>r.studentId),['b','d']);
  balances.set('b',0); balances.set('c',200);
  const next=await api.getTuitionMonthSummary({monthName});
  assert.deepEqual(next.rows.map(r=>r.studentId).sort(),['c','d']);
  assert.equal(store.transactionCount(),1);
});
