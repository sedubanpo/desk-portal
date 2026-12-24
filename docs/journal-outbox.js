// A separate key per revision lets a tab acknowledge exactly what it sent.
// The original shared map remains readable for installations with pending work.
window.DeskJournalOutbox = (() => {
  const legacyKey = 'desk_portal_daily_pending_memo_writes_v1';
  const prefix = 'desk_portal_daily_pending_memo_v2/';
  const recordPrefix = id => prefix + encodeURIComponent(id) + '/';
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  function read(id, author) {
    const visible = memo => author === undefined || (author && (!memo.writeGuard?.author || memo.writeGuard.author === author));
    const items = Object.create(null), keys = [], revisions = [], errors = [];
    let legacy;
    try {
      const raw = localStorage.getItem(legacyKey);
      if (raw) {
        const map = JSON.parse(raw);
        if (!object(map)) throw Error();
        for (const [key, memo] of Object.entries(map)) {
          if (id !== undefined && key !== id) continue;
          if (!object(memo) || !memo.dateKey || !memo.worker || !memo.text) { errors.push(legacyKey); continue; }
          if (!visible(memo)) continue;
          items[key] = {...memo,id:key};
          if (key === id) legacy = memo;
        }
      }
    } catch { errors.push(legacyKey); }
    const search = id === undefined ? prefix : recordPrefix(id);
    try {
      for (const key of Object.keys(localStorage).filter(k=>k.startsWith(search)).sort()) {
        const raw = localStorage.getItem(key);
        if (raw === null) continue;
        try {
          const memo = JSON.parse(raw);
          if (!memo?.id || !memo.dateKey || !memo.worker || !memo.text || !key.startsWith(recordPrefix(memo.id))) throw Error();
          if (!visible(memo)) continue;
          items[memo.id] = memo;
          keys.push(key);
          if (id !== undefined) revisions.push({key, memo});
        } catch { errors.push(key); }
      }
    } catch { errors.push(prefix); }
    return {items,keys,revisions,legacy,errors};
  }
  function matching(snapshot, replaces) {
    if (!replaces) return snapshot;
    return { keys:snapshot.revisions.filter(row => replaces(row.memo)).map(row => row.key),
      legacy:snapshot.legacy && replaces(snapshot.legacy) ? snapshot.legacy : null };
  }
  function put(memo, replaces) {
    const previous = read(memo.id, memo.writeGuard?.author);
    const base = recordPrefix(memo.id);
    const last = previous.keys.at(-1);
    const sequence = Math.max(Date.now(), last ? Number(last.slice(base.length).split('-')[0]) + 1 : 0);
    const key = base + String(sequence).padStart(16,'0') + '-' + crypto.randomUUID();
    const raw = JSON.stringify(memo);
    try { localStorage.setItem(key, raw); }
    catch (cause) { throw Object.assign(new Error('업무 기록 대기열에 쓸 수 없습니다. ' + cause.message, {cause}), {journalStorageUnavailable:true}); }
    // Old revisions can be retired only after the replacement is durable.
    for (const old of matching(previous, replaces).keys) try { localStorage.removeItem(old); } catch { /* Keep recoverable revisions. */ }
  }
  function remove(id, snapshot) {
    if (snapshot.legacy) {
      const raw = localStorage.getItem(legacyKey);
      const map = raw && JSON.parse(raw);
      if (map && JSON.stringify(map[id]) === JSON.stringify(snapshot.legacy)) {
        delete map[id];
        if (Object.keys(map).length) localStorage.setItem(legacyKey,JSON.stringify(map));
        else localStorage.removeItem(legacyKey);
      }
    }
    for (const key of snapshot.keys) localStorage.removeItem(key);
  }
  return {read,put,remove,matching,isKey:key=>key===legacyKey || key?.startsWith(prefix)};
})();
