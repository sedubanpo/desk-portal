import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { ApiError } from '../http.js';
import { validOfficeDate } from './office.js';

const seoul = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' });
function dayKey(value) {
  if (typeof value !== 'string' || !validOfficeDate(value))
    throw new ApiError(400, 'invalid_date', '업무일지 날짜를 확인해 주세요.');
  return value;
}
function conflict(message = '다른 근무자가 변경했습니다. 최신 목록을 확인해 주세요.') {
  throw new ApiError(409, 'shift_conflict', message);
}

// Keep one template snapshot per change day. Earlier journals retain their own list.
export function createShiftChecks(db, now = () => new Date()) {
  const router = Router();
  const templates = db.collection('deskShiftTemplates');
  const days = db.collection('deskShiftDays');
  const catalog = date => templates.orderBy('date', 'desc').startAt(date).limit(1);
  const tasks = snap => snap.docs[0]?.data().tasks || [];

  router.get('/', async (req, res) => {
    const date = dayKey(req.query.date);
    const [list, day] = await Promise.all([catalog(date).get(), days.doc(date).get()]);
    const marks = day.data()?.marks || {};
    res.json({ date, today: seoul.format(now()), tasks: tasks(list).map(task => ({
      ...task, mark: marks[task.id] || null
    })) });
  });

  router.get('/history', async (req, res) => {
    const date = dayKey(req.query.date);
    let query = days.doc(date).collection('events').orderBy('seq', 'desc');
    if (req.query.before !== undefined) {
      const cursor = Number(req.query.before);
      if (!Number.isSafeInteger(cursor) || cursor < 1)
        throw new ApiError(400, 'invalid_cursor', '이력 위치를 확인해 주세요.');
      query = query.startAfter(cursor);
    }
    const { docs } = await query.limit(101).get();
    const events = docs.slice(0, 100).map(doc => {
      const { uid, ...entry } = doc.data();
      return entry;
    });
    res.json({ date, events, before: docs.length > 100 ? events.at(-1).seq : null });
  });

  router.post('/', async (req, res) => {
    const { action, shift, id, version, operationId } = req.body || {};
    const date = dayKey(req.body?.date);
    const { uid, name, nickname } = req.identity;
    const actor = name || nickname;
    if (!actor) throw new ApiError(403, 'missing_actor', '계정의 근무자 이름을 확인해 주세요.');
    if (!['open', 'close'].includes(shift) || !['add','delete','done','missed'].includes(action)
        || typeof operationId !== 'string' || !/^[a-f0-9-]{36}$/i.test(operationId))
      throw new ApiError(400, 'invalid_action', '업무 요청을 확인해 주세요.');
    const title = typeof req.body.title === 'string' ? req.body.title.trim().replace(/\s+/g, ' ') : '';
    if (action === 'add' && (!title || title.length > 160))
      throw new ApiError(400, 'invalid_title', '업무를 1~160자로 입력해 주세요.');

    const day = days.doc(date);
    const event = day.collection('events').doc(operationId);
    await db.runTransaction(async tx => {
      const time = now();
      const today = seoul.format(time);
      const changesList = action === 'add' || action === 'delete';
      if (date > today || (changesList && date !== today))
        conflict('업무 추가와 삭제는 오늘 일지에서, 처리 기록은 오늘까지 가능합니다.');
      const previous = (await tx.get(event)).data();
      if (previous) {
        if (previous.uid !== uid || previous.action !== action || previous.shift !== shift ||
            (action === 'add' ? previous.title !== title : previous.id !== id)) conflict();
        return;
      }
      const list = tasks(await tx.get(catalog(date)));
      const { marks = {}, seq = 0 } = (await tx.get(day)).data() || {};
      let task = list.find(row => row.id === id && row.shift === shift);
      if (action === 'add') {
        if (list.some(row => row.shift === shift && row.title === title)) conflict('이미 등록된 업무입니다.');
        if (list.filter(row => row.shift === shift).length >= 60) conflict('탭마다 최대 60개까지 등록할 수 있습니다.');
        task = { id: randomUUID(), shift, title };
        list.push(task);
      } else if (!task || (marks[id]?.version || 0) !== version) {
        conflict();
      }
      const at = time.toISOString();
      if (action === 'delete') {
        list.splice(list.indexOf(task), 1);
        delete marks[id];
      } else if (!changesList) {
        if (marks[id]?.action === action) return;
        marks[id] = { action, actor, at, version: version + 1 };
      }
      if (changesList) tx.set(templates.doc(date), { date, tasks: list });
      tx.set(day, { marks, seq: seq + 1 });
      tx.create(event, { ...task, seq: seq + 1, action, actor, uid, at });
    });
    res.json({ ok: true });
  });
  return router;
}
