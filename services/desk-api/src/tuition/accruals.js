import {siblingIdsForDocuments} from './student-siblings.js';
// The student/month charge follows Intranet's saved lessons, fee history and discount rules.
// This reader has no writes. Future lessons never enlarge today's unpaid amount.
import {createReadCache} from '../payroll/read-cache.js';
import {isActiveStudent} from './handlers.js';
import {monthName,snapshotId,studentName} from './normalizers.js';
import {openingMonths,studentOpening} from './accrual-opening.js';
import {savedBillingLessons,projectMonthlyLessons,estimatedCharge,readCarriedFees,inheritFees,
  recoverIssueFees,discountPolicyFor,reviewFeeInputs,resolveDeskLinks,projectBalanceMonth,billingModelVersion} from './accrual-projection.js';

const dayInSeoul=date=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
export function chargeSummary(lessons,month,through) {
  let incurred=0,pending=0,scheduled=0,scheduledCount=0,scheduledPending=0;
  for(const lesson of lessons) {
    if(lesson.deletedAt || lesson.date?.slice(0,7)!==month)continue;
    const amount=estimatedCharge(lesson);
    if(lesson.date>through){scheduledCount++;if(Number.isFinite(amount))scheduled+=amount;else scheduledPending++;}
    else if(Number.isFinite(amount))incurred+=amount;
    else pending++;
  }
  const raw=Math.round(incurred*100)/100;
  return {incurred:Math.round(raw),...(!Number.isInteger(raw)?{incurredExact:raw}:{}),pending,scheduled:Math.round(scheduled),scheduledCount,scheduledPending};
}
function bounded(snapshot,limit=5000) {
  if(snapshot.size>limit)throw Error('인트라넷 조회 한도를 초과했습니다.');
  return snapshot.docs;
}
const issueLimit=1000;
// Share the limit across month requests on this instance. History documents can be large.
function historyQueue() {
  let active=0;
  const waiting=[];
  return async function run(work) {
    if(active>=2) await new Promise(resolve=>waiting.push(resolve));
    else active++;
    try { return await work(); }
    finally { if(waiting.length) waiting.shift()(); else active--; }
  };
}
function byMonth(snapshot) {
  const result=new Map();
  for(const doc of snapshot.docs) {
    const data=doc.data();
    if(!result.has(data.month)) result.set(data.month,data);
  }
  return result;
}
async function readCharges(db,ids,month,through,decisions,roster,runHistory) {
  const charges=new Map();
  const readPrior=openingMonths(db,roster);
  const people=new Map(roster.map(person=>[person.id,person]));
  async function priceChunk(chunk) {
    const fetchDocs=collection=>db.getAll(...chunk.map(id=>db.collection(collection).doc(id)));
    const [baselineDocs,discountDocs,financialDocs,issueSource]=await Promise.all([fetchDocs('intranetFeeBaselines'),fetchDocs('intranetStudentDiscounts'),fetchDocs('intranetFinancials'),
      db.collection('intranetIssues').where('studentId','in',chunk).limit(issueLimit*chunk.length+1).get()]);
    const inputs={baselines:{docs:baselineDocs.filter(d=>d.exists)},issues:{docs:bounded(issueSource,issueLimit*chunk.length)}};
    // The ledger caches the finished month. Read the query snapshots directly so a cold
    // request does not also serialize and deep-copy entire histories into the review UI cache.
    const histories=await reviewFeeInputs(db,chunk,inputs,{}, {get:query=>query.get()});
    const discounts=new Map(discountDocs.map(doc=>[doc.id,doc.data()]));
    const financials=new Map(financialDocs.map(doc=>[doc.id,doc.data()]));
    for(const id of chunk) {
      const loaded=histories.get(id);
      const currentByMonth=byMonth(loaded.current),legacyByMonth=byMonth(loaded.legacy),feesByMonth=byMonth(loaded.past);
      const draftsByMonth=new Map();
      for(const doc of loaded.draftSnapshot.docs){
        const draft=doc.data(),m=draft.lesson?.date?.slice(0,7);
        if(!draftsByMonth.has(m)) draftsByMonth.set(m,[]);
        draftsByMonth.get(m).push(draft);
      }
      const issues=loaded.issues.docs.map(d=>({...d.data(),id:d.id}));
      // Reuse the same fetched price/lesson inputs for this month and the historical ledger.
      async function forMonth(m) {
        const current=currentByMonth.get(m),legacy=legacyByMonth.get(m);
        const drafts=draftsByMonth.get(m)||[];
        if (!current&&!legacy&&!drafts.length) return {rows:[],period:{assignments:[],merges:[]},hasSource:false};
        for(const data of [current,legacy]) if(data){
          if ((data.studentId&&data.studentId!==id)||(data.lessons||[]).some(l=>l.studentId&&l.studentId!==id)) throw Object.assign(Error('수업 학생 연결 확인'),{status:409});
          if ((data.lessons||[]).length>1000) throw Object.assign(Error('학생 월 수업 조회 한도 초과'),{status:413});
        }
        const rows=savedBillingLessons(current,legacy,drafts,id,m).sort((a,b)=>a.id.localeCompare(b.id));
        const fees=await readCarriedFees(db,id,m,feesByMonth.get(m)||{assignments:[],merges:[]},undefined,loaded);
        const period=inheritFees(fees,loaded.baseline.data(),m);
        period.assignments.push(...recoverIssueFees(issues,m,period));
        period.discountPolicy=discountPolicyFor(discounts.get(id),m);
        return {rows,period,hasSource:true};
      }
      const person=people.get(id);
      const opening=await studentOpening(id,month,financials.get(id),async m=>{
        const [{rows,period},context]=await Promise.all([forMonth(m),readPrior(m)]);
        return projectBalanceMonth(person,m,rows,period,context.decisions,context.desk);
      });
      try {
        const {rows,period,hasSource}=await forMonth(month);
        if (!hasSource && !Number(opening.opening)) {charges.set(id,{reason:'수업 자료 없음',...opening});continue;}
        charges.set(id,{...chargeSummary(projectMonthlyLessons(rows,id,month,period,decisions,true),month,through),...opening,...(!hasSource?{noCurrentLessons:true}:{})});
      } catch(error) {
        // An invalid student's source should withhold only that student's figure.
        if(![409,413].includes(error.status))throw error;
        charges.set(id,{reason:'수업·단가 확인 필요',...opening});
      }
    }
  }
  let cursor=0, stopped=false;
  async function worker() {
    while(!stopped && cursor<ids.length) {
      const start=cursor; cursor+=20;
      try { await runHistory(()=>!stopped && priceChunk(ids.slice(start,start+20))); }
      catch(error) { stopped=true; throw error; }
    }
  }
  await Promise.all([worker(),worker()]);
  return charges;
}
export function chargesByDeskName(roster, evidence, monthlyLinks, portalLinks,charges) {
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
    result.set(deskName,ambiguous?{reason:'학생 연결 확인'}:(charges.get(studentId)||{reason:'수업 자료 없음'}));
  }
  return Object.fromEntries([...result].filter(([name])=>visibleNames.has(name)));
}
export function createAccrualReader(db,{now=()=>new Date(),includeIdentity=false}={}) {
  const cache=createReadCache({ttlMs:2*60*1000,maxEntries:4}), inflight=new Map(),runHistory=historyQueue();
  return async function getTuitionAccruals({monthName:input,forceRefresh=false}={}){
    const monthKey=monthName(input);
    if(!/^\d{2}-\d{2}s$/.test(monthKey))return {success:false,message:'정산 월을 확인해 주세요.'};
    const month='20'+monthKey.slice(0,5),through=dayInSeoul(now());
    const key=month+'|'+through;
    if(inflight.has(key))return inflight.get(key);
    const task=cache.read(key,async()=>{
      const inMonth=(collection,field)=>db.collection(collection).where('month','==',month).select(field).limit(5001).get();
      const [current,legacy,drafts,rosterSnap,session,snapshot,monthly,portal]=await Promise.all([
        inMonth('intranetStudentPeriods','studentId'),inMonth('intranetLegacyPeriods','studentId'),inMonth('intranetLessonDrafts','lesson.studentId'),
        db.collection('students').select('name','studentName','mergedInto','isAlias','status','identityStatus','registrationStatus','enrollmentStatus','active','isActive',...(includeIdentity?['motherContact','motherPhone','fatherContact','fatherPhone','canonicalStudentId','campusId','school','grade']:[])).limit(5001).get(),
        db.doc('intranetLessonSessionDecisions/'+month).get(),db.doc('tuitionMonthSnapshots/'+snapshotId(monthKey)).get(),
        db.collection('intranetDeskStudentMappings').where('month','==',month).select('studentId','deskName').limit(5001).get(),
        db.collection('tuitionIdentityLinks').select('studentName','studentId').limit(5001).get()
      ]);
      const roster=bounded(rosterSnap).map(doc=>{const s=doc.data();return {id:doc.id,name:studentName(s.name||s.studentName),active:isActiveStudent(s),isAlias:!!(s.mergedInto||s.isAlias||s.status==='MERGED'||s.identityStatus==='ALIAS')};});
      const validIds=new Set(roster.filter(s=>!s.isAlias&&s.name).map(s=>s.id));
      const ids=[...new Set([...bounded(current),...bounded(legacy),...bounded(drafts)].map(d=>d.data().studentId||d.data().lesson?.studentId).filter(id=>validIds.has(id)))];
      const decisions=Object.fromEntries((session.data()?.records||[]).map(r=>[r.key,r.decision]));
      const summary=snapshot.data()||{};
      const evidence=[...(summary.rows||[]),...(summary.payments||[])], monthLinks=bounded(monthly).map(d=>d.data()),portalLinks=bounded(portal).map(d=>d.data());
      // A student with a carried balance can have no lesson document in the selected month.
      const deskNames=new Set(evidence.map(r=>studentName(r.studentName).normalize('NFC')));
      const eligible=new Set([...ids,...roster.filter(s=>s.active||deskNames.has(s.name.normalize('NFC'))).map(s=>s.id),
        ...[...monthLinks,...portalLinks].filter(l=>deskNames.has(studentName(l.deskName||l.studentName).normalize('NFC'))).map(l=>l.studentId),
        ...evidence.map(e=>e.studentId)]);
      const charges=await readCharges(db,[...eligible].filter(id=>validIds.has(id)),month,through,decisions,roster,runHistory);
      if (includeIdentity) {
        const siblings = siblingIdsForDocuments(rosterSnap.docs);
        for (const doc of rosterSnap.docs) {
          const charge = charges.get(doc.id), student = doc.data();
          if (!charge || (student.campusId && student.campusId !== 'banpo')) continue;
          charges.set(doc.id, {...charge, studentId:doc.id, siblingIds:[...(siblings.get(doc.id)||[])],
            school:String(student.school||''), grade:String(student.grade||'')});
        }
      }
      const byName=chargesByDeskName(roster,evidence,monthLinks,portalLinks,charges);
      return {success:true,monthName:monthKey,through,computedAt:now().toISOString(),modelVersion:billingModelVersion,byName};
    },{forceRefresh:forceRefresh===true}).then(result=>result.value);
    inflight.set(key,task);
    try{return await task;}finally{inflight.delete(key);}
  };
}
