// Unsubmitted changes are private to the signed-in author in this browser.
const DeskJournalDraftStore = (() => {
  const prefix = 'desk_portal_journal_draft_v1/';
  const active = new Map();
  const scopeKey = scope => JSON.stringify([scope.author, scope.date, scope.worker, scope.memoId]);
  const authorPrefix = author => prefix + encodeURIComponent(author) + '/';
  const key = draft => authorPrefix(draft.scope.author) + draft.revision;
  const problems = new Map();

  function storageFor(tier) { return tier === 'tab' ? sessionStorage : localStorage; }
  function forget(name, tier) {
    if (!name) return;
    try { storageFor(tier).removeItem(name); } catch { /* A prior copy may still be recoverable. */ }
  }
  function persist(draft) {
    const name = key(draft), raw = JSON.stringify(draft);
    try { localStorage.setItem(name, raw); return 'browser'; }
    catch (error) {
      try { sessionStorage.setItem(name, raw); return 'tab'; }
      catch { throw error; }
    }
  }
  function list(author) {
    if (!author) return { items: [], unreadable: false };
    const items = new Map();
    let unreadable = false;
    for (const tier of ['browser', 'tab']) try {
      const storage = storageFor(tier);
      for (const name of Object.keys(storage)) {
        if (!name.startsWith(authorPrefix(author))) continue;
        const raw = storage.getItem(name);
        if (raw === null) continue;
        try {
          const draft = JSON.parse(raw);
          if (draft.scope.author !== author || !draft.scope.date || !draft.scope.worker || key(draft) !== name || !draft.values ||
              typeof draft.values.text !== 'string') throw Error();
          items.set(draft.revision, draft);
        } catch { unreadable = true; }
      }
    } catch { if (tier === 'browser') unreadable = true; }
    for (const draft of active.values()) {
      if (draft.scope.author === author && problems.has(scopeKey(draft.scope))) items.set(draft.revision, draft);
    }
    return { items: [...items.values()].sort((a,b) => b.savedAt - a.savedAt), unreadable };
  }

  function current(scope) { return scope && active.get(scopeKey(scope)); }

  // Resume only an unambiguous, unsubmitted new entry. A submitted revision may have
  // reached the server even if the tab closed before its response came back.
  function resume(scope) {
    if (!scope || scope.memoId || current(scope)) return current(scope);
    const candidates = list(scope.author).items.filter(d =>
      scopeKey(d.scope) === scopeKey(scope) && !d.conflict && !d.submission);
    if (candidates.length === 1 && select(candidates[0])) return candidates[0];
  }

  function write(scope, values) {
    const previous = current(scope);
    const context = scopeKey(scope);
    if (previous && JSON.stringify(previous.values) === JSON.stringify(values) && problems.get(context)?.tier !== 'memory')
      return problems.get(context)?.tier || 'browser';
    const draft = previous && JSON.stringify(previous.values) === JSON.stringify(values) ? previous :
      { scope, values, revision: crypto.randomUUID(), savedAt: Date.now() };
    active.set(context, draft);
    const priorKey = problems.get(context)?.priorKey || (previous && key(previous));
    // If only the tab can store this draft, retain the last persistent copy until confirmation.
    if (priorKey && priorKey !== key(draft)) draft.priorRevision = priorKey.slice(authorPrefix(scope.author).length);
    let tier;
    try { tier = persist(draft); }
    catch (error) { problems.set(context, { priorKey, tier:'memory' }); throw error; }
    if (previous && key(previous) !== key(draft)) forget(key(previous), 'tab');
    if (tier === 'browser') {
      if (priorKey !== key(draft)) forget(priorKey, 'browser');
      forget(key(draft), 'tab');
      problems.delete(context);
    } else problems.set(context, {priorKey, tier});
    return tier;
  }

  function discard(draft) {
    if (!draft) return;
    const context = scopeKey(draft.scope);
    const selected = current(draft.scope)?.revision === draft.revision;
    const names = [key(draft)];
    if (draft.priorRevision && !draft.priorRevision.includes('/')) names.push(authorPrefix(draft.scope.author) + draft.priorRevision);
    for (const tier of ['browser','tab']) for (const name of names) {
      let storage;
      try { storage = storageFor(tier); if (!storage.getItem(name)) continue; }
      catch { continue; } // A disabled storage area cannot be inspected.
      storage.removeItem(name);
    }
    if (selected) { active.delete(context); problems.delete(context); }
  }

  // Reusing these values makes a retry match the server even if its first reply was lost.
  function stamp(draft, savedAt, clientOrder) {
    if (!draft) return {savedAt, clientOrder};
    if (!draft.submission) {
      draft.submission = {savedAt, clientOrder};
      try { persist(draft); } catch { /* The exact submission remains available in this tab. */ }
    }
    return draft.submission;
  }

  function archive(draft) {
    // A lost response can deliver the same conflict twice. Keep only one copy of that revision.
    const name = key(draft);
    if (localStorage.getItem(name) === null) localStorage.setItem(name, JSON.stringify(draft));
  }

  function select(draft) {
    const context = scopeKey(draft.scope);
    if (problems.get(context)?.tier === 'memory' && current(draft.scope)?.revision !== draft.revision) return false;
    if (current(draft.scope)?.revision !== draft.revision) problems.delete(context);
    active.set(context, draft);
    try { if (sessionStorage.getItem(key(draft))) problems.set(context, {tier:'tab', priorKey:draft.priorRevision && authorPrefix(draft.scope.author)+draft.priorRevision}); } catch {}
    return true;
  }
  return { list, current, resume, write, discard, select, archive, scopeKey, stamp, isKey: name => name?.startsWith(prefix),
    hasUnstored: author => [...active.values()].some(d => d.scope.author === author && problems.has(scopeKey(d.scope))) };
})();

window.DeskMemoDrafts = (() => {
  const store = DeskJournalDraftStore;
  let composerContext = '';
  let listTimer;
  let renderedList = null;
  let resumeFocus = null;
  const author = () => state.cloudIdentity?.uid || state.firebaseUser?.uid || '';
  const el = id => document.getElementById(id);

  function scope(worker, memoId = '') {
    if (!author() || !worker || worker === '전체' || worker === DESK_ROUTINE_TAB_KEY) return null;
    return { author: author(), date: state.desk.daily.dateKey || getDeskDateKey_(new Date()), worker, memoId };
  }
  function composeScope() { return scope(state.desk.daily.selectedWorker); }
  function hint(message) { el('deskDraftStatus').textContent = message; }

  function renderList() {
    clearTimeout(listTimer);
    const result = store.list(author());
    const visibleDrafts = result.items.filter(d => !isDeskStaffAccount_() || isSameDeskWorkerName_(d.scope.worker, getDeskIdentityName_()));
    const conflicts = visibleDrafts.filter(d => d.conflict).length;
    el('deskDraftCount').textContent = result.unreadable ? '확인 필요' : visibleDrafts.length + '건' + (conflicts ? ' · 원본 변경 ' + conflicts + '건' : '');
    el('deskDraftHint').textContent = result.unreadable ? '일부 초안을 읽을 수 없습니다. 사이트 데이터를 보존해 주세요.'
      : visibleDrafts.length ? '이어 쓸 초안을 선택하세요. 저장을 누르면 업무일지에 반영됩니다.' : '이 계정으로 이 브라우저에 보관한 초안이 없습니다.';
    const list = el('deskDraftList');
    const signature = el('deskJournalDrafts').open ? JSON.stringify(visibleDrafts.map(d => d.revision)) : '';
    if (signature === renderedList) return;
    renderedList = signature;
    if (!signature) { list.replaceChildren(); return; }
    const rows = visibleDrafts.map(draft => {
      const row = document.createElement('li');
      const title = document.createElement('strong');
      title.textContent = draft.scope.date + ' · ' + draft.scope.worker + (draft.conflict ? ' · ' + draft.conflict : draft.scope.memoId ? ' · 수정 중' : ' · 새 기록');
      const body = document.createElement('div');
      body.textContent = draft.values.text;
      row.append(title, body);
      for (const [action,label] of [['resume','이어쓰기'],['discard','초안 삭제']]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.draftAction = action;
        button.dataset.draftRevision = draft.revision;
        button.textContent = label;
        row.append(button);
      }
      return row;
    });
    list.replaceChildren(...rows);
  }
  function refreshListSoon() { clearTimeout(listTimer); listTimer = setTimeout(renderList, 160); }

  function applyComposer(values = {}) {
    deskJournalMemoInputEl.value = values.text || '';
    deskJournalMemoDurationEl.value = values.duration || '';
    Object.assign(state.desk.daily, { memoType: values.category || '일반', memoTypeManual: !!values.manual,
      memoHighlight: !!values.highlight, memoMode: values.mode || 'report' });
  }

  function switchComposer() {
    const context = composeScope();
    const next = context && store.scopeKey(context);
    if (next === composerContext) return;
    composerContext = next;
    const draft = store.resume(context);
    applyComposer(draft?.values);
    hint(draft ? '이 브라우저의 초안을 불러왔습니다. 저장하면 업무일지에 반영됩니다.' : '');
    refreshListSoon();
    if (context && store.hasUnstored(context.author)) hint('이 탭에서만 보관 중인 초안이 있습니다. 서버 저장을 확인한 뒤 닫아 주세요.');
  }

  function capture(context, values, empty) {
    if (!context) return;
    try {
      const tier = empty ? store.discard(store.current(context)) : store.write(context, values);
      hint(empty ? '' : tier === 'tab' ? '이 탭에 초안을 보관했습니다. 새로고침 후 이어쓸 수 있습니다. 서버 저장 전에는 탭을 닫지 마세요.' : '초안을 이 브라우저에 보관했습니다.');
    } catch {
      hint('초안을 기기에 보관하지 못했습니다. 창을 닫기 전에 서버 저장을 확인하거나 내용을 복사해 주세요.');
    }
    refreshListSoon();
  }

  function recordComposer() {
    const context = composeScope();
    if (!context || composerContext !== store.scopeKey(context)) return;
    const daily = state.desk.daily;
    const values = { text: deskJournalMemoInputEl.value, duration: deskJournalMemoDurationEl.value,
      category: daily.memoType, manual: !!daily.memoTypeManual, highlight: !!daily.memoHighlight, mode: daily.memoMode };
    capture(context, values, !values.text && !values.duration);
  }

  function recordEdit(card) {
    const id = card?.dataset.deskJournalMemoCard;
    const memo = id && getDeskDailyJournalMemos_(state.desk.daily.dateKey).find(item => item.id === id);
    if (!memo || !card.querySelector('[data-desk-journal-memo-edit-input]')) return;
    const context = scope(memo.worker, id);
    const values = { text: card.querySelector('[data-desk-journal-memo-edit-input]').value,
      time: card.querySelector('[data-desk-journal-memo-time]').value,
      category: card.querySelector('[data-desk-journal-memo-type]').value,
      duration: card.querySelector('[data-desk-journal-memo-duration]').value,
      original: card.dataset.draftOriginal };
    capture(context, values, false);
  }

  function complete(context) {
    try { store.discard(store.current(context)); hint(''); }
    catch { hint('보관된 초안을 정리하지 못했습니다. 입력 기록을 확인해 주세요.'); }
    refreshListSoon();
  }

  function handleAction(event) {
    const button = event.target.closest('[data-draft-action]');
    if (!button) return;
    const draft = store.list(author()).items.find(item => item.revision === button.dataset.draftRevision);
    if (!draft || (isDeskStaffAccount_() && !isSameDeskWorkerName_(draft.scope.worker, getDeskIdentityName_()))) { renderList(); return; }
    if (button.dataset.draftAction === 'discard') {
      if (!confirm('이 초안을 삭제할까요?')) return;
      try {
        const selected = store.current(draft.scope)?.revision === draft.revision;
        store.discard(draft);
        if (selected && store.scopeKey(draft.scope) === composerContext) { composerContext = ''; }
        if (selected && draft.scope.memoId && state.desk.daily.editingMemoId === draft.scope.memoId) state.desk.daily.editingMemoId = '';
      } catch { hint('초안을 삭제하지 못했습니다.'); return; }
    } else {
      if (!store.select(draft)) {
        hint('먼저 화면에 남은 초안을 복사하거나 저장해 주세요.');
        return;
      }
      if (state.desk.daily.dateKey !== draft.scope.date) resetDeskDailyCarryoverLoad_();
      state.desk.daily.dateKey = draft.scope.date;
      state.desk.daily.selectedWorker = draft.scope.worker;
      state.desk.daily.reportWorker = draft.scope.worker;
      state.desk.daily.workerDetailTab = 'memos';
      state.desk.daily.editingMemoId = draft.scope.memoId;
      resumeFocus = draft.scope;
      composerContext = '';
    }
    renderDeskDailyJournal_();
    renderList();
  }

  function recoverConflict(item, snapshot, serverMemo) {
    const revision = snapshot.keys.at(-1)?.split('/').at(-1);
    if (!revision || !item.writeGuard?.author) throw Error('수정 초안의 작성자를 확인할 수 없습니다.');
    const draft = {
      scope: { author:item.writeGuard.author, date:item.dateKey, worker:item.worker, memoId:serverMemo ? item.id : '' },
      revision:'conflict-' + revision, savedAt:Date.now(),
      conflict: serverMemo ? '원본 변경 · 수정 보류' : '원본 삭제 · 새 기록으로 복구 가능',
      values: { text:item.text, category:item.category, manual:true, mode:item.mode, highlight:!!item.highlight,
        duration:String(item.durationMinutes || ''), time:formatDeskJournalTimeOnly_(item.createdAt),
        original:item.writeGuard.versions.at(-1) || 'missing' }
    };
    store.archive(draft);
    if (author() === draft.scope.author) {
      el('deskJournalDrafts').open = true;
      renderList();
    }
  }

  function focusResumed() {
    const pending = resumeFocus;
    if (!pending) return;
    resumeFocus = null;
    if (pending.author !== author() || pending.date !== state.desk.daily.dateKey || pending.worker !== state.desk.daily.selectedWorker) {
      hint('원래 날짜와 근무자를 확인해 주세요. 초안 목록에서 내용을 복사할 수 있습니다.');
      return;
    }
    const field = pending.memoId
      ? deskJournalMemoListEl.querySelector('[data-desk-journal-memo-edit-input="' + CSS.escape(pending.memoId) + '"]')
      : deskJournalMemoInputEl;
    if (field) field.focus();
    else hint('원본 기록을 찾을 수 없습니다. 초안 목록에서 내용을 복사할 수 있습니다.');
  }

  function bind() {
    el('deskJournalDrafts').addEventListener('toggle', renderList);
    el('deskDraftList').addEventListener('click', handleAction);
    for (const type of ['input','change']) {
      deskJournalMemoListEl.addEventListener(type, e => recordEdit(e.target.closest('[data-desk-journal-memo-card]')));
    }
    deskJournalMemoDurationEl.addEventListener('input', recordComposer);
    window.addEventListener('pagehide', recordComposer);
    refreshListSoon();
    window.addEventListener('storage', e => { if (e.key === null || store.isKey(e.key)) refreshListSoon(); });
  }

  function resetView() {
    composerContext = '';
    resumeFocus = null;
    state.desk.daily.editingMemoId = '';
    switchComposer();
    renderList();
  }

  return { bind, scope, composeScope, switchComposer, recordComposer, recordEdit, complete, refreshListSoon, resetView, focusResumed, recoverConflict,
    stamp:store.stamp, hasUnstored: () => store.hasUnstored(author()), current: context => store.current(context) };
})();
