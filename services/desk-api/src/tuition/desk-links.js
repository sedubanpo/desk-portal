import {resolveDeskLinks} from './accrual-projection.js';
import {studentName} from './normalizers.js';

export function deskStudentLinks(roster, evidence, monthlyLinks, portalLinks) {
  const key=value=>studentName(value).normalize('NFC');
  const manual=new Map(),conflicts=new Set();
  for(const link of [...monthlyLinks,...portalLinks]){
    const name=key(link.deskName||link.studentName);
    if(!name||!link.studentId)continue;
    if(manual.has(name)&&manual.get(name)!==link.studentId)conflicts.add(name);
    manual.set(name,link.studentId);
  }
  const deskRows=evidence.filter(row=>key(row.studentName)).map(row=>({studentName:key(row.studentName),studentId:row.studentId||''}));
  const visibleNames=new Set([...deskRows.map(r=>r.studentName),...roster.filter(s=>s.active&&!s.isAlias).map(s=>key(s.name))]);
  const {mappings,exceptions}=resolveDeskLinks(roster,[],deskRows,[...manual].map(([deskName,studentId])=>({deskName,studentId})));
  const result=new Map(exceptions.map(e=>[e.deskName,{reason:'학생 연결 확인'}]));
  // A single Intranet amount cannot be allocated across two distinct Desk accounts.
  const used=new Set(deskRows.map(r=>r.studentName)),namesById=new Map();
  for(const {deskName,studentId} of mappings)if(used.has(deskName)){
    const names=namesById.get(studentId)||new Set();names.add(deskName);namesById.set(studentId,names);
  }
  for(const {deskName,studentId} of mappings){
    const others=namesById.get(studentId);
    const ambiguous=conflicts.has(deskName)||(others && (others.size>1||!others.has(deskName)));
    result.set(deskName,ambiguous?{reason:'학생 연결 확인'}:{studentId});
  }
  return Object.fromEntries([...result].filter(([name])=>visibleNames.has(name)));
}
