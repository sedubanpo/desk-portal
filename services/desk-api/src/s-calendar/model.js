import { createHash } from 'node:crypto';
import { ApiError } from '../http.js';

export const SOURCE = '434d8b62-80e7-814c-8898-000bae7ff955';
export const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const fields = {
  category: '분류', role: '담당 역할', branch: '대상 관', repeat: '반복', priority: '중요도', status: '상태'
};
export const invalid = message => new ApiError(400, 'invalid_calendar_item', message);
export const conflict = () => new ApiError(409, 'calendar_changed', '다른 근무자가 먼저 변경했습니다. 새로고침 후 최신 내용을 확인해 주세요.');

export function pageId(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/i.test(id.replaceAll('-', ''))) throw invalid('업무 번호를 확인해 주세요.');
  return id.replaceAll('-', '').toLowerCase();
}

export function choices(schema) {
  const props = schema.properties || {};
  const expected = { 업무명:'title', 일정:'date', 운영월:'multi_select', 학교:'multi_select', '완료 기준':'rich_text', '회차 키':'rich_text' };
  for (const name of Object.values(fields)) expected[name] = name === '상태' ? 'status' : 'select';
  for (const [key, type] of Object.entries(expected)) {
    if (props[key]?.type !== type) throw new ApiError(503, 'calendar_schema', `노션 에스 캘린더의 ‘${key}’ 속성을 확인해 주세요.`);
  }
  const options = name => props[name][props[name].type].options.map(option => option.name);
  const result = { months: options('운영월'), schools: options('학교') };
  for (const [key, name] of Object.entries(fields)) result[key] = options(name);
  return result;
}

function day(raw) {
  if (!raw) return '';
  if (!raw.includes('T')) return raw;
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date(raw));
}
const text = arr => (arr || []).map(item => item.plain_text ?? item.text?.content ?? '').join('');
const labels = prop => (prop?.multi_select || []).map(opt => opt.name);
export function readPage(page, assignment = {}) {
  if (page.archived || page.in_trash || page.parent?.data_source_id?.replaceAll('-', '') !== pageId(SOURCE)) {
    throw new ApiError(404, 'calendar_not_found', '에스 캘린더에서 해당 업무를 찾을 수 없습니다.');
  }
  const p = page.properties, date = p['일정']?.date;
  const result = {
    id: pageId(page.id), title: text(p['업무명']?.title), criteria: text(p['완료 기준']?.rich_text),
    start: day(date?.start), end: day(date?.end), timed: Boolean(date?.start?.includes('T')),
    months: labels(p['운영월']), schools: labels(p['학교']), owners: assignment.owners || [],
    edited: page.last_edited_time || ''
  };
  for (const [key, name] of Object.entries(fields)) result[key] = (p[name]?.select || p[name]?.status)?.name || '';
  // The two versions let the same save finish after Notion acknowledged a patch
  // but the response or the private assignment write was lost.
  result.version = hash([result, date || null]) + '.' + hash(assignment.rev || '');
  return result;
}

function validateDay(value) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || !/^(19|20|21)\d\d-\d\d-\d\d$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw invalid('일정의 날짜를 확인해 주세요.');
  }
  return value;
}
function clean(value, length, label) {
  if (typeof value !== 'string' || value.trim().length > length) throw invalid(`${label} 항목은 ${length}자 이내로 입력해 주세요.`);
  return value.trim();
}
function names(arr, max, label) {
  if (!Array.isArray(arr) || arr.length > max) throw invalid(`${label} 항목은 ${max}개까지 선택할 수 있습니다.`);
  return [...new Set(arr.map(v => clean(v, 128, label)).filter(Boolean))];
}

export function parseItem(input, options, roster, before) {
  if (!input || Array.isArray(input) || typeof input !== 'object') throw invalid('업무 내용을 확인해 주세요.');
  const item = {
    title: clean(input.title, 160, '업무명'), criteria: clean(input.criteria ?? '', 1800, '완료 기준'),
    start: validateDay(input.start), end: validateDay(input.end),
    months: names(input.months ?? [], 12, '운영월').sort(), schools: names(input.schools ?? [], 20, '학교'),
    owners: names(input.owners ?? [], 40, '담당자')
  };
  if (!item.title) throw invalid('업무명을 입력해 주세요.');
  if (item.end && (!item.start || item.end < item.start)) throw invalid('종료일은 시작일보다 빠를 수 없습니다.');
  if (before?.timed && (item.start !== before.start || item.end !== before.end)) throw invalid('시간이 지정된 일정의 날짜는 노션에서 변경해 주세요.');
  if (item.months.some(m => !options.months.includes(m))) throw invalid('운영월을 확인해 주세요.');
  if (item.schools.some(s => /[,\r\n]/.test(s) || s.length > 60)) throw invalid('학교명은 쉼표 없이 학교별로 선택해 주세요.');
  if (item.owners.some(uid => !roster.some(user => user.uid === uid) && !before?.owners.includes(uid))) throw invalid('근무자 명단을 다시 확인해 주세요.');
  for (const [key, name] of Object.entries(fields)) {
    const v = input[key] ?? '';
    if (typeof v !== 'string' || (v && !options[key].includes(v)) || (key === 'status' && !v)) throw invalid(`${name} 값을 확인해 주세요.`);
    item[key] = v;
  }
  return item;
}

const rich = value => value ? [{ type: 'text', text: { content: value } }] : [];
const multi = values => ({ multi_select: values.map(name => ({ name })) });
export function properties(item, before, key) {
  // Leave untouched rich text, timed events and unrelated Notion properties intact.
  const p = {};
  const changed = k => !before || JSON.stringify(item[k]) !== JSON.stringify(before[k]);
  if (changed('title')) p['업무명'] = { title: rich(item.title) };
  if (changed('criteria')) p['완료 기준'] = { rich_text: rich(item.criteria) };
  if (changed('start') || changed('end')) p['일정'] = { date: item.start ? { start: item.start, end: item.end || null } : null };
  if (changed('months')) p['운영월'] = multi(item.months);
  if (changed('schools')) p['학교'] = multi(item.schools);
  for (const [field, name] of Object.entries(fields)) {
    if (changed(field)) p[name] = { [field === 'status' ? 'status' : 'select']: item[field] ? { name: item[field] } : null };
  }
  if (!before) p['회차 키'] = { rich_text: rich(key) };
  return p;
}
