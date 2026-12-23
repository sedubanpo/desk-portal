// Compare complete Korean telephone numbers so a shared suffix or a note cannot join two families.
function guardianNumber(value) {
  if (typeof value !== 'string') return '';
  const local = value.trim().replace(/^\+82[\s.-]*(?:\(0\)[\s.-]*)?/, '0');
  if (!/^[\d\s().-]+$/.test(local)) return '';
  const digits = local.replace(/\D/g, '');
  if (!/^(?:02\d{7,8}|0[1-9]\d{8,9}|050\d{9})$/.test(digits) || /^0+$/.test(digits.slice(-7))) return '';
  return digits;
}

export function siblingIndex(students) {
  const byNumber = new Map();
  for (const student of students) {
    const {id, campusId, isAlias, identityStatus, mergedInto, status} = student;
    if (!id || (campusId && campusId !== 'banpo') || isAlias || identityStatus === 'ALIAS' || mergedInto || status === 'MERGED') continue;
    const numbers = [student.motherContact, student.motherPhone, student.fatherContact, student.fatherPhone];
    for (const number of numbers.map(guardianNumber).filter(Boolean)) {
      if (!byNumber.has(number)) byNumber.set(number, new Set());
      byNumber.get(number).add(id);
    }
  }
  const matches = new Map();
  for (const group of byNumber.values()) {
    if (group.size < 2) continue;
    for (const id of group) {
      if (!matches.has(id)) matches.set(id, new Set());
      for (const other of group) if (other !== id) matches.get(id).add(other);
    }
  }
  return matches;
}

export function siblingIdsForDocuments(docs) {
  return siblingIndex(docs.flatMap(doc => {
    const student = doc.data();
    if (!(student.name || student.studentName) || (student.canonicalStudentId && student.canonicalStudentId !== doc.id)) return [];
    return [{...student, id:doc.id}];
  }));
}
