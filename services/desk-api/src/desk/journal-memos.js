import { withSlackReports } from './journal-sources.js';
import { dailyMemo, newId, rtdbKey, workerKey } from './normalizers.js';
import { canWriteWorker, journalDate, retireSubmittedDrafts } from './journal-drafts.js';

const failure = message => ({ success: false, message });
const forbidden = () => failure('본인 근무 기록만 변경하거나 복구할 수 있습니다.');
const conflict = currentMemo => ({ success: false, journalConflict: true, currentMemo,
  message: '원본 기록이 수정되었거나 삭제되었습니다. 최신 내용을 확인해 주세요.' });
function memoKey(value) {
  const key = rtdbKey(value);
  return key && !Object.hasOwn(Object.prototype, key) ? key : '';
}

function version(row) {
  if (!row) return null;
  return JSON.stringify(Object.fromEntries(['id', 'dateKey', 'worker', 'text', 'category', 'mode',
    'highlight', 'durationMinutes', 'createdAt', 'updatedAt', 'clientOrder'].map(field => [field, row[field]])));
}

function normalized(raw, id, date, at) {
  return raw ? dailyMemo({ ...raw, id, dateKey: date }, id, date, at) : null;
}

export function createJournalMemoMethods({ store, now, journalPath }) {
  async function change(action, payload, identity) {
    const date = journalDate(payload.dateKey || payload.memo?.dateKey);
    const at = now(), eventId = newId();
    const input = action === 'save' ? dailyMemo(payload.memo || {}, '', date, at) : null;
    const id = memoKey(input ? input.id : payload.id);
    if (!date || !id || (input && input.dateKey !== date)) return failure('기록 날짜와 ID를 확인해 주세요.');
    if (!identity?.uid) return forbidden();
    if (input) {
      if (!input.worker || !input.text) return failure('근무자와 기록 내용을 입력해 주세요.');
      if (!canWriteWorker(identity, input.worker)) return forbidden();
    }
    const expected = payload.expectedVersions;
    if (expected !== undefined && (!Array.isArray(expected) || !expected.length || expected.length > 3 ||
        expected.some(value => value !== null && typeof value !== 'string'))) return failure('수정 기준이 올바르지 않습니다.');
    if (action === 'delete' && payload.expectedVersion !== undefined && typeof payload.expectedVersion !== 'string') {
      return failure('삭제 기준이 올바르지 않습니다.');
    }
    if (action === 'restore' && (!memoKey(payload.eventId) || !memoKey(payload.expectedHead) ||
        !(payload.expectedVersion === null || typeof payload.expectedVersion === 'string'))) return failure('복구 기준을 다시 확인해 주세요.');

    // Keep the visible rows and their immutable before-images together. All other
    // fields of the day (including task history and office state) survive retries.
    let result;
    const savedDay = await store.transaction(`${journalPath}/${date}`, data => {
      const day = data || {};
      const before = normalized(day.memos?.[id], id, date, at);
      const history = day.memoHistory?.[id];
      const reject = response => { result = response; return data ?? null; };
      if (before && !canWriteWorker(identity, before.worker)) return reject(forbidden());
      let next = null;
      if (action === 'save') {
        if (before && version(before) === version(input)) return reject({ success: true, dateKey: date, memo: before });
        if ((!before && history) || (expected && !expected.includes(version(before)))) return reject(conflict(before));
        if (before && workerKey(before.worker) !== workerKey(input.worker)) return reject(failure('기록의 근무자를 변경할 수 없습니다.'));
        next = { ...input };
        delete next.restoreId;
        if (before?.restoreId) next.restoreId = before.restoreId;
        if (before?.source === 'mini-office') {
          for (const field of ['source','startedAt','completedAt','completedBy','completedByUid']) next[field] = before[field] || '';
        }
      } else if (action === 'delete') {
        if (!before) return reject({ success: true, dateKey: date, id });
        if (payload.expectedVersion !== undefined && version(before) !== payload.expectedVersion) return reject(conflict(before));
      } else {
        const entry = history?.entries?.[payload.eventId];
        const snapshot = entry?.before || entry?.restored;
        if (!snapshot?.text || !canWriteWorker(identity, snapshot.worker)) return reject(failure('복구할 기록을 확인할 수 없습니다.'));
        if (history.head !== payload.expectedHead || version(before) !== payload.expectedVersion) return reject(conflict(before));
        next = { ...normalized(snapshot, id, date, at), updatedAt: at, restoreId: eventId };
      }

      if (before || action === 'restore') {
        const changes = (day.memoHistory ||= {})[id] ||= { entries: {} };
        changes.entries[eventId] = { id: eventId, at, action: action === 'save' ? 'edit' : action,
          actor: { uid: identity.uid, name: String(identity.name || '근무자') },
          ...(before ? { before } : { restored: next }),
          ...(action === 'restore' ? { sourceEventId: payload.eventId } : {}) };
        changes.head = eventId;
      }
      if (next) (day.memos ||= {})[id] = next;
      else delete day.memos[id];
      result = next ? { success: true, dateKey: date, memo: next } : { success: true, dateKey: date, id };
      return day;
    });
    if (result?.success && input && payload.draftRefs?.length) {
      // The outbox can retry this separately committed cleanup after a transport
      // error. An exact memo replay above never appends a second history entry.
      await retireSubmittedDrafts(store, identity, input, payload.draftRefs, at);
    }
    if (result?.memo) result.memo = withSlackReports(savedDay, 'memo', result.memo);
    return result;
  }

  return {
    async saveDeskDailyJournalMemo(payload = {}, identity) { return change('save', payload, identity); },
    async deleteDeskDailyJournalMemo(payload = {}, identity) { return change('delete', payload, identity); },
    async restoreDeskDailyJournalMemo(payload = {}, identity) { return change('restore', payload, identity); },
    async getDeskDailyJournalMemoHistory(payload = {}, identity) {
      const date = journalDate(payload.dateKey);
      if (!date || !identity?.uid) return failure('조회할 날짜와 근무자를 확인해 주세요.');
      const day = await store.get(`${journalPath}/${date}`);
      const events = [];
      for (const [memoId, history] of Object.entries(day?.memoHistory || {})) {
        if (payload.memoId && memoId !== payload.memoId) continue;
        const current = normalized(day.memos?.[memoId], memoId, date, '');
        if (current && !canWriteWorker(identity, current.worker)) continue;
        for (const entry of Object.values(history.entries || {})) {
          const snapshot = entry.before || entry.restored;
          if (!snapshot || !canWriteWorker(identity, snapshot.worker) ||
              (payload.worker && workerKey(payload.worker) !== workerKey(snapshot.worker))) continue;
          events.push({ id: entry.id, memoId, at: entry.at, action: entry.action, actor: entry.actor.name,
            head: history.head, snapshot, current, expectedVersion: version(current), fromDeleted: !entry.before });
        }
      }
      return { success: true, dateKey: date, events: events.sort((a, b) => b.at.localeCompare(a.at)) };
    }
  };
}
