import test from 'node:test';
import assert from 'node:assert/strict';
import {priceCancellationMakeups} from '../src/payroll/makeup.js';
import {buildPayrollSummary,parsePayrollMonthName} from '../src/payroll/normalizers.js';
const original={rowKey:'original',lessonId:'original',studentId:'student',teacher:'강사',subject:'영어',classType:'개별',lessonKind:'cancel',classDateKey:'2026-09-03',start:'15:00',startMinutes:900,endMinutes:1080,billingHours:3,hours:3,payHours:0,amount:87500,discount:.1,sourcePending:false};
const makeup={...original,rowKey:'makeup',lessonId:'makeup',lessonKind:'cancelMakeup',classDateKey:'2026-09-05',billingHours:0,payHours:3,amount:0,discount:0,note:'9/3 당취 보충',source:'intranet',attendanceCode:'보강',sourceRecognized:true};
test('makeup transfers discounted original fee, keeping student charge zero',()=>{
 const r=priceCancellationMakeups([makeup],[original,makeup])[0];assert.equal(r.amount,87500);assert.equal(r.discount,.1);assert.equal(r.billingAmount,0);assert.equal(r.makeupOriginalDate,'2026-09-03');assert.equal(r.sourceRecognized,true);
 const s=buildPayrollSummary([r],parsePayrollMonthName('26-09'),{ratioPercent:50});assert.equal(s.kpi.netSales,78750);assert.equal(s.kpi.estimatedPay,39375);
});
test('partial makeup uses original fee per minute and caps total replacement hours',()=>{
 const a={...makeup,hours:1,payHours:1},b={...makeup,rowKey:'b',lessonId:'b',classDateKey:'2026-09-06',hours:2,payHours:2},c={...makeup,rowKey:'c',lessonId:'c',classDateKey:'2026-09-07',hours:1,payHours:1};
 const out=priceCancellationMakeups([a,b,c],[original,a,b,c]);assert.equal(out[0].amount,29167);assert.equal(out[1].amount,58333);assert.equal(out[2].sourcePending,true);assert.match(out[2].sourcePendingReason,/초과/);
});
test('legacy imported zero hours recover from actual clock times; explicit zero pay remains excluded',()=>{
 const legacy={...makeup,hours:0,payHours:0,legacyZeroMakeup:true};const r=priceCancellationMakeups([legacy],[original,legacy])[0];assert.equal(r.hours,3);assert.equal(r.payHours,3);assert.equal(r.amount,87500);
 const zero={...makeup,payHours:0};const z=priceCancellationMakeups([zero],[original,zero])[0];assert.equal(z.payHours,0);assert.equal(z.sourceRecognized,false);assert.equal(z.amount,0);
});
test('ambiguous, mismatched and missing originals require review instead of invented prices',()=>{
 const duplicate={...original,rowKey:'other',lessonId:'other'};
 assert.equal(priceCancellationMakeups([makeup],[original,duplicate,makeup])[0].sourcePending,true);
 assert.equal(priceCancellationMakeups([makeup],[{...original,teacher:'다른 강사'},makeup])[0].sourcePending,true);
 assert.equal(priceCancellationMakeups([makeup],[makeup])[0].sourcePending,true);
 const selected=priceCancellationMakeups([makeup],[original,duplicate,makeup],[{studentId:'student',makeupId:'makeup',originalId:'original'}])[0];assert.equal(selected.amount,87500);
});
test('a saved link can bridge subject labels for one canceled segment', () => {
  const segment = {...original, subject:'과학', billingHours:1, hours:1, amount:29167, discount:0};
  const replacement = {...makeup, subject:'기타', hours:1, payHours:1};
  const evidence = [segment, replacement];
  const link = {studentId:segment.studentId, originalId:segment.lessonId, makeupId:replacement.lessonId,
    originalDate:segment.classDateKey, makeupDate:replacement.classDateKey};
  const price = links => priceCancellationMakeups([replacement], evidence, links)[0];
  assert.equal(price([]).sourcePending, true);
  assert.equal(price([{...link, originalDate:replacement.classDateKey}]).sourcePending, true);
  const priced = price([link]);
  assert.equal(priced.sourcePending, false);
  assert.equal(priced.subject, '과학');
  assert.equal(priced.payHours, 1);
  assert.equal(priced.amount, 29167);
  assert.equal(priced.billingAmount, 0);
});

test('previous month cancellation and chained zero-charge cancellation resolve original amount only once',()=>{
 const previous={...original,classDateKey:'2026-08-23'},zero={...original,rowKey:'zero',lessonId:'zero',classDateKey:'2026-08-28',amount:0};
 const m={...makeup,note:'8/23 당취=>8/28 보충 당취=> 에 대한 보충'};assert.equal(priceCancellationMakeups([m],[previous,zero,m])[0].amount,87500);
 const priorMakeup={...makeup,rowKey:'prior',lessonId:'prior',classDateKey:'2026-08-25',note:'8/23 당취 보충'};assert.equal(priceCancellationMakeups([m],[previous,priorMakeup,m])[0].sourcePending,true);
});
test('other makeup kinds are not repriced',()=>{const r={...makeup,lessonKind:'absenceMakeup'};assert.deepEqual(priceCancellationMakeups([r],[original,r]),[r]);});

test('day-only cancellation memo resolves the previous month without guessing another date',()=>{const o={...original,classDateKey:'2026-08-29'},other={...original,rowKey:'other',lessonId:'other',classDateKey:'2026-08-22'},m={...makeup,classDateKey:'2026-09-02',note:'29일 당취에 대한 보충'};assert.equal(priceCancellationMakeups([m],[o,other,m])[0].makeupOriginalDate,'2026-08-29');});
test('workbook keeps transferred payroll amount out of billed gross total',async()=>{
 const {buildMonthlyWorkbook}=await import('../src/payroll/workbook.js');const {default:ExcelJS}=await import('exceljs');
 const r=priceCancellationMakeups([{...makeup,name:'학생',className:'영어-개별',rateUnit:'perHour'}],[original,makeup])[0];
 const summary=buildPayrollSummary([r],parsePayrollMonthName('26-09'),{ratioPercent:50});const out=await buildMonthlyWorkbook({month:'2026-09',summary,teachers:[]});
 const wb=new ExcelJS.Workbook();await wb.xlsx.load(out.buffer);assert.equal(wb.getWorksheet('전체결산').getCell('K2').result,78750);assert.equal(wb.getWorksheet('전체결산').getCell('N2').value,0);assert.equal(out.stats.grossTotal,0);
});

test('a staff-linked 1:1 cancellation funds the individual makeup segment, without billing it twice', () => {
  const date = '2026-11-17';
  const canceled = {...original, source:'intranet', classType:'1:1', attendanceCode:'당일취소', sourceRecognized:false, classDateKey:date, start:'17:00',startMinutes:1020,endMinutes:1080, hours:1,billingHours:1,amount:50000,billingAmount:50000,discount:0};
  const attended = {...canceled, rowKey:'attended', lessonId:'attended', lessonKind:'regular', attendanceCode:'출석', sourceRecognized:true, start:'18:00',startMinutes:1080,endMinutes:1140,payHours:1};
  const replacement = {...makeup,classDateKey:date,start:'19:00',startMinutes:1140,endMinutes:1200,hours:1,payHours:1,note:''};
  const prior = {...canceled,rowKey:'prior',lessonId:'prior',classDateKey:'2026-11-03'};
  const link = {studentId:'student',originalId:canceled.lessonId,makeupId:replacement.lessonId,originalDate:date,makeupDate:date};
  const price = links => priceCancellationMakeups([canceled, attended, replacement],[prior,canceled,attended,replacement],links);
  for (const links of [[],[{...link,automatic:true}],[{...link,originalId:attended.lessonId}],[{...link,originalDate:prior.classDateKey}],[{...link,studentId:'other'}]]) {
    assert.equal(price(links)[2].sourcePending,true);
  }
  const rows = price([link]);
  assert.deepEqual([rows[2].sourcePending,rows[2].sourceRecognized,rows[2].classType,rows[2].payHours,rows[2].amount,rows[2].billingAmount],[false,true,'개별',1,50000,0]);
  const summary=buildPayrollSummary(rows,parsePayrollMonthName('26-11'),{salaryMode:'hourly',hourlyRate:30000});
  assert.equal(summary.kpi.lessonCharges.total.net,100000);
  assert.equal(summary.kpi.pureTeachingHours,2);
});

test('a saved advance makeup uses the selected next-day cancellation, never a memo or an automatic future match', () => {
  const canceled = {...original, source:'intranet', attendanceCode:'당일취소', sourceRecognized:false, classDateKey:'2026-11-12', discount:0, billingAmount:87500};
  const replacement = {...makeup, classDateKey:'2026-11-11', note:'11/10 당취에 대한 보충', billingAmount:0};
  const absence = {...canceled, rowKey:'absence', lessonId:'absence', lessonKind:'absence', attendanceCode:'결석예고', classDateKey:'2026-11-10', amount:0, billingAmount:0};
  const link = {studentId:'student', originalId:canceled.lessonId, originalDate:canceled.classDateKey, makeupId:replacement.lessonId, makeupDate:replacement.classDateKey};
  const price = (links, source=canceled, other=[]) => priceCancellationMakeups([absence,replacement,source,...other], [absence,replacement,source,...other], links);
  const later = {...replacement, rowKey:'later', lessonId:'later', classDateKey:'2026-11-13', note:'11/12 당취'};
  const rows = price([link],canceled,[later]);
  assert.deepEqual([rows[1].sourcePending, rows[1].sourceRecognized, rows[1].payHours, rows[1].amount, rows[1].billingAmount, rows[1].makeupOriginalDate], [false,true,3,87500,0,'2026-11-12']);
  assert.match(rows[3].sourcePendingReason,/초과/);
  const summary = buildPayrollSummary(rows,parsePayrollMonthName('26-11'),{ratioPercent:50});
  assert.equal(summary.kpi.netSales,87500);
  assert.equal(summary.kpi.lessonCharges.total.net,87500);
  assert.equal(summary.kpi.estimatedPay,43750);
  for (const links of [[], [{...link,automatic:true}], [{...link,originalDate:'2026-11-10'}], [{...link,makeupDate:'2026-11-10'}], [{...link,originalId:'absence'}]]) {
    assert.equal(price(links)[1].sourcePending,true);
  }
  for (const source of [{...canceled,studentId:'other'}, {...canceled,teacher:'다른강사'}, {...canceled,amount:0}]) assert.equal(price([link],source)[1].sourcePending,true);
});
