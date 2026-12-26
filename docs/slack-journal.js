// The collecting session can stage suggestions only. Review and publication run as the signed-in worker.
window.DeskSlackJournal = (() => {
  'use strict';
  const el = suffix => document.getElementById('slackJournal' + suffix);
  const dialog = () => el('');
  const action = name => dialog().querySelector('[data-sj="' + name + '"]');
  const esc = s => escapeHtml(String(s ?? ''));
  const date = () => state.desk.daily.dateKey || getDeskDateKey_(new Date());
  const actor = () => deskJournalAuthor_();
  const enabled = () => actor() && canUseDeskCloudApi_('getDeskSlackJournalReview');
  const clock = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const typeLabel = {done:'빠른 업무', issue:'업무 이슈', update:'기존 업무 연결', review:'분류 확인'};
  const finished = {registered:'등록', linked:'연결', dismissed:'제외'};
  const groups = {ready:'검토 대기', held:'확인 필요', past:'처리 내역'};
  const isPending = r => !finished[r.status];
  const group = r => !isPending(r) ? 'past' : r.reasons?.length || r.status==='processing' ? 'held' : 'ready';
  const label = (text,html) => `<label>${esc(text)}${html}</label>`;
  const option = (value,name,current) => `<option value="${esc(value)}"${value===current?' selected':''}>${esc(name)}</option>`;
  const targetKey = t => t ? t.dateKey+'/'+t.type+'/'+t.id : '';
  const picked = rows => rows.filter(r => r.chosen);
  const sameScope = key => actor() + '/' + date() === key;
  let badge = '', badgeTime = 0, badgeTicket = 0;
  let owner = '', serial = 0, busy = false, dirty = false, settings = false;
  let day = '', tab = '', rows = [], admin = false, active = false, config = null, channels = [];

  function source(r, long=false) {
    if (!/^https:\/\/sedubanpo\.slack\.com\/archives\/[CG][A-Z0-9]{7,19}\/p[0-9]{16}(?:\?thread_ts=\d{10}\.\d{6}&cid=[CG][A-Z0-9]+)?$/.test(r.permalink)) return '';
    return `<a class="sj-source" href="${esc(r.permalink)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" aria-label="${esc(r.channelName)} Slack 원문 새 탭에서 열기">${long?'#'+esc(r.channelName):'원문'} <span aria-hidden="true">↗</span></a>`;
  }
  function sources(item) {
    const list = item?.slackReports;
    if (!Array.isArray(list) || !list.length) return '';
    const details = list.filter(r=>r.linked && source(r)).map(r=>
      `<div><time>${esc(r.dateKey)}</time> ${esc(r.summary)} ${source(r)}</div>`).join('');
    const first = list.find(r=>!r.linked);
    return `<div class="sj-sources">${first?source(first):''}${details?`<details><summary>추가 보고 ${list.filter(r=>r.linked).length}건</summary>${details}</details>`:''}</div>`;
  }
  function showCount(key, list) {
    if (!sameScope(key)) return;
    badge = key;
    badgeTime = Date.now();
    const n = list.filter(isPending).length;
    el('Count').textContent = n ? n+'건' : '';
    el('Count').hidden = !n;
  }
  async function sync() {
    if (!el('Open')) return;
    el('Open').hidden = !enabled();
    if (!enabled() || dialog().open || document.hidden) return;
    const key = actor()+'/'+date();
    if (key === badge && Date.now()-badgeTime < 60000) return;
    if (badge !== key) el('Count').hidden = true;
    const ticket = ++badgeTicket;
    badge=key;
    badgeTime=Date.now();
    try {
      const data = await runServer('getDeskSlackJournalReview',{dateKey:date()});
      if (ticket===badgeTicket && data?.success && Array.isArray(data.items)) showCount(key,data.items);
    } catch {
      if (ticket===badgeTicket) el('Count').hidden=true;
    }
  }
  function status(message='',error=false) {
    el('Status').textContent=message;
    el('Status').classList.toggle('sj-error',error);
    if(error) el('Status').focus({preventScroll:true});
  }
  function waiting(value) {
    busy=value;
    dialog().setAttribute('aria-busy',String(value));
    for (const suffix of ['Body','Tabs','Tools','Footer']) el(suffix).inert=value;
    action('settings').disabled=value;
    action('close').disabled=value;
  }
  const valid = ticket => ticket===serial && dialog().open && owner===actor();
  async function call(method,input) {
    const result=await runServer(method,input);
    if (!result?.success && !result?.results) throw Error(result?.message || '조회에 실패했습니다. 다시 불러오세요.');
    return result;
  }
  function updateTitle() {
    el('Title').textContent=settings?'Slack 연결 설정':'Slack 업무 검토';
    action('settings').hidden=!admin;
    action('settings').textContent=settings?'검토로 돌아가기':'연결 설정';
    el('Tools').hidden=settings;
    el('Scan').hidden=!active || settings;
    action('collect').hidden=!active || settings;
    el('Date').value=day;
    el('Tabs').hidden=settings;
  }
  function reset() {
    serial++;
    badgeTicket++;
    badge='';
    owner='';
    rows=[];
    channels=[];
    config=null;
    admin=active=settings=dirty=false;
    day=tab='';
    if (!dialog()) return;
    waiting(false);
    if(dialog().open) dialog().close();
    for(const id of ['Body','Tabs','Status','Footer','Count','Scan']) el(id).replaceChildren();
    el('Count').hidden=true;
    el('Open').hidden=!enabled();
    action('settings').hidden=true;
  }
  function discard() {
    return !busy && (!dirty || window.confirm('저장하지 않은 선택과 입력 내용을 닫을까요? 서버의 검토 대기 목록은 유지됩니다.'));
  }
  function close() {
    if (!discard()) return;
    reset();
    sync();
  }
  async function open() {
    if (!enabled() || dialog().open) return;
    reset();
    owner=actor();
    day=date();
    admin=isDeskAdminAccount_();
    updateTitle();
    dialog().showModal();
    await reload();
  }
  const scanClock = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const scanTime = iso => scanClock.format(new Date(iso));
  const cadence=scan=>scan?.intervalMinutes===60 ? '매시간' : (scan?.intervalMinutes || 60)+'분마다';
  function showScan(scan) {
    const node=el('Scan');
    const issue=scan?.failedCount || scan?.delayed;
    const through=scan?.checkedThrough ? scanTime(scan.checkedThrough)+'까지 확인' : '첫 수집 대기';
    const detail=scan?.failedCount ? scan.failedCount+'개 채널 재시도 예정' : scan?.delayed ? '수집 지연' : through;
    node.textContent=cadence(scan)+' 서버 수집 · '+detail;
    node.classList.toggle('sj-late',!!issue);
    node.title=issue ? through+' · 관리자 연결 설정에서 채널 상태를 확인하세요.' : '전체 연결 채널의 공통 확인 시각 (한국 시간)';
  }
  function channelStatus() {
    if (!config.enabled || !config.scan?.channels?.length) return '';
    const errors={access:'읽기 권한 확인 필요',partial:'일부 조회 실패',storage:'초안 저장 확인 필요'};
    const rows=config.scan.channels.map(s=>{
      const name=config.channels.find(c=>c.id===s.window.channelId)?.name;
      const issue=errors[s.outcome] || (s.delayed?'수집 지연':'');
      const time=s.window.cursor ? scanTime(Number(s.window.cursor)*1000)+'까지 확인' : '첫 수집 대기';
      return `<li><strong>#${esc(name)}</strong><span>${esc(time)}</span>${issue?`<b>${esc(issue)}</b>`:''}</li>`;
    });
    return `<ul class="sj-coverage" aria-label="저장된 채널별 수집 상태">${rows.join('')}</ul>`;
  }
  function showReview(data, keep = new Map(), fresh = new Set()) {
    active=data.enabled;
    showScan(data.scan);
    action('collect').disabled=!data.instantVerified;
    action('collect').title=data.instantVerified?'선택한 업무일의 새 글과 스레드 답글로 초안을 만듭니다':'Slack 앱 연결 후 새로고침하세요.';
    if (active && !data.instantVerified) el('Scan').textContent+=' · 즉시 수집 연결 대기';
    admin=data.admin;
    rows=data.items.map(r=>{
      const old=keep.get(r.id);
      const same=old && old.revision===r.revision && old.workerUid===r.workerUid && r.canReview && r.status==='pending';
      const target=same ? old.link : targetKey(r.suggested);
      return {...r, fresh:fresh.has(r.id), edited:same ? old.edited : {...r},link:target,chosen:!!(same && old.chosen && !old.error),touched:!!(same && old.touched),
        error:old?.error || '', fixedLink:r.kind==='update'};
    });
    if (!tab) tab=rows.some(r=>group(r)==='ready')?'ready':rows.some(r=>group(r)==='held')?'held':'ready';
    badgeTicket++;
    showCount(owner+'/'+day,rows);
    dirty=rows.some(r=>r.touched || r.chosen);
    updateTitle();
    drawList();
  }
  async function reload(message='',keep,collection) {
    const ticket=++serial;
    const key=day;
    waiting(true);
    updateTitle();
    status('불러오는 중…');
    if (!keep) {
      el('Body').replaceChildren();
      el('Tabs').replaceChildren();
      el('Footer').replaceChildren();
    }
    try {
      const data=await call('getDeskSlackJournalReview',{dateKey:key});
      if(!valid(ticket)) return;
      if (!collection) {
        showReview(data,keep);
        status(message);
        return;
      }
      // Only count suggestions returned for this signed-in reviewer. An hourly
      // run or a second operator may also have added rows since the last read.
      const fresh=data.items.filter(r=>r.status==='pending' && !keep.has(r.id));
      const counts=['ready','held'].map(key=>({key,n:fresh.filter(r=>group(r)===key).length})).filter(x=>x.n);
      const preserve=dirty;
      const scroll=el('Body').scrollTop;
      if (!preserve && counts.length) tab=counts[0].key;
      showReview(data,keep,new Set(fresh.map(r=>r.id)));
      if (preserve) el('Body').scrollTop=scroll;
      else el('Body').querySelector('.sj-new')?.closest('article')?.scrollIntoView({block:'nearest'});
      const detail=counts.length?' · 내 목록에 새로 표시된 '+counts.map(x=>groups[x.key]+' '+x.n+'건').join(', '):'';
      status(message+detail);
    } catch(e) {
      if(valid(ticket)) {
        status(e.message || '연결을 확인하고 새로고침하세요.',true);
        el('Footer').innerHTML='<button type="button" data-sj="reload">다시 불러오기</button>';
      }
    } finally {
      if(valid(ticket)) waiting(false);
    }
  }

  async function collect() {
    if (!active || settings || busy) return;
    const ticket=++serial;
    const keep=new Map(rows.map(r=>[r.id,r]));
    waiting(true);
    action('collect').disabled=true;
    status('Slack 새 글과 스레드 답글을 확인하고 있습니다…');
    try {
      const data=await call('saveDeskSlackJournalNow',{dateKey:day});
      if (!valid(ticket)) return;
      action('collect').disabled=false;
      const result=data.added ? '전체 근무자 초안 '+data.added+'건을 추가했습니다.' : '새로 추가할 업무가 없습니다.';
      const skipped=data.duplicates ? ' 이미 수집한 '+data.duplicates+'건은 건너뛰었습니다.' : '';
      await reload(scanTime(data.checkedAt)+' 수집 완료 · '+result+skipped,keep,true);
    } catch(e) {
      if (valid(ticket)) {
        action('collect').disabled=false;
        status(e.message || '수집 결과를 확인할 수 없습니다. 다시 시도하세요.',true);
      }
    } finally {
      if (valid(ticket)) waiting(false);
    }
  }

  function controls(row) {
    const r=row.edited;
    const types=row.fixedLink ? ['update'] : [...(r.kind==='review'?['review']:[]),'done','issue','update'];
    const options=types.map(k=>option(k,typeLabel[k],r.kind)).join('');
    const link=`<select data-field="link">${option('','기록 선택',row.link)}${(row.choices || []).map(t=>option(targetKey(t),t.dateKey.slice(5).replace('-','/')+' · '+(t.type==='memo'?'일지':'이슈')+' · '+t.title,row.link)).join('')}</select>`;
    const target=`<div data-sj-link ${r.kind==='update'?'':'hidden'}>${label('연결할 업무',link)}
      ${row.choices?.length?'':'<small>먼저 원글을 등록하거나 기존 업무를 확인하세요.</small>'}</div>`;
    return `<div class="sj-fields">
      ${label('등록 위치',`<select data-field="kind"${row.fixedLink?' disabled':''}>${options}</select>`)}
      <div data-sj-category ${r.kind==='update'?'hidden':''}>${label('분류',`<select data-field="category">${buildDeskMemoTypeSelectOptions_(r.category)}</select>`)}</div>
      <div data-sj-due ${r.kind==='issue'?'':'hidden'}>${label('기한',`<input type="date" data-field="dueDate" value="${esc(r.dueDate)}">`)}</div>
      ${target}
    </div><textarea rows="2" data-field="summary" aria-label="업무 요약" maxlength="300" placeholder="업무 결과를 두 줄 이내로 적어 주세요.">${esc(r.summary)}</textarea>`;
  }
  function rowHTML(row) {
    const editable=row.canReview && row.status==='pending';
    const select=row.canReview && isPending(row);
    const tags=(row.reasons || []).map(esc);
    if(row.status==='processing') tags.push('저장 결과 재확인 필요');
    if(row.status==='pending' && row.workerUid && !row.canReview && active) tags.push('담당자 검토 대기');
    const start=select ? `<input type="checkbox" data-field="choose" aria-label="${esc(row.worker)} 업무 선택"${row.chosen?' checked':''}>` : '';
    const done=finished[row.status];
    return `<article data-row="${esc(row.id)}">
      <div class="sj-meta">
        ${start}<strong>${esc(row.workerUid?row.worker:'담당 미지정')}</strong>
        ${row.fresh?'<span class="sj-new">신규</span>':''}
        ${source(row,true)}<time>${esc(clock.format(new Date(Number(row.ts)*1000)))}</time>
        ${row.ts!==row.threadTs?'<span>답글</span>':''}
        ${done?`<b>${done}${row.target?(row.verified?(row.current?' 확인':' · 원기록 삭제됨'):' · 저장 확인 필요'):''}</b>`:''}
        ${tags.length?`<span class="sj-warning">${tags.join(' · ')}</span>`:''}
        ${row.canAssign?`<button type="button" data-sj="assign">${row.workerUid?'담당 변경':'담당 지정'}</button>`:''}
        ${row.status==='pending' && (row.canReview || admin)?'<button type="button" class="sj-quiet" data-sj="dismiss">제외</button>':''}
      </div>
      ${editable?controls(row):`<p>${esc(typeLabel[row.kind])} · ${esc(row.category)}${row.dueDate?' · 기한 '+esc(row.dueDate):''}</p><strong class="sj-text">${esc(row.summary)}</strong>`}
      ${row.target && (row.status==='linked' || row.current?.title!==row.summary)?`<p>${esc(row.target.dateKey)} · ${row.target.type==='task'?'업무 이슈':'빠른 업무'} ${esc(row.current?.title || '')}</p>`:''}
      ${row.error?`<p class="sj-warning">${esc(row.error)}</p>`:''}
    </article>`;
  }
  const visible = () => rows.filter(r=>group(r)===tab);
  const ready = () => visible().filter(r=>r.canReview && tab==='ready' && r.status==='pending');
  function drawList() {
    el('Tabs').innerHTML=Object.entries(groups).map(([key,title])=>
      `<button type="button" data-sj="tab" data-tab="${key}" aria-pressed="${tab===key}">${title} <strong>${rows.filter(r=>group(r)===key).length}</strong></button>`).join('');
    const list=visible();
    const hint=!active?(admin?'연결 설정에서 채널과 직원을 선택한 뒤 수집을 켜세요.':'관리자가 Slack 연결을 켜면 이곳에서 업무를 확인할 수 있습니다.')
      :tab==='past'?'등록하거나 제외한 보고가 없습니다.':tab==='held'?'추가 확인이 필요한 보고가 없습니다.':'이 날짜에 검토할 새 보고가 없습니다.';
    const help=tab==='held'?'원문에서 담당자와 기한을 확인한 뒤 한 건씩 선택하세요.':tab==='past'?'':list.some(r=>r.canReview)?'체크한 항목만 본인 업무로 등록됩니다.':'담당 근무자가 로그인하면 검토할 수 있습니다.';
    el('Body').innerHTML=list.length?`<div class="sj-help">
      ${ready().length?'<label class="sj-check"><input type="checkbox" data-field="all"> 내 업무 전체 선택</label>':''}
      ${esc(help)}</div>${list.map(rowHTML).join('')}`:`<div class="sj-empty"><i data-lucide="inbox"></i><p>${esc(hint)}</p>
      ${!active && admin?'<button type="button" data-sj="settings">연결 설정 열기</button>':''}</div>`;
    el('Body').scrollTop=0;
    el('Footer').innerHTML=`<div id="slackJournalSelection" aria-live="polite"></div><button type="button" class="sj-primary" data-sj="register">선택 등록</button>`;
    refreshLucideIcons_();
    selection();
  }
  function selection() {
    const all=dialog().querySelector('[data-field="all"]');
    const total=picked(rows);
    if(all) {
      const mine=ready();
      all.checked=mine.length>0 && mine.every(r=>r.chosen);
      all.indeterminate=!all.checked && mine.some(r=>r.chosen);
    }
    const canChoose=visible().some(r=>r.canReview && isPending(r));
    el('Selection').textContent=total.length?counts(total):canChoose?'등록할 업무를 선택하세요.':'';
    const button=action('register');
    button.hidden=!total.length && !canChoose;
    button.disabled=!total.length;
    button.textContent=total.length?'선택 '+total.length+'건 등록':'선택 등록';
  }
  const counts = list => ['done','issue','update','review'].map(k=>{
    const n=list.filter(r=>r.edited.kind===k).length;
    return n ? typeLabel[k]+' '+n+'건' : '';
  }).filter(Boolean).join(' · ');

  function decision(row) {
    const {id,threadId,revision,workerUid:uid}=row;
    const base={id,threadId,revision,uid,action:'register',checked:true};
    if (row.status==='processing') return base;
    const {kind,summary,category,dueDate}=row.edited;
    if (kind==='review') throw Error('확인이 끝난 업무의 등록 위치를 선택하세요.');
    if (!summary.trim() || summary.trim().split('\n').length>2) throw Error('업무 요약을 한두 줄로 입력하세요.');
    if (kind==='issue' && !dueDate) throw Error('업무 이슈의 기한을 지정하세요.');
    const item={...base,kind,summary:summary.trim(),category};
    if (kind==='issue') item.dueDate=dueDate;
    if (kind==='update') {
      const choice=row.choices?.find(t=>targetKey(t)===row.link);
      if (!choice) throw Error('추가 보고를 연결할 기존 업무를 선택하세요.');
      const {id,type,dateKey,version}=choice;
      item.target={id,type,dateKey};
      item.targetVersion=version;
    }
    return item;
  }
  function focusRow(row) {
    tab=group(row);
    drawList();
    dialog().querySelector('[data-row="'+row.id+'"]')?.scrollIntoView({block:'nearest'});
  }
  async function register() {
    const selected=picked(rows);
    if(!selected.length || selected.length>20) return status('한 번에 1~20건을 선택하세요.',true);
    const items=[];
    for(const row of selected) {
      try { items.push(decision(row)); }
      catch(e) { focusRow(row); status(e.message,true); return; }
    }
    if(!window.confirm(day+' · '+counts(selected)+'\n선택한 '+items.length+'건을 확인하고 등록할까요?')) return;
    await submit(items);
  }
  async function submit(items) {
    const ticket=++serial;
    const keep=new Map(rows.filter(r=>r.touched || r.chosen).map(r=>[r.id,r]));
    waiting(true);
    status('저장 결과를 확인하고 있습니다…');
    const publish=items[0].action==='register';
    try {
      const result=await call('saveDeskSlackJournalReview',{dateKey:day,items,clientRequestId:buildClientRequestId_('slackReview')});
      if(!valid(ticket)) return;
      const data=await call('getDeskSlackJournalReview',{dateKey:day});
      if(!valid(ticket)) return;
      const issues=[];
      for(const item of items) {
        const current=data.items.find(r=>r.id===item.id);
        const outcome=result.results?.find(r=>r.id===item.id);
        const ok=current && (item.action==='register'? current.verified && ['registered','linked'].includes(current.status)
          :item.action==='dismiss'?current.status==='dismissed':current.workerUid===item.uid && current.status==='pending');
        if(ok) keep.delete(item.id);
        else {
          const message=outcome?.message || '처리 상태를 다시 확인하세요.';
          issues.push({id:item.id,message});
          if(keep.has(item.id)) keep.get(item.id).error=message;
        }
      }
      const n=items.length-issues.length;
      const note=publish?n+'건을 등록하고 저장 결과를 확인했습니다.':items[0].action==='assign'?'담당자를 지정했습니다.':'검토 목록에서 제외했습니다.';
      if(issues.length) tab=group(data.items.find(r=>r.id===issues[0].id)||{});
      else if (!data.items.some(r=>group(r)===tab)) tab=data.items.some(r=>group(r)==='held')?'held':data.items.some(r=>group(r)==='ready')?'ready':'past';
      showReview(data,keep);
      status(issues.length?`${n}건 처리 · ${issues.length}건 확인 필요. ${issues[0].message}`:note,!!issues.length);
      if(publish) {
        const dates=new Set(data.items.filter(r=>r.verified && items.some(i=>i.id===r.id)).map(r=>r.target.dateKey));
        for(const key of dates) {
          if(key!==date()) delete state.desk.daily.loadedDates[key];
        }
        if(dates.size) {
          try {
            await ensureDeskDailyJournalLoaded_(date(),true);
            if(valid(ticket)) renderDeskDailyJournal_();
          } catch {
            if(valid(ticket)) status('등록 결과를 아래에서 확인한 뒤 일지를 새로고침하세요.',true);
          }
        }
      }
    } catch(e) {
      if(valid(ticket)) {
        // Preserve selections. The server fences retries by source, including interrupted registrations.
        status((e.message || '저장 결과를 확인할 수 없습니다.')+' 새로고침으로 처리 내역을 확인하세요.',true);
      }
    } finally {
      if(valid(ticket)) waiting(false);
    }
  }
  async function assign(row,article) {
    const ticket=++serial;
    waiting(true);
    try {
      if (!config) {
        const data=await call('getDeskSlackJournalContext',{});
        if(!valid(ticket)) return;
        config=data;
      }
      const control=document.createElement('div');
      control.className='sj-assign';
      control.innerHTML=`<span>Slack ID ${esc(row.slackUserId)}</span><select aria-label="담당 근무자">${option('','담당자 선택','')}${config.staff.map(s=>option(s.uid,s.name,row.workerUid)).join('')}</select>
        <button type="button" data-sj="choose" class="sj-primary">이 건만 지정</button>
        <button type="button" data-sj="cancel">취소</button>`;
      article.querySelector('.sj-assign')?.remove();
      article.append(control);
      article.querySelector('[data-sj="assign"]').hidden=true;
    } catch(e) {
      if(valid(ticket)) status(e.message,true);
    } finally {
      if(valid(ticket)) {
        waiting(false);
        article.querySelector('.sj-assign select')?.focus();
      }
    }
  }

  function drawChannels() {
    el('Channels').innerHTML=channels.length?channels.map(({id,name,chosen},index)=>
      `<label class="sj-check"><input type="checkbox" data-channel="${index}"${chosen?' checked':''}><span>#${esc(name)}</span></label>`).join(''):'<small>채널 이름과 ID를 추가한 뒤 선택하세요.</small>';
    channelCount();
  }
  function channelCount() {
    el('ChannelCount').textContent=picked(channels).length+' / 3개 선택';
  }
  function addChannel() {
    const id=el('ChannelId').value.trim().toUpperCase();
    const name=el('ChannelName').value.trim().replace(/^#/,'');
    if(!/^[CG][A-Z0-9]{7,19}$/.test(id) || !/^[\p{L}\p{N}_-]{1,80}$/u.test(name))
      return status('채널 이름과 Slack 채널 정보에 표시된 ID를 입력하세요.',true);
    if(channels.some(c=>c.id===id || c.name===name)) return status('이미 목록에 있는 채널입니다.',true);
    if(picked(channels).length>=3) return status('채널은 최대 3개까지 선택할 수 있습니다.',true);
    channels.push({id,name,chosen:true});
    el('ChannelId').value=el('ChannelName').value='';
    dirty=true;
    drawChannels();
    status('#'+name+' 채널을 선택했습니다. 설정을 저장하면 반영됩니다.');
  }
  function drawSettings() {
    const options=config.directory || {};
    const unique=new Map([...(options.channels || []),...config.channels].map(c=>[c.id,c]));
    channels=[...unique.values()].map(c=>({...c,chosen:config.channels.some(s=>s.id===c.id)}));
    el('Tabs').replaceChildren();
    el('Body').innerHTML=`<section>
      <h3>수집할 채널 <small id="slackJournalChannelCount"></small></h3>
      <p>서버에서 ${cadence(config.scan)} 새 글과 스레드 답글을 확인합니다. PC가 꺼져 있어도 초안이 쌓이며, 근무자가 검토한 항목만 등록됩니다.</p>
      <p>‘지금 수집’은 ‘칼리 업무 수집’ 앱이 참여한 공개 채널에서 받은 보고를 확인합니다. 채널을 바꾸면 새 채널에도 앱을 초대하세요.</p>
      ${channelStatus()}
      <div id="slackJournalChannels"></div>
      <details><summary>목록에 없는 채널 추가</summary>
        <div class="sj-assign"><input id="slackJournalChannelName" aria-label="채널 이름" placeholder="채널 이름" maxlength="80">
          <input id="slackJournalChannelId" aria-label="채널 ID" placeholder="채널 ID (C…)" maxlength="20">
          <button type="button" data-sj="add">목록에 추가</button></div>
        <small>Slack에서 채널 이름을 누른 뒤 정보 하단의 채널 ID를 복사하세요. 수집 계정이 읽을 수 있는 채널만 연결하세요.</small>
      </details>
      <details><summary>자동 수집이 늦어질 때</summary>
        <p>마지막 확인 후 ${Number(config.scan?.delayMinutes) || 90}분이 지나면 지연으로 표시됩니다. 칼리의 클라우드 예약과 Slack·인트라넷 연결을 확인하세요. 수집이 재개되면 놓친 구간부터 확인합니다.</p>
        ${config.enabled?`<button type="button" data-sj="request">${esc(day)} 수동 수집 요청문 복사</button>`:''}
      </details>
    </section><section>
      <h3>직원별 Slack 계정</h3>
      <p>직원과 Slack 멤버 ID가 같은 사람인지 확인하세요. 비워 둔 계정의 보고는 담당자를 따로 확인합니다.</p>
      ${config.inactiveCount?`<p class="sj-warning">사용할 수 없는 계정 ${config.inactiveCount}개는 연결에서 제외됩니다.</p>`:''}
      <div class="sj-staff">${config.staff.map((s,i)=>{
        const linked=config.mappings.find(m=>m.uid===s.uid);
        const suggested=!config.revision && options.mappings?.find(m=>m.uid===s.uid);
        return `<label><span>${esc(s.name)} ${suggested&&!linked?'<small>추천</small>':''}</span><input type="text" autocomplete="off" spellcheck="false" data-staff="${i}" aria-label="${esc(s.name)} Slack 멤버 ID" maxlength="20" value="${esc(linked?.slackUserId || suggested?.slackUserId)}" placeholder="멤버 ID (U…)"></label>`;
      }).join('') || '<p>연결할 수 있는 재직 직원이 없습니다.</p>'}</div>
      <small>Slack 프로필의 더보기에서 멤버 ID를 복사하세요. 추천 계정은 확인 후 저장해야 적용됩니다.</small>
    </section>`;
    drawChannels();
    el('Footer').innerHTML=`<label class="sj-check"><input type="checkbox" id="slackJournalEnabled"${config.enabled?' checked':''}> 자동 수집 켜기</label>
      <button type="button" class="sj-primary" data-sj="save">연결 설정 저장</button>`;
    el('Body').scrollTop=0;
  }
  async function openSettings() {
    if(!admin || !discard()) return;
    dirty=false;
    if(settings) {
      settings=false;
      config=null;
      return reload();
    }
    const ticket=++serial;
    waiting(true);
    status('채널과 직원 목록을 불러오는 중…');
    try {
      const data=await call('getDeskSlackJournalContext',{});
      if(!valid(ticket)) return;
      config=data;
      settings=true;
      updateTitle();
      drawSettings();
      status();
    } catch(e) {
      if(valid(ticket)) status(e.message,true);
    } finally {
      if(valid(ticket)) waiting(false);
    }
  }
  async function saveSettings() {
    const ticket=++serial;
    const mappings=[];
    for(const input of el('Body').querySelectorAll('[data-staff]')) {
      const slackUserId=input.value.trim().toUpperCase();
      if(!slackUserId) continue;
      if(!/^[UW][A-Z0-9]{7,19}$/.test(slackUserId) || mappings.some(m=>m.slackUserId===slackUserId)) {
        input.focus();
        return status('직원마다 서로 다른 Slack 멤버 ID를 입력하세요.',true);
      }
      mappings.push({slackUserId,uid:config.staff[input.dataset.staff].uid});
    }
    const selected=picked(channels).map(({id,name})=>({id,name}));
    const payload={enabled:el('Enabled').checked,revision:config.revision,channels:selected,mappings};
    if(payload.enabled && !selected.length) return status('수집을 허용하려면 채널을 먼저 선택하세요.',true);
    if(el('ChannelName').value.trim() || el('ChannelId').value.trim())
      return status('입력한 채널을 목록에 추가하거나 입력란을 비워 주세요.',true);
    waiting(true);
    status('서버에 연결 설정을 저장하는 중…');
    try {
      const saved=await call('saveDeskSlackJournalSettings',payload);
      const current=await call('getDeskSlackJournalContext',{});
      if(!valid(ticket)) return;
      if(current.revision!==saved.revision || current.enabled!==payload.enabled ||
        current.mappings.length!==mappings.length || current.channels.length!==selected.length)
        throw Error('저장된 설정이 달라졌습니다. 다시 불러와 확인하세요.');
      settings=false;
      config=null;
      dirty=false;
      tab='';
      await reload(`채널 ${selected.length}개 · 직원 ${mappings.length}명 저장 완료. 자동 수집을 ${payload.enabled?'켰습니다':'껐습니다'}.`);
    } catch(e) {
      if(valid(ticket)) status(e.message,true);
    } finally {
      if(valid(ticket)) waiting(false);
    }
  }

  function locate(node) {
    const article=node.closest('[data-row]');
    return [rows.find(r=>r.id===article?.dataset.row),article];
  }
  function change(e) {
    const node=e.target;
    if(busy || owner!==actor()) return;
    if(e.type==='input') status();
    if(node===el('Date')) {
      if(e.type!=='change') return;
      if(!node.value || !discard()) { node.value=day; return; }
      day=node.value;
      dirty=false;
      tab='';
      return reload();
    }
    if(e.type!=='input') return;
    dirty=true;
    if(settings) {
      if(node.hasAttribute('data-channel')) {
        const channel=channels[node.dataset.channel];
        if(node.checked && picked(channels).length===3) {
          node.checked=false;
          return status('채널은 최대 3개까지 선택할 수 있습니다.',true);
        }
        channel.chosen=node.checked;
        channelCount();
      }
      return;
    }
    const field=node.dataset.field;
    if(!field) return;
    if(field==='all') {
      const limit=20-picked(rows.filter(r=>group(r)!=='ready')).length;
      ready().forEach((row,i)=>{ row.chosen=node.checked && i<limit; });
      for(const box of el('Body').querySelectorAll('[data-field="choose"]')) box.checked=locate(box)[0].chosen;
      if(node.checked && ready().length>limit) status('한 번에 등록할 수 있는 20건까지 선택했습니다.');
    } else {
      const [row,article]=locate(node);
      if(!row) return;
      if(field==='choose') {
        if(node.checked && picked(rows).length>=20) {
          node.checked=false;
          return status('한 번에 20건까지 선택하세요.',true);
        }
        row.chosen=node.checked;
      } else {
        row.touched=true;
        if(field==='link') row.link=node.value;
        else row.edited[field]=node.value;
        if(field==='kind') {
          article.querySelector('[data-sj-link]').hidden=node.value!=='update';
          article.querySelector('[data-sj-category]').hidden=node.value==='update';
          article.querySelector('[data-sj-due]').hidden=node.value!=='issue';
        }
      }
    }
    selection();
  }
  async function copyRequest() {
    if (!admin || !active || !day) return;
    const ticket=serial;
    const message=day+'(한국 시간) 기준, 데스크 포털에서 관리자가 허용한 Slack 채널의 새 글과 스레드 답글을 확인하고 근무자별 업무 초안만 저장해 줘. 완료·후속·추가 보고를 구분하고 중복, 단순 업무 배분과 수납·시간표·출결 값은 제외해. 담당자나 기한이 불분명하면 확인 필요로 남겨 줘. 저장 결과를 다시 조회하고 확정 등록이나 Slack 발송은 하지 마.';
    try {
      await navigator.clipboard.writeText(message);
      if(valid(ticket)) status('요청문을 복사했습니다. 칼리 대화에 붙여 넣고, 수집 후 이 목록을 새로고침하세요.');
    } catch {
      if(valid(ticket)) window.prompt('아래 요청문을 복사해 칼리 대화에 붙여 넣으세요.',message);
    }
  }
  async function click(e) {
    const button=e.target.closest('button[data-sj]');
    if(!button || busy) return;
    if(owner!==actor()) return reset();
    const [row,article]=locate(button);
    const id=row && {id:row.id,revision:row.revision,threadId:row.threadId};
    switch(button.dataset.sj) {
      case 'close': return close();
      case 'collect': return collect();
      case 'reload':
        if(discard()) {dirty=false; tab=''; return reload();}
        return;
      case 'request': return copyRequest();
      case 'settings': return openSettings();
      case 'save': return saveSettings();
      case 'add': return addChannel();
      case 'tab':
        tab=button.dataset.tab;
        status();
        drawList();
        el('Tabs').querySelector('[aria-pressed="true"]').focus({preventScroll:true});
        return;
      case 'register': return register();
      case 'assign': return assign(row,article);
      case 'cancel':
        article.querySelector('.sj-assign').remove();
        article.querySelector('[data-sj="assign"]').hidden=false;
        return;
      case 'choose': {
        const uid=article.querySelector('.sj-assign select').value;
        if(!uid) return status('담당할 근무자를 선택하세요.',true);
        return submit([{...id,action:'assign',uid}]);
      }
      case 'dismiss':
        if(window.confirm('이 보고를 검토 목록에서 제외할까요? 기존 업무와 Slack 원문은 유지됩니다.'))
          return submit([{...id,action:'dismiss'}]);
    }
  }
  function bind() {
    if(!dialog() || dialog().dataset.bound) return;
    dialog().dataset.bound='1';
    el('Open').addEventListener('click',open);
    dialog().addEventListener('click',click);
    dialog().addEventListener('input',change);
    dialog().addEventListener('change',change);
    dialog().addEventListener('cancel',e=>{e.preventDefault(); close();});
    const refreshBadge=()=>{ if(el('Open').getClientRects().length) sync(); };
    window.addEventListener('focus',refreshBadge);
    document.addEventListener('visibilitychange',refreshBadge);
    // Never reload the dialog under a worker's selections or unsaved edits.
    window.setInterval(refreshBadge, 90_000);
  }
  return {bind,sync,reset,sources};
})();
