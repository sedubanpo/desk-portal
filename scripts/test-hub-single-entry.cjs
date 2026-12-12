const vm=require('node:vm'),assert=require('node:assert/strict'),fs=require('node:fs');
const html=fs.readFileSync(require('node:path').join(__dirname,'../docs/index.html'),'utf8');
const block=html.slice(html.indexOf('    function isDeskHubEntry_'),html.indexOf('    function normalizeDeskLoginId_'));
async function check(mode){
 const lookups=[],enters=[],appnames=[]; let observer;
 const user={uid:'demo'};
 const auth={onAuthStateChanged(fn){observer=fn;},async setPersistence(){},async signOut(){observer(null)},async signInWithCustomToken(){observer(user);return {user}}};
 const firebase={app(n){appnames.push(n);return {auth:()=>auth,firestore:()=>({})}},auth:{Auth:{Persistence:{LOCAL:'LOCAL',SESSION:'SESSION'}}}};
 const window={firebase,parent:{},StudentGenderIcons:{stop(){}}};
 const ctx={location:{search:mode==='standalone'?'':'?hub_nonce=fixture'},URLSearchParams,window,firebase,state:{},console,loadDeskFirebaseScript_:async()=>{},resetDeskSupplySession_(){},clearTuitionAccruals_(){},applyDeskIdentityUi_(){},openPasswordChangeBtnEl:null,verifyDeskCloudUser_:async u=>{lookups.push(u.uid)},enterDeskPortal_:()=>enters.push(true)};
 vm.createContext(ctx);vm.runInContext(block,ctx);await ctx.initializeDeskFirebaseAuth_();
 if (mode==='standalone') {observer(user);await Promise.resolve();assert.equal(appnames[0],'desk-portal-cloud');}
 else{
   observer({uid:'previous'});await Promise.resolve();assert.equal(lookups.length,0);assert.equal(appnames[0],'desk-portal-hub');
   if(mode==='mismatch'){await assert.rejects(window.SeduHubAdapter.signIn('mock','not-demo'),/mismatch/);assert.equal(lookups.length,0);assert.equal(enters.length,0);return;}
   await window.SeduHubAdapter.signIn('mock',user.uid);observer(user);await Promise.resolve();
 }
 assert.deepEqual(lookups,['demo']);assert.equal(enters.length,1);
}
Promise.all(['standalone','hub','mismatch'].map(check)).then(()=>console.log('PASS hub enters once, standalone restored, stale user and UID mismatch blocked'));
