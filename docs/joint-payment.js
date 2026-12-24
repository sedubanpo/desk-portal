// Server prices the plan on input, then checks the same plan again on explicit save.
(() => {
  const modal=document.getElementById('tuitionPaymentModal');
  const modes=document.getElementById('jointMode');
  const box=document.getElementById('jointPayment');
  const $=selector=>box.querySelector(selector);
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const won=value=>Math.round(value).toLocaleString('ko-KR')+'원';
  const balance=n=>n<0?'이월 '+won(-n):n>0?'미납 '+won(n):'정산 완료';
  const methods=['현장카드','현금','계좌이체','서울페이','기타'];
  const active=()=>modal.classList.contains('is-joint');
  let generation=0,revision=0,timer,all,selected,base,review,busy;

  function mode(joint) {
    modal.classList.toggle('is-joint',joint);
    box.hidden=!joint;
    modes.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String((b.dataset.mode==='joint')===joint)));
  }
  function cancelPreview() {
    clearTimeout(timer);
    revision++;
    review=null;
  }
  function reset(available) {
    generation++;
    cancelPreview();
    mode(false);
    modes.hidden=!available;
    box.replaceChildren();
    all=selected=base=null;
    busy=false;
    modes.querySelectorAll('button').forEach(b=>b.disabled=false);
  }
  function status(message,error=false,retry=false) {
    $('#jointStatus').textContent=message;
    $('#jointStatus').classList.toggle('error',error);
    $('#jpRetry').hidden=!retry;
  }
  function lock(value) {
    busy=state.tuition.savingPayment=value;
    $('#jointFields').disabled=value;
    modes.querySelectorAll('button').forEach(b=>b.disabled=value);
    $('#jointAction').disabled=value||!review;
  }
  async function request(method,payload) {
    const result=await runServer(method,payload);
    if (!result?.success) throw Object.assign(Error(result?.message||'수납 정보를 확인하지 못했습니다.'),{rejected:true});
    return result;
  }
  async function start() {
    const seq=++generation;
    base={monthName:state.tuition.selectedMonth,studentName:formatStudentName(state.tuition.paymentTarget.studentName)};
    box.innerHTML='<p role="status">형제·자매와 학생별 미납액을 확인하고 있습니다…</p>';
    try {
      const result=await request('getTuitionJointOptions',base);
      if (seq!==generation) return;
      all=result.people;
      const primary=all.find(p=>p.name===base.studentName);
      if (!primary) throw Error('기준 학생의 수납 정보를 다시 확인해 주세요.');
      const siblings=all.filter(p=>p.related&&p.id!==primary.id);
      // Never silently take a subset of an oversized family or choose between aliases.
      const distinct=new Set(siblings.map(p=>p.id)).size===siblings.length;
      selected=[primary];
      if (distinct && siblings.length<=5) selected.push(...siblings.map(p=>({...p,automatic:true})));
      box.innerHTML=`
        <fieldset id="jointFields">
          <div class="jp-head">
            <strong>함께 납부할 학생 <span id="jpCount"></span></strong>
            <button type="button" data-jp="search" aria-expanded="false" aria-controls="jpChooser">＋ 학생 추가</button>
          </div>
          <div id="jpStudents"></div>
          <div id="jpChooser" hidden>
            <input type="search" id="jpSearch" placeholder="형제·자매 이름 검색" autocomplete="off" aria-label="형제·자매 이름 검색">
            <div id="jpMatches"></div>
          </div>
          <div class="jp-grid">
            <label>납부일<input type="date" id="jpDate"></label>
            <div><span id="jpBranchLabel">관</span><input type="hidden" id="jpBusiness">
              <div class="tuition-business-buttons" role="group" aria-labelledby="jpBranchLabel"></div>
            </div>
          </div>
          <div class="jp-head">
            <strong>결제 내역</strong>
            <button type="button" data-jp="fill">미납액 채우기</button>
          </div>
          <div id="jpLines"></div>
          <div class="jp-tools">
            <button type="button" data-jp="line">＋ 결제 추가</button>
            <button type="button" data-jp="cash">＋ 현금</button>
            <button type="button" data-jp="memo" aria-expanded="false" aria-controls="jpNote">＋ 공통 메모</button>
          </div>
          <input id="jpNote" hidden maxlength="300" aria-label="공통 메모" placeholder="모든 배분 내역에 표시할 메모">
        </fieldset>
        <div id="jpSummary"></div>
        <div id="jpPlan"></div>
        <div class="jp-actions">
          <div><span id="jointStatus" role="status" aria-live="polite"></span>
            <button type="button" id="jpRetry" data-jp="recalculate" hidden>다시 계산</button></div>
          <button type="button" id="jointAction" disabled>공동 수납 저장</button>
        </div>`;
      $('#jpDate').value=tuitionPaymentPaidAtEl.value||getTodayDateKey_();
      bindTuitionBusiness_($('#jpBusiness'))(tuitionPaymentBusinessEl.value||'반포');
      addLine();
      drawStudents();
      $('#jpChooser').hidden ? $('[data-amount]').focus({preventScroll:true}) : $('#jpSearch').focus({preventScroll:true});
    } catch (error) {
      if (seq===generation) box.innerHTML='<p role="alert">'+esc(error.message)+'</p><button type="button" data-jp="retry">다시 조회</button>';
    }
  }
  function chooser(open) {
    $('#jpChooser').hidden=!open;
    $('[data-jp=search]').setAttribute('aria-expanded',String(open));
    $('[data-jp=search]').textContent=open?'검색 닫기':'＋ 학생 추가';
    if (open) { matches(); $('#jpSearch').focus({preventScroll:true}); }
  }
  function drawStudents() {
    $('#jpCount').textContent=selected.length+'명';
    $('#jpStudents').innerHTML=`<div class="jp-cols" aria-hidden="true"><span>학생</span><span>수납 전</span><span>이번 수납</span><span>수납 후</span></div>`+
      selected.map((p,i)=>`<div class="jp-person">
        <div><b>${esc(p.name)}</b> ${p.automatic?'<span class="jp-auto" title="보호자 연락처 일치">자동 선택</span>':''}
          <small>${esc(p.school)} ${esc(p.grade)} · 당월 수업료 ${won(p.incurred)}</small></div>
        <span data-label="수납 전">${balance(p.balance)}</span>
        <strong data-label="이번 수납" data-share>–</strong>
        <span data-label="수납 후" data-after>–</span>
        ${i?`<button type="button" data-jp="remove" data-index="${i}" aria-label="${esc(p.name)} 제외">제외</button>`:'<small>기준</small>'}
      </div>`).join('');
    $('#jpSearch').value='';
    chooser(selected.length===1);
    invalidate();
  }
  function matches() {
    const term=$('#jpSearch').value.trim();
    const list=all.filter(p=>!selected.some(s=>s.id===p.id)&&(term?p.name.includes(term):p.related)).slice(0,10);
    $('#jpMatches').innerHTML=selected.length>=6?'최대 6명까지 선택할 수 있습니다.':
      list.length?list.map(p=>`<button type="button" data-jp="student" data-index="${all.indexOf(p)}">＋ ${esc(p.name)} ${esc(p.school)} ${esc(p.grade)}${p.related?' · 보호자 연락처 일치':''}</button>`).join(''):
      term?'검색 결과가 없습니다. 학생 연결과 수업 단가, 전월 잔액을 확인해 주세요.':'함께 납부할 형제·자매의 이름을 검색하세요.';
  }
  function toggleCard(line) {
    const card=line.querySelector('select').value==='현장카드';
    line.classList.toggle('jp-noncard',!card);
    line.querySelectorAll('[data-code],[data-card]').forEach(field=>{
      field.closest('label').hidden=!card;
      field.disabled=!card;
      if (!card) field.value='';
    });
  }
  function addLine(method='현장카드') {
    if ($('#jpLines').childElementCount>=10) return;
    $('#jpLines').insertAdjacentHTML('beforeend',`<div class="jp-line">
      <label>결제 구분<select data-method>${methods.map(v=>'<option>'+v+'</option>').join('')}</select></label>
      <label>금액 (원)<input data-amount inputmode="numeric" placeholder="0" aria-describedby="jointStatus" autocomplete="off"></label>
      <label>카드사<input data-card maxlength="60" placeholder="카드사"></label>
      <label>승인번호<input data-code maxlength="60" placeholder="승인번호"></label>
      <button type="button" data-jp="delete">삭제</button></div>`);
    const line=$('#jpLines').lastElementChild;
    line.querySelector('select').value=method;
    toggleCard(line);
    renumber();
  }
  function renumber() {
    const rows=[...box.querySelectorAll('.jp-line')];
    rows.forEach((el,i)=>{
      el.querySelector('button').disabled=rows.length===1;
      el.querySelector('button').setAttribute('aria-label',(i+1)+'번 결제 삭제');
      el.setAttribute('role','group');
      el.setAttribute('aria-label',(i+1)+'번 결제');
    });
    $('[data-jp=line]').disabled=$('[data-jp=cash]').disabled=rows.length>=10;
  }
  function payload() {
    return {...base,students:selected.map(({name,id,automatic})=>({name,id,automatic:!!automatic})),
      paidAt:$('#jpDate').value,business:$('#jpBusiness').value,
      lines:[...box.querySelectorAll('.jp-line')].map(el=>({
        paymentType:el.querySelector('select').value,amount:tuitionWonValue_(el.querySelector('[data-amount]')),
        cardCompany:el.querySelector('[data-card]').value.trim(),approvalNo:el.querySelector('[data-code]').value.trim()
      })),note:$('#jpNote').value.trim()};
  }
  function totals(input) {
    const total=input.lines.reduce((a,l)=>a+l.amount,0), due=selected.reduce((a,p)=>a+p.due,0);
    if (!Number.isSafeInteger(total)) {
      $('#jpSummary').textContent='결제 금액의 숫자와 쉼표 위치를 확인해 주세요.';
      $('[data-jp=fill]').disabled=true;
      return {total,due};
    }
    const excess=total>due;
    $('#jpSummary').innerHTML=`<div>미납 합계 <strong>${won(due)}</strong></div><div>결제 ${input.lines.length}건 <strong>${won(total)}</strong></div>
      <div>${excess?'자동 이월':'남은 미납'} <strong>${won(Math.abs(total-due))}</strong></div>`;
    $('[data-jp=fill]').disabled=selected.length<2||total>=due||input.lines.every(l=>l.amount);
    return {total,due};
  }
  function invalidate() {
    cancelPreview();
    $('#jointAction').disabled=true;
    $('#jpPlan').replaceChildren();
    box.querySelectorAll('[data-share],[data-after]').forEach(cell=>cell.textContent='–');
    const input=payload();
    totals(input);
    if (selected.length<2) return status('함께 납부할 학생을 추가하세요.');
    if (!input.paidAt) return status('납부일을 입력해 주세요.');
    if (input.lines.some(l=>!Number.isSafeInteger(l.amount))) return status('금액은 원 단위 숫자로 입력해 주세요.',true);
    if (input.lines.some(l=>l.amount<1))
      return status('결제액을 입력하면 학생별 수납액을 자동으로 계산합니다.');
    status('학생별 수납액을 계산하고 있습니다…');
    const seq=revision;
    timer=setTimeout(()=>preview(input,seq),350);
  }
  async function preview(input,seq) {
    try {
      const result=await request('previewTuitionJointPayment',input);
      if (seq!==revision) return;
      const plan=result.plan;
      const changed=plan.people.some((p,i)=>p.balance!==selected[i].balance || p.incurred!==selected[i].incurred);
      if (changed) {
        plan.people.forEach((p,i)=>Object.assign(selected[i],p));
        drawStudents();
        return;
      }
      showPlan(plan);
      review={input:JSON.stringify(input),digest:result.digest,id:crypto.randomUUID().replace(/-/g,'')};
      $('#jointAction').disabled=false;
    } catch (error) {
      if (seq===revision) status(error.message,true,true);
    }
  }
  function showPlan(plan) {
    const {people,lines}=plan;
    box.querySelectorAll('.jp-person').forEach((el,i)=>{
      el.querySelector('[data-share]').textContent=won(people[i].amount);
      el.querySelector('[data-after]').textContent=balance(people[i].balanceAfter);
    });
    $('#jpPlan').innerHTML=`<details><summary>결제별 배분 내역</summary>
      <div class="jp-scroll"><table aria-label="결제별 학생 배분액"><thead><tr><th>결제</th>${people.map(p=>'<th>'+esc(p.name)+'</th>').join('')}<th>결제액</th></tr></thead>
      <tbody>${lines.map((l,i)=>`<tr><td>${i+1}. ${esc(l.paymentType)} ${esc(l.cardCompany)}</td>${l.parts.map(a=>'<td>'+(a?won(a):'–')+'</td>').join('')}<td>${won(l.amount)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><th>수납 합계</th>${people.map(p=>'<th>'+won(p.amount)+'</th>').join('')}<th>${won(plan.total)}</th></tr>
      <tr><th>미납 차감</th>${people.map(p=>'<th>'+won(p.applied)+'</th>').join('')}<th>${won(plan.total-plan.excess)}</th></tr>
      ${plan.excess?'<tr><th>이번 이월</th>'+people.map(p=>'<th>'+won(p.carry)+'</th>').join('')+'<th>'+won(plan.excess)+'</th></tr>':''}
      </tfoot></table></div></details>`;
    const headers=[...box.querySelectorAll('#jpPlan thead th')];
    box.querySelectorAll('#jpPlan :is(tbody,tfoot) tr').forEach(row=>{
      [...row.cells].forEach((cell,index)=>{if(index) cell.dataset.column=headers[index].textContent;});
    });
    status(plan.excess?'미납 차감 후 남은 '+won(plan.excess)+'은 당월 실제 수업료 비율로 이월합니다.':
      plan.total<plan.due?'학생별 미납액 비율로 배분했습니다.':'선택한 학생의 미납액이 모두 정산됩니다.');
  }
  async function submit() {
    const input=payload(), form=state.tuition.receiptForm,token=generation;
    if(!form||!sameTuitionReceipt_(form)||!canEnterTuitionReceipt_())return;
    if (!review||JSON.stringify(input)!==review.input) return invalidate();
    lock(true);
    status('최신 발생액을 확인하고 저장하고 있습니다…');
    try {
      const result=await request('appendTuitionJointPayment',{...input,digest:review.digest,clientRequestId:review.id});
      if(token!==generation||!sameTuitionReceipt_(form))return;
      lock(false);
      closeTuitionPaymentModal_(true);
      state.tuition.studentHistoryCache={};
      window.TuitionRedesign?.toast(result.duplicate?'이미 저장된 공동 수납입니다.':'공동 수납을 저장했습니다.');
      refreshTuitionSummary(true,{refreshAccruals:true});
    } catch (error) {
      if(token!==generation||!sameTuitionReceipt_(form))return;
      // On an uncertain network outcome reuse the same transaction ID on retry.
      if (error.rejected) cancelPreview();
      lock(false);
      status(error.message,true,!!error.rejected);
    }
  }
  modes.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if (!button||busy||modes.hidden) return;
    const joint=button.dataset.mode==='joint';
    mode(joint);
    if (joint&&!base) start();
    if (!joint&&!all) {generation++;base=null;}
  });
  box.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if (!b||busy||!active()) return;
    if (b.id==='jointAction') return submit();
    const i=Number(b.dataset.index);
    switch (b.dataset.jp) {
      case 'retry': return start();
      case 'search': return chooser($('#jpChooser').hidden);
      case 'memo':
        $('#jpNote').hidden=!$('#jpNote').hidden;
        b.setAttribute('aria-expanded',String(!$('#jpNote').hidden));
        b.textContent=$('#jpNote').hidden?($('#jpNote').value?'메모 보기':'＋ 공통 메모'):'메모 접기';
        if (!$('#jpNote').hidden) $('#jpNote').focus();
        return;
      case 'student': selected.push(all[i]); return drawStudents();
      case 'remove': selected.splice(i,1); return drawStudents();
      case 'line': case 'cash':
        addLine(b.dataset.jp==='cash'?'현금':'현장카드');
        $('#jpLines').lastElementChild.querySelector('[data-amount]').focus();
        break;
      case 'delete': b.closest('.jp-line').remove(); renumber(); break;
      case 'fill': {
        const {total,due}=totals(payload());
        const empty=[...box.querySelectorAll('[data-amount]')].find(el=>!Number(el.value.replace(/,/g,'')));
        if (empty && due>total) empty.value=(due-total).toLocaleString('ko-KR');
        break;
      }
      case 'recalculate': break;
      default: return;
    }
    invalidate();
  });
  box.addEventListener('change',event=>{if (event.target.id==='jpBusiness') invalidate();});
  box.addEventListener('input',event=>{
    const el=event.target;
    if (el.id==='jpSearch') return matches();
    if (el.matches('[data-method]')) toggleCard(el.closest('.jp-line'));
    if (el.matches('[data-amount]')) {
      const amount=tuitionWonValue_(el,event);
      el.setAttribute('aria-invalid',String(!Number.isSafeInteger(amount)));
      if (Number.isSafeInteger(amount) && /\d/.test(el.value)) formatTuitionWonField_(el, amount.toLocaleString('ko-KR'));
    }
    invalidate();
  });
  window.DeskJoint={reset};
})();
