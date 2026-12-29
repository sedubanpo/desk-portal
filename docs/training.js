(function(){
'use strict';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const priorityIds=['child','harassment','disability'];
const priorityCourse=id=>priorityIds.includes(id);
const requiredPriority=r=>priorityCourse(r.courseId)&&r.applicability==='required';
const outstanding=r=>requiredPriority(r)&&r.status!=='approved';
const needsFollowUp=r=>outstanding(r)&&r.status!=='submitted';
const penaltyNotice='교육을 실시하지 않으면 사업주 또는 기관장에게 과태료가 부과될 수 있습니다.';
const statusNames={missing:'미제출',submitted:'검수 대기',revision:'보완 요청',approved:'검수 완료'};
const targetNames={pending:'대상 확인 필요',required:'교육 대상',exempt:'미대상'};
const icon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M6 3h9l4 4v14H5V3h1zM14 3v5h5M8 12h8M8 16h5"/></svg>';
const field=(name,label,value='',type='text')=>`<label>${esc(label)}<input name="${name}" type="${type}" value="${esc(value)}"></label>`;
const options=(items,value)=>items.map(([v,n])=>`<option value="${esc(v)}" ${v===value?'selected':''}>${esc(n)}</option>`).join('');
const select=(name,label,items,value)=>`<label>${esc(label)}<select name="${name}">${options(items,value)}</select></label>`;
const area=(name,label,value='')=>`<label class="tr-full">${esc(label)}<textarea name="${name}" maxlength="10000">${esc(value)}</textarea></label>`;
const download=(blob,name)=>{const a=document.createElement('a'),url=URL.createObjectURL(blob);a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);};
window.DeskTraining={mount(container,{getToken,initialTarget,base='https://desk-portal-api-furtzykzmq-du.a.run.app'}){
 container._trainingAbort?.abort();const events=new AbortController();container._trainingAbort=events;
 let year=new Intl.DateTimeFormat('en',{year:'numeric',timeZone:'Asia/Seoul'}).format(),data=null,view='records',workerFilter='',workerGroup='staff',statusFilter='',busy=false,editor=null;
 container.classList.add('training-app');
 async function api(path,body,binary=false){const token=await getToken();if(!token)throw Error('로그인 후 다시 시도해 주세요.');const response=await fetch(`${base}/v1/training/${year}${path}`,{signal:events.signal,method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!response.ok){const e=await response.json().catch(()=>({}));throw Error(e.error?.message||'저장하지 못했습니다. 다시 시도해 주세요.');}return binary?response.blob():response.json();}
 const paths={
 settings:'<circle cx="12" cy="12" r="3"/><path d="m9 3 1-2h4l1 2 2 1 3 .2 2 3.5-1.5 2.5v3.6l1.5 2.5-2 3.5-3 .2-2 1-1 2h-4l-1-2-2-1-3-.2-2-3.5 1.5-2.5v-3.6L2 7.7l2-3.5L7 4z"/>',
 chevron:'<path d="m6 9 6 6 6-6"/>',
 reload:'<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7"/>',
 copy:'<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V3H3v12h2"/>',
 book:'<path d="M3 4h7l2 2 2-2h7v16h-7l-2 1-2-1H3zM12 6v15"/>',
 shield:'<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6zM8 12l3 3 5-6"/>',
 heart:'<path d="M20 5c-3-3-6-1-8 1-2-2-5-4-8-1-5 5 3 11 8 15 5-4 13-10 8-15z"/>',
 hands:'<path d="m3 12 5-5 4 2 4-2 5 5-8 8H9l-6-6zM8 7l-3-3-4 6M16 7l3-3 4 6M8 14l4 4M11 11l5 5"/>',
 people:'<circle cx="9" cy="7" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6M18 14a5 5 0 0 1 3 5v2"/>',
 cross:'<path d="M8 3h8v5h5v8h-5v5H8v-5H3V8h5z"/>',
 bus:'<rect x="4" y="3" width="16" height="16" rx="3"/><path d="M4 11h16M8 19v3M16 19v3M8 15h1M15 15h1M8 6h8"/>',
 lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
 wallet:'<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 8h18M16 12h5v5h-5z"/>',
 math:'<rect x="5" y="2" width="14" height="20" rx="2"/><path d="M8 6h8M8 11h2M14 11h2M8 15h2M14 15h2M8 19h2M14 19h2"/>',
 language:'<path d="M3 5h12M9 2v3M5 5c0 6 7 11 10 11M13 5c0 6-7 11-10 11M14 21l4-10 4 10M16 17h4"/>',
 science:'<path d="M9 3h6M10 3v7L4 20h16l-6-10V3M7 15h10"/>',
 globe:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
 badge:'<path d="m12 2 8 5v10l-8 5-8-5V7z"/><path d="m8 12 3 3 5-6"/>',
 briefcase:'<rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V3h8v4M3 12h18M10 12v3h4v-3"/>',
 crown:'<path d="m3 6 5 4 4-7 4 7 5-4-3 12H6zM6 21h12"/>',
 headset:'<path d="M4 14v-3a8 8 0 0 1 16 0v7l-4 3h-4"/><rect x="2" y="11" width="4" height="7" rx="2"/><rect x="18" y="11" width="4" height="7" rx="2"/>'
 };
 const svg=key=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[key]||paths.book}</svg>`;
 const courseTypes={child:['shield','blue'],emergency:['heart','rose'],abuse:['hands','purple'],disability:['people','teal'],harassment:['shield','amber'],safety:['cross','green'],bus:['bus','amber'],privacy:['lock','blue'],pension:['wallet','purple']};
 function courseLabel(c){const [key,color]=courseTypes[c?.id]||['book','green'];return `<span class="tr-course-label tr-tone-${color}">${svg(key)}<span>${esc(c?.name||'교육 과정')}</span></span>`;}
 const groupOf=w=>w.group||(w.role==='INSTRUCTOR'?'instructors':'staff');
 function personLabel(w){w=w||{};const teacher=groupOf(w)==='instructors',subjects=w.subjects||[],subject=subjects.find(s=>/국어|영어|수학|과학|사회/.test(s))||'',position=w.position||'실무자';let key=teacher?(/수학/.test(subject)?'math':/영어/.test(subject)?'language':/과학/.test(subject)?'science':/사회/.test(subject)?'globe':'book'):/원장|대표/.test(position)?'crown':/부장|팀장|실장|과장|대리|주임/.test(position)?'badge':/데스크/.test(position)?'headset':'briefcase';return `<span class="tr-person-label ${teacher?'tr-person-teacher':'tr-person-staff'}" title="${esc(teacher?(subjects.join(' · ')||'과목 미등록')+' 강사':position)}">${(!teacher&&(data.icons||[]).find(a=>a.lookupKey==='staff-position:'+position&&/^https:\/\//.test(a.imageUrl)))?`<img class="tr-rank-icon" src="${esc(data.icons.find(a=>a.lookupKey==='staff-position:'+position).imageUrl)}" alt="${esc(position)} 직급 아이콘">`:svg(key)}<strong>${esc(w.name||'근무자')}</strong><small>${esc(teacher?(subjects.join(' · ')||'과목 미등록'):position)}</small></span>`;}
 const visibleWorkers=()=>data.workers.filter(w=>!data.manager||!['김용찬','안준성','에스에듀'].includes(w.name));
 const groupWorkers=()=>visibleWorkers().filter(w=>!data.manager||groupOf(w)===workerGroup);
 const findCourse=cid=>data.courses.find(c=>c.id===cid);
 const status=(r)=>r.applicability==='exempt'?'미대상':statusNames[r.status||'missing'];
 function rows(filter=statusFilter){const list=[];for(const w of groupWorkers())for(const c of data.courses){const r=data.records.find(r=>r.workerUid===w.uid&&r.courseId===c.id)||{workerUid:w.uid,workerName:w.name,courseId:c.id,applicability:groupOf(w)==='staff'?'required':'pending',status:'missing',version:0};if(groupOf(w)==='staff'&&r.applicability==='pending')r.applicability='required';if(workerFilter&&r.workerUid!==workerFilter)continue;if(filter==='priority' ? !outstanding(r) : filter&&r.status!==filter)continue;list.push(r);}return list;}
 function prioritySummary(list,manager=false){
  const required=list.filter(requiredPriority);
  const waiting=required.filter(r=>r.status==='submitted').length;
  const done=required.filter(r=>r.status==='approved').length;
  const todo=required.length-waiting-done;
  const pending=list.filter(r=>priorityCourse(r.courseId)&&r.applicability==='pending').length;
  const items=[];
  if(required.length){
   items.push(`검수 완료 ${done}/${required.length}`);
   if(todo)items.push(`${manager?'미제출·보완':'진행 필요'} ${todo}건`);
   if(waiting)items.push(`검수 대기 ${waiting}건`);
  }
  if(pending)items.push(`대상 확인 필요 ${pending}건`);
  return items.join(' · ')||'해당 과정 없음';
 }
 function message(text,error=false){let el=container.querySelector('.tr-status');if(el){el.textContent=text;el.classList.toggle('error',error);}}
 async function action(fn){if(busy)return;busy=true;container.querySelectorAll('button,input,select,textarea').forEach(b=>b.disabled=true);try{await fn();}catch(e){if(events.signal.aborted)return;message(e.message,true);const formStatus=container.querySelector('.tr-form-status');if(formStatus)formStatus.textContent=e.message;}finally{busy=false;container.querySelectorAll('button,input,select,textarea').forEach(b=>b.disabled=false);}}
 async function load(){
  const result=await api('');
  if(events.signal.aborted)return;
  if(initialTarget&&initialTarget.uid!==result.user.uid)throw Error('계정이 변경되었습니다. 다시 로그인해 주세요.');
  data={businesses:[],checks:[],...result};
  data.courses=[...priorityIds,'emergency','abuse'].map(id=>result.courses.find(c=>c.id===id)).filter(Boolean);
  const invalidBusiness=businessId&&!selectedBusiness();
  if(!selectedBusiness())businessId=data.checks.find(r=>r.workerUid===data.user.uid&&r.status!=='received')?.businessId||data.checks.find(r=>r.workerUid===data.user.uid)?.businessId||data.businesses[0]?.id||'';
  editor=null;
  render();
  if(invalidBusiness){showDetails=false;render();message('링크의 사업자를 찾을 수 없습니다. 등록 사업자를 확인해 주세요.',true);}
  if(firstLoad&&initialTarget&&!invalidBusiness){
   const {item,uid}=initialTarget;
   if(item.kind==='check'){
    const selectOrg=container.querySelector('[name=business]');
    if(!item.businessId)message('등록된 사업자를 선택한 뒤 해당 사업자의 경력조회 안내를 확인하세요.');
    selectOrg?.scrollIntoView({block:'center'});
    selectOrg?.focus({preventScroll:true});
   }else if(findCourse(item.courseId)){
    const saved=data.records.find(r=>r.workerUid===uid&&r.courseId===item.courseId);
    if(saved&&(saved.applicability==='exempt'||['approved','submitted'].includes(saved.status))){
     message('처리 상태가 변경되었습니다. 현재는 제출할 필요가 없습니다.');
    }else{
     container.querySelector('.tr-priority,.tr-worker-grid')?.scrollIntoView({block:'start'});
     recordEditor(uid,item.courseId);
    }
   }
  }
  if(firstLoad&&standalone){
   const course=location.hash.slice(1);
   if(findCourse(course)&&!data.manager)recordEditor(data.user.uid,course);
  }
  firstLoad=false;
 }
 const checkNames={pending:'신청 전',applied:'수령 확인 중',received:'수령 완료',retry:'재확인 필요'};
 const query=new URLSearchParams(location.search);
 const standalone=container.id==='trainingRoot';
 if(standalone&&/^20\d\d$/.test(query.get('year')))year=query.get('year');
 let businessId=standalone?query.get('business')||'':'',showDetails=!!businessId||(standalone&&location.hash==='#check'),firstLoad=true;
 if(initialTarget){
  year=initialTarget.year;
  businessId=initialTarget.item.businessId||'';
  showDetails=initialTarget.item.kind==='check'&&!!businessId;
 }
 const selectedBusiness=()=>data.businesses.find(b=>b.id===businessId);
 const orgChecks=()=>data.checks.filter(r=>r.businessId===businessId);
 const ownCheck=()=>orgChecks().find(r=>r.workerUid===data.user.uid);
 const categoryFor=w=>/조교/.test(w.position+' '+(w.subjects||[]).join(' '))?'조교':w.role==='INSTRUCTOR'?'강사':'근무자';
 function linkTo(page,anchor='',business=''){
  const link=new URL(page+'.html',location.href);
  link.searchParams.set('year',year);
  if(business)link.searchParams.set('business',business);
  link.hash=anchor;
  return link.href;
 }
 const guide=(anchor='')=>linkTo('training-guide',anchor);
 const external=(link,label,cls='tr-link')=>`<a class="${cls}" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
 async function copyText(text,done){
  try{await navigator.clipboard.writeText(text);message(done);}
  catch{
   const host=container.querySelector('.tr-editor-host');
   host.innerHTML=`<dialog class="tr-dialog" aria-label="직접 복사"><div class="tr-editor"><div class="tr-head"><h3>직접 복사</h3><button data-act="close">닫기</button></div><p>자동 복사가 차단됐습니다. 아래 내용을 선택해 복사해 주세요.</p><textarea aria-label="복사할 내용" readonly rows="9"></textarea></div></dialog>`;
   const input=host.querySelector('textarea');input.value=text;
   host.querySelector('dialog').showModal();input.focus();input.select();
  }
 }
 function checkBanner(){
  const org=selectedBusiness(),records=orgChecks(),own=ownCheck(),manager=data.manager;
  const progress=manager?`수령 ${records.filter(r=>r.status==='received').length} / 등록 ${records.length}명`:checkNames[own?.status]||'신청 전';
  const assigned=data.checks.filter(r=>r.workerUid===data.user.uid);
  const chooseBusiness=select('business','등록 사업자',data.businesses.map(b=>[b.id,b.name]),businessId);
  return `<section class="tr-check" aria-labelledby="trCheckTitle">
   <div class="tr-check-head">
    <div class="tr-check-title"><span class="tr-must">${svg('shield')}필수</span><h3 id="trCheckTitle">성범죄 경력 및 아동학대 관련 범죄전력 조회</h3></div>
    ${data.canEditInstructions?`<button data-act="instructions">${svg('settings')}사업자별 안내 설정</button>`:''}
   </div>
   <p>강사·근무자·조교는 등록된 사업자마다 각각 진행해 주세요. 교육 수료증 5종과 별도로 확인합니다.</p>
   <div class="tr-check-tools">
    ${chooseBusiness}<strong class="tr-check-state ${own?.status==='received'&&!manager?'is-done':''}">${progress}</strong>
    <button data-act="details" class="tr-check-open" aria-expanded="${showDetails}" aria-controls="trCheckDetails">${showDetails?'접기':manager?'대상자 관리':'조회 방법 및 신청'}${svg('chevron')}</button>
    ${data.canEditInstructions?`<button data-act="notice">${svg('copy')}안내문 복사</button>`:''}
   </div>
   ${!manager&&assigned.some(r=>r.businessId!==businessId)?`<div class="tr-other">${assigned.filter(r=>r.businessId!==businessId).map(r=>`<button data-other="${esc(r.businessId)}">${esc(data.businesses.find(b=>b.id===r.businessId)?.name)} · ${checkNames[r.status]}</button>`).join('')}</div>`:''}
   <div id="trCheckDetails" ${showDetails?'':'hidden'}>
    <div class="tr-instructions"><strong>${esc(org.name)} 안내</strong><p>${esc(org.notice)}</p>
     <div class="tr-inline">${external(guide('check'),'진행 방법 보기 ↗')}${external('https://crims.police.go.kr/main.do','경찰청 발급시스템 ↗')}
     ${!manager&&(!own||['pending','retry'].includes(own.status))?'<button data-act="applied" class="tr-primary">신청 사실 등록</button>':''}</div>
     <p class="tr-help">자료는 기관 담당자가 별도로 받습니다. 신청·수령 상태는 교육 연도가 바뀌어도 유지됩니다.</p>
    </div>
    ${manager?`<div class="tr-check-list"><div class="tr-head"><strong>${esc(org.name)} 등록 대상자</strong><button data-act="new-check">＋ 대상자 등록</button></div>
     ${records.map(r=>`<div class="tr-check-person"><span><strong>${esc(r.workerName)}</strong> · ${esc(r.category)}</span><span>${checkNames[r.status]}${r.updatedAt?' · '+new Date(r.updatedAt).toLocaleDateString('ko-KR',{timeZone:'Asia/Seoul'}):''}</span><button data-check="${esc(r.workerUid)}" aria-label="${esc(r.workerName)} 조회 상태 변경">변경</button></div>`).join('')||'<p class="tr-help">등록된 대상자가 없습니다. 이 사업자에 등록된 강사·근무자·조교를 추가하세요.</p>'}</div>`:''}
   </div>
  </section>`;
 }
 function showForm(title,body,saveText,save){
  const host=container.querySelector('.tr-editor-host');
  host.innerHTML=`<dialog class="tr-dialog" aria-label="${esc(title)}"><form class="tr-editor tr-settings"><div class="tr-head"><h3>${esc(title)}</h3><button type="button" data-act="close">닫기</button></div>
   ${body}<p class="tr-form-status" role="alert"></p><div class="tr-actions"><button class="tr-primary" type="submit">${saveText}</button></div></form></dialog>`;
  const form=host.querySelector('form'),dialog=host.querySelector('dialog');
  form.onsubmit=event=>{
   event.preventDefault();
   const fields=Object.fromEntries(new FormData(form));
   action(async()=>{await save(fields);dialog.close();render();message('저장했습니다.');});
  };
  dialog.showModal();
  return form;
 }
 function instructionEditor(add=false){
  const org=add?{}:selectedBusiness();
  const form=showForm(add?'사업자 추가':'사업자별 안내 설정',`
   <p>모든 교육 연도에 공통으로 적용합니다. 안내 문구는 로그인한 직원에게 표시되고, 선택한 사업자의 안내문을 복사할 때 포함됩니다.</p>
   <label>관 또는 사업자명<input name="name" required maxlength="60" value="${esc(org.name)}"></label>
   <label>경력조회 안내 문구<textarea required name="notice" rows="6" maxlength="1600" placeholder="해당 관의 신청 방법, 제출 기한, 담당 창구를 적어 주세요.">${esc(org.notice)}</textarea></label>
   <p class="tr-help">개인정보, 기관 아이디, 검증번호, 조회 결과는 입력하지 마세요. 다른 사업자는 새로 추가해 주세요.</p>
   ${add?'':'<button type="button" data-act="new-business">＋ 다른 사업자 추가</button>'}`,add?'사업자 추가':'안내 저장',async fields=>{
    const saved=await api('/businesses',{...fields,id:org.id,version:org.version||0});
    if(add)data.businesses.push(saved);else Object.assign(org,saved);
    businessId=saved.id;showDetails=true;
   });
  form.querySelector('[name=name]').focus();
 }
 function checkEditor(uid){
  const org=selectedBusiness(),r=orgChecks().find(row=>row.workerUid===uid),admin=data.manager;
  const available=data.workers.filter(w=>!orgChecks().some(row=>row.workerUid===w.uid));
  if(admin&&!r&&!available.length){message('추가할 대상자가 없습니다.');return;}
  const workerField=r?`<p><strong>${esc(r.workerName)}</strong></p>`:select('workerUid','등록 대상자',available.map(w=>[w.uid,w.name+' · '+(w.position||categoryFor(w))]),'');
  const form=showForm(org.name+' · '+(admin?'경력조회 관리':'신청 사실 등록'),admin?`
    ${workerField}${select('category','근무 구분',['강사','근무자','조교'].map(c=>[c,c]),r?.category||categoryFor(available[0]))}
    ${select('status','진행 상태',Object.entries(checkNames),r?.status||'pending')}
    <p class="tr-help">해당 사업자의 담당자가 자료를 받은 뒤에만 수령 완료로 변경하세요.</p>`:`
    <p><strong>${esc(org.name)}</strong>의 안내에 따라 경력조회 동의 또는 자료 제출을 마치셨나요?</p>
    <p>이 버튼은 신청 사실만 기록합니다. 실제 조회 신청은 담당자가 안내한 절차로 진행해 주세요.</p>`,admin?'저장':'신청 사실 등록',async fields=>{
     const saved=await api('/checks',{workerUid:admin?(uid||fields.workerUid):data.user.uid,businessId,status:admin?fields.status:'applied',category:fields.category,version:r?.version||0});
     if(r)Object.assign(r,saved);else data.checks.push(saved);
    });
  if(admin&&!r)form.elements.workerUid.onchange=()=>{form.elements.category.value=categoryFor(available.find(w=>w.uid===form.elements.workerUid.value));};
 }
 function courseLines(priority){
  return data.courses.filter(c=>priorityCourse(c.id)===priority).map((c,i)=>`${i+1}. ${c.name} (${c.mode==='internal'?'학원 자체교육':'온라인'})`).join('\n');
 }
 function share(kind){
  const org=selectedBusiness();
  if(kind==='guide')return copyText(guide(),'교육 안내 링크를 복사했습니다.');
  if(kind==='notice')return copyText(`[${org.name} · 필수 경력조회 안내]\n성범죄 경력 및 아동학대 관련 범죄전력 조회\n등록된 강사·근무자·조교는 사업자마다 각각 진행해 주세요.\n\n${org.notice}\n\n진행 방법\n${guide('check')}\n\n${org.name} 신청 사실 등록 (학원 계정 로그인)\n${linkTo('training','check',org.id)}`,org.name+' 경력조회 안내문을 복사했습니다.');
  return copyText(`[${year}년 법정 의무교육 안내]\n\n먼저 등록된 각 사업자의 성범죄 경력 및 아동학대 관련 범죄전력 조회 절차를 확인해 주세요.\n\n[우선 필수 교육 3종]\n${penaltyNotice}\n${courseLines(true)}\n\n[그 밖의 의무교육]\n${courseLines(false)}\n\n데스크 근무자는 우선 필수 교육부터 진행하고, 배정된 나머지 과정도 이수해 주세요. 자체교육은 참석 후 검수 결과를 확인하고, 온라인 과정은 수료증을 제출해 주세요.\n\n교육 안내와 수강 방법\n${guide()}\n\n수료증 제출 및 검수 확인\n${linkTo('training')}`,'제출 요청문을 복사했습니다.');
 }
 function lessonRow(r){
    const c=findCourse(r.courseId);
    const actionName=r.applicability==='exempt'?'내역 보기':({approved:'검수 결과',submitted:'제출 내역',revision:'보완하기'})[r.status]||(c.mode==='internal'?'참여 안내':'수료증 제출');
    const needsAction=needsFollowUp(r);
    return `<article class="tr-lesson${needsAction?' tr-needs-action':''}">
     <div>${courseLabel(c)}<div class="tr-meta">${c.mode==='internal'?'학원 자체교육':'온라인'} · ${targetNames[r.applicability]||targetNames.pending}${c.dueDate?' · '+esc(c.dueDate)+'까지':''}</div>
     ${needsAction&&r.status==='missing'&&c.mode==='internal'?'<p class="tr-meta">담당자에게 일정을 확인하고 참석하세요.</p>':''}
     ${r.reviewNote?`<p class="tr-feedback">${esc(r.reviewNote)}</p>`:''}</div>
     <span class="tr-badge ${r.applicability==='exempt'?'':esc(r.status)}">${needsAction&&r.status==='missing'&&c.mode==='internal'?'참여 확인 필요':status(r)}</span>
     <div class="tr-inline">${external(guide(c.id),'진행 방법 ↗','tr-shortcut')}<button class="${needsAction||['보완하기','수료증 제출'].includes(actionName)?'tr-primary':''}" data-edit-record="${esc(r.workerUid)}" data-course="${esc(c.id)}" aria-label="${esc(c.name)} · ${actionName}">${actionName}</button></div>
    </article>`;
 }
 function personalSummary(list){
  const required=list.filter(r=>r.applicability!=='exempt');
  const counts=['missing','revision','submitted','approved'].map(key=>`${statusNames[key]} ${required.filter(r=>r.status===key&&(key!=='missing'||r.applicability==='required')).length}건`);
  const toDo=list.filter(needsFollowUp);
  return `<div class="tr-personal-summary"><span>교육 ${list.length}종 · ${counts.join(' · ')}</span>
   ${toDo.length?`<button data-act="next-priority">우선 진행할 교육 ${toDo.length}건 ↓</button>`:''}</div>`;
 }
 function personalCourses(list){
  const first=list.filter(r=>priorityCourse(r.courseId));
  const rest=list.filter(r=>!priorityCourse(r.courseId));
  const required=rest.filter(r=>r.applicability==='required');
  return `<section class="tr-priority" aria-labelledby="trPriorityTitle">
   <div class="tr-list-head"><div class="tr-check-title"><h3 id="trPriorityTitle"><span class="tr-must">${svg('shield')}우선 필수</span> 교육 ${first.length}종</h3></div><strong class="tr-progress-text">${prioritySummary(first)}</strong></div>
   <p>${penaltyNotice} ${first.some(r=>requiredPriority(r)&&r.status==='submitted')?'검수 대기 중인 과정은 다시 제출할 필요가 없습니다.':''}</p>
   <div class="tr-lessons">${first.map(lessonRow).join('')}</div>
  </section>
  <section aria-labelledby="trOtherTitle">
   <div class="tr-list-head"><h3 id="trOtherTitle">그 밖의 의무교육</h3><span>${required.length?'검수 완료 '+required.filter(r=>r.status==='approved').length+'/'+required.length+' · ':''}교육 대상인 과정은 모두 이수해 주세요.</span></div>
   <div class="tr-lessons">${rest.map(lessonRow).join('')}</div>
  </section>`;
 }
 function files(kind,r){return (r.files||[]).map(f=>`<button type="button" data-file="${esc(f.id)}" data-kind="${kind}" data-record="${esc(r.id)}">${icon}${esc(f.name)} · ${(f.size/1024).toFixed(0)}KB</button>`).join('');}
 function render(){
 const list=rows(),required=list.filter(r=>r.applicability==='required'),approved=required.filter(r=>r.status==='approved').length;
 if(!data.manager)view='records';
 container.innerHTML=`
 <header class="tr-head tr-compact-head">
  <div><h2>${data.manager?'법정 의무교육 관리':'법정 의무교육'}</h2>
   ${data.manager?'<p class="tr-muted">사업자별 경력조회 자료와 과정별 수료증을 확인하세요.</p>':personalSummary(list)}</div>
  <div class="tr-top-tools">${field('year','교육 연도',year,'number')}
   <button data-act="reload" aria-label="교육 현황 새로고침" title="새로고침">${svg('reload')}</button>
   ${external(guide(),svg('book')+'교육 안내문 보기','tr-link tr-primary')}
   <button data-act="guide">${svg('copy')}안내 링크 복사</button>
   ${data.canEditInstructions&&!data.manager?'<button data-act="request">제출 요청문 복사</button>':''}</div>
 </header>
 <p class="tr-status" role="status" aria-live="polite"></p>
 ${selectedBusiness()?checkBanner():`<p class="tr-check">필수 · 성범죄 경력 및 아동학대 관련 범죄전력 조회 ${external(guide('check'),'진행 방법 보기')} 사업자 설정을 불러오려면 새로고침해 주세요.</p>`}
 ${data.manager?`<nav class="tr-tabs tr-subnav" aria-label="교육 업무">
  <button data-view="records" aria-pressed="${view==='records'}">근무자별 제출 현황</button>
  <button data-view="sessions" aria-pressed="${view==='sessions'}">자체교육 기록</button>
  <button data-view="courses" aria-pressed="${view==='courses'}">교육 과정 설정</button>
  <button data-act="request">제출 요청문 복사</button><button data-act="csv">현황 CSV 저장</button>
  ${external(linkTo('training'),'근무자 제출 창구 ↗')}
 </nav>`:''}
 <div class="tr-content"></div><div class="tr-editor-host"></div>`;
 container.querySelector('[name=year]').min='2000';container.querySelector('[name=year]').max='2099';
 const content=container.querySelector('.tr-content');
 if(view==='records'&&!data.manager)content.innerHTML=personalCourses(list);
 if(view==='records'&&data.manager){
 const rowsForProgress=statusFilter?rows(''):list;
 content.innerHTML=`<div class="tr-group-tabs" role="group" aria-label="근무자 구분"><button data-group="staff" aria-pressed="${workerGroup==='staff'}">${svg('briefcase')}실무자 <span>${visibleWorkers().filter(w=>groupOf(w)==='staff').length}</span></button><button data-group="instructors" aria-pressed="${workerGroup==='instructors'}">${svg('book')}강사 <span>${visibleWorkers().filter(w=>groupOf(w)==='instructors').length}</span></button></div><div class="tr-toolbar tr-filters">${data.manager?select('workerFilter','근무자',[['',workerGroup==='staff'?'전체 실무자':'전체 강사'],...groupWorkers().map(w=>[w.uid,w.name])],workerFilter):''}${select('statusFilter','제출 상태',[['','전체 상태'],['priority','우선 필수 · 검수 미완료'],...Object.entries(statusNames)],statusFilter)}</div><div class="tr-priority-summary" aria-label="선택한 근무자 범위의 우선 필수 교육 전체 현황"><span class="tr-must">${svg('shield')}우선 필수 3종</span><strong>${prioritySummary(rowsForProgress,true)}</strong><span>${penaltyNotice}</span><button data-act="priority-filter" aria-pressed="${statusFilter==='priority'}">${statusFilter==='priority'?'전체 상태 보기':'검수 미완료만 보기'}</button></div><p class="tr-summary">교육 대상 ${required.length}건 중 검수 완료 ${approved}건 · 대상 확인 필요 ${list.filter(r=>r.applicability==='pending').length}건</p><p class="tr-help">실무자는 모든 과정의 기본 제출 대상입니다. 제출 후 검수를 거쳐 완료되며, 제외가 필요한 과정은 개별 변경할 수 있습니다.</p><div class="tr-worker-grid">${groupWorkers().filter(w=>list.some(r=>r.workerUid===w.uid)).map(w=>{const records=list.filter(r=>r.workerUid===w.uid),sent=records.filter(r=>['submitted','approved','revision'].includes(r.status)).length;return `<article class="tr-worker-card" data-position="${esc(w.position||'직급 미등록')}"><header>${personLabel(w)}<span class="tr-card-count">제출 ${sent} / ${records.length}</span></header><div class="tr-card-progress" aria-label="${esc(w.name)} 제출 ${sent}건 / ${records.length}건"><span style="width:${records.length?sent/records.length*100:0}%"></span></div><div class="tr-course-lights">${records.map(r=>`<button class="tr-course-light ${requiredPriority(r)?'tr-priority-light ':''}${['submitted','approved','revision'].includes(r.status)?'is-on':'is-off'} ${r.status}" data-edit-record="${esc(w.uid)}" data-course="${esc(r.courseId)}" aria-label="${esc(w.name)} · ${esc(findCourse(r.courseId)?.name)} · ${requiredPriority(r)?'우선 필수 · ':''}${status(r)} · 등록 및 검수">${courseLabel(findCourse(r.courseId))}<span class="tr-light-status">${requiredPriority(r)?'<b>우선 필수</b>':'<i aria-hidden="true"></i>'}${status(r)}</span></button>`).join('')}</div><footer>교육 과정을 누르면 수료증 등록·검수가 열립니다.</footer></article>`;}).join('')||'<p class="tr-empty">해당 조건의 근무자가 없습니다.</p>'}</div>`;
 }
 if(view==='records'&&data.manager&&workerGroup==='staff'){const grid=content.querySelector('.tr-worker-grid'),cards=[...grid.querySelectorAll('.tr-worker-card')],positions=[...new Set(cards.map(c=>c.dataset.position))],order=['대표','원장','부원장','센터장','실장','과장','대리','주임','사원'];positions.sort((a,b)=>(order.includes(a)?order.indexOf(a):99)-(order.includes(b)?order.indexOf(b):99));for(const position of positions){cards.filter(c=>c.dataset.position===position).forEach(c=>grid.append(c));}}
 if(view==='courses'){content.innerHTML=`<p class="tr-help">실무자는 기본 제출 대상이며 강사는 대상 여부를 확인합니다. ${external(linkTo('training-guide-2026'),'2026 데스크 운영 자료 ↗','tr-shortcut')}</p><div class="tr-table-wrap" style="margin-top:16px"><table><thead><tr><th>교육 과정</th><th>진행 방식</th><th>제출 기한</th><th>관리</th></tr></thead><tbody>${data.courses.map(c=>`<tr><td>${courseLabel(c)}</td><td>${c.mode==='internal'?'자체교육':'외부교육'}</td><td>${esc(c.dueDate||'미설정')}</td><td><button data-edit-course="${esc(c.id)}">설정</button></td></tr>`).join('')}</tbody></table></div>`;}
 if(view==='sessions'){content.innerHTML=`<p>교육 내용과 참여 명단, 현장 사진·서명부·교안을 함께 보관합니다. 개인별 검수에서 이 기록을 연결할 수 있습니다.</p><button class="tr-primary" data-act="add-session">자체교육 기록 등록</button>${data.sessions.map(s=>`<article class="tr-session"><h3>${courseLabel(findCourse(s.courseId))}</h3><p><strong>${esc(s.date)} · ${esc(s.duration||'시간 미입력')} · 참여 ${(s.participants||[]).length}명</strong><br>${esc(s.location)} · ${esc(s.instructor)}</p><p>${esc(s.content)}</p><p class="tr-help">참여자: ${esc((s.participants||[]).map(p=>p.name).join(', '))}</p><div class="tr-files">${files('sessions',s)}</div><button data-edit-session="${esc(s.id)}">기록 · 증빙 수정</button></article>`).join('')||'<p class="tr-empty">등록된 자체교육 기록이 없습니다.</p>'}`;}
 }
 function courseGuidance(c,r){const descriptions={child:'아동학대의 징후를 이해하고, 의심 상황을 발견했을 때 신고와 대응 방법을 익히는 교육입니다.',emergency:'위기가구를 발견하고 긴급복지 지원으로 연결하는 방법을 알아보는 교육입니다.',abuse:'장애인학대와 장애인 대상 성범죄를 이해하고 신고 및 대응 방법을 익히는 교육입니다.',disability:'직장 내 장애인에 대한 편견을 줄이고 존중과 협력의 근무환경을 만드는 교육입니다.',harassment:'직장 내 성희롱을 예방하고 학원의 상담·신고 및 처리 절차를 확인하는 교육입니다.',safety:'어린이 응급상황 대응과 응급처치를 배우는 교육입니다. 이론과 실습의 진행 여부를 함께 확인합니다.',bus:'어린이통학버스 운영과 승하차·동승 보호 등 맡은 업무의 안전수칙을 확인하는 교육입니다.',privacy:'학생·학부모 등 개인정보를 안전하게 취급하고 유출을 예방하는 업무 수칙을 확인합니다.',pension:'가입한 퇴직연금 제도의 운영 방식과 가입자가 알아야 할 내용을 확인하는 교육입니다.'};const steps=c.mode==='internal'?['담당자에게 교육 일정과 참여 방법을 확인합니다.','학원 교육에 참여하고 안내된 자료와 내부 절차를 확인합니다.','담당자가 교육 내용·참여 명단·사진 등 증빙을 등록합니다.','개인 기록에 자체교육 증빙을 연결하고 검수 결과를 확인합니다.']:['교육 안내문에서 해당 과정의 수강 방법을 확인합니다.','본인 실명 계정으로 수강신청한 뒤 교육을 이수합니다.','성명·과정명·이수일이 보이는 수료증을 저장합니다.','이수일을 입력하고 수료증을 첨부해 저장합니다.'];return `<aside class="tr-course-guide">${courseLabel(c)}${priorityCourse(c.id)&&r.applicability!=='exempt'?`<p class="tr-priority-note"><strong>우선 필수 교육</strong> · ${penaltyNotice}</p>`:''}<h3>과정 안내</h3><p>${esc(c.description||descriptions[c.id]||'과정 안내에 따라 교육을 이수하고 증빙을 제출해 주세요.')}</p><h3>진행 순서</h3><ol>${steps.map(step=>`<li>${esc(step)}</li>`).join('')}</ol>${c.dueDate?`<p><strong>제출 기한 ${esc(c.dueDate)}</strong></p>`:''}${external(guide(c.id),'교육 안내문 보기 ↗')}<p class="tr-help">제출 후 검수 결과를 확인해 주세요. 보완 요청이 있으면 안내에 따라 수정합니다.</p></aside>`;}
 function openEditor(html,kind,r){editor={kind,r};const host=container.querySelector('.tr-editor-host');host.innerHTML=`<dialog class="tr-dialog ${kind==='records'?'tr-dialog-wide':''}" aria-label="교육 기록 입력"><form class="tr-editor"><div class="tr-head"><h3>${kind==='records'?'수료증 제출 · 검수':kind==='courses'?'교육 과정 설정':'자체교육 기록'}</h3><button type="button" data-act="close">닫기</button></div>${html}<p class="tr-help">${kind==='courses'?'설정은 선택한 교육 연도에만 저장됩니다.':'PDF, JPG, PNG, WEBP · 파일당 10MB 이하 · 기록별 최대 30개'}</p><div class="tr-actions"><button class="tr-primary" type="submit">${kind==='records'?'기록 및 수료증 저장':'기록 저장'}</button></div><p class="tr-form-status" role="status"></p></form></dialog>`;if(kind==='records'){const form=host.querySelector('form'),head=form.querySelector('.tr-head'),body=document.createElement('div'),fields=document.createElement('div');body.className='tr-record-layout';fields.className='tr-record-input';while(head.nextSibling)fields.append(head.nextSibling);body.innerHTML=courseGuidance(findCourse(r.courseId),r);body.append(fields);form.append(body);}host.querySelector('form').addEventListener('submit',submit);host.querySelector('dialog').showModal();host.querySelector('input,select,textarea')?.focus({preventScroll:true});}
 function recordEditor(uid,cid){const r=data.records.find(x=>x.workerUid===uid&&x.courseId===cid)||{workerUid:uid,workerName:data.workers.find(w=>w.uid===uid)?.name,courseId:cid,version:0};const c=findCourse(cid);openEditor(`<div class="tr-editor-labels">${personLabel(data.workers.find(w=>w.uid===uid)||{name:r.workerName})}${courseLabel(c)}</div>${c.description?`<p>${esc(c.description)}</p>`:''}<div class="tr-fields">${data.manager?select('applicability','대상 여부',Object.entries(targetNames),r.applicability||(groupOf(data.workers.find(w=>w.uid===uid)||{})==='staff'?'required':'pending')):''}${field('completedDate','이수일',r.completedDate,'date')}${data.manager?select('status','검수 상태',Object.entries(statusNames),r.status||'missing'):''}${data.manager?select('sessionId','자체교육 증빙 연결',[['','연결 안 함'],...data.sessions.filter(s=>s.courseId===cid&&(s.participants||[]).some(p=>p.uid===uid)&&(s.files||[]).length).map(s=>[s.id,s.date+' · '+s.location])],r.sessionId||''):''}${area('note','제출 메모 / 대상 여부 확인 근거',r.note)}${data.manager?area('reviewNote','검수 의견 / 보완 요청',r.reviewNote):`<p class="tr-full">담당자 검수 의견: ${esc(r.reviewNote||'없음')}</p>`}<label class="tr-full">수료증 첨부<input name="files" type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp"></label></div><div class="tr-files">${files('records',r)}</div><p class="tr-help">교육 증빙만 첨부하세요. 경력조회 자료는 올리지 마세요. 파일을 추가하면 기존 증빙을 보관하고 검수 대기로 전환합니다.</p>`,'records',r);}
 function courseEditor(cid){const c=findCourse(cid)||{};openEditor(`<div class="tr-fields">${field('name','교육명',c.name)}${select('mode','진행 방식',[['online','외부교육 / 수료증'],['internal','학원 자체교육']],c.mode||'online')}${field('dueDate','내부 제출 기한',c.dueDate,'date')}${area('description','교육 안내 / 대상 확인 기준',c.description)}</div>`,'courses',c);}
 function sessionEditor(sid){const s=data.sessions.find(s=>s.id===sid)||{};openEditor(`<div class="tr-fields">${select('courseId','교육 과정',data.courses.map(c=>[c.id,c.name]),s.courseId||data.courses.find(c=>c.mode==='internal')?.id)}${field('date','교육일',s.date,'date')}${field('duration','교육 시간 (예: 60분)',s.duration)}${field('instructor','교육 진행자',s.instructor)}${field('location','장소 / 진행 방식',s.location)}${area('content','교육 프로그램 내용',s.content)}<label class="tr-full">참여 근무자</label><div class="tr-persons tr-full">${data.workers.map(w=>`<label><input name="participants" type="checkbox" value="${esc(w.uid)}" ${(s.participants||[]).some(p=>p.uid===w.uid)?'checked':''}>${esc(w.name)}</label>`).join('')}</div>${area('note','특이사항 / 불참자 보충교육 계획',s.note)}<label class="tr-full">현장 사진 · 서명부 · 교육자료<input name="files" type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp"></label></div><div class="tr-files">${files('sessions',s)}</div>`,'sessions',s);}
 async function submit(e){e.preventDefault();const form=e.target,fd=new FormData(form),body=Object.fromEntries(fd),fileList=[...(form.querySelector('[name=files]')?.files||[])],current=editor;delete body.files;body.version=current.r.version||0;if(current.r.id)body.id=current.r.id;if(current.kind==='records'){body.workerUid=current.r.workerUid;body.courseId=current.r.courseId;}if(current.kind==='sessions')body.participants=fd.getAll('participants');
 await action(async()=>{for(const f of fileList){if(f.size>10*1024*1024)throw Error(f.name+': 10MB 이하 파일을 선택해 주세요.');if(!['application/pdf','image/jpeg','image/png','image/webp'].includes(f.type))throw Error('PDF, JPG, PNG, WEBP 파일을 선택해 주세요.');}const saved=await api('/'+current.kind,body);current.r=saved;for(let i=0;i<fileList.length;i++){form.querySelector('.tr-form-status').textContent=`파일 저장 중 ${i+1}/${fileList.length}…`;const f=fileList[i],encoded=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(f);});await api(`/${current.kind}/${saved.id}/files`,{name:f.name,type:f.type,data:encoded});current.r.version++;}await load();message(fileList.length&&current.kind==='records'?'수료증을 제출했습니다. 담당자 검수를 기다려 주세요.':'기록을 저장했습니다.');});
 }
 container.addEventListener('change',e=>{if(e.target.name==='business'){businessId=e.target.value;showDetails=true;render();container.querySelector('[name=business]').focus({preventScroll:true});return;}if(e.target.name==='year'){const next=e.target.value;if(!/^20\d\d$/.test(next)){e.target.value=year;message('2000~2099년을 선택해 주세요.',true);return;}const prev=year;year=next;action(async()=>{try{await load();}catch(err){year=prev;e.target.value=prev;throw err;}});}if(e.target.name==='workerFilter'){workerFilter=e.target.value;render();}if(e.target.name==='statusFilter'){statusFilter=e.target.value;render();}},{signal:events.signal});
 container.addEventListener('click',e=>{const b=e.target.closest('button');if(!b||busy)return;
 if(b.dataset.other){businessId=b.dataset.other;showDetails=true;render();return;}
 if(b.dataset.check){checkEditor(b.dataset.check);return;}
 switch(b.dataset.act){
  case 'next-priority':{
   const target=container.querySelector('.tr-needs-action [data-edit-record]');
   target?.scrollIntoView({block:'center'});
   target?.focus({preventScroll:true});
   return;
  }
  case 'priority-filter':
   statusFilter=statusFilter==='priority'?'':'priority';
   render();container.querySelector('[data-act=priority-filter]').focus({preventScroll:true});return;
  case 'details':
   showDetails=!showDetails;
   container.querySelector('#trCheckDetails').hidden=!showDetails;
   b.setAttribute('aria-expanded',String(showDetails));
   b.innerHTML=(showDetails?'접기':data.manager?'대상자 관리':'조회 방법 및 신청')+svg('chevron');
   return;
  case 'instructions':instructionEditor();return;
  case 'new-business':{
   const form=b.closest('form'),org=selectedBusiness();
   if((form.elements.name.value!==org.name||form.elements.notice.value!==org.notice)&&!confirm('저장하지 않은 변경 사항을 취소하고 사업자를 추가할까요?'))return;
   instructionEditor(true);return;
  }
  case 'applied':checkEditor(data.user.uid);return;
  case 'new-check':checkEditor();return;
  case 'request':case 'notice':case 'guide':share(b.dataset.act).catch(e=>message(e.message,true));return;
 }
 if(b.dataset.group){workerGroup=b.dataset.group;workerFilter='';statusFilter='';render();return;}if(b.dataset.view){view=b.dataset.view;render();return;}if(b.dataset.editRecord){recordEditor(b.dataset.editRecord,b.dataset.course);return;}if(b.dataset.editCourse){courseEditor(b.dataset.editCourse);return;}if(b.dataset.editSession){sessionEditor(b.dataset.editSession);return;}if(b.dataset.file){action(async()=>{const r=data[b.dataset.kind].find(r=>r.id===b.dataset.record),f=r.files.find(f=>f.id===b.dataset.file);download(await api(`/${b.dataset.kind}/${r.id}/files/${f.id}`,null,true),`${year}_${findCourse(r.courseId)?.name}_${r.workerName||'자체교육'}_${f.name}`);});return;}switch(b.dataset.act){case'reload':action(load);break;case'close':container.querySelector('.tr-editor-host').innerHTML='';editor=null;break;case'add-course':courseEditor();break;case'add-session':sessionEditor();break;case'csv':{const header=['교육연도','근무자','교육과정','대상여부','상태','이수일','증빙 파일','자체교육 연결','메모','검수 의견'];const records=rows().map(r=>[year,r.workerName,findCourse(r.courseId)?.name,targetNames[r.applicability],status(r),r.completedDate,(r.files||[]).map(f=>f.name).join(' / '),r.sessionId||'',r.note,r.reviewNote]);const csv=[header,...records].map(row=>row.map(v=>'"'+String(v??'').replace(/^[=+@-]/,"'$&").replace(/"/g,'""')+'"').join(',')).join('\r\n');download(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}),`${year}_법정의무교육_현황.csv`);break;}}},{signal:events.signal});
 container.innerHTML='<p role="status">교육 현황을 불러오는 중입니다…</p>';load().catch(e=>{if(events.signal.aborted)return;container.innerHTML=`<p class="tr-status error" role="alert">${esc(e.message)}</p><button data-act="reload">다시 불러오기</button>`;});
 return {reload:()=>action(load)};
}};
})();
