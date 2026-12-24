import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../../../docs/journal-outbox.js', import.meta.url), 'utf8');
const legacyKey = 'desk_portal_daily_pending_memo_writes_v1';
const memo = { id: 'memo1', dateKey: '2026-12-08', worker: '근무자', text: '기록' };

class Storage {
  getItem(key) { return Object.hasOwn(this, key) ? this[key] : null; }
  setItem(key, value) { this[key] = String(value); }
  removeItem(key) { delete this[key]; }
}

function openTab(storage) {
  const window = {};
  vm.runInNewContext(source, { window, localStorage: storage, crypto });
  return window.DeskJournalOutbox;
}

test('a late acknowledgment preserves an edit from a second tab and other pending workers', () => {
  const storage = new Storage();
  const first = openTab(storage);
  const second = openTab(storage);
  first.put(memo);
  const sent = first.read(memo.id);
  second.put({ ...memo, text: '수정한 기록' });
  second.put({ ...memo, id: 'memo2', worker: '다른 근무자' });
  first.remove(memo.id, sent);
  const pending = openTab(storage).read().items;
  assert.equal(pending.memo1.text, '수정한 기록');
  assert.equal(pending.memo2.worker, '다른 근무자');
});

test('an acknowledged legacy memo is cleared without losing other or unreadable entries', () => {
  const storage = new Storage();
  storage.setItem(legacyKey, JSON.stringify({ memo1: memo, memo2: { ...memo, id: 'memo2' }, bad: null }));
  const tab = openTab(storage);
  assert.equal(tab.read().items.memo1.dateKey, memo.dateKey);
  const legacy = tab.read(memo.id);
  tab.put({ ...memo, text: '새 내용' });
  tab.remove(memo.id, legacy);
  assert.equal(tab.read().items.memo1.text, '새 내용');
  const acknowledged = tab.read(memo.id);
  tab.remove(memo.id, acknowledged);
  assert.deepEqual(Object.keys(tab.read().items), ['memo2']);
  assert.deepEqual([...tab.read().errors], [legacyKey]);
  assert.equal(JSON.parse(storage.getItem(legacyKey)).bad, null);
});

test('when local storage fills, replacing a memo preserves its last durable version', () => {
  const storage = new Storage();
  const tab = openTab(storage);
  tab.put(memo);
  Object.defineProperty(storage, 'setItem', { value() { throw new Error('QuotaExceededError'); } });
  assert.throws(() => tab.put({ ...memo, text: '새 내용' }), /QuotaExceeded/);
  assert.equal(openTab(storage).read().items.memo1.text, '기록');
});

test('concurrent revisions that were not based on one another get separate server acknowledgments', () => {
  const storage = new Storage();
  const tab = openTab(storage);
  const branchA = {...memo,text:'창 A에서 수정'};
  const branchB = {...memo,text:'창 B에서 수정'};
  tab.put(branchA);
  const approved = row => row.text === memo.text || row.text === branchB.text;
  tab.put(branchB,approved);
  const pending = tab.read(memo.id);
  assert.equal(pending.revisions.length,2);
  tab.remove(memo.id,tab.matching(pending,approved));
  assert.equal(tab.read(memo.id).items[memo.id].text,branchA.text);
});

test('two operators using a shared PC cannot replace or acknowledge each other’s unsent revision',()=>{
  const storage=new Storage(), tab=openTab(storage);
  const queue=(author,text)=>tab.put({...memo, text, writeGuard:{author,versions:['old']}});
  queue('operator-one','인수인계 1');
  const pending=tab.read(memo.id,'operator-one');
  queue('operator-two','인수인계 2');
  queue('operator-one','인수인계 1 수정');
  tab.remove(memo.id,pending);
  assert.equal(tab.read(memo.id,'operator-one').items[memo.id].text,'인수인계 1 수정');
  assert.equal(tab.read(memo.id,'operator-two').items[memo.id].text,'인수인계 2');
  assert.equal(Object.keys(tab.read(undefined,'').items).length,0);
  assert.equal(tab.read(memo.id).keys.length,2);
  tab.remove(memo.id,tab.read(memo.id,'operator-two'));
  assert.equal(tab.read(memo.id).items[memo.id].text,'인수인계 1 수정');
});
