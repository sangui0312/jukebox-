'use strict';

// Recover the local home page without restarting playback or touching account
// storage. A small retry budget prevents an endless crash/reload loop.
function recoverWindow(window, { load, active = () => true, beforeRetry = () => {}, report = () => {}, failed = () => {},
  retryDelayMs = 500, loadTimeoutMs = 15000, stableMs = 30000, maxRetries = 2 }) {
  const contents = window.webContents;
  let stopped = false, retries = 0, notified = false, loadingTimer, retryTimer, stableTimer;
  const alive = () => !stopped && !window.isDestroyed() && !contents.isDestroyed() && active();
  const cancelLoading = () => { clearTimeout(loadingTimer); clearTimeout(stableTimer); };
  function retry() {
    if (!alive() || retryTimer || notified) return;
    cancelLoading();
    if (retries >= maxRetries) { notified = true; failed(); return; }
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (!alive()) return;
      retries++; report('ui-retry', { attempt: retries });
      try { beforeRetry(); } catch { report('ui-reset-failed'); }
      start();
    }, retryDelayMs);
    retryTimer.unref?.();
  }
  function start() {
    if (!alive()) return;
    cancelLoading();
    loadingTimer = setTimeout(() => { if (alive()) { report('ui-load-timeout'); retry(); } }, loadTimeoutMs);
    loadingTimer.unref?.();
    try {
      Promise.resolve(load()).catch(() => { if (alive()) { report('ui-load-rejected'); retry(); } });
    } catch { report('ui-load-rejected'); retry(); }
  }
  function loaded() {
    if (!alive()) return;
    clearTimeout(loadingTimer); clearTimeout(retryTimer); clearTimeout(stableTimer); retryTimer = undefined;
    report('ui-ready');
    stableTimer = setTimeout(() => { retries = 0; notified = false; }, stableMs);
    stableTimer.unref?.();
  }
  function loadFailed(_event, code, _description, _url, mainFrame) {
    if (mainFrame === false || code === -3 || !alive()) return;
    report('ui-load-failed', { code }); retry();
  }
  function gone(_event, details) {
    if (!alive()) return;
    report('ui-render-process-gone', { reason: details.reason, exitCode: details.exitCode });
    if (details.reason !== 'clean-exit') retry();
  }
  function stop() {
    stopped = true; cancelLoading(); clearTimeout(retryTimer);
    contents.removeListener('did-finish-load', loaded);
    contents.removeListener('did-fail-load', loadFailed);
    contents.removeListener('render-process-gone', gone);
    window.removeListener('closed', stop);
  }
  contents.on('did-finish-load', loaded);
  contents.on('did-fail-load', loadFailed);
  contents.on('render-process-gone', gone);
  window.once('closed', stop);
  start();
  return { stop, restart() {
    if (!alive()) return;
    clearTimeout(retryTimer); retryTimer = undefined;
    retries = 0; notified = false; start();
  } };
}

module.exports = { recoverWindow };
