import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {studentOpening} from '../src/tuition/accrual-opening.js';
import {createTuitionHandlers} from '../src/tuition/handlers.js';
import {createTuitionStore} from '../src/tuition/store.js';
import {chargeSummary,chargesByDeskName,createAccrualReader} from '../src/tuition/accruals.js';
const m='2026-11',date=m+'-04';
const lesson={id:'one',studentId:'a',date,teacher:'강사',className:'수학-개별(강사)-2h',start:'14:00',end:'16:00',sourceMinutes:120,payMinutes:120,billMinutes:120,rate:50000,reviewed:true,kind:'regular',warnings:[]};
test('only accrued lessons enter incurred totals; unknown fees, future lessons and a saved zero stay distinct',()=>{
  const rows=[lesson,{...lesson,id:'discount',studentDiscount:{amount:25000,base:100000}}, {...lesson,rate:null}, {...lesson,date:m+'-06'}, {...lesson,date:m+'-07',rate:null},{...lesson,deletedAt:date},{...lesson,date:'2026-10-31'}];
  assert.deepEqual(chargeSummary(rows,m,date),{incurred:125000,pending:1,scheduled:100000,scheduledCount:2,scheduledPending:1});
  assert.deepEqual(chargeSummary([{...lesson,kind:'free',billMinutes:0}],m,date),{incurred:0,pending:0,scheduled:0,scheduledCount:0,scheduledPending:0});
});
test('exact student identity, monthly and portal links, ambiguous aliases, absent and empty source',()=>{
  const roster=[{id:'a',name:'동명'},{id:'b',name:'동명'},{id:'c',name:'유일'},{id:'d',name:'자료없음',active:true},{id:'e',name:'무관'}];
  const data=new Map([['a',{incurred:55}],['c',{incurred:0}]]);
  const desk=[{studentName:'동명'},{studentName:'유일'},{studentName:'별칭'},{studentName:'충돌'}];
  const mapped=chargesByDeskName(roster,desk,[{deskName:'별칭',studentId:'a'},{deskName:'충돌',studentId:'a'}],[{studentName:'충돌',studentId:'b'}],data);
  assert.equal(mapped['동명'].reason,'학생 연결 확인');assert.equal(mapped['유일'].incurred,0);
  assert.equal(mapped['충돌'].reason,'학생 연결 확인');assert.equal(mapped['자료없음'].reason,'수업 자료 없음');
  assert.equal(mapped['무관'],undefined);
  assert.equal(chargesByDeskName(roster,[{studentName:'별칭'}],[{deskName:'별칭',studentId:'a'}],[],data)['별칭'].incurred,55);
  const shared=chargesByDeskName(roster,[{studentName:'별칭'},{studentName:'유일'}],[],[{studentName:'별칭',studentId:'c'}],data);
  assert.equal(shared['유일'].reason,'학생 연결 확인');
});
const ctx=vm.createContext({});vm.runInContext(readFileSync(new URL('../../../docs/tuition-reconciliation.js',import.meta.url),'utf8'),ctx);
const ui=ctx.TuitionReconciliation;
test('client preview supports full replacement, positive additions and currency validation',()=>{
  assert.equal(ui.guideInput('add','25000',100000).total,125000);
  assert.equal(ui.guideInput('total','25000',100000).total,25000);
  assert.equal(ui.guideInput('total','0',100000).valid,true);
  for(const value of ['',0,-1,1.5,'1e5',Number.MAX_SAFE_INTEGER])assert.equal(ui.guideInput('add',value,100000).valid,false);
});
test('incurred dues remain visible when notified dues are zero; incomplete or stale sources never become zero',()=>{
  const row={studentName:'학생',guideAmount:100000,collectedAmount:100000,outstandingAmount:0};
  const f=info=>ui.figures(row,{month:m,status:'ready',byName:{학생:{opening:0,...info}}},m);
  assert.equal(f({incurred:125000}).owed,25000);
  assert.equal(f({incurred:50000}).owed,0);
  assert.equal(f({incurred:125000,pending:1}).owed,null);
  assert.equal(f({incurred:125000,scheduledPending:2}).owed,25000);
  assert.equal(f({reason:'학생 연결 확인'}).owed,undefined);
  assert.equal(ui.figures(row,{month:'2026-10'},m).reason,'조회 중');
  assert.equal(ui.figures(row,{month:m,status:'error'},m).reason,'조회 실패');
});
test('charge and outstanding agreement are independent and signed in both directions',()=>{
  const row={guideAmount:100000,outstandingAmount:0};
  const summary={charge:125000,owed:0,scheduled:40000,scheduledPending:1};
  assert.equal(ui.compare(row,summary,'guide').delta,25000);
  assert.equal(ui.compare(row,summary,'outstanding').state,'same');
  assert.equal(ui.compare(row,{charge:75000,owed:0},'guide').delta,-25000);
  assert.equal(ui.compare(row,{charge:100000,owed:0},'guide').state,'same');
  assert.equal(ui.compare({guideAmount:0},{charge:0},'guide').state,'same');
  assert.equal(ui.compare(row,{charge:100000,owed:1200},'outstanding').delta,1200);
  for(const info of [undefined,{reason:'조회 실패'},{reason:'수업 자료 없음',charge:0},{charge:100000,owed:0,pending:2},{}]){
    for(const kind of ['guide','outstanding'])assert.equal(ui.compare(row,info,kind).state,'unknown');
  }
});
test('malformed month cannot trigger any source read',async()=>{
  assert.equal((await createAccrualReader({})({monthName:'bad'})).success,false);
});

function database(data){
  let reads=0;
  const field=(obj,f)=>f.split('.').reduce((v,k)=>v?.[k],obj);
  const snap=(name,id)=>({id,exists:!!data[name]?.[id],ref:{path:name+'/'+id},updateTime:{seconds:1,nanoseconds:0},data:()=>structuredClone(data[name]?.[id])});
  const doc=(name,id)=>({path:name+'/'+id,get:async()=>snap(name,id)});
  function query(name,filter=()=>true,limit=Infinity){
    return {select:()=>query(name,filter,limit),where:(f,op,v)=>query(name,doc=>filter(doc)&&(op==='=='?field(doc,f)===v:v.includes(field(doc,f))),limit),
      limit:n=>query(name,filter,n),doc:id=>doc(name,id),get:async()=>{
        reads++;const docs=Object.entries(data[name]||{}).filter(([,v])=>filter(v)).slice(0,limit).map(([id])=>snap(name,id));return {docs,size:docs.length};
      }};
  }
  return {collection:query,doc:p=>doc(...p.split('/')),getAll:async(...refs)=>refs.map(r=>snap(...r.path.split('/'))),reads:()=>reads};
}
test('scoped reader prices saved revisions, deletes, future classes and caches by Korean date and month',async()=>{
  const current={month:m,studentId:'a',lessons:[lesson,{...lesson,id:'removed',date:m+'-02'},{...lesson,id:'later',date:m+'-06'}]};
  const db=database({students:{a:{name:'학생',active:true}},intranetStudentPeriods:{period:current},
    tuitionMonthSnapshots:{'tm_26-11s':{rows:[{studentName:'학생'}]}},intranetLessonDrafts:{
      revised:{month:m,revision:1,lesson:{...lesson,rate:40000,rateOverride:40000}},
      deleted:{month:m,revision:1,lesson:{...lesson,id:'removed',date:m+'-02',deletedAt:date}}
    }});
  let now=new Date('2026-11-03T15:01:00Z');const read=createAccrualReader(db,{now:()=>now});
  const [initial,shared]=await Promise.all([read({monthName:'26-11s'}),read({monthName:'2026-11',forceRefresh:true})]);
  const info=initial.byName['학생'];assert.deepEqual(shared,initial);
  assert.equal(initial.through,date);assert.equal(info.incurred,80000);assert.equal(info.scheduled,100000);assert.equal(info.pending,0);
  const count=db.reads();await read({monthName:'26-11'});assert.equal(db.reads(),count);
  await read({monthName:m,forceRefresh:true});assert.ok(db.reads()>count);
  now=new Date('2026-11-05T15:00:00Z');
  const next=await read({monthName:m});assert.equal(next.byName['학생'].incurred,180000);assert.equal(next.byName['학생'].scheduledCount,0);
  const other=await read({monthName:'26-12s'});assert.equal(other.byName['학생'].noCurrentLessons,true);assert.equal(other.byName['학생'].incurred,0);assert.equal(other.byName['학생'].opening,180000);
});

test('apply opening once on the Intranet side and preserve remaining credit through refunds',()=>{
  function figures(opening,incurred,guideAmount,collectedAmount,extra={}){
    const row={studentName:'표본',guideAmount,collectedAmount,outstandingAmount:Math.max(0,guideAmount-collectedAmount)};
    return {row,info:ui.figures(row,{month:m,status:'ready',byName:{표본:{opening,incurred,...extra}}},m)};
  }
  for(const [opening,incurred,guide,paid,charge,balance,owed] of [
    [-660000,660000,0,0,0,0,0],[-60000,100000,40000,10000,40000,30000,30000],
    [60000,100000,160000,120000,160000,40000,40000],[-150000,100000,0,-20000,0,-30000,0],
    [-150000,100000,0,-80000,0,30000,30000],[75000,0,75000,0,75000,75000,75000]
  ]){const {row,info}=figures(opening,incurred,guide,paid);
    assert.equal(info.charge,charge);assert.equal(info.balance,balance);assert.equal(info.owed,owed);
    assert.equal(ui.compare(row,info,'guide').state,'same');
  }
  const imported=chargeSummary([{...lesson,source:'access-history',access:{billingAuthoritative:true,amount:105.7}}],m,date);
  assert.equal(imported.incurred,106);assert.equal(imported.incurredExact,105.7);
  assert.equal(figures(-5.3,106,100,0,imported).info.charge,100);
  for(const unavailable of [null,undefined,NaN]){
    const {row,info}=figures(unavailable,660000,0,0);assert.equal(info.charge,null);assert.equal(info.owed,null);
    assert.equal(ui.compare(row,info,'outstanding').state,'unknown');
  }
  const {row,info}=figures(10000,660000,0,0,{pending:2});assert.equal(info.owed,null);assert.equal(ui.compare(row,info,'guide').state,'unknown');
});
test('direct zero, signed anchors, overrides, year rollover and unresolved history match Intranet rules',async()=>{
  const noRead=()=>assert.fail('saved opening should not load prior history');
  for(const amount of [0,-100,300])assert.deepEqual(await studentOpening('a',m,{periods:{[m]:{opening:{amount}}}},noRead),{opening:amount,openingSource:'saved'});
  assert.equal((await studentOpening('a','2026-08',{},noRead)).opening,0);
  assert.equal((await studentOpening('a',m,{studentId:'b'},noRead)).opening,null);
  assert.equal((await studentOpening('a',m,{periods:{[m]:{opening:{amount:'0'}}}},noRead)).opening,null);
  const prior={periods:{'2026-12':{opening:{amount:-80000},paid:{amount:25000}}}};
  const months=[];
  const january=await studentOpening('a','2027-01',prior,async month=>{months.push(month);return {month,charges:60000,paid:130000,unresolved:0};});
  assert.deepEqual(months,['2026-12']);assert.equal(january.opening,-45000);
  assert.equal((await studentOpening('a','2027-01',prior,()=>({unresolved:1}))).opening,null);
  assert.equal((await studentOpening('a','2027-01',prior,()=>{throw Error('수납 연결을 확인하세요.');})).opening,null);
});
test('previous-month actual receipts and revised lessons feed signed opening for the correct student',async()=>{
  const oct='2026-10',studentId='a',base={...lesson,id:'oct',date:oct+'-15'};
  const data={students:{a:{name:'표본',active:true},b:{name:'다른학생',active:true}},
    intranetStudentPeriods:{oct:{studentId,month:oct,lessons:[base]},nov:{studentId,month:m,lessons:[{...lesson,rateOverride:330000}]}},
    intranetLessonDrafts:{oct:{month:oct,revision:1,lesson:{...base,rateOverride:20000}}},
    intranetFinancials:{a:{studentId,periods:{[oct]:{opening:{amount:0}}}}},
    tuitionPayments:{p:{studentId,studentName:'표본',sourceMonth:'26-10s',paidAt:'2026-11-02',itemName:'납부금액',business:'반포관',amount:-700000},
      other:{studentId:'b',studentName:'다른학생',sourceMonth:'26-10s',paidAt:'2026-10-15',itemName:'납부금액',business:'반포관',amount:-11000}},
    tuitionMonthSnapshots:{'tm_26-11s':{rows:[{studentName:'표본'},{studentName:'다른학생'}]}}};
  const read=createAccrualReader(database(data),{now:()=>new Date('2026-12-04T00:00Z')});
  const res=await read({monthName:m});
  assert.equal(res.byName['표본'].opening,-660000);assert.equal(res.byName['표본'].incurred,660000);
  assert.equal(res.byName['다른학생'].opening,-11000);assert.equal(res.byName['다른학생'].incurred,0);
  assert.equal(res.byName['다른학생'].noCurrentLessons,true);
});

test('tab-local accruals share in-flight reads and respect source age, account, Seoul day and explicit refresh',async()=>{
  let time=Date.parse('2026-12-04T08:00:00Z'),calls=0;
  const cache=ui.monthCache(()=>time),day='2026-12-04';
  const response=(month,value=1,through=day)=>({success:true,monthName:month,through,computedAt:new Date(time-30000).toISOString(),byName:{표본:{incurred:value}}});
  let finish;
  const ask=(month,options={})=>cache.get({account:'staff1',day,month,load:()=>{calls++;return response(month);},...options});
  const nov=ask('26-11s',{load:()=>{calls++;return new Promise(r=>{finish=r;});}});
  const dec=ask('26-12s');await dec.promise;
  assert.equal(ask('26-11s'),nov);
  assert.equal(ui.figures({studentName:'표본'},nov,nov.month).reason,'조회 중');
  finish(response(nov.month));await nov.promise;
  assert.equal(ask(nov.month),nov);assert.equal(calls,2);
  time+=90001;
  const expired=ask(nov.month);assert.notEqual(expired,nov);await expired.promise;
  const fresh=ask(nov.month,{force:true});await fresh.promise;assert.notEqual(fresh,expired);
  const other=ask(nov.month,{account:'staff2'});await other.promise;assert.notEqual(other,fresh);
  const nextDay=ask(nov.month,{account:'staff2',day:'2026-12-05',load:()=>response(nov.month,1,'2026-12-05')});
  await nextDay.promise;assert.equal(nextDay.status,'ready');assert.notEqual(nextDay,other);
  cache.clear();assert.notEqual(ask(nov.month),nov);
});

test('failed, stale and superseded reads cannot replace a fresh month result',async()=>{
  let resolveFirst;
  const cache=ui.monthCache(),month='26-11s',day='2026-12-04';
  const get=(load,force=false)=>cache.get({month,day,account:'user',load,force});
  const value=n=>({success:true,monthName:month,through:day,byName:{표본:{incurred:n}}});
  const first=get(()=>new Promise(r=>{resolveFirst=r;}));
  const second=get(()=>value(2),true);assert.equal(get(()=>value(3),true),second);
  await second.promise;resolveFirst(value(1));await first.promise;
  assert.equal(get(()=>value(4)).byName['표본'].incurred,2);
  const failed=get(()=>Promise.reject(Error('offline')),true);await failed.promise;
  assert.equal(failed.status,'error');const retry=get(()=>value(5));await retry.promise;assert.equal(retry.status,'ready');
  const wrong=get(()=>({...value(1),through:'2026-12-03'}),true);await wrong.promise;assert.equal(wrong.status,'error');
});

test('history reads overlap at most two batches across simultaneous month requests and include every account',async()=>{
  const students=Object.fromEntries(Array.from({length:55},(_,i)=>['s'+i,{name:'표본'+i,active:true}]));
  const db=database({students}),get=db.getAll.bind(db);
  let active=0,peak=0,groups=0;
  db.getAll=async(...refs)=>{
    if(!refs[0].path.startsWith('intranetFinancials/'))return get(...refs);
    groups++;active++;peak=Math.max(peak,active);
    try{await new Promise(r=>setTimeout(r,2));return await get(...refs);}finally{active--;}
  };
  const read=createAccrualReader(db);
  const results=await Promise.all(['26-07s','26-08s'].map(monthName=>read({monthName})));
  assert.equal(peak,2);assert.equal(groups,6);
  for(const result of results)assert.equal(Object.keys(result.byName).length,55);
});

test('joint candidates compare complete guardian numbers and never return contact details',async()=>{
  const ids=['a','b','c'];
  const contacts=['010-0000-1234','+82 10 0000 1234','010-9999-1234'];
  const db=database({
    students:Object.fromEntries(ids.map((id,i)=>[id,{name:'예시'+id,active:true,motherContact:contacts[i]}])),
    intranetStudentPeriods:Object.fromEntries(ids.map(id=>[id,{month:m,studentId:id,lessons:[{...lesson,studentId:id}]}])),
    tuitionMonthSnapshots:{'tm_26-11s':{rows:ids.map(id=>({studentName:'예시'+id}))}}
  });
  const now=()=>new Date('2026-11-10T00:00Z');
  const response=await createAccrualReader(db,{now,includeIdentity:true})({monthName:'26-11s'});
  assert.deepEqual(response.byName.예시a.siblingIds,['b']);
  assert.deepEqual(response.byName.예시c.siblingIds,[]);
  assert.equal(response.byName.예시a.studentId,'a');
  assert.doesNotMatch(JSON.stringify(response),/motherContact|1234/);
  const regular=await createAccrualReader(db,{now})({monthName:'26-11s'});
  assert.equal(regular.byName.예시a.siblingIds,undefined);
});

test('rollover shares actual billing openings with tuition columns and does not expose the ID index',async()=>{
  const students={
    a:{name:'중지학생',status:'PAUSED',updatedAt:'2026-12-25T00:00Z'},
    b:{name:'일시정지학생',status:'STOPPED',updatedAt:'2026-11-25T00:00Z'},
    c:{name:'졸업학생',status:'ACTIVE',graduation:{year:2026,automatic:true,hidden:true}},
    d:{name:'재원학생',active:true},e:{name:'무관학생',status:'PAUSED',updatedAt:'2026-09-15T00:00Z'}
  };
  const dbData={students,tuitionMonthSnapshots:{
    'tm_26-12s':{rows:[{studentId:'b',studentName:'일시정지학생'}]},
    'tm_27-01s':{rows:[{studentId:'a',studentName:'중지학생'},{studentId:'c',studentName:'졸업학생'}]}
  },intranetFinancials:{b:{periods:{'2027-01':{opening:{amount:1500}}}},c:{periods:{'2027-01':{opening:{amount:-3000}}}}}};
  const read=createAccrualReader(database(dbData),{now:()=>new Date('2026-12-29T02:00Z')});
  const payload={monthName:'27-01s'};
  const [{openings:byId},bill]=await Promise.all([read.rosterBalances(payload),read(payload)]);
  assert.deepEqual([...byId].sort(),[['a',0],['b',1500],['c',-3000]]);
  assert.equal(bill.byName.중지학생.opening,0);
  assert.equal(bill.byName.일시정지학생.opening,1500);
  assert.equal(bill.byName.졸업학생.opening,-3000);
  assert.equal(bill.openings,undefined);
  dbData.intranetFinancials.b.periods['2027-01'].opening.amount=0;
  assert.equal((await read.rosterBalances({...payload,forceRefresh:true})).openings.get('b'),0);
  assert.equal((await read(payload)).byName.일시정지학생,undefined);
});

test('exact final credit clears the old notice in December and drops the January row without posting money',async()=>{
  const studentName='정산표본', studentId='a', month='2026-12';
  const now=()=>new Date('2026-12-29T11:44:00Z');
  const notice={studentName,guideAmount:875000,collectedAmount:0,outstandingAmount:875000,
    contactCount:1,unpaidStatus:'안내완료',masterRegistrationStatus:'ACTIVE'};
  const data={
    students:{a:{name:studentName,status:'PAUSED',updatedAt:'2026-12-29T06:00Z'}},
    tuitionMonthIndex:{dec:{monthName:'26-12s'},jan:{monthName:'27-01s'}},
    tuitionMonthSnapshots:{
      'tm_26-12s':{success:true,selectedMonth:'26-12s',rows:[notice],payments:[]},
      'tm_27-01s':{success:true,selectedMonth:'27-01s',rows:[{studentName,studentId,unpaidStatus:'안내이전'}]}
    },
    intranetStudentPeriods:{dec:{studentId,month,lessons:[{...lesson,date:month+'-02',rateOverride:87500}]}},
    intranetFinancials:{a:{studentId,periods:{'2026-11':{opening:{amount:0},paid:{amount:175000}}}}}
  };
  const before=structuredClone(data), db=database(data), store=createTuitionStore(db);
  const read=createAccrualReader(db,{now});
  store.readRosterBalances=read.rosterBalances;
  const api=createTuitionHandlers({store,now});
  const dec={monthName:'26-12s'}, jan={monthName:'27-01s'};
  const summary=(await api.getTuitionBootstrapData()).summary;
  assert.equal(summary.success,true,summary.message);
  const row=summary.rows[0];
  assert.equal(row.unpaidStatus,'납부완료');
  assert.equal(row.outstandingAmount,0);
  assert.equal(row.guideAmount,875000);
  assert.equal(row.collectedAmount,0);
  assert.equal(row.contactCount,1);
  assert.deepEqual(summary.payments,[]);
  assert.deepEqual(summary.kpi,{totalStudents:1,paidStudents:1,unpaidStudents:0,
    collectedAmount:0,expectedAmount:875000,outstandingAmount:0});
  assert.equal((await api.getTuitionMonthSummary({...dec,statusFilter:'안내완료'})).rows.length,0);
  assert.equal((await api.getTuitionMonthSummary({...dec,statusFilter:'납부완료'})).rows.length,1);
  const hist=await api.getTuitionStudentMonthlyHistory({studentName});
  const final=hist.rows.find(r=>r.monthName===dec.monthName);
  assert.equal(final.paid,true);assert.equal(final.outstandingAmount,0);
  assert.equal((await api.getTuitionMonthSummary(jan)).rows.length,0);
  assert.deepEqual(data,before);
  const refreshed=async()=> (await api.getTuitionMonthSummary({...dec,forceRefresh:true})).rows[0];
  data.intranetFinancials.a.periods['2026-11'].paid.amount=174999;
  assert.equal((await refreshed()).unpaidStatus,'안내완료');
  assert.equal((await api.getTuitionMonthSummary({...jan,forceRefresh:true})).rows.length,1);
  data.intranetFinancials.a.periods['2026-11'].paid.amount=175000;
  assert.equal((await refreshed()).unpaidStatus,'납부완료');
  data.students.a.status='ACTIVE';
  assert.equal((await refreshed()).unpaidStatus,'안내완료');
  assert.equal((await api.getTuitionMonthSummary({...jan,forceRefresh:true})).rows.length,1);
});

test('no auto-settlement for unknown, excess, unpriced, future, refunded or ambiguous amounts',async()=>{
  const studentName='표본', now=()=>new Date('2026-11-15T04:00Z');
  const source={students:{a:{name:studentName,status:'STOPPED',statusChangedAt:'2026-11-04T00:00Z'}},
    tuitionMonthSnapshots:{'tm_26-11s':{rows:[{studentName}]}},
    intranetStudentPeriods:{nov:{month:m,studentId:'a',lessons:[lesson]}},
    intranetFinancials:{a:{periods:{[m]:{opening:{amount:-100000}}}}}};
  for (const [label,change] of [
    ['baseline',()=>{}],
    ['no credit',d=>d.intranetFinancials.a.periods[m].opening.amount=0],
    ['exact amount differs',d=>d.intranetFinancials.a.periods[m].opening.amount=-100000.1],
    ['unknown',d=>d.intranetFinancials.a.periods[m].opening.amount='-100000'],
    ['manual payment',d=>d.intranetFinancials.a.periods[m].paid={amount:100}],
    ['no source',d=>d.intranetStudentPeriods={}],
    ['unpriced',d=>d.intranetStudentPeriods.nov.lessons.push({...lesson,id:'unpriced',rate:null})],
    ['later',d=>d.intranetStudentPeriods.nov.lessons.push({...lesson,id:'later',date:m+'-17'})],
    ['refund',d=>d.tuitionMonthSnapshots['tm_26-11s'].payments=[{studentName,amount:1}]],
    ['other month',d=>d.students.a.statusChangedAt='2026-12-01T00:00Z'],
    ['ambiguous',d=>d.students.b={name:studentName,status:'ACTIVE'}]
  ]) {
    const data=structuredClone(source);change(data);
    const read=createAccrualReader(database(data),{now});
    const {settled}=await read.rosterBalances({monthName:'26-11s'});
    assert.equal(settled.has(studentName),label==='baseline',label);
  }
});
