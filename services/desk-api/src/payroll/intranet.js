import { createReadCache } from './read-cache.js';
import { priceCancellationMakeups } from './makeup.js';
import { createHash } from 'node:crypto';
import { parsePayrollRows, parsePayrollMonthName } from './normalizers.js';
import { validSingleIndividual, removeFeeProjection, changed } from './intranet-projection.js';
import { projectMonthlyLessons, readCarriedFees, discountPolicyFor, estimatedCharge, inheritFees, recoverIssueFees } from '../tuition/accrual-projection.js';

export const isIntranetMonth = name => { const m = parsePayrollMonthName(name); return m && m.year * 100 + m.month >= 202609; };
export function payrollMonths(legacy, now = new Date()) {
  const current = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Seoul', year:'numeric', month:'2-digit'}).format(now);
  const months = new Set(legacy.filter(m => !isIntranetMonth(m)));
  for (let y = 2026, m = 9; `${y}-${String(m).padStart(2,'0')}` <= current; m > 11 ? (y++, m=1) : m++) months.add(`${String(y).slice(-2)}-${String(m).padStart(2,'0')}`);
  return [...months].sort((a,b) => { const x=parsePayrollMonthName(a),y=parsePayrollMonthName(b); return (y.year*12+y.month)-(x.year*12+x.month); });
}

// Same precedence as intranet GET /daily, including deletion tombstones.
export function combineLessons(current, past, drafts) {
  const rows = new Map(), publishedAt = new Map();
  // Published deletions remain authoritative even after draft cleanup/re-import.
  const deleted = new Set(current.flatMap(p => (p.publishedDeletedIds || []).map(id => `${p.studentId}|${id}`)));
  for (const p of [...past, ...current]) for (const l of p.lessons || []) rows.set(`${p.studentId}|${l.id}`, {...l,studentId:p.studentId});
  for (const p of current) for (const l of p.lessons || []) publishedAt.set(`${p.studentId}|${l.id}`,p.updatedAt?.toMillis?.() || 0);
  for (const d of drafts) {
    const l=d.lesson; if (!l) continue;
    const key=`${l.studentId}|${l.id}`, old=rows.get(key);
    const newer= !l.deletedAt && old && !changed(old,l) && !['teacher-portal-history','access-history'].includes(l.source) && (publishedAt.get(key)||0)>Date.parse(d.updatedAt);
    rows.set(key,newer?old:l);
  }
  return [...rows.values()].filter(l=>!l.deletedAt && !deleted.has(`${l.studentId}|${l.id}`));
}

// Reuse the intranet reader against a bounded read-only snapshot instead of
// repeating historical queries for every student in the payroll month.
export function snapshotDatabase(collections) {
  const document = row => ({id:row?._documentId, data:()=>row});
  const indexes = new Map();
  const lookup = (name, field, value) => {
    const key = JSON.stringify([name, field]);
    if (!indexes.has(key)) {
      const index = new Map();
      for (const row of collections[name] || []) {
        const value=field.split(".").reduce((item,key)=>item?.[key],row);
        const bucket = index.get(value) || [];
        bucket.push(row);
        index.set(value, bucket);
      }
      indexes.set(key, index);
    }
    return indexes.get(key).get(value) || [];
  };
  const query = (name, selected = null) => ({
    where(field, operator, value) {
      if (operator !== '==') throw new Error('Unsupported payroll snapshot query');
      return query(name, selected === null ? lookup(name, field, value) : selected.filter(row => row[field] === value));
    },
    limit(count) { return query(name, (selected || collections[name] || []).slice(0, count)); },
    async get() { const rows = selected || collections[name] || []; return {size:rows.length, docs:rows.map(document)}; }
  });
  return {
    doc(path) { const [name,id] = path.split('/'); return {get:async()=>document(lookup(name,'_documentId',id)[0])}; },
    collection: name => query(name)
  };
}
function pendingReason(lesson, amount, payValid) {
  const reasons=[];
  if(!payValid)reasons.push('강사 인정시간 미입력 또는 수업시간 초과');
  if(amount===null) {
    if(lesson.scopedFee?.review)reasons.push('약정 적용 범위와 변경된 수업 확인 필요');
    else if(lesson.automaticFeeConflict)reasons.push('적용 가능한 수강료 단가가 서로 다름');
    else if(lesson.billMinutes==null)reasons.push('수강료 청구시간 미입력');
    else if(lesson.rate==null)reasons.push('수업유형·강사·시간이 일치하는 단가 없음 · 인트라넷에서 해당 수업 단가 확인');
    else reasons.push('단가는 있으나 출결·비고 또는 청구 기준 확인 필요');
  }
  return reasons.join(' · ');
}
export function intranetRows(lessons, students, meta) {
  const month=`${meta.year}-${String(meta.month).padStart(2,'0')}`;
  return lessons.filter(l=>l.date?.startsWith(month+'-') && l.kind!=='study').map((l,index)=>{
    const student=students.get(l.studentId) || {};
    const net=estimatedCharge(l), amount=net === null ? null : (l.studentDiscount?.base ?? net), payValid=Number.isInteger(l.payMinutes)&&l.payMinutes>=0&&(l.payMinutes<=l.sourceMinutes||validSingleIndividual(l));
    const absent=l.kind==='absence';
    // A cancellation makeup gets its settlement amount from its original lesson.
    const needsOwnPrice = l.kind !== 'cancelMakeup';
    const pending=!absent && ((needsOwnPrice && amount===null) || !payValid);
    const discount=l.studentDiscount?.percent ?? 0;
    const code={regular:'출석',late:'지각',cancel:'당일취소',absence:'결석예고',absenceMakeup:'결석보강',cancelMakeup:'보강',lateMakeup:'보강',free:'프리'}[l.kind] || l.status;
    const day=Number(l.date.slice(8));
    const source={values:[[student.name||student.studentName||l.studentName||'이름 확인 필요',`${meta.month}/${day}`,l.className,code,'반포',l.teacher,l.start,l.end,l.sourceMinutes/60,l.rateUnit==='perClass'?0:l.rate,amount??0,l.note,discount/100]]};
    const row=parsePayrollRows(source,meta)[0];
    return {...row,singleIndividual:validSingleIndividual(l),lessonKind:l.kind,billingAmount:absent?0:(amount??0),billingHours:l.billMinutes/60,legacyZeroMakeup:l.kind==='cancelMakeup'&&l.source==='access-history'&&l.sourceMinutes===0&&l.payMinutes===0,rateUnit:l.rateUnit || 'perHour',absenceRate:l.absenceRate ?? l.rate,absenceRateUnit:l.absenceRateUnit || l.rateUnit || 'perHour',rowNumber:index+2,rowKey:'intranet:'+createHash('sha256').update(`${l.studentId}|${l.id}`).digest('hex'),source:'intranet',discountReason:l.studentDiscount?.reason || '',studentSpecialRate:!!l.studentDiscount?.special,studentId:l.studentId,lessonId:l.id,hours:l.sourceMinutes/60,payHours:(!absent&&payValid?l.payMinutes:0)/60,sourcePending:pending,sourceRecognized:!absent&&!pending&&l.payMinutes>0,sourcePendingReason:pending?pendingReason(l,amount,payValid):'',amount:absent?0:(amount??0)};
  });
}

// Fee/session evidence is scoped to the normalized student. Partition before
// invoking the shared intranet calculator so each student's pass scans only
// their lessons, rather than every lesson in the academy.
export function projectedPayrollFeeRows(lessons, students, data, month, decisions = {}) {
  const studentIndex=new Map();
  for(const student of students) for(const id of [student.id,student.canonicalId]) if(id&&!studentIndex.has(id)) studentIndex.set(id,student);
  const monthLessons=removeFeeProjection({lessons}).lessons.filter(l=>!l.deletedAt && l.date?.startsWith(month+'-'));
  const groups=new Map();
  monthLessons.forEach((lesson,index)=>{
    const id=studentIndex.get(lesson.studentId)?.id || lesson.studentId;
    if(!groups.has(id)) groups.set(id,[]);
    groups.get(id).push(index);
  });
  const result=new Array(monthLessons.length);
  for(const [id,indices] of groups) {
    const student=studentIndex.get(id);
    const period=data.periods[student?.canonicalId || id] || {assignments:[]};
    const own=indices.map(index=>({...monthLessons[index],studentId:id}));
    const priced=projectMonthlyLessons(own,id,month,period,decisions,!!student?.canonicalId);
    indices.forEach((index,i)=>{result[index]=priced[i];});
  }
  return result;
}

export function createIntranetPayrollReader(db) {
  const pendingReads = new Map();
  // Keys include every freshly read source document. This caches computation,
  // never the database read, including on explicit refresh and finalization.
  const calculations = createReadCache({ttlMs: 30 * 60 * 1000, maxEntries: 4});
  // Consume each complete Firestore query without retaining its document snapshots.
  // A stream error rejects the read before its rows or digest can reach the calculator.
  const load = async name => {
    const rows = [];
    const hash = createHash('sha256');
    for await (const document of db.collection(name).stream()) {
      const row = { ...document.data(), _documentId: document.id };
      rows.push(row);
      hash.update(JSON.stringify(row)).update('\n');
    }
    return { rows, digest: hash.digest('hex') };
  };
  const sharedRead = name => {
    if (!pendingReads.has(name)) {
      pendingReads.set(name, load(name).finally(() => pendingReads.delete(name)));
    }
    return pendingReads.get(name);
  };
  return {async readMonth(name, { forceRefresh = false, tuitionSales = false } = {}) {
    const started=performance.now();
    const read = forceRefresh ? load : sharedRead;
    const meta=parsePayrollMonthName(name), month=`${meta.year}-${String(meta.month).padStart(2,'0')}`;
    const collections = ['intranetStudentPeriods','intranetLegacyPeriods','intranetLessonDrafts','intranetStudentFees','intranetFeeBaselines','intranetIssues','students','intranetStudentDiscounts','intranetLessonSessionDecisions','intranetFeeApplications'];
    if (!tuitionSales) collections.push('intranetMakeupLinks');
    const sources = await Promise.all(collections.map(read));
    const [current,past,drafts,fees,baselines,issues,roster,discounts,sessionDocs,applications,makeupLinks] = sources.map(source => source.rows);
    const readMs=Math.round(performance.now()-started);
    const fingerprint = [month, ...sources.map(source => source.digest)].join('|');
    const calculation=await calculations.read((tuitionSales?'sales:':'payroll:')+fingerprint,async()=>{
    let lessons=tuitionSales?[]:combineLessons(current.filter(p=>p.month===month),past.filter(p=>p.month===month),drafts.filter(d=>d.month===month||d.lesson?.date?.startsWith(month+'-')));
    const feeDatabase=snapshotDatabase({intranetStudentPeriods:current,intranetLessonDrafts:drafts,intranetLegacyPeriods:past,intranetStudentFees:fees,intranetFeeBaselines:baselines,intranetIssues:issues,intranetFeeApplications:applications});
    const periods={};
    const rosterIndex=new Map();
    for(const student of roster) for(const id of [student._documentId,student.canonicalId]) if(id&&!rosterIndex.has(id)) rosterIndex.set(id,student);
    const canonicalId=id=>{const student=rosterIndex.get(id);return student?.canonicalId||student?._documentId||id;};
    const salesProjection=tuitionSales?await import('../tuition/lesson-sales-projection.js'):null;
    const readFees=salesProjection?.readCarriedFees || readCarriedFees;
    const ids=tuitionSales?[...current,...past].filter(p=>p.month===month).map(p=>p.studentId):lessons.map(l=>canonicalId(l.studentId));
    for(const id of new Set(ids)) {
      const saved=fees.find(p=>p.studentId===id&&p.month===month)||{};
      const period=inheritFees(await readFees(feeDatabase,id,month,{...saved,assignments:[...(saved.assignments||[])]}),baselines.find(p=>p._documentId===id),month);
      period.assignments.push(...recoverIssueFees(issues.filter(i=>i.studentId===id).map(i=>({...i,id:i._documentId})),month,period));
      periods[id]={...period,discountPolicy:discountPolicyFor(discounts.find(p=>p._documentId===id),month)};
    }
    const students=roster.map(s=>({...s,id:s._documentId}));
    const decisions=Object.fromEntries((sessionDocs.find(s=>s._documentId===month)?.records||[]).map(r=>[r.key,r.decision]));
    if(tuitionSales) {
      const {studentLessonSales}=await import('../tuition/lesson-sales.js');
      return {teachers:studentLessonSales({month,current,history:past,drafts,periods,decisions,linked:new Set(roster.flatMap(s=>[s._documentId,s.canonicalId]).filter(Boolean))})};
    }
    const project=rows=>projectedPayrollFeeRows(rows,students,{periods},month,decisions);
    const hypothetical=lessons.some(l=>l.kind==='absence') ? project(lessons.map(l=>l.kind==='absence'?{...l,kind:'regular',billMinutes:l.sourceMinutes}:l)) : [];
    const absentRates=new Map(hypothetical.map(l=>[`${l.studentId}|${l.id}`,l]));
    lessons=project(lessons).map(l=>l.kind==='absence'?{...l,absenceRate:absentRates.get(`${l.studentId}|${l.id}`)?.rate,absenceRateUnit:absentRates.get(`${l.studentId}|${l.id}`)?.rateUnit}:l);
    const studentMap=new Map(roster.map(s=>[s._documentId,s]));
    const targets=new Set(lessons.filter(l=>l.kind==='cancelMakeup').map(l=>l.studentId));
    const allLessons=combineLessons(current,past,drafts);
    const links=makeupLinks.flatMap(d=>(d.links||[]).map(l=>({...l,studentId:d.studentId})));
    // For advance makeups spanning two months, price only the original selected by staff.
    // It is evidence for the transfer, never a student charge in the makeup month.
    const lessonKey=(studentId,lessonId)=>JSON.stringify([studentId,lessonId]);
    const makeupIds=new Set(lessons.filter(l=>l.kind==='cancelMakeup').map(l=>lessonKey(l.studentId,l.id)));
    const linkedOriginals=new Set(links.filter(l=>!l.automatic && makeupIds.has(lessonKey(l.studentId,l.makeupId))).map(l=>lessonKey(l.studentId,l.originalId)));
    const evidence=allLessons.filter(l=>targets.has(l.studentId) && typeof l.date === 'string' && (
      (l.date<month+'-01' && ['cancel','cancelMakeup'].includes(l.kind)) ||
      (l.date.slice(0,7)>month && l.kind==='cancel' && linkedOriginals.has(lessonKey(l.studentId,l.id)))
    ));
    const outsideRows=[];
    for(const evidenceMonth of new Set(evidence.map(l=>l.date.slice(0,7)))) {
      const selected=evidence.filter(l=>l.date.startsWith(evidenceMonth));
      const studentIds=new Set(selected.map(l=>l.studentId));
      const evidencePeriods={};
      for(const id of new Set(selected.map(l=>canonicalId(l.studentId)))) {
        const saved=fees.find(p=>p.studentId===id&&p.month===evidenceMonth)||{};
        const period=inheritFees(await readCarriedFees(feeDatabase,id,evidenceMonth,{...saved,assignments:[...(saved.assignments||[])]}),baselines.find(p=>p._documentId===id),evidenceMonth);
        evidencePeriods[id]={...period,discountPolicy:discountPolicyFor(discounts.find(p=>p._documentId===id),evidenceMonth)};
      }
      const future=evidenceMonth>month;
      const context=future?allLessons.filter(l=>studentIds.has(l.studentId) && l.date?.startsWith(evidenceMonth)):selected;
      const choices=future?Object.fromEntries((sessionDocs.find(d=>d._documentId===evidenceMonth)?.records||[]).map(r=>[r.key,r.decision])):{};
      const projected=projectedPayrollFeeRows(context,students,{periods:evidencePeriods},evidenceMonth,choices);
      const evidenceRows=intranetRows(projected,studentMap,parsePayrollMonthName(evidenceMonth.slice(2)));
      outsideRows.push(...(future?evidenceRows.filter(r=>r.lessonKind==='cancel' && linkedOriginals.has(lessonKey(r.studentId,r.lessonId))):evidenceRows));
    }
    const firstDates=new Map();
    for(const lesson of allLessons){
      if(!lesson.teacher||!/^\d{4}-\d{2}-\d{2}$/.test(lesson.date)||!(lesson.payMinutes>0)||['absence','cancel','study'].includes(lesson.kind))continue;
      if(!firstDates.has(lesson.teacher)||lesson.date<firstDates.get(lesson.teacher))firstDates.set(lesson.teacher,lesson.date);
    }
    const currentRows=intranetRows(lessons,studentMap,meta).map(row=>({...row,firstRecordedWorkDate:firstDates.get(row.teacher)||''}));
    const rows=priceCancellationMakeups(currentRows,[...outsideRows,...currentRows],links);
    const version=createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    return {rows,version};
    });
    if(tuitionSales) return calculation.value;
    const {rows,version}=calculation.value;
    const timings={calculationCacheHit:calculation.hit,readMs,calculationMs:Math.round(performance.now()-started-readMs),totalMs:Math.round(performance.now()-started)};
    console.info(JSON.stringify({event:'payroll-source-timing',month,rows:rows.length,...timings}));
    return {rows,version,timings};
  }};
}
