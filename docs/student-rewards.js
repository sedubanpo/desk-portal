(function(){
'use strict';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
const money=n=>Number(n||0).toLocaleString('ko-KR')+'원';
const time=s=>s?new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'short'}).format(new Date(s)):'—';
const names={studentId:'학생',reason:'지급 사유',detail:'사유 상세',item:'품목',kind:'보상 유형',amount:'총 금액',quantity:'수량',deliveryMethod:'전달 방식',deliveredAt:'전달일',approver:'구두 승인자',approvalDate:'승인일',approvalNote:'승인 메모',cardCompany:'카드사',cardLast4:'카드 끝 4자리',note:'비고',status:'전달 상태'};
const person=n=>typeof getDeskWorkerBadgeHtml_==='function'?getDeskWorkerBadgeHtml_(n):esc(n);
const student=r=>window.StudentGenderIcons?StudentGenderIcons.render(r.studentName,r.studentId):esc(r.studentName);
const school=r=>window.StudentGenderIcons?StudentGenderIcons.school(r.school,r.grade):esc([r.school,r.grade].filter(Boolean).join(' '));
let root,dialog,records=[],students=[],month=today().slice(0,7),loaded=false,loading=false,epoch=0;
async function api(method,payload={}){const r=await runServer(method,payload);if(!r?.success)throw Error(r?.message||'불러오지 못했습니다.');return r;}
function init(){root=document.getElementById('studentRewards');root.classList.add('rewards');root.innerHTML=`<header class="rw-head"><div><h3>학생 리워드</h3></div><button class="rw-primary" data-new>＋ 리워드 등록</button></header><div class="rw-summary" aria-label="선택한 달의 지급 현황"><button type="button" data-rw-filter="전달 예정" aria-pressed="false"><span>전달 예정</span><strong data-rw-count="pending">—</strong></button><button type="button" data-rw-filter="전달 완료" aria-pressed="false"><span>전달 완료</span><strong data-rw-count="done">—</strong></button><div><span>전달 완료 금액</span><strong data-rw-count="value">—</strong></div></div><div class="rw-toolbar"><label>기록 월<input type="month" aria-label="리워드 기록 월" value="${month}"></label><label class="rw-search">학생·학교·품목 검색<input type="search" placeholder="학생명, 학교, 보상 품목" aria-label="리워드 검색"></label><label>전달 상태<select aria-label="리워드 상태"><option>전체</option><option>전달 예정</option><option>전달 완료</option><option>취소</option></select></label><button data-refresh>새로고침</button></div><p class="rw-message" role="status"></p><div class="rw-table"></div>`;
 dialog=document.createElement('dialog');dialog.className='rw-dialog';dialog.setAttribute('aria-label','학생 리워드 상세');document.body.append(dialog);
 root.querySelector('[data-new]').onclick=()=>edit();root.querySelector('[data-refresh]').onclick=load;
 root.querySelector('[type=month]').onchange=e=>{if(e.target.value){month=e.target.value;load();}};
 root.querySelector('[type=search]').oninput=paint;root.querySelector('select').onchange=paint;
 root.querySelector('.rw-summary').onclick=e=>{
   const filter=e.target.closest('[data-rw-filter]');
   if(!filter)return;
   const select=root.querySelector('.rw-toolbar select');
   select.value=select.value===filter.dataset.rwFilter?'전체':filter.dataset.rwFilter;
   paint();
 };
 root.querySelector('.rw-table').onclick=e=>{const button=e.target.closest('[data-edit]');if(button)edit(records.find(r=>r.id===button.dataset.edit));};
}
async function load(){const request=++epoch;loading=true;root.setAttribute('aria-busy','true');root.querySelector('.rw-message').textContent='지급 내역을 불러오고 있습니다…';try{const [a,b]=await Promise.all([api('getDeskRewards',{month}),api('getDeskRewardStudents')]);if(request!==epoch)return;records=a.records;students=b.students;loaded=true;paint();root.querySelector('.rw-message').textContent='';}catch(e){if(request===epoch){loaded=false;records=[];paint();root.querySelector('.rw-message').textContent=e.message+' 새로고침으로 다시 시도해 주세요.';}}finally{if(request===epoch){loading=false;root.setAttribute('aria-busy','false');}}}
function paint(){const q=root.querySelector('[type=search]').value.trim().toLowerCase(),status=root.querySelector('select').value;const rows=records.filter(r=>(status==='전체'||r.status===status)&&[r.studentName,r.school,r.item,r.reason].join(' ').toLowerCase().includes(q));const done=records.filter(r=>r.status==='전달 완료');
 root.querySelector('[data-rw-count=pending]').textContent=records.filter(r=>r.status==='전달 예정').length+'건';
 root.querySelector('[data-rw-count=done]').textContent=done.length+'건';
 root.querySelector('[data-rw-count=value]').textContent=money(done.reduce((sum,r)=>sum+r.amount,0));
 root.querySelectorAll('[data-rw-filter]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.rwFilter===status)));

 root.querySelector('.rw-table').innerHTML=rows.length?`<table><thead><tr><th>학생 / 학교</th><th>리워드 / 지급 사유</th><th>금액</th><th>전달 상태</th><th>구두 승인 기록</th><th>입력 정보</th></tr></thead><tbody>${rows.map(r=>`<tr><td><button class="rw-student" data-edit="${esc(r.id)}">${student(r)}<span>↗</span></button><div class="rw-school">${school(r)}</div></td><td data-label="지급 품목"><strong>${esc(r.item)}</strong><small>${esc(r.kind)} · ${r.quantity}개</small><span class="rw-tag">${esc(r.reason)}</span></td><td class="rw-money" data-label="금액">${money(r.amount)}</td><td data-label="전달 상태"><span class="rw-status ${r.status==='전달 완료'?'done':r.status==='취소'?'cancel':''}">${esc(r.status)}</span><small>${esc(r.deliveredAt||'전달일 미정')}</small></td><td data-label="승인자">${esc(r.approver||'기록 없음')}<small>${esc(r.approvalDate||'')}</small></td><td data-label="입력자">${person(r.createdBy)}<small>${time(r.createdAt)}</small></td></tr>`).join('')}</tbody></table>`:`<div class="rw-empty"><strong>${records.length?'검색 조건에 맞는 내역이 없습니다.':'아직 등록된 리워드가 없습니다.'}</strong><p>${records.length?'검색어나 전달 상태를 변경해 보세요.':'리워드 등록에서 학생과 지급할 품목을 선택하세요.'}</p></div>`;
}
function edit(existing){if(loading)return;const r=existing||{id:crypto.randomUUID(),version:0,quantity:1,amount:0,reason:'친구 추천',kind:'기프티콘',status:'전달 예정'};const options=(list,value,empty)=>`${empty?'<option value="">'+empty+'</option>':''}${list.map(v=>`<option value="${esc(v)}" ${v===value?'selected':''}>${esc(v)}</option>`).join('')}`;
const input=(key,type='text',attrs='')=>`<label>${names[key]}<input name="${key}" type="${type}" value="${esc(r[key]??'')}" ${attrs}></label>`;
const select=(key,list,empty='')=>`<label>${names[key]}<select name="${key}">${options(list,r[key],empty)}</select></label>`;
const area=key=>`<label class="rw-wide">${names[key]}<textarea name="${key}" rows="2" maxlength="2000">${esc(r[key]||'')}</textarea></label>`;
const roster=students.slice();if(existing&&!roster.some(s=>s.id===r.studentId))roster.push({id:r.studentId,name:r.studentName,school:r.school,grade:r.grade});
 dialog.innerHTML=`<form><header><div><h3>${existing?'리워드 상세':'리워드 등록'}</h3><p>${esc(month)} 기록 · 승인 기록은 선택 사항입니다.</p></div><button type="button" data-close aria-label="닫기">✕</button></header><div class="rw-form-body"><fieldset><legend>학생과 보상</legend><div class="rw-grid"><label class="rw-wide">재원생 검색<input type="search" data-student-search placeholder="이름 또는 학교로 찾기" aria-label="리워드 재원생 검색"></label><label class="rw-wide">지급 대상<select name="studentId" required><option value="">학생을 선택하세요</option>${roster.map(s=>`<option value="${esc(s.id)}" ${s.id===r.studentId?'selected':''}>${esc(s.name)} · ${esc(s.school)} ${esc(s.grade)}</option>`).join('')}</select></label>${select('reason',['친구 추천','성적 향상','기타'])}${select('kind',['기프티콘','사은품','기타'])}${input('item','text','required maxlength="200" placeholder="예: 편의점 기프티콘"')}${input('quantity','number','required min="1" max="10000" step="1"')}${input('amount','number','required min="0" max="100000000" step="1"')}<p class="rw-help">금액은 수량을 포함한 총 지급 금액입니다.</p>${area('detail')}</div></fieldset><fieldset><legend>전달 정보</legend><div class="rw-grid">${select('status',['전달 예정','전달 완료','취소'])}${select('deliveryMethod',['문자','카카오톡','직접 전달','기타'],'선택 안 함')}${input('deliveredAt','date')}</div></fieldset><fieldset><legend>구두 승인 기록 <span>선택</span></legend><p class="rw-help">전달받은 승인 내용을 남기는 용도입니다. 승인 기록 없이도 저장·전달 완료할 수 있습니다.</p><div class="rw-grid">${select('approver',['대표님','원장님','부원장님'],'기록 없음')}${input('approvalDate','date')}${area('approvalNote')}</div></fieldset><fieldset><legend>결제 및 비고</legend><div class="rw-grid">${input('cardCompany','text','maxlength="40" placeholder="예: 신한카드"')}${input('cardLast4','text','inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="끝 4자리"')}${area('note')}</div></fieldset>${existing?`<details class="rw-history"><summary>입력·수정 이력 ${Object.keys(r.history||{}).length}건</summary><p>최초 입력 ${time(r.createdAt)} · ${person(r.createdBy)}</p>${Object.values(r.history||{}).reverse().map(h=>`<article><strong>${time(h.at)} · ${person(h.by)}</strong><ul>${h.changes.map(c=>`<li>${esc(names[c.field]||c.field)}: ${esc(c.field==='studentId'?'학생 선택':String(c.before||'—')+' → '+String(c.after||'—'))}</li>`).join('')}</ul></article>`).join('')}</details>`:''}<p class="rw-error" role="alert"></p></div><footer><span>입력자와 수정 이력은 자동 기록됩니다.</span><button type="submit" class="rw-primary">저장</button></footer></form>`;
 const editingDialog=dialog;
 const form=dialog.querySelector('form');dialog.querySelector('[data-close]').onclick=()=>dialog.close();dialog.querySelector('[data-student-search]').oninput=e=>{const q=e.target.value.trim().toLowerCase();for(const o of form.elements.studentId.options)o.hidden=!!o.value&&!o.selected&&!o.text.toLowerCase().includes(q);};
 let saving=false;form.onsubmit=async e=>{e.preventDefault();if(saving)return;const record=Object.fromEntries(new FormData(form));record.amount=Number(record.amount);record.quantity=Number(record.quantity);saving=true;dialog.oncancel=e=>e.preventDefault();form.querySelectorAll('button,input,select,textarea').forEach(e=>e.disabled=true);try{await api('saveDeskReward',{month,id:r.id,version:r.version,record});if(dialog!==editingDialog)return;dialog.close();await load();if(dialog===editingDialog)root.querySelector('.rw-message').textContent='리워드를 저장했습니다.';}catch(e){form.querySelector('.rw-error').textContent=e.message;}finally{saving=false;editingDialog.oncancel=null;form.querySelectorAll('button,input,select,textarea').forEach(e=>e.disabled=false);}};
 dialog.showModal();
}
window.resetStudentRewards=function(){
 ++epoch;
 if(dialog?.open) dialog.close();
 dialog?.remove();
 root?.replaceChildren();
 root=dialog=null;
 records=[];students=[];loaded=loading=false;
};
window.ensureStudentRewards=function(){if(!root)init();if(!loaded&&!loading)load();};
})();
