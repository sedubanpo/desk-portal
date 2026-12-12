import { calendarLinks, sharedCalendar } from './sharing.js';
import { Router, json } from 'express';
import { ApiError } from '../http.js';
import { createNotionClient } from '../inquiries/notion-client.js';
import { createCalendarService, createCalendarStore } from './service.js';
import { hash, invalid } from './model.js';

export function createCalendarRouter({ requireStaff, runIdempotent, firestore, token, loadStaffDirectory, service, links = calendarLinks(firestore) }) {
  const router = Router();
  const calendar = service || createCalendarService({ notion: createNotionClient({ token }), store: createCalendarStore(firestore), loadStaffDirectory });
  // Separate capability scheme, never accepted on the staff or save routes.
  let cached, pending, until = 0;
  router.get('/shared', async (req,res) => {
    const token = /^Calendar ([\w-]{43})$/.exec(req.get('authorization') || '')?.[1];
    await links.check(token || '');
    if (!cached || Date.now() >= until) {
      pending ||= calendar.readSchedules().then(pages => {
        cached = sharedCalendar(pages);
        until = Date.now() + 15000;
      }).finally(() => { pending = null; });
      await pending;
    }
    res.json(cached);
  });
  router.use(requireStaff);
  router.use((req, res, next) => {
    if (!['ADMIN','STAFF','DESK'].includes(req.identity.role)) throw new ApiError(403, 'staff_only', '에스 캘린더는 실무자만 사용할 수 있습니다.');
    next();
  });
  router.get('/links', async (req,res) => res.json({links:await links.list(req.identity.uid)}));
  router.post('/links', async (req,res) => res.json(await links.create(req.identity.uid)));
  router.post('/links/:id/revoke', async (req,res) => {
    await links.revoke(req.params.id, req.identity.uid);
    res.json({ok:true});
  });
  router.get('/', async (_req, res) => res.json(await calendar.list()));
  router.post('/save', json({ limit: '32kb' }), async (req, res) => {
    const key = req.get('x-idempotency-key') || '';
    if (!/^[a-zA-Z0-9-]{12,80}$/.test(key) || !req.body?.item) throw invalid('저장할 업무를 다시 확인해 주세요.');
    const item = await runIdempotent({
      uid: req.identity.uid, method: 'saveSCalendar', key, requestFingerprint: hash(req.body)
    }, () => calendar.save(req.body, req.identity, key));
    until = 0;
    res.json({ item });
  });
  return router;
}
