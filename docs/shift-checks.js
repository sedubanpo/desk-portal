(() => {
  'use strict';
  const labels = {open:'출근', close:'퇴근'};
  const actions = {add:'추가', delete:'삭제', done:'처리', missed:'미처리'};
  const paths = {
    open:'M3 18h18M5 21h14M6 15a6 6 0 0 1 12 0M12 2v3M3 6l2 2M21 6l-2 2M1 14h2M21 14h2',
    close:'M20.9 13A9 9 0 1 1 11 3a7 7 0 0 0 9.9 10ZM18 2v6m-3-3h6',
    gear:'M10 2h4l.7 2.6 2.4 1.3 2.5-.7 2 3.5-1.9 1.9v2.8l1.9 1.9-2 3.5-2.5-.7-2.4 1.3L14 22h-4l-.7-2.6-2.4-1.3-2.5.7-2-3.5 1.9-1.9v-2.8L2.4 8.7l2-3.5 2.5.7 2.4-1.3ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z',
    done:'M5 12l4.5 4.5L19 7', missed:'M6 6l12 12M6 18L18 6',
    delete:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
    add:'M12 4v16M4 12h16', list:'M9 6h11M9 12h11M9 18h11M3 5l1 1 2-2M3 11l1 1 2-2M3 17l1 1 2-2'
  };
  const icon = key => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[key]}"/></svg>`;
  const esc = text => String(text).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const clock = new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const kstDate = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'});
  let panel, dialog, bridge, session, shift, lastWindow, historyRequest = 0;
  const find = selector => panel.querySelector(selector);
  const modal = selector => dialog.querySelector(selector);
  const entries = () => session?.data?.tasks.filter(task => task.shift === shift) || [];
  const current = s => {
    const c = bridge.context();
    return s === session && c.active && c.identity?.uid === s.uid && c.dateKey === s.date;
  };

  function mount(picker, api) {
    bridge = api;
    const side = document.createElement('div');
    side.className = 'mo-journal-side';
    picker.replaceWith(side);
    panel = document.createElement('section');
    panel.className = 'shift-checks';
    panel.setAttribute('aria-label','출퇴근 업무 체크');
    side.append(picker, panel);
    panel.innerHTML = `<div class="sc-head">
      <div role="tablist" aria-label="업무 시간대">${Object.keys(labels).map(k =>
        `<button type="button" role="tab" id="shift-${k}" aria-controls="shift-list" data-phase="${k}">${icon(k)}${labels[k]} 업무 체크</button>`).join('')}</div>
      <button type="button" data-settings aria-label="업무 체크 설정 및 이력" title="업무 설정 및 이력">${icon('gear')}</button>
      </div><div class="sc-meter" aria-live="polite"></div>
      <div class="sc-feedback" role="status"></div>
      <div id="shift-list" role="tabpanel"></div>`;
    dialog = document.createElement('dialog');
    dialog.className = 'shift-settings';
    dialog.setAttribute('aria-labelledby','shift-title');
    document.body.append(dialog);
    dialog.innerHTML = `<header><h3 id="shift-title"></h3><button type="button" data-exit aria-label="닫기">${icon('missed')}</button></header>
      <nav aria-label="업무 체크 설정"><button data-page="edit">업무 관리</button><button data-page="log">변경 이력</button></nav>
      <div class="sc-feedback" role="alert"></div>
      <section data-edit><p></p><form><input aria-label="새 업무" required maxlength="160" placeholder="업무를 입력하세요" autocomplete="off">
        <button type="submit">${icon('add')}추가</button></form><div class="sc-items"></div></section>
      <section data-log hidden><label>업무일 <input type="date" aria-label="이력 날짜"></label>
        <div class="sc-events" aria-live="polite"></div><button data-more hidden>이전 이력 더 보기</button></section>`;
    panel.onclick = e => {
      const b = e.target.closest('button');
      if (!b || !session) return;
      if (b.dataset.phase) select(b.dataset.phase);
      if (b.hasAttribute('data-settings') && !session.busy) settings();
      if (b.hasAttribute('data-reload')) refresh(session);
      if (b.dataset.mark) save(b.dataset.mark, b.dataset.id, b);
    };
    find('[role=tablist]').onkeydown = e => {
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
      e.preventDefault();
      select(e.key === 'Home' ? 'open' : e.key === 'End' ? 'close' : shift === 'open' ? 'close' : 'open');
      find('#shift-'+shift).focus();
    };
    dialog.onclick = e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-exit')) dialog.close();
      if (b.dataset.page) page(b.dataset.page);
      if (b.hasAttribute('data-more')) history(b.dataset.more);
      if (b.dataset.remove) {
        const task = entries().find(row => row.id === b.dataset.remove);
        if (task && confirm(`‘${task.title}’ 업무를 공통 목록에서 삭제할까요?\n기존 이력은 남습니다.`)) save('delete',task.id);
      }
    };
    modal('form').onsubmit = e => {
      e.preventDefault();
      if (modal('form input').value.trim()) save('add');
    };
    modal('input[type=date]').onchange = () => history();
    dialog.onclose = () => { historyRequest++; sync(); };
  }

  function sync() {
    if (!panel) return;
    const c = bridge.context();
    const now = new Date(), time = clock.format(now), today = kstDate.format(now);
    if (session && (!current(session) || session.today !== today)) {
      session = null;
      panel.removeAttribute('aria-busy');
      modal('[data-edit]').inert = false;
      dialog.close();
      find('#shift-list').replaceChildren();
      find('.sc-meter').replaceChildren();
      find('.sc-feedback').replaceChildren();
    }
    if (!c.active || !c.identity?.uid) return;
    const auto = time >= '09:00' && time <= '15:00' ? 'open' :
                 time >= '21:00' && time <= '23:50' ? 'close' : '';
    if (!session) {
      session = {uid:c.identity.uid, date:c.dateKey, today, serial:0, next:0, pending:new Map(), writing:0};
      lastWindow = auto;
      select(auto || (time > '15:00' ? 'close' : 'open'));
    } else if (auto !== lastWindow && !dialog.open && !session.busy) {
      lastWindow = auto;
      if (auto) select(auto);
    }
    if (!session.busy && !session.loading && Date.now() >= session.next && !document.hidden && !dialog.open)
      refresh(session);
  }

  async function request(s, path, body) {
    const token = await bridge.token();
    if (!current(s)) throw Error('근무자 또는 날짜가 변경되었습니다.');
    const response = await fetch(bridge.base + '/v1/shift-checks' + path, {
      method:body ? 'POST' : 'GET', signal:AbortSignal.timeout(12000),
      headers:{Authorization:'Bearer '+token, ...(body ? {'Content-Type':'application/json'} : {})},
      body:body && JSON.stringify(body)
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error?.message || '업무 체크를 다시 확인해 주세요.');
    return result;
  }

  async function refresh(s) {
    const serial = ++s.serial;
    s.loading = true;
    try {
      const data = await request(s, '?date='+s.date);
      if (!current(s) || serial !== s.serial || data.date !== s.date) return;
      const changed = JSON.stringify(data) !== JSON.stringify(s.data);
      s.pending.clear();
      s.data = data;
      s.failed = false;
      if (changed || s.redraw) render();
      s.redraw = false;
      if (dialog.open) editList();
    } catch {
      if (!current(s) || serial !== s.serial) return;
      s.failed = true;
      s.redraw = true;
      render();
    } finally {
      if (serial === s.serial) {
        s.loading = false;
        s.next = Date.now() + (s.failed ? 6000 : 20000);
      }
    }
  }

  function select(next) {
    shift = next;
    panel.dataset.phase = shift;
    for (const b of panel.querySelectorAll('[role=tab]')) {
      const active = b.dataset.phase === shift;
      b.setAttribute('aria-selected',String(active));
      b.tabIndex = active ? 0 : -1;
    }
    find('#shift-list').setAttribute('aria-labelledby','shift-'+shift);
    find('#shift-list').scrollTop = 0;
    find('.sc-feedback').textContent = '';
    render();
  }

  function render() {
    const s = session, list = find('#shift-list'), meter = find('.sc-meter');
    find('[data-settings]').disabled = !s.data || s.busy || s.failed;
    if (s.failed || !s.data) {
      meter.textContent = '';
      list.innerHTML = s.failed ? '<button type="button" data-reload>업무 체크 불러오기 실패 · 다시 시도</button>' :
        '<p role="status">업무를 불러오고 있습니다…</p>';
      return;
    }
    const rows = entries(), count = key => rows.filter(row => row.mark?.action === key).length;
    const done = count('done'), missed = count('missed');
    const future = s.date > s.data.today;
    meter.innerHTML = `<time>${s.date.slice(5).replace('-','/')}</time>
      <span class="sc-track" aria-hidden="true"><i style="width:${done*100/(rows.length||1)}%"></i></span>
      <b>처리 ${done}/${rows.length}</b>${missed ? `<span>미처리 ${missed}</span>` : ''}`;
    const active = document.activeElement?.dataset;
    const top = list.scrollTop;
    list.innerHTML = rows.map(({id,title,mark}) => `<div class="sc-row" aria-busy="${s.pending.has(id)}" data-state="${mark?.action || 'new'}">
      <span class="sc-title">${esc(title)}</span>
      <small>${s.pending.has(id) ? '저장 중' : mark ? esc(mark.actor) : ''}</small>
      ${['done','missed'].map(key => `<button type="button" class="${s.pending.get(id) === key ? 'sc-tap' : ''}" data-id="${id}" data-mark="${key}"
        aria-label="${esc(title)} ${actions[key]}" aria-pressed="${mark?.action === key}"
        title="${actions[key]}${mark?.action === key ? ' · '+esc(mark.actor)+' '+clock.format(new Date(mark.at)) : ''}"
        ${future ? 'disabled' : ''}>${icon(key)}</button>`).join('')}</div>`).join('') ||
      (s.date === s.data.today ? `<button type="button" class="sc-empty" data-settings>${icon('list')}${labels[shift]} 업무 추가하기 ${icon('add')}</button>` : '<p>등록된 업무가 없습니다.</p>');
    if (future) list.insertAdjacentHTML('afterbegin','<p>예정된 업무는 해당 날짜부터 체크할 수 있습니다.</p>');
    list.scrollTop = top;
    if (active?.mark) list.querySelector(`[data-id="${active.id}"][data-mark="${active.mark}"]`)?.focus({preventScroll:true});
  }

  function settings() {
    modal('#shift-title').textContent = labels[shift]+' 업무 체크 설정';
    modal('form').reset();
    modal('input[type=date]').value = session.date;
    page(session.date === session.data.today ? 'edit' : 'log');
    dialog.showModal();
  }
  function page(key) {
    ++historyRequest;
    modal('.sc-feedback').textContent = '';
    modal('[data-edit]').hidden = key !== 'edit';
    modal('[data-log]').hidden = key !== 'log';
    for (const b of dialog.querySelectorAll('[data-page]')) b.setAttribute('aria-pressed',String(key === b.dataset.page));
    if (key === 'log') history();
    else editList();
  }
  function editList() {
    const allow = session.date === session.data.today;
    modal('[data-edit] p').textContent = allow ? '모든 근무자가 함께 쓰는 목록입니다. 체크 상태는 매일 새로 시작합니다.' :
      '공통 목록은 오늘 업무일지에서 변경할 수 있습니다.';
    modal('form').hidden = !allow;
    modal('.sc-items').innerHTML = entries().map(task =>
      `<div><span>${esc(task.title)}</span>${allow ? `<button data-remove="${task.id}" aria-label="${esc(task.title)} 삭제">${icon('delete')}</button>` : ''}</div>`
    ).join('') || '<p>등록된 업무가 없습니다.</p>';
  }
  async function history(before) {
    const n = ++historyRequest, s = session;
    const date = modal('input[type=date]').value;
    const log = modal('.sc-events'), more = modal('[data-more]');
    more.hidden = true;
    if (!before) log.textContent = date ? '이력을 불러오고 있습니다…' : '날짜를 선택해 주세요.';
    if (!date) return;
    try {
      const result = await request(s,'/history?date='+date+(before ? '&before='+before : ''));
      if (!current(s) || n !== historyRequest) return;
      if (!before) log.replaceChildren();
      for (const row of result.events) {
        const at = new Date(row.at);
        log.insertAdjacentHTML('beforeend',`<div><span data-state="${row.action}">${labels[row.shift]} · ${actions[row.action]}</span>
          <strong>${esc(row.title)}</strong><small>${esc(row.actor)} · ${kstDate.format(at)} ${clock.format(at)}</small></div>`);
      }
      if (!log.children.length) log.textContent = '이날 변경된 업무가 없습니다.';
      more.hidden = !result.before;
      more.dataset.more = result.before || '';
    } catch {
      if (n === historyRequest) {
        if (!before) log.textContent = '이력을 불러오지 못했습니다.';
        more.hidden = false;
        more.dataset.more = before || '';
      }
    }
  }
  async function save(action, id, button) {
    const s = session;
    if (!current(s) || !s.data || s.failed || (s.busy && (!button || s.editing))) return;
    if (s.pending.has(id)) return;
    const row = entries().find(task => task.id === id);
    if (row?.mark?.action === action) return;
    const field = modal('form input');
    const feedback = dialog.open ? modal('.sc-feedback') : find('.sc-feedback');
    if (!s.busy) feedback.textContent = '';
    s.busy = true;
    s.editing = !button;
    s.writing++;
    s.pending.set(id,action);
    ++s.serial; // Invalidate any in-flight poll using the old version.
    panel.setAttribute('aria-busy','true');
    modal('[data-edit]').inert = true;
    find('[data-settings]').disabled = true;
    if (button) {
      button.classList.add('sc-tap');
      button.parentElement.setAttribute('aria-busy','true');
      button.parentElement.querySelector('small').textContent = '저장 중';
    }
    let error = '';
    try {
      await request(s,'',{action,shift,date:s.date,operationId:crypto.randomUUID(),
        ...(action === 'add' ? {title:field.value} : {id,version:row.mark?.version || 0})});
      if (current(s) && action === 'add') field.value = '';
    } catch (err) {
      error = err.name === 'Error' ? err.message : '저장 결과를 확인하지 못했습니다. 최신 상태를 확인해 주세요.';
    } finally {
      if (!current(s)) return;
      if (error) (dialog.open ? feedback : find('.sc-feedback')).textContent = error;
      if (--s.writing) return;
      // Rapid clicks on separate rows share one refresh after all writes finish.
      s.redraw = true;
      const read = refresh(s);
      const serial = s.serial;
      await read;
      if (session === s && serial === s.serial) {
        s.editing = false;
        s.busy = false;
        panel.removeAttribute('aria-busy');
        modal('[data-edit]').inert = false;
        find('[data-settings]').disabled = s.failed;
        if (s.failed) dialog.close();
        if (action === 'add' && dialog.open) field.focus();
      }
    }
  }
  window.DeskShiftChecks = {mount,sync};
})();
