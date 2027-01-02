// Run like test-desk-studio.cjs. No live accounts, network requests, notifications or financial writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium}=require('playwright');
const {fixtures}=require('./test-desk-studio.cjs');
const base=path.resolve('docs'), origin='https://desk.test', day='2026-12-20';
const localPage = fs.readFileSync(path.join(base,'index.html'),'utf8').replace('<script src="./payment-link-parser.js',
  '<script>window.qaTransport={runServer,cloud:runDeskCloudApi_};('+fixtures.toString()+')()</script><script src="./payment-link-parser.js');
const fail=[];
async function simulate(browser,name,test){
  if (process.env.SCENARIO && !(new RegExp(process.env.SCENARIO)).test(name)) return;
  const context=await browser.newContext({viewport:{width:1360,height:900},timezoneId:'Asia/Seoul',locale:'ko-KR'});
  const page=await context.newPage();
  const errors=[], dialogs=[], devices=[];
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.stack.slice(0,400)));
  page.on('dialog',async d=>{dialogs.push(d.message()); await d.accept()});
  const $=s=>page.locator(s);
  const shot=async name=>{if(process.env.PORTAL_QA_DIR)await page.screenshot({path:path.join(process.env.PORTAL_QA_DIR,name+'.png'),animations:'disabled'});};
  try{
    await page.clock.setFixedTime(new Date(day+'T13:50:00+09:00'));
    const serveLocal = r=>{
      const u=new URL(r.request().url());
      if(u.hostname==='unpkg.com')return r.fulfill({path:process.env.LUCIDE_PATH});
      if(u.pathname.endsWith('chart.umd.min.js'))return r.fulfill({path:process.env.CHART_PATH});
      if(u.origin!==origin)return r.abort();
      if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:localPage});
      if(u.pathname==='/hub-start.mjs')return r.fulfill({contentType:'text/javascript',body:''});
      const file=path.resolve(base,'.'+u.pathname);
      return file.startsWith(base+path.sep)&&fs.existsSync(file)?r.fulfill({path:file}):r.fulfill({status:404});
    };
    await page.context().route('**/*',serveLocal);
    async function open(target=page){
      await target.goto(origin);
      await target.evaluate(()=>{
        window.qa={attendance:ensureDeskAttendanceMonthLoaded_,logs:ensureDeskResponseLogsRemoteLoaded_,guides:ensureDeskResponseGuidesRemoteLoaded_,loadJournal:ensureDeskDailyJournalLoaded_,loadTuition:ensureTuitionLoaded,
          loadPayroll:ensurePayrollLoaded_,fetchJournal:fetchDeskDailyJournalDataRemote_,server:runServer};
        // exposeFunction survives navigation. Reattach the same backing server
        // before initialization, including the first draft read on reload.
        if (window.journalCall) {
          window.runServer = window.runDeskCloudApi_ = (method,payload) =>
            /DeskJournalDraft|DeskDailyJournalMemo|DeskDailyJournalData/.test(method)
              ? journalCall(method,payload,state.cloudIdentity) : qa.server(method,payload);
        }
        prepareDeskTest();
        window.routeQA = handler=>{
          window.runServer=window.runDeskCloudApi_=async(method,payload)=>(await handler(method,payload))??qa.server(method,payload);
        };
        window.qaHold=()=>{let release;const promise=new Promise(resolve=>release=resolve);return {promise,release}};
      });
    }
    await open();
    async function device(){
      const other=await browser.newContext({viewport:{width:1360,height:900},timezoneId:'Asia/Seoul',locale:'ko-KR'});
      devices.push(other);
      await other.route('**/*', serveLocal);
      const p=await other.newPage();
      p.setDefaultTimeout(5000);
      p.on('pageerror',e=>errors.push(e.stack.slice(0,400)));
      p.on('dialog',d=>d.accept());
      await p.clock.setFixedTime(new Date(day+'T13:54:00+09:00'));
      await open(p);
      return p;
    }
    await test(page,{$,shot,dialogs,open,device});
    assert.deepEqual(errors,[]);
    console.log('PASS',name);
  }catch(e){
    fail.push(name);console.error('FAIL',name,e.stack.slice(0,730),errors,dialogs.slice(-2));
    await shot('failure-'+fail.length).catch(()=>{});
  }finally{await Promise.all([context,...devices].map(c=>c.close()))}
}

function memory(){
  const data={};
  function read(key){return structuredClone(key.split('/').reduce((v,k)=>v?.[k],data)??null)}
  function set(key,value){
    const parts=key.split('/'),last=parts.pop(),obj=parts.reduce((v,k)=>v[k]??={},data);
    if(value===null)delete obj[last];else obj[last]=structuredClone(value);
    return read(key);
  }
  return {get:async k=>read(k),set:async(k,v)=>set(k,v),remove:async k=>set(k,null),
    update:async(k,updates)=>Object.entries(updates).forEach(([child,v])=>set([k,child].filter(Boolean).join('/'),v)),
    transaction:async(k,updater)=>{const v=updater(read(k));return v===undefined?read(k):set(k,v)}};
}
const memoActor = {uid:'qa0',name:'김하늘',role:'ADMIN'};
const worker='[data-desk-journal-worker="김하늘"]';
const editor='#deskJournalMemoInput';
async function journal(p,{$},shared){
  const {createDeskHandlers}=await import('../services/desk-api/src/desk/handlers.js');
  const server=shared || createDeskHandlers({store:memory()});
  await p.exposeFunction('journalCall',(name,payload,actor=memoActor)=>server[name](payload,actor));
  await p.evaluate(()=>{
    window.writes=[];
    window.deletes=[];
    routeQA(async(name,payload)=>{
      if(name==='saveDeskDailyJournalMemo'){
        writes.push(payload);
        if(window.holdWrite)await holdWrite.promise;
        if(window.offlineWrite)throw Error('offline');
      }else if(name==='deleteDeskDailyJournalMemo'){
        deletes.push(payload);
        if(window.holdDelete)await holdDelete.promise;
        if(window.offlineDelete)throw Error('offline');
      }else if(name==='saveDeskDailyJournalTask'||name==='deleteDeskDailyJournalTask'){
        (window.taskWrites ||= []).push(payload);
        if(window.rejectTasks)throw Object.assign(Error('업무 연결 실패'),{nonRetryable:true});
      }else if(name.includes('DeskJournalDraft')){
        if(window.offlineDraft)throw Error('draft offline');
        if(name==='saveDeskJournalDraft'){
          (window.draftWrites||=[]).push(payload);
          if(window.holdDraft)await holdDraft.promise;
        }
      }else if(!name.includes('DeskSlackJournal') && !['getDeskDailyJournalData','restoreDeskDailyJournalMemo','getDeskDailyJournalMemoHistory'].includes(name))return;
      return journalCall(name,payload,state.cloudIdentity);
    });
    window.fetchDeskDailyJournalDataRemote_=qa.fetchJournal;
  });
  await p.evaluate(()=>DeskMemoDrafts.refresh());
  await $(worker).first().click();
  await $(editor).waitFor();
  const send=async text=>{await $(editor).fill(text);await $(editor).press('Enter')};
  const drain=()=>p.waitForFunction(()=>!deskDailyMemoSaveActiveCount_&&!getDeskDailyPendingMemoWriteCount_());
  const edit=async text=>{
    await $('[data-desk-journal-memo-edit]').first().click();
    await $('[data-desk-journal-memo-edit-input]').fill(text);
    await $('[data-desk-journal-memo-save]').first().click();
  };
  const rows=async()=>(await server.getDeskDailyJournalData({dateKey:day})).memos;
  return {send,drain,edit,rows,server};
}
async function payroll(p,ui,{many=false,settings={}}={}) {
  const {createPayrollHandlers}=await import('../services/desk-api/src/payroll/handlers.js');
  const {intranetRows}=await import('../services/desk-api/src/payroll/intranet.js');
  const {parsePayrollMonthName,normalizePayrollOverrideBundle,payrollOverrideSignature}=await import('../services/desk-api/src/payroll/normalizers.js');
  const input=(id,teacher,date,rate)=>({id,teacher,date,rate,studentId:'p'+id,className:'수학-개별정규('+teacher+')-2h',start:'14:00',end:'16:00',sourceMinutes:120,payMinutes:120,billMinutes:120,reviewed:true,kind:'regular',warnings:[]});
  const finals=[],overrides={},saves=[];
  const server=createPayrollHandlers({
    store:{getSettings:async()=>settings,getOverrides:async m=>overrides[m]||{},
      saveOverrides:async args=>{
        saves.push(args);
        if (payrollOverrideSignature(overrides[args.monthName]||{})!==args.overrides.expectedSignature) throw Error('다른 근무자가 먼저 변경했습니다.');
        const data=normalizePayrollOverrideBundle(args.overrides);
        overrides[args.monthName]=data;return {success:true,overrides:data};
      },saveFinalization:async args=>{
        if(!finals.some(f=>f.requestId===args.requestId))finals.push(args);
        return {success:true,id:args.requestId};
      }},
    intranet:{readMonth:async month=>{
      const date='20'+month;
      const lessons=[input(month+'a','예시강사',date+'-03',30000),input(month+'b','다른강사',date+'-05',40000)];
      if(many)lessons.push(input(month+'d','예시강사',date+'-08',30000),
        {...input(month+'e','예시강사',date+'-10',50000),className:'수학-1:1(예시강사)-2h'});
      if(month==='26-11')lessons.push(input(month+'c','다른강사',date+'-10',null));
      const rows=intranetRows(lessons,new Map(lessons.map((l,i)=>[l.studentId,{name:'시험'+i}])),parsePayrollMonthName(month));
      return {rows,version:month+'-v1'};
    }},sheets:{listPayrollMonths:async()=>[]},now:()=>new Date('2026-12-20')
  });
  const {createPayrollExportHandler}=await import('../services/desk-api/src/payroll/export-handler.js');
  const exportBook=createPayrollExportHandler({payroll:server,
    workforce:{getPayrollStaffMonth:async({workerName})=>({success:true,workers:[{name:'예시보조'}],
      workerName,totalMinutes:330,unresolved:0,rows:[{date:'2026-12-05',start:'10:00',end:'16:00',breakMinutes:30,paidMinutes:330}]})},
    tuitionStore:{list:async()=>[
      {studentName:'시험0',sourceMonth:'26-11',paidAt:'2026-12-15',amount:-500000,paymentType:'현장카드',approvalNo:'00123456'},
      {studentName:'시험1',sourceMonth:'26-12',paidAt:'2026-12-16',amount:50000,paymentType:'현금'},
      {studentName:'시험2',sourceMonth:'26-12',paidAt:'2026-11-10',amount:-100000,paymentType:'현금'}]}});
  await p.exposeFunction('exportBook',payload=>exportBook(payload,{uid:'qa0',name:'김하늘',role:'ADMIN'}));
  await p.exposeFunction('payrollCall',(name,payload)=>server[name](payload,{name:'김하늘',role:'ADMIN'}));
  await p.evaluate(async()=>{
    window.payCalls=[];
    Object.assign(state.payroll,{settingsLoaded:true,loaded:true,unlockToken:'synthetic',unlockExpiresAt:Date.now()+3600000});
    state.privilegedAccessKey='synthetic';
    state.activeModule='teacher';state.selectedMonth='26-12';state.selectedTeacher=state.selectedSubject='';
    routeQA(async(name,payload)=>{
      if(!/Payroll/.test(name))return;
      payCalls.push({name,payload});
      if(name==='getPayrollStaffMonth'){
        const n=payload.workerName;
        return {success:true,workers:[{name:'예시보조'}],workerName:n,month:'20'+payload.monthName,canEdit:true,version:'v1',unresolved:0,finalizations:[],
          totalMinutes:n?330:0,rows:n?[{date:'20'+payload.monthName+'-05',start:'10:00',end:'16:00',breakMinutes:30,paidMinutes:330,source:'등록 근무표'}]:[]};
      }
      if (name==='getPayrollWorkbookExport'){
        if(window.holdExport)await holdExport.promise;
        return exportBook(payload);
      }
      if (name==='getPayrollFinalizations'){
        if(window.holdHistory)await holdHistory.promise;
        return {success:true,records:[]};
      }
      if(name==='getPayrollMonthSummary'&&!payload.comparisonOnly){
        if(window.failSummary)throw Error('월 조회 중 연결이 끊겼습니다.');
        if(window.holdSummary)await holdSummary.promise;
      }
      if(name==='savePayrollOverrides'){
        if(window.holdOverride)await holdOverride.promise;
        if(window.failOverride)throw Error('저장 실패');
      }
      if(name==='savePayrollFinalization' && window.lostConfirmation){
        await payrollCall(name,payload);throw Error('응답 유실');
      }
      if(name==='getPayrollMonthSummary'||name==='savePayrollFinalization'||name==='savePayrollOverrides')return payrollCall(name,payload);
      return {success:true,rows:[],records:[]};
    });
    renderModuleLayout();
    await refreshSummary(false,{settingsReady:true});
  });
  await p.waitForFunction(()=>state.currentSummary?.selectedMonth==='26-12');
  return {finals,overrides,saves,server};
}
async function payrollCases(browser) {
  await simulate(browser,'payroll figures, scoped confirmation and pending sources',async(p,ui)=>{
    const {finals}=await payroll(p,ui);
    const {$,shot}=ui;
    await shot('payroll-confirm');
    assert.equal(await $('#kpiHours').textContent(),'4h');
    assert.equal(await $('#kpiNetSales').textContent(),'140,000원');
    assert.equal(await $('#kpiPay').textContent(),'70,000원');
    await $('#payrollFinalizeBtn').click();
    await p.waitForFunction(()=>document.querySelector('#psDialogBody').textContent.includes('저장했습니다'));
    assert.equal(finals.length,1);assert.equal(finals[0].snapshot.kpi.estimatedPay,70000);
    await $('.ps-dialog[open] [aria-label=닫기]').click();
    await p.evaluate(()=>{state.selectedMonth='26-11';return refreshSummary(true)});
    assert.equal(await $('#payrollReviewBtn').isEnabled(),true);
    assert.equal(await $('#payrollFinalizeBtn').isDisabled(),true);
    await p.evaluate(()=>{state.selectedTeacher='예시강사';return refreshSummary(false)});
    assert.equal(await $('#payrollFinalizeBtn').isEnabled(),true);
    await $('#payrollFinalizeBtn').click();
    await p.waitForFunction(()=>document.querySelector('#psDialogBody').textContent.includes('저장했습니다'));
    assert.equal(finals[1].snapshot.teacherName,'예시강사');
    assert.equal(finals[1].snapshot.kpi.estimatedPay,30000);
  });
  await simulate(browser,'payroll failed month load disables stale settlement and allows retry',async(p,ui)=>{
    const {finals}=await payroll(p,ui);
    const {$,shot}=ui;
    await p.evaluate(()=>{window.failSummary=true;state.selectedMonth='26-11';return refreshSummary(true)});
    await shot('payroll-load-error');
    assert.equal(await $('#payrollFinalizeBtn').isDisabled(),true);
    assert.equal(await $('#kpiPay').isVisible(),false);
    assert.equal(await $('#getPayrollWorkbookExportBtn').isDisabled(),true);
    assert.equal(finals.length,0);
    await p.evaluate(()=>{window.failSummary=false});
    await $('#refreshBtn').click();
    await p.waitForFunction(()=>state.currentSummary?.selectedMonth==='26-11');
    assert.equal(await $('#kpiPay').isVisible(),true);
  });
  await simulate(browser,'payroll sequential corrections use acknowledged signature',async(p,ui)=>{
    const {saves,overrides}=await payroll(p,ui);
    const result=await p.evaluate(async()=>{
      window.holdOverride=qaHold();
      const [one,two]=state.currentRows;
      state.amountOverrides[one.rowKey]=44000;
      const a=savePayrollOverrides_();
      state.amountOverrides[two.rowKey]=51000;
      const b=savePayrollOverrides_();
      holdOverride.release();
      return Promise.allSettled([a,b]).then(values=>values.map(v=>v.status));
    });
    assert.deepEqual(result,['fulfilled','fulfilled']);
    assert.equal(saves.length,2);
    assert.deepEqual(overrides['26-12'].amountOverrides.map(v=>v.amount).sort(),[44000,51000]);
  });
  await simulate(browser,'payroll finalization retries the same request after losing the response',async(p,ui)=>{
    const {finals}=await payroll(p,ui),{$}=ui;
    await p.evaluate(()=>window.lostConfirmation=true);
    await $('#payrollFinalizeBtn').click();
    await $('#psDialogBody [role=alert]').waitFor();
    await $('.ps-dialog[open] [aria-label=닫기]').click();
    await p.evaluate(()=>window.lostConfirmation=false);
    await $('#payrollFinalizeBtn').click();
    await $('#psDialogBody').filter({hasText:'저장했습니다'}).waitFor();
    const keys=await p.evaluate(()=>payCalls.filter(x=>x.name==='savePayrollFinalization').map(x=>x.payload.clientRequestId));
    assert.equal(keys.length,2);assert(keys[0] && keys[0]===keys[1]);
    assert.equal(finals.length,1);
  });
  await simulate(browser,'payroll missing hourly rate prevents confirming a partial wage and leaves an Excel warning',async(p,ui)=>{
    await payroll(p,ui,{settings:{'예시강사':{salaryMode:'hourly',hourlyRate:null}}});
    const {createRequire}=require('node:module');
    const ExcelJS=createRequire(path.resolve('services/desk-api/package.json'))('exceljs');
    assert(await ui.$('#payrollFinalizeBtn').isDisabled());
    assert.match(await ui.$('#payrollLoadNotice').textContent(),/시급/);
    const result=await p.evaluate(()=>exportBook({monthName:'26-12'}));
    const book=new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from(result.base64,'base64'));
    const teacher=book.getWorksheet('보고_신규양식');
    assert.equal(teacher.getCell('B5').value,'예시강사');
    assert.equal(teacher.getCell('L5').value,null);
    assert.match(teacher.getCell('N5').value,/시급 미정/);
    assert.match(book.getWorksheet('매출현황보고').getCell('D27').value,/시급 미정 1명/);
    await ui.shot('missing-hourly');
  });
  await simulate(browser,'payroll bulk saves the exact class type and teacher, reports failures and restores server totals',async(p,ui)=>{
    const {saves,overrides}=await payroll(p,ui,{many:true}),{$,dialogs}=ui;
    if(!await $('#payrollBulkTeacherSelectTrigger').isVisible())await $('#tableCollapseBtn').click();
    await $('#payrollBulkTeacherSelectTrigger').click();
    await $('#payrollBulkTeacherSelectChoices [role=option]').filter({hasText:'예시강사'}).click();
    await $('#payrollBulkAmountInput').fill('42000');
    const status=$('#payrollBulkAmountStatus');
    assert.match(await status.innerText(),/2건/);
    await $('#applyPayrollBulkAmountBtn').click();
    await p.waitForFunction(()=>!state.payroll.bulkPending);
    assert.match(dialogs[0]||'',/예시강사.*2건.*42,000/);
    assert.match(await status.innerText(),/2건.*저장 완료/);
    assert.equal(saves.length,1);
    assert.deepEqual(overrides['26-12'].amountOverrides.map(o=>o.amount),[42000,42000]);
    const snapshot=await p.evaluate(()=>state.currentRows.map(r=>[r.teacher,r.classType,r.amount]));
    assert.equal(snapshot.filter(([teacher,type,amount])=>teacher==='예시강사'&&type==='개별정규'&&amount===42000).length,2);
    await p.evaluate(()=>{window.failOverride=true});
    await $('#payrollBulkAmountInput').fill('29000');
    await $('#applyPayrollBulkAmountBtn').click();
    await p.waitForFunction(()=>!state.payroll.bulkPending);
    assert.doesNotMatch(await status.innerText(),/저장 완료/);
    assert.deepEqual(await p.evaluate(()=>state.currentRows.map(r=>[r.teacher,r.classType,r.amount])),snapshot);
    assert.equal(saves.length,1);
  });
  await simulate(browser,'payroll workbook in Chrome contains the saved full month and actual receipt dates, excluding private wage data',async(p,ui)=>{
    await payroll(p,ui);
    const {createRequire}=require('node:module');
    const ExcelJS=createRequire(path.resolve('services/desk-api/package.json'))('exceljs');
    await p.evaluate(()=>{state.selectedTeacher='예시강사';return refreshSummary(false)});
    const result=p.waitForEvent('download');
    await ui.$('#getPayrollWorkbookExportBtn').click();
    const f=await result;
    assert.match(f.suggestedFilename(),/2026\.12.*xlsx/);
    const book=new ExcelJS.Workbook();
    await book.xlsx.load(await fs.promises.readFile(await f.path()));
    assert.equal(book.worksheets.length,7);
    const sheet=book.getWorksheet('전체결산');
    assert.equal(sheet.getCell('K2').result+sheet.getCell('K3').result,140000);
    const staff=book.getWorksheet('직원급여');
    assert.equal(staff.getCell('F4').value,5.5);
    for(const c of ['E4','G4','H4','I4']) assert.equal(staff.getCell(c).value,null);
    assert.equal(book.getWorksheet('카드납부').getCell('H2').value,'00123456');
    const cash=JSON.stringify(book.getWorksheet('현금납부').getSheetValues());
    assert.match(cash,/시험1/);assert.doesNotMatch(cash,/시험2/);
    await f.delete();
  });
  await simulate(browser,'payroll bulk correction never migrates to another month',async(p,ui)=>{
    const {saves}=await payroll(p,ui);
    await p.evaluate(()=>{
      window.holdSummary=qaHold();
      payrollBulkTeacherSelectEl.innerHTML='<option>예시강사</option>';
      payrollBulkAmountInputEl.value='42000';
      window.batchPromise=applyPayrollIndividualRegularAmount_();
      state.selectedMonth='26-11';
      state.requestSeq++;
      holdSummary.release();
    });
    await p.evaluate(()=>window.batchPromise);
    await p.evaluate(()=>state.payroll.overrideSaveTail);
    assert.equal(saves.length,0);
    assert.deepEqual(await p.evaluate(()=>state.amountOverrides),{});
  });
  await simulate(browser,'payroll locked history and workbook ignore a late reply',async(p,ui)=>{
    await payroll(p,ui);
    const downloaded=[];p.on('download',d=>downloaded.push(d.suggestedFilename()));
    await p.evaluate(()=>{
      window.holdExport=qaHold();window.holdHistory=qaHold();
      document.getElementById('getPayrollWorkbookExportBtn').click();
      window.historyCall=document.getElementById('payrollHistoryBtn').onclick();
      clearPayrollUnlock_();
      holdHistory.release();holdExport.release();
      return historyCall;
    });
    assert.equal(await ui.$('.ps-dialog[open]').count(),0);
    assert.equal(await p.evaluate(()=>state.currentSummary),null);
    assert.deepEqual(downloaded,[]);
  });
  await simulate(browser,'payroll staff break validation, wage privacy and unsaved guard',async(p,ui)=>{
    const {$,shot}=ui;
    await payroll(p,ui);
    await $('#payrollStaffSelect').selectOption({label:'예시보조'});
    await $('#psWage').fill('14000');
    assert.equal(await $('#psHours').textContent(),'5시간 30분');
    assert.equal(await $('#psPay').textContent(),'77,000원');
    await shot('staff-calculation');
    await $('[data-break]').fill('');
    assert.equal(await $('#psSave').isDisabled(),true);
    assert.match(await $('#psHours').textContent(),/확인/);
    await $('[data-break]').fill('60');
    assert.equal(await $('#psPay').textContent(),'70,000원');
    await $('#psReason').fill('테스트 출퇴근 확인');
    assert.equal(await $('#psConfirm').isDisabled(),true);
    await $('#psSave').click();
    await p.waitForFunction(()=>payCalls.some(r=>r.name==='savePayrollStaffTimes'));
    const payload=await p.evaluate(()=>payCalls.find(r=>r.name==='savePayrollStaffTimes').payload);
    assert.equal(payload.rows[0].breakMinutes,60);assert.doesNotMatch(JSON.stringify(payload),/14000|70000|wage|salary/i);
  });
}
async function tuition(p,joint=false){
  const {createTuitionHandlers}=await import('../services/desk-api/src/tuition/handlers.js');
  const ledger='tuitionMonthSnapshots/tm_26-12s';
  const docs=new Map([[ledger,{success:true,selectedMonth:'26-12s',
    rows:[{studentName:'학생가',studentId:'p0',school:'가상중',grade:'2',guideAmount:500000,collectedAmount:0,
      outstandingAmount:500000,unpaidStatus:'안내완료',paymentCount:0}],payments:[],allPayments:[]}]]);
  const store={
    get:async key=>structuredClone(docs.get(key)),
    transaction:async(keys,change,queries=[])=>{
      const originals=Object.fromEntries(keys.filter(Boolean).map(k=>[k,structuredClone(docs.get(k))]));
      queries.forEach(q=>{originals[q.key]=[...docs].filter(([key,v])=>key.startsWith(q.collection+'/')&&v[q.field]===q.value).map(([,v])=>structuredClone(v))});
      const out=await change(originals);
      for(const [key,value] of Object.entries(out.writes||{}))docs.set(key,structuredClone(value));
      for(const key of out.deletes||[])docs.delete(key);
      return out.result;
    }
  };
  if(joint) docs.get(ledger).rows.push({...docs.get(ledger).rows[0],studentName:'학생나',studentId:'p1',guideAmount:200000,outstandingAmount:200000});
  const readJointAccruals=async()=>({success:true,monthName:'26-12s',byName:{
    학생가:{studentId:'p0',siblingIds:['p1'],incurred:300000,opening:200000},
    학생나:{studentId:'p1',siblingIds:['p0'],incurred:100000,opening:100000}
  }});
  const service=createTuitionHandlers({store,readJointAccruals,now:()=>new Date('2026-12-20T00:00:00Z')});
  await p.exposeFunction('tuitionCall',(name,payload)=>service[name](payload,{uid:'qa0',name:'김하늘',role:'ADMIN'}));
  await p.exposeFunction('readLedger',()=>structuredClone(docs.get(ledger)));
  await p.evaluate(async()=>{
    state.activeModule='tuition';state.tuition.loaded=true;state.tuition.selectedMonth='26-12s';
    window.tCalls=[];
    routeQA(async(name,payload)=>{
      if(name==='getTuitionMonthSummary'){
        if(window.breakLoad)throw Error('연결 오류');
        if(window.holdTuition)await holdTuition.promise;
        return await readLedger();
      }
      if(name==='previewTuitionJointPayment'||name==='getTuitionJointOptions')return tuitionCall(name,payload);
      if(!/^(?:saveTuitionAmountAdjustment|appendTuitionJointPayment|(?:append|update|delete)TuitionPaymentEntry)$/.test(name))return;
      tCalls.push(payload);
      const result=await tuitionCall(name,payload);
      if(window.loseReply)throw Object.assign(Error('응답 손실'),{nonRetryable:true,requestTransmitted:true});
      return result;
    });
    renderModuleLayout();
    renderTuitionSummary(await readLedger());
  });
  return {
    start:async(refund=false)=>p.evaluate(refund=>{
      if(refund)openTuitionRefundModal_('학생가');else openTuitionPaymentModal('학생가');
      selectTuitionChoice_(tuitionPaymentTypeChoicesEl,tuitionPaymentTypeEl,'현금');
    },refund),
    pay:async()=>{await p.evaluate(()=>saveTuitionPaymentEntry());await p.waitForFunction(()=>!state.tuition.savingPayment)},
    records:()=>[...docs].filter(([k])=>k.startsWith('tuitionPayments/')).map(([,r])=>r),
    snap:()=>docs.get(ledger).rows[0]
  };
}
async function receiptCases(browser){
  await simulate(browser,'tuition paid, partial refund, full refund, refresh and history',async(p,ui)=>{
    const {start,pay,snap,records}=await tuition(p);
    const field=ui.$('#tuitionPaymentAmount');
    await start();assert.equal(await field.inputValue(),'-500,000');
    await pay();assert.equal(snap().collectedAmount,500000);
    assert.equal(records().length,1);assert.equal(snap().unpaidStatus,'납부완료');
    for(const amount of [120000,380000]){
      await start(true);await field.fill(String(amount));
      await ui.$('#tuitionPaymentIssueMemo').fill('중도 취소 테스트');
      await pay();
      const desired=amount===120000?'일부완료':'확인필요';
      assert.equal(snap().unpaidStatus,desired);
      assert.equal(await p.evaluate(()=>state.tuition.allRows[0].unpaidStatus),desired);
    }
    assert.equal(snap().collectedAmount,0);assert.equal(snap().outstandingAmount,500000);
    await p.evaluate(()=>refreshTuitionSummary(true));
    assert.equal(await p.evaluate(()=>state.tuition.allRows[0].unpaidStatus),'확인필요');
    assert.equal(records().reduce((sum,r)=>sum+r.amount,0),0);
  });
  await simulate(browser,'tuition uncertain reply and manual retry write once',async(p,ui)=>{
    const {start,pay,snap,records}=await tuition(p);
    await start();
    await p.evaluate(()=>{window.loseReply=true;});
    await pay();
    assert.equal(records().length,1);
    assert.equal(await ui.$('#tuitionPaymentAmount').inputValue(),'-500,000');
    await ui.shot('receipt-uncertain');
    await p.evaluate(()=>{window.loseReply=false;});
    await pay();
    const ids=await p.evaluate(()=>tCalls.map(p=>p.clientRequestId));
    assert.equal(ids.length,2);assert.equal(new Set(ids).size,1);
    assert.equal(records().length,1);assert.equal(snap().collectedAmount,500000);
    assert.equal(await p.evaluate(()=>state.tuition.allRows[0].collectedAmount),500000);
  });
  await simulate(browser,'joint receipts use actual fees, validate amounts and safely replay all four tenders after a lost reply',async(p,ui)=>{
    const {start,records}=await tuition(p,true),{$}=ui;
    await start();
    await $('#jointMode [data-mode=joint]').click();
    await $('#jpDate').fill('2026-12-18');
    await $('#jointPayment .tuition-business-buttons button[value="반포2관"]').click();
    assert.equal(await $('[data-after]').count(),2);
    const amount=$('.jp-line [data-amount]').first();
    for (const bad of ['1,200,00','100000.20','1,000,000,000,000,000']) {
      await amount.fill(bad);
      assert.equal(await amount.inputValue(),bad);assert(await $('#jointAction').isDisabled());
    }
    for(const [i,value] of [450000,50000,250000,50000].entries()){
      if(i)await $(i>=2?'[data-jp=cash]':'[data-jp=line]').click();
      const row=$('.jp-line').nth(i);
      if(i<2) {
        await row.locator('[data-card]').fill('모의카드');
        await row.locator('[data-code]').fill('QA00'+i);
      }
      await row.locator('[data-amount]').fill('');
      await row.locator('[data-amount]').pressSequentially(String(value));
    }
    await $('#jointAction:enabled').waitFor();
    assert.deepEqual(await $('[data-after]').allTextContents(),['이월 75,000원','이월 25,000원']);
    assert.equal(records().length,0);
    await $('#jpPlan summary').click();
    await ui.shot('joint-allocation');
    await p.evaluate(()=>{window.loseReply=true});
    await $('#jointAction').click();
    await p.waitForFunction(()=>document.querySelector('#jointStatus').textContent.includes('응답 손실'));
    await p.evaluate(()=>{window.loseReply=false});
    await $('#jointAction').click();
    await $('#tuitionPaymentModal').waitFor({state:'hidden'});
    const ids=await p.evaluate(()=>tCalls.map(r=>r.clientRequestId));
    assert.equal(ids.length,2);assert.equal(new Set(ids).size,1);
    const posted=records();
    assert.deepEqual([1,2,3,4].map(i=>posted.filter(r=>r.jointLine===i).reduce((a,r)=>a-r.amount,0)),[450000,50000,250000,50000]);
    const rows=await p.evaluate(async()=>(await readLedger()).rows);
    assert.deepEqual(rows.map(r=>[r.guideAmount,r.collectedAmount]),[[500000,575000],[200000,225000]]);
  });

  await simulate(browser,'tuition correction rejects an intervening payment, never clears an empty amount and recovers a lost confirmation',async(p,ui)=>{
    const {snap,records}=await tuition(p);
    const open=()=>p.evaluate(()=>openTuitionAmountAdjustModal_('학생가','guide'));
    const save=()=>p.evaluate(()=>saveTuitionAmountAdjustment_());
    const field=ui.$('#tuitionAmountAdjustGuide'),reason=ui.$('#tuitionAmountAdjustReason');
    await open();
    await reason.fill('정정 검증');
    for(const bad of ['','450.00','5,0','-200000','수강료']){
      await field.fill(bad);await save();
      assert.equal(await field.inputValue(),bad);
      assert.equal(await p.evaluate(()=>tCalls.length),0);
    }
    await field.fill('480000');
    const result=await p.evaluate(()=>tuitionCall('appendTuitionPaymentEntry',{
      monthName:'26-12s',studentName:'학생가',clientRequestId:'another-terminal-1',
      paidAt:'2026-12-20',amount:-200000,dueDate:'26-12-01',business:'반포',paymentType:'현금'
    }));
    assert(result.success,JSON.stringify(result));
    await save();
    assert.match(ui.dialogs.at(-1),/변경되었습니다/);
    assert.equal(snap().collectedAmount,200000);assert.equal(snap().guideAmount,500000);
    assert(await field.isVisible());
    await p.evaluate(async()=>{closeTuitionAmountAdjustModal_();renderTuitionSummary(await readLedger());window.loseReply=true});
    await open();await reason.fill('추가 입금분 반영');
    await field.fill('480000');
    await ui.$('#tuitionAmountAdjustCollected').fill('210000');
    await save();assert.equal(snap().collectedAmount,210000);
    await p.evaluate(()=>{window.loseReply=false;});await save();
    assert.equal(snap().guideAmount,480000);assert.equal(snap().collectedAmount,210000);
    assert.equal(records().length,2);
    assert.equal(records().filter(r=>r.entryKind==='adjustment')[0].amount,-10000);
    assert.equal(await field.isVisible(),false);
  });

  await simulate(browser,'tuition date and amount integrity, double click, edit and delete',async(p,ui)=>{
    const {start,pay,snap,records}=await tuition(p);
    await start();
    const field=ui.$('#tuitionPaymentAmount'), due=ui.$('#tuitionPaymentDueDate');
    await field.fill('50,000.50');await pay();assert.equal(records().length,0);
    await ui.shot('receipt-amount');
    await field.fill('450,00');await pay();assert.equal(records().length,0);
    await field.fill('');
    await field.pressSequentially('45000');assert.equal(await field.inputValue(),'-45,000');
    await due.fill('26-12-32');await pay();assert.equal(records().length,0);
    await due.fill('26-11-01');await pay();assert.equal(records().length,0);
    await ui.shot('receipt-month');
    await due.fill('26-12-01');
    await p.evaluate(()=>{saveTuitionPaymentEntry();saveTuitionPaymentEntry()});
    await p.waitForFunction(()=>!state.tuition.savingPayment);
    assert.equal(await p.evaluate(()=>tCalls.length),1);assert.equal(snap().collectedAmount,45000);
    await p.evaluate(()=>openTuitionPaymentEditModal_(getTuitionPaymentClientMergeKey_(state.tuition.allPayments[0])));
    await field.fill('46000');
    await ui.$('#tuitionPaymentEditReason').fill('금액 정정 모의 실험');
    await pay();await p.waitForFunction(()=>!state.tuition.summaryLoadingVisible);
    assert.equal(snap().collectedAmount,46000);assert.equal(records().length,1);
    await p.evaluate(()=>openTuitionPaymentDeleteModal_(getTuitionPaymentClientMergeKey_(state.tuition.allPayments[0])));
    await ui.$('#tuitionPaymentDeleteReason').fill('모의 취소');
    await p.evaluate(()=>saveTuitionPaymentDelete_());await p.waitForFunction(()=>!state.tuition.savingPaymentDelete);
    assert.equal(snap().collectedAmount,0);assert.equal(snap().unpaidStatus,'확인필요');
    assert.equal(records().length,0);
  });
  await simulate(browser,'tuition month switch failure never binds previous students to new month',async(p,ui)=>{
    await tuition(p);
    await p.evaluate(()=>{
      window.breakLoad=true;state.tuition.selectedMonth='26-11s';return refreshTuitionSummary(false);
    });
    assert.equal(await p.evaluate(()=>state.tuition.selectedMonth), '26-12s');
    assert.equal(await p.evaluate(()=>state.tuition.ledgerMonth), '26-12s');
  });
}
async function handoffCases(browser){
  await simulate(browser,'journal continue typing during save, newline and repeated key',async(p,ui)=>{
    const {send,drain,rows}=await journal(p,ui);
    await p.evaluate(()=>{window.holdWrite=qaHold()});
    await send('출석 처리');
    await p.waitForFunction(()=>writes.length===1);
    const input=ui.$(editor);
    await input.fill('교재 주문');
    await input.press('Shift+Enter');
    await input.pressSequentially('3');
    await input.dispatchEvent('keydown',{key:'Enter',repeat:true,bubbles:true,cancelable:true});
    await p.evaluate(()=>holdWrite.release());await drain();
    assert.equal((await rows()).length,1);
    assert.equal(await input.inputValue(),'교재 주문\n3');
    await input.press('Enter');await drain();
    assert.deepEqual((await rows()).map(r=>r.text).sort(),['교재 주문\n3','출석 처리'].sort());
    assert.equal(await p.evaluate(()=>DeskJournalDraftStore.list(deskJournalAuthor_()).items.length),0);
  });
  await simulate(browser,'journal storage quota, network error then recovery',async(p,ui)=>{
    const {send,rows}=await journal(p,ui);
    await p.evaluate(()=>{
      window.offlineWrite=true;
      Storage.prototype.setItem=()=>{throw new DOMException('quota','QuotaExceededError')};
    });
    await send('교재 수령 확인');
    await p.waitForFunction(()=>writes.length && !deskDirectMemoSaves_.size);
    assert.equal(await ui.$(editor).inputValue(),'교재 수령 확인');
    assert.equal((await rows()).length,0);
    await p.evaluate(()=>{window.offlineWrite=false;window.holdWrite=qaHold()});
    await ui.$(editor).press('Enter');
    await p.waitForFunction(()=>writes.length===2);
    await ui.$(editor).fill('다음 상담 내용');
    await p.evaluate(()=>holdWrite.release());await p.waitForFunction(()=>!deskDirectMemoSaves_.size);
    assert.deepEqual((await rows()).map(r=>r.text),['교재 수령 확인']);
    assert.equal(await ui.$(editor).inputValue(),'다음 상담 내용');
  });
  await simulate(browser,'journal author can write with no schedule when the staff directory is delayed',async(p,ui)=>{
    const {drain,rows}=await journal(p,ui);
    await p.evaluate(()=>{
      state.desk.scheduleItems=[];deskStaffStatusByName_={};
      state.desk.daily.tasks=[];state.desk.daily.memos=[];state.desk.daily.carryoverTasks=[];
      state.desk.daily.selectedWorker='전체';deskJournalAssignedWorkerEl.value='';deskJournalMemoWorkerEl.value='';
      renderDeskDailyJournal_();
    });
    await ui.$(worker).first().click();
    await ui.$(editor).fill('빈 근무표에서 임시 인계');await ui.$('#deskJournalMemoSubmitBtn').click();
    await drain();assert.equal((await rows())[0].worker,'김하늘');
    assert.equal(await p.evaluate(()=>state.desk.scheduleItems.length),0);
  });

  await simulate(browser,'journal account handoff clears screen, relocks payroll and resumes own draft',async(p,ui)=>{
    await journal(p,ui);
    await ui.$(editor).fill('첫 계정 인계 중');
    await p.evaluate(()=>{
      window.firstUser=state.firebaseUser;window.firstIdentity=state.cloudIdentity;
      window.ensureDeskDailyJournalLoaded_=qa.loadJournal;
      state.payroll.unlockToken='synthetic';state.currentRows=[{name:'이전 내역'}];
      state.tuition.receiptAttempts=new Map([['temp','request']]);
      resetDeskOperatorViews_();
      state.firebaseUser={uid:'qa1'};state.cloudIdentity={uid:'qa1',name:'이보라',role:'ADMIN'};
      DeskMemoDrafts.resetView();renderModuleLayout();
      applyDeskStaffStatuses_([firstIdentity,state.cloudIdentity]);
    });
    await ui.$(worker).first().click();
    assert.equal(await ui.$(editor).inputValue(),'');
    assert.deepEqual(await p.evaluate(()=>[state.payroll.unlockToken,state.currentRows.length,!!state.tuition.receiptAttempts]),['',0,false]);
    await ui.$(editor).fill('다른 계정 작성');
    await p.evaluate(()=>{
      resetDeskOperatorViews_();
      state.firebaseUser=firstUser;state.cloudIdentity=firstIdentity;
      DeskMemoDrafts.resetView();renderModuleLayout();
    });
    await ui.$(worker).first().click();
    assert.equal(await ui.$(editor).inputValue(),'첫 계정 인계 중');
  });
  await simulate(browser,'task assignment survives network failure and reload, retries only its owner and preserves server deletions',async(p,ui)=>{
    const {server}=await journal(p,ui);
    const tasks=async()=>(await server.getDeskDailyJournalData({dateKey:day})).tasks;
    await p.evaluate(async()=>{
      window.rejectTasks=true;
      await upsertDeskDailyTask_({id:'recovery1',worker:'김하늘',dateKey:state.desk.daily.dateKey,title:'상담 회신',note:'예약 시간 안내',category:'일반',nextAction:'자료 전달'});
    });
    const recovery=ui.$('#deskTaskRecovery');
    await recovery.waitFor();
    assert.match(await recovery.innerText(),/예약 시간 안내/);
    assert.equal((await tasks()).length,0);
    await recovery.evaluate(el=>el.scrollIntoView({block:'center'}));
    await ui.shot('assignment-queued');
    await ui.open();
    await p.evaluate(()=>{restoreDeskPendingTasks_();window.fetchDeskDailyJournalDataRemote_=qa.fetchJournal;
      routeQA(async(method,payload)=>['getDeskDailyJournalData','saveDeskDailyJournalTask','deleteDeskDailyJournalTask'].includes(method)
        ? (window.rejectTasks?Promise.reject(Object.assign(Error('연결 오류'),{nonRetryable:true})):journalCall(method,payload)) : undefined);
    });
    await recovery.waitFor();
    assert.match(await recovery.innerText(),/상담 회신/);
    await ui.$('[data-task-recover]').click();
    await recovery.waitFor({state:'hidden'});
    await p.waitForFunction(()=>!deskDailyPendingTaskMutations_.recovery1);
    assert.equal((await tasks()).length,1);
    assert.equal((await tasks())[0].nextAction,'자료 전달');
    await p.evaluate(async()=>{
      window.rejectTasks=true;
      await deleteDeskDailyTask_('recovery1',state.desk.daily.dateKey);
    });
    await recovery.waitFor();
    assert.equal(await p.evaluate(()=>findDeskDailyTaskById_('recovery1')?.title),'상담 회신');
    assert.equal((await tasks()).length,1);
    await p.evaluate(()=>{window.rejectTasks=false});
    await ui.$('[data-task-recover]').click();
    await p.waitForFunction(()=>!deskDailyPendingTaskMutations_.recovery1);
    assert.equal((await tasks()).length,0);
  });
  await simulate(browser,'task queue hands off confirmed versions without overriding a different staff edit',async(p,ui)=>{
    const {server}=await journal(p,ui);
    const tasks=async()=>(await server.getDeskDailyJournalData({dateKey:day})).tasks;
    await p.evaluate(async()=>{
      const task={id:'q2',worker:'김하늘',dateKey:state.desk.daily.dateKey,title:'상담 회신',note:'예약 시간 안내',category:'일반'};
      await Promise.all([upsertDeskDailyTask_(task),upsertDeskDailyTask_({...task,note:'두 번째 안내'})]);
    });
    const row=(await tasks())[0];
    assert.equal(row.version,2);assert.equal(row.note,'두 번째 안내');
    await server.saveDeskDailyJournalTask({dateKey:day,task:{...row,note:'다른 PC의 안내'}},{role:'ADMIN',uid:'qa1',name:'예시담당'});
    await p.evaluate(async()=>{
      const old=findDeskDailyTaskById_('q2');
      await upsertDeskDailyTask_({...old,note:'이 PC의 마지막 안내'});
    });
    const recovery=ui.$('#deskTaskRecovery');
    assert.match(await recovery.innerText(),/이 PC의 마지막 안내/);
    assert.match(await recovery.innerText(),/먼저 저장/);
    assert.equal((await tasks())[0].note,'다른 PC의 안내');
    await ui.$('[data-task-dismiss]').click();
    await p.evaluate(()=>qa.loadJournal(state.desk.daily.dateKey,true));
    assert.equal(await p.evaluate(()=>findDeskDailyTaskById_('q2')?.note),'다른 PC의 안내');
    assert.equal((await tasks()).length,1);
  });

  await simulate(browser,'journal concurrent edits in two tabs recover the unsent version',async(p,ui)=>{
    const a=await journal(p,ui);
    await a.send('공유 원본');await a.drain();
    const other=await p.context().newPage();
    other.setDefaultTimeout(5000);
    const errors=[];
    other.on('pageerror',e=>errors.push(e.message));
    await other.clock.setFixedTime(new Date(day+'T13:55:00+09:00'));
    await ui.open(other);
    const b=await journal(other,{$:s=>other.locator(s)},a.server);
    await other.evaluate(()=>qa.loadJournal(state.desk.daily.dateKey,true));
    await other.locator('[data-desk-journal-memo-edit]').first().click();
    await other.locator('[data-desk-journal-memo-edit-input]').fill('두 번째 탭에서 입력한 내용');
    await a.edit('첫 번째 탭에서 저장한 내용');await a.drain();
    await other.locator('[data-desk-journal-memo-save]').first().click();
    await b.drain();
    assert.equal((await a.rows())[0].text,'첫 번째 탭에서 저장한 내용');
    const drafts=await other.evaluate(()=>DeskJournalDraftStore.list(deskJournalAuthor_()).items);
    assert.ok(drafts.some(d=>d.values.text==='두 번째 탭에서 입력한 내용'));
    assert.deepEqual(errors,[]);
    await other.close();
  });
}

async function deskArea(p,tab){
  const {createDeskHandlers}=await import('../services/desk-api/src/desk/handlers.js');
  const db=memory(),server=createDeskHandlers({store:db});
  const requests=[];
  await p.exposeFunction('deskCall',(name,payload)=>{
    requests.push({name,payload});
    return server[name](payload,memoActor);
  });
  await p.evaluate(tab=>{
    window.changes=[];
    routeQA(async(name,payload)=>{
      if (!/^(saveDeskScheduleEntry|getDeskScheduleMonthData|deleteDeskScheduleEntry|batchUpdateDeskScheduleEntries|saveDeskRecruitingApplicant|deleteDeskRecruitingApplicant|addDeskRecruitingApplicantComment|getDeskRecruitingApplicantsData)$/.test(name)) return;
      changes.push({name,payload});
      if (window.blockWrite) await blockWrite.promise;
      if (window.failWrite || (window.rejectName && payload.applicant?.applicantName===rejectName)) throw Error('모의 연결 실패');
      return deskCall(name,payload);
    });
    if (tab==='recruiting') state.desk.recruiting.applicants=[];
    state.desk.activeTab=tab;renderModuleLayout();
  },tab);
  return {server,db,requests};
}
async function scheduleAndHiringCases(browser){
  await simulate(browser,'schedule exact minutes, invalid interval, delayed double-submit, month move and delete',async(p,ui)=>{
    const {server,requests}=await deskArea(p,'monthlySchedule');
    const {$}=ui;
    assert.deepEqual(await p.evaluate(()=>{
      const items=[{start:'10:00',end:'10:15'},{start:'10:15',end:'10:30'}];
      return [sumDeskCountedHours_(items),formatDeskHours_(sumDeskCountedHours_(items)),formatDeskHours_(65/60)];
    }),[0.5,'0.5시간','1시간 5분']);
    const show=async(id='',date='2026-12-31')=>p.evaluate(([id,date])=>openDeskShiftModal_(id,date),[id,date]);
    const commit=async()=>p.evaluate(()=>saveDeskShiftFromModal_());
    await show();
    await $('#deskShiftModalWorker').fill('예시직원');
    await $('#deskShiftModalStart').fill('11:15');
    await $('#deskShiftModalEnd').fill('11:00');
    await commit();
    assert.equal(requests.length,0);
    assert.match(ui.dialogs.at(-1),/종료 시간/);
    await $('#deskShiftModalEnd').fill('11:30');
    await p.evaluate(()=>window.failWrite=true);
    await commit();
    assert.ok(await $('#deskShiftModalWorker').isVisible());
    assert.equal(await $('#deskShiftModalWorker').inputValue(),'예시직원');
    await p.evaluate(()=>{
      window.failWrite=false;window.blockWrite=qaHold();
      deskShiftModalFormEl.requestSubmit();deskShiftModalFormEl.requestSubmit();
    });
    await p.waitForFunction(()=>changes.length===2);
    assert.ok(await p.evaluate(()=>deskShiftModalFormEl.inert));
    await p.evaluate(()=>blockWrite.release());
    await p.waitForFunction(()=>!state.desk.savingShift);
    assert.equal(requests.filter(r=>r.name==='saveDeskScheduleEntry').length,1);
    assert.ok(await p.evaluate(()=>changes[0].payload.clientRequestId===changes[1].payload.clientRequestId));
    const rows=async monthKey=>(await server.getDeskScheduleMonthData({monthKey})).entries;
    const [{id}]=await rows('2026-12');
    await show(id);
    await $('#deskShiftModalDate').fill('2027-01-05');
    await commit();
    assert.equal((await rows('2026-12')).length,0);
    assert.equal((await rows('2027-01')).length,1);
    assert.deepEqual(await p.evaluate(id=>state.desk.scheduleItems.filter(r=>r.id===id).map(r=>r.date),id),['2027-01-05']);
    await show(id,'2027-01-05');
    await $('#deskShiftModalDate').fill('2027-03-17');
    await $('#deskShiftModalDeleteBtn').click();
    await p.waitForFunction(id=>!state.desk.scheduleItems.find(r=>r.id===id),id);
    assert.equal((await rows('2027-01')).length,0);
  });
  for (const operation of ['delete','clear day','copy day']) {
    await simulate(browser,'schedule two operators protect a changed shift on '+operation,async(p,ui)=>{
      const {server,requests}=await deskArea(p,'monthlySchedule');
      const monthKey='2026-12';
      const row={id:'workDay',date:day,worker:'김하늘',role:'오전 데스크',start:'09:30',end:'16:00'};
      const source={...row,id:'prior',date:'2026-12-19'};
      for (const entry of [row,source])assert.ok((await server.saveDeskScheduleEntry({entry})).success);
      const list=async()=>(await server.getDeskScheduleMonthData({monthKey})).entries;
      await p.evaluate(rows=>{mergeDeskMonthItems_('2026-12',rows); renderDeskMonthlySchedule_()},await list());
      const change=await server.saveDeskScheduleEntry({entry:{...row,end:'17:00'},previousEntry:row});
      assert.ok(change.success);
      const modified=await list();
      await p.evaluate(action=>{
        const previousLoading=setLoading;
        window.setLoading=(busy,...args)=>{
          previousLoading(busy,...args);
          if(!busy && changes.length) window.shiftRequestFinished=true;
        };
        if(action==='delete')deleteDeskShiftById_('workDay','2026-12');
        if(action==='clear day')deleteDeskDateSchedule_('2026-12-20');
        if(action==='copy day')copyDeskPreviousDaySchedule_('2026-12-20');
      },operation);
      await p.waitForFunction(()=>changes.some(c=>['batchUpdateDeskScheduleEntries','deleteDeskScheduleEntry'].includes(c.name)));
      await p.waitForFunction(()=>window.shiftRequestFinished);
      assert.deepEqual(await list(),modified);
      assert.ok(ui.dialogs.some(d=>d.includes('변경')),ui.dialogs.join(' / '));
      assert.equal(requests.filter(r=>['batchUpdateDeskScheduleEntries','deleteDeskScheduleEntry'].includes(r.name)).length,1);
    });
  }
  await simulate(browser,'schedule unavailable does not repeatedly interrupt the journal and a single retry restores the list',async(p,ui)=>{
    const {send,drain,rows}=await journal(p,ui);
    await p.evaluate(()=>{
      const original=runServer;
      window.monthReads=0;
      window.runServer=async(method,payload)=>{
        if(method!=='getDeskScheduleMonthData')return original(method,payload);
        window.monthReads++;
        if(!window.monthReady)return {success:true};
        return {success:true,monthKey:payload.monthKey,entries:state.desk.scheduleItems};
      };
      delete state.desk.loadedMonths['2026-12'];
      renderDeskDailyJournal_();
    });
    const retry=ui.$('#deskJournalScheduleRetry');
    await retry.waitFor();
    await send('근무표 조회 실패 중의 인계');
    await drain();
    assert.equal((await rows())[0].text,'근무표 조회 실패 중의 인계');
    await ui.$(editor).fill('작성 중인 내용은 그대로');
    await p.evaluate(()=>{renderDeskDailyJournal_();renderDeskDailyJournal_();window.monthReady=true});
    assert.equal(await p.evaluate(()=>monthReads),1);
    await retry.click();
    await retry.waitFor({state:'hidden'});
    assert.equal(await p.evaluate(()=>monthReads),2);
    assert.equal(await ui.$(editor).inputValue(),'작성 중인 내용은 그대로');
    assert.deepEqual(ui.dialogs,[]);
  });
  await simulate(browser,'schedule wrong month response hides outdated figures, blocks copying, and recovers on refresh',async(p,ui)=>{
    await deskArea(p,'monthlySchedule');
    await p.evaluate(()=>{
      window.loadScheduleCalls=0;
      routeQA(async (method,payload)=>{
        if(method!=='getDeskScheduleMonthData')return;
        window.loadScheduleCalls++;
        return {success:true,monthKey:loadScheduleCalls===1?'2027-01':payload.monthKey,entries:[{
          id:'qa-shift',worker:'김하늘',date:payload.monthKey+'-20',start:'11:00',end:'18:00'}]};
      });
      window.clipboardCalls=0;
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async()=>{window.clipboardCalls++}}});
    });
    const refresh=ui.$('#deskRefreshSchedule');
    await refresh.click();
    await ui.$('#deskScheduleLoadError').filter({hasText:'조회 실패'}).waitFor();
    assert.equal(await ui.$('#deskKpiShiftCount').textContent(),'—');
    await p.evaluate(async()=>{renderDeskMonthlySchedule_();await copyDeskReportImage_('2026-12-20')});
    assert.deepEqual(await p.evaluate(()=>[loadScheduleCalls,clipboardCalls]),[1,0]);
    assert.equal(await ui.$('#deskSelectedDateSub').textContent(),'');
    assert.equal(await ui.$('#deskSelectedDateCard').isVisible(),false);
    await ui.shot('schedule-retry');
    await ui.$('#deskScheduleRetryBtn').click();
    await p.waitForFunction(()=>state.desk.loadedMonths['2026-12']&&state.desk.scheduleItems.length===1);
    assert.equal(await ui.$('#deskScheduleLoadError').textContent(),'');
    assert.equal(await p.evaluate(()=>loadScheduleCalls),2);
    assert.ok((await ui.$('#deskKpiShiftCount').textContent()).includes('1'));
    assert.ok(await ui.$('#deskSelectedDateCard').isVisible());
    assert.ok((await ui.$('#deskSelectedDateSub').textContent()).includes('1건'));
  });
  await simulate(browser,'schedule fixed import saves all workers together and safely retries after an offline attempt',async(p,ui)=>{
    const {server,requests}=await deskArea(p,'monthlySchedule');
    await p.evaluate(()=>{
      window.fixedRemote={revision:'test',entries:['예시가','예시나'].map(worker=>({worker,weekday:0,slotKey:'open_0930',status:'regular'})),hiddenWorkers:[]};
      window.failWrite=true;
      mergeDeskMonthItems_('2026-12',[]);
    });
    const apply=()=>p.evaluate(()=>applyDeskFixedScheduleToDate_('2026-12-20',deskApplyFixedScheduleQuickBtnEl));
    const rows=async()=>(await server.getDeskScheduleMonthData({monthKey:'2026-12'})).entries;
    await apply();
    assert.equal((await rows()).length,0);
    assert.equal(await p.evaluate(()=>state.desk.scheduleItems.length),0);
    assert.ok(ui.dialogs.some(text=>text.includes('모의 연결 실패')),ui.dialogs.join(' '));
    await p.evaluate(()=>{window.failWrite=false;});
    await apply();await apply();
    assert.equal(requests.filter(r=>r.name==='batchUpdateDeskScheduleEntries').length,1);
    assert.equal(requests.filter(r=>r.name==='saveDeskScheduleEntry').length,0);
    assert.deepEqual((await rows()).map(row=>row.worker),['예시가','예시나']);
    assert.equal(await p.evaluate(()=>state.desk.scheduleItems.length),2);
    const history=await server.getDeskScheduleDayHistory({dateKey:day});
    assert.equal(history.versions.length,1);
  });
  await simulate(browser,'schedule copy confirms replacement, keeps other staff, and clears the reviewed week only',async(p,ui)=>{
    const {server}=await deskArea(p,'monthlySchedule');
    const monthKey='2026-12';
    const row={id:'workDay',date:day,worker:'예시가',role:'오전',start:'09:30',end:'16:00'};
    const list=async()=>(await server.getDeskScheduleMonthData({monthKey})).entries;
    for(const entry of [row,{...row,id:'other',worker:'예시나'},{...row,id:'prior',date:'2026-12-19',end:'18:00'},
      {...row,id:'later',date:'2026-12-21'}])assert.ok((await server.saveDeskScheduleEntry({entry})).success);
    await p.evaluate(rows=>{
      mergeDeskMonthItems_('2026-12',rows);
      copyDeskPreviousDaySchedule_('2026-12-20');
    },await list());
    await p.waitForFunction(()=>state.desk.scheduleItems.some(r=>r.date==='2026-12-20'&&r.end==='18:00'));
    assert.ok(ui.dialogs.some(msg=>msg.includes('기존 일정 1건')),ui.dialogs.join(' '));
    assert.equal((await list()).length,4);
    assert.ok((await list()).some(r=>r.id==='other'));
    await p.evaluate(()=>deleteDeskWeekSchedule_('2026-12_week_3'));
    await p.waitForFunction(()=>state.desk.scheduleItems.length===1);
    assert.deepEqual((await list()).map(r=>r.id),['later']);
  });
  await simulate(browser,'recruitment save, retry, comment, edit, stage and delete failure',async(p,ui)=>{
    const {server,requests}=await deskArea(p,'recruiting');
    const {$}=ui;
    await p.evaluate(()=>{setDeskRecruitingFormExpanded_(true);window.failWrite=true});
    await $('#deskHrApplicantName').fill('가상지원자');
    await $('#deskHrNote').fill('연락 예정');
    await $('#deskHrSaveApplicantBtn').click();
    await p.waitForFunction(()=>changes.length&&!state.desk.recruiting.writing);
    assert.equal(await $('#deskHrApplicantName').inputValue(),'가상지원자');
    assert.equal(await $('#deskHrNote').inputValue(),'연락 예정');
    assert.equal(await p.evaluate(()=>state.desk.recruiting.applicants.length),0);
    await p.evaluate(()=>{window.failWrite=false; deskHrApplicantFormEl.requestSubmit();deskHrApplicantFormEl.requestSubmit()});
    await p.waitForFunction(()=>!state.desk.recruiting.writing);
    assert.equal(requests.length,1);
    const records=async()=>(await server.getDeskRecruitingApplicantsData({})).applicants;
    const [first]=await records();
    assert.equal(first.applicantName,'가상지원자');
    await p.evaluate(id=>loadDeskRecruitingApplicantIntoForm_(id),first.id);
    await $('#deskHrNote').fill('수정 내용');
    await p.evaluate(()=>saveDeskRecruitingApplicantFromForm_());
    assert.equal((await records())[0].note,'수정 내용');
    await p.evaluate(id=>updateDeskRecruitingApplicantStage_(id,'추천'),first.id);
    assert.equal((await records())[0].status,'추천');
    const comment=$('[data-desk-hr-comment-input]').first();
    await comment.evaluate(input=>{input.value='면접 일정 등록';return saveDeskRecruitingApplicantComment_(input.dataset.deskHrCommentInput)});
    assert.equal((await records())[0].comments[0].content,'면접 일정 등록');
    await p.evaluate(id=>{window.failWrite=true;return deleteDeskRecruitingApplicant_(id)},first.id);
    assert.equal(await p.evaluate(()=>state.desk.recruiting.applicants.length),1);
    await p.evaluate(id=>{window.failWrite=false;return deleteDeskRecruitingApplicant_(id)},first.id);
    assert.equal((await records()).length,0);
    assert.equal(await p.evaluate(()=>state.desk.recruiting.applicants.length),0);
  });
  await simulate(browser,'recruitment partial import retries only unsaved rows',async(p,ui)=>{
    const {server,requests}=await deskArea(p,'recruiting');
    await p.evaluate(()=>{
      const hr=state.desk.recruiting;
      hr.parsedSource=deskHrBulkResumeInputEl.value='지원자 목록';
      hr.parsedApplicants=['예시가','예시나','예시다'].map((applicantName,i)=>normalizeDeskRecruitingApplicant_({id:'app-'+i,applicantName},i));
      window.rejectName='예시나';
      return saveDeskHrParsedApplicants_();
    });
    assert.deepEqual(await p.evaluate(()=>[state.desk.recruiting.applicants.length,...state.desk.recruiting.parsedApplicants.map(r=>r.applicantName)]),[2,'예시나']);
    await p.evaluate(()=>{window.rejectName='';return saveDeskHrParsedApplicants_()});
    assert.equal((await server.getDeskRecruitingApplicantsData({})).applicants.length,3);
    assert.equal(requests.length,3);
    assert.equal(await ui.$('#deskHrBulkResumeInput').inputValue(),'');
    assert.match(await ui.$('#deskHrBulkStatus').textContent(),/1명 저장 완료/);
  });
}

async function responseArea(p){
  const {createDeskHandlers}=await import('../services/desk-api/src/desk/handlers.js');
  const api=createDeskHandlers({store:memory()});
  const operator={uid:'qa0',name:'김하늘',role:'ADMIN'};
  await p.exposeFunction('configCall',(method,payload)=>api[method](payload,operator));
  await p.evaluate(()=>{
    window.ensureDeskResponseLogsRemoteLoaded_=qa.logs;
    window.ensureDeskResponseGuidesRemoteLoaded_=qa.guides;
    window.attempts=[];
    routeQA(async(method,payload)=>{
      if (!['getDeskPortalConfig','saveDeskPortalConfig'].includes(method)) return;
      if (method==='saveDeskPortalConfig') {
        attempts.push(payload);
        if (window.hold) await hold.promise;
        if (window.offline) throw Error('연결 실패');
      }
      const result = await configCall(method,payload);
      if (window.noReply && method==='saveDeskPortalConfig') throw Error('응답 없음');
      return result;
    });
    state.desk.activeTab='responseCenter';renderModuleLayout();
  });
  await p.waitForFunction(()=>state.desk.responseCenter.remoteLoaded && state.desk.responseCenter.logsRemoteLoaded);
  return async key=>(await api.getDeskPortalConfig({scope:'daily',key},operator)).value;
}

async function responseCases(browser){
  await simulate(browser,'response query with lost reply, retry and staff status change',async(p,ui)=>{
    const read=await responseArea(p),{$}=ui;
    await p.evaluate(()=>window.noReply=true);
    const entry=$('#deskResponseSituationInput');
    await entry.fill('학부모님께 수업 일정을 안내하고 싶습니다');
    await entry.press('Enter');
    await $('#deskResponseLogRetry').waitFor();
    assert.match(await $('#deskResponseSaveState').textContent(),/미저장/);
    assert.equal(Object.keys(await read('responseLogs')).length,1);
    await p.evaluate(()=>window.noReply=false);
    await $('#deskResponseLogRetry').click();
    await p.waitForFunction(()=>!state.desk.responseCenter.logsRemoteSaving);
    assert.match(await $('#deskResponseSaveState').textContent(),/저장했습니다/);
    assert.equal(await p.evaluate(()=>attempts.length),1);
    const [[id,log]]=Object.entries(await read('responseLogs'));
    assert.equal(log.createdByUid,'qa0');
    await p.evaluate(id=>{window.offline=true;return updateDeskResponseLogStatus_(id,'검토중')},id);
    assert.equal(await p.evaluate(id=>findDeskResponseLog_(id).status,id),log.status);
    await p.evaluate(id=>{window.offline=false;return updateDeskResponseLogStatus_(id,'검토중')},id);
    assert.equal((await read('responseLogs'))[id].status,'검토중');
  });
  await simulate(browser,'response admin does not duplicate a new question when the server reply was lost',async(p,ui)=>{
    const read=await responseArea(p),{$}=ui;
    await p.evaluate(()=>{
      state.desk.responseCenter.adminOpen=true;renderDeskResponseCenter_();
      window.noReply=true;
    });
    await $('#deskQuestionForm [name=question]').fill('비 오는 날 우산 보관 장소');
    await $('#deskQuestionForm [name=answer]').fill('입구 우산꽂이에 보관해 주세요.');
    const save=$('#deskQuestionForm [type=submit]');
    await save.click();
    await $('#deskQuestionForm [role=status]').filter({hasText:'입력 내용은 유지'}).waitFor();
    await p.evaluate(()=>window.noReply=false);
    await save.click();await $('#deskQuestionForm [role=status]').filter({hasText:'저장했습니다'}).waitFor();
    assert.equal(await p.evaluate(()=>attempts.length),1);
    assert.equal(Object.values(await read('responseLogs')).length,1);
  });
  await simulate(browser,'response guide six steps, failed save and delete with original retained',async(p,ui)=>{
    const read=await responseArea(p),{$}=ui;
    const open=await p.evaluate(()=>{
      state.desk.responseCenter.adminOpen=true;renderDeskResponseCenter_();
      deskResponseGuideTitleInputEl.closest('details').open=true;
      return findDeskResponseGuide_(state.desk.responseCenter.selectedGuideId).title;
    });
    const field=$('#deskResponseGuideTitleInput');
    await field.fill('신규 상담 인계 절차');
    await $('#deskResponseGuideStepsInput').fill('접수\n담당 확인\n목록 확인\n응대\n기록\n후속 점검');
    await p.evaluate(()=>{window.offline=true;return saveDeskResponseGuideFromEditor_()});
    assert.equal(await p.evaluate(()=>findDeskResponseGuide_(state.desk.responseCenter.selectedGuideId).title),open);
    await p.evaluate(()=>renderDeskResponseCenter_());
    assert.equal(await field.inputValue(),'신규 상담 인계 절차');
    await p.evaluate(()=>{window.offline=false;return saveDeskResponseGuideFromEditor_()});
    const saved=(await read('responseGuides')).guides;
    assert.equal(saved.find(g=>g.title==='신규 상담 인계 절차').steps.length,6);
    await p.evaluate(()=>{window.offline=true;return deleteDeskResponseGuide_()});
    assert.equal(await p.evaluate(()=>state.desk.responseCenter.guides.length),saved.length);
    await p.evaluate(()=>{window.offline=false;return deleteDeskResponseGuide_()});
    assert.equal((await read('responseGuides')).guides.length,saved.length-1);
  });
  await simulate(browser,'template failed save, retry, history and double activation',async(p,ui)=>{
    const read=await responseArea(p),{$}=ui;
    await p.evaluate(async()=>{
      await loadDeskPortalConfig_('daily','messageTemplates');
      state.desk.activeTab='messageTemplates';renderModuleLayout();
      document.getElementById('templateEditDetails').open=true;
      window.offline=true;
    });
    const input=$('#deskTemplateMessageInput');
    await input.fill('상담 후 등록 절차를 안내드립니다.');
    await $('#deskTemplateSaveBtn').click();
    await p.waitForFunction(()=>attempts.length===1&&!state.desk.messageTemplates.remoteSaving);
    assert.equal(await input.inputValue(),'상담 후 등록 절차를 안내드립니다.');
    assert.equal(await read('messageTemplates'),null);
    await p.evaluate(()=>{window.offline=false;return Promise.all([saveDeskMessageTemplateFromEditor_(),saveDeskMessageTemplateFromEditor_()])});
    const saved=await read('messageTemplates');
    assert.equal(saved.templates[0].message,'상담 후 등록 절차를 안내드립니다.');
    assert.ok(Object.values(saved.history).some(row=>row.actorUid==='qa0'));
    assert.equal(await p.evaluate(()=>attempts.length),2);
  });
}

async function shiftOps(browser){
  await simulate(browser,'break add, overlap, offline refresh, edit, stale and confirmed delegated cancellation',async(p,{$,shot,dialogs})=>{
    const {createBreakHandlers}=await import('../services/desk-api/src/desk/breaks.js');
    const docs=new Map();
    function collection(path){
      return {doc(id){return {path:path+'/'+id,id,collection:sub=>collection(path+'/'+id+'/'+sub)}},
        get:()=>({docs:[...docs].filter(([key])=>key.startsWith(path+'/')).map(([,v])=>({data:()=>v}))})};
    }
    const getAll=(...refs)=>refs.map(r=>({id:r.id,exists:docs.has(r.path),data:()=>structuredClone(docs.get(r.path))}));
    const put=(r,v)=>docs.set(r.path,v);
    const handlers=createBreakHandlers({
      firestore:{collection,getAll,runTransaction:fn=>fn({getAll,set:put,create:put})},
      now:()=>new Date(day+'T13:50:00+09:00'),managementUids:async()=>[],
      roster:async()=>['김하늘','이보라'].map((name,i)=>({name,uid:'qa'+i,shifts:[{start:'09:00',end:'18:00'}]}))
    });
    const actor={uid:'qa0',role:'ADMIN',name:'김하늘'};
    let failRead=false,failWrite=false;
    await p.exposeFunction('testBreak',async(method,payload)=>{
      if((failRead && method==='getDeskBreakDay') || (failWrite && method==='saveDeskBreak'))throw Error('접속 실패');
      return handlers[method](payload,actor);
    });
    const br=sel=>$('.br-dialog '+sel), submit=br('button[type=submit]');
    const start=br('[name=start]'),duration=br('[name=duration]');
    await $('#deskBreakBtn').click();
    await br('[data-target]').selectOption('qa1');
    await start.fill('11:15');await duration.fill('20');
    failWrite=failRead=true;
    await submit.click();await br('[data-reload]').waitFor();
    failWrite=failRead=false;
    await br('[data-reload]').click();
    await p.waitForFunction(()=>document.querySelector('.br-dialog [data-reload]').hidden);
    assert.equal(await start.inputValue(),'11:15');
    assert.equal(await duration.inputValue(),'20');
    await submit.click();await br('[data-edit]').waitFor();
    await start.fill('11:25');await duration.fill('10');
    assert(await submit.isDisabled());assert.match(await br('[role=status]').innerText(),/겹칩니다/);
    await br('[data-edit]').click();await start.fill('12:10');await submit.click();
    await br('[data-edit][aria-label*="12:10"]').waitFor();
    await shot('break-shift');
    const slotId=await br('[data-cancel]').getAttribute('data-cancel');
    assert.equal((await handlers.saveDeskBreak({action:'edit',slotId,dateKey:day,targetUid:'qa1',expectedStart:730,expectedEnd:750,
      start:750,end:770,clientRequestId:'other-admin-0012'},actor)).success,true);
    await br('[data-cancel]').click();
    await br('[data-edit][aria-label*="12:30"]').waitFor();
    assert.match(await br('[role=status]').innerText(),/변경/);
    assert.match(dialogs.at(-1),/이보라.*12:10/);
    await br('[data-cancel]').click();
    await br('[data-cancel]').waitFor({state:'detached'});
    const current=await handlers.getDeskBreakDay({dateKey:day},actor);
    assert.equal(current.slots.length,0);
    assert.equal(current.history.filter(entry=>entry.action==='cancel'&&entry.actorUid==='qa0'&&entry.uid==='qa1').length,1);
  });
}

async function plans(browser){
  await simulate(browser,'calendar validates entry and retries a declined or unconfirmed save under one request key', async(p,{$,shot})=>{
    await p.evaluate(()=>{
      window.calendarWrites=[];
      const fallback=window.fetch;
      window.fetch=async(input,init)=>{
        if(!String(input).endsWith('/s-calendar/save'))return fallback(input,init);
        const body=JSON.parse(init.body);
        calendarWrites.push({body,key:init.headers['x-idempotency-key']});
        if(calendarWrites.length===1)return Response.json({success:false,message:'담당자 재확인'});
        if(calendarWrites.length===2)return Response.json({success:true});
        return Response.json({success:true,item:{...body.item,id:'f'.repeat(32),version:'1'}});
      };
    });
    if(await $('#deskFavoritesList').isHidden())await $('#deskFavoritesToggle').click();
    await $('[data-desk-tab=sCalendar]').first().click();
    await $('.sc [data-act=add]').first().click();
    const field=n=>$('.sc-dialog [name='+n+']'),save=$('.sc-dialog [type=submit]');
    await field('title').fill('   ');await save.click();
    await $('.sc-dialog .sc-error').waitFor();
    assert.equal(await p.evaluate(()=>calendarWrites.length),0);
    await field('title').fill('겨울방학 출결 안내 점검');
    await field('start').fill(day);await field('end').fill('2026-12-19');
    await save.click();
    assert.equal(await p.evaluate(()=>calendarWrites.length),0);
    await field('end').fill(day);await save.click();
    await $('.sc-error').filter({hasText:'담당자 재확인'}).waitFor();
    assert.equal(await field('title').inputValue(),'겨울방학 출결 안내 점검');
    await save.click();
    await $('.sc-error').filter({hasText:'저장 결과'}).waitFor();
    await save.click();await $('.sc-dialog').waitFor({state:'hidden'});
    const keys=await p.evaluate(()=>calendarWrites.map(r=>r.key));
    assert(keys[0] && keys.length===3 && new Set(keys).size===1);
    await $('.sc-body').filter({hasText:'겨울방학 출결 안내 점검'}).waitFor();
    await shot('calendar-after');
  });
  await simulate(browser,'routine retries, successful save with failed refresh and date-safe recovery',async(p,{$,shot})=>{
    await p.evaluate(()=>{
      window.routineAttempts=[];
      routeQA(async(method,payload)=>{
        if(method==='getDeskRoutineBoard' && window.failBoard)throw Error('조회 실패');
        if(method!=='saveDeskRoutineTemplate')return;
        routineAttempts.push(payload);
        if(routineAttempts.length===1)throw Error('응답 실패');
        window.failBoard=true;
        return {success:true};
      });
    });
    await $('[data-desk-tab=routines]').first().click();
    await $('.rd-task').first().waitFor();
    await $('.rd [data-add]').click();
    const title=$('.rd-dialog [name=title]'),save=$('.rd-dialog form button').filter({hasText:'저장'});
    await title.fill('강의실 열쇠 반납 점검');
    await save.click();await $('.rd-error').filter({hasText:'응답 실패'}).waitFor();
    assert.equal(await title.inputValue(),'강의실 열쇠 반납 점검');
    await save.click();await $('.rd-dialog').waitFor({state:'hidden'});
    await $('.rd-message').filter({hasText:'저장됐지만'}).waitFor();
    const attempts=await p.evaluate(()=>routineAttempts);
    assert.equal(attempts.length,2);
    assert(attempts[0].id && attempts[0].clientRequestId);
    assert.deepEqual(attempts[0],attempts[1]);
    assert.equal(await $('.rd-task').count(),0);
    await shot('routines-saved');
    await p.evaluate(()=>{window.failBoard=false;});
    await $('.rd [data-reload]').click();await $('.rd-task').first().waitFor();
    await p.evaluate(()=>{window.failBoard=true;});
    await $('.rd input[type=date]').fill('2026-12-21');
    await $('.rd-message').filter({hasText:'조회 실패'}).waitFor();
    assert.equal(await $('.rd-task').count(),0);
  });
}

async function mobileViews(browser){
  await simulate(browser,'narrow layouts preserve journal, receipt, staff payroll and teacher controls',async(p,ui)=>{
    const {$,shot}=ui;
    const report={};
    async function view(name,scope,focus){
      for (const width of [320,390,768,1440]) {
        await p.setViewportSize({width,height:width<700?792:900});
        if(focus)await $(focus).first().scrollIntoViewIfNeeded();
        await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        const info=await p.evaluate(scope=>{
          const root=document.querySelector(scope);
          const shown=n=>n.clientWidth&&n.clientHeight&&n.checkVisibility({visibilityProperty:true,contentVisibilityAuto:true});
          const controls=[...root.querySelectorAll('button,a,input:not([type=hidden]),select,textarea')].filter(shown);
          const id=n=>n.id||n.name||n.className?.toString().slice(0,30)||n.tagName;
          const unlabeled=controls.filter(n=>!n.innerText?.trim()&&!n.getAttribute('aria-label')&&!n.getAttribute('aria-labelledby')&&!n.labels?.length&&!n.title&&!n.getAttribute('alt')&&n.tagName!=='SELECT').map(id);
          const clipped=controls.filter(n=>n.tagName==='BUTTON' && n.scrollWidth-n.clientWidth>3 && getComputedStyle(n).overflowX!=='auto').map(id);
          const over=[document.documentElement.scrollWidth-innerWidth,document.querySelector('.main').scrollWidth-document.querySelector('.main').clientWidth];
          const containers=[...root.querySelectorAll('*')].filter(n=>shown(n)&&!['INPUT','TEXTAREA','SELECT','OPTION','BUTTON','TABLE'].includes(n.tagName)&&n.scrollWidth-n.clientWidth>6&&getComputedStyle(n).overflowX==='visible').map(id);
          return {over,unlabeled:[...new Set(unlabeled)],clipped:[...new Set(clipped)],containers:[...new Set(containers)].slice(0,14)};
        },scope);
        report[name+width]=info;
        if (name==='staff-table') assert(await $('.ps-edit-table').evaluate(el=>el.scrollWidth<=el.clientWidth+2),'인정 시간 열 넘침 '+width);
        if (name==='journal-typing' && width<700) {
          const button=await $('#deskJournalMemoSubmitBtn').boundingBox(),area=await $(editor).boundingBox();
          const types=await $('#deskMemoTypeChips').boundingBox();
          assert(button.y>=area.y+area.height-1 && button.y+button.height<=types.y && button.x+button.width<=width,'입력창 아래 저장 버튼 '+width);
        }
        if (width===390||width===1440) await shot(name+'-'+width);
      }
    }
    await journal(p,ui);
    await $(editor).fill('안내 전화 완료. 모의고사 일정 변경 사항을 다음 근무자에게 전달합니다.');
    await view('journal-typing','[data-desk-panel=dailyJournal]',editor);
    await $(editor).fill('');
    await payroll(p,ui);
    await view('teacher-live','#moduleTeacher','#payrollFinalizeBtn');
    await $('#payrollStaffSelect').selectOption({label:'예시보조'});
    await $('#psWage').fill('14000');
    await view('staff-live','#moduleTeacher','#psWage');
    await view('staff-table','#staffPayrollPanel','.ps-edit-table [data-paid]');
    await p.evaluate(()=>clearPayrollUnlock_());
    const {start,pay}=await tuition(p);
    await start();
    await $('#tuitionPaymentAmount').fill('50000.50');await pay();
    await view('payment-issue','#tuitionPaymentModal','#tuitionPaymentAmount');
    if(process.env.PORTAL_QA_DIR)fs.writeFileSync(path.join(process.env.PORTAL_QA_DIR,'operational-layout.json'),JSON.stringify(report,null,2));
    assert.deepEqual(Object.keys(report).filter(k=>Math.max(...report[k].over)>2||report[k].unlabeled.length||report[k].clipped.length),[]);
  });
}

async function attendanceCases(browser){
  await simulate(browser,'attendance across months, failed reload, duplicate taps, correction request and approval',async(p,ui)=>{
    const {createDeskHandlers}=await import('../services/desk-api/src/desk/handlers.js');
    let now='2026-12-20T04:30:00.000Z';
    const server=createDeskHandlers({store:memory(),now:()=>now});
    const actor={role:'ADMIN',name:'김하늘',uid:'qa0'};
    const calls=[];
    await p.exposeFunction('attendanceCall',(name,payload)=>{
      calls.push([name,payload]);return server[name](payload,actor);
    });
    const month=()=>server.getDeskAttendanceMonthData({monthKey:'2026-12'},actor);
    await p.evaluate(async()=>{
      window.ensureDeskAttendanceMonthLoaded_=qa.attendance;
      routeQA(async(name,payload)=>{
        if (!name.includes('DeskAttendance'))return;
        if (name==='getDeskAttendanceMonthData' && window.noRead)throw Error('연결 확인');
        if (name==='getDeskAttendanceMonthData' && payload.monthKey==='2026-11')await window.lateNovember.promise;
        if (name==='saveDeskAttendancePunch' && window.pausePunch)await pausePunch.promise;
        if (name==='saveDeskAttendanceCorrectionRequest' && window.noWrite)throw Error('요청을 보내지 못했습니다.');
        return attendanceCall(name,payload);
      });
      await qa.attendance('2026-12',true);
    });
    const {$}=ui, clockIn=$('#deskClockInBtn'),clockOut=$('#deskClockOutBtn');
    assert(await clockIn.isEnabled());assert(await clockOut.isDisabled());
    await p.evaluate(()=>{window.pausePunch=qaHold();window.punch=saveDeskAttendancePunch_('clockIn');saveDeskAttendancePunch_('clockIn');});
    assert(await clockIn.isDisabled());assert(await clockOut.isDisabled());
    await p.evaluate(()=>{pausePunch.release();return punch});
    assert.equal(calls.filter(([method])=>method==='saveDeskAttendancePunch').length,1);
    assert(await clockOut.isEnabled());assert.match(await $('#deskAttendanceLoadError').innerText(),/13:30/);
    await p.evaluate(async()=>{
      window.lateNovember=qaHold();
      const before=qa.attendance('2026-11',true);
      await qa.attendance('2026-12',true);
      lateNovember.release();await before;
      await qa.attendance('2026-12');
    });
    assert(await clockIn.isDisabled());assert(await clockOut.isEnabled());
    await p.evaluate(()=>{window.noRead=true;return qa.attendance('2026-12',true)});
    assert(await clockOut.isDisabled());assert.match(await $('#deskAttendanceLoadError').innerText(),/조회 실패/);
    await p.evaluate(()=>{window.noRead=false});
    await $('#deskAttendanceRetry').click();
    await p.waitForFunction(()=>!deskClockOutBtnEl.disabled);
    now='2026-12-20T11:00:00.000Z';
    await clockOut.click();
    await p.waitForFunction(()=>deskAttendanceLoadErrorEl.textContent.includes('20:00'));
    await $('#openDeskAttendanceCorrectionBtn').click();
    const start=$('#deskAttendanceCorrectionClockIn'),end=$('#deskAttendanceCorrectionClockOut'), date=$('#deskAttendanceCorrectionDate');
    assert.equal(await start.inputValue(),'13:30');assert.equal(await end.inputValue(),'20:00');
    await date.fill('2026-12-19');assert.equal(await start.inputValue(),'');assert.equal(await end.inputValue(),'');
    await date.fill('2026-12-20');
    await $('#deskAttendanceCorrectionReason').fill('모의 근태 대조');
    await end.fill('12:00');
    await $('#deskAttendanceCorrectionForm [type=submit]').click();
    assert.match(await $('#deskAttendanceCorrectionStatus').innerText(),/늦은 시각/);
    assert.equal((await month()).requests.length,0);
    await end.fill('21:00');
    await p.evaluate(()=>{window.noWrite=true;return submitDeskAttendanceCorrection_()});
    assert.equal(await end.inputValue(),'21:00');
    assert.equal(await $('#deskAttendanceCorrectionReason').inputValue(),'모의 근태 대조');
    await ui.shot('attendance-correction');
    await p.evaluate(()=>{window.noWrite=false;return Promise.all([submitDeskAttendanceCorrection_(),submitDeskAttendanceCorrection_()])});
    const {requests}=await month();
    assert.equal(requests.length,1);
    await p.evaluate(async id=>{
      state.desk.view='attendance';state.desk.currentMonth='2026-12';
      renderDeskAttendanceAdmin_();
      await Promise.all([decideDeskAttendanceCorrection_(id,'APPROVED'),decideDeskAttendanceCorrection_(id,'APPROVED')]);
    },requests[0].id);
    assert.equal(calls.filter(([method])=>method==='saveDeskAttendanceCorrectionDecision').length,1);
    const summary=await month();
    assert.equal(summary.requests[0].status,'APPROVED');
    assert.equal(summary.records[0].clockOut,'2026-12-20T12:00:00.000Z');
    assert.equal(summary.audits.length,4);
    assert.equal(await $('#deskAttendanceRetry').isVisible(),false);
    assert.equal(ui.dialogs.length,0);
  });
}


async function reportingCases(browser){
  async function capture(p){
    await p.evaluate(()=>{
      window.reportCapture={images:[],texts:[],sources:[]};
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
        write:async items=>{
          const png=await items[0].getType('image/png');
          const bitmap=await createImageBitmap(png);
          const encoded=await new Promise((resolve,reject)=>{
            const reader=new FileReader();
            reader.onload=()=>resolve(reader.result.split(',')[1]);
            reader.onerror=()=>reject(reader.error);
            reader.readAsDataURL(png);
          });
          reportCapture.images.push({mime:png.type,w:bitmap.width,h:bitmap.height,encoded});
          bitmap.close();
        },
        writeText:async text=>reportCapture.texts.push(text)
      }});
      const render=window.html2canvas;
      window.html2canvas=(node,options)=>{
        reportCapture.sources.push(node.innerText);
        return render(node,options);
      };
    });
  }
  async function inspect(p,file){
    await p.waitForFunction(()=>reportCapture.images.length,null,{timeout:10000});
    const {images:[image],texts,sources}=await p.evaluate(()=>reportCapture);
    assert.equal(image.mime,'image/png');
    assert.ok(image.w>550&&image.h>160&&image.encoded.length>9000,JSON.stringify([image.w,image.h,image.encoded.length]));
    if(process.env.PORTAL_QA_DIR)fs.writeFileSync(path.join(process.env.PORTAL_QA_DIR,file+'.png'),Buffer.from(image.encoded,'base64'));
    return {texts,sources};
  }
  await simulate(browser,'report schedule PNG contains requested shifts and calendar event',async(p,ui)=>{
    await deskArea(p,'monthlySchedule');
    await capture(p);
    await p.evaluate(()=>{
      window.ensureDeskCalendarEventsLoaded_=async date=>{
        state.desk.calendarEventsByDate[date]={success:true,events:[{title:'모의 상담 일정',start:'2026-12-20T11:00:00+09:00',end:'2026-12-20T11:30:00+09:00'}]};
      };
    });
    const copy=ui.$('#deskCopySelectedDateImageBtn');
    await copy.click();
    const {sources:[source]}=await inspect(p,'schedule-report');
    for(const member of ['김하늘','이보라','강수빈','12월 20일','모의 상담 일정','09:30','22:30'])assert.ok(source.includes(member),source);
    await p.waitForFunction(()=>!deskCopySelectedDateImageBtnEl.disabled);
    await p.evaluate(()=>{Object.defineProperty(navigator,'clipboard',{configurable:true,value:{}})});
    await copy.click();
    assert.ok(await copy.isEnabled());
  });
  await simulate(browser,'report requests stop if breaks are unavailable or the worker changes while rendering',async(p,ui)=>{
    const {send,drain}=await journal(p,ui);
    await send('보고서 보호 확인');
    await drain();
    await capture(p);
    await p.evaluate(()=>{
      window.failReportRead=true;
      window.renderHold=qaHold();
      const original=window.runDeskCloudApi_,render=window.html2canvas;
      window.runDeskCloudApi_=async(name,payload)=>{
        if(name!=='getDeskBreakDay')return original(name,payload);
        if(failReportRead)throw Error('휴게 조회 실패');
        return {dateKey:payload.dateKey,success:true,workers:[],slots:[]};
      };
      window.html2canvas=async(node,options)=>{
        window.startedRender=true;
        await renderHold.promise;
        return render(node,options);
      };
    });
    await ui.$('#deskJournalReportShortcutBtn').click();
    const copy=ui.$('#deskJournalCopyImageBtn');
    await copy.click();
    await p.waitForFunction(()=>!deskJournalCopyImageBtnEl.disabled&&deskJournalCopyStatusEl.textContent.includes('휴게 조회 실패'));
    await p.evaluate(()=>{window.failReportRead=false});
    await copy.click();
    await p.waitForFunction(()=>window.startedRender);
    await p.evaluate(()=>{state.desk.daily.reportWorker='이보라';renderHold.release()});
    await p.waitForFunction(()=>!deskJournalCopyImageBtnEl.disabled&&deskJournalCopyStatusEl.textContent.includes('바뀌었습니다'));
    assert.deepEqual(await p.evaluate(()=>reportCapture.images),[]);
  });
  await simulate(browser,'report journal text and PNG include fresh break for selected worker only',async(p,ui)=>{
    const {send,drain}=await journal(p,ui);
    await send('안내 자료 전달');
    await drain();
    await capture(p);
    await p.evaluate(()=>{
      const original=window.runDeskCloudApi_;
      window.runDeskCloudApi_=async(name,payload)=>{
        if(name!=='getDeskBreakDay')return original(name,payload);
        const {dateKey}=payload;
        return {dateKey,success:true,workers:[{uid:'qa0',name:'김하늘'},{uid:'qa1',name:'이보라'}],
          slots:[{uid:'qa0',dateKey,start:750,end:780},{uid:'qa1',dateKey,start:870,end:880}]};
      };
    });
    await ui.$('#deskJournalReportShortcutBtn').click();
    await ui.$('#deskJournalReportCard').waitFor();
    await ui.$('#deskJournalCopyTextBtn').click();
    await p.waitForFunction(()=>reportCapture.texts.length);
    await ui.$('#deskJournalCopyImageBtn').click();
    const {texts:[text],sources:[source]}=await inspect(p,'journal-report');
    for(const content of [text,source]){
      for(const label of ['김하늘','안내 자료 전달','12:30','13:00','총 30분'])assert.ok(content.includes(label),content);
      assert.ok(!content.includes('14:30'),content);
    }
  });
}

async function journalCloudCases(browser){
  const drafts=async server=>(await server.getDeskJournalDrafts({},memoActor)).drafts;
  const synced=page=>page.waitForFunction(()=>DeskMemoDrafts.current(DeskMemoDrafts.composeScope())?.synced);
  const secondPC=async(ui,server)=>{
    const p=await ui.device();
    const api=await journal(p,{$:s=>p.locator(s)},server);
    return {p,api};
  };
  const history='[data-journal-history-open]';
  const remove='[data-desk-journal-memo-delete]';

  if (process.env.FIREBASE_DATABASE_EMULATOR_HOST && process.env.FIRESTORE_EMULATOR_HOST)
    await simulate(browser,'journal cloud authenticated HTTP transport between clean profiles through both emulators',async(p,ui)=>{
      for(const env of ['FIREBASE_DATABASE_EMULATOR_HOST','FIRESTORE_EMULATOR_HOST'])assert.match(process.env[env],/^127\.0\.0\.1:\d+$/);
      const fromApi=require('node:module').createRequire(path.resolve('services/desk-api/package.json'));
      const {initializeApp,deleteApp}=fromApi('firebase-admin/app');
      const {getDatabase}=fromApi('firebase-admin/database');
      const {getFirestore}=fromApi('firebase-admin/firestore');
      const request=fromApi('supertest');
      const {createDeskHandlers}=await import('../services/desk-api/src/desk/handlers.js');
      const {createDeskStore}=await import('../services/desk-api/src/desk/store.js');
      const {createIdempotencyExecutor}=await import('../services/desk-api/src/idempotency.js');
      const {createApp}=await import('../services/desk-api/src/app.js');
      const projectId='demo-journal-'+crypto.randomUUID().slice(0,8);
      const local=initializeApp({projectId,databaseURL:'https://'+projectId+'.firebaseio.com'},projectId);
      const server=createDeskHandlers({store:createDeskStore(getDatabase(local))});
      const app=createApp({
        config:{environment:'test',allowedOrigins:[origin]},payrollAccess:{verify:()=>false},
        verifyIdToken:async token=>{assert.equal(token,'test');return {uid:memoActor.uid}},
        loadAccount:async()=>({account:{...memoActor,status:'ACTIVE'},access:{apps:{deskPortal:true}}}),
        deskHandlers:server,runIdempotent:createIdempotencyExecutor(getFirestore(local))
      });
      const seen=new Set();
      async function connect(page){
        // Preserve the page's production request code and cross the local HTTP
        // boundary. The outer route still rejects every external request.
        await page.exposeFunction('journalHttp',async(url,options)=>{
          const dest=new URL(url),name=dest.pathname.split('/').at(-1);
          assert.equal(dest.origin,['getDeskDailyJournalData','saveDeskDailyJournalMemo','deleteDeskDailyJournalMemo','restoreDeskDailyJournalMemo'].includes(name)
            ?'https://slack-auto-1226---desk-portal-api-furtzykzmq-du.a.run.app':'https://journal-1224---desk-portal-api-furtzykzmq-du.a.run.app');
          assert.equal(options.method,'POST');
          if(!name.startsWith('get'))assert.ok(options.headers['x-idempotency-key']);
          seen.add(name);
          const res=await request(app).post(dest.pathname).set('origin',origin).set(options.headers).send(options.body);
          return {status:res.status,body:res.body};
        });
        await page.evaluate(async()=>{
          const mockFetch=window.fetch, mockServer=window.runServer;
          window.fetch=async(url,options)=>{
            if(!String(url).includes('/v1/desk/'))return mockFetch(url,options);
            const {method,headers,body}=options;
            const reply=await journalHttp(url,{method,headers,body});
            return Response.json(reply.body,{status:reply.status});
          };
          window.runDeskCloudApi_=qaTransport.cloud;
          window.runServer=(name,payload)=>/DeskJournalDraft|DeskDailyJournalMemo|DeskDailyJournalData/.test(name)
            ?qaTransport.runServer(name,payload):mockServer(name,payload);
          window.fetchDeskDailyJournalDataRemote_=qa.fetchJournal;
          await DeskMemoDrafts.refresh();
        });
        await page.locator(worker).first().click();
      }
      try{
        await connect(p);
        await ui.$(editor).fill('다른 PC에 이어 쓸 인계 사항');
        await synced(p);
        const b=await ui.device();
        await connect(b);
        assert.equal(await b.locator(editor).inputValue(),'다른 PC에 이어 쓸 인계 사항');
        await b.locator(editor).fill('인계한 수납 업무');
        await synced(b);
        await b.locator(editor).press('Enter');
        await b.waitForFunction(()=>!deskDailyMemoSaveActiveCount_&&!getDeskDailyPendingMemoWriteCount_());
        assert.equal((await drafts(server)).length,0);
        await p.evaluate(async()=>{await DeskMemoDrafts.refresh();await qa.loadJournal(state.desk.daily.dateKey,true)});
        assert.equal(await ui.$(editor).inputValue(),'');
        await ui.$(remove).first().click();
        await ui.$(remove).first().waitFor({state:'detached'});
        await b.locator(history).first().click();
        await b.locator('[data-history-restore]').first().click();
        await b.locator('#journalHistoryStatus').filter({hasText:'복구했습니다'}).waitFor();
        const rows=(await server.getDeskDailyJournalData({dateKey:day})).memos;
        assert.deepEqual(rows.map(m=>m.text),['인계한 수납 업무']);
        for(const name of ['getDeskJournalDrafts','saveDeskJournalDraft','saveDeskDailyJournalMemo','getDeskDailyJournalData',
          'deleteDeskDailyJournalMemo','getDeskDailyJournalMemoHistory','restoreDeskDailyJournalMemo'])assert.ok(seen.has(name),name);
      }finally{await deleteApp(local)}
    });

  await simulate(browser,'journal cloud resumes fields on another PC with empty storage, isolates worker tabs and publishes once',async(p,ui)=>{
    const {server,rows}=await journal(p,ui);
    await ui.$(editor).fill('상담 후 시간표 안내\n담당자 전달 예정');
    await ui.$('#deskJournalMemoDuration').fill('17');
    await ui.$('#deskJournalMemoHighlightWrap').click();
    await synced(p);
    const [one]=await drafts(server);
    assert.equal(one.values.duration,'17');
    assert.equal(one.values.highlight,true);
    assert.equal(one.scope.worker,'김하늘');
    assert.equal(await p.evaluate(()=>DeskJournalDraftStore.pending('qa0').items.length),0);
    assert.deepEqual(await rows(),[]);
    await ui.shot('draft-saved');
    const {p:b,api}=await secondPC(ui,server);
    assert.deepEqual(await b.evaluate(()=>Object.keys(localStorage).filter(k=>k.includes('journal_draft'))),[]);
    assert.equal(await b.locator(editor).inputValue(),one.values.text);
    assert.equal(await b.locator('#deskJournalMemoDuration').inputValue(),'17');
    assert.equal(await b.locator('#deskJournalMemoHighlight').isChecked(),true);
    await b.locator('[data-desk-journal-worker="이보라"]').first().click();
    assert.equal(await b.locator(editor).inputValue(),'');
    await b.locator(editor).fill('이보라 근무 내용');
    await synced(b);
    await b.locator(worker).first().click();
    await b.locator(editor).fill('상담 후 시간표 안내 완료');
    await synced(b);
    await p.evaluate(()=>DeskMemoDrafts.refresh());
    assert.equal(await ui.$(editor).inputValue(),'상담 후 시간표 안내 완료');
    await b.locator(editor).press('Enter');await api.drain();
    await p.evaluate(()=>DeskMemoDrafts.refresh());
    assert.equal(await ui.$(editor).inputValue(),'');
    assert.deepEqual((await drafts(server)).map(d=>d.scope.worker),['이보라']);
    assert.equal((await rows()).length,1);
    assert.equal((await rows())[0].durationMinutes,17);
    assert.equal((await rows())[0].highlight,true);
  });

  await simulate(browser,'journal cloud offline buffer, reconnect and slow server replies never regress the latest text',async(p,ui)=>{
    const {server}=await journal(p,ui);
    await p.evaluate(()=>window.offlineDraft=true);
    await ui.$(editor).fill('연결 끊김');
    await ui.$('#deskDraftStatus').filter({hasText:'대기'}).waitFor();
    assert.equal(await p.evaluate(()=>DeskJournalDraftStore.pending('qa0').items.length),1);
    await p.evaluate(()=>{window.offlineDraft=false;window.holdDraft=qaHold();dispatchEvent(new Event('online'));});
    await p.waitForFunction(()=>window.draftWrites?.length===1);
    await ui.$(editor).fill('기다리며 두 번째 줄 작성');
    await ui.$(editor).fill('마지막으로 남긴 상담 내용');
    await p.evaluate(()=>holdDraft.release());
    await synced(p);
    assert.deepEqual((await drafts(server)).map(d=>d.values.text),['마지막으로 남긴 상담 내용']);
    assert.equal(await p.evaluate(()=>DeskJournalDraftStore.pending('qa0').items.length),0);
    const {p:b}=await secondPC(ui,server);
    assert.equal(await b.locator(editor).inputValue(),'마지막으로 남긴 상담 내용');
  });

  await simulate(browser,'journal cloud reload with an offline draft migrates the unacknowledged local content',async(p,ui)=>{
    const {server}=await journal(p,ui);
    await p.evaluate(()=>window.offlineDraft=true);
    await ui.$(editor).fill('연결이 끊겼을 때 남긴 업무');
    await ui.$('#deskDraftStatus').filter({hasText:'대기'}).waitFor();
    assert.deepEqual(await drafts(server),[]);
    assert.equal(await p.evaluate(()=>DeskJournalDraftStore.pending('qa0').items.length),1);
    await ui.open();
    await ui.$(worker).first().click();
    await synced(p);
    assert.equal(await ui.$(editor).inputValue(),'연결이 끊겼을 때 남긴 업무');
    assert.deepEqual((await drafts(server)).map(d=>d.values.text),['연결이 끊겼을 때 남긴 업무']);
    assert.equal(await p.evaluate(()=>DeskJournalDraftStore.pending('qa0').items.length),0);
  });

  await simulate(browser,'journal cloud publishes during autosave and fences the late autosave on another PC',async(p,ui)=>{
    const {server,rows,drain}=await journal(p,ui);
    await p.evaluate(()=>window.holdDraft=qaHold());
    await ui.$(editor).fill('작성한 원문');
    await p.waitForFunction(()=>window.draftWrites?.length===1);
    await ui.$(editor).fill('등록할 최종본');
    await ui.$(editor).press('Enter');await drain();
    await p.evaluate(()=>holdDraft.release());
    await ui.$(editor).fill('다음 기록');
    await synced(p);
    assert.deepEqual((await rows()).map(m=>m.text),['등록할 최종본']);
    assert.deepEqual((await drafts(server)).map(d=>d.values.text),['다음 기록']);
    const {p:b}=await secondPC(ui,server);
    assert.equal(await b.locator(editor).inputValue(),'다음 기록');
  });

  await simulate(browser,'journal cloud concurrent PC edits keep both versions and allow choosing either',async(p,ui)=>{
    const {server,rows}=await journal(p,ui);
    await ui.$(editor).fill('공통 업무 인수인계');await synced(p);
    const {p:b}=await secondPC(ui,server);
    await b.evaluate(()=>window.holdDraft=qaHold());
    await b.locator(editor).fill('다른 PC에서 작성한 인수인계');
    await b.waitForFunction(()=>window.draftWrites?.length===1);
    await ui.$(editor).fill('첫 번째 PC의 상담 결과');await synced(p);
    await b.evaluate(()=>holdDraft.release());
    await synced(b);
    await p.evaluate(()=>DeskMemoDrafts.refresh());
    await ui.$('#deskJournalDrafts summary').click();
    await ui.$('#deskDraftList li').nth(1).waitFor();
    assert.equal((await drafts(server)).length,2);
    assert.equal((await rows()).length,0);
    await ui.shot('draft-conflict');
    await ui.$('#deskDraftList li').filter({hasText:'다른 PC에서'}).locator('[data-draft-action=resume]').click();
    assert.equal(await ui.$(editor).inputValue(),'다른 PC에서 작성한 인수인계');
  });

  await simulate(browser,'journal cloud legacy migration synchronizes only the authenticated author and keeps unknown data intact',async(p,ui)=>{
    const {server}=await journal(p,ui);
    await p.evaluate(async()=>{
      const base='desk_portal_journal_draft_v1/';
      const draft={scope:{author:'qa0',date:state.desk.daily.dateKey,worker:'김하늘',memoId:''},
        revision:'local-before-release',savedAt:Date.now(),values:{text:'이전 버전의 초안',category:'시설',mode:'record',duration:'24',manual:true,highlight:true}};
      localStorage.setItem(base+'qa0/local-before-release',JSON.stringify(draft));
      localStorage.setItem(base+'qa1/other',JSON.stringify({...draft,scope:{...draft.scope,author:'qa1'},revision:'other'}));
      localStorage.setItem(base+'qa0/invalid','{');
      DeskMemoDrafts.resetView();
      await DeskMemoDrafts.refresh();
    });
    await synced(p);
    assert.equal((await drafts(server)).length,1);
    assert.equal((await drafts(server))[0].values.text,'이전 버전의 초안');
    assert.deepEqual(await p.evaluate(()=>Object.keys(localStorage).filter(k=>k.includes('journal_draft')).map(k=>k.split('/').at(-1)).sort()),['invalid','other']);
    const {p:b}=await secondPC(ui,server);
    assert.equal(await b.locator(editor).inputValue(),'이전 버전의 초안');
    assert.equal(await b.locator('#deskJournalMemoDuration').inputValue(),'24');
    await b.evaluate(async()=>{
      state.firebaseUser={uid:'qa1'};
      state.cloudIdentity={uid:'qa1',name:'이보라',role:'ADMIN'};
      DeskMemoDrafts.resetView();await DeskMemoDrafts.refresh();
    });
    assert.equal(await b.locator(editor).inputValue(),'');
    assert.equal(await b.locator('#deskDraftList').textContent(),'');
  });

  await simulate(browser,'journal cloud resumes an edit on a clean PC and preserves time, type and duration until explicit publication',async(p,ui)=>{
    const {server,rows,send,drain}=await journal(p,ui);
    await send('출근 시 지시 사항');await drain();
    await ui.$('[data-desk-journal-memo-edit]').first().click();
    await ui.$('[data-desk-journal-memo-edit-input]').fill('교재 인수인계 완료');
    await ui.$('[data-desk-journal-memo-time]').fill('14:25');
    await ui.$('[data-desk-journal-memo-type]').selectOption('자료');
    await ui.$('[data-desk-journal-memo-duration]').fill('31');
    await p.waitForFunction(()=>DeskJournalDraftStore.list('qa0').items.some(d=>d.synced&&d.values.duration==='31'));
    assert.equal((await rows())[0].text,'출근 시 지시 사항');
    const {p:b,api}=await secondPC(ui,server);
    await b.evaluate(()=>qa.loadJournal(state.desk.daily.dateKey,true));
    await b.locator('[data-desk-journal-memo-edit]').first().click();
    assert.equal(await b.locator('[data-desk-journal-memo-edit-input]').inputValue(),'교재 인수인계 완료');
    assert.equal(await b.locator('[data-desk-journal-memo-time]').inputValue(),'14:25');
    assert.equal(await b.locator('[data-desk-journal-memo-duration]').inputValue(),'31');
    assert.equal(await b.locator('[data-desk-journal-memo-type]').inputValue(),'자료');
    await b.locator('[data-desk-journal-memo-save]').first().click();
    await api.drain();
    assert.equal((await rows()).length,1);
    assert.equal((await rows())[0].text,'교재 인수인계 완료');
    assert.equal((await rows())[0].durationMinutes,31);
    assert.deepEqual(await drafts(server),[]);
  });

  await simulate(browser,'journal cloud refreshes inactive worker draft and survives browser storage being full',async(p,ui)=>{
    const {server}=await journal(p,ui);
    await p.evaluate(()=>{
      const saved=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value){
        if(key.includes('journal_draft'))throw Error('storage full');
        return saved.call(this,key,value);
      };
    });
    await ui.$(editor).fill('업무 전 확인');await synced(p);
    assert.equal(await p.evaluate(()=>DeskJournalDraftStore.hasUnstored('qa0')),false);
    await ui.$('[data-desk-journal-worker="이보라"]').first().click();
    const {p:b}=await secondPC(ui,server);
    assert.equal(await b.locator(editor).inputValue(),'업무 전 확인');
    await b.locator(editor).fill('다른 기기에서 보완한 업무');await synced(b);
    await p.evaluate(()=>DeskMemoDrafts.refresh());
    await ui.$(worker).first().click();
    assert.equal(await ui.$(editor).inputValue(),'다른 기기에서 보완한 업무');
    await ui.$(editor).fill('');
    await ui.$('#deskDraftStatus').filter({hasText:'삭제했습니다'}).waitFor();
    assert.deepEqual(await drafts(server),[]);
    await b.evaluate(()=>DeskMemoDrafts.refresh());
    assert.equal(await b.locator(editor).inputValue(),'');
  });

  await simulate(browser,'journal cloud remote restore overrides the original deleting device marker but cannot duplicate the row',async(p,ui)=>{
    const {send,drain,server,rows}=await journal(p,ui);
    await send('삭제 후 복구할 내용');await drain();
    await ui.$(remove).first().click();
    await p.waitForFunction(()=>deletes.length>0&&!deskDailyDeletingMemos_.size);
    assert.equal((await rows()).length,0);
    const {p:b}=await secondPC(ui,server);
    await b.locator(history).first().click();
    await b.locator('[data-history-restore]').first().click();
    await b.locator('#journalHistoryStatus').filter({hasText:'복구했습니다'}).waitFor();
    await p.evaluate(()=>qa.loadJournal(state.desk.daily.dateKey,true));
    assert.equal(await ui.$('[data-desk-journal-memo-card]').count(),1);
    await ui.$('[data-desk-journal-memo-edit]').first().click();
    await ui.$('[data-desk-journal-memo-edit-input]').fill('복구 후 편집도 가능');
    await ui.$('[data-desk-journal-memo-save]').click();await drain();
    assert.deepEqual((await rows()).map(m=>m.text),['복구 후 편집도 가능']);
  });

  await simulate(browser,'journal cloud deleted and overwritten private drafts restore into independent copies',async(p,ui)=>{
    const {server,rows}=await journal(p,ui);
    await ui.$(editor).fill('상담 원문');await synced(p);
    await ui.$(editor).fill('고쳐 쓴 내용');await synced(p);
    await ui.$('#deskJournalDrafts summary').click();
    await ui.$('[data-draft-action=discard]').first().click();
    await ui.$('#deskDraftStatus').filter({hasText:'삭제했습니다'}).waitFor();
    assert.deepEqual(await drafts(server),[]);
    await ui.$(editor).fill('다음 업무 작성 중');await synced(p);
    await ui.$(history).first().click();
    await ui.$('[data-history-kind=draft]').click();
    await ui.$('#journalHistoryList li').nth(1).waitFor();
    await ui.shot('draft-history');
    await ui.$('#journalHistoryList li').filter({hasText:'상담 원문'}).locator('button').click();
    await ui.$('#journalHistory').waitFor({state:'hidden'});
    assert.equal(await ui.$(editor).inputValue(),'다음 업무 작성 중');
    await ui.$('#deskDraftList li').filter({hasText:'상담 원문'}).locator('[data-draft-action=resume]').click();
    assert.equal(await ui.$(editor).inputValue(),'상담 원문');
    assert.equal((await drafts(server)).length,2);
    assert.deepEqual(await rows(),[]);
  });

  await simulate(browser,'journal cloud deleting a stale copy cannot erase a newer PC draft, and deleted originals allow a new copy',async(p,ui)=>{
    const {server,send,drain,rows}=await journal(p,ui);
    await ui.$(editor).fill('복사한 메모');await synced(p);
    const {p:b}=await secondPC(ui,server);
    await ui.$('#deskJournalDrafts summary').click();
    await ui.$('[data-draft-action=discard]').waitFor();
    await b.locator(editor).fill('최신 메모');await synced(b);
    await ui.$('[data-draft-action=discard]').click();
    await p.waitForFunction(()=>document.getElementById('deskJournalMemoInput').value==='최신 메모');
    assert.deepEqual((await drafts(server)).map(d=>d.values.text),['최신 메모']);
    await send('원본 업무');await drain();
    await ui.$('[data-desk-journal-memo-edit]').first().click();
    await ui.$('[data-desk-journal-memo-edit-input]').fill('삭제된 원본에 이어 쓸 내용');
    await p.waitForFunction(()=>DeskJournalDraftStore.list('qa0').items.some(d=>d.synced&&d.scope.memoId));
    const [row]=await rows();
    await server.deleteDeskDailyJournalMemo({dateKey:day,id:row.id},memoActor);
    await p.evaluate(()=>qa.loadJournal(state.desk.daily.dateKey,true));
    await ui.$('[data-draft-action=copy]').first().click();
    await synced(p);
    assert.equal(await ui.$(editor).inputValue(),'삭제된 원본에 이어 쓸 내용');
    assert.equal((await drafts(server)).length,2);
    assert.equal((await rows()).length,0);
  });

  await simulate(browser,'journal cloud account switch ignores a pending write response and closes private history',async(p,ui)=>{
    const {server}=await journal(p,ui);
    await ui.$(editor).fill('개인 초안');await synced(p);
    await p.evaluate(()=>{window.holdDraft=qaHold()});
    await ui.$(editor).fill('개인 초안의 마지막 수정');
    await p.waitForFunction(()=>window.draftWrites?.length===2);
    await ui.$(history).first().click();
    await ui.$('[data-history-kind=draft]').click();
    await p.evaluate(async()=>{
      state.firebaseUser={uid:'qa1'};
      state.cloudIdentity={uid:'qa1',name:'이보라',role:'ADMIN'};
      DeskMemoDrafts.resetView();holdDraft.release();await DeskMemoDrafts.refresh();
    });
    await ui.$('#journalHistory').waitFor({state:'hidden'});
    assert.equal(await ui.$(editor).inputValue(),'');
    assert.equal(await ui.$('#journalHistoryList').textContent(),'');
    assert.equal(await ui.$('#deskDraftList').textContent(),'');
    assert.equal((await server.getDeskJournalDrafts({}, {uid:'qa1',name:'이보라',role:'ADMIN'})).drafts.length,0);
  });

  await simulate(browser,'journal cloud edit and delete restoration from the UI, phone layout and stale history protection',async(p,ui)=>{
    const {send,drain,edit,server,rows}=await journal(p,ui);
    await send('상담 전 교재 3권 준비');await drain();
    await edit('상담 후 교재 전달 완료');await drain();
    const [first]=await rows();
    await ui.$(history).first().click();
    await ui.$('[data-history-restore]').first().waitFor();
    await ui.shot('memo-history');
    await server.saveDeskDailyJournalMemo({dateKey:day,memo:{...first,text:'인계 완료 · 수납 확인 필요'}},memoActor);
    await ui.$('[data-history-restore]').first().click();
    await ui.$('#journalHistoryStatus').filter({hasText:'다른 창'}).waitFor();
    assert.equal((await rows())[0].text,'인계 완료 · 수납 확인 필요');
    await ui.$('#journalHistoryList li').filter({hasText:'상담 전 교재 3권 준비'}).locator('button').click();
    await ui.$('#journalHistoryStatus').filter({hasText:'복구했습니다'}).waitFor();
    await ui.$('#journalHistoryClose').click();
    assert.equal((await rows())[0].text,'상담 전 교재 3권 준비');
    await ui.$(remove).first().click();
    await p.waitForFunction(()=>deletes.length>0&&!deskDailyDeletingMemos_.size);
    assert.deepEqual(await rows(),[]);
    await ui.$(history).first().click();
    await ui.$('#journalHistoryAction').selectOption('delete');
    await ui.$('[data-history-restore]').first().waitFor();
    await p.setViewportSize({width:390,height:760});
    await ui.shot('memo-history-phone');
    assert.ok(await p.evaluate(()=>document.getElementById('journalHistory').scrollWidth<=document.getElementById('journalHistory').clientWidth+1));
    await ui.$('[data-history-restore]').first().click();
    await ui.$('#journalHistoryStatus').filter({hasText:'복구했습니다'}).waitFor();
    await ui.$('#journalHistoryClose').click();
    assert.equal((await rows()).length,1);
    assert.equal((await rows())[0].id,first.id);
    assert.equal(await p.evaluate(()=>getDeskDailyJournalMemos_(state.desk.daily.dateKey)[0].text),'상담 전 교재 3권 준비');
    await p.evaluate(()=>qa.loadJournal(state.desk.daily.dateKey,true));
    assert.equal(await p.evaluate(()=>getDeskDailyJournalMemos_(state.desk.daily.dateKey).length),1);
  });
}

async function run(browser){
  await slackJournalCases(browser);
  await journalCloudCases(browser);
  await payrollCases(browser);
  await receiptCases(browser);
  await handoffCases(browser);
  await scheduleAndHiringCases(browser);
  await responseCases(browser);
  await attendanceCases(browser);
  await reportingCases(browser);
  await shiftOps(browser);
  await plans(browser);
  await mobileViews(browser);
  await simulate(browser,'journal draft reload, worker isolation and IME',async(p,ui)=>{
    const {$,open,shot}=ui;
    const {server}=await journal(p,ui);
    await $(editor).fill('미완료 상담 기록');
    await $('#deskJournalMemoDuration').fill('17');
    await $('[data-desk-journal-worker="이보라"]').first().click();
    assert.equal(await $(editor).inputValue(),'');
    await $(worker).first().click();
    assert.equal(await $(editor).inputValue(),'미완료 상담 기록');
    await p.waitForFunction(()=>DeskMemoDrafts.current(DeskMemoDrafts.composeScope())?.synced);
    assert.equal((await server.getDeskJournalDrafts({},memoActor)).drafts[0].values.duration,'17');
    assert.equal(await p.evaluate(()=>DeskJournalDraftStore.pending('qa0').items.length),0);
    await open();
    await $(worker).first().click();
    await p.waitForFunction(()=>DeskMemoDrafts.current(DeskMemoDrafts.composeScope())?.synced);
    await $(editor).scrollIntoViewIfNeeded();
    await shot('journal-reload');
    assert.equal(await $(editor).inputValue(),'미완료 상담 기록');
    assert.equal(await $('#deskJournalMemoDuration').inputValue(),'17');
    await $(editor).dispatchEvent('keydown',{key:'Enter',keyCode:229,bubbles:true,cancelable:true});
    assert.equal(await $(editor).inputValue(),'미완료 상담 기록');
  });
  await simulate(browser,'journal slow read after server confirmation',async(p,ui)=>{
    const {send,drain,rows}=await journal(p,ui);
    await p.evaluate(()=>{
      window.delayed=qaHold();
      window.fetchDeskDailyJournalDataRemote_=()=>delayed.promise;
      window.reading=qa.loadJournal(state.desk.daily.dateKey,true);
    });
    await send('결제 확인 및 안내');await drain();
    assert.equal((await rows()).length,1);
    await p.evaluate(()=>{delayed.release({success:true,memos:[],tasks:[]});return reading});
    assert.equal(await p.evaluate(()=>getDeskDailyJournalMemos_(state.desk.daily.dateKey)[0]?.text),'결제 확인 및 안내');
  });
  await simulate(browser,'journal first load interrupted by a local write still reads coworkers and keeps confirmed rows on an incomplete response',async(p,ui)=>{
    const {send,drain,server}=await journal(p,ui);
    await server.saveDeskDailyJournalMemo({dateKey:day,memo:{dateKey:day,id:'earlier',worker:'김하늘',text:'먼저 저장한 안내'}}, memoActor);
    await p.evaluate(()=>{
      const day=state.desk.daily.dateKey;
      state.desk.daily.loadedDates[day]=false;
      window.delayed=qaHold();window.readCount=0;
      window.fetchDeskDailyJournalDataRemote_=k=>++window.readCount===1 ? delayed.promise : qa.fetchJournal(k);
      window.reading=qa.loadJournal(day,true);
    });
    await send('새로 작성한 업무');await drain();
    await p.evaluate(()=>{delayed.release({success:true,tasks:[],memos:[]});return reading});
    assert.equal(await p.evaluate(()=>window.readCount),2);
    await p.evaluate(async()=>{
      routeQA(async method=>method==='getDeskDailyJournalData'?{success:true,tasks:[]}:undefined);
      await qa.loadJournal(state.desk.daily.dateKey,true);
    });
    assert.deepEqual(await p.evaluate(()=>getDeskDailyJournalMemos_(state.desk.daily.dateKey).map(row=>row.text).sort()),
      ['먼저 저장한 안내','새로 작성한 업무']);
  });
  await simulate(browser,'journal a concurrent successful save does not hide a conflict warning',async(p,ui)=>{
    const {drain}=await journal(p,ui);
    await p.evaluate(()=>{
      window.holdOne=qaHold();
      routeQA(async(method,payload)=>{
        if(method!=='saveDeskDailyJournalMemo')return;
        if(payload.memo.text==='수정 보류')return {journalConflict:true,success:false,currentMemo:null};
        await holdOne.promise;return journalCall(method,payload);
      });
      for(const text of ['저장 성공','수정 보류']){
        deskJournalMemoInputEl.value=text;
        deskJournalMemoInputEl.dispatchEvent(new Event('input',{bubbles:true}));
        saveDeskDailyMemoFromForm_();
      }
    });
    await p.waitForFunction(()=>deskDailyMemoConflictCount_>0);
    await p.evaluate(()=>holdOne.release());await drain();
    assert.match(await ui.$('#deskJournalMemoSaveStatus').textContent(),/초안/);
    assert.match(await ui.$('#deskDraftList').textContent(),/수정 보류/);
  });

  await simulate(browser,'journal successive edits before acknowledgment',async(p,ui)=>{
    const {send,edit,drain,rows}=await journal(p,ui);
    await p.evaluate(()=>{window.holdWrite=qaHold()});
    await send('접수');await p.waitForFunction(()=>writes.length===1);
    await edit('확인 중');await edit('처리 완료');
    await p.evaluate(()=>holdWrite.release());await drain();
    assert.equal((await rows())[0].text,'처리 완료');
    assert.equal(await p.evaluate(()=>deskDailyMemoConflictCount_),0);
  });
  await simulate(browser,'operator change resets sensitive forms, discards a delayed list and retains the previous author draft',async(p,ui)=>{
    await journal(p,ui);
    await ui.$(editor).fill('퇴근 전 작성 중인 문구');
    await p.evaluate(()=>{
      state.desk.daily.taskLedger=[{id:'private'}];
      state.desk.messageTemplates.editorDirty=true;
      document.getElementById('deskTemplateMessageInput').value='저장 전 템플릿';
      document.getElementById('deskHrBulkResumeInput').value='지원자 원문';
      window.blockRead=qaHold();
      routeQA(async name=>{
        if (name==='getDeskRecruitingApplicantsData') {
          await blockRead.promise;
          return {success:true,applicants:[{id:'old',applicantName:'이전 조회'}]};
        }
      });
      window.oldLoad=ensureDeskRecruitingLoaded_(true);
      const incoming={uid:'qa1',name:'이보라',role:'ADMIN'};
      state.firebaseUser=incoming;state.cloudIdentity=incoming;
      resetDeskOperatorViews_();
      blockRead.release();
      return oldLoad;
    });
    assert.equal(await ui.$(editor).inputValue(),'');
    assert.equal(await ui.$('#deskTemplateMessageInput').inputValue(),'');
    assert.equal(await ui.$('#deskHrBulkResumeInput').inputValue(),'');
    assert.deepEqual(await p.evaluate(()=>[state.desk.recruiting.applicants.length,state.desk.daily.taskLedger.length,
      !!state.desk.messageTemplates.editorDirty,!!state.desk.messageTemplates.remoteLoaded]),[0,0,false,false]);
    await p.evaluate(()=>{prepareDeskTest();DeskMemoDrafts.resetView()});
    await ui.$(worker).first().click();
    assert.equal(await ui.$(editor).inputValue(),'퇴근 전 작성 중인 문구');
  });
  await simulate(browser,'journal author switch keeps private outbox',async(p,ui)=>{
    await journal(p,ui);
    await p.evaluate(()=>{
      deskJournalMemoInputEl.value='근무자별 전송 대기';
      saveDeskDailyMemoFromForm_();
      state.cloudIdentity={uid:'qa1',name:'이보라',role:'ADMIN'};
      state.firebaseUser.uid='qa1';
    });
    assert.equal(await p.evaluate(()=>getDeskDailyPendingMemoWriteCount_()),0);
    await p.evaluate(()=>waitForDeskDailyMemoSaveQueueDrained_());
    assert.equal(await p.evaluate(()=>writes.length),0);
    assert.equal(await p.evaluate(()=>Object.keys(DeskJournalOutbox.read().items).length),1);
  });
  await simulate(browser,'journal a deletion in a second tab recovers a waiting change without resurrecting the record',async(p,ui)=>{
    const {drain,rows}=await journal(p,ui);
    await p.evaluate(()=>{
      deskJournalMemoInputEl.value='다른 탭에서 원본이 삭제된 기록';
      saveDeskDailyMemoFromForm_();
      const [memo]=Object.values(DeskJournalOutbox.read().items);
      rememberDeskDailyDeletedMemo_(memo.dateKey,memo.id);
    });
    await drain();
    assert.equal((await rows()).length,0);
    assert.equal(await p.evaluate(()=>writes.length),0);
    await ui.$('#deskDraftList').filter({hasText:'원본 삭제'}).waitFor();
    assert.match(await ui.$('#deskDraftList').innerText(),/다른 탭에서 원본이 삭제된 기록/);
    await ui.$('[data-draft-action=resume]').first().click();
    assert.equal(await ui.$(editor).inputValue(),'다른 탭에서 원본이 삭제된 기록');
  });
  await simulate(browser,'journal failed deletion keeps the visible original',async(p,ui)=>{
    const {send,drain,rows}=await journal(p,ui);
    await send('완료 내역');await drain();
    await p.evaluate(()=>{window.offlineDelete=true});
    await ui.$('[data-desk-journal-memo-delete]').first().click();
    await p.waitForFunction(()=>deletes.length>0);
    assert.equal(await p.evaluate(()=>getDeskDailyJournalMemos_(state.desk.daily.dateKey).length),1);
    assert.equal((await rows()).length,1);
  });
  await simulate(browser,'journal concurrent delete protects newer server content',async(p,ui)=>{
    const {send,drain,rows,server}=await journal(p,ui);
    await send('전화');await drain();
    const first=(await rows())[0];
    await server.saveDeskDailyJournalMemo({dateKey:day,memo:{...first,text:'다른 근무자의 새 기록'}}, memoActor);
    await ui.$('[data-desk-journal-memo-delete]').first().click();
    await p.waitForFunction(()=>deletes.length>0);
    await p.waitForFunction(()=>!window.deskDailyDeletingMemos_?.size);
    assert.equal((await rows())[0]?.text,'다른 근무자의 새 기록');
    assert.equal(await p.evaluate(()=>getDeskDailyJournalMemos_(state.desk.daily.dateKey)[0]?.text),'다른 근무자의 새 기록');
  });
}
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {await run(browser)}finally{await browser.close()}
  if(fail.length)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});

async function slackJournalCases(browser) {
  const {createDeskHandlers}=await import('../services/desk-api/src/desk/handlers.js');
  const {WORKSPACE}=await import('../services/desk-api/src/desk/slack-journal-input.js');
  const staff=['김하늘','이보라','강수빈'].map((name,i)=>({name,uid:'qa'+i,role:'STAFF',status:'ACTIVE'}));
  const channels=['시설-점검','업무-공유','데스크-인계','운영지원'].map((name,i)=>({name,id:'C020000000'+i}));
  const mappings=staff.map(({uid},i)=>({uid,slackUserId:'U030000000'+i}));
  const admin={uid:'director',role:'ADMIN',name:'관리자'};
  const getServer=()=>createDeskHandlers({store:memory(),loadStaffDirectory:async()=>staff,
    now:()=>day+'T04:50:00.000Z'});
  const getSettings=api=>api.getDeskSlackJournalContext({},admin);
  const post={channelId:channels[0].id,slackUserId:mappings[0].slackUserId,kind:'done',category:'시설',
    summary:'4강의실 인터넷 및 프린터 작동 확인',ts:'1797734360.002500'};
  const issue={...post,kind:'issue',part:2,workerSlackId:post.slackUserId,summary:'복합기 벨트 교체 일정 확인',dueDate:'2026-12-22'};
  const hold={...post,kind:'issue',summary:'교재 추가 주문 수량 확인',category:'교재',ts:'1797734780.010020'};
  const unknown={...post,slackUserId:'U9999999999',ts:'1797735770.012235',summary:'서고 재고 점검 완료'};
  const other={...post,slackUserId:mappings[1].slackUserId,ts:'1797734200.000032',summary:'다른 근무자의 업무'};
  async function stage(api,items) {
    const input={dateKey:day,items};
    const preview=await api.previewDeskSlackJournal(input,admin);
    assert.ok(preview.success,preview.message);
    const result=await api.saveDeskSlackJournalDrafts({...input,previewDigest:preview.previewDigest},admin);
    assert.ok(result.success,result.message);
    return result.results;
  }
  async function prepare(p,ui,server,actor) {
    const api=await journal(p,ui,server);
    await p.evaluate(who=>{
      state.cloudIdentity=who;
      window.ensureDeskDailyJournalLoaded_=qa.loadJournal;
      state.firebaseUser={uid:who.uid,getIdToken:async()=>'test'};
      DeskSlackJournal.reset();
      DeskSlackJournal.sync();
    },actor);
    await p.locator('#slackJournalOpen').waitFor();
    return api;
  }
  const sj='#slackJournal';
  const ck='[data-field=choose]';
  const wait=p=>p.waitForFunction(()=>document.querySelector('#slackJournal[open][aria-busy=false]'));
  async function click(p,key) {
    await p.locator(sj+' [data-sj='+key+']').first().click();
    if(key!=='close') await wait(p);
  }
  async function open(p) {await p.locator(sj+'Open').click();await wait(p);}
  const fits=async p=>assert.deepEqual(await p.evaluate(()=>['slackJournal','slackJournalBody','slackJournalTabs','slackJournalFooter'].filter(id=>{
    const node=document.getElementById(id);
    return node.scrollWidth>node.clientWidth+1;
  })),[]);

  await simulate(browser,'slack admin explicitly selects channels, verifies staff and hands off unknown users without publishing',async(p,ui)=>{
    const server=getServer();
    assert.ok((await server.saveDeskSlackJournalDirectory({workspace:WORKSPACE,channels,mappings,expectedRevision:''},admin)).success);
    await prepare(p,ui,server,admin);
    await open(p);
    await click(p,'settings');
    const { $ }=ui;
    assert.equal(await $('[data-channel]:checked').count(),0);
    assert.equal(await $('#slackJournalEnabled').isChecked(),false);
    assert.equal(await $('[data-staff]').count(),3);
    for(let i=0;i<4;i++) await $('[data-channel]').nth(i).click();
    assert.equal(await $('[data-channel]:checked').count(),3);
    assert.match(await $('#slackJournalStatus').innerText(),/최대 3개/);
    await $('#slackJournalEnabled').check();
    assert.match(await $('#slackJournalBody').innerText(),/서버에서 매시간.*PC가 꺼져 있어도/);
    await ui.shot('slack-settings');
    await fits(p);
    await p.setViewportSize({width:390,height:760});
    await fits(p);
    await ui.shot('slack-settings-phone');
    await click(p,'save');
    assert.match(await $('#slackJournalStatus').innerText(),/저장 완료/);
    await fits(p);
    await p.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async v=>window.qaCopy=v}}));
    assert.match(await $('#slackJournalScan').innerText(),/매시간 서버 수집.*첫 수집 대기/);
    assert.equal(await $('[data-sj=request]').count(),0);
    const {scan}=await getSettings(server);
    for (const [i,{window}] of scan.channels.entries())
      assert.ok((await server.saveDeskSlackJournalScan({window,outcome:i===1?'access':'ok'},admin)).success);
    await click(p,'reload');
    assert.match(await $('#slackJournalScan').innerText(),/1개 채널 재시도/);
    await click(p,'settings');
    assert.match(await $('.sj-coverage').innerText(),/읽기 권한 확인 필요/);
    await fits(p);
    await ui.shot('slack-scan-phone');
    await p.getByText('자동 수집이 늦어질 때',{exact:true}).click();
    assert.match(await $('#slackJournalBody').innerText(),/90분.*클라우드 예약/);
    await click(p,'request');
    assert.match(await p.evaluate(()=>window.qaCopy),/2026-12-20.*관리자가 허용한.*초안만.*확정 등록이나 Slack 발송은 하지 마/);
    await click(p,'settings');
    assert.ok((await server.saveDeskSlackJournalScan({window:scan.channels[1].window,outcome:'ok'},admin)).success);
    await click(p,'reload');
    assert.match(await $('#slackJournalScan').innerText(),/까지 확인/);
    assert.deepEqual((await getSettings(server)).channels,channels.slice(0,3));
    assert.equal((await getSettings(server)).mappings.length,3);
    const otherPC=await ui.device();
    await prepare(otherPC,{$:s=>otherPC.locator(s)},server,admin);
    await open(otherPC);
    await click(otherPC,'settings');
    assert.equal(await otherPC.locator('[data-channel]:checked').count(),3);
    assert.ok(await otherPC.locator('#slackJournalEnabled').isChecked());
    await stage(server,[unknown,post]);
    await click(p,'reload');
    assert.equal(await $(ck).count(),0);
    await $('[data-tab=held]').click();
    await click(p,'assign');
    await $('.sj-assign select').selectOption('qa0');
    await click(p,'choose');
    assert.match(await $('#slackJournalStatus').innerText(),/담당자를 지정/);
    assert.equal((await server.getDeskSlackJournalReview({dateKey:day},staff[0])).items.length,2);
    assert.equal((await server.getDeskDailyJournalData({dateKey:day},staff[0])).memos.length,0);
    await click(p,'close');
  });

  await simulate(browser,'slack instant collection keeps edits, handles replies once and waits for worker approval',async(p,ui)=>{
    const {receiveEvent,verifiedPath}=await import('../services/desk-api/src/desk/slack-journal-events.js');
    const store=memory(), ms=Date.parse(day+'T04:50:00.000Z');
    const server=createDeskHandlers({store,loadStaffDirectory:async()=>staff,now:()=>new Date(ms).toISOString()});
    await server.saveDeskSlackJournalSettings({enabled:true,revision:'',channels:channels.slice(0,3),mappings},admin);
    await stage(server,[post]);
    await prepare(p,ui,server,staff[0]);
    await open(p);
    const { $ }=ui;
    assert.ok(await $('[data-sj=collect]').isDisabled());
    assert.match(await $('#slackJournalScan').innerText(),/즉시 수집 연결 대기/);
    await store.set(verifiedPath,new Date(ms).toISOString());
    await click(p,'reload');
    const holdNew=ts=>receiveEvent(store,{type:'event_callback',team_id:WORKSPACE,api_app_id:'A0D13KZSB5E',
      event:{type:'message',channel:channels[0].id,channel_type:'channel',user:mappings[0].slackUserId,
        ts:ms/1000+ts,thread_ts:post.ts,text:'복합기 점검 방문 예정입니다.'}},ms);
    await holdNew('.010233');
    await click(p,'collect');
    assert.equal(await $('[data-tab=held]').getAttribute('aria-pressed'),'true');
    assert.equal(await $(sj+' article .sj-new').count(),1);
    assert.match(await $('#slackJournalStatus').innerText(),/확인 필요 1건/);
    assert.equal(await $(sj+' article input:checked').count(),0);
    await ui.shot('slack-live-held');
    await $('[data-tab=ready]').click();
    await $(ck).check();
    await $(sj+' textarea').fill('검토 중인 입력 내용');
    await holdNew('.011233');
    await click(p,'collect');
    assert.equal(await $('[data-tab=ready]').getAttribute('aria-pressed'),'true');
    assert.match(await $('#slackJournalStatus').innerText(),/확인 필요 1건/);
    assert.equal(await $(sj+' textarea').first().inputValue(),'검토 중인 입력 내용');
    const event={type:'message',channel:channels[0].id,channel_type:'channel',user:mappings[0].slackUserId,
      ts:ms/1000+'.062233',thread_ts:'1797634360.003400',text:'교재 수령 완료'};
    const send=()=>receiveEvent(store,{type:'event_callback',team_id:WORKSPACE,api_app_id:'A0D13KZSB5E',event},ms);
    await send();
    await click(p,'collect');
    assert.match(await $('#slackJournalStatus').innerText(),/초안 1건/);
    assert.equal(await $(sj+' article').count(),2);
    assert.ok(await $(ck).first().isChecked());
    assert.equal(await $(sj+' textarea').first().inputValue(),'검토 중인 입력 내용');
    await fits(p);
    await ui.shot('slack-collect');
    await send();
    await p.setViewportSize({width:390,height:760});
    await click(p,'collect');
    assert.match(await $('#slackJournalStatus').innerText(),/이미 수집한 1건/);
    assert.equal(await $(sj+' article').count(),2);
    assert.equal((await server.getDeskDailyJournalData({dateKey:day},staff[0])).memos.length,0);
    await fits(p);
    await ui.shot('slack-collect-phone');
    await click(p,'collect');
    assert.match(await $('#slackJournalStatus').innerText(),/새로 추가할 업무가 없습니다/);
    await $('[data-field=all]').check();
    await click(p,'register');
    assert.equal((await server.getDeskDailyJournalData({dateKey:day},staff[0])).memos.length,2);
  });

  await simulate(browser,'slack worker selects a batch, resolves a held issue and links a thread without replacing manual writing',async(p,ui)=>{
    const server=getServer();
    assert.ok((await server.saveDeskSlackJournalSettings({enabled:true,revision:'',channels:channels.slice(0,3),mappings},admin)).success);
    const {send,drain}=await prepare(p,ui,server,staff[0]);
    const read=()=>server.getDeskDailyJournalData({dateKey:day},staff[0]);
    const { $ }=ui;
    await send('기존에 직접 쓴 인수인계 메모');
    await drain();
    const before=await read();
    assert.equal(before.memos.length,1);
    await stage(server,[post,issue,hold,unknown,other]);
    await open(p);
    assert.equal(await $(sj+' [data-sj=settings]:visible').count(),0);
    assert.equal(await $(sj+' article').count(),2);
    assert.doesNotMatch(await $(sj).innerText(),/다른 근무자의 업무|서고 재고/);
    await $('[data-field=all]').check();
    await $(sj+' article').filter({hasText:'4강의실'}).locator('textarea').fill('4강의실 인터넷 및 프린터 정상 작동 확인');
    await fits(p);
    await ui.shot('slack-review');
    await p.setViewportSize({width:390,height:760});
    await fits(p);
    await ui.shot('slack-review-phone');
    await click(p,'register');
    assert.match(await $('#slackJournalStatus').innerText(),/2건을 등록/);
    let data=await read();
    assert.equal(data.memos.length,2);
    assert.deepEqual(data.memos.find(m=>m.id===before.memos[0].id),before.memos[0]);
    assert.equal(data.tasks.length,1);
    assert.ok(data.memos.some(m=>m.text.includes('정상 작동') && m.slackReports?.length===1));
    assert.ok(data.tasks[0].slackReports[0].permalink.endsWith('p'+post.ts.replace('.','')));
    assert.equal((await stage(server,[post,issue])).filter(r=>r.status==='duplicate').length,2);
    await $('[data-tab=held]').click();
    assert.equal(await $('[data-field=all]').count(),0);
    await $(ck).check();
    await click(p,'register');
    assert.match(await $('#slackJournalStatus').innerText(),/기한/);
    await $('[data-field=dueDate]').fill('2026-12-23');
    await click(p,'register');
    assert.equal((await read()).tasks.length,2);
    await click(p,'close');
    await $('.desk-note-body .sj-source').first().waitFor();
    await stage(server,[{...post,kind:'update',threadTs:post.ts,ts:'1797736120.044239',summary:'출력물 품질 재확인'}]);
    await open(p);
    await $('[data-tab=held]').click();
    const link=$('[data-field=link]');
    const target=await link.locator('option').filter({hasText:'정상 작동'}).getAttribute('value');
    await link.selectOption(target);
    await $(ck).check();
    await click(p,'register');
    data=await read();
    assert.equal(data.memos.length,2);
    assert.equal(data.memos.find(m=>m.text.includes('정상 작동')).slackReports.length,2);
    await p.setViewportSize({width:1360,height:900});
    await $('[data-tab=past]').click();
    await ui.shot('slack-results');
    assert.equal(await $(sj+' article').count(),4);
    await click(p,'close');
    assert.equal(await $('.desk-note-body .sj-sources a').count(),2);
    assert.doesNotMatch(await $('.desk-note-body').allTextContents().then(v=>v.join(' ')),/칼리|대리 작성/);
  });
}
