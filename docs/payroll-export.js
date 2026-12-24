(function(){
  'use strict';
  const actions=document.querySelector('#moduleTeacher .payroll-page-actions');
  const analysis=document.getElementById('openPayrollMonthlyAnalysisBtn');
  if(!actions||!analysis)return;
  const button=document.createElement('button');button.type='button';button.className='payroll-analysis-btn';button.id='getPayrollWorkbookExportBtn';button.textContent='월별 결산 엑셀';button.title='선택한 월의 전체 강사·수납·파트타임 근무시간을 기존 7개 시트 양식으로 내려받습니다.';actions.insertBefore(button,analysis);
  const status=document.createElement('div');status.setAttribute('role','status');status.style.cssText='font-size:12px;line-height:1.6;flex-basis:100%;text-align:right;white-space:normal';actions.appendChild(status);
  let busy=false,generation=0;
  button.addEventListener('click',async()=>{
    if(busy||!window.PayrollSettlement?.ready())return;
    const seq=++generation, reviewed=state.currentSummary;
    button.setAttribute('aria-busy','true');
    const month=state.selectedMonth;if(!month){status.textContent='정산 월을 먼저 선택해 주세요.';return;}
    busy=true;button.disabled=true;button.textContent='엑셀 생성 중…';status.textContent=month+' 전체 월 자료를 조회하고 있습니다.';
    try{
      const result=await runServer('getPayrollWorkbookExport',{monthName:month});
      if(seq!==generation)return;
      if(month!==state.selectedMonth||reviewed!==state.currentSummary||!window.PayrollSettlement.ready()){
        status.textContent='조회 조건이 바뀌었습니다. 현재 월에서 다시 내려받아 주세요.';return;
      }
      if(!result||!result.success||!result.base64)throw new Error(result?.message||'엑셀 파일을 생성하지 못했습니다.');
      const bytes=Uint8Array.from(atob(result.base64),c=>c.charCodeAt(0));const url=URL.createObjectURL(new Blob([bytes],{type:result.mimeType}));
      const a=document.createElement('a');a.href=url;a.download=result.fileName;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
      status.textContent=`${month} · 7개 시트 · 수업 ${result.stats.lessons}건 출력. 운영비·별도 조정액은 직접 입력하세요.`+(result.warnings.length?' '+result.warnings.join(' / '):'');
    }catch(error){if(seq===generation)status.textContent='출력 실패 · '+(error.message||String(error));}
    finally{if(seq===generation)reset();}
  });
  function reset(){busy=false;button.disabled=!window.PayrollSettlement?.ready();button.removeAttribute('aria-busy');button.textContent='월별 결산 엑셀';}
  document.addEventListener('payroll-locked',()=>{generation++;reset();status.textContent='';});
})();
