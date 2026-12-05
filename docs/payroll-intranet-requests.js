/* Submit a source correction to the intranet review inbox. No payroll mutations. */
(()=>{
  'use strict';
  const host=document.getElementById('moduleTeacher');
  const actions=host?.querySelector('.payroll-page-actions');
  if(!actions)return;
  const launch=document.createElement('button');
  launch.type='button';launch.className='payroll-analysis-btn pi-launch';launch.textContent='인트라넷 수정 요청';actions.append(launch);
  const dialog=document.createElement('dialog');dialog.className='ps-dialog pi-request';dialog.setAttribute('aria-labelledby','piHeading');
  dialog.innerHTML='<div class="ps-dialog-head"><h2 id="piHeading">인트라넷 수정 요청</h2><button type="button" data-close>닫기</button></div><form><p data-month></p><label>학생·강사·수업일 검색<input type="search" placeholder="학생명, 강사명 또는 2026-11-18"></label><label>요청할 수업<select name="lesson" required></select></label><label>수정 항목<select name="category"><option value="makeup">당취보충 연결</option><option value="discount">할인 적용 범위</option><option value="hours">인정 시수</option><option value="other">기타 수업 정보</option></select></label><label>수정 내용과 근거<textarea name="note" rows="4" minlength="4" maxlength="600" required placeholder="원수업 날짜, 현재 기록과 확인이 필요한 내용을 적어 주세요. 계약 시급이나 계좌번호는 입력하지 마세요."></textarea></label><p>인트라넷 오류 히스토리의 검토 이력에 접수됩니다. 담당자가 확인하기 전까지 원수업과 지급 예상액은 그대로입니다.</p><div role="status" aria-live="polite"></div><button class="payroll-analysis-btn" type="submit">인트라넷에 접수</button></form>';
  document.body.append(dialog);
  const $=q=>dialog.querySelector(q),form=$('form'),select=form.elements.lesson,query=$('input'),note=form.elements.note,
    status=$('[role=status]'),submit=$('[type=submit]');let rows=[],month='',busy=false,generation=0;
  const label=r=>[r.classDateKey,r.start+'–'+r.end,r.name,r.teacher,r.className,r.sourcePending?'확인 필요':''].filter(Boolean).join(' · ');
  function candidates(){
    const terms=query.value.trim().toLowerCase().split(/\s+/).filter(Boolean),old=select.value;
    const hits=rows.filter(r=>terms.every(term=>label(r).toLowerCase().includes(term)));
    select.replaceChildren(new Option(hits.length?hits.length+'건 중 선택하세요':'해당 수업이 없습니다',''));
    for(const r of hits.slice(0,150)) select.add(new Option(label(r),r.rowKey));
    if([...select.options].some(o=>o.value===old))select.value=old;
    status.textContent=hits.length>150?'먼저 150건을 표시합니다. 검색어로 범위를 좁혀 주세요.':'';
    submit.disabled=busy||!select.value;
  }
  query.oninput=candidates;select.onchange=()=>{status.textContent='';submit.disabled=busy||!select.value;};
  launch.onclick=()=>{
    const s=state.currentSummary;
    if(!s?.selectedMonth||s.selectedMonth!==state.selectedMonth||!s.rows?.some(r=>r.source==='intranet')){alert('인트라넷 수업이 있는 정산 월을 먼저 조회하세요.');return;}
    month=s.selectedMonth;rows=s.rows.filter(r=>r.source==='intranet');form.reset();$('p[data-month]').textContent=s.monthLabel+' · 현재 조회한 강사와 과목 기준';candidates();dialog.showModal();query.focus();
  };
  const close=()=>dialog.close();$('[data-close]').onclick=close;
  function clear(){generation++;busy=false;rows=[];month='';form.reset();select.replaceChildren();status.textContent='';submit.disabled=true;query.disabled=select.disabled=note.disabled=form.elements.category.disabled=false;}
  dialog.addEventListener('close',clear);document.addEventListener('payroll-locked',()=>{if(dialog.open)close();});
  form.onsubmit=async e=>{
    e.preventDefault();if(busy||!select.value||!form.reportValidity())return;
    const reason=note.value.trim();if(reason.length<4){status.textContent='수정 근거를 4자 이상 입력하세요.';return;}
    const row=rows.find(r=>r.rowKey===select.value);if(!row||month!==state.currentSummary?.selectedMonth)return;
    const token=generation;busy=true;submit.disabled=query.disabled=select.disabled=note.disabled=form.elements.category.disabled=true;
    status.textContent='접수 중입니다.';
    try{
      const r=await runServer('savePayrollIntranetRequest',{monthName:month,rowKey:row.rowKey,category:form.elements.category.value,note:reason,clientRequestId:crypto.randomUUID()});
      if(token!==generation)return;if(!r?.success)throw Error(r?.message||'접수하지 못했습니다.');
      status.textContent=(r.duplicate?'같은 요청이 이미 있습니다.':'인트라넷에 접수했습니다.')+' '+row.classDateKey+' '+row.name+' · 접수번호 '+r.id.slice(0,12)+' · '+(r.status==='open'?'확인 필요':'처리 완료');
      select.value='';note.value='';
    }catch(err){if(token===generation)status.textContent=String(err.message||'접수 결과를 확인할 수 없습니다. 같은 내용으로 다시 시도하세요.');}
    finally{if(token===generation){busy=false;submit.disabled=!select.value;query.disabled=select.disabled=note.disabled=form.elements.category.disabled=false;}}
  };
})();
