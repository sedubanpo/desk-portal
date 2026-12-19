// Fourth-floor setup reuses the portal's version-checked snapshot transaction.
// Storage keys predate the renaming. In particular, "2관" means today's 3관(2동).
(() => {
  const el = id => document.getElementById(id);
  const places = el('supplyPlaces');
  el('supplyPlacesBtn').onclick = () => places.showModal();
  places.querySelector('.supply-dismiss').onclick = () => places.close();

  const target = '2관(4층)';
  const modal = el('supplyBulk');
  const search = el('bulkSearch');
  const rows = el('bulkItems');
  const all = el('bulkAll');
  const save = el('bulkSave');
  const error = el('bulkError');
  const refresh = el('bulkRefresh');
  const sources = Array.from(modal.querySelectorAll('[data-stock-source]'));
  const drafts = new Map();
  let source, baseline, saving = false, dirty = false;
  const selected = () => drafts.get(source).filter(row => row.checked);
  const visible = () => drafts.get(source).filter(row => !row.node.hidden);
  const currentSession = () => state.desk.supplies.syncedSnapshot === baseline;
  const busy = () => hasUnsavedDeskSupplies_() || deskSuppliesWrite_ || state.desk.supplies.loadingPromise;

  function summary() {
    const filtered = visible();
    const checked = filtered.filter(row => row.checked).length;
    all.checked = !!checked && checked === filtered.length;
    all.indeterminate = !!checked && checked < filtered.length;
    all.disabled = !filtered.length;
    const list = selected();
    const empty = list.filter(row => !row.qty.value).length;
    const hidden = list.length - checked;
    el('bulkCount').textContent = list.length + '종 선택' + (hidden ? ' (검색 외 ' + hidden + '종 포함)' : '') +
      (empty ? ' · 빈칸 ' + empty + '건은 0으로 등록' : '');
    save.textContent = saving ? '저장 중…' : list.length + '종 등록';
    save.disabled = saving || !list.length || !refresh.hidden;
  }

  function filter() {
    const key = normalizeDeskSearchValue_(search.value);
    for (const row of drafts.get(source)) row.node.hidden = !row.text.includes(key);
    const empty = rows.querySelector('.bulk-empty');
    empty.hidden = !!visible().length;
    empty.textContent = drafts.get(source).length ? '검색 결과가 없습니다.' : '이 관에서 새로 가져올 품목이 없습니다.';
    summary();
  }

  function toggle(row, checked) {
    row.checked = row.box.checked = checked;
    row.node.classList.toggle('is-skipped', !checked);
    for (const input of [row.qty, row.max, row.safety]) input.disabled = !checked;
  }

  function makeRow(item) {
    const stock = getDeskSupplyStock_(item, source);
    const beforeUnit = getDeskBranchStockUnit_(item.unit, source);
    const unit = getDeskBranchStockUnit_(item.unit, target);
    const node = document.createElement('div');
    node.className = 'bulk-row';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.setAttribute('aria-label', item.itemName + ' 등록 선택');
    const info = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = item.itemName;
    const spec = document.createElement('small');
    spec.textContent = item.productName === '-' ? '' : item.productName;
    info.append(name, spec);
    if (beforeUnit !== unit) {
      const note = document.createElement('small');
      note.className = 'unit-check';
      note.textContent = beforeUnit + ' → ' + unit + ' · 기준 확인';
      info.append(note);
    }
    node.append(box, info);
    function number(label, initial, min) {
      const wrap = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'number';
      input.inputMode = 'numeric';
      input.min = min;
      input.step = 1;
      input.required = initial !== '';
      input.value = initial;
      input.placeholder = '0';
      input.setAttribute('aria-label', item.itemName + ' ' + label);
      wrap.append(input);
      node.append(wrap);
      return input;
    }
    const safety = number('안전 재고', stock.safetyQty, 0);
    const max = number('최대 수량', stock.maxQty, 1);
    const qty = number('2관 현재 수량', '', 0);
    qty.parentElement.append(document.createTextNode(unit));
    const row = {id:item.id, identity:JSON.stringify([item.itemName, item.productName, item.unit]), node, box, safety, max, qty, text:normalizeDeskSearchValue_(item.itemName + ' ' + item.productName)};
    toggle(row, true);
    box.onchange = () => { toggle(row, box.checked); summary(); };
    return row;
  }

  function choose(branch) {
    source = branch;
    sources.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.stockSource === source)));
    search.value = error.textContent = '';
    const active = baseline.consumables.filter(item => getDeskSupplyStock_(item, source).maxQty > 0);
    if (!drafts.has(source)) {
      const available = active.filter(item => {
        const dest = getDeskSupplyStock_(item, target);
        return !dest.maxQty && !dest.qty && !dest.safetyQty;
      });
      drafts.set(source, available.map(makeRow));
    }
    const list = drafts.get(source);
    const skipped = active.length - list.length;
    el('bulkSkipped').textContent = '신규 ' + list.length + '종' + (skipped ? ' · 2관에 기록이 있는 ' + skipped + '종 제외' : '');
    const empty = document.createElement('p');
    empty.className = 'bulk-empty';
    rows.replaceChildren(...list.map(row => row.node), empty);
    rows.parentElement.scrollTop = 0;
    filter();
  }

  el('supplyBulkOpen').onclick = () => {
    if (!state.desk.supplies.loaded || !state.desk.supplies.syncedSnapshot || busy()) {
      showDeskSupplyCopyStatus_('재고 동기화가 끝나면 다시 열어 주세요.', true);
      return;
    }
    baseline = state.desk.supplies.syncedSnapshot;
    drafts.clear();
    saving = dirty = modal.inert = false;
    refresh.hidden = true;
    choose('본관');
    modal.showModal();
  };
  sources.forEach(btn => btn.onclick = () => { if (source !== btn.dataset.stockSource) choose(btn.dataset.stockSource); });
  search.oninput = filter;
  all.onchange = () => {
    visible().forEach(row => toggle(row, all.checked));
    dirty = true;
    summary();
  };
  rows.oninput = event => {
    dirty = true;
    error.textContent = '';
    summary();
  };
  rows.onkeydown = event => {
    if (event.key !== 'Enter' || event.target.type !== 'number') return;
    event.preventDefault();
    const column = ['safety','max','qty'].find(key => drafts.get(source).some(row => row[key] === event.target));
    if (!column) return;
    const next = visible().filter(row => row.checked).map(row => row[column]);
    const input = next[next.indexOf(event.target)+1];
    if (input) { input.focus(); input.select(); }
  };
  const canClose = () => !saving && (!dirty || confirm('입력 중인 2관 등록 내용을 지우고 닫을까요?'));
  modal.oncancel = event => { if (!canClose()) event.preventDefault(); };
  modal.querySelector('.supply-dismiss').onclick = el('bulkCancel').onclick = () => { if (canClose()) modal.close(); };
  modal.onclose = () => {
    if (modal.open) return;
    drafts.clear();
    rows.replaceChildren();
    baseline = null;
    search.value = error.textContent = '';
  };

  function validate(list) {
    for (const row of list) {
      row.safety.max = row.qty.max = row.max.value;
      for (const input of [row.max, row.safety, row.qty]) {
        if (input.validity.valid) continue;
        if (row.node.hidden) { search.value = ''; filter(); }
        error.textContent = input.getAttribute('aria-label') + (input === row.max
          ? '에 1 이상의 정수를 입력하세요.' : '에 0부터 최대 수량까지 정수를 입력하세요.');
        input.focus();
        input.select();
        return false;
      }
    }
    return true;
  }

  // Rebase only the same products. A new or renamed item needs an explicit choice.
  // A concurrent registration disappears from the list, never gets overwritten.
  refresh.onclick = async () => {
    if (saving || !modal.open || busy()) return;
    const session = deskSuppliesSession_;
    saving = modal.inert = true;
    error.textContent = '최신 재고를 확인하고 있습니다.';
    try {
      const result = await runServer('getDeskSuppliesData', {session});
      if (session !== deskSuppliesSession_) return;
      if (!result?.success || !result.data) throw new Error(result?.message || '재고 조회에 실패했습니다.');
      const previous = new Map(drafts);
      const active = source;
      applyDeskSuppliesData_(result.data, true);
      baseline = state.desk.supplies.syncedSnapshot;
      markDeskSuppliesSynced_();
      setDeskSuppliesSyncStatus_('idle');
      renderDeskSupplies_();
      drafts.clear();
      for (const [branch, oldRows] of previous) {
        const prior = new Map(oldRows.map(row => [row.id,row]));
        choose(branch);
        for (const row of drafts.get(branch)) {
          const old = prior.get(row.id);
          if (!old || row.identity !== old.identity) { toggle(row, false); continue; }
          for (const field of ['safety','max','qty']) row[field].value = old[field].value;
          toggle(row, old.checked);
        }
      }
      choose(active);
      refresh.hidden = true;
      error.textContent = '최신 목록에서 같은 품목의 입력값을 유지했습니다. 등록할 내용을 다시 확인하세요.';
    } catch (err) {
      if (session === deskSuppliesSession_) error.textContent = err.message || '재고 조회에 실패했습니다.';
    } finally {
      if (session === deskSuppliesSession_) { saving = modal.inert = false; summary(); }
    }
  };

  save.onclick = async () => {
    if (saving || !modal.open) return;
    const list = selected();
    if (!list.length || !validate(list)) return;
    if (!currentSession() || busy() || !canUseDeskCloudApi_('saveDeskSuppliesSnapshot')) {
      error.textContent = '재고가 변경되었거나 동기화 중입니다. 새로고침 후 다시 열어 주세요.';
      return;
    }
    const session = deskSuppliesSession_;
    const data = structuredClone(baseline);
    const byId = new Map(data.consumables.map(item => [item.id,item]));
    for (const row of list) {
      const item = byId.get(row.id);
      const stock = {qty:Number(row.qty.value), safetyQty:Number(row.safety.value), maxQty:Number(row.max.value)};
      const branchStocks = {...item.branchStocks, [target]:stock};
      item.changeHistory = buildDeskSupplyFormChangeHistory_(item, branchStocks);
      item.branchStocks = branchStocks;
      // Registration alone should never put items on a purchase request.
      data.purchaseSelections[deskSupplyStockKey_(item.id,target)] = {selected:false, requestQty:Math.max(1, stock.maxQty-stock.qty)};
    }
    error.textContent = '';
    saving = true;
    summary();
    modal.inert = true;
    setDeskSuppliesSyncStatus_('pending');
    renderDeskSuppliesSyncStatus_();
    state.desk.supplies.unsavedChanges = true;
    const request = Promise.resolve().then(() => runServer('saveDeskSuppliesSnapshot', {data, expectedData:baseline}));
    deskSuppliesWrite_ = request;
    try {
      const result = await request;
      if (session !== deskSuppliesSession_) return;
      if (!result?.success || !result.data) throw new Error(result?.message || '등록하지 못했습니다. 연결을 확인해 주세요.');
      applyDeskSuppliesData_(result.data, true);
      markDeskSuppliesSynced_();
      setDeskSuppliesSyncStatus_('idle');
      Object.assign(state.desk.supplies, {inventoryBranch:target, stockFilter:'전체', favoriteOnly:false, searchText:'', tagSearch:''});
      deskSupplySearchEl.value = deskSupplyTagSearchEl.value = '';
      modal.close();
      renderDeskSupplies_();
      document.querySelector('#deskSupplyInventoryCapture .desk-supply-table-wrap').scrollTop = 0;
      showDeskSupplyCopyStatus_('2관(4층)에 소모품 ' + list.length + '종을 등록했습니다.');
    } catch (err) {
      if (session !== deskSuppliesSession_) return;
      refresh.hidden = false;
      setDeskSuppliesSyncStatus_('error');
      renderDeskSuppliesSyncStatus_();
      error.textContent = err.message || '저장 결과를 확인할 수 없습니다. 새로고침 후 확인해 주세요.';
    } finally {
      if (deskSuppliesWrite_ === request) deskSuppliesWrite_ = null;
      if (session === deskSuppliesSession_) {
        state.desk.supplies.unsavedChanges = false;
        saving = modal.inert = false;
        if (modal.open) summary();
      }
    }
  };
})();


// Small, self-contained isometric landmarks also render in copied stock images.
(() => {
  const tree = (x,y) => `<g transform="translate(${x} ${y})">
    <ellipse cx="1" cy="1" rx="7" ry="2.6" fill="#476e87" opacity=".16"/>
    <path stroke="#66738a" stroke-width="2" d="M0 0v-10"/>
    <path fill="#38af83" d="M0-23Q5-23 6-11Q6-5 0-5Q-6-5-6-11Q-5-23 0-23"/>
    <path fill="#76d6a5" d="M0-23Q-3-16 0-5Q-6-5-6-11Q-5-23 0-23"/></g>`;
  const box = (x,y,color,shade,top) => `<g transform="translate(${x} ${y})">
    <path fill="${color}" d="M0 12 23 0 46 12v25L23 49 0 37Z"/>
    <path fill="${shade}" d="m23 24 23-12v25L23 49Z"/>
    <path fill="${top}" d="M0 12 23 0 46 12 23 24Z"/>
    <path fill="#fff" opacity=".76" d="m10 7 6-3 23 12v8l-6 3v-8Z"/>
    <path fill="#fff" opacity=".88" d="m4 26 9 4.5v7l-9-4.5Z"/></g>`;
  function building(key) {
    const mall = key === 'annex3';
    const left = mall ? 9 : 21, w = mall ? 68 : 47;
    const depth = mall ? 25 : 31;
    const h = mall ? 45 : 60;
    const y = 85 - h - w*.36;
    const wall = (right, width) => {
      const step = h/5;
      const cols = right ? 3 : mall ? 7 : 4;
      const bars = Array.from({length:5},(_,i) => {
        const selected = i === (key === 'annex2' ? 1 : 0);
        const windows = Array.from({length:cols},(_,col) => {
          const x = 3+col*(width-4)/cols;
          const entry = i===4 && !right && col===Math.floor(cols/2);
          return `<rect x="${x}" y="2" width="${(width-4)/cols-2}" height="${step-(entry?2:4)}" rx=".6" fill="${entry?'#414e75':selected?'#fff':right?'#779abe':'#9ebcda'}" opacity="${selected?'.92':'.88'}"/>`;
        }).join('');
        return `<g transform="translate(0 ${i*step})">${selected?`<rect width="${width}" height="${step}" fill="currentColor"/>`:''}${windows}</g>`;
      }).join('');
      return `<g transform="translate(${right?w:0} ${right?w*.36:0}) skewY(${right?-19.8:19.8})">
        <rect width="${width}" height="${h}" fill="${right?'#b8cee5':'#f9fdff'}"/>${bars}</g>`;
    };
    return `<path d="M2 71 49 52 114 75 66 96Z" fill="#6481a4" opacity=".13"/>
      <g transform="translate(${left} ${y})">${wall(false,w)}${wall(true,depth)}
        <g transform="matrix(1 .36 1 -.36 0 0)">
          <rect width="${w}" height="${depth}" fill="#fff"/><rect x="3" y="3" width="${w-6}" height="${depth-6}" rx="1.5" fill="#d7e6f5"/>
          <rect x="8" y="9" width="16" height="10" fill="#b2cae6"/><rect x="6" y="11" width="16" height="10" fill="#fff"/>
        </g>
        ${mall?'<path fill="#f5a042" d="m-3 34 68 24 3-5L0 29Z"/><path fill="#d97a25" d="M-3 34v3l68 24v-3Z"/>':''}
      </g>${tree(14,78)}${tree(100,83)}`;
  }
  for (const slot of document.querySelectorAll('[data-stock-art]')) {
    const key = slot.dataset.stockArt;
    const artwork = key === 'all'
      ? '<ellipse cx="59" cy="79" rx="47" ry="12" fill="#416bb9" opacity=".16"/>' +
        box(53,31,'#709dff','#3e6ee2','#a7c9ff') + box(15,34,'#4d84f5','#3056c1','#80b4ff') +
        box(34,5,'#8eb5ff','#4778eb','#c5deff') + box(51,49,'#ffc977','#f29944','#ffe0a6')
      : building(key);
    slot.innerHTML = '<svg viewBox="0 0 116 102" aria-hidden="true" focusable="false">' + artwork + '</svg>';
  }
})();
