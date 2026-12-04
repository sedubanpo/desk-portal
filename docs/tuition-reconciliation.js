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
    if(!info || !Number.isFinite(info.incurred))return {reason:info?.reason||'학생 연결 확인'};
    const collected=Number(row.collectedAmount)||0;
    return {...info,owed:info.pending?null:Math.max(0,info.incurred-collected)};
  }
  // A settled balance can agree even when the underlying tuition differs.
  // Do not turn a partial subtotal or an absent data source into an agreement.
  function compare(row,info,kind) {
    const due=kind==='outstanding';
    const desk=Number(due?row.outstandingAmount:row.guideAmount)||0;
    const source=due?info?.owed:info?.incurred;
    if(info?.pending || info?.reason || !Number.isFinite(source))return {state:'unknown',desk,source,delta:null};
    const delta=source-desk;
    return {state:delta===0?'same':'different',desk,source,delta};
  }
  root.TuitionReconciliation={guideInput,figures,compare};
})(globalThis);
