/* Shared operations calendar. Notion owns the schedule; individual assignments stay in Desk. */
(function (root) {
  'use strict';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const database = 'https://www.notion.so/434d8b6280e781a2a2aff867e9816d0d?v=434d8b6280e781ef9139000c0cf99a2c';
  const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
  const toDay = date => date.toISOString().slice(0, 10);
  const dayOf = key => new Date(key + 'T00:00:00Z');
  const addDays = (key, delta) => toDay(new Date(+dayOf(key) + delta * 86400000));
  const weekdays = ['일','월','화','수','목','금','토'];
  const shortDate = key => `${+key.slice(5,7)}월 ${+key.slice(8)}일 (${weekdays[dayOf(key).getUTCDay()]})`;
  const shift = (key, n) => {
    const date = dayOf(key);
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + n + 1, 0));
    last.setUTCDate(Math.min(last.getUTCDate(), date.getUTCDate()));
    return toDay(last);
  };
  const includesDay = (item, key) => Boolean(item.start && item.start <= key && (item.end || item.start) >= key);
  const timing = item => item.start ? item.start + (item.end ? ' – ' + item.end : '') :
    item.months.length === 12 ? '매월' : item.months.join(' · ') || '날짜 미정';
  const high = item => item.priority === '높음' && item.status !== '완료';
  const compare = (a, b) => (a.start || '9999').localeCompare(b.start || '9999') ||
    Number(high(b)) - Number(high(a)) || a.title.localeCompare(b.title, 'ko');
  const normalize = text => String(text || '').toLowerCase().replace(/\s+/g, '');
  const schoolKey = text => normalize(text).replace(/^school:/,'').replace(/고등학교$/,'고').replace(/중학교$/,'중').replace(/초등학교$/,'초').replace(/^신반포$/, '신반포중');
  const paths = {
    add: 'M12 5v14M5 12h14', close:'M6 6l12 12M18 6 6 18', left:'m15 6-6 6 6 6', right:'m9 6 6 6-6 6',
    refresh:'M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5m-4 5a8 8 0 0 0 14 4l3-3m0 5v-5h-5',
    find:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6', up:'M8 5h11v11M19 5 5 19',
    flag:'M5 21V4q4-2 8 0t7 0v10q-3 2-7 0t-8 0', repeat:'m17 2 4 4-4 4M21 6H8a5 5 0 0 0-5 5v1m4 10-4-4 4-4m-4 4h13a5 5 0 0 0 5-5v-1',
    school:'M3 21V8l9-5 9 5v13H3m7 0v-7h4v7M7 10h1m8 0h1', check:'m5 12 4 4L20 5',
    month:'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4M8 14h2m4 0h2M8 17h2', list:'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11'
  };
  const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
  const opts = (values, value, label) => (label ? `<option value="">${esc(label)}</option>` : '') +
    values.map(v => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(v)}</option>`).join('');
  const link = (url, label) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}${icon('up')}</a>`;
  const views = [['month','월간'], ['repeat','연간 계획'], ['list','전체 목록']];
  function mount(panel, config) {
    const { user, token, base, badge } = config;
    const life = new AbortController(), { signal } = life;
    let data, generation = 0, loading = false, active = true, saving = false, lastRead = 0, schoolWarning = false;
    let selected = today(), view = 'month', beforeSearch = 'month';
    let editor = null, schools = new Map(), directory = new Map(), schoolNames = [];
    const dialog = document.createElement('dialog');
    dialog.className = 'sc sc-dialog';
    dialog.setAttribute('aria-labelledby', 'sc-editor-title');
    document.body.append(dialog);
    const $ = selector => panel.querySelector(selector);
    const name = uid => directory.get(uid) || '이전 근무자';
    const status = s => `<span class="sc-status" data-state="${esc(s)}">${esc(s || '미지정')}</span>`;
    const schoolLogo = school => {
      const url = schools.get(schoolKey(school));
      return `<span class="sc-logo" title="${esc(school)}">${icon('school')}${url ? `<img src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}</span>`;
    };
    const schoolLabel = s => `<span class="sc-school">${schoolLogo(s)}${esc(s)}</span>`;
    const owners = item => item.owners.length ? item.owners.map(uid => badge(name(uid))).join('') : esc(item.role || '미배정');
    async function api(path, body, key) {
      const auth = await token();
      if (!auth || signal.aborted) throw new Error('다시 로그인해 주세요.');
      const response = await fetch(base + '/v1/' + path, {
        method: body ? 'POST' : 'GET', cache: 'no-store',
        headers: { Authorization: 'Bearer ' + auth, ...(body ? { 'Content-Type':'application/json', 'x-idempotency-key':key } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.any([signal, AbortSignal.timeout(65000)])
      });
      const json = await response.json().catch(() => null);
      if (!response.ok || !json) throw new Error(json?.error?.message || '노션 연결을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.');
      return json;
    }
    function shell() {
      panel.innerHTML = `<header class="sc-head">
        <div class="sc-inline"><h1>에스 캘린더</h1>${link(database, '노션에서 보기')}</div>
        <div class="sc-inline"><button type="button" data-act="reload" title="새로고침" aria-label="새로고침">${icon('refresh')}</button>
        <button type="button" data-act="add" class="sc-primary" disabled>${icon('add')}업무 등록</button></div>
      </header>
      <div class="sc-tools" hidden>
        <label class="sc-search">${icon('find')}<input type="search" aria-label="업무 검색" placeholder="업무명, 학교, 담당자, 완료 기준 검색"></label>
        <select data-filter="status" aria-label="상태"></select>
        <select data-filter="category" aria-label="분류"></select>
        <select data-filter="owner" aria-label="담당자"></select>
        <button type="button" data-act="mine" aria-pressed="false">내 담당</button>
        <button type="button" data-act="clear" class="sc-quiet">초기화</button>
      </div>
      <div class="sc-note" role="status" hidden></div><div class="sc-warning" role="alert" hidden></div>
      <div class="sc-pins" hidden></div>
      <div class="sc-bar" hidden>
        <div class="sc-nav"><button type="button" data-act="prev" aria-label="이전 달">${icon('left')}</button>
        <h2></h2><button type="button" data-act="next" aria-label="다음 달">${icon('right')}</button>
        <button type="button" data-act="today">오늘</button></div>
        <div class="sc-views" role="group" aria-label="캘린더 보기">${views.map(([k,v]) => `<button type="button" data-view="${k}">${icon(k)}${v}</button>`).join('')}</div>
      </div><div class="sc-body"><div class="sc-skeleton" role="status">노션에서 운영 일정을 불러오고 있습니다.</div></div>`;
    }
    function message(text, error = false) {
      const el = $(error ? '.sc-warning' : '.sc-note');
      el.hidden = !text;
      el.textContent = text;
      if (!error) {
        clearTimeout(message.timer);
        message.timer = setTimeout(() => { el.hidden = true; }, 4500);
      }
    }
    function setFilters() {
      const { options, staff } = data;
      directory = new Map(staff.map(person => [person.uid, person.name]));
      for (const [key, label] of [['status','전체 상태'], ['category','전체 분류'], ['owner','전체 담당자']]) {
        const filter = $(`[data-filter="${key}"]`);
        const value = filter.value;
        filter.innerHTML = key === 'owner' ? `<option value="">전체 담당자</option><option value=":none">미배정</option>` +
          staff.map(s => `<option value="${esc(s.uid)}">${esc(s.name)}</option>`).join('') : opts(options[key], value, label);
        filter.value = value;
        if (filter.selectedIndex < 0) filter.selectedIndex = 0;
      }
      $('.sc-tools').hidden = $('.sc-bar').hidden = false;
    }
    async function load() {
      if (loading || saving || signal.aborted) return;
      const reading = generation;
      loading = true;
      $('[data-act="reload"]').disabled = true;
      panel.setAttribute('aria-busy','true');
      try {
        const [result, assets] = await Promise.all([api('s-calendar'), schools.size ? null : api('inquiries/school-icons').catch(() => ({}))]);
        if (signal.aborted || generation !== reading) return;
        data = result;
        if (assets) {
          schoolWarning = !assets.icons;
          for (const a of assets.icons || []) {
            if (!/^https:\/\//i.test(a.imageUrl)) continue;
            const key = a.lookupKey?.replace(/^school:/, '');
            for (const label of [a.displayName, key, ...(a.aliases || [])]) if (label) schools.set(schoolKey(label), a.imageUrl);
            if (a.displayName || key) schoolNames.push(a.displayName || key);
          }
        }
        setFilters();
        lastRead = Date.now();
        message(schoolWarning ? '학교 로고를 불러오지 못해 학교 아이콘을 표시합니다. 새로고침으로 다시 시도할 수 있습니다.' : '', true);
        paint();
      } catch (err) {
        if (signal.aborted || generation !== reading) return;
        if (!data) $('.sc-body').innerHTML = '<button type="button" data-act="retry">다시 불러오기</button>';
        message((data ? '이전 조회 결과를 표시하고 있습니다. ' : '') + err.message, true);
      } finally {
        loading = false;
        if (!signal.aborted) {
          panel.setAttribute('aria-busy','false');
          $('[data-act="reload"]').disabled = false;
          $('[data-act="add"]').disabled = !data;
        }
      }
    }
    function filtered() {
      const terms = $('input[type=search]').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const owner = $('[data-filter="owner"]').value;
      const filters = ['category','status'].map(key => [key, $(`[data-filter="${key}"]`).value]);
      return data.items.filter(item => {
        if (owner === ':none' ? item.owners.length : owner && !item.owners.includes(owner)) return false;
        if (filters.some(([key,v]) => v && item[key] !== v)) return false;
        const hay = normalize([item.title,item.criteria,item.status,item.priority,item.category,item.role,item.branch,
          item.repeat,timing(item),...item.schools,...item.owners.map(name)].join(' '));
        return terms.every(t => hay.includes(normalize(t)));
      }).sort(compare);
    }
    const flag = item => high(item) ? `<span class="sc-flag">${icon('flag')}중요</span>` : '';
    function row(item, compact = false) {
      const schedule = [timing(item), item.category, item.branch, item.repeat].filter(Boolean);
      const details = compact ? [item.category, item.repeat].filter(Boolean) : [...new Set(schedule)];
      const repeat = !item.start || (item.repeat && item.repeat !== '일회성');
      return `<article class="sc-record">
        <button type="button" class="sc-open" data-edit="${item.id}">
          <span class="sc-record-top">${flag(item)}<strong>${esc(item.title || '제목 없음')}</strong>${status(item.status)}</span>
          <span class="sc-info">${esc(details.join(' · '))}</span>
          <span class="sc-people">${item.schools.map(schoolLabel).join('')}${owners(item)}</span>
        </button>
        ${repeat ? `<button type="button" class="sc-copy" data-copy="${item.id}" aria-label="${esc(item.title)} 회차 추가">${icon('add')}회차 추가</button>` : ''}
      </article>`;
    }
    function monthView(items) {
      const month = selected.slice(0,7), start = month + '-01', current = today();
      const first = addDays(start, -dayOf(start).getUTCDay());
      const count = Math.ceil((dayOf(shift(start,1)) - dayOf(first)) / 604800000) * 7;
      const dates = items.filter(item => item.start);
      const byDay = key => dates.filter(item => includesDay(item,key)).sort((a,b) => Number(high(b))-Number(high(a)) || compare(a,b));
      const cells = Array.from({length:count}, (_,i) => {
        const key = addDays(first, i), tasks = byDay(key);
        return `<button type="button" class="sc-day ${key.startsWith(month) ? '' : 'sc-other'}" data-day="${key}" aria-label="${key} 업무 ${tasks.length}건" aria-pressed="${selected === key}" ${key === current ? 'aria-current="date"' : ''}>
          <span class="sc-num">${+key.slice(8)}</span>
          ${tasks.slice(0,2).map(t => `<span class="sc-event ${high(t) ? 'sc-hot' : ''}" data-state="${esc(t.status)}" title="${esc(t.title)}">${t.schools.length ? schoolLogo(t.schools[0]) : ''}<span>${esc(t.title || '제목 없음')}</span></span>`).join('')}
          ${tasks.length>2 ? `<span class="sc-more">+${tasks.length-2}건</span>` : ''}
          ${tasks.length ? `<span class="sc-count ${tasks.some(high)?'sc-hot':''}">${tasks.length}건</span>` : ''}</button>`;
      }).join('');
      const day = byDay(selected);
      const plans = items.filter(t => !t.start && (!t.months.length || t.months.includes(month.slice(5)+'월')));
      return `<div class="sc-month">
        <section class="sc-grid" aria-label="월간 업무 달력">${weekdays.map(d=>`<span class="sc-weekday">${d}</span>`).join('')}${cells}</section>
        <aside class="sc-agenda">
          <div class="sc-agenda-head"><h3>${shortDate(selected)} <small>${day.length}건</small></h3>
          <button type="button" data-act="add-day" aria-label="선택일에 업무 등록">${icon('add')}등록</button></div>
          ${day.map(t=>row(t,true)).join('') || '<p class="sc-empty">이날 표시할 업무가 없습니다.</p>'}
          <h3 class="sc-plan-title">연간 계획 <small>${plans.length}건</small></h3>
          <p class="sc-help">회차를 추가하면 선택한 날에 업무가 생깁니다.</p>
          ${plans.map(t=>row(t,true)).join('') || '<p class="sc-empty">이달에 해당하는 계획이 없습니다.</p>'}
        </aside></div>`;
    }
    function paint() {
      if (!data) return;
      const items = filtered(), pins = items.filter(high);
      $('[data-act="clear"]').hidden = !$('.sc-search input').value && !Array.from(panel.querySelectorAll('[data-filter]')).some(el=>el.value);
      const mine = $('[data-filter="owner"]').value === user.uid;
      $('[data-act="mine"]').setAttribute('aria-pressed', String(mine));
      $('.sc-pins').hidden = !pins.length;
      $('.sc-pins').innerHTML = pins.length ? `<strong>${icon('flag')}중요 업무 ${pins.length}건</strong><div>${pins.map(t=>`<button type="button" data-edit="${t.id}">${t.schools.length ? schoolLogo(t.schools[0]) : ''}${esc(t.title)} <small>${esc(timing(t))}</small></button>`).join('')}</div>` : '';
      panel.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
      panel.querySelectorAll('.sc-nav button').forEach(b => { b.hidden = view !== 'month'; });
      const [year, month] = selected.split('-');
      const plans = items.filter(t=>!t.start);
      $('.sc-nav h2').textContent = view === 'month' ? `${year}년 ${+month}월` :
        view === 'repeat' ? `연간 계획 ${plans.length}건` : `전체 목록 ${items.length}건`;
      const empty = '<p class="sc-empty">조건에 맞는 업무가 없습니다. 검색 조건을 바꾸거나 업무를 등록해 주세요.</p>';
      if (view === 'month') $('.sc-body').innerHTML = monthView(items);
      else if (view === 'list') $('.sc-body').innerHTML = items.map(t=>row(t)).join('') || empty;
      else {
        $('.sc-body').innerHTML = `<div class="sc-annual"><p class="sc-help">반복 업무의 원본입니다. 회차별 날짜와 진행 상태는 월간 달력과 전체 목록에서 확인하세요.</p>
          ${['매월', ...data.options.months, '운영월 미정'].map(m => {
            const matches = plans.filter(t => t.months.length === 12 ? m === '매월' : t.months.length ? t.months.includes(m) : m === '운영월 미정');
            return matches.length ? `<h3>${esc(m)}</h3>${matches.map(t=>row(t)).join('')}` : '';
          }).join('') || empty}</div>`;
      }
    }
    const formSelect = (key, label, item) => `<label>${label}<select name="${key}">${opts(data.options[key], item[key], key === 'status' ? '' : '선택 안 함')}</select></label>`;
    function renderSchools() {
      dialog.querySelector('.sc-chosen').innerHTML = editor.schools.map((s, i) => `<button type="button" data-remove="${i}" aria-label="${esc(s)} 삭제">${schoolLabel(s)}${icon('close')}</button>`).join('');
    }
    function addSchool() {
      const field = dialog.querySelector('[name=school]');
      const value = field.value.trim();
      if (!value) return;
      if (!editor.schools.some(s => schoolKey(s) === schoolKey(value))) editor.schools.push(value);
      field.value = '';
      editor.dirty = true;
      renderSchools();
    }
    function updateDates() {
      const f = dialog.querySelector('form').elements, plan = f.plan.checked;
      f.start.disabled = f.end.disabled = plan || editor.item.timed;
      f.end.min = f.start.value;
      dialog.querySelector('.sc-months').hidden = !plan;
      dialog.querySelector('.sc-dates').hidden = plan;
    }
    function open(original, copy = false) {
      if (!data || saving || dialog.open) return;
      const item = original ? {...original} : {
        title:'', criteria:'', status:'계획', priority:'보통', category:'', role:'데스크', branch:'공통',
        start:view === 'repeat' ? '' : selected, end:'', months:[], repeat:view === 'repeat' ? '매년' : '일회성',
        owners:[], schools:[]
      };
      if (copy) {
        const jump = item.repeat === '매년' ? 12 : item.repeat === '매월' ? 1 : 0;
        const start = jump && item.start ? shift(item.start, jump) : selected;
        item.end = item.start && item.end ? addDays(start, (dayOf(item.end)-dayOf(item.start))/86400000) : '';
        item.start = start;
        item.status = '계획';
        item.timed = false;
        item.owners = item.owners.filter(uid => directory.has(uid));
      }
      editor = { original, item, copy, schools:[...item.schools], dirty:false };
      const allSchools = [...new Set([...schoolNames, ...data.options.schools, ...data.items.flatMap(t=>t.schools)])].sort((a,b)=>a.localeCompare(b,'ko'));
      const people = [...data.staff, ...item.owners.filter(uid => !directory.has(uid)).map(uid=>({uid, name:name(uid)}))];
      dialog.innerHTML = `<form>
        <header class="sc-head"><h2 id="sc-editor-title">${copy ? '회차 추가' : original ? '업무 상세 및 수정' : '업무 등록'}</h2>
          <button type="button" data-close aria-label="닫기">${icon('close')}</button></header>
        <div class="sc-scroll"><fieldset class="sc-form">
          <label class="sc-full">업무명<input required name="title" maxlength="160" value="${esc(item.title)}" placeholder="예) 학교 시험 기간 조사" autofocus></label>
          <div class="sc-full sc-inline">
            <label class="sc-choice"><input type="checkbox" name="plan" ${item.start ? '' : 'checked'} ${copy || item.timed ? 'disabled' : ''}>날짜 미정 · 연간 계획</label>
            ${copy ? '<small>원본과 별도로 저장합니다.</small>' : ''}
            ${item.timed ? '<small>시간이 지정된 일정의 날짜는 노션에서 수정하세요.</small>' : ''}
          </div>
          <div class="sc-dates sc-full"><label>시작일<input required name="start" type="date" value="${esc(item.start || selected)}"></label>
            <label>종료일 (선택)<input name="end" type="date" value="${esc(item.end)}"></label></div>
          <fieldset class="sc-months sc-full"><legend>운영월 · 여러 달 선택 가능</legend>
            <div class="sc-pick">${data.options.months.map(m => `<label><input type="checkbox" name="months" value="${esc(m)}" ${item.months.includes(m)?'checked':''}>${esc(m)}</label>`).join('')}</div></fieldset>
          ${formSelect('status','진행 상태',item)}${formSelect('priority','중요도',item)}
          ${formSelect('category','분류',item)}${formSelect('repeat','반복',item)}
          ${formSelect('branch','대상 관',item)}${formSelect('role','담당 역할',item)}
          <div class="sc-full"><label for="sc-school">학교</label><div class="sc-school-line">
            <input id="sc-school" name="school" list="sc-schools" placeholder="학교 검색 또는 직접 입력" maxlength="60" autocomplete="off">
            <datalist id="sc-schools">${opts(allSchools)}</datalist>
            <button type="button" data-school>학교 추가</button></div><div class="sc-chosen"></div></div>
          <fieldset class="sc-full"><legend>담당 근무자 · 여러 명 선택 가능</legend>
            <div class="sc-pick">${people.map(person=>`<label><input type="checkbox" name="owners" value="${esc(person.uid)}" ${item.owners.includes(person.uid)?'checked':''}>${badge(person.name)}</label>`).join('') || '배정 가능한 근무자가 없습니다.'}</div>
            <p class="sc-help">개인별 배정은 데스크 포털에만 저장합니다.</p></fieldset>
          <label class="sc-full">완료 기준<textarea name="criteria" rows="3" maxlength="1800" placeholder="무엇을 확인하면 업무가 끝나는지 적어 주세요.">${esc(item.criteria)}</textarea></label>
          <p class="sc-help sc-full">노션과 공유됩니다. 개인정보, 세부 정산 금액, 비공개 링크는 적지 마세요.</p>
        </fieldset></div>
        <div class="sc-error" role="alert" hidden></div>
        <footer>${original ? link('https://www.notion.so/'+original.id, '노션 원본') : ''}
          <button type="button" data-close>취소</button><button type="submit" class="sc-primary">${icon('check')}저장</button>
        </footer></form>`;
      renderSchools();
      updateDates();
      dialog.showModal();
    }
    function closeEditor() {
      if (saving) return;
      if (editor?.dirty && !root.confirm('저장하지 않은 변경 사항을 버리고 닫을까요?')) return;
      dialog.close();
      editor = null;
    }
    function clearFilters() {
      $('.sc-search input').value = '';
      panel.querySelectorAll('[data-filter]').forEach(el=>el.value='');
    }
    async function submit(event) {
      event.preventDefault();
      if (!editor || saving) return;
      addSchool();
      const form = event.target, fd = new FormData(form);
      const { original, copy, item } = editor;
      const input = Object.fromEntries(['title','status','priority','category','branch','role','repeat','criteria'].map(k=>[k,fd.get(k)]));
      input.start = item.timed ? item.start : fd.get('start') || '';
      input.end = item.timed ? item.end : fd.get('end') || '';
      input.months = input.start ? [input.start.slice(5,7)+'월'] : fd.getAll('months');
      if (!input.start && input.repeat === '매월' && !input.months.length) input.months = data.options.months;
      if (original && !copy && input.start && input.start === original.start) input.months = original.months;
      input.owners = fd.getAll('owners');
      input.schools = editor.schools;
      const body = { item:input, ...(copy ? {origin:original.id} : original ? {id:original.id, version:original.version} : {}) };
      const fingerprint = JSON.stringify(body);
      if (editor.payload !== fingerprint) {
        editor.key = crypto.randomUUID();
        editor.payload = fingerprint;
      }
      const error = dialog.querySelector('.sc-error');
      const button = form.querySelector('[type=submit]');
      generation++;
      saving = true;
      error.hidden = true;
      form.querySelector('.sc-form').disabled = button.disabled = true;
      button.textContent = '저장 중…';
      try {
        const {item:saved} = await api('s-calendar/save', body, editor.key);
        if (signal.aborted) return;
        data.items = [...data.items.filter(t=>t.id !== saved.id), saved];
        editor = null;
        lastRead = Date.now();
        dialog.close();
        clearFilters();
        if (saved.start) { selected = saved.start; view = 'month'; }
        else view = 'repeat';
        paint();
        message(`‘${saved.title}’ 업무를 저장했습니다.`);
      } catch (e) {
        if (signal.aborted) return;
        error.hidden = false;
        error.textContent = e.name === 'TimeoutError' || e.name === 'TypeError'
          ? '저장 결과를 확인하지 못했습니다. 같은 내용으로 다시 저장하면 중복 여부를 확인합니다.' : e.message;
      } finally {
        saving = false;
        form.querySelector('.sc-form').disabled = button.disabled = false;
        button.innerHTML = icon('check')+'저장';
      }
    }
    function click(e) {
      const button = e.target.closest('button');
      if (!button) return;
      const { act, view:nextView, day, edit, copy } = button.dataset;
      if (act === 'reload' || act === 'retry') return load();
      if (!data) return;
      if (act === 'add' || act === 'add-day') return open();
      if (edit || copy) return open(data.items.find(t=>t.id === (edit || copy)), Boolean(copy));
      if (nextView) view = nextView;
      if (day) selected = day;
      if (act === 'today') selected = today();
      if (act === 'next' || act === 'prev') selected = shift(selected,act === 'next' ? 1 : -1);
      if (act === 'clear') { clearFilters(); view = 'month'; beforeSearch = 'month'; }
      if (act === 'mine') {
        const filter = $('[data-filter="owner"]');
        filter.value = filter.value === user.uid ? '' : user.uid;
        if (filter.value) view = 'list';
      }
      paint();
      if (day) $(`[data-day="${day}"]`)?.focus({preventScroll:true});
    }
    shell();
    panel.addEventListener('click', click, {signal});
    panel.addEventListener('change', e=>{ if (e.target.matches('[data-filter]')) paint(); }, {signal});
    $('.sc-search input').addEventListener('input', e => {
      if (e.target.value.trim()) { if (view !== 'list') beforeSearch = view; view = 'list'; }
      else view = beforeSearch;
      paint();
    }, {signal});
    for (const node of [dialog,panel]) node.addEventListener('error', e => {
      if (e.target.matches?.('.sc-logo img')) e.target.remove();
    }, {capture:true, signal});
    dialog.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || saving) return;
      if (b.hasAttribute('data-close')) closeEditor();
      if (b.hasAttribute('data-school')) addSchool();
      if (b.hasAttribute('data-remove')) {
        editor.schools.splice(Number(b.dataset.remove),1);
        editor.dirty = true;
        renderSchools();
      }
    });
    dialog.addEventListener('cancel', e=>{ e.preventDefault(); closeEditor(); });
    dialog.addEventListener('input', e => {
      editor.dirty = true;
      if (e.target.name === 'plan' || e.target.name === 'start') updateDates();
    });
    dialog.addEventListener('change', e=>{
      if (e.target.name === 'school' && schools.has(schoolKey(e.target.value))) addSchool();
    });
    dialog.addEventListener('keydown', e=>{
      if (e.key === 'Enter' && !e.isComposing && e.target.name === 'school') { e.preventDefault(); addSchool(); }
    });
    dialog.addEventListener('submit', submit);
    root.addEventListener('beforeunload', e=>{ if (saving || editor?.dirty) {e.preventDefault();e.returnValue='';} }, {signal});
    const refresh = () => {
      if (active && !document.hidden && !dialog.open && Date.now()-lastRead >= 60000) load();
    };
    const timer = setInterval(refresh,60000);
    document.addEventListener('visibilitychange',refresh,{signal});
    load();
    return {
      uid:user.uid,
      setActive(next) {
        if (next && !active && !dialog.open) load();
        active = next;
      },
      dispose() {
        life.abort();
        clearInterval(timer);
        clearTimeout(message.timer);
        dialog.close();
        dialog.remove();
        panel.replaceChildren();
      }
    };
  }
  let current;
  function reset() { current?.dispose(); current = null; }
  function sync(config) {
    if (current && current.uid !== config.user?.uid) reset();
    if (!config.active || !config.user?.uid) { current?.setActive(false); return; }
    if (!current) current = mount(document.querySelector('[data-desk-panel="sCalendar"]'),config);
    current.setActive(true);
  }
  root.DeskSCalendar = { sync, reset };
})(window);
