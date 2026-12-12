import { randomBytes } from 'node:crypto';
import { ApiError } from '../http.js';
import { hash } from './model.js';

// Only a digest is stored. The fragment never goes into HTTP paths or referrers.
export function calendarLinks(db) {
  const links = () => db.collection('deskSCalendarLinks');
  return {
    async create(uid) {
      const token = randomBytes(32).toString('base64url');
      const id = hash(token);
      const createdAt = Date.now();
      await links().doc(id).create({ createdBy:uid, createdAt });
      return { token, id, createdAt };
    },
    async list(uid) {
      const docs = await links().where('createdBy', '==', uid).get();
      return docs.docs.map(d => ({ id:d.id, createdAt:d.get('createdAt') }))
        .sort((a,b) => b.createdAt - a.createdAt);
    },
    async revoke(id, uid) {
      if (!/^[a-f0-9]{64}$/.test(id)) throw new ApiError(400, 'bad_link', '링크를 확인해 주세요.');
      const ref = links().doc(id);
      await db.runTransaction(async tx => {
        const record = await tx.get(ref);
        if (!record.exists) return;
        if (record.get('createdBy') !== uid) throw new ApiError(403, 'link_owner', '직접 만든 링크만 해제할 수 있습니다.');
        tx.delete(ref);
      });
    },
    async check(token) {
      if (!/^[\w-]{43}$/.test(token) || !(await links().doc(hash(token)).get()).exists) {
        throw new ApiError(403, 'link_closed', '유효하지 않거나 해제된 링크입니다. 새 링크를 요청해 주세요.');
      }
    }
  };
}

// Never fetch the staff directory or assignments for a shared view.
export function sharedCalendar(pages) {
  const items = pages.filter(t => t.start).map(({id,title,start,end,category,priority,status,schools,branch,repeat}) =>
    ({id:hash(id).slice(0,32),title,start,end,category,priority,status,schools,branch,repeat}));
  const values = k => [...new Set(items.map(item=>item[k]).filter(Boolean))];
  return { items, options:{category:values('category'),status:values('status')} };
}
