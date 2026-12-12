const {chromium}=require('playwright');
const assert=require('node:assert/strict'), fs=require('node:fs'),path=require('node:path');
const docs=path.resolve('docs');
(async()=>{
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const p=await browser.newPage({viewport:{width:1440,height:1000},timezoneId:'Asia/Seoul',locale:'ko-KR'});
 const key='B'.repeat(43);
 const origin='https://sedubanpo.github.io';
 const errors=[];
 let denied=false;
 const items=[
 ['당월 미납 점검 기간','12-14','12-19'],['겨울방학 일정 조사 기간','12-22','12-31'],['익월 수납 집중 기간','12-25','12-31'],['고교 진학 발표','12-29'],['윈터스쿨 시작','01-01'],['당월 수납 집중 기간','01-01','01-06']
 ].map(([title,s,e],i)=>({title,start:(s<'02'?'2027-':'2026-')+s,end:e?(s<'02'?'2027-':'2026-')+e:'',id:String(i+1).repeat(32),category:i===1?'방학·특강':'시수·정산',priority:i===3?'높음':'보통',status:'계획',repeat:'매년',branch:'공통',schools:[]}));
 p.setDefaultTimeout(4000);
 p.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
 await p.clock.setFixedTime(new Date('2026-12-29T11:00:00+09:00'));
 await p.route('**/*',async r=>{
   const q=r.request(),u=new URL(q.url());
   if(u.origin===origin){
     const f=path.resolve(docs,'.'+u.pathname.replace('/desk-portal','')+(u.pathname.endsWith('/')?'index.html':''));
     return fs.existsSync(f)?r.fulfill({path:f}):r.fulfill({status:404});
   }
   assert.equal(u.pathname,'/v1/s-calendar/shared');
   assert.equal(q.headers().authorization,'Calendar '+key);
   return r.fulfill({status:denied?403:200,json:denied?{error:{message:'해제된 링크입니다.'}}:{items,options:{category:[],status:['계획']}}});
 });
 await p.goto(origin+'/desk-portal/calendar/#'+key);
 const ev=p.locator('.sc-event');
 await ev.first().waitFor();
 assert.equal(await p.locator('.sc-news button').count(),3);
 assert.equal(await p.locator('.sc-agenda article').count(),3);
 assert.equal(await p.locator('[data-act=add],[data-copy],[data-act=mine],[data-view=repeat]').count(),0);
 assert.equal(await p.locator('.sc-event[data-kind=overdue]').count(),1);
 assert.equal(await p.locator('.sc-event[data-kind=winter]').count(),3);
 for(const w of [1440,980,390,340]){
   await p.setViewportSize({width:w,height:950});
   const dims=await p.evaluate(()=>({width:document.documentElement.scrollWidth,rects:[...document.querySelectorAll('.sc-event')].map(x=>x.getBoundingClientRect().toJSON())}));
   assert(dims.width<=w+1);
   for(const [i,a] of dims.rects.entries())for(const b of dims.rects.slice(i+1)){
    assert(a.right<=b.left+1||b.right<=a.left+1||a.bottom<=b.top+1||b.bottom<=a.top+1);
   }
   if(process.env.SC_SHOTS) await p.screenshot({path:path.join(process.env.SC_SHOTS,'view'+w+'.png'),fullPage:true});
 }
 await ev.first().click();
 await p.locator('dialog[open]').waitFor();
 assert.equal(await p.locator('dialog input,dialog textarea,dialog form').count(),0);
 await p.keyboard.press('Escape');
 await p.locator('.sc-search input').fill('진학');
 assert.equal(await p.locator('.sc-body article').count(),1);
 denied=true;await p.locator('[data-act=reload]').click();
 await p.locator('.sc-warning').waitFor();
 assert.equal(await p.locator('.sc-record,.sc-news button,.sc-event').count(),0);
 assert.deepEqual(errors,[]);
 console.log('Read-only calendar OK');
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
