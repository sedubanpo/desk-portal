// Use the complete, deduplicated ledger from loadTuitionMonthContext, never the
// recent activity list or student balances (which also include adjustments).
const TuitionBusinessReport = (() => {
  const names = ['반포', '반포2관', '세곡', '압구정', '대치', '미분류'];
  const columns = ['전체', ...names];

  function branch(raw) {
    const key = String(raw || '').normalize('NFC').replace(/\s/g, '').replace(/관$/, '');
    if (key === '반포2') return '반포2관';
    return names.includes(key) ? key : '미분류';
  }

  // Keep short legacy dates aligned with settlementDate in tuition/sales.js.
  function paidDay(row) {
    const raw = String(row.paidAt || '').trim();
    const full = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:$|[ T])/.exec(raw);
    const short = /^(\d{1,2})[-./](\d{1,2})(?:$|\s)/.exec(raw);
    if (!full && !short) return '';
    const m = Number(full ? full[2] : short[1]), d = Number(full ? full[3] : short[2]);
    let year = full && Number(full[1]);
    if (!full) {
      const base = /^(\d{4})-(\d{2})-/.exec(row.inputAt || '') ||
        /^(\d{4})-(\d{2})/.exec(TuitionGuideCalendar.billingMonth(row.sourceDueMonth || row.sourceMonth));
      if (!base) return '';
      const gap = Number(base[2]) - m;
      year = Number(base[1]) + (gap > 6 ? 1 : gap < -6 ? -1 : 0);
    }
    const date = new Date(Date.UTC(year, m - 1, d));
    return date.getUTCMonth() + 1 === m && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : '';
  }

  function summarize(rows, available) {
    const months = new Map();
    function month(key) {
      if (!months.has(key)) months.set(key, {net: new Map(columns.map(name => [name, 0])), entries: []});
      return months.get(key);
    }
    for (const key of available) if (key) month(key);
    let undated = 0;
    for (const row of rows) {
      if (!row.amount || isTuitionAdjustmentPayment_(row)) continue;
      const day = paidDay(row);
      if (!day) { undated++; continue; }
      const group = month(day.slice(0, 7)), name = branch(row.business);
      for (const col of ['전체', name]) group.net.set(col, group.net.get(col) - row.amount);
      group.entries.push({day, name, row});
    }
    for (const group of months.values()) group.entries.sort((a, b) => b.day.localeCompare(a.day));
    return {months, undated};
  }

  function bind() {
    const dialog = document.getElementById('businessReceipts');
    const get = selector => dialog.querySelector(selector);
    const picker = get('select'), search = get('input'), buttons = get('[data-branches]');
    const report = get('[data-report]'), matrix = get('.br-months table');
    const billing = TuitionGuideCalendar.billingMonth;
    const esc = escapeHtml;
    let selected = '전체', months, request = 0;

    buttons.innerHTML = columns.map(name => '<button type="button" value="'+name+'">'+name+'</button>').join('');
    function detail() {
      const key = picker.value;
      const query = search.value.trim().toLowerCase().replace(/\s/g, '');
      let receipts = 0, refunds = 0;
      const rows = months.get(key).entries.filter(({name, row}) =>
        (selected === '전체' || selected === name) && (!query ||
          [row.studentName,row.approvalNo].some(v => String(v || '').toLowerCase().replace(/\s/g,'').includes(query))));
      get('.br-transactions tbody').innerHTML = rows.map(({day, name, row}) => {
        const amount = -row.amount;
        receipts += Math.max(0, amount);
        refunds += Math.max(0, -amount);
        const label = name === '미분류' && row.business ? '미분류 (' + row.business + ')' : name;
        const fields = [day, label, row.studentName, billing(row.sourceDueMonth || row.sourceMonth), row.paymentType, row.approvalNo];
        return '<tr>' + fields.map(v => '<td>'+esc(v || '—')+'</td>').join('') +
          '<td>'+(amount > 0 ? formatWon(amount) : '—')+'</td>' +
          (amount < 0 ? '<td class="br-refund">'+formatWon(-amount)+'</td>' : '<td>—</td>')+'</tr>';
      }).join('') || '<tr><td colspan="8">조건에 맞는 거래가 없습니다.</td></tr>';
      get('.br-transactions').scrollTop = 0;
      get('[data-totals]').innerHTML = '<b>'+key+' · '+selected+(query?' 검색 결과':'')+' '+rows.length+'건</b>' +
        '<span>수납액 '+formatWon(receipts)+'</span><span>환불액 '+formatWon(refunds)+'</span><strong>순수납액 '+formatWon(receipts-refunds)+'</strong>';
    }

    function select(month, name) {
      picker.value = month;
      selected = name;
      for (const button of buttons.children) button.setAttribute('aria-pressed', String(button.value === name));
      for (const tr of matrix.tBodies[0].rows) {
        tr.classList.toggle('br-current', tr.dataset.month === month);
        for (const button of tr.querySelectorAll('button')) {
          button.setAttribute('aria-pressed', String(tr.dataset.month === month && button.value === name));
        }
      }
      detail();
    }

    function show(data, target) {
      if (!target) throw Error('Missing selected month');
      const result = summarize(data.briefingPayments, [...(data.months || []).map(billing), target]);
      months = result.months;
      const keys = [...months.keys()].sort().reverse();
      picker.innerHTML = keys.map(key => '<option value="'+key+'">'+key.slice(0,4)+'년 '+Number(key.slice(5))+'월</option>').join('');
      matrix.innerHTML = '<thead><tr><th scope="col">결제 월</th>'+columns.map(name => '<th scope="col">'+name+'</th>').join('')+'</tr></thead><tbody>' +
        keys.map(key => '<tr data-month="'+key+'"><th scope="row">'+key+'</th>'+columns.map(name => {
          const amount = formatWon(months.get(key).net.get(name));
          return '<td><button type="button" value="'+name+'" aria-label="'+key+' '+name+' '+amount+'">'+amount+'</button></td>';
        }).join('')+'</tr>').join('')+'</tbody>';
      get('[data-note]').textContent = '수강료 정정 전표는 제외합니다. 사업자를 확인할 수 없는 거래는 미분류에 포함합니다.' +
        (result.undated ? ' 전체 원장 중 결제일 미확인 '+result.undated+'건은 제외했습니다.' : '');
      report.hidden = false;
      get('[data-status]').textContent = '';
      select(target, selected);
      revealMonth();
    }

    function revealMonth() {
      const row = get('.br-current'), box = get('.br-months');
      box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - matrix.tHead.offsetHeight - 1;
    }

    async function load() {
      const version = ++request;
      const source = state.tuition.selectedMonth;
      const target = picker.value || billing(source);
      report.hidden = true;
      get('[data-status]').textContent = '사업자별 수납 내역을 불러오는 중입니다…';
      get('[data-refresh]').disabled = true;
      try {
        const data = await runServer('getTuitionMonthSummary', {monthName:source, keyword:'', statusFilter:'', forceRefresh:true});
        if (!dialog.open || version !== request) return;
        if (!data?.success || !Array.isArray(data.briefingPayments)) throw Error('Missing ledger');
        show(data, target || billing(data.selectedMonth));
      } catch {
        if (version !== request) return;
        report.hidden = true;
        get('[data-status]').textContent = '수납 원장을 불러오지 못했습니다. 새로고침을 눌러 다시 조회해 주세요.';
      } finally {
        if (version === request) get('[data-refresh]').disabled = false;
      }
    }

    document.getElementById('openBusinessReceipts').onclick = () => {
      selected = '전체';
      search.value = '';
      picker.replaceChildren();
      dialog.showModal();
      load();
    };
    dialog.onclose = () => {
      request++;
      months = null;
      get('.br-transactions tbody').replaceChildren();
      matrix.replaceChildren();
      report.hidden = true;
    };
    get('[data-close]').onclick = () => dialog.close();
    get('[data-refresh]').onclick = load;
    picker.onchange = () => { select(picker.value, selected); revealMonth(); };
    buttons.onclick = event => {
      const button = event.target.closest('button');
      if (button) select(picker.value, button.value);
    };
    matrix.onclick = event => {
      const button = event.target.closest('button');
      if (!button) return;
      search.value = '';
      select(button.closest('tr').dataset.month, button.value);
      buttons.querySelector('[aria-pressed=true]').focus({preventScroll:true});
      get('[data-totals]').scrollIntoView({block:'nearest'});
    };
    search.oninput = detail;
  }
  return {branch, summarize, bind};
})();
TuitionBusinessReport.bind();
