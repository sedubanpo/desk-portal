// Read-only details for the student tuition table. Build a single popup on demand.
(function (root) {
  'use strict';

  // Amounts entering these helpers already use the ledger direction (charges positive).
  function moneySign(n) { return Math.round(n) > 0 ? 'positive' : Math.round(n) < 0 ? 'negative' : 'zero'; }
  function signedWon(n) {
    const v = Math.round(n);
    return (v > 0 ? '+' : v < 0 ? '−' : '') + formatWon(Math.abs(v));
  }
  const moneyHtml = n => '<span data-money-sign="' + moneySign(n) + '">' + signedWon(n) + '</span>';
  const moneyLine = (label, n) => [label, signedWon(n), moneySign(n)];
  const sourceButton = (kind, label, value, matching, sign) =>
    '<button type="button" class="tr-source-trigger tr-compare-line" data-ledger-detail="' + kind +
    '" aria-label="' + escapeHtml(label + ' ' + value + ' 계산 내역') + '">' +
    '<span class="tr-compare-label">' + (matching ? '안내·인트라넷' : '인트라넷') + '</span>' +
    '<span class="tr-compare-source"' + (sign ? ' data-money-sign="' + sign + '"' : '') + '>' + escapeHtml(value) + '</span></button>';

  function sourceStatus(f) {
    if (f.reason) return f.reason;
    if (f.pending) return '단가 확인 중';
    return f.openingReason ? '전월 잔액 확인 중' : '확인 필요';
  }

  function amountCell(kind, f, c, deskHtml) {
    const due = kind === 'outstanding', same = c.state === 'same', different = c.state === 'different';
    const value = c.state === 'unknown' ? sourceStatus(f) : signedWon(c.source);
    const label = '인트라넷 ' + (due ? '미납액' : '수강료');
    let body;
    if (same && !due) {
      // Hovering the shared amount also explains it. The amount still opens the desk editor.
      body = '<div class="tr-compare-line tr-shared-amount"><button type="button" class="tr-shared-label" data-ledger-detail="guide" aria-label="' +
        escapeHtml(label + ' ' + value + ' 계산 내역, 안내와 일치') + '">안내·인트라넷</button>' + deskHtml + '</div>';
    } else {
      body = (same ? '' : '<div class="tr-compare-line"><span class="tr-compare-label" aria-hidden="true">안내</span>' + deskHtml + '</div>') +
        sourceButton(kind, label, value, same, c.state === 'unknown' ? null : moneySign(c.source));
    }
    return '<div class="tr-compare" data-comparison="' + c.state + '"' +
      (different ? ' data-higher="' + (c.delta > 0 ? 'source' : 'desk') + '"' : '') + '>' + body + '</div>';
  }

  function amountDetail(row, kind, f) {
    const c = TuitionReconciliation.compare(row, f, kind), due = kind === 'outstanding';
    const finite = Number.isFinite, lines = [], credit = f.opening, withCarry = finite(credit) && credit !== 0;
    if (finite(f.incurred)) lines.push(moneyLine(f.pending ? '단가가 확인된 수업료' : '당월 발생 수업료', f.incurred));
    if (finite(credit)) lines.push(moneyLine(credit < 0 ? '전월 이월금' : credit > 0 ? '전월 초과금' : '전월 잔액', credit));
    if (f.pending) lines.push(['단가 미확정', f.pending + '건']);
    if (f.openingReason && !finite(credit)) lines.push(['전월 잔액', f.openingReason]);
    if (f.reason) lines.push(['조회 상태', f.reason]);
    if (c.state !== 'unknown' && finite(f.charge)) lines.push(moneyLine('인트라넷 청구액', f.charge));
    if (due) {
      const collected = Number(row.collectedAmount) || 0;
      lines.push(moneyLine('당월 순수납액', -collected));
      if (c.state !== 'unknown' && finite(f.owed)) lines.push(moneyLine('인트라넷 미납액', f.owed));
    }
    if (finite(f.balance) && f.balance < 0) lines.push(moneyLine('수납 후 잔여 이월금', f.balance));
    lines.push(moneyLine(due ? '안내 기준 미납액' : '데스크 안내액', c.desk));
    let note;
    if (c.state === 'different') {
      const larger = c.delta < 0 ? (due ? '안내 기준 미납액이' : '안내액이') :
        due ? '인트라넷 미납액이' : withCarry ? '이월 반영액이' : '인트라넷 수강료가';
      note = larger + ' ' + formatWon(Math.abs(c.delta)) + ' 많음';
    } else if (c.state === 'same') note = due ? '두 기준의 미납액이 같습니다.' : '안내액과 인트라넷 청구액이 같습니다.';
    else note = f.reason === '조회 중' ? '인트라넷 금액을 불러오는 중입니다.' : '인트라넷 금액이 확인되면 안내액과 비교합니다.';
    return {title:due ? '인트라넷 미납액' : '인트라넷 수강료', lines, note};
  }

  // The summary already includes historical payments. Index the previous accounting month once.
  let paymentCache;
  function previousPayments(row) {
    const list = state.tuition.briefingPayments, month = state.tuition.selectedMonth;
    if (!paymentCache || paymentCache.list !== list || paymentCache.month !== month) {
      const previous = getTuitionPrevMonthName_(month), byName = new Map();
      for (const p of list || []) {
        const due = String(p?.sourceDueMonth || p?.sourceMonth || p?.originMonth || '').replace(/s$/i, '');
        if (due !== previous.slice(0, -1)) continue;
        const name = formatStudentName(p.studentName);
        if (!byName.has(name)) byName.set(name, []);
        const amount = Number(p.amount);
        if (isTuitionAdjustmentPayment_(p) || !Number.isFinite(amount) || amount >= 0) continue;
        byName.get(name).push({method:String(p.paymentType || '').trim(), amount:-amount,
          date:parseTuitionPaidDateKey_(p.paidAt, previous) || '', order:Number(p.rowNumber)||0});
      }
      for (const receipts of byName.values()) receipts.sort((a,b) => b.date.localeCompare(a.date) || b.order - a.order);
      paymentCache = {list,month,previous,byName};
    }
    const receipts = paymentCache.byName.get(formatStudentName(row.studentName));
    const method = receipts?.find(p => p.method)?.method ||
      (receipts?.length === 0 ? '' : String(row.previousPaymentMethod || '').trim());
    return {method, receipts:receipts || [], month:paymentCache.previous, firstDate:row.previousPaymentDate};
  }

  function paymentDetail(data) {
    const period = parseTuitionMonthYear_(data.month);
    const lines = [['대상 수강월', period.year + '년 ' + period.month + '월']];
    if (data.receipts.length) {
      lines.push(['수납 방식', [...new Set(data.receipts.map(p => p.method).filter(Boolean))].join(' · ') || data.method]);
      for (const p of data.receipts.slice(0, 3)) {
        lines.push([p.date || '납부일 미기록', (p.method ? p.method + ' · ' : '') + signedWon(-p.amount), moneySign(-p.amount)]);
      }
    } else {
      lines.push(['등록된 수납 방식', data.method]);
      if (data.firstDate) lines.push(['첫 납부일', data.firstDate]);
    }
    return {title:'전월 수납 방식',lines,note:data.receipts.length > 3 ? '수납 ' + data.receipts.length + '건 중 최근 3건' : ''};
  }

  function gradeDetail(name) {
    const item = tuitionDifficultyItem_(name);
    const lines = [];
    if (item.grade && Number.isFinite(item.score)) {
      lines.push(['전월 수강료', formatWon(item.amount)], ['시간표 변동률', item.changePercent.toFixed(2) + '%'],
        ['최종 점수', item.score.toFixed(2) + '점']);
    }
    return {title:item.grade ? '수강료 난이도 ' + item.grade : '등급 미책정',lines,
      note:item.grade ? '' : item.reason || state.tuition.difficulty?.reason || '자료 조회 중'};
  }

  function bind(panel) {
    const doc = panel.ownerDocument, win = doc.defaultView;
    const popup = doc.createElement('div');
    popup.id = 'tuitionLedgerTooltip'; popup.className = 'tr-ledger-tooltip'; popup.setAttribute('role','tooltip');
    popup.hidden = true; doc.body.appendChild(popup);
    let active = null, described = null, pinned = false, timer = 0, frame = 0;
    const observer = new win.MutationObserver(() => { if (active && !active.isConnected) close(); });
    const cancel = () => { win.clearTimeout(timer); timer = 0; };
    function close() {
      cancel(); observer.disconnect();
      if (frame) win.cancelAnimationFrame(frame);
      frame = 0;
      if (described) described.removeAttribute('aria-describedby');
      active = described = null; pinned = false; popup.hidden = true; popup.replaceChildren();
    }
    function target(el) {
      if (!el?.closest || !panel.contains(el)) return null;
      return el.closest('[data-ledger-detail]') || el.closest('.tr-shared-amount')?.querySelector('[data-ledger-detail]') || null;
    }
    function position() {
      frame = 0;
      if (!active || !active.isConnected || !active.getClientRects().length) return close();
      const a = active.getBoundingClientRect(), box = popup.getBoundingClientRect();
      const wrap = active.closest('.tuition-table-wrap')?.getBoundingClientRect();
      const width = doc.documentElement.clientWidth, height = doc.documentElement.clientHeight;
      if (a.bottom <= Math.max(0, wrap?.top ?? 0) || a.top >= Math.min(height, wrap?.bottom ?? height) ||
          a.right <= Math.max(0, wrap?.left ?? 0) || a.left >= Math.min(width, wrap?.right ?? width)) return close();
      const gap = 5, pad = 8;
      const y = (a.bottom + gap + box.height <= height - pad || a.top - pad < height - a.bottom - pad)
        ? a.bottom + gap : a.top - gap - box.height;
      popup.style.left = Math.round(Math.max(pad, Math.min(width - box.width - pad, a.left + (a.width - box.width) / 2))) + 'px';
      popup.style.top = Math.round(Math.max(pad, Math.min(height - box.height - pad, y))) + 'px';
    }
    function schedule() { if (active && !frame) frame = win.requestAnimationFrame(position); }
    function open(at, owner = at) {
      cancel();
      if (at !== active) {
        const name = at.closest('tr')?.dataset.ledgerStudent;
        const row = (state.tuition.rows || []).find(r => formatStudentName(r.studentName) === name);
        if (!row) return close();
        const kind = at.dataset.ledgerDetail;
        const data = kind === 'method' ? paymentDetail(previousPayments(row)) :
          kind === 'grade' ? gradeDetail(name) : amountDetail(row, kind, tuitionAccrualFigures_(row));
        close(); active = at;
        const title = doc.createElement('strong'); title.textContent = data.title; popup.appendChild(title);
        if (data.lines.length) {
          const list = doc.createElement('dl');
          for (const [label, value, sign] of data.lines) {
            const term = doc.createElement('dt'), description = doc.createElement('dd');
            if (sign) description.dataset.moneySign = sign;
            term.textContent = label; description.textContent = value; list.append(term, description);
          }
          popup.appendChild(list);
        }
        if (data.note) { const note = doc.createElement('p'); note.textContent = data.note; popup.appendChild(note); }
        popup.hidden = false; observer.observe(at.closest('tbody'),{childList:true,subtree:true});
      }
      if (described && described !== owner) described.removeAttribute('aria-describedby');
      described = owner; described.setAttribute('aria-describedby',popup.id);
      position();
    }
    function leave() {
      cancel();
      if (!pinned) timer = win.setTimeout(() => {
        const focused = target(doc.activeElement);
        if (!focused) close();
        else if (focused !== active) open(focused, doc.activeElement);
      }, 150);
    }
    panel.addEventListener('pointerover', e => {
      const at = target(e.target);
      if (e.pointerType !== 'touch' && at) open(at, e.target.closest('button') || at);
    });
    panel.addEventListener('pointerout', e => {
      if (target(e.target) && !target(e.relatedTarget) && !popup.contains(e.relatedTarget)) leave();
    });
    panel.addEventListener('focusin', e => { const at = target(e.target); if (at) open(at, e.target); });
    panel.addEventListener('focusout', e => { if (active && !target(e.relatedTarget)) close(); });
    panel.addEventListener('click', e => {
      const at = e.target.closest('[data-ledger-detail]');
      if (!at) return;
      if (pinned && active === at) return close();
      open(at); pinned = !!active;
    });
    popup.addEventListener('pointerenter', cancel);
    popup.addEventListener('pointerleave', leave);
    doc.addEventListener('pointerdown', e => {
      if (active && !popup.contains(e.target) && !e.target.closest('[data-ledger-detail]')) close();
    }, true);
    doc.addEventListener('keydown', e => {
      if (active && e.key === 'Escape') { close(); e.preventDefault(); e.stopPropagation(); }
    }, true);
    doc.addEventListener('scroll',schedule,true); win.addEventListener('resize',schedule);
    win.addEventListener('blur',close);
  }

  root.TuitionLedgerDetails = {moneyHtml,moneySign,signedWon,amountCell,amountDetail,previousPayments,paymentDetail,gradeDetail,bind};
})(globalThis);
