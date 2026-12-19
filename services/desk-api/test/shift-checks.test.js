import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import express from 'express';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createShiftChecks } from '../src/desk/shift-checks.js';
import { errorHandler } from '../src/http.js';

const route = '/v1/shift-checks';
test('shift checks require staff access and validate input before accessing storage', async () => {
  const app = createApp({
    config:{allowedOrigins:[]}, payrollAccess:{}, shiftChecks:{collection:() => ({})},
    verifyIdToken:async uid => ({uid}),
    loadAccount:async uid => ({account:{role:'DESK',status:'ACTIVE',name:'근무자'},access:{apps:{deskPortal:uid==='allowed'}}})
  });
  await request(app).get(route).expect(401);
  await request(app).get(route+'/history').set('Authorization','Bearer blocked').expect(403);
  await request(app).post(route).set('Authorization','Bearer blocked').send({}).expect(403);
  await request(app).get(route+'?date=2026-02-29').set('Authorization','Bearer allowed').expect(400);
  await request(app).post(route).set('Authorization','Bearer allowed').send({
    date:'2026-12-19',shift:'open',action:'add',title:' ',operationId:randomUUID()
  }).expect(400);
});

test('shared lists, retries, conflicting marks, KST rollover and audit after deletion', {
  skip: !/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')
}, async t => {
  const projectId = 'demo-check-'+randomUUID().slice(0,8);
  const app = initializeApp({projectId}, projectId);
  const db = getFirestore(app);
  t.after(async () => { await db.terminate(); await deleteApp(app); });
  let now = new Date('2026-12-18T15:00:00Z');
  const server = express().use(express.json()).use((req, _res, next) => {
    req.identity={uid:req.get('worker'), name:'근무자'+req.get('worker')}; next();
  }).use(route,createShiftChecks(db,()=>now)).use(errorHandler);
  const date='2026-12-19', tomorrow='2026-12-20';
  const post = (data, worker='A') => request(server).post(route).set('worker',worker).send({
    date,shift:'open',operationId:randomUUID(),...data
  });
  const read = async day => (await request(server).get(route+'?date='+day).expect(200)).body.tasks;
  const add = {action:'add',title:'문 잠금 확인',operationId:randomUUID()};
  await post(add).expect(200);
  await post(add).expect(200);
  await post({...add,title:'다른 업무'}).expect(409);
  await post({action:'add',title:add.title}).expect(409);
  await post({action:'add',title:add.title,shift:'close'}).expect(200);
  const [{id},close] = await read(date);
  await post({action:'done',id:close.id,version:0}).expect(409);
  await post({action:'done',id,version:0,actor:'허위'},'B').expect(200);
  await post({action:'missed',id,version:0}).expect(409);
  assert.equal((await read(date))[0].mark.actor,'근무자B');
  await post({action:'missed',id,version:1}).expect(200);
  await post({action:'done',date:tomorrow,id,version:0}).expect(409);
  assert.deepEqual(await read('2026-12-18'),[]);
  now=new Date('2026-12-19T15:00:00Z');
  assert.equal((await read(tomorrow))[0].mark,null);
  await post({action:'delete',date:tomorrow,id,version:0}).expect(200);
  assert.equal((await read(tomorrow)).length,1);
  assert.equal((await read(date))[0].mark.action,'missed');
  const log = async day => (await request(server).get(route+'/history?date='+day).expect(200)).body.events;
  assert.deepEqual((await log(date)).map(e=>e.action),['missed','done','add','add']);
  assert.equal((await log(date))[1].actor,'근무자B');
  assert.equal((await log(tomorrow))[0].title,add.title);
});
