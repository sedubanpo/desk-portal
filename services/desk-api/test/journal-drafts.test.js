import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../../../docs/journal-drafts.js', import.meta.url), 'utf8');
class Storage {
  getItem(key) { return Object.hasOwn(this, key) ? this[key] : null; }
  setItem(key, value) { this[key] = String(value); }
  removeItem(key) { delete this[key]; }
}
function openTab(storage) {
  return vm.runInNewContext(source + '\nDeskJournalDraftStore', { window:{}, crypto, localStorage:storage });
}
const context = { author:'staff-a', date:'2026-12-08', worker:'시험 근무자', memoId:'' };

test('restart retains a draft under its author and original work date with its form values', () => {
  const storage = new Storage();
  const before = openTab(storage);
  const values = { text:'초안', duration:'25', category:'시설', highlight:true };
  before.write(context, values);
  const after = openTab(storage);
  assert.equal(after.list('staff-b').items.length, 0);
  const [draft] = after.list(context.author).items;
  assert.deepEqual(JSON.parse(JSON.stringify(draft.scope)), context);
  assert.deepEqual(JSON.parse(JSON.stringify(draft.values)), values);
  after.select(draft);
  after.discard(after.current(context));
  assert.equal(after.list(context.author).items.length, 0);
});

test('two tabs resuming one draft retain both versions and submit only their selected copy', () => {
  const storage = new Storage();
  const first = openTab(storage);
  first.write(context, {text:'공통 초안'});
  const second = openTab(storage);
  second.select(second.list(context.author).items[0]);
  first.write(context, {text:'첫 창'});
  second.write(context, {text:'다른 창'});
  assert.deepEqual(Array.from(first.list(context.author).items, d => d.values.text).sort(), ['다른 창','첫 창']);
  first.discard(first.current(context));
  assert.equal(second.list(context.author).items[0].values.text, '다른 창');
});

test('quota failures preserve the last durable edit, the latest in-memory edit and unrelated drafts', () => {
  const storage = new Storage();
  const tab = openTab(storage);
  const edit = {...context,memoId:'memo1'};
  tab.write(context, { text:'새 글' });
  tab.write(edit, { text:'수정 1' });
  Object.defineProperty(storage, 'setItem', { configurable:true, value(){ throw Error('quota'); }});
  assert.throws(() => tab.write(edit, {text:'수정 2'}),/quota/);
  assert.equal(tab.hasUnstored(context.author), true);
  assert.equal(tab.current(edit).values.text, '수정 2');
  assert.equal(tab.select(openTab(storage).list(context.author).items.find(d=>d.scope.memoId)),false);
  delete storage.setItem;
  tab.write(edit, {text:'수정 2'});
  assert.equal(tab.hasUnstored(context.author), false);
  assert.deepEqual(Array.from(openTab(storage).list(context.author).items,d => d.values.text).sort(), ['새 글','수정 2']);
});

test('unreadable drafts survive listing, writing and discarding other entries', () => {
  const storage = new Storage();
  const tab = openTab(storage);
  const broken = 'desk_portal_journal_draft_v1/staff-a/broken';
  storage.setItem(broken, '{');
  tab.write(context, {text:'정상 기록'});
  tab.discard(tab.current(context));
  assert.equal(tab.list(context.author).unreadable,true);
  assert.equal(storage.getItem(broken),'{');
});

test('server conflicts are archived once for the submitting account and a deleted original resumes as a new entry', () => {
  const storage = new Storage();
  const runtime = vm.createContext({ window:{}, localStorage:storage, crypto,
    state:{cloudIdentity:{uid:'another-account'}}, formatDeskJournalTimeOnly_:()=> '14:15' });
  vm.runInContext(source, runtime);
  const drafts = runtime.window.DeskMemoDrafts;
  const memo = {id:'memo1',worker:context.worker,dateKey:context.date,text:'내가 수정한 글',category:'시설',
    writeGuard:{author:context.author,versions:['old']},durationMinutes:20};
  const snapshot = {keys:['revision/b3e']};
  drafts.recoverConflict(memo,snapshot,{text:'먼저 저장한 글'});
  drafts.recoverConflict(memo,snapshot,{text:'먼저 저장한 글'});
  drafts.recoverConflict(memo,{keys:['revision/c4f']},null);
  const store = openTab(storage);
  assert.equal(store.list('another-account').items.length,0);
  const rows=store.list(context.author).items;
  assert.equal(rows.length,2);
  assert.ok(rows.some(d=>d.scope.memoId===memo.id && d.values.original==='old'));
  assert.ok(rows.some(d=>d.scope.memoId==='' && d.values.text===memo.text && d.values.duration==='20'));
});

test('full local storage falls back to the same tab across reload and keeps the original submission stamp', () => {
  const persistent = new Storage(), tab = new Storage();
  const open = () => vm.runInNewContext(source+'\nDeskJournalDraftStore', {window:{},crypto,localStorage:persistent,sessionStorage:tab});
  let store = open();
  store.write(context,{text:'최초'});
  Object.defineProperty(persistent,'setItem',{value(){throw new DOMException('Quota','QuotaExceededError');}});
  assert.equal(store.write(context,{text:'새 메모'}),'tab');
  const draft = store.current(context);
  store.stamp(draft,'2026-12-09T13:22:05',12345);
  store = open();
  assert.equal(store.list('다른 계정').items.length,0);
  const recovered = store.list(context.author).items.find(x=>x.values.text==='새 메모');
  assert.ok(recovered);
  assert.ok(store.select(recovered));
  assert.equal(store.stamp(recovered,'다른 시각',999).clientOrder,12345);
  store.discard(recovered);
  assert.equal(open().list(context.author).items.length,0);
});
