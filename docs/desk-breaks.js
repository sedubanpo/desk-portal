window.DeskBreaks = (() => {
  'use strict';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  function time(n) {
    const minute = ((n % 1440) + 1440) % 1440;
    return [Math.floor(minute / 60), minute % 60].map(v => String(v).padStart(2, '0')).join(':');
  }
  const label = n => (n >= 1440 ? '익일 ' : n < 0 ? '전일 ' : '') + time(n);
  const range = s => label(s.start) + '–' + label(s.end);
  function phase(slot, date) {
    const elapsed = (Date.now() - Date.parse(date+'T00:00:00+09:00')) / 60000;
    return elapsed < slot.start ? '휴게 예정' : elapsed < slot.end ? '휴게 중' : '휴게 종료';
  }
  const overlap = (a,b) => a.start < b.end && b.start < a.end;
  function board(data) {
    const people = new Map(data.workers.map(w => [w.uid, {...w, slots: []}]));
    for (const slot of data.slots) {
      if (!people.has(slot.uid)) people.set(slot.uid, {name: slot.name, shifts: [], slots: []});
      people.get(slot.uid).slots.push(slot);
    }
    const shifts = data.workers.flatMap(w => w.shifts);
    if (!people.size) return '<p>이날 근무표에 등록된 근무시간이 없습니다.</p>';
    const all = [...shifts, ...data.slots];
    const from = Math.min(...all.map(s => s.start)), to = Math.max(...all.map(s => s.end));
    const position = n => (n-from)*100/(to-from);
    const now = (Date.now()-Date.parse(data.dateKey+'T00:00:00+09:00'))/60000;
    const nowMark = now >= from && now < to ? '<i class="br-now" style="left:'+position(now)+'%" title="현재 '+time(Math.floor(now))+'"></i>' : '';
    function bar(s, kind) {
      return '<i class="br-bar '+kind+'" style="left:'+position(s.start)+'%;width:'+(position(s.end)-position(s.start))+'%" title="'+range(s)+'"></i>';
    }
    let ticks = '', lastTick = 0;
    for (let n = Math.ceil(from/60)*60; n < to; n+=60) {
      const x = position(n);
      if (x-lastTick < 20 || x > 80) continue;
      ticks += '<small style="left:'+x+'%">'+time(n)+'</small>';
      lastTick=x;
    }
    const hours = shifts.length ? range({start:Math.min(...shifts.map(s=>s.start)), end:Math.max(...shifts.map(s=>s.end))}) : '근무시간 미등록';
    return '<div class="br-board-title"><div><strong>학원 운영시간</strong><b>'+hours+'</b></div><div class="br-legend"><span>근무</span><span>휴게</span>'+(nowMark?'<span>현재</span>':'')+'</div></div><div class="br-scale" aria-hidden="true"><span>'+label(from)+'</span>'+ticks+'<span>'+label(to)+'</span></div>'+
      [...people.values()].map(p => {
        const slots = p.slots.sort((a,b)=>a.start-b.start);
        const details = slots.map(s=>'<span class="br-slot-label">'+phase(s,data.dateKey)+' <b>'+range(s)+'</b></span>').join(' ');
        return '<div class="br-lane"><b>'+escape(p.name)+'</b><div><div class="br-track" aria-hidden="true">'+p.shifts.map(s=>bar(s,'shift')).join('')+slots.map(s=>bar(s,'rest')).join('')+nowMark+'</div><small>근무 '+(p.shifts.map(range).join(' · ') || '미등록')+'</small>'+details+'</div></div>';
      }).join('');
  }
  function reportSummary(day, worker, sameName) {
    const person = day.workers.find(w => sameName(w.name, worker));
    const slots = day.slots.filter(s => s.dateKey === day.dateKey &&
      (person ? s.uid === person.uid : sameName(s.name, worker))).sort((a,b) => a.start-b.start);
    if (!slots.length) return '등록 없음';
    const total = slots.reduce((minutes,s) => minutes+s.end-s.start, 0);
    return slots.map(range).join(' / ')+' (총 '+total+'분)';
  }
  function init({context, call, onDayLoaded}) {
    const button = document.getElementById('deskBreakBtn');
    const dialog = document.createElement('dialog');
    dialog.className = 'br-dialog';
    dialog.setAttribute('aria-labelledby','deskBreakTitle');
    dialog.innerHTML = '<header><div><small data-date></small><h2 id="deskBreakTitle">근무자 휴게시간</h2></div><button type="button" data-close>닫기</button></header><section class="br-board" aria-label="운영시간과 근무자별 휴게 구간"></section><section class="br-entry"><div class="br-entry-head"><h3>내 휴게시간</h3><label data-target-label hidden>휴게 대상자<select data-target></select></label></div><p data-balance></p><small class="br-policy">근무표 기준 · 4시간 이상 30분, 8시간 이상 60분</small><form><label>시작 시각<input type="time" name="start" required></label><label>휴게 시간(분)<input type="number" name="duration" min="1" max="60" step="1" required></label><button type="submit" class="br-primary">휴게 등록</button><button type="button" data-stop-edit hidden>수정 취소</button></form><div data-mine></div></section><p class="br-message" role="status" aria-live="polite"></p><details><summary>휴게 기록 <span data-count></span></summary><ol data-history></ol></details>';
    document.body.append(dialog);
    const find = selector => dialog.querySelector(selector);
    const form = find('form'), start = form.elements.start, duration = form.elements.duration, status = find('[role=status]');
    const picker = find('[data-target]');
    let targetUid, editing;
    let data, session, busy, pending, poll, request = 0;
    const targetSlots = () => data.slots.filter(s => s.uid === targetUid);
    const ownSlots = () => targetSlots().filter(s => s.dateKey === session.date);
    const worker = () => data.workers.find(w => w.uid === targetUid);
    const remaining = () => (worker()?.allowance || 0) - ownSlots().reduce((n,s)=>n+s.end-s.start,0);
    const current = () => {
      const ctx = context();
      return !!session && dialog.open && ctx.active && ctx.uid === session.uid && ctx.date === session.date;
    };
    function proposal() {
      const [h,m] = start.value.split(':').map(Number), raw = h*60+m, minutes = duration.valueAsNumber;
      const candidates = editing?.start >= 1440 ? [raw+1440,raw] : [raw,raw+1440];
      const from = candidates.find(n => worker()?.shifts.some(s=>n>=s.start && n+minutes<=s.end));
      return {start: from, end: from + minutes};
    }
    const capacity = () => remaining() + (editing ? editing.end - editing.start : 0);
    function issue() {
      if (!start.value || !duration.value) return '시작 시각과 휴게 시간을 입력해 주세요.';
      if (!Number.isInteger(duration.valueAsNumber) || duration.valueAsNumber <= 0 || duration.valueAsNumber > capacity()) return '남은 휴게시간 안에서 분 단위로 입력해 주세요.';
      const slot = proposal();
      if (slot.start === undefined) return '선택한 근무자의 근무시간 안에서 선택해 주세요.';
      if (editing && slot.start === editing.start && slot.end === editing.end) return '시작 시각이나 휴게 시간을 변경해 주세요.';
      const other = targetSlots().find(s => !(editing && s.dateKey === session.date && s.id === editing.id) && overlap(slot,s));
      return other ? other.name+'님의 휴게('+range(other)+')와 겹칩니다.' : '';
    }
    function diagnose(announce) {
      const editable = data && session.date === data.today && capacity() > 0;
      find('[type=submit]').disabled = !editable || busy || !!issue();
      if (announce && editable) status.textContent = issue() || ((editing?'수정 가능':'등록 가능')+' · '+range(proposal()));
    }
    function render(first) {
      if (!data.canAssignOthers || !data.workers.some(w=>w.uid===targetUid)) targetUid=session.uid;
      find('[data-target-label]').hidden=!data.canAssignOthers;
      if (data.canAssignOthers) {
        const others=data.workers.filter(w=>w.uid!==session.uid);
        const options='<option value="'+escape(session.uid)+'">본인</option>'+others.map(w=>'<option value="'+escape(w.uid)+'">'+escape(w.name)+'</option>').join('');
        if(picker.innerHTML!==options)picker.innerHTML=options;
        picker.value=targetUid;
      }
      const me = worker(), left = remaining(), own = targetUid===session.uid;
      if (editing && (!me?.allowance || session.date!==data.today || !ownSlots().some(s=>s.id===editing.id && s.start===editing.start && s.end===editing.end))) {
        editing=null; pending=null; first=true;
        status.textContent='휴게 기록이 변경되었습니다. 최신 구간을 확인해 주세요.';
      }
      find('.br-entry h3').textContent=(own?'내':me.name)+' 휴게시간'+(editing?' 수정 · '+range(editing):'');
      find('[type=submit]').textContent=editing?'수정 저장':'휴게 등록';
      find('[data-stop-edit]').hidden=!editing;
      find('.br-board').innerHTML = board(data);
      find('[data-balance]').textContent = me ? '배정 '+me.allowance+'분 · 남은 휴게 '+Math.max(0,left)+'분' : '이날 근무표에 등록된 본인 근무시간이 없습니다.';
      form.hidden = session.date !== data.today || !me?.allowance;
      if (first && !editing) {start.value='';duration.value='';}
      if (first && !editing && me && left > 0) {
        duration.value = left;
        const local = new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date()).split(':').map(Number);
        const now = local[0]*60+local[1];
        for (const s of me.shifts) {
          let n = Math.max(s.start,now);
          for (const other of targetSlots().sort((a,b)=>a.start-b.start)) {
            if (overlap({start:n,end:n+Number(duration.value)},other)) n=other.end;
          }
          if (n+Number(duration.value)<=s.end) {start.value=time(n);break;}
        }
      }
      find('[data-mine]').innerHTML = ownSlots().sort((a,b)=>a.start-b.start).map(s=>'<div class="br-own"><b>'+range(s)+'</b><span>'+(s.end-s.start)+'분</span>'+(me?.allowance && data.today===session.date && (own || data.canAssignOthers)?'<button type="button" data-edit="'+escape(s.id)+'" aria-label="'+range(s)+' 휴게 수정">수정</button>':'')+((own || data.canCancelOthers) && data.today===session.date?'<button type="button" data-cancel="'+escape(s.id)+'" aria-label="'+range(s)+' 휴게 취소">취소</button>':'')+'</div>').join('');
      find('[data-count]').textContent = data.history.length+'건';
      find('[data-history]').innerHTML = data.history.map(e=>{
        const action={add:'등록',edit:'수정',cancel:'취소'}[e.action] || '';
        const actor=e.actorUid && e.actorUid!==e.uid?'대리 '+action+' ('+escape(e.actorName)+')':action;
        const before=e.action==='edit'?range({start:e.previousStart,end:e.previousEnd})+' → ':'';
        return '<li><div><b>'+escape(e.name)+'</b> · '+actor+'<br>'+before+range(e)+'</div><small>'+escape(new Date(e.at).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit'}))+'</small></li>';}).join('') || '<li>등록된 휴게 기록이 없습니다.</li>';
      diagnose(false);
    }
    async function refresh(saved=false) {
      const id=++request;
      try {
        const result=await call('getDeskBreakDay',{dateKey:session.date});
        if (id!==request || !current()) return;
        if (!result?.success) throw Error(result?.message || '휴게시간 조회에 실패했습니다.');
        const initial = !data;
        data=result; onDayLoaded?.(result); reload.hidden=true; render(saved || initial);
        if (initial) status.textContent='';
      } catch(e) {
        if (id===request && current()) {
          if (saved) {
            data=null;form.hidden=true;find('[data-target-label]').hidden=true;
            for (const sel of ['.br-board','[data-balance]','[data-mine]','[data-count]','[data-history]']) find(sel).replaceChildren();
          }
          status.textContent=(saved?'저장했습니다. ':data?'마지막 조회 내역입니다. ':'')+(e.message || '조회에 실패했습니다.')+' 다시 조회해 주세요.';
          reload.hidden=false;
        }
      }
    }
    const reload=document.createElement('button');
    reload.type='button';reload.dataset.reload='';reload.textContent='다시 조회';reload.hidden=true;
    status.after(reload);reload.onclick=()=>{reload.hidden=true;refresh();};
    async function save(fields) {
      if (!current() || busy || !data) return;
      const activeSession = session;
      let saved = false;
      const key=JSON.stringify(fields);
      if (pending?.key!==key) pending={key,id:crypto.randomUUID()};
      busy=true;picker.disabled=true;form.inert=true;reload.hidden=true;request++;dialog.setAttribute('aria-busy','true');diagnose(false);
      status.textContent='휴게시간을 저장하고 있습니다.';
      try {
        const result=await call('saveDeskBreak',{...fields,dateKey:session.date,clientRequestId:pending.id});
        if(session!==activeSession || !current()) return;
        if (!result?.success) {pending=null;throw Error(result?.message || '휴게시간을 저장하지 못했습니다.');}
        saved=true;pending=null;editing=null;
        const verb={edit:'수정',add:'등록',cancel:'취소'}[fields.action];
        status.textContent=(targetUid===session.uid?'':worker().name+'님의 ')+'휴게시간을 '+verb+'했습니다.';
      } catch(e) {if(session===activeSession && current())status.textContent=e.message;}
      finally {
        if (session===activeSession && current()) {
          await refresh(saved);
          if(session===activeSession && current()) {
            busy=false;form.inert=false;picker.disabled=false;dialog.removeAttribute('aria-busy');
            if(data) diagnose(false);
          }
        }
      }
    }
    picker.onchange=()=>{
      if (!data || busy || !data.canAssignOthers) return;
      targetUid=picker.value;editing=null;pending=null;status.textContent='';render(true);
    };
    form.oninput=()=>{if(data)diagnose(true);};
    form.onsubmit=e=>{
      e.preventDefault();
      if(!data || session.date!==data.today || issue()) return;
      const fields=editing?{action:'edit',slotId:editing.id,expectedStart:editing.start,expectedEnd:editing.end}:{action:'add'};
      save({...fields,targetUid,...proposal()});
    };
    find('[data-stop-edit]').onclick=()=>{
      if(busy)return;
      editing=null;pending=null;status.textContent='';render(true);
    };
    find('[data-mine]').onclick=e=>{
      if(!data || busy) return;
      const edit=e.target.closest('[data-edit]');
      if(edit) {
        editing=ownSlots().find(s=>s.id===edit.dataset.edit);
        if(!editing)return;
        pending=null;status.textContent='';
        start.value=time(editing.start);duration.value=editing.end-editing.start;
        render(false);start.focus();return;
      }
      const cancel=e.target.closest('[data-cancel]');
      if (!cancel || data.today!==session.date || (targetUid!==session.uid && !data.canCancelOthers)) return;
      const slot=ownSlots().find(s=>s.id===cancel.dataset.cancel);
      if (!slot || !confirm((worker()?.name || slot.name)+'님의 '+range(slot)+' 휴게를 취소할까요?')) return;
      save({action:'cancel',targetUid,slotId:slot.id,expectedStart:slot.start,expectedEnd:slot.end});
    };
    dialog.oncancel=e=>{if(busy)e.preventDefault();};
    find('[data-close]').onclick=()=>{if(!busy)dialog.close();};
    button.onclick=()=>{
      if(dialog.open)return;
      session=context();editing=null;targetUid=session.uid;picker.disabled=false;find('[data-target-label]').hidden=true;find('.br-entry h3').textContent='내 휴게시간';data=null;pending=null;busy=false;request++;
      dialog.removeAttribute('aria-busy');find('details').open=false;form.reset();form.inert=false;form.hidden=true;
      for(const sel of ['.br-board','[data-balance]','[data-mine]','[data-count]','[data-history]'])find(sel).replaceChildren();
      reload.hidden=true;find('[data-date]').textContent=session.date;status.textContent='휴게시간을 불러오는 중입니다.';
      dialog.showModal();refresh();
      poll=setInterval(()=>{if(!current())dialog.close();else if(!busy && !document.hidden)refresh();},15000);
    };
    dialog.onclose=()=>{clearInterval(poll);request++;session=null;button.focus();};
  }
  return {init, reportSummary};
})();
