import { createHash } from 'node:crypto';
import { canonicalWorker, RETIRED_WORKERS, rtdbKey, workerKey } from './normalizers.js';
import { journalDate } from './journal-drafts.js';

export const ROOT = 'desk_portal/slack_journal_v1';
export const WORKSPACE = 'T0CDJPKA2BG';
export const TEAM_URL = 'https://sedubanpo.slack.com';
export const MAX_BATCH = 20;
export const digest = input => createHash('sha256').update(JSON.stringify(input)).digest('hex');
export const kstDay = ms => new Date(ms + 32400000).toISOString().slice(0,10);
export const validDay = value => typeof value === 'string' && /^20\d{2}-\d\d-\d\d$/.test(value) && journalDate(value) === value;
export const isSlackUser = value => typeof value === 'string' && /^[UW][A-Z0-9]{7,19}$/.test(value);
export const isAdmin = who => !!who?.uid && who.role === 'ADMIN';
export const canRead = who => !!who?.uid && ['ADMIN','STAFF','DESK'].includes(who.role);
export class InputError extends Error {}
export function check(ok, message) { if (!ok) throw new InputError(message); }
export function fields(item, keys) {
  check(item && typeof item === 'object' && !Array.isArray(item) &&
    Object.keys(item).every(key => keys.includes(key)), '지원하지 않는 입력 항목이 있습니다. 필드 규격을 확인해 주세요.');
}
export function employeeList(staff) {
  const people = staff.filter(s => s?.uid && typeof s.uid === 'string' && s.name && s.status === 'ACTIVE' &&
    (!s.role || ['STAFF','DESK','ADMIN'].includes(s.role)) &&
    !RETIRED_WORKERS.has(canonicalWorker(s.name)) && !s.disabled && s.active !== false && s.isActive !== false &&
    s.deskAccess !== false && !/퇴사|퇴직|휴직|비활성|TERMINATED|INACTIVE|RETIRED|RESIGNED|LEAVE|DISABLED/i.test(s.employmentStatus || ''))
    .map(s => ({ uid:s.uid, name:canonicalWorker(s.name), staffPosition:s.staffPosition || '' }));
  // Existing manual journals address people by name. Never merge two employees with the same name.
  return people.filter(s => people.filter(p => workerKey(p.name) === workerKey(s.name)).length === 1)
    .sort((a,b)=>a.name.localeCompare(b.name,'ko'));
}

export function settingsInput(input, staff) {
  fields(input, ['revision','channels','mappings','enabled']);
  check(typeof input.enabled === 'boolean' && typeof input.revision === 'string', '설정 버전을 확인해 주세요.');
  check(Array.isArray(input.channels) && input.channels.length <= 3 && (!input.enabled || input.channels.length),
    '연결할 채널을 1~3개 선택하세요.');
  const channels = input.channels.map(c => {
    fields(c, ['id','name']);
    check(typeof c.id === 'string' && /^[CG][A-Z0-9]{7,19}$/.test(c.id) &&
      typeof c.name === 'string' && /^[\p{L}\p{N}_-]{1,80}$/u.test(c.name), 'Slack 채널 ID와 이름을 확인해 주세요.');
    return { id:c.id, name:c.name };
  });
  check(Array.isArray(input.mappings) && input.mappings.length <= 100, '직원 연결 목록을 확인해 주세요.');
  const mappings = input.mappings.map(m => {
    fields(m, ['slackUserId','uid']);
    check(isSlackUser(m.slackUserId) && staff.some(s => s.uid === m.uid), 'Slack 사용자 ID와 재직 중인 데스크 직원을 확인해 주세요.');
    return { slackUserId:m.slackUserId, uid:m.uid };
  });
  for (const [items,key] of [[channels,'id'],[mappings,'uid'],[mappings,'slackUserId']]) {
    check(new Set(items.map(i=>i[key])).size === items.length, '같은 채널이나 직원을 두 번 연결할 수 없습니다.');
  }
  return {enabled:input.enabled, channels, mappings};
}

export function brief(input, max = 300) {
  check(typeof input === 'string', '업무 요약을 입력하세요.');
  const value = input.replace(/\r\n?/g,'\n').trim();
  check(value && value.length <= max && value.split('\n').length <= 2 && !/[\u0000-\u0009\u000b-\u001f]/.test(value),
    '업무 요약은 두 줄, 300자 이내로 입력하세요.');
  return value;
}
export function category(value = '일반') {
  check(typeof value === 'string' && /^[\p{L}\p{N} ·/_-]{1,24}$/u.test(value) && value.trim(),
    '업무 분류를 확인해 주세요.');
  return value.trim();
}
export function targetInput(target) {
  fields(target, ['type','dateKey','id']);
  check(['memo','task'].includes(target.type) && validDay(target.dateKey) && target.id &&
    rtdbKey(target.id) === target.id && !Object.hasOwn(Object.prototype,target.id), '연결할 기존 업무를 확인해 주세요.');
  return {type:target.type, dateKey:target.dateKey, id:target.id};
}

// Apply the same exclusions to machine suggestions and the worker's final text.
export function skipReason(summary) {
  if (/(?:수납|결제|입금|환불|납부|수강료|현금|카드).*(?:\d[\d,]*\s*원|승인번호)|\d[\d,]*\s*원.*(?:수납|결제|입금|환불|납부)|(?:출결|출석|결석|지각|등원|하원|시간표|근무표)\s*(?:처리|변경|수정|기록|등록|입력|저장)/s.test(summary))
    return '수납·시간표·출결 원장 처리 제외';
  if (/(?:업무|담당|역할|작업|근무)\s*(?:를\s*)?(?:분배|배분|배정|할당|분담)(?:\s*(?:보고|완료|했습니다|함|했어요|하였습니다|해두었습니다))*[.!~\s]*$/.test(summary))
    return '단순 업무 배분';
  return '';
}

const validStamp = ts => typeof ts === 'string' && /^1\d{9}\.\d{6}$/.test(ts);
export function parseSource(raw, dateKey, settings, staff, now) {
  fields(raw, ['channelId','ts','threadTs','slackUserId','workerSlackId','part','kind','summary','category','dueDate','target','permalink']);
  const { channelId, ts, threadTs = ts, slackUserId, workerSlackId = slackUserId, part = 1, kind = 'review' } = raw;
  const channel = settings.channels.find(c => c.id === channelId);
  check(channel && validStamp(ts) && validStamp(threadTs) && threadTs <= ts &&
    Number(ts) * 1000 <= Date.parse(now) + 300000, '허용 채널과 원문·스레드 시각을 확인해 주세요.');
  check(isSlackUser(slackUserId) && isSlackUser(workerSlackId), 'Slack 사용자 ID를 확인해 주세요.');
  check(Number.isSafeInteger(part) && part >= 1 && part <= MAX_BATCH, '원문 내 업무 순번을 확인해 주세요.');
  const path = '/archives/' + channelId + '/p' + ts.replace('.', '');
  const permalink = TEAM_URL + path + (ts !== threadTs ? '?thread_ts=' + threadTs + '&cid=' + channelId : '');
  if (raw.permalink !== undefined) {
    let url;
    try { url = new URL(raw.permalink); } catch { /* invalid links are rejected below */ }
    check(url?.origin === TEAM_URL && url.pathname === path && !url.username && !url.password &&
      (!url.searchParams.has('thread_ts') || url.searchParams.get('thread_ts') === threadTs) &&
      (!url.searchParams.has('cid') || url.searchParams.get('cid') === channelId), '원문 링크가 채널이나 메시지 ID와 다릅니다.');
  }
  const messageId = digest([WORKSPACE,channelId,ts]);
  const threadId = digest([WORKSPACE,channelId,threadTs]);
  const id = digest([messageId,part]);
  const source = { channelId,channelName:channel.name,ts,threadTs,slackUserId,workerSlackId,part,permalink };
  check(['done','issue','update','review','assignment','excluded'].includes(kind), '지원하지 않는 보고 유형입니다.');
  const skipped = reason => ({id, messageId, threadId, source, dateKey, kind:'skip', reason});
  if (kind === 'excluded' || kind === 'assignment') return skipped(kind === 'assignment' ? '단순 업무 배분' : '업무일지 제외 항목');
  const summary = brief(raw.summary);
  const reason = skipReason(summary);
  if (reason) return skipped(reason);
  const employee = staff.find(p=>p.uid === settings.mappings.find(m=>m.slackUserId === workerSlackId)?.uid);
  const dueDate = raw.dueDate || '';
  check(dueDate==='' || validDay(dueDate), '기한은 연월일을 정확히 입력하세요.');
  const target = raw.target ? targetInput(raw.target) : null;
  const reasons = [];
  if (!employee) reasons.push('직원 연결 필요');
  if (kind === 'review' || /협의\s*중|미정|담당\s*불명|논의\s*중/.test(summary)) reasons.push('내용 확인 필요');
  if (kind === 'issue' && !raw.workerSlackId) reasons.push('담당자 확인 필요');
  if (kind === 'issue' && !dueDate) reasons.push('기한 확인 필요');
  if (kind === 'done' && /(?:예정|요망|대기|진행\s*중|요청|필요|미완료|할\s*것|부탁드립니다)[.!~\s]*$/.test(summary)) reasons.push('완료 여부 확인 필요');
  return {id, dateKey, messageId, threadId, source, kind, summary, category:category(raw.category),
    dueDate, workerUid:employee?.uid || '', worker:employee?.name || '', reasons, ...(target ? {target} : {})};
}

export const schema = {
  workspace: WORKSPACE, domain: TEAM_URL, batchLimit: MAX_BATCH,
  dateKey:'실제 업무일 YYYY-MM-DD (한국 시간)', items:'배열. 원문 순서대로 글과 답글을 분류하고 한 글의 다른 일은 part로 분리',
  item:{channelId:'C…',ts:'원문 또는 답글 자체의 ts 문자열(초.6자리)',threadTs:'최상위 글 ts. 원글은 생략 가능',
    part:'한 메시지 안의 고정 순번 1~20, 기본 1',slackUserId:'작성자 Slack ID',workerSlackId:'실제 담당자 Slack ID. 이슈는 필수',
    kind:'done 완료 / issue 후속 / update 추가 보고 / review 확인 필요 / assignment 배분만 / excluded 제외',
    category:'업무 유형',summary:'개인정보를 제외한 한두 줄, 300자 이내',dueDate:'이슈 기한 YYYY-MM-DD',
    permalink:'해당 채널과 ts의 Slack 원문 링크(생략 시 생성)',target:'기존 업무 연결 시 {type: memo 또는 task, dateKey, id}'},
  result:'후보만 저장. 담당 근무자가 데스크 포털에서 직접 확인해야 등록됩니다.'
};
