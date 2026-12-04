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
  root.TuitionReconciliation={guideInput,figures,compare};
})(globalThis);
