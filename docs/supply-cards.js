/* Branch purchases recorded in the authenticated Desk Portal. */
(() => {
  'use strict';
  const source = 'https://app.notion.com/p/1bbd8b6280e781ce8f65e5605f90caec?v=1bbd8b6280e781058274000c6d68ad83&source=copy_link';
  const money = new Intl.NumberFormat('ko-KR');
  const today = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
  let panel, account = '', rows = [], editing = null, revision = 0, request = 0;
  let pendingRead = null, lastMonth = '', lastAttempt = 0, displayedMonth = '';
  const find = key => panel.querySelector('[data-sc="' + key + '"]');
  const controls = () => find('form').elements;

  function reset() {
    ++revision;
    ++request;
    panel?.replaceChildren();
    panel = null;
    account = '';
    editing = null;
    rows = []; pendingRead=null; lastMonth=''; lastAttempt=0; displayedMonth='';
  }

  function draw() {
    const query = find('search').value.trim().toLocaleLowerCase('ko');
    const visible = rows.filter(row => [row.item, deskSupplyBranchLabel_(row.branch), row.memo, row.card, row.payer, row.approval]
      .some(value => String(value || '').toLocaleLowerCase('ko').includes(query)));
    find('summary').textContent = '월 합계 ' + money.format(rows.reduce((sum,row)=>sum+row.amount,0)) + '원 · ' + rows.length + '건' +
      (query ? ' / 검색 결과 ' + visible.length + '건 · ' + money.format(visible.reduce((sum,row)=>sum+row.amount,0)) + '원' : '');
    const body = find('body');
    body.replaceChildren();
    for (const row of visible) {
      const tr = body.insertRow();
      tr.insertCell().textContent = row.date;
      tr.insertCell().textContent = deskSupplyBranchLabel_(row.branch) || '—';
      const desc = tr.insertCell();
      const name = document.createElement('strong'); name.textContent = row.item; desc.append(name);
      if (row.memo) { const memo = document.createElement('small'); memo.textContent = row.memo; desc.append(memo); }
      const amount = tr.insertCell(); amount.className = 'sc-number'; amount.textContent = money.format(row.amount)+'원';
      tr.insertCell().textContent = row.card || '—';
      tr.insertCell().textContent = row.payer || '—';
      tr.insertCell().textContent = row.approval || '—';
      const receiptCell = tr.insertCell();
      if (/^https:\/\//i.test(row.receipt)) {
        const link = document.createElement('a'); link.href=row.receipt; link.target='_blank'; link.rel='noopener noreferrer';
        link.textContent='영수증 열기'; link.setAttribute('aria-label', row.item+' 영수증 열기'); receiptCell.append(link);
      } else receiptCell.textContent='—';
      const button = document.createElement('button');
      button.type='button'; button.textContent='수정'; button.dataset.edit=row.id;
      button.setAttribute('aria-label', row.item + ' 사용 내역 수정'); button.disabled=Boolean(editing);
      const inventory=document.createElement('button'); inventory.type='button'; inventory.textContent='재고 확인';
      inventory.dataset.inventory=row.id; inventory.disabled=Boolean(editing);
      inventory.setAttribute('aria-label', row.item+' 재고 확인');
      tr.insertCell().append(inventory,button);
    }
    if (!visible.length) {
      const cell = body.insertRow().insertCell(); cell.colSpan = 9;
      cell.textContent = query ? '검색 조건에 맞는 내역이 없습니다.' : '이 달에 등록된 카드 사용 내역이 없습니다.';
    }
  }

  function load(force = false) {
    const month = find('month').value;
    if (!force && pendingRead?.month === month) return pendingRead.promise;
    if (!force && lastMonth === month && Date.now()-lastAttempt < 60000) return;
    lastMonth = month;
    lastAttempt = Date.now();
    const seq = ++request;
    if (displayedMonth !== month) { rows=[]; find('results').hidden=true; }
    if (!month) { pendingRead=null; find('status').textContent='조회 월을 선택해 주세요.'; return; }
    find('status').textContent='카드 사용 내역을 불러오는 중입니다.';
    const promise = Promise.resolve().then(()=>runDeskCloudApi_('getDeskCardUsage', {month})).then(result=>{
      if (seq !== request) return;
      if (!result?.success || !Array.isArray(result.rows)) throw Error(result?.message || '조회하지 못했습니다.');
      rows=result.rows; displayedMonth=month; draw(); find('status').textContent=''; find('results').hidden=false;
    }).catch(error=>{
      if (seq === request) find('status').textContent = (error.message || '조회하지 못했습니다.') + ' 새로고침으로 다시 시도해 주세요.';
    }).finally(()=>{ if (seq === request) pendingRead=null; });
    pendingRead={month,promise};
    return promise;
  }

  function lockEditing(active) {
    find('month').disabled=active; find('new').disabled=active; find('import').disabled=active;
    panel.querySelectorAll('button[data-edit],button[data-inventory]').forEach(b=>{b.disabled=active;});
  }
  function edit(row) {
    if (editing) return;
    editing={id:row?.id || crypto.randomUUID(), version:row?.version || 0, pending:false};
    const form=find('form'), fields=controls();
    form.reset(); find('error').textContent=''; find('saved').textContent='';
    find('caption').textContent = row ? '카드 사용 내역 수정' : '카드 사용 내역 추가';
    const current=today(), month=find('month').value;
    fields.date.value=row?.date || (month && month!==current.slice(0,7) ? month+'-01' : current);
    fields.namedItem('item').value=row?.item || ''; fields.branch.value=row?.branch || '';
    for (const key of ['card','payer','approval','receipt']) fields[key].value=row?.[key] || '';
    fields.amount.value=row?.amount ?? ''; fields.memo.value=row?.memo || '';
    lockEditing(true); form.hidden=false; fields.namedItem('item').focus();
  }
  function closeEditor() {
    editing=null; find('form').hidden=true; lockEditing(false); find('new').focus();
  }
  async function save(event) {
    event.preventDefault();
    if (!editing || editing.pending) return;
    const epoch=revision, fields=controls(), item=fields.namedItem('item').value.trim();
    if (!item) { find('error').textContent='구입한 물품이나 사용 내역을 입력해 주세요.'; fields.namedItem('item').focus(); return; }
    const data={id:editing.id,version:editing.version,date:fields.date.value,branch:fields.branch.value,
      item,amount:fields.amount.valueAsNumber,memo:fields.memo.value.trim(),card:fields.card.value.trim(),
      payer:fields.payer.value.trim(),approval:fields.approval.value.trim(),receipt:fields.receipt.value.trim()};
    const signature = JSON.stringify(data);
    if (editing.signature !== signature) { editing.signature=signature; editing.operation=crypto.randomUUID(); }
    editing.pending=true; find('error').textContent=''; find('fieldset').disabled=true; find('submit').textContent='저장 중…';
    try {
      const result=await runDeskCloudApi_('saveDeskCardUsage',{...data,clientRequestId:editing.operation});
      if (epoch!==revision) return;
      if (!result?.success) throw Error(result?.message || '저장하지 못했습니다.');
      closeEditor(); find('month').value=result.month; find('saved').textContent=item+' 사용 내역을 저장했습니다.';
      await load(true);
    } catch (error) {
      if (epoch===revision) find('error').textContent=error.message || '저장하지 못했습니다. 다시 시도해 주세요.';
    } finally {
      if (epoch===revision) { if(editing) editing.pending=false; find('fieldset').disabled=false; find('submit').textContent='저장'; }
    }
  }

  async function open() {
    const uid=window.state?.firebaseUser?.uid;
    if (account!==uid) reset();
    if (!panel) {
      panel=document.getElementById('deskSupplyCardsPanel');
      if (!panel) return;
      if (!uid) { panel.textContent='로그인 후 카드 사용 내역을 확인해 주세요.'; panel=null; return; }
      account=uid;
      panel.innerHTML=`<section class="sc-section" aria-label="카드 사용 현황">
        <header class="sc-heading"><h3>카드 사용 현황</h3><a href="${source}" target="_blank" rel="noopener noreferrer">이전 노션 원장 열기</a></header>
        <div class="sc-actions"><div class="sc-filters">
          <label class="sc-field">사용 월<input type="month" data-sc="month"></label>
          <label class="sc-field">내역 검색<input type="search" data-sc="search" placeholder="물품, 관, 카드, 담당자, 승인번호"></label>
          <button type="button" data-sc="refresh">새로고침</button></div>
          <div class="sc-filters"><button type="button" data-sc="import">노션 CSV 가져오기</button><button class="sc-primary" type="button" data-sc="new">사용 내역 추가</button></div></div>
        <section class="sc-import" data-sc="importer" hidden></section>
        <form class="sc-editor" data-sc="form" hidden><h4 data-sc="caption"></h4><fieldset data-sc="fieldset">
        <div class="sc-form-grid"><label class="sc-field">구매물품<input name="item" maxlength="160" required></label>
        <label class="sc-field">사용일<input name="date" type="date" required></label>
        <label class="sc-field">사용 관(선택)<select name="branch"><option value="">미지정</option><option value="본관">1관</option><option>2관(4층)</option><option value="2관">3관(2동)</option><option value="3관" hidden disabled>구 3관(폐관)</option><option>공통</option></select></label>
        <label class="sc-field">카드 사용액(원)<input name="amount" type="number" min="1" max="9999999999" step="1" required></label>
        <label class="sc-field">카드(선택)<input name="card" maxlength="80" placeholder="카드명 또는 끝 네 자리"></label>
        <label class="sc-field">지출 담당자(선택)<input name="payer" maxlength="80"></label>
        <label class="sc-field">승인번호(선택)<input name="approval" maxlength="80" type="text"></label>
        <label class="sc-field">영수증 링크(선택)<input name="receipt" type="url" placeholder="사진 또는 PDF의 HTTPS 주소" maxlength="2048"></label>
        <label class="sc-field">비고(선택)<input name="memo" maxlength="500"></label></div>
        <p class="sc-status" role="alert" data-sc="error"></p><footer><button type="button" data-sc="cancel">취소</button><button class="sc-primary" type="submit" data-sc="submit">저장</button></footer></fieldset></form>
        <p class="sc-status" role="status" data-sc="saved"></p><p class="sc-status" role="status" data-sc="status"></p>
        <div data-sc="results" hidden><p class="sc-status" data-sc="summary" aria-live="polite"></p><div class="sc-scroll" tabindex="0" role="region" aria-label="카드 사용 목록">
        <table><thead><tr><th>사용일</th><th>관</th><th>구매물품</th><th class="sc-number">카드 사용액</th><th>카드</th><th>지출 담당자</th><th>승인번호</th><th>영수증</th><th>관리</th></tr></thead><tbody data-sc="body"></tbody></table></div></div></section>`;
      find('month').value=today().slice(0,7); find('month').onchange=()=>load();
      const importer=find('importer');
      find('import').onclick=()=>{
        if (!importer.children.length) window.DeskCardImport.mount(importer,runDeskCloudApi_,()=>load(true));
        importer.hidden=false; importer.querySelector('input[type=file]').focus();
      };
      find('search').oninput=draw; find('refresh').onclick=()=>load(true); find('new').onclick=()=>edit(null);
      find('body').onclick=event=>{
        const button=event.target.closest('button'); if (!button) return;
        const row=rows.find(r=>r.id===(button.dataset.edit || button.dataset.inventory));
        if (!row) return;
        if (button.dataset.inventory) window.openDeskPurchasedItem(row.item,row.branch);
        else edit(row);
      };
      find('form').onsubmit=save; find('cancel').onclick=closeEditor;
    }
    if (!editing) await load();
  }
  window.DeskSupplyCards={open,reset};
})();
