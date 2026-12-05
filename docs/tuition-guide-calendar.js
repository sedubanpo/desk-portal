(function (root) {
  'use strict';
  const two = n => String(n).padStart(2, '0');
  const clean = s => String(s || '').normalize('NFC').replace(/\s/g, '').toLowerCase();
  function localDateTime(raw) {
    if (!raw) return null;
    const instant = Date.parse(raw);
    if (!Number.isFinite(instant)) return null;
    const local = new Date(instant + 9 * 3600000).toISOString();
    return {day:local.slice(0, 10), time:local.slice(11, 16), instant};
  }
  function billingMonth(raw) {
    const match = /^(?:20)?(\d{2})-(\d{1,2})s?$/i.exec(raw || '');
    return match ? '20' + match[1] + '-' + two(match[2]) : '';
  }
  function monthAt(month, offset) {
    const [year, number] = month.split('-').map(Number);
    return new Date(Date.UTC(year, number - 1 + offset, 1)).toISOString().slice(0, 7);
  }
  // Only explicit contacts and a documented last contact can be assigned to a day.
  function indexDays(month, logs, rows) {
    const days = new Map(), timestamps = new Set(), sequences = new Set();
    function add(record, snapshot) {
      const date = localDateTime(record.contactAt);
      if (!date || !date.day.startsWith(month + '-') || !record.studentName) return;
      const group = JSON.stringify([billingMonth(record.monthName), clean(record.studentName)]);
      const moment = group + '/' + date.instant, ordinal = group + '/' + record.contactCount;
      if (snapshot && (timestamps.has(moment) || sequences.has(ordinal))) return;
      timestamps.add(moment);
      if (record.contactCount > 0) sequences.add(ordinal);
      if (!days.has(date.day)) days.set(date.day, []);
      days.get(date.day).push({...record, ...date, snapshot});
    }
    logs.forEach(r => add(r, false));
    for (const row of rows) {
      if (row.contactCount > 0 && row.lastContactAt) add({
        studentName:row.studentName, monthName:row.sourceMonth, contactAt:row.lastContactAt,
        contactCount:row.contactCount, contactChannel:row.contactChannel, memo:row.lastContactMemo
      }, true);
    }
    for (const items of days.values()) items.sort((a, b) => a.instant - b.instant || a.studentName.localeCompare(b.studentName, 'ko'));
    return days;
  }
  function staffName(record) {
    const name = String(record.actorName || '').normalize('NFC').trim();
    return !name || name === '기존 기록' ? '담당자 미상' : name;
  }
  function staffCounts(items) {
    const counts = new Map();
    for (const record of items) {
      const name = staffName(record);
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    return Array.from(counts).sort(([a], [b]) => a.localeCompare(b, 'ko'));
  }
  root.TuitionGuideCalendar = {indexDays, monthAt, billingMonth, staffCounts};
  if (typeof document === 'undefined') return;
  const id = name => document.getElementById(name);
  const host = id('tuitionGuideDashboardModal'), panel = id('guideCalendarPanel');
  const tabs = [id('guideOverviewTab'), id('guideCalendarTab')], panels = [id('guideOverviewPanel'), panel];
  const search = id('guideCalendarSearch'), globalSearch = id('tuitionKeywordInput');
  const grid = id('guideCalendarGrid'), summary = id('guideCalendarSummary'), retry = id('guideCalendarRetry');
  const staffButtons = id('guideStaffButtons'), staffGroup = id('guideStaffTotals');
  let selectedStaff = '';
  const weekdays = ['일','월','화','수','목','금','토'];
  let month = '', base = '', selected = 0, scope, version = 0, days = new Map(), phase = 'idle', dialog;
  const account = () => state.cloudIdentity?.uid || state.firebaseUser?.uid || '';
  const active = () => selected === 1 && !host.hidden && host.style.display !== 'none';
  const matches = (r, q) => q && clean(r.studentName).includes(q);
  function monthLabel(value) {
    const [year, number] = value.split('-');
    return year + '년 ' + Number(number) + '월';
  }
  function period() {
    return billingMonth(state.tuition.selectedMonth) || localDateTime(new Date().toISOString()).day.slice(0, 7);
  }
  function closeDay() { if (dialog?.open) dialog.close(); }
  function showStaffTotals() {
    const totals = staffCounts(Array.from(days.values()).flat());
    if (!totals.some(([name]) => name === selectedStaff)) selectedStaff = '';
    const buttons = totals.map(([name, count]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.staff = name;
      button.setAttribute('aria-pressed', String(name === selectedStaff));
      const amount = document.createElement('strong');
      amount.textContent = count + '건';
      button.append(name + ' ', amount);
      return button;
    });
    staffButtons.replaceChildren(...buttons);
    staffGroup.hidden = !buttons.length;
  }
  staffButtons.onclick = event => {
    const button = event.target.closest('button[data-staff]');
    if (!button) return;
    selectedStaff = selectedStaff === button.dataset.staff ? '' : button.dataset.staff;
    for (const item of staffButtons.children) item.setAttribute('aria-pressed', String(item.dataset.staff === selectedStaff));
    draw();
  };
  function draw() {
    const [year, number] = month.split('-').map(Number);
    const first = new Date(Date.UTC(year, number - 1, 1)).getUTCDay(), length = new Date(Date.UTC(year, number, 0)).getUTCDate();
    const counts = Array.from(days.values(), events => events.length), peak = Math.max(0, ...counts);
    const q = clean(search.value), ready = phase === 'ready';
    const cells = weekdays.map(x => '<span class="guide-cal-weekday" aria-hidden="true">' + x + '</span>');
    let foundDays = 0, found = 0, staffDays = 0, staffTotal = 0;
    for (let i = 0; i < first; i++) cells.push('<span class="guide-cal-pad" aria-hidden="true"></span>');
    for (let i = 1; i <= length; i++) {
      const day = month + '-' + two(i), items = days.get(day) || [], n = items.length;
      const hit = q ? items.filter(r => matches(r, q)).length : 0;
      if (hit) {found += hit; foundDays++;}
      const tone = n ? Math.ceil(n * 4 / peak) : 0;
      const detail = ready ? n + '건' : '—';
      const staff = staffCounts(items);
      const staffHit = staff.find(([name]) => name === selectedStaff)?.[1] || 0;
      if (staffHit) {staffTotal += staffHit; staffDays++;}
      const breakdown = staff.map(([name, count]) => '<span class="guide-cal-staff-row"' +
        (name === selectedStaff ? ' data-staff-selected' : '') + '><span>' +
        escapeHtml(name) + '</span><b>' + count + '건</b></span>').join('');
      const staffLabel = staff.map(([name, count]) => name + ' ' + count + '건').join(', ');
      const label = monthLabel(month) + ' ' + i + '일 ' + weekdays[(first + i - 1) % 7] + '요일, 안내 ' + detail + (hit ? ', 검색 일치 ' + hit + '건' : '') + (staffLabel ? ', ' + staffLabel : '') + (staffHit ? ', 선택한 직원 안내 ' + staffHit + '건' : '');
      cells.push('<button type="button" data-guide-day="' + day + '" data-tone="' + tone + '"' + (hit ? ' class="guide-cal-match"' : '') +
        (staffHit ? ' data-staff-day' : '') + (ready ? '' : ' disabled') + ' aria-haspopup="dialog" aria-label="' + escapeHtml(label) + '"><span class="guide-cal-day-head"><span>' + i + '</span><strong>' + detail + '</strong></span>' +
        (breakdown ? '<span class="guide-cal-staff">' + breakdown + '</span>' : '') +
        (hit ? '<small>일치 ' + hit + '건</small>' : '') + '</button>');
    }
    grid.innerHTML = cells.join('');
    id('guideCalendarMonth').textContent = monthLabel(month);
    retry.hidden = phase !== 'error';
    if (ready) {
      const total = counts.reduce((sum, n) => sum + n, 0);
      summary.textContent = '안내 ' + total + '건 · ' + counts.length + '일' + (peak ? ' · 하루 최다 ' + peak + '건' : '') +
        (selectedStaff ? '　' + selectedStaff + ' ' + staffTotal + '건 · ' + staffDays + '일' : '') +
        (q ? '　검색 일치 ' + found + '건 · ' + foundDays + '일' : '');
    } else summary.textContent = phase === 'error' ? '안내 기록을 불러오지 못했습니다.' : '안내 기록을 불러오는 중…';
  }
  async function load() {
    const request = ++version, requested = month, uid = scope = account();
    closeDay(); staffGroup.hidden = true; days = new Map(); phase = 'loading'; draw();
    try {
      const result = await runServer('getTuitionGuideCalendar', {calendarMonth:requested});
      if (request !== version || uid !== account()) return;
      if (!result?.success || result.calendarMonth !== requested || !Array.isArray(result.contacts)) throw Error();
      days = indexDays(requested, result.contacts, state.tuition.briefingRows || []);
      showStaffTotals();
      phase = 'ready';
    } catch {
      if (request !== version || uid !== account()) return;
      phase = 'error';
    }
    draw();
  }
  function enter() {
    if (base !== period() || scope !== account()) {month = base = period(); selectedStaff = '';}
    search.value = globalSearch.value;
    load();
  }
  function select(index) {
    selected = index;
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index)); tab.tabIndex = i === index ? 0 : -1;
      panels[i].hidden = i !== index;
    });
    if (index === 1) enter();
    else {closeDay(); openTuitionGuideDashboardPopup_();}
  }
  tabs.forEach((tab, i) => {
    tab.onclick = () => select(i);
    tab.onkeydown = e => {
      const next = {ArrowLeft:1-i, ArrowRight:1-i, Home:0, End:1}[e.key];
      if (next == null) return;
      e.preventDefault(); tabs[next].focus(); select(next);
    };
  });
  for (const btn of panel.querySelectorAll('[data-guide-step]')) btn.onclick = () => {
    const next = monthAt(month, Number(btn.dataset.guideStep));
    if (!next.startsWith('20')) return;
    month = next; selectedStaff = ''; load();
  };
  retry.onclick = load;
  search.oninput = () => {
    globalSearch.value = search.value;
    globalSearch.dispatchEvent(new Event('input',{bubbles:true}));
  };
  globalSearch.addEventListener('input', () => {search.value = globalSearch.value; if (active()) draw();});
  id('tuitionKeywordClearBtn').addEventListener('click', () => {search.value = ''; if (active()) draw();});
  function openDay(trigger) {
    const day = trigger.dataset.guideDay, items = days.get(day) || [], q = clean(search.value);
    const weekday = weekdays[new Date(day + 'T00:00:00Z').getUTCDay()];
    const d = dialog = document.createElement('dialog');
    d.className = 'guide-cal-dialog'; d.setAttribute('aria-labelledby', 'guideDayTitle');
    d.innerHTML = '<header><div><h3 id="guideDayTitle">' + monthLabel(month) + ' ' + Number(day.slice(-2)) + '일 (' + weekday +
      ')</h3><p>수강료 안내 ' + items.length + '건</p></div><button type="button" autofocus>닫기</button></header>';
    const list = document.createElement('ul');
    for (const item of items) {
      const li = document.createElement('li');
      if (selectedStaff === staffName(item)) li.dataset.staffSelected = '';
      if (matches(item, q)) li.className = 'guide-cal-match';
      const head = document.createElement('div'), who = document.createElement('strong'), time = document.createElement('time');
      who.textContent = item.studentName; time.textContent = item.time; time.dateTime = item.contactAt;
      head.append(time, who); li.append(head);
      const details = document.createElement('p');
      const billed = billingMonth(item.monthName);
      details.textContent = [billed && monthLabel(billed) + '분', item.contactChannel, staffName(item),
        item.guideAmount != null && '안내액 ' + Number(item.guideAmount).toLocaleString('ko-KR') + '원',
        item.snapshot && '마지막 안내 기록', matches(item, q) && '검색 일치'].filter(Boolean).join(' · ');
      li.append(details);
      if (item.memo) {const memo = document.createElement('p'); memo.textContent = item.memo; li.append(memo);}
      list.append(li);
    }
    if (items.length) d.append(list);
    else {const empty = document.createElement('p'); empty.textContent = '이 날짜에 기록된 안내가 없습니다.'; d.append(empty);}
    document.body.append(d);
    d.querySelector('button').onclick = () => d.close();
    d.addEventListener('close', () => {
      d.remove(); if (dialog === d) dialog = null;
      if (active()) grid.querySelector('[data-guide-day="' + day + '"]')?.focus({preventScroll:true});
    }, {once:true});
    d.showModal();
  }
  grid.onclick = e => {const trigger = e.target.closest('[data-guide-day]'); if (trigger && !trigger.disabled) openDay(trigger);};
  root.TuitionGuideCalendar.onOpen = () => {if (selected === 1) enter(); return selected === 1;};
  root.TuitionGuideCalendar.summaryChanged = () => {if (active()) enter();};
})(globalThis);
