import fs from 'node:fs';
import http from 'node:http';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createApp} from '../src/app.js';
import {createOffice,officeToday} from '../src/desk/office.js';
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_MODULE);
const date=officeToday(new Date().toISOString()),root={},listeners=new Map();
function get(path){return path.split('/').reduce((v,k)=>v?.[k],root)??null;}
function put(path,value){const parts=path.split('/'),last=parts.pop();let v=root;for(const k of parts)v=v[k]||=( {} );v[last]=structuredClone(value);for(const [p,subs]of listeners)if(path.startsWith(p)||p.startsWith(path))for(const f of subs)queueMicrotask(f);}
const staff=['안종성','권민정','전소희','이성진','박승빈','홍성우','김용찬'].map((name,i)=>({uid:'u'+i,name,status:'ACTIVE',staffPosition:i?'사원':'대리'}));
put('desk_portal/monthly_schedule/'+date.slice(0,7),{entries:Object.fromEntries(staff.map((s,i)=>[i,{date,worker:s.name,start:'09:00',end:'22:30'}]))});
const store={get:async p=>structuredClone(get(p)),transaction:async(p,fn)=>{const result=fn(structuredClone(get(p)));if(result!==undefined)put(p,result);},subscribe:(p,f)=>{if(!listeners.has(p))listeners.set(p,new Set());listeners.get(p).add(f);return ()=>listeners.get(p).delete(f);}};
const office=createOffice({store,loadStaffDirectory:async()=>staff});const snapshot=await office.snapshot(date);
for(let i=0;i<5;i++){await office.mutate({dateKey:date,workerKey:snapshot.people[i].key,action:'seat',seat:['main-1','main-2','main-3','annex-2','annex-3'][i],version:0,operationId:'seed-operation-seat-'+i},{role:'ADMIN',uid:'admin',name:'관리자'});if(i===1||i===3)await office.mutate({dateKey:date,workerKey:snapshot.people[i].key,action:'start',text:i===1?'학부모 상담 일정 확인':'강의실 점검 및 청소',version:1,operationId:'seed-operation-task-'+i},{role:'ADMIN',uid:'admin',name:'관리자'});}
let breakListener;
office.watchBreaks=(_date,listener)=>{breakListener=listener;listener([]);return ()=>{if(breakListener===listener)breakListener=null;};};
let app;
const styles=[...fs.readFileSync('docs/index.html','utf8').matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m=>m[1]).join('\n');
const source=fs.readFileSync('docs/index.html','utf8');
const pickerHtml=source.slice(source.indexOf('<section class="journal-worker-picker"'),source.indexOf('              </div>\n              <div class="journal-workspace"')).trim();
const tabHtml=source.slice(source.indexOf('<div class="journal-board-tabs"'),source.indexOf('<div id="journalTasksPanel"')).trim();
const layoutFixture=pickerHtml+tabHtml+'<div id="journalTasksPanel">배정 목록</div><div id="journalNoticesPanel" hidden><button id="ackTest">공지 확인</button></div>';
const html=`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${styles}\n${fs.readFileSync('docs/workspace.css','utf8')}\nbody{padding:30px;background:#f8faf3}#deskMiniOffice{max-width:1320px;margin:auto} .test-badge{display:inline-flex;align-items:center;gap:5px}.test-badge i{font-style:normal;background:#f2e4b9;padding:3px;border-radius:6px}</style><link rel="stylesheet" href="/mini-office.css"><body class="desk-daily-journal-mode"><div class="journal-header-tools"><div class="desk-journal-date-nav"><button>전날</button><input type="date"><button>다음날</button></div></div><section id="deskMiniOffice"></section><div id="journal"></div>${layoutFixture}<script src="/mini-office.js"></script><script>
${fs.readFileSync('docs/journal-layout.js','utf8')}
const picker=document.getElementById('deskJournalWorkerTabs');picker.innerHTML=['전체','업무 관리자','권민정','안종성','이민현','이성진','전소희','홍성우'].map(name=>'<button class="desk-worker-tab">'+name+'</button>').join('');picker.addEventListener('click',()=>window.pickerClicks=(window.pickerClicks||0)+1);
const uid=new URLSearchParams(location.search).get('user')||'u0';window.testActive=true;window.testDate='${date}';window.testRefreshes=0;window.testNotices=[{id:'notice-1',text:'마감 전 근무표 확인',note:'본관 · 2관 · 3관 모두 확인해 주세요.',author:'안종성'},{id:'notice-2',text:'학생 교재 위치 기록',note:'교재 보관 위치를 기록해 주세요.',author:'관리자'}];
window.testRoutineFailure=false;window.testRoutineData={success:true,staff:[{uid:'u0',name:'안종성'},{uid:'u1',name:'권민정'}],templates:[{id:'a',title:'매 정시 출결 확인',grade:'S',active:true,weekdays:[0,1,2,3,4,5,6]}],day:{items:{a:{title:'매 정시 출결 확인',grade:'S',status:'doing',responsible:'u0',assistant:'u1'},b:{title:'명일 시간표 입력 및 교차 검토',grade:'A',status:'waiting',responsible:'',assistant:''},c:{title:'강의실 청소 상태 점검',grade:'B',status:'done',responsible:'u1',assistant:'u0'},d:{title:'제외된 테스트',grade:'C',status:'excluded'}}}};
DeskMiniOffice.init({routines:async()=>testRoutineFailure?{success:false,message:'불러오기 실패'}:testRoutineData,openRoutines:()=>window.routineOpenClicks=(window.routineOpenClicks||0)+1,readerName:()=>uid==='admin'?'관리자':'안종성',acknowledge:async id=>{const n=testNotices.find(n=>n.id===id);n.ackWorkers=n.ackWorkers?.length?[]:['안종성'];return {success:true};},notices:()=>testNotices,base:location.origin,context:()=>({active:testActive,dateKey:testDate,identity:{uid,role:uid==='admin'?'ADMIN':'STAFF'}}),token:async()=>uid,badge:name=>'<span class="test-badge"><i>✦</i>'+name+'</span>',save:async p=>(await fetch('/v1/desk/saveDeskOffice',{method:'POST',headers:{Authorization:'Bearer '+uid,'Content-Type':'application/json','x-idempotency-key':p.operationId},body:JSON.stringify({payload:p})})).json(),history:async p=>(await fetch('/v1/desk/getDeskOfficeHistory',{method:'POST',headers:{Authorization:'Bearer '+uid,'Content-Type':'application/json'},body:JSON.stringify({payload:p})})).json(),refreshJournal:()=>testRefreshes++});</script></html>`;
const server=http.createServer((req,res)=>{if(req.url.startsWith('/v1/'))return app(req,res);if(req.url.startsWith('/fonts/')){res.setHeader('Content-Type','font/ttf');return res.end(fs.readFileSync('docs'+req.url));}res.setHeader('Content-Type',req.url.startsWith('/mini-office.js')?'text/javascript':req.url.startsWith('/mini-office.css')?'text/css':'text/html');res.end(req.url.startsWith('/mini-office.')?fs.readFileSync('docs'+req.url.split('?')[0]):html);});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
app=createApp({config:{allowedOrigins:[base]},payrollAccess:{},office,deskHandlers:{saveDeskOffice:office.mutate,getDeskOffice:p=>office.snapshot(p.dateKey),getDeskOfficeHistory:office.history},verifyIdToken:async token=>({uid:token}),loadAccount:async uid=>({account:{role:uid==='admin'?'ADMIN':'STAFF',status:'ACTIVE',name:uid==='admin'?'관리자':staff.find(s=>s.uid===uid)?.name},access:{apps:{deskPortal:true}}})});
const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});const context=await browser.newContext({viewport:{width:1440,height:900}}),a=await context.newPage(),b=await context.newPage(),errors=[];for(const p of [a,b])p.on('pageerror',e=>errors.push(e.message));
await context.addInitScript(()=>{const original=window.fetch;window.officeFrames=0;window.officeWrites=0;window.officeWritesPending=0;window.fetch=async(...args)=>{const url=String(args[0]);const write=url.includes('/saveDeskOffice');if(write){window.officeWrites++;window.officeWritesPending++;}try{const response=await original(...args);if(!url.includes('/office/stream')||!response.body)return response;const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';return new Response(new ReadableStream({async pull(controller){const {done,value}=await reader.read();if(done){controller.close();return;}buffer+=decoder.decode(value,{stream:true});let at;while((at=buffer.indexOf('\n\n'))>=0){if(buffer.slice(0,at).startsWith('data: '))window.officeFrames++;buffer=buffer.slice(at+2);}controller.enqueue(value);},cancel(reason){return reader.cancel(reason);}}),{status:response.status,headers:response.headers});}finally{if(write)window.officeWritesPending--;}};});
await context.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
try{
 await a.goto(base+'/?user=u0');await b.goto(base+'/?user=admin');await a.locator('[data-connected=true]').waitFor();await b.locator('[data-connected=true]').waitFor();
 assert.equal(await a.locator('.mo-name .mo-position').first().innerText(),'대리');assert.equal(await a.locator('.mo-unseated').isVisible(),false);assert.equal(await a.locator('.mo-previous').isVisible(),false);assert.equal(await a.locator('.mo-principal .mo-rank-icon svg').count(),1);assert.equal(await a.locator('.mo-deputy .mo-position').innerText(),'부원장');
 const portrait=a.locator('.mo-roster-person').filter({hasText:'홍성우'});
 assert.equal(await a.locator('.mo-roster-person').count(),7);
 const emptyDesk=a.locator('[data-seat-id="main-director"] .mo-name');
 await portrait.scrollIntoViewIfNeeded();await emptyDesk.scrollIntoViewIfNeeded();
 const points=await Promise.all([portrait.boundingBox(),emptyDesk.boundingBox()]);
 await a.mouse.move(points[0].x+12,points[0].y+15);await a.mouse.down();
 await a.mouse.move(points[1].x+16,points[1].y+12,{steps:15});await a.mouse.up();
 const liveDesk=b.locator('[data-seat-id="main-director"]');
 await liveDesk.locator('.mo-name').filter({hasText:'홍성우'}).waitFor();
 await portrait.click();await a.locator('[name=text]').fill('업무 초안');
 await a.locator('[name=presence]').fill('커피 픽업하러 가는 중');
 await a.getByRole('button',{name:'상태 저장'}).click();
 await liveDesk.locator('.mo-presence [data-icon=coffee]').waitFor();
 assert.equal(await a.locator('[name=text]').inputValue(),'업무 초안');
 assert.equal(get('desk_portal/daily_journal/'+date+'/memos'),null);
 breakListener([{uid:'u5',start:Date.now()-1000,end:Date.now()+60000}]);
 await liveDesk.locator('.mo-break-indicator').waitFor();
 assert.match(await liveDesk.locator('.mo-break-indicator').innerText(),/복귀 예정/);
 assert.ok(!await liveDesk.locator('.mo-presence').isVisible());
 await b.locator('.mo-roster-person.on-break').filter({hasText:'홍성우'}).waitFor();
 breakListener([]);await liveDesk.locator('.mo-presence [data-icon=coffee]').waitFor();
 await a.locator('[name=seat]').selectOption('');await a.getByRole('button',{name:'자리 저장',exact:true}).click();
 await liveDesk.locator('[aria-label="본관 원장실 자리 선택"]').waitFor();await a.keyboard.press('Escape');
 assert.equal(await a.locator('.mo-board details').count(),2);await a.locator('.mo-board summary').first().click();await a.getByText('본관 · 2관 · 3관 모두 확인해 주세요.',{exact:true}).waitFor();await a.getByRole('button',{name:'읽음 서명',exact:true}).first().click();await a.locator('.mo-signature').filter({hasText:'안종성'}).waitFor();await a.getByRole('button',{name:'서명 취소',exact:true}).click();await a.getByRole('button',{name:'읽음 서명',exact:true}).first().waitFor();await a.evaluate(()=>{testNotices[0].text='수정된 전체 공지';DeskMiniOffice.sync();});await a.getByText('수정된 전체 공지',{exact:true}).waitFor();assert.equal(await a.locator('.mo-board details[open]').count(),1);await a.locator('.mo-board summary').first().click();assert.equal(await a.locator('.mo-seat').count(),7);assert.equal(await a.getByRole('heading',{name:'오늘의 사무실',exact:true}).count(),0);assert.equal(await a.locator('.journal-header-tools > .mo-head-tools').count(),1);await a.getByRole('button',{name:'본관 원장실 자리 선택',exact:true}).click();assert.equal(await a.locator('[name=seat]').inputValue(),'main-director');await a.locator('[name=text]').fill('학생 시간표 변경 확인');assert.match(await a.locator('.mo-icon-preview').innerText(),/시간표·일정/);await a.getByRole('button',{name:'업무 시작',exact:true}).click();await b.getByText('학생 시간표 변경 확인',{exact:true}).waitFor({timeout:6000});
 await a.getByRole('tab',{name:'공동 업무 공지',exact:true}).click();assert.ok(await a.locator('#journalNoticesPanel').isVisible());await a.keyboard.press('ArrowLeft');assert.ok(await a.locator('#journalTasksPanel').isVisible());assert.equal(await a.locator('.mo-journal-overview > .journal-worker-picker').count(),1);
 const notices=a.getByRole('region',{name:'데스크 공지사항',exact:true});
 const workerPanel=a.getByRole('region',{name:'근무자 선택',exact:true}).filter({has:a.locator('#journalWorkerPickerTitle')});
 assert.equal(await notices.getByRole('heading',{name:'데스크 공지사항'}).count(),1);
 const desktopBoard=await notices.boundingBox(),desktopPicker=await workerPanel.boundingBox();
 assert.ok(Math.abs(desktopBoard.y-desktopPicker.y)<2 && desktopPicker.x>desktopBoard.x+desktopBoard.width);
 assert.ok(Math.abs(desktopBoard.width/(desktopBoard.width+desktopPicker.width)-0.6)<0.02);
 await a.locator('#deskJournalWorkerTabs button').first().click();assert.equal(await a.evaluate(()=>pickerClicks),1);await a.getByRole('button',{name:'접기',exact:true}).click();assert.ok(await a.locator('.journal-worker-picker').isVisible());await a.getByRole('button',{name:'펼치기',exact:true}).click();
 assert.equal(await a.locator('.mo-classroom').count(),1);assert.ok(await a.locator('.mo-task-icon[data-task-icon="시간표·일정"]').count());
 await a.getByRole('button',{name:'오늘 루틴 현황',exact:true}).click();await a.locator('.mo-routine-list article').first().waitFor();assert.equal(await a.locator('.mo-routine-list article').count(),1);assert.equal(await a.locator('.mo-routine-list').getByText('제외된 테스트').count(),0);assert.match(await a.locator('.mo-routine-counts').innerText(),/대기\s+1/);assert.match(await a.locator('.mo-routine-workers').innerText(),/안종성/);await a.locator('.mo-routines [data-routine-open]').click();assert.equal(await a.evaluate(()=>routineOpenClicks),1);
 const stationTops=await a.locator('.mo-main-floor > .mo-station').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().top));assert.equal(stationTops.length,5);assert.ok(Math.max(...stationTops)-Math.min(...stationTops)<2);
 assert.equal(await a.locator('.mo-scene .mo-routines').count(),0);assert.ok(await a.locator('.journal-worker-picker').isVisible());assert.equal(await a.locator('#moRoutineDashboard').isVisible(),false);
 await a.locator('.mo-board summary').first().click();await a.getByRole('button',{name:'읽음 서명',exact:true}).first().click();await a.locator('.mo-signature').waitFor();await a.evaluate(()=>document.fonts.ready);await a.locator('#deskMiniOffice').screenshot({path:'/private/tmp/office-dashboard-desktop.png'});await a.setViewportSize({width:390,height:844});
 const mobileBoard=await notices.boundingBox(),mobilePicker=await workerPanel.boundingBox();
 assert.ok(mobilePicker.y>=mobileBoard.y+mobileBoard.height && mobilePicker.width>=mobileBoard.width);
 await a.locator('#deskMiniOffice').screenshot({path:'/private/tmp/office-dashboard-mobile.png'});assert.ok(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await a.setViewportSize({width:1440,height:900});await a.getByRole('button',{name:'서명 취소',exact:true}).click();await a.locator('.mo-signature').waitFor({state:'detached'});
 await a.getByRole('button',{name:'오늘 루틴 현황',exact:true}).click();await a.evaluate(()=>{testRoutineData.templates.push({id:'not-prepared',title:'배정 전 등록 업무',grade:'A',active:true,weekdays:[0,1,2,3,4,5,6]});});await a.locator('[data-routine-refresh]').click();await a.getByText('배정 전 등록 업무',{exact:true}).waitFor();assert.match(await a.locator('.mo-routine-counts').innerText(),/배정 전\s+1/);
 await a.evaluate(()=>testRoutineFailure=true);await a.locator('[data-routine-refresh]').click();await a.locator('.mo-routine-error').waitFor();await a.evaluate(()=>testRoutineFailure=false);await a.locator('[data-routine-refresh]').click();await a.locator('.mo-routine-list article').first().waitFor();
 await a.reload();await a.locator('[data-connected=true]').waitFor();await a.getByText('학생 시간표 변경 확인',{exact:true}).waitFor();await a.locator('#deskMiniOffice').screenshot({path:'/private/tmp/mini-office-desktop.png'});
 await b.locator('.mo-bubble-content').filter({hasText:'학생 시간표 변경 확인'}).click();await b.locator('.mo-history-event').waitFor();await b.getByRole('button',{name:'현재 자리·업무 관리'}).click();await b.getByRole('button',{name:'✓ 완료하고 일지 기록'}).click();await a.getByText('완료 ·',{exact:false}).first().waitFor();
 const day=get('desk_portal/daily_journal/'+date);assert.equal(Object.keys(day.memos).length,1);assert.equal(Object.values(day.memos)[0].completedByUid,'admin');assert.equal(Object.values(day.memos)[0].text,'학생 시간표 변경 확인');
 await a.getByRole('button',{name:'안종성 업무 히스토리 보기'}).click();await a.locator('.mo-history-event.complete').waitFor();assert.equal(await a.locator('.mo-history-event').count(),2);await a.screenshot({path:'/private/tmp/mini-office-history.png'});await a.getByLabel('업무 히스토리 날짜').fill('2026-01-01');await a.locator('.mo-history-empty').waitFor();await a.keyboard.press('Escape');
 await a.locator('.mo-name').filter({hasText:'권민정'}).click();assert.ok(await a.locator('dialog [data-action]').count()>0);await a.keyboard.press('Escape');
 await a.getByRole('button',{name:'내 자리·업무'}).click();await a.screenshot({path:'/private/tmp/mini-office-dialog.png'});await a.keyboard.press('Escape');
 await a.getByRole('button',{name:'내 자리·업무'}).click();await a.locator('[name=text]').fill('자리 저장 중 유지할 업무');await a.getByRole('button',{name:'자리 저장',exact:true}).click();await a.getByText('자리를 저장했습니다. 작성 중인 업무를 이어서 저장하세요.',{exact:true}).waitFor();assert.equal(await a.locator('[name=text]').inputValue(),'자리 저장 중 유지할 업무');
 const beforeStartFrame=await a.evaluate(()=>officeFrames);await a.locator('[name=seat]').selectOption('');await a.getByRole('button',{name:'업무 시작',exact:true}).click();await a.locator('.mo-dialog:not(.mo-routine-state-dialog)').waitFor({state:'hidden'});assert.equal(Object.values(get('desk_portal/daily_journal/'+date+'/office/workers')).find(w=>w.uid==='u0').seat,'');await a.waitForFunction(n=>officeFrames>n,beforeStartFrame);
 await a.getByRole('button',{name:'내 자리·업무'}).click();await a.locator('[name=text]').fill('완료 시 수정한 최종 내용');await a.getByRole('button',{name:'✓ 완료하고 일지 기록'}).click();await a.locator('.mo-dialog:not(.mo-routine-state-dialog)').waitFor({state:'hidden'});assert.ok(Object.values(get('desk_portal/daily_journal/'+date+'/memos')).some(m=>m.text==='완료 시 수정한 최종 내용'));
 await a.getByRole('button',{name:'내 자리·업무'}).click();await a.getByRole('button',{name:'업무 히스토리',exact:true}).click();await a.locator('.mo-history-event.complete').first().waitFor();assert.ok(await a.getByText('완료 시 수정한 최종 내용',{exact:true}).isVisible());await a.keyboard.press('Escape');
 assert.ok(await a.locator('.mo-classroom .mo-seat').isVisible());await a.getByRole('button',{name:'본관 강의실 자리 선택',exact:true}).click();await a.locator('[name=classroom]').fill('301호');await a.locator('[name=text]').fill('수업 지도');await a.getByRole('button',{name:'업무 시작',exact:true}).click();await a.locator('.mo-classroom .working').waitFor();
 assert.equal(await a.locator('.mo-classroom .mo-task-icon').getAttribute('data-task-icon'),'수업·학습');
 await a.getByRole('button',{name:'내 자리·업무'}).click();
 await a.getByRole('button',{name:'＋ 새로운 업무',exact:true}).click();await a.locator('[name=text]').fill('상담 준비');await a.locator('[name=progress]').fill('50');await a.getByRole('button',{name:'업무 시작',exact:true}).click();
 await b.locator('.mo-classroom [role=progressbar][aria-valuenow="50"]').waitFor();
 await a.getByRole('button',{name:'내 자리·업무'}).click();assert.equal(await a.locator('[data-task]').count(),2);await a.locator('[data-task]').filter({hasText:'수업 지도'}).click();await a.getByRole('button',{name:'말풍선에 표시',exact:true}).click();
 await b.locator('.mo-classroom .mo-bubble strong').filter({hasText:'수업 지도'}).waitFor();
 await a.screenshot({path:'/private/tmp/mini-office-multiple-tasks.png',fullPage:true});
 // Click the gauge, enter a precise percentage, and observe the other client.
 await a.locator('.mo-classroom [data-progress]').click();await a.getByRole('slider',{name:'업무 진행률',exact:true}).fill('67');await a.getByRole('button',{name:'진행률 저장',exact:true}).click();await b.locator('.mo-classroom [role=progressbar][aria-valuenow="67"]').waitFor();
 await a.getByRole('button',{name:'안종성 업무 히스토리 보기',exact:true}).click();await a.getByLabel('새로운 업무 바로 입력').fill('히스토리에서 추가한 업무');await a.getByRole('button',{name:'업무 추가',exact:true}).click();await a.getByText('업무를 추가했습니다.',{exact:true}).waitFor();await b.locator('.mo-classroom .mo-bubble-content').filter({hasText:'히스토리에서 추가한 업무'}).waitFor();await a.screenshot({path:'/private/tmp/office-quick-history.png'});await a.keyboard.press('Escape');
 assert.ok(await a.locator('.mo-classroom .mo-shift').getAttribute('aria-label'));
 // Identical realtime snapshots must keep the focused seat control attached.
 const frame=await a.evaluate(()=>{window.keptSeat=document.querySelector('[data-seat-id="main-classroom"] .mo-drag-character');keptSeat.focus();return officeFrames;});
 put('desk_portal/daily_journal/'+date+'/office',get('desk_portal/daily_journal/'+date+'/office'));
 await a.waitForFunction(n=>officeFrames>n,frame);assert.equal(await a.evaluate(()=>keptSeat.isConnected&&document.activeElement===keptSeat),true);
 // Actual pointer drag into an empty seat, then swap with another worker and restore.
 async function dragSeat(from,to){
  const handle=a.locator(`[data-seat-id="${from}"] .mo-drag-character`),target=a.locator(`[data-seat-id="${to}"] .mo-name`);
  await a.waitForFunction(()=>officeWritesPending===0);
  const boxes=await Promise.all([handle.boundingBox(),target.boundingBox()]);
  await a.evaluate(({top,bottom})=>window.scrollTo({top:scrollY+(top+bottom-innerHeight)/2,behavior:'instant'}),{top:Math.min(boxes[0].y,boxes[1].y),bottom:Math.max(boxes[0].y+boxes[0].height,boxes[1].y+boxes[1].height)});
  const start=await handle.boundingBox(),end=await target.boundingBox(),viewport=a.viewportSize();
  assert.ok(start.y>=0&&start.y+start.height<=viewport.height&&end.y>=0&&end.y+end.height<=viewport.height,'Both drag endpoints must be inside the viewport');const writes=await a.evaluate(()=>officeWrites);await a.mouse.move(start.x+start.width/2,start.y+start.height/2);await a.mouse.down();await a.mouse.move(end.x+end.width/2,end.y+end.height/2,{steps:12});await a.mouse.up();await a.waitForFunction(n=>officeWrites>n&&officeWritesPending===0,writes);
 }
 await dragSeat('main-classroom','main-1');await b.locator('[data-seat-id="main-1"] .mo-name').filter({hasText:'안종성'}).waitFor();await a.locator('[data-seat-id="main-1"] .mo-name').filter({hasText:'안종성'}).waitFor();
 await dragSeat('main-1','main-2');await b.locator('[data-seat-id="main-2"] .mo-name').filter({hasText:'안종성'}).waitFor();await a.locator('[data-seat-id="main-2"] .mo-name').filter({hasText:'안종성'}).waitFor();await b.locator('[data-seat-id="main-1"] .mo-name').filter({hasText:'권민정'}).waitFor();
 await dragSeat('main-2','main-classroom');await b.locator('.mo-classroom .mo-name').filter({hasText:'안종성'}).waitFor();
 await a.screenshot({path:'/private/tmp/office-interactions-desktop.png',fullPage:true});
 put('desk_portal/staff_attendance/'+date.slice(0,7)+'/'+date+'/u0',{clockOut:new Date().toISOString()});
 await a.locator('.mo-classroom .empty').waitFor();await b.locator('.mo-classroom .empty').waitFor();
 await a.getByRole('button',{name:'내 자리·업무'}).click();await a.getByText('퇴근으로 자리가 비워졌습니다. 연장 근무를 하려면 본인이 자리를 다시 선택해 주세요.',{exact:true}).waitFor();await a.locator('[name=seat]').selectOption('main-classroom');await a.getByRole('button',{name:'자리 저장',exact:true}).click();await a.locator('.mo-classroom .working').waitFor();await a.keyboard.press('Escape');
 await a.setViewportSize({width:390,height:844});await a.screenshot({path:'/private/tmp/mini-office-mobile.png',fullPage:true});assert.ok(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await a.getByRole('button',{name:'2관',exact:true}).click();assert.equal(await a.locator('.mo-room.mobile-active').getAttribute('data-room'),'annex-2');assert.ok(await a.locator('.mo-board').isVisible());
 // Keep an active office subscribed while covered, including across the server's 22s stream rotation.
 await b.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
 const publish=async action=>{
  const who=(await office.snapshot(date)).workers[snapshot.people[0].key];
  const result=await office.mutate({...action,dateKey:date,workerKey:who.key,version:who.version,operationId:crypto.randomUUID()},{role:'STAFF',uid:who.uid,name:who.name});
  assert.equal(result.success,true,result.message);
 };
 await publish({action:'seat',seat:'main-director'});
 const coveredSeat=b.locator('[data-seat-id="main-director"]');
 await coveredSeat.locator('.mo-name').filter({hasText:'안종성'}).waitFor({state:'attached',timeout:5000});
 await b.waitForTimeout(23000);
 await publish({action:'presence',text:'커피 픽업'});
 await coveredSeat.locator('.mo-presence').filter({hasText:'커피 픽업'}).waitFor({state:'attached',timeout:5000});
 assert.equal(await b.evaluate(()=>document.hidden),true);
 await b.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});
 await context.setOffline(true);await a.locator('[data-connected=false]').waitFor();assert.equal(await a.locator('.mo-sync').count(),0);assert.equal(await a.locator('.mo-seat').count(),7);await context.setOffline(false);await a.locator('[data-connected=true]').waitFor();
 await a.locator('[data-connected=true]').waitFor();assert.equal([...listeners.values()].reduce((n,s)=>n+s.size,0),4);
 await a.evaluate(()=>{testActive=false;DeskMiniOffice.sync();});await b.evaluate(()=>{testActive=false;DeskMiniOffice.sync();});await a.waitForTimeout(200);assert.equal([...listeners.values()].reduce((n,s)=>n+s.size,0),0);assert.deepEqual(errors,[]);
 console.log('PASS two authenticated clients: duplicate snapshot focus retention, three consecutive seat moves/swaps, realtime start, admin completion, atomic journal, own-only controls, mobile, reconnect, unsubscribe');
}catch(e){console.error('BROWSER',await a.locator('body').innerText());await a.screenshot({path:'/private/tmp/mini-office-failure.png'});throw e;}finally{await browser.close();await new Promise(r=>server.close(r));}
