// Shared by the contact preview and the student ledger. Amounts are KRW.
(function(root) {
  function guideInput(mode,raw,base) {
    const previous=Number(base)||0, add=mode==='add', digits=String(raw??'').trim(), value=Number(digits);
    const valid=/^\d+$/.test(digits)&&Number.isSafeInteger(value)&&value>=(add?1:0);
    const total=add?previous+value:value;
    return {valid:valid&&Number.isSafeInteger(total),previous,value,total,add};
  }
  function figures(row,entry,month) {
    if(!entry||entry.month!==month||entry.status==='loading')return {reason:'조회 중'};
    if(entry.status==='error')return {reason:'조회 실패'};
    const key=String(row.studentName||'').trim().normalize('NFC');
    const info=Object.hasOwn(entry.byName,key)?entry.byName[key]:null;
    if(!info || !Number.isFinite(info.incurred))return {...info,reason:info?.reason||'학생 연결 확인'};
    const collected=Number(row.collectedAmount)||0;
    const known=Number.isFinite(info.opening);
    // Desk's notice already includes any carry. Apply the signed opening only to Intranet charges.
    // Keep credit through the payment/refund calculation; only a payable amount is floored at zero.
    const lessons=Number.isFinite(info.incurredExact)?info.incurredExact:info.incurred;
    const base=known && !info.pending && !info.reason ? Math.round((info.opening+lessons)*100)/100 : null;
    const balance=base==null?null:Math.round(base-collected);
    return {...info,openingReason:known?'':info.openingReason||'전월 잔액 확인',
      charge:base==null?null:Math.max(0,Math.round(base)),balance,owed:balance==null?null:Math.max(0,balance)};
  }
  // A settled balance can agree even when the underlying tuition differs.
  // Do not turn a partial subtotal or an absent data source into an agreement.
  function compare(row,info,kind) {
    const due=kind==='outstanding';
    const desk=Number(due?row.outstandingAmount:row.guideAmount)||0;
    const source=due?info?.owed:info?.charge;
    if(info?.pending || info?.reason || !Number.isFinite(source))return {state:'unknown',desk,source,delta:null};
    const delta=source-desk;
    return {state:delta===0?'same':'different',desk,source,delta};
  }
  // Memory only. Keep pending reads separate so rapidly revisiting a month shares the same request.
  function monthCache(now=Date.now) {
    const pending=new Map(), ready=new Map();
    let scope;
    function clear() { pending.clear(); ready.clear(); scope=undefined; }
    function get({account,day,month,force=false,load}) {
      const nextScope=JSON.stringify([account,day]);
      if(scope!==nextScope){clear();scope=nextScope;}
      const flight=pending.get(month);
      if(flight && (!force || flight.forced)) return flight;
      const hit=ready.get(month);
      if(!force && hit && now()<hit.expires) {
        ready.delete(month);ready.set(month,hit);
        return hit;
      }
      ready.delete(month);
      const entry={month,status:'loading',byName:{},forced:force};
      pending.set(month,entry);
      entry.promise=Promise.resolve().then(load).then(data=>{
        if(!data?.success || data.monthName!==month || !data.byName || data.through!==day) throw Error('발생액 조회 실패');
        entry.status='ready';entry.byName=data.byName;entry.through=data.through;
        const computed=Date.parse(data.computedAt);
        entry.expires=Math.min(now(),Number.isFinite(computed)?computed:now())+120000;
        if(pending.get(month)!==entry) return;
        ready.set(month,entry);
        if(ready.size>4)ready.delete(ready.keys().next().value);
      }).catch(()=>{entry.status='error';}).finally(()=>{
        if(pending.get(month)===entry)pending.delete(month);
      });
      return entry;
    }
    return {get,clear};
  }
  root.TuitionReconciliation={guideInput,figures,compare,monthCache};
})(globalThis);
