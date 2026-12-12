import { Router, json } from 'express';
import { ApiError } from '../http.js';
import { createNotionClient } from '../inquiries/notion-client.js';
import { createCalendarService, createCalendarStore } from './service.js';
import { hash, invalid } from './model.js';

export function createCalendarRouter({ requireStaff, runIdempotent, firestore, token, loadStaffDirectory, service }) {
  const router = Router();
  const calendar = service || createCalendarService({ notion: createNotionClient({ token }), store: createCalendarStore(firestore), loadStaffDirectory });
  router.use(requireStaff);
  router.use((req, res, next) => {
    if (!['ADMIN','STAFF','DESK'].includes(req.identity.role)) throw new ApiError(403, 'staff_only', '에스 캘린더는 실무자만 사용할 수 있습니다.');
    next();
  });
  router.get('/', async (_req, res) => res.json(await calendar.list()));
  router.post('/save', json({ limit: '32kb' }), async (req, res) => {
    const key = req.get('x-idempotency-key') || '';
    if (!/^[a-zA-Z0-9-]{12,80}$/.test(key) || !req.body?.item) throw invalid('저장할 업무를 다시 확인해 주세요.');
    const item = await runIdempotent({
      uid: req.identity.uid, method: 'saveSCalendar', key, requestFingerprint: hash(req.body)
    }, () => calendar.save(req.body, req.identity, key));
    res.json({ item });
  });
  return router;
}
