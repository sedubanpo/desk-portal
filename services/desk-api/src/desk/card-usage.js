import { createHash } from 'node:crypto';
import { ApiError } from '../http.js';
import { SUPPLY_BRANCHES } from './normalizers.js';

const branches = new Set(['', '공통', ...SUPPLY_BRANCHES, '3관']);

const bad = message => new ApiError(400, 'invalid_card_usage', message);
const validMonth = value => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const validId = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
function text(value, limit, label, required = false) {
  if (value != null && typeof value !== 'string') throw bad(label + ' 값을 확인해 주세요.');
  const cleaned = (value || '').trim();
  if (cleaned.length > limit || (required && !cleaned)) throw bad(label + ' 값을 확인해 주세요.');
  return cleaned;
}

function entryFields(input) {
  const date = input.date;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0,10) !== date) throw bad('사용일을 확인해 주세요.');
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0 || input.amount > 9999999999) throw bad('사용 금액은 1원 이상 정수로 입력해 주세요.');
  if (!branches.has(input.branch)) throw bad('사용 관을 선택해 주세요.');
  const receipt = text(input.receipt, 2048, '영수증 링크');
  if (receipt) {
    let url;
    try { url = new URL(receipt); } catch { throw bad('영수증의 HTTPS 주소를 입력해 주세요.'); }
    if (url.protocol !== 'https:' || url.username || url.password) throw bad('영수증의 HTTPS 주소를 입력해 주세요.');
  }
  const card=text(input.card, 80, '카드명');
  if (/(?:\d[ -]?){13,19}/.test(card)) throw bad('카드는 이름 또는 끝 네 자리로 입력해 주세요.');
  return { date, branch:input.branch, item:text(input.item, 160, '구매물품', true), amount:input.amount,
    card, payer:text(input.payer, 80, '지출 담당자'), approval:text(input.approval, 80, '승인번호'),
    receipt, memo:text(input.memo, 500, '비고') };
}

export function createCardUsageHandlers({ firestore, now = () => new Date().toISOString() }) {
  const entries = firestore.collection('deskCardUsage');
  function prepareImport(input) {
    if (!Array.isArray(input.rows) || !input.rows.length || input.rows.length > 25) throw bad('한 번에 1~25건을 선택해 주세요.');
    return input.rows.map(row => {
      if (!row || typeof row!=='object') throw bad('CSV 행 데이터를 확인해 주세요.');
      const fields = entryFields(row);
      if (!Number.isSafeInteger(row.occurrence) || row.occurrence < 1 || row.occurrence > 10000) throw bad('CSV 행 번호를 확인해 주세요.');
      const identity = [fields.date, fields.item, fields.amount, fields.card, fields.payer, fields.approval, row.occurrence];
      const hash = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0,32);
      const id = [hash.slice(0,8),hash.slice(8,12),hash.slice(12,16),hash.slice(16,20),hash.slice(20)].join('-');
      return { fields, ref:entries.doc(id) };
    });
  }
  return {
    async getDeskCardUsageImportPreview(input) {
      const items=prepareImport(input);
      const snapshots=await firestore.getAll(...items.map(item=>item.ref));
      return {success:true, exists:snapshots.map(snap=>snap.exists)};
    },
    async importDeskCardUsage(input, actor) {
      const items=prepareImport(input);
      // One transaction per chunk; any retry skips rows already committed by any desk.
      const outcomes=await firestore.runTransaction(async tx=>{
        const snapshots=await Promise.all(items.map(item=>tx.get(item.ref)));
        const seen=new Set();
        const stamp=now();
        return items.map(({fields,ref},index)=>{
          if (snapshots[index].exists || seen.has(ref.path)) return 'existing';
          seen.add(ref.path);
          tx.set(ref,{...fields, month:fields.date.slice(0,7),version:1,createdAt:stamp,updatedAt:stamp,
            createdByUid:actor.uid,updatedByUid:actor.uid,updatedBy:actor.name||''});
          return 'saved';
        });
      });
      return {success:true,outcomes};
    },
    async getDeskCardUsage({ month }) {
      if (!validMonth(month)) throw bad('조회 월을 확인해 주세요.');
      const snapshot = await entries.where('month','==',month).get();
      const rows = snapshot.docs.map(doc => {
        const row = doc.data();
        return { id:doc.id, date:row.date, item:row.item, branch:row.branch, amount:row.amount, memo:row.memo || '',
          card:row.card || '', payer:row.payer || '', approval:row.approval || '', receipt:row.receipt || '',
          version:row.version, updatedBy:row.updatedBy || '' };
      }).sort((a,b)=>b.date.localeCompare(a.date) || a.item.localeCompare(b.item,'ko') || a.id.localeCompare(b.id));
      return { success:true, rows };
    },
    async saveDeskCardUsage(input, actor) {
      if (!validId(input.id) || !validId(input.clientRequestId)) throw bad('저장 요청 번호를 확인해 주세요.');
      if (!Number.isSafeInteger(input.version) || input.version < 0) throw bad('저장할 기록을 다시 열어 주세요.');
      const fields = entryFields(input);
      const ref = entries.doc(input.id);
      await firestore.runTransaction(async tx => {
        const previous = (await tx.get(ref)).data();
        if (previous?.lastRequestId === input.clientRequestId && previous.updatedByUid === actor.uid &&
            Object.entries(fields).every(([key,value])=>previous[key] === value)) return;
        if ((previous?.version || 0) !== input.version) throw new ApiError(409,'card_usage_conflict','다른 근무자가 먼저 변경했습니다. 목록을 새로고침하고 다시 열어 주세요.');
        const stamp = now();
        tx.set(ref, { ...fields, month:fields.date.slice(0,7), version:input.version+1, lastRequestId:input.clientRequestId,
          createdAt:previous?.createdAt || stamp, createdByUid:previous?.createdByUid || actor.uid,
          updatedAt:stamp, updatedByUid:actor.uid, updatedBy:actor.name || '' });
      });
      return { success:true, id:input.id, month:fields.date.slice(0,7) };
    }
  };
}
