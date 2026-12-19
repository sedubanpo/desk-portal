/* A Notion export stays local until valid rows are checked against the signed-in ledger. */
(() => {
  'use strict';
  const format=new Intl.NumberFormat('ko-KR');
  const chunkSize=25;
  const pageSize=40;

  function csv(text) {
    const input=text.replace(/^\uFEFF/,'');
    const rows=[]; let row=[],value='',quoted=false,closed=false;
    for(let i=0;i<input.length;i++) {
      const c=input[i];
      if(quoted) {
        if(c!=='"') value+=c;
        else if(input[i+1]==='"') { value+='"'; i++; }
        else { quoted=false; closed=true; }
      } else if(c===',') { row.push(value); value=''; closed=false; }
      else if(c==='\r'||c==='\n') {
        if(c==='\r' && input[i+1]==='\n') i++;
        row.push(value); rows.push(row); value=''; row=[]; closed=false;
        if(rows.length>10001) throw Error('CSV는 한 파일에 10,000건까지 읽을 수 있습니다.');
      } else if(c==='"' && !value && !closed) quoted=true;
      else if(c==='"' || closed) throw Error('CSV 따옴표 형식이 잘못되었습니다. 원본에서 다시 내보내 주세요.');
      else value+=c;
    }
    if(quoted) throw Error('CSV 안에 닫히지 않은 따옴표가 있습니다.');
    if(value || row.length || closed) { row.push(value); rows.push(row); }
    return rows;
  }
  function date(raw) {
    const m=raw.match(/^(\d{4})\s*(?:년\s*|[-./]\s*)(\d{1,2})\s*(?:월\s*|[-./]\s*)(\d{1,2})(?:\s*일|\.)?(?:\s*\([월화수목금토일]\))?$/);
    if(!m) return '';
    const iso=m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0');
    return Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().startsWith(iso+'T') ? iso : '';
  }
  function amount(raw) {
    const m=raw.match(/^(?:₩|KRW)?\s*(\d{1,3}(?:,\d{3})+|\d+)\s*원?$/i);
    if(!m) return null;
    const n=Number(m[1].replaceAll(',',''));
    return Number.isSafeInteger(n) && n>0 && n<=9999999999 ? n : null;
  }
  function receipt(raw) {
    if(!raw) return {url:'',note:''};
    const address=raw.match(/^[^()]*\((https:\/\/[^\s()]+)\)$/i)?.[1] || raw;
    try {
      const u=new URL(address);
      if(/^https:\/\/[^\s]+$/i.test(address) && address.length<=2048 && !u.username && !u.password)
        return {url:address,note:''};
    } catch {}
    return {url:'',note:'첨부는 원본 노션 원장에서 확인'};
  }
  function parse(text) {
    const lines=csv(text); const head=(lines.shift()||[]).map(s=>s.trim());
    for(const key of ['월','구매물품','카드 사용액']) if(head.filter(k=>k===key).length!==1)
      throw Error('월, 구매물품, 카드 사용액 열이 각각 하나씩 필요합니다.');
    if(lines.length>10000) throw Error('CSV는 한 파일에 10,000건까지 읽을 수 있습니다.');
    const repeats=new Map(),rows=[];
    for(const [index,line] of lines.entries()) {
      if(line.every(value=>!value.trim())) continue;
      const col=k=>(line[head.indexOf(k)]||'').trim().normalize('NFC');
      const att=receipt(col('영수증'));
      const fields={date:date(col('월')),item:col('구매물품'),amount:amount(col('카드 사용액')),branch:col('관')||col('사용 관'),
        approval:col('승인번호'),card:col('카드'),payer:col('지출 담당자'),receipt:att.url,
        memo:[col('비고'),att.note].filter(Boolean).join(' · ')};
      // Old exports use the original storage names.
      if(fields.branch==='1관') fields.branch='본관';
      if(fields.branch==='3관(2동)') fields.branch='2관';
      let reason='';
      if(line.length!==head.length) reason='열 개수 불일치';
      else if(!fields.date) reason='거래 날짜 확인 필요';
      else if(!fields.item || fields.item.length>160) reason='구매물품 누락 또는 160자 초과';
      else if(fields.amount===null) reason='금액이 비어 있거나 양의 정수 원화가 아님';
      else if(!['','공통','본관','2관','3관','2관(4층)'].includes(fields.branch)) reason='지원하지 않는 관';
      else if([fields.approval,fields.card,fields.payer].some(s=>s.length>80) || fields.memo.length>500) reason='입력 길이 초과';
      else if(/(?:\d[ -]?){13,19}/.test(fields.card)) reason='전체 카드번호 포함';
      if(!reason) {
        const key=JSON.stringify([fields.date,fields.item,fields.amount,fields.card,fields.payer,fields.approval]);
        fields.occurrence=(repeats.get(key)||0)+1; repeats.set(key,fields.occurrence);
      }
      rows.push({number:index+2,fields,reason,note:att.note,status:reason?'excluded':'unchecked',selected:false});
    }
    if(!rows.length) throw Error('CSV에 거래 행이 없습니다.');
    return rows;
  }
  function mount(host,call,onSaved) {
    host.innerHTML=`<div class="sc-heading"><h4>노션 CSV 가져오기</h4><button type="button" data-i="close">닫기</button></div>
      <label class="sc-field">노션 원장 CSV<input data-i="file" type="file" accept=".csv,text/csv"></label>
      <p class="sc-status" data-i="status" role="status">내보낸 CSV 파일을 선택하세요.</p>
      <div data-i="content" hidden><p class="sc-status" data-i="summary" role="status"></p>
      <div class="sc-filters"><label><input type="checkbox" data-i="all"> 가져올 수 있는 행 전체 선택</label>
      <button type="button" data-i="retry">중복 확인 다시 시도</button></div>
      <div class="sc-scroll" tabindex="0" role="region" aria-label="카드 원장 가져오기 미리보기"><table><thead><tr><th>선택</th><th>행</th><th>거래일</th><th>구매물품</th><th>금액</th><th>상태</th></tr></thead><tbody data-i="body"></tbody></table></div>
      <div class="sc-actions"><div class="sc-filters"><button type="button" data-i="prev">이전</button><span data-i="page"></span><button type="button" data-i="next">다음</button></div>
      <button type="button" data-i="save" class="sc-primary">선택한 내역 저장</button></div></div>`;
    const ui=k=>host.querySelector('[data-i="'+k+'"]');
    let rows=[],page=0,busy=false,generation=0;
    const allowed=r=>r.status==='ready'||r.status==='failed';
    function render() {
      const pending=rows.filter(allowed),selected=pending.filter(r=>r.selected);
      ui('summary').textContent='가져오기 가능 '+pending.length+'건 · 제외 '+rows.filter(r=>r.status==='excluded').length+
        '건 · 이미 등록 '+rows.filter(r=>r.status==='existing').length+'건 · 저장 완료 '+rows.filter(r=>r.status==='saved').length+
        '건 / 선택 '+selected.length+'건 · '+format.format(selected.reduce((s,r)=>s+r.fields.amount,0))+'원';
      ui('all').checked=!!pending.length && pending.length===selected.length;
      ui('all').indeterminate=selected.length>0 && !ui('all').checked; ui('all').disabled=busy||!pending.length;
      ui('save').disabled=busy||!selected.length; ui('retry').hidden=busy||!rows.some(r=>r.status==='unchecked');
      ui('file').disabled=busy; ui('close').disabled=busy; ui('prev').disabled=!page; ui('next').disabled=(page+1)*pageSize>=rows.length;
      ui('page').textContent=(page+1)+' / '+Math.max(1,Math.ceil(rows.length/pageSize));
      const body=ui('body');body.replaceChildren();
      for(const row of rows.slice(page*pageSize,(page+1)*pageSize)){
        const tr=body.insertRow(),cb=document.createElement('input');cb.type='checkbox';cb.checked=row.selected;
        cb.disabled=busy||!allowed(row);cb.setAttribute('aria-label',row.number+'행 선택');cb.onchange=()=>{row.selected=cb.checked;render();ui('body').querySelector('[aria-label="'+row.number+'행 선택"]')?.focus();};
        tr.insertCell().append(cb);tr.insertCell().textContent=row.number;tr.insertCell().textContent=row.fields.date||'—';
        tr.insertCell().textContent=row.fields.item||'—';tr.insertCell().textContent=row.fields.amount===null?'—':format.format(row.fields.amount)+'원';
        const status={ready:'가져오기 가능',unchecked:'중복 확인 필요',existing:'이미 등록',saved:'저장 완료',excluded:row.reason,failed:'저장 실패 · 재시도 가능'};
        tr.insertCell().textContent=[status[row.status],row.note].filter(Boolean).join(' · ');
      }
    }
    async function run(mode) {
      if(busy) return;
      const importing=mode==='save',targets=rows.filter(r=>importing?allowed(r)&&r.selected:r.status==='unchecked');
      if(!targets.length) return;
      const epoch=++generation;busy=true;render();let processed=0;
      try {
        for(let i=0;i<targets.length;i+=chunkSize){
          if(generation!==epoch || !host.isConnected) return;
          const chunk=targets.slice(i,i+chunkSize);
          ui('status').textContent=(importing?'저장 중':'기존 기록과 비교 중')+' · '+processed+'/'+targets.length+'건';
          const payload={rows:chunk.map(r=>r.fields)};
          if(importing) payload.clientRequestId=crypto.randomUUID();
          const res=await call(importing?'importDeskCardUsage':'getDeskCardUsageImportPreview',payload);
          if(generation!==epoch || !host.isConnected) return;
          const values=importing?res.outcomes:res.exists;
          if(!res.success||!Array.isArray(values)||values.length!==chunk.length) throw Error('서버 결과를 확인하지 못했습니다.');
          chunk.forEach((r,j)=>{r.status=importing?values[j]:values[j]?'existing':'ready';r.selected=false;});
          processed+=chunk.length;render();
        }
        ui('status').textContent=importing?'선택한 내역을 처리했습니다.':'가져올 행과 금액을 확인하고 선택하세요.';
      } catch(error) {
        if(generation!==epoch || !host.isConnected) return;
        if(importing) targets.slice(processed).forEach(r=>{r.status='failed';});
        ui('status').textContent='처리한 행 '+processed+'건. '+(error.message||'연결을 확인해 주세요.')+' 남은 행은 다시 시도할 수 있습니다.';
      } finally {
        if(epoch===generation && host.isConnected){
          busy=false;render();if(importing) await onSaved();
        }
      }
    }
    ui('file').onchange=async()=>{
      const file=ui('file').files[0],epoch=++generation;
      rows=[];page=0;ui('content').hidden=true;
      if(!file) return;
      try {
        if(file.size>5*1024*1024) throw Error('5MB 이하의 CSV를 선택해 주세요.');
        const text=await file.text();if(epoch!==generation||!host.isConnected)return;
        if(text.includes('\uFFFD')) throw Error('UTF-8 CSV로 내보낸 파일을 선택해 주세요.');
        rows=parse(text); ui('content').hidden=false;render();ui('status').textContent='행별 제외 사유를 확인하세요.';await run('preview');
      } catch(error) { if(epoch===generation && host.isConnected) ui('status').textContent=error.message; }
    };
    ui('all').onchange=()=>{const checked=ui('all').checked;rows.filter(allowed).forEach(r=>{r.selected=checked;});render();};
    ui('save').onclick=()=>run('save');ui('retry').onclick=()=>run('preview');
    ui('prev').onclick=()=>{page--;render();};ui('next').onclick=()=>{page++;render();};
    ui('close').onclick=()=>{host.hidden=true;host.previousElementSibling?.querySelector('[data-sc="import"]')?.focus();};
  }
  window.DeskCardImport={mount};
})();
