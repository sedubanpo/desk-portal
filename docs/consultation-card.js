// Local print drafts only. Use the same read permissions and data sources as the intranet.
(() => {
'use strict';
const panel=document.querySelector('[data-desk-panel="consultationCard"]');
const intakeBase='https://asia-northeast3-fir-lms-prod.cloudfunctions.net/studentIntakeApi/v1/inquiries';
const clean=value=>String(value??'').trim();
const key=value=>clean(value).normalize('NFC').replace(/\s/g,'').toLowerCase();
function phone(value){
  return clean(value).replace(/^(01\d)(\d{3,4})(\d{4})$/,'$1-$2-$3');
}
function day(value){
  if(!value)return '';
  if(typeof value.toDate==='function')value=value.toDate();
  if(typeof value==='string'&&/^\d{4}-\d\d-\d\d$/.test(value))return value;
  const d=new Date(value);
  return Number.isNaN(d.getTime())?'':new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(d);
}
function resident(doc){
  const r=doc.data(), status=clean(r.status||(r.active===false||r.isActive===false?'PAUSED':'ACTIVE')).toUpperCase();
  if(r.isAlias||r.mergedInto||r.identityStatus==='ALIAS'||r.graduation?.hidden||!['ACTIVE','RETURNED','등록','재원','복귀'].includes(status))return null;
  const mother=phone(r.motherContact||r.motherPhone),father=phone(r.fatherContact||r.fatherPhone);
  const subject=r.subjects||r.subject;
  return {id:doc.id,name:clean(r.name||r.studentName),school:clean(r.school||r.schoolName),grade:clean(r.gradeLabel||r.grade),
    studentPhone:phone(r.studentContact||r.studentPhone||r.phone),guardian:mother||father||phone(r.guardianPhone),
    otherPhone:(mother&&father&&mother!==father)?father:phone(r.homePhone),address:clean(r.address),
    start:day(r.firstAttendanceDate||r.firstAttendedAt||r.registeredAt),status:status==='RETURNED'||status==='복귀'?'복귀':'재원',
    subject:Array.isArray(subject)?subject.filter(v=>typeof v==='string').join(', '):typeof subject==='string'?subject:''};
}
async function lookupStudents(db,name){
  // Bound both indexed name queries. Do not copy the full student directory to the form.
  const result=await Promise.all(['name','studentName'].map(field=>db.collection('students').orderBy(field)
    .startAt(name).endAt(name+'\uf8ff').limit(25).get({source:'server'})));
  const people=new Map();
  for(const doc of result.flatMap(s=>s.docs)){
    const row=resident(doc);
    if(row&&row.name&&key(row.name).startsWith(key(name)))people.set(row.id,row);
  }
  return {rows:[...people.values()],more:result.some(s=>s.size===25)};
}
async function intake(user,path,signal){
  const token=await user.getIdToken();
  signal.throwIfAborted();
  const res=await fetch(intakeBase+path,{headers:{Authorization:'Bearer '+token},signal,cache:'no-store',redirect:'error'});
  if(!res.ok)throw Object.assign(Error('inquiry'),{status:res.status});
  return res.json();
}
async function lookupInquiries(user,name,signal){
  const result=await intake(user,'?query='+encodeURIComponent(name),signal);
  if(!Array.isArray(result.inquiries))throw Error('inquiry list');
  const rows=result.inquiries.filter(r=>!r.deletion?.status&&r.id&&r.name&&key(r.name).includes(key(name))).map(r=>({
    id:r.id,name:clean(r.name),school:clean(r.school),grade:clean(r.grade),guardian:phone(r.guardianPhone),
    registered:r.registered?'등록':'',channel:clean(r.channel),received:day(r.receivedAt||r.createdAt)
  }));
  return {rows,more:!!(result.incomplete||result.nextCursor)};
}
async function inquiryDetails(user,row,signal){
  const report=await intake(user,'/'+encodeURIComponent(row.id)+'/report',signal);
  if(report.id!==row.id||!report.complete||!Array.isArray(report.fields))throw Error('report');
  const fields=new Map(report.fields.map(f=>[key(f.label),clean(f.value)]));
  const read=(...labels)=>labels.map(l=>fields.get(key(l))).find(Boolean)||'';
  if(read('이름')&&key(read('이름'))!==key(row.name))throw Error('changed');
  return {school:row.school||read('학교'),grade:row.grade||read('학년'),studentPhone:phone(read('학생 전화번호','학생 연락처')),
    guardian:phone(read('학부모 전화번호','보호자 연락처'))||row.guardian,otherPhone:phone(read('집 전화','자택 전화')),
    subject:read('수강 희망 과목','희망 과목'),kind:read('상담 유형'),address:read('주소'),
    channel:read('에스학원 알게 된 경로는?','등록 경로')||row.channel,special:read('특이사항','문의 내용'),
    requested:read('상담 희망 날짜'),start:read('등원예정일','등원 희망일')};
}

const fields={
  name:'학생명',registered:'등록 완료',school:'학교',grade:'학년',studentPhone:'학생 연락처',guardian:'보호자 연락처',otherPhone:'추가 연락처',
  address:'주소',date:'상담일',counselor:'상담자',kind:'상담 유형',status:'재원 여부',subject:'수강 과목',
  start:'첫 등원일',teacher:'담당 강사',assigned:'반 배정',requested:'상담 희망일',testDay:'응시일',test:'응시 과목',score:'테스트 결과',
  notes:'상담 내용',special:'특이사항',goal:'희망 학교',favorite:'좋아하는 과목',difficult:'어려워하는 과목',
  math:'수학 선행',science:'과학 선행',other:'타 학원 수강 · 영재원 이수',channel:'등록 경로',plan:'후속 지도 계획',next:'다음 상담일'
};
const channels=['전단지','홈페이지','학원설명회','지인','기타'];
const multiline=new Set(['notes','special','plan']);
let mode='student',user,active=false,frame,observer,timer,request,ready=false,revision=0,zoom=false;
let drafts={},draft;
const $=s=>panel.querySelector(s);
const input=k=>panel.querySelector('[data-field="'+k+'"]');
const walk=()=>mode==='walk';
const enrolled=()=>mode==='student';
const label=k=>!enrolled()&&k==='start'?'등원 예정일':!enrolled()&&k==='subject'?'희망 과목':fields[k];
function groups(){
  return [
    ['학생 정보',['school','grade','guardian','studentPhone','otherPhone','status','address',...(enrolled()?[]:['registered'])]],
    [enrolled()?'수강 · 상담 정보':'입학 상담 · 레벨 테스트',enrolled()?['date','counselor','kind','teacher','subject','start','assigned','next']:
      ['date','counselor','kind','requested','subject','start','testDay','test','score','assigned']],
    ['상담 기록',['notes','special',...(enrolled()?['plan']:[])]],
    ['학습 현황',['goal','favorite','difficult','math','science','other',...(!enrolled()?['channel']:[])]]
  ];
}
function field(k){
  const attrs='data-field="'+k+'" autocomplete="off"';
  if(k==='registered')return '<label class="cc-wide cc-registered"><input type="checkbox" '+attrs+'>'+label(k)+'</label>';
  const wide=multiline.has(k)||['address','other','channel','goal'].includes(k);
  return '<label class="'+(wide?'cc-wide':'')+'"><span>'+label(k)+'</span>'+
    (multiline.has(k)?'<textarea '+attrs+' rows="'+(k==='notes'?6:3)+'"></textarea>':
      '<input type="text" '+attrs+(k==='channel'?' list="ccChannel"':'')+
      (['date','start','testDay','requested','next'].includes(k)?' placeholder="YYYY-MM-DD"':'')+'>')+'</label>';
}
function status(message,tone=''){
  const el=$('.cc-message');
  draft.message=el.textContent=message;
  draft.tone=el.dataset.tone=tone;
}
function hint(){
  return walk()?'신규문의 조회 없이 직접 입력합니다. 빈 양식도 인쇄할 수 있습니다.':
    (enrolled()?'학생 관리에서 재원생을':'신규문의 관리에서 접수 내역을')+' 찾습니다.';
}
function cancel(){
  ++revision;
  clearTimeout(timer);
  request?.abort();
  request=null;
  if($('.cc-results'))$('.cc-results').replaceChildren();
}
function startRequest(){
  cancel();
  const current=revision, controller=request=new AbortController();
  const timeout=setTimeout(()=>{
    if(valid()){
      cancel();
      status('조회 시간이 길어지고 있습니다. 다시 검색해 주세요.','warn');
    }
  },30000);
  const valid=()=>active&&revision===current&&user===state.firebaseUser&&!walk();
  controller.signal.addEventListener('abort',()=>clearTimeout(timeout),{once:true});
  return {signal:controller.signal,valid,done:()=>{
    clearTimeout(timeout);
    if(request===controller)request=null;
  }};
}
function setInput(k,v){
  const el=input(k);
  if(!el)return;
  if(el.type==='checkbox')el.checked=!!v;
  else el.value=v;
}
function dropLinkedValues(){
  for(const k of draft.linked){
    delete draft.values[k];
    setInput(k,'');
  }
  draft.linked.clear();
  draft.matched=false;
}
function fill(data){
  for(const [k,v] of Object.entries(data)){
    const el=input(k);
    if(!el||!v||k==='name'||(draft.values[k]&&!draft.linked.has(k)))continue;
    draft.values[k]=v;
    setInput(k,v);
    draft.linked.add(k);
  }
  paint();
}
async function choose(row){
  cancel();
  if(draft.matched&&draft.matched!==row.id){
    draft=drafts[mode]=fresh();
    for(const el of panel.querySelectorAll('[data-field]'))setInput(el.dataset.field,draft.values[el.dataset.field]||'');
  }
  dropLinkedValues();
  input('name').value=draft.values.name=row.name;
  draft.matched=row.id;
  fill(row);
  const info=[row.name,row.school,row.received&&row.received+' 접수'].filter(Boolean).join(' · ');
  if(enrolled()){status(info+' · 학생 정보 입력 완료','ok');return;}
  status(info+' · 상세 정보 조회 중…');
  const task=startRequest();
  try{
    const details=await inquiryDetails(user,row,task.signal);
    if(!task.valid())return;
    fill(details);
    status(info+' · 문의 정보 입력 완료','ok');
  }catch{
    if(task.valid())status('기본 정보만 입력했습니다. 상세 내용을 확인하거나 다시 검색해 주세요.','warn');
  }finally{task.done();}
}
async function search(){
  const name=clean(input('name').value);
  if(!active||!name||walk()||user!==state.firebaseUser)return;
  status('조회 중…');
  const task=startRequest();
  try{
    const {rows,more}=await (enrolled()?lookupStudents(state.firebaseFirestore,name):lookupInquiries(user,name,task.signal));
    if(!task.valid())return;
    const exact=rows.filter(r=>key(r.name)===key(name));
    const similar=rows.filter(r=>key(r.name).startsWith(key(name))&&/^[a-z]$/.test(key(r.name).slice(key(name).length)));
    if(exact.length===1&&!more&&!similar.length){await choose(exact[0]);return;}
    if(!rows.length&&!more){status(enrolled()?'일치하는 재원생이 없습니다. 학생명을 확인해 주세요.':'일치하는 문의가 없습니다. 직접 입력하려면 워크인을 선택하세요.','warn');return;}
    status(more?'일부 결과만 표시합니다. 이름을 더 입력하거나 목록에서 선택하세요.':'학교와 연락처를 확인한 후 선택하세요.');
    const results=$('.cc-results');
    for(const row of rows){
      const button=document.createElement('button');
      button.type='button';
      const grade=/^\d$/.test(row.grade)?row.grade+'학년':row.grade;
      button.textContent=[row.name,row.school,grade,row.received&&row.received+' 접수',row.guardian&&'보호자 끝 '+row.guardian.replace(/\D/g,'').slice(-4)].filter(Boolean).join(' · ');
      button.addEventListener('click',()=>{choose(row);input('school').focus({preventScroll:true});});
      results.append(button);
    }
  }catch(err){
    if(task.valid())status(err.status===403||err.code==='permission-denied'?'조회 권한이 없습니다. 계정 권한을 확인해 주세요.':
      err.status===401?'로그인이 만료되었습니다. 다시 로그인해 주세요.':'조회하지 못했습니다. 잠시 후 다시 검색해 주세요.','warn');
  }finally{task.done();}
}

// Build only the structural markup here. User and intranet values go through textContent.
function sheet(){
  if(!ready)return;
  const doc=frame.contentDocument;
  const cell=(k,w=2,title=label(k))=>'<div class="cell w'+w+(multiline.has(k)?' writing '+k:'')+'"><strong>'+title+'</strong><span data-out="'+k+'"></span></div>';
  const section=(n,title,body,extra='')=>'<h2><b>0'+n+'</b>'+title+extra+'</h2><section>'+body+'</section>';
  const title=enrolled()?'재원생 상담카드':'입학상담카드';
  doc.title=title;
  doc.body.className=enrolled()?'student':'inquiry';
  doc.body.innerHTML='<header><div class="brand"><img alt="" src="./s-academy-logo.png" width="54" height="54"><div><span>에스학원 · 반포관</span><h1>'+title+'</h1></div></div>'+
    '<div class="meta"><b>상담일</b><span data-out="date"></span><b>상담자</b><span data-out="counselor"></span></div></header>'+
    section(1,'학생 정보',cell('name')+cell('school')+cell('grade')+cell('guardian')+cell('studentPhone')+cell('otherPhone')+cell('status')+cell('address',4),
      enrolled()?'':'<span class="option register"><span class="box" data-register></span>등록</span>')+
    section(2,groups()[1][0],(enrolled()?cell('kind')+cell('teacher')+cell('start')+cell('subject')+cell('assigned')+cell('next'):
      cell('kind')+cell('requested')+cell('start')+cell('subject')+cell('testDay')+cell('test')+cell('score',3)+cell('assigned',3))+
      cell('notes',6)+cell('special',6))+
    section(3,'학습 현황',cell('goal',6)+cell('favorite',3)+cell('difficult',3)+cell('math',3)+cell('science',3)+cell('other',6,'타 학원 · 영재원'))+
    (enrolled()?section(4,'후속 상담',cell('plan',6)):section(4,'학원 등록 경로','<div class="options">'+
      channels.map(c=>'<span class="option"><span class="box" data-check="'+c+'"></span>'+c+(c==='지인'?' (　　　　　　　 )':'')+'</span>').join('')+
      '</div>'+cell('channel',6,'상세 경로'))) +
    '<footer><b>에스학원 반포관</b><span>상담용 · 개인정보가 포함된 문서입니다. 사용 후 안전하게 보관해 주세요.</span></footer>';
  paint();
}
function paint(){
  if(!ready||!active)return;
  const doc=frame.contentDocument;
  const long=[];
  for(const el of doc.querySelectorAll('[data-out]')){
    const k=el.dataset.out;
    const value=draft.values[k]||'';
    el.textContent=value;
    el.parentElement.classList.toggle('filled',!!value);
    el.style.fontSize='';
    const over=()=>el.scrollHeight>el.clientHeight+1||el.scrollWidth>el.clientWidth+1;
    if(value&&over()){
      el.style.fontSize='9pt';
      if(over())long.push(label(k));
    }
  }
  const registration=doc.querySelector('[data-register]');
  if(registration)registration.textContent=draft.values.registered?'✓':'';
  for(const el of doc.querySelectorAll('[data-check]'))el.textContent=clean(draft.values.channel).includes(el.dataset.check)?'✓':'';
  const warning=$('.cc-warning');
  warning.textContent=long.length?long.join(', ')+' 내용이 인쇄 칸을 넘습니다. 내용을 줄여 주세요.':'';
  $('.cc-print').disabled=!!long.length;
}
function fit(){
  if(!active||!frame)return;
  const scale=zoom?1:Math.min(1,$('.cc-paper').clientWidth/frame.offsetWidth);
  frame.style.transform='scale('+scale+')';
  $('.cc-page').style.width=frame.offsetWidth*scale+'px';
  $('.cc-page').style.height=frame.offsetHeight*scale+'px';
}
function fresh(){
  return {values:walk()?{}:{date:day(new Date())},linked:new Set(),matched:false};
}
function edit(next){
  cancel();
  mode=next;
  draft=drafts[mode]??=fresh();
  $('.cc-editor').innerHTML='<div class="cc-types" role="group" aria-label="상담카드 유형">'+
    '<button type="button" data-mode="student" aria-pressed="'+enrolled()+'">재원생</button>'+
    '<button type="button" data-mode="inquiry" aria-pressed="'+!enrolled()+'">신규문의</button></div>'+
    '<div class="cc-find"><label for="ccName">학생명</label><div class="cc-row">'+
    '<div class="cc-lookup"><input type="text" id="ccName" data-field="name" autocomplete="off" placeholder="'+(walk()?'이름 입력':'이름으로 검색')+'">'+
    (walk()?'':'<button type="button" data-action="search" aria-label="학생명 검색"><i data-lucide="search"></i></button>')+'</div>'+
    (enrolled()?'':'<label class="cc-walk"><input type="checkbox" '+(walk()?'checked':'')+'>워크인</label>')+
    '</div><p class="cc-message" role="status"></p><div class="cc-results"></div></div>'+
    groups().map(([title,keys],i)=>'<details'+(i<2?' open':'')+'><summary><span>0'+(i+1)+'</span>'+title+'<i data-lucide="chevron-down"></i></summary><div class="cc-grid">'+keys.map(field).join('')+'</div></details>').join('')+
    '<datalist id="ccChannel">'+channels.map(c=>'<option value="'+c+'"></option>').join('')+'</datalist>';
  for(const [k,v] of Object.entries(draft.values))setInput(k,v);
  status(draft.message||hint(),draft.tone);
  sheet();
  refreshLucideIcons_();
}
function mount(){
  panel.innerHTML=`
    <div class="cc-head">
      <div><h2>상담카드 출력</h2><p>작성한 내용은 이 화면에서만 사용하며 인트라넷에 저장되지 않습니다.</p></div>
      <div class="cc-tools">
        <button type="button" data-action="clear"><i data-lucide="rotate-ccw"></i>초기화</button>
        <button type="button" data-action="preview"><i data-lucide="eye"></i>미리보기</button>
        <button type="button" class="cc-print" data-action="print" disabled><i data-lucide="printer"></i>A4 인쇄</button>
      </div>
    </div>
    <div class="cc-warning" role="alert"></div>
    <div class="cc-layout">
      <div class="cc-editor"></div>
      <div class="cc-preview">
        <div class="cc-bar"><h3>상담일지 미리보기</h3><span>A4 세로 · 1장</span>
          <button type="button" data-action="zoom" aria-pressed="false"><i data-lucide="zoom-in"></i><span>확대</span></button></div>
        <div class="cc-stage"><div class="cc-paper"><div class="cc-page"></div></div></div>
      </div>
    </div>`;
  edit(mode);
  const paper=frame=document.createElement('iframe');
  paper.title='상담카드 인쇄 미리보기';
  paper.addEventListener('load',()=>{
    if(paper!==frame)return;
    if(!paper.contentDocument?.querySelector('style')){
      $('.cc-warning').textContent='인쇄 양식을 불러오지 못했습니다. 새로고침 후 다시 시도해 주세요.';
      return;
    }
    ready=true;
    sheet();
    fit();
  });
  paper.src='./consultation-sheet.html?v=20270102-logo1';
  $('.cc-page').append(paper);
  observer=new ResizeObserver(fit);
  observer.observe($('.cc-paper'));
  fit();
}
function reset(){
  cancel();
  observer?.disconnect();
  panel.replaceChildren();
  frame=user=draft=observer=null;
  mode='student';
  drafts={};
  active=ready=zoom=false;
}
function sync(open){
  if(user&&user!==state.firebaseUser)reset();
  if(!state.cloudApiReady||!state.firebaseUser||!['ADMIN','STAFF','DESK'].includes(state.cloudIdentity?.role)){
    if(user)reset();
    return;
  }
  if(active===open)return;
  active=open;
  if(!open){
    cancel();
    if(draft&&!draft.tone)status(hint());
    return;
  }
  user=state.firebaseUser;
  if(!frame)mount();
  else {fit();paint();}
}
panel.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!active||!button)return;
  const {mode:next,action}=button.dataset;
  if(next&&button.getAttribute('aria-pressed')!=='true')edit(next);
  if(action==='clear'&&confirm('현재 작성 중인 상담카드를 초기화할까요?')){
    delete drafts[mode];
    edit(mode);
    input('name').focus();
  }
  if(action==='search')search();
  if(action==='zoom'){
    zoom=!zoom;
    button.setAttribute('aria-pressed',String(zoom));
    button.innerHTML=zoom?'<i data-lucide="shrink"></i><span>폭 맞춤</span>':'<i data-lucide="zoom-in"></i><span>확대</span>';
    refreshLucideIcons_();
    fit();
  }
  if(action==='preview')$('.cc-preview').scrollIntoView({block:'start'});
  if(action==='print'&&ready&&user===state.firebaseUser){
    paint();
    if(button.disabled)return;
    frame.contentWindow.focus();
    frame.contentWindow.print();
  }
});
panel.addEventListener('change',event=>{
  if(event.target.matches('.cc-walk input')){
    edit(event.target.checked?'walk':'inquiry');
    $('.cc-walk input').focus({preventScroll:true});
  }
});
function nameChanged(composing){
  cancel();
  if(!walk()&&draft.matched){
    // A new student starts a clean record, including previously edited private notes.
    const name=input('name').value;
    draft=drafts[mode]=fresh();
    draft.values.name=name;
    for(const el of panel.querySelectorAll('[data-field]'))setInput(el.dataset.field,draft.values[el.dataset.field]||'');
  }
  status(hint());
  if(!walk()&&!composing&&clean(input('name').value).length>=2)timer=setTimeout(search,350);
}
panel.addEventListener('input',event=>{
  const el=event.target,k=el.dataset.field;
  if(!active||!k)return;
  draft.values[k]=el.type==='checkbox'?(el.checked?'등록':''):el.value;
  draft.linked.delete(k);
  if(k==='name')nameChanged(event.isComposing);
  paint();
});
panel.addEventListener('compositionend',event=>{
  if(event.target===input('name'))nameChanged(false);
});
panel.addEventListener('keydown',event=>{
  if(event.target!==input('name')||event.isComposing||walk())return;
  if(event.key==='Enter'){event.preventDefault();search();}
  if(event.key==='Escape'){cancel();status(hint());}
});
window.DeskConsultation={sync,reset};
})();
