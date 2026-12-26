import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { initializeApp,deleteApp } from 'firebase-admin/app';
import { getDatabase } from 'firebase-admin/database';
import { getFirestore } from 'firebase-admin/firestore';
import request from 'supertest';
import { createIdempotencyExecutor } from '../src/idempotency.js';
import { createApp } from '../src/app.js';
import { createDeskStore } from '../src/desk/store.js';
import { createDeskHandlers } from '../src/desk/handlers.js';
import { loadSlackStaff } from '../src/firebase.js';
import { ROOT, WORKSPACE } from '../src/desk/slack-journal-input.js';

const person={uid:'staff1',name:'김하늘',status:'ACTIVE',role:'STAFF'};
const other={uid:'staff2',name:'이보라',status:'ACTIVE',role:'DESK'};
const admin={uid:'operator',name:'운영자',status:'ACTIVE',role:'ADMIN'};
const dateKey='2026-12-26', yesterday='2026-12-25';
const timestamp='2026-12-26T06:00:00.000Z';
const channelId='C1234567890',slackUserId='U1234567890',otherSlack='U1234567891';
const settings={revision:'',enabled:true,channels:[{id:channelId,name:'시설-보고'}],
  mappings:[{uid:person.uid,slackUserId},{uid:other.uid,slackUserId:otherSlack}]};
const post={channelId,ts:'1798246632.162069',slackUserId,kind:'done',category:'시설',summary:'강의실 인터넷과 프린터 테스트 완료'};
const issue={...post,kind:'issue',workerSlackId:slackUserId,part:2,dueDate:'2026-12-28',summary:'복합기 벨트 교체 일정 확인'};
const reply={...post,ts:'1798246633.000012',threadTs:post.ts,kind:'update',summary:'추가 점검 결과 이상 없음'};
const manual={id:'my-note',dateKey,worker:person.name,text:'직접 쓴 업무 메모',category:'일반',createdAt:timestamp};

function memory(){
  const data={};
  function get(key){return structuredClone(key.split('/').reduce((v,k)=>v?.[k],data)??null);}
  function set(key,value) {
    const parts=key.split('/'),id=parts.pop();
    const node=parts.reduce((v,k)=>v[k]??={},data);
    if(value===null) delete node[id];else node[id]=structuredClone(value);
    return get(key);
  }
  return {data,get:async k=>get(k),set:async(k,v)=>set(k,v),update:async(k,u)=>{
    for (const [a,v] of Object.entries(u)) set([k,a].filter(Boolean).join('/'),v);
  },transaction:async(k,fn)=>{fn(null);return set(k,fn(get(k)));}};
}
const create=(store,staff)=>createDeskHandlers({store,now:()=>timestamp,loadStaffDirectory:async()=>staff});
async function setup(enabled=true) {
  const store=memory(),staff=[{...person},{...other}];
  const api=create(store,staff);
  if(enabled)assert.ok((await api.saveDeskSlackJournalSettings(settings,admin)).success);
  return {api,store,staff};
}
const preview=(api,items,key=dateKey)=>api.previewDeskSlackJournal({dateKey:key,items},admin);
async function stage(api,items,key=dateKey) {
  const p=await preview(api,items,key);
  assert.equal(p.success,true,p.message);
  const stored=await api.saveDeskSlackJournalDrafts({dateKey:key,items,previewDigest:p.previewDigest},admin);
  assert.ok(stored.success,stored.message);
  return stored.results;
}
const queue=async(api,who=person,key=dateKey)=>(await api.getDeskSlackJournalReview({dateKey:key},who)).items;
const journal=(api,key=dateKey)=>api.getDeskDailyJournalData({dateKey:key},person);
const decision=(r,edits={})=>({id:r.id,threadId:r.threadId,revision:r.revision,action:'register',uid:r.workerUid,
  kind:r.kind,summary:r.summary,category:r.category,dueDate:r.dueDate,
  ...(r.suggested ? {target:{type:r.suggested.type,id:r.suggested.id,dateKey:r.suggested.dateKey},targetVersion:r.suggested.version} : {}),...edits});
const review=(api,items,who=person,key=dateKey)=>api.saveDeskSlackJournalReview({dateKey:key,items},who);

test('channel picker and inactive staff cannot silently enable ingestion or redirect a published report',async()=>{
  const {api,staff}=await setup(false);
  staff.push({...person,uid:'x',name:'퇴직자',employmentStatus:'RETIRED'},{...person,uid:'y',name:'휴직자',status:'DISABLED'},
    {...person,uid:'z',name:'공용',disabled:true},{...person,uid:'z2',name:'인유빈'},{...person,uid:'z3',name:'데스크 제외',deskAccess:false});
  assert.equal((await api.getDeskSlackJournalContext({},person)).success,false);
  const dir={workspace:WORKSPACE,expectedRevision:'',channels:settings.channels,mappings:settings.mappings};
  assert.equal((await api.saveDeskSlackJournalDirectory(dir,person)).success,false);
  assert.equal((await api.saveDeskSlackJournalDirectory(dir,admin)).settingsUnchanged,true);
  assert.equal((await api.saveDeskSlackJournalDirectory(dir,admin)).success,false);
  const ctx=await api.getDeskSlackJournalContext({},admin);
  assert.equal(ctx.staff.length,2);
  assert.equal(ctx.enabled,false);assert.deepEqual(ctx.channels,[]);assert.equal(ctx.directory.channels.length,1);
  assert.equal((await preview(api,[post])).success,false);
  for (const [change,actor] of [[{},person],[{enabled:true,channels:[]},admin],[{channels:[...settings.channels,...settings.channels]},admin],
    [{mappings:[...settings.mappings,...settings.mappings]},admin],[{mappings:[{uid:'x',slackUserId}]},admin]]) {
    assert.equal((await api.saveDeskSlackJournalSettings({...settings,...change},actor)).success,false);
  }
  const first=await api.saveDeskSlackJournalSettings(settings,admin);
  assert.equal(first.success,true);
  assert.equal((await api.saveDeskSlackJournalSettings(settings,admin)).success,false);
  const p=await preview(api,[post]);
  assert.ok((await api.saveDeskSlackJournalSettings({...settings,revision:first.revision,mappings:[]},admin)).success);
  assert.equal((await api.saveDeskSlackJournalDrafts({dateKey,items:[post],previewDigest:p.previewDigest},admin)).success,false);
});
test('source validation rejects invalid timestamps, forged links, raw payloads and off-list channels before mutation',async()=>{
  const {api,store}=await setup();
  const original=structuredClone(store.data);
  for(const bad of [{channelId:'C0000000089'},{permalink:'https://other.example/archives/'+channelId+'/p1798246632162069'},
    {threadTs:reply.ts},{ts:1798246632.123},{ts:'1798246632'},{part:0},{raw:'원문 전체'},{summary:'가\n나\n다'},{category:'<iframe>'},
    {kind:'finance'},{workerSlackId:'김하늘'},{dueDate:'2026-02-31'},{target:{type:'memo',dateKey,id:'../other'}},{summary:'a'.repeat(301)}]) {
    assert.equal((await preview(api,[{...post,...bad}])).success,false,JSON.stringify(bad));
  }
  assert.equal((await preview(api,[post,post])).success,false);
  assert.equal((await preview(api,[post],'2026-12-27')).success,false);
  assert.equal((await api.saveDeskSlackJournalDrafts({dateKey,items:[post]},admin)).success,false);
  assert.deepEqual(store.data,original);
});
test('one message has two outcomes. Only the worker may review and publish; same ID replay and work date changes never duplicate',async()=>{
  const {api,store}=await setup();
  await api.saveDeskDailyJournalMemo({dateKey,memo:manual},person);
  const original=(await journal(api)).memos[0];
  const items=[post,issue];
  const p=await preview(api,items);
  assert.deepEqual(p.results.map(r=>r.status),['draft','draft']);
  assert.equal((await queue(api)).length,0);
  const saved=await stage(api,items);
  assert.deepEqual(saved.map(r=>r.status),['pending','pending']);
  assert.deepEqual((await journal(api)).memos,[original]);
  const list=await queue(api);
  assert.equal(list.length,2);assert.deepEqual(await queue(api,other),[]);
  const decisions=list.map(r=>decision(r));
  for (const blocked of [admin,other,{...person,uid:'another'}])
    assert.equal((await review(api,decisions,blocked)).success,false);
  const result=await review(api,decisions);
  assert.ok(result.success,JSON.stringify(result));
  assert.ok((await review(api,decisions)).results.every(r=>r.alreadyProcessed));
  assert.ok((await stage(api,items,yesterday)).every(r=>r.status==='duplicate' && r.dateKey===dateKey));
  assert.ok((await stage(api,[{...post,summary:'다른 요약'}]))[0].changed);
  const day=await journal(api);
  assert.equal(day.memos.length,2);
  assert.deepEqual(day.memos.find(r=>r.id===original.id),original);
  const memo=day.memos.find(r=>r.id!==original.id);
  assert.equal(memo.text,post.summary);assert.equal(memo.worker,person.name);
  assert.equal(memo.slackReports[0].permalink,'https://sedubanpo.slack.com/archives/C1234567890/p1798246632162069');
  assert.ok(!memo.text.includes('칼리'));
  assert.equal(day.tasks.length,1);
  const task=day.tasks[0];
  assert.equal(task.title,issue.summary);assert.equal(task.completed,false);assert.equal(task.version,1);
  assert.ok(task.note.includes(issue.dueDate));
  const hist=await api.getDeskDailyJournalTaskHistory({dateKey,id:task.id},person);
  assert.equal(hist.history[0].actorUid,person.uid);
  assert.equal(hist.history[0].action,'CREATED');
  assert.ok((await api.getDeskDailyJournalPendingTasks({beforeDateKey:'2026-12-27',workers:[person.name]})).tasks.some(t=>t.id===task.id));
  assert.ok((await queue(api)).every(i=>i.verified && i.current));
  const source=store.data.desk_portal.daily_journal[dateKey].slackReports.memo[memo.id][saved[0].id];
  assert.equal(source.submittedByUid,admin.uid);assert.equal(source.reviewedByUid,person.uid);
  assert.equal(source.via,'kali');
});
test('simple assignments, ledger values and ambiguous future work never enter the bulk-ready list',async()=>{
  const {api}=await setup();
  const extra=(part,summary,kind='done')=>({...post,summary,part,kind});
  const items=[extra(1,'업무 배정 완료'),extra(2,'담당자 배정','assignment'),extra(3,'수납 50,000원 결제'),extra(4,'출석 처리 완료'),
    extra(5,'시간표 변경 완료'),extra(6,'프린터 수리 예정'),extra(7,'교체 문의','issue'),extra(8,'공사 협의 중','review')];
  const p=await stage(api,items);
  assert.equal(p.filter(i=>i.status==='excluded').length,5);
  const list=await queue(api);assert.equal(list.length,3);
  assert.ok(list.every(r=>r.reasons.length));
  assert.equal((await review(api,list.map(r=>decision(r)))).success,false);
  assert.deepEqual((await journal(api)).memos,[]);
  const r=list.find(r=>r.kind==='issue');
  assert.equal((await review(api,[decision(r,{checked:true})])).success,false);
  assert.ok((await review(api,[decision(r,{checked:true,dueDate:dateKey})])).success);
  assert.equal((await journal(api)).tasks.length,1);
});
test('thread reply on the next day links to a prior record without replacing manual edits or adding rows',async()=>{
  const {api}=await setup();
  await stage(api,[post],yesterday);
  const item=(await queue(api,person,yesterday))[0];
  assert.ok((await review(api,[decision(item)],person,yesterday)).success);
  const [row]=(await journal(api,yesterday)).memos;
  await api.saveDeskDailyJournalMemo({dateKey:yesterday,memo:{...row,text:'직접 수정한 내용'}},person);
  await stage(api,[reply]);
  const [r]=await queue(api);
  assert.equal(r.kind,'update');assert.equal(r.suggested.id,row.id);
  assert.equal((await review(api,[decision(r,{kind:'done'})])).success,false);
  assert.ok((await review(api,[decision(r)])).success);
  const day=await journal(api,yesterday);
  assert.equal(day.memos.length,1);assert.equal(day.memos[0].text,'직접 수정한 내용');
  assert.equal(day.memos[0].slackReports.length,2);
  assert.ok(day.memos[0].slackReports[1].permalink.includes('thread_ts='+post.ts));
  assert.equal((await journal(api)).memos.length,0);
  assert.ok((await stage(api,[reply]))[0].status==='duplicate');
  assert.equal((await preview(api,[{...reply,threadTs:reply.ts}])).success,false);
});

test('unmapped reports, reassignment, stale decisions, dismissal and deactivation are fenced per worker',async()=>{
  const {api,staff}=await setup();
  await stage(api,[{...post,slackUserId:'U2222222222'},issue]);
  const unassigned=(await queue(api,admin)).find(r=>!r.workerUid);
  assert.ok(unassigned.reasons.includes('직원 연결 필요'));
  assert.equal((await queue(api)).length,1);
  const assign=(r,uid)=>({id:r.id,threadId:r.threadId,revision:r.revision,action:'assign',uid});
  assert.equal((await review(api,[assign(unassigned,other.uid)],person)).success,false);
  assert.equal((await review(api,[assign(unassigned,'inactive')],admin)).success,false);
  assert.ok((await review(api,[assign(unassigned,person.uid)],admin)).success);
  const row=(await queue(api)).find(r=>r.id===unassigned.id);
  assert.ok((await review(api,[assign(row,other.uid)],admin)).success);
  assert.equal((await review(api,[decision(row)])).success,false);
  const [moved]=await queue(api,other);
  assert.equal(moved.worker,other.name);
  assert.equal((await review(api,[{...decision(moved),revision:row.revision}],other)).success,false);
  assert.ok((await review(api,[{...decision(moved),action:'dismiss'}],other)).success);
  assert.equal((await stage(api,[{...post,slackUserId:'U2222222222'}]))[0].currentStatus,'dismissed');
  const [pending]=await queue(api);
  staff[0].status='INACTIVE';
  assert.deepEqual(await queue(api),[]);
  assert.equal((await review(api,[decision(pending)])).success,false);
  const ctx=await api.getDeskSlackJournalContext({},admin);
  assert.equal(ctx.inactiveCount,1);
  assert.deepEqual(ctx.mappings,[settings.mappings[1]]);
  assert.deepEqual((await journal(api)).tasks,[]);
  assert.deepEqual((await journal(api)).memos,[]);
});
test('manual matches must link, stale targets and concurrent edits are rejected, other verified decisions survive',async()=>{
  const {api}=await setup();
  await api.saveDeskDailyJournalMemo({dateKey,memo:manual},person);
  await stage(api,[{...post,summary:manual.text},issue]);
  const existing=(await queue(api)).find(r=>r.kind==='update');
  assert.equal(existing.suggested.id,manual.id);
  await api.saveDeskDailyJournalMemo({dateKey,memo:{...manual,text:'직원이 고친 원문',updatedAt:'2026-12-26T06:00:12.000Z'}},person);
  const otherDecision=decision((await queue(api)).find(r=>r.kind==='issue'));
  const result=await review(api,[decision(existing),otherDecision]);
  assert.deepEqual(result.results.map(r=>r.status),['rejected','registered']);
  const day=await journal(api);
  assert.equal(day.memos[0].text,'직원이 고친 원문');
  assert.equal(day.memos.length,1);
  assert.equal(day.tasks.length,1);
  assert.equal((await queue(api)).filter(r=>r.status==='pending').length,1);
});
test('lost reply between journal commit and queue update resumes the same plan exactly once, never replacing a manual change',async()=>{
  const {api,store}=await setup();
  await stage(api,[post]);
  const [row]=await queue(api);
  const originalGet=store.get;
  let dropped=false;
  store.get=async path=>{
    if(!dropped && path.includes('/slackReports/memo/')) {dropped=true; throw Error('connection reset');}
    return originalGet(path);
  };
  const result=await review(api,[decision(row)]);
  assert.equal(result.results[0].status,'unknown');
  const [locked]=await queue(api);
  assert.equal(locked.status,'processing');
  assert.ok(locked.verified);
  assert.equal((await review(api,[{...decision(locked),action:'dismiss'}])).success,false);
  const [memo]=(await journal(api)).memos;
  await api.saveDeskDailyJournalMemo({dateKey,memo:{...memo,text:'직접 보완한 메모'}},person);
  assert.ok((await review(api,[decision(locked,{summary:'다른 자료로 바꿔 저장'})])).success);
  const after=await journal(api);
  assert.equal(after.memos.length,1);
  assert.equal(after.memos[0].text,'직접 보완한 메모');
  assert.equal(after.memos[0].slackReports.length,1);
  assert.equal((await queue(api))[0].status,'registered');
});

const rtdb=process.env.FIREBASE_DATABASE_EMULATOR_HOST, fs=process.env.FIRESTORE_EMULATOR_HOST;
test('authenticated HTTP from admin staging to worker approval with Firestore access, concurrent RTDB transactions and replay', {
  skip:!fs || !rtdb,timeout:45000
},async t=>{
  for(const host of [rtdb,fs]) assert.match(host,/^127\.0\.0\.1:\d+$/);
  const projectId='demo-slack-'+randomUUID().slice(0,8);
  const local=initializeApp({projectId,databaseURL:'https://'+projectId+'.firebaseio.com'},projectId);
  t.after(()=>deleteApp(local));
  const firestore=getFirestore(local);
  const users=[person,other,admin,{...other,uid:'hidden',name:'권한없음'},{...person,uid:'off',status:'DISABLED'},{...other,uid:'retired',employmentStatus:'퇴사'}];
  await Promise.all(users.map(async u=>{
    await firestore.collection('users').doc(u.uid).set(u);
    await firestore.collection('userAppAccess').doc(u.uid).set({apps:{deskPortal:u.uid!=='hidden'}});
  }));
  const store=createDeskStore(getDatabase(local));
  const handlers=createDeskHandlers({store,loadSlackStaff:()=>loadSlackStaff(firestore),now:()=>timestamp});
  const app=createApp({
    config:{environment:'test',allowedOrigins:['https://sedubanpo.github.io']},payrollAccess:{verify:()=>false},
    verifyIdToken:async uid=>({uid}),loadAccount:async uid=>({account:users.find(u=>u.uid===uid),access:{apps:{deskPortal:uid!=='hidden'}}}),
    slackInbox:{store,clock:()=>Date.parse(timestamp),secret:async()=>testKey},
    deskHandlers:handlers,runIdempotent:createIdempotencyExecutor(firestore)
  });
  const call=(name,payload={},who=person,key=randomUUID(),code=200)=>{
    const req=request(app).post('/v1/desk/'+name);
    if(who) req.set('Authorization','Bearer '+who.uid);
    if(key) req.set('x-idempotency-key',key);
    return req.send({payload}).expect(code).then(r=>r.body);
  };
  const context='getDeskSlackJournalContext',saveSettings='saveDeskSlackJournalSettings',
    saveDrafts='saveDeskSlackJournalDrafts',getReview='getDeskSlackJournalReview',submit='saveDeskSlackJournalReview';
  await call(context,{},null,null,401);
  await call(getReview,{dateKey},users[3],null,403);
  await call(getReview,{dateKey},users[4],null,403);
  assert.equal((await call(context,{})).success,false);
  const ctx=await call(context,{},admin);
  assert.deepEqual(ctx.staff.map(s=>s.uid),[person.uid,other.uid]);
  assert.equal(ctx.enabled,false);
  await call(saveSettings,settings,admin,null,400);
  assert.equal((await call(saveSettings,settings,person)).success,false);
  assert.ok((await call(saveSettings,settings,admin)).success);
  const data={dateKey,items:[post,issue]};
  const preview=await call('previewDeskSlackJournal',data,admin);
  assert.equal(preview.success,true,preview.message);
  const payload={...data,previewDigest:preview.previewDigest};
  const [first,again]=await Promise.all([call(saveDrafts,payload,admin,'import1'),call(saveDrafts,payload,admin,'import2')]);
  assert.equal(first.success,true,JSON.stringify(first));
  assert.equal(again.success,true,JSON.stringify(again));
  assert.equal([...first.results,...again.results].filter(r=>r.status==='pending').length,2);
  assert.deepEqual(await call(saveDrafts,payload,admin,'import1'),first);
  await call(saveDrafts,{...payload,items:[issue]},admin,'import1',409);
  assert.equal((await call('getDeskDailyJournalData',{dateKey})).memos.length,0);
  const reviewItems=(await call(getReview,{dateKey})).items;
  assert.equal(reviewItems.length,2);
  assert.deepEqual((await call(getReview,{dateKey},other)).items,[]);
  const requestBody={dateKey,items:reviewItems.map(r=>decision(r))};
  assert.equal((await call(submit,requestBody,admin)).success,false);
  const results=await Promise.all([call(submit,requestBody,person,'review1'),call(submit,requestBody,person,'review2')]);
  assert.deepEqual(await call(submit,requestBody,person,'review1'),results[0]);
  assert.ok(results.some(r=>r.results.some(x=>x.status==='registered')),JSON.stringify(results));
  const after=await call('getDeskDailyJournalData',{dateKey});
  assert.equal(after.memos.length,1);assert.equal(after.tasks.length,1);
  assert.equal(after.tasks[0].slackReports.length,1);
  assert.ok((await call(getReview,{dateKey})).items.every(r=>r.status==='registered' && r.verified));
  await deliver(app,{type:'url_verification',challenge:'test'}).expect(200);
  await deliver(app,envelope()).expect(200);
  const collect='saveDeskSlackJournalNow';
  await call(collect,{dateKey},null,null,401);
  await call(collect,{dateKey},person,null,400);
  const scheduled={dateKey,items:[{...post,ts:eventTs}]};
  const planned=await call('previewDeskSlackJournal',scheduled,admin);
  const [manual1,manual2,hourly]=await Promise.all([
    call(collect,{dateKey},person,'click1'),call(collect,{dateKey},other,'click2'),
    call(saveDrafts,{...scheduled,previewDigest:planned.previewDigest},admin,'scheduled')
  ]);
  assert.equal(manual1.added+manual2.added+Number(hourly.results[0].status==='pending'),1);
  assert.deepEqual(await call(collect,{dateKey},person,'click1'),manual1);
  assert.equal((await call(getReview,{dateKey})).items.filter(x=>x.ts===eventTs).length,1);
  assert.equal((await call('getDeskDailyJournalData',{dateKey})).memos.length,1);
  const receipts=await firestore.collection('deskApiIdempotency').get();
  assert.ok(!JSON.stringify(receipts.docs.map(d=>d.data())).includes(post.summary));
  await firestore.collection('userAppAccess').doc(person.uid).set({apps:{deskPortal:false}});
  assert.deepEqual((await call(context,{},admin)).mappings,[settings.mappings[1]]);
});

test('a reply can prove completion after a simple assignment, and repeated issue replies must attach to the prior task',async()=>{
  const {api}=await setup();
  const assignment={...post,kind:'assignment',summary:'업무 배정'};
  const firstResult={...reply,kind:'done',summary:post.summary};
  const staged=await stage(api,[assignment,firstResult]);
  assert.deepEqual(staged.map(r=>r.status),['excluded','pending']);
  const [first]=await queue(api);
  assert.equal(first.kind,'done');
  for(const summary of ['업무 배분 완료했습니다.','등원 입력 완료','카드 3,000,000원 입금','시간표 변경']) {
    assert.equal((await review(api,[decision(first,{summary})])).success,false);
  }
  assert.ok((await review(api,[decision(first)])).success);
  const task={...issue,ts:'1798246642.002030',part:1};
  await stage(api,[task]);
  const taskRow=(await queue(api)).find(r=>r.kind==='issue');
  assert.ok((await review(api,[decision(taskRow)])).success);
  const more={...task,ts:'1798246643.002052',threadTs:task.ts,summary:'부품 주문 후 도착일 확인'};
  assert.equal((await preview(api,[more])).results[0].kind,'update');
  await stage(api,[more]);
  const pending=(await queue(api)).find(r=>r.status==='pending');
  assert.equal(pending.suggested.type,'task');
  assert.equal((await review(api,[decision(pending,{kind:'issue'})])).success,false);
  assert.ok((await review(api,[decision(pending)])).success);
  const result=await journal(api);
  assert.equal(result.tasks.length,1);
  assert.equal(result.tasks[0].slackReports.length,2);
  assert.equal((await api.getDeskDailyJournalPendingTasks({beforeDateKey:'2026-12-27'})).tasks[0].slackReports.length,2);
  const updated=await api.saveDeskDailyJournalTask({dateKey,task:{...result.tasks[0],note:'직원이 추가한 내용'}},person);
  assert.equal(updated.task.slackReports.length,2);
  const changed=await api.saveDeskDailyJournalMemo({dateKey,memo:{...result.memos[0],text:'확인 내용 수정'}},person);
  assert.equal(changed.memo.slackReports.length,1);
  const id=changed.memo.id;
  assert.ok((await api.deleteDeskDailyJournalMemo({dateKey,id},person)).success);
  const history=(await api.getDeskDailyJournalMemoHistory({dateKey},person)).events.find(e=>e.action==='delete');
  const restored=await api.restoreDeskDailyJournalMemo({dateKey,id,eventId:history.id,expectedHead:history.head,expectedVersion:null},person);
  assert.equal(restored.memo.slackReports.length,1);
});

test('periodic windows retain failures and old-thread replies, reject stale jobs and never publish',async()=>{
  const store=memory();
  let time=Date.parse('2026-12-26T14:50:00.000Z');
  const api=createDeskHandlers({store,now:()=>new Date(time).toISOString(),loadStaffDirectory:async()=>[person,other]});
  const context=()=>api.getDeskSlackJournalContext({},admin);
  const windows=async()=> (await context()).scan.channels.map(c=>c.window);
  const finish=(window,outcome='ok',actor=admin)=>api.saveDeskSlackJournalScan({window,outcome},actor);
  assert.deepEqual(await windows(),[]);
  const two={...settings,channels:[...settings.channels,{id:'C1234567891',name:'다른채널'}]};
  const first=await api.saveDeskSlackJournalSettings(two,admin);
  const start=time/1000;
  time+=30*60000;
  const [a,b]=await windows();
  assert.equal(a.fromTs,start+'.000000');
  assert.equal(a.untilTs,(start+1800)+'.000000');
  assert.equal((await finish(a,'ok',person)).success,false);
  for(const invalid of [{cursor:'something'},{untilTs:(start+3600)+'.000000'},{fromTs:post.ts},
      {channelId:'C8888888888'},{revision:'old'},{body:'Slack raw text'}]){
    assert.equal((await finish({...a,...invalid})).success,false);
  }
  const input={dateKey:'2026-12-27',window:a,items:[{...reply,ts:(start+1400)+'.123456'}]};
  const preview=await api.previewDeskSlackJournal(input,admin);
  assert.ok(preview.success,preview.message);
  assert.equal((await api.previewDeskSlackJournal({...input,items:[post]},admin)).success,false);
  assert.equal((await api.previewDeskSlackJournal({...input,window:b},admin)).success,false);
  const send=()=>api.saveDeskSlackJournalDrafts({...input,previewDigest:preview.previewDigest},admin);
  assert.equal((await send()).results[0].status,'pending');
  assert.ok((await finish(a,'storage')).success);
  assert.ok((await finish(b,'ok')).success); // no drafts in channel B
  assert.equal((await send()).results[0].status,'duplicate');
  time+=30*60000;
  const [retry,idle]=await windows();
  assert.equal(retry.fromTs,a.fromTs);
  assert.equal(idle.fromTs,(start+600)+'.000000');
  assert.equal(idle.cursor,b.untilTs);
  const worker=await api.getDeskSlackJournalReview({dateKey:input.dateKey},person);
  assert.equal(worker.items.length,1);
  assert.equal(worker.scan.failedCount,1);
  assert.equal(worker.scan.channels,undefined);
  assert.equal(worker.scan.checkedThrough,'');
  assert.equal((await finish(retry)).through,retry.untilTs);
  assert.equal((await finish(a,'partial')).success,false);
  assert.equal((await send()).success,false);
  assert.equal((await api.getDeskDailyJournalData({dateKey:input.dateKey},person)).memos.length,0);
  // The oldest channel was last checked 30 minutes ago. One hourly
  // interval is normal. Signal a delay only after the grace period.
  time+=30*60000;
  const regular=(await context()).scan;
  assert.equal(regular.intervalMinutes,60);
  assert.equal(regular.delayMinutes,90);
  assert.equal(regular.delayed,false);
  time+=30*60000+1;
  assert.equal((await context()).scan.delayed,true);
  time+=48*3600000-1;
  assert.equal((await context()).scan.channels[0].more,true);
  assert.equal((await context()).scan.delayed,true);
  const second=await api.saveDeskSlackJournalSettings({...settings,revision:first.revision},admin);
  assert.equal((await windows())[0].cursor,retry.untilTs);
  assert.equal((await finish(idle)).success,false);
  const [outdated]=await windows();
  const disabled=await api.saveDeskSlackJournalSettings({...settings,enabled:false,revision:second.revision},admin);
  assert.deepEqual(await windows(),[]);
  assert.equal((await finish(outdated)).success,false);
  time+=1200000;
  assert.ok((await api.saveDeskSlackJournalSettings({...settings,revision:disabled.revision},admin)).success);
  assert.equal((await windows())[0].fromTs,(time/1000)+'.000000');
  assert.equal((await windows())[0].cursor,'');
  assert.equal((await finish(outdated)).success,false);
});

const testKey=randomUUID();
const epoch=Date.parse(timestamp)/1000;
const eventTs=epoch+'.001200';
function envelope(edit={}) {
  return {type:'event_callback',team_id:WORKSPACE,api_app_id:'A0D13KZSB5E',event:{
    type:'message',channel:channelId,channel_type:'channel',user:slackUserId,
    ts:eventTs,text:'4강의실 인터넷과 프린터 테스트 완료했습니다.',...edit}};
}
function deliver(app,body,seconds=epoch,secret=testKey) {
  const bytes=JSON.stringify(body,null,2);
  const signature='v0='+createHmac('sha256',secret).update('v0:'+seconds+':'+bytes).digest('hex');
  return request(app).post('/v1/slack/journal-events').set('content-type','application/json')
    .set('X-Slack-Request-Timestamp',String(seconds)).set('X-Slack-Signature',signature).send(bytes);
}
async function eventSetup() {
  const {api,store}=await setup();
  const app=createApp({config:{allowedOrigins:[]},deskHandlers:api,payrollAccess:{},
    verifyIdToken:async()=>{},loadAccount:async()=>{},
    slackInbox:{store,clock:()=>Date.parse(timestamp),secret:async()=>testKey}});
  const collect=(input={dateKey},who=person)=>api.saveDeskSlackJournalNow(input,who);
  return {api,store,app,collect};
}

test('signed challenge, raw bytes, approved source, scope, time and staff checks precede instant collection',async()=>{
  const {app,api,store,collect}=await eventSetup();
  const challenge={type:'url_verification',challenge:'just-a-test'};
  assert.equal((await collect()).success,false);
  await deliver(app,challenge,epoch,'wrong').expect(401);
  await deliver(app,envelope(),epoch-301).expect(401);
  await request(app).post('/v1/slack/journal-events').send(envelope()).expect(401);
  await deliver(app,challenge).expect(200,{challenge:'just-a-test'});
  for(const change of [{bot_id:'B01234567'},{subtype:'message_changed'},{channel_type:'group'},
    {channel:'C0000000000'},{ts:post.ts},{user:'unknown'},{thread_ts:'bad'},
    {text:'업무 배분 완료'},{text:'수납 12,000원 처리 완료'},{text:'시간표 등록 완료'},{text:'학생 출결 입력 완료'}])
    await deliver(app,envelope(change)).expect(200);
  for(const change of [{team_id:'TOTHER'},{api_app_id:'AOTHER'}])
    await deliver(app,{...envelope(),...change}).expect(200);
  assert.equal(await store.get(ROOT+'/inbox'),null);
  assert.equal((await collect({dateKey,items:[post]})).success,false);
  assert.equal((await collect({dateKey},{})).success,false);
  assert.equal((await collect()).added,0);
  const cfg=await api.getDeskSlackJournalContext({},admin);
  await api.saveDeskSlackJournalSettings({...settings,revision:cfg.revision,enabled:false},admin);
  await deliver(app,envelope()).expect(200);
  assert.equal((await collect()).success,false);
  assert.equal(await store.get(ROOT+'/inbox'),null);
});

test('immediate intake preserves old thread links, worker isolation, privacy, retries and the hourly cursor',async()=>{
  const {app,api,store,collect}=await eventSetup();
  await deliver(app,{type:'url_verification',challenge:'test'}).expect(200);
  const before=await api.getDeskSlackJournalContext({},admin);
  const message=envelope({thread_ts:post.ts,text:'학생명 비공개 010-1234-5678 신규 문의 상담 완료했습니다.'});
  await deliver(app,message).expect(200);
  await deliver(app,message).expect(200);
  await deliver(app,envelope({ts:epoch+'.001201',user:otherSlack,text:'복합기 수리 예정입니다.'})).expect(200);
  await deliver(app,envelope({ts:epoch+'.001202',text:'<@'+otherSlack+'> 2026-12-28까지 교재 확인 부탁드립니다.'})).expect(200);
  assert.doesNotMatch(JSON.stringify(store.data),/비공개|1234-5678/);
  assert.equal((await queue(api)).length,0);
  const inbox=await store.get(ROOT+'/inbox/'+channelId);
  assert.equal(Object.keys(inbox || {}).length,3);
  const faulty=create({...store,update:async()=>{throw Error('lost response');}},[person,other]);
  const outcome=await faulty.saveDeskSlackJournalNow({dateKey},person);
  assert.equal(outcome.success,false);
  assert.match(outcome.message,/lost response/);
  assert.equal((await collect()).duplicates,3);
  const [own]=await queue(api);
  assert.equal(own.kind,'done');
  assert.ok(own.permalink.includes('thread_ts='+post.ts));
  const theirs=await queue(api,other);
  assert.equal(theirs.length,2);
  assert.equal(theirs[0].kind,'review');
  assert.equal(theirs[1].kind,'issue');
  assert.equal(theirs[1].dueDate,'2026-12-28');
  assert.equal((await journal(api)).memos.length,0);
  assert.equal((await stage(api,[{...post,ts:eventTs,threadTs:post.ts}]))[0].status,'duplicate');
  assert.deepEqual((await api.getDeskSlackJournalContext({},admin)).scan,before.scan);
  await deliver(app,message).expect(200);
  assert.equal((await collect()).duplicates,1);
  assert.equal((await collect()).added,0);
  assert.equal((await queue(api)).length,1);
});
