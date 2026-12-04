// The student/month charge follows Intranet's saved lessons, fee history and discount rules.
// This reader has no writes. Future lessons never enlarge today's unpaid amount.
import {createReadCache} from '../payroll/read-cache.js';
import {isActiveStudent} from './handlers.js';
import {monthName,snapshotId,studentName} from './normalizers.js';
import {savedBillingLessons,projectMonthlyLessons,estimatedCharge,readCarriedFees,inheritFees,
  recoverIssueFees,discountPolicyFor,reviewFeeInputs,resolveDeskLinks,billingModelVersion} from './accrual-projection.js';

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
  return {incurred:Math.round(incurred),pending,scheduled:Math.round(scheduled),scheduledCount,scheduledPending};
}
function bounded(snapshot,limit=5000) {
  if(snapshot.size>limit)throw Error('인트라넷 조회 한도를 초과했습니다.');
  return snapshot.docs;
}
const issueLimit=1000;
async function readCharges(db,ids,month,through,decisions) {
  const charges=new Map();
  // Price at most 20 students' histories at once; reuse batched evidence for every fee lookup.
  for(let start=0;start<ids.length;start+=20){
    const chunk=ids.slice(start,start+20);
    const fetchDocs=collection=>db.getAll(...chunk.map(id=>db.collection(collection).doc(id)));
    const [baselineDocs,discountDocs,issueSource]=await Promise.all([fetchDocs('intranetFeeBaselines'),fetchDocs('intranetStudentDiscounts'),
      db.collection('intranetIssues').where('studentId','in',chunk).limit(issueLimit*chunk.length+1).get()]);
    const inputs={baselines:{docs:baselineDocs.filter(d=>d.exists)},issues:{docs:bounded(issueSource,issueLimit*chunk.length)}};
    const histories=await reviewFeeInputs(db,chunk,inputs);
    const discounts=new Map(discountDocs.map(doc=>[doc.id,doc.data()]));
    for(const id of chunk) {
      const loaded=histories.get(id);
      const periodFor=snap=>snap.docs.find(doc=>doc.data().month===month)?.data();
      const current=periodFor(loaded.current),legacy=periodFor(loaded.legacy);
      const drafts=loaded.draftSnapshot.docs.map(doc=>doc.data()).filter(d=>d.lesson?.date?.slice(0,7)===month);
      if(!current&&!legacy&&!drafts.length)continue;
      try {
        const rows=savedBillingLessons(current,legacy,drafts,id,month).sort((a,b)=>a.id.localeCompare(b.id));
        const fees=await readCarriedFees(db,id,month,periodFor(loaded.past)||{assignments:[],merges:[]},undefined,loaded);
        const period=inheritFees(fees,loaded.baseline.data(),month);
        period.assignments.push(...recoverIssueFees(loaded.issues.docs.map(d=>({...d.data(),id:d.id})),month,period));
        period.discountPolicy=discountPolicyFor(discounts.get(id),month);
        charges.set(id,chargeSummary(projectMonthlyLessons(rows,id,month,period,decisions,true),month,through));
      } catch(error) {
        // An invalid student's source should withhold only that student's figure.
        if(![409,413].includes(error.status))throw error;
        charges.set(id,{reason:'수업·단가 확인 필요'});
      }
    }
  }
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
export function createAccrualReader(db,{now=()=>new Date()}={}) {
  const cache=createReadCache({ttlMs:2*60*1000,maxEntries:4}), inflight=new Map();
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
        db.collection('students').select('name','studentName','mergedInto','isAlias','status','identityStatus','registrationStatus','enrollmentStatus','active','isActive').limit(5001).get(),
        db.doc('intranetLessonSessionDecisions/'+month).get(),db.doc('tuitionMonthSnapshots/'+snapshotId(monthKey)).get(),
        db.collection('intranetDeskStudentMappings').where('month','==',month).select('studentId','deskName').limit(5001).get(),
        db.collection('tuitionIdentityLinks').select('studentName','studentId').limit(5001).get()
      ]);
      const roster=bounded(rosterSnap).map(doc=>{const s=doc.data();return {id:doc.id,name:studentName(s.name||s.studentName),active:isActiveStudent(s),isAlias:!!(s.mergedInto||s.isAlias||s.status==='MERGED'||s.identityStatus==='ALIAS')};});
      const validIds=new Set(roster.filter(s=>!s.isAlias&&s.name).map(s=>s.id));
      const ids=[...new Set([...bounded(current),...bounded(legacy),...bounded(drafts)].map(d=>d.data().studentId||d.data().lesson?.studentId).filter(id=>validIds.has(id)))];
      const decisions=Object.fromEntries((session.data()?.records||[]).map(r=>[r.key,r.decision]));
      const charges=await readCharges(db,ids,month,through,decisions);
      const summary=snapshot.data()||{};
      const byName=chargesByDeskName(roster,[...(summary.rows||[]),...(summary.payments||[])],bounded(monthly).map(d=>d.data()),bounded(portal).map(d=>d.data()),charges);
      return {success:true,monthName:monthKey,through,computedAt:now().toISOString(),modelVersion:billingModelVersion,byName};
    },{forceRefresh:forceRefresh===true}).then(result=>result.value);
    inflight.set(key,task);
    try{return await task;}finally{inflight.delete(key);}
  };
}
