(function(){
const panel=document.querySelector('[data-desk-panel="recruiting"]');if(!panel)return;
const existing=panel.querySelector('.desk-hr-shell');existing.id='deskHrRecruitingContent';
const nav=document.createElement('nav');nav.className='tr-hr-nav';nav.setAttribute('aria-label','인사 관리 소메뉴');
const person='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="7" r="4"/><path d="M4 21v-3a8 8 0 0 1 16 0v3"/></svg>';
const book='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 4h7l2 2 2-2h7v16h-7l-2 1-2-1H3zM12 6v15"/></svg>';
nav.innerHTML=`<button type="button" aria-pressed="true" aria-controls="deskHrRecruitingContent">${person}인사 관리</button><button type="button" aria-pressed="false" aria-controls="deskHrTrainingContent">${book}법정 의무교육</button>`;
existing.before(nav);const training=document.createElement('section');training.id='deskHrTrainingContent';training.hidden=true;existing.after(training);let mounted=false;
const reload=document.getElementById('deskHrReloadBtn');
const subtitle=panel.querySelector('.desk-panel-sub'),originalSubtitle=subtitle.textContent;
function choose(enabled,initialTarget){
 subtitle.textContent=enabled?'사업자별 경력조회와 우선 필수 교육 3종의 진행 상태를 확인하세요.':originalSubtitle;
 existing.hidden=enabled;training.hidden=!enabled;if(reload)reload.hidden=enabled;nav.children[0].setAttribute('aria-pressed',String(!enabled));nav.children[1].setAttribute('aria-pressed',String(enabled));if(enabled&&(!mounted||initialTarget)){mounted=true;DeskTraining.mount(training,{initialTarget,getToken:()=>state.firebaseUser?.getIdToken(),base:DESK_CLOUD_API_BASE});}}
initializeDeskFirebaseAuth_().then(auth=>{if(auth)auth.onAuthStateChanged(user=>{
 if(!user||user.uid!==login?.uid)reset();
});});
nav.children[0].addEventListener('click',()=>choose(false));nav.children[1].addEventListener('click',()=>choose(true));
document.querySelectorAll('[data-desk-tab="recruiting"]').forEach(button=>button.addEventListener('click',()=>choose(false)));

// Both hub and direct logins reach enterDeskPortal_ after desk access is verified.
let login=null;
function reset(){
 login?.controller.abort();
 login=null;
 training._trainingAbort?.abort();
 training.replaceChildren();
 mounted=false;
 choose(false);
}
function current(session){
 return login===session&&!session.controller.signal.aborted&&state.cloudApiReady&&
  state.firebaseUser?.uid===session.uid&&state.cloudIdentity?.uid===session.uid&&
  (!state.firebaseAuth||state.firebaseAuth.currentUser?.uid===session.uid);
}
function openItem(session,item){
 if(!current(session))return;
 const button=document.querySelector('[data-desk-tab="recruiting"]');
 button.click();
 if(state.activeModule!=='expense'||state.desk.activeTab!=='recruiting')return;
 choose(true,{item,uid:session.uid,year:session.year});
}
// Only link directly to offerings verified for this education year.
const courses2026={
 child:'https://www.gseek.kr/course/online/job-mandatory/legal/child/child-abuse-prevention-2026',
 disability:'https://www.gseek.kr/course/online/job-mandatory/legal/disability/disability-awareness-training'
};
function showReminder(session,items){
 if(!current(session)||!items.length||(!training.hidden&&state.activeModule==='expense'&&state.desk.activeTab==='recruiting'))return;
 const signal=session.controller.signal;
 const existingDialog=document.querySelector('dialog[open]');
 if(existingDialog){
  existingDialog.addEventListener('close',()=>showReminder(session,items),{once:true,signal});
  return;
 }
 const dialog=document.createElement('dialog');
 dialog.className='tr-reminder';
 dialog.setAttribute('aria-labelledby','trReminderTitle');
 dialog.setAttribute('aria-describedby','trReminderHelp');
 dialog.innerHTML=`<div class="tr-reminder-head">
  <div><span class="tr-reminder-year"></span><h2 id="trReminderTitle">확인이 필요한 필수 항목 <span></span></h2></div>
  <button type="button" aria-label="필수 항목 안내 닫기" data-dismiss><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
 </div>
 <p id="trReminderHelp">항목을 눌러 신청하거나 수료증을 제출하세요. 온라인 강좌는 새 탭에서 열립니다.</p>
 <div class="tr-reminder-body"></div>
 <div class="tr-reminder-foot"><button type="button" data-dismiss>나중에 확인</button></div>`;
 dialog.querySelector('.tr-reminder-year').textContent=session.year+'년 · 법정 의무교육';
 if(!items.some(item=>item.kind==='course'&&item.mode!=='internal')){
  dialog.querySelector('#trReminderHelp').textContent='항목을 누르면 해당 신청 안내나 교육 화면으로 이동합니다.';
 }
 dialog.querySelector('h2 span').textContent=items.length+'건';
 for(const kind of ['check','course']){
  const group=items.filter(item=>item.kind===kind);
  if(!group.length)continue;
  const section=document.createElement('section');
  const title=document.createElement('h3');
  title.textContent=kind==='check'?'성범죄 경력 및 아동학대 관련 범죄전력 조회':'우선 필수 교육';
  section.append(title);
  for(const item of group){
   const check=kind==='check',internal=item.mode==='internal';
   const label=check?(item.name||'등록 사업자 확인'):item.name;
   const status=check?({pending:'신청 전',retry:'재확인 필요',unassigned:'사업자 미확인'})[item.status]:
    item.status==='revision'?'보완 요청':internal?'참여 확인 필요':'미제출';
   const action=check?(item.businessId?'신청 안내':'사업자 선택'):
    item.status==='revision'?'보완하기':internal?'참여 안내':'수료증 제출';
   const row=document.createElement('button');
   row.type='button';
   row.className='tr-reminder-item';
   row.innerHTML='<span><small></small><strong></strong></span><span class="tr-reminder-action"><b></b><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg></span>';
   row.querySelector('small').textContent=status;
   row.querySelector('strong').textContent=label;
   row.querySelector('b').textContent=action;
   row.addEventListener('click',()=>{dialog.close();openItem(session,item);});
   const line=document.createElement('div');
   line.className='tr-reminder-row';
   line.append(row);
   if(!check&&!internal){
    const link=document.createElement('a');
    const direct=session.year==='2026'&&courses2026[item.courseId];
    link.href=direct||`./training-guide.html?year=${session.year}#${item.courseId}`;
    link.target='_blank';link.rel='noopener noreferrer';
    link.textContent=direct?'강좌 열기 ↗':'수강 안내 ↗';
    link.setAttribute('aria-label',label+' · '+link.textContent+' (새 탭)');
    line.append(link);
   }
   section.append(line);
  }
  dialog.querySelector('.tr-reminder-body').append(section);
 }
 dialog.querySelectorAll('[data-dismiss]').forEach(b=>b.addEventListener('click',()=>dialog.close()));
 const remove=()=>{if(dialog.open)dialog.close();dialog.remove();};
 signal.addEventListener('abort',remove,{once:true});
 dialog.addEventListener('close',()=>{signal.removeEventListener('abort',remove);dialog.remove();},{once:true});
 document.body.append(dialog);
 dialog.showModal();
}
async function checkLogin(session){
 const {uid,year,controller}=session;
 const token=await state.firebaseUser.getIdToken();
 if(!current(session))return;
 const response=await fetch(DESK_CLOUD_API_BASE+'/v1/training/'+year+'/reminders',{
  headers:{Authorization:'Bearer '+token},cache:'no-store',signal:controller.signal
 });
 if(!response.ok)throw Error('교육 현황 조회 실패');
 const data=await response.json();
 if(!current(session)||data.uid!==uid||data.year!==year||!Array.isArray(data.items))return;
 const actionable=data.items.filter(item=>item.kind==='course'?
  ['child','harassment','disability'].includes(item.courseId)&&['missing','revision'].includes(item.status):
  item.kind==='check'&&['pending','retry','unassigned'].includes(item.status));
 showReminder(session,actionable);
}
function enter(){
 const {uid,role}=state.cloudIdentity||{};
 if(!uid||!['STAFF','DESK'].includes(role)||state.firebaseUser?.uid!==uid||!state.cloudApiReady){reset();return;}
 if(login?.uid===uid)return;
 reset();
 const session=login={uid,year:new Intl.DateTimeFormat('en',{year:'numeric',timeZone:'Asia/Seoul'}).format(),controller:new AbortController()};
 // Never block the portal on reminder availability or infer missing items from a failed request.
 checkLogin(session).catch(()=>{
  if(!current(session))return;
  const retry=setTimeout(()=>checkLogin(session).catch(()=>{}),3000);
  session.controller.signal.addEventListener('abort',()=>clearTimeout(retry),{once:true});
 });
}
window.DeskTrainingLogin={enter,reset};
})();
