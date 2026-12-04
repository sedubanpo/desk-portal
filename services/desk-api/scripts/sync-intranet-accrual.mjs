// Usage: node scripts/sync-intranet-accrual.mjs <deployed intranetApi source directory> <checkout with esbuild>
import {createRequire} from 'node:module';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const [source,tooling]=process.argv.slice(2);
if(!source||!tooling)throw Error('Provide the deployed functions directory and esbuild checkout.');
const root=resolve(source),out=fileURLToPath(new URL('../src/tuition/accrual-projection.js',import.meta.url));
const {build}=createRequire(join(resolve(tooling),'package.json'))('esbuild');
const contents=[
 ['feecalcBilling.generated','billingModelVersion,projectMonthlyLessons,projectBalanceMonth,estimatedCharge,inheritFees,recoverIssueFees'],
 ['savedBillingLessons','savedBillingLessons'],['studentDiscounts','discountPolicyFor'],['carriedFees','readCarriedFees'],
 ['reviewFeeInputs','reviewFeeInputs'],['deskLinks','resolveDeskLinks'],['feecalcDesk','readMonthlyDesk'],
 ['balanceAnchor','balanceHistoryStart,resolveBalanceOpening'],['balanceHistory','historyMonths']
].map(([file,names])=>'export {'+names+'} from "./'+file+'.js";').join('\n');
const result=await build({absWorkingDir:root,stdin:{contents,resolveDir:root,sourcefile:'accrual-entry.js'},bundle:true,platform:'node',format:'esm',outfile:out,metafile:true,
 banner:{js:'// Read-only billing helpers from the deployed intranetApi. Regenerate with scripts/sync-intranet-accrual.mjs.'}});
const hashes=Object.fromEntries(Object.keys(result.metafile.inputs).filter(p=>p!=='accrual-entry.js').sort().map(p=>[p,createHash('sha256').update(readFileSync(join(root,p))).digest('hex')]));
writeFileSync(out.replace('.js','.sources.json'),JSON.stringify(hashes,null,2)+'\n');
