// Student-level assignments share the Desk ledger's identity resolution, independently of the monthly difficulty.
(() => {
  'use strict';
  const filters = document.querySelector('#tuitionStudentListPanel .tr-ledger-filters');
  if (!filters) return;
  const esc = escapeHtml;
  const key = name => formatStudentName(name).normalize('NFC');
  const account = () => state.cloudIdentity?.uid || state.firebaseUser?.uid || '';
  const month = () => state.tuition.selectedMonth;
  let rows = new Map(), staff = new Map(), status = 'idle', generation = 0;
  let currentMonth = '', currentAccount = '', editor = null, lastRead = 0;

  const top = document.createElement('div');
  top.className = 'ta-grade-row';
  const grade = filters.firstElementChild;
  filters.prepend(top);
  top.append(grade);
  const controls = document.createElement('div');
  controls.className = 'ta-filter';
  controls.innerHTML = `<label for="tuitionAssigneeFilter">담당자</label>
    <select id="tuitionAssigneeFilter" aria-label="담당자 필터"><option value="">전체</option></select>
    <button type="button" hidden>다시 조회</button>`;
  top.append(controls);
  const filter = controls.querySelector('select');
  const retry = controls.querySelector('button');
  filter.onchange = () => {
    filter.classList.toggle('ta-selected', !!filter.value);
    applyTuitionLocalFilters_();
  };
  retry.onclick = () => { load(); refreshRows(); };
  function options() {
    const previous = filter.value;
    filter.replaceChildren(new Option('전체', ''), new Option('미지정', 'none'));
    if (staff.has(account())) filter.add(new Option('내 담당 학생', 'mine'));
    for (const person of staff.values()) {
      filter.add(new Option(person.name + (person.active ? '' : ' (비활성)'), 'uid:' + person.uid));
    }
    if (previous && ![...filter.options].some(option => option.value === previous))
      filter.add(new Option('이전 담당자', previous));
    filter.value = previous;
    filter.classList.toggle('ta-selected', !!previous);
  }
  const filtered = () => !!filter.value;
  const matches = name => {
    if (!filtered()) return true;
    const item = rows.get(key(name));
    if (status !== 'ready' || !item?.studentId) return false;
    if (filter.value === 'none') return !item.uids.length;
    return item.uids.includes(filter.value === 'mine' ? account() : filter.value.slice(4));
  };
  const notice = () => !filtered() || status === 'ready' ? '' : status === 'error'
    ? '담당자를 불러오지 못했습니다. 담당자 필터 옆에서 다시 조회해 주세요.' : '담당자를 불러오는 중입니다.';
  const personLabel = uid => {
    const person = staff.get(uid);
    return person ? person.name + (person.active ? '' : ' (비활성)') : '이전 담당자';
  };
  function button(value) {
    const name = key(value), item = rows.get(name);
    const names = item?.uids.map(personLabel) || [];
    let label = names.length > 2 ? names[0] + ' 외 ' + (names.length - 1) + '명' : names.join(' · ') || '담당자 지정';
    const disabled = status !== 'error' && (status !== 'ready' || !item?.studentId);
    if (status === 'error') label = '담당자 다시 조회';
    else if (status !== 'ready') label = '담당자 조회 중';
    else if (!item?.studentId) label = '학생 연결 확인';
    const description = name + ' ' + (disabled && status === 'ready' ? '설정 센터에서 학생 연결을 확인해 주세요.'
      : names.length && !disabled && status === 'ready' ? '담당자 변경 · ' + names.join(', ') : label);
    return `<button type="button" class="ta-owner${names.length ? ' ta-assigned' : ''}"
      data-ta-student="${esc(name)}" title="${esc(description)}" aria-label="${esc(description)}"
      ${disabled ? 'disabled' : 'aria-haspopup="dialog"'}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
        <circle cx="9" cy="7" r="4"/><path d="M2 21v-2a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v2"/>
        <path d="${names.length ? 'M16 4a4 4 0 0 1 0 7m2 3a6 6 0 0 1 4 6' : 'M19 7v8m-4-4h8'}"/>
      </svg><span>${esc(label)}</span></button>`;
  }
  function refreshRows() {
    if (filtered()) return renderTuitionStudentRows();
    // A late response must not replace a status editor, selection or other cells.
    tuitionStudentBodyEl.querySelectorAll('[data-ta-student]').forEach(el => {
      const focused = document.activeElement === el, parent = el.parentElement;
      el.outerHTML = button(el.dataset.taStudent);
      if (focused) parent.querySelector('[data-ta-student]')?.focus({preventScroll:true});
    });
  }
  function reset() {
    generation++;
    status = 'idle';
    currentAccount = currentMonth = '';
    rows.clear();
    staff.clear();
    editor = null;
    dialog.close();
    dialog.replaceChildren();
    filter.value = '';
    filter.disabled = true;
    retry.hidden = true;
    options();
    refreshRows();
  }
  function ensureLoaded() {
    if (currentAccount !== account() || currentMonth !== month() || status === 'idle' ||
        (status === 'ready' && !editor && Date.now() - lastRead > 60000)) load();
  }
  async function load() {
    if (currentAccount !== account()) reset();
    if (!month() || !account()) return;
    const ticket = ++generation;
    currentMonth = month();
    currentAccount = account();
    rows.clear();
    status = 'loading';
    retry.hidden = true;
    filter.disabled = true;
    if (editor && !editor.saving) dialog.close();
    const valid = () => ticket === generation && currentMonth === month() && currentAccount === account();
    try {
      const result = await runServer('getTuitionAssignees', {monthName:currentMonth, account:currentAccount});
      if (!valid()) return;
      if (!result?.success || !Array.isArray(result.rows) || !Array.isArray(result.staff)) throw Error();
      staff = new Map(result.staff.map(person => [person.uid, person]));
      rows = new Map(result.rows.map(row => [key(row.studentName), row]));
      options();
      lastRead = Date.now();
      status = 'ready';
    } catch {
      if (!valid()) return;
      status = 'error';
      retry.hidden = false;
    }
    filter.disabled = false;
    refreshRows();
  }

  const dialog = document.createElement('dialog');
  dialog.id = 'tuitionAssigneeDialog';
  dialog.setAttribute('aria-labelledby', 'taTitle');
  document.body.append(dialog);
  dialog.oncancel = event => { if (editor?.saving) event.preventDefault(); };
  dialog.onclose = () => { if (!dialog.open) { editor = null; dialog.replaceChildren(); } };
  tuitionStudentBodyEl.addEventListener('click', event => {
    const trigger = event.target.closest('[data-ta-student]');
    if (!trigger || trigger.disabled) return;
    event.stopPropagation();
    if (status === 'error') return retry.click();
    const name = trigger.dataset.taStudent, item = rows.get(name);
    if (!item?.studentId || currentMonth !== month() || currentAccount !== account()) return;
    const student = state.tuition.allRows.find(row => key(row.studentName) === name);
    const draft = { name, item, month:month(), account:account(), saving:false };
    editor = draft;
    const candidates = [...staff.values()].filter(p => p.active).map(p => p.uid)
      .concat(item.uids.filter(uid => !staff.get(uid)?.active));
    dialog.innerHTML = `<form>
      <header><h2 id="taTitle">담당자 지정</h2><button type="button" data-close aria-label="닫기">×</button></header>
      <div class="ta-student"><b>${esc(name)}</b> ${esc([student?.school, student?.grade].filter(Boolean).join(' '))}</div>
      <p>여러 명을 선택할 수 있습니다. 모든 정산 월에 적용됩니다.</p>
      <div class="ta-tools"><strong>데스크 직원 <span role="status"></span></strong>
        <button type="button" data-clear>선택 해제</button></div>
      ${candidates.length > 8 ? '<input type="search" placeholder="직원 이름 검색" aria-label="직원 이름 검색">' : ''}
      <div class="ta-people" role="group" aria-label="데스크 직원">
        ${candidates.map(uid => `<label><input type="checkbox" value="${esc(uid)}" ${item.uids.includes(uid) ? 'checked' : ''}>
        <span>${esc(personLabel(uid))}</span><small>${esc(staff.get(uid)?.position || '')}</small></label>`).join('')}
        <p data-empty>${candidates.length ? '검색 결과가 없습니다.' : '지정할 수 있는 데스크 직원이 없습니다.'}</p>
      </div>
      <p role="alert"></p>
      <footer><button type="button" data-close>취소</button><button type="submit">저장</button></footer>
    </form>`;
    const form = dialog.querySelector('form');
    const checks = [...form.querySelectorAll('[type=checkbox]')];
    const checked = () => checks.filter(el => el.checked).map(el => el.value);
    const submit = form.querySelector('[type=submit]'), clear = form.querySelector('[data-clear]');
    const search = form.querySelector('[type=search]'), error = form.querySelector('[role=alert]');
    function update() {
      const selected = checked();
      form.querySelector('[role=status]').textContent = selected.length + '명 선택';
      clear.disabled = !selected.length;
      submit.disabled = selected.length === item.uids.length && selected.every(uid => item.uids.includes(uid));
      submit.textContent = !selected.length && item.uids.length ? '담당자 해제' : '저장';
      const query = search?.value.trim() || '';
      checks.forEach(el => { el.parentElement.hidden = !personLabel(el.value).includes(query); });
      form.querySelector('[data-empty]').hidden = checks.some(el => !el.parentElement.hidden);
    }
    form.oninput = update;
    clear.onclick = () => { checks.forEach(el => { el.checked = false; }); update(); };
    form.querySelectorAll('[data-close]').forEach(el => { el.onclick = () => dialog.close(); });
    form.onsubmit = async event => {
      event.preventDefault();
      if (draft.saving || submit.disabled || draft !== editor) return;
      if (draft.reload) { dialog.close(); retry.click(); return; }
      const valid = () => editor === draft && draft.account === account() && draft.month === month();
      if (!valid()) { dialog.close(); return; }
      const uids = checked();
      draft.saving = true;
      for (const el of form.elements) el.disabled = true;
      submit.textContent = '저장 중…';
      error.textContent = '';
      try {
        const result = await runServer('saveTuitionAssignees', {
          studentName:name, studentId:item.studentId, monthName:draft.month, uids,
          revision:item.revision, clientRequestId:buildClientRequestId_('saveTuitionAssignees')
        });
        if (!valid()) { if (editor === draft) dialog.close(); return; }
        if (!result?.success) {
          draft.reload = result?.stale;
          throw Error(result?.message || '담당자를 저장하지 못했습니다.');
        }
        dialog.close();
        if (rows.get(name) === item) {
          rows.set(name, {...item, uids:result.uids, revision:result.revision});
          refreshRows();
        } else load();
        TuitionRedesign.toast(name + (uids.length ? ' 학생의 담당자를 저장했습니다.' : ' 학생의 담당자를 해제했습니다.'));
      } catch (e) {
        if (!valid()) { if (editor === draft) dialog.close(); return; }
        draft.saving = false;
        for (const el of form.elements) el.disabled = draft.reload && !el.matches('[data-close],[type=submit]');
        update();
        if (draft.reload) { clear.disabled = true; submit.textContent = '다시 조회'; }
        error.textContent = e.message || '저장하지 못했습니다. 다시 시도해 주세요.';
      }
    };
    update();
    dialog.showModal();
    (search || checks[0] || form.querySelector('[data-close]')).focus({preventScroll:true});
  });
  window.TuitionAssignees = { load, ensureLoaded, reset, button, matches, filtered, notice };
  if (state.tuition.ledgerMonth && state.tuition.allRows?.length) { load(); renderTuitionStudentRows(); }
})();
