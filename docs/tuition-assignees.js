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
    syncSelection();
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
    if (selected().length) TuitionRedesign.deselectStudents();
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
    syncSelection();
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

  const bar = document.createElement('div');
  bar.className = 'ta-selection';
  bar.hidden = true;
  bar.innerHTML = `<div role="status"><strong></strong><span></span></div>
    <button type="button" data-deselect>선택 해제</button>
    <button type="button" data-batch aria-haspopup="dialog">담당자 일괄 설정</button>`;
  filters.after(bar);
  const batch = bar.querySelector('[data-batch]');
  const selected = () => TuitionRedesign.selectedStudents();
  bar.querySelector('[data-deselect]').onclick = () => TuitionRedesign.deselectStudents();
  function syncSelection() {
    const names = selected();
    bar.hidden = !names.length;
    if (bar.hidden) return;
    const visible = new Set([...tuitionStudentBodyEl.querySelectorAll('[data-tr-select]')].map(cb => cb.dataset.trSelect));
    const outside = names.filter(name => !visible.has(name)).length;
    bar.querySelector('strong').textContent = names.length + '명 선택';
    bar.querySelector('span').textContent = outside ? '현재 화면 밖 ' + outside + '명 포함' : '';
    batch.disabled = status !== 'ready' || currentMonth !== month() || currentAccount !== account();
    batch.textContent = status === 'loading' ? '담당자 조회 중…' : '담당자 일괄 설정';
  }
  batch.onclick = () => {
    if (batch.disabled || status !== 'ready' || currentMonth !== month() || currentAccount !== account()) return;
    const names = selected();
    if (!names.length) return;
    const roster = new Set(state.tuition.allRows.map(row => key(row.studentName)));
    const targets = names.map(name => ({name, item:roster.has(key(name)) ? rows.get(key(name)) : null}));
    openEditor(targets, true);
  };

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
    openEditor([{name,item}], false);
  });

  const operations = {
    add: ['추가', '기존 담당자를 유지하고 선택한 직원을 추가합니다.'],
    replace: ['교체', '기존 담당자를 모두 빼고 선택한 직원으로 교체합니다.'],
    remove: ['일부 해제', '선택한 직원만 담당자에서 해제합니다.'],
    clear: ['전체 해제', '선택한 학생들의 담당자를 모두 해제합니다.']
  };
  function previewUids(mode, previous, chosen) {
    if (mode === 'add') return [...new Set([...previous, ...chosen])].sort();
    if (mode === 'remove') return previous.filter(uid => !chosen.includes(uid));
    if (mode === 'clear') return [];
    return chosen.length ? [...chosen].sort() : previous;
  }
  const same = (a,b) => a.length === b.length && a.every(uid => b.includes(uid));
  const namesOf = uids => uids.map(personLabel).join(' · ') || '미지정';
  function openEditor(targets, bulk) {
    const {name, item} = targets[0];
    const student = !bulk && state.tuition.allRows.find(row => key(row.studentName) === name);
    const draft = { month:month(), account:account(), saving:false };
    editor = draft;
    let mode = bulk ? 'add' : 'replace';
    const unresolved = targets.filter(t => !t.item?.studentId).map(t => t.name);
    const assigned = new Set(targets.flatMap(t => t.item?.uids || []));
    const candidates = [...staff.values()].filter(p => p.active).map(p => p.uid)
      .concat([...assigned].filter(uid => !staff.get(uid)?.active));
    const title = bulk ? '담당자 일괄 설정' : '담당자 지정';
    dialog.classList.toggle('ta-bulk', bulk);
    dialog.innerHTML = `<form>
      <header><h2 id="taTitle">${title}</h2><button type="button" data-close aria-label="닫기">×</button></header>
      ${bulk ? `<div class="ta-targets"><strong>학생 ${targets.length}명 선택</strong>모든 정산 월에 적용됩니다.</div>
        ${unresolved.length ? `<div class="ta-unresolved">학생 연결 확인 필요 · ${esc(unresolved.join(', '))}
          <button type="button" data-exclude>${unresolved.length}명 선택에서 제외</button></div>` : ''}
        <div class="ta-modes" role="group" aria-label="담당자 변경 방식">
          ${Object.entries(operations).map(([id,[label]]) => `<button type="button" data-mode="${id}">${label}</button>`).join('')}
        </div>
        <p class="ta-help"></p>` :
        `<div class="ta-student"><b>${esc(name)}</b> ${esc([student?.school,student?.grade].filter(Boolean).join(' '))}</div>
        <p>여러 명을 선택할 수 있습니다. 모든 정산 월에 적용됩니다.</p>`}
      <div class="ta-tools"><strong>데스크 직원 <span role="status"></span></strong>
        <button type="button" data-clear>선택 해제</button></div>
      ${candidates.length > 8 ? '<input type="search" placeholder="직원 이름 검색" aria-label="직원 이름 검색">' : ''}
      <div class="ta-people" role="group" aria-label="데스크 직원">
        ${candidates.map(uid => `<label><input type="checkbox" value="${esc(uid)}" ${!bulk && assigned.has(uid) ? 'checked' : ''}>
        <span>${esc(personLabel(uid))}</span><small>${esc(staff.get(uid)?.position || '')}</small></label>`).join('')}
        <p data-empty></p>
      </div>
      ${bulk ? `<div class="ta-review"><strong>변경 미리보기</strong><span role="status"></span></div>
        <div class="ta-preview" tabindex="0" role="region" aria-label="학생별 담당자 변경 미리보기">
          <table><thead><tr><th>학생</th><th>현재 담당자</th><th>변경 후</th></tr></thead><tbody></tbody></table>
        </div>` : ''}
      <p role="alert"></p>
      <footer><button type="button" data-close>취소</button><button type="submit">저장</button></footer>
    </form>`;
    const form = dialog.querySelector('form');
    const checks = [...form.querySelectorAll('[type=checkbox]')];
    const checked = () => checks.filter(el => el.checked).map(el => el.value);
    const submit = form.querySelector('[type=submit]'), clear = form.querySelector('[data-clear]');
    const search = form.querySelector('[type=search]'), error = form.querySelector('[role=alert]');
    const modes = [...form.querySelectorAll('[data-mode]')];
    const preview = form.querySelector('tbody');
    function update() {
      const chosen = checked(), query = search?.value.trim() || '';
      const removing = mode === 'remove', clearing = mode === 'clear';
      form.querySelector('.ta-tools [role=status]').textContent = chosen.length + '명 선택';
      clear.disabled = !chosen.length;
      form.querySelector('.ta-tools').hidden = clearing;
      form.querySelector('.ta-people').hidden = clearing;
      if (search) search.hidden = clearing;
      checks.forEach(el => {
        const available = !bulk || (removing ? assigned.has(el.value) : staff.get(el.value)?.active);
        el.parentElement.hidden = !available || !personLabel(el.value).includes(query);
      });
      const empty = form.querySelector('[data-empty]');
      empty.hidden = checks.some(el => !el.parentElement.hidden);
      empty.textContent = query ? '검색 결과가 없습니다.' : removing ? '해제할 담당자가 없습니다.' : '지정할 수 있는 데스크 직원이 없습니다.';
      if (!bulk) {
        submit.disabled = same(chosen, item.uids);
        submit.textContent = !chosen.length && item.uids.length ? '담당자 해제' : '저장';
        return;
      }
      modes.forEach(el => el.setAttribute('aria-pressed', String(mode === el.dataset.mode)));
      form.querySelector('.ta-help').textContent = operations[mode][1];
      let changed = 0;
      preview.innerHTML = targets.map(({name,item}) => {
        if (!item?.studentId) return `<tr><th>${esc(name)}</th><td colspan="2">학생 연결 확인 필요</td></tr>`;
        const next = previewUids(mode, item.uids, chosen);
        const differs = !same(next, item.uids);
        if (differs) changed++;
        return `<tr class="${differs ? 'ta-changed' : ''}"><th scope="row">${esc(name)}</th>
          <td>${esc(namesOf(item.uids))}</td><td>${differs ? esc(namesOf(next)) : '변경 없음'}</td></tr>`;
      }).join('');
      form.querySelector('.ta-review span').textContent = targets.length + '명 중 ' + changed + '명 변경';
      submit.disabled = !changed || !!unresolved.length;
      submit.classList.toggle('ta-remove', removing || clearing);
      submit.textContent = (changed ? changed + '명 ' : '') + '담당자 ' + (removing || clearing ? '해제' : operations[mode][0]);
    }
    form.oninput = update;
    function clearChecks() { checks.forEach(el => { el.checked = false; }); }
    clear.onclick = () => { clearChecks(); update(); };
    modes.forEach(el => {
      el.onclick = () => {
        if (mode === el.dataset.mode) return;
        const assigning = value => value === 'add' || value === 'replace';
        if (!assigning(mode) || !assigning(el.dataset.mode)) clearChecks();
        mode = el.dataset.mode;
        if (search) search.value = '';
        update();
      };
    });
    const exclude = form.querySelector('[data-exclude]');
    if (exclude) exclude.onclick = () => {
      dialog.close();
      TuitionRedesign.deselectStudents(unresolved);
      if (selected().length) batch.click();
    };
    form.querySelectorAll('[data-close]').forEach(el => { el.onclick = () => dialog.close(); });
    form.onsubmit = async event => {
      event.preventDefault();
      if (draft.saving || submit.disabled || draft !== editor) return;
      if (draft.reload) { dialog.close(); retry.click(); return; }
      const valid = () => editor === draft && draft.account === account() && draft.month === month();
      if (!valid()) { dialog.close(); return; }
      const method = bulk ? 'batchUpdateTuitionAssignees' : 'saveTuitionAssignees';
      const records = targets.map(t => ({studentName:t.name, studentId:t.item.studentId, revision:t.item.revision}));
      const uids = checked();
      const payload = bulk ? {mode, targets:records} : records[0];
      draft.saving = true;
      for (const el of form.elements) el.disabled = true;
      submit.textContent = '저장 중…';
      error.textContent = '';
      try {
        const result = await runServer(method, {
          ...payload, monthName:draft.month, uids, clientRequestId:buildClientRequestId_(method)
        });
        if (!valid()) { if (editor === draft) dialog.close(); return; }
        if (!result?.success) {
          draft.reload = result?.stale;
          throw Error(result?.message || '담당자를 저장하지 못했습니다.');
        }
        dialog.close();
        const changes = bulk ? result.changes : [{ studentId:item.studentId, uids:result.uids, revision:result.revision }];
        const updated = new Map(changes.map(change => [change.studentId, change]));
        const upToDate = targets.every(t => rows.get(key(t.name)) === t.item);
        if (upToDate) {
          for (const t of targets) {
            const change = updated.get(t.item.studentId);
            if (change) rows.set(key(t.name), {...t.item, ...change});
          }
        }
        if (bulk) TuitionRedesign.deselectStudents();
        if (upToDate) refreshRows();
        else load();
        TuitionRedesign.toast(bulk ? '학생 ' + changes.length + '명의 담당자를 변경했습니다.' :
          name + (uids.length ? ' 학생의 담당자를 저장했습니다.' : ' 학생의 담당자를 해제했습니다.'));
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
    (modes[0] || search || checks[0] || form.querySelector('[data-close]')).focus({preventScroll:true});
  }
  window.TuitionAssignees = { load, ensureLoaded, reset, button, matches, filtered, notice, syncSelection };
  if (state.tuition.ledgerMonth && state.tuition.allRows?.length) { load(); renderTuitionStudentRows(); }
})();
