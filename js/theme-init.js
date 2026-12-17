// پیش از رسم صفحه اجرا می‌شود تا تم اشتباه چشمک نزند
(function () {
  var theme = null;
  try { theme = localStorage.getItem('tabdilyar-theme'); } catch (e) { /* حافظه در دسترس نیست */ }
  if (theme !== 'light' && theme !== 'dark') {
    theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = theme;
})();
