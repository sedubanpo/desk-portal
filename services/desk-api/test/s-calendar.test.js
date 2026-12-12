import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createCalendarService, createCalendarStore } from '../src/s-calendar/service.js';
import { SOURCE, choices, parseItem, properties, readPage } from '../src/s-calendar/model.js';

const roster = [
  { uid:'a', name:'담당 A', role:'STAFF', status:'ACTIVE' },
  { uid:'b', name:'담당 B', role:'DESK', status:'ACTIVE' },
  { uid:'c', name:'퇴사', role:'STAFF', status:'INACTIVE' },
  { uid:'d', name:'강사', role:'INSTRUCTOR', status:'ACTIVE' }
];
const prop = (type, ...names) => ({type, [type]:{options:names.map(name=>({name}))}});
const schema = {properties:{
  업무명:prop('title'), 일정:prop('date'), '완료 기준':prop('rich_text'), '회차 키':prop('rich_text'),
  학교:prop('multi_select'), 운영월:prop('multi_select','01월','12월'), 분류:prop('select','학사·시험'),
  '대상 관':prop('select','공통'), '담당 역할':prop('select','데스크'), 반복:prop('select','매년'),
  중요도:prop('select','높음','보통'), 상태:prop('status','계획','진행 중','완료')
}};
const options = choices(schema);
const task = {
  title:'시험 기간 조사', start:'2026-12-30', end:'2027-01-02', status:'계획', priority:'높음', months:['12월'],
  schools:['가상중','가상고'], owners:['a','b'], category:'학사·시험', branch:'공통', role:'데스크', repeat:'매년', criteria:'조사 후 공유'
};
const id = '1'.repeat(32);
const page = {id, parent:{data_source_id:SOURCE}, properties:properties(task,null,'example')};
const snapshot = (ref, map) => ({id:ref.id, exists:map.has(ref.path), data:()=>map.get(ref.path)});
function database() {
  const docs = new Map();
  return {
    collection:name=>({doc:id=>({path:name+'/'+id,id})}),
    getAll:async (...refs)=>refs.map(ref=>snapshot(ref,docs)),
    runTransaction:async fn=>fn({get:async r=>snapshot(r,docs),set:(r,value)=>docs.set(r.path,value),delete:r=>docs.delete(r.path)})
  };
}
function fixture() {
  const pages = [structuredClone(page)], calls = [], store = createCalendarStore(database());
  const source = '/data_sources/' + SOURCE;
  async function notion(path, method, body) {
    calls.push({path,method,body});
    if (path === source) return schema;
    if (path === source+'/query') {
      if (body.filter) {
        const key = body.filter.rich_text.equals;
        return {results:pages.filter(p=>p.properties['회차 키'].rich_text[0].text.content === key)};
      }
      const n = Number(body.start_cursor || 0);
      return {results:[pages[n]],has_more:n+1<pages.length,next_cursor:String(n+1)};
    }
    if (path === '/pages' && method === 'POST') {
      assert.equal(body.parent.data_source_id,SOURCE);
      const created = {...page,id:String(pages.length+1).repeat(32),properties:body.properties};
      pages.push(created);
      return created;
    }
    const found = pages.find(p=>path==='/pages/'+p.id);
    assert.ok(found);
    if (method === 'PATCH') Object.assign(found.properties,body.properties);
    return found;
  }
  return {pages,calls,store, ...createCalendarService({notion,store,loadStaffDirectory:async()=>roster})};
}

test('Notion properties preserve multiple schools, months and ranges without worker identities',()=>{
  const item = parseItem(task,options,roster);
  assert.deepEqual(readPage(page).schools,item.schools);
  assert.equal(readPage(page).end,'2027-01-02');
  assert.equal(readPage(page).priority,'높음');
  assert.equal('owners' in properties(item),false);
  assert.equal(Object.values(properties(item)).length,12);
  const plan = properties({...item,start:'',end:''},null,'p');
  assert.equal(plan['일정'].date,null);
  assert.deepEqual(plan['운영월'].multi_select,[{name:'12월'}]);
});
test('invalid dates, unknown options and unregistered workers are rejected',()=>{
  for (const patch of [{start:'2026-02-29'},{start:''},{end:'2026-11-01'},{months:['14월']},{owners:['z']},{status:'긴급'},{title:' '},{schools:['A,B']}]) {
    assert.throws(()=>parseItem({...task,...patch},options,roster),{status:400});
  }
  assert.throws(()=>choices({properties:{}}), {code:'calendar_schema'});
});
test('timed Notion entries display in Korea time and retain their exact time when marking complete',()=>{
  const props = {...page.properties,일정:{date:{start:'2026-12-31T16:00:00.000Z',end:null}}};
  const original = readPage({...page,properties:props});
  assert.equal(original.start,'2027-01-01');
  assert.deepEqual(properties({...original,status:'완료'},original),{상태:{status:{name:'완료'}}});
  assert.throws(()=>parseItem({...original,start:'2027-01-03'},options,roster,original),{status:400});
});
test('multiple employees can be assigned privately and stale edits cannot overwrite their work',async()=>{
  const f=fixture(), data=await f.list();
  assert.deepEqual(data.staff.map(x=>x.uid),['a','b']);
  const original = data.items[0];
  const edit = {id,version:original.version,item:task};
  const saved=await f.save(edit,roster[0],'request-001');
  assert.deepEqual(saved.owners,['a','b']);
  assert.equal(f.calls.some(c=>c.method==='PATCH'),false);
  await assert.rejects(f.save({...edit,item:{...task,status:'완료'}},roster[1],'request-002'),{code:'calendar_changed'});
  const next=await f.save({...edit,version:saved.version,item:{...task,status:'완료'}},roster[1],'request-003');
  assert.equal(next.status,'완료');
  assert.deepEqual(f.calls.find(c=>c.method==='PATCH').body.properties,{상태:{status:{name:'완료'}}});
  assert.deepEqual((await f.list()).items[0].owners,['a','b']);
});
test('plans create separate occurrences and duplicate submissions use one Notion page even across staff',async()=>{
  const f=fixture();
  const body={origin:id,item:{...task,start:'2027-12-30',end:''}};
  const saved=await f.save(body,roster[0],'submit1');
  assert.notEqual(saved.id,id);
  assert.equal((await f.save(body,roster[0],'submit1')).id,saved.id);
  await assert.rejects(f.save(body,roster[1],'submit2'),{code:'calendar_duplicate'});
  const {items}=await f.list();
  assert.equal(items.length,2);
  assert.equal(items[0].start,'2026-12-30');
  assert.equal(items[1].start,'2027-12-30');
  assert.equal(f.calls.filter(c=>c.path==='/pages').length,1);
});
test('lost create response is recovered by the same Notion key',async()=>{
  const f=fixture(), body={item:task};
  const original=f.store.withLock;
  let first=true;
  f.store.withLock=(key,work)=>original(key,async()=>{
    const value=await work();
    if(first) {first=false;throw new Error('lost response');}
    return value;
  });
  await assert.rejects(f.save(body,roster[0],'retry1'),/lost response/);
  const saved=await f.save(body,roster[0],'retry1');
  assert.deepEqual(saved.owners,['a','b']);
  assert.equal(f.pages.length,2);
});
test('Notion records outside this data source cannot be edited or used as a plan',async()=>{
  const f=fixture();
  f.pages[0].parent.data_source_id='f'.repeat(32);
  await assert.rejects(f.save({item:task,id,version:'bad'},roster[0],'a'),{code:'calendar_not_found'});
  await assert.rejects(f.save({item:task,origin:id},roster[0],'b'),{code:'calendar_not_found'});
  assert.equal(f.calls.some(c=>c.method==='PATCH'||c.path==='/pages'),false);
});
test('a second writer cannot take the same lock until the first writer releases it',async()=>{
  const store=createCalendarStore(database());
  await store.withLock(id,async()=>{
    await assert.rejects(store.withLock(id,async()=>assert.fail()),{code:'calendar_busy'});
    return {page,assignment:{owners:['a']}};
  });
  assert.deepEqual((await store.load([id])).get(id).owners,['a']);
});
test('calendar routes require an active Desk member and a save key',async()=>{
  const app=createApp({
    config:{allowedOrigins:['https://sedubanpo.github.io']},verifyIdToken:async uid=>({uid}),
    loadAccount:async uid=>({account:{status:'ACTIVE',role:uid},access:{apps:{deskPortal:uid!=='DESK'}}}),
    payrollAccess:{}, sCalendar:{service:fixture()}
  });
  const path='/v1/s-calendar';
  await request(app).get(path).expect(401);
  for(const role of ['INSTRUCTOR','DESK']) {
    await request(app).get(path).set('authorization','Bearer '+role).expect(403);
    await request(app).post(path+'/save').set('authorization','Bearer '+role).send({item:task}).expect(403);
  }
  await request(app).get(path).set('authorization','Bearer STAFF').expect(200).expect('cache-control','no-store');
  await request(app).post(path+'/save').set('authorization','Bearer STAFF').send({item:task}).expect(400);
  const response=await request(app).post(path+'/save').set('authorization','Bearer STAFF').set('x-idempotency-key','calendar-request-001').send({item:task}).expect(200);
  assert.deepEqual(response.body.item.owners,['a','b']);
});

test('retry finishes a private assignment after a Notion patch response is lost',async()=>{
  const f=fixture();
  const version=(await f.list()).items[0].version;
  const body={id,version,item:{...task,status:'진행 중'}};
  const lock=f.store.withLock;
  let lost=true;
  f.store.withLock=(key,work)=>lock(key,async()=>{
    const changed=await work();
    if(lost){lost=false;throw new Error('network interruption');}
    return changed;
  });
  await assert.rejects(f.save(body,roster[0],'repeat-edit'),/network interruption/);
  const saved=await f.save(body,roster[0],'repeat-edit');
  assert.equal(saved.status,'진행 중');
  assert.deepEqual(saved.owners,['a','b']);
  assert.equal(f.calls.filter(c=>c.method==='PATCH').length,1);
  await assert.rejects(f.save({...body,item:{...body.item,owners:['b']}},roster[1],'stale-edit'),{code:'calendar_changed'});
});

test('calendar sharing is read-only and independently revocable even for cached responses', async () => {
  const rows = new Map();
  const doc = id => ({
    id, get:async()=>({exists:rows.has(id),get:k=>rows.get(id)?.[k]}),
    create:async value=>rows.set(id,value)
  });
  const firestore = {
    collection:key=>{
      assert.equal(key,'deskSCalendarLinks');
      return {doc,where:(field,op,val)=>({get:async()=>({docs:[...rows].filter(([,v])=>v[field]===val)
        .map(([id,v])=>({id,get:k=>v[k]}))})})};
    },
    runTransaction:fn=>fn({get:ref=>ref.get(),delete:ref=>rows.delete(ref.id)})
  };
  const f=fixture();
  f.pages.push({...page,id:'7'.repeat(32),properties:properties({...task,start:'',end:''},null,'draft')});
  f.store.load=()=>assert.fail('private data read');
  const app=createApp({config:{allowedOrigins:['https://sedubanpo.github.io']},
    verifyIdToken:async uid=>({uid}),loadAccount:async uid=>({account:{status:'ACTIVE',role:uid},access:{apps:{deskPortal:true}}}),
    payrollAccess:{},sCalendar:{service:f,firestore}});
  const base='/v1/s-calendar', links=base+'/links', view=base+'/shared';
  const api=request(app);
  await api.post(links).expect(401);
  await api.post(links).set('Authorization','Bearer INSTRUCTOR').expect(403);
  await api.get(view).expect(403);
  await api.get(view).set('Authorization','Calendar '+'Z'.repeat(43)).expect(403);
  assert.equal(f.calls.length,0);
  const {body:link}=await api.post(links).set('Authorization','Bearer STAFF').expect(200);
  assert.equal(JSON.stringify([...rows]).includes(link.token),false);
  const auth='Calendar '+link.token;
  await api.post(base+'/save').set('Authorization',auth).expect(401);
  await api.get(base).set('Authorization',auth).expect(401);
  await api.post(view).set('Authorization',auth).expect(401);
  const {body}=await api.get(view).set('Authorization',auth).expect(200).expect('cache-control','no-store');
  assert.equal(body.items.length,1);
  assert.equal(body.items[0].end,task.end);
  assert.notEqual(body.items[0].id,id);
  for (const key of ['staff','owners','criteria','version','edited','role','회차 키']) assert.ok(!JSON.stringify(body).includes(key));
  const listed=await api.get(links).set('Authorization','Bearer STAFF').expect(200);
  assert.deepEqual(listed.body.links,[{id:link.id,createdAt:link.createdAt}]);
  await api.post(links+'/'+link.id+'/revoke').set('Authorization','Bearer ADMIN').expect(403);
  await api.post(links+'/'+link.id+'/revoke').set('Authorization','Bearer STAFF').expect(200);
  await api.get(view).set('Authorization',auth).expect(403);
});
