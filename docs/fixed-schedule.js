// The shared schedule is the only source for placements. Keep the editor's
// revision separate so a recommendation read cannot advance an unsaved draft.
window.DeskFixedSchedule = (() => {
  'use strict';
  const target = {scope:'daily', key:'fixedSchedule'};
  const marker = 'desk_portal_fixed_migrated_v1';
  const byId = id => document.getElementById(id);
  const key = e => JSON.stringify([e.worker,e.weekday,e.slotKey]);
  const cells = rows => new Map(rows.map(e => [key(e),e]));
  const same = (a,b) => a?.status === b?.status && a?.reason === b?.reason;
  let base, legacy, busy = false, dirty = false, conflict = false, readError = false;
  let loading, reviewed = false, session = 0;
  function reset() {
    session++;
    base = legacy = undefined;
    loading = null;
    busy = dirty = conflict = readError = reviewed = false;
    state.desk.fixedScheduleEntries = [];
    state.desk.fixedSchedule = {selectedWorker:'',hiddenWorkers:[]};
    byId('deskFixedScheduleBody').replaceChildren();
    message('');
    controls();
  }
  function readLegacy() {
    try {
      if (localStorage.getItem(marker)) return null;
      const raw = localStorage.getItem(DESK_FIXED_SCHEDULE_STORAGE_KEY);
      const names = JSON.parse(localStorage.getItem(DESK_FIXED_SCHEDULE_HIDDEN_WORKERS_KEY) || '[]');
      if (!raw && !names.length) return null;
      const hiddenWorkers = names.map(canonicalizeDeskWorkerName_).filter(Boolean);
      const rows = JSON.parse(raw || '[]').flatMap(e => e.preset && !e.slotKey
        ? buildDeskFixedEntriesFromPreset_(e.worker,e.weekday,e.preset) : [e]);
      // The legacy grid used the first occurrence of each cell.
      const entries = [...cells(filterDeskActiveFixedScheduleEntries_(rows.map(normalizeDeskFixedScheduleEntry_)).reverse()).values()];
      const defaults = cells(filterDeskActiveFixedScheduleEntries_(buildDefaultDeskFixedScheduleEntries_()));
      if (!hiddenWorkers.length && entries.length === defaults.size && entries.every(e => same(e,defaults.get(key(e))))) return null;
      return {entries,hiddenWorkers};
    } catch {
      readError = true;
      return null;
    }
  }
  function finishMigration() {
    legacy = null;
    // Never delete the original data or write new schedules to the browser.
    try { localStorage.setItem(marker,'1'); } catch {}
  }
  async function request(method, fields) {
    const owner=session;
    const res = await runServer(method,{...target,...fields});
    if (owner !== session) throw Error('근무자가 변경되었습니다.');
    if (!res?.success || res.value === undefined) throw new Error(res?.message || '고정 스케줄 응답을 확인할 수 없습니다.');
    if (res.value === null && method === 'getDeskPortalConfig') return null;
    if (!res.value?.revision || !Array.isArray(res.value.entries) || !Array.isArray(res.value.hiddenWorkers))
      throw new Error('서버의 고정 스케줄 형식을 확인해 주세요.');
    return {...res.value, entries:filterDeskActiveFixedScheduleEntries_(res.value.entries.map(normalizeDeskFixedScheduleEntry_))};
  }
  const read = () => request('getDeskPortalConfig');
  const write = (value,expectedRevision,seeded=false) => request('saveDeskPortalConfig',{value,expectedRevision,seeded});
  async function fetchShared() {
    if (!canManageDeskSchedule_()) throw new Error('근무표 수정 권한이 필요합니다.');
    if (legacy === undefined) legacy = readLegacy();
    let remote = await read();
    // A new browser may have initialized the original presets first. Only
    // untouched presets may yield automatically to a real legacy schedule.
    if (!remote || (remote.seeded && legacy)) {
      try {
        remote = await write(legacy || {
          entries:filterDeskActiveFixedScheduleEntries_(buildDefaultDeskFixedScheduleEntries_()),hiddenWorkers:[]
        },remote?.revision ?? null,!legacy);
      } catch (err) {
        if (err.status !== 409) throw err;
        remote = await read();
        if (!remote) throw err;
      }
    }
    if (legacy && !differences(remote,legacy).length) finishMigration();
    return remote;
  }
  function latest() {
    const owner = session;
    if (!loading) loading = fetchShared().finally(() => { if (owner === session) loading = null; });
    return loading;
  }
  function message(text, error=false) {
    const status = byId('fixedStatus');
    status.textContent = text;
    status.classList.toggle('is-error',error);
  }
  function controls() {
    const locked = busy || !base;
    document.querySelector('.desk-fixed-schedule-layout').inert = locked;
    byId('deskSaveFixedScheduleBtn').disabled = locked;
    byId('deskApplyFixedSchedulePanelBtn').disabled = locked || dirty;
    byId('fixedReload').disabled = busy;
    byId('fixedReview').hidden = !conflict && !(legacy && base);
    byId('fixedReview').disabled = busy || (dirty && !conflict);
    byId('fixedReview').textContent = conflict ? '변경 내용 비교' : '이 PC의 기존 일정 비교';
  }
  function show(remote, draft=remote) {
    if (draft === remote) reviewed = false;
    base = remote;
    dirty = draft !== remote;
    conflict = false;
    state.desk.fixedScheduleEntries = draft.entries.slice();
    state.desk.fixedSchedule.hiddenWorkers = draft.hiddenWorkers.slice();
    renderDeskFixedSchedule_();
    const time = remote.updatedAt ? new Date(remote.updatedAt).toLocaleString('ko-KR',{
      timeZone:'Asia/Seoul', month:'numeric', day:'numeric', hour:'2-digit',minute:'2-digit'
    }) : '';
    message(dirty ? '선택한 변경 사항을 검토한 뒤 저장하세요.' :
      ['서버 저장 완료',remote.updatedBy,time,legacy && '이 PC에 이전할 일정이 있습니다.',
        readError && '이 PC의 이전 기록을 읽지 못했습니다.'].filter(Boolean).join(' · '));
  }
  async function reload(discard=false) {
    const owner = session;
    if (busy || !canManageDeskSchedule_() || (dirty && !discard)) return;
    busy = true;
    controls();
    message('서버에서 고정 스케줄을 불러오는 중…');
    try { show(await latest()); }
    catch (err) { if (owner === session) message('불러오기 실패 · '+err.message,true); }
    finally { if (owner === session) { busy = false; controls(); } }
  }
  function draft() {
    return {entries:state.desk.fixedScheduleEntries,hiddenWorkers:state.desk.fixedSchedule.hiddenWorkers};
  }
  async function save() {
    const owner = session;
    if (!base || busy || !requireDeskScheduleWrite_()) return;
    if (conflict) return review();
    if (!dirty) return reload();
    busy = true;
    controls();
    message('서버에 저장하는 중…');
    try {
      const result = await write(draft(),base.revision);
      if (legacy && (reviewed || !differences(result,legacy).length)) finishMigration();
      show(result);
    } catch (err) {
      if (owner !== session) return;
      conflict = err.status === 409;
      message(conflict ? '다른 PC에서 수정했습니다. 변경 내용을 비교해 주세요.' : '저장 실패 · '+err.message,true);
    } finally { if (owner === session) { busy = false; controls(); } }
  }
  function clear(worker, hide) {
    if (!base || busy || !worker || !requireDeskScheduleWrite_()) return;
    state.desk.fixedScheduleEntries = state.desk.fixedScheduleEntries.filter(e => e.worker !== worker);
    if (hide) state.desk.fixedSchedule.hiddenWorkers.push(worker);
    dirty = true;
    renderDeskFixedSchedule_();
    return save();
  }
  // For an old PC import only explicit cells and hidden names. For concurrent
  // edits compare against the editor's original snapshot, including deletions.
  function differences(remote, source, original) {
    const before = cells(original?.entries || []);
    const current = cells(remote.entries);
    const proposed = cells(source.entries);
    const changes = [];
    for (const id of new Set([...before.keys(),...proposed.keys()])) {
      const next = proposed.get(id), server = current.get(id);
      if (same(before.get(id),next) || same(server,next)) continue;
      const {worker,weekday,slotKey} = next || before.get(id);
      const slot = getDeskFixedTimeSlotCatalog_().find(s => s.key === slotKey);
      const describe = e => e ? [getDeskFixedStatusLabel_(e.status),e.reason].filter(Boolean).join(' · ') : '설정 없음';
      changes.push({title:worker+' · '+'일월화수목금토'[weekday]+'요일 '+(slot?.label || slotKey),
        server:describe(server), next:describe(next), safe:same(before.get(id),server) && !remote.hiddenWorkers.includes(worker),
        apply:map => next ? map.set(id,next) : map.delete(id)});
    }
    for (const name of source.hiddenWorkers) {
      if (remote.hiddenWorkers.includes(name) || original?.hiddenWorkers.includes(name)) continue;
      changes.push({title:name+' · 근무자 목록',server:'표시',next:'숨김',safe:false,
        apply:(_,hidden) => hidden.add(name)});
    }
    return changes;
  }
  async function review() {
    const owner = session;
    if (busy || !base || (!conflict && (dirty || !legacy))) return;
    const importing = !conflict;
    busy = true;
    controls();
    try {
      const remote = await latest();
      const changes = importing ? legacy && differences(remote,legacy) : differences(remote,draft(),base);
      if (!changes?.length) { show(remote); return; }
      const dialog = document.createElement('dialog');
      dialog.className = 'sm-dialog fixed-compare';
      dialog.setAttribute('aria-labelledby','fixedCompareTitle');
      dialog.innerHTML = '<header><h3 id="fixedCompareTitle">'+(importing?'이 PC의 기존 일정 비교':'다른 PC의 변경 내용 비교')+
        '</h3><button type="button" data-close aria-label="닫기">×</button></header>'+
        '<p>체크한 항목만 오른쪽 값으로 바꿉니다. 체크하지 않은 항목은 서버 값을 유지합니다.</p>'+
        '<label><input type="checkbox" data-all> 전체 선택</label><div class="fixed-list"></div>'+
        '<footer><span></span><button type="button" class="sm-primary">선택한 내용 반영</button></footer>';
      const list = dialog.querySelector('.fixed-list');
      const all = dialog.querySelector('[data-all]');
      const checks = changes.map(c => {
        const row = document.createElement('label');
        row.innerHTML = '<input type="checkbox"><span><b></b><small></small></span>';
        row.querySelector('b').textContent = c.title;
        row.querySelector('small').textContent = '서버 '+c.server+' → '+c.next;
        list.append(row);
        const input = row.querySelector('input');
        input.checked = c.safe;
        return input;
      });
      const action = dialog.querySelector('.sm-primary');
      function count() {
        const n = checks.filter(c => c.checked).length;
        all.checked = n === checks.length;
        all.indeterminate = n > 0 && !all.checked;
        dialog.querySelector('footer span').textContent = n+' / '+checks.length+'개 선택';
        action.textContent = n ? '선택한 내용 반영' : '서버 값 유지';
      }
      all.onchange = () => checks.forEach(c => c.checked = all.checked);
      dialog.onchange = count;
      count();
      dialog.querySelector('[data-close]').onclick = () => dialog.close();
      action.onclick = () => dialog.close('apply');
      document.body.append(dialog);
      const closed = new Promise(resolve => { dialog.onclose = resolve; });
      dialog.showModal();
      await closed;
      dialog.remove();
      if (owner !== session || dialog.returnValue !== 'apply') return;
      const map = cells(remote.entries), hidden = new Set(remote.hiddenWorkers);
      checks.forEach((c,i) => { if (c.checked) changes[i].apply(map,hidden); });
      const changed = checks.some(c => c.checked);
      if (importing && !changed) finishMigration();
      if (importing && changed) reviewed = true;
      show(remote,changed ? {entries:[...map.values()],hiddenWorkers:[...hidden]} : remote);
    } catch (err) { if (owner === session) message('비교 실패 · '+err.message,true); }
    finally { if (owner === session) { busy = false; controls(); } }
  }
  function bind() {
    const body = byId('deskFixedScheduleBody');
    function edit() {
      if (busy || !base) return;
      syncDeskFixedScheduleEntriesFromDom_();
      dirty = true;
      controls();
      if (!conflict) message('저장하지 않은 변경 사항이 있습니다.');
    }
    body.addEventListener('input',e => { if (e.target.matches('input')) edit(); });
    body.addEventListener('change',edit);
    byId('fixedReload').onclick = () => {
      if (!dirty || confirm('저장하지 않은 변경 사항을 버리고 서버에서 다시 불러올까요?')) reload(true);
    };
    byId('fixedReview').onclick = review;
    window.addEventListener('beforeunload',event => {
      if (dirty) { event.preventDefault(); event.returnValue = ''; }
    });
    controls();
  }
  return {bind,reset,latest,reload,save,clear,pending:()=>dirty || busy,
    ensure:() => { if (!base || state.desk.view === 'fixedSchedule') return reload(); }};
})();
