import { check, fields } from './slack-journal-input.js';

const minute = 60_000;
// Allow a run to finish before signalling a missed hourly check.
const intervalMinutes = 60;
const delayMinutes = intervalMinutes + 30;
const overlap = 20 * minute;
const span = 24 * 60 * minute;
const stamp = ms => (Math.floor(ms / 1000) + '.' + String(ms % 1000).padStart(3,'0') + '000');
const toMillis = ts => Number(ts.slice(0,10)) * 1000 + Number(ts.slice(11,14));
const states = ['ok','access','partial','storage'];

// Keep checkpoints together with the allowlist so an old run cannot advance
// a reconnected channel. Editing names or employee links retains coverage.
export function carryScans(raw, next, at) {
  if (!next.enabled) return {};
  return Object.fromEntries(next.channels.map(({id})=>{
    const kept = raw?.enabled && Object.values(raw.channels || {}).some(c=>c.id===id);
    return [id, kept && raw.scans?.[id] || {startedAt:kept && raw.updatedAt || at}];
  }));
}

function scanFor(raw, channelId, ms) {
  const state = raw.scans?.[channelId] || {};
  const start = Date.parse(state.startedAt || raw.updatedAt);
  const cursor = state.through || '';
  const through = cursor ? toMillis(cursor) : start;
  const until = Math.min(ms, through + span);
  const window = {revision:raw.revision,channelId,cursor,
    fromTs:stamp(Math.max(start,through-overlap)),untilTs:stamp(until)};
  return {window,startedAt:new Date(start).toISOString(),lastSuccessAt:state.lastSuccessAt || '',
    lastAttemptAt:state.lastAttemptAt || '',outcome:state.outcome || 'waiting',
    delayed:ms-through > delayMinutes * minute,more:until<ms};
}

export function scanInfo(raw, now, detailed=false) {
  const ms=Date.parse(now);
  const list=raw?.enabled ? Object.values(raw.channels || {}).map(c=>scanFor(raw,c.id,ms)) : [];
  const checked=list.map(s=>s.window.cursor).sort()[0];
  return {intervalMinutes,delayMinutes,channelCount:list.length,
    checkedThrough:checked ? new Date(toMillis(checked)).toISOString() : '',
    delayed:list.some(s=>s.delayed),failedCount:list.filter(s=>!['waiting','ok'].includes(s.outcome)).length,
    ...(detailed ? {channels:list} : {})};
}

// Replies are bounded by their own timestamp, never the parent timestamp.
export function validWindow(raw, window, now) {
  if (!raw?.enabled || !window || raw.revision!==window.revision ||
      !Object.values(raw.channels || {}).some(c=>c.id===window.channelId) ||
      typeof window.untilTs!=='string' || !/^1\d{9}\.\d{3}000$/.test(window.untilTs)) return false;
  const until=toMillis(window.untilTs);
  if (until>Date.parse(now)) return false;
  const expected=scanFor(raw,window.channelId,until).window;
  return Object.keys(expected).length===Object.keys(window).length &&
    Object.keys(expected).every(k=>window[k]===expected[k]) &&
    window.fromTs<=window.untilTs && window.cursor<=window.untilTs;
}

export async function recordScan(store,path,input,at,id) {
  fields(input,['window','outcome']);
  const {window,outcome}=input;
  check(states.includes(outcome),'채널 점검 결과를 확인하세요.');
  const saved=await store.transaction(path,raw=>{
    if (!validWindow(raw,window,at)) return raw ?? null;
    const scans=raw.scans ||= {};
    const state=scans[window.channelId] ||= {startedAt:raw.updatedAt};
    Object.assign(state,{lastAttemptAt:at,outcome,id});
    if (outcome==='ok') Object.assign(state,{through:window.untilTs,lastSuccessAt:at});
    return raw;
  });
  const state=saved?.scans?.[window?.channelId];
  check(state?.id===id,'연결 설정이나 수집 범위가 변경되었습니다. 다시 조회하세요.');
  return {success:true,channelId:window.channelId,outcome,through:state.through || ''};
}
