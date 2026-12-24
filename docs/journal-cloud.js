// A lane serializes writes to one private draft. Server revision checks, not
// timestamps or the browser's focus, decide whether a write may replace it.
window.createDeskJournalSync = function ({ store, author, visible, changed, onStatus }) {
  const lanes = new Map();
  let owner = '', generation = 0, serial = 0;
  let loaded = false, readError = false, reading = null, refreshTimer;
  const ready = () => author() && state.cloudIdentity?.uid === author() && state.firebaseUser?.uid === author() &&
    canUseDeskCloudApi_('getDeskJournalDrafts');
  const valid = token => token === generation && owner && owner === author();
  const live = lane => valid(lane.token) && lanes.get(lane.id) === lane;
  const status = (draft, message, error = false) => onStatus(draft, message, error);

  function reset() {
    ++generation;
    clearTimeout(refreshTimer);
    for (const lane of lanes.values()) clearTimeout(lane.timer);
    lanes.clear();
    store.reset();
    owner = '';
    reading = null;
    loaded = readError = false;
  }

  function start() {
    if (!ready()) return false;
    if (owner === author()) return true;
    reset();
    owner = author();
    // Migrate only this author's pending drafts. A stamped entry may be an
    // unconfirmed publication and must be reviewed instead of autosubmitted.
    for (const draft of store.pending(owner).items) {
      if (!visible(draft) || draft.submission) continue;
      if (lanes.has(draft.draftId)) {
        draft.draftId = crypto.randomUUID();
        draft.baseRevision = null;
        draft.conflict = '기기에 남은 다른 초안';
        store.updatePending(draft);
      }
      schedule(draft);
    }
    refresh();
    return true;
  }

  function refreshSoon() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 250);
  }

  function refresh() {
    if (!start()) return Promise.resolve(false);
    if (reading) return reading;
    const token = generation, readSerial = serial;
    reading = (async () => {
      try {
        const data = await runServer('getDeskJournalDrafts', {});
        if (!valid(token)) return false;
        if (serial !== readSerial) { refreshSoon(); return false; }
        if (!data?.success || !Array.isArray(data.drafts)) throw Error();
        const waiting = new Set(Object.values(window.DeskJournalOutbox?.read(undefined, owner).items || {})
          .flatMap(memo => (memo.writeGuard?.draftRefs || []).map(ref => ref.draftId)));
        const next = new Map();
        for (const draft of data.drafts) {
          if (!draft?.draftId || !draft.revision || draft.scope?.author !== owner ||
              !visible(draft) || waiting.has(draft.draftId) || lanes.get(draft.draftId)?.draft.retiring) continue;
          next.set(draft.draftId, { ...draft, synced:true, baseRevision:draft.revision });
        }
        store.remote.clear();
        for (const [id, draft] of next) store.remote.set(id,draft);
        loaded = true;
        readError = false;
        changed(true);
        return true;
      } catch {
        if (valid(token)) { readError = true; changed(false); }
        return false;
      } finally {
        if (valid(token)) reading = null;
      }
    })();
    return reading;
  }

  function schedule(draft, immediate = false) {
    if (!draft || draft.synced || draft.submission || !visible(draft) || !start() || draft.scope.author !== owner) return;
    const id = draft.draftId;
    const lane = lanes.get(id) || { token: generation, id, since: Date.now(), failures: 0 };
    lanes.set(id, lane);
    if (lane.draft?.revision === draft.revision && !draft.retiring && !immediate) return;
    lane.draft = draft;
    lane.invalid = false;
    clearTimeout(lane.timer);
    if (!draft.retiring) status(draft, '초안 저장 중…');
    if (lane.sending) return;
    // Debounce normal typing, but checkpoint continuous typing every four seconds.
    const delay = immediate ? 0 : Math.max(0, Math.min(700, 4000 - (Date.now() - lane.since)));
    lane.timer = setTimeout(() => transmit(lane), delay);
  }

  async function transmit(lane) {
    if (!live(lane) || lane.sending || lane.invalid || !ready()) return;
    const draft = lane.draft;
    const remove = !!draft.retiring;
    const method = remove ? 'deleteDeskJournalDraft' : 'saveDeskJournalDraft';
    const { draftId, revision, scope, values, conflict } = draft;
    clearTimeout(lane.timer);
    lane.sending = revision;
    try {
      const result = await runServer(method, { draft: { draftId, revision, scope, values, conflict },
        expectedRevision: draft.baseRevision || null });
      if (!live(lane)) return;
      ++serial;
      if (result?.invalidDraft && lane.draft === draft) {
        lane.invalid = true;
        lane.sending = '';
        status(draft, result.message, true);
        changed(false);
        return;
      }
      if (result?.draftConflict) {
        const latest = lane.draft;
        lanes.delete(lane.id);
        if (latest.retiring || (result.retired && latest.revision === revision)) {
          const selected = store.current(latest.scope)?.revision === latest.revision;
          store.discard(latest);
          changed(true, selected ? latest : null);
          if (latest.retiring && !result.retired) status(latest, '다른 PC에서 바뀐 초안은 삭제하지 않았습니다. 최신 내용을 확인해 주세요.', true);
        } else {
          // Keep both versions when two devices diverge. The local text stays in
          // the form and becomes an independent server draft with a new ID.
          latest.draftId = crypto.randomUUID();
          latest.baseRevision = null;
          latest.conflict = '동시 작성 · 별도 보관';
          store.updatePending(latest);
          const selected = store.current(latest.scope);
          if (selected?.revision === latest.revision) Object.assign(selected, latest);
          schedule(latest, true);
          status(latest, '다른 PC의 변경과 내 초안을 각각 보관합니다. 초안 목록에서 비교해 주세요.', true);
        }
        refreshSoon();
        return;
      }
      if (!result?.success || result.revision !== revision || result.draftId !== draftId ||
          (!remove && !Number.isFinite(result.savedAt))) throw Error(result?.message || '');
      lane.failures = 0;
      if (lane.draft !== draft) {
        lane.draft.baseRevision = revision;
        store.updatePending(lane.draft);
        lane.sending = '';
        lane.since = Date.now();
        return transmit(lane);
      }
      lanes.delete(lane.id);
      if (remove) {
        store.discard(draft);
        status(draft, '초안을 삭제했습니다. 변경 이력에서 복구할 수 있습니다.');
      } else {
        const saved = store.acknowledge(draft, result.savedAt);
        status(saved, saved.conflict ? '별도 초안으로 서버에 저장했습니다. 초안 목록에서 확인하세요.' : '서버에 초안 저장됨');
      }
      changed(false);
    } catch (error) {
      if (!live(lane)) return;
      lane.sending = '';
      lane.failures++;
      const message = remove ? '초안 삭제 대기 중' : '초안 저장 대기 중';
      status(lane.draft, message + ' · 연결 후 다시 시도합니다.', true);
      lane.timer = setTimeout(() => transmit(lane), Math.min(60000, 2000 * 2 ** Math.min(lane.failures, 5)));
      changed(false);
    }
  }

  function flush() {
    if (!start()) return;
    for (const lane of lanes.values()) transmit(lane);
  }

  function discard(draft) {
    if (!draft) return;
    store.discard(draft);
    if (!start()) return;
    const deletion = { ...draft, synced:false, retiring:true, submission:undefined };
    try { store.archive(deletion); } catch { /* In-memory retry while this tab remains open. */ }
    ++serial;
    schedule(deletion, true);
  }

  function reference(draft) {
    if (!draft) return null;
    return { draftId: draft.draftId, revision: draft.revision, baseRevision: draft.baseRevision || null,
      sendingRevision: lanes.get(draft.draftId)?.sending || null };
  }

  function submitted(draft) {
    if (!draft) return;
    const lane = lanes.get(draft.draftId);
    if (lane) { clearTimeout(lane.timer); lanes.delete(lane.id); }
    ++serial;
    store.discard(draft);
  }

  function bind() {
    const revisit = () => {
      if (document.hidden || !ready()) return;
      flush();
      if (state.desk.activeTab === 'dailyJournal') refresh();
    };
    window.addEventListener('online', revisit);
    window.addEventListener('focus', revisit);
    document.addEventListener('visibilitychange', () => document.hidden ? flush() : revisit());
    setInterval(() => {
      if (!document.hidden && state.activeModule === 'expense' && state.desk.activeTab === 'dailyJournal') refresh();
    }, 20000);
  }
  return { start, reset, refresh, flush, schedule, discard, reference, submitted, bind,
    confirmed() { ++serial; refreshSoon(); },
    get loaded() { return loaded; }, get readError() { return readError; },
    get invalid() { return [...lanes.values()].some(l => l.invalid); },
    get pending() { return lanes.size > 0; },
    get waiting() { return [...lanes.values()].some(l => l.failures); } };
};
