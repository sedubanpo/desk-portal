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
  root.TuitionReconciliation={guideInput,figures};
})(globalThis);
