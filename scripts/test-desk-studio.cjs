// Headless Chrome, entirely local. Run at repo root with Playwright, LUCIDE_PATH and CHART_PATH.
// Optional PORTAL_QA_DIR receives synthetic screenshots only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const docs = path.resolve('docs');
const origin = 'https://desk.test';
const day = '2026-12-20';
function fixtures() {
  const date = '2026-12-20';
  const staff = ['김하늘','이보라','강수빈'].map((name,i)=>({uid:'qa'+i,name}));
  const shifts = staff.map(({name},i)=>({date,worker:name,start:i?'13:30':'09:30',end:i?'22:30':'16:00',role:i?'오후 데스크':'오전 데스크'}));
  const templates = ['강의실 준비 점검','출결 확인 및 연락','교재 수량 확인','공용 공간 정리'].map((title,i)=>({
    title, id:'rt'+i, type:'운영', creator:staff[0], responsible:i===2?'':staff[0].uid, assistant:staff[1].uid,
    status:['done','doing','waiting','waiting'][i], active:true, grade:'SABC'[i], weekdays:[0,3,4]
  }));
  const routine = {success:true,canManage:true,templates,staff,schedule:shifts,day:{items:Object.fromEntries(templates.map(t=>[t.id,t]))}};
  window.fixedRemote=null;
  window.sharedRules=null;
  window.placements=[];
  window.officeSaves=[];
  window.runServer = window.runDeskCloudApi_ = async (method,payload)=>{
    if (/DeskBreak/.test(method) && window.testBreak) return window.testBreak(method,payload);
    if (method === 'getTuitionAssignees') {
      if (window.ownersOffline) throw Error('연결 실패');
      return { success:true, staff:staff.map((user,i) => ({...user,active:true,position:i?'사원':'대리'})),
        rows:['학생가','학생나','학생다'].map((studentName,i) => ({studentId:'p'+i,studentName,
          uids:[],revision:0,...window.owners?.['p'+i]})) };
    }
    if (method === 'saveTuitionAssignees') {
      window.owners ||= {};
      const {studentId,uids,revision} = payload;
      if (revision !== (window.owners[studentId]?.revision || 0)) return {success:false,stale:true,message:'담당자가 변경되었습니다.'};
      window.owners[studentId] = {uids,revision:revision+1};
      return {success:true,...window.owners[studentId]};
    }
    if(payload?.key==='fixedSchedule'){
      if(window.fixedOffline)throw new Error('연결 실패');
      if(method==='saveDeskPortalConfig'){
        if(payload.expectedRevision!==(window.fixedRemote?.revision??null))
          throw Object.assign(new Error('다른 PC에서 변경했습니다.'),{status:409});
        window.fixedRemote={...structuredClone(payload.value),revision:crypto.randomUUID(),seeded:!!payload.seeded,updatedBy:'담당자'};
      }
      return {success:true,value:structuredClone(window.fixedRemote)};
    }
    if(payload?.key==='staffingRules'){
      if(method==='saveDeskPortalConfig')window.sharedRules=structuredClone(payload.value);
      return {success:true,value:window.sharedRules};
    }
    if(method==='getDeskJournalDrafts')return {success:true,drafts:[]};
    if(method==='getDeskStaffDirectory')return {success:true,staff:[...staff,...['지원가','지원나','지원다'].map(name=>({name,status:'ACTIVE'}))]};
    if(method==='batchUpdateDeskScheduleEntries'){
      return {success:true,monthKey:payload.monthKey,entries:payload.entries,deletedIds:payload.deleteIds};
    }
    if(method==='saveDeskScheduleEntry'&&payload.recommendation){
      window.placements.push(structuredClone(payload));
      return {success:true,entry:payload.entry};
    }
    if (method==='saveDeskOffice') window.officeSaves.push(payload);
    return /Routine/.test(method) ? routine : {success:true,items:[],rows:[],data:{},workers:staff};
  };
  window.initializeDeskFirebaseAuth_ = async () => null;
  window.fetch = async input => {
    const url = new URL(input,location.href);
    if (url.pathname.endsWith('/office/stream')) {
      const data = {success:true,dateKey:url.searchParams.get('dateKey'),serverTime:new Date().toISOString(),previousPending:[],sharedSeats:['main-director','annex-4f'],maxTasks:20,
        people:staff.map((p,i)=>({...p,key:p.uid,shifts:[shifts[i]]})),workers:{qa0:{seat:'main-1',task:{id:'task1',text:'수납 내역 확인',progress:55,startedAt:'2026-12-20T01:00:00.000Z',startedBy:staff[0].name}},qa1:{seat:'annex-4f'}}};
      return new Response(new ReadableStream({start(c){
        window.officeSnapshot=()=>structuredClone(data);
        window.pushOffice=(update={})=>{
          Object.assign(data,update);
          c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(data)+'\n\n'));
        };
        window.pushOffice();
      }}));
    }
    const items=['겨울 특강 신청 기간','월말 수납 확인','교재 입고','방학 일정 조사'].map((title,i)=>({title, id:String(i+1).repeat(32),
      start:'2026-12-'+(18+i),end:'2026-12-'+(20+i),priority:'보통',status:'계획',category:'방학·특강',branch:'공통',schools:[],months:[],owners:[]}));
    return Response.json({success:true,items,staff,icons:[],options:{months:Array.from({length:12},(_,i)=>(i+1)+'월'),status:['계획'],category:['방학·특강'],priority:['보통'],branch:['공통'],role:['데스크'],repeat:['일회성','매월','매년']}});
  };
  window.prepareDeskTest = () => {
    Object.assign(state,{activeModule:'expense',cloudIdentity:{...staff[0],role:'ADMIN',staffPosition:'대리'},
      firebaseUser:{uid:staff[0].uid,getIdToken:async()=>'test'},cloudApiReady:true});
    entryGateEl.style.display='none';
    const d = state.desk;
    d.activeTab='dailyJournal';
    d.currentMonth=date.slice(0,7);
    d.loadedMonths[d.currentMonth]=true;
    d.selectedDateKey=date;
    d.scheduleItems=Array.from({length:14},(_,i)=>shifts.map(s=>normalizeDeskShift_({...s,date:'2026-12-'+(11+i)}))).flat();
    Object.assign(d.daily,{dateKey:date,carryoverDateKey:date,carryoverWorkerKey:'all',loadedDates:{[date]:true,[DESK_ROUTINE_TEMPLATE_KEY]:true}});
    d.supplies.loaded = d.recruiting.loaded = d.messageTemplates.remoteLoaded = true;
    d.recruiting.applicants = [{id:'r1',applicantName:'예시지원자',interviewDate:'2026-12-21',interviewTime:'13:30',
      status:'면접 진행',roleType:'강사',subject:'수학',platform:'채용'}].map(normalizeDeskRecruitingApplicant_);
    d.daily.tasks = ['겨울 특강 교재 입고 수량을 확인해 주세요.', '이번 주 시간표 안내', '분실물 보관 장소 변경'].map((title,i)=>({
      id:'notice'+i,dateKey:date,worker:DESK_SHARED_WORKER_NAME,title,note:'상세 공지 '+i,createdByName:staff[0].name
    }));
    // Background polls during pointer tests should see the same journal as the initial fixture.
    const mockNotices=structuredClone(d.daily.tasks);
    window.fetchDeskDailyJournalDataRemote_=async key=>({success:true,tasks:key===date?mockNotices:[],memos:[]});
    d.messageTemplates.tags=[{id:'t',label:'일정 안내',target:'학부모',icon:'calendar'}].map(normalizeDeskMessageTag_);
    d.messageTemplates.templates=[{id:'m',tagId:'t',target:'학부모',message:'{학생명} 학생의 수업 일정입니다.',title:'시간표 안내'}].map(normalizeDeskMessageTemplate_);
    d.supplies.data = normalizeDeskSuppliesSnapshot_({consumables:[]});
    window.loadTestAttendance = ensureDeskAttendanceMonthLoaded_;
    window.readDifficultyForQA = loadTuitionDifficulty_;
    for(const name of ['ensureDeskAttendanceMonthLoaded_','ensureDeskMemoTypesLoaded_','ensureDeskMemoTemplatesLoaded_',
      'ensureDeskDailyJournalLoaded_','ensureDeskMessageTemplatesRemoteLoaded_','ensureDeskResponseGuidesRemoteLoaded_',
      'ensureDeskResponseLogsRemoteLoaded_','loadTuitionDifficulty_','loadTuitionPreviousCard_','loadTuitionAccruals_','ensureTuitionLoaded','ensurePayrollLoaded_'])
      window[name] = async () => {};
    applyDeskIdentityUi_();
    renderModuleLayout();
    deskGlobalNoticeCopyEl.textContent='겨울 특강 교재 입고 수량을 확인해 주세요.';
    deskGlobalNoticeAuthorEl.textContent='기록 김하늘';
    deskGlobalClockEl.textContent='2026년 12월 20일 (일) · 13:50:00';
  };
  window.seedTuition = (monthName='26-12s') => {
    state.tuition.selectedMonth=monthName;
    state.tuition.loaded=true;
    const rows=['학생가','학생나','학생다'].map((studentName,i)=>({studentName,studentId:'p'+i,monthName,school:'예시중',grade:'중2',guideAmount:500000,collectedAmount:i*250000,outstandingAmount:500000-i*250000,status:['안내완료','일부완료','납부완료'][i]}));
    renderTuitionSummary({rows,monthAvailability:[{monthName,generated:true,hasData:true}]});
  };
  window.seedTeacher = () => {
    state.activeModule='teacher';
    state.selectedMonth='26-12';
    state.months=['26-11','26-12'];
    state.subjects=['국어','영어','수학','과학','사회'];
    state.teacherGroups=[{subject:'수학',teachers:['예시강사','다른강사']}];
    renderMonthOptions();
    renderSubjectOptions();
    renderTeacherOptions();
    renderModuleLayout();
    renderSummary({kpi:{recognizedHours:27,totalLessons:29,recognizedLessons:27,netSales:3000000,expectedPay:1200000},rows:[]});
  };
}
async function run(){
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const p = await browser.newPage({viewport:{width:1440,height:950},timezoneId:'Asia/Seoul',locale:'ko-KR'});
    p.setDefaultTimeout(4000);
    const errors=[];
    p.on('pageerror',e=>{errors.push(e.message);console.error(e.stack?.slice(0,400));});
    await p.clock.setFixedTime(new Date(day+'T13:50:00+09:00'));
    await p.route('**/*',r=>{
      const u=new URL(r.request().url());
      if(u.hostname==='unpkg.com')return r.fulfill({path:process.env.LUCIDE_PATH});
      if(u.pathname.endsWith('chart.umd.min.js'))return r.fulfill({path:process.env.CHART_PATH});
      if(u.origin!==origin)return r.abort();
      if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:fs.readFileSync('docs/index.html','utf8')
        .replace('<script src="./payment-link-parser.js', '<script>('+ fixtures.toString() +')()</script><script src="./payment-link-parser.js')});
      if(u.pathname==='/hub-start.mjs')return r.fulfill({contentType:'text/javascript',body:''});
      const file=path.resolve(docs,'.'+u.pathname);
      return file.startsWith(docs+path.sep)&&fs.existsSync(file)?r.fulfill({path:file}):r.fulfill({status:404});
    });
    await p.goto(origin);
    await p.evaluate(()=>prepareDeskTest());
    const $=s=>p.locator(s);
    const shot=async name=>{if(process.env.PORTAL_QA_DIR)await p.screenshot({path:path.join(process.env.PORTAL_QA_DIR,name+'.png'),animations:'disabled'});};
    const tabs=['dailyJournal','sCalendar','routines','responseCenter','monthlySchedule','supplies','recruiting','messageTemplates','tuition','teacher'];
    const nav=tab=>'[data-desk-tab="'+tab+'"],[data-module="'+tab+'"]';
    const widths = process.argv[2]?.split(',').map(Number)||[1440,1120,970,900,768,390,320];
    const overflows=[];
    for(const tab of tabs) {
      if(process.argv[3]&&!process.argv[3].split(',').includes(tab))continue;
      await p.setViewportSize({width:1440,height:950});
      if(tab==='teacher')await p.evaluate(()=>seedTeacher());
      else {
        if(tab==='sCalendar'&&await $('#deskFavoritesList').isHidden())await $('#deskFavoritesToggle').click();
        await $(nav(tab)).click();
      }
      if(tab==='tuition')await p.evaluate(()=>seedTuition());
      await $(nav(tab)).and($('[aria-current=page]')).waitFor();
      await p.evaluate(()=>window.scrollTo(0,0));
      for (const width of widths){
        await p.setViewportSize({width,height:width<700?844:950});
        await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
        const size=await p.evaluate(()=>{
          const main=document.querySelector('.main');
          const big=[...document.querySelectorAll('body *')].filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+4&&getComputedStyle(n).overflowX==='visible').map(e=>[e.id||e.className?.baseVal||e.className||e.tagName,e.scrollWidth-e.clientWidth]);
          return [document.documentElement.scrollWidth-innerWidth,main.scrollWidth-main.clientWidth,big.slice(-8)];
        });
        if(size[0]>1||size[1]>2)overflows.push([tab,width,...size]);
        if(tab==='teacher'){
          const clipped=await p.evaluate(()=>[...document.querySelectorAll('.payroll-kpi-strip :is(.label,.value,.meta)')]
            .filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.id||el.textContent));
          assert.deepEqual(clipped,[], '시수 정산 요약 잘림 '+width+': '+clipped.join(', '));
        }
        await shot(tab+width);
      }
      console.log(tab,'rendered');
    }
    assert.deepEqual(overflows,[]);
    await p.setViewportSize({width:1440,height:950});
    const shown = async (s,yes=true)=>$(s).first().waitFor({state:yes?'visible':'hidden'});
    const click = async s=>$(s).first().click();
    const selectTab=async name=>{
      if(['sCalendar','consultationCard'].includes(name)&&await $('#deskFavoritesList').isHidden())await click('#deskFavoritesToggle');
      await click(nav(name));
      await $(nav(name)).and($('[aria-current=page]')).waitFor({state:'attached'});
    };
    if(process.argv[3]==='cards'){
      const f=k=>$('.cc [data-field="'+k+'"]');
      const page=$('.cc iframe');
      const html=()=>page.evaluate(el=>el.contentDocument.documentElement.outerHTML);
      const stored={};
      async function capture(name) {
        const report=await page.evaluate(el=>{
          const doc=el.contentDocument,b=doc.body;
          return [b.scrollWidth-b.clientWidth,b.scrollHeight-b.clientHeight,Math.round(b.clientHeight-doc.querySelector('footer').getBoundingClientRect().bottom)];
        });
        assert.ok(report[0]<=1&&report[1]<=1&&report[2]>=20,'A4 bounds '+name+' '+report);
        assert.equal(await $('.cc-print').isDisabled(),false,await $('.cc-warning').textContent());
        stored[name]=await html();
        if(process.env.PORTAL_QA_DIR){
          await page.screenshot({path:path.join(process.env.PORTAL_QA_DIR,name+'.png')});
        }
      }
      await p.evaluate(()=>{
        window.cardReads=[];
        state.firebaseFirestore={collection(col){
          if(col!=='students')throw Error(col);
          let prefix,field;
          return {orderBy(k){field=k;return this},startAt(n){prefix=n;return this},endAt(){return this},limit(){return this},
            async get(){
              cardReads.push(prefix);
              const data=['가상학생','동명학생','동명학생','중지학생'].map((name,i)=>({name,school:'예시중'+i,grade:2,status:i===3?'PAUSED':'ACTIVE',
                motherContact:'0100000000'+i,firstAttendanceDate:'2026-09-12',subjects:['수학','과학']}));
              const docs=field==='name'?data.map((r,i)=>({id:String(i),data:()=>r})).filter(d=>d.data().name.startsWith(prefix)):[];
              return {docs,size:docs.length};
            }};
        }};
        window.fetch=async (url,opts)=>{
          const u=new URL(url,location.href);
          if(!u.pathname.includes('studentIntakeApi/v1/inquiries')||opts.headers.Authorization!=='Bearer test')throw Error('Unexpected request');
          const n=u.searchParams.get('query');
          cardReads.push(n);
          if(n==='권한없음')return new Response('',{status:403});
          if(n==='지연문의')await new Promise(r=>setTimeout(r,600));
          return Response.json(u.pathname.endsWith('/report')?{id:'q1',complete:true,fields:[{label:'수강 희망 과목',value:'영어'},{label:'특이사항',value:'입학 상담 예약'}]}:
            {inquiries:[{name:n,school:'예시고',grade:'고1',guardianPhone:'01000000000',id:'q1',channel:'홈페이지'}]});
        };
      });
      await shown('#deskFavoritesList',false);
      await selectTab('consultationCard');
      await shown('.cc-print:enabled');
      await f('name').fill('가상학생');
      await p.waitForFunction(()=>document.querySelector('[data-field="school"]').value==='예시중0');
      assert.equal(await f('guardian').inputValue(),'010-0000-0000');
      await shot('student-view');
      await $('.cc summary').nth(2).click();
      await f('notes').fill('수업 진도 확인\n<img src=x> 학습 목표 상담');
      await capture('student');
      assert.ok(stored.student.includes('&lt;img src=x&gt;'));
      await f('name').fill('동명학생');
      await shown('.cc-results button');
      assert.equal(await $('.cc-results button').count(),2);
      assert.equal(await f('notes').inputValue(),'');
      assert.equal(await f('guardian').inputValue(),'');
      await $('.cc-results button').last().click();
      assert.equal(await f('school').inputValue(),'예시중2');
      await f('name').fill('중지학생');
      await shown('.cc-message[data-tone=warn]');
      assert.equal(await f('school').inputValue(),'');
      await click('.cc [data-mode=inquiry]');
      await f('name').fill('가상문의');
      await shown('.cc-message[data-tone=ok]');
      assert.equal(await f('subject').inputValue(),'영어');
      assert.equal(await f('school').inputValue(),'예시고');
      await capture('inquiry');
      for(const width of widths){
        await p.setViewportSize({width,height:width<700?844:950});
        await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
        const overflow=await p.evaluate(()=>[document.documentElement,document.querySelector('.main'),document.querySelector('.cc-editor'),document.querySelector('.cc-stage')].map(el=>el.scrollWidth-el.clientWidth));
        assert.ok(overflow.every(delta=>delta<=2),'overflow at '+width+' '+overflow);
        await shot('inquiry-'+width);
      }
      await p.setViewportSize({width:1440,height:950});
      await f('name').fill('권한없음');
      await shown('.cc-message[data-tone=warn]');
      assert.match(await $('.cc-message').textContent(),/권한/);
      await f('name').fill('지연문의');
      await f('name').press('Enter');
      await p.waitForFunction(()=>cardReads.includes('지연문의'));
      await click('.cc-walk input');
      const reads=await p.evaluate(()=>cardReads.length);
      assert.ok(await $('.cc [data-field]').evaluateAll(els=>els.every(el=>(el.type==='checkbox'?!el.checked:!el.value)&&!el.disabled&&!el.readOnly)));
      await capture('walk');
      await f('registered').check();
      assert.equal(await page.evaluate(el=>el.contentDocument.querySelector('[data-register]').textContent),'✓');
      await f('registered').uncheck();
      await page.evaluate(el=>{el.contentWindow.print=()=>{window.cardPrint=true}});
      await click('.cc-print');
      assert.ok(await p.evaluate(()=>window.cardPrint));
      await f('name').fill('직접기입');
      await p.waitForTimeout(750);
      assert.equal(await p.evaluate(()=>cardReads.length),reads);
      assert.equal(await f('school').inputValue(),'');
      await $('.cc summary').nth(2).click();
      await f('notes').fill('상담 내용 '.repeat(400));
      assert.ok(await $('.cc-print').isDisabled());
      await f('notes').fill('직접 작성');
      assert.ok(await $('.cc-print').isEnabled());
      await click('.cc-walk input');
      assert.equal(await f('name').inputValue(),'지연문의');
      await click('.cc-walk input');
      assert.equal(await f('name').inputValue(),'직접기입');
      await p.evaluate(()=>DeskConsultation.reset());
      assert.equal(await page.count(),0);
      if(process.env.PORTAL_QA_DIR){
        for(const [type,body] of Object.entries(stored)){
          const url=origin+'/'+type+'.html';
          await p.route(url,r=>r.fulfill({contentType:'text/html',body}));
          await p.goto(url);
          await p.pdf({path:path.join(process.env.PORTAL_QA_DIR,type+'.pdf'),printBackground:true,preferCSSPageSize:true});
        }
      }
      assert.deepEqual(errors,[]);
      console.log('Consultation menu, lookups, editing, blank printing, privacy, A4 and responsive layout passed');
      return;
    }
    if(process.argv[3]==='roster'){
      await selectTab('monthlySchedule');
      await p.setViewportSize({width:1784,height:1050});
      await p.evaluate(()=>{
        const d=state.desk;
        const shifts=['이여름','강바다','문해솔','최윤서','신가람','오지우','홍이안'];
        const row=(date,n)=>normalizeDeskShift_({id:date+'-'+n,date,worker:shifts[n],
          start:['13:30','13:30','16:00','13:00','13:00','13:15','12:00'][n],
          end:['22:30','22:30','22:30','19:00','19:00','22:15','19:00'][n],
          role:['오후 데스크','오후 데스크','마감 담당','오전 데스크','운영 지원','오후 데스크','관리자'][n]});
        const dec=(day)=>'2026-12-'+String(day).padStart(2,'0');
        d.scheduleItems=Array.from({length:31},(_,i)=>(i>=27?[[5,0,2],[4,3,5,1,0],[5,1,0,2],[4,5,0]][i-27]:
          [i%7,(i+1)%7,(i+3)%7]).map(n=>row(dec(i+1),n))).flat();
        d.selectedDateKey=dec(31);
        const api=runServer;
        window.calls=[];
        runServer=async(method,payload)=>{
          if(method==='getDeskAttendanceMonthData')return {success:true,monthKey:payload.monthKey,requests:[],
            records:[{uid:'qa0',dateKey:dec(25),name:'김하늘',clockIn:'2026-12-25T03:10:00Z'},
              {uid:'qa1',dateKey:dec(25),name:'한예진',clockIn:'2026-12-25T01:10:00Z'},
              {uid:'qa2',dateKey:dec(24),name:'미출근',clockIn:''}]};
          return api(method,payload);
        };
        fetchDeskScheduleMonthRealtime_=async key=>{
          window.calls.push(key);
          if(window.calls.length===1)return new Promise(resolve=>window.failPreview=()=>resolve({success:false}));
          return {success:true,monthKey:key,entries:[row('2027-01-01',1),row('2027-01-01',3),row('2027-01-02',2)]};
        };
        renderDeskMonthlySchedule_();
      });
      const jan='article[data-desk-date="2027-01-01"]';
      const dec='article[data-desk-date="2026-12-31"]';
      await shown('.desk-edge-status');
      assert.equal(await $('.outside .desk-day-empty-state').count(),0);
      await p.evaluate(()=>window.failPreview());
      await click('[data-desk-retry-month="2027-01"]');
      await shown(jan+' .desk-shift-chip');
      assert.deepEqual(await p.evaluate(()=>window.calls),['2027-01','2027-01']);
      assert.match(await $(jan+' .desk-day-num').innerText(),/1\/1 \(금\)/);
      assert.equal(await $(jan+' .desk-shift-chip').count(),2);
      assert.equal(await $('#deskKpiShiftCount').innerText(),'96건');
      assert.equal(await $('.desk-calendar-week').count(),5);
      assert.match(await $('.desk-calendar-week:not(.collapsed) .desk-calendar-week-head-sub').innerText(),/12월 기준 · 일정 15건/);
      for(const width of [1784,1440,1120,970,768,390,320]){
        await p.setViewportSize({width,height:950});
        const overflow=await p.evaluate(()=>[...document.querySelectorAll('.desk-calendar-day,.desk-day-head,.desk-shift-time-detail,.desk-shift-chip')]
          .filter(e=>e.offsetWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.className,e.scrollWidth-e.clientWidth]));
        assert.deepEqual(overflow,[],width+' '+JSON.stringify(overflow));
        if(process.env.PORTAL_QA_DIR&&[1784,1440,390].includes(width)){
          await $('.desk-calendar-week:not(.collapsed)').screenshot({path:path.join(process.env.PORTAL_QA_DIR,'boundary-'+width+'.png')});
          await $('.sm-cards').screenshot({path:path.join(process.env.PORTAL_QA_DIR,'cards-'+width+'.png')});
        }
      }
      await p.setViewportSize({width:1784,height:950});
      await $('#deskWorkerSearch').fill('최윤서');
      await shown(jan+' .desk-shift-chip');
      assert.equal(await $(jan+' .desk-shift-chip').count(),1);
      await $('#deskWorkerSearch').fill('');
      await click(jan+' .desk-day-num');
      await shown(jan+'.selected');
      assert.equal(await $('#deskMonthInput').inputValue(),'2027-01');
      assert.equal(await $('#deskKpiShiftCount').innerText(),'3건');
      assert.equal(await $(dec+' .desk-shift-chip').count(),3);
      await click(dec+' .desk-day-num');
      await click('[data-desk-view="pattern"]');
      await shown('.sm-month-body table');
      assert.equal(await $('.sm-month-body button').count(),31);
      const list='.sm-month-body [value="31"]';
      assert.deepEqual(await $(list+' .sm-name-tag').allTextContents(),['신가람','오지우','이여름']);
      assert.equal(await $('.sm-matrix tbody .sm-name-tag').count(),7);
      const colors=await p.evaluate(()=>[...document.querySelectorAll('.sm-matrix tbody th .sm-name-tag')]
        .map(e=>[e.style.getPropertyValue('--color'),getDeskWorkerPalette_(e.textContent).accent]));
      assert(colors.every(([actual,wanted])=>actual===wanted));
      assert.equal(new Set(colors.map(([color])=>color)).size,7);
      await click('[data-sm=everyone]');
      assert.equal(await $('.sm-day[value="31"] .sm-name-tag').count(),3);
      await click('[data-sm=clear]');
      assert.equal(await $(list+' .sm-name-tag').count(),3);
      await p.evaluate(()=>{window.ensureDeskAttendanceMonthLoaded_=window.loadTestAttendance;});
      await click('[data-sm=actual][value="1"]');
      await shown('.sm-month-body table');
      assert.deepEqual(await $('.sm-month-body .sm-name-tag').allTextContents(),['한예진','김하늘']);
      await p.evaluate(()=>{state.cloudIdentity.role='STAFF'; renderDeskMonthlySchedule_();});
      assert.deepEqual(await $('.sm-month-body .sm-name-tag').allTextContents(),['김하늘']);
      await click('[data-sm=actual][value="0"]');
      await click(list);
      await shown(dec+'.selected');
      assert.deepEqual(errors,[]);
      console.log('PASS year boundary, retry, totals, filters, responsive shifts, roster, check-in access and day navigation');
      return;
    }
    if(process.argv[3]==='training'){
      await p.evaluate(()=>{
        const orig=window.fetch;
        const user={uid:'qa0',name:'김하늘',role:'STAFF',group:'staff'};
        const courses=[['child','아동학대 신고의무자 교육'],['harassment','직장 내 성희롱 예방교육'],['disability','직장 내 장애인 인식개선 교육'],['emergency','긴급복지지원 신고의무자 교육'],['abuse','장애인학대 및 장애인 대상 성범죄 신고의무자 교육']].map(([id,name])=>({id,name,mode:id==='harassment'?'internal':'online'}));
        const data=window.trainingQA={canEditInstructions:true,manager:false,user,workers:[user],courses,sessions:[],checks:[],
          businesses:[{id:'a',name:'테스트 1관',notice:'첫 번째 관',version:0},{id:'b',name:'테스트 2관',notice:'두 번째 관',version:0}],
          records:courses.map(({id},i)=>({workerUid:user.uid,workerName:user.name,courseId:id,status:['approved','missing','submitted','revision','missing'][i],applicability:'required',reviewNote:i===3?'과정명이 보이는 파일을 다시 올려 주세요.':''}))};
        Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>window.copied=t}});
        window.fetch=async(url,opts)=>{
          if(!String(url).includes('/v1/training/'))return orig(url,opts);
          if(String(url).endsWith('/reminders')){
            window.alertCalls.push({url,cache:opts.cache,token:opts.headers.Authorization});
            const payload=structuredClone(window.alertQA);
            if(window.holdAlert)await new Promise(resolve=>window.releaseAlert=resolve);
            return Response.json(payload);
          }
          if(!opts.body)return Response.json(data);
          const key=url.split('/').pop(),body=JSON.parse(opts.body);
          const row={...body,id:body.id||'created',version:body.version+1};
          data[key]=data[key].filter(r=>r.id!==row.id).concat(row);
          return Response.json(row);
        };
      });
      await p.evaluate(()=>{
        const q=window.trainingQA;
        window.alertCalls=[];
        window.alertQA={uid:q.user.uid,year:'2026',items:[
          {kind:'check',status:'retry',businessId:'b',name:'테스트 2관'},
          {kind:'check',status:'applied',businessId:'a',name:'확인 대기 기관'},
          ...q.courses.map(c=>({kind:'course',courseId:c.id,name:c.name,mode:c.mode,status:q.records.find(r=>r.courseId===c.id).status}))
        ]};
        window.loginFixture=()=>{
          showEntryGate();
          state.cloudIdentity={...q.user,apps:{deskPortal:true}};
          state.desk.activeTab='dailyJournal';
          enterDeskPortal_();
        };
        window.loginFixture();
        enterDeskPortal_();
      });
      const reminder='.tr-reminder[open]';
      await shown(reminder);
      assert.equal(await $(reminder).count(),1);
      assert.equal(await $('.tr-reminder-item').count(),2);
      assert.match(await $(reminder).innerText(),/테스트 2관/);
      assert.doesNotMatch(await $(reminder).innerText(),/아동학대 신고의무자|확인 대기 기관|인식개선|긴급복지|장애인학대|검수 대기/);
      const calls=await p.evaluate(()=>window.alertCalls);
      assert.equal(calls.length,1);assert.match(calls[0].url,/training\/2026\/reminders$/);
      assert.equal(calls[0].cache,'no-store');assert.equal(calls[0].token,'Bearer test');
      await $('.tr-reminder-item').filter({hasText:'성희롱'}).click();
      await shown('.tr-dialog');
      assert.equal(await $('[aria-controls=deskHrTrainingContent]').getAttribute('aria-pressed'),'true');
      assert.match(await $('.tr-course-guide').innerText(),/성희롱/);
      assert.match(await $('.tr-course-guide a').getAttribute('href'),/#harassment$/);
      await click('.tr-dialog [data-act=close]');
      await p.evaluate(()=>window.loginFixture());
      await $('.tr-reminder-item').filter({hasText:'테스트 2관'}).click();
      await shown('#trCheckDetails');
      assert.equal(await $('.tr-check [name=business]').inputValue(),'b');
      assert.match(await $('.tr-instructions').innerText(),/두 번째 관/);
      await p.evaluate(()=>{
        const q=window.alertQA;
        q.items.find(item=>item.courseId==='child').status='revision';
        q.items.find(item=>item.courseId==='disability').status='missing';
        q.items[0].name='테스트 2관';
        q.items[0].status='pending';
        window.loginFixture();
      });
      await shown(reminder);
      assert.equal(await $('.tr-reminder-item').count(),4);
      assert.match(await $(reminder).innerText(),/보완하기/);
      const courseLinks=await $('.tr-reminder-row a[target="_blank"]').evaluateAll(nodes=>nodes.map(a=>a.href));
      assert.equal(courseLinks.length,2);
      for(const url of courseLinks)assert.ok(url.startsWith('https://www.gseek.kr/')&&fs.readFileSync('docs/training-guide.html','utf8').includes(url));
      for(const width of widths){
        await p.setViewportSize({width,height:width<700?670:950});
        const overflow=await $(reminder).evaluate(d=>[d,...d.querySelectorAll('button,section')].some(el=>el.scrollWidth>el.clientWidth+1||el.getBoundingClientRect().right>innerWidth));
        assert.equal(overflow,false,'login reminder '+width);
        if([320,390,1440].includes(width))await shot('login-alert'+width);
      }
      await $('.tr-reminder-item').filter({hasText:'아동학대 신고의무자 교육'}).click();
      await shown('.tr-status:not(:empty)');
      assert.match(await $('.tr-status').innerText(),/처리 상태가 변경/);
      assert.equal(await $('.tr-dialog[open]').count(),0);
      await p.evaluate(()=>{
        window.trainingQA.records[2].status='missing';
        window.loginFixture();
      });
      await $('.tr-reminder-item').filter({hasText:'장애인 인식개선 교육'}).click();
      await shown('.tr-dialog');
      assert.match(await $('.tr-course-guide a').getAttribute('href'),/#disability$/);
      await click('.tr-dialog [data-act=close]');
      await p.evaluate(()=>{
        window.trainingQA.records[2].status='submitted';
        window.alertQA.items=[{kind:'check',status:'unassigned'}];
        window.loginFixture();
      });
      await click('.tr-reminder-item');
      await shown('.tr-check');
      await p.waitForFunction(()=>document.activeElement?.name==='business');
      assert.equal(await $('#trCheckDetails').isVisible(),false);
      await p.evaluate(()=>window.loginFixture());
      await shown(reminder);await p.keyboard.press('Escape');await shown(reminder,false);
      await p.evaluate(()=>enterDeskPortal_());
      assert.equal(await $(reminder).count(),0);
      await p.evaluate(()=>{
        window.alertQA.items=[];
        window.loginFixture();
      });
      await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.equal(await $(reminder).count(),0);
      await p.evaluate(()=>{
        window.alertQA.items=[{kind:'check',status:'pending',name:'이전 계정 기관',businessId:'a'}];
        window.holdAlert=true;
        window.loginFixture();
      });
      await p.waitForFunction(()=>!!window.releaseAlert);
      await p.evaluate(()=>{
        showEntryGate();
        window.releaseAlert();window.holdAlert=false;
        state.cloudIdentity.role='INSTRUCTOR';
        enterDeskPortal_();
      });
      await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.equal(await $(reminder).count(),0);
      await p.evaluate(()=>{state.cloudIdentity.role='STAFF';document.getElementById('deskWelcome')?.remove();});
      await p.setViewportSize({width:1440,height:950});
      console.log('PASS personal login alert, pending exclusions, duplicate entry, stale status, logout and direct navigation');
      await selectTab('recruiting');
      await click('[aria-controls=deskHrTrainingContent]');
      await shown('.tr-lesson');
      assert.equal(await $('.tr-lesson').count(),5);
      const priorityIds=['child','harassment','disability'];
      const lessonIds=sel=>$(sel).evaluateAll(els=>els.map(el=>el.dataset.course));
      assert.deepEqual(await lessonIds('.tr-priority [data-course]'),priorityIds);
      assert.match(await $('.tr-priority').innerText(),/사업주 또는 기관장에게 과태료/);
      assert.match(await $('.tr-progress-text').innerText(),/검수 완료 1\/3 · 진행 필요 1건 · 검수 대기 1건/);
      assert.deepEqual(await lessonIds('.tr-needs-action [data-course]'),['harassment']);
      assert.equal(await $('.tr-needs-action button').innerText(),'참여 안내');
      await click('[data-act=next-priority]');
      assert.equal(await p.evaluate(()=>document.activeElement.dataset.course),'harassment');
      await click('[data-act=request]');
      const copied=await p.evaluate(()=>window.copied);
      assert.match(copied,/경력조회|범죄전력 조회/);
      const first=copied.split('[우선 필수 교육 3종]')[1].split('[그 밖의 의무교육]')[0];
      for(const title of ['아동학대 신고의무자','성희롱 예방교육','장애인 인식개선'])assert.ok(first.includes(title));
      assert.doesNotMatch(first,/긴급복지|장애인학대 및/);
      assert.doesNotMatch(copied,/hub_nonce|김하늘/);
      const resize=async(width,selector)=>{
        await p.setViewportSize({width,height:width<700?860:1030});
        await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        const spill=await $(selector).evaluate(el=>[el,...el.querySelectorAll('button,.tr-lesson,.tr-check-tools,.tr-top-tools,.tr-dialog,.tr-record-layout,.tr-editor,article')].filter(e=>e.clientWidth&&(e.scrollWidth>e.clientWidth+2||e.getBoundingClientRect().right>innerWidth+2)).map(e=>[e.tagName,e.className,e.clientWidth,e.scrollWidth,e.getBoundingClientRect().right,innerWidth]));
        assert.deepEqual(spill,[],selector+' '+width+' '+JSON.stringify(spill));
      };
      const checkWidths=async(selector,name)=>{
        for(const w of widths){
          await resize(w,selector);
          if([1440,390,320].includes(w))await shot(name+w);
        }
        await resize(1440,selector);
      };
      await p.evaluate(()=>window.scrollTo(0,0));
      await checkWidths('#deskHrTrainingContent','hr-training');
      await resize(320,'#deskHrTrainingContent');
      await click('[data-act=next-priority]');
      await shot('priority320');
      await resize(1440,'#deskHrTrainingContent');
      await click('[data-act=guide]');
      assert.equal(await p.evaluate(()=>window.copied),origin+'/training-guide.html?year=2026');
      await click('[data-edit-record][data-course=child]');
      assert.equal(await $('.tr-course-guide a').getAttribute('href'),origin+'/training-guide.html?year=2026#child');
      await checkWidths('.tr-dialog','hr-lesson');
      await click('.tr-dialog [data-act=close]');
      await $('.tr-check [name=business]').selectOption('b');
      await click('[data-act=instructions]');
      assert.equal(await $('.tr-dialog textarea').inputValue(),'두 번째 관');
      await $('.tr-dialog textarea').fill('사업자 안내\n테스트 <img src=x>');
      await checkWidths('.tr-dialog','hr-edit');
      await click('.tr-dialog button[type=submit]');
      await click('.training-app [data-act=reload]');
      assert.equal(await $('.tr-check [name=business]').inputValue(),'b');
      assert.equal(await $('.tr-instructions img').count(),0);
      await click('[data-act=notice]');
      const notice=await p.evaluate(()=>window.copied);
      assert.match(notice,/사업자 안내/);assert.match(notice,/training.html\?year=2026&business=b#check/);
      assert.doesNotMatch(notice,/hub_nonce|첫 번째 관/);
      await click('[data-act=applied]');await click('.tr-dialog button[type=submit]');
      await shown('.tr-dialog',false);
      assert.equal(await $('.tr-check-state').innerText(),'수령 확인 중');
      await $('.tr-check [name=business]').selectOption('a');
      assert.equal(await $('.tr-check-state').innerText(),'신청 전');
      await click('[data-act=instructions]');await click('[data-act=new-business]');
      await $('.tr-dialog input').fill('신규 사업장');await $('.tr-dialog textarea').fill('별도 안내');
      await click('.tr-dialog button[type=submit]');await shown('.tr-dialog',false);assert.equal(await $('.tr-check [name=business]').inputValue(),'created');
      await p.evaluate(()=>{window.trainingQA.manager=true;window.trainingQA.workers.push({uid:'qa1',role:'STAFF',name:'가상조교',position:'조교'});});
      await click('.training-app [data-act=reload]');await click('[data-act=new-check]');
      await $('.tr-dialog [name=workerUid]').selectOption('qa1');
      assert.equal(await $('.tr-dialog [name=category]').inputValue(),'조교');
      await $('.tr-dialog [name=status]').selectOption('received');await click('.tr-dialog button[type=submit]');
      await shown('[data-check=qa1]');
      await checkWidths('#deskHrTrainingContent','hr-admin');
      await $('.tr-priority-summary').evaluate(el=>el.scrollIntoView({block:'start'}));
      await shot('priority-manager');
      assert.equal(await $('.tr-priority-light').count(),6);
      await click('[data-act=priority-filter]');
      assert.equal(await $('[name=statusFilter]').inputValue(),'priority');
      assert.equal(await $('.tr-course-light').count(),5);
      assert.equal(await $('.tr-course-light.approved,.tr-course-light:not(.tr-priority-light)').count(),0);
      await $('[name=workerFilter]').selectOption('qa0');
      assert.deepEqual(await lessonIds('.tr-course-light'),['harassment','disability']);
      assert.match(await $('.tr-priority-summary').innerText(),/검수 완료 1\/3/);
      await click('[data-act=priority-filter]');
      assert.equal(await $('[name=statusFilter]').inputValue(),'');
      await $('[name=workerFilter]').selectOption('');
      await click('[data-act=request]');
      const text=await p.evaluate(()=>window.copied);
      assert.match(text,/training-guide.html\?year=2026/);assert.match(text,/training.html\?year=2026/);
      await p.evaluate(()=>{window.trainingQA.manager=false;window.trainingQA.canEditInstructions=false;Object.defineProperty(navigator,'clipboard',{value:null});});
      await click('.training-app [data-act=reload]');await shown('[data-act=instructions]',false);
      assert.equal(await $('[data-act=instructions],[data-act=new-check]').count(),0);
      await click('[data-act=guide]');await shown('.tr-dialog textarea[readonly]');
      await p.evaluate(()=>{
        const q=window.trainingQA;
        q.workers=[q.user];
        q.records[0].applicability='exempt';
        q.records[1].status='revision';
        q.records[2].status='approved';
      });
      await click('.tr-dialog [data-act=close]');
      await click('.training-app [data-act=reload]');
      await p.waitForFunction(()=>document.querySelector('.tr-progress-text')?.textContent==='검수 완료 1/2 · 진행 필요 1건');
      assert.equal(await $('.tr-needs-action button').innerText(),'보완하기');
      await p.evaluate(()=>window.trainingQA.records[1].status='approved');
      await click('.training-app [data-act=reload]');
      await p.waitForFunction(()=>document.querySelector('.tr-progress-text')?.textContent==='검수 완료 2/2');
      assert.equal(await $('.tr-needs-action,[data-act=next-priority]').count(),0);
      const fixture=await p.evaluate(()=>window.trainingQA);
      await p.route('**/training.html*',route=>route.fulfill({contentType:'text/html',body:fs.readFileSync('docs/training.html','utf8')
        .replace(/<script src="https:.*?<\/script>/g,'')
        .replace('<script src="./training-login.js"></script>',`<script>document.querySelector('#trainingLogin').hidden=true;const el=document.getElementById('trainingRoot');el.hidden=false;window.fetch=async()=>Response.json(${JSON.stringify(fixture).replaceAll('<','\\u003c')});DeskTraining.mount(el,{getToken:async()=>'test'});</script>`)}));
      await p.goto(origin+'/training.html?year=2026&business=b#check');
      await shown('#trCheckDetails');
      assert.equal(await $('[name=business]').inputValue(),'b');
      await checkWidths('#trainingRoot','standalone');
      await p.goto(origin+'/training.html?year=2026#emergency');
      await shown('.tr-dialog');
      assert.match(await $('.tr-course-guide').innerText(),/긴급복지/);
      await p.goto(origin+'/training-guide.html?year=2026');
      assert.equal(await $('.course a').count(),4);
      assert.deepEqual(await $('#online article').evaluateAll(els=>els.map(el=>el.id)),['harassment','child','disability']);
      assert.equal(await $('#online details a[href*="law.go.kr"]').count(),3);
      assert.equal(await $('#other article').count(),2);
      await checkWidths('body','training-guide');
      for(const id of priorityIds){
        await p.goto(origin+'/training-guide.html?year=2026#'+id);
        await p.waitForFunction(id=>document.querySelector('#submitLink').hash==='#'+id,id);
        assert.equal(await $('#submitLink').getAttribute('href'),origin+'/training.html?year=2026#'+id);
      }
      await p.goto(origin+'/training-guide-2026.html');
      assert.match(await $('#notice-text').inputValue(),/우선 필수 교육 3종/);
      assert.match(await $('.priority-notice').innerText(),/미실시/);
      await p.goto(origin+'/training-guide.html?year=2026#emergency');
      assert.equal(await $('#submitLink').getAttribute('href'),origin+'/training.html?year=2026#emergency');
      await p.goto(origin+'/training-guide.html?year=2027');
      assert.equal(await $('.course a[href*="2026"]').count(),0);
      console.log('PASS training: rights, courses, company settings, progress, employee guide and mobile widths');
    }
    const checkFixed=async()=>{
      const cell='[data-desk-fixed-weekday="1"][data-desk-fixed-slot="slot_1000"]';
      const note='[data-desk-fixed-reason-weekday="1"][data-desk-fixed-reason-slot="slot_1000"]';
      const worker='[data-desk-fixed-worker-tab="김하늘"]';
      const openFixed=async()=>{
        await selectTab('monthlySchedule');
        await click('[data-desk-view="fixedSchedule"]');
        await p.waitForFunction(()=>!document.querySelector('.desk-fixed-schedule-layout').inert);
        await click(worker);
      };
      const restart=async (remote,legacy=null)=>{
        await p.goto(origin);
        await p.evaluate(({remote,legacy})=>{
          localStorage.clear();
          if(legacy) {
            localStorage.setItem(DESK_FIXED_SCHEDULE_STORAGE_KEY,JSON.stringify(legacy));
            localStorage.setItem(DESK_FIXED_SCHEDULE_HIDDEN_WORKERS_KEY,JSON.stringify(['숨긴이']));
          }
          prepareDeskTest();
          window.fixedRemote=remote;
        },{remote,legacy});
        await openFixed();
      };
      await restart(null);
      const seed=await p.evaluate(()=>window.fixedRemote);
      assert(seed.seeded && seed.entries.length);
      const old=[{worker:'김하늘',weekday:1,preset:'morning'}];
      await restart(seed,old);
      assert.equal(await $(cell).inputValue(),'regular');
      assert.deepEqual(await p.evaluate(()=>window.fixedRemote.hiddenWorkers),['숨긴이']);
      await $(cell).selectOption('consult');
      await $(note).fill('오전 상담');
      await click('[data-desk-fixed-worker-tab="이보라"]');
      await click(worker);
      assert.equal(await $(note).inputValue(),'오전 상담');
      await p.evaluate(()=>window.fixedOffline=true);
      await click('#deskSaveFixedScheduleBtn');
      assert.match(await $('#fixedStatus').innerText(),/저장 실패/);
      assert.equal(await $(note).inputValue(),'오전 상담');
      await p.evaluate(()=>window.fixedOffline=false);
      await click('#deskSaveFixedScheduleBtn');
      assert.match(await $('#fixedStatus').innerText(),/서버 저장 완료/);
      assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage.getItem(DESK_FIXED_SCHEDULE_STORAGE_KEY))),old);
      const remote=await p.evaluate(()=>window.fixedRemote);
      await restart(remote);
      assert.equal(await $(note).inputValue(),'오전 상담');
      assert.equal(await p.evaluate(()=>localStorage.getItem(DESK_FIXED_SCHEDULE_STORAGE_KEY)),null);
      await $(cell).selectOption('available');
      await p.evaluate(()=>{
        window.fixedRemote.revision='other';
        window.fixedRemote.entries.find(e=>e.slotKey==='slot_1000').status='unavailable';
        window.fixedRemote.entries.push({worker:'이보라',weekday:3,slotKey:'open_0930',status:'available'});
      });
      await click('#deskSaveFixedScheduleBtn');
      assert.match(await $('#fixedStatus').innerText(),/다른 PC/);
      assert.equal(await $(cell).inputValue(),'available');
      await click('#fixedReview');
      await shown('.fixed-compare');
      assert.equal(await $('.fixed-list input').count(),1);
      assert.equal(await $('.fixed-list input').isChecked(),false);
      await click('.fixed-list input');
      await click('.fixed-compare .sm-primary');
      await click('#deskSaveFixedScheduleBtn');
      assert(await p.evaluate(()=>window.fixedRemote.entries.some(e=>e.worker==='이보라')));
      assert.equal(await $(cell).inputValue(),'available');
      await restart(remote,[{worker:'김하늘',weekday:1,slotKey:'slot_1000',status:'available'}]);
      assert.equal(await $(cell).inputValue(),'consult');
      await click('#fixedReview');
      assert.equal(await $('.fixed-list input').isChecked(),false);
      await click('.fixed-list input');
      await click('.fixed-compare .sm-primary');
      await click('#deskSaveFixedScheduleBtn');
      assert.equal(await $(cell).inputValue(),'available');
      p.once('dialog',d=>d.accept());
      await click('#deskResetCurrentWorkerBtn');
      assert.equal(await p.evaluate(()=>window.fixedRemote.entries.length),0);
      await click('#fixedReload');
      assert.equal(await $(cell).inputValue(),'');
      p.once('dialog',d=>d.accept());
      await click('#deskDeleteFixedWorkerBtn');
      assert(await p.evaluate(()=>window.fixedRemote.hiddenWorkers.includes('김하늘')));
      await click('#fixedReload');
      assert.equal(await $(worker).count(),0);
      await shot('fixed-shared');
      await p.evaluate(()=>{
        const entries=['추가근무자','김하늘'].map(worker=>({worker,weekday:0,slotKey:'open_0930',status:'regular'}));
        window.fixedRemote={...window.fixedRemote,revision:'newest',entries};
        window.fixedOffline=true;
      });
      p.once('dialog',d=>d.accept());
      await click('#deskApplyFixedScheduleQuickBtn');
      assert.equal(await p.evaluate(()=>state.desk.scheduleItems.some(s=>s.worker==='추가근무자')),false);
      await p.evaluate(()=>window.fixedOffline=false);
      await click('#deskApplyFixedScheduleQuickBtn');
      await shown('[data-desk-view-panel=calendar]');
      assert.deepEqual(await p.evaluate(()=>state.desk.scheduleItems.filter(s=>s.note?.includes('고정 스케줄 불러오기'))
        .map(s=>[s.worker,s.date,s.start,s.end])),[['추가근무자','2026-12-20','09:30','10:00']]);
      console.log('PASS fresh fixed schedule applied to day, hidden worker excluded, no offline fallback');
      console.log('PASS legacy migration, presets, cross-PC save/reload, offline draft, conflict review, reset and hidden workers');
    };
    const checkOfficeMotion=async()=>{
      const seat='.mo-seat[data-seat-id="main-1"]';
      const live=seat+' [data-motion="calculate"]';
      const drag=seat+' [data-drag-worker]';
      const ready=()=>p.waitForFunction(()=>{
        const sprites=[...document.querySelectorAll('.mo-workstation use,.mo-hanging use,.mo-nook use')].filter(i=>i.getClientRects().length);
        return sprites.length>=7 && sprites.every(i=>i.getBBox().width>0);
      });
      await $(seat).scrollIntoViewIfNeeded();
      await ready();
      await shown(live+' .mo-tap');
      await shown('[data-motion="idle"] .mo-eyes');
      await shown('.mo-nook svg');
      assert.equal(await $(seat+' .mo-nook').count(),0);
      const state=expected=>p.waitForFunction(value=>{
        const animations=document.querySelector('.mo-scene').getAnimations({subtree:true});
        return animations.length>0 && animations.every(a=>a.playState===value);
      },expected);
      await state('running');
      await click('.mo-motion-control');
      await state('paused');
      const before=await $(drag).elementHandle();
      // Break slots are live annotations, not a new seat, task or progress update.
      await p.evaluate(()=>window.pushOffice({breakSlots:[
        {uid:'qa0',start:Date.now()-60000,end:Date.now()+600000},
        {uid:'qa0',start:Date.now()+600000,end:Date.now()+1800000}
      ]}));
      await shown(seat+'.on-break .mo-drink');
      await shown(seat+' .mo-tap',false);
      assert.match(await $(seat+' .mo-break-indicator').innerText(),/복귀 예정 14:20/);
      await state('paused');
      await click('.mo-motion-control');
      await state('running');
      const effects=await $(seat).evaluate(e=>e.getAnimations({subtree:true}).map(a=>a.animationName));
      assert(effects.includes('mo-sip')&&!effects.includes('mo-add'));
      await p.evaluate(()=>window.pushOffice({breakSlots:[]}));
      await shown(live+' .mo-tap');
      await shown(seat+' .mo-drink',false);
      assert(await before.evaluate(b=>b.isConnected));
      assert.equal(await $(seat+' .mo-progress').getAttribute('aria-valuenow'),'55');

      const original=await p.evaluate(()=>window.officeSnapshot());
      const cases=[
        ['전산 입력','type','mo-type-left'],['전화 응대','phone','mo-talk'],['자료 검토','read','mo-flip'],
        ['재고 정리','sort','mo-store'],['출결 확인','write','mo-jot'],['수납 내역','calculate','mo-add']
      ];
      await p.evaluate(cases=>{
        const seats=['main-1','main-2','main-3','main-director','main-classroom','annex-4f'];
        const people=cases.map((_,i)=>({uid:'qa'+i,key:'qa'+i,name:'테스트'+i}));
        const workers=Object.fromEntries(cases.map(([text],i)=>['qa'+i,{seat:seats[i],task:{id:'t'+i,text,progress:0}}]));
        window.pushOffice({people,workers});
      },cases);
      await shown('[data-motion="type"]');
      await ready();
      for(const [,motion,effect] of cases){
        const names=await $('[data-motion="'+motion+'"]').evaluate(g=>g.getAnimations({subtree:true}).map(a=>a.animationName));
        assert(names.includes(effect),motion+' must animate');
        assert(!names.includes('mo-sip'));
      }
      const handPoses=await $('.mo-left-hand').evaluate(g=>{
        const animation=g.getAnimations()[0],poses=new Set();
        animation.pause();
        for(let t=0;t<2800;t+=100){animation.currentTime=t;poses.add(getComputedStyle(g).translate);}
        return poses.size;
      });
      assert(handPoses>=2);
      await p.emulateMedia({reducedMotion:'reduce'});
      await shown('.mo-motion-control',false);
      assert.equal(await $('.mo-scene').evaluate(e=>e.getAnimations({subtree:true}).length),0);
      await shown('.mo-receiver');
      await p.evaluate(snapshot=>window.pushOffice(snapshot),original);
      await shown(live);
      await p.emulateMedia({reducedMotion:'no-preference'});
      await state('running');
      assert.equal(await p.evaluate(()=>window.officeSaves.length),0);
      console.log('PASS six seated activities, idle, break and return, manual pause, reduced motion, spare-space furniture');
    };
    const office=async()=>{
      await selectTab('dailyJournal');
      await shown('.mo-seat.working');
      assert.equal(await $('.mo-seat').count(),7);
      assert.equal(await $('.mo-room').count(),3);
      assert.equal(await $('.mo-station .mo-workstation').count(),7);
      await checkOfficeMotion();
      assert.equal(await $('.mo-progress[role=progressbar]').getAttribute('aria-valuenow'),'55');
      assert.equal(await $('.mo-main .mo-wall small').innerText(),'1명 배치');
      await click('.mo-seat .mo-progress-control');
      await click('.mo-dialog[open] [data-percent="75"]');
      assert.equal(await $('.mo-dialog[open] output').innerText(),'75%');
      await p.keyboard.press('Escape');
      const openDesk='.mo-seat[data-seat-id=main-2]';
      const desk=$(openDesk+' .mo-furniture');
      await desk.scrollIntoViewIfNeeded();
      const rect=await desk.boundingBox();
      await p.mouse.click(rect.x+rect.width/2,rect.y+rect.height/2);
      await shown('.mo-dialog[open] select[name=seat]');
      assert.equal(await $('.mo-dialog[open] select[name=seat]').inputValue(),'main-2');
      await $('.mo-dialog[open] select[name=seat]').selectOption('main-classroom');
      await shown('.mo-dialog[open] [name=classroom]');
      await click('.mo-dialog[open] [data-close]');
      await click('[data-my]');
      await shown('.mo-dialog[open] [name=presence]');
      assert.equal(await $('.mo-dialog[open] [name=text]').inputValue(),'수납 내역 확인');
      await $('.mo-dialog[open] [name=presence]').fill('서류 전달 중');
      assert.match(await $('.mo-status-preview').innerText(),/서류 전달 중/);
      await click('.mo-dialog[open] [data-new-task]');
      assert.equal(await $('.mo-dialog[open] [name=text]').inputValue(),'');
      await p.keyboard.press('Escape');
      await p.setViewportSize({width:320,height:770});
      for(const id of ['annex-4f','annex-2','main']){
        await click('[data-room-tab="'+id+'"]');
        assert.equal(await $('.mo-room:visible').count(),1);
        await shown('.mo-room[data-room="'+id+'"]');
        assert.equal(await $('[data-room-tab="'+id+'"]').getAttribute('aria-pressed'),'true');
      }
      await p.setViewportSize({width:1440,height:950});
      await click('[data-desk-journal-worker="김하늘"]');
      await shown('#deskSelfTaskComposer');
      await click('#deskSelfTaskComposer summary');
      await shown('#deskSelfTaskForm input[name=title]');
      await click('#deskSelfTaskComposer summary');
      await click('#journalNoticesTab');
      await shown('#journalNoticesPanel');
      await click('#journalTasksTab');
      await shown('#journalTasksPanel');
      await click('[data-desk-task-filter="진행 중"]');
      await shown('[data-desk-task-filter="진행 중"].active');
      await click('[data-desk-task-filter="전체"]');
      await p.waitForFunction(()=>getComputedStyle(document.querySelector('#journalTasksTab')).backgroundColor==='rgb(32, 44, 67)');
      assert.equal(await $('#deskMemoTypeChips button.active').evaluate(b=>getComputedStyle(b).backgroundColor),'rgb(35, 94, 232)');
      const src=$('.mo-drag-character[data-drag-worker="qa0"]');
      await src.scrollIntoViewIfNeeded();
      const [from,to]=await Promise.all([src.boundingBox(),desk.boundingBox()]);
      const pos=[from.x+from.width/2,from.y+from.height/2];
      await p.mouse.move(...pos);
      await p.mouse.down();
      await p.mouse.move(to.x+to.width/2,to.y+to.height/2,{steps:6});
      await shown(openDesk+'.mo-drop-target');
      await p.mouse.move(...pos,{steps:3});
      await p.mouse.up();
      await shown('.mo-drop-target',false);
      assert.equal(await $('.mo-seat[data-seat-id=main-1] [data-drag-worker=qa0]').count(),1);
      assert.equal(await p.evaluate(()=>window.officeSaves.length),0);
      await p.mouse.down();
      await p.mouse.move(to.x+to.width/2,to.y+to.height/2,{steps:5});
      await p.mouse.up();
      await p.waitForFunction(()=>window.officeSaves.length===1);
      const [move]=await p.evaluate(()=>window.officeSaves);
      assert.deepEqual([move.action,move.dateKey,move.workerKey,move.seat],['move',day,'qa0','main-2']);
      console.log('PASS pixel office, room switcher, seat and task dialogs, progress, cancelled drag, move request and journal controls');
    };
    const toolbar=async()=>{
      await selectTab('dailyJournal');
      await click('#deskSidebarToggle');
      assert.equal(await $('#deskSidebarToggle').getAttribute('aria-expanded'),'false');
      assert((await $('.sidebar').boundingBox()).width<100);
      await selectTab('monthlySchedule');
      await shot('sidebar');
      await selectTab('dailyJournal');
      await click('#deskSidebarToggle');
      const notices=()=>p.evaluate(()=>JSON.stringify(state.desk.daily.tasks));
      const before=await notices();
      await click('#deskGlobalNotice');
      await shown('#deskNoticeList');
      assert.equal(await $('.studio-notices article').count(),3);
      assert.match(await $('.studio-notices').innerText(),/상세 공지 0/);
      await shot('notices');
      await p.keyboard.press('Escape');
      await shown('#deskNoticeList',false);
      assert.equal(await notices(),before);
      await click('#openAccountSettingsBtn');
      await shown('#accountSettingsModal');
      await shot('account');
      await click('#closeAccountSettingsBtn');
      for(const button of ['#openSettingsBtn','#teacherModuleTab']){
        await click(button);
        await shown('#privGateModal');
        assert(await $('#privGateConfirmBtn').isDisabled());
        await shown('#moduleTeacher',false);
        await click('#privGateCancelBtn');
        await shown('#privGateModal',false);
      }
      await click('#deskLiveFeedToggleBtn');
      await shown('#deskLiveFeed.collapsed');
      await shot('foldFeed');
      await click('#deskLiveFeedToggleBtn');
      await click('#deskJournalDateInput');
      await shown('.desk-picker[open]');
      await click('.desk-picker [data-close]');
      await click('#deskJournalPrevDateBtn');
      assert.equal(await $('#deskJournalDateInput').inputValue(),'2026-12-19');
      await click('#deskJournalTodayBtn');
      assert.equal(await $('#deskJournalDateInput').inputValue(),day);
      await p.setViewportSize({width:390,height:844});
      await shown('#deskSidebarToggle',false);
      await click('#workspaceMenuToggle');
      await shown('#workspaceMenu.expanded');
      await shot('mobileMenu');
      await selectTab('sCalendar');
      await shown('#workspaceMenu',false);
      await click('#deskGlobalNotice');
      await shown('#deskNoticeList');
      await click('#deskNoticeList header button');
      await p.setViewportSize({width:1440,height:950});
      console.log('PASS sidebar, mobile menu, notices, account, PIN gates, live feed, journal dates');
    };
    const scheduleInsights=async()=>{
      await selectTab('monthlySchedule');
      await p.setViewportSize({width:1440,height:950});
      const controls=await p.evaluate(()=>{
        const pos=id=>document.getElementById(id).getBoundingClientRect();
        return ['deskWorkerFilter','deskWorkerSearch','deskToneFilter','deskRefreshSchedule','deskResetSchedule']
          .every(id=>pos(id).left>pos('deskFocusTodayBtn').right&&pos(id).right<pos('deskNewShiftBtn').left&&Math.abs(pos(id).y-pos('deskMonthInput').y)<2);
      });
      assert(controls);
      assert(await $('#deskMonthInput').evaluate(e=>parseInt(getComputedStyle(e).fontWeight)>=700));
      const snapshot=await p.evaluate(()=>JSON.stringify(state.desk.scheduleItems));
      await click('[data-desk-view="pattern"]');
      await shown('.sm-ring');
      assert.equal(await $('#deskKpiTogether').textContent(),'100%');
      await click('[data-sm="person"][value="김하늘"]');
      assert.equal(await $('#deskKpiTogether').textContent(),'19.2%');
      assert.equal(await $('.sm-grid .shared').count(),14);
      assert.equal(await $('.sm-track').count(),4);
      assert.equal(await $('.sm-roster [aria-pressed=true]').count(),3);
      assert.equal(await $('.sm-matrix button').count(),6);
      assert.deepEqual(await $('.sm-matrix button').allTextContents(),['100%','19.2%','100%','19.2%','19.2%','19.2%']);
      assert.equal(await $('.sm-track.both span').innerText(),'13:30–16:00');
      assert.equal(await $('.sm-ratio strong').innerText(),'35시간');
      assert(await $('.sm-ring').evaluate(e=>e.getAnimations({subtree:true}).some(a=>a.animationName==='sm-draw')));
      await p.waitForFunction(()=>document.querySelector('.sm-ring b')?.textContent==='19.2%');
      assert(await $('.sm-table-wrap').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await click('[data-sm=clear]');
      assert.equal(await $('.sm-ring').count(),0);
      await click('[data-sm=person][value="김하늘"]');
      assert.equal(await $('#deskKpiTogether').textContent(),'—');
      await click('[data-sm=everyone]');
      assert.equal(await $('.sm-track').count(),4);
      await click('[data-sm=pair][value="0-1"]');
      assert.equal(await $('.sm-track').count(),3);
      assert.equal(await $('#deskKpiTogether').textContent(),'100%');
      assert.equal(await $('.sm-matrix button[aria-pressed=true]').count(),2);
      await click('[data-sm=pair][value="2-0"]');
      assert.equal(await $('#deskKpiTogether').textContent(),'19.2%');
      await click('[data-sm="day"][value="14"]');
      assert.match(await $('.sm-time h4').innerText(),/14일/);
      await click('.sm-time .sm-open');
      await shown('[data-desk-day-select="2026-12-14"][aria-pressed=true]');
      await click('[data-desk-view="pattern"]');
      await $('#deskWorkerFilter').selectOption('김하늘');
      assert.equal(await $('[data-sm=person][value="김하늘"]').getAttribute('aria-pressed'),'true');
      assert.equal(await $('.sm-matrix button').count(),6);
      await click('[data-sm=everyone]');
      assert.equal(await $('.sm-track').count(),4);
      await $('#deskToneFilter').selectOption('unavailable');
      await shown('.sm-panel:visible .sm-empty');
      assert.equal(await $('#deskKpiTogether').textContent(),'—');
      await click('#deskResetSchedule');
      await p.emulateMedia({reducedMotion:'reduce'});
      await click('[data-sm="person"][value="김하늘"]');
      assert.equal(await $('.sm-ring b').textContent(),'19.2%');
      assert.equal(await $('.sm-ring').evaluate(e=>e.getAnimations({subtree:true}).length),0);
      await p.emulateMedia({reducedMotion:'no-preference'});
      await p.evaluate(()=>{
        const d=state.desk;
        window.beforeExtra=d.scheduleItems;
        d.scheduleItems=d.scheduleItems.concat(d.scheduleItems.filter(s=>s.worker==='김하늘').flatMap((s,i)=>
          [['한예진','10:00','18:30'],['차지호','09:00','15:00'],['서유진','17:00','21:00']]
            .filter((_,j)=>(i+j)%4).map(([worker,start,end])=>normalizeDeskShift_({worker,date:s.date,start,end,role:'운영 지원'}))));
        renderDeskMonthlySchedule_();
      });
      await click('[data-sm=everyone]');
      assert.equal(await $('.sm-matrix button').count(),30);
      assert.equal(await $('.sm-track').count(),7);
      assert.equal(await $('.sm-grid .shared').count(),0);
      assert.equal(await $('#deskKpiTogether').innerText(),'0%');
      await click('[data-sm=person][value="서유진"]');
      await click('[data-sm=person][value="차지호"]');
      await click('[data-sm=day][value="14"]');
      assert.equal(await $('.sm-grid .shared').count(),10);
      assert.equal(await $('.sm-track.both span').innerText(),'13:30–16:00');
      for(const width of [1440,390,320]){
        await p.setViewportSize({width,height:950});
        const area=$('[data-desk-view-panel=pattern]');
        assert(await area.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        if(width>=390)assert(await $('.sm-table-wrap').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        if(process.env.PORTAL_QA_DIR)await area.screenshot({path:path.join(process.env.PORTAL_QA_DIR,'multi-'+width+'.png'),animations:'disabled'});
      }
      await click('[data-sm=pair][value="0-5"]');
      assert.equal(await $('.sm-track').count(),3);
      await p.setViewportSize({width:1440,height:950});
      await click('[data-desk-view="staffing"]');
      await p.evaluate(()=>{
        const d=state.desk;
        d.scheduleItems=d.scheduleItems.map(s=>{
          const n=Number(s.date.slice(-2));
          if(s.worker==='강수빈'&&n%3===0)return {...s,start:'09:00',end:'16:00'};
          if(s.worker==='김하늘'&&n%4===0)return {...s,end:'11:45'};
          if(s.worker==='이보라'&&n%4===0)return {...s,start:'15:00'};
          if(s.worker==='차지호'&&n%3===1)return {...s,start:'09:30',end:'13:00'};
          return s;
        });
        renderDeskMonthlySchedule_();
      });
      await click('[data-sm=slot][value="11-9"]');
      for(const width of [1440,390,320]){
        await p.setViewportSize({width,height:950});
        const area=$('[data-desk-view-panel=staffing]');
        assert(await area.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
        if(width===1440)assert(await $('.sm-hour-scroll').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
        if(process.env.PORTAL_QA_DIR)await area.screenshot({path:path.join(process.env.PORTAL_QA_DIR,'heat-'+width+'.png'),animations:'disabled'});
      }
      await click('[data-sm=slot][value="12-21"]');
      await shown('.sm-hour-detail h4');
      assert.match(await $('.sm-hour-detail h4').innerText(),/21:00/);
      await p.setViewportSize({width:1440,height:950});
      await p.evaluate(()=>{state.desk.scheduleItems=window.beforeExtra;renderDeskMonthlySchedule_();});
      await click('[data-desk-view="ranking"]');
      await click('[data-sm=metric][value=count]');
      await click('[data-sm=weekday][value="0"]');
      assert.equal(await $('.sm-bar strong').first().innerText(),'2회');
      await click('[data-sm=metric][value=days]');
      assert.equal(await $('.sm-bar strong').first().innerText(),'2일');
      await click('[data-desk-view="staffing"]');
      assert.equal(await $('#deskKpiStaffing').textContent(),'14일');
      assert.equal(await $('.sm-hour-scroll tbody tr').count(),14);
      assert.equal(await $('.sm-deficit>strong').innerText(),'총 56시간');
      assert(await p.evaluate(()=>{
        const shared={scope:'daily',key:'staffingRules'};
        const api=deskMethodBase_('saveDeskPortalConfig',shared);
        return api.includes('staffing-1222---') && deskMethodBase_('getDeskPortalConfig',shared)===api &&
          deskMethodBase_('saveDeskScheduleEntry',{recommendation:{}}).includes('fixed-1222---') &&
          ['getDeskPortalConfig','saveDeskPortalConfig'].every(method=>deskMethodBase_(method,{...shared,key:'fixedSchedule'}).includes('fixed-1222---')) &&
          deskMethodBase_('saveDeskScheduleEntry',{}).includes('ops-1224---') &&
          deskMethodBase_('saveDeskPortalConfig',{scope:'daily',key:'memoTypes'})===DESK_CLOUD_API_BASE;
      }));
      await click('[data-sm=rules]');
      await click('.sm-dialog [data-add]');
      await $('.sm-rule-row [aria-label="시작"]').selectOption('600');
      await $('.sm-rule-row [aria-label="종료"]').selectOption('660');
      await $('.sm-rule-row input').fill('3');
      await click('.sm-dialog [data-add]');
      await $('.sm-rule-row').last().locator('select').first().selectOption('0');
      await click('.sm-dialog [data-save]');
      assert.match(await $('.sm-dialog [role=alert]').innerText(),/겹치는/);
      await $('.sm-rule-row').last().locator('select').first().selectOption('1');
      await $('.sm-rule-row').last().locator('input').fill('1');
      for(const width of [1440,390,320]){
        await p.setViewportSize({width,height:950});
        assert(await $('.sm-dialog').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
        if(process.env.PORTAL_QA_DIR)await $('.sm-dialog').screenshot({path:path.join(process.env.PORTAL_QA_DIR,'rules-'+width+'.png')});
      }
      await p.setViewportSize({width:1440,height:950});
      await click('.sm-dialog [data-save]');
      await shown('.sm-dialog',false);
      assert.equal(await p.evaluate(()=>window.sharedRules.rules.length),2);
      await p.evaluate(()=>DeskScheduleInsights.reloadRules());
      await click('[data-sm=slot][value="21-10"]');
      assert.match(await $('.sm-hour-detail li strong').first().innerText(),/1 \/ 3명/);
      await click('[data-sm=slot][value="22-10"]');
      assert.equal(await $('.sm-hour-detail [data-sm=recommend]').count(),0);
      await p.evaluate(()=>{
        window.savedFixed=state.desk.fixedScheduleEntries;
        state.desk.fixedScheduleEntries=[];
        window.fixedRemote={revision:'remote21',hiddenWorkers:[],entries:['지원가','지원나','지원다'].map((worker,i)=>({worker,weekday:1,status:i===2?'consult':'available',slotKey:'slot_1000'}))};
      });
      await click('[data-sm=slot][value="21-10"]');
      if(process.env.PORTAL_QA_DIR){
        await $('.sm-rules-note summary').click();
        await $('[data-desk-view-panel=staffing]').screenshot({path:path.join(process.env.PORTAL_QA_DIR,'configured.png'),animations:'disabled'});
      }
      await click('.sm-hour-detail [data-sm=recommend]');
      await shown('.sm-options button');
      assert.equal(await $('.sm-options button').count(),2);
      if(process.env.PORTAL_QA_DIR)await $('.sm-dialog').screenshot({path:path.join(process.env.PORTAL_QA_DIR,'recommend.png')});
      p.once('dialog',d=>d.dismiss());
      await click('.sm-options button');
      assert.equal(await p.evaluate(()=>window.placements.length),0);
      p.once('dialog',d=>d.accept());
      await click('.sm-options button');
      await shown('.sm-dialog',false);
      assert.equal(await p.evaluate(()=>window.placements.length),1);
      assert.deepEqual(await p.evaluate(()=>{
        const {entry,recommendation}=window.placements[0];
        return [entry.date,entry.start,entry.end,entry.worker,recommendation.day.length,recommendation.rules.rules.length,recommendation.fixedRevision];
      }),['2026-12-21','10:00','11:00','지원가',3,2,'remote21']);
      assert.equal(await $('[data-sm=slot][value="21-10"]').innerText(),'2');
      await click('.sm-hour-detail [data-sm=recommend]');
      await shown('.sm-options button');
      assert.equal(await $('.sm-options button').count(),1);
      await click('.sm-dialog [data-close]');
      await p.evaluate(async original=>{
        state.desk.scheduleItems=JSON.parse(original);
        state.desk.fixedScheduleEntries=window.savedFixed;
        window.sharedRules=null;
        await DeskScheduleInsights.reloadRules();
        renderDeskMonthlySchedule_();
      },snapshot);
      console.log('PASS shared weekday rules, overlap warning, refresh, recommendation, cancellation, placement and conflict exclusion');

      await click('[data-sm=slot][value="11-13"]');
      assert.equal(await $('[data-sm=slot][value="11-13"]').innerText(),'1–3');
      assert.deepEqual(await $('.sm-hour-detail li b').allInnerTexts(),['13:00–13:30','13:30–14:00']);
      assert.match(await $('.sm-hour-detail li').first().innerText(),/1명 부족/);
      assert.match(await $('.sm-coverage li>span').first().innerText(),/09:30–13:30/);
      await click('.sm-hour-detail [data-sm=open]');
      await shown('[data-desk-day-select="2026-12-11"][aria-pressed=true]');
      await click('[data-desk-view="staffing"]');
      await click('[data-sm=byWeekday][value="1"]');
      assert.equal(await $('.sm-hour-scroll tbody tr').count(),7);
      await click('[data-sm=slot][value="4-13"]');
      assert.equal(await $('.sm-hour-detail li').count(),4);
      await $('[data-sm=minimum]').selectOption('1');
      assert.equal(await $('#deskKpiStaffing').textContent(),'0일');
      await click('[data-sm=lowOnly]');
      await shown('.sm-staff-heat .sm-empty');
      await $('[data-sm=fixed]').selectOption('1');
      await $('[data-sm=from]').selectOption('480');
      await $('[data-sm=to]').selectOption('1380');
      assert.equal(await $('.sm-deficit>strong').innerText(),'총 28시간');
      assert.equal(await $('.sm-hour-scroll .sm-h-zero').count(),21);
      await click('[data-sm=lowOnly]');
      await $('[data-sm=fixed]').selectOption('0');
      await click('[data-sm=byWeekday][value="0"]');
      await $('[data-sm=minimum]').selectOption('4');
      assert.equal(await $('.sm-coverage li').count(),14);
      for(const width of [320,390,768,970,1240,1680]){
        await p.setViewportSize({width,height:920});
        for(const view of ['pattern','ranking','staffing']){
          await click('[data-desk-view="'+view+'"]');
          await shown('[data-desk-view-panel="'+view+'"]');
          const overflow=await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1 ||
            [...document.querySelectorAll('.sm-panel,.sm-cards,.sm-day,.desk-toolbar')].some(e=>e.offsetWidth&&e.scrollWidth>e.clientWidth+2));
          assert(!overflow,view+' overflow '+width);
        }
      }
      await click('#smHome');
      await click('#deskResetSchedule');
      assert.equal(await p.evaluate(()=>JSON.stringify(state.desk.scheduleItems)),snapshot);
      await p.evaluate(()=>{
        const d=state.desk;
        d.loadedMonths['2027-01']=true;
        window.oldFetchMonth=fetchDeskScheduleMonthRealtime_;
        fetchDeskScheduleMonthRealtime_=async key=>{
          window.testRefresh=key;
          return {success:true,entries:[{worker:'테스트',date:key+'-02',start:'10:15',end:'11:45'}]};
        };
      });
      await click('[data-desk-view="ranking"]');
      await click('#deskNextMonthBtn');
      await shown('.sm-panel:visible .sm-empty');
      await click('#deskRefreshSchedule');
      await shown('.sm-ranking');
      assert.equal(await p.evaluate(()=>window.testRefresh),'2027-01');
      assert.equal(await $('#deskKpiMonthlyHours').textContent(),'1시간 30분');
      await p.evaluate(()=>{fetchDeskScheduleMonthRealtime_=window.oldFetchMonth;});
      await click('#deskPrevMonthBtn');
      await click('#smHome');
      await p.setViewportSize({width:1440,height:950});
      console.log('PASS monthly toolbar, multi-worker selection, pair matrix, overlap and return to date, animation, rankings, hourly heatmap, thresholds, mobile, empty month and refresh');
    };
    const workflows=async()=>{
      await selectTab('sCalendar');
      for(const key of ['list','repeat','month']){
        await click('.sc-views [data-view="'+key+'"]');
        await shown('.sc-views [data-view="'+key+'"][aria-pressed=true]');
        await shown({month:'.sc-grid',repeat:'.sc-annual',list:'.sc-body .sc-record'}[key]);
      }
      await selectTab('routines');
      for(const key of ['board','library','today']){
        await click('.rd-tabs [data-tab="'+key+'"]');
        await shown('.rd-tabs [data-tab="'+key+'"][aria-pressed=true]');
      }
      await click('.rd-filters [data-filter=unassigned]');
      assert.equal(await $('.rd-task').count(),1);
      await selectTab('responseCenter');
      await click('[data-desk-response-situation="학생 시간표 확인"]');
      assert.equal(await $('#deskResponseSituationInput').inputValue(),'학생 시간표 확인');
      await click('#deskResponseResetBtn');
      assert.equal(await $('#deskResponseSituationInput').inputValue(),'');
      await selectTab('monthlySchedule');
      const count=()=>$('#deskKpiShiftCount').innerText();
      const total=await count();
      const month=await $('#deskMonthInput').inputValue();
      await $('#deskWorkerSearch').fill('이보라');
      assert.notEqual(await count(),total);
      await $('#deskToneFilter').selectOption('night');
      await click('#deskResetSchedule');
      assert.equal(await count(),total);
      assert.equal(await $('#deskWorkerSearch').inputValue(),'');
      assert.equal(await $('#deskToneFilter').inputValue(),'');
      assert.equal(await $('#deskMonthInput').inputValue(),month);
      for(const view of ['analytics','attendance','editor','fixedSchedule','calendar']){
        await click('[data-desk-view="'+view+'"]');
        await shown('[data-desk-view-panel="'+view+'"]');
        for(const width of [320,390,970,1440]){
          await p.setViewportSize({width,height:900});
          await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>r())));
          assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1), view+' overflow '+width);
          if(view==='calendar'){
            const times=await p.evaluate(()=>[...document.querySelectorAll('.desk-calendar-day .desk-shift-time-detail')]
              .filter(e=>e.clientWidth).map(e=>e.scrollWidth-e.clientWidth));
            assert(times.length && times.every(diff=>diff<=1), '근무 시각 잘림 '+width+' '+times);
          }
          if(width!==970)await shot(view+width);
        }
      }
      const unchangedReport=await $('#deskSelectedDateCard .desk-day-copy-frame').elementHandle();
      for(const key of ['variance','weekly','exceptions','hours','overview']){
        const sel='[data-desk-insight-tab="'+key+'"]';
        await click(sel);
        await shown(sel+'[aria-pressed=true] svg');
        assert.equal(await $('.desk-insight-tab[aria-pressed=true]').count(),1);
        assert.equal(await $(sel).evaluate(b=>getComputedStyle(b).backgroundColor),'rgb(32, 44, 67)');
        await shown('#deskInsightsList article');
        if(key==='hours'){
          await click('.desk-insight-worker-btn');
          await shown('.desk-insight-worker-btn[aria-expanded=true]');
          const worked=await $('.desk-mini-calendar-cell.worked').allInnerTexts();
          assert.deepEqual(worked,Array.from({length:14},(_,i)=>String(11+i)));
          for(const width of [320,390,768,1440]){
            await p.setViewportSize({width,height:900});
            assert(await $('.desk-insights').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'운영 포인트 너비 '+width);
          }
          await click('.desk-insight-worker-btn[aria-expanded=true]');
          await shown('.desk-mini-calendar',false);
        }
      }
      assert.equal(await $('.desk-insight-item:first-child .desk-insight-rank-list li').count(),3);
      assert(await unchangedReport.evaluate(el=>el.isConnected),'탭 전환 시 선택한 날짜의 보고서 유지');
      console.log('PASS monthly insights, worker calendar, responsive layout and toggles');
      await selectTab('supplies');
      await click('#supply-tab-purchase');
      await shown('#supply-panel-purchase');
      await click('#supply-tab-inventory');
      await shown('#supply-panel-inventory');
      await selectTab('recruiting');
      await $('#deskHrStatusFilter').selectOption('면접 진행');
      await $('#deskHrKeywordFilter').fill('예시');
      await click('#deskResetRecruiting');
      assert.equal(await $('#deskHrKeywordFilter').inputValue(),'');
      assert.equal(await $('#deskHrStatusFilter').inputValue(),'');
      await click('[data-desk-hr-date="2026-12-21"]');
      assert.match(await $('#deskHrSelectedDateList').innerText(),/예시지원자/);
      await click('[aria-controls=deskHrTrainingContent]');
      await shown('#deskHrRecruitingContent',false);
      await shown('#deskHrReloadBtn',false);
      await click('[aria-controls=deskHrRecruitingContent]');
      await shown('#deskHrReloadBtn');
      await selectTab('messageTemplates');
      await $('#templateStudentName').fill('테스트');
      assert.match(await $('#deskTemplatePreview').innerText(),/테스트 학생/);
      await $('#deskTemplateSearchInput').fill('검색결과없음');
      await shown('.desk-template-message-item',false);
      await click('[data-desk-template-target="강사"]');
      await click('#deskResetTemplates');
      assert.equal(await $('#deskTemplateSearchInput').inputValue(),'');
      assert.equal(await $('#templateStudentName').inputValue(),'테스트');
      await shown('[data-desk-template-target="전체"][aria-pressed=true]');
      await shown('.desk-template-message-item');
      console.log('PASS calendar, routines, response, schedule views and filters, supplies, recruitment, training, template preview and search');
      await selectTab('tuition');
      await p.evaluate(()=>seedTuition());
      await click('#recentGuideTab');
      await shown('#recentGuidePanel');
      await click('#recentPaymentTab');
      await shown('#recentPaymentPanel');
      await click('#openBusinessReceipts');
      await shown('#businessReceipts');
      await click('#businessReceipts [data-close]');
      await click('[data-pay-student]');
      await shown('#tuitionPaymentModal');
      await $('#tuitionPaymentModal').getByRole('button',{name:'반포2관',exact:true}).click();
      assert.equal(await $('#tuitionPaymentBusiness').inputValue(),'반포2관');
      await shot('payment');
      await click('#closeTuitionPaymentBtn');
      await shown('#tuitionPaymentModal',false);
      await p.evaluate(()=>seedTeacher());
      await click('#teacherSelectTrigger');
      await $('.payroll-picker-panel:visible input').fill('예시');
      assert.equal(await $('#teacherSelectChoices [role=option]').count(),1);
      await p.keyboard.press('Escape');
      await shown('#teacherSelectChoices',false);
      await selectTab('monthlySchedule');
      await p.evaluate(()=>{state.cloudIdentity.role='DESK';applyDeskIdentityUi_();renderModuleLayout();});
      for (const s of ['#teacherModuleTab','#openSettingsBtn','#deskNewShiftBtn','#deskCopyPrevDayBtn','[data-desk-view=editor]','[data-desk-view=attendance]'])await shown(s,false);
      await shown('#deskWorkerSearch');
      await shown('#deskResetSchedule');
      await click('[data-desk-view="staffing"]');
      assert.equal(await $('[data-sm=rules],[data-sm=recommend]').count(),0);
      console.log('PASS receipts, payment dialog, teacher picker and restricted staff access');
    };
    if(process.argv[3]==='office'){
      await selectTab('dailyJournal');
      await shown('.mo-seat.working');
      const {createOffice}=await import('../services/desk-api/src/desk/office.js');
      const staff=['김하늘','이보라','강수빈','송가람','권도연','이서연','류다현','홍성우']
        .map((name,i)=>({uid:'qa'+i,name,status:'ACTIVE'}));
      const records={'desk_portal/monthly_schedule/2026-12':{entries:staff.slice(0,7).map(s=>({
        worker:s.name,start:'09:30',end:'18:30',date:day
      }))}};
      const store={
        get:async key=>structuredClone(key.endsWith('/office')?records[key.slice(0,-7)]?.office:records[key]),
        transaction:async(key,fn)=>{records[key]=fn(structuredClone(records[key]||null));}
      };
      const server=createOffice({store,loadStaffDirectory:async()=>staff,now:()=>day+'T04:50:00.000Z'});
      const actor={...staff[0],role:'ADMIN'};
      const initial=await server.snapshot(day);
      let seq=0;
      async function seed(i,seat,text){
        const request={dateKey:day,operationId:'office-browser-seed-'+(++seq),workerKey:initial.people[i].key,version:0,seat,
          ...(text?{action:'start',text,progress:20}:{action:'seat'}),...(seat==='main-classroom'?{classroom:'301호'}:{})};
        assert((await server.mutate(request,actor)).success);
      }
      await seed(0,'main-1','진도 확인');
      await seed(1,'main-director','학부모 면담');
      await seed(2,'annex-4f','자료 정리');
      await seed(3,'annex-4f','인쇄 및 배부');
      await seed(4,'main-classroom','방학 수업 준비');
      await seed(5,'main-2','문의 접수');
      await seed(7,'main-director','입학 상담');
      assert.equal((await server.mutate({dateKey:day,action:'presence',text:'동료 전용 상태',workerKey:initial.people[1].key,
        operationId:'office-presence-private-01',version:1},actor)).success,true);
      const breaks=[{uid:'qa2',start:Date.parse(day+'T04:45:00Z'),end:Date.parse(day+'T05:20:00Z')}];
      const snap=async()=>({...await server.snapshot(day),breakSlots:breaks});
      await p.exposeFunction('officeTestSave',async payload=>{
        const result=await server.mutate(payload,actor);
        return {result,state:await snap()};
      });
      await p.evaluate(snapshot=>{
        window.pushOffice(snapshot);
        const old=window.runServer;
        window.runServer=async(method,payload)=>{
          if(method!=='saveDeskOffice')return old(method,payload);
          const {result,state}=await window.officeTestSave(payload);
          window.pushOffice(state);return result;
        };
        Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
          writeText:async text=>{if(window.rejectCopy)throw Error('blocked');window.testCopy=text;}
        }});
      },await snap());
      const seat=id=>'.mo-seat[data-seat-id="'+id+'"]';
      const own='.mo-seat[data-occupant="'+initial.people[0].key+'"]';
      const panel='.mo-dialog[open] ';
      const send=async action=>{await click(panel+'[data-action="'+action+'"]');await shown('.mo-dialog[open]',false);};
      const screen=async name=>{
        if(process.env.PORTAL_QA_DIR)await $('.mo-content').screenshot({path:path.join(process.env.PORTAL_QA_DIR,name+'.png'),animations:'disabled'});
      };
      await shown('.mo-shared');
      assert.equal(await $(seat('main-director')).count(),2);
      assert.equal(await $(seat('annex-4f')).count(),2);
      assert.equal(await $(seat('annex-4f')+'.on-break').count(),1);
      await click('.mo-join[data-seat="annex-4f"]');
      assert.equal(await $(panel+'[data-person]').inputValue(),initial.people[6].key);
      assert.equal(await $(panel+'select[name=seat]').inputValue(),'annex-4f');
      assert.equal(await $(panel+'option[value="main-2"]').isDisabled(),true);
      await click(panel+'[data-action=seat]');
      await shown(seat('annex-4f')+':nth-of-type(3)');
      await p.keyboard.press('Escape');
      await click(own+' [data-add-work]');
      await $(panel+'[name=text]').fill('명일 시간표, 출결 확인');
      await click(panel+'[data-add-row]');
      await click(panel+'[data-action=start]');
      await shown(panel+'.mo-form-error');
      assert.match(await $(panel+'.mo-form-error').innerText(),/빈 칸/);
      await $(panel+'[name=extraText]').fill('상담 후속 연락');
      await click(panel+'[data-add-row]');
      await $(panel+'[name=extraText]').last().fill('교재 주문');
      await click(panel+'[data-add-row]');
      await $(panel+'.mo-new-rows button').last().click();
      assert.equal(await $(panel+'[data-action=start]').innerText(),'3건 업무 시작');
      await shot('office-new-rows');
      await send('start');
      assert.equal(await $(own+' .mo-work-rows li').count(),4);
      const follow=$(own+' .mo-work-rows li').filter({hasText:'상담 후속 연락'});
      await follow.locator('.mo-progress-control').click();
      await click(panel+'[data-percent="75"]');await click(panel+'button[type=submit]');await shown('.mo-dialog[open]',false);
      assert.equal(await follow.locator('[role=progressbar]').getAttribute('aria-valuenow'),'75');
      assert.equal(await $(own+' .mo-work-rows li').first().locator('[role=progressbar]').getAttribute('aria-valuenow'),'0');
      await $(own+' [data-drag-worker]').scrollIntoViewIfNeeded();
      const from=await $(own+' [data-drag-worker]').boundingBox(),to=await $(seat('main-director')+' .mo-name').first().boundingBox();
      await p.mouse.move(from.x+from.width/2,from.y+from.height/2);
      await p.mouse.down();await p.mouse.move(to.x+to.width/2,to.y+to.height/2,{steps:10});await p.mouse.up();
      await p.waitForFunction(()=>document.querySelectorAll('.mo-seat[data-seat-id=main-director]').length===3);
      await click('[data-office-copy]');await shown('.mo-copy-status');
      const report=await p.evaluate(()=>window.testCopy);
      assert.match(report,/2026년 12월 20일.*13:50/);
      assert.match(report,/근무표 7명 · 자리 배치 8명 · 진행 업무 10건/);
      assert.match(report,/원장실 · 홍성우 \(근무표 외\)/);
      assert.match(report,/강의실 301호/);
      assert.match(report,/휴게 중, 14:20 복귀 예정/);
      assert.match(report,/상담 후속 연락 \(75%\)/);
      assert.match(report,/명일 시간표, 출결 확인 \(0%\)/);
      assert.doesNotMatch(report,/qa\d|undefined|\[object|동료 전용 상태/);
      for(const s of staff)assert.equal(report.split(s.name).length-1,1);
      await p.evaluate(()=>window.rejectCopy=true);
      await click('[data-office-copy]');
      assert.equal(await $(panel+'textarea[readonly]').inputValue(),report);
      await p.keyboard.press('Escape');
      await follow.locator('.mo-work-title').click();
      assert.equal(await $(panel+'[name=text]').inputValue(),'상담 후속 연락');
      await send('complete');
      const dayData=records['desk_portal/daily_journal/'+day];
      assert.deepEqual(Object.values(dayData.memos).map(m=>m.text),['상담 후속 연락']);
      assert.equal(await $(own+' .mo-work-rows li').count(),3);
      await screen('office-desktop');
      const update=await snap();
      const first=update.workers[initial.people[0].key];
      first.tasks[first.task.id].text='가'.repeat(500);
      await p.evaluate(x=>window.pushOffice(x),update);
      for(const width of widths){
        await p.setViewportSize({width,height:850});
        for(const id of ['main','annex-4f']){
          if(await $('.mo-room-tabs').isVisible())await click('[data-room-tab="'+id+'"]');
          const overflow=await p.evaluate(()=>[...document.querySelectorAll('.mo-content,.mo-room,.mo-station,.mo-seat,.mo-work-rows,.mo-work-title,.mo-roster')].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>[el.className,el.clientWidth,el.scrollWidth]));
          assert.deepEqual(overflow,[],'office overflow '+width+': '+JSON.stringify(overflow));
        }
      }
      await p.setViewportSize({width:390,height:850});
      await p.evaluate(x=>window.pushOffice(x),await snap());
      await click('[data-room-tab=main]');await screen('office-mobile');
      await click('[data-room-tab=annex-4f]');await click('[data-office-copy]');
      assert.match(await $(panel+'textarea[readonly]').inputValue(),/명일 시간표, 출결 확인/);
      assert.doesNotMatch(await $(panel+'textarea[readonly]').inputValue(),/상담 후속 연락/);
      await p.keyboard.press('Escape');
      await p.evaluate(()=>{
        state.cloudIdentity.role='STAFF';
        window.pushOffice({updatedAt:'limited-access'});
      });
      assert.equal(await $(seat('annex-4f')+' [data-add-work]').count(),0);
      assert.equal(await $(seat('annex-4f')+' .mo-progress-control:enabled').count(),0);
      await click(seat('annex-4f')+' .mo-work-title:visible');
      assert.equal(await $(panel+'[name=text]').getAttribute('readonly'),'');
      assert.equal(await $(panel+'[data-action]').count(),0);
      await p.keyboard.press('Escape');
      await p.evaluate(()=>{window.pushOffice({workers:{}});});
      await click('[data-office-copy]');
      const noSeats=await $(panel+'textarea[readonly]').inputValue();
      assert.match(noSeats,/근무표 7명 · 자리 배치 0명 · 진행 업무 0건/);
      assert.match(noSeats,/미배치/);assert.doesNotMatch(noSeats,/홍성우/);
      console.log('PASS shared seating, batch start, individual progress & journal, copy and manual fallback, mobile and long tasks');
    }
    if(!process.argv[3] || process.argv[3]==='smoke') {
      await office();
      await toolbar();
      await scheduleInsights();
      await workflows();
    }
    if(!process.argv[3] || ['smoke','fixed'].includes(process.argv[3]))await checkFixed();
    if (!process.argv[3] || process.argv[3]==='overview') {
      await p.setViewportSize({width:1440,height:950});
      await selectTab('tuition');
      await p.evaluate(()=>{
        const original=window.runServer, mockDifficulty=window.loadTuitionDifficulty_;
        window.restoreOverview=()=>{window.runServer=original;window.loadTuitionDifficulty_=mockDifficulty;};
        window.loadTuitionDifficulty_=window.readDifficultyForQA;
        let staff=[], rows=[], grades={};
        window.runServer=(method,payload)=>{
          if(method==='getTuitionAssignees')return Promise.resolve({success:true,staff,rows});
          if(method==='getTuitionDifficulty')return new Promise(resolve=>{window.finishGrades=()=>resolve({success:true,grades});});
          return original(method,payload);
        };
        window.seedOverview=(large=false)=>{
          const month=large?'27-01s':'26-12s';
          staff=['김하늘','이보라','강수빈','박지원','최윤서','한예진'].slice(0,large?6:3)
            .map((name,i)=>({name,uid:'qa'+i,active:true}));
          grades={};
          const list=Array.from({length:large?83:7},(_,i)=>{
            const studentName='학생'+String(i+1).padStart(2,'0');
            const grade=large?['S','A','B','C','','B','A'][(i+Math.floor(i/6))%7]:['S','A','B','C','','A','A'][i];
            if(grade)grades[studentName]={grade};
            const unpaidStatus=large?(i%5<2+i%4?'납부완료':'안내완료'):['납부완료','일부완료','이월금','납부예정','안내이전','납부완료','납부완료'][i];
            return {studentName,studentId:'s'+i,school:'예시중',grade:'중2',guideAmount:300000,unpaidStatus,hiddenFromTuition:!large&&i===6};
          });
          rows=list.map(({studentName,studentId},i)=>({
            studentName,studentId:!large&&i===5?'':studentId,revision:0,
            uids:large?(i%13===0?[]:i%8===0?['qa1','qa3']:['qa'+(i%6)]):[['qa0'],['qa1'],['qa0','qa1'],['qa0'],[],[],['qa0']][i]
          }));
          Object.assign(state.tuition,{selectedMonth:month,loaded:true,difficulty:null,showHiddenStudents:false});
          renderTuitionSummary({rows:list,monthAvailability:[{monthName:month,generated:true,hasData:true}]});
        };
        seedOverview();
      });
      const group=value=>'[data-ta-group="'+value+'"]';
      const label=async v=>$(group(v)).getAttribute('aria-label');
      const active=async v=>assert.equal(await $(group(v)).getAttribute('aria-pressed'),'true');
      const roster=()=>p.locator('[data-ledger-student]').evaluateAll(els=>els.map(el=>el.dataset.ledgerStudent).sort());
      const ownerFilter=$('#tuitionAssigneeFilter');
      await shown('.ta-heading [aria-expanded="false"]');
      await shown('.ta-matrix', false);
      await click('.ta-heading [aria-controls=taSummaryBody]');
      await shown(group('uid:qa0'));
      assert.match(await label(''),/전체 학생 6명, 난이도 확인 중, 납부 완료 3명, 미납 3명, 완료율 50%/);
      await p.evaluate(()=>finishGrades());
      assert.match(await label(''),/6명, S 1명, A 2명, B 1명, C 1명, 미책정 1명/);
      assert.match(await label('uid:qa0'),/3명, S 1명, A 0명, B 1명, C 1명, 미책정 0명, 납부 완료 2명, 미납 1명, 완료율 66.7%/);
      assert.match(await label('uid:qa1'),/납부 완료 1명, 미납 1명, 완료율 50%/);
      assert.match(await label('uid:qa2'),/0명,.*완료율 –/);
      assert.match(await $('.ta-basis').innerText(),/공동 담당 1명/);
      await click(group('uid:qa0')); await active('uid:qa0');
      assert.equal(await ownerFilter.inputValue(),'uid:qa0');
      assert.deepEqual(await roster(),['학생01','학생03','학생04']);
      assert.match(await label('uid:qa1'),/2명,/);
      await click(group('uid:qa1'));
      assert.deepEqual(await roster(),['학생02','학생03']);
      await click('.tr-ledger-filters [data-filter-value=B]');
      assert.deepEqual(await roster(),['학생03']);
      assert.match(await label(''),/전체 학생 1명/);
      await click('[aria-label="수강료 난이도 선택"] [data-filter-value="전체"]');
      await click(group('none'));
      assert.deepEqual(await roster(),['학생05']);
      await click(group('unlinked'));
      assert.deepEqual(await roster(),['학생06']);
      await click(group('uid:qa2'));
      assert.equal((await roster()).length,0);
      await ownerFilter.selectOption('mine'); await active('uid:qa0');
      await $(group('uid:qa0')).press('Enter');
      await active(''); assert.equal((await roster()).length,6);
      await click('.ta-heading [aria-controls=taSummaryBody]'); await shown('.ta-matrix',false);
      await click('.ta-heading [aria-controls=taSummaryBody]');
      await p.evaluate(()=>seedOverview(true));
      await shown(group('uid:qa5'));
      await p.evaluate(()=>finishGrades());
      await $('#tuitionStudentPageSize').selectOption('25');
      assert.match(await label(''),/전체 학생 83명/);
      await click('.tr-student-pagination [data-page="2"]');
      await click(group('uid:qa1'));
      await active('uid:qa1');
      assert.equal((await roster()).length,Number((await label('uid:qa1')).match(/(\d+)명/)[1]));
      for(const width of [1784,1440,1120,970,768,390,320]){
        await p.setViewportSize({width,height:width<700?844:950});
        await $('.ta-summary').evaluate(el=>el.scrollIntoView({block:'center'}));
        const clipped=await $('.ta-summary').evaluate(el=>[el,...el.querySelectorAll('.ta-matrix, .ta-line, .ta-levels, .ta-rate')].filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+2).map(n=>n.className));
        assert.deepEqual(clipped,[], '담당자 현황 너비 '+width);
        if([1440,390,320].includes(width))await shot('overview'+width);
      }
      await click(group(''));
      await p.evaluate(()=>{restoreOverview();seedTuition();});
      await p.setViewportSize({width:1440,height:950});
      console.log('PASS owner dashboard: unique total, shared students, credits/partial, lazy grades, unresolved/hidden/zero, mine, filter toggle, keyboard, pagination, mobile');
    }
    if (!process.argv[3] || process.argv[3]==='visibility') {
      const gear='.ta-heading .ta-settings', toggle='.ta-heading [aria-controls=taSummaryBody]';
      const filter='#tuitionAssigneeFilter', dialog='#tuitionAssigneeDialog', save=dialog+' [type=submit]';
      const owner='[data-ta-group="uid:qa1"]', check=dialog+' [value=qa1]';
      const reload=async(uid='qa0')=>{
        await p.goto(origin);
        await p.evaluate(uid=>{
          prepareDeskTest();
          state.cloudIdentity.uid=state.firebaseUser.uid=uid;
          window.owners={p0:{uids:['qa0','qa1'],revision:1}};
        },uid);
        await selectTab('tuition');
        await p.evaluate(()=>seedTuition());
        await shown(gear+':enabled svg');
        assert.equal(await $(toggle).innerText(),'펼치기');
        await shown('#taSummaryBody',false);
      };
      await reload();
      const a=await $(gear).boundingBox(), b=await $(toggle).boundingBox();
      assert(a.x+a.width<=b.x && Math.abs(a.y-b.y)<4);
      await click(gear); await $(check).uncheck();
      await p.keyboard.press('Escape'); await click(gear);
      assert(await $(check).isChecked());
      await $(check).uncheck(); await shot('visibility-settings'); await click(save);
      await shown('#taSummaryBody',false);
      await click(toggle);
      assert.equal(await $(owner).count(),0);
      assert.equal(await $(filter+' option[value="uid:qa1"]').count(),0);
      assert.match(await $('[data-ta-group=""]').getAttribute('aria-label'),/전체 학생 3명/);
      assert.match(await $('[data-ta-group="none"]').getAttribute('aria-label'),/미지정 2명/);
      await click('[data-ta-student="학생나"]');
      assert.equal(await $(check).count(),0); await p.keyboard.press('Escape');
      await click('[data-ta-student="학생가"]');
      assert(await $(check).isChecked()); await p.keyboard.press('Escape');
      await reload();
      assert.equal(await $(owner).count(),0);
      await reload('qa2');
      await click(toggle); await shown(owner); await click(owner);
      await click(gear); await $(check).uncheck(); await click(save);
      assert.equal(await $(filter).inputValue(),'');
      assert.equal(await $('[data-ledger-student]').count(),3);
      await p.setViewportSize({width:320,height:720});
      await click(gear); await click(dialog+' [data-defaults]');
      assert(await $(check).isChecked());
      await shot('visibility-mobile'); await click(save); await shown(owner);
      await p.setViewportSize({width:1784,height:980});
      await reload();
      await click(gear); await click(dialog+' [data-defaults]'); await click(save);
      await p.evaluate(()=>{
        const original=window.runServer;
        window.runServer=(method,data)=>method==='getTuitionGuideCalendar'?Promise.resolve({
          success:true,calendarMonth:'2026-12',contacts:[
            {studentName:'학생가',monthName:'27-1s',contactAt:'2026-12-29T01:00:00Z',actorName:'김하늘',contactChannel:'문자',guideAmount:350000},
            {studentName:'학생나',monthName:'26-11s',contactAt:'2026-12-28T01:00:00Z',contactChannel:'전화'},
            {studentName:'학생다',contactAt:'2026-12-27T01:00:00Z'}
          ]}):original(method,data);
        state.tuition.briefingRows=[{studentName:'학생라',sourceMonth:'26-12s',lastContactAt:'2026-12-26T10:00:00Z',contactCount:1}];
        state.tuition.payments=[
          {studentName:'학생가',paidAt:'2026-12-29',sourceDueMonth:'27-1s',sourceMonth:'26-12s',dueDate:'26-12-01',amount:-350000,paymentType:'현장카드',business:'반포2관'},
          {studentName:'학생나',paidAt:'2026-12-28',dueDate:'26-11-01',amount:220000,paymentType:'현금',business:'반포'},
          {studentName:'학생다',paidAt:'2026-12-27',sourceMonth:'2026-08',amount:-100000},
          {studentName:'학생라',paidAt:'2026-12-26',originMonth:'26-09s',amount:-100000},
          {studentName:'학생마',paidAt:'2026-12-25',sourceDueMonth:'26-13s',amount:-100000}
        ];
        renderTuitionPaymentRows(); refreshLucideIcons_();
      });
      const payments='#tuitionPaymentBody .tr-billing-month', guides='#recentGuideList .tr-billing-month';
      assert.deepEqual(await $(payments).allTextContents(),['2027년 1월분','2026년 11월분','2026년 8월분','2026년 9월분','귀속 월 미확인']);
      assert.equal(await $('#tuitionPaymentBody [data-edit-payment-key]').count(),5);
      await shot('visibility-receipts');
      await click('#recentGuideTab'); await shown(guides);
      assert.deepEqual(await $(guides).allTextContents(),['2027년 1월분','2026년 11월분','귀속 월 미확인','2026년 12월분']);
      await shot('visibility-notices');
      for(const width of [1784,1440,1101,768,390,320]){
        await p.setViewportSize({width,height:850});
        for (const [tab,labels] of [['#recentPaymentTab',payments],['#recentGuideTab',guides]]) {
          await click(tab); await shown(labels);
          assert(await $(labels).evaluateAll(els=>els.every(el=>el.scrollWidth<=el.clientWidth+1)),'귀속 월 너비 '+width);
        }
        await shown(gear+' svg');
      }
      await p.setViewportSize({width:1440,height:950});
      await reload();
      console.log('PASS assignee visibility, preserved assignments, account isolation, active filter reset and receipt/notice months');
    }
    if (!process.argv[3] || process.argv[3]==='batch') {
      await p.setViewportSize({width:1440,height:950});
      const {createTuitionHandlers}=await import('../services/desk-api/src/tuition/handlers.js');
      const people=['김하늘','이보라','강수빈'].map((name,i)=>({name,uid:'qa'+i,role:'STAFF',staffPosition:i?'사원':'대리'}));
      const students=Array.from({length:27},(_,i)=>({studentName:'학생'+String(i+1).padStart(2,'0'),studentId:'p'+i,school:'예시중',grade:'중2',guideAmount:300000,unpaidStatus:'안내완료'}));
      const owner=i=>'tuitionStudentAssignees/p'+i;
      const records={
        ...Object.fromEntries(students.map(s=>['students/'+s.studentId,{active:true,name:s.studentName}])),
        ...Object.fromEntries(people.map(u=>['users/'+u.uid,u])),
        [owner(0)]:{studentId:'p0',uids:['qa0'],revision:1},
        [owner(2)]:{studentId:'p2',uids:['qa2'],revision:1}
      };
      const writes=[];
      const api=createTuitionHandlers({loadStaffDirectory:async()=>people,store:{
        get:async key=>records[key],listWhere:async()=>[],
        list:async col=>Object.entries(records).filter(([k])=>k.startsWith(col+'/')).map(([k,v])=>({id:k.split('/')[1],...v})),
        transaction:async (keys,mutate)=>{
          const change=await mutate(Object.fromEntries(keys.map(k=>[k,records[k]])));
          if(change.writes){Object.assign(records,change.writes);writes.push(change.writes);}
          return change.result;
        }
      }});
      await p.exposeFunction('batchApi',(method,payload)=>api[method](payload,{uid:'test-actor'}));
      await selectTab('tuition');
      await p.evaluate(rows=>{
        const original=window.runServer;
        window.restoreBatchFixture=()=>{window.runServer=original;delete window.batchSeed;};
        window.runServer=(method,payload)=>method.endsWith('TuitionAssignees')?window.batchApi(method,payload):original(method,payload);
        window.batchSeed=(month='26-12s',list=rows)=>{
          state.tuition.selectedMonth=month;
          state.tuition.loaded=true;
          state.tuition.difficulty={month,status:'ready',grades:{학생01:{grade:'A'},학생02:{grade:'B'}}};
          renderTuitionSummary({rows:list,monthAvailability:[{monthName:month,generated:true,hasData:true}]});
        };
        batchSeed();
      },students);
      const action='.ta-selection [data-batch]', dialog='#tuitionAssigneeDialog', submit=dialog+' [type=submit]';
      const student=n=>'[data-tr-select="학생'+String(n).padStart(2,'0')+'"]';
      const staff=i=>dialog+' input[value=qa'+i+']';
      const mode=m=>dialog+' [data-mode='+m+']';
      const ready=()=>shown('[data-ta-student]:enabled');
      const apply=async()=>{await click(submit);await shown(dialog,false);await shown(action,false);};
      await ready();
      await $('#tuitionStudentPageSize').selectOption('25');
      await click(student(1)); await click(student(2));
      assert.ok(await $('#tuitionSelectPage').evaluate(el=>el.indeterminate));
      await $('.ta-selection').evaluate(el=>el.scrollIntoView({block:'center'}));
      await shot('batch-selected');
      await click('.tr-student-pagination [data-page="2"]');
      await click(student(26));
      assert.match(await $('.ta-selection').innerText(),/화면 밖 2명/);
      await click(action);
      assert.ok(await $(submit).isDisabled());
      await click(staff(1)); await click(staff(2));
      assert.equal(await $('.ta-preview .ta-changed').count(),3);
      assert.match(await $('.ta-preview tr.ta-changed').first().innerText(),/김하늘 · 이보라 · 강수빈/);
      await shot('batch-preview');
      await p.keyboard.press('Escape');
      assert.equal(writes.length,0);
      await click(action); await click(staff(1)); await click(staff(2)); await apply();
      assert.equal(writes.length,1);
      assert.match(await $('[data-ta-group="uid:qa1"]').getAttribute('aria-label'),/이보라 3명/);
      assert.deepEqual(records[owner(0)].uids,['qa0','qa1','qa2']);
      assert.deepEqual(records[owner(1)].uids,['qa1','qa2']);
      assert.deepEqual(records[owner(25)].uids,['qa1','qa2']);
      assert.deepEqual(records[owner(2)].uids,['qa2']);
      await $('#tuitionAssigneeFilter').selectOption('uid:qa1');
      assert.equal(await $('[data-tr-select]').count(),3);
      await click('#tuitionSelectPage');
      await click('#tuitionSelectedOnly');
      await click(action); await click(mode('replace')); await click(staff(0));
      assert.equal(await $('.ta-preview .ta-changed').count(),3);
      await apply();
      assert.equal(await $('#tuitionSelectedOnly').isChecked(),false);
      assert.equal(await $('[data-tr-select]').count(),0);
      await $('#tuitionAssigneeFilter').selectOption('uid:qa0');
      await click('#tuitionSelectPage');
      await click(action); await click(mode('add')); await click(staff(0));
      assert.ok(await $(submit).isDisabled());
      await click(staff(1)); await apply();
      await click(student(1)); await click(student(2));
      await click('.tr-ledger-filters [data-filter-value=A]');
      assert.match(await $('.ta-selection').innerText(),/화면 밖 1명/);
      await click(action); await click(mode('remove')); await click(staff(1));
      await apply();
      assert.deepEqual(records[owner(0)].uids,['qa0']);
      assert.deepEqual(records[owner(1)].uids,['qa0']);
      assert.deepEqual(records[owner(25)].uids,['qa0','qa1']);
      await click('[aria-label="수강료 난이도 선택"] [data-filter-value="전체"]');
      await click('#tuitionSelectPage');
      await p.setViewportSize({width:390,height:844});
      await click(action); await click(mode('clear'));
      await shown(dialog+' .ta-people',false);
      await shot('batch-mobile');
      assert.ok(await $(dialog).evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().right<=innerWidth));
      records[owner(25)].revision++;
      await click(submit); await shown(dialog+' [role=alert]');
      assert.deepEqual(records[owner(0)].uids,['qa0']);
      assert.equal(await $(submit).innerText(),'다시 조회');
      await click(submit); await shown(action+':enabled');
      await click(action); await click(mode('clear')); await apply();
      assert.deepEqual(records[owner(25)].uids,[]);
      assert.deepEqual(records[owner(0)].uids,[]);
      assert.equal(writes.length,5);
      assert.match(await $('[data-ta-group="uid:qa0"]').getAttribute('aria-label'),/김하늘 0명/);
      await $('#tuitionAssigneeFilter').selectOption('');
      await p.evaluate(()=>batchSeed('26-12s',[...state.tuition.allRows.slice(0,2),{studentName:'연결필요',school:'예시중'}]));
      await ready(); await click('#tuitionSelectPage'); await click(action); await click(staff(0));
      assert.ok(await $(submit).isDisabled());
      await click(dialog+' [data-exclude]');
      assert.equal(await $('.ta-preview tbody tr').count(),2);
      await p.keyboard.press('Escape');
      await click('.ta-selection [data-deselect]');
      assert.equal(await $('[data-tr-select]:checked').count(),0);
      await p.evaluate(()=>batchSeed()); await ready();
      await click('#tuitionSelectPage'); await click(action);
      await click(staff(0)); await shot('batch-many');
      await click(mode('replace'));
      assert.ok(await $(staff(0)).isChecked());
      await p.setViewportSize({width:320,height:650});
      assert.ok(await $(dialog).evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().right<=innerWidth));
      await p.keyboard.press('Escape');
      await p.evaluate(()=>batchSeed('27-01s')); await ready();
      await shown(action,false);
      assert.equal(await $('[data-tr-select]:checked').count(),0);
      assert.equal(writes.length,5);
      await p.setViewportSize({width:1440,height:950});
      await p.evaluate(()=>restoreBatchFixture());
      console.log('PASS batch assignees against real handlers: page and filter selection, add/replace/remove/clear, cancel, mobile, stale retry, unknown students, month reset');
    }
    if (!process.argv[3] || process.argv[3]==='owners') {
      await p.setViewportSize({width:1440,height:950});
      await selectTab('tuition');
      await p.evaluate(()=>{
        state.tuition.difficulty = {month:'26-12s',status:'ready',grades:{학생가:{grade:'S'},학생나:{grade:'B'}}};
        seedTuition();
      });
      const row = '[data-ta-student="학생가"]', panel = '#tuitionAssigneeDialog', filter = $('#tuitionAssigneeFilter');
      const submit = panel + ' [type=submit]';
      await shown(row+':enabled');
      await click(row);
      await click(panel+' [value=qa0]');
      await click(panel+' [value=qa1]');
      await shot('owners-pick');
      await click(submit);
      await shown(panel,false);
      assert.equal(await $(row).innerText(),'김하늘 · 이보라');
      assert.match(await $('[data-ta-group="uid:qa0"]').getAttribute('aria-label'),/김하늘 1명/);
      await p.evaluate(()=>seedTuition());
      await shown(row+'.ta-assigned');
      assert.equal(await $('[data-ledger-student="학생가"] .tuition-difficulty').innerText(),'S');
      await filter.scrollIntoViewIfNeeded();
      await $(row).evaluate(el=>el.scrollIntoView({block:'center'}));
      await shot('owners');
      await filter.selectOption('uid:qa1');
      assert.equal(await $('.ta-owner').count(),1);
      await click('.tr-ledger-filters [data-filter-value=B]');
      assert.equal(await $('.ta-owner').count(),0);
      await click('.tr-ledger-filters [data-filter-value=S]');
      assert.equal(await $('.ta-owner').count(),1);
      await click('[aria-label="수강료 난이도 선택"] [data-filter-value="전체"]');
      await filter.selectOption('none');
      assert.equal(await $('.ta-owner').count(),2);
      await filter.selectOption('mine');
      await click(row);
      await click(panel+' [data-clear]');
      await p.keyboard.press('Escape');
      assert.equal(await $(row).innerText(),'김하늘 · 이보라');
      await p.setViewportSize({width:390,height:844});
      await click(row);
      await shot('owners-phone');
      assert.ok(await $(panel).evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth));
      await p.evaluate(()=>{window.owners.p0={uids:['qa0'],revision:2};});
      await click(panel+' [data-clear]');
      await click(submit);
      await shown(panel+' [role=alert]');
      assert.equal(await $(submit).innerText(),'다시 조회');
      await click(submit);
      await shown(row+'.ta-assigned');
      assert.equal(await $(row).innerText(),'김하늘');
      await click(row);
      await click(panel+' [data-clear]');
      await click(submit);
      await shown(row,false);
      await filter.selectOption('');
      assert.equal(await $(row).innerText(),'담당자 지정');
      await p.evaluate(()=>{window.ownersOffline=true; seedTuition();});
      await shown('.ta-filter button');
      await p.evaluate(()=>{window.ownersOffline=false;});
      await click('.ta-filter button');
      await shown(row+':enabled');
      assert.equal(await $(row).innerText(),'담당자 지정');
      assert.deepEqual(await p.evaluate(()=>window.owners),{p0:{uids:[],revision:3}});
      console.log('PASS multi-assignee edit, reload, independent difficulty filter, cancel, conflicts, clear, mobile, retry');
      await p.setViewportSize({width:1440,height:950});
    }
    if (!process.argv[3] || process.argv[3]==='joint') {
      const {jointPlan}=await import('../services/desk-api/src/tuition/joint.js');
      const people=[781251,3289375,100000].map((due,i)=>({id:'p'+i,name:['학생가','학생나','학생다'][i],
        school:'예시중',grade:'중2',collected:50000,charge:due+50000,incurred:[300000,100000,0][i],balance:due,due,related:i===1}));
      const posted=[];
      let stale=false;
      await p.exposeFunction('jointMock',async (method,input)=>{
        if (method==='getTuitionJointOptions')return {success:true,people};
        const plan=jointPlan(input,input.monthName,people);
        if (method==='appendTuitionJointPayment') posted.push(input);
        if (plan.total===1001) {
          stale=true;
          await new Promise(resolve=>setTimeout(resolve,1100));
        }
        return {success:true,plan,digest:'a'.repeat(64)};
      });
      await selectTab('tuition');
      await p.evaluate(()=>{
        seedTuition('26-11s');
        const original=window.runServer;
        window.runServer=(name,input)=>name.includes('TuitionJoint')?window.jointMock(name,input):original(name,input);
        openTuitionPaymentModal('학생가');
      });
      await click('#jointMode [data-mode=joint]');
      await shown('#saveTuitionPaymentBtn',false);
      await shown('.jp-auto');
      assert.equal(await $('.jp-person').count(),2);
      assert.equal(await $('#jpCredit, #jpExtra').count(),0);
      assert.equal(await $('#jointPayment .tuition-business-buttons button').count(),5);
      await click('#jointPayment .tuition-business-buttons button[value="반포2관"]');
      assert.equal(await $('#jpBusiness').inputValue(),'반포2관');
      await click('[data-jp=fill]');
      await shown('#jointAction:enabled');
      assert.equal(await $('[data-amount]').inputValue(),'4,070,626');
      assert.equal(await $('[data-after]').first().textContent(),'정산 완료');
      await click('[data-jp=remove]');
      assert.ok(await $('#jointAction').isDisabled());
      await click('[data-jp=student]');
      await click('[data-jp=search]');
      await $('#jpSearch').fill('학생다');
      await click('[data-jp=student]');
      assert.equal(await $('.jp-person').count(),3);
      await click('[data-jp=remove][data-index="2"]');
      p.once('dialog',d=>d.accept());
      await click('#closeTuitionPaymentBtn');
      await shown('#tuitionPaymentModal',false);
      await p.evaluate(()=>openTuitionPaymentModal('학생가'));
      await click('#jointMode [data-mode=joint]');
      await shown('.jp-auto');
      await click('#jointPayment .tuition-business-buttons button[value="반포2관"]');
      await $('#jpDate').fill('2026-12-22');
      await $('[data-amount]').fill('1001');
      await p.waitForTimeout(550);
      assert.equal(stale,true);
      const amounts=[5070000,300000,5000000,3070000];
      for (const [i,amount] of amounts.entries()) {
        if(i===2) {
          await shown('#jointAction:enabled');
          await p.waitForTimeout(1200);
          assert.equal(await $('[data-after]').first().textContent(),'이월 974,531원');
          assert.equal(await $('[data-after]').last().textContent(),'이월 324,843원');
          await shot('joint-cards');
        }
        if(i) await click(i>=2?'[data-jp=cash]':'[data-jp=line]');
        const row=$('.jp-line').nth(i);
        if (i>=2)assert.equal(await row.locator('select').inputValue(),'현금');
        else {
          await row.locator('[data-card]').fill('예시카드');
          await row.locator('[data-code]').fill('QA00'+i);
        }
        await row.locator('[data-amount]').fill(String(amount));
      }
      assert.match(await $('#jpSummary').innerText(),/9,369,374원/);
      await shown('#jointAction:enabled');
      assert.equal(posted.length,0);
      await click('#jpPlan summary');
      await shown('#jpPlan table');
      assert.match(await $('#jpPlan').innerText(),/13,440,000원/);
      assert.match(await $('#jpPlan').innerText(),/7,027,031원/);
      await shot('joint-preview');
      await click('[data-jp=memo]');
      await $('#jpNote').fill('모의 수납');
      assert.ok(await $('#jointAction').isDisabled());
      await shown('#jpPlan table',false);
      await shown('#jointAction:enabled');
      await p.setViewportSize({width:390,height:844});
      await $('#jointAction').scrollIntoViewIfNeeded();
      await shot('joint-phone');
      assert.ok(await $('#tuitionPaymentModal .modal-box').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await $('#tuitionPaymentModal .modal-box').evaluate(el=>{el.scrollTop=0;});
      await shot('joint-phone-top');
      await p.setViewportSize({width:1440,height:950});
      await click('#jointAction');
      await shown('#tuitionPaymentModal',false);
      assert.equal(posted.length,1);
      assert.deepEqual(posted[0].lines.map(l=>l.amount),amounts);
      assert.equal(posted[0].monthName,'26-11s');
      assert.equal(posted[0].business,'반포2관');
      assert.equal(posted[0].credit,undefined);
      assert.equal(posted[0].students[1].automatic,true);
      assert.equal(posted[0].paidAt,'2026-12-22');
      assert.match(posted[0].clientRequestId,/^[a-f0-9]{32}$/);
      people[2].related=true;
      await p.evaluate(()=>{seedTuition();openTuitionPaymentModal('학생나');});
      await click('#jointMode [data-mode=joint]');
      await shown('#jpStudents .jp-person');
      assert.equal(await $('.jp-person').count(),2);
      await click('#closeTuitionPaymentBtn');
      await p.evaluate(()=>openTuitionPaymentModal('학생가'));
      await click('#jointMode [data-mode=joint]');
      await shown('#jpStudents .jp-person');
      assert.equal(await $('.jp-person').count(),3);
      await click('#closeTuitionPaymentBtn');
      people[1].related=people[2].related=false;
      await p.evaluate(()=>{seedTuition();openTuitionPaymentModal('학생가');});
      await click('#jointMode [data-mode=joint]');
      await shown('#jpSearch');
      assert.equal(await $('.jp-person').count(),1);
      await click('#closeTuitionPaymentBtn');
      await p.evaluate(()=>openTuitionRefundModal_('학생가'));
      await shown('#jointMode',false);
      await shown('#saveTuitionPaymentBtn');
      await click('#closeTuitionPaymentBtn');
      console.log('PASS sibling selection, automatic allocation and carry, branch buttons, stale response, single save, mobile and individual refund');
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
}
module.exports={fixtures};
if(require.main===module) run().catch(e=>{console.error(e);process.exitCode=1;});
