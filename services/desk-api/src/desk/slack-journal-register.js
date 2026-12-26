import { dailyMemo, dailyTask, isSharedTask, workerKey } from './normalizers.js';
import { recordJournalTask } from './task-service.js';
import { digest } from './slack-journal-input.js';

const same = (a,b) => workerKey(a) === workerKey(b);
const textKey = value => String(value || '').normalize('NFC').toLowerCase().replace(/[\s\p{P}]/gu, '');
const table = type => type === 'task' ? 'tasks' : 'memos';
const label = row => row.text || row.title || '';
export function targetRow(day, target, worker) {
  const row = day?.[table(target.type)]?.[target.id];
  if (!row || row.deleted || isSharedTask(row) || !same(row.worker,worker)) return null;
  return { ...target, title:label(row).slice(0,300), version:digest([label(row),row.note || '',row.updatedAt || '',row.version || 0,row.worker]) };
}
export function ownTargets(day,dateKey,worker) {
  if (!worker) return [];
  return ['memo','task'].flatMap(type=>Object.keys(day?.[table(type)] || {})
    .map(id=>targetRow(day,{type,dateKey,id},worker)).filter(Boolean));
}
export function findExact(day, dateKey, worker, summary) {
  const key = textKey(summary);
  if (!key) return [];
  return ownTargets(day,dateKey,worker).filter(t=>textKey(t.title)===key);
}

// One transaction appends the approved source and (only for new work) the canonical
// row. The receipt survives later manual edits/deletion and fences ambiguous retries.
export async function registerReviewed({ store, journalPath, pendingPath }, candidate) {
  const { plan, source } = candidate;
  const { target, worker, workerUid, category, summary, dueDate, kind, at } = plan;
  const { dateKey, id, type } = target;
  const path = journalPath + '/' + dateKey;
  const linkOnly = kind === 'update';
  const actor = { uid:workerUid, name:worker };
  const reportPath = 'slackReports/' + type + '/' + id + '/' + candidate.id;
  const receipt = day => day?.slackReports?.[type]?.[id]?.[candidate.id];
  let denial;
  const day = await store.transaction(path, raw => {
    denial = '';
    const day = raw || {};
    const reject = reason => { denial=reason; return raw ?? null; };
    if (receipt(day)) return raw;
    if (linkOnly) {
      const current = targetRow(day, target, worker);
      if (!current || current.version !== plan.targetVersion) return reject('연결할 기존 업무가 변경되었습니다. 최신 기록을 확인하세요.');
    } else {
      if (day[table(type)]?.[id] || day.memoHistory?.[id] || day.taskHistory?.[id])
        return reject('같은 ID의 기존 기록을 보존했습니다. 최신 기록을 확인하세요.');
      if (findExact(day,dateKey,worker,summary).length)
        return reject('같은 내용이 이미 있습니다. 기존 기록에 연결하세요.');
      const stamp = new Date(Number(source.ts) * 1000).toISOString();
      if (type === 'memo') {
        // Keep the actual work date even when a report was posted after midnight.
        const time = new Date(Number(source.ts)*1000 + 32400000).toISOString().slice(11,23);
        const createdAt = new Date(dateKey + 'T' + time + '+09:00').toISOString();
        (day.memos ||= {})[id] = dailyMemo({id,dateKey,worker,text:summary,category,mode:'report',createdAt,
          updatedAt:at,clientOrder:Date.parse(createdAt)*1000 + Number(source.ts.slice(-3))},id,dateKey,stamp);
      } else {
        const task = dailyTask({id,dateKey,worker,title:summary,category,
          note:'기한 ' + dueDate, nextAction:summary, progressStatus:'대기', selfCreated:true,
          createdAt:at,createdByUid:actor.uid,createdByName:actor.name},id,dateKey,at);
        recordJournalTask(day,task,null,actor,at,candidate.id);
      }
    }
    const entries = ((day.slackReports ||= {})[type] ||= {});
    (entries[id] ||= {})[candidate.id] = { ...source, worker, workerUid, summary, category, dueDate,
      dateKey:candidate.dateKey, linked:linkOnly, via:'kali', submittedByUid:candidate.submittedByUid,
      reviewedByUid:actor.uid, reviewedAt:at, reviewId:plan.reviewId };
    return day;
  });
  if (denial) return {success:false,message:denial};
  if (receipt(day)?.reviewId !== plan.reviewId) throw Error('journal_receipt_not_committed');
  if (!linkOnly && type === 'task') {
    // The authoritative day wins if the issue was already completed while retrying.
    const task = await store.get(path + '/tasks/' + id);
    await store.update('',{[pendingPath+'/'+id]:task && !task.completed && !task.deleted ? task : null});
  }
  const saved = await store.get(path + '/' + reportPath);
  if (saved?.reviewId !== plan.reviewId) throw Error('journal_receipt_not_verified');
  return { success:true,target };
}
