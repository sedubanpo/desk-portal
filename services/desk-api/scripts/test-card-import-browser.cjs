const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root=path.resolve(__dirname,'../../..');
const file=name=>path.join(root,name);

(async()=>{
  const {createCardUsageHandlers}=await import(pathToFileURL(file('services/desk-api/src/desk/card-usage.js')));
  const store=new Map(),snap=ref=>({exists:store.has(ref.path),data:()=>store.get(ref.path)});
  const api=createCardUsageHandlers({firestore:{
    collection:()=>({doc:id=>({path:id}),where:(k,op,v)=>({get:async()=>({docs:[...store].filter(([,r])=>r[k]===v).map(([id,r])=>({id,data:()=>r}))})})}),
    getAll:async(...refs)=>refs.map(snap),
    runTransaction:async fn=>fn({get:async ref=>snap(ref),set:(ref,row)=>store.set(ref.path,row)})
  }});
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  try {
    const p=await browser.newPage({viewport:{width:390,height:844}});p.setDefaultTimeout(7000);
    await p.route('**/*',r=>r.request().url()==='https://card-fixture.test/'?
      r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><section id="deskSupplyCardsPanel"></section>'}):r.abort());
    let actor={uid:'a',name:'검증직원'},writes=0;
    await p.exposeFunction('runDeskCloudApi_',async(method,payload)=>{
      if(method==='importDeskCardUsage' && ++writes===2) throw Error('합성 연결 오류');
      return api[method](payload,actor);
    });
    await p.goto('https://card-fixture.test/');
    await p.addStyleTag({path:file('docs/supply-cards.css')});
    await p.addScriptTag({path:file('docs/supply-card-import.js')});
    await p.addScriptTag({path:file('docs/supply-cards.js')});
    await p.evaluate(()=>{window.state={firebaseUser:{uid:'a'}};return DeskSupplyCards.open();});
    const csv=['\uFEFF월,카드,구매물품,카드 사용액,영수증,지출 담당자,승인번호',
      '2026년 12월 2일,,"종이, ""A형""\n두 묶음","₩12,000",첨부/영수증.pdf,,000123',
      ...Array.from({length:25},(_,i)=>'2026. 12. 02.,,파일 '+i+',1000원,,,'),
      '2026-12-02,,영원,0,,,','2026-12-02,,빈금액,,,,','2026-02-30,,없는날,200,,,'].join('\r\n');
    const input={name:'원장.csv',mimeType:'text/csv',buffer:Buffer.from(csv)};
    const part=k=>p.locator('[data-i="'+k+'"]');
    await p.getByRole('button',{name:'노션 CSV 가져오기'}).click();
    await part('file').setInputFiles(input);
    await p.getByText('가져올 행과 금액을 확인하고 선택하세요.').waitFor();
    assert.match(await part('summary').innerText(),/가능 26건 · 제외 3건/);
    assert.equal(await part('save').isDisabled(),true);assert.equal(store.size,0);
    await part('all').check();
    assert.match(await part('summary').innerText(),/선택 26건 · 37,000원/);
    await part('save').click();
    await p.getByText(/처리한 행 25건/).waitFor();assert.equal(store.size,25);
    assert.match(await part('summary').innerText(),/선택 1건 · 1,000원/);
    await part('save').click();
    await p.getByText('선택한 내역을 처리했습니다.').waitFor();
    assert.equal(store.size,26);
    const receipt=[...store.values()].find(r=>r.approval==='000123');
    assert.equal(receipt.item,'종이, "A형"\n두 묶음');assert.equal(receipt.receipt,'');assert.match(receipt.memo,/노션 원장/);
    actor={uid:'b',name:'검증직원2'};
    await p.evaluate(()=>{DeskSupplyCards.reset();window.state.firebaseUser.uid='b';return DeskSupplyCards.open();});
    await p.getByRole('button',{name:'노션 CSV 가져오기'}).click();await part('file').setInputFiles(input);
    await p.getByText('가져올 행과 금액을 확인하고 선택하세요.').waitFor();
    assert.match(await part('summary').innerText(),/이미 등록 26건/);assert.ok(await part('save').isDisabled());
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)); console.log('PASS Korean CSV, mixed rows, opt-in, 25+1 retry, cross-account replay, protected receipt and mobile width');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
