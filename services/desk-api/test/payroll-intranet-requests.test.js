import assert from 'node:assert/strict';
import test from 'node:test';
import {validateReport,correctionIssue,recordCorrection} from '../src/payroll/intranet-requests.js';
import {createPayrollHandlers,PAYROLL_METHODS,PAYROLL_WRITE_METHODS} from '../src/payroll/handlers.js';

const row={source:'intranet',rowKey:'intranet:'+'a'.repeat(64),studentId:'s1',lessonId:'l1',name:'예시 학생',teacher:'예시 강사',className:'예시 수업',hours:1,start:'10:00',end:'11:00',classDateKey:'2026-11-10'};
const input={rowKey:row.rowKey,monthName:'26-11',category:'makeup',note:'확인한 원수업 기록을 대조해 주세요.'};
const at='2026-12-05T01:00:00Z',actor={name:'담당자',uid:'operator'};
test('uses only the source lesson, month and authenticated actor; no payroll or fee fields',async()=>{
  assert(PAYROLL_WRITE_METHODS.includes('savePayrollIntranetRequest')&&PAYROLL_METHODS.includes('savePayrollIntranetRequest'));
  let saved;
  const handlers=createPayrollHandlers({store:{recordIntranetRequest(r){saved=r;return {success:true}}},intranet:{async readMonth(m){assert.equal(m,'26-11');return {rows:[row]}}},sheets:{},now:()=>new Date(at)});
  assert.equal((await handlers.savePayrollIntranetRequest({...input,teacher:'wrong',studentId:'wrong',amount:55,createdBy:'wrong'},actor)).success,true);
  assert.match(saved.id,/^[a-f0-9]{64}$/);
  const d=saved.data;
  assert.deepEqual([d.type,d.status,d.studentId,d.lessonId,d.teacher,d.sourceMonth,d.createdByUid],['hours','open','s1','l1',row.teacher,'2026-11',actor.uid]);
  assert.deepEqual(d.reasons,['데스크 정산 수정 요청 · 당취보충 연결',input.note]);
  assert.equal(d.evidence[0].sourceMinutes,60);assert.equal(d.evidence[0].start,'10:00');
  for(const k of ['amount','salary','rate','recognized','finalized','accountNumber']) assert.equal(k in d,false);
  for(const change of [{rowKey:'intranet:'+'b'.repeat(64)},{category:'__proto__'},{monthName:'26-01'},{note:'   '}]) assert.equal((await handlers.savePayrollIntranetRequest({...input,...change},actor)).success,false);
});
test('rejects mismatched source, month, actor, category or oversized input',()=>{
  for(const change of [{monthName:['26-11']},{monthName:'26-13'},{category:['discount']},{note:'a'.repeat(601)}]) assert.equal(validateReport({...input,...change}),false);
  for(const change of [{source:'sheet'},{studentId:''},{classDateKey:'2026-12-10'}]) assert.throws(()=>correctionIssue({...row,...change},input,actor,at));
  assert.throws(()=>correctionIssue(row,input,{},at));
});
test('duplicate submissions never overwrite the original request or reopen resolved reviews',async()=>{
  const documents=new Map();
  const db={collection(n){assert.equal(n,'intranetIssues');return {doc:id=>id}},runTransaction:fn=>fn({get:id=>({exists:documents.has(id),data:()=>documents.get(id)}),create:(id,data)=>{assert.equal(documents.has(id),false);documents.set(id,data)}})};
  const issue=correctionIssue(row,input,actor,at);
  assert.equal((await recordCorrection(db,issue)).duplicate,false);
  const retry=correctionIssue(row,{...input,note:'  '+input.note+'  '},{uid:'other'},at);
  assert.equal(retry.id,issue.id);assert.equal((await recordCorrection(db,retry)).duplicate,true);
  documents.get(issue.id).status='resolved';
  assert.equal((await recordCorrection(db,retry)).status,'resolved');assert.equal(documents.size,1);assert.equal(documents.get(issue.id).createdByUid,actor.uid);
  assert.notEqual(correctionIssue(row,{...input,category:'discount'},actor,at).id,issue.id);
});

test('the HTTP endpoint requires staff, payroll permission, unlock and an idempotency key before filing',async()=>{
  const {default:request}=await import('supertest');
  const {createApp}=await import('../src/app.js');
  const {createIdempotencyExecutor}=await import('../src/idempotency.js');
  let permitted=false,calls=0;
  const app=createApp({config:{environment:'test',allowedOrigins:[]},
    verifyIdToken:async()=>({uid:'clerk'}),loadAccount:async()=>({account:{role:'STAFF',status:'ACTIVE'},access:{apps:{deskPortal:true},permissions:{canManagePayroll:permitted}}}),
    payrollAccess:{verify:(_,t)=>t==='valid-unlock'},runIdempotent:async(ctx,write)=>{if(!ctx.key)return createIdempotencyExecutor({})(ctx,write);assert.equal(ctx.method,'savePayrollIntranetRequest');assert.equal(ctx.key,'test-one');return write()},
    deskHandlers:{savePayrollIntranetRequest:async(_,person)=>{calls++;assert.equal(person.uid,'clerk');return {success:true}}}});
  const endpoint='/v1/desk/savePayrollIntranetRequest';
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  try{
    const send=(auth,unlock,key)=>{let q=request(server).post(endpoint);if(auth)q.set('Authorization','Bearer real-in-test');if(unlock)q.set('x-payroll-unlock-token','valid-unlock');if(key)q.set('x-idempotency-key','test-one');return q.send({payload:input})};
    await send(false,false,false).expect(401);await send(true,false,true).expect(403);
    permitted=true;await send(true,false,true).expect(401);await send(true,true,false).expect(400);assert.equal(calls,0);
    await send(true,true,true).expect(200);assert.equal(calls,1);
  }finally{await new Promise(resolve=>server.close(resolve))}
});
