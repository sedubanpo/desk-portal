import assert from 'node:assert/strict';
import { test } from 'node:test';
import { breakRoster, createBreakHandlers, watchOfficeBreaks } from '../src/desk/breaks.js';

const dateKey = '2026-12-01';
const shift = (start, end) => ({ start, end });
const person = (uid, ...shifts) => ({ uid, name: '근무자'+uid, shifts });
const actor = uid => ({ uid, role: 'STAFF' });

function fixture() {
  const docs = new Map();
  function collection(path) {
    return {
      doc(id) { return { id, path: path+'/'+id, collection: sub => collection(path+'/'+id+'/'+sub) }; },
      get() { return { docs: [...docs].filter(([k]) => k.startsWith(path+'/')).map(([,v]) => ({data:()=>v})) }; }
    };
  }
  function getAll(...refs) {
    return refs.map(r=>({id:r.id,exists:docs.has(r.path),data:()=>structuredClone(docs.get(r.path))}));
  }
  let queue = Promise.resolve();
  const firestore = { collection, getAll, runTransaction(fn) {
    queue = queue.then(()=> fn({getAll, set:(r,v)=>docs.set(r.path,v), create:(r,v)=>{assert.ok(!docs.has(r.path));docs.set(r.path,v);}}));
    return queue;
  }};
  let day = dateKey;
  const handlers = createBreakHandlers({ firestore, managementUids:async()=>['manager-an','manager-hong'], now:()=>new Date(day+'T12:00:00+09:00'),
    roster:async()=>[person('a',shift('09:00','17:00')),person('b',shift('09:00','13:00')),
      person('c',shift('00:00','01:00'),shift('22:00','06:00')),person('d',shift('00:00','08:00'))] });
  let i=0;
  const add = (uid,start,end,id) => handlers.saveDeskBreak({action:'add',dateKey:day,start,end,clientRequestId:id||'test-reservation-'+(++i)},actor(uid));
  const cancel = (uid,slotId) => handlers.saveDeskBreak({action:'cancel',dateKey:day,slotId,clientRequestId:'test-cancel-slot-'+(++i)},actor(uid));
  return {handlers,add,cancel,read:()=>handlers.getDeskBreakDay({dateKey:day}),next:()=>{day='2026-12-02';}};
}

test('assigns threshold minutes from the union of scheduled shifts and excludes untimed entries',()=>{
  const rows=breakRoster([person('a',shift('09:00','12:59')),person('b',shift('09:00','13:00')),
    person('c',shift('09:00','13:30'),shift('13:00','16:59')),person('d',shift('09:00','13:00'),shift('14:00','18:00')),
    person('r',shift('',''))]);
  assert.deepEqual(rows.map(w=>w.allowance),[0,30,30,60]);
});

test('competing overlapping requests, adjacent slots, split allowance, replay and cancellation history',async()=>{
  const f=fixture(), id='test-reservation-fixed';
  const [one,two]=await Promise.all([f.add('a',600,625,id),f.add('b',610,620)]);
  assert.equal(one.success,true);assert.equal(two.success,true);
  assert.match((await f.add('a',610,620)).message,/겹칩니다/);
  assert.equal((await f.add('a',600,625,id)).success,true);
  assert.match((await f.add('a',599,625,id)).message,/사용된/);
  assert.equal((await f.add('b',620,640)).success,true);
  assert.equal((await f.add('a',655,690)).success,true);
  assert.match((await f.add('b',690,691)).message,/초과/);
  assert.match((await f.add('b',780,790)).message,/근무시간/);
  assert.match((await f.cancel('b',id)).message,/본인/);
  assert.equal((await f.cancel('a',id)).success,true);
  const state=await f.read();
  assert.equal(state.slots.length,3);assert.equal(state.history.length,5);
  assert.equal(state.history.filter(e=>e.id===id).length,2);
});

test('overnight breaks block only the same worker across dates and remain visible',async()=>{
  const f=fixture();
  assert.equal((await f.add('c',1470,1500)).success,true);
  f.next();assert.match((await f.add('c',45,60)).message,/겹칩니다/);
  assert.equal((await f.add('d',45,60)).success,true);
  assert.equal((await f.add('d',60,75)).success,true);
  const board=await f.read();assert.equal(board.slots.find(s=>s.uid==='c').start,30);
});

test('office receives only seat timing and includes breaks continuing across midnight', () => {
  let publish;
  const stop = () => {};
  const query = { onSnapshot(callback) { publish = callback; return stop; } };
  const firestore = { collection(name) {
    assert.equal(name, 'deskBreakDays');
    return { where(field, operator, dates) {
      assert.equal(operator, 'in');
      assert.deepEqual(dates, ['2026-11-30', '2026-12-01']);
      return query;
    }};
  }};
  let latest;
  assert.equal(watchOfficeBreaks(firestore, dateKey, slots => latest = slots, assert.fail), stop);
  const doc = (id, slots) => ({ id, data: () => ({ slots }) });
  publish({ docs: [doc('2026-11-30', [{ uid:'ended', start:1380, end:1440 },
    { uid:'night', start:1435, end:1450 }]), doc(dateKey, [{uid:'day', start:900, end:930, id:'private'}])] });
  const midnight = Date.parse('2026-12-01T00:00:00+09:00');
  assert.deepEqual(latest, [
    {uid:'night', start:midnight-5*60000, end:midnight+10*60000},
    {uid:'day', start:midnight+900*60000, end:midnight+930*60000}
  ]);
  publish({docs:[]});
  assert.deepEqual(latest, []);
});

test('delegates record against the selected worker and retain the authenticated recorder', async () => {
  for (const recorder of [{uid:'manager-an',name:'안종성',role:'STAFF'}, {uid:'manager-hong',name:'홍성우',role:'DESK'}, {uid:'admin',name:'관리자',role:'ADMIN'}]) {
    const {handlers} = fixture();
    const read = user => handlers.getDeskBreakDay({dateKey}, user);
    const payload = {dateKey, action:'add', start:570, end:600, targetUid:'b', clientRequestId:'delegate-operation-01'};
    const save = (change={}, user=recorder) => handlers.saveDeskBreak({...payload,...change},user);
    assert.equal((await read(recorder)).canAssignOthers,true);
    assert.equal((await read(actor('a'))).canAssignOthers,false);
    assert.equal((await save({}, {...actor('a'), name:'홍성우'})).success,false);
    assert.equal((await save()).success,true);
    assert.equal((await save()).success,true);
    assert.equal((await save({targetUid:'a'})).success,false);
    assert.equal((await save({},actor('b'))).success,false);
    const state=await read(recorder);
    assert.equal(state.slots.length,1);assert.equal(state.slots[0].uid,'b');
    assert.equal(state.history.length,1);
    assert.equal(state.history[0].actorUid,recorder.uid);assert.equal(state.history[0].actorName,recorder.name);
    assert.match((await save({start:600,end:601,clientRequestId:'delegate-operation-02'})).message,/초과/);
    assert.equal((await save({targetUid:'a',clientRequestId:'delegate-operation-03'})).success,true);
    assert.equal((await save({targetUid:'missing',clientRequestId:'delegate-operation-04'})).success,false);
    assert.equal((await save({action:'cancel',slotId:payload.clientRequestId,clientRequestId:'delegate-operation-05'},actor('b'))).success,true);
  }
});

test('editing a full allowance keeps one slot, checks the previous interval and records the delegate', async () => {
  const f=fixture(), slotId='original-break-001';
  await f.add('a',600,660,slotId);
  const manager={...actor('manager-an'),name:'관리자'};
  const edit={dateKey,targetUid:'a',action:'edit',slotId,expectedStart:600,expectedEnd:660,
    start:630,end:690,clientRequestId:'edited-break-request-01'};
  const save=(changes={},user=manager)=>f.handlers.saveDeskBreak({...edit,...changes},user);
  assert.equal((await save({},actor('b'))).success,false);
  assert.equal((await save({targetUid:'b'},actor('b'))).success,false);
  assert.equal((await save()).success,true);
  assert.equal((await save()).success,true);
  assert.equal((await save({end:680})).success,false);
  assert.equal((await save({clientRequestId:'stale-break-request-02'},actor('a'))).success,false);
  const day=await f.read();
  assert.deepEqual(day.slots.map(s=>[s.id,s.uid,s.start,s.end]),[[slotId,'a',630,690]]);
  assert.equal(day.history.length,2);
  const event=day.history.find(e=>e.action==='edit');
  assert.deepEqual([event.previousStart,event.previousEnd,event.start,event.end,event.actorUid],[600,660,630,690,manager.uid]);
});

test('self edits validate other slots, adjacent days, shift bounds and total allocation before saving', async () => {
  const f=fixture(), slotId='editable-slot-0001';
  await f.add('c',1470,1500);
  f.next();
  await f.add('c',0,20,slotId);
  await f.add('c',1320,1350);
  const p={dateKey:'2026-12-02',targetUid:'c',action:'edit',slotId,expectedStart:0,expectedEnd:20,
    clientRequestId:'self-edit-request-01'};
  const edit=(start,end)=>f.handlers.saveDeskBreak({...p,start,end},actor('c'));
  assert.match((await edit(25,45)).message,/겹칩니다/);
  assert.match((await edit(1335,1355)).message,/겹칩니다/);
  assert.match((await edit(1350,1381)).message,/초과/);
  assert.match((await edit(600,620)).message,/근무시간/);
  assert.deepEqual((await f.read()).slots.filter(s=>s.id===slotId).map(s=>[s.start,s.end]),[[0,20]]);
  assert.equal((await edit(1350,1380)).success,true);
  assert.equal((await f.read()).history.filter(e=>e.action==='edit').length,1);
});

test('only an admin can cancel a coworker break, with the reviewed interval and an actor audit', async () => {
  const f = fixture();
  const slotId = 'original-break-002';
  await f.add('b',600,630,slotId);
  const cancel = (actor, extra) => f.handlers.saveDeskBreak({
    dateKey, targetUid:'b', action:'cancel', slotId, clientRequestId:'admin-cancel-slot-02',
    expectedStart:600, expectedEnd:630, ...extra
  },actor);
  const admin = {uid:'admin', name:'관리자',role:'ADMIN'};
  assert.equal((await cancel(actor('manager-an'))).success,false);
  assert.equal((await cancel(admin,{expectedEnd:undefined})).success,false);
  assert.equal((await cancel(admin,{expectedStart:599})).success,false);
  assert.equal((await cancel(admin,{targetUid:'a'})).success,false);
  assert.equal((await f.read()).slots.length,1);
  assert.equal((await cancel(admin)).success,true);
  assert.equal((await cancel(admin)).success,true);
  assert.equal((await cancel(admin,{expectedEnd:640})).success,false);
  const { slots, history } = await f.read();
  assert.equal(slots.length,0);
  assert.deepEqual(history.filter(x=>x.action==='cancel').map(x=>[x.uid,x.actorUid]),[['b','admin']]);
});

test('break dialog exposes delegated cancellation to administrators and guards stale personal slots',async()=>{
  const {handlers,add}=fixture();
  for(const [uid,role,canAssign,canCancel] of [['a','STAFF',false,false],['manager-an','STAFF',true,false],['admin','ADMIN',true,true]]){
    const view=await handlers.getDeskBreakDay({dateKey},{uid,role});
    assert.equal(view.canAssignOthers,canAssign);
    assert.equal(view.canCancelOthers,canCancel);
  }
  await add('a',600,630,'my-nonstale-slot-01');
  const stale=await handlers.saveDeskBreak({dateKey,action:'cancel',slotId:'my-nonstale-slot-01',
    expectedStart:600,expectedEnd:620,clientRequestId:'cancel-nonstale-slot-01'},actor('a'));
  assert.equal(stale.success,false);
  assert.match(stale.message,/이미 변경/);
  assert.equal((await handlers.getDeskBreakDay({dateKey},actor('a'))).slots.length,1);
});
