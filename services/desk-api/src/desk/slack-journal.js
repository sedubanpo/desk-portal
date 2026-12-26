import { newId, workerKey } from './normalizers.js';
import { MAX_BATCH, ROOT, WORKSPACE, InputError, brief, canRead, category, check, digest, employeeList, fields,
  isAdmin, kstDay, parseSource, schema, settingsInput, skipReason, targetInput, validDay } from './slack-journal-input.js';
import { findExact, ownTargets, registerReviewed, targetRow } from './slack-journal-register.js';
import { inboxPath, started, verifiedPath } from './slack-journal-events.js';
import { carryScans, recordScan, scanInfo, validWindow } from './slack-journal-scan.js';

const configPath = ROOT + '/settings';
const threadPath = id => ROOT + '/threads/' + id;
const dayPath = dateKey => ROOT + '/byDay/' + dateKey;
const idPattern = /^[a-f0-9]{64}$/;
const entries = thread => Object.values(thread?.items || {});
const targetKey = t => t ? [t.type,t.dateKey,t.id].join('/') : '';
const sameWorker = (a,b) => !!a && !!b && workerKey(a) === workerKey(b);
const completed = row => ['registered','linked'].includes(row.status);
const error = message => ({success:false,message});
const protect = fn => async (input={}, actor={}) => {
  try {
    check(canRead(actor), '데스크 계정으로 로그인해 주세요.');
    return await fn(input,actor);
  } catch (e) {
    if (e instanceof InputError) return error(e.message);
    throw e;
  }
};
const admin = fn => protect((input,actor) => {
  check(isAdmin(actor),'관리자만 직원 연결과 Slack 수집을 관리할 수 있습니다.');
  return fn(input,actor);
});

function config(raw) {
  return {enabled:raw?.enabled === true, revision:raw?.revision || '',
    mappings:Object.values(raw?.mappings || {}), channels:Object.values(raw?.channels || {})};
}

function ownerOf(row,ctx) {
  if (completed(row)) return ctx.staff.find(s=>s.uid===row.plan.workerUid);
  const uid = row.assignment?.uid || ctx.settings.mappings.find(m=>m.slackUserId === row.source.workerSlackId)?.uid;
  // Changing a mapping never silently transfers pending work to a different employee.
  if (!row.assignment && row.workerUid && row.workerUid !== uid) return null;
  return ctx.staff.find(s=>s.uid === uid);
}
// A reply to a routing-only post may be the first real completion. A reply
// about an earlier task by the same worker should continue that task.
function related(item, thread, uid) {
  if (!uid || item.target || (item.kind!=='update' && item.source.ts===item.source.threadTs)) return [];
  return entries(thread).filter(r=>r.source.ts<item.source.ts && r.status!=='dismissed' &&
    (r.plan?.workerUid || r.assignment?.uid || r.workerUid)===uid &&
    (item.kind!=='issue' || (r.plan?.target ? r.plan.target.type==='task' : r.kind==='issue')));
}
function forOwner(actor,person) {
  return !!person && person.uid === actor.uid && sameWorker(person.name, actor.name);
}
function sameInput(a,b) {
  return ['kind','summary','category','dueDate','dateKey'].every(k=>a[k]===b[k]) &&
    a.source.workerSlackId === b.source.workerSlackId && a.source.slackUserId === b.source.slackUserId &&
    targetKey(a.target) === targetKey(b.target);
}

export function createSlackJournalMethods({store,loadStaffDirectory,now,journalPath,pendingPath}) {
  async function context(fresh=false) {
    const [raw,people] = await Promise.all([store.get(configPath), loadStaffDirectory({fresh})]);
    return {raw,settings:config(raw),staff:employeeList(people)};
  }
  const readDay = date => store.get(journalPath+'/'+date);
  const date = input => {
    check(validDay(input.dateKey),'업무 날짜를 확인해 주세요.');
    return input.dateKey;
  };

  const getDeskSlackJournalContext = admin(async () => {
    const [{raw,settings,staff},directory]=await Promise.all([context(true),store.get(ROOT+'/directory')]);
    const latest = await Promise.all(settings.channels.map(async c=>({
      channelId:c.id, lastMessageTs:await store.get(ROOT+'/latest/'+c.id) || ''
    })));
    const options = config(directory);
    return {success:true,workspace:WORKSPACE,scan:scanInfo(raw,now(),true),directory:{revision:options.revision,channels:options.channels,
      mappings:options.mappings.filter(m=>staff.some(s=>s.uid===m.uid))},today:kstDay(Date.parse(now())),schema,staff,latest,
      ...settings, mappings:settings.mappings.filter(m=>staff.some(p=>p.uid===m.uid)),
      inactiveCount:settings.mappings.filter(m=>!staff.some(p=>p.uid===m.uid)).length};
  });
  const saveDeskSlackJournalSettings = admin(async (input,actor) => {
    const staff=employeeList(await loadStaffDirectory({fresh:true}));
    const next = settingsInput(input, staff);
    const revision=newId(), at=now();
    const result=await store.transaction(configPath, raw=>{
      if ((raw?.revision || '') !== input.revision) return raw ?? null;
      return {...next,scans:carryScans(raw,next,at),revision,updatedAt:at,updatedByUid:actor.uid};
    });
    return result?.revision === revision ? {success:true,revision} : error('다른 관리자가 연결 설정을 변경했습니다. 새로고침 후 확인하세요.');
  });

  const saveDeskSlackJournalScan = admin(input=>recordScan(store,configPath,input,now(),newId()));

  async function prepare(input, expectedRevision) {
    fields(input,['dateKey','items','previewDigest','window']);
    const dateKey = date(input);
    const ctx = await context(true);
    const stamp = now();
    check(ctx.settings.enabled,'관리자가 Slack 채널 연결을 활성화해야 합니다.');
    check(expectedRevision===undefined || expectedRevision===ctx.settings.revision,'연결 설정이 변경되었습니다. 다시 수집하세요.');
    check(dateKey <= kstDay(Date.parse(stamp)), '미래 날짜에는 업무 보고를 수집할 수 없습니다.');
    check(Array.isArray(input.items) && input.items.length && input.items.length<=MAX_BATCH, '한 번에 1~20건을 보내세요.');
    const rows=input.items.map(r=>parseSource(r,dateKey,ctx.settings,ctx.staff,stamp));
    if (input.window !== undefined) {
      const w=input.window;
      check(validWindow(ctx.raw,w,stamp) && rows.every(r=>r.source.channelId===w.channelId &&
        r.source.ts>=w.fromTs && r.source.ts<=w.untilTs),'현재 채널의 자동 수집 범위를 다시 확인하세요.');
    }
    check(new Set(rows.map(r=>r.id)).size===rows.length, '같은 메시지와 순번이 반복되었습니다.');
    const roots=new Map();
    for(const r of rows) {
      const key=r.messageId;
      check(!roots.has(key) || roots.get(key)===r.threadId,'같은 원문의 스레드 ID가 다릅니다.');
      roots.set(key,r.threadId);
    }
    const stored = new Map();
    await Promise.all([...new Set(rows.map(r=>r.threadId))].map(async k=>stored.set(k,await store.get(threadPath(k)))));
    await Promise.all([...roots].map(async ([key,id])=>{
      const binding=await store.get(ROOT+'/sources/'+key);
      check(!binding || binding===id,'이 메시지의 기존 스레드 ID와 다릅니다.');
    }));
    const results = rows.map(r=>{
      const prior=stored.get(r.threadId)?.items?.[r.id];
      if(prior) return {id:r.id,status:'duplicate',dateKey:prior.dateKey,changed:!sameInput(prior,r),currentStatus:prior.status};
      if(r.kind==='skip') return {id:r.id,status:'excluded',reason:r.reason};
      const priorRows = related(r,stored.get(r.threadId),r.workerUid);
      const follow = r.kind==='update' || r.target || priorRows.length;
      const pending = r.reasons.length || (follow && !r.target && new Set(priorRows.filter(completed).map(t=>targetKey(t.plan.target))).size!==1);
      return {id:r.id,status:pending ? 'review':'draft',kind:follow ? 'update':r.kind,worker:r.worker,
        summary:r.summary,category:r.category,dueDate:r.dueDate,permalink:r.source.permalink,reasons:r.reasons};
    });
    // No current queue state in the signature. A lost reply may be safely retried even
    // after the draft was stored. A change of staff, channel, date or input invalidates it.
    return {rows,results,previewDigest:digest([ctx.settings.revision,rows,input.window || null])};
  }

  const previewDeskSlackJournal = admin(async input=>{
    const {results,previewDigest}=await prepare(input);
    return {success:true,previewDigest,results,registration:'worker_confirmation_required'};
  });
  const saveDeskSlackJournalDrafts = admin(async (input,actor) => {
    const prepared=await prepare(input);
    check(input.previewDigest===prepared.previewDigest, '대상 직원이나 내용이 바뀌었습니다. 미리보기를 다시 확인하세요.');
    return stage(prepared,actor);
  });

  async function stage({rows,results},actor) {
    const savedAt=now();
    for (const [index,row] of rows.entries()) {
      if (row.kind==='skip' || results[index].status==='duplicate') continue;
      const {messageId,threadId,id,dateKey}=row;
      const bound=await store.transaction(ROOT+'/sources/'+messageId,prior=>prior || threadId);
      check(bound===threadId,'원문이 다른 스레드에 이미 연결되어 있습니다.');
      // Index first. A failed append leaves only a harmless empty pointer; an
      // acknowledged draft is always discoverable by the reviewing worker.
      await store.set(dayPath(dateKey)+'/'+threadId,true);
      const revision=newId();
      const thread=await store.transaction(threadPath(threadId), raw=>{
        const data=raw || {};
        if (data.items?.[id]) return data;
        (data.items ||= {})[id]={ ...row, revision, status:'pending',submittedAt:savedAt,submittedByUid:actor.uid };
        return data;
      });
      const item=thread?.items?.[id];
      if (!item) throw Error('slack_draft_not_committed');
      results[index]={id,dateKey:item.dateKey,status:item.revision===revision ? 'pending':'duplicate',
        currentStatus:item.status,changed:!sameInput(item,row)};
      await store.transaction(ROOT+'/latest/'+row.source.channelId, previous=>
        !previous || previous<row.source.ts ? row.source.ts : previous);
    }
    return {success:true,dateKey:rows[0].dateKey,results,registration:'worker_confirmation_required'};
  }

  // A worker can drain only the server's authenticated event inbox, never
  // supply Slack content on behalf of another worker or move the hourly scan.
  const saveDeskSlackJournalNow = protect(async (input,actor)=>{
    fields(input,['dateKey','clientRequestId']);
    const dateKey=date(input);
    const ms=Date.parse(now());
    check(dateKey<=kstDay(ms),'미래 날짜에는 수집할 수 없습니다.');
    const [raw,verified]=await Promise.all([store.get(configPath),store.get(verifiedPath)]);
    check(raw?.enabled,'관리자가 Slack 채널 연결을 활성화해야 합니다.');
    check(verified,'Slack 즉시 수집 연결을 확인해 주세요. 정기 수집은 그대로 진행됩니다.');
    const channels=config(raw).channels;
    const lists=await Promise.all(channels.map(async ({id})=>{
      const inbox=await store.get(inboxPath(id));
      return Object.entries(inbox || {}).filter(([key,row])=>row.dateKey===dateKey &&
        row.startedAt===started(raw,id) && row.item.channelId===id && idPattern.test(key) &&
        Number(row.item.ts)*1000>=ms-48*60*60_000).map(([key,row])=>({key,item:row.item}));
    }));
    const pending=lists.flat().sort((a,b)=>a.item.ts.localeCompare(b.item.ts));
    let added=0, duplicates=0;
    for (let i=0;i<pending.length;i+=MAX_BATCH) {
      const batch=pending.slice(i,i+MAX_BATCH);
      const prepared=await prepare({dateKey,items:batch.map(r=>r.item)},raw.revision);
      const {results}=await stage(prepared,actor);
      const remove={};
      for (const [n,r] of results.entries()) {
        if (r.status==='pending') added++;
        if (r.status==='duplicate') duplicates++;
        remove[batch[n].item.channelId+'/'+batch[n].key]=null;
      }
      // A failed append leaves its batch retryable. Deleting specific keys
      // preserves reports received while the button was running.
      await store.update(ROOT+'/inbox',remove);
    }
    return {success:true,dateKey,added,duplicates,checkedAt:now(),registration:'worker_confirmation_required'};
  });

  async function view(item,thread,ctx,actor,loadDay) {
    const person = ownerOf(item,ctx);
    const uid = item.plan?.workerUid || person?.uid;
    const name = item.plan?.worker || person?.name;
    const own=forOwner(actor,person) && actor.uid === uid;
    if (!isAdmin(actor) && !own) return null;
    const enabled=ctx.settings.enabled && ctx.settings.channels.some(c=>c.id===item.source.channelId);
    const result={id:item.id,threadId:item.threadId,revision:item.revision,dateKey:item.dateKey,status:item.status,
      worker:name || item.worker,workerUid:uid || '',canReview:own && enabled,
      summary:item.plan?.summary || item.summary, category:item.plan?.category || item.category,
      dueDate:item.plan?.dueDate || item.dueDate || '',kind:item.plan?.kind || item.kind,
      channelName:item.source.channelName,ts:item.source.ts,threadTs:item.source.threadTs,part:item.source.part,permalink:item.source.permalink,
      ...(isAdmin(actor) ? {slackUserId:item.source.workerSlackId,canAssign:item.status==='pending'} : {})};
    if (item.status!=='pending') {
      if (item.plan?.target) {
        result.target=item.plan.target;
        const day = await loadDay(result.target.dateKey);
        const receipt=day?.slackReports?.[result.target.type]?.[result.target.id]?.[item.id];
        result.verified=receipt?.reviewId===item.plan.reviewId;
        result.current=targetRow(day,result.target,item.plan.worker);
      }
      return result;
    }
    const reasons=(item.reasons || []).filter(r=>r!=='직원 연결 필요');
    if (!person) reasons.push('직원 연결 필요');
    if (!enabled) reasons.push('채널 연결 중지');
    const existing = person ? await loadDay(item.dateKey) : {};
    const exact=person ? findExact(existing,item.dateKey,name,item.summary) : [];
    const targets = new Map();
    const priorRows=related(item,thread,uid);
    const follow=item.kind==='update' || priorRows.length;
    if (item.target) targets.set(targetKey(item.target),item.target);
    else if (follow) {
      for(const r of priorRows) {
        if (completed(r)) targets.set(targetKey(r.plan.target),r.plan.target);
      }
    }
    if (!targets.size) for (const t of exact) targets.set(targetKey(t),targetInput({type:t.type,dateKey:t.dateKey,id:t.id}));
    const links = [];
    if (person) for (const t of targets.values()) {
      const match=targetRow(await loadDay(t.dateKey),t,name);
      if(match) links.push(match);
    }
    if (links.length===1 && targets.size===1) result.suggested=links[0];
    if (follow || targets.size || exact.length) {
      result.kind='update';
      if (!result.suggested) reasons.push('연결할 기존 업무 확인 필요');
    }
    result.reasons=reasons;
    if (own) {
      const choices=ownTargets(existing,item.dateKey,name);
      result.choices=[...links,...choices.filter(t=>!links.some(l=>targetKey(l)===targetKey(t)))];
    }
    return result;
  }

  const getDeskSlackJournalReview = protect(async (input,actor)=>{
    const dateKey = date(input);
    const [index,verified]=await Promise.all([store.get(dayPath(dateKey)),store.get(verifiedPath)]);
    if (!index) {
      const raw=await store.get(configPath);
      return {success:true,dateKey,enabled:raw?.enabled===true,instantVerified:!!verified,admin:isAdmin(actor),scan:scanInfo(raw,now()),items:[]};
    }
    const ctx=await context();
    const days=new Map();
    const loadDay=key=>{
      if (!days.has(key)) days.set(key,readDay(key));
      return days.get(key);
    };
    const items=[];
    await Promise.all(Object.keys(index || {}).filter(id=>idPattern.test(id)).map(async key=>{
      const thread=await store.get(threadPath(key));
      for (const item of entries(thread)) {
        if (item.dateKey !== dateKey) continue;
        const visible=await view(item,thread,ctx,actor,loadDay);
        if (visible) items.push(visible);
      }
    }));
    return {success:true,dateKey,enabled:ctx.settings.enabled,instantVerified:!!verified,admin:isAdmin(actor),scan:scanInfo(ctx.raw,now()),
      items:items.sort((a,b)=>a.ts.localeCompare(b.ts)||a.part-b.part||a.id.localeCompare(b.id))};
  });

  async function decide(input,dateKey,ctx,actor) {
    fields(input,['id','threadId','revision','action','uid','summary','category','dueDate','kind','target','targetVersion','checked']);
    const {id,threadId,revision,action} = input;
    check(idPattern.test(id) && idPattern.test(threadId) && typeof revision==='string' && revision,
      '검토할 초안을 확인해 주세요.');
    const path=threadPath(threadId);
    const thread=await store.get(path);
    const current=thread?.items?.[id];
    check(current && current.dateKey===dateKey, '이 날짜의 확인 대상이 아닙니다.');
    const person=ownerOf(current,ctx);
    const own=forOwner(actor,person);
    check(own || isAdmin(actor),'본인의 초안만 검토할 수 있습니다.');
    if (completed(current) || current.status==='dismissed') {
      return {id,status:current.status,alreadyProcessed:true,...(current.plan?.target ? {target:current.plan.target} : {})};
    }
    check(current.revision===revision, '먼저 처리된 내용이 있습니다. 다시 불러오세요.');
    const at=now();
    if (action==='dismiss' || action==='assign') {
      check(current.status==='pending','이미 등록 중인 초안입니다.');
      const next=newId();
      const employee=ctx.staff.find(s=>s.uid===input.uid);
      if (action==='assign') check(isAdmin(actor) && employee,'담당 근무자를 확인해 주세요.');
      const changed=await store.transaction(path,root=>{
        const row=root?.items?.[id];
        if (row?.revision!==revision || row.status!=='pending') return root ?? null;
        if (action==='assign') row.assignment={ uid:employee.uid, by:actor.uid, at };
        else Object.assign(row,{status:'dismissed',dismissedAt:at,dismissedByUid:actor.uid});
        row.revision=next;
        return root;
      });
      check(changed?.items?.[id]?.revision===next,'다른 창에서 먼저 처리했습니다.');
      return {id,status:changed.items[id].status};
    }
    check(action==='register' && own, '담당 근무자 본인이 확인해야 등록됩니다.');
    check(ctx.settings.enabled && ctx.settings.channels.some(c=>c.id===current.source.channelId),'채널 연결이 중지되었습니다.');
    let candidate=current;
    if (current.status==='pending') {
      const row=await view(current,thread,ctx,actor,readDay);
      check(input.uid===person.uid,'담당자가 변경되었습니다. 새로고침해 주세요.');
      const {kind}=input;
      check(['done','issue','update'].includes(kind),'업무 유형을 선택해 주세요.');
      const summary=brief(input.summary);
      const exclusion=skipReason(summary);
      check(!exclusion,exclusion);
      const group=category(input.category);
      check(!group.startsWith('__') && !['공동업무','루틴업무'].includes(person.name),'개인 업무 분류를 선택해 주세요.');
      check(!row.reasons.length || input.checked===true,'보류 사유를 확인한 뒤 개별 선택하세요.');
      check(row.kind!=='update' || kind==='update', '추가 보고는 기존 기록을 선택해 연결하세요.');
      if (kind==='issue') check(validDay(input.dueDate),'업무 이슈에는 담당자와 기한이 필요합니다.');
      let target,targetVersion='';
      if(kind==='update') {
        target=targetInput(input.target);
        const choice=row.choices.find(t=>targetKey(t)===targetKey(target));
        check(choice && choice.version===input.targetVersion, '연결할 기록을 다시 확인해 주세요.');
        targetVersion=choice.version;
      } else {
        check(!input.target, '기존 기록과 새 업무를 동시에 등록할 수 없습니다.');
        target={type:kind==='done'?'memo':'task',id:'slack_'+id,dateKey};
      }
      const plan={reviewId:newId(),kind,worker:person.name,workerUid:person.uid,category:group,
        summary,dueDate:kind==='issue'?input.dueDate:'',at,target,targetVersion};
      const locked=await store.transaction(path,data=>{
        const stored=data?.items?.[id];
        if (stored?.status!=='pending' || stored.revision!==revision) return data ?? null;
        stored.plan=plan;
        stored.status='processing';
        return data;
      });
      candidate=locked?.items?.[id];
      check(candidate?.plan?.reviewId===plan.reviewId,'다른 창에서 먼저 검토했습니다.');
    }
    // A lost response resumes the frozen plan. A retry cannot change the selected
    // target or silently register the same Slack report on a different work day.
    const plan=candidate.plan;
    check(plan?.workerUid===actor.uid && sameWorker(actor.name,plan.worker),'최초 확인한 담당자만 다시 시도할 수 있습니다.');
    const result=await registerReviewed({store,journalPath,pendingPath},candidate);
    const saved=await store.transaction(path,raw=>{
      const row=raw?.items?.[id];
      if (row?.status!=='processing' || row.plan?.reviewId!==plan.reviewId) return raw ?? null;
      if (result.success) {
        row.status=plan.kind==='update'?'linked':'registered';
        row.registeredAt=at;
      } else {
        row.status='pending';
        delete row.plan;
        row.revision=newId();
      }
      return raw;
    });
    check(result.success,result.message);
    check(completed(saved.items[id]),'저장 결과를 다시 확인해 주세요.');
    return {id,status:saved.items[id].status,target:result.target};
  }

  const saveDeskSlackJournalReview = protect(async(input,actor)=>{
    fields(input,['dateKey','items','clientRequestId']);
    const dateKey=date(input);
    check(Array.isArray(input.items) && input.items.length>0 && input.items.length<=MAX_BATCH &&
      new Set(input.items.map(i=>i?.id)).size===input.items.length, '서로 다른 초안을 1~20건 선택하세요.');
    const ctx=await context(true);
    const results=[];
    for(const item of input.items) {
      try {
        results.push(await decide(item,dateKey,ctx,actor));
      } catch(e) {
        results.push({id:item?.id || '',status:e instanceof InputError?'rejected':'unknown',
          message:e instanceof InputError?e.message:'저장 결과를 다시 조회한 뒤 미확인 건만 재시도하세요.'});
      }
    }
    return {success:results.every(r=>!r.message),dateKey,results};
  });

  // The collecting session may refresh the picker, never the allowlist, worker
  // assignments or publication permission. Only a portal administrator opts in.
  const saveDeskSlackJournalDirectory = admin(async(input,actor)=>{
    fields(input,['workspace','channels','mappings','expectedRevision']);
    check(input.workspace===WORKSPACE && Array.isArray(input.channels) && input.channels.length<=100,
      'Slack 워크스페이스와 채널 목록을 확인해 주세요.');
    const staff=employeeList(await loadStaffDirectory({fresh:true}));
    const names=new Set();
    const channels=input.channels.map(c=>{
      check(!names.has(c?.id),'같은 채널을 두 번 보낼 수 없습니다.');
      names.add(c?.id);
      return settingsInput({revision:'',enabled:false,channels:[c],mappings:[]},staff).channels[0];
    });
    const {mappings}=settingsInput({revision:'',enabled:false,channels:[],mappings:input.mappings},staff);
    const revision=newId(), updatedAt=now();
    const saved=await store.transaction(ROOT+'/directory',prior=>{
      if ((prior?.revision || '')!==input.expectedRevision) return prior ?? null;
      return {revision,channels,mappings,updatedAt,updatedByUid:actor.uid};
    });
    return saved?.revision===revision ? {success:true,revision,channelCount:channels.length,
      mappingCount:mappings.length,settingsUnchanged:true} : error('목록이 변경되었습니다. 설정을 다시 확인하세요.');
  });
  return {getDeskSlackJournalContext,saveDeskSlackJournalSettings,previewDeskSlackJournal,saveDeskSlackJournalDrafts,
    getDeskSlackJournalReview,saveDeskSlackJournalReview,saveDeskSlackJournalNow,saveDeskSlackJournalDirectory,saveDeskSlackJournalScan};
}
