// The server owns acknowledged drafts. Local storage is a write-ahead buffer
// for keystrokes that have not been acknowledged yet (including legacy drafts).
const DeskJournalDraftStore = (() => {
  const prefix = 'desk_portal_journal_draft_v1/';
  const active = new Map();
  const remote = new Map();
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
  function pending(author) {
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
          draft.draftId ||= draft.revision;
          items.set(draft.revision, draft);
        } catch { unreadable = true; }
      }
    } catch { if (tier === 'browser') unreadable = true; }
    for (const draft of active.values()) {
      if (draft.scope.author === author && problems.has(scopeKey(draft.scope))) items.set(draft.revision, draft);
    }
    return { items: [...items.values()].sort((a,b) => b.savedAt - a.savedAt), unreadable };
  }

  function list(author) {
    const { items, unreadable } = pending(author);
    const ids = new Set(items.map(d => d.draftId));
    for (const draft of remote.values()) {
      if (draft.scope.author === author && !ids.has(draft.draftId)) items.push(draft);
    }
    return { items: items.sort((a,b) => b.savedAt - a.savedAt), unreadable };
  }

  function updatePending(draft) {
    // Do not recreate a key retired by another tab.
    for (const tier of ['browser','tab']) {
      try {
        const storage = storageFor(tier);
        if (storage.getItem(key(draft))) storage.setItem(key(draft), JSON.stringify(draft));
      } catch { /* A stale base on reload will fork, never overwrite. */ }
    }
  }

  function acknowledge(draft, savedAt) {
    const synced = { ...draft, savedAt, synced: true, baseRevision: draft.revision };
    delete synced.priorRevision;
    remote.set(draft.draftId, synced);
    for (const tier of ['browser','tab']) {
      forget(key(draft), tier);
      if (draft.priorRevision && !draft.priorRevision.includes('/')) forget(authorPrefix(draft.scope.author) + draft.priorRevision, tier);
    }
    const selected = current(draft.scope);
    if (selected?.revision === draft.revision) {
      active.set(scopeKey(draft.scope), synced);
      problems.delete(scopeKey(draft.scope));
    }
    return synced;
  }

  function current(scope) { return scope && active.get(scopeKey(scope)); }

  // Only resume an unambiguous draft. A submitted revision may have reached
  // the server even if the tab closed before its response came back.
  function resume(scope, editing = false) {
    if (!scope || (scope.memoId && !editing)) return;
    const selected = current(scope);
    if (selected?.synced) {
      // A different device may have updated a worker tab while it was hidden.
      const latest = remote.get(selected.draftId);
      if (latest) select(latest);
      else active.delete(scopeKey(scope));
    }
    if (current(scope)) return current(scope);
    const candidates = list(scope.author).items.filter(d =>
      scopeKey(d.scope) === scopeKey(scope) && !d.conflict && !d.submission && !d.retiring);
    if (candidates.length === 1 && select(candidates[0])) return candidates[0];
  }

  function write(scope, values) {
    const previous = current(scope);
    const context = scopeKey(scope);
    const unchanged = previous && Object.keys({ ...previous.values, ...values }).every(k => previous.values[k] === values[k]);
    if (unchanged && problems.get(context)?.tier !== 'memory') return problems.get(context)?.tier || 'browser';
    const revision = crypto.randomUUID();
    const parent = previous?.submission ? null : previous;
    const draft = unchanged ? previous :
      { scope, values, revision, savedAt: Date.now(), draftId: parent?.draftId || revision,
        baseRevision: parent?.baseRevision || null, ...(parent?.conflict ? {conflict:parent.conflict} : {}) };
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
    remote.delete(draft.draftId);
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
    draft.draftId ||= draft.revision;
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
  function reset() {
    remote.clear();
    // Unconfirmed entries are available in the offline buffer; keep volatile
    // copies if the browser declined both storage tiers.
    for (const [key, item] of active) if (item.synced) active.delete(key);
  }

  return { list, current, resume, write, discard, select, archive, scopeKey, stamp,
    remote, active, reset, pending, acknowledge, updatePending, isKey: name => name?.startsWith(prefix),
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
  const visible = draft => !isDeskStaffAccount_() || isSameDeskWorkerName_(draft.scope.worker, getDeskIdentityName_());
  function hint(message, error = false) {
    el('deskDraftStatus').textContent = message;
    el('deskDraftStatus').classList?.toggle('is-error', error);
  }
  function onStatus(draft, message, error) {
    const context = draft.scope;
    if (context.author !== author() || context.date !== state.desk.daily.dateKey || context.worker !== state.desk.daily.selectedWorker) return;
    const current = store.current(context);
    if (current && current.revision !== draft.revision) return;
    if (context.memoId && context.memoId !== state.desk.daily.editingMemoId) return;
    hint((context.memoId ? '수정 중 · ' : '') + message, error);
  }
  const cloud = window.createDeskJournalSync?.({ store, author, visible, onStatus, changed: reconcile });

  function reconcile(updateForm, retired = null) {
    renderList();
    if (!updateForm) return;
    const context = composeScope();
    if (!context || composerContext !== store.scopeKey(context)) return;
    const current = store.current(context) || (retired && store.scopeKey(retired.scope) === composerContext ? retired : null);
    if (current && !current.synced && current !== retired) return;
    if (current && store.remote.get(current.draftId)?.revision === current.revision) return;
    // A background read may only replace an unchanged, acknowledged form.
    if (deskJournalMemoInputEl.value !== (current?.values.text || '') ||
        deskJournalMemoDurationEl.value !== (current?.values.duration || '')) return;
    if (current) store.active.delete(composerContext);
    const updated = current && store.remote.get(current.draftId);
    if (updated) store.select(updated);
    const next = updated || (!current && store.resume(context));
    if (!next && !current) return;
    applyComposer(next?.values);
    hint(next ? '서버 초안을 불러왔습니다.' : '다른 창에서 초안을 등록하거나 삭제했습니다.');
    syncDeskMemoComposerState_();
  }

  function renderList() {
    clearTimeout(listTimer);
    const result = store.list(author());
    const visibleDrafts = result.items.filter(d => !d.retiring && visible(d));
    const waiting = visibleDrafts.filter(d => !d.synced).length;
    const issue = cloud?.readError || cloud?.waiting;
    const conflicts = visibleDrafts.filter(d => d.conflict).length;
    el('deskDraftCount').textContent = visibleDrafts.length + '건' + (cloud?.invalid ? ' · 저장 확인 필요' : issue ? ' · 연결 확인' : waiting ? ' · 저장 대기 ' + waiting + '건'
      : conflicts ? ' · 별도 보관 ' + conflicts + '건' : '');
    el('deskDraftHint').textContent = result.unreadable ? '이 기기에서 읽지 못한 초안이 있습니다. 사이트 데이터를 보존해 주세요.'
      : cloud?.invalid ? '자동 저장할 수 없는 초안이 있습니다. 근무자와 글자 수를 확인해 주세요.'
      : issue ? '서버 연결을 확인해 주세요. 연결되면 자동으로 다시 시도합니다.'
      : visibleDrafts.length ? '내 계정의 초안입니다. 업무일지에는 저장 버튼을 눌러 등록하세요.'
      : cloud?.loaded ? '작성 중인 초안이 없습니다.' : '서버에서 내 초안을 확인하고 있습니다.';
    el('deskDraftHint').classList.toggle('is-error', !!issue || !!cloud?.invalid);
    const list = el('deskDraftList');
    const signature = el('deskJournalDrafts').open ? JSON.stringify(visibleDrafts.map(d => [d.revision, !!d.synced, d.conflict])) : '';
    if (signature === renderedList) return;
    renderedList = signature;
    if (!signature) { list.replaceChildren(); return; }
    const rows = visibleDrafts.map(draft => {
      const row = document.createElement('li');
      const title = document.createElement('strong');
      title.textContent = draft.scope.date + ' · ' + draft.scope.worker + (draft.conflict ? ' · ' + draft.conflict : draft.scope.memoId ? ' · 수정 중' : ' · 새 기록');
      const body = document.createElement('div');
      body.textContent = draft.values.text;
      const meta = document.createElement('span');
      meta.textContent = (draft.synced ? '서버 저장' : draft.submission ? '등록 확인 필요' : '저장 대기') +
        ' · ' + new Date(draft.savedAt).toLocaleString('ko-KR', { timeZone:'Asia/Seoul', hour:'2-digit', minute:'2-digit' });
      row.append(title, meta, body);
      const actions = [['resume','이어쓰기']];
      if (draft.scope.memoId) actions.push(['copy','새 기록으로 복사']);
      actions.push(['discard','초안 삭제']);
      for (const [action,label] of actions) {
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
    cloud?.start();
    const context = composeScope();
    const next = context && store.scopeKey(context);
    if (next === composerContext) return;
    composerContext = next;
    const draft = store.resume(context);
    applyComposer(draft?.values);
    hint(draft?.synced ? '서버 초안을 불러왔습니다.' : draft ? '기기에 남은 초안입니다. 서버 저장을 기다리고 있습니다.' : '');
    refreshListSoon();
    if (context && store.hasUnstored(context.author)) hint('이 탭에서만 보관 중인 초안이 있습니다. 서버 저장을 확인한 뒤 닫아 주세요.');
  }

  function capture(context, values, empty) {
    if (!context) return;
    try {
      if (empty) {
        const current = store.current(context);
        if (current) cloud ? cloud.discard(current) : store.discard(current);
        hint('');
      } else {
        const tier = store.write(context, values);
        if (!cloud) hint('기기에 보관 중입니다. 서버 저장을 확인한 뒤 닫아 주세요.', true);
        else cloud.schedule(store.current(context));
        if (tier === 'tab') hint('이 탭에 임시 보관했습니다. 서버 저장이 끝날 때까지 닫지 마세요.', true);
      }
    } catch {
      if (!empty) cloud?.schedule(store.current(context), true);
      hint('초안을 기기에 보관하지 못했습니다. 창을 닫기 전에 서버 저장을 확인하거나 내용을 복사해 주세요.', true);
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

  function resumeEdit(id) {
    const memo = getDeskDailyJournalMemos_(state.desk.daily.dateKey).find(item => item.id === id);
    const draft = memo && store.resume(scope(memo.worker, id), true);
    if (draft) hint(draft.synced ? '수정 중이던 서버 초안을 불러왔습니다.' : '기기에 남은 수정 초안을 불러왔습니다.');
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

  function complete(context, submitted = true) {
    const draft = store.current(context);
    try {
      if (!cloud) store.discard(draft);
      else if (submitted) cloud.submitted(draft);
      else cloud.discard(draft);
      hint('');
    }
    catch { hint('보관된 초안을 정리하지 못했습니다. 입력 기록을 확인해 주세요.'); }
    refreshListSoon();
  }

  function handleAction(event) {
    const button = event.target.closest('[data-draft-action]');
    if (!button) return;
    let draft = store.list(author()).items.find(item => item.revision === button.dataset.draftRevision);
    if (!draft || (isDeskStaffAccount_() && !isSameDeskWorkerName_(draft.scope.worker, getDeskIdentityName_()))) { renderList(); return; }
    if (button.dataset.draftAction === 'discard') {
      if (!confirm('이 초안을 삭제할까요?')) return;
      try {
        const selected = store.current(draft.scope)?.revision === draft.revision;
        cloud ? cloud.discard(draft) : store.discard(draft);
        if (selected && store.scopeKey(draft.scope) === composerContext) { composerContext = ''; }
        if (selected && draft.scope.memoId && state.desk.daily.editingMemoId === draft.scope.memoId) state.desk.daily.editingMemoId = '';
      } catch { hint('초안을 삭제하지 못했습니다.'); return; }
    } else {
      if (button.dataset.draftAction === 'copy') {
        // An in-progress edit may outlive its published row. Make it usable
        // without resurrecting a row or destroying the current new-entry draft.
        const id = crypto.randomUUID();
        const { text, duration, category } = draft.values;
        let original;
        try { original = JSON.parse(draft.values.original); } catch { /* Some legacy drafts have no original metadata. */ }
        draft = { draftId:id, revision:id, savedAt:Date.now(), scope:{...draft.scope, memoId:''},
          values:{ text, duration:duration || '', category:category || '일반', manual:true, mode:original?.mode || 'report', highlight:!!original?.highlight } };
        try { store.archive(draft); } catch { /* Server synchronization works without local storage. */ }
        cloud?.schedule(draft,true);
      }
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
      cloud?.schedule(draft, true);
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
    else hint('원본 기록이 없습니다. 변경 이력에서 복구하거나 초안 목록에서 새 기록으로 복사해 주세요.', true);
  }

  function bind() {
    el('deskJournalDrafts').addEventListener('toggle', () => {
      renderList();
      if (el('deskJournalDrafts').open) cloud?.refresh();
    });
    el('deskDraftRefresh')?.addEventListener('click', async event => {
      const button = event.currentTarget;
      button.disabled = true;
      el('deskDraftHint').textContent = '서버에서 내 초안을 확인하고 있습니다.';
      try { cloud?.flush(); await cloud?.refresh(); }
      finally { button.disabled = false; renderList(); }
    });
    window.DeskJournalHistory?.bind();
    cloud?.bind();
    el('deskDraftList').addEventListener('click', handleAction);
    for (const type of ['input','change']) {
      deskJournalMemoListEl.addEventListener(type, e => recordEdit(e.target.closest('[data-desk-journal-memo-card]')));
    }
    deskJournalMemoDurationEl.addEventListener('input', recordComposer);
    window.addEventListener('beforeunload', () => cloud?.flush());
    window.addEventListener('pagehide', () => { recordComposer(); cloud?.flush(); });
    deskJournalMemoInputEl.addEventListener('blur', () => cloud?.flush());
    refreshListSoon();
    window.addEventListener('storage', e => { if (e.key === null || store.isKey(e.key)) refreshListSoon(); });
  }

  function resetView() {
    cloud?.reset();
    window.DeskJournalHistory?.reset();
    window.DeskSlackJournal?.reset();
    composerContext = '';
    resumeFocus = null;
    state.desk.daily.editingMemoId = '';
    switchComposer();
    renderList();
  }

  return { bind, scope, composeScope, switchComposer, recordComposer, recordEdit, resumeEdit, complete, refreshListSoon, resetView, focusResumed, recoverConflict,
    refresh: () => cloud?.refresh(), confirmed: () => cloud?.confirmed(), reference: draft => cloud?.reference(draft),
    stamp:store.stamp, hasUnstored: () => store.hasUnstored(author()) || cloud?.pending, current: context => store.current(context) };
})();
