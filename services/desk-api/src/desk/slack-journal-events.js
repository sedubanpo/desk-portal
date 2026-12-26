import { createHmac, timingSafeEqual } from 'node:crypto';
import { GoogleAuth } from 'google-auth-library';
import { ROOT, WORKSPACE, digest, isSlackUser, kstDay, skipReason, validDay } from './slack-journal-input.js';

const minute = 60_000;
const stamp = value => typeof value === 'string' && /^1\d{9}\.\d{6}$/.test(value);
export const inboxPath = channel => ROOT + '/inbox/' + channel;
export const verifiedPath = ROOT + '/eventsVerifiedAt';
export const started = (raw,id) => raw?.scans?.[id]?.startedAt || raw?.updatedAt;

// Only this endpoint needs the signing secret. Never put a bot token in the portal.
export function signingKey(project) {
  const auth = new GoogleAuth({scopes:['https://www.googleapis.com/auth/cloud-platform']});
  let key, expires = 0, pending;
  async function fetchKey() {
    if (!project || !/^[a-z0-9-]+$/.test(project)) throw Error('missing_project');
    const client = await auth.getClient();
    const url='https://secretmanager.googleapis.com/v1/projects/'+project+'/secrets/desk-slack-journal-signing/versions/latest:access';
    const {data} = await client.request({url,timeout:2000,retry:false});
    const value = Buffer.from(data.payload.data,'base64').toString('utf8').trim();
    if (!value) throw Error('missing_key');
    key=value;
    expires=Date.now()+5*minute;
    return key;
  }
  return async () => {
    if (key && Date.now()<expires) return key;
    return pending ||= fetchKey().finally(()=>{pending=undefined;});
  };
}

const topics = [
  ['시설',/(?:\d{1,2}\s*)?강의실|복합기|프린터|인터넷|냉난방|에어컨|공기청정기|정수기|시설|난방|청소|교실|조명|와이파이|누수|수도|전등|문고리|의자|책상|출입문/],
  ['채용',/면접|채용|지원자|구인/],
  ['신규문의',/신규\s*문의|방문\s*상담|입학\s*상담|전화\s*상담|상담|문의/],
  ['교재',/교재|교과서|문제집|워크북|부교재/],
  ['전산',/전산|프로그램|오류|포털|로그인|모니터|시스템|컴퓨터|노트북/],
  ['운영',/문자|전화|연락|안내|전달|인쇄|출력|서류|발송|물품|택배|주문|수리|점검|정리|비품|오픈|마감|공지|접수|테스트|배부|배포|발주|업로드|게시|인수인계|학부모|설명회|자료|채점|신청서|증명서|교무실|데스크|커리큘럼/]
];

// Store only a short work description. For student-facing reports use a
// vocabulary of topics and actions rather than copying identifying details.
export function eventCandidate(event) {
  const {text,channel:channelId,user:slackUserId,ts,thread_ts:threadTs=ts}=event;
  if (typeof text!=='string' || !isSlackUser(slackUserId) || !stamp(threadTs) || threadTs>ts ||
      event.bot_id || event.bot_profile || event.app_id || event.hidden ||
      !['','thread_broadcast','file_share'].includes(event.subtype || '')) return;
  const clean=text.replace(/<[^>]*>|https?:\/\/\S+|:[\w+-]+:/g,' ').replace(/\s+/g,' ').trim();
  if (!clean || skipReason(clean) || /수납|결제|입금|환불|카드|현금|수강료|납부|승인번호|출결|등원|하원|출석|결석|지각|시간표|근무표|비밀번호|인증번호|업무\s*(?:분배|배분|배정|분담)/.test(clean)) return;
  const topic=topics.find(([,re])=>re.test(clean));
  const complete=/(?:완료|했(?:습니다|어요|음)|하였습니다|해두었|드렸|보냈|마쳤|끝냈|받았습니다|이상\s*없|처리함|확인함|전달함|진행함|발송함)/.test(clean);
  const uncertain=/[?？]|미완|아직|미정|예정|대기|진행\s*중|조율|협의|필요|해야|부탁|요청|바랍니다|불가|못했|않았|할게|하겠|해주|주세요|바람|확인\s*중|내일|추후/.test(clean);
  if (!topic && !(threadTs!==ts && complete)) return;
  const actions=[...new Set(clean.match(/교체|연결|테스트|점검|설치|수리|수령|신청|발송|재연락|회신|안내|상담|등록|접수|전달|예약|정리|업로드|수정|배부|확인|문의|진행|처리/g) || [])];
  if (!complete && !uncertain && !actions.length) return;
  const subjects=[...new Set(clean.match(new RegExp(topic?.[1].source || '추가 보고','g')) || ['추가 보고'])];
  const description=[...new Set([...subjects.slice(0,3), ...actions.slice(0,3)])].join(' ');
  const due=clean.match(/(20\d\d-\d\d-\d\d)\s*(?:까지|마감)/)?.[1];
  const target=text.match(/<@([UW][A-Z0-9]+)>/g) || [];
  const assignee=target.length===1 && target[0].slice(2,-1);
  const issue=!complete && validDay(due) && isSlackUser(assignee) && /부탁|담당|요청|해주세요/.test(clean);
  const kind=issue?'issue':complete && !uncertain && topic && !target.length && !/드려줘|부탁|해줘|하면|미처리|어떻게|예정|하실|되지 않|취소 요청/.test(clean)?'done':'review';
  const summary=description+(kind==='done'?' 완료':kind==='issue'?' 요청':' · 원문 확인');
  return {channelId,slackUserId,ts,threadTs,category:topic?.[0] || '일반',kind,summary,
    ...(issue?{dueDate:due,workerSlackId:assignee}:{})};
}

// The signed inbox and the hourly scanner intentionally do not share a cursor.
// An event is not evidence that all earlier messages were delivered.
export async function receiveEvent(store,body,ms) {
  const e=body?.event;
  if (body?.type!=='event_callback' || body.team_id!==WORKSPACE || body.api_app_id!=='A0D13KZSB5E' || e?.type!=='message' ||
      e.channel_type!=='channel' || !/^C[A-Z0-9]{7,19}$/.test(e.channel) || !stamp(e.ts) ||
      Number(e.ts)*1000>ms+5*minute || Number(e.ts)*1000<ms-48*60*minute) return;
  const raw=await store.get(ROOT+'/settings');
  if (!raw?.enabled || !Object.values(raw.channels || {}).some(c=>c.id===e.channel) ||
      !(Number(e.ts)*1000>=Date.parse(started(raw,e.channel)))) return;
  const item=eventCandidate(e);
  if (!item) return;
  const key=digest([WORKSPACE,e.channel,e.ts]);
  const dateKey=kstDay(Number(e.ts)*1000);
  await store.transaction(inboxPath(e.channel),prior=>{
    const data=prior || {};
    for(const [id,row] of Object.entries(data)) {
      if (Number(row.item.ts)*1000<ms-48*60*minute) delete data[id];
    }
    data[key] ||= {dateKey,item,startedAt:started(raw,e.channel)};
    return data;
  });
}

export function slackEvents({store,secret,clock=Date.now}) {
  return async (req,res)=>{
    const ts=req.get('x-slack-request-timestamp'), signature=req.get('x-slack-signature');
    const ms=clock();
    if (!Buffer.isBuffer(req.body) || !/^\d{10}$/.test(ts) || Math.abs(ms-Number(ts)*1000)>5*minute ||
        !/^v0=[a-f0-9]{64}$/.test(signature)) return res.sendStatus(401);
    try {
      const expected=createHmac('sha256',await secret()).update('v0:'+ts+':').update(req.body).digest();
      if (!timingSafeEqual(expected,Buffer.from(signature.slice(3),'hex'))) return res.sendStatus(401);
      let body;
      try { body=JSON.parse(req.body.toString('utf8')); } catch { return res.sendStatus(400); }
      if (body?.type==='url_verification' && typeof body.challenge==='string' && body.challenge.length<=512) {
        await store.set(verifiedPath,new Date(ms).toISOString());
        return res.json({challenge:body.challenge});
      }
      await receiveEvent(store,body,ms);
      return res.status(200).end();
    } catch {
      // Slack retries a failed delivery. Never log request bodies or key errors.
      return res.sendStatus(503);
    }
  };
}
