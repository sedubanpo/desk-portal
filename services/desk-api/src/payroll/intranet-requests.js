import {createHash} from 'node:crypto';

// The intranet's existing hours-review workflow can close an issue with a note,
// but cannot apply a fee assignment. Requests are deliberately not "fee" issues.
export const requestCategories = Object.freeze({makeup:'당취보충 연결', discount:'할인 적용 범위', hours:'인정 시수', other:'기타 수업 정보'});
export function validateReport({monthName,rowKey,category,note}={}) {
  return typeof monthName==='string' && typeof rowKey==='string' && typeof category==='string' && /^\d{2}-(?:0[1-9]|1[0-2])$/.test(monthName) && /^intranet:[a-f0-9]{64}$/.test(rowKey) &&
    Object.hasOwn(requestCategories,category) && typeof note==='string' && note.trim().length>=4 && note.trim().length<=600;
}
export function correctionIssue(row, input, actor, at) {
  if(!validateReport(input)||row?.source!=='intranet'||!row.studentId||!row.lessonId||row.rowKey!==input.rowKey||
    typeof row.classDateKey!=='string'||row.classDateKey.slice(2,7)!==input.monthName||!actor?.uid) throw Error('원수업과 요청 월을 다시 확인하세요.');
  const {category}=input,note=input.note.trim().normalize('NFC');
  const id=createHash('sha256').update(JSON.stringify(['desk-payroll-request-v1',row.studentId,row.lessonId,input.monthName,category,note])).digest('hex');
  const label=requestCategories[category];
  return {id,data:{type:'hours',status:'open',source:'desk-payroll-request',category,
    studentId:row.studentId,studentName:row.name,className:row.className,teacher:row.teacher,
    sourceMonth:row.classDateKey.slice(0,7),date:row.classDateKey,lessonId:row.lessonId,
    reasons:['데스크 정산 수정 요청 · '+label,note],note,
    evidence:[{sourceMonth:row.classDateKey.slice(0,7),date:row.classDateKey,teacher:row.teacher,className:row.className,note,start:row.start,end:row.end,sourceMinutes:Math.round(row.hours*60)}],
    createdBy:actor.name||actor.uid,createdByUid:actor.uid,createdAt:at}};
}
export async function recordCorrection(db,{id,data}) {
  const ref=db.collection('intranetIssues').doc(id);
  return db.runTransaction(async tx=>{
    const previous=await tx.get(ref);
    if(previous.exists) return {success:true,id,status:previous.data().status,duplicate:true};
    tx.create(ref,data);
    return {success:true,id,status:'open',duplicate:false};
  });
}
