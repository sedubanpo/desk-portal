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

  // Resolve identities and read the directory once for the whole selection. A stale
  // student or staff account aborts every change, including the history records.
  async function update({ monthName: monthInput, targets, mode, uids }, identity, single = false) {
    const month = monthName(monthInput);
    if (!month || !Array.isArray(targets) || !targets.length || targets.length > 5000)
      return failure('학생과 정산 월을 확인해 주세요.');
    if (!['add', 'replace', 'remove', 'clear'].includes(mode) ||
        !Array.isArray(uids) || uids.length > 500 || (mode === 'clear') !== (uids.length === 0) ||
        uids.some(uid => typeof uid !== 'string' || !uid || uid !== uid.trim() || uid.includes('/') || uid.length > 128))
      return failure('담당자 목록을 확인해 주세요.');

    const students = [], seen = new Set();
    for (const target of targets) {
      const id = text(target?.studentId), name = studentName(target?.studentName).normalize('NFC');
      const revision = target?.revision;
      if (!name || !id || id.includes('/') || seen.has(id) || !Number.isSafeInteger(revision) || revision < 0)
        return failure('선택한 학생 정보가 올바르지 않거나 중복되었습니다. 다시 조회해 주세요.', true);
      seen.add(id);
      students.push({ id, name, revision, key: collection + '/' + id, studentKey: 'students/' + id });
    }
    const chosen = [...new Set(uids)].sort();
    const assigning = mode === 'add' || mode === 'replace';
    const [links, directory] = await Promise.all([linksFor(month), assigning ? loadStaffDirectory() : []]);
    for (const { name, id } of students) {
      if (links[name]?.studentId !== id) return failure(name + ' 학생 연결이 변경되었습니다. 다시 조회해 주세요.', true);
    }
    const eligible = new Set(directory.filter(user => active(user) && text(user.name)).map(user => user.uid));
    const keys = students.flatMap(s => [s.key, s.studentKey]);
    if (assigning) keys.push(...chosen.map(uid => 'users/' + uid));
    const batchId = randomUUID();
    return store.transaction(keys, docs => {
      const writes = {}, changes = [], updatedAt = nowIso();
      const invalid = assigning ? chosen.filter(uid => !eligible.has(uid) || !active(docs['users/' + uid])) : [];
      for (const { id, name, key, studentKey, revision } of students) {
        const current = assignment(docs[key]);
        if (!docs[studentKey] || alias(docs[studentKey]) || current.revision !== revision)
          return { result: failure(name + ' 학생 정보 또는 담당자가 변경되었습니다. 다시 조회해 주세요.', true) };
        // Individual edits can retain inactive staff. Bulk assignment only offers active staff.
        if (invalid.some(uid => !single || !current.uids.includes(uid)))
          return { result: failure('현재 근무 중인 데스크 직원만 추가할 수 있습니다. 다시 조회해 주세요.', true) };
        let nextUids = chosen; // replacement, or an explicit clear with an empty list
        if (mode === 'add') nextUids = [...new Set([...current.uids, ...chosen])].sort();
        if (mode === 'remove') nextUids = current.uids.filter(uid => !chosen.includes(uid));
        if (!single && nextUids.length === current.uids.length && nextUids.every(uid => current.uids.includes(uid))) continue;
        if (nextUids.length > 500) return { result: failure('담당자 목록을 확인해 주세요.') };
        const next = {
          studentId: id, uids: nextUids, revision: revision + 1,
          updatedAt, actorUid: text(identity.uid), actorName: text(identity.name)
        };
        writes[key] = next;
        writes['tuitionAssigneeHistory/' + randomUUID()] = { ...next, previousUids: current.uids, mode, batchId };
        changes.push({ studentId: id, ...assignment(next) });
      }
      const result = single ? { success: true, ...assignment(changes[0]) } : { success: true, changes };
      return { writes, result };
    });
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

    saveTuitionAssignees(input = {}, identity = {}) {
      const mode = input.uids?.length === 0 ? 'clear' : 'replace';
      return update({ ...input, mode, targets: [input] }, identity, true);
    },

    batchUpdateTuitionAssignees(input = {}, identity = {}) {
      return update(input, identity);
    }
  };
}
