// Synthetic payment form checks. No live requests or financial records.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const html=fs.readFileSync('docs/index.html','utf8');
function part(a,b){
  const i=html.indexOf(a),j=html.indexOf(b,i+1);
  assert(i>=0 && j>i,a); return html.slice(i,j);
}
const functions=[
  ['tuitionCampusLabel_', 'openTuitionAmountAdjustModal_'],
  ['buildClientRequestId_', 'runServerWriteWithRetry_'],
  ['getTuitionPaymentDefaultAmount_', 'findTuitionRowByStudent'],
  ['tuitionPaymentDateInputValue_', 'openTuitionPaymentDeleteModal_'],
  ['saveTuitionPaymentEntry','showEntryGate'],['pad2','clampNumber']
].map(([a,b])=>part('function '+a+'(','function '+b+'(')).join('\n');
async function run(){
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try {
  const page=await browser.newPage({viewport:{width:1280,height:900}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(3000);
  await page.route('**/*',r=>r.abort());
  await page.setContent('<!doctype html><meta charset=utf-8>'+part('<style>','</style>')+'</style><body><button id="tuitionPaymentLinkBtn">업로드</button>'+part('<div class="modal-overlay" id="tuitionPaymentModal">','<div class="modal-overlay" id="tuitionAmountAdjustModal"'));
  for(const name of ['workspace','tuition-import','tuition-redesign','desk-refinements','desk-calendar'])
    await page.addStyleTag({path:'docs/'+name+'.css'});
  await page.evaluate(()=>{
    for(const el of document.querySelectorAll('[id]'))window[el.id+'El']=el;
    window.state={tuition:{selectedMonth:'26-12s',ledgerMonth:'26-12s'}};
    window.findTuitionRowByStudent=studentName=>({studentName,guideAmount:100000});
    window.getTodayDateKey_=()=> '2026-12-19';
    window.tuitionIdentity_=window.formatStudentName=window.escapeHtml=window.formatTuitionMonthLabel_=String;
    window.setLoading=window.refreshLucideIcons_=window.renderTuitionOpsStatus_=window.refreshTuitionSummary=()=>{};
    window.runServer=async()=>({rows:[]});
    window.runServerWriteWithRetry_=async(method,payload)=>{window.sent={method,payload};return {success:true,payment:{...payload}}};
    window.findTuitionPaymentByClientKey_=()=>sent.payload;
  });
  await page.addScriptTag({content:functions+'\nvar setPaymentBusiness_ = bindTuitionBusiness_(tuitionPaymentBusinessEl);bindTuitionChoiceButtons_(tuitionPaymentTypeChoicesEl,tuitionPaymentTypeEl);saveTuitionPaymentBtnEl.onclick=saveTuitionPaymentEntry;openTuitionPaymentModal("테스트학생");'});
  await page.addScriptTag({path:'docs/payment-link-upload.js'});
  const group=page.getByRole('group',{name:'사업자',exact:true});
  const pressed=()=>group.locator('[aria-pressed=true]').allTextContents();
  assert.deepEqual(await pressed(),['반포']);
  for(const name of ['반포','세곡','압구정','대치','반포2관']){
    await group.getByRole('button',{name,exact:true}).click();
    assert.deepEqual(await pressed(),[name]);
    assert.equal(await page.inputValue('#tuitionPaymentBusiness'),name);
  }
  await page.click('[data-tuition-choice="현장카드"]');
  assert.deepEqual(await pressed(),['반포2관']);
  for(const width of [1280,620,390,320]){
    await page.setViewportSize({width,height:900});
    assert(await group.evaluate(el=>[el,...el.children].every(e=>e.scrollWidth<=e.clientWidth+1) &&
      el.getBoundingClientRect().right<=innerWidth && [...el.children].every(e=>e.offsetHeight>=40)),'business button overflow at '+width);
    if(process.env.BUSINESS_PREVIEW)await page.locator('#tuitionPaymentModal .modal-box').screenshot({path:process.env.BUSINESS_PREVIEW+'/'+width+'.png'});
  }
  await page.click('#saveTuitionPaymentBtn');
  const sent=await page.evaluate(()=>window.sent);
  assert.equal(sent.payload.business,'반포2관');
  assert.equal(sent.payload.amount,-100000);
  assert.equal(sent.payload.paymentType,'현장카드');
  await page.evaluate(()=>openTuitionPaymentEditModal_('test'));
  assert.deepEqual(await pressed(),['반포2관']);
  await page.evaluate(()=>openTuitionRefundModal_('테스트학생'));
  assert.deepEqual(await pressed(),['반포']);
  await group.getByRole('button',{name:'반포2관'}).click();
  await page.fill('#tuitionPaymentAmount','15000');
  await page.fill('#tuitionPaymentIssueMemo','검증');
  await page.click('[data-tuition-choice="현금"]');
  await page.click('#saveTuitionPaymentBtn');
  const refund=await page.evaluate(()=>window.sent);
  assert.equal(refund.payload.business,'반포2관');
  assert.equal(refund.payload.amount,15000);
  if(process.env.BUSINESS_PREVIEW)fs.writeFileSync(process.env.BUSINESS_PREVIEW+'/fixtures.json',JSON.stringify([sent.payload,refund.payload]));
  await page.setViewportSize({width:1280,height:900});
  await page.click('#tuitionPaymentLinkBtn');
  const upload=page.locator('.payment-link-dialog');
  await upload.getByRole('button',{name:'반포2관',exact:true}).click();
  assert.match(await upload.locator('[data-save]').innerText(),/^반포2관 새 수납 입력/);
  await upload.locator('[data-reset]').click();
  assert.equal(await upload.locator('.tuition-business-buttons [aria-pressed=true]').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS Chrome: five businesses, mobile widths, create, edit, refund, link import and reset');
 } finally {await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
