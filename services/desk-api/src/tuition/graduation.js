import {monthName, studentName, text, formatDateKey} from './normalizers.js';

const statusOf = s => text(s?.status || s?.registrationStatus || s?.enrollmentStatus).toUpperCase().replace(/\s+/g,'');
export const stopped = s => ['STOPPED','PAUSED','TEMP_PAUSED','TEMPORARILY_PAUSED','SUSPENDED',
  '중지','중지생','일시정지','일시중지'].includes(statusOf(s));

export const excludedByGraduation = s => s?.graduation?.hidden === true ||
  ['GRADUATED', '졸업', '졸업생'].includes(statusOf(s));

// Compare billing months in Seoul, including the December/January boundary.
export function statusMonth(s) {
  const g = s.graduation || {};
  if (excludedByGraduation(s) && g.automatic && g.year) return monthName(g.year + '-12');
  const value = (excludedByGraduation(s) && g.changedAt) || s.statusChangedAt || s.pausedAt || s.stoppedAt || s.updatedAt;
  const date = value?.toDate?.() || new Date(value || '');
  return Number.isFinite(date.getTime()) ? monthName(formatDateKey(date,'Asia/Seoul').slice(0,7)) : '';
}

export function rolloverApplies(s, month, today) {
  if (!stopped(s) && !excludedByGraduation(s)) return false;
  return month > (statusMonth(s) || today);
}

const nameOf = value => studentName(value).normalize('NFC');
const studentFields = ['studentId','canonicalStudentId','name','studentName','displayName','school','schoolName',
  'grade','gradeName','firstAttendanceDate','registrationStatus','enrollmentStatus','status','active','isActive',
  'identityStatus','mergedInto','isAlias','graduation','pausedAt','stoppedAt','statusChangedAt','updatedAt'];

// Stale monthly rows can predate registration. Resolve explicit IDs first;
// a row without any ID is safe only for a single exact roster identity.
export async function tuitionRoster(store, month, today, forceRefresh = false) {
  const students = await store.list('students', 5001, studentFields);
  if (students.length > 5000) throw Error('학생 명단 조회 한도를 초과했습니다.');
  const canonical = students.filter(s => !s.mergedInto && !s.isAlias && s.identityStatus !== 'ALIAS' && s.status !== 'MERGED');
  const ids = new Map(), names = new Map();
  const index = (map, key, student) => {
    if (key) map.set(key, map.has(key) && map.get(key) !== student ? null : student);
  };
  const rollover = s => rolloverApplies(s, month, today);
  const effective = s => excludedByGraduation(s) && month >= (statusMonth(s) || today);
  const retained = s => s?.graduation?.stage === 'RETAINED' && ['ACTIVE','RETURNED'].includes(s.status) &&
    month >= monthName(s.graduation.year + '-12');
  if (!canonical.some(s => rollover(s) || effective(s) || retained(s))) return {students:canonical, rows:rows => rows};
  for (const s of canonical) {
    for (const id of [s.id, s.studentId, s.canonicalStudentId]) index(ids, text(id), s);
    index(names, nameOf(s.name || s.studentName || s.displayName), s);
  }
  const [manual, monthly, openings] = await Promise.all([
    store.list('tuitionIdentityLinks', 5001), store.listWhere
      ? store.listWhere('intranetDeskStudentMappings','month','==','20' + month.slice(0,5),5001) : [],
    canonical.some(rollover) && store.readOpenings
      ? store.readOpenings({monthName:month,forceRefresh}) : new Map()
  ]);
  if (manual.length > 5000 || monthly.length > 5000) throw Error('학생 연결 조회 한도를 초과했습니다.');
  const links = new Map();
  for (const link of [...manual, ...monthly]) {
    if (link.studentId) index(links, nameOf(link.deskName || link.studentName), ids.get(text(link.studentId)) || null);
  }
  // An inactive student may already have left the master list when a month is created.
  // Add only verified positive balances, never a second row for another desk alias.
  const carry = s => rollover(s) && Number.isFinite(openings.get(s.id)) && openings.get(s.id) > 0;
  const carryRows = rows => {
    const present = new Set(rows.map(row => text(row.studentId || row.firebaseStudentId || row.canonicalStudentId)
      || links.get(nameOf(row.studentName))?.id || names.get(nameOf(row.studentName))?.id));
    const occupiedNames = new Set(rows.map(row => nameOf(row.studentName)));
    return canonical.filter(s => {
      if (!carry(s) || present.has(s.id)) return false;
      const name = nameOf(s.name || s.studentName || s.displayName);
      return !occupiedNames.has(name) && names.get(name) === s && (!links.has(name) || links.get(name) === s);
    });
  };
  return {students:canonical, carryRows, rows:rows => rows.flatMap(row => {
    const name = nameOf(row.studentName);
    const id = text(row.studentId || row.firebaseStudentId || row.canonicalStudentId);
    const student = id ? ids.get(id) : links.has(name) ? links.get(name) : names.get(name);
    // Never remove an unrelated student's row when identifiers conflict.
    if (!student || (id && links.has(name) && links.get(name) !== student)) return [row];
    if (rollover(student)) {
      // A negative opening is a prepaid credit. Null or missing means unresolved.
      const opening = openings.get(student.id);
      if (Number.isFinite(opening) && opening <= 0) return [];
    } else if (effective(student)) return [];
    // Preserve the saved staff setting. The live arrears exception only changes this view.
    return [retained(student) && row.hiddenFromTuition ? {...row, hiddenFromTuition:false} : row];
  })};
}
