import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import {createTrainingRouter,validateEvidence} from '../src/training.js';
import {errorHandler} from '../src/http.js';
function setup(){
 const values=new Map([['users/a',{name:'담당자',role:'ADMIN',status:'ACTIVE'}],['users/u',{name:'근무자',role:'INSTRUCTOR',status:'ACTIVE'}],['users/v',{name:'다른 근무자',role:'STAFF',status:'ACTIVE'}]]),objects=new Map();
 function doc(path){return {id:path.split('/').at(-1),path,get:async()=>({id:path.split('/').at(-1),exists:values.has(path),data:()=>values.get(path)}),collection:name=>col(path+'/'+name)};}
 function col(path,predicate=()=>true){return {doc:id=>doc(path+'/'+id),where:(key,_op,value)=>col(path,v=>v[key]===value),get:async()=>({docs:[...values].filter(([k,v])=>k.startsWith(path+'/')&&k.split('/').length===path.split('/').length+1&&predicate(v)).map(([k,v])=>({id:k.split('/').at(-1),data:()=>v}))})};}
 const firestore={collection:col,runTransaction:async fn=>fn({get:r=>r.get(),set:(r,v)=>values.set(r.path,v),update:(r,v)=>values.set(r.path,{...values.get(r.path),...v})})};
 const bucket={file:path=>({save:async buffer=>objects.set(path,buffer),delete:async()=>objects.delete(path),download:async()=>{if(!objects.has(path))throw Error('missing');return [objects.get(path)];}})};
 const app=express();app.use('/v1/training',createTrainingRouter({firestore,bucket,verifyIdToken:async token=>({uid:token}),loadAccount:async uid=>({account:values.get('users/'+uid),access:{apps:{deskPortal:uid==='a'||(uid==='v'&&!values.get('users/v').noDesk)}}})}));app.use(errorHandler);
 const call=(who='a')=>({get:path=>request(app).get('/v1/training'+path).set('Authorization','Bearer '+who),post:(path,body)=>request(app).post('/v1/training'+path).set('Authorization','Bearer '+who).send(body)});
 return {values,objects,call};
}
const pdf={name:'증명.pdf',type:'application/pdf',data:Buffer.from('%PDF-1.7\nsynthetic').toString('base64')};
test('active instructors can use own training without desk permission; users cannot access other records or manager settings',async()=>{
 const {call,values}=setup();values.set('deskTraining/2026/records/v__child',{workerUid:'v',courseId:'child',files:[{id:'file',name:'secret.pdf'}]});
 let res=await call('u').get('/2026');assert.equal(res.status,200);assert.equal(res.body.manager,false);assert.deepEqual(res.body.records,[]);assert.equal(res.body.workers.length,1);assert.equal(res.body.sessions.length,0);
 assert.equal((await call('u').get('/2026/records/v__child/files/file')).status,403);
 assert.equal((await call('u').post('/2026/courses',{name:'x'})).status,403);
 assert.equal((await call('u').post('/2026/sessions',{courseId:'child'})).status,403);
 assert.equal((await call('u').post('/2026/records/v__child/files',pdf)).status,403);
});
test('employee cannot spoof worker or approval; upload uses private objects and resets status for review',async()=>{
 const {call,values,objects}=setup();let res=await call('u').post('/2026/records',{workerUid:'v',courseId:'child',status:'approved',applicability:'exempt',completedDate:'2026-09-25'});assert.equal(res.status,200);assert.equal(res.body.workerUid,'u');assert.equal(res.body.status,'missing');assert.equal(res.body.applicability,'pending');
 res=await call('u').post('/2026/records/u__child/files',pdf);assert.equal(res.status,200);const fid=res.body.id;assert.equal(objects.size,1);assert.equal(values.get('deskTraining/2026/records/u__child').status,'submitted');
 assert.equal((await call('u').get('/2026/records/u__child/files/'+fid)).status,200);assert.equal((await call('v').get('/2026/records/u__child/files/'+fid)).status,403);
 assert.equal((await call('a').get('/2026/records/u__child/files/'+fid)).status,200);
});
test('approval requires evidence and stale saves fail without overwriting',async()=>{
 const {call}=setup();assert.equal((await call().post('/2026/records',{workerUid:'u',courseId:'child',status:'approved'})).status,400);
 let res=await call().post('/2026/records',{workerUid:'u',courseId:'child',applicability:'required'});assert.equal(res.status,200);
 assert.equal((await call().post('/2026/records',{workerUid:'u',courseId:'child',version:0})).status,409);
 assert.equal((await call().post('/2026/records',{workerUid:'u',courseId:'child',version:1,completedDate:'2026-02-31'})).status,400);
 assert.equal((await call().post('/2026/records',{workerUid:'u',courseId:'child',version:1,sessionId:'unknown',status:'approved'})).status,400);
});
test('internal education evidence can only be linked to a participant of matching course',async()=>{
 const {call,values}=setup();values.set('deskTraining/2026/sessions/s1',{courseId:'harassment',participants:[{uid:'u',name:'근무자'}],files:[{id:'evidence'}]});
 assert.equal((await call().post('/2026/records',{workerUid:'u',courseId:'harassment',sessionId:'s1',status:'approved'})).status,200);
 assert.equal((await call().post('/2026/records',{workerUid:'v',courseId:'harassment',sessionId:'s1',status:'approved'})).status,400);
 assert.equal((await call().post('/2026/records',{workerUid:'u',courseId:'child',sessionId:'s1',status:'approved'})).status,400);
});
test('rejects executable uploads, mismatched MIME, empty files and oversized files',()=>{
 assert.throws(()=>validateEvidence({...pdf,type:'text/html'}));assert.throws(()=>validateEvidence({...pdf,data:Buffer.from('<script>').toString('base64')}));assert.throws(()=>validateEvidence({...pdf,data:''}));assert.throws(()=>validateEvidence({...pdf,data:Buffer.alloc(10*1024*1024+1).toString('base64')}));assert.equal(validateEvidence(pdf).name,'증명.pdf');
});
test('anonymous and inactive accounts denied',async()=>{
 const {call,values}=setup();values.set('users/u',{name:'inactive',role:'INSTRUCTOR',status:'INACTIVE'});assert.equal((await call('u').get('/2026')).status,403);assert.equal((await call('unknown').get('/2026')).status,403);
});

test('worker directory classifies roles and exposes only own profile to employees',async()=>{
 const {call,values}=setup();values.set('userProfiles/u',{department:'수학',subjects:['수학'],privateNote:'hidden'});values.set('userProfiles/v',{staffPosition:'오후 데스크'});
 const admin=(await call().get('/2026')).body;const teacher=admin.workers.find(w=>w.uid==='u');assert.equal(teacher.group,'instructors');assert.deepEqual(teacher.subjects,['수학']);assert.equal(teacher.privateNote,undefined);assert.equal(admin.workers.find(w=>w.uid==='v').position,'오후 데스크');
 const own=(await call('u').get('/2026')).body;assert.equal(own.workers.length,1);assert.equal(own.workers[0].uid,'u');assert.deepEqual(own.workers[0].subjects,['수학']);
});

test('only five courses are visible and accepting evidence; other records remain stored',async()=>{
 const {call,values}=setup();values.set('deskTraining/2026/records/u__bus',{workerUid:'u',courseId:'bus',version:1,files:[]});
 const result=await call('u').get('/2026');assert.deepEqual(result.body.courses.map(c=>c.id),['child','harassment','disability','emergency','abuse']);assert.equal(result.body.records.length,0);
 assert.equal((await call('u').post('/2026/records',{courseId:'bus'})).status,400);
 assert.equal((await call('u').post('/2026/records/u__bus/files',pdf)).status,400);
 assert.equal(values.get('deskTraining/2026/records/u__bus').version,1);
});

test('newly reopened courses accept employee records',async()=>{const {call}=setup();for(const courseId of ['emergency','abuse']){const result=await call('u').post('/2026/records',{courseId});assert.equal(result.status,200);assert.equal(result.body.courseId,courseId);}});

test('desk staff can share business instructions without gaining record or review access', async()=>{
 const {call,values}=setup();
 const before=(await call('v').get('/2026')).body;
 assert.equal(before.manager,false);
 assert.equal(before.canEditInstructions,true);
 assert.equal(before.businesses.length,5);
 const change={id:'banpo',name:'테스트 기관',notice:'첫 줄\n두 번째 줄',version:0};
 assert.equal((await call('u').post('/2026/businesses',change)).status,403);
 assert.equal((await call('v').post('/2026/businesses',change)).status,200);
 assert.equal((await call('a').post('/2026/businesses',change)).status,409);
 assert.equal((await call('v').post('/2026/businesses',{...change,version:1,notice:' '})).status,400);
 assert.equal((await call('v').post('/2026/courses',{id:'child',name:'권한 없음'})).status,403);
 const details=(await call('u').get('/2027')).body;
 assert.equal(details.canEditInstructions,false);
 assert.equal(details.businesses[0].notice,change.notice);
 assert.equal(details.businesses[1].name,'반포2관');
 assert.equal(details.businesses[0].updatedBy,undefined);
 assert.equal(values.get('deskTraining/settings/businesses/banpo').updatedBy,'v');
 const added=await call('v').post('/2026/businesses',{name:'신규 관',notice:'데스크 문의'});
 assert.equal(added.status,200);
 assert.ok(added.body.id);
 assert.equal((await call('v').post('/2026/businesses',{name:'신규 관',notice:'안내'})).status,400);
 values.set('users/v',{name:'담당',role:'STAFF',status:'ACTIVE',noDesk:true});
 assert.equal((await call('v').post('/2026/businesses',change)).status,403);
});
test('check requests are private by worker, separate by institution, independent of training year, and never count as certificates',async()=>{
 const {call,values,objects}=setup();
 const body={businessId:'banpo',workerUid:'u',status:'pending',category:'조교'};
 assert.equal((await call().post('/2026/checks',body)).status,200);
 assert.equal((await call('v').post('/2026/checks',{...body,status:'applied',version:1})).status,403);
 assert.equal((await call('u').post('/2026/checks',{...body,status:'received',version:1})).status,403);
 assert.equal((await call('u').post('/2026/checks',{...body,status:'applied',version:1,category:'근무자'})).body.category,'조교');
 assert.equal((await call('u').post('/2026/checks',{...body,status:'applied',version:1})).status,409);
 assert.equal((await call().post('/2026/checks',{...body,status:'received',version:2})).status,200);
 assert.equal((await call('u').post('/2026/checks',{...body,status:'applied',version:3})).status,409);
 assert.equal((await call().post('/2026/checks',{...body,businessId:'bad'})).status,400);
 assert.equal((await call('u').post('/2026/checks',{...body,businessId:'banpo2',status:'applied',files:[pdf]})).status,400);
 assert.equal((await call('u').post('/2026/checks',{...body,businessId:'banpo2',status:'applied'})).status,200);
 assert.equal((await call().post('/2026/checks/banpo__u/files',pdf)).status,400);
 assert.equal(objects.size,0);
 assert.equal((await call('v').get('/2026')).body.checks.length,0);
 const own=(await call('u').get('/2026')).body;
 assert.equal(own.records.length,0);
 assert.equal(own.courses.length,5);
 assert.equal(own.checks.length,2);
 assert.equal(own.checks[0].status,'received');
 assert.equal(own.checks[1].status,'applied');
 assert.equal((await call().get('/2027')).body.checks.length,2);
 assert.equal(values.get('deskTraining/settings/checks/banpo__u').updatedBy,'a');
});

test('login reminders show only my actionable priorities and no other employee data',async()=>{
 const {call,values}=setup();
 const get=()=>call('v').get('/2026/reminders?workerUid=u');
 const initial=await get();
 assert.equal(initial.status,200);
 assert.match(initial.headers['cache-control'],/no-store/);
 assert.deepEqual(initial.body.items[0],{kind:'check',status:'unassigned'});
 assert.deepEqual(initial.body.items.slice(1).map(i=>i.courseId),['child','harassment','disability']);
 for(const [businessId,status] of [['banpo','applied'],['banpo2','pending'],['segok','received'],['daechi','retry']])
  values.set('deskTraining/settings/checks/'+businessId+'__v',{workerUid:'v',businessId,status,workerName:'private'});
 values.set('deskTraining/settings/checks/apgujeong__u',{workerUid:'u',businessId:'apgujeong',status:'pending'});
 values.set('deskTraining/settings/businesses/daechi',{name:'새 사업자',notice:'private'});
 values.set('deskTraining/2026/courses/harassment',{name:'예방교육',mode:'internal',description:'private'});
 for(const [courseId,status] of [['child','submitted'],['harassment','revision'],['disability','approved'],['abuse','revision'],['emergency','missing']])
  values.set('deskTraining/2026/records/v__'+courseId,{workerUid:'v',courseId,status,applicability:'pending',files:[{name:'private'}],reviewNote:'private'});
 values.set('deskTraining/2026/records/u__child',{workerUid:'u',courseId:'child',status:'missing'});
 assert.deepEqual((await get()).body,{uid:'v',year:'2026',items:[
  {kind:'check',businessId:'banpo2',name:'반포2관',status:'pending'},
  {kind:'check',businessId:'daechi',name:'새 사업자',status:'retry'},
  {kind:'course',courseId:'harassment',name:'예방교육',mode:'internal',status:'revision'}
 ]});
 values.get('deskTraining/2026/records/v__harassment').applicability='exempt';
 for(const b of ['banpo2','daechi'])values.get('deskTraining/settings/checks/'+b+'__v').status='applied';
 assert.deepEqual((await get()).body.items,[]);
 assert.deepEqual((await call('v').get('/2027/reminders')).body.items.map(i=>i.courseId),['child','harassment','disability']);
});
test('login reminders require an active desk employee and portal access',async()=>{
 const {call,values}=setup();
 for(const who of ['a','u','unknown'])assert.equal((await call(who).get('/2026/reminders')).status,403);
 const employee=values.get('users/v');
 employee.role='DESK';
 assert.equal((await call('v').get('/2026/reminders')).status,200);
 employee.noDesk=true;
 assert.equal((await call('v').get('/2026/reminders')).status,403);
 employee.noDesk=false;employee.status='INACTIVE';
 assert.equal((await call('v').get('/2026/reminders')).status,403);
});
