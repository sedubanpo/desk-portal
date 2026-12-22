const test=require('node:test');
const assert=require('node:assert/strict');
const {monthData,compare,ranks,coverage}=require('../docs/schedule-insights.js');
const shift=(worker,start,end,num=1,props={})=>({worker,start,end,date:'2026-12-'+String(num).padStart(2,'0'),...props});
const days=monthData('2026-12',[
  shift('가','09:00','12:00'),shift('가','10:30','12:30'),shift('가','14:00','17:00'),
  shift('나','11:45','15:15'),shift('나','12:00','13:00'),
  shift('가','09:00','11:00',2),shift('나','11:00','13:00',2),shift('가','09:00','10:30',3),
  shift('다','09:00','12:00',2,{unavailable:true}),shift('다','11:00','12:00',3,{resident:true}),
  shift('다','12:00','12:00'),shift('다','12:60','19:00'),shift('다','09:00','12:00',32),
  shift('다','11:00','10:00'),shift('다','',''),{...shift('다','13:00','15:00'),date:'2026-11-30'}
]);
test('union of split and duplicate shifts uses exact minutes and counts a touching boundary as zero',()=>{
  const pair=compare(days,'가','나');
  assert.deepEqual(pair.rows[0].together,[[705,750],[840,915]]);
  assert.equal(pair.minutes,120);
  assert.equal(pair.union,810);
  assert.equal(pair.percent,14.8);
  assert.equal(pair.rows[1].minutes,0);
  assert.equal(compare(days,'나','가').percent,pair.percent);
  assert.equal(compare(days,'가','다').percent,0);
});
test('hours, unique days, shifts and weekdays ignore invalid and untimed entries',()=>{
  const rows=ranks(days);
  assert.deepEqual(rows.map(r=>[r.name,r.minutes,r.days,r.count]),[['가',600,3,5],['나',330,2,3]]);
  assert.deepEqual(rows[0].week,[0,1,1,1,0,0,0]);
  assert.equal(ranks(days.filter(d=>d.weekday===2))[0].minutes,120);
});
test('staffing counts people once per day, excluding dates with no schedules',()=>{
  const report=coverage(days,2);
  assert.equal(report.active.length,3);
  assert.deepEqual(report.low.map(d=>d.num),[3]);
  assert.equal(report.week[1].average,2);
  assert.equal(report.week[0].count,0);
  assert.equal(coverage(days,3).low.length,3);
});
test('identical shifts, leap year and empty months',()=>{
  const both=monthData('2026-12',[shift('가','23:30','24:00'),shift('나','23:30','24:00')]);
  assert.equal(compare(both,'가','나').percent,100);
  const leap=monthData('2028-02',[]);
  assert.equal(leap.length,29);
  assert.equal(compare(leap,'가','나').percent,0);
  assert.equal(coverage(leap,2).low.length,0);
});
