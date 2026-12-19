// Suggestions are derived from the signed-in workspace only. Picking a match
// copies editable details into a separate request, never into the stock record.
window.DeskPurchaseForm = (() => {
  const byId = id => document.getElementById(id);
  const form = byId('deskPurchaseCustomForm');
  const name = byId('deskPurchaseCustomItemName');
  const options = byId('purchaseMatches');
  const onHand = byId('purchaseOnHand');
  const unit = byId('purchaseUnit');
  const qty = byId('deskPurchaseCustomQty');
  const product = byId('deskPurchaseCustomProductName');
  const link = byId('deskPurchaseCustomLink');
  const vendor = byId('deskPurchaseCustomVendor');
  const tags = byId('deskPurchaseCustomTags');
  const supplied = new Map();
  let matches = [], active = -1, linkedId = '', unitEdited = false;
  const branch = () => form.elements.purchaseBranch.value;
  const inventory = () => state.desk.supplies.consumables || [];
  const requests = () => state.desk.supplies.purchaseCustomRequests || [];
  const key = value => normalizeDeskSearchValue_(value);

  function stockItem() {
    if (linkedId) return inventory().find(row => row.id === linkedId);
    if (!name.value.trim()) return null;
    const exact = inventory().filter(row => key(row.itemName) === key(name.value));
    if (exact.length === 1) return exact[0];
    return exact.find(row => key(row.productName) === key(product.value));
  }

  function showStock() {
    const item = stockItem();
    onHand.replaceChildren();
    if (!item) {
      if (name.value.trim()) onHand.textContent = '연결된 재고가 없습니다. 입력한 품목으로 요청할 수 있습니다.';
      return;
    }
    const title = document.createElement('b');
    title.textContent = '현재 보유량';
    onHand.append(title);
    for (const place of getDeskSupplyBranches_()) {
      const stock = getDeskSupplyStock_(item, place);
      const status = getDeskSupplyStatus_(stock);
      const chip = document.createElement('span');
      chip.className = status.key;
      const count = stock.qty + getDeskBranchStockUnit_(item.unit, place);
      chip.textContent = deskSupplyBranchLabel_(place) + ' ' + (stock.maxQty ? count : stock.qty ? '미사용 · ' + count : '미사용');
      if (branch() === place) chip.classList.add('current');
      onHand.append(chip);
    }
  }

  function updateUnit() {
    const item = stockItem();
    if (!unitEdited) unit.value = item ? getDeskBranchStockUnit_(item.unit, branch()) : '개';
  }

  function close() {
    active = -1;
    matches = [];
    options.hidden = true;
    options.replaceChildren();
    name.setAttribute('aria-expanded', 'false');
    name.removeAttribute('aria-activedescendant');
  }

  function suggest() {
    close();
    const query = key(name.value);
    if (!query) return;
    const candidates = [
      ...inventory().map(row => ({ row, source: '재고' })),
      ...requests().map(row => ({ row, source: '별도 요청' }))
    ];
    matches = candidates.filter(({row}) =>
      key([row.itemName, row.productName, row.vendor, ...(row.tags || [])].join(' ')).includes(query)
    ).sort((a,b) => Number(key(b.row.itemName).startsWith(query)) - Number(key(a.row.itemName).startsWith(query))).slice(0,7);
    if (!matches.length) return;
    matches.forEach(({row,source}, index) => {
      const option = document.createElement('div');
      option.id = 'purchaseOption-' + index;
      option.dataset.index = index;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      const caption = document.createElement('small');
      caption.textContent = source;
      const label = document.createElement('strong');
      label.textContent = row.itemName;
      const detail = document.createElement('span');
      detail.textContent = [row.productName, row.vendor].filter(Boolean).join(' · ');
      option.append(caption, label, detail);
      options.append(option);
    });
    options.hidden = false;
    name.setAttribute('aria-expanded', 'true');
  }

  function clearSuggestions() {
    for (const [input,value] of supplied) if (input.value === value) input.value = '';
    supplied.clear();
    linkedId = '';
  }

  function choose(index) {
    const match = matches[index];
    if (!match) return;
    clearSuggestions();
    const row = match.row;
    linkedId = match.source === '재고' ? row.id : row.stockId || '';
    name.value = row.itemName;
    for (const [field,value] of [[product,row.productName],[vendor,row.vendor],[link,row.link],[tags,formatDeskTagList_(row.tags)]]) {
      if (!field.value && value && value !== '제품명 미입력') {
        field.value = value;
        supplied.set(field, value);
      }
    }
    if (row.branch && !branch()) form.elements.purchaseBranch.value = row.branch;
    if (!unitEdited && row.requestUnit) unit.value = row.requestUnit;
    else updateUnit();
    close();
    showStock();
    product.focus();
    product.select();
  }

  function refresh() {
    showStock();
    byId('deskPurchaseSearch').value = state.desk.supplies.purchaseSearchText || '';
    for (const btn of document.querySelectorAll('[data-purchase-branch]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.purchaseBranch === (state.desk.supplies.purchaseBranchFilter || '전체')));
    }
    const shops = new Set(requests().map(item => item.vendor).filter(Boolean));
    byId('purchaseShops').replaceChildren(...Array.from(shops, shop => new Option(shop,shop)));
    if (!byId('deskPurchaseCustomRequestDate').value && !state.desk.supplies.editingPurchaseCustomId)
      byId('deskPurchaseCustomRequestDate').value = getDeskDateKey_(new Date());
  }

  function reset() {
    close();
    supplied.clear();
    linkedId = '';
    unitEdited = false;
    byId('purchaseExtras').open = false;
    onHand.replaceChildren();
    byId('purchaseShops').replaceChildren();
  }

  function edit(row) {
    reset();
    linkedId = row.stockId || '';
    form.elements.purchaseBranch.value = row.branch || '';
    unit.value = row.requestUnit || '개';
    unitEdited = true;
    byId('purchaseExtras').open = !!(row.note || row.tags.length);
    showStock();
  }

  function bind() {
    name.addEventListener('input', () => {
      clearSuggestions();
      suggest();
      updateUnit();
      showStock();
    });
    name.addEventListener('focus', () => { if (!state.desk.supplies.editingPurchaseCustomId) suggest(); });
    name.addEventListener('blur', close);
    name.addEventListener('keydown', event => {
      if (event.isComposing || options.hidden) return;
      if (event.key === 'Escape') { event.preventDefault(); close(); return; }
      if (event.key === 'Enter' && active >= 0) { event.preventDefault(); choose(active); return; }
      if (!['ArrowUp','ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const n = matches.length;
      active = event.key === 'ArrowDown' ? (active + 1) % n : active <= 0 ? n - 1 : active - 1;
      Array.from(options.children).forEach((el,i) => el.setAttribute('aria-selected', String(active === i)));
      const current = options.children[active];
      current.scrollIntoView({block:'nearest'});
      name.setAttribute('aria-activedescendant',current.id);
    });
    options.addEventListener('mousedown', event => event.preventDefault());
    options.addEventListener('click', event => {
      const option = event.target.closest('[data-index]');
      if (option) choose(Number(option.dataset.index));
    });
    product.addEventListener('input', showStock);
    unit.addEventListener('input', () => { unitEdited = true; });
    form.addEventListener('change', event => {
      if (event.target.name === 'purchaseBranch') { updateUnit(); showStock(); }
    });
    for (const btn of form.querySelectorAll('[data-purchase-step]')) btn.addEventListener('click', () => {
      qty.value = Math.max(1, Math.floor(Number(qty.value) || 0) + Number(btn.dataset.purchaseStep));
    });
    for (const btn of document.querySelectorAll('[data-purchase-branch]')) btn.addEventListener('click', () => {
      state.desk.supplies.purchaseBranchFilter = btn.dataset.purchaseBranch;
      renderDeskPurchaseRequest_();
    });
    for (const btn of document.querySelectorAll('[data-recipient]')) btn.addEventListener('click', () => {
      const target = byId('deskPurchaseTarget');
      target.value = btn.dataset.recipient;
      target.dispatchEvent(new Event('input', { bubbles:true }));
    });
    byId('purchaseStockJump').addEventListener('click', event => {
      event.preventDefault();
      byId('deskPurchaseSearch').scrollIntoView({block:'center'});
      byId('deskPurchaseSearch').focus({preventScroll:true});
    });
  }
  return {bind, reset, edit, refresh, stockId: () => stockItem()?.id || ''};
})();
