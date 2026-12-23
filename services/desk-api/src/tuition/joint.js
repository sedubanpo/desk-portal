import {createHash} from 'node:crypto';
import {monthName, studentName, snapshotId, formatInputAt, paymentId, paidDateKey, payment, text} from './normalizers.js';

const reject = message => { throw Error(message); };
const methods = ['현장카드','현금','계좌이체','서울페이','기타'];
const approval = value => text(value).replace(/[\s-]/g,'').toUpperCase();
const snapshotKey = month => 'tuitionMonthSnapshots/' + snapshotId(month);
const digestOf = plan => createHash('sha256').update(JSON.stringify(plan)).digest('hex');

function received(snapshot, name) {
  if (!snapshot?.success || !Array.isArray(snapshot.rows)) reject('월별 수납 내역을 새로고침해 주세요.');
  const rows = snapshot.rows.filter(row => studentName(row.studentName) === name);
  if (rows.length > 1 || (rows.length && !Number.isSafeInteger(rows[0].collectedAmount))) return null;
  return rows[0]?.collectedAmount ?? 0;
}

// Use the same opening + accrued lessons - posted receipts basis as reconciliation.
// Only the relationship to the initiating account leaves this module, never contact details.
function candidates(snapshot, byName, primary) {
  const first = byName[primary];
  const people = [];
  for (const [name, row] of Object.entries(byName)) {
    const incurred = row.incurredExact ?? row.incurred;
    const collected = received(snapshot, name);
    if (!row.studentId || row.reason || row.pending || !Number.isFinite(row.opening) ||
        !Number.isFinite(incurred) || collected == null) continue;
    const charge = Math.round((row.opening + incurred) * 100) / 100;
    const balance = Math.round(charge - collected);
    if (!Number.isSafeInteger(balance) || Math.abs(balance)>1e11) continue;
    people.push({name, id:row.studentId, school:row.school || '', grade:row.grade || '',
      related:!!first?.siblingIds?.includes(row.studentId), incurred, charge, collected, balance, due:Math.max(0,balance)});
  }
  if (!people.some(p => p.name === primary)) reject('기준 학생의 연결, 수업 단가 또는 전월 잔액을 확인해 주세요.');
  return people;
}

// Largest remainders in whole won. Tie breaks must not depend on who opened the form.
function apportion(total, weights, people) {
  const sum = BigInt(weights.reduce((a,b)=>a+b,0));
  if (!sum) return weights.map(()=>0);
  const products = weights.map(w => BigInt(w)*BigInt(total));
  const amounts = products.map(v => Number(v/sum));
  const order = products.map((v,i)=>({i,remainder:v%sum})).sort((a,b)=>Number(b.remainder-a.remainder) ||
    (people[a.i].id<people[b.i].id ? -1 : 1));
  const spare = total-amounts.reduce((a,b)=>a+b,0);
  for (const {i} of order.slice(0,spare)) amounts[i]++;
  return amounts;
}

export function jointPlan(input, month, options) {
  const {paidAt,business,students,lines} = input;
  if (!/^20\d\d-\d\d-\d\d$/.test(paidAt) || !Number.isFinite(Date.parse(paidAt)) ||
      new Date(paidAt).toISOString().slice(0,10)!==paidAt) reject('납부일을 확인해 주세요.');
  if (!['반포','반포2관','세곡','압구정','대치'].includes(business)) reject('사업자를 선택해 주세요.');
  if (!Array.isArray(students) || students.length<2 || students.length>6 ||
      students[0]?.name!==studentName(input.studentName) || new Set(students.map(s=>s?.id)).size!==students.length)
    reject('서로 다른 학생 2~6명을 선택해 주세요.');
  const people = students.map(s => {
    const match = options.find(p => p.id===s?.id && p.name===s?.name);
    if (!match) reject('학생 연결이나 발생 금액이 변경되었습니다. 다시 조회해 주세요.');
    if (s.automatic && !match.related) reject('보호자 연락처가 변경되었습니다. 함께 납부할 학생을 다시 확인해 주세요.');
    const {name,id,incurred,charge,collected,balance,due} = match;
    return {name,id,incurred,charge,collected,balance,due};
  });
  if (!Array.isArray(lines) || lines.length<1 || lines.length>10) reject('결제는 1~10건까지 입력할 수 있습니다.');
  const approvals = new Set();
  const tenders = lines.map(({paymentType,amount,approvalNo,cardCompany})=>{
    if (!methods.includes(paymentType) || !Number.isSafeInteger(amount) || amount<=0 || amount>1e10)
      reject('결제 수단과 원 단위 금액을 확인해 주세요.');
    const card = paymentType==='현장카드';
    const code = card ? text(approvalNo,60) : '';
    if (code && approvals.has(approval(code))) reject('같은 승인번호가 두 번 입력되었습니다.');
    if (code) approvals.add(approval(code));
    return {paymentType,amount,approvalNo:code,cardCompany:card?text(cardCompany,60):''};
  });
  const total = tenders.reduce((a,b)=>a+b.amount,0);
  const due = people.reduce((a,p)=>a+p.due,0);
  const excess = Math.max(0,total-due);
  // Settle outstanding balances first. Only this month's actual lessons determine
  // each student's share of new credit. Preserve hundredths of a won for weights.
  const fees = people.map(p=>Math.max(0, Math.round(p.incurred*100)));
  if (fees.some(fee=>!Number.isSafeInteger(fee))) reject('해당 월의 실제 수업료를 확인해 주세요.');
  if (excess && !fees.some(Boolean))
    reject('선택한 학생의 해당 월 수업료가 모두 0원이어서 초과분을 나눌 수 없습니다. 귀속 월과 결제액을 확인해 주세요.');
  const shares = apportion(Math.min(total,due),people.map(p=>p.due),people);
  const extra = apportion(excess,fees,people);
  people.forEach((p,i)=>{
    p.applied = shares[i];
    p.carry = extra[i];
    p.amount = p.applied+p.carry;
    p.balanceAfter = p.balance-p.amount;
  });
  // Each physical tender remains identifiable even if split across two or more accounts.
  const left = people.map(p=>p.amount);
  for (const line of tenders) {
    let remaining = line.amount;
    line.parts = left.map((amount,i)=>{
      const part = Math.min(amount,remaining);
      left[i]-=part;
      remaining-=part;
      return part;
    });
    if (remaining) reject('결제 합계와 배분액을 확인해 주세요.');
  }
  return {month,paidAt,business,people,lines:tenders,total,due,excess,credit:excess?'monthly-incurred':'',note:text(input.note,300)};
}

function checkDuplicates(plan, documents) {
  const previous = documents.__groups.filter(g=>g.plan.people.some(p=>plan.people.some(q=>q.id===p.id)));
  const existing = [...documents.__studentPayments,...documents.__approvalPayments].filter(p=>p.amount<0 && paidDateKey(p)===plan.paidAt);
  for (const line of plan.lines) {
    const match = p => (line.approvalNo && approval(p.approvalNo)===approval(line.approvalNo)) ||
      (p.paymentType===line.paymentType && Math.abs(p.amount)===line.amount && !(line.approvalNo && p.approvalNo));
    if (previous.some(g=>g.plan.lines.some(match)) || existing.some(match))
      reject('납부일과 결제 내역이 같은 수납이 있습니다. 기존 원장을 확인해 주세요.');
  }
}

export function createJointHandlers({store,readJointAccruals,planPayment,nowDate,nowIso,timeZone}) {
  async function load(input, forceRefresh=false) {
    const month = monthName(input.monthName), primary = studentName(input.studentName);
    if (!month || !primary) reject('귀속 월과 기준 학생을 확인해 주세요.');
    const source = await readJointAccruals({monthName:month,forceRefresh});
    if (!source?.success || source.monthName!==month) reject('인트라넷 발생액 조회에 실패했습니다.');
    return {success:true,month,people:candidates(await store.get(snapshotKey(month)), source.byName, primary)};
  }
  async function preview(input, fresh) {
    const {month,people} = await load(input,fresh);
    const plan = jointPlan(input,month,people);
    return {success:true,plan,digest:digestOf(plan)};
  }
  return {
    getTuitionJointOptions: input => load(input),
    previewTuitionJointPayment: input => preview(input,false),
    async appendTuitionJointPayment(input,identity={}) {
      const id = input.clientRequestId;
      if (!/^[a-f0-9]{32}$/.test(id) || !/^[a-f0-9]{64}$/.test(input.digest)) reject('배분표를 먼저 확인해 주세요.');
      const key = 'tuitionJointPayments/'+id;
      const replay = group => {
        if (group.digest!==input.digest) reject('다른 수납에 사용된 요청입니다.');
        return {success:true,duplicate:true,groupId:id};
      };
      const saved = await store.get(key);
      if (saved) return replay(saved);
      const {plan,digest} = await preview(input,true);
      if (digest!==input.digest) reject('발생액 또는 수납 내역이 바뀌었습니다. 다시 조회하고 배분표를 확인해 주세요.');
      const {month,paidAt,business,people,lines} = plan;
      const date = nowDate(), ops = [];
      lines.forEach(({paymentType,approvalNo,cardCompany,amount,parts},i)=>parts.forEach((part,j)=>{
        if (!part) return;
        const requestId = 'joint_'+id+'_'+(i+1)+'_'+(j+1);
        const issueMemo = '[공동수납 #'+id.slice(0,8)+' '+(i+1)+'/'+lines.length+'] '+paymentType+' '+amount.toLocaleString('ko-KR')+'원 중 '+part.toLocaleString('ko-KR')+'원'+(plan.note?' · '+plan.note:'');
        const record = payment({requestId,studentName:people[j].name,amount:-part,paidAt,business,paymentType,approvalNo,
          cardCompany,issueMemo,dueDate:month.slice(0,5)+'-01',inputAt:formatInputAt(date,timeZone),originMonth:month,
          sourceMonth:month,sourceDueMonth:month,source:'desk_portal'});
        ops.push({...planPayment({action:'append',month,record,requestId,identity,nowDate,nowIso}),
          path:'tuitionPayments/'+paymentId(record),studentId:people[j].id,line:i+1});
      }));
      const queries = [{key:'__groups',collection:'tuitionJointPayments',field:'paidAt',value:paidAt}];
      const queryAll = (field,values)=>values.map((value,i)=>{
        const key = '__'+field+i;
        queries.push({key,collection:'tuitionPayments',field,value});
        return key;
      });
      const names = queryAll('studentName',people.map(p=>p.name));
      const approvals = queryAll('approvalNo',lines.map(l=>l.approvalNo).filter(Boolean));
      return store.transaction([key,...ops.flatMap(op=>op.keys)], docs=>{
        if (docs[key]) return {result:replay(docs[key])};
        docs.__studentPayments = names.flatMap(k=>docs[k]);
        docs.__approvalPayments = approvals.flatMap(k=>docs[k]);
        checkDuplicates(plan,docs);
        if (people.some(p=>received(docs[snapshotKey(month)],p.name)!==p.collected))
          reject('다른 수납이 반영되었습니다. 배분표를 다시 확인해 주세요.');
        const writes = {[key]:{plan,digest,paidAt,createdAt:date.toISOString(),actorUid:text(identity.uid),actorName:text(identity.name)}};
        const deletes = new Set();
        for (const op of ops) {
          const change = op.mutate(docs);
          if (!change.result?.success || change.result.duplicate) reject('이미 입력된 수납입니다. 기존 원장을 확인해 주세요.');
          Object.assign(change.writes[op.path],{studentId:op.studentId,jointPaymentId:id,jointLine:op.line,enteredBy:text(identity.name)});
          for (const k of change.deletes) { deletes.add(k); delete writes[k]; docs[k]=null; }
          Object.assign(writes,change.writes);
          Object.assign(docs,change.writes);
        }
        return {writes,deletes:[...deletes].filter(k=>!writes[k]),result:{success:true,groupId:id}};
      }, queries);
    }
  };
}
