import { FieldPath } from 'firebase-admin/firestore';
import { officeToday, validOfficeDate } from './office.js';

const DAY = 1440;
const fail = message => ({ success: false, message });
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9-]{16,80}$/.test(id);
const offsetDate = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);

// One listener per open office date, shared across clients by officeStream.
export function watchOfficeBreaks(firestore, date, onChange, onError) {
  const dates = [offsetDate(date, -1), date];
  return firestore.collection('deskBreakDays').where(FieldPath.documentId(), 'in', dates)
    .onSnapshot(snapshot => {
      const slots = snapshot.docs.flatMap(doc => {
        const midnight = Date.parse(doc.id + 'T00:00:00+09:00');
        return (doc.data().slots || []).filter(s => doc.id === date || s.end > DAY).map(s => ({
          uid: s.uid, start: midnight + s.start * 60000, end: midnight + s.end * 60000
        }));
      });
      onChange(slots);
    }, onError);
}

function minute(value) {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}

export function breakRoster(people) {
  return people.flatMap(({ uid, name, shifts }) => {
    const ranges = [];
    for (const shift of shifts || []) {
      const start = minute(shift.start), end = minute(shift.end);
      if (start !== null && end !== null && start !== end) ranges.push({ start, end: end < start ? end + DAY : end });
    }
    const merged = [];
    for (const range of ranges.sort((a, b) => a.start - b.start)) {
      const last = merged.at(-1);
      if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
      else merged.push(range);
    }
    const total = merged.reduce((sum, r) => sum + r.end - r.start, 0);
    return total ? [{ uid, name, shifts: merged, allowance: total >= 480 ? 60 : total >= 240 ? 30 : 0 }] : [];
  });
}

export function createBreakHandlers({ firestore, roster, managementUids = async () => [], now = () => new Date() }) {
  const canAssign = async actor => actor?.role === 'ADMIN' || (!!actor?.uid && (await managementUids()).includes(actor.uid));
  const day = date => firestore.collection('deskBreakDays').doc(date);
  const refs = date => [-1, 0, 1].map(n => day(offsetDate(date, n)));
  // A shift can end the next morning. Express adjacent reservations on the selected day's axis.
  function intervals(snapshots) {
    return snapshots.flatMap((snap, i) => (snap.data()?.slots || []).map(slot => ({
      ...slot, dateKey: snap.id, start: slot.start + (i - 1) * DAY, end: slot.end + (i - 1) * DAY
    })));
  }
  return {
    async getDeskBreakDay({ dateKey }, actor) {
      if (!validOfficeDate(dateKey)) return fail('날짜를 확인해 주세요.');
      const [people, snapshots, log, canAssignOthers] = await Promise.all([
        roster(dateKey), firestore.getAll(...refs(dateKey)), day(dateKey).collection('history').get(), canAssign(actor)
      ]);
      const workers = breakRoster(people);
      const last = Math.max(DAY, ...workers.flatMap(p => p.shifts.map(s => s.end)));
      const slots = intervals(snapshots).filter(s => s.dateKey === dateKey || (s.end > 0 && s.start < last));
      const history = log.docs.map(doc => doc.data()).sort((a, b) => b.at.localeCompare(a.at));
      return { success: true, dateKey, today: officeToday(now()), workers, slots, history, canAssignOthers, canCancelOthers: actor?.role === 'ADMIN' };
    },
    async saveDeskBreak(p, actor) {
      const { dateKey, action, start, end, clientRequestId } = p;
      if (!actor?.uid || !['ADMIN', 'STAFF', 'DESK'].includes(actor.role)) return fail('데스크 근무자 권한이 필요합니다.');
      if (!validOfficeDate(dateKey) || dateKey !== officeToday(now())) return fail('오늘 근무일의 휴게만 변경할 수 있습니다.');
      if (!validId(clientRequestId) || !['add', 'edit', 'cancel'].includes(action)) return fail('휴게 요청을 다시 확인해 주세요.');
      if (action !== 'add' && !validId(p.slotId)) return fail('변경할 휴게를 선택해 주세요.');
      const targetUid = p.targetUid ?? actor.uid;
      const delegatedCancel = targetUid !== actor.uid && action === 'cancel';
      if (targetUid !== actor.uid && (delegatedCancel ? actor.role !== 'ADMIN' : !await canAssign(actor))) return fail('다른 근무자의 휴게를 처리할 권한이 없습니다.');
      const guardedCancel = action === 'cancel' && (delegatedCancel || p.expectedStart !== undefined || p.expectedEnd !== undefined);
      if (guardedCancel && (!Number.isInteger(p.expectedStart) || !Number.isInteger(p.expectedEnd)))
        return fail('취소할 휴게의 기존 구간을 확인해 주세요.');
      const person = breakRoster(await roster(dateKey)).find(w => w.uid === targetUid);
      const days = refs(dateKey), target = days[1], audit = target.collection('history').doc(clientRequestId);
      const slotId = action === 'add' ? clientRequestId : p.slotId;
      return firestore.runTransaction(async tx => {
        const [event, ...snapshots] = await tx.getAll(audit, ...days);
        if (event.exists) {
          const e = event.data();
          return (e.actorUid ?? e.uid) === actor.uid && e.uid === targetUid && e.action === action && e.id === slotId &&
            (action === 'cancel' ? (!guardedCancel || (e.start === p.expectedStart && e.end === p.expectedEnd)) : (e.start === start && e.end === end)) &&
            (action !== 'edit' || (e.previousStart === p.expectedStart && e.previousEnd === p.expectedEnd)) ? { success: true } : fail('이미 사용된 요청입니다.');
        }
        const slots = snapshots[1].data()?.slots || [];
        const previous = action === 'add' ? null : slots.find(s => s.id === slotId && s.uid === targetUid);
        if (action !== 'add' && !previous) return fail(action === 'cancel' ? '본인의 휴게만 취소할 수 있습니다.' : '수정할 휴게를 다시 선택해 주세요.');
        if ((action === 'edit' || guardedCancel) && (previous.start !== p.expectedStart || previous.end !== p.expectedEnd)) {
          return fail('휴게시간이 이미 변경되었습니다. 최신 구간을 확인한 뒤 다시 수정해 주세요.');
        }
        let slot = previous;
        if (action !== 'cancel') {
          if (!person || !Number.isInteger(start) || !Number.isInteger(end) || end <= start ||
              !person.shifts.some(s => start >= s.start && end <= s.end)) return fail('대상자의 근무시간 안에서 휴게 구간을 선택해 주세요.');
          const conflict = intervals(snapshots).find(s => s.uid === targetUid && !(previous && s.dateKey === dateKey && s.id === slotId) && start < s.end && end > s.start);
          if (conflict) return fail(conflict.name + '님의 휴게와 겹칩니다. 다른 시간대를 선택해 주세요.');
          const used = slots.filter(s => s.uid === targetUid && s !== previous).reduce((n, s) => n + s.end - s.start, 0);
          if (used + end - start > person.allowance) return fail('배정된 휴게시간을 초과합니다.');
          slot = { ...previous, id: slotId, uid: targetUid, name: person.name, start, end };
        }
        const next = slots.filter(s => s !== previous);
        if (action !== 'cancel') next.push(slot);
        tx.set(target, { slots: next });
        const before = action === 'edit' ? {previousStart:previous.start, previousEnd:previous.end} : {};
        tx.create(audit, { ...slot, ...before, action, actorUid: actor.uid, actorName: actor.name || (targetUid === actor.uid && slot.name) || actor.uid, at: now().toISOString() });
        return { success: true };
      });
    }
  };
}
