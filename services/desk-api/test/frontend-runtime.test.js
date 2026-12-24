import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { suppliesData, supplyConsumable } from '../src/desk/normalizers.js';

const genderContext = vm.createContext({});
vm.runInContext(await readFile(new URL('../../../docs/student-gender-icons.js', import.meta.url), 'utf8'), genderContext);

const frontendPath = new URL('../../../docs/index.html', import.meta.url);

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} was not found in docs/index.html`);
  return extractFunctionAt(source, start);
}

function extractFunctionAt(source, start) {
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  let quote = '';
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let index = bodyStart; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (lineComment) {
      if (char === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '/' && next === '/') {
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      blockComment = true;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      continue;
    }
    if (char === '{') depth += 1;
    if (char === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error('function has an unbalanced body');
}

function loadFunction(source, name, globals) {
  const context = vm.createContext({
    Promise,
    Error,
    JSON,
    String,
    RegExp,
    Object,
    ...globals
  });
  return vm.runInContext(`(${extractFunction(source, name)})`, context);
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

test('ledger keeps the comparison compact and reveals the signed calculation on demand', async () => {
  const html=await readFile(frontendPath,'utf8');
  const context=vm.createContext({
    formatWon:n=>Number(n).toLocaleString('ko-KR')+'원',
    formatStudentName:s=>s, escapeHtml:s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')
  });
  for (const file of ['tuition-reconciliation','tuition-ledger-details'])
    vm.runInContext(await readFile(new URL('../../../docs/'+file+'.js',import.meta.url),'utf8'),context);
  for(const name of ['buildTuitionAmountCell','tuitionComparedCell_']) vm.runInContext(extractFunction(html,name),context);
  const row={studentName:'표본',guideAmount:0,outstandingAmount:0,collectedAmount:0};
  const render=(kind,info,r=row,readOnly=false)=>context.tuitionComparedCell_(r,kind,info,readOnly);
  const detail=(kind,info,r=row)=>JSON.stringify(context.TuitionLedgerDetails.amountDetail(r,kind,info));
  const source={incurred:112500,opening:93750,charge:206250,balance:206250,owed:206250};
  for (const kind of ['guide','outstanding']) {
    const cell=render(kind,source);
    assert.match(cell,/data-comparison="different" data-higher="source"/);
    assert.match(cell,/인트라넷<\/span><span class="tr-compare-source" data-money-sign="positive">\+206,250원/);
    assert.doesNotMatch(cell,/많음|이월 반영|당월 수업료|전월 초과금|발생 산정분|tr-compare-delta/);
    assert.match(detail(kind,source),/112,500원.*전월 초과금.*\+93,750원.*206,250원/);
  }
  assert.match(detail('guide',source),/이월 반영액이 206,250원 많음/);
  assert.match(detail('guide',source,{...row,guideAmount:210000}),/안내액이 3,750원 많음/);
  const offset={incurred:660000,opening:-660000,charge:0,balance:-20000,owed:0};
  for(const kind of ['guide','outstanding']) {
    const cell=render(kind,offset);
    assert.match(cell,/data-comparison="same"/);
    assert.equal((cell.replace(/<[^>]*>/g,'').match(/0원/g)||[]).length,1);
    assert.match(cell,new RegExp('data-ledger-detail="'+kind+'"'));
    assert.doesNotMatch(cell,/660,000원|20,000원/);
    assert.match(detail(kind,offset),/660,000원.*전월 이월금.*−660,000원.*잔여 이월금.*20,000원/);
  }
  assert.match(render('guide',offset),/data-tuition-amount-focus="guide"/);
  assert.doesNotMatch(render('outstanding',offset),/data-tuition-amount-edit/);
  const collected = n => context.buildTuitionAmountCell(row,'collected',n);
  assert.match(collected(35000),/data-money-sign="negative">−35,000원/);
  assert.match(collected(-35000),/data-money-sign="positive">\+35,000원/);
  assert.match(collected(0),/data-money-sign="zero">0원/);
  assert.match(detail('outstanding',offset,{...row,collectedAmount:20000}),/당월 순수납액","−20,000원","negative/);
  assert.match(detail('outstanding',offset),/수납 후 잔여 이월금","−20,000원","negative/);
  assert.match(render('guide',source,{...row,guideAmount:210000}),/data-money-sign="positive">\+210,000원/);
  const pending={incurred:100000,pending:2,opening:25000,charge:null,owed:null};
  assert.match(render('guide',pending),/단가 확인 중/);assert.doesNotMatch(render('guide',pending),/100,000원|많음/);
  assert.match(detail('guide',pending),/단가가 확인된 수업료.*100,000원.*단가 미확정.*2건/);
  for(const reason of ['조회 중','조회 실패','학생 연결 확인','수업 자료 없음']){
    const missing=render('guide',{reason});assert.match(missing,/data-comparison="unknown"/);assert.ok(missing.includes(reason));
    assert.doesNotMatch(detail('outstanding',{reason}),/두 기준의 미납액이 같습니다/);
  }
  const unknown={incurred:100000,opening:null,openingReason:'이전 달 수업료 확인',charge:null,owed:null};
  assert.match(render('guide',unknown),/전월 잔액 확인 중/); assert.match(detail('guide',unknown),/100,000원.*이전 달 수업료 확인/);
  const drawer=render('guide',source,row,true);
  assert.doesNotMatch(drawer,/<button/); assert.match(drawer,/이월 반영액이 206,250원 많음/);
});

test('tuition status editor writes only the chosen student status and rejects stale context',async()=>{
  const html=await readFile(frontendPath,'utf8'),calls=[],refreshes=[];
  const state={tuition:{selectedMonth:'26-12s',ledgerMonth:'26-12s'},cloudIdentity:{uid:'desk'}};
  const row={studentName:'표본',unpaidStatus:'안내이전',guideAmount:50000};
  const save=loadFunction(html,'saveTuitionStatusSelection_',{
    state,findTuitionRowByStudent:n=>n===row.studentName?row:null,
    runServerWriteWithRetry_:async(endpoint,payload)=>calls.push([endpoint,JSON.parse(JSON.stringify(payload))]),
    refreshTuitionSummary:async force=>refreshes.push(force)
  });
  const write=()=>save('표본','안내완료','26-12s','안내이전','desk');
  await write();
  assert.deepEqual(calls,[['saveTuitionStatusOnly',{monthName:'26-12s',studentName:'표본',unpaidStatus:'안내완료'}]]);
  assert.deepEqual(refreshes,[true]);
  row.unpaidStatus='납부예정';await assert.rejects(write,/변경/);row.unpaidStatus='안내이전';
  state.tuition.selectedMonth='26-11s';await assert.rejects(write,/변경/);state.tuition.selectedMonth='26-12s';
  state.cloudIdentity.uid='other';await assert.rejects(write,/변경/);assert.equal(calls.length,1);
});

test('previous method detail uses actual receipts in the previous accounting month, without network reads',async()=>{
  const html=await readFile(frontendPath,'utf8'),state={tuition:{selectedMonth:'27-01s',briefingPayments:[]}};
  const context=vm.createContext({state,formatStudentName:s=>s.trim(),formatWon:n=>n.toLocaleString('ko-KR')+'원'});
  for(const name of ['parseTuitionMonthYear_','pad2','getTuitionPrevMonthName_','parseTuitionPaidDateKey_','isTuitionAdjustmentPayment_'])
    vm.runInContext(extractFunction(html,name),context);
  vm.runInContext(await readFile(new URL('../../../docs/tuition-ledger-details.js',import.meta.url),'utf8'),context);
  assert.equal(context.parseTuitionPaidDateKey_('01/02','26-12s'),'2027-01-02');
  assert.equal(context.parseTuitionPaidDateKey_('26-12-31','27-01s'),'2026-12-31');
  const {previousPayments,paymentDetail}=context.TuitionLedgerDetails;
  const row={studentName:'표본',previousPaymentMethod:'현장카드',previousPaymentDate:'2026-12-03'};
  const f=(overrides={})=>({studentName:'표본',sourceMonth:'26-12s',amount:-1234,paidAt:'2026-12-03',paymentType:'현장카드',...overrides});
  state.tuition.briefingPayments=[f(),f({sourceMonth:'',originMonth:'26-12',paidAt:'2027-01-02',amount:-30000,paymentType:'결제링크'}),
    f({amount:67000}),f({entryKind:'adjustment'}),f({studentName:'다른학생'}),f({sourceDueMonth:'27-01s'})];
  const data=previousPayments(row), content=JSON.stringify(paymentDetail(data));
  assert.equal(data.method,'결제링크');assert.equal(data.receipts.length,2);
  assert.match(content,/2026년 12월.*결제링크 · 현장카드.*2027-01-02.*30,000원.*2026-12-03.*1,234원/); assert.doesNotMatch(content,/67,000원/);
  state.tuition.briefingPayments=[f({amount:1})];assert.equal(previousPayments(row).method,'');
  state.tuition.briefingPayments=[];const fallback=JSON.stringify(paymentDetail(previousPayments(row)));
  assert.match(fallback,/등록된 수납 방식.*현장카드.*첫 납부일.*2026-12-03/);assert.doesNotMatch(fallback,/1,234원/);
  assert.equal(previousPayments({studentName:'미기록'}).method,'');
  state.tuition.briefingPayments=[f()];assert.equal(previousPayments(row).receipts.length,1);
  state.tuition.selectedMonth='27-02s';assert.equal(previousPayments(row).receipts.length,0);
});

test('last contact moves to the history drawer and belongs to the selected accounting month', async () => {
  const html=await readFile(frontendPath,'utf8');
  const js=await readFile(new URL('../../../docs/tuition-redesign.js',import.meta.url),'utf8');
  assert.doesNotMatch(html.match(/<table class="tuition-table" aria-label="학생별 수납 현황"[^]*?<\/table>/)[0],/마지막 연락/);
  assert.match(js,/contactPanel.innerHTML=lastContactSection\(name,contacts,true\)/);
  const row={studentName:'가상',lastContactAt:'2026-11-02T06:15:00Z',contactChannel:'전화',lastContactMemo:'통화함'};
  const state={tuition:{selectedMonth:'26-11s',allRows:[row]}};
  const last=loadFunction(js,'lastContactSection',{state,formatTuitionMonthLabel_:k=>k.replace(/s$/,''),esc:s=>String(s).replaceAll('<','&lt;')});
  const later={contactAt:'2026-12-01T07:00:00Z',monthName:'26-11s',contactChannel:'문자',memo:'<금액 안내>'};
  const other={...later,contactAt:'2026-12-03T09:00:00Z',monthName:'26-12s',memo:'다른 달 기록'};
  assert.match(last('가상',[],false),/마지막 연락.*전화.*통화함/);
  assert.match(last('가상',[other,later],true),/마지막 연락.*문자.*&lt;금액 안내>/);
  assert.doesNotMatch(last('가상',[later,other],true),/다른 달 기록/);
  assert.match(last('빈 학생',[other],true),/이 달에 기록된 연락이 없습니다/);
  assert.equal(last('빈 학생',[],false),'');
});

async function nextTurn() {
  await Promise.resolve();
  await Promise.resolve();
}

test('tuition refresh clears a visible spinner when a newer silent refresh supersedes it', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const first = deferred();
  const second = deferred();
  const loading = [];
  const state = {
    tuition: {
      selectedMonth: '26-09s',
      summaryRequestVersion: 0,
      months: []
    }
  };
  let call = 0;
  const refreshTuitionSummary = loadFunction(source, 'refreshTuitionSummary', {
    state,
    loadTuitionAccruals_: () => {},
    setLoading: (visible) => loading.push(visible),
    renderTuitionOpsStatus_: () => {},
    runServer: () => (call += 1) === 1 ? first.promise : second.promise,
    renderTuitionMonthOptions: () => {},
    renderTuitionSummary: () => {},
    alert: () => {},
    console: { warn: () => {} }
  });

  const visibleRequest = refreshTuitionSummary(false);
  const silentRequest = refreshTuitionSummary(false, { silent: true });
  first.resolve({ success: true, selectedMonth: '26-09s' });
  second.resolve({ success: true, selectedMonth: '26-09s' });
  await Promise.all([visibleRequest, silentRequest]);

  assert.equal(loading[0], true, 'the initial visible request should show the spinner');
  assert.equal(loading.at(-1), false, 'the spinner must clear after the current silent request completes');
});

test('a stale payroll-summary failure cannot alert or hide a newer request', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const first = deferred();
  const second = deferred();
  const messages = [];
  const loading = [];
  const state = { requestSeq: 0 };
  let call = 0;
  const refreshSummary = loadFunction(source, 'refreshSummary', {
    state,
    Promise,
    setLoading: (visible) => loading.push(visible),
    ensureTeacherSettingsLoaded_: () => Promise.resolve(),
    buildPayload: () => ({}),
    runServer: () => (call += 1) === 1 ? first.promise : second.promise,
    showClientMessage: (message) => messages.push(message)
  });

  const staleRequest = refreshSummary(false);
  const currentRequest = refreshSummary(false);
  await nextTurn();
  first.reject(new Error('old request failed'));
  await staleRequest;

  assert.deepEqual(messages, [], 'only the active request may surface an error');
  assert.deepEqual(loading, [true, true], 'a stale request may not hide the newer loading state');

  second.resolve({ success: true, months: [], selectedMonth: '' });
  await currentRequest;
});

test('a malformed HTTP 200 Cloud API response rejects instead of masquerading as an empty success', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const state = {
    cloudApiReady: true,
    firebaseUser: { getIdToken: () => Promise.resolve('test-token') },
    payroll: {}
  };
  const runDeskCloudApi = loadFunction(source, 'runDeskCloudApi_', {
    state,
    DESK_CLOUD_METHODS: { getDeskPortalConfig: true },
    deskMethodBase_: loadFunction(source, 'deskMethodBase_', {DESK_CLOUD_API_BASE:'https://offline.invalid'}),
    canUseDeskCloudApi_: () => true,
    isPayrollCloudMethod_: () => false,
    isRunServerWriteApi_: () => false,
    fetch: () => Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.reject(new SyntaxError('invalid JSON'))
    })
  });

  await assert.rejects(
    runDeskCloudApi('getDeskPortalConfig', {}),
    /invalid JSON|응답|JSON/i
  );
});

test('a valid JSON null Cloud API response remains compatible with the empty-object result shape', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const state = {
    cloudApiReady: true,
    firebaseUser: { getIdToken: () => Promise.resolve('test-token') },
    payroll: {}
  };
  const runDeskCloudApi = loadFunction(source, 'runDeskCloudApi_', {
    state,
    DESK_CLOUD_METHODS: { getDeskPortalConfig: true },
    deskMethodBase_: loadFunction(source, 'deskMethodBase_', {DESK_CLOUD_API_BASE:'https://offline.invalid'}),
    canUseDeskCloudApi_: () => true,
    isPayrollCloudMethod_: () => false,
    isRunServerWriteApi_: () => false,
    fetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(null) })
  });

  const result = await runDeskCloudApi('getDeskPortalConfig', {});
  assert.equal(result && Object.keys(result).length, 0);
});

test('read-only 4xx failures are terminal and do not schedule a retry', async () => {
  const source = await readFile(frontendPath, 'utf8');
  let attempts = 0;
  const delays = [];
  const runServer = loadFunction(source, 'runServer', {
    state:{firebaseUser:{uid:'qa'}},
    isPayrollCloudMethod_: () => false,
    runServerReadInFlight_: {},
    RUN_SERVER_READ_RETRY_ATTEMPTS: 2,
    RUN_SERVER_READ_RETRY_BASE_DELAY_MS: 1,
    shouldRetryRunServer_: () => true,
    getRunServerTimeoutMs_: () => 10,
    runServerAttempt_: () => {
      attempts += 1;
      const error = new Error('missing');
      error.status = 404;
      return Promise.reject(error);
    },
    isRunServerTimeoutError_: () => false,
    delay_: (ms) => {
      delays.push(ms);
      return Promise.resolve();
    }
  });

  await assert.rejects(runServer('getDeskPortalConfig', {}), /missing/);
  assert.equal(attempts, 1);
  assert.deepEqual(delays, []);
});

test('a timed-out server attempt aborts its in-flight fetch and marks the error non-retryable', async () => {
  const source = await readFile(frontendPath, 'utf8');
  let aborted = false;
  const runServerAttempt = loadFunction(source, 'runServerAttempt_', {
    DESK_CLOUD_METHODS: { getDeskPortalConfig: true },
    AbortController,
    setTimeout,
    clearTimeout,
    isRunServerWriteApi_: () => false,
    runDeskCloudApi_: (_fnName, _payload, signal) => new Promise(() => {
      signal.addEventListener('abort', () => { aborted = true; }, { once: true });
    })
  });

  await assert.rejects(
    runServerAttempt('getDeskPortalConfig', {}, 5),
    (error) => error.nonRetryable === true && /초과/.test(error.message)
  );
  assert.equal(aborted, true);
});

test('a late unpaid-month response cannot replace the month selected by a newer request', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const first = deferred();
  const second = deferred();
  const renders = [];
  let call = 0;
  const loadAndRenderTuitionUnpaidMonth = loadFunction(source, 'loadAndRenderTuitionUnpaidMonth_', {
    state: { tuition: {} },
    tuitionUnpaidSummaryEl: { textContent: '' },
    tuitionUnpaidListEl: { innerHTML: '' },
    runServer: () => (call += 1) === 1 ? first.promise : second.promise,
    formatTuitionMonthLabel_: (month) => month,
    toNumber: (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback,
    formatStudentName: (name) => String(name || ''),
    renderTuitionUnpaidMonth_: (month, payload) => renders.push({ month, payload }),
    escapeHtml: (value) => String(value)
  });

  loadAndRenderTuitionUnpaidMonth('26-08s');
  loadAndRenderTuitionUnpaidMonth('26-09s');
  second.resolve({ success: true, rows: [{ studentName: 'B', unpaidStatus: '안내이전', outstandingAmount: 20 }] });
  await nextTurn();
  first.resolve({ success: true, rows: [{ studentName: 'A', unpaidStatus: '안내이전', outstandingAmount: 10 }] });
  await nextTurn();

  assert.equal(renders.length, 1, 'only the current month may render');
  assert.equal(renders[0].month, '26-09s');
  assert.equal(renders[0].payload.rows[0].studentName, 'B');
});

test('closing the unpaid modal invalidates its still-running request', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const pending = deferred();
  const renders = [];
  const state = { tuition: {} };
  const loadAndRenderTuitionUnpaidMonth = loadFunction(source, 'loadAndRenderTuitionUnpaidMonth_', {
    state,
    tuitionUnpaidSummaryEl: { textContent: '' },
    tuitionUnpaidListEl: { innerHTML: '' },
    runServer: () => pending.promise,
    formatTuitionMonthLabel_: (month) => month,
    toNumber: (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback,
    formatStudentName: (name) => String(name || ''),
    renderTuitionUnpaidMonth_: (month) => renders.push(month),
    escapeHtml: (value) => String(value)
  });
  const closeTuitionUnpaidModal = loadFunction(source, 'closeTuitionUnpaidModal_', {
    state,
    tuitionUnpaidModalEl: { style: {} }
  });

  loadAndRenderTuitionUnpaidMonth('26-09s');
  closeTuitionUnpaidModal();
  pending.resolve({ success: true, rows: [] });
  await nextTurn();

  assert.deepEqual(renders, []);
});

function historyHarness(source) {
  const mainA = deferred();
  const mainB = deferred();
  const renders = [];
  const summary = { innerHTML: '' };
  const list = { innerHTML: '' };
  const state = { tuition: {} };
  const openTuitionStudentHistoryModal = loadFunction(source, 'openTuitionStudentHistoryModal_', {
    state,
    renderTuitionStudentVisibility_: () => {},
    formatStudentName: (name) => String(name || '').trim(),
    tuitionStudentHistorySummaryEl: summary,
    tuitionIdentity_: genderContext.StudentGenderIcons.render,
    tuitionStudentHistoryListEl: list,
    tuitionStudentHistoryModalEl: { style: {} },
    renderTuitionStudentMemoPanel_: () => {},
    setTuitionStudentHistoryTab_: () => {},
    renderTuitionStudentHistory_: (name, rows) => renders.push({ name, rows }),
    updateTuitionStudentMemoWarning_: () => {},
    escapeHtml: (value) => String(value),
    runServer: (method, payload) => {
      if (method === 'getTuitionStudentMonthlyHistory') {
        return payload.studentName === 'A' ? mainA.promise : mainB.promise;
      }
      if (method === 'getTuitionStudentMemoNotes') return Promise.resolve({ success: true, memos: [] });
      throw new Error(`unexpected method ${method}`);
    }
  });
  return { state, mainA, mainB, renders, summary, list, openTuitionStudentHistoryModal };
}

test('a late student-history success cannot overwrite the most recently opened student', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const harness = historyHarness(source);

  harness.openTuitionStudentHistoryModal('A');
  harness.openTuitionStudentHistoryModal('B');
  harness.mainB.resolve({ success: true, rows: [{ monthName: '26-09s' }], overview: {} });
  await nextTurn();
  harness.mainA.resolve({ success: true, rows: [{ monthName: '26-08s' }], overview: {} });
  await nextTurn();

  assert.deepEqual(harness.renders.map((item) => item.name), ['B']);
});

test('a late student-history failure cannot replace the current student with an error state', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const harness = historyHarness(source);

  harness.openTuitionStudentHistoryModal('A');
  harness.openTuitionStudentHistoryModal('B');
  harness.mainB.resolve({ success: true, rows: [], overview: {} });
  await nextTurn();
  harness.mainA.reject(new Error('A unavailable'));
  await nextTurn();

  assert.equal(harness.summary.innerHTML.includes('조회 실패'), false);
  assert.equal(harness.list.innerHTML.includes('A unavailable'), false);
  assert.deepEqual(harness.renders.map((item) => item.name), ['B']);
});

test('closing student history invalidates its still-running history response', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const harness = historyHarness(source);
  const closeTuitionStudentHistoryModal = loadFunction(source, 'closeTuitionStudentHistoryModal_', {
    state: harness.state,
    tuitionStudentHistoryModalEl: { style: {} }
  });

  harness.openTuitionStudentHistoryModal('A');
  closeTuitionStudentHistoryModal();
  harness.mainA.resolve({ success: true, rows: [], overview: {} });
  await nextTurn();

  assert.deepEqual(harness.renders, []);
});

test('an optimistic supplies apply leaves the server-synced baseline untouched', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const baseline = { consumables: [{ id: 'paper', quantity: 1 }], assets: [] };
  const state = { desk: { supplies: { syncedSnapshot: baseline } } };
  const applyDeskSuppliesData = loadFunction(source, 'applyDeskSuppliesData_', {
    state,
    JSON,
    normalizeDeskSuppliesSnapshot_: (data) => ({
      consumables: data.consumables || [],
      assets: data.assets || [],
      purchaseSelections: {},
      purchaseCustomRequests: {},
      purchaseRequestTarget: '',
      purchaseRequestNote: ''
    }),
    cloneDeskSuppliesSnapshot_: (data) => JSON.parse(JSON.stringify(data)),
    ensureDeskSupplySelections_: () => {}
  });

  applyDeskSuppliesData({ consumables: [{ id: 'paper', quantity: 2 }], assets: [] });
  assert.equal(JSON.stringify(state.desk.supplies.syncedSnapshot), JSON.stringify(baseline));
  assert.equal(state.desk.supplies.consumables[0].quantity, 2);
});

test('a supplies snapshot write sends the old baseline and retains it after rejection', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const baseline = { consumables: [{ id: 'paper', quantity: 1 }] };
  const payload = { consumables: [{ id: 'paper', quantity: 2 }] };
  const request = deferred();
  const calls = [];
  const state = {
    activeModule: 'other',
    desk: { activeTab: 'other', supplies: { syncedSnapshot: baseline } }
  };
  const persistDeskSuppliesRealtime = loadFunction(source, 'persistDeskSuppliesRealtime_', {
    state,
    JSON,
    buildDeskSuppliesPayload_: () => payload,
    setDeskSuppliesSyncStatus_: () => {},
    canUseDeskCloudApi_: () => true,
    runServer: (...args) => {
      calls.push(args);
      return request.promise;
    },
    markDeskSuppliesSynced_: () => {},
    cloneDeskSuppliesSnapshot_: (data) => JSON.parse(JSON.stringify(data)),
    showClientMessage: () => {},
    renderDeskSupplies_: () => {}
  });

  const write = persistDeskSuppliesRealtime(false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'saveDeskSuppliesSnapshot');
  assert.equal(calls[0][1].data, payload);
  assert.equal(calls[0][1].expectedData, baseline);
  request.reject(new Error('conflict'));
  await assert.rejects(write, /conflict/);
  assert.equal(JSON.stringify(state.desk.supplies.syncedSnapshot), JSON.stringify(baseline));
  assert.equal(state.desk.supplies.unsavedChanges, true);
});

test('loading portal config deep-copies its compare-and-swap baseline', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const value = { sections: [{ title: 'original', options: { enabled: true } }] };
  const state = { desk: {} };
  const loadDeskPortalConfig = loadFunction(source, 'loadDeskPortalConfig_', {
    state,
    JSON,
    runServer: () => Promise.resolve({ success: true, value })
  });

  const returned = await loadDeskPortalConfig('tuition', 'templates');
  returned.sections[0].options.enabled = false;
  value.sections[0].title = 'mutated after load';
  const snapshotKey = JSON.stringify(['tuition', 'templates']);

  assert.equal(state.desk.portalConfigSnapshots[snapshotKey].sections[0].title, 'original');
  assert.equal(state.desk.portalConfigSnapshots[snapshotKey].sections[0].options.enabled, true);
});

test('saving portal config transmits its loaded expectedValue and preserves it after rejection', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const snapshotKey = JSON.stringify(['tuition', 'templates']);
  const baseline = { sections: [{ title: 'before' }] };
  const nextValue = { sections: [{ title: 'after' }] };
  const pending = deferred();
  const calls = [];
  const state = { desk: { portalConfigSnapshots: { [snapshotKey]: baseline } } };
  const saveDeskPortalConfig = loadFunction(source, 'saveDeskPortalConfig_', {
    state,
    Promise,
    JSON,
    runServer: (...args) => {
      calls.push(args);
      return pending.promise;
    },
    showClientMessage: () => {}
  });

  const save = saveDeskPortalConfig('tuition', 'templates', nextValue);
  await nextTurn();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'saveDeskPortalConfig');
  assert.equal(calls[0][1].value, nextValue);
  assert.equal(calls[0][1].expectedValue, baseline);
  pending.reject(new Error('conflict'));
  await assert.rejects(save, /conflict/);
  assert.equal(JSON.stringify(state.desk.portalConfigSnapshots[snapshotKey]), JSON.stringify(baseline));
});

test('saving portal config without a loaded baseline blocks transport and shows a user error', async () => {
  const source = await readFile(frontendPath, 'utf8');
  let requests = 0;
  const messages = [];
  const saveDeskPortalConfig = loadFunction(source, 'saveDeskPortalConfig_', {
    state: { desk: { portalConfigSnapshots: {} } },
    Promise,
    Object,
    runServer: () => {
      requests += 1;
      return Promise.resolve({ success: true });
    },
    showClientMessage: (message) => messages.push(message)
  });

  await assert.rejects(
    saveDeskPortalConfig('tuition', 'templates', { sections: [] }),
    /최신 내용을 불러온 뒤/
  );
  assert.equal(requests, 0);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /최신 내용을 불러온 뒤/);
});

test('a loaded portal-config parent supplies the expected baseline for an existing child save', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const state = { desk: {} };
  const calls = [];
  const runServer = (method, payload) => {
    calls.push({ method, payload });
    if (method === 'getDeskPortalConfig') {
      return Promise.resolve({ success: true, value: { entryA: { text: 'before', nested: { version: 1 } } } });
    }
    return Promise.resolve({ success: true, value: payload.value });
  };
  const loadDeskPortalConfig = loadFunction(source, 'loadDeskPortalConfig_', { state, JSON, runServer });
  const saveDeskPortalConfig = loadFunction(source, 'saveDeskPortalConfig_', {
    state, Promise, JSON, Object, runServer, showClientMessage: () => {}
  });

  await loadDeskPortalConfig('desk', 'responseLogs');
  await saveDeskPortalConfig('desk', 'responseLogs/entryA', { text: 'after' });
  const write = calls.at(-1);

  assert.equal(write.method, 'saveDeskPortalConfig');
  assert.equal(JSON.stringify(write.payload.expectedValue), JSON.stringify({ text: 'before', nested: { version: 1 } }));
});

test('a loaded portal-config parent derives null expectedValue for a new child', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const state = { desk: {} };
  const calls = [];
  const runServer = (method, payload) => {
    calls.push({ method, payload });
    if (method === 'getDeskPortalConfig') return Promise.resolve({ success: true, value: { existing: { text: 'kept' } } });
    return Promise.resolve({ success: true, value: payload.value });
  };
  const loadDeskPortalConfig = loadFunction(source, 'loadDeskPortalConfig_', { state, JSON, runServer });
  const saveDeskPortalConfig = loadFunction(source, 'saveDeskPortalConfig_', {
    state, Promise, JSON, Object, runServer, showClientMessage: () => {}
  });

  await loadDeskPortalConfig('desk', 'responseLogs');
  await saveDeskPortalConfig('desk', 'responseLogs/newEntry', { text: 'new' });

  assert.equal(calls.at(-1).payload.expectedValue, null);
});

test('reloading a portal-config parent invalidates cached child baselines', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const state = { desk: {} };
  const parentValues = [{ entryA: { text: 'old' } }, { entryA: { text: 'reloaded' } }];
  const runServer = (method, payload) => {
    if (method === 'getDeskPortalConfig') return Promise.resolve({ success: true, value: parentValues.shift() });
    return Promise.resolve({ success: true, value: payload.value });
  };
  const loadDeskPortalConfig = loadFunction(source, 'loadDeskPortalConfig_', { state, JSON, Object, runServer });
  const saveDeskPortalConfig = loadFunction(source, 'saveDeskPortalConfig_', {
    state, Promise, JSON, Object, runServer, showClientMessage: () => {}
  });
  const childKey = JSON.stringify(['desk', 'responseLogs/entryA']);

  await loadDeskPortalConfig('desk', 'responseLogs');
  await saveDeskPortalConfig('desk', 'responseLogs/entryA', { text: 'saved child' });
  assert.equal(Object.prototype.hasOwnProperty.call(state.desk.portalConfigSnapshots, childKey), true);
  await loadDeskPortalConfig('desk', 'responseLogs');

  assert.equal(Object.prototype.hasOwnProperty.call(state.desk.portalConfigSnapshots, childKey), false);
  assert.equal(
    JSON.stringify(state.desk.portalConfigSnapshots[JSON.stringify(['desk', 'responseLogs'])]),
    JSON.stringify({ entryA: { text: 'reloaded' } })
  );
});

test('supplies unsaved status is idle only with no dirty flag, debounce, or quantity adjustment', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const supplies = { unsavedChanges: false, saveTimer: null, adjustingItems: {} };
  const hasUnsavedDeskSupplies = loadFunction(source, 'hasUnsavedDeskSupplies_', {
    state: { desk: { supplies } },
    Object
  });

  assert.equal(hasUnsavedDeskSupplies(), false);
  supplies.unsavedChanges = true;
  assert.equal(hasUnsavedDeskSupplies(), true, 'optimistic local changes must warn');
  supplies.unsavedChanges = false;
  supplies.saveTimer = 17;
  assert.equal(hasUnsavedDeskSupplies(), true, 'a pending purchase debounce must warn');
  supplies.saveTimer = null;
  supplies.adjustingItems = { 'paper:main': true };
  assert.equal(hasUnsavedDeskSupplies(), true, 'an in-flight quantity adjustment must warn');
});

test('the beforeunload callback warns when supplies or journal writes are unsaved', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const listenerStart = source.indexOf('window.addEventListener("beforeunload", function(event)');
  assert.notEqual(listenerStart, -1, 'beforeunload guard was not found');
  const handlerStart = source.indexOf('function(event)', listenerStart);
  const idleHandler = vm.runInNewContext(`(${extractFunctionAt(source, handlerStart)})`, {
    window:{}, deskJournalMemoInputEl:null, hasUnsavedDeskSupplies_: () => false, deskDailyPendingTaskMutations_: {}, getDeskDailyPendingMemoWriteCount_: () => 0
  });
  const idleEvent = { prevented: false, preventDefault() { this.prevented = true; } };
  idleHandler(idleEvent);
  assert.equal(idleEvent.prevented, false);
  assert.equal(idleEvent.returnValue, undefined);

  const dirtyHandler = vm.runInNewContext(`(${extractFunctionAt(source, handlerStart)})`, {
    window:{}, deskJournalMemoInputEl:null, hasUnsavedDeskSupplies_: () => true
  });
  const dirtyEvent = { prevented: false, preventDefault() { this.prevented = true; } };
  dirtyHandler(dirtyEvent);
  assert.equal(dirtyEvent.prevented, true);
  assert.equal(dirtyEvent.returnValue, '');
  const journalHandler = vm.runInNewContext(`(${extractFunctionAt(source, handlerStart)})`, {
    window:{}, deskJournalMemoInputEl:null, hasUnsavedDeskSupplies_: () => false, deskDailyPendingTaskMutations_: { t: {} }, getDeskDailyPendingMemoWriteCount_: () => 0
  });
  const journalEvent = { prevented: false, preventDefault() { this.prevented = true; } };
  journalHandler(journalEvent);
  assert.equal(journalEvent.prevented, true);

});

test('a pending purchase debounce marks supplies dirty before its delayed save begins', async () => {
  const source = await readFile(frontendPath, 'utf8');
  let scheduled;
  const state = { desk: { supplies: { unsavedChanges: false, saveTimer: null } } };
  const scheduleDeskSuppliesPurchaseSave = loadFunction(source, 'scheduleDeskSuppliesPurchaseSave_', {
    state,
    setTimeout: (callback, delay) => {
      scheduled = { callback, delay };
      return 42;
    },
    clearTimeout: () => {},
    syncDeskSuppliesAfterLocalChange_: () => Promise.resolve(),
    showClientMessage: () => {}
  });

  scheduleDeskSuppliesPurchaseSave();
  assert.equal(state.desk.supplies.unsavedChanges, true);
  assert.equal(state.desk.supplies.saveTimer, 42);
  assert.equal(scheduled.delay, 300);
});

test('supplies save clears dirty state only when the current payload still matches what was saved', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const sentPayload = { consumables: [{ id: 'paper', quantity: 2 }] };
  let currentPayload = sentPayload;
  const state = {
    activeModule: 'other',
    desk: { activeTab: 'other', supplies: { syncedSnapshot: { consumables: [] }, unsavedChanges: true } }
  };
  const persistDeskSuppliesRealtime = loadFunction(source, 'persistDeskSuppliesRealtime_', {
    state,
    JSON,
    buildDeskSuppliesPayload_: () => currentPayload,
    setDeskSuppliesSyncStatus_: () => {},
    canUseDeskCloudApi_: () => true,
    runServer: () => Promise.resolve({ success: true, data: sentPayload }),
    markDeskSuppliesSynced_: () => {},
    cloneDeskSuppliesSnapshot_: (data) => JSON.parse(JSON.stringify(data)),
    showClientMessage: () => {},
    renderDeskSupplies_: () => {}
  });

  currentPayload = { consumables: [{ id: 'paper', quantity: 3 }] };
  await persistDeskSuppliesRealtime(false);
  assert.equal(state.desk.supplies.unsavedChanges, false, 'the saved payload is the current payload in this write');

  state.desk.supplies.unsavedChanges = true;
  currentPayload = sentPayload;
  const pending = deferred();
  const mismatchedPersist = loadFunction(source, 'persistDeskSuppliesRealtime_', {
    state,
    JSON,
    buildDeskSuppliesPayload_: () => currentPayload,
    setDeskSuppliesSyncStatus_: () => {},
    canUseDeskCloudApi_: () => true,
    runServer: () => pending.promise,
    markDeskSuppliesSynced_: () => {},
    cloneDeskSuppliesSnapshot_: (data) => JSON.parse(JSON.stringify(data)),
    showClientMessage: () => {},
    renderDeskSupplies_: () => {}
  });
  const write = mismatchedPersist(false);
  currentPayload = { consumables: [{ id: 'paper', quantity: 4 }] };
  pending.resolve({ success: true, data: sentPayload });
  await write;
  assert.equal(state.desk.supplies.unsavedChanges, true, 'a newer local payload remains dirty after an older save succeeds');
});

test('tuition orders oldest previous payment across statuses and missing history last', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const compare = loadFunction(source, 'compareTuitionPreviousPayment_', {});
  const rows = [{studentName:'미기록'}, {studentName:'늦음',previousPaymentDate:'2026-08-20',status:'안내이전'}, {studentName:'빠름',previousPaymentDate:'2026-08-01',status:'납부완료'}];
  assert.deepEqual(rows.slice().sort(compare).map(r=>r.studentName), ['빠름','늦음','미기록']);
});

test('tuition receipt defaults to unpaid remainder and preserves collection sign', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const toNumber = (v,f) => Number.isFinite(Number(v)) ? Number(v) : f;
  const format = loadFunction(source, 'formatSignedAmountInput', {});
  const amount = loadFunction(source, 'getTuitionPaymentDefaultAmount_', {toNumber,formatSignedAmountInput:format});
  for (const [guideAmount,collectedAmount,expected] of [[500000,200000,'-300,000'],[500000,0,'-500,000'],[500000,500000,'0'],[500000,600000,'0'],[500000,-100000,'-500,000'],[0,0,'']]) assert.equal(amount({guideAmount,collectedAmount}), expected);
  assert.equal(amount(null), '');
});

test('tuition captions validate dates and include weekdays', async () => {
  const format = loadFunction(await readFile(frontendPath, 'utf8'), 'formatTuitionInputDate_', {});
  assert.equal(format('26-09-05'), '2026년 9월 5일 (토)');
  assert.equal(format('2024-02-29'), '2024년 2월 29일 (목)');
  assert.equal(format('2026-12-31'), '2026년 12월 31일 (목)');
  assert.equal(format('2026-02-29'), '날짜를 확인해 주세요.');
});

test('tuition status groups put unguided first and order dates within each group', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const compare = loadFunction(source, 'compareTuitionPreviousPayment_', {});
  const group = loadFunction(source, 'groupTuitionRowsByStatus_', {compareTuitionPreviousPayment_:compare,state:{tuition:{studentSort:'previous'}}});
  const rows = [
    {studentName:'완료', unpaidStatus:'납부완료', previousPaymentDate:'2026-08-01'},
    {studentName:'늦음', unpaidStatus:'안내이전', previousPaymentDate:'2026-08-20'},
    {studentName:'기록없음', unpaidStatus:'안내이전'},
    {studentName:'빠름', unpaidStatus:'안내이전', previousPaymentDate:'2026-08-03'},
    {studentName:'안내함', unpaidStatus:'안내완료', previousPaymentDate:'2026-08-02'},
  ];
  const result = group(rows);
  assert.equal(JSON.stringify(result.map(r=>r.__group ? `${r.status}:${r.count}` : r.studentName)), JSON.stringify(['안내이전:3','빠름','늦음','기록없음','안내완료:1','안내함','납부완료:1','완료']));
  assert.equal(rows[0].studentName,'완료');
  assert.equal(group([]).length,0);
  const unknown = group([{studentName:'새상태',unpaidStatus:'새상태'}, {studentName:'기본'}]);
  assert.equal(unknown[0].status,'안내이전');
  assert.equal(unknown[2].status,'새상태');
});


test('low-use desk menus are absent from navigation and initial asset requests', async () => {
  const html = await readFile(frontendPath, 'utf8');
  const nav = html.match(/<nav class="workspace-nav"[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.doesNotMatch(nav, /업무 팔로우|신규문의 관리센터|data-desk-tab="(?:workFollowup|inquiries)"/);
  assert.doesNotMatch(html, /(?:src|href)="\.\/(?:work-followup|inquiries|inquiry-analytics)\.(?:css|js)/);
  for (const page of ['dailyJournal', 'responseCenter', 'routines']) {
    assert.ok(nav.includes('data-desk-tab="' + page + '"'));
  }
});

test('desk navigation returns from settlement even when the remembered desk tab matches', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const marker = source.lastIndexOf('Array.prototype.forEach.call(deskTabEls, function(btn)');
  const start = source.indexOf('function()', marker);
  const handler = extractFunctionAt(source, start);
  let renders = 0, workspaceEntries = 0;
  const state = { activeModule: 'tuition', desk: { activeTab: 'dailyJournal' } };
  const click = vm.runInNewContext(`(${handler})`, {
    state, btn: { getAttribute: () => 'dailyJournal' },
    renderModuleLayout: () => { renders += 1; },
    enterWorkspace: () => { workspaceEntries += 1; }
  });
  click();
  assert.equal(state.activeModule, 'expense');
  assert.equal(state.desk.activeTab, 'dailyJournal');
  assert.equal(renders, 1);
  click();
  assert.equal(workspaceEntries, 2, 'choosing the current page also closes mobile navigation');
  assert.equal(renders, 1, 'already selected desk workflow should not re-render');
});

test('payroll amount changes parse grouped won and reject malformed or negative input', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const start = source.indexOf('var key = String(event.target.dataset.amountRowKey');
  const end = source.indexOf('savePayrollOverridesAndRefresh_();', start) + 'savePayrollOverridesAndRefresh_();'.length;
  assert.ok(start > 0 && end > start);
  const state = { amountOverrides: {} }; let saves = 0;
  const apply = vm.runInNewContext('(function(event){' + source.slice(start,end) + '})', {
    state, toNumber: (value, fallback) => Number(value) || fallback,
    savePayrollOverridesAndRefresh_: () => saves++
  });
  const target = {dataset:{amountRowKey:'row',baseAmount:'100000'},value:'225,000'};
  apply({target});assert.equal(state.amountOverrides.row,225000);assert.equal(target.value,'225,000');
  target.value='100,000';apply({target});assert.equal(state.amountOverrides.row,undefined);
  for (const value of ['-1','abc','12,34','', '1e5','1234,567','9'.repeat(400),'9007199254740993']) {target.value=value;apply({target});assert.equal(target.value,'100,000');}
  assert.equal(saves,2);
});

test('tuition redesign puts confirmation third and keeps secondary sort within statuses', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const state = {tuition:{studentSort:'outstanding'}};
  const group = loadFunction(source,'groupTuitionRowsByStatus_', {state,toNumber:(v,f)=>Number(v)||f});
  const rows=[{studentName:'완료',unpaidStatus:'납부완료',outstandingAmount:0},{studentName:'확인',unpaidStatus:'확인필요',outstandingAmount:10000},{studentName:'나',unpaidStatus:'안내이전',outstandingAmount:10},{studentName:'가',unpaidStatus:'안내이전',outstandingAmount:5},{studentName:'안내',unpaidStatus:'안내완료',outstandingAmount:50}];
  assert.deepEqual(Array.from(group(rows).filter(r=>!r.__group),r=>r.studentName),['나','가','안내','확인','완료']);
  state.tuition.studentSort='name';
  assert.deepEqual(Array.from(group(rows).filter(r=>!r.__group),r=>r.studentName),['가','나','안내','확인','완료']);
});

test('payroll top controls wait for server persistence before recalculation', async()=>{
 const source=await readFile(frontendPath,'utf8'), gate=deferred();let refreshed=false,patch;
 const state={selectedTeacher:'검증강사',salaryMode:'hourly',hourlyRate:45000,ratioPercent:65,payroll:{monthlyAnalysis:{loaded:true}}};
 const save=loadFunction(source,'saveSelectedPayrollSetting_',{state,setLoading:()=>{},savePayrollSettingsRequest_:updates=>{patch=updates[0];return gate.promise;},refreshSummary:()=>{refreshed=true;},applyTeacherSettingPreset:()=>{},showClientMessage:message=>{throw Error(message);}});
 const job=save();assert.equal(refreshed,false);assert.equal(patch.hourlyRate,45000);assert.equal(patch.ratioPercent,65);
 gate.resolve({success:true,settings:{'검증강사':{hourlyRate:45000,ratioPercent:65}}});await job;assert.equal(refreshed,true);assert.equal(state.teacherSettings['검증강사'].hourlyRate,45000);
});

test('reopening payroll monthly analysis fetches changed intranet totals even with unchanged settings',async()=>{
 const source=await readFile(frontendPath,'utf8');let calls=0;
 const analysis={loaded:true,rows:[{netSales:1}],inputSignature:JSON.stringify({ratioPercent:50,hourlyRate:30000,teacherSettings:{}})};
 const load=loadFunction(source,'loadPayrollMonthlyAnalysis_',{state:{payroll:{monthlyAnalysis:analysis},ratioPercent:50,hourlyRate:30000,teacherSettings:{}},toNumber:(n)=>Number(n),document:{getElementById:()=>null},payrollAnalysisRefreshBtnEl:null,runServer:async()=>({success:true,rows:[{netSales:++calls*100}]}),renderPayrollAnalysisYearOptions_:()=>{},renderPayrollMonthlyAnalysis_:()=>{}});
 await load(false);assert.equal(analysis.rows[0].netSales,100);await load(false);assert.equal(analysis.rows[0].netSales,200);assert.equal(calls,2);
});


test('journal pending task acknowledgement preserves a later queued edit', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const pending = { t: { task: { id: 't', title: 'later' }, deleted: false } };
  let persisted = 0;
  const forget = loadFunction(source, 'forgetDeskDailyPendingTaskMutation_', { deskDailyPendingTaskMutations_: pending, persistDeskPendingTasks_: () => persisted++ });
  forget('t', { id: 't', title: 'first' });
  assert.ok(pending.t);
  forget('t', { id: 't', title: 'later' });
  assert.equal(pending.t, undefined);
  assert.equal(persisted, 1);
  pending.t = { deleted: true };
  forget('t', { id: 't', title: 'older save' });
  assert.ok(pending.t, 'older save cannot clear newer delete');
  pending.t = { deleted: false, task: { id: 't', title: 'new edit' } };
  forget('t', { deleted: true });
  assert.ok(pending.t, 'older delete cannot clear newer edit');
});

test('successful read cannot mask a task or memo awaiting server save', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const state = { desk: { daily: {} } };
  const pending = { t: {} };
  const setStatus = loadFunction(source, 'setDeskDailySyncStatus_', { state, deskDailyPendingTaskMutations_: pending, getDeskDailyPendingMemoWriteCount_: () => 0, updateDeskDailyPendingMemoFlushButton_: () => {}, renderGlobalSyncWidget_: () => {} });
  setStatus('idle'); assert.equal(state.desk.daily.syncStatus, 'error');
  delete pending.t;
  setStatus('idle'); assert.equal(state.desk.daily.syncStatus, 'idle');
});


test('pending journal tasks survive reload and remain isolated by signed-in account', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const storage = new Map();
  const state = { cloudIdentity: { uid: 'a' } };
  const context = vm.createContext({ state, deskJournalAuthor_:()=>state.cloudIdentity.uid,renderDeskTaskRecovery_:()=>{},deskPendingTaskOwner_: '', deskDailyPendingTaskMutations_: {}, localStorage: { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v) }, showDeskMemoSaveStatus_: () => {} });
  vm.runInContext(extractFunction(source, 'restoreDeskPendingTasks_') + extractFunction(source, 'persistDeskPendingTasks_'), context);
  vm.runInContext('restoreDeskPendingTasks_(); deskDailyPendingTaskMutations_.t = { id: "t", dateKey: "2026-09-16", task: {title: "보관"} }; persistDeskPendingTasks_("t"); deskPendingTaskOwner_ = ""; deskDailyPendingTaskMutations_ = {}; restoreDeskPendingTasks_();', context);
  assert.equal(context.deskDailyPendingTaskMutations_.t.task.title, '보관');
  assert.match(context.deskDailyPendingTaskMutations_.t.error,/저장 결과/);
  const saved = JSON.parse(storage.get("desk-journal-pending-tasks:a"));
  storage.set("desk-journal-pending-tasks:a",JSON.stringify({...saved, other:{id:"other"}}));
  vm.runInContext('persistDeskPendingTasks_("t")',context);
  assert.equal(JSON.parse(storage.get("desk-journal-pending-tasks:a")).other.id,"other");
  state.cloudIdentity.uid = 'b';
  vm.runInContext('restoreDeskPendingTasks_();', context);
  assert.equal(Object.keys(context.deskDailyPendingTaskMutations_).length, 0);
  state.cloudIdentity.uid = 'a';
  vm.runInContext('restoreDeskPendingTasks_();', context);
  assert.ok(context.deskDailyPendingTaskMutations_.t);
});

test('journal retirement follows account status and permits reinstatement', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const context = vm.createContext({deskStaffStatusByName_: {}, canonicalizeDeskWorkerName_: value => String(value || '').trim(), isDeskRetiredWorker_: name => ['인유빈', '유지연', '이창연'].includes(name)});
  vm.runInContext(extractFunction(source, 'isDeskJournalInactiveWorker_'), context);
  assert.equal(context.isDeskJournalInactiveWorker_('원지영'), true);
  assert.equal(context.isDeskJournalInactiveWorker_('김유민'), true);
  assert.equal(context.isDeskJournalInactiveWorker_('안종성'), false);
  context.deskStaffStatusByName_ = { '김유민': 'ACTIVE', '안종성': 'INACTIVE' };
  assert.equal(context.isDeskJournalInactiveWorker_('김유민'), false);
  assert.equal(context.isDeskJournalInactiveWorker_('안종성'), true);
  context.deskStaffStatusByName_ = { '안종성': 'ACTIVE' };
  assert.equal(context.isDeskJournalInactiveWorker_('안종성'), false);
});

test('active journal roster includes off-duty workers and immediately reflects retirement', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const statuses = { 가휴무: 'ACTIVE', 나근무: 'ACTIVE', 김유민: 'INACTIVE', 정보면: 'INACTIVE' };
  const roster = loadFunction(source, 'getDeskActiveJournalWorkers_', {
    deskStaffStatusByName_: statuses, getDeskDateKey_: () => '2026-09-20',
    getDeskShiftWorkersForDate_: () => [{ worker: '나근무' }], canonicalizeDeskWorkerName_: n => n,
    normalizeDeskWorkerNameArray_: names => [...new Set(names)], isDeskJournalInactiveWorker_: n => statuses[n] !== 'ACTIVE'
  });
  assert.deepEqual(Array.from(roster(['원지영'])), ['나근무', '가휴무']);
  statuses.나근무 = 'INACTIVE';
  assert.deepEqual(Array.from(roster([])), ['가휴무']);
  statuses.정보면 = 'ACTIVE';
  assert.deepEqual(Array.from(roster([])), ['가휴무', '정보면']);
});

test('ledger filters exclude deleted and completed tasks from pending and follow-up', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const matches = loadFunction(source, 'matchesDeskLedgerFilter_', { getDeskTaskLedgerStatus_: loadFunction(source, 'getDeskTaskLedgerStatus_', {}) });
  const tasks = [{id:1}, {id:2,nextAction:'연락'}, {id:3,progressStatus:'확인 필요'}, {id:4,completed:true,nextAction:'기록'}, {id:5,deleted:true,completed:true}, {id:6,deleted:true}];
  const ids = filter => tasks.filter(t => matches(t, filter)).map(t => t.id);
  assert.deepEqual(ids('전체'), [1,2,3,4,5,6]);
  assert.deepEqual(ids('미완료'), [1,2,3]);
  assert.deepEqual(ids('완료'), [4]);
  assert.deepEqual(ids('후속 확인'), [2,3]);
  assert.deepEqual(ids('삭제됨'), [5,6]);
});

test('ledger deletion preserves source date and honors cancellation and permissions', async () => {
  const source = await readFile(frontendPath, 'utf8');
  let admin = true, confirmed = false;
  const calls = [];
  const state = { desk: { daily: { dateKey:'2026-09-20', taskLedger:[{id:'old',title:'업무',dateKey:'2026-04-03'}], ledgerDrafts:{old:{nextAction:'draft'}} } } };
  const remove = loadFunction(source, 'deleteDeskLedgerTask_', { state, isDeskAdminAccount_:()=>admin, confirm:()=>confirmed, deleteDeskDailyTask_:(...args)=>calls.push(args) });
  remove('old');
  assert.equal(calls.length,0);
  assert.ok(state.desk.daily.ledgerDrafts.old);
  confirmed=true; admin=false; remove('old');
  assert.equal(calls.length,0);
  admin=true; remove('old');
  assert.deepEqual(calls,[['old','2026-04-03']]);
  assert.equal(state.desk.daily.ledgerDrafts.old,undefined);
});

test('assignments sort newest first by assignment time, independent of edits and worker filters', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const compare = loadFunction(source, 'compareDeskAssignmentNewest_', {});
  const tasks = [
    {id:'old-edited',worker:'A',createdAt:'2026-04-08T14:36:00+09:00',updatedAt:'2026-09-20T19:00:00+09:00'},
    {id:'new',worker:'A',createdAt:'2026-09-19T11:13:00+09:00'},
    {id:'earlier',worker:'A',createdAt:'2026-09-16T19:31:00'},
    {id:'later',worker:'B',createdAt:'2026-09-16T12:15:00Z'},
    {id:'fallback',worker:'A',createdAt:'invalid',dateKey:'2026-09-18'},
    {id:'unknown',worker:'A'}
  ];
  const sorted=tasks.slice().sort(compare);
  assert.deepEqual(sorted.map(t=>t.id),['new','fallback','later','earlier','old-edited','unknown']);
  assert.deepEqual(sorted.filter(t=>t.worker==='A').map(t=>t.id),['new','fallback','earlier','old-edited','unknown']);
  assert.equal(compare({id:'a'},{id:'b'}),-1);
});

test('response messages use unambiguous names for the matching role only', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const context = vm.createContext({});
  vm.runInContext(extractFunction(source, 'personalizeDeskResponseMessage_'), context);
  const fill = context.personalizeDeskResponseMessage_;
  assert.equal(fill('{학생명} 학생', '김영호 학생이 시간표에 없는데 왔습니다.'), '김영호 학생');
  assert.equal(fill('{학생명}', '김연진학생 지각했어요'), '김연진');
  assert.equal(fill('{학부모명} / {학생명}', '박민수 어머님이 문의하셨어요'), '박민수 / {학생명}');
  assert.equal(fill('{강사명} / {학생명}', '이서준 선생님과 김영호 학생이 왔어요'), '이서준 / 김영호');
  assert.equal(fill('{강사명}', '이서준 강사가 연락했어요'), '이서준');
  assert.equal(fill('{학부모명}', '박민수 아버님이 왔어요'), '박민수');
  assert.equal(fill('{학생명}', '김영호 학생과 박민수 학생이 왔어요'), '{학생명}');
  assert.equal(fill('{학생명} / {강사명}', '해당 학생과 담당 강사'), '{학생명} / {강사명}');
  assert.equal(fill('{학생명}', '이름 없는 질문'), '{학생명}');
  assert.equal(fill('{학생명}', '고등학생이 왔어요'), '{학생명}');
  assert.equal(fill('{어머님성함} / {아버님성함}', '박민수 아버님이 왔어요'), '{어머님성함} / 박민수');
});

test('response log normalization preserves author metadata without inventing legacy authors', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const context = vm.createContext({ normalizeDeskResponseLogStatus_: x => x || '미처리' });
  vm.runInContext(extractFunction(source, 'normalizeDeskResponseLog_'), context);
  const normalize = context.normalizeDeskResponseLog_;
  assert.equal(normalize({ id:'a', text:'질문', createdByName:'입력자', createdByUid:'u1' }).createdByName, '입력자');
  assert.equal(normalize({ id:'a', text:'질문' }).createdByName, '');
});

test('recovery KPI matching isolates students and teachers and consumes each makeup once',async()=>{
 const source=await readFile(frontendPath,'utf8');
 const context=vm.createContext({toNumber:(v,d=0)=>Number(v)||d,formatStudentName:v=>v,roundToTwo:v=>Math.round(v*100)/100,formatHours:String});
 for(const name of ['normalizeTrackText','extractMonthDayKey','isRecoveryTypeCompatible','isRecoveryRelationLikely','getRecoveryScore','buildRecoveryTracker']) vm.runInContext(extractFunction(source,name),context);
 const base={name:'학생',studentId:'s1',teacher:'강사',subject:'수학',classType:'개별',className:'수학-개별-2h',hours:2,amount:60000,classDateLabel:'9/1',classDateKey:'2026-09-01',rowNumber:1};
 const absent={...base,rowKey:'a',attendanceCode:'결석예고',amount:0,absenceEstimatedAmount:60000};
 const makeup={...base,rowKey:'b',attendanceCode:'결석보강',classDateLabel:'9/2',classDateKey:'2026-09-02'};
 assert.equal(context.buildRecoveryTracker([absent,makeup]).done,1);
 assert.equal(context.buildRecoveryTracker([absent,{...makeup,studentId:'s2'}]).done,0);
 assert.equal(context.buildRecoveryTracker([absent,{...makeup,teacher:'다른강사'}]).done,0);
 assert.equal(context.buildRecoveryTracker([absent,{...absent,rowKey:'a2'},makeup]).done,1);
 assert.equal(context.buildRecoveryTracker([absent,{...makeup,hours:1}]).partial,1);
 assert.equal(context.buildRecoveryTracker([absent]).items[0].estimatedSourceAmount,60000);
 const cancel={...base,rowKey:'c',attendanceCode:'당일취소'};
 assert.equal(context.buildRecoveryTracker([cancel,{...makeup,attendanceCode:'보강',note:'9/1 당취 보충'}]).done,1);
 const linked={...makeup,attendanceCode:'보강',classType:'1:1',makeupAutoPriced:true,makeupOriginalId:'cancel',makeupOriginalDate:'2026-09-03',note:'9/1 당취'};
 const future={...cancel,lessonId:'cancel',classDateKey:'2026-09-03',classDateLabel:'9/3'};
 const items=context.buildRecoveryTracker([absent,{...cancel,lessonId:'unrelated'},linked,future]).items;
 assert.equal(items.find(i=>i.dateLabel==='9/3').status,'완료');
 assert.equal(items.filter(i=>i.status==='완료').length,1);
 assert.equal(context.buildRecoveryTracker([future,{...linked,makeupAutoPriced:false}]).done,0);
});

test('monthly chart filters expose cancellation and estimated absence without treating missing estimates as zero',async()=>{
 const source=await readFile(frontendPath,'utf8');
 const controls={payrollMonthlyAnalysisChart:{getContext:()=>({})},payrollShowCanceled:{checked:true},payrollShowAbsence:{checked:false}};
 let config;
 const context=vm.createContext({state:{payroll:{monthlyAnalysis:{}}},document:{getElementById:id=>controls[id]},Chart:class{constructor(_,c){config=c;}},formatWon:String});
 vm.runInContext(extractFunction(source,'renderPayrollMonthlyAnalysisChart_'),context);
 context.renderPayrollMonthlyAnalysisChart_([{monthLabel:'9월',canceledAmount:50000,absenceEstimatedAmount:80000,absenceUnknownCount:2},{monthLabel:'8월'}]);
 assert.equal(config.data.datasets[2].hidden,false);
 assert.equal(config.data.datasets[3].hidden,true);
 assert.equal(config.data.datasets[2].data[0],50000);
 assert.equal(config.data.datasets[3].data[0],80000);
 assert.equal(config.data.datasets[3].data[1],null);
 assert.equal(config.options.plugins.tooltip.callbacks.afterLabel({datasetIndex:3,dataIndex:0}),'추정 불가 2건 제외');
});

test('personal queue trusts saved progress rather than task arrival date', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const getStatus = loadFunction(source, 'getDeskTaskLedgerStatus_', {});
  assert.equal(getStatus({ dateKey: '2026-10-01', progressStatus: '대기' }), '대기');
  assert.equal(getStatus({ dateKey: '2026-09-01', progressStatus: '진행 중' }), '진행 중');
  assert.equal(getStatus({ completed: true, progressStatus: '대기' }), '완료');
});

test('failed queue writes restore confirmed task and preserve compatibility versions for editor forms', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const old = {id:'task',dateKey:'2026-10-01',worker:'나',title:'업무',progressStatus:'진행 중',version:3};
  const state = {cloudIdentity:{uid:'me'},desk:{daily:{dateKey:old.dateKey,taskLedger:[old],carryoverTasks:[],loadedDates:{}}}};
  const pending = {};
  let tasks = [old], sent;
  const save = loadFunction(source, 'upsertDeskDailyTask_', {
    state,DESK_ROUTINE_TEMPLATE_KEY:'2099-12-31',normalizeDeskDailyTask_:x=>({...x}),findDeskDailyTaskById_:()=>old,
    getDeskDateKey_:()=>old.dateKey,buildDeskCurrentDateTimeForKey_:()=> 'now',
    getDeskDailyJournalTasks_:()=>tasks,getDeskDailyJournalMemos_:()=>[],
    mergeDeskDailyJournalData_:(_date,next)=>{tasks=next;},
    deskDailyPendingTaskMutations_:pending,rememberDeskDailyPendingTaskMutation_:task=>{pending[task.id]={task};},
    persistDeskPendingTasks_:()=>{},showDeskMemoSaveStatus_:()=>{},
    refreshDeskDailyJournalSnapshotForDate_:()=>{},renderDeskDailyJournal_:()=>{},forgetDeskDailyPendingTaskMutation_:()=>{},
    enqueueDeskDailyMutation_:async fn=>{sent=await fn();return null;},saveDeskDailyTaskRemote_:async item=>item
  });
  await save({id:old.id,dateKey:old.dateKey,worker:'나',title:'업무',progressStatus:'완료',completed:true});
  assert.equal(sent.version,3,'editor forms that omit version use the known server baseline');
  assert.equal(tasks[0].progressStatus,'진행 중');
  assert.equal(tasks[0].syncState,'error');
  assert.ok(pending.task.error);
  assert.equal(pending.task.task.version,3);
  assert.equal(state.desk.daily.taskLedger[0].version,3);
});

test('history response from signed-out account cannot repopulate another account UI', async () => {
  const source = await readFile(frontendPath, 'utf8'), pending = deferred();
  const state={cloudIdentity:{uid:'old'},desk:{daily:{taskLedger:[]}}};
  const load=loadFunction(source,'loadDeskTaskHistory_',{
    state,findDeskDailyTaskById_:()=>({id:'x',dateKey:'2026-10-01'}),canEditDeskPersonalTask_:()=>true,
    renderDeskDailyJournal_:()=>{},runServer:()=>pending.promise
  });
  load('x');state.cloudIdentity.uid='new';state.desk.daily.taskHistories={};
  pending.resolve({success:true,history:[{version:1}]});await nextTurn();
  assert.deepEqual(state.desk.daily.taskHistories,{});
});


test('legacy and partial stock records keep unregistered branches out of purchases on server and client', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const state = { desk: { supplies: { purchaseBranchFilter: '전체' } } };
  const context = vm.createContext({ state });
  for (const name of [
    'getDeskSupplyBranches_', 'normalizeDeskSupplyBranch_', 'deskSupplyNumber_', 'normalizeDeskSupplyStock_',
    'buildDeskSupplyBranchStocks_', 'getDeskSupplySourceStocks_', 'mergeDeskSupplyStocks_', 'normalizeDeskConsumables_',
    'normalizeDeskConsumable_', 'normalizeDeskSearchValue_', 'parseDeskTagList_', 'normalizeDeskSupplyChangeHistory_',
    'getDeskSupplyStockEntries_', 'getDeskSupplyStock_', 'deskSupplyStockKey_', 'getDeskPurchaseCandidateItems_'
  ]) vm.runInContext(extractFunction(source, name), context);
  const inactive = { qty: 0, maxQty: 0, safetyQty: 0 };
  const low = { qty: 0, maxQty: 8, safetyQty: 2 };
  const other = { qty: 6, maxQty: 10, safetyQty: 1 };
  const disabled = { qty: 3, maxQty: 0, safetyQty: 1 };
  const cases = [
    { rows: [{ branch: '본관', ...low }], stocks: [low, inactive, inactive] },
    { rows: [{ branch: '2관', branchStocks: {}, ...other }], stocks: [inactive, other, inactive] },
    { rows: [{ stocks: { '2관': low, '3관': disabled } }], stocks: [inactive, low, disabled] },
    { rows: [{ branch: '본관', ...other }, { branch: '2관', ...low }], stocks: [other, low, inactive] },
    { rows: [{ branchStocks: { '본관': {}, '3관': { qty: 7 } } }], stocks: [inactive, inactive, { qty: 7, maxQty: 7, safetyQty: 0 }] },
    { rows: [{ branchStocks: { '2관': other, '2관(4층)': low, '3관': low } }], stocks: [inactive, other, low, low] },
    { rows: [{}], stocks: [inactive, inactive, inactive] }
  ];
  for (const { rows, stocks } of cases) {
    const raw = rows.map((row, index) => ({ id: 'item' + index, itemName: '종이', ...row }));
    const branches = ['본관', '2관', '3관', '2관(4층)'];
    const expected = Object.fromEntries(branches.map((branch, index) => [branch, stocks[index] || inactive]));
    const client = context.normalizeDeskConsumables_(raw);
    const server = suppliesData({ consumables: raw });
    assert.equal(client.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(client[0].branchStocks)), expected);
    assert.deepEqual(server.consumables[0].branchStocks, expected);
    if (raw.length === 1) {
      assert.deepEqual(JSON.parse(JSON.stringify(context.buildDeskSupplyBranchStocks_(raw[0]))), expected);
      assert.deepEqual(supplyConsumable(raw[0]).branchStocks, expected);
    }
    assert.deepEqual(suppliesData(server).consumables[0].branchStocks, expected);
    state.desk.supplies.consumables = client;
    assert.deepEqual(Array.from(context.getDeskPurchaseCandidateItems_(), entry => entry.branch).sort(),
      branches.filter(branch => branch !== '3관' && expected[branch].maxQty > 0).sort());
    for (const branch of branches) {
      assert.equal(server.purchaseSelections['item0:' + branch].selected, branch !== '3관' && expected[branch].maxQty > 0 && expected[branch].qty <= expected[branch].safetyQty);
    }
  }
});

test('disabled supply branches stay out of replenishment filters and purchase entries', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const branches = ['본관', '2관', '3관'];
  const item = (id, maxima) => ({ id, itemName: id, branchStocks: Object.fromEntries(branches.map((branch, i) => [branch, { qty: 0, maxQty: maxima[i], safetyQty: 1 }])) });
  const disabled = item('disabled', [0, 0, 0]);
  const active = item('active', [0, 5, 0]);
  const state = { desk: { supplies: { consumables: [disabled, active], stockFilter: 'attention' } } };
  const context = vm.createContext({ state, deskSupplyBranchLabel_: key => key, getDeskSupplyBranches_: () => branches,
    getDeskSupplyStock_: (entry, branch) => entry.branchStocks[branch],
    deskSupplyStockKey_: (id, branch) => id + ':' + branch,
    normalizeDeskSearchValue_: value => String(value || ''), formatDeskTagList_: () => '' });
  for (const name of ['getDeskSupplyStockEntries_', 'getDeskSupplyStatus_', 'getDeskSupplyItemStatus_', 'getDeskVisibleSupplyItems_']) vm.runInContext(extractFunction(source, name), context);
  assert.equal(context.getDeskVisibleSupplyItems_().map(entry => entry.id).join(','), 'active');
  assert.equal(context.getDeskSupplyStockEntries_([disabled, active]).map(entry => entry.branch).join(','), '2관');
  state.desk.supplies.stockFilter = '전체';
  assert.equal(context.getDeskVisibleSupplyItems_().map(entry => entry.id).join(','), 'active,disabled');
});

test('group report classifies school suffixes and splits payments without double-counting partial payments', async () => {
  const source = await readFile(new URL('../../../docs/tuition-groups.js', import.meta.url), 'utf8');
  const context = vm.createContext({});
  ['tuitionSchoolGroup_', 'tuitionGroupStatus_', 'tuitionNoticeAgeHtml_'].forEach(name => vm.runInContext(extractFunction(source, name), context));
  assert.equal(context.tuitionSchoolGroup_({school:'중경고',grade:'3학년'}).level, '고등');
  assert.equal(context.tuitionSchoolGroup_({school:'신반포중학교',grade:'2'}).level, '중등');
  for (const value of ['재수','재수생','삼수','사수','N수','5수','교육청','서울교육청','검정고시','기타','기타 학생']) {
    for (const row of [{school:value,grade:'1'},{school:'중경고',grade:value}]) {
      const group=context.tuitionSchoolGroup_(row);assert.equal(group.level,'고등',value);assert.equal(group.grade,3,value);
    }
  }
  for (const [school,grade,level,expected] of [['중경고','1','고등',1],['중경고','2','고등',2],['반포초','6','초등',6],['신반포중','3','중등',3],['','','',0],['미입력','', '',0]]) {
    const group=context.tuitionSchoolGroup_({school,grade});assert.equal(group.level,level);assert.equal(group.grade,expected);
  }
  assert.equal(context.tuitionGroupStatus_({guideAmount:100, collectedAmount:40, unpaidStatus:'안내완료'}).payment, 'partial');
  assert.equal(context.tuitionGroupStatus_({guideAmount:100, collectedAmount:100}).payment, 'paid');
  assert.equal(context.tuitionGroupStatus_({guideAmount:0, collectedAmount:0}).payment, 'unpaid');
  assert.equal(context.tuitionGroupStatus_({guideAmount:100, collectedAmount:0, contactCount:1, unpaidStatus:'안내이전'}).informed, false);
  assert.match(context.tuitionNoticeAgeHtml_(''), /안내일 기록 없음/);
});

test('notice elapsed days follow Seoul midnight, not elapsed 24-hour periods', async () => {
  const source = await readFile(new URL('../../../docs/tuition-groups.js', import.meta.url), 'utf8');
  class FixedDate extends Date { static now() { return Date.parse('2026-10-03T15:01:00Z'); } }
  const context = vm.createContext({ Date: FixedDate });
  vm.runInContext(extractFunction(source, 'tuitionNoticeAgeHtml_'), context);
  assert.match(context.tuitionNoticeAgeHtml_('2026-10-03T14:59:00Z'), /D\+1/);
  assert.match(context.tuitionNoticeAgeHtml_('2026-10-03T15:00:00Z'), /D\+0/);
  assert.match(context.tuitionNoticeAgeHtml_('2026-10-05T00:00:00Z'), /안내일 확인 필요/);
});

test('payroll row settlement uses discounted net and keeps excluded/hourly rows explicit', async () => {
 const source=await readFile(frontendPath,'utf8');
 const context=vm.createContext({toNumber:(v,d=0)=>Number.isFinite(Number(v))?Number(v):d,formatWon:v=>v.toLocaleString('ko-KR')+'원',formatPayrollPercent:String});
 vm.runInContext(extractFunction(source,'buildPayrollSettlementCell'),context);
 const row={recognized:true,netAmount:54000,settlementPercentApplied:50,effectiveSalaryMode:'ratio'};
 assert.match(context.buildPayrollSettlementCell(row),/27,000원/);
 assert.match(context.buildPayrollSettlementCell(row),/54,000원 × 50%/);
 assert.match(context.buildPayrollSettlementCell({...row,recognized:false}),/정산 제외/);
 assert.equal(context.buildPayrollSettlementCell({...row,sourcePending:true}),'확인 필요');
 assert.match(context.buildPayrollSettlementCell({...row,effectiveSalaryMode:'hourly'}),/중복 시간 제외/);
 assert.match(context.buildPayrollSettlementCell({...row,effectiveSalaryMode:'hourly',settlementPercentOverridden:true}),/27,000원/);
});

test('journal preserves early morning times and manual edits override legacy text prefixes', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const context = vm.createContext({
    pad2_: value => String(value).padStart(2, '0'),
    state: { desk: { daily: { dateKey: '2026-10-11' } } },
    buildDeskCurrentDateTimeForKey_: () => '2026-10-11T10:00:00',
    alert: () => {},
  });
  for (const name of ['parseDeskMemoTimeText_', 'parseDeskMemoLeadingTime_', 'buildDeskJournalDateTime_', 'getDeskMemoDisplayParts_', 'saveDeskDailyMemoTime_']) {
    vm.runInContext(extractFunction(source, name), context);
  }
  for (const [input, expected] of [['00:00','00:00'],['01:30','01:30'],['07:15','07:15'],['13:30','13:30'],['오후 1:30','13:30'],['오전 12:00','00:00'],['25:70','']]) {
    assert.equal(context.parseDeskMemoTimeText_(input, true), expected);
  }
  let saved;
  const memo = { id: 'early', dateKey: '2026-10-11', text: '01:30 마감 정리', createdAt: '2026-10-11T10:00:00' };
  context.getDeskDailyJournalMemos_ = () => [memo];
  context.upsertDeskDailyMemo_ = value => { saved = value; };
  assert.equal(context.getDeskMemoDisplayParts_(memo).createdAt, '2026-10-11T01:30:00');
  context.saveDeskDailyMemoTime_('early', '02:15');
  assert.equal(saved.text, '마감 정리');
  assert.equal(context.getDeskMemoDisplayParts_(saved).createdAt, '2026-10-11T02:15:00');
  saved = undefined;
  context.saveDeskDailyMemoTime_('early', '25:70');
  assert.equal(saved, undefined);
});

test('shared notices follow publication time regardless of manual order or later edits', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const compare = loadFunction(source, 'compareDeskSharedTask_', {});
  const older = { id:'old', createdAt:'2026-10-01T09:00:00', updatedAt:'2026-10-11T12:00:00', sortOrder:-100 };
  const newer = { id:'new', createdAt:'2026-10-11T09:00:00', sortOrder:100 };
  assert.deepEqual([older,newer].sort(compare).map(item => item.id), ['new','old']);
});

test('personal report excludes all shared notices and summarizes worker hours and task types', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const tasks = [
    {worker:'테스트',shared:true,title:'노출 공지'},
    {worker:'테스트',shared:true,hiddenFromWorkerBand:true,title:'숨긴 공지'},
    {worker:'테스트',completed:true,title:'교실 정리',category:'시설'},
    {worker:'테스트',completed:false,title:'후속 연락',category:'상담'},
    {worker:'다른 사람',completed:true,title:'다른 작업',category:'시설'},
  ];
  const report = loadFunction(source, 'buildDeskDailyReportText_', {
    state:{desk:{daily:{dateKey:'2026-10-11',reportWorker:'테스트'},scheduleItems:[{date:'2026-10-11',worker:'테스트',hours:6.5}]}},
    collectDeskDailyWorkers_:()=>[], getDeskDailyJournalTasks_:()=>tasks,
    mergeDeskDailyCarryoverTasks_:(_,items)=>items, isDeskSharedTask_:item=>item.shared,
    isSameDeskWorkerName_:(a,b)=>a===b, isDeskImportantTask_:()=>false,
    getDeskDailyJournalMemos_:()=>[{worker:'테스트',category:'상담',text:'학부모 연락',createdAt:'2026-10-11T01:30:00'}],
    compareDeskDailyMemo_:()=>0, compareDeskShift_:()=>0, isDeskMemoHighlighted_:()=>false,
    getDeskWeekIndex_:()=>2, formatDeskDateLabel_:v=>v,
    getDeskDisplayRole_:()=> '데스크', formatDeskReportShiftTime_:()=> '09:30–16:00',
    formatDeskHours_:v=>v+'시간', getDeskCountedHours_:i=>i.hours, sumDeskCountedHours_:items=>items.reduce((sum,i)=>sum+i.hours,0),
    getDeskTaskMeta_:i=>({label:i.category}), getDeskMemoType_:i=>i.category,
    getDeskMemoDisplayParts_:i=>i, formatDeskReportTimeFromStamp_:s=>s.slice(11,16),
  })("15:00–15:30 (총 30분)");
  assert.match(report, /등록 휴게시간 15:00–15:30 \(총 30분\)/);
  assert.doesNotMatch(report, /노출 공지|숨긴 공지|다른 작업|\[공동\]/);
  assert.match(report, /총 근무시간\(등록 근무표 기준\): 6.5시간/);
  assert.match(report, /총 처리 기록 2건/);
  assert.match(report, /시설: 1건/);
  assert.match(report, /상담: 1건/);
  assert.match(report, /01:30 \[상담\] 학부모 연락/);
});

test('new journal form persists a leading 01:30 time rather than the input wall clock', async () => {
  const source = await readFile(frontendPath, 'utf8');
  let saved;
  const context = vm.createContext({
    pad2_: value => String(value).padStart(2,'0'),
    window:{}, state:{desk:{daily:{dateKey:'2026-10-11'}}},
    deskJournalMemoSubmitBtnEl:null, deskJournalMemoWorkerEl:{value:'테스트'},
    deskJournalMemoInputEl:{value:'01:30 마감 정리',focus(){}},
    deskJournalMemoDurationEl:{value:'45'}, alert:()=>{},
    nextDeskDailyMemoClientOrder_:()=>123, buildDeskCurrentDateTimeForKey_:()=> '2026-10-11T10:00:00',
    buildDeskShiftId_:()=> 'new-memo', showDeskMemoSaveStatus_:()=>{},
    syncDeskMemoComposerState_:()=>{}, upsertDeskDailyMemo_:(value,done)=>{saved=value;done();},
  });
  for (const name of ['parseDeskMemoTimeText_','parseDeskMemoLeadingTime_','buildDeskJournalDateTime_','saveDeskDailyMemoFromForm_']) vm.runInContext(extractFunction(source,name),context);
  context.saveDeskDailyMemoFromForm_();
  assert.equal(saved.createdAt,'2026-10-11T01:30:00');
  assert.equal(saved.updatedAt,'2026-10-11T10:00:00');
  assert.equal(saved.dateKey,'2026-10-11');
  assert.equal(saved.text,'01:30 마감 정리');
  assert.equal(saved.durationMinutes,45);
  assert.equal(context.deskJournalMemoDurationEl.value,'');
  saved=undefined;
  context.deskJournalMemoInputEl.value='잘못된 시간';
  context.deskJournalMemoDurationEl.value='-1';
  context.saveDeskDailyMemoFromForm_();
  assert.equal(saved,undefined);
  assert.equal(context.deskJournalMemoInputEl.value,'잘못된 시간');
});

test('daily report uses the selected worker’s uncancelled slots on the shift date, including overnight and delegated breaks', async () => {
  const context = vm.createContext({ window:{} });
  vm.runInContext(await readFile(new URL('../../../docs/desk-breaks.js',import.meta.url),'utf8'),context);
  const format=context.window.DeskBreaks.reportSummary, dateKey='2026-12-01';
  const slot=(uid,start,end,date=dateKey)=>({uid, name:'담당자', start,end,dateKey:date});
  const day={dateKey,workers:[{uid:'a',name:'담당자'}],slots:[
    {...slot('a',1430,1450),actorUid:'manager'},slot('a',780,810),slot('b',900,930),slot('a',0,10,'2026-11-30')
  ],history:[{...slot('a',850,860),action:'cancel'}]};
  assert.equal(format(day,'담당자',(a,b)=>a===b),'13:00–13:30 / 23:50–익일 00:10 (총 50분)');
  assert.equal(format(day,'다른 사람',(a,b)=>a===b),'등록 없음');
  assert.equal(format({...day,slots:[]},'담당자',(a,b)=>a===b),'등록 없음');
});

test('report shares pending reads, ignores a previous date response and retries a failed export', async () => {
  const page=await readFile(frontendPath,'utf8'), requests=[], line={};
  const daily={dateKey:'2026-12-01',reportWorker:'가',workerDetailTab:'report'};
  const context=vm.createContext({
    state:{cloudIdentity:{uid:'self'},desk:{daily}}, document:{getElementById:()=>line},
    deskReportBreakRead_:null,isSameDeskWorkerName_:(a,b)=>a===b,
    DeskBreaks:{reportSummary:(day,name)=>day.dateKey+' '+name},
    runDeskCloudApi_:(_,p)=>new Promise((resolve,reject)=>requests.push({resolve,reject,...p})),
  });
  for(const name of ['deskReportBreakContext_','updateDeskReportBreakLine_','loadDeskReportBreakDay_','getDeskBreakSummaryForCopy_']){
    vm.runInContext((name==='getDeskBreakSummaryForCopy_'?'async ':'')+extractFunction(page,name),context);
  }
  const run=()=>context.getDeskBreakSummaryForCopy_();
  const finish=req=>req.resolve({success:true,dateKey:req.dateKey,workers:[],slots:[]});
  const old=run(), alsoOld=run();assert.equal(requests.length,1);
  daily.dateKey='2026-12-02';daily.reportWorker='나';
  const fresh=run();finish(requests[1]);assert.equal(await fresh,'2026-12-02 나');
  finish(requests[0]);await assert.rejects(old,/바뀌었습니다/);await assert.rejects(alsoOld,/바뀌었습니다/);
  assert.match(line.textContent,/2026-12-02 나/);
  const failed=run();requests[2].reject(new Error('연결 실패'));
  await assert.rejects(failed,/연결 실패/);assert.match(line.textContent,/조회 실패/);
  const retried=run();finish(requests[3]);assert.equal(await retried,'2026-12-02 나');
});

test('report activity timeline preserves gaps, early hours, overnight dates and empty states', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const render = loadFunction(source, 'buildDeskReportActivityHtml_', {
    getDeskMemoDisplayParts_:i=>i, formatDeskJournalTimeOnly_:s=>s.slice(11,16),
    getDeskMemoType_:i=>i.category, getDeskReportTypeStyle_:()=>({color:'#64748b'}),
    renderDeskReportTypeBadge_:s=>s, escapeHtml:s=>String(s),
  });
  const entry=(time,category='일반')=>({createdAt:time,category});
  const html=render([entry('2026-10-11T01:30:00'),entry('2026-10-10T23:30:00'),entry('2026-10-11T00:00:00','상담')]);
  assert.match(html,/2시간 0분/);
  assert.equal((html.match(/class="desk-report-activity-track"/g)||[]).length,1);
  assert.match(html,/class="desk-report-activity-legend"/);
  assert.doesNotMatch(html,/desk-report-activity-row/);
  assert.match(html,/left:25.000%/);
  assert.equal((html.match(/class="desk-report-activity-dot"/g)||[]).length,3);
  assert.match(render([]),/시간이 기록된 업무가 없습니다/);
  assert.match(render([entry('invalid')]),/시간이 기록된 업무가 없습니다/);
  assert.match(render([entry('2026-10-11T01:30:00')]),/기록 1건/);
  assert.doesNotMatch(html,/NaN|Infinity/);
});

test('report duration extends the timeline endpoint without adding overlapping work twice', async () => {
  const source=await readFile(frontendPath,'utf8');
  const render=loadFunction(source,'buildDeskReportActivityHtml_',{
    getDeskMemoDisplayParts_:i=>i,formatDeskJournalTimeOnly_:s=>s.slice(11,16),getDeskMemoType_:i=>i.category,
    getDeskReportTypeStyle_:()=>({color:'#64748b'}),renderDeskReportTypeBadge_:s=>s,escapeHtml:s=>String(s),
  });
  const html=render([
    {createdAt:'2026-10-11T23:30:00+09:00',durationMinutes:90,category:'상담'},
    {createdAt:'2026-10-12T00:00:00+09:00',durationMinutes:30,category:'자료'}
  ]);
  assert.match(html,/1시간 30분/);
  assert.equal((html.match(/class="desk-report-activity-range"/g)||[]).length,2);
  assert.match(html,/width:100.000%/);
  assert.match(html,/소요 90분/);
  assert.doesNotMatch(html,/NaN|Infinity/);
});

test('rank assets load through authenticated API without Firestore and failed directory can retry', async () => {
  const source = await readFile(frontendPath, 'utf8');
  let fail=true,calls=0;
  const context=vm.createContext({console:{warn(){}},state:{firebaseUser:{uid:'test'},desk:{staffIcons:{loaded:false,byName:{}}}},canonicalizeDeskWorkerName_:n=>String(n||'').trim(),getDeskIdentityName_:()=>'',runServer:async method=>{
    calls++;
    if(method==='getDeskStaffDirectory'){if(fail)throw Error('temporary');return {success:true,staff:[{uid:'worker',name:'가직원',staffPosition:'대리'}]};}
    return {success:true,icons:[{category:'PERSON',status:'ACTIVE',lookupKey:'staff-position:대리',imageUrl:'https://example.com/deputy.png'}]};
  }});
  for(const name of ['normalizeDeskStaffIconName_','normalizeDeskStaffIconAsset_','indexDeskStaffIcons_','loadDeskSharedStaffIcons_'])vm.runInContext(extractFunction(source,name),context);
  await context.loadDeskSharedStaffIcons_(false);assert.equal(context.state.desk.staffIcons.loaded,false);
  fail=false;await context.loadDeskSharedStaffIcons_(false);assert.equal(context.state.desk.staffIcons.byName['가직원'].imageUrl,'https://example.com/deputy.png');
  const count=calls;await context.loadDeskSharedStaffIcons_(false);assert.equal(calls,count);
});

test('stock units follow only explicit branch annotations and retain pack specifications', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const unit = loadFunction(source, 'getDeskBranchStockUnit_', {});
  assert.equal(unit('박스(다스)(2,3관은 자루)', '본관'), '박스(다스)');
  assert.equal(unit('박스(다스)(2,3관은 자루)', '2관'), '자루');
  assert.equal(unit('박스(100개)(2,3관은 낱개 수)', '3관'), '낱개');
  assert.equal(unit('박스(100개)', '2관'), '박스(100개)');
  assert.equal(unit('박스(관별 기준 확인)', '3관'), '박스(관별 기준 확인)');
});

test('unavailable supplies write API restores the confirmed baseline and rejects edits', async () => {
  const source = await readFile(frontendPath, 'utf8');
  const previous = { purchaseRequestNote: '기존' };
  const edited = { purchaseRequestNote: '변경' };
  const state = { desk: { supplies: { syncedSnapshot: previous, realtimeEnabled: false } } };
  let restored;
  const context = vm.createContext({
    state, deskSuppliesSession_: 1, deskSuppliesWrite_: null, clearTimeout,
    canUseDeskCloudApi_: () => false, buildDeskSuppliesPayload_: () => edited,
    setDeskSuppliesSyncStatus_: () => {}, renderDeskSupplies_: () => {},
    applyDeskSuppliesData_: (value, confirmed) => { if (confirmed) restored = value; }
  });
  vm.runInContext(extractFunction(source, 'persistDeskSuppliesRealtime_'), context);
  const save = vm.runInContext('(' + extractFunction(source, 'syncDeskSuppliesAfterLocalChange_') + ')', context);
  await assert.rejects(save(), /연결 다시시도/);
  assert.equal(restored, previous);
  assert.equal(context.deskSuppliesWrite_, null);
});

test('quick input with unavailable storage sends a guarded write and clears only after an exact server acknowledgement', async t => {
  const source = await readFile(frontendPath,'utf8');
  const js = name => readFile(new URL('../../../docs/'+name,import.meta.url),'utf8');
  for (const [scenario, response] of [['full','ok'],['blocked','ok'],['offline','error'],['lost reply','lost'],['wrong acknowledgement','mismatch'],['server conflict','conflict'],['typing during save','changed'],['different worker','switched']]) await t.test(scenario,async()=>{
    const tab = new Map(), notes=[], requests=[], rows=[], gate = deferred();
    const area={getItem:k=>null,setItem(){throw Error('storage unavailable')},removeItem(){}};
    const nodes={};
    const ctx=vm.createContext({crypto,console,Promise,Map,Set,Date, JSON,
      localStorage:area,sessionStorage:scenario==='full'?{setItem:(k,v)=>tab.set(k,v),getItem:k=>tab.get(k)??null,removeItem:k=>tab.delete(k)}:area,
      document:{getElementById:id=>nodes[id]??=( {} )},clearTimeout(){},setTimeout(){},
      state:{cloudIdentity:{uid:'test-id'},desk:{daily:{dateKey:'2026-12-09',selectedWorker:'근무자',loadedDates:{},memoType:'시설'}}},
      deskJournalMemoSubmitBtnEl:{},deskJournalMemoWorkerEl:{value:'근무자'},deskJournalMemoInputEl:{value:'',focus(){}},deskJournalMemoDurationEl:{value:''},
      DESK_ROUTINE_TAB_KEY:'__routine',deskDirectMemoSaves_:new Map(),deskDailyMemoSaveRetryAt_:{},
      isDeskDailyMemoDeleted_:()=>false,canonicalizeDeskWorkerName_:v=>v,normalizeDeskDailyMemoClientOrder_:Number,
      getDeskDailyJournalMemos_:()=>rows,getDeskDailyJournalTasks_:()=>[],mergeDeskDailyJournalData_:(d,t,rs)=>rows.splice(0,rows.length,...rs),
      refreshDeskDailyJournalSnapshotForDate_(){},renderDeskDailyJournal_(){},syncDeskMemoComposerState_(){},showDeskMemoSaveStatus_:(text,tone)=>notes.push([text,tone]),
      nextDeskDailyMemoClientOrder_:()=>5001+requests.length,buildDeskCurrentDateTimeForKey_:()=>'2026-12-09T15:31:30.000',
      pad2_:v=>String(v).padStart(2,'0'),buildClientRequestId_:()=>crypto.randomUUID(),delay_:()=>Promise.resolve(),
      runDeskDailyJournalServerMutation_:async(fn,p)=>{
        assert.equal(fn,'saveDeskDailyJournalMemo'); requests.push(p); await gate.promise;
        if(response==='error'||(response==='lost'&&requests.length===1))throw Error('offline');
        if(response==='conflict')return {journalConflict:true,success:false};
        return {success:true,memo:{...p.memo,...(response==='mismatch'?{text:'다른 기록'}:{})}};
      }
    });
    ctx.window=ctx;
    vm.runInContext(await js('journal-outbox.js'),ctx);
    vm.runInContext(await js('journal-drafts.js'),ctx);
    for(const n of ['normalizeDeskDailyMemo_','getDeskDailyMemoSaveSignature_','deskReplacedMemoVersions_','rememberDeskDailyPendingMemoWrite_',
      'saveDeskDailyMemoServer_','saveDeskMemoWithoutOutbox_','upsertDeskDailyMemo_','parseDeskMemoTimeText_','parseDeskMemoLeadingTime_','buildDeskJournalDateTime_','saveDeskDailyMemoFromForm_'])
      vm.runInContext(extractFunction(source,n),ctx);
    ctx.DeskMemoDrafts.switchComposer();
    const input=ctx.deskJournalMemoInputEl; input.value='13:00 테스트 청소'; ctx.DeskMemoDrafts.recordComposer();
    const first=ctx.saveDeskDailyMemoFromForm_(), again=ctx.saveDeskDailyMemoFromForm_();
    await Promise.resolve();assert.equal(requests.length,1);assert.equal(input.value,'13:00 테스트 청소'); assert.equal(rows.length,0);
    assert.deepEqual(Array.from(requests[0].expectedVersions),[null]);
    if(response==='changed'){ input.value='다음 업무';ctx.DeskMemoDrafts.recordComposer(); }
    if(response==='switched'){ctx.state.desk.daily.selectedWorker='다른 근무자';ctx.deskJournalMemoWorkerEl.value='다른 근무자';ctx.DeskMemoDrafts.switchComposer();input.value='다른 근무자 초안';ctx.DeskMemoDrafts.recordComposer();}
    gate.resolve();await Promise.all([first,again]);
    if(['error','mismatch','conflict','lost'].includes(response)){
      assert.equal(rows.length,0);assert.equal(input.value,'13:00 테스트 청소');assert.equal(notes.at(-1)[1],'error');
      if(response==='lost'){
        await ctx.saveDeskDailyMemoFromForm_();assert.deepEqual(requests[1].memo,requests[0].memo);
        assert.equal(rows.length,1);assert.equal(input.value,'');
      }
    }else{
      assert.equal(rows.length,1);assert.equal(rows[0].createdAt,'2026-12-09T13:00:00');
      assert.equal(input.value,response==='changed'?'다음 업무':response==='switched'?'다른 근무자 초안':'');
      assert.equal(notes.at(-1)[1],'saved');
    }
  });
});
