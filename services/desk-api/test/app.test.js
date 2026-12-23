import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';

const config = {
  environment: 'test',
  allowedOrigins: ['https://sedubanpo.github.io']
};

function testApp(overrides = {}) {
  return createApp({
    config,
    verifyIdToken: async token => ({
      uid: 'staff-1',
      email: 'staff@example.com',
      name: '테스트 근무자',
      token
    }),
    loadAccount: async () => ({
      account: { role: 'STAFF', status: 'ACTIVE', name: '테스트 근무자', loginId: '01012345678', staffPosition: '대리' },
      access: {
        apps: { deskPortal: true, sLms: true },
        permissions: { canManageSchedules: true, canManageAccounts: false }
      }
    }),
    payrollAccess: {
      verifyPin: (_key, pin) => ({ ok: pin === '030606', lockedUntil: 0 }),
      issue: uid => ({ token: `unlock-${uid}`, expiresAt: Date.now() + 1800000 }),
      verify: (uid, token) => token === `unlock-${uid}`
    },
    ...overrides
  });
}

test('health endpoint is public and does not expose framework headers', async () => {
  const response = await request(testApp()).get('/health').expect(200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.service, 'desk-portal-api');
  assert.equal(response.headers['x-powered-by'], undefined);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.ok(response.headers['x-request-id']);
});

test('allowed origin receives CORS headers and preflight succeeds', async () => {
  const response = await request(testApp())
    .options('/v1/me')
    .set('origin', 'https://sedubanpo.github.io')
    .expect(204);
  assert.equal(response.headers['access-control-allow-origin'], 'https://sedubanpo.github.io');
  assert.match(response.headers['access-control-allow-headers'], /authorization/);
});

test('unknown browser origin is rejected', async () => {
  const response = await request(testApp())
    .get('/health')
    .set('origin', 'https://example.com')
    .expect(403);
  assert.equal(response.body.error.code, 'origin_not_allowed');
});

test('me requires a Firebase bearer token', async () => {
  const response = await request(testApp()).get('/v1/me').expect(401);
  assert.equal(response.body.error.code, 'authentication_required');
});

test('me returns the normalized staff identity', async () => {
  const response = await request(testApp())
    .get('/v1/me')
    .set('authorization', 'Bearer valid-token')
    .expect(200);
  assert.deepEqual(response.body.user, {
    uid: 'staff-1',
    email: 'staff@example.com',
    loginId: '01012345678',
    name: '테스트 근무자',
    nickname: '테스트 근무자',
    role: 'STAFF',
    status: 'ACTIVE',
    staffPosition: '대리',
    apps: { deskPortal: true, sLms: true },
    permissions: { canManageSchedules: true, canManageAccounts: false, canManagePayrollRates:false }
  });
});

test('invalid tokens are rejected without leaking verifier errors', async () => {
  const app = testApp({ verifyIdToken: async () => { throw new Error('private verifier detail'); } });
  const response = await request(app)
    .get('/v1/me')
    .set('authorization', 'Bearer invalid-token')
    .expect(401);
  assert.equal(response.body.error.code, 'invalid_id_token');
  assert.doesNotMatch(JSON.stringify(response.body), /private verifier detail/);
});

test('missing, inactive, and non-staff accounts are denied', async t => {
  const cases = [
    [null, 'account_not_registered'],
    [{ role: 'STAFF', status: 'DISABLED' }, 'account_inactive'],
    [{ role: 'STUDENT', status: 'ACTIVE' }, 'staff_access_required']
  ];

  for (const [account, expectedCode] of cases) {
    await t.test(expectedCode, async () => {
      const app = testApp({ loadAccount: async () => ({ account, access: null }) });
      const response = await request(app)
        .get('/v1/me')
        .set('authorization', 'Bearer valid-token')
        .expect(403);
      assert.equal(response.body.error.code, expectedCode);
    });
  }
});

test('an active instructor without deskPortal app access is denied', async () => {
  const app = testApp({
    loadAccount: async () => ({
      account: { role: 'INSTRUCTOR', status: 'ACTIVE' },
      access: { apps: { deskPortal: false, teacherPortal: true } }
    })
  });
  const response = await request(app)
    .get('/v1/me')
    .set('authorization', 'Bearer valid-token')
    .expect(403);
  assert.equal(response.body.error.code, 'desk_portal_access_required');
});

test('account lookup failures become a generic service error', async () => {
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    const app = testApp({ loadAccount: async () => { throw new Error('database internals'); } });
    const response = await request(app)
      .get('/v1/me')
      .set('authorization', 'Bearer valid-token')
      .expect(503);
    assert.equal(response.body.error.code, 'account_lookup_unavailable');
    assert.doesNotMatch(JSON.stringify(response.body), /database internals/);
  } finally {
    console.error = originalConsoleError;
  }
});

test('migration contract reports the Turn 5 production cutover', async () => {
  const response = await request(testApp())
    .get('/v1/migration')
    .set('authorization', 'Bearer valid-token')
    .expect(200);
  assert.equal(response.body.migration.phase, 5);
  assert.equal(response.body.migration.migratedBusinessMethods, 45);
  assert.deepEqual(response.body.migration.migratedDomains, ['schedule', 'dailyJournal', 'supplies', 'recruiting', 'tuition', 'payroll', 'googleWorkspace']);
  assert.equal(response.body.migration.productionTrafficSwitched, true);
  assert.deepEqual(response.body.migration.maintenanceOnlyLegacyMethods, [
    'backfillTuitionMonthSnapshots',
    'backfillTuitionPaymentsToFirestore',
    'backfillTuitionFollowupsToFirestore',
    'backfillTuitionMonthChargesToFirestore',
    'completeTuitionFirestoreMigration'
  ]);
  assert.ok(response.body.migration.legacyMethods > 0);
});

test('desk route authenticates, dispatches reads, and carries write idempotency context', async () => {
  const contexts = [];
  const app = testApp({
    deskHandlers: {
      getDeskSuppliesData: async () => ({ success: true, data: { consumables: [] } }),
      saveDeskSupplyPurchaseState: async payload => ({ success: true, payload })
    },
    runIdempotent: async (context, operation) => {
      contexts.push(context);
      return operation();
    }
  });
  const read = await request(app).post('/v1/desk/getDeskSuppliesData').set('authorization', 'Bearer valid-token').send({ payload: {} }).expect(200);
  assert.equal(read.body.success, true);
  assert.equal(contexts.length, 0);

  const write = await request(app).post('/v1/desk/saveDeskSupplyPurchaseState')
    .set('authorization', 'Bearer valid-token').set('x-idempotency-key', 'write-1')
    .send({ payload: { purchaseRequestNote: 'test' } }).expect(200);
  assert.equal(write.body.payload.purchaseRequestNote, 'test');
  assert.deepEqual({ uid: contexts[0].uid, method: contexts[0].method, key: contexts[0].key }, {
    uid: 'staff-1', method: 'saveDeskSupplyPurchaseState', key: 'write-1'
  });
  assert.match(contexts[0].requestFingerprint, /^[a-f0-9]{64}$/);
});

test('schedule writes require admin or explicit schedule permission', async () => {
  const handler = async () => ({ success: true });
  const denied = testApp({
    loadAccount: async () => ({ account: { role: 'STAFF', status: 'ACTIVE', name: '조회 계정' }, access: { apps: { deskPortal: true }, permissions: {} } }),
    deskHandlers: { saveDeskScheduleEntry: handler }
  });
  const deniedResponse = await request(denied).post('/v1/desk/saveDeskScheduleEntry')
    .set('authorization', 'Bearer valid-token').set('x-idempotency-key', 'schedule-denied')
    .send({ payload: {} }).expect(403);
  assert.equal(deniedResponse.body.error.code, 'schedule_access_required');

  const allowed = testApp({ deskHandlers: { saveDeskScheduleEntry: handler } });
  const allowedResponse = await request(allowed).post('/v1/desk/saveDeskScheduleEntry')
    .set('authorization', 'Bearer valid-token').set('x-idempotency-key', 'schedule-allowed')
    .send({ payload: {} }).expect(200);
  assert.equal(allowedResponse.body.success, true);
});

test('only administrators can decide attendance correction requests', async () => {
  const staff = testApp({ deskHandlers: { saveDeskAttendanceCorrectionDecision: async () => ({ success: true }) } });
  const response = await request(staff).post('/v1/desk/saveDeskAttendanceCorrectionDecision')
    .set('authorization', 'Bearer valid-token').set('x-idempotency-key', 'attendance-decision')
    .send({ payload: {} }).expect(403);
  assert.equal(response.body.error.code, 'attendance_admin_required');
});

test('unmigrated maintenance methods are rejected before dispatch', async () => {
  const response = await request(testApp())
    .post('/v1/desk/backfillTuitionMonthSnapshots')
    .set('authorization', 'Bearer valid-token')
    .send({ payload: { dateKey: '2026-07-15' } })
    .expect(404);
  assert.equal(response.body.error.code, 'desk_method_not_found');
});

test('payroll methods require admin or explicit payroll permission', async () => {
  const denied = testApp({ deskHandlers: { getPayrollSettings: async () => ({ success: true }) } });
  const deniedResponse = await request(denied).post('/v1/desk/getPayrollSettings')
    .set('authorization', 'Bearer valid-token').send({ payload: {} }).expect(403);
  assert.equal(deniedResponse.body.error.code, 'payroll_access_required');

  const allowed = testApp({
    loadAccount: async () => ({
      account: { role: 'STAFF', status: 'ACTIVE', name: '급여 담당자' },
      access: { apps: { deskPortal: true }, permissions: { canManagePayroll: true } }
    }),
    deskHandlers: { getPayrollSettings: async (_payload, identity) => ({ success: true, role: identity.role }) }
  });
  const allowedResponse = await request(allowed).post('/v1/desk/getPayrollSettings')
    .set('authorization', 'Bearer valid-token').set('x-payroll-unlock-token', 'unlock-staff-1').send({ payload: {} }).expect(403);
  assert.equal(allowedResponse.body.error.code, 'payroll_rate_access_required');
});

test('payroll unlock requires permission and a valid six-digit PIN', async () => {
  const denied = await request(testApp()).post('/v1/payroll/unlock')
    .set('authorization', 'Bearer valid-token').send({ pin: '030606' }).expect(403);
  assert.equal(denied.body.error.code, 'payroll_access_required');

  const allowedApp = testApp({
    loadAccount: async () => ({
      account: { role: 'STAFF', status: 'ACTIVE', name: '급여 담당자' },
      access: { apps: { deskPortal: true }, permissions: { canManagePayroll: true } }
    })
  });
  const invalid = await request(allowedApp).post('/v1/payroll/unlock')
    .set('authorization', 'Bearer valid-token').send({ pin: '111111' }).expect(401);
  assert.equal(invalid.body.error.code, 'payroll_pin_invalid');

  const valid = await request(allowedApp).post('/v1/payroll/unlock')
    .set('authorization', 'Bearer valid-token').send({ pin: '030606' }).expect(200);
  assert.equal(valid.body.unlockToken, 'unlock-staff-1');
});

test('payroll methods reject missing or invalid unlock tokens', async () => {
  const app = testApp({
    loadAccount: async () => ({
      account: { role: 'ADMIN', status: 'ACTIVE', name: '관리자' },
      access: { apps: { deskPortal: true }, permissions: {} }
    }),
    deskHandlers: { getPayrollSettings: async () => ({ success: true }) }
  });
  const missing = await request(app).post('/v1/desk/getPayrollSettings')
    .set('authorization', 'Bearer valid-token').send({ payload: {} }).expect(401);
  assert.equal(missing.body.error.code, 'payroll_unlock_required');
});

test('tuition writes dispatch with staff identity and idempotency context', async () => {
  const contexts = [];
  const identities = [];
  const app = testApp({
    deskHandlers: {
      appendTuitionPaymentEntry: async (payload, identity) => {
        identities.push(identity);
        return { success: true, payload };
      }
    },
    runIdempotent: async (context, operation) => {
      contexts.push(context);
      return operation();
    }
  });
  const response = await request(app).post('/v1/desk/appendTuitionPaymentEntry')
    .set('authorization', 'Bearer valid-token').set('x-idempotency-key', 'append:request-1')
    .send({ payload: { clientRequestId: 'request-1', studentName: '김재희' } }).expect(200);
  assert.equal(response.body.success, true);
  assert.equal(identities[0].uid, 'staff-1');
  assert.deepEqual({ uid: contexts[0].uid, method: contexts[0].method, key: contexts[0].key }, {
    uid: 'staff-1', method: 'appendTuitionPaymentEntry', key: 'append:request-1'
  });
  assert.match(contexts[0].requestFingerprint, /^[a-f0-9]{64}$/);
});

test('payment-link imports require staff authentication and enter write idempotency middleware',async() => {
  const contexts=[];
  const app=testApp({deskHandlers:{importTuitionPaymentLink:async(payload,identity)=>({success:true,actor:identity.uid})},runIdempotent:async(context,operation)=>{contexts.push(context);return operation();}});
  await request(app).post('/v1/desk/importTuitionPaymentLink').send({}).expect(401);
  const response=await request(app).post('/v1/desk/importTuitionPaymentLink').set('authorization','Bearer valid-token').set('x-idempotency-key','import:qa').send({payload:{clientRequestId:'qa'}}).expect(200);
  assert.equal(response.body.actor,'staff-1');
  assert.equal(contexts[0].method,'importTuitionPaymentLink');
  assert.equal(contexts[0].key,'import:qa');
});

test('personal task history uses authenticated desk route and server identity', async () => {
  let actor;
  const app=testApp({deskHandlers:{getDeskDailyJournalTaskHistory:async(_payload,identity)=>{actor=identity;return {success:true,history:[]};}}});
  await request(app).post('/v1/desk/getDeskDailyJournalTaskHistory').send({payload:{}}).expect(401);
  const res=await request(app).post('/v1/desk/getDeskDailyJournalTaskHistory').set('authorization','Bearer valid-token').send({payload:{uid:'forged',role:'ADMIN'}}).expect(200);
  assert.equal(res.body.success,true);assert.equal(actor.uid,'staff-1');assert.equal(actor.role,'STAFF');
});

test('monthly workbook export requires payroll permission and an unlock token', async () => {
  const deskHandlers={getPayrollWorkbookExport:async()=>({success:true,base64:'test'})};
  await request(testApp({deskHandlers})).post('/v1/desk/getPayrollWorkbookExport').set('authorization','Bearer valid-token').send({payload:{monthName:'26-09'}}).expect(403);
  const app=testApp({deskHandlers,loadAccount:async()=>({account:{role:'ADMIN',status:'ACTIVE'},access:{apps:{deskPortal:true},permissions:{}}})});
  await request(app).post('/v1/desk/getPayrollWorkbookExport').set('authorization','Bearer valid-token').send({payload:{monthName:'26-09'}}).expect(401);
  await request(app).post('/v1/desk/getPayrollWorkbookExport').set('authorization','Bearer valid-token').set('x-payroll-unlock-token','unlock-staff-1').send({payload:{monthName:'26-09'}}).expect(200);
});

test('tuition assignee routes require a desk session and only writes enter the idempotency guard', async () => {
  const calls = [];
  const app = testApp({
    deskHandlers: {
      getTuitionAssignees: async () => ({ success: true, rows: [], staff: [] }),
      batchUpdateTuitionAssignees: async (_, identity) => ({ success: true, actor: identity.uid }),
      saveTuitionAssignees: async (_, identity) => ({ success: true, actor: identity.uid })
    },
    runIdempotent: async (context, execute) => { calls.push(context); return execute(); }
  });
  for (const method of ['getTuitionAssignees', 'saveTuitionAssignees', 'batchUpdateTuitionAssignees']) {
    await request(app).post('/v1/desk/' + method).send({}).expect(401);
  }
  await request(app).post('/v1/desk/getTuitionAssignees')
    .set('authorization', 'Bearer valid-token').send({ payload: { monthName: '26-12s' } }).expect(200);
  const result = await request(app).post('/v1/desk/saveTuitionAssignees')
    .set('authorization', 'Bearer valid-token').set('x-idempotency-key', 'assignees:qa')
    .send({ payload: { actor: 'spoof', uids: ['u1', 'u2'] } }).expect(200);
  assert.equal(result.body.actor, 'staff-1');
  const batch = await request(app).post('/v1/desk/batchUpdateTuitionAssignees')
    .set('authorization', 'Bearer valid-token').set('x-idempotency-key', 'batch:qa')
    .send({ payload: { actor: 'spoof', uids: ['u1'] } }).expect(200);
  assert.equal(batch.body.actor, 'staff-1');
  assert.deepEqual(calls.map(c => [c.method, c.key]), [
    ['saveTuitionAssignees', 'assignees:qa'], ['batchUpdateTuitionAssignees', 'batch:qa']
  ]);
});
