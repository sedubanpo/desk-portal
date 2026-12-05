import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const ctx = vm.createContext({});
vm.runInContext(await readFile(new URL('../../../docs/tuition-guide-calendar.js',import.meta.url),'utf8'),ctx);
const {indexDays, monthAt} = ctx.TuitionGuideCalendar;

test('Seoul guide calendar retains individual contacts, uses billing-independent dates, and recovers only known legacy last contacts',()=>{
  const month = '2026-12', name = '예시학생';
  const log = {monthName:'26-11s',studentName:name,contactCount:1,contactAt:'2026-11-30T15:00:00.000Z'};
  const second = {...log,contactCount:2,contactAt:'2026-12-01T14:59:00.000Z'};
  const rows = [
    {sourceMonth:'26-11s',studentName:name,contactCount:2,lastContactAt:second.contactAt},
    {sourceMonth:'26-12s',studentName:'다른학생',contactCount:5,lastContactAt:'2026-12-01T15:00:00.000Z'},
    {sourceMonth:'26-12s',studentName:'날짜미상',contactCount:6,lastContactAt:''}
  ];
  const days = indexDays(month,[log,second,{...log,contactAt:'2026-12-31T15:00:00.000Z'}],rows);
  assert.equal(days.size,2);
  assert.equal(days.get('2026-12-01').length,2);
  assert.equal(days.get('2026-12-01')[0].time,'00:00');
  assert.equal(days.get('2026-12-02').length,1);
  assert.equal(days.get('2026-12-02')[0].snapshot,true);
  assert.equal(monthAt('2026-12',1),'2027-01');
  assert.equal(monthAt('2026-01',-1),'2025-12');
});

test('daily staff counts include every notice and group unattributed historical records', () => {
  const records = [' 나직원 ', '가직원', '나직원', '', '기존 기록'].map(actorName => ({actorName}));
  const counts = new Map(ctx.TuitionGuideCalendar.staffCounts(records));
  assert.equal(counts.get('가직원'), 1);
  assert.equal(counts.get('나직원'), 2);
  assert.equal(counts.get('담당자 미상'), 2);
  assert.equal([...counts.values()].reduce((sum, count) => sum + count, 0), records.length);
});
