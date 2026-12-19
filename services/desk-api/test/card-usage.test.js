import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createCardUsageHandlers } from '../src/desk/card-usage.js';
import { DESK_READ_METHODS, DESK_WRITE_METHODS } from '../src/desk/handlers.js';

function fixture() {
  const records=new Map();
  const firestore={
    collection(name) {
      assert.equal(name,'deskCardUsage');
      return {
        doc: id=>({path:id}),
        where(key,op,value) {
          assert.equal(op,'==');
          return {get:async()=>({docs:[...records].filter(([,r])=>r[key]===value).map(([id,row])=>({id,data:()=>row}))})};
        }
      };
    },
    getAll(...refs){return refs.map(ref=>({exists:records.has(ref.path)}));},
    runTransaction(operation) {
      return operation({get:async ref=>({exists:records.has(ref.path),data:()=>records.get(ref.path)}),set:(ref,row)=>records.set(ref.path,row)});
    }
  };
  return {api:createCardUsageHandlers({firestore}),records};
}
const actor={uid:'test-staff',name:'검증담당'};
const entry=()=>({id:randomUUID(),clientRequestId:randomUUID(),version:0,date:'2026-12-02',item:'검증 파일철',branch:'2관',
  amount:12300,card:'검증카드 1234',approval:'000123',payer:'검증직원',receipt:'https://example.org/receipt.pdf',memo:'분류용'});

test('authenticated desk methods register read and write separately',()=>{
  assert.ok(DESK_READ_METHODS.has('getDeskCardUsage'));assert.ok(DESK_WRITE_METHODS.has('saveDeskCardUsage'));
});
test('records survive repeated saves, retain string approval numbers, and move between monthly lists atomically',async()=>{
  const {api,records}=fixture(),input=entry();
  await api.saveDeskCardUsage(input,actor); await api.saveDeskCardUsage(input,actor);
  const [row]=(await api.getDeskCardUsage({month:'2026-12'})).rows;
  assert.equal(row.version,1); assert.equal(row.approval,'000123'); assert.equal(row.payer,'검증직원');
  assert.equal(row.updatedBy,actor.name); assert.ok(!('updatedByUid' in row));
  const update={...input,clientRequestId:randomUUID(),version:1,date:'2027-01-01',amount:33500};
  await api.saveDeskCardUsage(update,actor);
  await assert.rejects(()=>api.saveDeskCardUsage({...update,amount:999,clientRequestId:randomUUID()},actor),e=>e.status===409);
  assert.equal((await api.getDeskCardUsage({month:'2026-12'})).rows.length,0);
  assert.equal((await api.getDeskCardUsage({month:'2027-01'})).rows[0].amount,33500);
  assert.equal(records.size,1);
});
test('accepts optional card and receipt data, rejects invalid date, amount, receipt and access-path keys',async()=>{
  const {api,records}=fixture(),input={...entry(),payer:'',card:'',receipt:'',approval:'',branch:''};
  await api.saveDeskCardUsage(input,actor);
  for (const fields of [{id:'invalid/path'}, {date:'2026-02-30'}, {amount:1.5}, {amount:0}, {receipt:'javascript:alert(1)'},
    {receipt:'https://user:password@example.com'}, {card:'0000 0000 0000 0000'}, {version:'1'}]) {
    await assert.rejects(()=>api.saveDeskCardUsage({...input,...fields},actor),e=>e.status===400);
  }
  await assert.rejects(()=>api.getDeskCardUsage({month:'2026-13'}),e=>e.status===400);
  assert.equal(records.size,1);
});
test('Notion replay across staff skips previously imported and subsequently edited rows, honoring repeated purchases',async()=>{
  const {api,records}=fixture();
  const row={...entry(),occurrence:1},second={...row,occurrence:2};
  const input={rows:[row,second]},another={uid:'test-2',name:'다른 직원'};
  assert.deepEqual((await api.getDeskCardUsageImportPreview(input)).exists,[false,false]);
  assert.deepEqual((await api.importDeskCardUsage({rows:[row,row]},actor)).outcomes,['saved','existing']);
  assert.deepEqual((await api.importDeskCardUsage(input,another)).outcomes,['existing','saved']);
  const [created]=(await api.getDeskCardUsage({month:'2026-12'})).rows;
  await api.saveDeskCardUsage({...created,item:'수정 후',date:'2027-01-01',clientRequestId:randomUUID()},actor);
  assert.deepEqual((await api.getDeskCardUsageImportPreview(input)).exists,[true,true]);
  assert.deepEqual((await api.importDeskCardUsage(input,another)).outcomes,['existing','existing']);
  assert.equal(records.size,2);
  await assert.rejects(()=>api.importDeskCardUsage({rows:Array(26).fill(row)},another),e=>e.status===400);
  await assert.rejects(()=>api.importDeskCardUsage({rows:[row,{...second,amount:0}]},actor),e=>e.status===400);
  assert.equal((await api.getDeskCardUsage({month:'2027-01'})).rows[0].item,'수정 후');
});

test('card usage distinguishes the new fourth floor from the old second building', async () => {
  const {api}=fixture();
  for (const branch of ['2관', '2관(4층)']) await api.saveDeskCardUsage({...entry(),branch}, actor);
  const {rows} = await api.getDeskCardUsage({month:'2026-12'});
  assert.deepEqual(rows.map(row=>row.branch).sort(),['2관','2관(4층)']);
});
