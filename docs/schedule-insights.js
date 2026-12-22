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
function coverage(days,minimum,windowStart=null,windowEnd=null){
  const active=days.filter(d=>d.staff.size).map(d=>{
    const events=new Map();
    function event(t){
      if(!events.has(t))events.set(t,{enter:[],leave:[]});
      return events.get(t);
    }
    for(const [name,entry] of d.staff)for(const [a,b] of entry.slots){
      event(a).enter.push(name);
      event(b).leave.push(name);
    }
    const start=windowStart??Math.min(...events.keys());
    const end=windowEnd??Math.max(...events.keys());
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
      const count=present.size;
      spans.push({a,b,count,names:[...present]});
      if(count<minimum){
        shortMinutes+=b-a;
        const last=shortages.at(-1);
        if(last&&last.b===a&&last.count===count)last.b=b;
        else shortages.push({a,b,count});
      }
    }
    return {...d,start,end,spans,shortages,shortMinutes};
  });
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
      return {hour,parts,min:Math.min(...counts),max:Math.max(...counts)};
    });
    return {title:g.title,key:g.key,cells};
  });
  return {hours,rows};
}
if(typeof document==='undefined' && typeof module==='object' && module.exports){
  module.exports={monthData,compare,pairTable,coverage,heatRows,ranks,merge,intersect};
  return;
}

const esc = value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const label = d=>d.num+'일 ('+weekdays[d.weekday]+')';
const panel = name=>document.querySelector('[data-desk-view-panel="'+name+'"]');
const empty=text=>`<p class="sm-empty">${text}</p>`;
const viewNames=['pattern','ranking','staffing'];
const defaults=()=>({people:[],selection:'auto',day:0,weekday:-1,metric:'minutes',minimum:2,byWeekday:0,lowOnly:0,fixed:0,from:540,to:1350,slot:null});
let choice=defaults(), model, previous='', initialized=false;
let heatResize;
function reset(){choice=defaults();previous='';}
function mark(view){
  const analysis=viewNames.includes(view);
  document.querySelector('.sm-tools').hidden=analysis;
  document.querySelectorAll('.sm-card').forEach(b=>{
    b.setAttribute('aria-pressed',String(b.id==='smHome'?!analysis:b.dataset.deskView===view));
  });
}
function loading(view){
  heatResize?.disconnect();
  previous='';
  model=null;
  mark(view);
  for(const el of document.querySelectorAll('.sm-card strong,.sm-card small'))el.textContent=el.tagName==='SMALL'?'불러오는 중':'—';
  for(const id of viewNames)panel(id).innerHTML=empty('근무표를 불러오고 있습니다.');
}
function card(id,value,sub){
  document.getElementById('deskKpi'+id).textContent=value;
  document.getElementById('deskKpi'+id+'Sub').textContent=sub;
}
function render(state,visible,peers,summary){
  const {currentMonth:month,view,workerFilter,workerSearch,toneFilter}=state;
  mark(view);
  const data=rows=>rows.map(r=>[r.worker,r.date,r.start,r.end,r.resident,r.unavailable]);
  const signature=JSON.stringify([month,view,workerFilter,workerSearch,toneFilter,data(visible),data(peers),summary.nightCount]);
  if(previous===signature)return;
  if(!initialized){
    for(const id of viewNames){
      panel(id).addEventListener('change',handle);
      panel(id).addEventListener('click',handle);
    }
    initialized=true;
  }
  if(model?.month!==month){choice.day=0;choice.slot=null;}
  const filters=JSON.stringify([workerFilter,workerSearch,toneFilter]);
  if(model && model.filters!==filters){choice.selection='auto';choice.day=0;}
  const days=monthData(month,visible);
  const team=monthData(month,peers);
  const names=ranks(days).map(r=>r.name);
  const others=ranks(team).map(r=>r.name);
  const filtered=!!(workerFilter||(workerSearch||'').trim());
  model={month,view,summary,days,team,names,others,filtered,filters,scope:[workerFilter,workerSearch,toneFilter&&document.getElementById('deskToneFilter').selectedOptions[0]?.textContent].filter(Boolean).join(' · ')};
  draw();
  previous=signature;
}
function handle(event){
  const item=event.target.closest('[data-sm]');
  if(!item||!model||event.type!==(item.tagName==='SELECT'?'change':'click'))return;
  const key=item.dataset.sm;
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
  const report=coverage(days,choice.minimum,choice.fixed?choice.from:null,choice.fixed?choice.to:null);
  const all=ranks(days);
  card('ShiftCount',summary.shiftCount+'건', names.length+'명 · '+report.active.length+'일 배치');
  card('Together',result?result.percent+'%':'—',result?(people.length===2?people.join(' · '):people.length+'명 전원')+' 겹침률':'2명 이상 선택');
  card('MonthlyHours',duration(sum(all,'minutes')), '시간 · 일수 · 횟수');
  card('Staffing',report.active.length?report.low.length+'일':'—', (model.filtered?'필터 내 ':'')+choice.minimum+'명 미만 시간 발생일');
  heatResize?.disconnect();
  if(!viewNames.includes(view))return;
  const target=panel(view);
  const animate=change!=='day';
  target.classList.toggle('sm-still',!animate);
  target.innerHTML=(view==='pattern'?pattern(result):view==='ranking'?ranking():staffing(report))+
    `<p class="sm-foot">근무표의 예정 시간을 분 단위로 계산합니다. 상주·근무 불가·시간 미입력 일정은 제외하고, 같은 사람의 중복 시간은 한 번만 셉니다.</p>`;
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
const palette=['#3069e4','#8657cd','#d57515','#c3447e','#167f9d','#596985','#924557','#6f8030'];
const colorOf=name=>palette[model.others.indexOf(name)%palette.length];
function roster(){
  const {others,team}=model;
  const people=choice.people;
  const buttons=others.map(name=>{
    const days=team.filter(d=>d.staff.has(name)).length;
    return `<button type="button" data-sm="person" value="${esc(name)}" aria-pressed="${people.includes(name)}" style="--color:${colorOf(name)}">
      <i aria-hidden="true"></i>${esc(name)} <small>${days}일</small></button>`;
  }).join('');
  return heading('근무 시간 비교',model.filtered?'상단 검색·근무자 필터로 첫 조합을 정합니다. 아래에서 다른 조합도 선택할 수 있습니다.':'이름을 눌러 함께 근무하는 요일과 시간을 비교하세요.',
    `<div class="sm-actions"><b aria-live="polite">${people.length}명 선택</b><button type="button" data-sm="everyone">전체 선택</button><button type="button" data-sm="clear">선택 해제</button></div>`)+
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
      const level=percent===0?0:Math.ceil(percent/20);
      return `<td><button type="button" class="sm-level-${level}" data-sm="pair" value="${i}-${j}"
        title="${description}" aria-label="${description} 두 명 비교" aria-pressed="${active}">${percent}%</button></td>`;
    }).join('');
    return `<tr><th scope="row">${esc(name)}</th>${cells}</tr>`;
  }).join('');
  return `<div class="sm-matrix">
    <div class="sm-line"><h4>전체 근무자 간 겹침률</h4><div class="sm-key" aria-hidden="true">0%${[0,1,2,3,4,5].map(n=>`<i class="sm-level-${n}"></i>`).join('')}100%</div></div>
    <p>전체 ${others.length}명 · 시간대 필터만 적용됩니다. 숫자를 눌러 두 사람을 비교하세요.</p>
    <div class="sm-table-wrap"><table aria-label="두 사람씩 비교한 월간 근무 겹침률">
    <thead><tr><th scope="col">근무자</th>${others.map(name=>`<th scope="col">${esc(name)}</th>`).join('')}</tr></thead>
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
    const marks=people.map((name,i)=>`<i style="background:${d.shifts[i].length?colorOf(name):'#e3e9f3'}"></i>`).join('');
    return `<button type="button" class="sm-day ${d.minutes?'shared':''}" data-sm="day" value="${d.num}"
      ${d.num===1?'style="grid-column:'+(d.weekday+1)+'"':''} ${d.union?'':'disabled'}
      aria-label="${label(d)} ${detail}" title="${detail}" aria-pressed="${d===selected}">
      <span>${d.num}</span><small>${d.minutes?clock(d.minutes):''}</small>
      <span class="sm-marks" aria-hidden="true">${d.union?marks:''}</span></button>`;
  }).join('');
  return start+`<div class="sm-pattern sm-dates">
    <div class="sm-month">
      <div class="sm-legend"><h4>날짜별 근무</h4>${people.map(n=>`<span style="--color:${colorOf(n)}">${esc(n)}</span>`).join('')}<span>전원 겹친 시간 (시·분)</span></div>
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
function staffingControls(){
  function timeSelect(key,title,offset){
    const options=Array.from({length:48},(_,i)=>{
      const m=(i+offset)*30;
      return `<option value="${m}" ${choice[key]===m?'selected':''}>${clock(m)}</option>`;
    });
    return `<select data-sm="${key}" aria-label="${title}">${options.join('')}</select>`;
  }
  return `<div class="sm-staff-controls">
    <label class="sm-limit">최소 근무 인원<select data-sm="minimum" aria-label="최소 근무 인원">${Array.from({length:Math.max(10,model.names.length)},(_,i)=>i+1).map(n=>`<option value="${n}" ${n===choice.minimum?'selected':''}>${n}명</option>`).join('')}</select></label>
    <label class="sm-limit">분석 범위<select data-sm="fixed" aria-label="분석 범위"><option value="0">첫 출근부터 마지막 퇴근</option><option value="1" ${choice.fixed?'selected':''}>시간 직접 지정</option></select></label>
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
    <strong class="${s.count<choice.minimum?'sm-short':''}">${s.count}명${s.count<choice.minimum?' · '+(choice.minimum-s.count)+'명 부족':''}</strong>
    <span>${s.names.map(esc).join(' · ')||'배치 없음'}</span></li>`).join('');
  return `<h4>${title} · ${clock(cell.hour*60)}–${clock((cell.hour+1)*60)} 배치 상세</h4><ul>${rows}</ul>`;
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
      const low=min<choice.minimum;
      const tone=min===0?'zero':low?'low':min===choice.minimum?'met':min===choice.minimum+1?'plus':'high';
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
  const legend=key.filter(([tone])=>tone!=='low'||choice.minimum>1).map(([tone,text])=>`<span><i class="sm-h-${tone}"></i>${text}</span>`).join('');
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
  const title=heading('시간대별 근무 인원',model.scope?'현재 필터에 해당하는 근무자만 집계합니다. 전체 배치는 필터를 초기화해 확인하세요.':'일정이 있는 날만 분석합니다. 교대 사이의 빈 시간은 0명으로 계산합니다.',staffingControls());
  if(!active.length)return title+empty('선택한 조건에 시간 지정 근무가 없습니다.');
  const max=Math.max(...week.map(w=>w.average));
  const bars=week.map(w=>`<div class="sm-col ${w.low?'sm-low':''}">
    <strong>${w.count?Number(w.average.toFixed(1)):'–'}</strong>
    <div style="height:${w.average/max*120}px"></div>
    <b>${w.label}</b><small>${w.count?w.low+'일':'–'}</small></div>`).join('');
  const days=low.map(d=>`<li><b>${label(d)}</b><span>${d.shortages.map(s=>`<span>${rangeText(s)} <strong>${s.count}명</strong></span>`).join('')}</span>${openDate(d)}</li>`).join('');
  return title+`<div class="sm-deficit ${low.length?'':'sm-sufficient'}" role="status">
    <b>${choice.minimum}명 미만</b><span>${active.length}일 중 <strong>${low.length}일</strong></span><strong>총 ${duration(shortMinutes)}</strong>
    <small>일정 없는 ${model.days.length-active.length}일 제외</small></div>`+
    staffHeat(report)+`<div class="sm-coverage"><div>
    <h4>요일별 일평균 근무자 수 (명)</h4><div class="sm-cols">${bars}</div>
    <p>막대는 하루에 배치된 전체 근무자 수의 평균입니다. 아래 숫자는 최소 인원에 못 미친 날의 수입니다.</p>
    </div><div><h4>인원 부족 날짜와 시간 · ${low.length}일</h4>
    ${low.length?`<ul>${days}</ul>`:empty('모든 분석 시간대에 기준 인원이 배치되었습니다.')}</div></div>
    <p class="sm-meta">상주 배치 ${model.summary.residentDays}일 · 야간/마감 ${model.summary.nightCount}건 · 주간 최대 ${Number(model.summary.weeklyPeak.toFixed(1))}시간 ${esc(model.summary.weeklyPeakWorker)}</p>`;
}
window.DeskScheduleInsights={render,loading,reset};
})();
