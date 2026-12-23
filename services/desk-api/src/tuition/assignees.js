import { randomUUID } from 'node:crypto';
import { deskStudentLinks } from './desk-links.js';
import { monthName, snapshotId, studentName, text } from './normalizers.js';

const collection = 'tuitionStudentAssignees';
const studentFields = ['name', 'studentName', 'displayName', 'mergedInto', 'isAlias', 'status',
  'identityStatus', 'registrationStatus', 'enrollmentStatus', 'active', 'isActive'];
const failure = (message, stale = false) => ({ success: false, message, stale });
const deskStaff = user => ['STAFF', 'DESK'].includes(text(user?.role).toUpperCase());
const active = user => deskStaff(user) && text(user.status || 'ACTIVE').toUpperCase() === 'ACTIVE';
const alias = s => !!(s.mergedInto || s.isAlias || s.status === 'MERGED' || s.identityStatus === 'ALIAS');
const assignment = doc => ({ uids: doc?.uids || [], revision: doc?.revision || 0 });

function bounded(rows) {
  if (rows.length > 5000) throw new Error('담당자 조회 범위를 초과했습니다.');
  return rows;
}

export function createAssigneeHandlers({ store, loadStaffDirectory, nowIso, isActiveStudent }) {
  // The selected month resolves the Desk row. Assignments themselves follow the student across months.
  async function linksFor(month) {
    const [students, summary, monthly, portal] = await Promise.all([
      store.list('students', 5001, studentFields),
      store.get('tuitionMonthSnapshots/' + snapshotId(month)),
      store.listWhere('intranetDeskStudentMappings', 'month', '==', '20' + month.slice(0, 5), 5001),
      store.list('tuitionIdentityLinks', 5001)
    ]);
    const roster = bounded(students).map(s => ({
      id: s.id, name: studentName(s.name || s.studentName || s.displayName).normalize('NFC'),
      active: isActiveStudent(s), isAlias: alias(s)
    }));
    const evidence = [...(summary?.rows || []), ...(summary?.payments || [])];
    return deskStudentLinks(roster, evidence, bounded(monthly), bounded(portal));
  }

  return {
    async getTuitionAssignees(input = {}) {
      const month = monthName(input.monthName);
      if (!month) return failure('정산 월을 확인해 주세요.');
      const [links, documents, directory] = await Promise.all([
        linksFor(month), store.list(collection, 5001), loadStaffDirectory()
      ]);
      const byId = new Map(bounded(documents).map(doc => [doc.studentId, doc]));
      const rows = Object.entries(links).map(([name, link]) => ({
        studentName: name, studentId: link.studentId || '', ...assignment(byId.get(link.studentId))
      }));
      const assigned = new Set(rows.flatMap(row => row.uids));
      const staff = directory.filter(user => deskStaff(user) && text(user.name) && (active(user) || assigned.has(user.uid)))
        .map(user => ({ uid: user.uid, name: text(user.name), position: text(user.staffPosition), active: active(user) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
      return { success: true, rows, staff };
    },

    async saveTuitionAssignees(input = {}, identity = {}) {
      const month = monthName(input.monthName);
      const name = studentName(input.studentName).normalize('NFC');
      const id = text(input.studentId);
      const { uids, revision } = input;
      if (!month || !name || !id || id.includes('/') || !Number.isSafeInteger(revision) || revision < 0)
        return failure('학생과 정산 월을 확인해 주세요.');
      if (!Array.isArray(uids) || uids.length > 500 || uids.some(uid =>
        typeof uid !== 'string' || !uid || uid !== uid.trim() || uid.includes('/') || uid.length > 128))
        return failure('담당자 목록을 확인해 주세요.');
      const selected = [...new Set(uids)].sort();
      const [links, directory] = await Promise.all([linksFor(month), loadStaffDirectory()]);
      if (links[name]?.studentId !== id) return failure('학생 연결이 변경되었습니다. 다시 조회해 주세요.', true);
      const eligible = new Set(directory.filter(user => active(user) && text(user.name)).map(user => user.uid));
      const key = collection + '/' + id;
      const studentKey = 'students/' + id;
      const staffKeys = selected.map(uid => 'users/' + uid);
      return store.transaction([key, studentKey, ...staffKeys], docs => {
        const current = assignment(docs[key]);
        if (!docs[studentKey] || alias(docs[studentKey]) || current.revision !== revision)
          return { result: failure('학생 또는 담당자가 변경되었습니다. 다시 조회해 주세요.', true) };
        // An old inactive assignment may be kept or removed, but cannot be newly selected.
        if (selected.some((uid, i) => !current.uids.includes(uid) && (!eligible.has(uid) || !active(docs[staffKeys[i]]))))
          return { result: failure('현재 근무 중인 데스크 직원만 추가할 수 있습니다. 다시 조회해 주세요.', true) };
        const next = {
          studentId: id, uids: selected, revision: revision + 1,
          updatedAt: nowIso(), actorUid: text(identity.uid), actorName: text(identity.name)
        };
        return {
          writes: {
            [key]: next,
            ['tuitionAssigneeHistory/' + randomUUID()]: { ...next, previousUids: current.uids }
          },
          result: { success: true, ...assignment(next) }
        };
      });
    }
  };
}
