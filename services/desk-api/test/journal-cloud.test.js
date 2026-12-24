import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getDatabase } from 'firebase-admin/database';
import { getFirestore } from 'firebase-admin/firestore';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createIdempotencyExecutor } from '../src/idempotency.js';
import { createDeskHandlers } from '../src/desk/handlers.js';
import { createDeskStore } from '../src/desk/store.js';

const dateKey = '2026-12-20';
const person = { uid: 'author-a', role: 'STAFF', name: '김하늘' };
const other = { uid: 'author-b', role: 'STAFF', name: '이보라' };
const admin = { uid: 'author-c', role: 'ADMIN', name: '관리자' };
const values = { text: '  방문 상담\n다시 확인  ', duration: '17', mode: 'record', category: '상담', manual: true, highlight: true };
const row = { id: 'memo_draft1', dateKey, worker: person.name, text: '상담 내용', category: '상담',
  durationMinutes: 12, highlight: true, mode: 'record', clientOrder: 384, createdAt: dateKey+'T13:45:00' };
const initial = { draftId: 'draft1', revision: 'v1', scope: { date: dateKey, worker: person.name, memoId: '' }, values };
const revise = (id, text) => ({ ...initial, revision: id, values: { ...values, text } });
const post = (api, draft = initial, expectedRevision = null, who = person) => api.saveDeskJournalDraft({ draft, expectedRevision }, who);
const active = async (api, who = person) => (await api.getDeskJournalDrafts({ uid: person.uid }, who)).drafts;
const history = async (api, who = person) => (await api.getDeskDailyJournalMemoHistory({ dateKey }, who)).events;
const draftHistory = async (api, who = person) => (await api.getDeskJournalDraftHistory({ dateKey }, who)).events;
const restore = (api, event, who = person) => api.restoreDeskDailyJournalMemo({ dateKey, id: event.memoId, eventId: event.id,
  expectedHead: event.head, expectedVersion: event.expectedVersion, text: '무시할 입력' }, who);
const save = (api, memo, prev = null, extra = {}) => api.saveDeskDailyJournalMemo({ dateKey, memo,
  expectedVersions: [prev && JSON.stringify(prev)], ...extra }, person);

function setup() {
  const data = {};
  const read = path => structuredClone(path.split('/').reduce((o, key) => o?.[key], data) ?? null);
  const store = { get: async path => read(path), transaction: async (path, update) => {
    const parts = path.split('/'), key = parts.pop();
    const parent = parts.reduce((node, key) => node[key] ||= {}, data);
    // Exercise the cold-cache callback too.
    update(null);
    parent[key] = structuredClone(update(read(path)));
    return read(path);
  }};
  let stamp = Date.parse(dateKey);
  return { api: createDeskHandlers({ store, now: () => new Date(++stamp).toISOString() }), data };
}

test('drafts follow the verified UID across PCs, never another worker or another admin', async () => {
  const { api } = setup();
  assert.equal((await post(api)).success, true);
  assert.deepEqual((await active(api))[0].values, values);
  assert.deepEqual(await active(api, other), []);
  assert.deepEqual(await active(api, admin), []);
  assert.deepEqual(await active(api, { ...person, uid: 'similar' }), []);
  for (const scope of [{worker:other.name}, {author:other.uid}, {date:'2026-02-31'}, {memoId:'x/child'}]) {
    assert.equal((await post(api, {...initial, scope:{...initial.scope, ...scope}}, 'v1')).success, false);
  }
  for (const draftId of ['../memos','a.b','__proto__','constructor']) assert.equal((await post(api, {...initial,draftId})).success,false);
  assert.equal((await post(api, initial, null, admin)).success,true);
  assert.equal((await active(api, admin))[0].scope.author,admin.uid);
  assert.deepEqual((await api.getDeskDailyJournalData({dateKey})).memos,[]);
  await assert.rejects(api.getDeskJournalDrafts({},{}),/로그인/);
});

test('two PC edits, delayed retry, stale discard and recovery of private autosaves keep independent copies', async () => {
  const { api } = setup();
  await post(api);
  const first = revise('v2','먼저 변경한 내용');
  const second = revise('v3','다른 창에서 작성');
  assert.equal((await post(api,first,'v1')).success,true);
  assert.equal((await post(api,first,'v1')).success,true);
  assert.equal((await post(api,second,'v1')).draftConflict,true);
  assert.equal((await api.deleteDeskJournalDraft({draft:initial,expectedRevision:'v1'},person)).draftConflict,true);
  assert.equal((await active(api))[0].values.text,first.values.text);
  const del = {draft:first,expectedRevision:'v2'};
  assert.equal((await api.deleteDeskJournalDraft(del,person)).success,true);
  assert.equal((await api.deleteDeskJournalDraft(del,person)).success,true);
  assert.equal((await post(api,first,'v1')).retired,true);
  assert.deepEqual(await active(api),[]);
  const events = await draftHistory(api);
  assert.deepEqual(events.map(e=>e.action),['delete','edit']);
  assert.deepEqual(await draftHistory(api,admin),[]);
  assert.equal((await api.restoreDeskJournalDraft({dateKey,eventId:events[0].id},other)).success,false);
  for (const event of events) assert.equal((await api.restoreDeskJournalDraft({dateKey,eventId:event.id},person)).success,true);
  const copies = await active(api);
  assert.deepEqual(copies.map(c=>c.values),[values,first.values]);
  assert.notEqual(copies[0].draftId,copies[1].draftId);
});

test('published drafts retire exactly the submitted version, including a save arriving after Enter', async () => {
  for (const order of ['before','after','newer']) {
    const {api} = setup();
    if (order !== 'after') await post(api);
    if (order === 'newer') await post(api,revise('v2','타 PC 작업'),'v1');
    const extra = { draftRefs:[{draftId:'draft1',revision:'v1'}] };
    const saved = await save(api,row,null,extra);
    assert.equal(saved.success,true);
    assert.equal((await save(api,saved.memo,null,extra)).success,true);
    if (order === 'after') assert.equal((await post(api)).retired,true);
    assert.deepEqual((await active(api)).map(d=>d.values.text),order==='newer'?['타 PC 작업']:[]);
    assert.equal((await api.getDeskDailyJournalData({dateKey})).memos.length,1);
    assert.deepEqual(await history(api),[]);
  }
});

test('editing, deleting and restoring a legacy memo preserves its metadata, other day data and server audit identity', async () => {
  const { api, data } = setup();
  const legacy = { ...row, source:'mini-office', startedAt:row.createdAt, completedAt:'2026-12-20T14:00:00',
    completedBy:'테스트',completedByUid:'worker',updatedAt:row.createdAt };
  const day = { tasks:{task:{title:'보존'}}, office:{seats:['one']}, memos:{[row.id]:legacy} };
  data.desk_portal={daily_journal:{[dateKey]:day}};
  const payload = {dateKey, memo:{...row,text:'수정',durationMinutes:40},actor:{name:'가짜'}};
  assert.equal((await api.saveDeskDailyJournalMemo(payload,other)).success,false);
  assert.equal((await api.saveDeskDailyJournalMemo({...payload,memo:{...row,worker:other.name}},other)).success,false);
  assert.equal((await api.deleteDeskDailyJournalMemo({dateKey,id:row.id},other)).success,false);
  assert.equal((await api.saveDeskDailyJournalMemo(payload,person)).success,true);
  assert.deepEqual(await history(api,other),[]);
  const [edit] = await history(api,admin);
  assert.equal(edit.actor,person.name);
  assert.equal(edit.current.text,'수정');
  assert.equal(edit.current.completedByUid,legacy.completedByUid);
  assert.equal(edit.snapshot.text,row.text);
  assert.equal((await restore(api,edit,other)).success,false);
  assert.equal((await api.deleteDeskDailyJournalMemo({dateKey,id:row.id,expectedVersion:edit.expectedVersion},person)).success,true);
  assert.equal((await restore(api,edit)).journalConflict,true);
  assert.equal((await save(api,row)).journalConflict,true);
  const [deletion, prior] = await history(api);
  assert.equal(deletion.current,null);
  assert.equal(deletion.snapshot.text,'수정');
  const recovered=await restore(api,prior);
  assert.equal(recovered.success,true);
  assert.equal((await restore(api,deletion)).journalConflict,true);
  const [memo]=(await api.getDeskDailyJournalData({dateKey})).memos;
  for (const [k,v] of Object.entries(legacy)) if(k!=='updatedAt') assert.equal(memo[k],v,k);
  assert.ok(memo.restoreId);
  assert.deepEqual((await history(api)).map(e=>e.action),['restore','delete','edit']);
  assert.deepEqual(data.desk_portal.daily_journal[dateKey].tasks,day.tasks);
  assert.deepEqual(data.desk_portal.daily_journal[dateKey].office,day.office);
});

async function race(a,b) {
  await post(a);
  const attempts=await Promise.all([post(a,revise('v2','변경 A'),'v1'),post(b,revise('v3','변경 B'),'v1')]);
  assert.equal(attempts.filter(r=>r.success).length,1);
  assert.equal(attempts.filter(r=>r.draftConflict).length,1);
  assert.equal((await active(b)).length,1);
  const { memo } = await save(a,row);
  assert.ok(memo);
  const updates=await Promise.all([save(a,{...memo,text:'수정 A'},memo),save(b,{...memo,text:'수정 B'},memo)]);
  assert.equal(updates.filter(r=>r.success).length,1);
  assert.equal(updates.filter(r=>r.journalConflict).length,1);
  const [event]=await history(b);
  assert.equal(event.snapshot.text,row.text);
  const reverted=await Promise.all([restore(a,event),restore(b,event)]);
  assert.equal(reverted.filter(r=>r.success).length,1);
  assert.equal(reverted.filter(r=>r.journalConflict).length,1);
  const changes=await history(a);
  assert.equal(changes.length,2);
  assert.equal(changes.find(c=>c.action==='restore').snapshot.text,event.current.text);
  assert.equal(changes[0].current.text,row.text);
}

test('exactly one concurrent replacement or restore commits per version', async () => {
  const {api}=setup();
  await race(api,api);
});

// Optional real transaction integration. Never use a live Firebase project.
const emulator = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
test('RTDB cold cache, competing devices and concurrent restoration', { skip: !emulator, timeout: 30000 }, async t => {
  assert.match(emulator,/^127\.0\.0\.1:\d+$/);
  const projectId = 'demo-journal-' + randomUUID().slice(0,8);
  const clients = ['a','b'].map(name => {
    const app=initializeApp({projectId,databaseURL:'https://'+projectId+'.firebaseio.com'},projectId+name);
    t.after(()=>deleteApp(app));
    return createDeskHandlers({store:createDeskStore(getDatabase(app))});
  });
  await race(...clients);
});

test('deleting before the next checkpoint keeps both the last server version and the latest typed text', async () => {
  const {api}=setup();
  await post(api);
  const newer=revise('v2','수정 후 즉시 삭제');
  const response=await api.deleteDeskJournalDraft({draft:newer,expectedRevision:initial.revision},person);
  assert.ok(response.success);
  assert.deepEqual((await draftHistory(api)).map(e=>e.draft.values.text).sort(),[values.text,newer.values.text].sort());
  assert.deepEqual(await active(api),[]);
});

test('private history is bounded, separate from the published changes, and date/worker filters use the work date', async () => {
  const {api}=setup();
  await post(api);
  for(let i=2;i<=55;i++) assert.ok((await post(api,revise('v'+i,'초안 '+i),'v'+(i-1))).success);
  const events=await draftHistory(api);
  assert.equal(events.length,50);
  assert.equal(events[0].draft.values.text,'초안 54');
  assert.deepEqual((await api.getDeskJournalDraftHistory({dateKey:'2026-12-21'},person)).events,[]);
  assert.deepEqual((await api.getDeskJournalDraftHistory({dateKey,worker:other.name},person)).events,[]);
  assert.deepEqual(await history(api),[]);
  assert.deepEqual(await active(api,other),[]);
  const saved=await save(api,row);
  assert.ok((await save(api,{...saved.memo,text:'바뀐 기록'},saved.memo)).success);
  assert.deepEqual((await api.getDeskDailyJournalMemoHistory({dateKey,worker:other.name},admin)).events,[]);
  assert.equal((await api.getDeskDailyJournalMemoHistory({dateKey,worker:person.name},admin)).events.length,1);
});

test('a write losing its cleanup response can retry without duplicating published edits',async()=>{
  const {api,data}=setup();
  const {memo}=await save(api,row);
  const draft={...initial,scope:{...initial.scope,memoId:memo.id},values:{...values,original:JSON.stringify(memo)}};
  await post(api,draft);
  const store={transaction:async(path,update)=>{
    if(path.includes('journal_drafts'))throw Error('draft cleanup interrupted');
    const day=data.desk_portal.daily_journal;
    day[dateKey]=update(day[dateKey]);
    return day[dateKey];
  }};
  const request={...memo,text:'수정 후 응답 유실'};
  const params={draftRefs:[{draftId:initial.draftId,revision:initial.revision}]};
  assert.equal((await save(createDeskHandlers({store}),request,memo,params)).success,false);
  assert.equal((await active(api)).length,1);
  assert.ok((await save(api,request,memo,params)).success);
  assert.equal((await active(api)).length,0);
  assert.equal((await history(api)).length,1);
});

const fsEmulator = process.env.FIRESTORE_EMULATOR_HOST;
test('authenticated HTTP draft/memo operations with real idempotency, isolation and retry receipts', {
  skip: !fsEmulator || !emulator, timeout:30000
}, async t=>{
  for (const addr of [fsEmulator,emulator]) assert.match(addr,/^127\.0\.0\.1:\d+$/);
  const projectId='demo-journal-'+randomUUID().slice(0,8);
  const firebase=initializeApp({projectId,databaseURL:'https://'+projectId+'.firebaseio.com'},projectId);
  t.after(()=>deleteApp(firebase));
  const firestore=getFirestore(firebase);
  const users=[person,other,admin];
  const app=createApp({
    config:{environment:'test',allowedOrigins:['https://sedubanpo.github.io']},
    payrollAccess:{verify:()=>false},
    verifyIdToken:async uid=>({uid}),
    loadAccount:async uid=>({account:{status:'ACTIVE',...users.find(u=>u.uid===uid)},access:{apps:{deskPortal:true}}}),
    deskHandlers:createDeskHandlers({store:createDeskStore(getDatabase(firebase))}),
    runIdempotent:createIdempotencyExecutor(firestore)
  });
  const call=(method,payload={},auth=person,key=randomUUID(),code=200)=>{
    const req=request(app).post('/v1/desk/'+method);
    if(auth)req.set('Authorization','Bearer '+auth.uid);
    if(key)req.set('x-idempotency-key',key);
    return req.send({payload}).expect(code).then(res=>res.body);
  };
  await call('getDeskJournalDrafts',{},null,null,401);
  const params={draft:initial,expectedRevision:null};
  await call('saveDeskJournalDraft',params,person,null,400);
  const first=await call('saveDeskJournalDraft',params,person,'draft');
  assert.ok(first.success);
  assert.deepEqual(await call('saveDeskJournalDraft',params,person,'draft'),first);
  await call('saveDeskJournalDraft',{...params,draft:revise('v2','다른 버전')},person,'draft',409);
  assert.deepEqual((await call('getDeskJournalDrafts',{uid:person.uid},admin)).drafts,[]);
  assert.equal((await call('getDeskJournalDrafts')).drafts[0].values.text,values.text);
  const receipts=await firestore.collection('deskApiIdempotency').get();
  assert.equal(receipts.size,1);
  assert.ok(!JSON.stringify(receipts.docs[0].data()).includes('방문 상담'));
  await call('deleteDeskJournalDraft',{draft:initial,expectedRevision:'v1'});
  const [gone]=(await call('getDeskJournalDraftHistory',{dateKey})).events;
  const copy=await call('restoreDeskJournalDraft',{dateKey,eventId:gone.id},person,'copy');
  assert.deepEqual(await call('restoreDeskJournalDraft',{dateKey,eventId:gone.id},person,'copy'),copy);
  assert.equal((await call('getDeskJournalDrafts')).drafts.length,1);
  const original=await call('saveDeskDailyJournalMemo',{dateKey,memo:row,expectedVersions:[null]});
  assert.ok(original.success);
  assert.ok((await call('deleteDeskDailyJournalMemo',{dateKey,id:row.id,expectedVersion:JSON.stringify(original.memo)})).success);
  const [entry]=(await call('getDeskDailyJournalMemoHistory',{dateKey})).events;
  const body={dateKey,id:row.id,eventId:entry.id,expectedHead:entry.head,expectedVersion:null};
  const recovered=await call('restoreDeskDailyJournalMemo',body,person,'restore');
  assert.equal(recovered.memo.text,row.text);
  assert.deepEqual(await call('restoreDeskDailyJournalMemo',body,person,'restore'),recovered);
  assert.equal((await call('getDeskDailyJournalMemoHistory',{dateKey})).events.length,2);
  assert.deepEqual((await call('getDeskDailyJournalMemoHistory',{dateKey},other)).events,[]);
});
