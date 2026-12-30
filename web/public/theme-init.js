(function () {
  function resolve(mode) {
    if (mode === 'light' || mode === 'dark') {
      return mode;
    }
    try {
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark';
      }
    } catch (e) {}
    return 'light';
  }

  try {
    var mode = localStorage.getItem('docnum.theme') || 'system';
    if (mode !== 'light' && mode !== 'dark' && mode !== 'system') {
      mode = 'system';
    }
    var resolved = resolve(mode);
    var el = document.documentElement;
    el.setAttribute('data-theme', resolved);
    el.setAttribute('data-theme-mode', mode);
    el.style.colorScheme = resolved;
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'light');
  }
})();
