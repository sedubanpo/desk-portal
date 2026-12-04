import {balanceHistoryStart, historyMonths, resolveBalanceOpening, readMonthlyDesk} from './accrual-projection.js';

// Each monthly receipt ledger and decision set is read once per request and never written.
export function openingMonths(db, roster) {
  const months = new Map();
  return month => {
    if (!months.has(month)) months.set(month, Promise.all([
      readMonthlyDesk(db,month,roster), db.doc('intranetLessonSessionDecisions/'+month).get()
    ]).then(([desk,doc]) => ({desk, decisions:Object.fromEntries((doc.data()?.records||[]).map(r=>[r.key,r.decision]))})));
    return months.get(month);
  };
}

const valid = amount => Number.isFinite(amount) && Math.abs(amount)<=1e10;
const unknown = reason => ({opening:null,openingSource:'unknown',openingReason:reason});

export async function studentOpening(id,month,financial,projectPrior) {
  if (financial?.studentId && financial.studentId!==id) return unknown('전월 잔액의 학생 연결 확인');
  const periods=financial?.periods||{}, start=balanceHistoryStart(month,periods);
  if (month<start) return {opening:0,openingSource:'settled'};
  const saved=periods[month]?.opening?.amount;
  if (saved!=null) return valid(saved)?{opening:saved,openingSource:'saved'}:unknown('저장된 전월 잔액 확인');
  const prior=[];
  try {
    for (const m of historyMonths(start,month)) {
      const period=periods[m];
      if ([period?.opening?.amount,period?.paid?.amount].some(n=>n!=null&&!valid(n))) return unknown('이전 달 잔액·수납액 확인');
      const summary=await projectPrior(m);
      if (summary.unresolved) return unknown(m+' 수업료 확인');
      prior.push(summary);
    }
  } catch(error) {
    // Missing/ambiguous receipt links and source limits must not become a zero opening.
    if ([400,409,413].includes(error.status) || /수납 연결/.test(error.message)) return unknown('이전 달 수업·수납 연결 확인');
    throw error;
  }
  const opening=resolveBalanceOpening(month,periods,prior.map(p=>p.month),prior);
  return Number.isFinite(opening)?{opening,openingSource:'automatic'}:unknown('이전 달 잔액·수납액 확인');
}
