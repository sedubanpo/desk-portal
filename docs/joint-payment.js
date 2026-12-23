// The shared form only submits the server's reviewed plan. No allocation is posted from the browser.
(() => {
  const modal = document.getElementById('tuitionPaymentModal');
  const modes = document.getElementById('jointMode');
  const box = document.getElementById('jointPayment');
  const $ = selector => box.querySelector(selector);
  const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const won = value => Number(value).toLocaleString('ko-KR')+'원';
  const options = list => list.map(v=>'<option>'+esc(v)+'</option>').join('');
  const balance = n => n<0 ? '이월 '+won(-n) : n>0 ? '미납 '+won(n) : '정산 완료';
  let generation = 0, all, selected, base, review, busy;
  const active = () => modal.classList.contains('is-joint');
  function mode(joint) {
    modal.classList.toggle('is-joint',joint);
    box.hidden = !joint;
    modes.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String((b.dataset.mode==='joint')===joint)));
  }
  function reset(available) {
    generation++;
    mode(false);
    modes.hidden = !available;
    box.replaceChildren();
    all = selected = base = review = null;
    busy = false;
    modes.querySelectorAll('button').forEach(b=>b.disabled=false);
  }
  function status(message,error=false) {
    const el = $('#jointStatus');
    el.textContent = message;
    el.classList.toggle('error',error);
  }
  function lock(value) {
    busy = value;
    $('#jointFields').disabled = value;
    modes.querySelectorAll('button').forEach(b=>b.disabled=value);
    $('#jointAction').disabled = value;
  }
  async function request(method,payload) {
    const result = await runServer(method,payload);
    if (!result?.success) throw Error(result?.message || '수납 정보를 확인하지 못했습니다.');
    return result;
  }
  async function start() {
    const seq = ++generation;
    base = {monthName:state.tuition.selectedMonth, studentName:formatStudentName(state.tuition.paymentTarget.studentName)};
    box.innerHTML = '<p role="status">학생별 발생액과 기존 수납액을 확인하고 있습니다…</p>';
    try {
      const result = await request('getTuitionJointOptions',base);
      if (seq!==generation) return;
      all = result.people;
      selected = [all.find(p=>p.name===base.studentName)];
      box.innerHTML = `
        <fieldset id="jointFields">
          <div class="jp-head"><strong>함께 납부할 학생</strong><span id="jpCount"></span></div>
          <p>전월 잔액과 인트라넷 수업료에서 기존 수납액을 뺀 금액입니다. 안내 금액은 바뀌지 않습니다.</p>
          <div id="jpStudents"></div>
          <input type="search" id="jpSearch" placeholder="형제·자매 이름 검색" autocomplete="off" aria-label="형제·자매 이름 검색">
          <div id="jpMatches"></div>
          <div class="jp-head"><strong>결제 내역</strong><span>귀속 월 ${esc(formatTuitionMonthLabel_(base.monthName))}</span></div>
          <div class="jp-grid">
            <label>납부일<input type="date" id="jpDate" value="${esc(getTodayDateKey_())}"></label>
            <label>사업자<select id="jpBusiness">${options(['반포','반포2관','세곡','압구정','대치'])}</select></label>
          </div>
          <div id="jpLines"></div>
          <button type="button" data-jp="line">＋ 결제 추가</button>
          <label class="jp-note">공통 메모<input id="jpNote" maxlength="300" placeholder="모든 배분 내역에 표시됩니다 (선택)"></label>
          <div id="jpSummary"></div>
          <label id="jpExtra" hidden>초과분을 이월할 학생<select id="jpCredit"></select></label>
        </fieldset>
        <div id="jpPlan"></div>
        <div id="jointStatus" role="status" aria-live="polite"></div>
        <div class="jp-actions"><button type="button" id="jointAction">배분표 확인</button></div>`;
      addLine();
      drawStudents();
    } catch (error) {
      if (seq===generation) box.innerHTML='<p role="alert">'+esc(error.message)+'</p><button type="button" data-jp="retry">다시 조회</button>';
    }
  }
  function drawStudents() {
    $('#jpCount').textContent=selected.length+'명 선택';
    $('#jpStudents').innerHTML=selected.map((p,i)=>`<div class="jp-person">
      <div><b>${esc(p.name)}</b> <small>${esc(p.school)} ${esc(p.grade)}</small>
      <small>발생액·이월 ${won(p.charge)} · 기수납 ${won(p.collected)}</small></div>
      <strong>${balance(p.balance)}</strong>
      ${i?`<button type="button" data-jp="remove" data-index="${i}" aria-label="${esc(p.name)} 제외">제외</button>`:'<small>기준</small>'}
      </div>`).join('');
    $('#jpSearch').value='';
    $('#jpCredit').innerHTML='<option value="">귀속 선택 필요</option><option value="equal">선택 학생에게 균등 배분</option>'+
      selected.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+'에게 전액</option>').join('');
    matches();
    invalidate();
  }
  function matches() {
    const term = $('#jpSearch').value.trim();
    const list = all.filter(p=>!selected.some(s=>s.id===p.id) && (term?p.name.includes(term):p.related)).slice(0,10);
    $('#jpMatches').innerHTML = selected.length===6?'최대 6명까지 선택할 수 있습니다.' :
      list.length ? list.map(p=>`<button type="button" data-jp="student" data-index="${all.indexOf(p)}">＋ ${esc(p.name)} ${esc(p.school)} ${esc(p.grade)}${p.related?' · 보호자 연락처 일치':''}</button>`).join('') :
      term?'배분 가능한 학생이 없습니다. 학생 연결과 수업 단가, 전월 잔액을 확인해 주세요.':'보호자 연락처가 다른 경우 이름으로 검색해 추가하세요.';
  }
  function addLine() {
    if ($('#jpLines').childElementCount>=10) return;
    $('#jpLines').insertAdjacentHTML('beforeend',`<div class="jp-line">
      <label>결제 구분<select data-method>${options(['현장카드','현금','계좌이체','서울페이','기타'])}</select></label>
      <label>금액 (원)<input data-amount inputmode="numeric" placeholder="0" maxlength="14" autocomplete="off"></label>
      <label>카드사<input data-card maxlength="60" placeholder="카드사"></label>
      <label>승인번호<input data-code maxlength="60" placeholder="승인번호"></label>
      <button type="button" data-jp="delete">삭제</button></div>`);
    renumber();
  }
  function renumber() {
    const rows = [...box.querySelectorAll('.jp-line')];
    rows.forEach((el,i)=>{
      el.querySelector('button').disabled=rows.length===1;
      el.querySelector('button').setAttribute('aria-label',(i+1)+'번 결제 삭제');
      el.setAttribute('role','group');
      el.setAttribute('aria-label',(i+1)+'번 결제');
    });
    $('[data-jp="line"]').disabled=rows.length>=10;
  }
  function payload() {
    return {...base,students:selected.map(({name,id})=>({name,id})),paidAt:$('#jpDate').value,business:$('#jpBusiness').value,
      lines:[...box.querySelectorAll('.jp-line')].map(el=>({
        paymentType:el.querySelector('select').value,amount:Number(el.querySelector('[data-amount]').value.replace(/,/g,'')),
        cardCompany:el.querySelector('[data-card]').value.trim(),approvalNo:el.querySelector('[data-code]').value.trim()
      })),note:$('#jpNote').value.trim(),credit:$('#jpCredit').value};
  }
  function invalidate() {
    review=null;
    $('#jpPlan').replaceChildren();
    $('#jointAction').textContent='배분표 확인';
    const {lines,credit} = payload();
    const total=lines.reduce((a,l)=>a+l.amount,0), due=selected.reduce((a,p)=>a+p.due,0);
    const excess=total>due;
    $('#jpExtra').hidden=!excess;
    $('#jpSummary').innerHTML=`<div>미납 합계 <strong>${won(due)}</strong></div><div>결제 ${lines.length}건 <strong>${won(total)}</strong></div>
      <div>${excess?'초과 수납':'남은 미납'} <strong>${won(Math.abs(total-due))}</strong></div>`;
    status(selected.length<2?'함께 납부할 형제·자매를 추가하세요.':excess&&!credit?'초과분의 귀속을 선택한 뒤 배분표를 확인하세요.':
      '일부 납부 시 미납액 비율로 원 단위까지 나눕니다. 결제 순서대로 위 학생부터 배분합니다.');
    $('#jointAction').disabled=selected.length<2 || (excess&&!credit) || lines.some(l=>!Number.isSafeInteger(l.amount)||l.amount<1);
  }
  function showPlan(plan) {
    const {people,lines} = plan;
    $('#jpPlan').innerHTML=`<div class="jp-head"><strong>학생별 배분표</strong><span>${esc(plan.paidAt)} · ${esc(plan.business)}</span></div>
      <div class="jp-scroll"><table aria-label="결제별 학생 배분액"><thead><tr><th>결제</th>${people.map(p=>'<th>'+esc(p.name)+'</th>').join('')}<th>결제액</th></tr></thead>
      <tbody>${lines.map((l,i)=>`<tr><td>${i+1}. ${esc(l.paymentType)} ${esc(l.cardCompany)}</td>${l.parts.map(a=>'<td>'+(a?won(a):'–')+'</td>').join('')}<td>${won(l.amount)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><th>수납 합계</th>${people.map(p=>'<th>'+won(p.amount)+'</th>').join('')}<th>${won(plan.total)}</th></tr>
      <tr><th>수납 후</th>${people.map(p=>'<th>'+balance(p.balanceAfter)+'</th>').join('')}<th></th></tr></tfoot></table></div>`;
    // Repeat column headers inside narrow-screen rows so totals stay visible without sideways scrolling.
    const headers = [...box.querySelectorAll('#jpPlan thead th')];
    box.querySelectorAll('#jpPlan :is(tbody,tfoot) tr').forEach(row=>{
      [...row.cells].forEach((cell,index)=>{ if (index) cell.dataset.column=headers[index].textContent; });
    });
    status('학생별 배분액과 수납 후 잔액을 확인하세요. 입력을 변경하면 배분표를 다시 계산합니다.');
    $('#jointAction').textContent='공동 수납 저장';
    $('#jointAction').scrollIntoView({block:'nearest'});
    $('#jpPlan').setAttribute('tabindex','-1');
    $('#jpPlan').focus({preventScroll:true});
  }
  async function submit() {
    const seq = generation, save=!!review;
    const input = payload();
    if (!input.paidAt) return status('납부일을 입력해 주세요.',true);
    if (save && JSON.stringify(input)!==review.input) return invalidate();
    lock(true);
    state.tuition.savingPayment=save;
    status(save?'발생액을 다시 확인하고 저장하고 있습니다…':'배분액을 계산하고 있습니다…');
    try {
      if (!save) {
        const result = await request('previewTuitionJointPayment',input);
        if (seq!==generation) return;
        const changed=result.plan.people.some((p,i)=>p.balance!==selected[i].balance);
        if (changed) {
          result.plan.people.forEach((p,i)=>Object.assign(selected[i],p));
          drawStudents();
          return status('기존 수납이 변경되어 미납액을 갱신했습니다. 배분표를 다시 확인하세요.',true);
        }
        review={input:JSON.stringify(input),digest:result.digest,id:crypto.randomUUID().replace(/-/g,'')};
        showPlan(result.plan);
      } else {
        const result=await request('appendTuitionJointPayment',{...input,digest:review.digest,clientRequestId:review.id});
        state.tuition.savingPayment=false;
        closeTuitionPaymentModal_();
        state.tuition.studentHistoryCache={};
        window.TuitionRedesign?.toast(result.duplicate?'이미 저장된 공동 수납입니다.':'공동 수납을 저장했습니다.');
        refreshTuitionSummary(true,{refreshAccruals:true});
      }
    } catch (error) {
      if (seq===generation) {
        // Keep the same request ID for uncertain network outcomes. A confirmed
        // balance conflict requires a fresh preview instead of replaying the old plan.
        if (save && /다시 조회|다른 수납이 반영/.test(error.message)) invalidate();
        status(error.message,true);
      }
    } finally {
      if (seq===generation) {state.tuition.savingPayment=false;lock(false);}
    }
  }
  modes.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if (!button || busy || modes.hidden) return;
    const joint=button.dataset.mode==='joint';
    mode(joint);
    if (joint && !base) start();
    if (!joint && !all) {generation++; base=null;}
  });
  box.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if (!b || busy || !active()) return;
    if (b.id==='jointAction') return submit();
    const i=Number(b.dataset.index);
    switch (b.dataset.jp) {
      case 'retry': return start();
      case 'student': selected.push(all[i]); return drawStudents();
      case 'remove': selected.splice(i,1); return drawStudents();
      case 'line': addLine(); $('#jpLines').lastElementChild.querySelector('select').focus(); break;
      case 'delete': b.closest('.jp-line').remove(); renumber(); break;
    }
    invalidate();
  });
  box.addEventListener('input',event=>{
    const el=event.target;
    if (el.id==='jpSearch') return matches();
    if (el.matches('[data-method]')) {
      const card=el.value==='현장카드';
      const line=el.closest('.jp-line');
      line.classList.toggle('jp-noncard',!card);
      line.querySelectorAll('[data-code],[data-card]').forEach(field=>{
        field.closest('label').hidden=!card;
        field.disabled=!card;
        if (!card) field.value='';
      });
    }
    if (el.matches('[data-amount]')) {
      const digits=el.value.replace(/,/g,'');
      if (/^\d+$/.test(digits)) el.value=Number(digits).toLocaleString('ko-KR');
      else el.value='';
    }
    invalidate();
  });
  window.DeskJoint={reset};
})();
