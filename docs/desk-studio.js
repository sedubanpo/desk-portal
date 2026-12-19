// Keep the real navigation buttons, their permission gates and unsaved-edit checks.
(() => {
  'use strict';
  const shell = document.querySelector('.app-shell');
  const toggle = document.getElementById('deskSidebarToggle');
  for (const button of shell.querySelectorAll('.sidebar button:not(.workspace-menu-toggle)')) {
    if (!button.title) button.title = button.textContent.trim();
  }
  toggle.addEventListener('click', () => {
    const compact = shell.classList.toggle('studio-compact');
    toggle.setAttribute('aria-expanded', String(!compact));
    toggle.title = compact ? '사이드바 펼치기' : '사이드바 접기';
    toggle.setAttribute('aria-label', toggle.title);
  });

  // Show the same shared notices as the ticker. Reading here never marks them acknowledged.
  const notices = document.getElementById('deskNoticeList');
  const list = notices.querySelector('.studio-notices');
  function line(parent, tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
  }
  document.getElementById('deskGlobalNotice').addEventListener('click', () => {
    const items = getDeskGlobalNoticeItems_();
    list.replaceChildren();
    if (!items.length) line(list, 'p', '등록된 공동 업무가 없습니다.');
    for (const item of items) {
      const row = document.createElement('article');
      line(row, 'strong', item.text);
      if (item.note && item.note !== item.text) line(row, 'p', item.note);
      line(row, 'small', '기록 ' + item.author);
      list.append(row);
    }
    notices.showModal();
    list.scrollTop = 0;
  });
  notices.addEventListener('close', () => list.replaceChildren());
})();
