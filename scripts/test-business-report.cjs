// No network or real receipts. Feed the actual monthly handlers into the dialog.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const html = fs.readFileSync('docs/index.html','utf8');
const part = (start,end) => {
  const i = html.indexOf(start), j = html.indexOf(end,i+1);
  assert(i >= 0 && j > i,start);
  return html.slice(i,j);
};
async function fixture() {
  const {createTuitionHandlers} = await import('../services/desk-api/src/tuition/handlers.js');
  const docs = {};
  const add = (month,records) => {
    const payments = records.map(([business,amount,paidAt,extra],i) => ({
      studentName:'테스트학생', approvalNo:'test-'+i, requestId:month+'-'+i, paymentType:'결제링크',
      sourceMonth:month,sourceDueMonth:month,business,amount,paidAt,...extra
    }));
    docs['tuitionMonthIndex/tmi_'+month] = {monthName:month};
    docs['tuitionMonthSnapshots/tm_'+month] = {success:true,selectedMonth:month,rows:[],payments};
    docs['tuitionPaymentReadIndexes/payment_month_'+month] = {monthName:month,payments,seeded:true};
  };
  add('26-12s',[
    ['반포',-100000,'2026-12-02'],['반포관',-30000,'12/03'],['반포2관',-250000,'12/03'],
    ['반포 2관',15000,'2026-12-06'],['반포2',5000,'1/2'],['',-4500,'12/11'],
    ['반포3관',-500,'12/12'],['반포',-700,'12/12',{countsAsPayment:false}],
    ['반포2관',-123,'2/30'],['반포',-200,''],['세곡관',-4300,'12/12'],
    ['대치',-5300,'12/12'],['압구정',-6200,'12/12'],['반포',0,'12/12']
  ]);
  add('27-01s',[['반포2',-10000,'12/31',{studentName:'다른학생'}]]);
  add('27-02s',[]);
  const api = createTuitionHandlers({store:{
    get:async k=>docs[k],list:async c=>Object.keys(docs).filter(k=>k.startsWith(c+'/')).map(k=>docs[k]),listWhere:async()=>[]
  }});
  const data = await api.getTuitionMonthSummary({monthName:'26-12s'});
  const sales = await api.getTuitionMonthlySalesOverview();
  assert(data.success && sales.success, data.message || sales.message);
  assert.equal(data.briefingPayments.length,15);
  return {data, sales};
}
async function run() {
  const {data,sales} = await fixture();
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:900}});
    const errors = [];
    page.on('pageerror',err=>errors.push(err.message));
    page.setDefaultTimeout(3500);
    await page.route('**/*',route=>route.abort());
    await page.setContent('<!doctype html><meta charset=utf-8>'+part('<style>','</style>')+'</style><body>'+
      part('<button class="tuition-export-btn" id="openBusinessReceipts"','<button class="tuition-export-btn" id="tuitionExportBtn"')+
      part('<dialog id="businessReceipts"','<div class="modal-overlay" id="tuitionMonthlyModal"'));
    for (const style of ['workspace','tuition-redesign','tuition-groups','tuition-business-report'])
      await page.addStyleTag({path:'docs/'+style+'.css'});
    await page.addScriptTag({content:part('function isTuitionAdjustmentPayment_(', 'function isTuitionDatedPayment_(')+
      part('function formatWon(', 'function formatHours(')+part('function toNumber(', 'function escapeHtml(')+
      part('function escapeHtml(', 'function debounce(')});
    await page.addScriptTag({content:fs.readFileSync('docs/tuition-guide-calendar.js','utf8').split("  if (typeof document")[0]+'})(globalThis);'});
    await page.evaluate(data=>{
      window.state={tuition:{selectedMonth:'26-12s'}};
      window.runServer=async name=>{if(name!=='getTuitionMonthSummary')throw Error(name);return data;};
    },data);
    await page.addScriptTag({path:'docs/tuition-business-report.js'});
    await page.click('#openBusinessReceipts');
    assert.deepEqual(errors,[]);
    const totals = page.locator('[data-totals]');
    const cells = page.locator('.br-current button');
    assert.deepEqual(await cells.allTextContents(), ['395,800원','130,000원','245,000원','4,300원','6,200원','5,300원','5,000원']);
    for (const [month,report] of Object.entries(sales.breakdown.months)) {
      const amt = await page.locator('[data-month="20'+month+'"] [value="전체"]').innerText();
      assert.equal(amt, report.total.net.toLocaleString('ko-KR')+'원');
    }
    assert.match(await page.innerText('[data-note]'),/미확인 2건/);
    await cells.nth(2).click();
    assert.match(await totals.innerText(),/반포2관 3건\s+수납액 260,000원\s+환불액 15,000원\s+순수납액 245,000원/);
    for (const width of [1280,768,390,320]) {
      await page.setViewportSize({width,height:850});
      assert(await page.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1 && d.offsetWidth<=innerWidth),'overflow '+width);
      if(process.env.REPORT_PREVIEW)await page.screenshot({path:process.env.REPORT_PREVIEW+'/'+width+'.png'});
    }
    await page.fill('input[type=search]','다른학생');
    assert.match(await totals.innerText(),/검색 결과 1건[\s\S]*10,000원/);
    await page.fill('input[type=search]','TEST-3');
    assert.match(await totals.innerText(),/순수납액 -15,000원/);
    await page.fill('input[type=search]','');
    await page.selectOption('select','2027-01');
    assert.match(await totals.innerText(),/반포2관 1건[\s\S]*순수납액 -5,000원/);
    await page.selectOption('select','2027-02');
    assert.match(await page.innerText('.br-transactions'),/거래가 없습니다/);
    await page.selectOption('select','2026-12');
    await page.click('[data-branches] [value="반포"]');
    assert.match(await totals.innerText(),/반포 2건[\s\S]*130,000원/);
    await page.evaluate(()=>{window.runServer=async()=>({success:false});});
    await page.click('[data-refresh]');
    assert.equal(await page.isVisible('[data-report]'),false);
    assert.match(await page.innerText('[data-status]'),/다시 조회/);
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('dialog'),false);
    assert.deepEqual(errors,[]);
    console.log('PASS: ledger deduplication, closing parity, refunds, unknown, cross-year, search, empty, error and responsive dialog');
  } finally { await browser.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
