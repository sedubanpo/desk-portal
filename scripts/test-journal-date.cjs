// Run from the portal root with Playwright and Chrome. No network or staff records.
const {chromium}=require('playwright');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const html=fs.readFileSync('docs/index.html','utf8');
function section(start,end){
 const a=html.indexOf(start),b=html.indexOf(end,a+1);
 assert(a>=0 && b>a,start);
 return html.slice(a,b);
}
const journal=[
 section('function deskJournalAuthor_(', 'function acceptDeskJournalMemo_('),
 section('function renderDeskDailyJournal_()', 'function ensureDeskAttendanceMonthLoaded_('),
 section('function showDeskJournalWait_(', 'function mergeDeskDailyJournalData_('),
 section('function moveDeskDailyDate_(', 'function syncDeskJournalMemoWorkerQuick_('),
 section('if (deskJournalPrevDateBtnEl) {','if (deskJournalReloadBtnEl) {'),
 section('if (deskJournalDateInputEl) {\n        deskJournalDateInputEl.addEventListener','if (deskJournalWorkerTabsEl) {')
].join('\n');
async function test(browser,width){
 const page=await browser.newPage({viewport:{width,height:940},timezoneId:'Asia/Seoul',locale:'ko-KR'});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',route=>route.abort());
 await page.clock.install({time:new Date('2026-12-15T13:00:00+09:00')});
 await page.clock.pauseAt(new Date('2026-12-15T13:00:01+09:00'));
 await page.setContent('<body class="desk-daily-journal-mode"><header>'+
  section('<div class="journal-header-tools">','<div class="desk-journal-shell">')+
  section('<section class="journal-worker-picker"','</section>\n              </div>')+
  '</section><div id="deskJournalTaskBoard"></div><div id="deskJournalMemoList"></div>');
 for(const name of ['workspace','mini-office'])await page.addStyleTag({path:'docs/'+name+'.css'});
 await page.addScriptTag({path:'docs/mini-office.js'});
 await page.evaluate(refs=>{
  for(const ref of refs)window[ref]=document.getElementById(ref.slice(0,-2));
  window.state={desk:{activeTab:'dailyJournal',daily:{dateKey:'2026-12-15',loadedDates:{template:true},loadingDates:{},loadErrors:{},realtimeEnabled:true}}};
  window.DESK_ROUTINE_TEMPLATE_KEY='template';
  window.getDeskDateKey_=d=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(d);
  window.escapeHtml=String;
  window.requests=[];window.streams=[];
  window.fetch=async url=>new Response(new ReadableStream({start(c){streams.push({date:url.split('=')[1],c})}}));
  window.fetchDeskDailyJournalDataRemote_=key=>new Promise((resolve,reject)=>requests.push({key,resolve,reject}));
  window.setDeskDailySyncStatus_=status=>state.desk.daily.syncStatus=status;
  window.renderDeskDailyWorkerTabs_=()=>deskJournalWorkerTabs.textContent='근무자 '+state.desk.daily.dateKey;
  window.renderDeskDailyTaskBoard_=()=>deskJournalTaskBoard.textContent=state.desk.daily.dateKey;
  window.renderDeskDailyMemoPanel_=()=>deskJournalMemoList.textContent=state.desk.daily.dateKey;
  window.mergeDeskDailyCarryoverTasks_=()=>[];
  window.isDeskLiveFeedDateKey_=()=>true;
  window.shouldDeferPortalDataLoad_=window.isDeskStaffAccount_=()=>false;
  window.DeskMiniOffice.init({context:()=>({active:true,identity:{uid:'qc'},dateKey:state.desk.daily.dateKey}),
   token:async()=>'mock',base:'https://example.invalid',badge:name=>name,refreshJournal:()=>{}});
 },[...new Set(journal.match(/\bdesk\w+El\b/g))]);
 const mocks=`resetDeskDailyCarryoverLoad_ showDeskCopyStatus_ syncDeskMemoComposerState_
 updateDeskDailyPendingMemoFlushButton_ renderDeskDailySyncStatus_ renderDeskMemoTypes_
 ensureDeskMemoTypesLoaded_ renderDeskMemoTemplates_ ensureDeskMemoTemplatesLoaded_
 ensureDeskAttendanceMonthLoaded_ renderDeskAttendanceToday_ ensureDeskDailyScheduleMonthLoaded_
 renderDeskLiveFeed_ mergeDeskDailyJournalData_ mergeDeskDailyPendingMemosForDate_
 refreshDeskDailyJournalSnapshotForDate_ flushDeskDailyPendingMemoWrites_ startDeskDailyJournalRealtime_
 getDeskDailyJournalTasks_ getDeskDailyJournalMemos_ scopeDeskWorkersForIdentity_ getDeskActiveJournalWorkers_
 collectDeskDailyWorkers_ ensureDeskDailyCarryoverTasksLoaded_ isDeskTaskVisibleToCurrentAccount_
 ensureDeskDailyWorkerSelection_ ensureDeskDailyReportWorkerSelection_ renderDeskDailyJournalSummary_
 renderDeskDailyWorkerInputs_ syncDeskTaskAssignmentAlertContext_ renderDeskJournalManagerBoard_
 renderDeskDailyPendingList_ renderDeskDailyReportPanel_`;
 await page.evaluate(keys=>{for(const k of keys)window[k]=()=>{}},mocks.split(/\s+/));
 await page.addScriptTag({content:journal+'\nrenderDeskDailyJournal_();'});
 const push=(i,override)=>page.evaluate(([i,override])=>{
  const {date,c}=streams[i],key=override||date;
  const item={dateKey:key,success:true,updatedAt:key,serverTime:new Date().toISOString(),
   people:[{uid:'qc',key:'qc',name:'QC'+key.slice(-2),shifts:[{start:'09:00',end:'17:00'}]}],workers:{qc:{seat:'main-1'}}};
  c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(item)+'\n\n'));
 },[i,override]);
 const click=selector=>page.evaluate(sel=>document.querySelector(sel).click(),selector);
 const height=()=>page.locator('.mo-content').evaluate(el=>el.getBoundingClientRect().height);
 const roster=()=>page.locator('.mo-roster').textContent();
 const waitText=()=>page.locator('.mo-day-loading').innerText();
 const pending=async day=>{
  assert.match(await waitText(),new RegExp('12월 '+day+'일'));
  assert.equal(await roster(),'');
  assert.equal(await page.locator('.mo-room,.mo-dialog[open]').count(),0);
  assert.equal(await page.locator('.mo-date-note').textContent(),'');
  assert(await page.locator('[data-my]').isDisabled());
  assert(await page.locator('.mo-day-loading').isVisible());
 };
 assert.deepEqual(errors,[]);
 await push(0);
 await page.evaluate(()=>requests[0].resolve({success:true,tasks:[],memos:[]}));
 assert.match(await roster(),/QC15/);
 const initial=await height();
 await click('#deskJournalPrevDateBtn');
 await click('[data-my]');
 await pending(14);
 assert(Math.abs(await height()-initial)<=1);
 await page.clock.runFor(4100);
 assert.match(await waitText(),/시간이 걸리고/);
 assert(await page.locator('.mo-day-loading button').isVisible());
 assert(await page.locator('.journal-day-retry').isVisible());
 assert(await page.locator('.mo-day-loading').evaluate(x=>x.scrollWidth<=x.clientWidth &&
  x.querySelector('button').getBoundingClientRect().top-x.querySelector('[role=status]').getBoundingClientRect().bottom<24));
 await click('.mo-day-loading button');
 await click('.journal-day-retry');
 await page.evaluate(()=>requests[1].reject(Error('old failure')));
 await push(1);
 await pending(14);
 assert(await page.evaluate(()=>!!state.desk.daily.loadingDates['2026-12-14']));
 await push(2);
 assert.match(await roster(),/QC14/);
 await click('#deskJournalTodayBtn');
 await pending(15);
 await push(3);
 await page.evaluate(()=>requests[2].reject(Error('late error for yesterday')));
 await push(2);
 assert.match(await roster(),/QC15/);
 assert.deepEqual(await page.evaluate(()=>[deskJournalTaskBoard.innerText,deskJournalMemoList.innerText,state.desk.daily.syncStatus]),['2026-12-15','2026-12-15','idle']);
 await page.evaluate(()=>{deskJournalDateInput.value='2026-12-13';deskJournalDateInput.dispatchEvent(new Event('change'))});
 await pending(13);
 await push(4,'2026-12-14');
 assert.match(await waitText(),/자동으로/);
 await page.evaluate(()=>requests[3].reject(Error('current error')));
 assert(await page.locator('.journal-day-retry').isVisible());
 await click('.journal-day-retry');
 await page.evaluate(()=>requests[4].resolve({success:true,tasks:[],memos:[]}));
 await page.clock.runFor(1100);
 await push(5);
 assert.match(await roster(),/QC13/);
 assert.equal(await page.locator('#deskJournalTaskBoard').innerText(),'2026-12-13');
 await click('#deskJournalNextDateBtn');
 await pending(14);
 assert(await page.locator('.journal-day-retry').isHidden());
 await page.context().setOffline(true);
 await click('#deskJournalTodayBtn');
 await pending(15);
 assert.match(await waitText(),/오프라인/);
 await page.context().setOffline(false);
 await page.waitForFunction(()=>streams.length===8,undefined,{polling:50,timeout:2000});
 await push(7);
 await push(6);
 assert.match(await roster(),/QC15/);
 assert(await page.locator('.mo-day-loading').isHidden());
 assert.deepEqual(errors,[]);
 console.log('PASS',width,'date switches, height, retries, stale responses, offline recovery');
 await page.close();
}
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try {for(const width of [1440,390])await test(browser,width)}
 finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
