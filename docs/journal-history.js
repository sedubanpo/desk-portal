window.DeskJournalHistory = (() => {
  const el = id => document.getElementById('journalHistory' + id);
  const dialog = () => el('');
  const names = { edit:'수정', delete:'삭제', restore:'복구' };
  const dateTime = new Intl.DateTimeFormat('ko-KR', {
    timeZone:'Asia/Seoul', month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit'
  });
  let worker, owner, kind, events = [], serial = 0, busy = false;
  const valid = ticket => serial === ticket && owner === deskJournalAuthor_() && dialog().open;

  function element(tag, text, style) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (style) node.className = style;
    return node;
  }
  function status(text, error = false) {
    el('Status').textContent = text;
    el('Status').classList.toggle('is-error', error);
  }
  function setBusy(value) {
    busy = value;
    for (const node of dialog().querySelectorAll('button, input, select')) node.disabled = value;
  }
  function reset() {
    ++serial;
    owner = worker = '';
    events = [];
    dialog()?.close();
    el('List')?.replaceChildren();
    el('Scope').textContent = '';
    status('');
    setBusy(false);
  }

  function preview(label, item) {
    const box = element('div', '', 'journal-history-preview');
    const time = item?.time || (item?.createdAt && formatDeskJournalTimeOnly_(item.createdAt));
    const duration = item?.duration ?? item?.durationMinutes;
    box.append(element('strong', label));
    if (item) box.append(element('span', [time, item.category, duration ? duration + '분' : '',
      item.highlight ? '중요' : '', item.mode === 'record' ? '기록용' : item.mode === 'report' ? '보고용' : ''].filter(Boolean).join(' · ')));
    box.append(element('p', item?.text || (item ? '내용 없음' : '삭제되어 현재 기록이 없습니다.')));
    return box;
  }

  function render(message = '') {
    const draft = kind === 'draft';
    const filter = el('Action').value;
    const rows = events.filter(event => !filter || event.action === filter);
    el('List').replaceChildren();
    status(message || (rows.length ? '변경 ' + rows.length + '건' : '이 업무일에 해당하는 변경 이력이 없습니다.'));
    for (const event of rows) {
      const snapshot = draft ? event.draft.values : event.snapshot;
      const name = draft ? event.draft.scope.worker : snapshot.worker;
      const row = element('li');
      const heading = element('div', '', 'journal-history-heading');
      heading.append(element('span', names[event.action], 'journal-event-' + event.action),
        element('strong', name), element('time', dateTime.format(new Date(event.at)) + (draft ? '' : ' · 처리 ' + event.actor)));
      const grid = element('div', '', 'journal-history-compare');
      const label = event.action === 'delete' ? '삭제 전' : event.action === 'edit' ? '수정 전' : event.fromDeleted ? '복구한 내용' : '복구 전';
      grid.append(preview(label, snapshot));
      if (!draft) grid.append(preview('현재 기록', event.current));
      row.append(heading, grid);
      const same = !draft && event.current && ['text','category','mode','highlight','durationMinutes','createdAt']
        .every(key => snapshot[key] === event.current[key]);
      if (same) row.append(element('span','현재 기록과 같습니다.','journal-same'));
      else {
        const button = element('button', draft ? '초안 사본 복구' : '이 내용으로 복구', 'journal-restore');
        button.type = 'button';
        button.dataset.historyRestore = event.id;
        button.addEventListener('click', () => restore(event, button));
        row.append(button);
      }
      el('List').append(row);
    }
  }

  async function load(message = '') {
    if (busy) return;
    const ticket = ++serial;
    const dateKey = el('Date').value;
    const draft = kind === 'draft';
    events = [];
    el('List').replaceChildren();
    el('Help').textContent = draft
      ? '내 계정의 최근 자동 저장 이전본 50건과 삭제한 초안 30건을 보관합니다. 복구하면 별도 초안이 생깁니다.'
      : '업무일 기준으로 조회합니다. 복구 전 내용도 이력에 남습니다.';
    if (!dateKey) { status('업무일을 선택해 주세요.', true); return; }
    status('이력을 불러오는 중입니다.');
    try {
      const response = await runServer(draft ? 'getDeskJournalDraftHistory' : 'getDeskDailyJournalMemoHistory', { dateKey, worker });
      if (!valid(ticket)) return;
      if (!response?.success || !Array.isArray(response.events) || response.dateKey !== dateKey) throw Error();
      events = response.events;
      render(message);
    } catch {
      if (valid(ticket)) status((message ? message + ' ' : '') + '변경 이력을 불러오지 못했습니다. 새로고침을 눌러 주세요.', true);
    }
  }

  function select(value) {
    kind = value;
    dialog().querySelectorAll('[data-history-kind]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.historyKind === value)));
    el('Action').value = '';
    el('Action').querySelector('[value=restore]').hidden = value === 'draft';
    load();
  }

  function open() {
    owner = deskJournalAuthor_();
    const daily = state.desk.daily;
    worker = [DESK_ROUTINE_TAB_KEY,'전체'].includes(daily.selectedWorker) ? '' : daily.selectedWorker || '';
    if (isDeskStaffAccount_()) worker = getDeskIdentityName_();
    el('Scope').textContent = worker || '전체 근무자';
    el('Date').value = daily.dateKey || getDeskDateKey_(new Date());
    dialog().showModal();
    select('memo');
  }

  function pending(date, id) {
    return !!window.DeskJournalOutbox?.read(id).items[id] || deskDailyMemoSaveInFlight_[id] ||
      deskDailyDeletingMemos_.has(id) || deskDirectMemoSaves_.has(JSON.stringify([owner,date,id])) ||
      (state.desk.daily.dateKey === date && state.desk.daily.editingMemoId === id);
  }

  async function restore(event, button) {
    if (busy || owner !== deskJournalAuthor_() || !events.includes(event)) return;
    const dateKey = el('Date').value;
    const draft = kind === 'draft';
    if (!draft && pending(dateKey, event.memoId)) {
      status('이 기록의 편집이나 저장을 마친 뒤 다시 시도해 주세요.', true);
      return;
    }
    if (!draft && !confirm(dateKey + ' · ' + event.snapshot.worker + ' 기록을 복구할까요?\n' + event.snapshot.text +
      (event.current ? '\n\n현재 내용도 변경 이력에 남습니다.' : ''))) return;
    const ticket = ++serial;
    setBusy(true);
    status('복구 중입니다.');
    button.textContent = '복구 중…';
    try {
      const params = { dateKey, eventId:event.id, clientRequestId:buildClientRequestId_('journal-restore') };
      if (draft) {
        const result = await runServer('restoreDeskJournalDraft', params);
        if (!valid(ticket)) return;
        if (!result?.success || !result.draftId) throw Error();
        const refreshed = await window.DeskMemoDrafts.refresh();
        if (!valid(ticket)) return;
        if (!refreshed) {
          status('서버에 초안 사본을 만들었습니다. 초안 목록에서 다시 동기화해 주세요.');
          return;
        }
        const list = document.getElementById('deskJournalDrafts');
        list.open = true;
        dialog().close();
        list.scrollIntoView({block:'center'});
        list.querySelector('summary').focus({preventScroll:true});
        return;
      }
      const result = await runServer('restoreDeskDailyJournalMemo', { ...params, id:event.memoId,
        expectedHead:event.head, expectedVersion:event.expectedVersion });
      if (!valid(ticket)) return;
      setBusy(false);
      if (result?.journalConflict) {
        await load('다른 창에서 기록이 바뀌어 복구하지 않았습니다. 최신 이력을 확인해 주세요.');
        return;
      }
      if (!result?.success || result.memo?.id !== event.memoId || result.dateKey !== dateKey || !result.memo.restoreId) throw Error();
      acceptDeskJournalMemo_(dateKey, event.memoId, result.memo);
      showDeskMemoSaveStatus_(dateKey + ' · ' + result.memo.worker + ' 기록을 복구했습니다.', 'saved');
      await load('복구했습니다. 업무일지에 반영된 내용을 확인하세요.');
    } catch {
      if (valid(ticket)) status('복구 결과를 확인하지 못했습니다. 다시 시도하기 전에 최신 이력과 초안을 확인해 주세요.', true);
    } finally {
      if (valid(ticket)) {
        setBusy(false);
        button.textContent = draft ? '초안 사본 복구' : '이 내용으로 복구';
      }
    }
  }

  function bind() {
    document.querySelectorAll('[data-journal-history-open]').forEach(node => node.addEventListener('click', open));
    dialog().querySelectorAll('[data-history-kind]').forEach(node => node.addEventListener('click', () => select(node.dataset.historyKind)));
    dialog().addEventListener('cancel', e => { if (busy) e.preventDefault(); });
    dialog().addEventListener('close', () => { if (!dialog().open) reset(); });
    el('Close').addEventListener('click', () => dialog().close());
    el('Action').addEventListener('change', () => render());
    el('Refresh').addEventListener('click', () => load());
    el('Date').addEventListener('change', () => load());
  }
  return { bind, reset };
})();
