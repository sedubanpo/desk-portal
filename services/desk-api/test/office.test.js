import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createOffice} from '../src/desk/office.js';
import {createApp} from '../src/app.js';
import request from 'supertest';
function fixture(){
 let stamp='2026-10-16T05:00:00.000Z';
 const records={'desk_portal/monthly_schedule/2026-10':{entries:{a:{date:'2026-10-16',worker:'안종성'},b:{date:'2026-10-16',worker:'권민정'},c:{date:'2026-10-16',worker:'퇴직자'},d:{date:'2026-10-16',worker:'부재자',unavailable:true}}}};
 const staff=[{uid:'a',name:'안종성',status:'ACTIVE'},{uid:'b',name:'권민정',status:'ACTIVE'},{uid:'c',name:'퇴직자',status:'INACTIVE'},{uid:'d',name:'부재자',status:'ACTIVE'}];
 const store={get:async path=>structuredClone(records[path]??(()=>{const parent=Object.keys(records).filter(k=>path.startsWith(k+'/')).sort((a,b)=>b.length-a.length)[0];return parent?path.slice(parent.length+1).split('/').reduce((v,k)=>v?.[k],records[parent]):null;})()),transaction:async(path,fn)=>{const next=fn(structuredClone(records[path]||null));if(next!==undefined)records[path]=next;},subscribe:()=>()=>{}};
 const office=createOffice({store,loadStaffDirectory:async()=>staff,now:()=>stamp});let seq=0;
 const actor={uid:'a',name:'안종성',role:'STAFF'},admin={uid:'admin',name:'관리자',role:'ADMIN'};
 const mutate=async(p,who=actor)=>office.mutate({dateKey:'2026-10-16',workerKey:(await office.snapshot('2026-10-16')).people[0].key,version:0,operationId:'operation-'+String(++seq).padStart(16,'0'),...p},who);
 return {office,store,records,staff,mutate,actor,admin,tick:s=>stamp=s};
}
test('only active scheduled workers appear; seat collisions and stale changes are rejected',async()=>{const f=fixture(),s=await f.office.snapshot('2026-10-16');assert.equal(s.people.length,2);assert.equal((await f.mutate({action:'seat',seat:'main-1'})).success,true);assert.equal((await f.mutate({action:'seat',seat:'main-1',workerKey:s.people[1].key},f.admin)).success,false);assert.equal((await f.mutate({action:'seat',seat:'main-2',version:0})).success,false);assert.equal((await f.mutate({action:'seat',seat:'main-2',version:1})).success,true);});
test('worker cannot impersonate another; administrator proxy completion atomically creates one memo',async()=>{const f=fixture(),s=await f.office.snapshot('2026-10-16'),other=s.people[1].key;assert.equal((await f.mutate({action:'start',text:'다른 사람'}, {uid:'b',name:'권민정',role:'STAFF'})).success,false);await f.mutate({action:'start',text:'학부모 상담'});f.tick('2026-10-16T05:12:00.000Z');const p={action:'complete',version:1,operationId:'operation-complete-1234'};assert.equal((await f.mutate(p,f.admin)).success,true);assert.equal((await f.mutate(p,f.admin)).replayed,true);const day=f.records['desk_portal/daily_journal/2026-10-16'];assert.equal(Object.values(day.office.workers)[0].task,null);assert.equal(Object.keys(day.memos).length,1);const memo=Object.values(day.memos)[0];assert.equal(memo.durationMinutes,12);assert.equal(memo.worker,'안종성');assert.equal(memo.completedByUid,'admin');assert.equal(memo.createdAt,'2026-10-16T05:00:00.000Z');assert.equal(memo.completedAt,'2026-10-16T05:12:00.000Z');assert.equal((await f.mutate({...p,action:'cancel'},f.admin)).success,false);});
test('edit retains start time, cancellation never adds a memo; existing journal data survives',async()=>{const f=fixture();f.records['desk_portal/daily_journal/2026-10-16']={tasks:{x:{title:'기존 업무'}},memos:{old:{text:'기존 기록'}}};await f.mutate({action:'start',text:'원래 업무'});await f.mutate({action:'edit',text:'수정 업무',version:1});const d=f.records['desk_portal/daily_journal/2026-10-16'];assert.equal(Object.values(d.office.workers)[0].task.startedAt,'2026-10-16T05:00:00.000Z');await f.mutate({action:'cancel',version:2});assert.equal(Object.keys(d.memos).length,1);assert.equal(d.tasks.x.title,'기존 업무');assert.equal((await f.mutate({action:'start',text:'',version:3})).success,false);});
test('past unfinished work can finish, but new work and seats are today-only',async()=>{const f=fixture();await f.mutate({action:'start',text:'어제 업무'});f.tick('2026-10-17T05:00:00.000Z');assert.equal((await f.mutate({action:'seat',seat:'main-1',version:1})).success,false);assert.equal((await f.mutate({action:'complete',version:1})).success,true);});
test('cold transaction callbacks retry and preserve correct versions',async()=>{const f=fixture();await f.mutate({action:'start',text:'업무'});const orig=f.store.transaction;f.store.transaction=async(path,fn)=>{assert.equal(fn(null),null);return orig(path,fn);};assert.equal((await f.mutate({action:'complete',version:1})).success,true);});
test('stream rejects anonymous access and invalid dates',async()=>{const f=fixture();const app=createApp({config:{allowedOrigins:[]},payrollAccess:{},office:f.office,verifyIdToken:async()=>({uid:'a'}),loadAccount:async()=>({account:{role:'STAFF',status:'ACTIVE'},access:{apps:{deskPortal:true}}})});await request(app).get('/v1/office/stream?dateKey=2026-10-16').expect(401);await request(app).get('/v1/office/stream?dateKey=2026-02-30').set('authorization','Bearer test').expect(400);});

test('history isolates workers, excludes seats and preserves edits and actual actor',async()=>{
 const f=fixture(),people=(await f.office.snapshot('2026-10-16')).people,key=people[0].key;
 await f.mutate({action:'seat',seat:'main-1'});
 await f.mutate({action:'start',text:'상담 준비',version:1});
 f.tick('2026-10-16T05:01:00.000Z');await f.mutate({action:'edit',text:'상담 진행',version:2});
 f.tick('2026-10-16T05:02:00.000Z');await f.mutate({action:'complete',version:3},f.admin);
 await f.mutate({action:'start',workerKey:people[1].key,text:'다른 업무'},f.admin);
 const r=await f.office.history({dateKey:'2026-10-16',workerKey:key});
 assert.deepEqual(r.events.map(e=>e.action),['complete','edit','start']);assert.equal(r.events[0].by,'관리자');assert.equal(r.events[1].before,'상담 준비');assert.equal(r.events[1].after,'상담 진행');assert.ok(r.events.every(e=>!('uid' in e)&&!('fingerprint' in e)));
 assert.equal((await f.office.history({dateKey:'2026-02-30',workerKey:key})).success,false);
});
test('history pages without overlap and returns empty dates',async()=>{
 const f=fixture(),key=(await f.office.snapshot('2026-10-16')).people[0].key;
 for(let i=0;i<54;i++)await f.mutate({action:i%2?'cancel':'start',text:'업무 '+i,version:i});
 const first=await f.office.history({dateKey:'2026-10-16',workerKey:key}),second=await f.office.history({dateKey:'2026-10-16',workerKey:key,before:first.nextCursor});
 assert.equal(first.events.length,50);assert.equal(second.events.length,4);assert.equal(new Set([...first.events,...second.events].map(e=>e.id)).size,54);assert.equal(second.nextCursor,'');assert.equal((await f.office.history({dateKey:'2026-10-15',workerKey:key})).events.length,0);
});

test('partial subscription failure releases already registered listeners',()=>{const f=fixture();let calls=0,closed=0;f.store.subscribe=()=>{if(++calls===2)throw Error('connection unavailable');return ()=>closed++;};assert.throws(()=>f.office.watch('2026-10-16',()=>{},()=>{}));assert.equal(closed,1);});

test('completion saves edited content atomically and records both versions',async()=>{
 const f=fixture();await f.mutate({action:'start',text:'원본'});
 const p={action:'complete',text:'수정된 최종 업무',version:1,operationId:'complete-edited-task-123'};
 assert.equal((await f.mutate({...p,text:' '})).success,false);
 assert.equal((await f.mutate(p)).success,true);assert.equal((await f.mutate(p)).replayed,true);
 const day=f.records['desk_portal/daily_journal/2026-10-16'];assert.equal(Object.keys(day.memos).length,1);assert.equal(Object.values(day.memos)[0].text,'수정된 최종 업무');
 const event=day.office.operations[p.operationId];assert.equal(event.before,'원본');assert.equal(event.after,'수정된 최종 업무');
});
test('starting work saves the selected seat and rejects occupied seats without starting work',async()=>{
 const f=fixture(),s=await f.office.snapshot('2026-10-16');await f.mutate({action:'seat',seat:'main-1',workerKey:s.people[1].key},f.admin);
 assert.equal((await f.mutate({action:'start',seat:'main-1',text:'충돌'})).success,false);
 let snapshot=await f.office.snapshot('2026-10-16');assert.equal(snapshot.workers[s.people[0].key],undefined);
 assert.equal((await f.mutate({action:'start',seat:'annex-2',text:'업무'})).success,true);
 snapshot=await f.office.snapshot('2026-10-16');assert.equal(snapshot.workers[s.people[0].key].seat,'annex-2');assert.equal(snapshot.workers[s.people[0].key].task.text,'업무');
});

test('the director office accepts multiple staff while retaining individual tasks',async()=>{
 const f=fixture(),s=await f.office.snapshot('2026-10-16');
 assert.equal((await f.mutate({action:'seat',seat:'main-director'})).success,true);
 assert.equal((await f.mutate({action:'seat',seat:'main-director',workerKey:s.people[1].key},f.admin)).success,true);
 assert.equal((await f.mutate({action:'start',seat:'main-director',text:'원장실 상담',version:1})).success,true);
 assert.equal((await f.mutate({action:'complete',version:2})).success,true);
 const day=f.records['desk_portal/daily_journal/2026-10-16'];
 assert.deepEqual(Object.values(day.office.workers).map(w=>w.seat),['main-director','main-director']);
 assert.equal(Object.values(day.memos)[0].text,'원장실 상담');
});

test('moving into a shared room preserves every occupant and leaving only releases one place',async()=>{
 for(const seat of ['main-director','annex-4f']){
  const f=fixture(),date='2026-10-16';
  f.staff.push({uid:'deputy',name:'홍성우',status:'ACTIVE'});
  const {people:[a,b,c],sharedSeats}=await f.office.snapshot(date);
  assert.deepEqual(sharedSeats,['main-director','annex-4f']);
  await f.mutate({action:'start',seat,text:'첫 업무'});
  await f.mutate({action:'seat',seat:'main-1',workerKey:b.key},f.admin);
  const move={action:'move',seat,workerKey:b.key,version:1,targetKey:'',targetVersion:0};
  assert.equal((await f.mutate({...move,targetKey:a.key,targetVersion:1},f.admin)).success,false);
  assert.equal((await f.mutate(move,{uid:b.uid,name:b.name,role:'STAFF'})).success,true);
  assert.equal((await f.mutate({action:'startMany',seat,workerKey:c.key,texts:['발주','확인']},f.admin)).success,true);
  const before=(await f.office.snapshot(date)).workers;
  assert.equal(Object.values(before).filter(w=>w.seat===seat).length,3);
  assert.equal(before[a.key].version,1);
  assert.equal(before[a.key].task.text,'첫 업무');
  assert.equal((await f.mutate({action:'seat',seat:'',workerKey:b.key,version:2},f.admin)).success,true);
  const after=(await f.office.snapshot(date)).workers;
  assert.equal(after[b.key].seat,'');
  assert.deepEqual(after[a.key],before[a.key]);assert.deepEqual(after[c.key],before[c.key]);
 }
});

test('batch starts validate and commit all or none, replay once, and retain per-task history and completion',async()=>{
 const f=fixture(),date='2026-10-16',[a,b]=(await f.office.snapshot(date)).people;
 const batch={action:'startMany',texts:['전화, 방문 상담','문서 확인','시설 점검'],seat:'main-1',progress:25,operationId:'batch-office-test-001'};
 await f.mutate({action:'start',seat:'main-1',workerKey:b.key,text:'기존 업무'},f.admin);
 assert.equal((await f.mutate(batch)).success,false);
 batch.seat='annex-4f';
 for(const texts of [undefined,[],['하나'],['A','  '],['A',42],['A','x'.repeat(501)],Array(21).fill('업무')]){
  assert.equal((await f.mutate({...batch,texts})).success,false);
 }
 assert.equal((await f.mutate(batch,{uid:b.uid,role:'STAFF'})).success,false);
 assert.equal((await f.office.snapshot(date)).workers[a.key],undefined);
 assert.equal((await f.mutate(batch)).success,true);assert.equal((await f.mutate(batch)).replayed,true);
 assert.equal((await f.mutate({...batch,texts:['다른','업무']})).success,false);
 const worker=(await f.office.snapshot(date)).workers[a.key];
 const tasks=Object.values(worker.tasks);
 assert.deepEqual(tasks.map(t=>t.text),batch.texts);assert.equal(worker.version,1);
 assert.equal(new Set(tasks.map(t=>t.id)).size,3);
 assert.equal((await f.mutate({...batch,version:1,operationId:'batch-office-test-002',texts:Array(18).fill('업무')})).success,false);
 assert.equal((await f.mutate({action:'progress',version:1,taskId:tasks[2].id,progress:65})).success,true);
 assert.equal((await f.mutate({action:'complete',version:2,taskId:tasks[1].id})).success,true);
 const day=f.records['desk_portal/daily_journal/'+date];
 assert.deepEqual(Object.values(day.memos).map(m=>m.text),['문서 확인']);
 assert.deepEqual(Object.values(day.office.workers[a.key].tasks).map(t=>t.progress),[25,65]);
 const history=await f.office.history({dateKey:date,workerKey:a.key});
 assert.deepEqual(history.events.filter(e=>e.action==='start').map(e=>e.after).sort(),batch.texts.slice().sort());
});


test('leaders can sit without a shift; proxy rights use active directory UIDs rather than claimed names',async()=>{
 const f=fixture();f.staff.push({uid:'director',name:'김용찬',status:'ACTIVE'},{uid:'deputy',name:'홍성우',status:'ACTIVE'});
 const snapshot=await f.office.snapshot('2026-10-16');
 assert.equal(snapshot.people.length,4);assert.deepEqual(snapshot.managementUids,['deputy','a']);
 const director=snapshot.people.find(p=>p.uid==='director'),deputy=snapshot.people.find(p=>p.uid==='deputy');
 assert.equal((await f.mutate({workerKey:director.key,action:'seat',seat:'main-director'},{uid:'director',name:'김용찬',role:'STAFF'})).success,true);
 assert.equal((await f.mutate({workerKey:deputy.key,action:'seat',seat:'annex-2'},{uid:'deputy',name:'홍성우',role:'STAFF'})).success,true);
 assert.equal((await f.mutate({workerKey:director.key,action:'start',text:'대리 입력',version:1},f.actor)).success,true);
 assert.equal((await f.mutate({workerKey:director.key,action:'edit',text:'부원장 수정',version:2},{uid:'deputy',name:'홍성우',role:'STAFF'})).success,true);
 assert.equal((await f.mutate({workerKey:director.key,action:'edit',text:'이름 위조',version:3},{uid:'b',name:'안종성',role:'STAFF'})).success,false);
 f.staff.find(p=>p.uid==='deputy').status='INACTIVE';
 assert.equal((await f.mutate({workerKey:director.key,action:'edit',text:'비활성',version:3},{uid:'deputy',name:'홍성우',role:'STAFF'})).success,false);
});

test('checkout releases a seat without losing work; only self can select an overtime seat',async()=>{
 const f=fixture(),key=(await f.office.snapshot('2026-10-16')).people[0].key;
 await f.mutate({action:'start',seat:'main-classroom',text:'강의실 수업 지원'});
 f.records['desk_portal/staff_attendance/2026-10/2026-10-16']={a:{clockOut:'2026-10-16T05:10:00.000Z'}};
 f.tick('2026-10-16T05:11:00.000Z');
 let s=await f.office.snapshot('2026-10-16');assert.equal(s.workers[key].seat,'');assert.equal(s.workers[key].task.text,'강의실 수업 지원');
 assert.equal((await f.mutate({action:'seat',seat:'main-classroom',version:1},f.admin)).success,false);
 const other=s.people[1].key;
 assert.equal((await f.mutate({action:'seat',workerKey:other,seat:'main-classroom'},f.admin)).success,true);
 assert.equal((await f.mutate({action:'seat',seat:'main-classroom',version:1})).success,false);
 assert.equal((await f.mutate({action:'seat',seat:'main-1',version:1})).success,true);
 s=await f.office.snapshot('2026-10-16');assert.equal(s.workers[key].seat,'main-1');
 await f.mutate({action:'edit',text:'연장 업무',version:2});assert.equal((await f.office.snapshot('2026-10-16')).workers[key].seat,'main-1');
 f.records['desk_portal/staff_attendance/2026-10/2026-10-16'].a.clockOut='2026-10-16T05:12:00.000Z';
 assert.equal((await f.office.snapshot('2026-10-16')).workers[key].seat,'');
});
test('attendance subscription is released with the office subscriptions',()=>{
 const f=fixture(),paths=[];let closed=0;f.store.subscribe=p=>{paths.push(p);return ()=>closed++;};const stop=f.office.watch('2026-10-16',()=>{},()=>{});assert.ok(paths.includes('desk_portal/staff_attendance/2026-10/2026-10-16'));stop();assert.equal(closed,4);
});

test('multiple tasks retain progress, selection and independent completion with legacy migration',async()=>{
 const f=fixture(),key=(await f.office.snapshot('2026-10-16')).people[0].key;
 await f.mutate({action:'start',seat:'main-classroom',classroom:'301호',text:'첫 업무',progress:25});
 const dayPath='desk_portal/daily_journal/2026-10-16';
 let w=f.records[dayPath].office.workers[key],first=w.task.id;
 delete w.tasks;delete w.selectedTaskId; // Deployed single-task data must survive migration.
 assert.equal((await f.mutate({action:'start',text:'두 번째 업무',progress:60,version:1})).success,true);
 w=f.records[dayPath].office.workers[key];const second=w.task.id;
 assert.equal(Object.keys(w.tasks).length,2);assert.equal(w.classroom,'301호');
 assert.equal((await f.mutate({action:'select',taskId:first,version:2},f.admin)).success,true);
 assert.equal((await f.mutate({action:'edit',taskId:second,text:'두 번째 수정',progress:80,version:3})).success,true);
 w=f.records[dayPath].office.workers[key];assert.equal(w.task.id,first);assert.equal(w.tasks[second].progress,80);
 assert.equal((await f.mutate({action:'edit',text:'잘못된 진행률',progress:101,version:4})).success,false);
 assert.equal((await f.mutate({action:'select',taskId:second,version:4},{uid:'b',role:'STAFF'})).success,false);
 const done={action:'complete',taskId:second,version:4,operationId:'multi-task-complete-001'};
 assert.equal((await f.mutate(done)).success,true);assert.equal((await f.mutate(done)).replayed,true);
 w=f.records[dayPath].office.workers[key];assert.equal(w.task.id,first);assert.equal(w.task.progress,25);assert.equal(Object.keys(w.tasks).length,1);assert.equal(Object.keys(f.records[dayPath].memos).length,1);
});

test('drag swaps both workers atomically, preserves tasks and rejects stale or unauthorized targets',async()=>{
 const f=fixture(),[a,b]=(await f.office.snapshot('2026-10-16')).people;
 await f.mutate({action:'start',seat:'main-1',text:'상담'});
 await f.mutate({action:'start',workerKey:b.key,seat:'main-2',text:'수납'},f.admin);
 const move={action:'move',workerKey:b.key,version:1,seat:'main-1',targetKey:a.key,targetVersion:1};
 assert.equal((await f.mutate(move,{uid:'b',role:'STAFF'})).success,false);
 assert.equal((await f.mutate({...move,targetVersion:0},f.admin)).success,false);
 const request={...move,operationId:'swap-operation-valid-001'};
 assert.equal((await f.mutate(request,f.admin)).success,true);assert.equal((await f.mutate(request,f.admin)).replayed,true);
 let w=(await f.office.snapshot('2026-10-16')).workers;assert.equal(w[a.key].seat,'main-2');assert.equal(w[b.key].seat,'main-1');assert.equal(w[a.key].task.text,'상담');assert.equal(w[b.key].task.text,'수납');assert.equal(w[a.key].version,2);
 assert.equal((await f.mutate({action:'move',workerKey:b.key,version:2,seat:'annex-2',targetKey:'',targetVersion:0},{uid:'b',role:'STAFF'})).success,true);
 assert.equal((await f.mutate({action:'move',version:2,seat:'annex-2',targetKey:'',targetVersion:0},f.admin)).success,false);
});
test('direct progress update preserves text and selection and enforces stale version and permissions',async()=>{
 const f=fixture();await f.mutate({action:'start',text:'원본 업무',progress:10});
 const snap=await f.office.snapshot('2026-10-16'),key=snap.people[0].key,id=snap.workers[key].task.id;
 const payload={action:'progress',taskId:id,progress:67,version:1,operationId:'progress-update-test-001'};
 assert.equal((await f.mutate(payload,{uid:'b',role:'STAFF'})).success,false);
 assert.equal((await f.mutate(payload)).success,true);assert.equal((await f.mutate(payload)).replayed,true);
 assert.equal((await f.mutate({...payload,operationId:'progress-update-test-002',progress:90})).success,false);
 const task=(await f.office.snapshot('2026-10-16')).workers[key].task;assert.equal(task.text,'원본 업무');assert.equal(task.progress,67);
 const history=await f.office.history({dateKey:'2026-10-16',workerKey:key});assert.ok(history.events.some(e=>e.action==='progress'&&e.progress===67));
});
test('snapshot includes only the worker shift times without extra schedule lookups',async()=>{
 const f=fixture();f.records['desk_portal/monthly_schedule/2026-10'].entries.a.start='14:00';f.records['desk_portal/monthly_schedule/2026-10'].entries.a.end='22:30';
 const people=(await f.office.snapshot('2026-10-16')).people;assert.deepEqual(people[0].shifts,[{start:'14:00',end:'22:30'}]);
});
test('releasing a seat still succeeds when another worker is unseated',async()=>{
 const f=fixture(),people=(await f.office.snapshot('2026-10-16')).people;
 await f.mutate({action:'seat',seat:''});await f.mutate({action:'seat',workerKey:people[1].key,seat:'main-1'},f.admin);
 assert.equal((await f.mutate({action:'seat',workerKey:people[1].key,seat:'',version:1},f.admin)).success,true);
});
test('a newly started task history begins at zero regardless of the previously selected task',async()=>{
 const f=fixture();await f.mutate({action:'start',text:'첫 업무',progress:67});await f.mutate({action:'start',text:'새 업무',version:1});
 const key=(await f.office.snapshot('2026-10-16')).people[0].key,h=await f.office.history({dateKey:'2026-10-16',workerKey:key});assert.equal(h.events.find(e=>e.after==='새 업무').progress,0);
});

test('scheduled end releases seats, preserves tasks and allows another worker to occupy them',async()=>{
 const f=fixture();f.records['desk_portal/monthly_schedule/2026-10'].entries.a={date:'2026-10-16',worker:'안종성',start:'09:00',end:'18:00'};
 await f.mutate({action:'start',text:'진행 업무',seat:'main-1'});
 const key=(await f.office.snapshot('2026-10-16')).people[0].key;
 f.tick('2026-10-16T09:00:00.000Z');
 const s=await f.office.snapshot('2026-10-16');assert.equal(s.workers[key].seat,'');assert.equal(s.workers[key].task.text,'진행 업무');
 assert.equal(f.records['desk_portal/daily_journal/2026-10-16'].office.workers[key].seat,'main-1');
 assert.equal((await f.mutate({action:'seat',workerKey:s.people[1].key,seat:'main-1'},f.admin)).success,true);
 f.tick('2026-10-16T09:01:00.000Z');await f.mutate({action:'seat',seat:'annex-2',version:1});
 assert.equal((await f.office.snapshot('2026-10-16')).workers[key].seat,'annex-2');
});
test('overnight and split shifts remain seated until the final shift ends',async()=>{
 const f=fixture(),entries=f.records['desk_portal/monthly_schedule/2026-10'].entries;
 entries.a={date:'2026-10-16',worker:'안종성',start:'09:00',end:'12:00'};
 entries.e={date:'2026-10-16',worker:'안종성',start:'20:00',end:'02:00'};
 await f.mutate({action:'seat',seat:'main-1'});const key=(await f.office.snapshot('2026-10-16')).people[0].key;
 f.tick('2026-10-16T16:59:00.000Z');assert.equal((await f.office.snapshot('2026-10-16')).workers[key].seat,'main-1');
 f.tick('2026-10-16T17:00:00.000Z');assert.equal((await f.office.snapshot('2026-10-16')).workers[key].seat,'');
});

test('presence is independent of seat, tasks, completed journal and task history',async()=>{
 const f=fixture(),date='2026-10-16',key=(await f.office.snapshot(date)).people[0].key;
 const presence={action:'presence',text:' 커피 픽업하러 가는 중 ',operationId:'presence-request-12345'};
 assert.equal((await f.mutate(presence,{role:'STAFF',uid:'b'})).success,false);
 assert.equal((await f.mutate({...presence,text:'가'.repeat(61)})).success,false);
 assert.equal((await f.mutate(presence)).success,true);
 assert.equal((await f.mutate(presence)).replayed,true);
 await f.mutate({action:'start',seat:'main-1',text:'수납 확인',version:1});
 const person=(await f.office.snapshot(date)).workers[key];
 assert.equal(person.presence,'커피 픽업하러 가는 중');
 assert.equal((await f.mutate({action:'presence',text:'',version:1})).success,false);
 assert.equal((await f.mutate({action:'presence',text:'',version:2})).success,true);
 const updated=(await f.office.snapshot(date)).workers[key];
 assert.equal(updated.presence,'');assert.deepEqual(updated.tasks,person.tasks);assert.equal(updated.seat,'main-1');
 assert.deepEqual((await f.office.history({dateKey:date,workerKey:key})).events.map(e=>e.action),['start']);
 assert.equal(f.records['desk_portal/daily_journal/'+date].memos,undefined);
});

test('office seats keep the former second building and give the fourth floor a new key', async () => {
  const f = fixture();
  assert.equal((await f.mutate({action:'seat',seat:'annex-3'})).success,false);
  assert.equal((await f.mutate({action:'seat',seat:'annex-2'})).success,true);
  assert.equal((await f.mutate({action:'seat',seat:'annex-4f',version:1})).success,true);
  const state = await f.office.snapshot('2026-10-16');
  assert.equal(state.workers[state.people[0].key].seat,'annex-4f');
});
