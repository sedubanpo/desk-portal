(function () {
  'use strict';
  const host = document.getElementById('tuitionRecentActivity');
  const tabs = Array.from(host.querySelectorAll('[role="tab"]'));
  const panels = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')));
  const status = document.getElementById('recentGuideStatus');
  const list = document.getElementById('recentGuideList');
  const retry = document.getElementById('recentGuideRetry');
  const pager = document.getElementById('recentGuidePagination');
  const pageSize = 15;
  const branches = new Map([
    ['반포', 'building-2'], ['반포2', 'building'], ['세곡', 'store'], ['압구정', 'landmark'], ['대치', 'school']
  ]);

  function businessLabel(value) {
    const name = String(value || '').normalize('NFC').trim().replace(/\s*관$/, '');
    const recorded = Boolean(name) && !['-', '미기록', '미지정'].includes(name);
    const icon = recorded ? branches.get(name) || 'map-pin' : 'map-pin-off';
    const label = recorded ? name + '관' : '관 미기록';
    return '<div class="tr-payment-business"><span data-business="' + escapeHtml(branches.has(name) ? name : '') +
      '" title="수납 사업자 관"><i data-lucide="' + icon + '" aria-hidden="true"></i>' + escapeHtml(label) + '</span></div>';
  }

  // A receipt or contact can be for a different year than its activity date.
  // Never infer the billing period from the open tab, paidAt or contactAt.
  function billingLabel(item) {
    const due = String(item.dueDate || '').trim().match(/^((?:20)?\d{2})[-./]\s*(\d{1,2})[-./]/);
    const candidates = [item.sourceDueMonth, item.monthName, due && due[1] + '-' + due[2], item.sourceMonth, item.originMonth];
    for (const value of candidates) {
      const period = TuitionGuideCalendar.billingMonth(String(value || '').trim());
      const month = Number(period.slice(5));
      if (month >= 1 && month <= 12) {
        return '<span class="tr-billing-month">' + period.slice(0, 4) + '년 ' + month + '월분</span>';
      }
    }
    return '<span class="tr-billing-month tr-billing-missing">귀속 월 미확인</span>';
  }

  let source, page = 1, filterKey = '', renderedCards = '';
  const calendarMonth = () => TuitionGuideCalendar.billingMonth(state.tuition.selectedMonth);
  const account = () => state.cloudIdentity?.uid || state.firebaseUser?.uid || '';

  function card(item) {
    const actor = item.actorName && item.actorName !== '기존 기록' ? item.actorName : '담당자 미상';
    const details = [item.contactChannel, actor];
    return '<li><div class="tr-guide-line"><strong>' + tuitionIdentity_(item.studentName) + '</strong>' +
      '<time datetime="' + escapeHtml(item.contactAt) + '">' + escapeHtml(item.day.slice(5).replace('-', '/') + ' ' + item.time) + '</time></div>' +
      billingLabel(item) +
      '<p>' + escapeHtml(details.filter(Boolean).join(' · ')) + '</p>' +
      (item.guideAmount != null ? '<p class="tr-guide-amount">안내액 ' + escapeHtml(formatWon(item.guideAmount)) + '</p>' : '') +
      (item.memo ? '<p class="tr-guide-memo">' + escapeHtml(item.memo) + '</p>' : '') + '</li>';
  }

  function draw() {
    const {month, phase, records} = source;
    let message = '안내 내역을 불러오는 중…';
    let visible = [], pages = 1;
    if (phase === 'error') message = '안내 내역을 불러오지 못했습니다.';
    if (phase === 'ready') {
      const keyword = String(state.tuition.keyword || '').trim().toLowerCase();
      const statusFilter = state.tuition.statusFilter;
      const currentFilter = JSON.stringify([keyword, statusFilter]);
      if (filterKey !== currentFilter) { page = 1; filterKey = currentFilter; }
      const names = new Set(state.tuition.rows.map(row => formatStudentName(row.studentName)));
      const matching = records.filter(item => {
        const name = formatStudentName(item.studentName);
        if (statusFilter) return names.has(name);
        return !keyword || names.has(name) || name.toLowerCase().includes(keyword);
      });
      pages = Math.max(1, Math.ceil(matching.length / pageSize));
      page = Math.min(page, pages);
      visible = matching.slice((page - 1) * pageSize, page * pageSize);
      const period = month.slice(0, 4) + '년 ' + Number(month.slice(5)) + '월';
      message = matching.length ? period + ' 안내일 기준 · ' + matching.length + '건'
        : period + (keyword || statusFilter ? ' 검색 조건에 맞는 안내 내역이 없습니다.' : ' 안내 내역이 없습니다.');
    }
    status.textContent = message;
    const cards = visible.map(card).join('');
    if (cards !== renderedCards) {
      list.innerHTML = renderedCards = cards;
      list.scrollTop = 0;
    }
    retry.hidden = phase !== 'error';
    pager.hidden = pages <= 1;
    pager.querySelector('span').textContent = page + ' / ' + pages;
    pager.querySelector('[data-step="-1"]').disabled = page === 1;
    pager.querySelector('[data-step="1"]').disabled = page === pages;
  }

  async function load(next) {
    try {
      const result = await runServer('getTuitionGuideCalendar', {calendarMonth:next.month});
      if (!result?.success || result.calendarMonth !== next.month || !Array.isArray(result.contacts)) throw Error();
      const days = TuitionGuideCalendar.indexDays(next.month, result.contacts, next.rows || []);
      next.records = Array.from(days.values()).flat().sort((a, b) => b.instant - a.instant || a.studentName.localeCompare(b.studentName, 'ko'));
      next.phase = 'ready';
    } catch {
      next.phase = 'error';
    }
    if (source === next && account() === next.account && calendarMonth() === next.month && !panels[1].hidden) draw();
  }

  function update() {
    if (panels[1].hidden) return;
    const month = calendarMonth(), uid = account(), rows = state.tuition.briefingRows;
    if (!month) {
      source = null;
      status.textContent = '조회할 월을 선택해 주세요.';
      list.replaceChildren();
      renderedCards = '';
      retry.hidden = pager.hidden = true;
      return;
    }
    if (!source || source.month !== month || source.account !== uid || source.rows !== rows) {
      page = 1;
      source = {month, account:uid, rows, records:[], phase:'loading'};
      draw();
      load(source);
    } else draw();
  }

  function select(index) {
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      panels[i].hidden = i !== index;
    });
    update();
  }
  tabs.forEach((tab, i) => {
    tab.onclick = () => select(i);
    tab.onkeydown = event => {
      const index = {ArrowLeft:1-i, ArrowRight:1-i, Home:0, End:1}[event.key];
      if (index == null) return;
      event.preventDefault();
      tabs[index].focus();
      select(index);
    };
  });
  pager.onclick = event => {
    const button = event.target.closest('button[data-step]');
    if (!button || button.disabled) return;
    page += Number(button.dataset.step);
    draw();
  };
  retry.onclick = () => { source = null; update(); };
  window.TuitionRecentActivity = {update, businessLabel, billingLabel};
})();
