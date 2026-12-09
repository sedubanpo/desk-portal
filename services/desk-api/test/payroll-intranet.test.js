import test from 'node:test';
import assert from 'node:assert/strict';
import {combineLessons,intranetRows,payrollMonths} from '../src/payroll/intranet.js';
import {applyFees} from '../src/payroll/intranet-projection.js';
import {buildPayrollSummary,parsePayrollMonthName,applyPayrollSettingsUpdates,payrollOverrideSignature} from '../src/payroll/normalizers.js';
import {createPayrollHandlers} from '../src/payroll/handlers.js';
const meta=parsePayrollMonthName('26-09');
const lesson={id:'one',studentId:'student',date:'2026-09-03',teacher:'강사',className:'수학-개별(강사)-2h',start:'14:00',end:'16:00',sourceMinutes:120,payMinutes:120,billMinutes:120,rate:30000,reviewed:true,kind:'regular',warnings:[]};
const rows=ls=>intranetRows(ls,new Map([['student',{name:'학생'}]]),meta);
function collectionFixture(data, onRead = () => {}) {
  return { collection(name) {
    return { async *stream() {
      await onRead(name);
      for (const [index, row] of (data[name] || []).entries()) {
        yield { id:row._id || String(index), data:() => structuredClone(row) };
      }
    } };
  } };
}
test('month cutover is KST, includes new month without Sheet tab',()=>{
 assert.deepEqual(payrollMonths(['26-08','26-09'],new Date('2026-08-31T15:00:00Z')),['26-09','26-08']);
 assert.deepEqual(payrollMonths(['26-08'],new Date('2026-09-30T15:00:00Z')),['26-10','26-09','26-08']);
});
test('drafts replace existing lessons, tombstones remove them, student IDs isolate duplicates',()=>{
 const p=[{studentId:'student',lessons:[lesson]}];
 const combined=combineLessons(p,p,[{lesson:{...lesson,rate:40000}},{lesson:{...lesson,id:'deleted',deletedAt:'today'}},{lesson:{...lesson,studentId:'other'}}]);
 assert.equal(combined.length,2);assert.equal(combined[0].rate,40000);
 const a=rows([lesson])[0],b=rows([{...lesson,rate:50000,start:'15:00',className:'변경'}])[0];assert.equal(a.rowKey,b.rowKey);assert.notEqual(a.rowKey,rows([{...lesson,studentId:'other'}])[0].rowKey);
});
test('intranet fee assignments and per-class overrides match intranet amounts',()=>{
 const projected=applyFees({lessons:[lesson]},'student','2026-09',[{kind:'lesson',target:'one',amount:87500,rateUnit:'perClass'}]);
 assert.equal(rows(projected.lessons)[0].amount,87500);
 const access={...lesson,source:'access-history',access:{billingAuthoritative:true,amount:59063},rate:0};
 assert.equal(rows([access])[0].amount,59063);
 const corrected=applyFees({lessons:[access]},'student','2026-09',[{kind:'lesson',target:'one',amount:70000,rateUnit:'perClass',sourceType:'bulk-fee-override'}]);assert.equal(rows(corrected.lessons)[0].amount,70000);
});
test('cancel, makeup, pending and payroll settings have explicit source semantics',()=>{
 const input=rows([lesson,{...lesson,id:'cancel',kind:'cancel',payMinutes:0},{...lesson,id:'makeup',kind:'cancelMakeup',billMinutes:0,rate:0,note:'당일취소 보강'},{...lesson,id:'unknown',rate:null}]);
 const s=buildPayrollSummary(input,meta,{teacherSettings:{'강사':{salaryMode:'ratio',ratioPercent:70}},ratioPercent:50,hourlyRate:30000});
 assert.equal(s.kpi.netSales,60000);assert.equal(s.kpi.estimatedPay,42000);assert.equal(s.kpi.recognizedLessons,2);assert.equal(s.kpi.canceledAmount,60000);assert.equal(s.rows.find(r=>r.lessonId==='unknown').sourcePending,true);assert.equal(s.rows.find(r=>r.lessonId==='makeup').amount,0);
});
test('saved settings preserve bank/payment fields when top controls update',()=>{
 const s=applyPayrollSettingsUpdates({'강사':{salaryMode:'ratio',hourlyRate:30000,bankName:'은행',paidByMonth:{'26-09':true}}},{monthName:'26-09',updates:[{teacher:'강사',hourlyRate:45000,ratioPercent:65}]},'today');
 assert.equal(s['강사'].bankName,'은행');assert.equal(s['강사'].paidByMonth['26-09'],true);assert.equal(s['강사'].ratioPercent,65);assert.equal(s['강사'].hourlyRate,45000);
 assert.equal(payrollOverrideSignature({}),payrollOverrideSignature({updatedAt:'today'}));
});
test('September summary and monthly analysis never read September Sheet',async()=>{
 const read=[]; const store={getSettings:async()=>({}),getOverrides:async()=>({})};
 const h=createPayrollHandlers({store,sheets:{listPayrollMonths:async()=>['26-09','26-08'],readPayrollMonth:async m=>{read.push(m);return {values:[]};}},intranet:{readMonth:async()=>({rows:rows([lesson]),version:'v1'})},now:()=>new Date('2026-09-16')});
 const s=await h.getPayrollMonthSummary({monthName:'26-09'});assert.equal(s.success,true);assert.equal(s.cache.source,'intranet');assert.equal(s.rows.length,1);
 await h.getPayrollMonthSummary({monthName:'26-08'});await h.getPayrollMonthlyAnalysis();assert.deepEqual(read,['26-08']);
});

test('actual duration remains visible while teacher pay minutes control recognized hours',()=>{
 const input=rows([{...lesson,payMinutes:60},{...lesson,id:'cancel',kind:'cancel',payMinutes:0}]);
 const s=buildPayrollSummary(input,meta,{teacherSettings:{'강사':{salaryMode:'hourly',hourlyRate:30000}}});
 assert.equal(s.rows[0].hours,2);assert.equal(s.rows[0].recognizedHours,1);assert.equal(s.rows[1].hours,2);assert.equal(s.rows[1].recognizedHours,0);assert.equal(s.kpi.pureTeachingHours,1);assert.equal(s.kpi.estimatedPay,30000);
});

test('published deletion survives draft cleanup and stale history/re-import without hiding another student',()=>{
 const old=[{studentId:'student',lessons:[lesson]},{studentId:'other',lessons:[{...lesson,studentId:'other'}]}];
 const current=[{studentId:'student',lessons:[],publishedDeletedIds:['one']}];
 assert.equal(combineLessons(current,old,[]).length,1);
 assert.equal(combineLessons(current,old,[{lesson}])[0].studentId,'other');
});

test('successive reads reflect edits, fee changes, new lessons and published deletions in totals',async()=>{
 const {createIntranetPayrollReader}=await import('../src/payroll/intranet.js');
 const data={students:[{_id:'student',name:'학생'}],intranetLegacyPeriods:[{studentId:'student',month:'2026-09',lessons:[lesson]}]};
 const db=collectionFixture(data);
 const reader=createIntranetPayrollReader(db);
 const summarize=async(overrides={})=>{const source=await reader.readMonth('26-09');return {source,...buildPayrollSummary(source.rows,meta,{ratioPercent:50,effectiveOverrides:overrides})};};
 const initial=await summarize();assert.equal(initial.kpi.netSales,60000);
 data.intranetLessonDrafts=[{month:'2026-09',lesson:{...lesson,end:'17:00',sourceMinutes:180,payMinutes:180,billMinutes:180}}];
 const edited=await summarize();assert.equal(edited.kpi.netSales,90000);assert.equal(edited.kpi.recognizedHours,3);assert.notEqual(initial.source.version,edited.source.version);assert.equal(initial.rows[0].rowKey,edited.rows[0].rowKey);
 data.intranetStudentFees=[{studentId:'student',month:'2026-09',assignments:[{kind:'lesson',target:'one',amount:100000,rateUnit:'perClass'}]}];
 assert.equal((await summarize()).kpi.netSales,100000);
 const manual={amountOverrides:[{rowKey:edited.rows[0].rowKey,amount:75000}]};
 const corrected=await summarize(manual);assert.equal(corrected.kpi.netSales,75000);assert.equal(corrected.rows[0].originalAmount,100000);
 data.intranetLessonDrafts.push({month:'2026-09',lesson:{...lesson,id:'new'}});
 assert.equal((await summarize()).rows.length,2);
 data.intranetStudentPeriods=[{studentId:'student',month:'2026-09',lessons:[],publishedDeletedIds:['one']}];
 const removed=await summarize(manual);assert.equal(removed.rows.length,1);assert.equal(removed.kpi.netSales,60000);assert.equal(removed.kpi.estimatedPay,30000);
 data.intranetLessonDrafts=[{month:'2026-09',lesson:{...lesson,id:'new',deletedAt:'today'}}];
 assert.equal((await summarize()).rows.length,0);
});

test('absence estimates respect source duration, per-class rates and teacher filters without changing settlement',()=>{
 const input=rows([lesson,{...lesson,id:'abs',kind:'absence',billMinutes:0,payMinutes:0},
 {...lesson,id:'class',teacher:'다른강사',kind:'absence',billMinutes:0,payMinutes:0,rate:80000,rateUnit:'perClass'}]);
 const summary=buildPayrollSummary(input,meta,{ratioPercent:50,teacherName:'강사'});
 assert.equal(summary.kpi.absenceEstimatedAmount,60000);
 assert.equal(summary.kpi.absenceEstimatedRatio,100);
 assert.equal(summary.kpi.netSales,60000);
 assert.equal(summary.kpi.estimatedPay,30000);
 assert.equal(summary.rows.find(r=>r.lessonId==='abs').amount,0);
 const other=buildPayrollSummary(input,meta,{teacherName:'다른강사'});
 assert.equal(other.kpi.absenceEstimatedAmount,80000);
 assert.equal(other.kpi.absenceEstimatedRatio,null);
});

test('absence estimate uses matching regular evidence and reports missing or conflicting prices',()=>{
 const abs={...lesson,id:'abs',kind:'absence',billMinutes:0,payMinutes:0,rate:null};
 const summary=ls=>buildPayrollSummary(rows(ls),meta,{}).kpi;
 assert.equal(summary([lesson,abs]).absenceEstimatedAmount,60000);
 assert.equal(summary([abs]).absenceUnknownCount,1);
 assert.equal(summary([lesson,{...lesson,id:'other',rate:40000},abs]).absenceUnknownCount,1);
 assert.equal(summary([{...lesson,studentId:'someone-else'},abs]).absenceUnknownCount,1);
 assert.equal(summary([{...lesson,teacher:'다른강사'},abs]).absenceUnknownCount,1);
});

test('absence estimates recover configured fees without billing the absent lesson',async()=>{
 const {createIntranetPayrollReader}=await import('../src/payroll/intranet.js');
 const data={students:[{_id:'student',name:'학생'}],intranetLegacyPeriods:[{studentId:'student',month:'2026-09',lessons:[{...lesson,kind:'absence',rate:0,billMinutes:0,payMinutes:0}]}],intranetStudentFees:[{studentId:'student',month:'2026-09',assignments:[{kind:'lesson',target:'one',amount:85000,rateUnit:'perClass'}]}]};
 const db=collectionFixture(data);
 const source=await createIntranetPayrollReader(db).readMonth('26-09');
 const summary=buildPayrollSummary(source.rows,meta,{});
 assert.equal(summary.kpi.absenceEstimatedAmount,85000);
 assert.equal(summary.kpi.netSales,0);
 assert.equal(summary.kpi.estimatedPay,0);
 assert.equal(source.rows[0].amount,0);
});

test('legacy absence estimate applies discount and never borrows another month',()=>{
 const abs={...rows([{...lesson,kind:'absence',billMinutes:0,payMinutes:0}])[0],source:'legacy',discount:10};
 const summary=buildPayrollSummary([abs],meta,{});
 assert.equal(summary.kpi.absenceEstimatedAmount,54000);
 const unknown={...abs,absenceRate:null,rate:0};
 const previous={...rows([lesson])[0],classDateKey:'2026-08-03'};
 assert.equal(buildPayrollSummary([unknown,previous],meta,{}).kpi.absenceUnknownCount,1);
});


test('intranet discounts retain exact net rounding, including one percent and fractional percent',()=>{
 for(const percent of [0.5,1,10,50,100]) {
  const base=333, amount=Math.round(base*(1-percent/100));
  const input=rows([{...lesson,rate:base,rateUnit:'perClass',studentDiscount:{base,amount,percent}}]);
  const summary=buildPayrollSummary(input,meta,{ratioPercent:50});
  assert.equal(summary.kpi.grossSales,base);
  assert.equal(summary.kpi.netSales,amount);
  assert.equal(summary.kpi.discount,base-amount);
  assert.equal(summary.kpi.estimatedPay,Math.round(amount*0.5));
 }
});

test('current intranet projections include inherited class fees, automatic billing and saved student discounts',async()=>{
 const {createIntranetPayrollReader}=await import('../src/payroll/intranet.js');
 const data={students:[{_id:'student',name:'학생'}],intranetStudentPeriods:[{studentId:'student',month:'2026-09',lessons:[{...lesson,rate:null,billMinutes:null,warnings:['특이사항 확인'],note:'학생 등원 확인'}]}],
 intranetStudentFees:[{studentId:'student',month:'2026-08',assignments:[{kind:'class',target:lesson.className,amount:30000,rateUnit:'perHour'}]}],
 intranetStudentDiscounts:[{_id:'student',policies:[{month:'2026-09',percent:10,specialHourly:null,courses:[],reason:'할인'},{month:'2026-10',percent:50,specialHourly:null,courses:[],reason:'다음 달'}]}]};
 const db=collectionFixture(data);
 const source=await createIntranetPayrollReader(db).readMonth('26-09');
 const summary=buildPayrollSummary(source.rows,meta,{ratioPercent:50});
 assert.equal(source.rows[0].sourcePending,false);
 assert.equal(summary.rows[0].discountReason,"할인");
 assert.equal(summary.kpi.grossSales,60000);assert.equal(summary.kpi.discount,6000);
 assert.equal(summary.kpi.netSales,54000);assert.equal(summary.kpi.estimatedPay,27000);
});

test('reviewed single-individual booked time is payable but unvalidated overtime stays pending',()=>{
 const approved={...lesson,className:'수학-개별-강사T-2h',singleIndividual:{bookedMinutes:180},billMinutes:180,payMinutes:180,rateUnit:'perHour'};
 assert.equal(rows([approved])[0].sourcePending,false);
 assert.equal(rows([approved])[0].payHours,3);
 assert.equal(rows([{...approved,singleIndividual:{bookedMinutes:240}}])[0].sourcePending,true);
});

test('absence is never pending, suspected, income or pay despite missing fee/time or manual recognition',()=>{
 const input=rows([{...lesson,kind:'absence',rate:null,payMinutes:null}]);
 assert.equal(input[0].sourcePending,false);assert.equal(input[0].amount,0);
 const summary=buildPayrollSummary(input,meta,{recognitionOverrides:[{rowKey:input[0].rowKey,recognized:true}]});
 assert.equal(summary.rows[0].recognized,false);assert.equal(summary.rows[0].suspectedRateMismatch,false);assert.equal(summary.kpi.estimatedPay,0);assert.equal(summary.kpi.netSales,0);
});

test('teacher finalization uses stored terms, rejects stale source or changed calculation, and requires admin',async()=>{
 let version='v1',saved=null,input=rows([lesson]);const store={getSettings:async()=>({}),getOverrides:async()=>({}),saveFinalization:async args=>{saved=args.snapshot;return {success:true,id:'snapshot'};}};
 const h=createPayrollHandlers({store,sheets:{listPayrollMonths:async()=>[]},intranet:{readMonth:async()=>({rows:input,version})},now:()=>new Date('2026-10-09')});
 const summary=await h.getPayrollMonthSummary({monthName:'26-09'});
 const p={monthName:'26-09',clientRequestId:'finalize-teacher',expectedSourceVersion:summary.cache.sheetVersion,expectedOverrideSignature:summary.overrideSignature,expectedFinalizationVersion:summary.finalizationVersion};
 assert.equal((await h.savePayrollFinalization(p,{role:'STAFF'})).success,false);
 assert.equal((await h.savePayrollFinalization({...p,expectedFinalizationVersion:'wrong'},{role:'ADMIN'})).success,false);
 assert.equal((await h.savePayrollFinalization(p,{role:'ADMIN'})).success,true);assert.equal(saved.kpi.estimatedPay,30000);
 version='v2';assert.equal((await h.savePayrollFinalization(p,{role:'ADMIN'})).success,false);
 input=rows([{...lesson,rate:null}]);const pending=await h.getPayrollMonthSummary({monthName:'26-09'});
 assert.equal((await h.savePayrollFinalization({...p,expectedSourceVersion:'v2',expectedFinalizationVersion:pending.finalizationVersion},{role:'ADMIN'})).success,false);
});

function historicalReaderFixture(history, current, extra={}) {
 const data={students:[{_id:'student',name:'학생'}],intranetLegacyPeriods:[{studentId:'student',month:'2026-08',lessons:history},{studentId:'student',month:'2026-09',lessons:current}],...extra};
 return {data,db:collectionFixture(data)};
}
test('payroll inherits confirmed historical tariffs, applies destination discount once and reflects history changes',async()=>{
 const {createIntranetPayrollReader}=await import('../src/payroll/intranet.js');
 const past={...lesson,id:'past',date:'2026-08-03',className:'수학-1:1-강사',rate:100000};
 const current={...lesson,className:past.className,rate:null,reviewed:false};
 const {db,data}=historicalReaderFixture([past],[current],{intranetStudentDiscounts:[{_id:'student',policies:[{month:'2026-09',percent:10,courses:[],reason:'월 할인'}]}]});
 const reader=createIntranetPayrollReader(db);const first=await reader.readMonth('26-09');
 assert.equal(first.rows.length,1);assert.equal(first.rows[0].sourcePending,false);assert.equal(first.rows[0].amount,200000);
 const summary=buildPayrollSummary(first.rows,meta,{ratioPercent:50});
 assert.equal(summary.kpi.netSales,180000);assert.equal(summary.kpi.estimatedPay,90000);
 data.intranetLegacyPeriods[0].lessons[0].rate=120000;
 const revised=await reader.readMonth('26-09');assert.equal(revised.rows[0].amount,240000);assert.notEqual(first.version,revised.version);
 data.intranetLegacyPeriods[0].lessons=[];
 assert.equal((await reader.readMonth('26-09')).rows[0].sourcePending,true);
});
test('priced absence makeup counts once while the original absence and unresolved makeup stay separate',async()=>{
 const {createIntranetPayrollReader}=await import('../src/payroll/intranet.js');
 const makeup={...lesson,id:'makeup',date:'2026-09-14',start:'17:00',end:'19:00',kind:'absenceMakeup',status:'결석보강',
   reviewed:false,rate:31250,rateOverride:31250,warnings:['출결 결석보강: 청구 기준 확인','특이사항 확인']};
 const absent={...lesson,id:'absent',date:'2026-09-11',kind:'absence',status:'결석예고',payMinutes:0,billMinutes:0};
 const unknown={...makeup,id:'unpriced',className:'영어-1:1-다른강사T',teacher:'다른강사',rate:null,rateOverride:undefined};
 const {db}=historicalReaderFixture([],[absent,makeup,unknown]);
 const {rows}=await createIntranetPayrollReader(db).readMonth('26-09');
 assert.deepEqual(rows.map(r=>[r.amount,r.payHours,r.sourcePending,r.sourceRecognized]),[
   [0,0,false,false],[62500,2,false,true],[0,2,true,false]
 ]);
 const summary=buildPayrollSummary(rows,meta,{ratioPercent:50});
 assert.equal(summary.kpi.netSales,62500);
 assert.equal(summary.kpi.recognizedHours,2);
});

test('individual four-hour fees cannot fill a missing one-to-one two-hour tariff',async()=>{
 const {createIntranetPayrollReader}=await import('../src/payroll/intranet.js');
 const {db}=historicalReaderFixture([{...lesson,id:'past',date:'2026-08-03',className:'사회-개별-강사',sourceMinutes:240,billMinutes:240,payMinutes:240,start:'14:00',end:'18:00',rate:28125}],[{...lesson,className:'사탐-1:1-강사',rate:null,reviewed:false}]);
 const result=await createIntranetPayrollReader(db).readMonth('26-09');
 assert.equal(result.rows[0].sourcePending,true);assert.match(result.rows[0].sourcePendingReason,/수업유형·강사·시간/);
 assert.equal(buildPayrollSummary(result.rows,meta,{ratioPercent:50}).kpi.netSales,0);
});
test('conflicting prior confirmed tariffs remain pending with an actionable reason',async()=>{
 const {createIntranetPayrollReader}=await import('../src/payroll/intranet.js');
 const {db}=historicalReaderFixture([{...lesson,id:'past1',date:'2026-08-03'},{...lesson,id:'past2',date:'2026-08-04',rate:40000}],[{...lesson,rate:null,reviewed:false}]);
 const result=await createIntranetPayrollReader(db).readMonth('26-09');
 assert.equal(result.rows[0].sourcePending,true);assert.match(result.rows[0].sourcePendingReason,/서로 다름/);
});
test('pending reasons separate missing tariff and invalid teacher minutes; midnight end retains payable duration',()=>{
 assert.match(rows([{...lesson,payMinutes:null}])[0].sourcePendingReason,/강사 인정시간/);
 const midnight=rows([{...lesson,start:'22:00',end:'24:00'}])[0];
 assert.equal(midnight.endMinutes,1440);assert.equal(midnight.sourcePending,false);
 const summary=buildPayrollSummary([midnight],meta,{teacherSettings:{'강사':{salaryMode:'hourly',hourlyRate:30000}}});
 assert.equal(summary.kpi.pureTeachingHours,2);assert.equal(summary.kpi.estimatedPay,60000);
 assert.equal(rows([{...lesson,start:'24:00',end:'24:00'}])[0].startMinutes,null);
});

test('concurrent month reads share collection I/O while force refresh starts independent reads',async()=>{
 const {createIntranetPayrollReader}=await import('../src/payroll/intranet.js');
 let reads=0;const resolvers=[];
 const db=collectionFixture({}, () => { reads++; return new Promise(resolve => resolvers.push(resolve)); });
 const reader=createIntranetPayrollReader(db);
 const a=reader.readMonth('26-09'),b=reader.readMonth('26-10');
 assert.equal(reads,11);
 const fresh=reader.readMonth('26-09',{forceRefresh:true});assert.equal(reads,22);
 resolvers.forEach(resolve=>resolve());await Promise.all([a,b,fresh]);
});


test('a draft past 5,000 documents is included, and an interrupted read can be retried', async () => {
  const {createIntranetPayrollReader} = await import('../src/payroll/intranet.js');
  const {data} = historicalReaderFixture([], [lesson]);
  let fail = true;
  const base = collectionFixture(data);
  const db = { collection(name) {
    if (name !== 'intranetLessonDrafts') return base.collection(name);
    return { async *stream() {
      for (let i = 0; i < 5000; i++) yield {id:String(i), data:() => ({})};
      if (fail) throw new Error('stream interrupted');
      yield {id:'last', data:() => ({month:'2026-09', lesson:{...lesson, rate:40000}})};
    } };
  } };
  const reader = createIntranetPayrollReader(db);
  await assert.rejects(reader.readMonth('26-09'), /stream interrupted/);
  fail = false;
  const result = await reader.readMonth('26-09');
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].amount, 80000);
});

test('indexed historical snapshot preserves query isolation and read limits',async()=>{
 const {snapshotDatabase}=await import('../src/payroll/intranet.js');
 const records=[{_documentId:'a',studentId:'one',month:'2026-08'},{_documentId:'b',studentId:'two',month:'2026-09'},{_documentId:'c',studentId:'one',month:'2026-09'}];
 const db=snapshotDatabase({history:records});
 const base=db.collection('history');
 const one=base.where('studentId','==','one');
 assert.deepEqual((await one.limit(1).get()).docs.map(d=>d.id),['a']);
 assert.deepEqual((await one.get()).docs.map(d=>d.id),['a','c']);
 assert.deepEqual((await one.where('month','==','2026-09').get()).docs.map(d=>d.id),['c']);
 assert.equal((await base.get()).size,3);
 assert.equal((await db.doc('history/b').get()).data(),records[1]);
 assert.equal((await db.doc('history/missing').get()).data(),undefined);
 assert.equal((await base.where('studentId','==','missing').get()).size,0);
});

test('partitioned projection matches shared calculator across students, aliases, absences and discounts',async()=>{
 const {projectedPayrollFeeRows}=await import('../src/payroll/intranet.js');
 const {projectMonthlyLessons}=await import('../src/tuition/accrual-projection.js');
 const students=Array.from({length:30},(_,i)=>({id:'s'+i,canonicalId:'canonical'+i}));
 const periods=Object.fromEntries(students.map((s,i)=>[s.canonicalId,{assignments:[],discountPolicy:{month:'2026-09',percent:i%3*5,specialHourly:null,courses:[],reason:'할인'}}]));
 const lessons=Array.from({length:600},(_,i)=>{
   const kind=['regular','late','absence','cancel','cancelMakeup','free'][Math.floor(i/30)%6];
   return {...lesson,id:'l'+i,studentId:i%2?students[i%30].id:students[i%30].canonicalId,date:'2026-09-'+String(1+Math.floor(i/30)).padStart(2,'0'),kind,billMinutes:['absence','cancelMakeup','free'].includes(kind)?0:120,payMinutes:kind==='absence'?0:120};
 });
 // Identical lesson IDs from different students must retain their own tariff.
 lessons[1]={...lessons[1],id:lessons[0].id,rate:40000};
 const actual=projectedPayrollFeeRows(lessons,students,{periods},'2026-09');
 for(const student of students) {
   const own=lessons.filter(l=>l.studentId===student.id || l.studentId===student.canonicalId).map(l=>({...l,studentId:student.id}));
   assert.deepEqual(actual.filter(l=>l.studentId===student.id),projectMonthlyLessons(own,student.id,'2026-09',periods[student.canonicalId],{},true));
 }
 assert.deepEqual(actual.map(l=>l.id),lessons.map(l=>l.id));
});

test('calculation reuse rereads source on force refresh and invalidates on edits and deletion',async()=>{
 const {createIntranetPayrollReader}=await import('../src/payroll/intranet.js');
 let reads=0;
 const data={students:[{_id:'student',name:'학생'}],intranetLegacyPeriods:[{studentId:'student',month:'2026-09',lessons:[lesson]}]};
 const db=collectionFixture(data, () => { reads++; });
 const reader=createIntranetPayrollReader(db);
 const first=await reader.readMonth('26-09');assert.equal(first.timings.calculationCacheHit,false);
 first.rows[0].amount=999;
 const second=await reader.readMonth('26-09',{forceRefresh:true});assert.equal(reads,22);assert.equal(second.timings.calculationCacheHit,true);assert.equal(second.rows[0].amount,60000);
 data.intranetLegacyPeriods[0].lessons[0]={...lesson,rate:40000};
 const edited=await reader.readMonth('26-09',{forceRefresh:true});assert.equal(edited.timings.calculationCacheHit,false);assert.equal(edited.rows[0].amount,80000);
 data.intranetLegacyPeriods=[];
 const deleted=await reader.readMonth('26-09',{forceRefresh:true});assert.equal(deleted.timings.calculationCacheHit,false);assert.equal(deleted.rows.length,0);
});

test('monthly exception rates use verified single-individual status and preserve other months',()=>{
 const input=rows([lesson,{...lesson,id:'solo',billMinutes:180,payMinutes:180,rateUnit:'perHour',singleIndividual:{bookedMinutes:180}},
   {...lesson,id:'private',className:'사회-1:1-강사',rateUnit:'perClass',rate:250000}]);
 for(const salaryMode of ['ratio','hourly']){
   const patch={monthName:'26-09',updates:[{teacher:'강사',salaryMode,ratioPercent:50,hourlyRate:20000,monthRule:{private:100,single:70},expectedRuleAt:''}]};
   const settings=applyPayrollSettingsUpdates({},patch,'2026-09-01',{name:'담당자',uid:'u'});
   const s=buildPayrollSummary(input,meta,{teacherSettings:settings});
   assert.equal(s.kpi.estimatedPay,250000+63000+(salaryMode==='hourly'?40000:30000));
   assert.equal(s.calendar.weeks.flat().find(d=>d?.day===3).settlementAmount,s.kpi.estimatedPay);
   assert.equal(settings['강사'].monthlyRules['26-09'].history[0].by,'담당자');
   assert.throws(()=>applyPayrollSettingsUpdates(settings,{...patch,updates:[{...patch.updates[0],monthRule:{private:null,single:null}}]},'later'),/다른 근무자/);
   assert.equal(buildPayrollSummary(input,parsePayrollMonthName('26-10'),{teacherSettings:settings}).rows.find(r=>r.lessonId==='private').settlementPercentApplied,salaryMode==='ratio'?50:0);
 }
});

test('pending hourly pay keeps monthly percentages including fractional rates and zero', () => {
  const input = rows([
    {...lesson, id:'solo', rateUnit:'perHour', billMinutes:180, payMinutes:180, singleIndividual:{bookedMinutes:180}},
    {...lesson, id:'private', className:'사회-1:1-강사', rateUnit:'perClass', rate:250000}
  ]);
  const apply = single => applyPayrollSettingsUpdates({}, {monthName:'26-09', updates:[{
    teacher:'강사', salaryMode:'hourly', hourlyRate:null, expectedRuleAt:'', monthRule:{single, private:100}
  }]}, '2026-09-01T00:00:00Z', {name:'담당자', uid:'u'});
  for (const single of [0, 64.25, 70, 100]) {
    const summary = buildPayrollSummary(input, meta, {teacherSettings:apply(single)});
    assert.equal(summary.rows.find(row => row.lessonId === 'solo').settlementPercentApplied, single);
    assert.equal(summary.kpi.estimatedPay, 250000 + Math.round(90000 * single / 100));
  }
  for (const single of [-1, 100.01, 70.001]) assert.throws(() => apply(single), /예외 비율/);
});

test('linked cancellation makeup uses original price when its own charge is unresolved', async () => {
  const { priceCancellationMakeups } = await import('../src/payroll/makeup.js');
  const original = {...lesson, kind: 'cancel', payMinutes: 0};
  const makeup = {...lesson, id: 'replacement', date: '2026-09-04', kind: 'cancelMakeup', rate: null, reviewed: false};
  const inputs = rows([original, makeup]);
  const [result] = priceCancellationMakeups([inputs[1]], inputs);
  assert.equal(result.sourcePending, false);
  assert.equal(result.amount, 60000);
  assert.equal(result.billingAmount, 0);
  assert.equal(rows([{...makeup, payMinutes: null}])[0].sourcePending, true);
});

test('tuition teacher report counts published charges with saved corrections independently of payroll eligibility',async()=>{
 const {studentLessonSales}=await import('../src/tuition/lesson-sales.js');
 const unpublished={...lesson,id:'unsent',rate:100000};
 const history=[{month:'2026-09',studentId:'student',lessons:[lesson,{...lesson,id:'missing',teacher:'강사2',className:'영어-1:1-강사2',date:'2026-09-05',rate:null}]}];
 const current=[{month:'2026-09',studentId:'student',lessons:[unpublished]}];
 const drafts=[{month:'2026-09',revision:1,lesson:{...lesson,rate:40000,rateOverride:40000,payMinutes:120}}];
 const teachers=studentLessonSales({month:'2026-09',history,current,drafts,periods:{},decisions:{},linked:new Set(['student'])});
 assert.deepEqual(teachers,[{name:'강사',count:1,gross:80000,discount:0,net:80000,pendingCount:0},{name:'강사2',count:0,gross:0,discount:0,net:0,pendingCount:1}]);
 const intranet={readMonth:async(_month,options)=>{assert.equal(options.tuitionSales,true);return {teachers};}};
 const handlers=createPayrollHandlers({store:{},sheets:{listPayrollMonths:async()=>[]},intranet,now:()=>new Date('2026-09-10')});
 assert.deepEqual(await handlers.getTuitionTeacherSales({monthName:'26-09'}),{success:true,teachers});
});

test('verified single-individual cancellation makeup settles the booked hours once without billing again', async () => {
  const {priceCancellationMakeups} = await import('../src/payroll/makeup.js');
  const original = {...lesson, kind:'cancel', end:'17:00', sourceMinutes:180, payMinutes:0, billMinutes:180, rate:87500, rateUnit:'perClass'};
  const replacement = {...lesson, id:'solo-makeup', date:'2026-09-05', kind:'cancelMakeup', billMinutes:0, payMinutes:180,
    singleIndividual:{bookedMinutes:180}, rateUnit:'perClass'};
  const extra = {...replacement, id:'extra', date:'2026-09-06', end:'15:00', sourceMinutes:60, payMinutes:60, singleIndividual:null};
  const inputs = rows([original,replacement,extra]);
  const links = [replacement,extra].map(l=>({studentId:l.studentId, makeupId:l.id, originalId:original.id}));
  const priced = priceCancellationMakeups(inputs,inputs,links);
  assert.equal(priced[1].sourcePending,false);
  assert.equal(priced[1].sourceRecognized,true);
  assert.equal(priced[1].hours,2);
  assert.equal(priced[1].payHours,3);
  assert.equal(priced[1].amount,87500);
  assert.equal(priced[1].billingAmount,0);
  assert.match(priced[2].sourcePendingReason,/초과/);
  const summary=buildPayrollSummary(priced,meta,{salaryMode:'ratio',ratioPercent:50});
  assert.equal(summary.kpi.recognizedHours,3);
  assert.equal(summary.kpi.netSales,87500);
  assert.equal(summary.kpi.estimatedPay,43750);
  assert.equal(summary.kpi.lessonCharges.total.net,87500);
  const options={salaryMode:'ratio',ratioPercent:50,teacherSettings:{__suspicionRules:{rules:[
    {classType:'개별',hours:2,rate:62500},{classType:'개별',hours:3,rate:87500}
  ]}}};
  assert.equal(buildPayrollSummary(priced,meta,options).rows[1].suspectedRateMismatch,false);
  const wrongPrice=priced.map(r=>r.lessonId===replacement.id?{...r,amount:120000,rate:60000}:r);
  assert.equal(buildPayrollSummary(wrongPrice,meta,options).rows[1].suspectedRateMismatch,true);

  for (const changed of [{singleIndividual:null},{singleIndividual:{bookedMinutes:240}}]) {
    const invalid=rows([original,{...replacement,...changed}]);
    assert.equal(priceCancellationMakeups(invalid,invalid,links)[1].sourcePending,true);
  }
});

test('a linked advance makeup crossing month-end transfers the next month fee only once',async()=>{
 const {createIntranetPayrollReader}=await import('../src/payroll/intranet.js');
 const early={...lesson,id:'early',date:'2026-08-31',kind:'cancelMakeup',status:'당취보충',billMinutes:0,rate:0};
 const canceled={...lesson,id:'original',date:'2026-09-01',kind:'cancel',status:'당일취소',payMinutes:0,rate:30000};
 const duplicate={...early,id:'duplicate',date:'2026-09-03',note:'9/1 당취'};
 const link={originalId:canceled.id,originalDate:canceled.date,makeupId:early.id,makeupDate:early.date};
 const {db,data}=historicalReaderFixture([early],[canceled,duplicate],{intranetMakeupLinks:[{studentId:'student',links:[link]}]});
 const reader=createIntranetPayrollReader(db);
 const august=await reader.readMonth('26-08');
 assert.equal(august.rows.length,1);
 const [row]=august.rows;
 assert.deepEqual([row.sourcePending,row.payHours,row.amount,row.billingAmount,row.makeupOriginalDate],[false,2,60000,0,canceled.date]);
 const september=await reader.readMonth('26-09');
 assert.equal(september.rows.find(r=>r.lessonId==='original').billingAmount,60000);
 assert.match(september.rows.find(r=>r.lessonId==='duplicate').sourcePendingReason,/초과/);
 data.intranetMakeupLinks[0].links[0]={...link,automatic:true};
 assert.equal((await reader.readMonth('26-08')).rows[0].sourcePending,true);
});
