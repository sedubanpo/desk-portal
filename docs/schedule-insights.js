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
function compare(days,left,right){
  // Compare the intersection with the union so the result is symmetric.
  const rows=days.map(d=>{
    const a=d.staff.get(left)?.slots||[], b=d.staff.get(right)?.slots||[];
    const together=intersect(a,b);
    const minutes=total(together);
    return {...d,a,b,together,minutes,union:total(a)+total(b)-minutes};
  });
  const minutes=sum(rows,'minutes'),union=sum(rows,'union');
  return {rows,minutes,union,percent:union?Math.round(minutes*1000/union)/10:0};
}
function coverage(days,minimum){
  const active=days.filter(d=>d.staff.size);
  const low=active.filter(d=>d.staff.size<minimum);
  const week=weekdays.map((label,i)=>{
    const list=active.filter(d=>d.weekday===i);
    const count=list.length;
    return {label,count,low:low.filter(d=>d.weekday===i).length,
      average:count?list.reduce((n,d)=>n+d.staff.size,0)/count:0};
  });
  return {active,low,week};
}
if(typeof document==='undefined' && typeof module==='object' && module.exports){
  module.exports={monthData,compare,coverage,ranks,merge,intersect};
  return;
}

const esc = value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const label = d=>d.num+'일 ('+weekdays[d.weekday]+')';
const panel = name=>document.querySelector('[data-desk-view-panel="'+name+'"]');
const empty=text=>`<p class="sm-empty">${text}</p>`;
const viewNames=['pattern','ranking','staffing'];
const defaults=()=>({left:'',right:'',day:0,weekday:-1,metric:'minutes',minimum:2});
let choice=defaults(), model, previous='', initialized=false;
function reset(){choice=defaults();previous='';}
function mark(view){
  const analysis=viewNames.includes(view);
  document.querySelector('.sm-tools').hidden=analysis;
  document.querySelectorAll('.sm-card').forEach(b=>{
    b.setAttribute('aria-pressed',String(b.id==='smHome'?!analysis:b.dataset.deskView===view));
  });
}
function loading(view){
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
  if(model?.month!==month)choice.day=0;
  if(!choice.manual){choice.left='';choice.right='';}
  const days=monthData(month,visible);
  const team=monthData(month,peers);
  const names=ranks(days).map(r=>r.name);
  const others=ranks(team).map(r=>r.name);
  const filtered=!!(workerFilter||(workerSearch||'').trim());
  model={month,view,summary,days,team,names,others,filtered,scope:[workerFilter,workerSearch,toneFilter&&document.getElementById('deskToneFilter').selectedOptions[0]?.textContent].filter(Boolean).join(' · ')};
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
  if(key==='left'||key==='right'){
    if(key==='left'&&choice.right===item.value)choice.right=choice.left;
    choice.manual=true;
    choice[key]=item.value;
    choice.day=0;
  }else choice[key]=key==='metric'?item.value:Number(item.value);
  draw(key);
  const controls=panel(model.view).querySelectorAll('[data-sm="'+key+'"]');
  [...controls].find(el=>el.value===item.value)?.focus({preventScroll:true});
}
function draw(change){
  const {days,team,summary,view,names,others}=model;
  if(!names.includes(choice.left)){
    choice.left=names[0]||'';
    choice.day=0;
    if(!choice.manual)choice.right='';
  }
  if(!others.includes(choice.right)||choice.left===choice.right){
    choice.right=others.filter(n=>n!==choice.left)
      .map(name=>({name,shared:compare(team,choice.left,name).minutes}))
      .sort((a,b)=>b.shared-a.shared)[0]?.name||'';
    choice.day=0;
  }
  const pair=choice.left&&choice.right?compare(team,choice.left,choice.right):null;
  const report=coverage(days,choice.minimum);
  const all=ranks(days);
  card('ShiftCount',summary.shiftCount+'건', names.length+'명 · '+report.active.length+'일 배치');
  card('Together',pair?pair.percent+'%':'—',pair?choice.left+' · '+choice.right+' 겹침률':'근무자 2명 필요');
  card('MonthlyHours',duration(sum(all,'minutes')), '시간 · 일수 · 횟수');
  card('Staffing',report.active.length?report.low.length+'일':'—', (model.filtered?'필터 내 ':'')+choice.minimum+'명 미만 배치일');
  if(!viewNames.includes(view))return;
  const target=panel(view);
  const animate=change!=='day';
  target.classList.toggle('sm-still',!animate);
  target.innerHTML=(view==='pattern'?pattern(pair):view==='ranking'?ranking():staffing(report))+
    `<p class="sm-foot">근무표의 예정 시간을 분 단위로 계산합니다. 상주·근무 불가·시간 미입력 일정은 제외하고, 같은 사람의 중복 시간은 한 번만 셉니다.</p>`;
  if(pair&&view==='pattern'&&animate)animateRatio(target,pair.percent);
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
function picker(key,names){
  const side=key==='left'?'기준':'비교';
  return `<label class="sm-person ${key}"><span>${side}</span><select aria-label="${side} 근무자" data-sm="${key}">${names.map(n=>`<option ${choice[key]===n?'selected':''} value="${esc(n)}">${esc(n)}</option>`).join('')}</select></label>`;
}
function openDate(d){
  return `<button type="button" class="sm-open" data-sm="open" value="${d.num}" aria-label="${label(d)} 근무표 보기">근무표 보기 ↗</button>`;
}
function pattern(pair){
  const {left,right}=choice;
  const controls=pair?`<div class="sm-pickers">${picker('left',model.names)}<span class="sm-link" aria-hidden="true"><i></i><i></i></span>${picker('right',model.others.filter(n=>n!==left))}</div>`:'';
  const intro=heading('근무 시간 비교',model.filtered?'상단 근무자 필터는 기준 근무자에게만 적용됩니다.':'두 사람을 선택하고 날짜별 근무 구간을 비교하세요.',controls);
  if(!pair)return intro+empty(model.names.length?'같은 시간대 필터에 근무자가 두 명 이상 있어야 비교할 수 있습니다.':'조회 조건에 맞는 근무 시간이 없습니다.');
  const {rows,minutes,union,percent}=pair;
  const shared=rows.filter(d=>d.minutes);
  const selected=rows.find(d=>d.num===choice.day&&d.union)||shared[0]||rows.find(d=>d.union);
  choice.day=selected.num;
  const overlapWeek=weekdays.map((name,i)=>({name,minutes:sum(rows.filter(d=>d.weekday===i),'minutes')}));
  const longest=Math.max(...overlapWeek.map(w=>w.minutes));
  const subtitle=shared.length?'가장 많이 겹치는 요일 · '+overlapWeek.filter(w=>w.minutes===longest).map(w=>w.name).join(' · '):'겹치는 요일 없음';
  const workday=key=>rows.filter(d=>d[key].length).length;
  const cells=rows.map(d=>{
    const detail=[d.a.length?left:'',d.b.length?right:'',d.minutes?'함께 '+duration(d.minutes):''].filter(Boolean).join(' · ');
    return `<button type="button" class="sm-day ${d.minutes?'shared':''}" data-sm="day" value="${d.num}"
      ${d.num===1?'style="grid-column:'+(d.weekday+1)+'"':''} ${d.union?'':'disabled'}
      aria-label="${label(d)} ${esc(detail||'근무 없음')}" title="${esc(detail||'근무 없음')}" aria-pressed="${d===selected}">
      <span>${d.num}</span><small>${d.minutes?clock(d.minutes):''}</small>
      <i class="${d.a.length?'has-a':''}"></i><i class="${d.b.length?'has-b':''}"></i></button>`;
  }).join('');
  return intro+`<div class="sm-pattern">
    <div class="sm-month">
      <div class="sm-legend"><span class="left">${esc(left)} <b>${workday('a')}일</b></span><span class="right">${esc(right)} <b>${workday('b')}일</b></span><span>겹친 시간 (시·분)</span></div>
      <div class="sm-grid">${weekdays.map(day=>'<b>'+day+'</b>').join('')}${cells}</div>
      ${longest?`<div class="sm-weeks"><b>요일별 겹친 시간</b><div>${overlapWeek.map(w=>`<span title="${w.name}요일 ${duration(w.minutes)}"><small>${w.name}</small><i class="sm-rail"><i style="width:${100*w.minutes/longest}%"></i></i><b>${w.minutes?clock(w.minutes):'–'}</b></span>`).join('')}</div></div>`:''}
    </div>
    <div class="sm-detail">
      <div class="sm-ratio">
        <div class="sm-ring" aria-label="근무 겹침률 ${percent}%"><svg viewBox="0 0 110 110" aria-hidden="true"><circle cx="55" cy="55" r="46"/><circle cx="55" cy="55" r="46" pathLength="100" stroke-dasharray="${percent} 100"/></svg><b aria-hidden="true">${percent}%</b><small>겹침률</small></div>
        <div><h4>시간이 겹치는 날 ${shared.length}일</h4><strong>${duration(minutes)}</strong><p>${subtitle}</p></div>
      </div>
      <p class="sm-formula">겹침률 = 함께 근무한 시간 ÷ 한 명 이상 근무한 시간 (${duration(union)})</p>
      ${timeline(selected,left,right)}
    </div>
  </div>`;
}
function timeline(d,left,right){
  const span=[...d.a,...d.b];
  const start=Math.floor(Math.min(...span.map(s=>s[0]))/60)*60;
  const end=Math.ceil(Math.max(...span.map(s=>s[1]))/60)*60;
  const size=end-start;
  function line(slots,name,tone){
    return `<div class="sm-track ${tone}"><div><b>${esc(name)}</b><span>${intervals(slots)||'근무 없음'}</span></div>
      <div class="sm-rail">${slots.map(([a,b])=>`<i style="left:${100*(a-start)/size}%;width:${100*(b-a)/size}%"></i>`).join('')}</div></div>`;
  }
  return `<div class="sm-time"><div class="sm-line"><h4>${label(d)} 근무 시간</h4>${openDate(d)}</div>
    ${line(d.a,left,'left')}${line(d.b,right,'right')}${line(d.together,'함께','both')}
    <div class="sm-scale"><span>${clock(start)}</span><span>${clock((start+end)/2)}</span><span>${clock(end)}</span></div>
    <p aria-live="polite">${d.minutes?'이날 '+duration(d.minutes)+' 함께 근무합니다.':'이날 겹치는 근무 시간이 없습니다.'}</p></div>`;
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
function staffing(report){
  const {active,low,week}=report;
  const title=heading('요일별 인원 배치',model.scope?'현재 필터에 해당하는 인원만 계산합니다. 전체 인원은 필터 초기화 후 확인하세요.':'일정이 있는 날의 근무자 수를 비교합니다. 한 사람이 여러 번 근무해도 한 명으로 셉니다.',
    `<label class="sm-limit">하루 최소 인원<select data-sm="minimum" aria-label="하루 최소 인원">${[1,2,3,4,5,6,7,8,9,10].map(n=>`<option value="${n}" ${n===choice.minimum?'selected':''}>${n}명</option>`).join('')}</select></label>`);
  if(!active.length)return title+empty('선택한 조건에 시간 지정 근무가 없습니다.');
  const max=Math.max(...week.map(w=>w.average));
  const bars=week.map(w=>`<div class="sm-col ${w.low?'sm-low':''}">
    <strong>${w.count?Number(w.average.toFixed(1)):'–'}</strong>
    <div style="height:${w.average/max*120}px"></div>
    <b>${w.label}</b><small>${w.count?w.low+'일':'–'}</small></div>`).join('');
  const days=low.map(d=>`<li><b>${label(d)}</b><strong>${d.staff.size}명</strong>
    <span>${[...d.staff.keys()].map(esc).join(' · ')}</span>${openDate(d)}</li>`).join('');
  return title+`<div class="sm-coverage"><div>
    <h4>일평균 근무자 수 (명)</h4><div class="sm-cols">${bars}</div>
    <p>막대 아래 숫자는 기준 미달 일수입니다. 일정이 없는 ${model.days.length-active.length}일은 계산에서 제외했습니다.</p>
    </div><div><h4>${choice.minimum}명 미만 배치일 · ${low.length}일</h4>
    ${low.length?`<ul>${days}</ul>`:empty('등록된 모든 근무일에 기준 인원이 배치되었습니다.')}</div></div>
    <p class="sm-meta">상주 배치 ${model.summary.residentDays}일 · 야간/마감 ${model.summary.nightCount}건 · 주간 최대 ${Number(model.summary.weeklyPeak.toFixed(1))}시간 ${esc(model.summary.weeklyPeakWorker)}</p>`;
}
window.DeskScheduleInsights={render,loading,reset};
})();
