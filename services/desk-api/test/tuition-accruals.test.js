import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {studentOpening} from '../src/tuition/accrual-opening.js';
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
