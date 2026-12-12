(() => {
  const panel = document.querySelector('main');
  const key = location.hash.slice(1);
  if (!/^[\w-]{43}$/.test(key)) {
    panel.querySelector('p').textContent='공유 주소가 완전하지 않습니다. 받은 링크 전체를 열어 주세요.';
  } else {
    window.DeskSCalendar.view(panel,'https://desk-portal-api-furtzykzmq-du.a.run.app',key);
  }
  window.addEventListener('hashchange', () => location.reload());
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
})();
