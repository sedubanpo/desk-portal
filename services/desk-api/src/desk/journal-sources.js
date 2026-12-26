import { workerKey } from './normalizers.js';
import { TEAM_URL } from './slack-journal-input.js';

// Private review metadata is kept off the public memo body, task note and printed report.
// A manual edit, delete/restore or task status change cannot rewrite the source ledger.
export function withSlackReports(day, type, row) {
  const reports = Object.values(day?.slackReports?.[type]?.[row.id] || {})
    .filter(r=>r?.permalink?.startsWith(TEAM_URL + '/archives/') && workerKey(row.worker) === workerKey(r.worker))
    .sort((a,b)=>a.ts.localeCompare(b.ts))
    .map(r=>({ permalink:r.permalink, channelName:r.channelName, dateKey:r.dateKey, dueDate:r.dueDate || '',
      linked:r.linked, ...(r.linked ? {summary:r.summary} : {}) }));
  return reports.length ? {...row, slackReports:reports} : row;
}
