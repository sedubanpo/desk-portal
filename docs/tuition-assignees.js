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

  // The directory has no separate role for cleaning staff. Keep the initial
  // exception tied to the approved account, without publishing staff names or IDs.
  const defaultHiddenKey = '856dd6b320a0601a06a81e3c559125dffb1f7af9c0dc2518ddd1c091eab908c5';
  const visibilityKey = () => 'desk:tuition:assignee-visibility:v1:' + account();
  let defaults = new Set(), visibility = new Map();
  const visibleStaff = uid => visibility.get(uid) ?? !defaults.has(uid);
  function savedVisibility() {
    try {
      const entries = JSON.parse(localStorage.getItem(visibilityKey()) || '[]');
      return new Map(entries.filter(pair => Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'boolean'));
    } catch { return new Map(); }
  }
  async function hiddenByDefault(people) {
    const excluded = new Set();
    if (window.crypto?.subtle) {
      await Promise.all(people.map(async ({uid}) => {
        if (await hashDeskLoginAlias_('tuition-summary:' + uid) === defaultHiddenKey) excluded.add(uid);
      }));
    }
    return excluded;
  }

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
    tuitionStudentBodyEl.closest('.tuition-table-wrap')?.scrollTo(0, 0);
  };
  retry.onclick = () => { load(); refreshRows(); };
  function options() {
    const group = selectedGroup();
    const previous = group.startsWith('uid:') && !visibleStaff(group.slice(4)) ? '' : filter.value;
    filter.replaceChildren(new Option('전체', ''), new Option('미지정', 'none'));
    if (status === 'ready' && state.tuition.allRows?.some(row => !rows.get(key(row.studentName))?.studentId))
      filter.add(new Option('학생 연결 확인', 'unlinked'));
    if (staff.has(account()) && visibleStaff(account())) filter.add(new Option('내 담당 학생', 'mine'));
    for (const person of staff.values()) {
      if (!visibleStaff(person.uid)) continue;
      filter.add(new Option(person.name + (person.active ? '' : ' (비활성)'), 'uid:' + person.uid));
    }
    const former = new Set([...rows.values()].flatMap(row => row.uids).filter(uid => !staff.has(uid)));
    for (const uid of former) {
      if (visibleStaff(uid)) filter.add(new Option(personLabel(uid), 'uid:' + uid));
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
    if (status !== 'ready') return false;
    if (filter.value === 'unlinked') return !item?.studentId;
    if (!item?.studentId) return false;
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
    renderSummary();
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
    summaryScope = [];
    summaryNotice = '';
    rows.clear();
    staff.clear();
    defaults.clear();
    visibility.clear();
    setExpanded(false);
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
    renderSummary();
    syncSelection();
    retry.hidden = true;
    filter.disabled = true;
    if (editor && !editor.saving) dialog.close();
    const valid = () => ticket === generation && currentMonth === month() && currentAccount === account();
    try {
      const result = await runServer('getTuitionAssignees', {monthName:currentMonth, account:currentAccount});
      if (!valid()) return;
      if (!result?.success || !Array.isArray(result.rows) || !Array.isArray(result.staff)) throw Error();
      const initial = await hiddenByDefault(result.staff);
      if (!valid()) return;
      defaults = initial;
      visibility = savedVisibility();
      staff = new Map(result.staff.map(person => [person.uid, person]));
      rows = new Map(result.rows.map(row => [key(row.studentName), row]));
      status = 'ready';
      const wasFiltered = filtered();
      options();
      lastRead = Date.now();
      if (wasFiltered && !filtered()) {
        filter.disabled = false;
        filter.dispatchEvent(new Event('change', {bubbles:true}));
        return;
      }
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

  // The summary and the table share the filtered, unpaginated set of ledger rows.
  const grades = ['S','A','B','C','미책정'];
  const summary = document.createElement('section');
  summary.className = 'ta-summary';
  summary.hidden = true;
  summary.setAttribute('aria-label','담당자별 수납 현황');
  summary.innerHTML = `<div class="ta-heading">
    <h3><svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 3v14h14M7 4h9M7 9h5M7 14h7"/></svg>담당자별 수납 현황</h3>
    <span class="ta-current" role="status"></span>
    <span class="ta-hint">담당자를 누르면 아래에 해당 학생만 표시됩니다.</span>
    <div class="ta-actions">
      <button type="button" class="ta-settings" aria-label="담당자 표시 설정" title="담당자 표시 설정" aria-haspopup="dialog" disabled>
        <i data-lucide="settings" aria-hidden="true"></i>
      </button>
      <button type="button" aria-expanded="false" aria-controls="taSummaryBody">펼치기</button>
    </div>
  </div>
  <div id="taSummaryBody" hidden>
    <div class="ta-matrix"></div>
    <p class="ta-basis"></p>
  </div>`;
  bar.before(summary);
  const matrix = summary.querySelector('.ta-matrix');
  const toggle = summary.querySelector('[aria-controls="taSummaryBody"]');
  const settings = summary.querySelector('.ta-settings');
  settings.onclick = openVisibility;
  const current = summary.querySelector('.ta-current');
  const basis = summary.querySelector('.ta-basis');
  const body = summary.querySelector('#taSummaryBody');
  let summaryScope = [], summaryNotice = '', lastContent = '';
  function setExpanded(expanded) {
    body.hidden = !expanded;
    toggle.textContent = expanded ? '접기' : '펼치기';
    toggle.setAttribute('aria-expanded', String(expanded));
  }
  toggle.onclick = () => setExpanded(body.hidden);
  const selectedGroup = () => filter.value === 'mine' ? 'uid:' + account() : filter.value;
  matrix.onclick = event => {
    const trigger = event.target.closest('button[data-ta-group]');
    if (!trigger || status !== 'ready') return;
    const value = trigger.dataset.taGroup;
    filter.value = value === selectedGroup() ? '' : value;
    filter.dispatchEvent(new Event('change', {bubbles:true}));
  };
  function collectGroups() {
    const groups = new Map();
    function group(value, label) {
      if (!groups.has(value)) groups.set(value, {value, label, total:0, paid:0, levels:[0,0,0,0,0]});
      return groups.get(value);
    }
    const all = group('', '전체 학생');
    for (const uid of staff.keys()) group('uid:' + uid, personLabel(uid));
    const none = group('none','미지정');
    let shared = 0;
    for (const row of summaryScope) {
      const item = rows.get(key(row.studentName));
      const index = grades.indexOf(tuitionDifficultyItem_(row.studentName).grade);
      const paid = isTuitionPaidStatus_(row.unpaidStatus);
      function count(bucket) {
        bucket.total++;
        if (paid) bucket.paid++;
        bucket.levels[index < 0 ? 4 : index]++;
      }
      count(all);
      if (!item?.studentId) { count(group('unlinked','학생 연결 확인')); continue; }
      if (!item.uids.length) { count(none); continue; }
      if (item.uids.length > 1) shared++;
      for (const uid of item.uids) count(group('uid:' + uid, personLabel(uid)));
    }
    const owners = [...groups.values()].filter(g => g.value.startsWith('uid:') && visibleStaff(g.value.slice(4)));
    owners.sort((a,b) => b.total - a.total || a.label.localeCompare(b.label, 'ko'));
    const ordered = [all, ...owners, none];
    if (groups.has('unlinked') || filter.value === 'unlinked') ordered.push(group('unlinked','학생 연결 확인'));
    return { ordered, shared, all, active:groups.get(selectedGroup()) };
  }
  function summaryRow(group, ready, max) {
    const {value,label,total,paid,levels} = group, unpaid = total - paid;
    const percent = total ? (100 * paid / total) : 0;
    const rate = total ? Number(percent.toFixed(1)) + '%' : '–';
    const gradeText = ready ? grades.map((grade,i) => grade + ' ' + levels[i] + '명').join(', ')
      : state.tuition.difficulty?.status === 'error' ? '난이도 조회 실패' : '난이도 확인 중';
    const description = `${label} ${total}명, ${gradeText}, 납부 완료 ${paid}명, 미납 ${unpaid}명, 완료율 ${rate}`;
    return `<button type="button" class="ta-line" data-ta-group="${esc(value)}" aria-pressed="${value === selectedGroup()}"
        aria-label="${esc(description)}" aria-controls="tuitionStudentBody">
      <span class="ta-label"><span>${esc(label)}</span></span>
      <span class="ta-load"><strong>${total}명</strong>${value ? `<i><b style="width:${total * 100 / max}%"></b></i>` : ''}</span>
      <span class="ta-levels">${levels.map((n,i) => `<span data-grade="${grades[i]}" class="${ready && n ? 'ta-populated' : ''}">
          <small>${grades[i]}</small>${ready ? n : '–'}</span>`).join('')}</span>
      <span class="ta-paid"><small>완료 </small>${paid}</span>
      <span class="ta-unpaid"><small>미납 </small>${unpaid}</span>
      <span class="ta-rate"><i class="${total ? 'ta-filled' : ''}"><b style="width:${percent}%"></b></i>${rate}</span>
    </button>`;
  }
  function renderSummary(scope, message = '') {
    if (scope) { summaryScope = scope; summaryNotice = message; }
    summary.hidden = status === 'idle' || !month() || currentAccount !== account();
    if (summary.hidden) { lastContent = ''; matrix.replaceChildren(); current.textContent = basis.textContent = ''; return; }
    const pending = state.tuition.pendingSummary || currentMonth !== month() || state.tuition.ledgerMonth !== month();
    const problem = status === 'error' ? '담당자 조회에 실패했습니다. 담당자 필터 옆에서 다시 조회해 주세요.'
      : status !== 'ready' || pending ? '담당자별 현황을 불러오는 중입니다.' : summaryNotice;
    settings.disabled = status !== 'ready' || currentMonth !== month() || !staff.size;
    if (problem) {
      lastContent = '';
      current.textContent = status === 'error' ? '담당자 조회 실패' : '';
      basis.textContent = '';
      matrix.innerHTML = `<p role="status">${esc(problem)}</p>`;
      return;
    }
    const difficulty = state.tuition.difficulty;
    const ready = difficulty?.month === month() && difficulty.status === 'ready';
    const {ordered, shared, all, active} = collectGroups();
    const max = Math.max(1, ...ordered.slice(1).map(g => g.total));
    const focused = matrix.contains(document.activeElement) ? document.activeElement.dataset.taGroup : null;
    current.textContent = filtered() ? (active?.label || filter.selectedOptions[0]?.textContent || '') + ' · ' + (active?.total || 0) + '명'
      : '전체 ' + all.total + '명';
    summary.querySelector('.ta-hint').textContent = filtered() ? '전체 학생을 누르면 담당자 필터가 해제됩니다.' : '담당자를 누르면 아래에 해당 학생만 표시됩니다.';
    const header = `<div class="ta-line ta-columns" aria-hidden="true">
      <span>담당자</span><span>학생 수</span><span class="ta-levels">${grades.map(g=>`<span data-grade="${g}">${g}</span>`).join('')}</span>
      <span class="ta-paid">납부 완료</span><span class="ta-unpaid">미납</span><span class="ta-rate">완료율</span>
    </div>`;
    const content = header + ordered.map(group => summaryRow(group, ready, max)).join('');
    if (lastContent !== content) {
      lastContent = content;
      matrix.innerHTML = content;
      if (focused != null) [...matrix.querySelectorAll('button')].find(el=>el.dataset.taGroup === focused)?.focus({preventScroll:true});
    }
    const notes = [];
    if (!ready) notes.push(difficulty?.status === 'error' ? '난이도 조회 실패 · 새로고침해 주세요.' : '난이도 조회 중');
    if (shared) notes.push(`공동 담당 ${shared}명은 담당자별로 집계하고 전체에서는 한 번만 셉니다.`);
    notes.push('이월금은 납부 완료에 포함됩니다.');
    basis.textContent = notes.join(' ');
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
    openEditor([{name,item}], false);
  });

  function openVisibility() {
    if (settings.disabled || currentAccount !== account() || currentMonth !== month()) return;
    const draft = {account:account(), month:month()};
    editor = draft;
    dialog.classList.remove('ta-bulk');
    dialog.innerHTML = `<form>
      <header><h2 id="taTitle">담당자 표시 설정</h2><button type="button" data-close aria-label="닫기">×</button></header>
      <p>수납 현황, 필터, 신규 배정 목록에 표시할 직원을 선택하세요. 숨겨도 기존 배정과 전체 집계는 유지됩니다.</p>
      <div class="ta-tools"><strong>데스크 직원 <span role="status"></span></strong>
        <button type="button" data-defaults>기본값으로</button></div>
      <div class="ta-people" role="group" aria-label="표시할 담당자">
        ${[...staff.values()].map(({uid,position}) => `<label>
          <input type="checkbox" value="${esc(uid)}" ${visibleStaff(uid) ? 'checked' : ''}>
          <span>${esc(personLabel(uid))}</span><small>${esc(position || '')}</small>
        </label>`).join('')}
      </div>
      <p>이 브라우저에서 내 계정에만 적용됩니다.</p>
      <p role="alert"></p>
      <footer><button type="button" data-close>취소</button><button type="submit">저장</button></footer>
    </form>`;
    const form = dialog.querySelector('form');
    const checks = [...form.querySelectorAll('input')];
    const update = () => {
      form.querySelector('[role=status]').textContent = checks.filter(c => c.checked).length + ' / ' + checks.length + '명 표시';
    };
    form.onchange = update;
    form.querySelector('[data-defaults]').onclick = () => {
      for (const box of checks) box.checked = !defaults.has(box.value);
      update();
    };
    form.querySelectorAll('[data-close]').forEach(el => { el.onclick = () => dialog.close(); });
    form.onsubmit = event => {
      event.preventDefault();
      if (draft !== editor || draft.account !== account() || draft.month !== month() || status !== 'ready') return;
      const next = new Map(visibility);
      for (const box of checks) {
        if (box.checked === !defaults.has(box.value)) next.delete(box.value);
        else next.set(box.value, box.checked);
      }
      try {
        localStorage.setItem(visibilityKey(), JSON.stringify([...next]));
      } catch {
        form.querySelector('[role=alert]').textContent = '표시 설정을 저장하지 못했습니다. 브라우저의 사이트 데이터 저장 권한을 확인해 주세요.';
        return;
      }
      visibility = next;
      dialog.close();
      const before = filter.value;
      options();
      if (before !== filter.value) filter.dispatchEvent(new Event('change', {bubbles:true}));
      else renderSummary();
    };
    update();
    dialog.showModal();
    checks[0]?.focus({preventScroll:true});
  }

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
    // Existing owners must stay editable and removable even if hidden from new assignments.
    const candidates = [...staff.values()].filter(p => p.active && visibleStaff(p.uid)).map(p => p.uid)
      .concat([...assigned].filter(uid => !staff.get(uid)?.active || !visibleStaff(uid)));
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
        const available = !bulk || (removing ? assigned.has(el.value) : staff.get(el.value)?.active && visibleStaff(el.value));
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
  window.TuitionAssignees = { load, ensureLoaded, reset, button, matches, filtered, notice, syncSelection, renderSummary };
  if (state.tuition.ledgerMonth && state.tuition.allRows?.length) { load(); renderTuitionStudentRows(); }
})();
