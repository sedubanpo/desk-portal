// Monthly schedule projections. Only scheduled intervals are used, never attendance records.
(function(){
'use strict';
const weekdays = ['월','화','수','목','금','토','일'];
const pad = n => String(n).padStart(2,'0');
const clock = n => pad(Math.floor(n/60))+':'+pad(n%60);
const duration = m => (m>=60?Math.floor(m/60)+'시간':'') + (m%60||!m?(m>=60?' ':'')+m%60+'분':'');
const total = slots => slots.reduce((n,[a,b])=>n+b-a,0);
const intervals = slots => slots.map(([a,b])=>clock(a)+'–'+clock(b)).join(' · ');
const sum = (rows,metric) => rows.reduce((n,d)=>n+d[metric],0);
function minute(s){
  if(s==='24:00')return 1440;
  if(!/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(s))return NaN;
  const [hour,min]=s.split(':').map(Number);
  return hour*60+min;
}
function merge(slots){
  const result=[];
  for(const [start,end] of slots.slice().sort((a,b)=>a[0]-b[0])){
    const last=result.at(-1);
    if(last && start<=last[1])last[1]=Math.max(last[1],end);
    else result.push([start,end]);
  }
  return result;
}
function intersect(a,b){
  const result=[];
  for(const [s,e] of a) for(const [t,f] of b){
    const start=Math.max(s,t), end=Math.min(e,f);
    if(start<end)result.push([start,end]);
  }
  return result;
}
function monthData(month,items){
  const [year,m]=month.split('-').map(Number);
  const days=Array.from({length:new Date(year,m,0).getDate()},(_,i)=>({
    date:month+'-'+pad(i+1),num:i+1,weekday:(new Date(year,m-1,i+1).getDay()+6)%7,staff:new Map()
  }));
  const dates=new Map(days.map(d=>[d.date,d]));
  for(const item of items){
    const d=dates.get(item.date);
    if(!d||!item.worker||item.unavailable||item.resident)continue;
    const a=minute(item.start),b=minute(item.end);
    if(!(a<b))continue;
    if(!d.staff.has(item.worker))d.staff.set(item.worker,{slots:[],count:0});
    const row=d.staff.get(item.worker);
    row.slots.push([a,b]);
    row.count++;
  }
  for(const day of days)for(const row of day.staff.values())row.slots=merge(row.slots);
  return days;
}
function ranks(days,metric='minutes'){
  const map=new Map();
  for(const d of days)for(const [name,entry] of d.staff){
    if(!map.has(name))map.set(name,{name,minutes:0,count:0,days:0,week:Array(7).fill(0)});
    const row=map.get(name);
    row.minutes+=total(entry.slots);
    row.days++;
    row.week[d.weekday]++;
    row.count+=entry.count;
  }
  return [...map.values()].sort((a,b)=>b[metric]-a[metric]||a.name.localeCompare(b.name,'ko'));
}
function compare(days,...names){
  // Only minutes shared by every selected worker count. Merge the denominator
  // separately, since subtracting the intersection only works for pairs.
  const rows=days.map(d=>{
    const shifts=names.map(name=>d.staff.get(name)?.slots||[]);
    const together=shifts.length>=2?shifts.reduce(intersect):[];
    return {...d,shifts,together,minutes:total(together),union:total(merge(shifts.flat()))};
  });
  const minutes=sum(rows,'minutes'),union=sum(rows,'union');
  return {rows,minutes,union,percent:union?Math.round(minutes*1000/union)/10:0};
}
function pairTable(days,names){
  const table=names.map(()=>Array(names.length).fill(null));
  for(let i=0;i<names.length;i++)for(let j=0;j<i;j++){
    const {minutes,percent}=compare(days,names[i],names[j]);
    table[i][j]=table[j][i]={minutes,percent};
  }
  return table;
}
// Split only at shift boundaries. Count each person once in each half-open
// interval, including zero-person gaps between the first and last shifts.
function coverage(days,minimum,windowStart=null,windowEnd=null,rules=[]){
  const active=days.map(d=>{
    const overrides=rules.filter(r=>r.weekday===d.weekday);
    const events=new Map();
    function event(t){
      if(!events.has(t))events.set(t,{enter:[],leave:[]});
      return events.get(t);
    }
    for(const [name,entry] of d.staff)for(const [a,b] of entry.slots){
      event(a).enter.push(name);
      event(b).leave.push(name);
    }
    const first=Math.min(...events.keys()),last=Math.max(...events.keys());
    for(const rule of overrides){event(rule.from);event(rule.to);}
    const start=windowStart??Math.min(...events.keys());
    const end=windowEnd??Math.max(...events.keys());
    if(!(start<end))return null;
    event(start);
    event(end);
    const times=[...events.keys()].sort((a,b)=>a-b);
    const present=new Set(),spans=[],shortages=[];
    let shortMinutes=0;
    for(let i=0;i<times.length-1;i++){
      const a=times[i],b=times[i+1],{enter,leave}=events.get(a);
      for(const name of leave)present.delete(name);
      for(const name of enter)present.add(name);
      if(a<start||a>=end)continue;
      const rule=overrides.find(r=>r.from<=a&&a<r.to);
      const baseline=d.staff.size&&(windowStart!==null||(a>=first&&a<last));
      if(!baseline&&!rule)continue;
      const required=rule?.minimum??minimum;
      if(!required)continue;
      const count=present.size;
      spans.push({a,b,count,required,names:[...present]});
      if(count<required){
        shortMinutes+=b-a;
        const last=shortages.at(-1);
        if(last&&last.b===a&&last.count===count&&last.required===required)last.b=b;
        else shortages.push({a,b,count,required});
      }
    }
    return spans.length?{...d,start:spans[0].a,end:spans.at(-1).b,spans,shortages,shortMinutes}:null;
  }).filter(Boolean);
  const low=active.filter(d=>d.shortMinutes);
  const week=weekdays.map((label,i)=>{
    const list=active.filter(d=>d.weekday===i);
    const count=list.length;
    return {label,count,low:low.filter(d=>d.weekday===i).length,
      average:count?list.reduce((n,d)=>n+d.staff.size,0)/count:0};
  });
  return {active,low,week,shortMinutes:sum(low,'shortMinutes')};
}

// Keep exact sub-hour segments for drill-down. A shortfall of even one minute
// must remain visible in both the daily and the weekday roll-up.
function heatRows(report,byWeekday=false,lowOnly=false){
  const days=lowOnly?report.low:report.active;
  const first=Math.floor(Math.min(...report.active.map(d=>d.start))/60);
  const last=Math.ceil(Math.max(...report.active.map(d=>d.end))/60);
  const hours=report.active.length?Array.from({length:last-first},(_,i)=>first+i):[];
  const groups=byWeekday?weekdays.map((name,i)=>({title:name+'요일',key:i,days:days.filter(d=>d.weekday===i)})):
    days.map(d=>({title:d.num+'일 ('+weekdays[d.weekday]+')',key:d.num,days:[d]}));
  const rows=groups.filter(g=>!lowOnly||g.days.length).map(g=>{
    const cells=hours.map(hour=>{
      const parts=[];
      for(const day of g.days)for(const span of day.spans){
        const a=Math.max(hour*60,span.a),b=Math.min((hour+1)*60,span.b);
        if(a<b)parts.push({...span,a,b,day});
      }
      if(!parts.length)return null;
      const counts=parts.map(s=>s.count);
      return {hour,parts,margin:Math.min(...parts.map(s=>s.count-s.required)),min:Math.min(...counts),max:Math.max(...counts)};
    });
    return {title:g.title,key:g.key,cells};
  });
  return {hours,rows};
}
// A recommendation can use only confirmed availability, never inferred gaps.
// Split availability around existing assignments before ranking the options.
function availableWorkers(day,a,b,entries,catalog,items,eligible){
  const slots=new Map(catalog.map(s=>[s.key,[minute(s.start),minute(s.end)]]));
  const options=[];
  for(const name of new Set(eligible)){
    const busy=[],free=[];
    for(const e of entries){
      if(e.worker!==name||e.weekday!==(day.weekday+1)%7||!slots.has(e.slotKey))continue;
      const valid=['regular','available'].includes(e.status)&&!String(e.reason||'').includes('상주');
      (valid?free:busy).push(slots.get(e.slotKey));
    }
    let workload=0;
    for(const item of items){
      if(item.worker!==name)continue;
      const start=minute(item.start),end=minute(item.end);
      const timed=start<end&&!item.unavailable&&!item.resident;
      if(timed)workload+=end-start;
      if(item.date===day.date)busy.push(timed?[start,end]:[0,1440]);
    }
    let windows=intersect(merge(free),[[a,b]]);
    for(const [start,end] of merge(busy))windows=intersect(windows,[[0,start],[end,1440]]);
    for(const [start,end] of windows)options.push({name,a:start,b:end,workload});
  }
  return options.sort((x,y)=>(y.b-y.a)-(x.b-x.a)||x.workload-y.workload||x.name.localeCompare(y.name,'ko'));
}
if(typeof document==='undefined' && typeof module==='object' && module.exports){
  module.exports={monthData,compare,pairTable,coverage,heatRows,availableWorkers,ranks,merge,intersect};
  return;
}

const esc = value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const label = d=>d.num+'일 ('+weekdays[d.weekday]+')';
const panel = name=>document.querySelector('[data-desk-view-panel="'+name+'"]');
const empty=text=>`<p class="sm-empty">${text}</p>`;
const viewNames=['pattern','ranking','staffing'];
const defaults=()=>({people:[],selection:'auto',actual:false,day:0,weekday:-1,metric:'minutes',minimum:2,byWeekday:0,lowOnly:0,fixed:0,from:540,to:1350,slot:null});
let choice=defaults(), model, previous='', initialized=false;
let heatResize, config=null, configState='idle', configRequest=0;
const savedMinimum=()=>config?.minimum??2;
const overrides=()=>config?.rules||[];
async function reloadRules(){
  const id=++configRequest;
  configState='loading';
  if(model?.view==='staffing')draw();
  try {
    const value=await loadDeskPortalConfig_('daily','staffingRules');
    if(id!==configRequest)return;
    config=value??null;
    choice.minimum=savedMinimum();
    configState='ready';
  }catch{
    if(id!==configRequest)return;
    configState='error';
  }
  if(model)draw();
}
function reset(){choice=defaults();choice.minimum=savedMinimum();previous='';}
function mark(view){
  const analysis=viewNames.includes(view);
  document.querySelector('.sm-tools').hidden=analysis;
  document.querySelectorAll('.sm-card').forEach(b=>{
    b.setAttribute('aria-pressed',String(b.id==='smHome'?!analysis:b.dataset.deskView===view));
  });
}
function loading(view,failed){
  heatResize?.disconnect();
  previous='';
  model=null;
  mark(view);
  for(const el of document.querySelectorAll('.sm-card strong,.sm-card small'))el.textContent=el.tagName==='SMALL'?(failed?'조회 실패':'불러오는 중'):'—';
  for(const id of viewNames)panel(id).innerHTML=empty(failed?'근무표를 다시 불러와 주세요.':'근무표를 불러오고 있습니다.');
}
function card(id,value,sub){
  document.getElementById('deskKpi'+id).textContent=value;
  document.getElementById('deskKpi'+id+'Sub').textContent=sub;
}
function render(desk,visible,peers,summary){
  const {currentMonth:month,view,workerFilter,workerSearch,toneFilter}=desk;
  mark(view);
  const data=rows=>rows.map(r=>[r.worker,r.date,r.start,r.end,r.resident,r.unavailable]);
  const signature=JSON.stringify([month,view,isDeskAdminAccount_(),state.cloudIdentity?.uid,canManageDeskSchedule_(),workerFilter,workerSearch,toneFilter,data(visible),data(peers),summary.nightCount]);
  if(previous===signature)return;
  if(!initialized){
    for(const id of viewNames){
      panel(id).addEventListener('change',handle);
      panel(id).addEventListener('click',handle);
    }
    initialized=true;
  }
  if(model?.month!==month){choice.day=0;choice.slot=null;}
  if(choice.actual&&view==='pattern'&&(model?.month!==month||model.view!==view)){
    ensureDeskAttendanceMonthLoaded_(month);
  }
  const filters=JSON.stringify([workerFilter,workerSearch,toneFilter]);
  if(model && model.filters!==filters){choice.selection='auto';choice.day=0;}
  const days=monthData(month,visible);
  const team=monthData(month,peers);
  const names=ranks(days).map(r=>r.name);
  const others=ranks(team).map(r=>r.name);
  const filtered=!!(workerFilter||(workerSearch||'').trim());
  model={month,view,summary,days,team,names,others,filtered,filters,scope:[workerFilter,workerSearch,toneFilter&&document.getElementById('deskToneFilter').selectedOptions[0]?.textContent].filter(Boolean).join(' · ')};
  if(configState==='idle')reloadRules();
  draw();
  previous=signature;
}
function handle(event){
  const item=event.target.closest('[data-sm]');
  if(!item||!model||event.type!==(item.tagName==='SELECT'?'change':'click'))return;
  const key=item.dataset.sm;
  if(key==='monthJump'){
    const title=panel('pattern').querySelector('.sm-month-roster h4');
    title.focus({preventScroll:true});
    title.scrollIntoView({block:'start'});
    return;
  }
  if(key==='actual'){
    choice.actual=item.value==='1';
    const area=panel('pattern');
    if(choice.actual&&!state.desk.attendance.loadingMonths[model.month])ensureDeskAttendanceMonthLoaded_(model.month,true);
    area.querySelector('.sm-month-roster').outerHTML=monthRoster();
    area.querySelector('.sm-source [aria-pressed=true]').focus({preventScroll:true});
    return;
  }
  if(key==='rules')return editRules();
  if(key==='reloadRules')return reloadRules();
  if(key==='recommend')return recommend(item.value);
  if(key==='open'){
    const date=model.month+'-'+pad(item.value);
    state.desk.selectedDateKey=date;
    state.desk.selectedShiftId='';
    const week=getDeskWeekIndex_(date,model.month);
    state.desk.expandedPastWeekKeys[buildDeskWeekSummaryKey_(model.month,week)]=true;
    document.getElementById('smHome').click();
    const button=document.querySelector('[data-desk-day-select="'+date+'"]');
    button?.focus({preventScroll:true});
    button?.scrollIntoView({block:'center'});
    return;
  }
  if(key==='slot'){
    choice.slot=item.value;
    const target=panel('staffing');
    target.querySelector('[data-sm=slot][aria-pressed=true]')?.setAttribute('aria-pressed','false');
    item.setAttribute('aria-pressed','true');
    target.querySelector('.sm-hour-detail').innerHTML=slotDetail(model.slots.get(item.value));
    return;
  }
  if(['minimum','byWeekday','lowOnly','fixed','from','to'].includes(key))choice.slot=null;
  if(['person','everyone','clear','pair'].includes(key)){
    choice.selection=key==='everyone'?'all':'manual';
    if(key==='person'){
      const selected=new Set(choice.people);
      if(selected.has(item.value))selected.delete(item.value);
      else selected.add(item.value);
      choice.people=model.others.filter(n=>selected.has(n));
    }
    if(key==='everyone')choice.people=model.others.slice();
    if(key==='clear')choice.people=[];
    if(key==='pair')choice.people=item.value.split('-').map(i=>model.others[i]);
    choice.day=0;
  }else choice[key]=key==='metric'?item.value:Number(item.value);
  if(key==='from'&&choice.from>=choice.to)choice.to=choice.from+30;
  if(key==='to'&&choice.to<=choice.from)choice.from=choice.to-30;
  const scroller=panel(model.view).querySelector('.sm-table-wrap');
  const scroll=scroller&&[scroller.scrollLeft,scroller.scrollTop];
  draw(key);
  if(scroll)panel(model.view).querySelector('.sm-table-wrap')?.scrollTo(...scroll);
  const controls=panel(model.view).querySelectorAll('[data-sm="'+key+'"]');
  [...controls].find(el=>key==='lowOnly'||el.value===item.value)?.focus({preventScroll:true});
}
function draw(change){
  const {days,team,summary,view,names,others}=model;
  if(choice.selection==='all')choice.people=others.slice();
  if(choice.people.some(name=>!others.includes(name))){
    choice.selection='auto';
    choice.day=0;
  }
  if(choice.selection==='auto'){
    const first=names[0];
    const second=first&&others.filter(n=>n!==first)
      .map(name=>({name,shared:compare(team,first,name).minutes}))
      .sort((a,b)=>b.shared-a.shared)[0]?.name;
    choice.people=[first,second].filter(Boolean);
  }
  const people=choice.people;
  const result=people.length>=2?compare(team,...people):null;
  const report=coverage(days,choice.minimum,choice.fixed?choice.from:null,choice.fixed?choice.to:null,overrides());
  model.report=report;
  const all=ranks(days);
  card('ShiftCount',summary.shiftCount+'건', names.length+'명 · '+report.active.length+'일 배치');
  card('Together',result?result.percent+'%':'—',result?(people.length===2?people.join(' · '):people.length+'명 전원')+' 겹침률':'2명 이상 선택');
  card('MonthlyHours',duration(sum(all,'minutes')), '시간 · 일수 · 횟수');
  card('Staffing',report.active.length?report.low.length+'일':'—', (model.filtered?'필터 내 ':'')+(overrides().length?'기준 미달 날짜':choice.minimum+'명 미만 시간 발생일'));
  heatResize?.disconnect();
  if(!viewNames.includes(view))return;
  const target=panel(view);
  const animate=change!=='day';
  target.classList.toggle('sm-still',!animate);
  target.innerHTML=(view==='pattern'?pattern(result)+monthRoster():view==='ranking'?ranking():staffing(report))+
    `<p class="sm-foot">근무 시간과 겹침률은 예정 시간을 분 단위로 계산합니다. 상주·근무 불가·시간 미입력 일정은 제외하고, 같은 사람의 중복 시간은 한 번만 셉니다.</p>`;
  if(view==='staffing'){
    const scroll=target.querySelector('.sm-hour-scroll');
    if(scroll){
      const hint=target.querySelector('.sm-swipe');
      heatResize=new ResizeObserver(()=>{hint.hidden=scroll.scrollWidth<=scroll.clientWidth;});
      heatResize.observe(scroll);
    }
    for(const button of target.querySelectorAll('[data-sm=slot]'))button.setAttribute('aria-pressed',String(button.value===choice.slot));
  }
  if(result&&view==='pattern'&&animate)animateRatio(target,result.percent);
}
function animateRatio(target,percent){
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const counter=target.querySelector('.sm-ring b');
  const start=performance.now();
  function tick(t){
    if(!counter.isConnected || target.classList.contains('hidden'))return;
    const f=Math.min(1,Math.max(0,(t-start)/760));
    counter.textContent=Math.round(percent*10*(1-(1-f)**3))/10+'%';
    if(f<1)requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function heading(title,subtitle,controls=''){
  return `<header class="sm-heading"><div><h3>${title}</h3><p>${subtitle}</p></div>${controls}</header>`;
}
function openDate(d){
  return `<button type="button" class="sm-open" data-sm="open" value="${d.num}" aria-label="${label(d)} 근무표 보기">근무표 보기 ↗</button>`;
}
const colorOf=name=>getDeskWorkerPalette_(name).accent;
// The roster stays independent of the comparison selection. Actual check-ins
// use the portal's existing permissions and never feed the overlap calculation.
function nameTag(name){
  const p=getDeskWorkerPalette_(name);
  return `<span class="sm-name-tag" style="--color:${p.accent};--ink:${p.fg};--wash:${p.bg}">${esc(name)}</span>`;
}
function monthRoster(){
  const {month,team}=model;
  const admin=isDeskAdminAccount_();
  const actual=!!choice.actual;
  const title=Number(month.slice(5))+'월 근무 달력';
  const description=actual?(admin?'출근 시간이 기록된 근무자':'내 출근 시간이 기록된 날')+' · 출근 시각순':
    '전체 근무자 · '+(state.desk.toneFilter?'시간대 필터 적용 · ':'')+'근무 시작 시각순';
  return `<section class="sm-month-roster" aria-label="${title}">
    <div class="sm-line"><div><h4 tabindex="-1">${title}</h4><p>${description} · 날짜를 누르면 근무표가 열립니다.</p></div>
      <div class="sm-source" role="group" aria-label="달력 표시 기준">
        <button type="button" data-sm="actual" value="0" aria-pressed="${!actual}">근무 예정</button>
        <button type="button" data-sm="actual" value="1" aria-pressed="${actual}">${admin?'출근 기록':'내 출근 기록'}</button>
      </div>
    </div>
    <div class="sm-month-body">${monthTable(month,team,actual,admin)}</div>
  </section>`;
}
function monthTable(month,days,actual,admin){
  const byDate=new Map();
  if(actual){
    const a=state.desk.attendance;
    if(a.errors[month])return '<p class="sm-empty" role="status">출근 기록을 불러오지 못했습니다. <button type="button" class="sm-open" data-sm="actual" value="1">다시 불러오기</button></p>';
    if(a.loadingMonths[month]||!a.loadedMonths[month])return '<p class="sm-empty" role="status">출근 기록 불러오는 중…</p>';
    for(const r of a.loadedMonths[month].records){
      if(!r.clockIn||!r.name||(!admin&&(!state.cloudIdentity?.uid||r.uid!==state.cloudIdentity.uid)))continue;
      if(!byDate.has(r.dateKey))byDate.set(r.dateKey,new Map());
      const list=byDate.get(r.dateKey), id=r.uid||r.name;
      const time=formatDeskAttendanceTime_(r.clockIn);
      if(!list.has(id)||list.get(id).time>time)list.set(id,{name:r.name,time});
    }
  }
  const cells=days.map(d=>{
    const workers=actual?[...(byDate.get(d.date)?.values()||[])]:
      [...d.staff].map(([name,entry])=>({name,time:intervals(entry.slots)}));
    workers.sort((a,b)=>a.time.localeCompare(b.time)||a.name.localeCompare(b.name,'ko'));
    const info=workers.map(w=>w.name+' '+w.time).join(' · ')||(actual?'출근 기록 없음':'근무 예정 없음');
    return `<td><button type="button" data-sm="open" value="${d.num}" title="${esc(info)}"
      aria-label="${label(d)} ${esc(info)} 근무표 보기"><span class="sm-date-line"><b>${d.num}</b>${workers.length?`<small>${workers.length}명</small>`:''}</span>
      <span class="sm-names">${workers.map(w=>nameTag(w.name)).join('')||'<span class="sm-none">—</span>'}</span></button></td>`;
  });
  const blank='<td class="sm-spacer"></td>';
  cells.unshift(...Array(days[0].weekday).fill(blank));
  while(cells.length%7)cells.push(blank);
  const rows=[];
  for(let i=0;i<cells.length;i+=7)rows.push('<tr>'+cells.slice(i,i+7).join('')+'</tr>');
  return `<table aria-label="${month} ${actual?'출근 기록':'근무 예정'}"><thead><tr>${weekdays.map(day=>'<th scope="col">'+day+'</th>').join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
}
function reloadAttendance(){
  if(choice.actual&&model?.view==='pattern')return ensureDeskAttendanceMonthLoaded_(model.month,true);
}
function refreshAttendance(month){
  if(!choice.actual||model?.view!=='pattern'||model.month!==month||state.desk.view!=='pattern')return;
  const body=panel('pattern').querySelector('.sm-month-body');
  if(body)body.innerHTML=monthTable(month,model.team,true,isDeskAdminAccount_());
}
function roster(){
  const {others,team}=model;
  const people=choice.people;
  const buttons=others.map(name=>{
    const days=team.filter(d=>d.staff.has(name)).length;
    return `<button type="button" data-sm="person" value="${esc(name)}" aria-pressed="${people.includes(name)}" style="--color:${colorOf(name)}">
      <i aria-hidden="true"></i>${esc(name)} <small>${days}일</small></button>`;
  }).join('');
  return heading('근무 시간 비교',model.filtered?'상단 검색·근무자 필터로 첫 조합을 정합니다. 아래에서 다른 조합도 선택할 수 있습니다.':'이름을 눌러 함께 근무하는 요일과 시간을 비교하세요.',
    `<div class="sm-actions"><b aria-live="polite">${people.length}명 선택</b><button type="button" data-sm="everyone">전체 선택</button><button type="button" data-sm="clear">선택 해제</button><button type="button" data-sm="monthJump">월간 근무 달력 ↓</button></div>`)+
    `<div class="sm-roster" role="group" aria-label="비교할 근무자">${buttons}</div>`;
}
function matrix(){
  const {others,team}=model;
  const table=(model.table??=pairTable(team,others));
  const rows=others.map((name,i)=>{
    const cells=table[i].map((pair,j)=>{
      if(!pair)return '<td class="sm-self">—</td>';
      const {minutes,percent}=pair;
      const active=choice.people.length===2&&choice.people.includes(name)&&choice.people.includes(others[j]);
      const description=esc(name+' · '+others[j]+' 겹침률 '+percent+'% ('+duration(minutes)+')');
      return `<td><button type="button" style="--share:${percent}%;--shade:${percent?7+percent*.38:0}%" data-sm="pair" value="${i}-${j}"
        title="${description}" aria-label="${description} 두 명 비교" aria-pressed="${active}">${percent}%</button></td>`;
    }).join('');
    return `<tr style="--color:${colorOf(name)}"><th scope="row">${nameTag(name)}</th>${cells}</tr>`;
  }).join('');
  return `<div class="sm-matrix">
    <h4>전체 근무자 간 겹침률</h4>
    <p>전체 ${others.length}명 · 행의 색이 진할수록 겹침률이 높습니다. 숫자를 눌러 두 사람을 비교하세요.</p>
    <div class="sm-table-wrap"><table aria-label="두 사람씩 비교한 월간 근무 겹침률">
    <thead><tr><th scope="col">근무자</th>${others.map(name=>`<th scope="col">${nameTag(name)}</th>`).join('')}</tr></thead>
    <tbody>${rows}</tbody></table></div></div>`;
}
function summaryPanel(result){
  if(!result)return empty('이름을 2명 이상 선택하거나 비교표에서 두 사람의 겹침률을 눌러 주세요.');
  const {rows,minutes,union,percent}=result;
  const shared=rows.filter(d=>d.minutes);
  const weekly=weekdays.map((name,i)=>({name,minutes:sum(rows.filter(d=>d.weekday===i),'minutes')}));
  const longest=Math.max(...weekly.map(w=>w.minutes));
  const subtitle=longest?'가장 많이 겹치는 요일 · '+weekly.filter(w=>w.minutes===longest).map(w=>w.name).join(' · '):'전원이 함께 근무하는 시간 없음';
  return `<div class="sm-detail">
    <div class="sm-ratio">
      <div class="sm-ring" aria-label="근무 겹침률 ${percent}%"><svg viewBox="0 0 110 110" aria-hidden="true"><circle cx="55" cy="55" r="46"/><circle cx="55" cy="55" r="46" pathLength="100" stroke-dasharray="${percent} 100"/></svg><b aria-hidden="true">${percent}%</b><small>겹침률</small></div>
      <div><h4>${choice.people.length}명 모두 겹치는 날 ${shared.length}일</h4><strong>${duration(minutes)}</strong><p>${subtitle}</p></div>
    </div>
    <p class="sm-formula">선택한 전원이 함께 근무하는 시간 ÷ 한 명 이상 근무하는 시간 (${duration(union)})</p>
    <div class="sm-weeks"><b>요일별 공통 근무 시간 (시·분)</b><div>${weekly.map(w=>`<span title="${w.name}요일 ${duration(w.minutes)}"><small>${w.name}</small><i class="sm-rail"><i style="width:${100*w.minutes/(longest||1)}%"></i></i><b>${w.minutes?clock(w.minutes):'–'}</b></span>`).join('')}</div></div>
  </div>`;
}
function pattern(result){
  if(model.others.length<2)return heading('근무 시간 비교','')+empty(model.others.length?'같은 시간대 필터에 근무자가 두 명 이상 있어야 비교할 수 있습니다.':'조회 조건에 맞는 근무 시간이 없습니다.');
  const start=roster()+`<div class="sm-pattern sm-overview">${matrix()}${summaryPanel(result)}</div>`;
  if(!result)return start;
  const {rows}=result;
  const people=choice.people;
  const selected=rows.find(d=>d.num===choice.day&&d.union)||rows.find(d=>d.minutes)||rows.find(d=>d.union);
  choice.day=selected.num;
  const cells=rows.map(d=>{
    const present=people.filter((_,i)=>d.shifts[i].length);
    const detail=esc(present.join(' · ')+(d.minutes?' / 전원 '+intervals(d.together):'')||'근무 없음');
    const marks=present.map(nameTag).join('');
    return `<button type="button" class="sm-day ${d.minutes?'shared':''}" data-sm="day" value="${d.num}"
      ${d.num===1?'style="grid-column:'+(d.weekday+1)+'"':''} ${d.union?'':'disabled'}
      aria-label="${label(d)} ${detail}" title="${detail}" aria-pressed="${d===selected}">
      <span>${d.num}</span><small>${d.minutes?clock(d.minutes):''}</small>
      <span class="sm-names" aria-hidden="true">${marks}</span></button>`;
  }).join('');
  return start+`<div class="sm-pattern sm-dates">
    <div class="sm-month">
      <div class="sm-legend"><h4>날짜별 근무표</h4>${people.map(n=>`<span style="--color:${colorOf(n)}">${esc(n)}</span>`).join('')}<span>전원 겹친 시간 (시·분)</span></div>
      <div class="sm-grid">${weekdays.map(day=>'<b>'+day+'</b>').join('')}${cells}</div>
    </div>
    <div class="sm-detail">${timeline(selected,people)}</div>
  </div>`;
}
function timeline(d,people){
  const span=d.shifts.flat();
  const start=Math.floor(Math.min(...span.map(s=>s[0]))/60)*60;
  const end=Math.ceil(Math.max(...span.map(s=>s[1]))/60)*60;
  const size=end-start;
  function line(slots,name,color,index){
    return `<div class="sm-track ${color?'':'both'}" style="--color:${color||'var(--c)'};--delay:${Math.min(index,6)*45}ms"><div><b>${esc(name)}</b><span>${intervals(slots)||'근무 없음'}</span></div>
      <div class="sm-rail">${slots.map(([a,b])=>`<i style="left:${100*(a-start)/size}%;width:${100*(b-a)/size}%"></i>`).join('')}</div></div>`;
  }
  return `<div class="sm-time"><div class="sm-line"><h4>${label(d)} 근무 시간</h4>${openDate(d)}</div>
    ${people.map((name,i)=>line(d.shifts[i],name,colorOf(name),i)).join('')}${line(d.together,'전원 공통','',people.length)}
    <div class="sm-scale"><span>${clock(start)}</span><span>${clock((start+end)/2)}</span><span>${clock(end)}</span></div>
    <p aria-live="polite">${d.minutes?'이날 '+people.length+'명이 '+duration(d.minutes)+' 함께 근무합니다.':'이날 전원이 함께 근무하는 시간은 없습니다.'}</p></div>`;
}

const metrics={minutes:'근무시간',days:'근무일 수',count:'근무 횟수'};
function group(key,options,aria){
  return `<div class="sm-group" role="group" aria-label="${aria}">${options.map(([id,text])=>`<button type="button" data-sm="${key}" value="${id}" aria-pressed="${String(choice[key])===id}">${text}</button>`).join('')}</div>`;
}
function ranking(){
  const {metric,weekday}=choice;
  const list=ranks(model.days.filter(d=>weekday===-1||d.weekday===weekday),metric);
  const names=group('metric',Object.entries(metrics),'순위 기준');
  const title=heading('근무자별 순위','필터에 맞는 근무 일정 기준입니다. 같은 날의 분할 근무는 출근 1일로 셉니다.',names);
  const days=group('weekday',[['-1','전체'],...Object.entries(weekdays)],'요일별 순위');
  const peak=list[0]?.[metric];
  let place=0;
  const bars=list.map((person,i)=>{
    if(person[metric]!==list[i-1]?.[metric])place=i+1;
    const value={minutes:duration(person.minutes),days:person.days+'일',count:person.count+'회'};
    return `<li><span class="sm-place">${place}</span><b>${esc(person.name)}</b><div class="sm-bar">
      <div class="sm-line"><strong>${value[metric]}</strong><small>${Object.keys(value).filter(k=>k!==metric).map(k=>value[k]).join(' · ')}</small></div>
      <div class="sm-rail"><i style="width:${person[metric]/peak*100}%"></i></div></div>
      <div class="sm-heat">${person.week.map((n,j)=>`<span title="${weekdays[j]}요일 ${n}일" style="--intensity:${n*.13}"><small>${weekdays[j]}</small><b>${n||'–'}</b></span>`).join('')}</div></li>`;
  }).join('');
  return title+`<div class="sm-line sm-order">${days}<small>요일별 출근 일수</small></div>`+(bars?`<ol class="sm-ranking">${bars}</ol>`:empty('선택한 조건에 해당하는 일정이 없습니다.'));
}
function notice(message){
  const el=document.createElement('div');
  el.className='sm-saved';
  el.setAttribute('role','status');
  el.textContent=message;
  document.body.append(el);
  setTimeout(()=>el.remove(),4200);
}
function ruleSummary(){
  if(configState!=='ready')return `<div class="sm-rules-note" role="status">${configState==='error'?'공유 기준을 불러오지 못했습니다. 표시된 값은 임시 기준입니다. <button type="button" data-sm="reloadRules">다시 불러오기</button>':'공유 기준을 불러오는 중…'}</div>`;
  const rules=overrides();
  const changed=choice.minimum!==savedMinimum();
  return `<div class="sm-rules-note"><div><b>공유 기준 · 기본 ${savedMinimum()}명</b>
    ${changed?'<em>기본 인원 변경은 저장 전까지 미리보기에만 적용됩니다.</em>':''}
    ${rules.length?`<details><summary>요일·시간대별 기준 ${rules.length}개</summary>${rules.map(r=>`<span>${weekdays[r.weekday]} ${clock(r.from)}–${clock(r.to)} · ${r.minimum?r.minimum+'명':'제외'}</span>`).join('')}</details>`:'<span>모든 요일에 같은 기준 적용</span>'}
    ${model.scope?'<em>추천 배치는 상단 필터를 초기화한 뒤 이용하세요.</em>':''}</div>
    ${canManageDeskSchedule_()?'<button type="button" data-sm="rules">요일·시간대 기준 설정</button>':''}</div>`;
}
function dialog(title,body){
  const el=document.createElement('dialog');
  el.className='sm-dialog';
  el.setAttribute('aria-label',title);
  el.innerHTML=`<header><h3>${title}</h3><button type="button" aria-label="닫기" data-close>×</button></header>${body}<p role="alert"></p>`;
  el.querySelector('[data-close]').onclick=()=>el.close();
  el.addEventListener('cancel',e=>{if(el.hasAttribute('aria-busy'))e.preventDefault();});
  el.onclose=()=>el.remove();
  document.body.append(el);
  el.showModal();
  return el;
}
function lockDialog(el){
  el.setAttribute('aria-busy','true');
  el.querySelectorAll('button,input,select').forEach(b=>b.disabled=true);
}
function dialogError(el,message){
  el.removeAttribute('aria-busy');
  el.querySelector('[data-close]').disabled=false;
  const error=el.querySelector('[role=alert]');
  error.textContent=message;
  error.scrollIntoView({block:'nearest'});
}
function editRules(){
  if(!requireDeskScheduleWrite_()||configState!=='ready')return;
  const el=dialog('요일·시간대별 최소 인원',`<p>매주 반복되는 기준으로 모든 달과 PC에 공유합니다. 지정 시간은 일정이 없는 날에도 적용하며 0명인 구간은 분석에서 제외합니다.</p>
    <div class="sm-rule-base"><label>기본 인원 <input type="number" min="1" max="50" value="${choice.minimum}" required>명</label><button type="button" data-add>＋ 시간대 추가</button></div>
    <div class="sm-rule-rows"></div>
    <footer><span>같은 요일에 시간대가 겹치지 않게 설정하세요.</span><button type="button" class="sm-primary" data-save>기준 저장</button></footer>`);
  const list=el.querySelector('.sm-rule-rows');
  el.oninput=()=>{el.querySelector('[role=alert]').textContent='';};
  function append(r){
    const row=document.createElement('div');
    row.className='sm-rule-row';
    const time=(name,n)=>`<label>${name}<select aria-label="${name}">${Array.from({length:49},(_,i)=>i*30).map(m=>`<option value="${m}" ${m===n?'selected':''}>${clock(m)}</option>`).join('')}</select></label>`;
    row.innerHTML=`<label>요일<select aria-label="요일">${weekdays.map((w,i)=>`<option value="${i}" ${r.weekday===i?'selected':''}>${w}요일</option>`).join('')}</select></label>
      ${time('시작',r.from)}${time('종료',r.to)}
      <label>최소 인원<input type="number" min="0" max="50" value="${r.minimum}" required></label><button type="button" aria-label="시간대 삭제">삭제</button>`;
    row.querySelector('button').onclick=()=>row.remove();
    list.append(row);
    return row;
  }
  overrides().forEach(append);
  el.querySelector('[data-add]').onclick=()=>{
    const last=list.lastElementChild?.querySelector('select');
    append({weekday:last?(Number(last.value)+1)%7:0,from:570,to:1350,minimum:choice.minimum}).querySelector('select').focus();
  };
  el.querySelector('[data-save]').onclick=async()=>{
    if(!requireDeskScheduleWrite_())return;
    for(const input of el.querySelectorAll('input'))if(!input.reportValidity())return;
    const rules=[...list.children].map(row=>{
      const [weekday,from,to,minimum]=[...row.querySelectorAll('select,input')].map(e=>Number(e.value));
      return {weekday,from,to,minimum};
    }).sort((a,b)=>a.weekday-b.weekday||a.from-b.from);
    for(const [i,r] of rules.entries()){
      if(r.from>=r.to)return dialogError(el,weekdays[r.weekday]+'요일 종료 시간을 시작 시간보다 늦게 지정하세요.');
      if(i&&r.weekday===rules[i-1].weekday&&r.from<rules[i-1].to)return dialogError(el,weekdays[r.weekday]+'요일에 겹치는 시간대가 있습니다.');
    }
    if(rules.length>336)return dialogError(el,'시간대는 336개까지 저장할 수 있습니다.');
    const value={minimum:Number(el.querySelector('.sm-rule-base input').value)};
    if(rules.length)value.rules=rules;
    lockDialog(el);
    try{
      config=await saveDeskPortalConfig_('daily','staffingRules',value);
      choice.minimum=savedMinimum();
      choice.slot=null;
      el.close();
      if(model)draw();
      notice('최소 인원 기준을 저장했습니다.');
    }catch(err){
      dialogError(el,(err.message||'저장하지 못했습니다.')+' 닫고 최신 기준을 확인한 뒤 다시 시도하세요.');
      reloadRules();
    }
  };
}
const seoulClock=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function earliest(date){
  const now=new Date();
  const stamp=seoulClock.format(now);
  const today=stamp.slice(0,10);
  return date<today?1440:date>today?0:minute(stamp.slice(-5))+1;
}
function recommendButton(d,s){
  if(configState!=='ready'||model.scope||!canManageDeskSchedule_()||s.count>=s.required||s.b<=earliest(d.date))return '';
  return `<button class="sm-recommend" type="button" data-sm="recommend" value="${d.num}-${s.a}-${s.b}" aria-label="${label(d)} ${rangeText(s)} 근무자 추천">추천 배치</button>`;
}
async function recommend(key){
  if(!requireDeskScheduleWrite_()||model.scope||configState!=='ready')return;
  const [num,a,b]=key.split('-').map(Number);
  const day=model.report.low.find(d=>d.num===num);
  const gap=day?.shortages.find(g=>g.a<=a&&g.b>=b);
  if(!gap)return;
  const {date}=day;
  const month=date.slice(0,7);
  const rules=config;
  const items=getDeskMonthItems_(month);
  // The empty-month preview is generated on read and has no corresponding database rows.
  const seeded=state.desk.seededMonths?.[month];
  const real=s=>!seeded||!s.id.startsWith('seed_'+month+'_');
  const snapshot=items.filter(s=>s.date===date&&real(s));
  const el=dialog('근무자 추천',`<h4>${date} (${weekdays[day.weekday]}) · ${rangeText({a,b})}</h4>
    <p>최소 ${gap.required}명 중 ${gap.count}명 배치 · ${gap.required-gap.count}명 부족</p>
    ${seeded?'<p>이 달의 기본 예시 일정은 저장되지 않습니다. 실제로 추가한 일정만 남습니다.</p>':''}
    <p>서버에 저장된 최신 고정 스케줄에서 정규 근무·근무 가능으로 등록된 시간만 추천합니다. 가능한 시간이 길고 이번 달 배정 시간이 적은 순서입니다.</p>
    <div class="sm-options">근무 가능 시간을 확인하고 있습니다…</div>`);
  const list=el.querySelector('.sm-options');
  try{
    const [directory,fixed]=await Promise.all([runServer('getDeskStaffDirectory',{}),DeskFixedSchedule.latest()]);
    if(!el.open)return;
    if(!directory?.success||!Array.isArray(directory.staff))throw new Error('근무자 목록을 불러오지 못했습니다.');
    const eligible=directory.staff.filter(s=>s.status==='ACTIVE'&&s.name).map(s=>canonicalizeDeskWorkerName_(s.name))
      .filter(n=>!isDeskRetiredWorker_(n)&&!fixed.hiddenWorkers.includes(n));
    const options=()=>availableWorkers(day,Math.max(a,earliest(date)),b,fixed.entries,getDeskFixedTimeSlotCatalog_(),items,eligible);
    const candidates=options();
    list.textContent=candidates.length?'':'추천 가능한 근무자가 없습니다. 고정 스케줄의 요일과 근무 가능 시간을 확인하세요.';
    for(const candidate of candidates){
      const row=document.createElement('div');
      const {name,a:start,b:end,workload}=candidate;
      row.innerHTML=`<div><b>${esc(name)}</b><small>월 배정 ${duration(workload)}</small></div>
        <div><b>${rangeText(candidate)}</b><small>${start===a&&end===b?'전체 구간':'일부 구간'} · ${duration(end-start)}</small></div>
        <button class="sm-primary" type="button">배치</button>`;
      row.querySelector('button').onclick=async()=>{
        if(!requireDeskScheduleWrite_()||el.hasAttribute('aria-busy'))return;
        if(!options().some(o=>o.name===name&&o.a===start&&o.b===end)||model?.month!==month)
          return dialogError(el,'근무 가능 시간이 바뀌었습니다. 추천을 다시 열어 주세요.');
        if(!confirm(date+' '+rangeText(candidate)+'에 '+name+'님을 운영 지원으로 배치할까요?'))return;
        lockDialog(el);
        const entry=normalizeDeskShift_({date,worker:name,start:clock(start),end:clock(end),role:'운영 지원',note:'근무표 분석 · 추천 배치'});
        try{
          const saved=await runServer('saveDeskScheduleEntry',{monthKey:month,entry,recommendation:{day:snapshot,rules,fixedRevision:fixed.revision}});
          if(!saved?.success)throw new Error(saved?.message||'배치하지 못했습니다.');
          if(saved.latestVersion)mergeDeskScheduleLatestVersions_({[date]:saved.latestVersion});
          mergeDeskMonthItems_(month,[...getDeskMonthItems_(month).filter(s=>s.id!==entry.id&&real(s)),saved.entry||entry]);
          if(seeded)state.desk.seededMonths[month]=false;
          el.close();
          renderDeskMonthlySchedule_();
          notice(saved.warning||name+'님을 '+rangeText(candidate)+'에 배치했습니다.');
        }catch(err){
          dialogError(el,(err.message||'저장 결과를 확인할 수 없습니다.')+' 닫고 근무표를 새로고침해 주세요.');
        }
      };
      list.append(row);
    }
  }catch(err){list.textContent=err.message||'추천을 불러오지 못했습니다.';}
}
function staffingControls(){
  function timeSelect(key,title,offset){
    const options=Array.from({length:48},(_,i)=>{
      const m=(i+offset)*30;
      return `<option value="${m}" ${choice[key]===m?'selected':''}>${clock(m)}</option>`;
    });
    return `<select data-sm="${key}" aria-label="${title}">${options.join('')}</select>`;
  }
  return `<div class="sm-staff-controls">
    <label class="sm-limit">기본 인원<select data-sm="minimum" aria-label="최소 근무 인원">${Array.from({length:Math.max(10,choice.minimum,model.names.length)},(_,i)=>i+1).map(n=>`<option value="${n}" ${n===choice.minimum?'selected':''}>${n}명</option>`).join('')}</select></label>
    <label class="sm-limit">분석 범위<select data-sm="fixed" aria-label="분석 범위"><option value="0">일정 및 지정 시간</option><option value="1" ${choice.fixed?'selected':''}>시간 직접 지정</option></select></label>
    ${choice.fixed?`<div class="sm-limit">${timeSelect('from','분석 시작 시간',0)}–${timeSelect('to','분석 종료 시간',1)}</div>`:''}
  </div>`;
}
const rangeText=s=>clock(s.a)+'–'+clock(s.b);
function slotDetail(slot){
  if(!slot)return '';
  const {title,cell}=slot;
  const rows=cell.parts.map(s=>`<li>
    <button type="button" data-sm="open" value="${s.day.num}" aria-label="${label(s.day)} 근무표 보기">${label(s.day)} ↗</button>
    <b>${rangeText(s)}</b>
    <strong class="${s.count<s.required?'sm-short':''}">${s.count} / ${s.required}명${s.count<s.required?' · '+(s.required-s.count)+'명 부족':''}</strong>
    <span>${s.names.map(esc).join(' · ')||'배치 없음'}</span>${recommendButton(s.day,s)}</li>`).join('');
  return `<h4>${title} · ${clock(cell.hour*60)}–${clock((cell.hour+1)*60)} 배치 상세 · 배치 / 기준</h4><ul>${rows}</ul>`;
}
function staffHeat(report){
  const {hours,rows}=heatRows(report,choice.byWeekday,choice.lowOnly);
  const slots=new Map();
  model.slots=slots;
  let firstLow;
  const grid=rows.map(row=>{
    const cells=row.cells.map(cell=>{
      if(!cell)return '<td class="sm-off">–</td>';
      const {hour,min,max}=cell;
      const key=row.key+'-'+hour;
      const amount=min===max?min:min+'–'+max;
      const low=cell.margin<0;
      const tone=min===0?'zero':low?'low':cell.margin===0?'met':cell.margin===1?'plus':'high';
      const title=row.title+' '+clock(hour*60)+'–'+clock((hour+1)*60)+' · '+amount+'명'+(low?' · 인원 부족':'');
      if(low&&!firstLow)firstLow=key;
      slots.set(key,{title:row.title,cell});
      return `<td><button type="button" data-sm="slot" class="sm-h-${tone}" value="${key}" aria-label="${title}" title="${title}">${amount}</button></td>`;
    }).join('');
    return `<tr><th scope="row">${row.title}</th>${cells}</tr>`;
  }).join('');
  if(!slots.has(choice.slot))choice.slot=firstLow||slots.keys().next().value;
  const controls=group('byWeekday',[['0','날짜별'],['1','요일별']],'히트맵 행 기준')+
    `<button type="button" data-sm="lowOnly" value="${choice.lowOnly?0:1}" aria-pressed="${!!choice.lowOnly}">부족한 날만</button>`;
  const key=[['zero','0명'],['low','부족'],['met','기준 충족'],['plus','1명 초과'],['high','2명 이상 초과']];
  const legend=key.filter(([tone])=>tone!=='low'||choice.minimum>1||overrides().some(r=>r.minimum>1)).map(([tone,text])=>`<span><i class="sm-h-${tone}"></i>${text}</span>`).join('');
  return `<section class="sm-staff-heat">
    <div class="sm-line"><div class="sm-heat-controls">${controls}</div><div class="sm-heat-key">${legend}</div></div>
    <p>숫자는 한 시간 동안 동시에 근무하는 인원의 최솟값과 최댓값입니다. ${choice.byWeekday?'같은 요일의 여러 날짜를 합쳐 범위를 표시합니다. ':''}잠시라도 인원이 부족하면 붉은색으로 표시합니다. 칸을 눌러 시간과 근무자를 확인하세요.</p>
    ${grid?`<div class="sm-hour-scroll"><table aria-label="시간대별 동시 근무 인원">
      <thead><tr><th scope="col">${choice.byWeekday?'요일':'날짜'}</th>${hours.map(h=>`<th scope="col">${pad(h)}시</th>`).join('')}</tr></thead>
      <tbody>${grid}</tbody></table></div>
      <p class="sm-swipe" hidden>좌우로 스크롤하면 다른 시간대도 볼 수 있습니다.</p>
      <div class="sm-hour-detail" aria-live="polite">${slotDetail(slots.get(choice.slot))}</div>`:empty('최소 근무 인원에 못 미치는 날이 없습니다.')}
    </section>`;
}
function staffing(report){
  const {active,low,week,shortMinutes}=report;
  const title=heading('시간대별 근무 인원',model.scope?'현재 필터에 해당하는 근무자만 집계합니다. 전체 배치는 필터를 초기화해 확인하세요.':'첫 출근부터 마지막 퇴근까지와 별도로 지정한 시간대를 분석합니다.',staffingControls())+ruleSummary();
  if(!active.length)return title+empty('선택한 조건에 시간 지정 근무가 없습니다.');
  const max=Math.max(1,...week.map(w=>w.average));
  const bars=week.map(w=>`<div class="sm-col ${w.low?'sm-low':''}">
    <strong>${w.count?Number(w.average.toFixed(1)):'–'}</strong>
    <div style="height:${w.average/max*120}px"></div>
    <b>${w.label}</b><small>${w.count?w.low+'일':'–'}</small></div>`).join('');
  const days=low.map(d=>`<li><b>${label(d)}</b><span>${d.shortages.map(s=>`<span>${rangeText(s)} <strong>${s.count} / ${s.required}명</strong>${recommendButton(d,s)}</span>`).join('')}</span>${openDate(d)}</li>`).join('');
  return title+`<div class="sm-deficit ${low.length?'':'sm-sufficient'}" role="status">
    <b>인원 부족</b><span>${active.length}일 중 <strong>${low.length}일</strong></span><strong>총 ${duration(shortMinutes)}</strong>
    <small>분석 범위 밖 ${model.days.length-active.length}일 제외</small></div>`+
    staffHeat(report)+`<div class="sm-coverage"><div>
    <h4>요일별 일평균 근무자 수 (명)</h4><div class="sm-cols">${bars}</div>
    <p>막대는 하루에 배치된 전체 근무자 수의 평균입니다. 아래 숫자는 최소 인원에 못 미친 날의 수입니다.</p>
    </div><div><h4>인원 부족 날짜와 시간 · ${low.length}일</h4>
    ${low.length?`<ul>${days}</ul>`:empty('모든 분석 시간대에 기준 인원이 배치되었습니다.')}</div></div>
    <p class="sm-meta">상주 배치 ${model.summary.residentDays}일 · 야간/마감 ${model.summary.nightCount}건 · 주간 최대 ${duration(Math.round(model.summary.weeklyPeak*60))} ${esc(model.summary.weeklyPeakWorker)}</p>`;
}
window.DeskScheduleInsights={render,loading,reset,reloadRules,refreshAttendance,reloadAttendance};
})();
