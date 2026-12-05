// One compact editor shared by all rows, including the mobile card layout.
(function (root) {
  'use strict';
  const choices = ['안내이전','안내완료','일부완료','확인필요','납부예정','연락두절','이월금','납부완료'];
  let dialog;
  function open(trigger) {
    if (dialog?.open) return;
    const name = trigger.dataset.tuitionStatusEdit, row = findTuitionRowByStudent(name);
    const month = state.tuition.selectedMonth, uid = state.cloudIdentity?.uid || state.firebaseUser?.uid || '';
    if (!row || !month || state.tuition.ledgerMonth !== month) return;
    const previous = row.unpaidStatus || '안내이전';
    const d = dialog = document.createElement('dialog');
    d.className = 'tr-status-editor';
    d.setAttribute('aria-labelledby','tr-status-title');
    d.setAttribute('aria-describedby','tr-status-student');
    d.innerHTML = '<form><header><h3 id="tr-status-title">안내·수납 상태</h3><p id="tr-status-student"></p></header>' +
      '<fieldset aria-label="새 상태">' + choices.map(s => '<label><input type="radio" name="status" value="' + s +
        '"' + (s === previous ? ' checked' : '') + '><span>' + s + '</span></label>').join('') + '</fieldset>' +
      '<p class="tr-status-message" role="status"></p><footer><button type="button">취소</button><button type="submit" disabled>적용</button></footer></form>';
    const form = d.querySelector('form'), group = form.querySelector('fieldset');
    const cancel = form.querySelector('[type=button]'), apply = form.querySelector('[type=submit]');
    const message = form.querySelector('[role=status]');
    d.querySelector('header p').textContent = name + ' · ' + formatTuitionMonthLabel_(month);
    let busy = false;
    const currentTrigger = () => trigger.isConnected ? trigger : Array.from(document.querySelectorAll('[data-tuition-status-edit]')).find(el => el.dataset.tuitionStatusEdit === name);
    function position() {
      const anchor = currentTrigger();
      if (!anchor || !anchor.getClientRects().length) return;
      const a = anchor.getBoundingClientRect(), box = d.getBoundingClientRect();
      const w = document.documentElement.clientWidth, h = document.documentElement.clientHeight;
      const y = a.bottom + 5 + box.height <= h - 8 ? a.bottom + 5 : a.top - box.height - 5;
      d.style.left = Math.round(Math.max(8, Math.min(w - box.width - 8, a.left))) + 'px';
      d.style.top = Math.round(Math.max(8, Math.min(h - box.height - 8, y))) + 'px';
    }
    cancel.onclick = () => d.close();
    d.addEventListener('cancel',e => { if (busy) e.preventDefault(); });
    d.addEventListener('click',e => {
      if (e.target !== d || busy) return;
      const b = d.getBoundingClientRect();
      if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) d.close();
    });
    d.addEventListener('close',() => {
      window.removeEventListener('resize',position);
      document.removeEventListener('scroll',position,true);
      trigger.setAttribute('aria-expanded','false');
      d.remove();
      if (dialog === d) dialog = null;
      if (state.tuition.selectedMonth === month) currentTrigger()?.focus({preventScroll:true});
    },{once:true});
    group.onchange = () => { message.textContent = ''; apply.disabled = form.elements.status.value === previous; };
    form.onsubmit = async e => {
      e.preventDefault();
      const next = form.elements.status.value;
      if (busy || next === previous || !choices.includes(next)) return;
      busy = true; cancel.disabled = apply.disabled = group.disabled = true;
      message.textContent = '저장 중…';
      try {
        await saveTuitionStatusSelection_(name,next,month,previous,uid);
        d.close();
      } catch (error) {
        busy = false; group.disabled = cancel.disabled = apply.disabled = false;
        message.textContent = error?.message || '상태를 저장하지 못했습니다. 다시 시도해 주세요.';
        apply.focus(); position();
      }
    };
    document.body.append(d);
    trigger.setAttribute('aria-expanded','true');
    d.showModal(); position();
    (form.querySelector(':checked') || form.querySelector('input')).focus({preventScroll:true});
    window.addEventListener('resize',position);
    document.addEventListener('scroll',position,true);
  }
  root.TuitionStatusEditor = {open};
})(globalThis);
