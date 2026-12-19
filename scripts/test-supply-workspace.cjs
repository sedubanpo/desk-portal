// Run from the repository root with Playwright and Chrome. No portal requests
// or system clipboard writes. Optionally set LUCIDE_PATH and SUPPLY_QA_DIR.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const html = fs.readFileSync('docs/index.html','utf8');
function part(start,end,after = '') {
  const a = html.indexOf(start,html.indexOf(after)), b = html.indexOf(end,a+1);
  assert(a >= 0 && b > a, start);
  return html.slice(a,b);
}
async function run() {
  const {createDeskHandlers} = await import('../services/desk-api/src/desk/handlers.js');
  const stock = qty => ({qty, maxQty:80, safetyQty:3});
  let data = {
    consumables:[
      {id:'cup',itemName:'일반종이컵',productName:'180ml',unit:'줄',tags:['#탕비'],favorite:true,
        branchStocks:{'본관':stock(44),'2관':stock(3),'3관':stock(21)},
        changeHistory:[{branch:'3관',changedAt:'2026-12-01T01:00:00Z',delta:1,afterQty:21}]},
      {id:'pen',itemName:'검정 볼펜',productName:'0.5mm',unit:'박스(2,3관은 자루)',branchStocks:{'본관':stock(7),'2관':stock(0)}},
      {id:'A4',itemName:'A4',productName:'80g/m²',unit:'권',branchStocks:{'본관':stock(12),'2관':stock(8)}}
    ],
    assets:[{id:'test',type:'프린터',productName:'프린터 A',branch:'2관'}],
    purchaseSelections:{'cup:2관':{selected:false},'pen:2관':{selected:false},'cup:3관':{selected:true}}
  };
  const api = createDeskHandlers({store:{
    get:async()=>structuredClone(data),
    transaction:async (path,fn)=>{assert.equal(path,'desk_portal/supplies'); data=fn(structuredClone(data));return structuredClone(data);}
  }});
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1300,height:900}});
    const errors = [];
    page.on('pageerror',err=>{ errors.push(err.message); console.error(err.message,err.stack?.slice(0,350)); });
    page.setDefaultTimeout(4000);
    await page.route('**/*',route=>route.abort());
    await page.setContent('<!doctype html><html lang="ko"><meta charset="utf-8">'+
      part('<style>','</style>')+'</style><body style="display:block;overflow:auto;padding:12px;background:#f6f8f1">'+
      part('<section class="desk-panel hidden" data-desk-panel="supplies">','<section class="desk-panel hidden" data-desk-panel="recruiting">').replace('desk-panel hidden','desk-panel'));
    for (const style of ['workspace','supplies-assets','supplies-stock','supplies-workspace'])
      await page.addStyleTag({path:'docs/'+style+'.css'});
    if (process.env.LUCIDE_PATH) await page.addScriptTag({path:process.env.LUCIDE_PATH});
    await page.addScriptTag({path:'docs/vendor/html2canvas-pro-2.5.2.min.js'});
    await page.addScriptTag({path:'docs/supply-purchase.js'});
    await page.exposeFunction('runServer',async (method,payload)=>api[method](payload,{uid:'qa',name:'테스트'}));
    await page.addScriptTag({content:[
      "var state={activeModule:'expense',desk:{suppliesTab:'inventory',activeTab:'supplies',supplies:{adjustingItems:{},expandedHistoryIds:{},inventoryBranch:'전체',assetBranchFilter:'전체',assetStatusFilter:'전체',purchaseBranchFilter:'전체',stockFilter:'전체'}}};",
      "var deskSuppliesSession_=0,deskSuppliesWrite_=null,renderDeskStaffIdentityHtml_=v=>escapeHtml(v),canUseDeskCloudApi_=()=>true,shouldDeferPortalDataLoad_=()=>false,renderGlobalSyncWidget_=()=>{},loadDeskSharedStaffIcons_=async()=>{},showClientMessage=msg=>{throw Error(msg)};",
      "window.html2canvas=window.html2canvas.default||window.html2canvas; window.ClipboardItem=class {constructor(data){this.data=data}}; Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>window.copiedText=t,write:async items=>window.copiedBytes=items[0].data['image/png'].size}});",
      part('var deskSupplyTabEls =','var deskHrReloadBtnEl ='),
      part('function getDeskBranchStockUnit_(', 'function normalizeDeskMemoTemplate_('),
      part('function renderDeskTagChips_(', 'function getDeskShiftDurationHours_('),
      part('function normalizeDeskSuppliesSnapshot_(', 'function getGlobalSyncState_('),
      part('function showDeskSupplyCopyStatus_(', 'function buildDeskRecruitingRealtimeUrl_('),
      part('function setDeskButtonBusy_(', 'function getDeskLiveFeedIcon_('),
      part('function reloadDeskSuppliesData_(', 'window.addEventListener("desk-followup-assigned"'),
      part('async function copyDeskSupplyInventoryImage_(', 'function showDeskCopyStatus_('),
      part('function escapeHtml(text)', 'function renderStudentIdentityHtml_('),
      ...['normalizeDeskSearchValue_','pad2_','getDeskDateKey_'].map(n=>part('function '+n+'(', '\n    }')+'\n    }'),
      part('Array.prototype.forEach.call(deskSupplyTabEls, function(btn) {','if (deskHrReloadBtnEl) {','el.addEventListener("change", updateDeskMessageTemplatePreview_)'),
      'renderDeskSupplies_();'
    ].join('\n')});
    const $ = selector=>page.locator(selector);
    const shot = async title=>{if(process.env.SUPPLY_QA_DIR) await page.screenshot({path:process.env.SUPPLY_QA_DIR+'/'+title+'.png'});};
    const noSpill = async ()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Overflow at '+page.viewportSize().width);
    await $('.desk-supply-data-row').first().waitFor();
    const cup = $('.desk-supply-data-row').first();
    assert.deepEqual(await $('.desk-supply-branch-head').allTextContents(),['1관','2관(4층)','3관(2동)']);
    assert.deepEqual(await cup.locator('.desk-supply-branch-qty').allTextContents(),['44줄','3줄']);
    assert.equal(await $('#deskPurchaseMessage').inputValue(),'');
    await noSpill();
    await shot('stock');
    await $('[data-desk-supply-history="cup"]').click();
    assert.match(await $('.desk-supply-history-panel').innerText(),/구 3관\(폐관\)/);
    await $('[data-campus="2관"]').click();
    assert.deepEqual(await cup.locator('.desk-supply-branch-qty').allTextContents(),['3줄']);
    await $('#deskSupplySearch').fill('없는물건');
    await $('[data-supply-reset-filters]').click();
    await $('[data-campus="2관(4층)"]').click();
    await $('[data-desk-consumable-edit="cup"]').click();
    await $('[data-desk-consumable-stock="2관(4층)"][data-desk-consumable-stock-field="maxQty"]').fill('10');
    await $('[data-desk-consumable-stock="2관(4층)"][data-desk-consumable-stock-field="qty"]').fill('5');
    await $('#deskConsumableForm [type=submit]').click();
    await $('#deskStockDialog').waitFor({state:'hidden'});
    await $('[data-desk-supply-adjust="cup"][data-desk-supply-delta="1"]').click();
    await page.waitForFunction(()=>document.querySelector('.desk-supply-branch-qty')?.textContent==='6줄' && !deskSuppliesWrite_);
    assert.equal(data.consumables[0].branchStocks['3관'].qty,21);
    assert.equal(data.consumables[0].branchStocks['2관'].qty,3);
    await $('#deskSupplyCopyImageBtn').click();
    await page.waitForFunction(()=>window.copiedBytes>1000);
    await $('#deskSupplyReloadBtn').click();
    await $('.desk-supply-data-row').first().waitFor();
    assert.equal(await cup.locator('.desk-supply-branch-qty').innerText(),'6줄');
    await $('#supply-tab-assets').click();
    assert.match(await $('#deskAssetTableBody').innerText(),/3관\(2동\)/);
    await $('#supply-tab-purchase').click();
    const input=$('#deskPurchaseCustomItemName');
    await input.fill('종이');
    await input.press('ArrowDown');
    await input.press('Enter');
    assert.equal(await input.inputValue(),'일반종이컵');
    assert.match(await $('#purchaseOnHand').innerText(),/3관\(2동\) 3줄/);
    await $('[name=purchaseBranch][value="2관"] + span').click();
    await $('#deskPurchaseCustomProductName').fill('무지 200ml');
    await $('#deskPurchaseCustomLink').fill('https://example.com/new');
    await $('[data-purchase-step="1"]').click();
    await $('#purchaseExtras summary').click();
    await $('#deskPurchaseCustomNote').fill('다음 주까지');
    await $('#deskPurchaseCustomSubmitBtn').click();
    await page.waitForFunction(()=>!document.querySelector('#deskPurchaseCustomItemName').value);
    await $('[data-recipient="원장님"]').click();
    await $('#deskPurchaseRequestNote').fill('확인 부탁드립니다.');
    await $('#deskPurchaseCopyBtn').click();
    const message=await page.evaluate(()=>window.copiedText);
    for(const word of ['원장님','3관(2동)','현재 3줄','요청 2줄','무지 200ml','https://example.com/new','다음 주까지']) assert(message.includes(word),word);
    await noSpill();
    await page.evaluate(()=>scrollTo(0,0));
    await shot('purchase');
    await $('[data-desk-purchase-custom-edit]').click();
    await $('#deskPurchaseCustomLink').fill('https://example.com/revised');
    await $('#deskPurchaseCustomSubmitBtn').click();
    await page.waitForFunction(()=>!document.querySelector('#deskPurchaseCustomItemName').value);
    assert.equal(data.purchaseCustomRequests.length,1);
    assert.equal(data.purchaseCustomRequests[0].link,'https://example.com/revised');
    await input.fill('처음 사는 물품');
    await $('#deskPurchaseCustomSubmitBtn').click();
    await page.waitForFunction(()=>!document.querySelector('#deskPurchaseCustomItemName').value);
    assert.equal(data.purchaseCustomRequests.length,2);
    await $('#purchaseStockJump').click();
    await $('#deskPurchaseSearch').fill('#탕비');
    await $('[data-purchase-branch="2관(4층)"]').click();
    assert.equal(await $('.desk-purchase-item').count(),1);
    await $('[data-desk-purchase-select="cup:2관(4층)"]').check();
    assert.match(await $('#deskPurchaseMessage').inputValue(),/2관\(4층\).*현재 6줄/);
    await $('#purchaseIncludeStock').uncheck();
    assert.doesNotMatch(await $('#deskPurchaseMessage').inputValue(),/재고 보충/);
    assert.match(await $('#deskPurchaseMessage').inputValue(),/처음 사는 물품/);
    await $('#purchaseIncludeStock').check();
    for(const width of [1024,768,390,350]) {
      await page.setViewportSize({width,height:860});
      await page.evaluate(()=>scrollTo(0,0));
      await noSpill();
      if(width===390) await shot('purchase-mobile');
      await $('#supply-tab-inventory').click();
      await $('[data-campus="전체"]').click();
      await noSpill();
      if(width<=768) assert(await $('.desk-supply-table-wrap').first().evaluate(el=>el.scrollWidth <= el.clientWidth + 1),'mobile matrix overflow');
      if(width===390) await shot('stock-mobile');
      await $('#supply-tab-purchase').click();
    }
    await page.waitForFunction(()=>!deskSuppliesWrite_&&!state.desk.supplies.saveTimer);
    await input.fill('처음 사는');
    await $('#purchaseMatches [role=option]').first().click();
    assert.equal(await input.inputValue(),'처음 사는 물품');
    await input.fill('종이컵');
    await input.press('Escape');
    assert.equal(await input.getAttribute('aria-expanded'),'false');
    await page.evaluate(()=>scrollTo(0,0));
    await $('#supply-tab-inventory').click();
    assert.equal(await cup.locator('.stock-place').count(),3);
    await cup.scrollIntoViewIfNeeded();
    if (process.env.SUPPLY_QA_DIR) await cup.screenshot({path:process.env.SUPPLY_QA_DIR+'/mobile-row.png'});
    assert.deepEqual(errors,[]);
    console.log('PASS inventory, archive, save, adjustments, refresh, image, custom/edit, autocomplete, request text, scope, mobile');
  } finally { await browser.close(); }
}
run().catch(err=>{console.error(err); process.exitCode=1;});
