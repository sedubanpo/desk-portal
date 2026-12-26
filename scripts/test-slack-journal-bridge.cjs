// Optional integration test. Requires the Kali MCP source and two local Firebase emulators.
// All authenticated calls are intercepted by Supertest. There are no Slack or production requests.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const api = createRequire(require.resolve('../services/desk-api/package.json'));
const { initializeApp, deleteApp } = api('firebase-admin/app');
const { getDatabase } = api('firebase-admin/database');
const { getFirestore } = api('firebase-admin/firestore');
const request = api('supertest');

async function run() {
  for (const key of ['FIREBASE_DATABASE_EMULATOR_HOST','FIRESTORE_EMULATOR_HOST'])
    assert.match(process.env[key] || '',/^127\.0\.0\.1:\d+$/);
  assert.ok(process.env.KALI_MCP_DIR,'Set KALI_MCP_DIR to the Kali MCP source directory.');
  const kali = createRequire(path.resolve(process.env.KALI_MCP_DIR,'package.json'));
  const { operations } = kali('./operations.cjs');
  const { journalOrigin } = kali('./desk.cjs');
  const { createDeskHandlers } = await import('../services/desk-api/src/desk/handlers.js');
  const { createDeskStore } = await import('../services/desk-api/src/desk/store.js');
  const { createIdempotencyExecutor } = await import('../services/desk-api/src/idempotency.js');
  const { createApp } = await import('../services/desk-api/src/app.js');
  const projectId = 'demo-kali-'+randomUUID().slice(0,8);
  const local = initializeApp({projectId,databaseURL:'https://'+projectId+'.firebaseio.com'},projectId);
  const db = getFirestore(local);
  const admin={uid:'operator',role:'ADMIN',name:'관리자',status:'ACTIVE'};
  const person={uid:'desk-one',role:'STAFF',name:'가상직원',status:'ACTIVE'};
  const staff={uid:admin.uid,session:'test-grant',token:admin.uid,write:true,deskPortal:true};
  const setup={enabled:true,revision:'',channels:[{id:'C0000000001',name:'검증용'}],
    mappings:[{slackUserId:'U0000000001',uid:person.uid}]};
  let epoch=Date.parse('2026-12-26T05:00:00Z');
  const now=()=>epoch;
  const server=createDeskHandlers({loadStaffDirectory:async()=>[person],store:createDeskStore(getDatabase(local)),
    now:()=>new Date(now()).toISOString()});
  const app=createApp({
    config:{environment:'test',allowedOrigins:['https://sedubanpo.github.io']},payrollAccess:{verify:()=>false},
    verifyIdToken:async uid=>({uid}), loadAccount:async uid=>({account:[admin,person].find(a=>a.uid===uid),access:{apps:{deskPortal:true}}}),
    deskHandlers:server,runIdempotent:createIdempotencyExecutor(db)
  });
  const calls=[];
  const execute=operations({db,now,request:async(url,options)=>{
    assert.ok(url.href.startsWith(journalOrigin+'/desk/'));
    assert.equal(options.method,'POST');
    calls.push(url.pathname.split('/').pop());
    const reply=await request(app).post(url.pathname).set(options.headers).send(options.body);
    return Response.json(reply.body,{status:reply.status});
  }});
  const args=(deskTask,input={})=>({resource:'personnel',params:{deskTask,input}});
  const read=async(key,input)=> (await execute(staff,'intranet_read',args(key,input))).data;
  async function write(key,input,inspect) {
    const requestId=randomUUID();
    const plan=await execute(staff,'intranet_prepare',{requestId,...args(key,input),evidence:'로컬 에뮬레이터에서 합성 업무일지 연결 검증'});
    assert.equal(plan.stage,'preview_only');
    if(inspect) await inspect(plan);
    const applied=await execute(staff,'intranet_apply',{planId:plan.planId,requestId,confirmed:true});
    assert.equal(applied.status,'completed',JSON.stringify(applied));
    assert.equal((await execute(staff,'intranet_receipt',{requestId})).status,'completed');
  }
  try {
    const ctx=await read('getDeskSlackJournalContext');
    assert.equal(ctx.enabled,false);
    const dateKey=ctx.today;
    await write('saveDeskSlackJournalDirectory',{expectedRevision:'',workspace:ctx.workspace,
      channels:setup.channels,mappings:setup.mappings});
    const choices=await read('getDeskSlackJournalContext');
    assert.equal(choices.directory.channels.length,1);
    assert.deepEqual(choices.channels,[]);
    assert.equal(choices.enabled,false);
    assert.ok((await server.saveDeskSlackJournalSettings(setup,admin)).success);
    const source={channelId:setup.channels[0].id,slackUserId:setup.mappings[0].slackUserId,ts:(epoch/1000+60)+'.090151'};
    epoch+=1800000;
    const [scan]=(await read('getDeskSlackJournalContext')).scan.channels;
    const {window}=scan;
    assert.equal(window.channelId,source.channelId);
    await write('saveDeskSlackJournalScan',{window,outcome:'partial'});
    assert.equal((await read('getDeskSlackJournalContext')).scan.channels[0].window.cursor,'');
    const items=[
      {...source,part:1,kind:'done',summary:'강의실 인터넷 테스트 완료',category:'시설'},
      {...source,part:2,kind:'issue',summary:'복합기 벨트 교체 일정 확인',category:'시설',workerSlackId:source.slackUserId,dueDate:'2026-12-27'},
      {...source,part:3,kind:'review',summary:'수리 비용 협의 중'},
      {...source,part:4,kind:'assignment'},
      {...source,part:5,kind:'excluded'}
    ];
    const review=()=>read('getDeskSlackJournalReview',{dateKey});
    assert.equal((await review()).items.length,0);
    await write('saveDeskSlackJournalDrafts',{dateKey,items,window},async plan=>{
      assert.deepEqual(plan.review.results.map(r=>r.status),['draft','draft','review','excluded','excluded']);
      assert.equal((await review()).items.length,0);
    });
    assert.equal((await review()).items.length,3);
    await write('saveDeskSlackJournalScan',{window,outcome:'ok'});
    // Resume one hour later from a worker-independent checkpoint.
    epoch+=3600000;
    const resumed=await read('getDeskSlackJournalContext');
    assert.equal(resumed.scan.intervalMinutes,60);
    assert.equal(resumed.scan.delayed,false);
    const next=resumed.scan.channels[0].window;
    assert.equal(next.cursor,window.untilTs);
    const reply={...source,kind:'update',summary:'추가 테스트 완료',threadTs:source.ts,ts:(epoch/1000-120)+'.550001'};
    await write('saveDeskSlackJournalDrafts',{dateKey,window:next,items:[reply]});
    assert.equal((await review()).items.length,4);
    await write('saveDeskSlackJournalScan',{window:next,outcome:'ok'});
    assert.equal((await review()).scan.checkedThrough,new Date(epoch).toISOString());
    const journal=()=>read('getDeskDailyJournalData',{dateKey});
    assert.equal((await journal()).memos.length,0);
    const {items:list}=await server.getDeskSlackJournalReview({dateKey},person);
    const confirm=list.filter(r=>!r.reasons.length).map(({id,threadId,revision,kind,category,summary,dueDate})=>({
      id,threadId,revision,kind,category,summary,dueDate,uid:person.uid,action:'register',checked:true
    }));
    const saved=await request(app).post('/v1/desk/saveDeskSlackJournalReview').set('Authorization','Bearer '+person.uid)
      .set('x-idempotency-key',randomUUID()).send({payload:{dateKey,items:confirm}}).expect(200);
    assert.equal(saved.body.success,true);
    const after=await journal();
    assert.equal(after.tasks.length,1);
    assert.equal(after.memos.length,1);
    assert.equal(after.memos[0].worker,person.name);
    assert.equal((await review()).items.filter(r=>r.verified).length,2);
    const duplicate=await read('previewDeskSlackJournal',{dateKey,items});
    assert.equal(duplicate.results.filter(r=>r.status==='duplicate').length,3);
    assert.ok(!calls.some(name=>['saveDeskDailyJournalMemo','saveDeskDailyJournalTask','saveDeskSlackJournalReview','saveDeskSlackJournalSettings'].includes(name)));
    console.log('PASS Kali preview, encrypted plans, apply, receipt, portal-only approval, reread and source replay through HTTP and both emulators.');
  } finally {await deleteApp(local);}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
