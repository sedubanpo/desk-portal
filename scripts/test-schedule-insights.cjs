const test=require('node:test');
const assert=require('node:assert/strict');
const {monthData,compare,ranks,coverage,heatRows,pairTable,availableWorkers}=require('../docs/schedule-insights.js');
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
test('staffing retains unique daily totals while flagging partial understaffing',()=>{
  const report=coverage(days,2);
  assert.equal(report.active.length,3);
  assert.deepEqual(report.low.map(d=>d.num),[1,2,3]);
  assert.equal(report.shortMinutes,690);
  assert.equal(report.week[1].average,2);
  assert.deepEqual(report.active[1].shortages,[{a:540,b:780,count:1,required:2}]);
  assert.equal(coverage(days,1).low.length,0);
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
test('three workers share only the simultaneous minutes, even across split shifts and days off',()=>{
  const team=monthData('2026-12',[
    shift('A','09:00','12:00'),shift('A','14:00','18:00'),shift('A','15:00','17:30'),
    shift('B','10:00','16:00'),shift('C','11:30','15:15'),
    shift('B','10:00','11:00',2),shift('C','10:00','11:00',2),
    shift('D','00:00','24:00')
  ]);
  const result=compare(team,'A','B','C');
  assert.deepEqual(result.rows[0].together,[[690,720],[840,915]]);
  assert.equal(result.rows[1].minutes,0);
  assert.equal(result.minutes,105);
  assert.equal(result.union,600);
  assert.equal(result.percent,17.5);
  assert.equal(compare(team,'C','A','B').percent,17.5);
  assert.equal(compare(team,'D','B','C','A').percent,7);
});
test('all pairs may overlap even when the whole group never does',()=>{
  const team=monthData('2026-12',[
    shift('A','09:00','10:00'),shift('B','09:00','11:00'),
    shift('C','10:00','12:00'),shift('A','11:00','12:00'),
    shift('D','12:00','13:00')
  ]);
  const matrix=pairTable(team,['A','B','C','D']);
  assert.equal(compare(team,'A','B','C').percent,0);
  for(let i=0;i<4;i++)for(let j=0;j<4;j++){
    if(i===j)assert.equal(matrix[i][j],null);
    else {
      assert.deepEqual(matrix[i][j],matrix[j][i]);
      assert.equal(matrix[i][j].percent,i===3||j===3?0:33.3);
    }
  }
  assert.deepEqual(pairTable(team,[]),[]);
});
test('heatmap detects a one-minute shortage, exact handovers and an empty gap',()=>{
  const data=monthData('2026-12',[
    shift('A','09:40','10:16'),shift('A','09:45','10:20'),shift('A','10:21','10:40'),
    shift('B','09:40','10:20'),shift('C','10:20','10:40'),shift('C','11:05','11:30'),
    shift('B','11:05','11:30'),shift('A','09:00','10:00',8),shift('B','09:00','10:00',8)
  ]);
  const report=coverage(data,2);
  assert.deepEqual(report.low.map(d=>d.num),[1]);
  assert.deepEqual(report.low[0].shortages,[{a:620,b:621,count:1,required:2},{a:640,b:665,count:0,required:2}]);
  assert.equal(report.shortMinutes,26);
  const daily=heatRows(report,false,true);
  assert.deepEqual(daily.hours,[9,10,11]);
  assert.deepEqual(daily.rows[0].cells.map(c=>[c.min,c.max]),[[2,2],[0,2],[0,2]]);
  assert.deepEqual(daily.rows[0].cells[1].parts[1].names,['C']);
  const weekly=heatRows(report,true);
  assert.equal(weekly.rows.length,7);
  assert.equal(weekly.rows[0].cells[0],null);
  assert.equal(weekly.rows[1].cells[0].parts.length,2);
  assert.equal(coverage(data,1).shortMinutes,25);
});
test('fixed hours count missing edges, clip shifts and exclude unregistered days',()=>{
  const data=monthData('2026-12',[shift('A','09:30','14:15'),shift('B','13:00','16:00'),shift('A','17:00','24:00',2)]);
  const report=coverage(data,1,540,990);
  assert.equal(report.active.length,2);
  assert.equal(report.shortMinutes,510);
  assert.deepEqual(report.active[1].shortages,[{a:540,b:990,count:0,required:1}]);
  assert.equal(coverage(data,2,780,840).shortMinutes,60);
  assert.equal(heatRows(coverage(data,1)).hours.at(-1),23);
  assert.deepEqual(heatRows(coverage([],2)),{rows:[],hours:[]});
});
test('weekday overrides create explicit openings even on empty dates and respect excluded breaks',()=>{
  const data=monthData('2026-12',[shift('A','10:00','13:00'),shift('B','11:00','12:00')]);
  const rules=[{weekday:1,from:570,to:690,minimum:2},{weekday:1,from:690,to:720,minimum:3},
    {weekday:1,from:720,to:750,minimum:0}];
  const report=coverage(data,1,null,null,rules);
  assert.equal(report.active.length,5);
  assert.equal(report.active[0].shortMinutes,120);
  assert.equal(report.active[1].shortMinutes,150);
  const eleven=heatRows(report).rows[0].cells.find(c=>c.hour===11);
  assert.equal(eleven.margin,-1);
  assert.equal(eleven.min,2);
  assert.deepEqual(eleven.parts.map(s=>s.required),[2,3]);
  assert.equal(coverage(data,1,720,750,rules).active.length,0);
});
test('recommendations intersect fixed availability with free intervals and skip conflicting or unconfirmed staff',()=>{
  const slots=[{key:'a',start:'09:30',end:'10:00'},{key:'b',start:'10:00',end:'11:00'}];
  const entries=['정규','가능','배치','불가','상주','미확인','상담','제외'].flatMap((worker,i)=>slots.map(s=>({
    worker,weekday:0,slotKey:s.key,status:i===1?'available':i===5?'partial':i===6?'consult':'regular'
  })));
  const items=[shift('배치','10:00','10:30',6),shift('불가','','',6,{unavailable:true}),shift('상주','','',6,{resident:true})];
  const day=monthData('2026-12',items)[5];
  const workers=['정규','가능','배치','불가','상주','미확인','상담'];
  const result=availableWorkers(day,570,660,entries,slots,items,workers);
  assert.deepEqual(result.map(c=>[c.name,c.a,c.b]),[['가능',570,660],['정규',570,660],['배치',570,600],['배치',630,660]]);
  assert.equal(availableWorkers({...day,weekday:0},570,660,entries,slots,items,workers).length,0);
});
