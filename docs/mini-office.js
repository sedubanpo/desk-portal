(function(){
'use strict';
const seats=[['main-1','1관 1번'],['main-2','1관 2번'],['main-3','1관 3번'],['main-director','1관 원장실'],['main-classroom','1관 강의실'],['annex-4f','2관(4층)'],['annex-2','3관(2동)']];
const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clock=v=>v?new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(v)):'';
const dateNow=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
let renderSignature='';
let toolbar,drag=null,serverOffset=0,lastShiftMinute='',root,bridge,data,contextKey='',dataContextKey='',controller,retry,timer,dialog,generation=0,connected=false,collapsed=false,currentRoom='main',errorDelay=1000,saving=false;
const api=async(p)=>{const r=await bridge.save(p);if(!r?.success)throw Error(r?.message||'저장하지 못했습니다.');return r;};
function badge(name){
 const person=data?.people?.find(p=>p.name===name);
 const leader=name==='김용찬'?'대표':name==='홍성우'?'부원장':'';
 const position=leader||person?.position||'';
 const crown='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 7 5 4 4-7 4 7 5-4-2 12H5Z" fill="currentColor"/><path d="M6 22h12" stroke="currentColor" stroke-width="2"/></svg>';
 return `<span class="mo-person-label ${leader?'mo-leader '+(name==='김용찬'?'mo-principal':'mo-deputy'):''}">${leader?`<span class="mo-rank-icon">${crown}</span><span class="mo-person-name">${escape(name)}</span>`:bridge.badge(name)}${position?`<span class="mo-position">${escape(position)}</span>`:''}</span>`;
}
function appearance(name){
 const hash=[...name].reduce((n,c)=>(n*31+c.charCodeAt(0))>>>0,0),shirts=['#2865ec','#8461dd','#f18667','#1887b8','#5369ba'],hair=['#263253','#423454','#764b38'];
 return {hash,shirt:shirts[hash%shirts.length],hair:hair[hash%hair.length]};
}
function character(name,portrait=false){
 const {hash,shirt,hair}=appearance(name);
 const fringe=['M8 9h11v3H8z','M7 9h5v5H7zm5 0h5v2h-5z','M16 9h9v4h-5v-2h-4z','M7 9h18v2h-5v2h-3v-2H7z'][hash%4];
 return `<svg class="mo-character" viewBox="${portrait?'2 1 28 27':'0 0 32 42'}" shape-rendering="crispEdges" aria-hidden="true"><path fill="#23345c" d="M8 32h7v8H7v-3h1m10-5h7v8h-8v-3h1"/><path fill="${shirt}" d="M7 21h18v14H7z"/><path fill="#fff" d="M12 21h3v2h2v-2h3v4h-3v4h-2v-4h-3zM19 28h4v3h-4z"/><path fill="#efc69f" d="M7 8h18v13H7zM4 24h4v9H4zm20 0h4v9h-4z"/><path fill="${hair}" d="M7 4h18v7H7zM4 8h5v8H4zm19 0h5v8h-5z"/><path fill="${hair}" d="${fringe}"/><path fill="#1a2847" d="M10 14h3v3h-3zm9 0h3v3h-3z"/><path fill="#c0856e" d="M14 19h5v2h-5z"/>${hash%2?'<path fill="#dbb766" d="M20 5h6v3h-6z"/>':''}</svg>`;
}
// Small hand-drawn sprites share the same pixel grid as the room furniture.
const activitySprites=[
 {id:'coffee',words:/커피|카페|라테|라떼|음료|차 한잔/,ink:'#86482f',light:'#f3c385',lines:['...x.x....','....x.x...','..........','.xxxxxxx..','.xoooox.xx','.xoooox..x','.xooooxxxx','..xxxx....','xxxxxxxxx.']},
 {id:'meal',words:/식사|점심|저녁|간식|도시락/,ink:'#80512e',light:'#efd39c',lines:['...x.x....','..x.x.....','..........','.xxooxxx..','xooooooox.','xxxxxxxxxx','.xoooooox.','..xxxxxx..','...xxxx...']},
 {id:'phone',words:/전화|통화|연락/,ink:'#35666a',light:'#8ec9bb',lines:['..xxx.....','.xoox.....','.xoox.....','.xox......','..xox.....','...xox.xx.','....xxxoox','.....xooox','......xxx.']},
 {id:'walk',words:/외출|이동|이송|가는|다녀|방문|픽업|심부름/,ink:'#315980',light:'#adddff',lines:['.....xx...','.....xx...','...xxxx...','..x.ox.x..','....xx..x.','...xox....','..xx..x...','..x....x..','.xx....xx.']},
 {id:'chat',words:/상담|회의|미팅|면담|응대/,ink:'#5b517d',light:'#ccc1e3',lines:['.xxxxxxx..','xooooooox.','xoxoxoxox.','xooooooox.','.xxxxxxx..','..xx..ooox','..x...xxox','.......xx.','........x.']},
 {id:'book',words:/수업|교재|자료|독서|프린트|출력|정리/,ink:'#426674',light:'#b7d8dd',lines:['..........','xxxx..xxxx','xoooxxooox','xoooxxooox','xoxoxxoxox','xoooxxooox','xoooxxooox','xxxx..xxxx','....xx....']},
 {id:'rest',words:/휴게|휴식|쉬는/,ink:'#416555',light:'#99c5a2',lines:['.......xxx','.....xooox','....xooox.','....xoox..','..xx.xx...','.xooxx....','..xxx.....','...x......','..xx......']},
 {id:'desk',words:/.*/,ink:'#416064',light:'#a7d6cc',lines:['xxxxxxxxxx','xoooooooox','xoxxooooox','xooooxxoox','xoooooooox','xxxxxxxxxx','....xx....','...xxxx...','..........']}
];
function pixelIcon(sprite){
 const pixels={x:'',o:''};
 sprite.lines.forEach((row,y)=>[...row].forEach((pixel,x)=>{if(pixel in pixels)pixels[pixel]+='M'+x+' '+y+'h1v1h-1z';}));
 return '<svg class="mo-pixel-icon" data-icon="'+sprite.id+'" aria-hidden="true" viewBox="0 0 10 9" shape-rendering="crispEdges"><path fill="'+sprite.ink+'" d="'+pixels.x+'"/><path fill="'+sprite.light+'" d="'+pixels.o+'"/></svg>';
}
const activityIcons=new Map(activitySprites.map(sprite=>[sprite.id,pixelIcon(sprite)]));
function activityIcon(text){return activityIcons.get(activitySprites.find(s=>s.words.test(text)).id);}
function breakMarkup(person){
 return `<span class="mo-break-indicator" data-break-uid="${escape(person.uid)}" role="status">${activityIcons.get('coffee')}<strong>휴게 중</strong><span></span></span>`;
}
function motionControl(){
 const paused=root.classList.contains('mo-paused');
 return `<button type="button" class="mo-motion-control" aria-controls="moFloor">
   <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path class="mo-stop" d="M3 2h4v12H3zM9 2h4v12H9z"/><path class="mo-play" d="M4 2l10 6-10 6z"/></svg>
   <b>${paused?'동작 재생':'동작 멈추기'}</b>
 </button>`;
}
const shared=id=>data?.sharedSeats?.includes(id)===true;
const scheduled=p=>p.shifts?.length&&!p.offSchedule;
const tasksOf=p=>Object.values(p.tasks||(p.task?[p.task]:{})).sort((a,b)=>
 Number(b.id===p.task?.id)-Number(a.id===p.task?.id)||
 String(a.startedAt||'').localeCompare(String(b.startedAt||''))||(a.batchIndex||0)-(b.batchIndex||0));
function seatLabel(p){
 const label=seats.find(([id])=>id===p.seat)?.[1];
 if(p.seat==='main-classroom'&&p.classroom)return label+' '+p.classroom;
 return label||(p.seat==='annex-3'?'구 3관(폐관)':p.checkedOut?'근무 종료':'미배치');
}
function reportText(list){
 const now=Date.now()+serverOffset;
 const lines=[],groups=new Map();
 const workers=list.map(p=>({...p,jobs:tasksOf(p)})).filter(p=>scheduled(p)||p.seat||p.jobs.length||p.lastCompletedAt);
 const ordered=[...seats.map(([id])=>id),''];
 for(const p of workers){
  const section=p.seat?.startsWith('main-')?'1관':p.seat?seatLabel(p):p.checkedOut?'근무 종료':'미배치';
  if(!groups.has(section))groups.set(section,[]);
  groups.get(section).push(p);
 }
 const date=data.dateKey,stamp=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',year:'numeric',month:'long',day:'numeric',weekday:'short'}).format(new Date(date+'T12:00:00+09:00'));
 lines.push(stamp+' 데스크 근무 현황'+(date===dateNow()?' · '+clock(now)+' 기준':''));
 lines.push('근무표 '+workers.filter(scheduled).length+'명 · 자리 배치 '+workers.filter(p=>p.seat).length+'명 · 진행 업무 '+workers.reduce((n,p)=>n+p.jobs.length,0)+'건');
 const rank=p=>ordered.indexOf(p.seat||'');
 const clean=text=>text.replace(/\s+/g,' ').trim();
 const slots=sortedBreaks();
 const sections=['1관','2관(4층)','3관(2동)','미배치','근무 종료'];
 for(const [section,group] of [...groups].sort(([a],[b])=>sections.indexOf(a)-sections.indexOf(b))){
  lines.push('','['+section+']');
  for(const p of group.sort((a,b)=>rank(a)-rank(b))){
   const shifts=scheduled(p)?p.shifts.map(s=>s.start&&s.end?s.start+'–'+s.end:'시간 미정').sort().join(', '):'근무표 외';
   const place=section==='1관'?clean(seatLabel(p)).replace(/^1관 /,'')+' · ':'';
   const back=breakEnd(p.uid,slots,now);
   lines.push(place+p.name+' ('+shifts+')'+(back>now?' · 휴게 중, '+clock(back)+' 복귀 예정':''));
   const tasks=p.jobs;
   for(const task of tasks)lines.push('  - '+clean(task.text)+' ('+(Number(task.progress)||0)+'%)');
   if(!tasks.length)lines.push('  - '+(p.lastCompletedAt?'업무 완료 · '+clock(p.lastCompletedAt):p.checkedOut?'진행 업무 없음':'업무 대기'));
  }
 }
 return lines.join('\n');
}
async function copyOfficeReport(){
 const c=bridge.context();
 if(!connected||!data||saving||drag||!c.active||!c.identity||c.identity.uid+':'+c.dateKey+':'+dateNow()!==dataContextKey)return;
 const key=dataContextKey,text=reportText(people());
 const status=()=>root.querySelector('.mo-copy-status');
 try{
  await navigator.clipboard.writeText(text);
  if(key===dataContextKey&&status()){
   const node=status();node.textContent='근무 현황을 복사했습니다.';
   setTimeout(()=>{node.textContent='';},3500);
  }
 }catch{
  if(key!==dataContextKey||dialog.open)return;
  dialog.setAttribute('aria-label','근무 현황 복사');
  dialog.innerHTML='<header><h3>근무 현황 복사</h3><button type="button" data-close>닫기</button></header><div class="mo-form-body"><label>자동 복사가 차단됐습니다. 아래 내용을 직접 복사하세요.<textarea readonly rows="13"></textarea></label></div>';
  const field=dialog.querySelector('textarea');field.value=text;
  dialog.querySelector('[data-close]').onclick=()=>dialog.close();
  dialog.showModal();field.focus();field.select();
 }
}
function renderRoster(list){
 const roster=list.filter(scheduled);
 const today=data.dateKey===dateNow();
 return `<header><strong>${today?'오늘':'선택일'} 근무자</strong><span>${roster.length}명</span>${today&&roster.some(allowed)?'<small>얼굴을 자리로 끌거나 눌러 배치하세요.</small>':''}${today&&list.some(p=>seats.some(([id])=>id===p.seat))?motionControl():''}<button type="button" class="mo-copy" data-office-copy ${connected?'':'disabled'}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h1"/></svg>근무 현황 복사</button></header><div class="mo-copy-status" role="status"></div><div class="mo-portraits">${roster.map(p=>{
  const seat=seatLabel(p);
  return `<button type="button" class="mo-roster-person" ${today&&allowed(p)?'data-drag-worker':'data-worker'}="${escape(p.key)}"><span class="mo-portrait" aria-hidden="true">${character(p.name,true)}</span><span class="mo-roster-info"><strong>${escape(p.name)}</strong><small>${escape(seat)}</small>${p.presence?`<span class="mo-roster-status" title="${escape(p.presence)}">${activityIcon(p.presence)}${escape(p.presence)}</span>`:''}${breakMarkup(p)}</span></button>`;
 }).join('')||'<small>근무표에 등록된 근무자가 없습니다.</small>'}</div>`;
}
function people(){const map=new Map((data?.people||[]).map(p=>[p.key,{...p,...data.workers[p.key],shifts:p.shifts}]));for(const [key,w]of Object.entries(data?.workers||{}))if(!map.has(key))map.set(key,{...w,key,offSchedule:true});return [...map.values()];}
function canManage(){const identity=bridge.context().identity;return identity?.role==='ADMIN'||(data?.managementUids||[]).includes(identity?.uid);}
function allowed(p){return canManage()||bridge.context().identity?.uid===p.uid;}
const motionNames={phone:'통화',calculate:'계산기 입력',write:'필기',read:'책장 넘기기',sort:'서류 정리',type:'타이핑'};
function taskIcon(text=''){
 const types=[
  [/전화|통화|콜백/,'☎','상담·연락','phone'],
  [/문자|메시지|카톡|슬랙|전산|메일|업로드/,'▤','전산·메시지','type'],
  [/상담|학부모|연락|응대/,'☎','상담·연락','phone'],
  [/수납|수강료|결제|정산|급여|환불|입금|회계/,'₩','수납·정산','calculate'],
  [/시간표|스케줄|일정|배정/,'▦','시간표·일정','write'],
  [/출결|출석|등원|하원/,'✓','출결 확인','write'],
  [/청소|정리|점검|물품|재고|시설|분류|배부|택배/,'✦','환경·물품','sort'],
  [/블로그|홍보|게시|작성|보고|기록|필기|서류|메모/,'✎','작성·기록','write'],
  [/교재|수업|강의|지도|학습|보강|독서|검토|자료/,'▤','수업·자료','read']
 ];
 const [,symbol,label,motion]=types.find(([pattern])=>pattern.test(text))||[null,'▤','일반 업무','type'];
 return {symbol,label,motion};
}
function shiftMarkup(p){
 const now=Date.now()+serverOffset;
 const intervals=(p.shifts||[]).flatMap(s=>{
  if(!/^\d{2}:\d{2}$/.test(s.start)||!/^\d{2}:\d{2}$/.test(s.end))return [];
  const start=Date.parse(data.dateKey+'T'+s.start+':00+09:00');let end=Date.parse(data.dateKey+'T'+s.end+':00+09:00');if(end<=start)end+=86400000;
  return Number.isFinite(start)&&Number.isFinite(end)?[{start,end}]:[];
 }).sort((a,b)=>a.start-b.start);
 // Merge overlapping shifts so the remaining time is never counted twice.
 const merged=[];for(const span of intervals){const last=merged.at(-1);if(last&&span.start<=last.end)last.end=Math.max(last.end,span.end);else merged.push({...span});}
 const total=merged.reduce((n,s)=>n+s.end-s.start,0),left=merged.reduce((n,s)=>n+Math.max(0,s.end-Math.max(now,s.start)),0);
 const minutes=Math.ceil(left/60000),label=!total?'일정 없음':now<merged[0].start?'시작 전':minutes?`${Math.floor(minutes/60)}시간 ${minutes%60}분 남음`:'근무 종료';
 const percent=total?Math.max(0,Math.min(100,Math.round(left/total*100))):0;
 return `<span class="mo-shift" title="근무표 기준 · ${escape(label)}" aria-label="${escape(p.name)} 근무표 기준 ${escape(label)}"><span class="mo-shift-track"><i style="height:${percent}%"></i></span><small>${escape(label)}</small></span>`;
}
// Rest is a live display over the seat. The stored task, progress and seat stay independent.
const sortedBreaks=()=>(data.breakSlots||[]).slice().sort((a,b)=>a.start-b.start);
function breakEnd(uid,slots,now){
 let end=now;
 for(const slot of slots)if(slot.uid===uid&&slot.start<=end&&end<slot.end)end=slot.end;
 return end;
}
function updateSeatBreaks(){
 if(!data)return;
 const now=Date.now()+serverOffset,slots=sortedBreaks();
 for(const indicator of root.querySelectorAll('[data-break-uid]')){
  const returnAt=breakEnd(indicator.dataset.breakUid,slots,now);
  const active=returnAt>now;
  const label=active?'복귀 예정 '+clock(returnAt):'';
  if(indicator.lastElementChild.textContent!==label)indicator.lastElementChild.textContent=label;
  indicator.closest('.mo-seat, .mo-roster-person').classList.toggle('on-break',!!active);
 }
}
// The screen and worker use the same coordinate system as the furniture artwork.
const deskProps = {
 'main-1':'plant', 'main-2':'lamp', 'main-3':'printer', 'main-director':'books',
 'main-classroom':'plant', 'annex-4f':'books', 'annex-2':'lamp'
};
// All poses use the same 72 × 58 grid. The drag target never moves with the hands.
function sprite(id,part=''){
 const art='<use href="./assets/office-crew.svg#'+id+'"/>';
 return part?'<g class="mo-'+part+'">'+art+'</g>':art;
}
function workHands(motion){
 switch(motion){
  case 'phone':return sprite('keys')+sprite('far-arm')+sprite('receiver','receiver')+sprite('voice','voice');
  case 'calculate':return sprite('calculator')+'<path class="mo-key" fill="#fff6bf" d="M24 22h5v2h-5z"/>'+sprite('arm','tap');
  case 'write':return sprite('paper')+'<g class="mo-pen">'+sprite('arm')+sprite('pencil')+'</g>';
  case 'read':return sprite('book')+sprite('leaf','page')+sprite('arm','turn');
  case 'sort':return sprite('folders')+'<g class="mo-file">'+sprite('file')+sprite('arm')+'</g>';
  case 'type':return sprite('keys')+sprite('far-arm','left-hand')+sprite('arm','right-hand');
  default:return sprite('keys')+sprite('arm');
 }
}
function seatedWorker(person,prop){
 const {hash,shirt,hair}=appearance(person.name);
 const {symbol,label,motion}=person.task?taskIcon(person.task.text):{motion:'idle'};
 const screen=person.task
  ? `<text x="13" y="15" text-anchor="middle" font-size="9" fill="white" data-task-icon="${label}">${symbol}</text>
     <path fill="#a1d6ff" d="M19 8h7v1h-7zm0 3h5v1h-5z"/><path class="mo-cursor" fill="#fff" d="M19 14h4v1h-4z"/>`
  : '<path fill="#9cd1ff" d="M10 14h2v-3h3V9h4v2h3v3h2v1H10z"/>';
 return `<g data-motion="${motion}" style="--mo-phase:-${hash%4300}ms">
   ${sprite('counter')}<use href="./assets/office-stations.svg#${prop}" transform="translate(21 7) scale(.66)"/>
   <g class="mo-on-duty">${screen}</g>
   <g class="mo-off-duty"><path fill="#2d3975" d="M6 6h22v11H6z"/>${sprite('moon')}</g>
   ${sprite('chair')}
   <g class="mo-employee" color="${shirt}">
    ${sprite('legs')}${sprite('shirt')}
    <g class="mo-face">
      ${sprite('face')}
      <g color="${hair}">${sprite('hair')}${sprite('bangs'+hash%4)}${hash%2?sprite('clip'):''}</g>
      <g class="mo-on-duty">
        ${sprite('eyes','eyes')}${sprite('closed','blink')}${motion==='phone'?sprite('speaking','speaking'):''}
      </g>
      <g class="mo-off-duty">${sprite('closed')}</g>
    </g>
    <g class="mo-on-duty">${workHands(motion)}</g>
    <g class="mo-off-duty">
      <g class="mo-drink">${sprite('arm')}${sprite('cup')}${sprite('steam','steam')}</g>
    </g>
   </g>
   ${sprite('armrest')}
 </g>`;
}
function workstation(id,person,editable){
 const prop=deskProps[id];
 const art=person?seatedWorker(person,prop):['desk',prop,'chair','coffee'].map(piece=>`<use href="./assets/office-stations.svg#${piece}"/>`).join('');
 return `<div class="mo-furniture">
   ${person?`<button type="button" class="mo-drag-character" data-drag-worker="${escape(person.key)}" aria-label="${escape(person.name)} 자리 이동" ${editable?'':'disabled'}></button>`:''}
   <svg class="mo-workstation" viewBox="0 0 72 58" shape-rendering="crispEdges" aria-hidden="true">${art}</svg>
 </div>`;
}
function taskRow(p,t,editable){
 const key=escape(p.key),id=escape(t.id),progress=Number(t.progress)||0;
 const name=escape(p.name),text=escape(t.text);
 return `<li>
   <button type="button" class="mo-work-title" data-open-task="${id}" data-worker="${key}" title="${text}" aria-label="${name} 업무 보기 · ${text}">
    <time>${clock(t.startedAt)}</time><strong>${text}</strong>
   </button>
   <button type="button" class="mo-progress-control" data-progress="${key}" data-job="${id}" aria-label="${name} ${text} 진행률 ${progress}% 조절" ${editable?'':'disabled'}>
    <span class="mo-progress" role="progressbar" aria-label="${text} 진행률" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}"><i style="width:${progress}%"></i></span>
    <span class="mo-progress-caption">${progress}%</span>
   </button>
 </li>`;
}
function seatMarkup(id,p) {
 const tasks=p?tasksOf(p):[];
 const task=p?.task,editable=p&&allowed(p)&&data.dateKey===dateNow();
 const label=seats.find(s=>s[0]===id)[1];
 const desk=workstation(id,p,editable);
 if(!p)return `<div data-seat-id="${id}" class="mo-seat empty">${desk}
   <button type="button" class="mo-bubble-content" data-seat="${id}" data-worker="" aria-label="${label} 자리 선택"><span aria-hidden="true">＋</span> 자리 선택</button>
 </div>`;
 const key=escape(p.key),name=escape(p.name);
 return `<div data-seat-id="${id}" class="mo-seat ${task?'working':'occupied'}" data-occupant="${key}">
   ${desk}
   <button type="button" class="mo-name" data-worker="${key}" data-seat="${id}">${badge(p.name)}${p.offSchedule?'<small>근무표 변경됨</small>':''}</button>
   <span data-shift-worker="${key}">${shiftMarkup(p)}</span>
   <div class="mo-bubble">
     ${breakMarkup(p)}
     ${p.presence?`<button type="button" class="mo-presence" data-worker="${key}" title="${escape(p.presence)}">${activityIcon(p.presence)}<b>${escape(p.presence)}</b></button>`:''}
     ${tasks.length?`<div class="mo-active-label">진행 중 <b>${tasks.length}건</b></div>
      <ul class="mo-work-rows" aria-label="${name} 진행 업무">${tasks.map(t=>taskRow(p,t,editable)).join('')}</ul>`:
      `<div class="mo-idle">${p.lastCompletedAt?'완료 · '+clock(p.lastCompletedAt):'업무 대기'}</div>`}
     <button type="button" class="mo-history-link" data-history="${key}" aria-label="${name} 업무 히스토리 보기">업무 히스토리 ↗</button>
   </div>
   ${editable&&tasks.length<(data.maxTasks||20)?`<button type="button" class="mo-seat-manage" data-worker="${key}" data-add-work aria-label="${name} 업무 추가">＋ 업무 추가</button>`:''}
 </div>`;
}
let noticeSignature='';
function paintBoard(){
 const board=root.querySelector('.mo-board'),items=bridge.context().active?(bridge.notices?.()||[]):[];
 const signature=JSON.stringify([items,bridge.readerName?.()]);if(signature===noticeSignature&&board.children.length)return;noticeSignature=signature;
 const opened=new Set([...board.querySelectorAll('details[open]')].map(el=>el.dataset.notice));
 const check='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>';
 board.innerHTML=`<header><h4 id="deskOfficeNoticesTitle">데스크 공지사항</h4><span class="mo-board-count">전체 공지 ${items.length}건</span></header><div class="mo-board-notices">${items.length?items.map(item=>{
  const readers=item.ackWorkers||[],read=readers.includes(bridge.readerName?.());
  return `<details data-notice="${escape(item.id)}" ${opened.has(String(item.id))?'open':''}><summary><strong>${escape(item.text)}</strong><span class="mo-read-count" aria-label="${readers.length}명 읽음">${check}${readers.length}</span><span class="mo-board-expand" aria-hidden="true">＋</span></summary><div class="mo-board-detail"><div class="mo-notice-copy"><p>${escape(item.note||'별도 상세 내용이 없습니다.')}</p><small>기록 · ${escape(item.author)}${item.updatedAt?`<time>${escape(String(item.updatedAt).slice(0,10))}</time>`:''}</small></div><aside class="mo-signatures" aria-label="읽은 근무자"><span>읽고 확인했어요</span><div>${readers.length?readers.map(name=>`<span class="mo-signature">${escape(name)}</span>`).join(''):'<span class="mo-signature-empty">첫 서명을 남겨 주세요</span>'}</div>${bridge.readerName?.()?`<button data-notice-ack="${escape(item.id)}" aria-pressed="${read}" ${item.saving?'disabled':''}>${check}${item.saving?'저장 중…':read?'서명 취소':'읽음 서명'}</button>`:''}</aside></div></details>`;
 }).join(''):'<p class="mo-board-empty">등록된 전체 공지사항이 없습니다.</p>'}</div>`;
}
// A nook uses only the space left over by a taller neighbour's task card.
const nooks={
 'main-1':'fig','main-2':'shelf','main-3':'sofa','main-director':'lamp',
 'main-classroom':'board','annex-4f':'shelf','annex-2':'cooler'
};
function nook(id){
 return `<div class="mo-nook" aria-hidden="true"><svg viewBox="0 0 84 72" shape-rendering="crispEdges"><use href="./assets/office-interior.svg#${nooks[id]}"/></svg></div>`;
}
// Allocate one column per shared occupant, wrapping groups larger than three.
const roomColumns=(id,list)=>Math.max(1,Math.min(3,list.filter(p=>p.seat===id).length));
function renderRoom(id, label, desks, list) {
 const main=id==='main';
 const inUse=list.filter(p=>desks.some(([seat])=>seat===p.seat)).length;
 return `<section class="mo-room ${main?'mo-main':''} ${currentRoom===id?'mobile-active':''}" data-room="${id}" aria-label="${label} 근무 배치">
   <div class="mo-wall">${main?'<svg class="mo-hanging" viewBox="0 0 45 45" shape-rendering="crispEdges" aria-hidden="true"><use href="./assets/office-interior.svg#hanging"/></svg>':''}<h4>${label}<small>${inUse}명 배치</small></h4></div>
   <div class="${main?'mo-main-floor':'mo-desks'}">${desks.map(([seat,name],i)=>{
     const occupants=list.filter(p=>p.seat===seat);
     const title=!main?'데스크':i<3?'데스크 '+(i+1):name.replace('1관 ','');
     const together=shared(seat);
     const add=together&&occupants.length>0&&data.dateKey===dateNow()&&list.some(p=>canPlace(p,seat));
     return `<section class="mo-station${occupants.length>1?' mo-shared':''}" style="--places:${roomColumns(seat,list)}" aria-label="${name} ${occupants.length}명">
       <h5>${title}${together?' · '+occupants.length+'명':''}</h5>
       ${occupants.length?occupants.map(p=>seatMarkup(seat,p)).join(''):seatMarkup(seat,null)+nook(seat)}
       ${add?`<button type="button" class="mo-join" data-seat-id="${seat}" data-seat="${seat}" data-worker="" aria-label="${name} 근무자 추가 배치">＋ 추가 배치</button>`:''}
      </section>`;
   }).join('')}</div>
 </section>`;
}
function paint(){if(!data||drag)return;
 const list=people();
 root.classList.toggle('mo-today',data.dateKey===dateNow());
 const scene=root.querySelector('.mo-scene');
 const main=4+roomColumns('main-director',list),annex=roomColumns('annex-4f',list);
 scene.style.setProperty('--main-columns',main);
 scene.style.setProperty('--annex-columns',annex);
 scene.style.setProperty('--main-size',main+'fr');
 scene.style.setProperty('--annex-size',annex+'fr');
 scene.dataset.places=main+annex+1;
 scene.innerHTML=renderRoom('main','1관',seats.slice(0,5),list)
  +seats.slice(5).map(seat=>renderRoom(seat[0],seat[1],[seat],list)).join('');
 root.querySelector('.mo-roster').innerHTML=renderRoster(list);
 updateSeatBreaks();
 root.querySelector('.mo-unseated').innerHTML=`<span>미배치 근무자</span>${list.filter(p=>!p.seat).map(p=>`<button data-worker="${escape(p.key)}">${character(p.name)}${badge(p.name)}<small>${p.task?'업무 진행 중':p.offSchedule?'근무표 변경됨':'자리 선택 전'}</small></button>`).join('')||'<small>모든 근무자가 자리를 선택했습니다.</small>'}`;
 root.querySelector('.mo-previous').innerHTML=(data.previousPending||[]).length?'<span>전날 마치지 않은 업무</span>'+data.previousPending.map(p=>`<button data-previous="${escape(p.key)}">${badge(p.name)} · ${escape(p.task.text)}</button>`).join(''):'';

 root.querySelector('.mo-date-note').textContent=data.dateKey===dateNow()?'퇴근 기록이 있거나 근무 시간이 끝나면 자리가 비워집니다. 연장 근무는 내 자리·업무에서 다시 선택해 주세요.':'이전 날짜의 기록입니다. 미완료 업무는 상세 화면에서 종료할 수 있습니다.';
 toolbar.querySelector('[data-my]').disabled=!connected||!list.some(allowed);
 if(!list.length)root.querySelector('.mo-unseated').innerHTML='<span>이날 근무자가 없습니다.</span><small>월별 근무표에 등록된 활성 근무자가 표시됩니다.</small>';
}
let routineDialog,routinePanel,routineKey='',routineData=null,routineFetchedAt=0,routineLoading=false,routineEpoch=0,routineError='';
const routineSelected=new Set(),routineStatusSelected=new Set();
let routineAssigning=false,routineResponsible='',routineAssistant='',routineMessage='';
let routineStatusDialog,routineStatusSaving=false,routineStatusMessage='';
const routineContextMatches=key=>{const c=bridge.context();return c.active&&c.identity&&c.identity.uid+':'+c.dateKey===key;};
const canChangeRoutine=t=>!!t&&t.status!=='excluded'&&(routineData?.canManage===true||[t.responsible,t.assistant].includes(bridge.context().identity?.uid));
function routineView(){
 const date=bridge.context().dateKey,dayItems=routineData?.day?.items||{};
 const due=(routineData?.templates||[]).filter(t=>t.active&&!t.deletedAt&&(t.weekdays||[]).includes(new Date(date+'T12:00:00+09:00').getDay()));
 const items=[...Object.values(dayItems).filter(t=>t.status!=='excluded'),...due.filter(t=>!dayItems[t.id]).map(t=>({...t,status:'registered',responsible:'',assistant:''}))].sort((a,b)=>('SABC'.indexOf(a.grade)-'SABC'.indexOf(b.grade))||a.title.localeCompare(b.title,'ko'));
 const staff=routineData?.staff||[],schedule=routineData?.schedule||{};
 const working=new Set(Object.values(schedule.entries||schedule).filter(e=>e.date===date&&!e.unavailable).map(e=>e.worker));
 const targets=staff.filter(s=>working.has(s.name)).sort((a,b)=>a.name.localeCompare(b.name,'ko'));
 const assignedIds=new Set(items.flatMap(t=>[t.responsible,t.assistant]).filter(Boolean));
 const workers=[...targets,...staff.filter(s=>assignedIds.has(s.uid)&&!working.has(s.name))];
 for(const uid of assignedIds)if(!workers.some(s=>s.uid===uid))workers.push({uid,name:'이전 근무자',offSchedule:true});
 return {date,items,staff,due,working,targets,workers,pending:items.filter(t=>!t.responsible||!t.assistant)};
}
const isOwnRoutine=t=>!!t&&['waiting','doing','done'].includes(t.status)&&!!bridge.context().identity?.uid&&[t.responsible,t.assistant].includes(bridge.context().identity.uid);
const routineStatus=t=>({registered:'배정 전',waiting:'대기',doing:'진행 중',done:'완료'})[t.status]||'확인 필요';
function renderRoutines(){
 if(!routineDialog?.open)return;
 const {date,items,staff,due,working,targets,workers,pending}=routineView();
 const ownTasks=items.filter(isOwnRoutine);
 for(const id of routineStatusSelected)if(!ownTasks.some(t=>t.id===id))routineStatusSelected.delete(id);
 for(const id of routineSelected)if(!pending.some(t=>t.id===id))routineSelected.delete(id);
 const name=id=>staff.find(p=>p.uid===id)?.name||(id?'이전 근무자':'미배정');
 const count=status=>items.filter(t=>t.status===status).length;
 const counts={registered:count('registered'),waiting:count('waiting'),doing:count('doing'),done:count('done')};
 const scrolls=[...routinePanel.querySelectorAll('[data-routine-scroll]')].map(n=>[n.dataset.routineScroll,n.scrollTop]);
 const focused=document.activeElement?.closest('[data-routine-select]')?.dataset.routineSelect;
 const statusFocus=document.activeElement?.closest('[data-routine-status-select]');const statusFocusId=statusFocus?.dataset.routineStatusSelect,statusFocusWorker=statusFocus?.dataset.routineWorker;
 const options=selected=>'<option value="">변경 안 함</option>'+targets.map(s=>`<option value="${escape(s.uid)}" ${selected===s.uid?'selected':''}>${escape(s.name)}${s.uid===bridge.context().identity?.uid?' · 나':''}</option>`).join('');
 const disabled=routineAssigning||routineLoading||routineStatusSaving;
 routineDialog.querySelector('h3').textContent=(date===dateNow()?'오늘':'선택일')+' 루틴 현황';
 routinePanel.innerHTML=`<header><div><p>${escape(date||'')} · ${items.length}개 업무 · 책임 미배정 ${items.filter(t=>!t.responsible).length}개</p></div><button data-routine-open>업무 분배 열기 <span aria-hidden="true">↗</span></button></header>${routineError?`<p class="mo-routine-error" role="alert">${escape(routineError)} <button data-routine-refresh>다시 불러오기</button></p>`:!routineData?'<p class="mo-routine-empty" role="status">오늘 루틴을 불러오는 중입니다…</p>':`<div class="mo-routine-overview"><div class="mo-routine-counts">${[...(counts.registered?[['registered','배정 전']]:[]),['waiting','대기'],['doing','진행 중'],['done','완료']].map(([key,label])=>`<span><i class="mo-state-dot ${key}" aria-hidden="true"></i>${label} <b>${counts[key]}</b></span>`).join('')}<button data-routine-refresh aria-label="루틴 현황 새로고침" ${disabled?'disabled':''}>${routineLoading?'갱신 중…':'새로고침'}</button></div></div>
 <section class="mo-routine-bulk-status" aria-label="내 루틴 상태 일괄 변경"><div><label><input type="checkbox" data-routine-status-all ${ownTasks.length&&routineStatusSelected.size===ownTasks.length?'checked':''} ${disabled||!ownTasks.length?'disabled':''}>내 업무 전체 선택</label><strong>${routineStatusSelected.size}개 선택</strong><button type="button" data-routine-status-clear ${disabled||!routineStatusSelected.size?'disabled':''}>상태 선택 해제</button></div><div><button type="button" data-routine-bulk-status="doing" ${disabled||!routineStatusSelected.size?'disabled':''}>진행 중으로 변경</button><button type="button" class="mo-routine-bulk-done" data-routine-bulk-status="done" ${disabled||!routineStatusSelected.size?'disabled':''}>완료로 변경</button></div><small>${routineStatusSaving?'상태를 저장하고 있습니다…':'본인이 책임·보조로 맡은 업무만 선택할 수 있습니다.'}</small></section>
 <div class="mo-routine-workers" aria-label="근무자별 루틴 진행 현황">${workers.map(s=>{
  const tasks=items.filter(t=>t.responsible===s.uid||t.assistant===s.uid),done=tasks.filter(t=>t.status==='done').length,percent=tasks.length?Math.round(done/tasks.length*100):0;
  return `<section class="mo-routine-person" aria-label="${escape(s.name)} 루틴 현황"><header><h5>${escape(s.name)}${s.uid===bridge.context().identity?.uid?'<small>나</small>':''}</h5><span>${tasks.length?`완료율 <b>${percent}%</b>`:'배정 없음'}</span></header><div class="mo-person-progress"><progress max="${tasks.length||1}" value="${done}" aria-label="${escape(s.name)} 루틴 완료율 ${percent}%"></progress><small>${done}/${tasks.length} 완료</small></div><p>책임 ${tasks.filter(t=>t.responsible===s.uid).length} · 보조 ${tasks.filter(t=>t.assistant===s.uid).length} · 진행 ${tasks.filter(t=>t.status==='doing').length}${!working.has(s.name)?' · 근무표 외 기존 배정':''}</p><ul data-routine-scroll="${escape(s.uid)}">${tasks.map(t=>`<li>${isOwnRoutine(t)?`<label class="mo-routine-state-pick"><input type="checkbox" data-routine-status-select="${escape(t.id)}" data-routine-worker="${escape(s.uid)}" aria-label="${escape(t.title)} 상태 선택" ${routineStatusSelected.has(t.id)?'checked':''} ${disabled?'disabled':''}></label>`:''}<button type="button" class="mo-routine-task" data-routine-status="${escape(t.id)}" data-routine-worker="${escape(s.uid)}" aria-label="${escape(t.title)} 상태 변경" aria-haspopup="dialog" ${disabled?'disabled':''}><span class="mo-role-label">${t.responsible===s.uid?'책임':'보조'}</span><span>${escape(t.title)}</span><small class="mo-routine-status ${escape(t.status)}">${routineStatus(t)} <span aria-hidden="true">›</span></small></button></li>`).join('')||'<li class="mo-routine-person-empty">아직 맡은 루틴이 없습니다.</li>'}</ul></section>`;
 }).join('')||'<p class="mo-routine-empty">이 날짜에 등록된 근무자가 없습니다. 월별 근무표를 확인해 주세요.</p>'}</div>
 <p class="mo-routine-progress-note">업무를 눌러 상태 변경 · 책임·보조 담당자 또는 관리자만 변경할 수 있습니다.<br>완료율 = 완료 업무 ÷ 맡은 업무 · 책임·보조 중복 제외</p><p class="mo-routine-status-message" role="status">${escape(routineStatusMessage)}</p>
 <section class="mo-routine-allocation" aria-label="미배정 루틴 바로 지정"><div class="mo-routine-pool-heading"><h5>담당 배정 필요 <span>${pending.length}</span></h5><label><input type="checkbox" data-routine-all ${pending.length&&routineSelected.size===pending.length?'checked':''} ${disabled||!pending.length?'disabled':''}>전체 선택</label></div><div class="mo-routine-assign-grid"><div class="mo-routine-list" data-routine-scroll="pool" tabindex="0" aria-label="미배정 루틴 업무">${pending.map(t=>`<article><label class="mo-routine-pick"><input type="checkbox" data-routine-select="${escape(t.id)}" aria-label="${escape(t.title)} 배정 선택" ${routineSelected.has(t.id)?'checked':''} ${disabled?'disabled':''}><span class="mo-routine-grade grade-${escape(t.grade)}">${escape(t.grade)}</span><span><strong>${escape(t.title)}</strong><small>책임 ${escape(name(t.responsible))} · 보조 ${escape(name(t.assistant))}</small></span></label><span class="mo-routine-status ${escape(t.status)}">${routineStatus(t)}</span></article>`).join('')||'<p class="mo-routine-empty">모든 업무의 책임·보조가 배정됐습니다.</p>'}</div>
 <form class="mo-routine-assign-form" aria-label="선택 루틴 담당 지정"><div class="mo-routine-selection"><strong>${routineSelected.size}개 선택</strong><button type="button" data-routine-clear ${disabled||!routineSelected.size?'disabled':''}>선택 해제</button></div><p>선택한 업무의 빈 역할만 채웁니다.<br>이미 지정된 담당자는 유지됩니다.</p>${[['responsible','책임',routineResponsible],['assistant','보조',routineAssistant]].map(([role,label,value])=>`<div class="mo-routine-role-field"><label>${label}<select data-routine-role="${role}" aria-label="루틴 ${label} 근무자" ${disabled||!routineSelected.size?'disabled':''}>${options(value)}</select></label><button type="button" data-routine-me="${role}" ${disabled||!routineSelected.size||!targets.some(s=>s.uid===bridge.context().identity?.uid)?'disabled':''}>나에게</button></div>`).join('')}<button type="submit" class="mo-routine-save" ${disabled||!routineSelected.size||!targets.length?'disabled':''}>${routineAssigning?'배정 저장 중…':'선택 업무에 지정'}</button>${!targets.length?'<small>근무표에 등록된 근무자가 없습니다.</small>':''}<p class="mo-routine-message" role="status">${escape(routineMessage)}</p></form></div></section>
 <footer>보관함 사용 중 ${(routineData.templates||[]).filter(t=>t.active&&!t.deletedAt).length}개 · 당일 반복 ${due.length}개 <span>오늘 제외 업무는 집계하지 않습니다.</span></footer>`}`;
 for(const [key,top]of scrolls){const el=[...routinePanel.querySelectorAll('[data-routine-scroll]')].find(n=>n.dataset.routineScroll===key);if(el)el.scrollTop=top;}
 const all=routinePanel.querySelector('[data-routine-all]');if(all)all.indeterminate=routineSelected.size>0&&routineSelected.size<pending.length;
 const statusAll=routinePanel.querySelector('[data-routine-status-all]');if(statusAll)statusAll.indeterminate=routineStatusSelected.size>0&&routineStatusSelected.size<ownTasks.length;
 if(statusFocusId)[...routinePanel.querySelectorAll('[data-routine-status-select]')].find(n=>n.dataset.routineStatusSelect===statusFocusId&&n.dataset.routineWorker===statusFocusWorker)?.focus({preventScroll:true});
 if(focused)[...routinePanel.querySelectorAll('[data-routine-select]')].find(n=>n.dataset.routineSelect===focused)?.focus({preventScroll:true});
}
async function syncRoutines(force=false){
 if(!routinePanel||!bridge.routines)return;
 const c=bridge.context(),key=c.active&&c.identity?c.identity.uid+':'+c.dateKey:'';
 if(key!==routineKey){routineKey=key;routineEpoch++;routineData=null;routineError='';routineFetchedAt=0;routineLoading=false;routineSelected.clear();routineStatusSelected.clear();routineResponsible='';routineAssistant='';routineMessage='';routineStatusMessage='';if(routineStatusDialog?.open)routineStatusDialog.close();renderRoutines();}
 if(!key&&routineDialog.open)routineDialog.close();
 if(!routineDialog.open||!key||document.hidden)return;
 if(!navigator.onLine){
  if(!routineError){routineError='오프라인입니다. 연결한 뒤 다시 불러와 주세요.';renderRoutines();}
  return;
 }
 if(routineLoading||routineAssigning||routineStatusSaving||(!force&&(routineStatusDialog?.open||routineSelected.size||routineStatusSelected.size||Date.now()-routineFetchedAt<60000)))return;
 const epoch=++routineEpoch;routineLoading=true;renderRoutines();
 try{const result=await bridge.routines(c.dateKey);if(epoch!==routineEpoch)return;if(!result?.success)throw Error(result?.message||'루틴을 불러오지 못했습니다.');routineData=result;routineError='';}
 catch(e){if(epoch!==routineEpoch)return;routineError=e.message||'루틴을 불러오지 못했습니다.';}
 finally{if(epoch===routineEpoch){routineLoading=false;routineFetchedAt=Date.now();renderRoutines();}}
}
async function assignRoutineSelection(){
 if(routineAssigning||routineLoading||routineStatusSaving||!routineSelected.size)return;
 const {date,targets}=routineView(),ids=[...routineSelected],responsible=routineResponsible,assistant=routineAssistant,key=routineKey;
 const tell=message=>{routineMessage=message;renderRoutines();};
 if(!responsible&&!assistant){tell('책임 또는 보조 근무자를 선택해 주세요.');return;}
 if(responsible&&responsible===assistant){tell('책임과 보조는 서로 다른 근무자를 선택해 주세요.');return;}
 if([responsible,assistant].some(uid=>uid&&!targets.some(s=>s.uid===uid))){tell('선택한 날짜의 근무자를 선택해 주세요.');return;}
 routineAssigning=true;tell('담당자를 저장하고 있습니다…');let saved=0,skipped=0;
 try{
  const fresh=await bridge.routines(date);if(!fresh?.success)throw Error(fresh?.message||'최신 배정을 확인하지 못했습니다.');if(key!==routineKey)return;
  routineData=fresh;
  if([responsible,assistant].some(uid=>uid&&!routineView().targets.some(s=>s.uid===uid)))throw Error('근무표가 변경됐습니다. 담당자를 다시 선택해 주세요.');
  if(ids.some(id=>!routineData.day?.items?.[id])){
   const prepared=await bridge.prepareRoutines(date);if(!prepared?.success)throw Error(prepared?.message||'오늘 배정을 준비하지 못했습니다.');if(key!==routineKey)return;routineData.day=prepared.day;
  }
  // Only fill empty roles in the latest day; never replace somebody else's assignment.
  const changes=ids.map(id=>{
   const t=routineData.day?.items?.[id];if(!t||t.status==='excluded')return null;
   return {t,responsible:t.responsible||responsible,assistant:t.assistant||assistant};
  });
  if(changes.some(v=>v&&v.responsible&&v.responsible===v.assistant))throw Error('기존 담당자와 역할이 겹칩니다. 책임과 보조를 서로 다른 근무자로 선택해 주세요.');
  for(let n=0;n<ids.length;n++){
   if(key!==routineKey)break;
   const v=changes[n];
   if(!v||(v.responsible===(v.t.responsible||'')&&v.assistant===(v.t.assistant||''))){skipped++;routineSelected.delete(ids[n]);continue;}
   const result=await bridge.assignRoutine({date,id:ids[n],version:routineData.day.version,action:'assign',responsible:v.responsible,assistant:v.assistant});
   if(!result?.success)throw Error(result?.message||'다른 근무자의 변경과 겹쳤습니다. 새로고침 후 다시 선택해 주세요.');
   saved++;if(key!==routineKey)break;routineData.day=result.day;routineSelected.delete(ids[n]);
  }
  if(key===routineKey){routineMessage=`${saved}개 업무에 담당자를 지정했습니다.${skipped?` 이미 배정됐거나 제외된 ${skipped}개는 유지했습니다.`:''}`;routineResponsible='';routineAssistant='';}
 }catch(e){if(key===routineKey)routineMessage=`${saved?`${saved}개 저장 완료. `:''}${e.message||'저장하지 못했습니다. 다시 시도해 주세요.'}`;}
 finally{
  routineAssigning=false;
  if(key===routineKey){routineFetchedAt=0;await syncRoutines(true);renderRoutines();}
 }
}
function showRoutineStatus(id,worker,error=''){
 const task=routineData?.day?.items?.[id];if(!task||task.status==='excluded'||routineStatusSaving||!routineContextMatches(routineKey))return;
 const key=routineKey,date=bridge.context().dateKey,version=routineData.day.version;
 const editable=canChangeRoutine(task),name=uid=>routineData.staff.find(s=>s.uid===uid)?.name||(uid?'이전 근무자':'미배정');
 routineStatusDialog.setAttribute('aria-label','루틴 진행 상태');
 routineStatusDialog.innerHTML=`<header><div><p>${escape(date)} · 루틴 업무</p><h3>${escape(task.title)}</h3></div><button type="button" data-close aria-label="닫기">✕</button></header><div class="mo-form-body"><p class="mo-routine-state-owners">책임 ${escape(name(task.responsible))} · 보조 ${escape(name(task.assistant))}</p><p class="mo-help">${editable?'상태를 선택하면 바로 저장됩니다.':'책임·보조 담당자 또는 관리자만 상태를 변경할 수 있습니다.'}</p><div class="mo-routine-state-options" aria-label="루틴 상태 선택">${[['waiting','대기'],['doing','진행 중'],['done','완료']].map(([value,label])=>`<button type="button" data-status-value="${value}" aria-pressed="${task.status===value}" ${!editable?'disabled':''}><i class="mo-state-dot ${value}" aria-hidden="true"></i>${label}${task.status===value?'<span aria-hidden="true">✓</span>':''}</button>`).join('')}</div><p class="mo-routine-state-feedback" role="alert">${escape(error)}</p></div>`;
 routineStatusDialog.oncancel=e=>{if(routineStatusSaving)e.preventDefault();};
 routineStatusDialog.querySelector('[data-close]').onclick=()=>routineStatusDialog.close();
 routineStatusDialog.querySelectorAll('[data-status-value]').forEach(button=>button.onclick=async()=>{
  if(routineStatusSaving||routineAssigning||!editable||!routineContextMatches(key))return;
  const next=button.dataset.statusValue;if(next===task.status){routineStatusDialog.close();return;}
  routineStatusSaving=true;routineStatusDialog.querySelectorAll('button').forEach(el=>el.disabled=true);
  routineStatusDialog.querySelector('.mo-routine-state-feedback').textContent='상태를 저장하고 있습니다…';renderRoutines();
  let failure='';
  try{
   const result=await bridge.updateRoutineStatus({date,id,version,action:'status',status:next});
   if(!result?.success)throw Error(result?.message||'상태를 저장하지 못했습니다. 다시 시도해 주세요.');
   if(!routineContextMatches(key))return;
   if(!routineData)return;
   if(result.day.version>=routineData.day.version)routineData.day=result.day;routineFetchedAt=Date.now();routineStatusMessage=`${task.title} · ${routineStatus({status:next})} 상태로 저장했습니다.`;
   window.dispatchEvent(new CustomEvent('desk:routine-day-changed',{detail:{date,uid:bridge.context().identity.uid,day:result.day}}));
   routineStatusDialog.close();
  }catch(e){failure=e.message||'상태를 저장하지 못했습니다. 다시 시도해 주세요.';}
  finally{
   routineStatusSaving=false;
   if(routineContextMatches(key)){
    if(failure){await syncRoutines(true);if(!routineContextMatches(key)){routineStatusDialog.close();return;}const latest=routineData?.day?.items?.[id];if(latest&&latest.status!=='excluded')showRoutineStatus(id,worker,failure);else{routineStatusDialog.close();routineStatusMessage=failure;}}
    renderRoutines();
    if(!routineStatusDialog.open)[...routinePanel.querySelectorAll('[data-routine-status]')].find(el=>el.dataset.routineStatus===id&&el.dataset.routineWorker===worker)?.focus({preventScroll:true});
   }else routineStatusDialog.close();
  }
 });
 if(!routineStatusDialog.open)routineStatusDialog.showModal();
}
async function changeRoutineSelectionStatus(next){
 if(!['doing','done'].includes(next)||routineStatusSaving||routineAssigning||routineLoading||!routineStatusSelected.size)return;
 const key=routineKey,date=bridge.context().dateKey,ids=[...routineStatusSelected];
 if(!routineContextMatches(key))return;
 routineStatusSaving=true;routineStatusMessage='선택한 업무의 최신 배정을 확인하고 있습니다…';renderRoutines();
 let saved=0,unchanged=0,unavailable=0,failure='';
 try{
  const fresh=await bridge.routines(date);
  if(!routineContextMatches(key))return;
  if(!fresh?.success)throw Error(fresh?.message||'최신 배정을 확인하지 못했습니다.');
  routineData=fresh;
  for(const id of ids){
   if(!routineContextMatches(key))return;
   const task=routineData.day?.items?.[id];
   // Bulk status never uses the manager override: each task must still belong to this worker.
   if(!isOwnRoutine(task)){unavailable++;routineStatusSelected.delete(id);continue;}
   if(task.status===next){unchanged++;routineStatusSelected.delete(id);continue;}
   const result=await bridge.updateRoutineStatus({date,id,version:routineData.day.version,action:'status',status:next});
   if(!result?.success)throw Error(result?.message||'저장하지 못했습니다. 다시 시도해 주세요.');
   if(!routineContextMatches(key))return;
   saved++;routineData.day=result.day;routineStatusSelected.delete(id);
   routineStatusMessage=`${saved}개 저장 완료 · 나머지 업무를 처리하고 있습니다…`;
   window.dispatchEvent(new CustomEvent('desk:routine-day-changed',{detail:{date,uid:bridge.context().identity.uid,day:result.day}}));
   renderRoutines();
  }
 }catch(e){failure=e.message||'저장하지 못했습니다. 다시 시도해 주세요.';}
 finally{
  routineStatusSaving=false;
  if(routineContextMatches(key)){
   routineStatusMessage=`${saved}개 업무를 ${routineStatus({status:next})} 상태로 저장했습니다.${unchanged?` 이미 같은 상태인 ${unchanged}개는 유지했습니다.`:''}${unavailable?` 담당 변경·제외된 ${unavailable}개는 건너뛰었습니다.`:''}${failure?` ${failure} 남은 선택 업무를 확인한 뒤 다시 시도해 주세요.`:''}`;
   routineFetchedAt=Date.now();renderRoutines();
   if(failure)await syncRoutines(true);
  }
 }
}
function openRoutineDialog() {
 if(routineDialog.open||!bridge.context().active||!bridge.context().identity)return;
 routineDialog.showModal();
 renderRoutines();
 syncRoutines(true);
}
function routineChange(e){
 const target=e.target;if(routineAssigning||routineLoading||routineStatusSaving)return;
 if(target.hasAttribute('data-routine-status-select')){const id=target.dataset.routineStatusSelect;if(isOwnRoutine(routineData?.day?.items?.[id])){target.checked?routineStatusSelected.add(id):routineStatusSelected.delete(id);}routineStatusMessage='';renderRoutines();return;}
 if(target.hasAttribute('data-routine-status-all')){routineStatusSelected.clear();if(target.checked)routineView().items.filter(isOwnRoutine).forEach(t=>routineStatusSelected.add(t.id));routineStatusMessage='';renderRoutines();return;}
 if(target.hasAttribute('data-routine-select')){target.checked?routineSelected.add(target.dataset.routineSelect):routineSelected.delete(target.dataset.routineSelect);routineMessage='';renderRoutines();}
 else if(target.hasAttribute('data-routine-all')){routineSelected.clear();if(target.checked)routineView().pending.forEach(t=>routineSelected.add(t.id));routineMessage='';renderRoutines();}
 else if(target.dataset.routineRole){routineMessage='';const message=routinePanel.querySelector('.mo-routine-message');if(message)message.textContent='';if(target.dataset.routineRole==='responsible')routineResponsible=target.value;else routineAssistant=target.value;}
}
let officeContent,officeStatus,officeRetry,slowTimer;
function setConnected(value){
 connected=value;root.dataset.connected=String(value);
 const copy=root.querySelector('[data-office-copy]');if(copy)copy.disabled=!value;
 toolbar.querySelector('[data-my]').disabled=!value||!people().some(allowed);
}
function showOfficeWait(dateKey,phase){
 clearTimeout(slowTimer);
 const [,month,day]=dateKey.split('-').map(Number);
 const date=month+'월 '+day+'일';
 const text={
  loading:date+' 근무자와 자리 배치를 불러오고 있습니다.',
  slow:date+' 근무자와 자리 배치를 불러오는 데 시간이 걸리고 있습니다.',
  offline:'오프라인입니다. 연결되면 '+date+' 근무자와 자리 배치를 다시 불러옵니다.',
  error:date+' 근무자와 자리 배치를 불러오지 못했습니다. 자동으로 다시 시도합니다.'
 };
 officeStatus.querySelector('[role=status]').textContent=text[phase];
 officeRetry.hidden=phase==='loading';
 officeStatus.hidden=false;
 if(phase==='loading')slowTimer=setTimeout(()=>showOfficeWait(dateKey,'slow'),4000);
}
function clearOfficeWait(){
 clearTimeout(slowTimer);
 officeStatus.hidden=true;
 officeContent.querySelector('.mo-scene').removeAttribute('aria-busy');
 officeContent.classList.remove('is-loading');
 officeContent.style.removeProperty('min-height');
}
function resetOfficeDay(){
 // Measure before discarding the previous date, including during rapid navigation.
 const height=dataContextKey&&officeContent.querySelector('.mo-room')?officeContent.getBoundingClientRect().height:0;
 if(height)officeContent.style.minHeight=Math.ceil(height)+'px';
 officeContent.querySelector('.mo-scene').setAttribute('aria-busy','true');
 officeContent.classList.add('is-loading');
 if(drag){
  const old=drag;drag=null;old.ghost?.remove();
  if(root.hasPointerCapture(old.pointer))root.releasePointerCapture(old.pointer);
 }
 if(dialog.open&&!saving)dialog.close();
 for(const node of root.querySelectorAll('.mo-scene,.mo-unseated,.mo-roster,.mo-previous,.mo-date-note,.mo-notice'))node.replaceChildren();
}
function retryOffice(){
 const c=bridge.context();
 if(!c.active||!c.identity||data)return;
 if(!navigator.onLine){showOfficeWait(c.dateKey,'offline');return;}
 stop();errorDelay=1000;
 showOfficeWait(c.dateKey,'loading');
 connect();
}
function stop(){generation++;controller?.abort();controller=null;clearTimeout(retry);setConnected(false);}
async function connect(){
 const c=bridge.context();if(!c.active||!c.identity||!navigator.onLine)return;
 const tokenGeneration=generation,abort=new AbortController();controller=abort;
 let watchdog=setTimeout(()=>abort.abort(),15000);
 try{
  const token=await bridge.token();if(tokenGeneration!==generation)return;
  const response=await fetch(bridge.base+'/v1/office/stream?dateKey='+encodeURIComponent(c.dateKey),{headers:{Authorization:'Bearer '+token},signal:abort.signal});
  if(!response.ok||!response.body)throw Error('연결 실패');
  let receivedSnapshot=false,buffer='';const reader=response.body.getReader(),decoder=new TextDecoder();
  while(true){const {value,done}=await reader.read();if(done)break;clearTimeout(watchdog);watchdog=setTimeout(()=>abort.abort(),15000);buffer+=decoder.decode(value,{stream:true});let index;
   while((index=buffer.indexOf('\n\n'))>=0){const event=buffer.slice(0,index);buffer=buffer.slice(index+2);if(event.includes('event: unavailable'))throw Error('조회 실패');const line=event.split('\n').find(l=>l.startsWith('data: '));if(!line)continue;
    if(tokenGeneration!==generation)return;
    const next=JSON.parse(line.slice(6));
    if(!next.success||next.dateKey!==c.dateKey)throw Error('배치 날짜 확인 실패');
    const current=bridge.context();
    if(!current.active||current.dateKey!==c.dateKey||current.identity?.uid!==c.identity.uid){sync();return;}
    receivedSnapshot=true;
    // Reconnects may repeat the same snapshot with a new server clock. Keep focused controls attached.
    if(!Array.isArray(next.breakSlots))next.breakSlots=data?.dateKey===next.dateKey ? data.breakSlots||[] : [];
    const changed=data?.updatedAt!==next.updatedAt;
    const signature=JSON.stringify({...next,serverTime:undefined,breakSlots:undefined});
    const needsPaint=signature!==renderSignature;
    renderSignature=signature;data=next;serverOffset=Date.parse(next.serverTime)-Date.now();
    setConnected(true);errorDelay=1000;
    if(needsPaint)paint();else updateSeatBreaks();
    if(!officeStatus.hidden)clearOfficeWait();
    if(changed)bridge.refreshJournal(next.dateKey);
   }
  }
  if(tokenGeneration===generation){
   if(!receivedSnapshot)throw Error('조회 실패');
   // Normal server rotation must also renew in covered windows, where timers are throttled.
   connect();
  }
 }catch(e){
  if(tokenGeneration!==generation)return;
  abort.abort();setConnected(false);
  if(!data)showOfficeWait(c.dateKey,navigator.onLine?'error':'offline');
  retry=setTimeout(connect,errorDelay);errorDelay=Math.min(errorDelay*2,15000);
 }
 finally{clearTimeout(watchdog);}
}
function sync(){
 if(!root)return;
 window.DeskShiftChecks?.sync();
 paintBoard();
 syncRoutines();
 const c=bridge.context(),identityKey=c.active&&c.identity?c.identity.uid+':'+c.dateKey+':'+dateNow():'',key=navigator.onLine?identityKey:'';
 if(key===contextKey&&identityKey===dataContextKey)return;
 stop();contextKey=key;
 if(identityKey!==dataContextKey){
  dataContextKey=identityKey;data=null;renderSignature='';
  errorDelay=1000;
  resetOfficeDay();
 }
 if(!identityKey){clearOfficeWait();return;}
 if(!data)showOfficeWait(c.dateKey,key?'loading':'offline');
 if(key)connect();
}

const canPlace=(p,seat)=>allowed(p)&&!p.offSchedule&&p.seat!==seat&&(!p.checkedOut||p.uid===bridge.context().identity.uid);
function openPerson(key,seat,editingId){
 if(!data||!connected||saving)return;
 const list=people(),person=list.find(p=>p.key===key);
 if(!person){
  const choices=list.filter(p=>canPlace(p,seat));
  if(!choices.length)return;
  choices.sort((a,b)=>Number(!!a.seat)-Number(!!b.seat));
  show(choices[0],seat,choices);return;
 }
 show(person,seat,null,null,editingId);
 if(editingId!==undefined)dialog.querySelector('[name=text]')?.focus();
}
function setupTaskRows(form,remaining){
 const add=form.querySelector('[data-add-row]');
 if(!add)return;
 const rows=form.querySelector('.mo-new-rows');
 const clearError=()=>{form.querySelector('.mo-form-error').textContent='';};
 form.addEventListener('input',clearError);
 function update(){
  const count=rows.children.length+1;
  add.disabled=count>=remaining;
  add.textContent=count>=remaining?'진행 업무 한도 20건':'＋ 업무 칸 추가';
  form.querySelector('[data-action=start]').textContent=count>1?count+'건 업무 시작':'업무 시작';
  form.querySelector('[data-progress-label]').textContent=count>1?'공통 시작 진행률':'진행률';
  for(const [i,row] of [...rows.children].entries()){
   row.querySelector('span').textContent='업무 '+(i+2);
   row.querySelector('button').setAttribute('aria-label','업무 '+(i+2)+' 입력 칸 삭제');
  }
 }
 add.onclick=()=>{
  if(saving||rows.children.length+1>=remaining)return;
  const row=document.createElement('div');
  row.innerHTML='<label><span></span><textarea name="extraText" rows="2" maxlength="500" placeholder="업무 내용을 입력하세요"></textarea></label><button type="button">삭제</button>';
  row.querySelector('button').onclick=()=>{row.remove();clearError();update();add.focus();};
  rows.append(row);update();row.querySelector('textarea').focus();
 };
 update();
}
function show(person,preferredSeat,choices,recordDate,editingId){
 const tasks=tasksOf(person);
 const selectedId=person.task?.id;
 const worker=person;
 person={...worker,task:editingId===null?null:tasks.find(t=>t.id===(editingId||selectedId))};
 const editable=allowed(person),date=recordDate||data.dateKey,isToday=date===dateNow();
 const canStart=editable&&isToday&&!person.offSchedule&&tasks.length<(data.maxTasks||20);
 let originalVersion=person.version||0;
 const options=seats.map(([id,label])=>{
  const others=people().filter(p=>p.seat===id&&p.key!==person.key);
  const occupied=others.length&&!shared(id);
  const suffix=shared(id)?' · 함께 배치 가능':occupied?' · '+escape(others[0].name):'';
  return `<option value="${id}" ${id===(preferredSeat||person.seat)?'selected':''} ${occupied?'disabled':''}>${label}${suffix}</option>`;
 }).join('');
 dialog.setAttribute('aria-label','자리와 진행 업무');
 dialog.innerHTML=`<form>
  <header><div><p>${escape(date)} · ${person.offSchedule?'근무표 변경됨':'미니 사무실'}</p><h3>${badge(person.name)}</h3></div><button type="button" data-close aria-label="닫기">✕</button></header>
  <div class="mo-form-body">
   ${choices?.length>1?`<label>배치할 근무자<select data-person>${choices.map(p=>`<option value="${escape(p.key)}" ${p.key===person.key?'selected':''}>${escape(p.name)} · ${escape(seatLabel(p))}</option>`).join('')}</select></label>`:''}
   ${editable&&canManage()&&person.uid!==bridge.context().identity.uid?'<p class="mo-proxy">대리 처리 · 실제 처리자도 함께 기록됩니다.</p>':''}
   ${person.checkedOut?'<p class="mo-help">퇴근으로 자리가 비워졌습니다. 연장 근무를 하려면 본인이 자리를 다시 선택해 주세요.</p>':''}
   <label>오늘의 자리<select name="seat" ${!editable||!isToday?'disabled':''}><option value="">미배치</option>${options}</select></label>
   <label data-classroom-field>강의실 번호·이름<input name="classroom" maxlength="30" placeholder="예: 301호" value="${escape(person.classroom||'')}" ${!editable||!isToday?'disabled':''}></label>
   ${editable&&isToday?'<button type="button" data-action="seat">자리 저장</button>':''}
   <section class="mo-status-editor"><label>현재 상태<input name="presence" maxlength="60" placeholder="예: 커피 픽업하러 가는 중" value="${escape(person.presence||'')}" ${!editable||!isToday?'readonly':''}></label><div><span class="mo-status-preview"></span>${editable&&isToday?'<button type="button" data-action="presence">상태 저장</button>':''}</div><small>동료에게만 표시됩니다. 비워서 저장하면 상태를 지웁니다.</small></section>
   <hr>
   <div class="mo-task-head"><b>진행 업무 ${tasks.length}건</b>${canStart&&person.task?'<button type="button" data-new-task>＋ 새로운 업무</button>':''}</div>
   <div class="mo-task-list" aria-label="진행 업무 목록">${tasks.map(t=>`<button type="button" data-task="${escape(t.id)}" aria-pressed="${t.id===person.task?.id}"><span>${escape(t.text)}</span><small>${Number(t.progress)||0}%${t.id===selectedId?' · 맨 위':''}</small></button>`).join('')}</div>
   <label>${person.task?'진행 중인 업무':'새로운 업무'}<textarea name="text" maxlength="500" rows="3" placeholder="업무 한 건을 입력하세요" ${!editable||!isToday?'readonly':''}>${escape(person.task?.text||'')}</textarea></label>
   ${!person.task&&canStart&&data.maxTasks?'<div class="mo-new-rows"></div><button type="button" data-add-row>＋ 업무 칸 추가</button>':''}
   ${person.task?`<p class="mo-task-time">시작 ${escape(person.task.startedAt.slice(0,10))} ${clock(person.task.startedAt)} · ${escape(person.task.startedBy)}</p><p class="mo-help">완료하면 이 업무의 최종 내용과 시작·완료 시각이 해당 업무일의 일지에 기록됩니다.</p>`:canStart?'<p class="mo-help">한 칸에 한 건씩 입력하세요. 업무 시작을 누르면 선택한 자리와 함께 저장됩니다.</p>':''}
   <label class="mo-progress-editor"><span data-progress-label>진행률</span> <output>${Number(person.task?.progress)||0}%</output><input name="progress" type="range" min="0" max="100" step="1" value="${Number(person.task?.progress)||0}" ${!editable||!isToday?'disabled':''}></label>
   <p class="mo-icon-preview" aria-live="polite"></p><p class="mo-form-error" role="alert"></p>
  </div>
  <footer>
   <button type="button" data-open-history>업무 히스토리</button>
   ${editable?person.task?`${isToday?`${tasks.length>1&&person.task.id!==selectedId?'<button type="button" data-action="select">맨 위로 표시</button>':''}<button type="button" data-action="edit">내용·진행률 저장</button>`:''}<button type="button" data-action="cancel">업무 취소</button><button type="button" class="mo-primary" data-action="complete">✓ 완료하고 일지 기록</button>`:canStart?'<button type="button" class="mo-primary" data-action="start">업무 시작</button>':'':'<span>업무 내용 보기 · 본인과 업무 관리 권한자만 수정할 수 있습니다.</span>'}
  </footer>
 </form>`;
 const form=dialog.querySelector('form');
 setupTaskRows(form,data.maxTasks-tasks.length);
 const field=form.elements.presence,previewStatus=form.querySelector('.mo-status-preview');
 const updatePreview=()=>{const text=field.value.trim();previewStatus.innerHTML=text?activityIcon(text)+'<span>'+escape(text)+'</span>':'';};
 field.addEventListener('input',updatePreview);updatePreview();
 field.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();form.querySelector('[data-action="presence"]')?.click();}});
 const roomField=form.querySelector('[data-classroom-field]');const toggleRoom=()=>{roomField.hidden=form.elements.seat.value!=='main-classroom';};form.elements.seat.onchange=toggleRoom;toggleRoom();
 form.elements.progress.oninput=()=>form.querySelector('output').textContent=form.elements.progress.value+'%';
 const switchTask=id=>{
  const dirty=form.elements.text.value!==(person.task?.text||'')||Number(form.elements.progress.value)!==(person.task?.progress||0)||[...form.querySelectorAll('[name=extraText]')].some(el=>el.value.trim());
  if(dirty&&!confirm('저장하지 않은 업무 내용이 사라집니다. 다른 업무를 여시겠어요?'))return;
  show({...worker,version:originalVersion,presence:field.value,classroom:form.elements.classroom.value,seat:form.elements.seat.value},null,choices,recordDate,id);
  dialog.querySelector('[name=text]').focus();
 };
 form.querySelectorAll('[data-task]').forEach(b=>b.onclick=()=>switchTask(b.dataset.task));
 const add=form.querySelector('[data-new-task]');if(add)add.onclick=()=>switchTask(null);
 const preview=()=>{const icon=taskIcon(form.elements.text.value);form.querySelector('.mo-icon-preview').textContent=form.elements.text.value.trim()?icon.symbol+' '+icon.label+' · '+motionNames[icon.motion]:'업무 내용에 따라 캐릭터 동작과 모니터 아이콘이 바뀝니다.';};form.elements.text.addEventListener('input',preview);preview();form.onsubmit=e=>e.preventDefault();dialog.querySelector('[data-close]').onclick=()=>dialog.close();
 dialog.querySelector('[data-open-history]').onclick=()=>showHistory(person,date);
 const picker=dialog.querySelector('[data-person]');
 if(picker)picker.onchange=()=>{
  const next=listPerson(picker.value);
  if(!next||!canPlace(next,preferredSeat)){
   picker.value=person.key;
   form.querySelector('.mo-form-error').textContent='배치가 변경됐습니다. 창을 닫고 다시 선택하세요.';return;
  }
  if([...form.querySelectorAll('textarea')].some(el=>el.value!==el.defaultValue)&&!confirm('저장하지 않은 업무 내용이 사라집니다. 근무자를 바꾸시겠어요?')){
   picker.value=person.key;return;
  }
  show(next,preferredSeat,choices);
 };
 let pending=null;
 form.onclick=async e=>{const b=e.target.closest('[data-action]');if(!b||saving)return;
  const action=b.dataset.action;
  if(action==='cancel'&&!b.dataset.confirmed){b.dataset.confirmed='yes';b.textContent='일지 없이 취소 확인';return;}
  const payload=action==='presence'?{dateKey:date,workerKey:person.key,version:originalVersion,action,text:field.value}:{dateKey:date,workerKey:person.key,version:originalVersion,action,seat:form.elements.seat.value,text:form.elements.text.value,progress:Number(form.elements.progress.value),classroom:form.elements.classroom.value,...(person.task?{taskId:person.task.id}:{})};
  if(action==='start'){
   const inputs=[form.elements.text,...form.querySelectorAll('[name=extraText]')];
   const blank=inputs.find(el=>!el.value.trim());
   if(blank){form.querySelector('.mo-form-error').textContent='빈 칸에 업무를 입력하거나 해당 칸을 삭제하세요.';blank.focus();return;}
   if(inputs.length>1){
    payload.action='startMany';payload.texts=inputs.map(el=>el.value.trim());delete payload.text;
   }
  }
  const signature=JSON.stringify(payload);if(!pending||pending.signature!==signature)pending={signature,id:crypto.randomUUID()};payload.operationId=pending.id;
  if(!connected){form.querySelector('.mo-form-error').textContent='연결을 복구한 뒤 다시 시도해 주세요.';return;}
  const enabled=[...form.querySelectorAll('button,input,select,textarea')].filter(el=>!el.disabled);
  saving=true;dialog.oncancel=e=>e.preventDefault();enabled.forEach(el=>el.disabled=true);
  try{
   await api(payload);
   if(action==='presence'||action==='seat'){
    originalVersion++;pending=null;
    const feedback=form.querySelector('.mo-form-error');
    feedback.textContent='';
    if(action==='presence'){
     person.presence=field.value.trim();
     feedback.textContent=person.presence?'현재 상태를 저장했습니다.':'현재 상태를 지웠습니다.';
    }else{
     const help=form.querySelector('.mo-help')||feedback;
     help.textContent='자리를 저장했습니다. 작성 중인 업무를 이어서 저장하세요.';
    }
   }else dialog.close();
   bridge.refreshJournal(date);
   root.querySelector('.mo-notice').textContent=action==='complete'?'완료했습니다. 일일 업무일지에 기록했습니다.':action==='cancel'?'업무를 취소했습니다. 일지에는 기록하지 않았습니다.':payload.action==='startMany'?payload.texts.length+'건의 업무를 시작했습니다.':'저장했습니다.';
  }
  catch(err){form.querySelector('.mo-form-error').textContent=err.message;}
  finally{saving=false;dialog.oncancel=null;enabled.forEach(el=>el.disabled=false);}
 };
 if(!dialog.open)dialog.showModal();
}
let historyRequest=0;
function showHistory(person,recordDate){
 const labels={progress:'진행률 변경',select:'맨 위에 표시할 업무 선택',start:'업무 시작',edit:'내용 수정',complete:'완료 · 일지 기록',cancel:'업무 취소'};
 let date=recordDate||data.dateKey,cursor='',rows=[];
 dialog.setAttribute('aria-label','업무 히스토리');
 dialog.innerHTML=`<header><div><p>업무 히스토리</p><h3>${badge(person.name)}</h3></div><button type="button" data-close aria-label="닫기">✕</button></header><div class="mo-form-body mo-history-body"><div class="mo-history-tools"><label>조회 날짜<input type="date" value="${escape(date)}" aria-label="업무 히스토리 날짜"></label><button type="button" data-reload>새로고침</button></div><p class="mo-history-message" role="status"></p><div class="mo-history-list"></div><button type="button" data-more hidden>이전 기록 더 보기</button></div><footer><button type="button" class="mo-primary" data-current>현재 자리·업무 ${allowed(person)?'관리':'보기'}</button>${allowed(person)&&data.dateKey===dateNow()?'<form class="mo-history-quick"><input name="quickTask" aria-label="새로운 업무 바로 입력" maxlength="500" placeholder="새로운 업무 입력" required><button type="submit">업무 추가</button><span role="status"></span></form>':''}</footer>`;
 const container=dialog.querySelector('.mo-history-list'),message=dialog.querySelector('.mo-history-message'),more=dialog.querySelector('[data-more]');
 async function load(append=false){
  const ticket=++historyRequest,account=bridge.context().identity?.uid;
  if(!append){cursor='';rows=[];container.innerHTML='';}more.hidden=true;message.textContent='업무 기록을 불러오고 있습니다…';
  try{
   const response=await bridge.history({dateKey:date,workerKey:person.key,before:cursor});
   if(ticket!==historyRequest||!dialog.open||!container.isConnected||bridge.context().identity?.uid!==account)return;
   if(!response?.success)throw Error(response?.message||'기록을 불러오지 못했습니다.');
   rows=append?rows.concat(response.events):response.events;cursor=response.nextCursor;
   message.textContent=`${date} · 기록 ${response.total}건`;more.hidden=!cursor;
   container.innerHTML=rows.length?rows.map(e=>`<article class="mo-history-event ${e.action}"><div class="mo-history-meta"><span>${labels[e.action]||'업무 변경'}</span><time>${clock(e.at)}</time></div><p>${escape(e.after||e.before||'내용 없음')}</p>${e.progress!==null&&e.progress!==undefined?`<p class="mo-task-time">진행률 ${Number(e.progress)}%</p>`:''}${(e.action==='edit'||(e.action==='complete'&&e.after&&e.before!==e.after))?`<details><summary>수정 전 내용</summary><p>${escape(e.before)}</p></details>`:''}<small>처리 ${badge(e.by)}</small></article>`).join(''):'<div class="mo-history-empty">이 날짜에 기록된 업무가 없습니다.<br><small>다른 날짜를 선택해 이전 업무를 확인하세요.</small></div>';
  }catch(e){if(ticket===historyRequest&&container.isConnected){message.textContent=e.message+' 새로고침으로 다시 시도해 주세요.';more.hidden=!cursor;}}
 }
 dialog.querySelector('[data-close]').onclick=()=>{historyRequest++;dialog.close();};
 dialog.querySelector('[data-current]').onclick=()=>{historyRequest++;const latest=listPerson(person.key);if(latest)show(latest);};
 dialog.querySelector('input').onchange=e=>{if(e.target.value){date=e.target.value;load();}};
 const quick=dialog.querySelector('.mo-history-quick');
 if(quick){let pending=null;quick.onsubmit=async e=>{e.preventDefault();if(saving)return;const latest=listPerson(person.key),text=quick.elements.quickTask.value.trim();if(!text)return;
 const payload={dateKey:data.dateKey,workerKey:person.key,version:latest?.version||0,action:'start',text};
 const signature=JSON.stringify(payload);if(!pending||pending.signature!==signature)pending={signature,id:crypto.randomUUID()};
 saving=true;quick.querySelector('button').disabled=true;
 try{if(!connected)throw Error('연결을 확인한 뒤 다시 시도해 주세요.');await api({...payload,operationId:pending.id});pending=null;quick.reset();quick.querySelector('[role=status]').textContent='업무를 추가했습니다.';if(date===data.dateKey)await load();}
 catch(err){quick.querySelector('[role=status]').textContent=err.message;}finally{saving=false;quick.querySelector('button').disabled=false;}};}
 dialog.querySelector('[data-reload]').onclick=()=>load();more.onclick=()=>load(true);
 if(!dialog.open)dialog.showModal();load();
}
function showProgress(person,id){
 const task=tasksOf(person).find(t=>t.id===id);
 if(!allowed(person)||!task||data.dateKey!==dateNow())return;
 const date=data.dateKey,version=person.version||0;
 dialog.setAttribute('aria-label','업무 진행률 조절');
 dialog.innerHTML=`<form><header><h3>업무 진행률</h3><button type="button" data-close aria-label="닫기">✕</button></header><div class="mo-form-body"><p>${escape(task.text)}</p><label class="mo-progress-editor">진행률 <output>${Number(task.progress)||0}%</output><input name="progress" aria-label="업무 진행률" type="range" min="0" max="100" step="1" value="${Number(task.progress)||0}"></label><div class="mo-progress-presets">${[0,25,50,75,100].map(n=>`<button type="button" data-percent="${n}">${n}%</button>`).join('')}</div><p class="mo-form-error" role="alert"></p></div><footer><button class="mo-primary" type="submit">진행률 저장</button></footer></form>`;
 const form=dialog.querySelector('form'),input=form.elements.progress;let pending=null;
 input.oninput=()=>form.querySelector('output').textContent=input.value+'%';
 form.querySelectorAll('[data-percent]').forEach(b=>b.onclick=()=>{input.value=b.dataset.percent;input.oninput();});
 form.querySelector('[data-close]').onclick=()=>dialog.close();
 form.onsubmit=async e=>{e.preventDefault();if(saving)return;const progress=Number(input.value);if(!pending||pending.progress!==progress)pending={progress,id:crypto.randomUUID()};saving=true;form.querySelectorAll('button,input').forEach(el=>el.disabled=true);dialog.oncancel=e=>e.preventDefault();
 try{if(!connected)throw Error('연결을 확인한 뒤 다시 시도해 주세요.');await api({dateKey:date,workerKey:person.key,version,action:'progress',taskId:task.id,progress,operationId:pending.id});dialog.close();}
 catch(err){form.querySelector('.mo-form-error').textContent=err.message;}finally{saving=false;dialog.oncancel=null;form.querySelectorAll('button,input').forEach(el=>el.disabled=false);}};
 if(!dialog.open)dialog.showModal();input.focus();
}
let suppressClickUntil=0;
function installDrag(){
 root.addEventListener('pointerdown',e=>{
  const button=e.target.closest('[data-drag-worker]');if(!button||button.disabled||!connected||saving||e.button!==0)return;
  const person=listPerson(button.dataset.dragWorker);if(!person||!allowed(person))return;
  drag={date:data.dateKey,context:dataContextKey,person:{...person},x:e.clientX,y:e.clientY,pointer:e.pointerId,button,moved:false,target:null};root.setPointerCapture(e.pointerId);
 });
 root.addEventListener('pointermove',e=>{
  if(!drag||drag.pointer!==e.pointerId)return;
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;if(!drag.moved&&Math.hypot(dx,dy)<6)return;
  if(!drag.moved){
   drag.moved=true;drag.button.classList.add('is-dragging');
   drag.ghost=document.createElement('span');drag.ghost.className='mo-drag-ghost';
   drag.ghost.innerHTML=character(drag.person.name,true);document.body.append(drag.ghost);
  }
  drag.ghost.style.transform=`translate(${e.clientX+10}px,${e.clientY-18}px)`;
  root.querySelectorAll('.mo-drop-target').forEach(el=>el.classList.remove('mo-drop-target'));
  drag.target=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-seat-id]');
  if(drag.target&&root.contains(drag.target))drag.target.classList.add('mo-drop-target');else drag.target=null;
 });
 async function finish(e,cancel=false){
  if(!drag||drag.pointer!==e.pointerId)return;const current=drag;drag=null;
  if(root.hasPointerCapture(e.pointerId))root.releasePointerCapture(e.pointerId);
  current.ghost?.remove();cancel=cancel||current.context!==dataContextKey;current.button.classList.remove('is-dragging');root.querySelectorAll('.mo-drop-target').forEach(el=>el.classList.remove('mo-drop-target'));
  if(!current.moved){paint();if(!cancel)openPerson(current.person.key);suppressClickUntil=Date.now()+400;return;}
  suppressClickUntil=Date.now()+400;
  const seat=current.target?.dataset.seatId;if(cancel||!seat||seat===current.person.seat){paint();return;}
  const other=shared(seat)?null:people().find(p=>p.seat===seat&&p.key!==current.person.key);
  if(other&&!current.person.seat){root.querySelector('.mo-notice').textContent='빈자리를 선택해 주세요.';paint();return;}
  if(other&&!allowed(other)){root.querySelector('.mo-notice').textContent='다른 근무자와의 자리 교환은 관리 권한이 필요합니다.';paint();return;}
  saving=true;
  try{if(!connected)throw Error('연결을 확인한 뒤 다시 시도해 주세요.');await api({dateKey:current.date,workerKey:current.person.key,version:current.person.version||0,seat,...(current.person.seat?{action:'move',targetKey:other?.key||'',targetVersion:other?.version||0}:{action:'seat'}),operationId:crypto.randomUUID()});if(current.context===dataContextKey)root.querySelector('.mo-notice').textContent=other?'두 근무자의 자리를 바꿨습니다.':'자리를 옮겼습니다.';}
  catch(err){if(current.context===dataContextKey)root.querySelector('.mo-notice').textContent=err.message;}finally{saving=false;paint();}
 }
 root.addEventListener('pointerup',e=>finish(e));root.addEventListener('pointercancel',e=>finish(e,true));root.addEventListener('lostpointercapture',e=>finish(e,true));
}
function listPerson(key){return people().find(p=>p.key===key);}
function init(b){bridge=b;root=document.getElementById('deskMiniOffice');if(!root)return;root.className='mini-office';root.innerHTML=`<div class="mo-head-tools"><button type="button" data-my><i data-lucide="armchair" aria-hidden="true"></i>내 자리·업무</button><button type="button" data-routine-dashboard aria-haspopup="dialog" aria-controls="moRoutineDashboard"><i data-lucide="chart-no-axes-column" aria-hidden="true"></i>오늘 루틴 현황</button><button type="button" data-routine-open><i data-lucide="list-checks" aria-hidden="true"></i>루틴 업무 분배</button><button type="button" data-collapse aria-expanded="true"><i data-lucide="chevrons-up" aria-hidden="true"></i><span>접기</span></button></div><div class="mo-journal-overview"><section class="mo-board" aria-labelledby="deskOfficeNoticesTitle"></section></div><div class="mo-content"><section class="mo-roster" aria-label="근무자 자리 배치"></section><nav class="mo-room-tabs" aria-label="사무실 선택">${[['main','1관'],...seats.slice(5)].map(([id,label])=>`<button data-room-tab="${id}" aria-pressed="${id===currentRoom}">${label}</button>`).join('')}</nav><div class="mo-scene" id="moFloor"></div><div class="mo-unseated"></div><div class="mo-previous"></div><p class="mo-date-note"></p></div><p class="mo-notice" role="status"></p>`;
 officeContent=root.querySelector('.mo-content');
 // The preference survives live roster redraws. No worker timers or writes are needed.
 root.querySelector('.mo-roster').addEventListener('click',e=>{
  if(e.target.closest('[data-office-copy]')){copyOfficeReport();return;}
  const button=e.target.closest('.mo-motion-control');
  if(button)button.querySelector('b').textContent=root.classList.toggle('mo-paused')?'동작 재생':'동작 멈추기';
 });
 if('IntersectionObserver' in window){
  const observer=new IntersectionObserver(([entry])=>root.classList.toggle('mo-outside',!entry.isIntersecting));
  observer.observe(root.querySelector('.mo-scene'));
 }
 officeStatus=document.createElement('div');
 officeStatus.className='mo-day-loading';
 officeStatus.hidden=true;
 officeStatus.innerHTML='<span role="status" aria-live="polite" aria-atomic="true"></span><button type="button" hidden>자리 배치 다시 시도</button>';
 officeRetry=officeStatus.querySelector('button');
 officeRetry.addEventListener('click',retryOffice);
 officeContent.prepend(officeStatus);
 routineDialog=document.createElement('dialog');
 routineDialog.id='moRoutineDashboard';
 routineDialog.className='mo-routine-window';
 routineDialog.setAttribute('aria-labelledby','moRoutineDashboardTitle');
 routineDialog.innerHTML='<header class="mo-routine-window-head"><h3 id="moRoutineDashboardTitle">오늘 루틴 현황</h3><button type="button" data-routine-close autofocus>닫기</button></header><div class="mo-routines"></div>';
 root.append(routineDialog);
 routinePanel=routineDialog.querySelector('.mo-routines');
 routineDialog.addEventListener('close',()=>{
  if(routineDialog.open)return;
  routineEpoch++;routineLoading=false;routineFetchedAt=0;
  routinePanel.replaceChildren();
 });
 toolbar=root.querySelector('.mo-head-tools');const nav=document.querySelector('.desk-journal-date-nav');if(nav)nav.before(toolbar);setConnected(false);window.lucide?.createIcons();
 const picker=document.querySelector('.journal-worker-picker');if(picker){root.querySelector('.mo-journal-overview').append(picker);window.DeskShiftChecks?.mount(picker,bridge);const old=document.querySelector('.journal-context-grid');if(old)old.style.display='none';}
 routineStatusDialog=document.createElement('dialog');routineStatusDialog.className='mo-dialog mo-routine-state-dialog';document.body.append(routineStatusDialog);
 dialog=document.createElement('dialog');dialog.className='mo-dialog';dialog.setAttribute('aria-label','자리와 진행 업무');document.body.append(dialog);
 const handleClick=e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.routineBulkStatus){changeRoutineSelectionStatus(b.dataset.routineBulkStatus);return;}if(b.hasAttribute('data-routine-status-clear')){if(!routineStatusSaving){routineStatusSelected.clear();routineStatusMessage='';renderRoutines();}return;}if(b.dataset.routineStatus){showRoutineStatus(b.dataset.routineStatus,b.dataset.routineWorker);return;}if(b.hasAttribute('data-routine-clear')){if(!routineAssigning){routineSelected.clear();routineMessage='';renderRoutines();}return;}if(b.dataset.routineMe){if(!routineAssigning){routineMessage='';if(b.dataset.routineMe==='responsible')routineResponsible=bridge.context().identity.uid;else routineAssistant=bridge.context().identity.uid;renderRoutines();}return;}if(b.hasAttribute('data-routine-dashboard')){openRoutineDialog();return;}if(b.hasAttribute('data-routine-close')){routineDialog.close();return;}if(b.hasAttribute('data-routine-open')){if(routineDialog.open)routineDialog.close();bridge.openRoutines?.();return;}if(b.hasAttribute('data-routine-refresh')){routineFetchedAt=0;syncRoutines(true);return;}if(b.dataset.noticeAck){b.disabled=true;Promise.resolve(bridge.acknowledge?.(b.dataset.noticeAck)).then(r=>{if(!r?.success)alert('읽음 기록을 저장하지 못했습니다. 다시 시도해 주세요.');}).catch(()=>alert('읽음 기록을 저장하지 못했습니다. 다시 시도해 주세요.')).finally(()=>{noticeSignature='';paintBoard();});return;}if(b.dataset.progress){const p=listPerson(b.dataset.progress);if(p)showProgress(p,b.dataset.job);return;}if(b.dataset.dragWorker){if(Date.now()<suppressClickUntil)return;openPerson(b.dataset.dragWorker);return;}if(b.hasAttribute('data-collapse')){collapsed=!collapsed;root.querySelector('.mo-board').hidden=collapsed;root.querySelector('.mo-content').hidden=collapsed;b.querySelector('span').textContent=collapsed?'펼치기':'접기';b.setAttribute('aria-expanded',String(!collapsed));return;}if(b.dataset.roomTab){currentRoom=b.dataset.roomTab;root.querySelectorAll('[data-room-tab]').forEach(t=>t.setAttribute('aria-pressed',String(t===b)));paint();return;}if(b.dataset.previous){const p=data.previousPending.find(p=>p.key===b.dataset.previous);if(p)show(p,null,null,data.previousDate);return;}if(b.dataset.history){const p=listPerson(b.dataset.history);if(p)showHistory(p);return;}if(b.hasAttribute('data-my')){const p=people().find(p=>p.uid===bridge.context().identity.uid)||people().find(allowed);if(p)openPerson(p.key);return;}if(b.hasAttribute('data-worker'))openPerson(b.dataset.worker,b.dataset.seat,b.hasAttribute('data-add-work')?null:b.dataset.openTask);};
 routinePanel.addEventListener('change',routineChange);routinePanel.addEventListener('submit',e=>{if(e.target.matches('.mo-routine-assign-form')){e.preventDefault();assignRoutineSelection();}});
 root.onclick=handleClick;toolbar.onclick=e=>{e.stopPropagation();handleClick(e);};installDrag();
 document.addEventListener('visibilitychange',sync);window.addEventListener('offline',sync);window.addEventListener('online',sync);timer=setInterval(()=>{sync();const minute=Math.floor((Date.now()+serverOffset)/60000);if(minute!==lastShiftMinute){lastShiftMinute=minute;updateSeatBreaks();root.querySelectorAll('[data-shift-worker]').forEach(el=>{const p=listPerson(el.dataset.shiftWorker);if(p)el.innerHTML=shiftMarkup(p);});}},1000);sync();
}
window.DeskMiniOffice={init,sync};
})();
