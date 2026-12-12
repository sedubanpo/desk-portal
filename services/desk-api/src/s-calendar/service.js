import { randomUUID } from 'node:crypto';
import { ApiError } from '../http.js';
import { SOURCE, pageId, hash, choices, readPage, parseItem, properties, conflict, invalid } from './model.js';

const source = '/data_sources/' + SOURCE;
const assignments = 'deskSCalendarAssignments';
const busy = () => new ApiError(409, 'calendar_busy', '다른 근무자가 이 업무를 저장하고 있습니다. 잠시 후 새로고침해 주세요.');

// Never run a Notion mutation inside a retried Firestore transaction.
export function createCalendarStore(db) {
  const doc = id => db.collection(assignments).doc(id);
  return {
    async load(ids) {
      const values = new Map();
      for (let i = 0; i < ids.length; i += 200) {
        const snapshots = await db.getAll(...ids.slice(i, i + 200).map(doc));
        for (const s of snapshots) if (s.exists) values.set(s.id, s.data());
      }
      return values;
    },
    async withLock(key, work) {
      const lock = db.collection('deskSCalendarLocks').doc(hash(key));
      const lease = randomUUID();
      await db.runTransaction(async tx => {
        const old = (await tx.get(lock)).data();
        if (old?.until > Date.now()) throw busy();
        tx.set(lock, { lease, until: Date.now() + 180000 });
      });
      const finish = (id, data) => db.runTransaction(async tx => {
        if ((await tx.get(lock)).data()?.lease !== lease) throw busy();
        if (id) tx.set(doc(id), data);
        tx.delete(lock);
      });
      try {
        const { page, assignment } = await work();
        const item = readPage(page, assignment);
        await finish(item.id, assignment);
        return item;
      } catch (err) {
        await finish().catch(() => {});
        throw err;
      }
    }
  };
}

export function createCalendarService({ notion, store, loadStaffDirectory }) {
  async function roster() {
    return (await loadStaffDirectory())
      .filter(user => user.status === 'ACTIVE' && user.uid && user.name && ['STAFF','ADMIN','DESK'].includes(user.role))
      .map(({ uid, name }) => ({ uid, name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  }
  async function fetchPages() {
    const pages = new Map();
    let cursor;
    do {
      const batch = await notion(source + '/query', 'POST', { page_size: 100, ...(cursor ? {start_cursor:cursor} : {}) });
      for (const page of batch.results) {
        if (!page.archived && !page.in_trash) pages.set(pageId(page.id), page);
      }
      cursor = batch.has_more ? batch.next_cursor : null;
    } while (cursor);
    return pages;
  }
  async function list() {
    const [schema, staff, pages] = await Promise.all([notion(source), roster(), fetchPages()]);
    const options = choices(schema);
    const privateData = await store.load([...pages.keys()]);
    return { options, staff, items: Array.from(pages, ([id, page]) => readPage(page, privateData.get(id))) };
  }
  async function save(body, actor, requestKey) {
    const id = body.id ? pageId(body.id) : '';
    const origin = body.origin ? pageId(body.origin) : '';
    if ((origin && id) || (id && (typeof body.version !== 'string' || !body.version))) throw invalid('업무를 다시 열어 주세요.');
    const [schema, staff] = await Promise.all([notion(source), roster()]);
    const options = choices(schema);
    const key = origin
      ? origin + '/' + body.item?.start + '/' + hash([body.item?.branch, Array.isArray(body.item?.schools) ? [...body.item.schools].sort() : []]).slice(0, 16)
      : hash([actor.uid, requestKey]);
    const rev = hash([actor.uid, requestKey, body]);
    return store.withLock(id || key, async () => {
      let page, before, prior;
      if (id) {
        page = await notion('/pages/' + id);
        prior = (await store.load([id])).get(id);
        before = readPage(page, prior);
        if (prior?.rev === rev) return { page, assignment: prior };
      }
      const item = parseItem(body.item, options, staff, before);
      if (origin) {
        if (!item.start) throw invalid('새 회차의 날짜를 선택해 주세요.');
        readPage(await notion('/pages/' + origin));
      }
      const patch = properties(item, before, key);
      if (id) {
        const hasChanges = Object.keys(patch).length > 0;
        if (before.version !== body.version &&
            (hasChanges || before.version.split('.')[1] !== body.version.split('.')[1])) throw conflict();
        if (hasChanges) page = await notion('/pages/' + id, 'PATCH', { properties: patch });
      } else {
        // A previous POST can have succeeded even when the network response was lost.
        const found = await notion(source + '/query', 'POST', { filter: { property: '회차 키', rich_text: { equals: key } }, page_size: 2 });
        page = found.results[0];
        if (page) {
          const current = readPage(page);
          prior = (await store.load([current.id])).get(current.id);
          if (prior?.rev === rev) return { page, assignment: prior };
          if (prior || found.results.length > 1 || Object.keys(properties(item, current)).length) {
            throw new ApiError(409, 'calendar_duplicate', '이미 등록된 회차입니다. 새로고침 후 기존 업무를 확인해 주세요.');
          }
        } else {
          page = await notion('/pages', 'POST', { parent: { type: 'data_source_id', data_source_id: SOURCE }, properties: patch });
        }
      }
      return { page, assignment: { owners: item.owners, rev, updatedBy: actor.uid, updatedAt: Date.now() } };
    });
  }
  async function readSchedules() {
    const pages = await fetchPages();
    return Array.from(pages.values(), page => readPage(page));
  }
  return { list, save, readSchedules };
}
