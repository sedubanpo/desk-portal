import { ApiError } from '../http.js';
import { canonicalWorker, dateKey, newId, rtdbKey, workerKey } from './normalizers.js';

// Drafts are private, even for administrators. A worker tab is a second dimension,
// never a replacement for the authenticated author.
function ownerPath(identity) {
  if (!identity?.uid) throw new ApiError(403, 'journal_owner_required', '로그인한 근무자를 확인해 주세요.');
  return 'desk_portal/journal_drafts_v1/u_' + Buffer.from(identity.uid).toString('base64url');
}

export function canWriteWorker(identity, worker) {
  return identity?.role === 'ADMIN' || !!(workerKey(worker) && workerKey(worker) === workerKey(identity?.name));
}

export function journalDate(value) {
  const key = dateKey(value);
  return key && Number.isFinite(Date.parse(key)) && new Date(key).toISOString().slice(0, 10) === key ? key : '';
}

const failure = message => ({ success: false, message });
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id) && !Object.hasOwn(Object.prototype, id);
const sameScope = (a, b) => a.date === b.date && a.memoId === b.memoId && workerKey(a.worker) === workerKey(b.worker);
const allowed = (draft, identity) => draft?.scope?.author === identity.uid && canWriteWorker(identity, draft.scope.worker);

function parseDraft(raw, identity) {
  const { draftId, revision, values } = raw || {};
  const { date, worker, memoId = '', author } = raw?.scope || {};
  if (!validId(draftId) || !validId(revision) || !journalDate(date) || !canonicalWorker(worker) ||
      typeof worker !== 'string' || worker.length > 100 || (memoId !== '' && rtdbKey(memoId) !== memoId) ||
      (author && author !== identity.uid) || !canWriteWorker(identity, worker) || typeof values?.text !== 'string') return null;
  const fields = { text: values.text };
  for (const [key, limit] of Object.entries({ text: 32000, category: 200, duration: 20, time: 20, mode: 20, original: 100000 })) {
    if (values[key] === undefined) continue;
    if (typeof values[key] !== 'string' || values[key].length > limit) return null;
    fields[key] = values[key];
  }
  for (const key of ['highlight', 'manual']) if (typeof values[key] === 'boolean') fields[key] = values[key];
  if (!memoId && !fields.text && !fields.duration) return null;
  return { draftId, revision, scope: { author: identity.uid, date, worker: canonicalWorker(worker), memoId }, values: fields,
    ...(raw.conflict ? { conflict: String(raw.conflict).slice(0, 60) } : {}) };
}

// No private text in idempotency receipts. Only bounded, per-owner recovery copies
// retain superseded autosaves. Published journal edits have their own durable history.
function archive(root, action, draft, at, eventId) {
  const key = action === 'delete' ? 'deleted' : 'previous';
  const entries = Object.values(root[key] || {});
  entries.unshift({ id: eventId, at, action, draft });
  root[key] = entries.slice(0, action === 'delete' ? 30 : 50);
}

function pruneClosed(root, at) {
  const cutoff = Date.parse(at) - 30 * 86400000;
  root.closed = Object.fromEntries(Object.entries(root.closed || {}).filter(([, item]) => item.at >= cutoff));
}
function close(root, id, revision, at) {
  delete root.active?.[id];
  root.closed[id] = { revision, at: Date.parse(at) };
}

export function createJournalDraftMethods({ store, now }) {
  async function mutate(payload, identity, remove) {
    const path = ownerPath(identity);
    const draft = parseDraft(payload.draft, identity);
    const base = payload.expectedRevision;
    if (!draft || (base !== null && !validId(base))) {
      const tooLong = payload.draft?.values?.text?.length > 32000;
      return { ...failure(tooLong ? '초안은 32,000자까지 자동 저장됩니다. 내용을 나눠 주세요.' : '초안의 근무자, 날짜와 내용을 확인해 주세요.'), invalidDraft: true };
    }
    const { draftId: id, revision } = draft;
    const at = now(), eventId = newId();
    const result = await store.transaction(path, data => {
      // On a cold RTDB cache, returning null (not aborting) asks the server
      // to compare and retry against the actual data.
      const root = data || {};
      const current = root.active?.[id];
      if (root.closed?.[id] || (current && !sameScope(current.scope, draft.scope))) return data ?? null;
      if ((current?.revision ?? null) !== base && !(remove && current?.revision === revision)) return data ?? null;
      if (remove) {
        if (current && current.revision !== revision) archive(root, 'edit', current, at, eventId + '_edit');
        archive(root, 'delete', current?.revision === revision ? current : { ...draft, savedAt: Date.parse(at) }, at, eventId);
        pruneClosed(root, at);
        close(root, id, revision, at);
      } else {
        if (current?.revision === revision) return data;
        if (current) archive(root, 'edit', current, at, eventId);
        (root.active ||= {})[id] = { ...draft, savedAt: Date.parse(at) };
      }
      return root;
    });
    const current = result?.active?.[id];
    const retired = result?.closed?.[id]?.revision === revision;
    if (remove && retired) return { success: true, draftId: id, revision };
    if (!remove && current?.revision === revision && sameScope(current.scope, draft.scope) &&
        Object.keys({ ...draft.values, ...current.values }).every(k => current.values[k] === draft.values[k])) {
      return { success: true, draftId: id, revision, savedAt: current.savedAt };
    }
    return { success: false, draftConflict: true, retired, message: '이 초안이 다른 창에서 변경되었습니다.' };
  }

  return {
    async getDeskJournalDrafts(_payload, identity) {
      const active = await store.get(ownerPath(identity) + '/active');
      return { success: true, drafts: Object.values(active || {}).filter(d => allowed(d, identity)).sort((a, b) => b.savedAt - a.savedAt) };
    },
    async saveDeskJournalDraft(payload = {}, identity) { return mutate(payload, identity, false); },
    async deleteDeskJournalDraft(payload = {}, identity) { return mutate(payload, identity, true); },
    async getDeskJournalDraftHistory(payload = {}, identity) {
      const date = journalDate(payload.dateKey), worker = canonicalWorker(payload.worker);
      if (!date) return failure('조회할 날짜를 확인해 주세요.');
      const data = await store.get(ownerPath(identity));
      const events = [...Object.values(data?.deleted || {}), ...Object.values(data?.previous || {})]
        .filter(({ draft }) => allowed(draft, identity) && draft.scope.date === date &&
          (!worker || workerKey(worker) === workerKey(draft.scope.worker)))
        .sort((a, b) => b.at.localeCompare(a.at));
      return { success: true, dateKey: date, events };
    },
    async restoreDeskJournalDraft(payload = {}, identity) {
      const path = ownerPath(identity);
      const id = newId(), savedAt = Date.parse(now());
      const result = await store.transaction(path, root => {
        if (!root) return null;
        const event = [...Object.values(root.deleted || {}), ...Object.values(root.previous || {})]
          .find(row => row.id === payload.eventId && row.draft.scope.date === payload.dateKey);
        if (!event || !allowed(event.draft, identity)) return root;
        // Recover to a separate copy. Never replace edits being made on another PC.
        (root.active ||= {})[id] = { ...event.draft, draftId: id, revision: id, savedAt, conflict: '복구한 초안' };
        return root;
      });
      return result?.active?.[id] ? { success: true, draftId: id } : failure('복구할 초안을 찾지 못했습니다. 이력을 다시 확인해 주세요.');
    }
  };
}

// Only retire versions represented by the acknowledged outbox entry. A later
// autosave on another device remains recoverable. Fencing also covers a save
// arriving after the operator has already pressed Enter.
export async function retireSubmittedDrafts(store, identity, memo, refs, at) {
  if (!Array.isArray(refs) || refs.length === 0) return;
  const path = ownerPath(identity);
  await store.transaction(path, data => {
    const root = data || {};
    pruneClosed(root, at);
    for (const ref of refs) {
      if (!validId(ref?.draftId) || !validId(ref.revision)) continue;
      const current = root.active?.[ref.draftId];
      if (root.closed?.[ref.draftId]) continue;
      if (current && (!allowed(current, identity) || current.scope.date !== memo.dateKey ||
          workerKey(current.scope.worker) !== workerKey(memo.worker) ||
          (current.scope.memoId || 'memo_' + ref.draftId) !== memo.id ||
          ![ref.revision, ref.baseRevision, ref.sendingRevision].includes(current.revision))) continue;
      close(root, ref.draftId, ref.revision, at);
    }
    return root;
  });
}
