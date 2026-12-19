// Requires Playwright, Chrome and FIRESTORE_EMULATOR_HOST=127.0.0.1:<port>.
// Actual app routes with synthetic identities and an isolated demo database.
const {chromium}=require('playwright');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const api=require('node:module').createRequire(require.resolve('../services/desk-api/package.json'));
const {initializeApp,deleteApp}=api('firebase-admin/app');
const {getFirestore}=api('firebase-admin/firestore');
const express=api('express');
const {randomUUID}=require('node:crypto');

async function test() {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST||'',/^127\.0\.0\.1:\d+$/);
  const {createShiftChecks}=await import('../services/desk-api/src/desk/shift-checks.js');
  const {errorHandler}=await import('../services/desk-api/src/http.js');
  const projectId='demo-ui-'+randomUUID().slice(0,8);
  const app=initializeApp({projectId}), db=getFirestore(app);
  const date='2026-12-19';
  const rows=['출입문 열기','교실 조명 확인','냉난방기 점검','수업 시간표 게시','강의실 정리','프린터 용지 채우기',
    '상담실 정돈','수납 내역 확인','출석부 준비','마지막 공지 확인'].map((title,i)=>({id:randomUUID(),shift:'open',title}));
  await db.collection('deskShiftTemplates').doc(date).set({date,tasks:rows});
  const html=fs.readFileSync('docs/index.html','utf8');
  const picker=html.slice(html.indexOf('<section class="journal-worker-picker"'),html.indexOf('</section>\n              </div>',html.indexOf('<section class="journal-worker-picker"'))+10);
  const server=express().use(express.json()).use((req,res,next)=>{
    req.identity={uid:'test',name:'김데스크'};next();
  }).use('/v1/shift-checks',createShiftChecks(db,()=>new Date('2026-12-19T13:15:00+09:00')))
    .get('/',(_,res)=>res.send('<!doctype html><meta charset="utf-8"><body class="desk-daily-journal-mode" style="background:#f7f9f2;font-family:sans-serif">'+picker+'<div id="deskMiniOffice"></div>'))
    .use(errorHandler).listen(0,'127.0.0.1');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const page=await browser.newPage({viewport:{width:946,height:960},timezoneId:'UTC'});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',d=>d.accept());
    await page.route('**/office/stream*',r=>r.fulfill({status:503,body:''}));
    await page.clock.install({time:new Date('2026-12-19T09:01:00+09:00')});
    await page.goto('http://127.0.0.1:'+server.address().port);
    for(const name of ['workspace','mini-office','shift-checks'])await page.addStyleTag({path:'docs/'+name+'.css'});
    for(const name of ['shift-checks','mini-office'])await page.addScriptTag({path:'docs/'+name+'.js'});
    await page.evaluate(date=>{
      window.day=date;
      deskJournalWorkerTabs.innerHTML=['전체','업무 관리자','다른 근무자'].map(name=>'<button class="desk-worker-tab">'+name+'</button>').join('');
      const notes=['오늘의 강의실 안내','신규생 안내 사항','수업 준비물 확인','월간 근무표 확인','교재 보관 위치 안내'];
      DeskMiniOffice.init({context:()=>({active:true,identity:{uid:'test'},dateKey:day}),token:async()=>'mock',
        base:location.origin,badge:name=>name,readerName:()=>'김데스크',notices:()=>notes.map((text,i)=>({text,id:i,author:'테스트',note:'사용하는 교재 위치를 학생 페이지에 기록해 주세요.',ackWorkers:['김직원','이직원']}))});
    },date);
    const el=s=>page.locator(s);
    const click=s=>el(s).click();
    await el('.sc-row').first().waitFor();
    assert.equal(await el('.sc-row').count(),10);
    const mark=async i=>{
      await el('.sc-row button').nth(i).click();
      await page.waitForSelector('.sc-row button[aria-pressed=true]:nth-of-type('+(i%2+1)+')');
      await page.waitForSelector('.shift-checks:not([aria-busy])');
    };
    await mark(0); await mark(3);
    assert.equal(await el('.sc-row small').first().textContent(),'김데스크');
    await el('.mo-board summary').last().click();
    const layout=async()=>{
      const a=await el('.mo-board').boundingBox(), b=await el('.mo-journal-side').boundingBox();
      assert(Math.abs(a.y-b.y)<1 && Math.abs(a.height+4-b.height)<1,JSON.stringify({a,b}));
      assert(await el('#shift-list').evaluate(n=>n.scrollHeight<=n.clientHeight+1));
    };
    await layout();
    if(process.env.SHIFT_PREVIEW)await el('.mo-journal-overview').screenshot({path:process.env.SHIFT_PREVIEW});
    await page.evaluate(()=>{
      const buttons=document.querySelectorAll('.sc-row button');
      buttons[1].click();buttons[4].click();buttons[6].click();
    });
    await page.waitForSelector('.shift-checks:not([aria-busy])');
    assert.equal(await el('.sc-row[data-state=done]').count(),2);
    assert.equal(await el('.sc-row[data-state=missed]').count(),2);
    await click('[data-settings]');
    await click('[data-page=log]');
    await el('.sc-events strong').first().waitFor();
    assert.match(await el('.sc-events').innerText(),/김데스크/);
    await click('[data-page=edit]');
    await el('.shift-settings form input').fill('교재 확인 <test> '+ '긴 업무 내용 '.repeat(9));
    await click('.shift-settings [type=submit]');
    await el('.sc-items>div').nth(10).waitFor();
    await click('[data-exit]');
    for (const width of [1280,800,390,320]){
      await page.setViewportSize({width,height:920});
      assert(await el('.shift-checks').evaluate(n=>[n,...n.querySelectorAll('.sc-row,.sc-head')].every(x=>x.scrollWidth<=x.clientWidth+1)),'overflow '+width);
    }
    await click('[data-settings]');
    await el('[data-remove]').last().click();
    await page.waitForFunction(()=>document.querySelectorAll('[data-remove]').length===10);
    await click('[data-page=log]');
    await page.getByText('출근 · 삭제').waitFor();
    await click('[data-exit]');
    await click('#shift-close');
    await page.clock.fastForward(5000);
    assert.equal(await el('#shift-close').getAttribute('aria-selected'),'true');
    await click('#shift-open');
    await page.clock.fastForward('12:00:00');
    assert.equal(await el('#shift-close').getAttribute('aria-selected'),'true');
    await click('.sc-empty');
    await el('.shift-settings form input').fill('소등');
    await click('.shift-settings [type=submit]');
    await el('[data-remove]').waitFor();
    await click('[data-exit]');
    await page.evaluate(()=>{day='2026-12-18';DeskMiniOffice.sync()});
    await page.getByText('등록된 업무가 없습니다.',{exact:true}).first().waitFor();
    assert.equal(await el('.sc-row').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS Chrome shift checks: alignment, 10 rows, mobile, marks, settings, history, date and KST tabs');
  } finally {
    await browser.close();server.close();await db.terminate();await deleteApp(app);
  }
}
test().catch(e=>{console.error(e);process.exitCode=1});
