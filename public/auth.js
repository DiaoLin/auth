/* ============================================================
 * 设备令牌 SSE 实时保护
 * ============================================================ */
(function () {
  'use strict';

  var API_BASE    = 'https://devauth.us.ci'; // 统一使用这个域名
  var CHECK_URL   = 'https://devauth.us.ci/check.html';
  var CHECK_API   = API_BASE + '/api/check';
  var STREAM_API  = API_BASE + '/api/device_stream';
  var TOKEN_KEY   = 'device_token';

  var audioContexts = [];
  var muteObserver = null;
  var muteObserverInstalled = false;
  (function hijackAudio() {
    var OriginalAC = window.AudioContext || window.webkitAudioContext;
    if (!OriginalAC) return;

    if (OriginalAC.prototype && typeof OriginalAC.prototype.resume === 'function') {
      try {
        var origResume = OriginalAC.prototype.resume;
        OriginalAC.prototype.resume = function () {
          if (window.__tokenGuardMuted) return Promise.resolve();
          return origResume.apply(this, arguments);
        };
      } catch (e) {}
    }

    function WrappedAC() {
      if (window.__tokenGuardMuted) throw new Error('Audio is disabled.');
      var ctx = new OriginalAC(...arguments);
      audioContexts.push(ctx);
      return ctx;
    }
    WrappedAC.prototype = OriginalAC.prototype;
    window.AudioContext = WrappedAC;
    window.webkitAudioContext = WrappedAC;
  })();

  (function hijackPlay() {
    if (!window.HTMLMediaElement) return;
    var origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (window.__tokenGuardMuted) return Promise.resolve();
      return origPlay.apply(this, arguments);
    };
  })();

  (function hijackSpeech() {
    if (!window.speechSynthesis || typeof window.speechSynthesis.speak !== 'function') return;
    try {
      var origSpeak = window.speechSynthesis.speak;
      window.speechSynthesis.speak = function () {
        if (window.__tokenGuardMuted) return;
        return origSpeak.apply(this, arguments);
      };
    } catch (e) {}
  })();

  var currentES = null;
  var stopped = false;
  var revokedShown = false;
  var bannedShown = false;
  var networkOverlay = null;
  var networkFailureShown = false;
  var networkRecoveryTimer = null;
  var networkMonitorTimer = null;
  var backInterceptionInstalled = false;
  var backGuardActive = false;
  var backListenersInstalled = false;
  var retryCount = 3;
  var retryDelay = 1500;
  var networkMonitorDelay = 10000;
  var bfCacheRestoreCheckPending = false;

  function onPopStateBack() {
    if (backGuardActive) {
      try { history.pushState({ __tokenGuardBack: true }, '', location.href); } catch (e) {}
    }
  }

  function onHashChangeBack() {
    if (backGuardActive) {
      try { history.pushState({ __tokenGuardBack: true }, '', location.href); } catch (e) {}
    }
  }

  function onKeyDownBack(e) {
    if (!backGuardActive) return;
    if (e.key === 'BrowserBack' || e.key === 'GoBack' || e.key === 'Backspace' ||
        (e.altKey && e.key === 'ArrowLeft') || (e.metaKey && e.key === 'ArrowLeft') ||
        e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      try { history.pushState({ __tokenGuardBack: true }, '', location.href); } catch (err) {}
    }
  }

  function onBeforeUnloadBack(e) {
    if (!backGuardActive) return;
    e.preventDefault();
    e.returnValue = '';
    return '';
  }

  function getToken() {
    try { return localStorage.getItem(TOKEN_KEY); } catch (e) { return null; }
  }
  function clearToken() {
    try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
  }
  function goCheck() {
    try { window.location.replace(CHECK_URL); }
    catch (e) { try { window.location.href = CHECK_URL; } catch (e2) {} }
  }

  function unmuteAll() {
    if (revokedShown || bannedShown) return;
    window.__tokenGuardMuted = false;

    try {
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
    } catch (e) {}

    function unmuteMedia(root) {
      try {
        root.querySelectorAll('audio, video').forEach(function (el) {
          try {
            el.muted = false;
            el.volume = 1;
          } catch (e) {}
        });
      } catch (e) {}
    }

    unmuteMedia(document);
    try {
      document.querySelectorAll('iframe').forEach(function (frame) {
        try {
          var inner = frame.contentDocument;
          if (inner) unmuteMedia(inner);
        } catch (e) {}
      });
    } catch (e) {}

    audioContexts.forEach(function (ctx) {
      try {
        if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
      } catch (e) {}
    });
  }

  function muteAll() {
    window.__tokenGuardMuted = true;

    function muteMedia(root) {
      try {
        root.querySelectorAll('audio, video').forEach(function (el) {
          try {
            el.muted = true;
            el.volume = 0;
            if (!el.paused) el.pause();
            try { el.currentTime = 0; } catch (e) {}
          } catch (e) {}
        });
      } catch (e) {}
    }

    function muteFrames(doc) {
      try {
        doc.querySelectorAll('iframe').forEach(function (frame) {
          var sameOrigin = false;
          try {
            var inner = frame.contentDocument;
            if (inner) {
              sameOrigin = true;
              muteMedia(inner);
              muteFrames(inner);
            }
          } catch (e) {}
          if (!sameOrigin) {
            try { frame.src = 'about:blank'; } catch (e) {}
          }
        });
      } catch (e) {}
    }

    muteMedia(document);
    muteFrames(document);

    audioContexts.forEach(function (ctx) {
      try { ctx.suspend(); } catch (e) {}
    });

    try {
      if (window.speechSynthesis) window.speechSynthesis.cancel();
    } catch (e) {}

    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen();
      }
    } catch (e) {}

    try {
      document.documentElement.style.overflow = 'hidden';
      document.body.style.overflow = 'hidden';
    } catch (e) {}

    installMuteEnforcement();
  }

  function enforceMuteOnElement(el) {
    if (!window.__tokenGuardMuted || !el) return;
    try {
      el.muted = true;
      el.volume = 0;
      if (el.paused === false) el.pause();
    } catch (e) {}
  }

  function enforceMuteOnTree(root) {
    if (!window.__tokenGuardMuted || !root) return;
    try {
      root.querySelectorAll('audio, video').forEach(enforceMuteOnElement);
    } catch (e) {}
  }

  function installMuteEnforcement() {
    if (muteObserverInstalled) return;
    muteObserverInstalled = true;

    ['play', 'playing', 'volumechange'].forEach(function (name) {
      document.addEventListener(name, function (e) {
        if (window.__tokenGuardMuted && e.target && e.target.tagName &&
            /^(AUDIO|VIDEO)$/i.test(e.target.tagName)) {
          enforceMuteOnElement(e.target);
        }
      }, true);
    });

    if (typeof MutationObserver !== 'undefined') {
      muteObserver = new MutationObserver(function (mutations) {
        if (!window.__tokenGuardMuted) return;
        for (var i = 0; i < mutations.length; i++) {
          var added = mutations[i].addedNodes;
          for (var j = 0; j < added.length; j++) {
            var node = added[j];
            if (node.nodeType !== 1) continue;
            if (/^(AUDIO|VIDEO)$/i.test(node.tagName)) {
              enforceMuteOnElement(node);
            } else {
              enforceMuteOnTree(node);
            }
          }
        }
      });
      try {
        muteObserver.observe(document.documentElement || document, {
          childList: true,
          subtree: true
        });
      } catch (e) {}
    }
  }

  function ensureNetworkOverlay() {
    if (networkOverlay) return networkOverlay;

    networkOverlay = document.createElement('div');
    networkOverlay.id = '__token_guard_network_overlay';
    networkOverlay.style.cssText =
      'position:fixed;inset:0;display:none;align-items:center;justify-content:center;' +
      'background:#0b0f1a;z-index:2147483647;padding:24px;text-align:center;' +
      'font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;color:#e8ecf5;';

    var box = document.createElement('div');
    box.style.cssText =
      'width:min(420px,90vw);padding:28px 24px;border-radius:16px;' +
      'background:#141a26;border:1px solid rgba(255,255,255,.18);' +
      'box-shadow:0 24px 60px rgba(0,0,0,.8);';
    var title = document.createElement('h2');
    title.textContent = '连接到服务器失败';
    title.style.cssText = 'margin:0 0 14px;font-size:20px;color:#ff8f8f;';
    var detail = document.createElement('p');
    detail.style.cssText = 'margin:0;color:#cbd5e8;font-size:14px;line-height:1.7;';
    detail.textContent = '正在后台重新检查连接，恢复后将继续使用当前页面。';
    box.appendChild(title);
    box.appendChild(detail);
    networkOverlay.appendChild(box);
    document.body.appendChild(networkOverlay);
    return networkOverlay;
  }

  function guardHistoryBack() {
    if (backGuardActive) return;
    backGuardActive = true;
    try {
      history.replaceState({ __tokenGuardBack: true }, '', location.href);
      history.pushState({ __tokenGuardBack: true }, '', location.href);
    } catch (e) {}

    if (!backListenersInstalled) {
      window.addEventListener('popstate', onPopStateBack);
      window.addEventListener('hashchange', onHashChangeBack);
      document.addEventListener('keydown', onKeyDownBack, true);
      window.addEventListener('beforeunload', onBeforeUnloadBack);
      backListenersInstalled = true;
    }
  }

  function installBackInterception() {
    backInterceptionInstalled = true;
    guardHistoryBack();
  }

  function disableBackInterception() {
    if (revokedShown || bannedShown) return;
    backGuardActive = false;
    if (backListenersInstalled) {
      window.removeEventListener('popstate', onPopStateBack);
      window.removeEventListener('hashchange', onHashChangeBack);
      document.removeEventListener('keydown', onKeyDownBack, true);
      window.removeEventListener('beforeunload', onBeforeUnloadBack);
      backListenersInstalled = false;
    }
  }

  function showNetworkFailure() {
    if (networkFailureShown) return;
    networkFailureShown = true;
    stopNetworkMonitor();
    stop();
    muteAll();
    installBackInterception();
    ensureNetworkOverlay().style.display = 'flex';
    startNetworkRecovery();
  }

  function stopNetworkMonitor() {
    if (networkMonitorTimer) {
      clearInterval(networkMonitorTimer);
      networkMonitorTimer = null;
    }
  }

  function startNetworkMonitor() {
    if (networkMonitorTimer || networkFailureShown || revokedShown || bannedShown || stopped) return;
    networkMonitorTimer = setInterval(function () {
      if (networkFailureShown || revokedShown || bannedShown || stopped) return;
      checkOnce().then(function (status) {
        if (status === 'retry') showNetworkFailure();
      });
    }, networkMonitorDelay);
  }

  function startNetworkRecovery() {
    if (networkRecoveryTimer) return;
    networkRecoveryTimer = setInterval(function () {
      if (!networkFailureShown) return;
      checkOnce().then(function (status) {
        if (status === 'ok') recoverFromNetworkFailure();
      });
    }, 3000);
  }

  function stopNetworkRecovery() {
    if (networkRecoveryTimer) {
      clearInterval(networkRecoveryTimer);
      networkRecoveryTimer = null;
    }
  }

  function lockDown() {
    stop();
    stopNetworkRecovery();
    if (networkFailureShown) {
      networkFailureShown = false;
      if (networkOverlay) networkOverlay.style.display = 'none';
    }
    muteAll();
    installBackInterception();
  }

  function recoverFromNetworkFailure() {
    if (!networkFailureShown) return;
    stopNetworkRecovery();
    if (revokedShown || bannedShown) {
      networkFailureShown = false;
      if (networkOverlay) networkOverlay.style.display = 'none';
      return;
    }
    networkFailureShown = false;
    if (networkOverlay) networkOverlay.style.display = 'none';
    unmuteAll();
    disableBackInterception();
    stopped = false;
    connectSSE();
    startNetworkMonitor();
  }

  function buildOverlay(id, title, bodyText, withButton) {
    var overlay = document.createElement('div');
    overlay.id = id;
    overlay.style.cssText =
      'position:fixed;inset:0;display:none;align-items:center;justify-content:center;' +
      'background:#0b0f1a;z-index:2147483647;overflow:auto;';

    var box = document.createElement('div');
    box.style.cssText =
      'width:320px;max-width:90vw;padding:26px 22px;border-radius:16px;text-align:center;' +
      'background:#141a26;border:1px solid rgba(255,255,255,.18);' +
      'box-shadow:0 24px 60px rgba(0,0,0,.8);' +
      'font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;color:#e8ecf5;';

    if (title) {
      var h3 = document.createElement('h3');
      h3.textContent = title;
      h3.style.cssText = 'margin:0 0 12px;font-size:16px;color:#ff8f8f;font-weight:600;';
      box.appendChild(h3);
    }

    var p = document.createElement('p');
    p.style.cssText = 'margin:0 0 20px;font-size:14px;line-height:1.7;color:#cbd5e8;word-break:break-word;';
    if (bodyText) {
      p.appendChild(document.createTextNode(bodyText));
      p.appendChild(document.createElement('br'));
    }
    p.appendChild(document.createTextNode('原因：'));

    var reasonEl = document.createElement('b');
    reasonEl.id = id + '_reason';
    reasonEl.style.cssText = 'color:#ffb3b3;font-weight:600;';
    reasonEl.textContent = '原因未给出';
    p.appendChild(reasonEl);
    box.appendChild(p);

    var pTime = document.createElement('p');
    pTime.id = id + '_time';
    pTime.style.cssText = 'margin:8px 0 0;font-size:14px;line-height:1.7;color:#f6ad55;font-weight:600;display:none;';
    box.appendChild(pTime);

    if (withButton) {
      var btn = document.createElement('button');
      btn.textContent = '知道了';
      btn.style.cssText =
        'width:100%;padding:11px;border-radius:10px;border:none;cursor:pointer;' +
        'font-family:inherit;font-size:14px;font-weight:600;' +
        'background:linear-gradient(135deg,#4fd1c5,#3b82f6);color:#06121a;';
      btn.addEventListener('click', function () { goCheck(); });
      box.appendChild(btn);
    }

    overlay.appendChild(box);
    document.body.appendChild(overlay);
    return overlay;
  }

  var revokedOverlay = null;
  var bannedOverlay = null;

  function ensureRevokedOverlay() {
    if (!revokedOverlay) {
      revokedOverlay = buildOverlay(
        '__token_guard_overlay',
        '权限已撤销',
        '本设备使用权限已被撤销。',
        true
      );
    }
    return revokedOverlay;
  }

  function ensureBannedOverlay() {
    if (!bannedOverlay) {
      bannedOverlay = buildOverlay(
        '__token_guard_ban_overlay',
        '本设备已被封禁',
        '',
        false
      );
    }
    return bannedOverlay;
  }

  function showRevoked(reason) {
    if (revokedShown) return;
    revokedShown = true;
    lockDown();
    var el = ensureRevokedOverlay();
    document.getElementById('__token_guard_overlay_reason').textContent = reason || '原因未给出';
    el.style.display = 'flex';
  }

  function showBanned(reason, banUntil) {
    if (bannedShown) return;
    bannedShown = true;
    // 封禁仅用于临时限制访问，不清除 localStorage 中的 token，解封后仍可继续使用。
    lockDown();
    var el = ensureBannedOverlay();
    document.getElementById('__token_guard_ban_overlay_reason').textContent = reason || '原因未给出';
    var timeEl = document.getElementById('__token_guard_ban_overlay_time');
    if (timeEl) {
      timeEl.textContent = banUntil ? '解封时间：' + banUntil : '解封时间：永久封禁';
      timeEl.style.display = 'block';
    }
    el.style.display = 'flex';
  }

  async function checkOnce() {
    var token = getToken();
    if (!token) { goCheck(); return false; }

    try {
      var form = new URLSearchParams();
      form.append('token', token);
      var res = await fetch(CHECK_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        credentials: 'include',
        cache: 'no-store'
      });
      if (!res.ok) return 'retry';
      var data;
      try {
        data = await res.json();
      } catch (e) {
        return 'retry';
      }

      if (data.banned === true) {
        showBanned(data.reason, data.ban_until);
        return 'banned';
      }
      if (data.revoked === true) {
        clearToken();
        showRevoked(data.reason);
        return 'revoked';
      }
      if (data.valid === false) {
        clearToken();
        stop();
        installBackInterception();
        goCheck();
        return 'invalid';
      }
      return data.valid === true ? 'ok' : 'retry';
    } catch (e) {
      return 'retry';
    }
  }

  async function initialCheck() {
    var status = await checkOnce();
    if (status === 'ok' || status === 'banned' || status === 'revoked' || status === 'invalid') {
      return status;
    }

    for (var i = 0; i < retryCount; i++) {
      await new Promise(function (resolve) { setTimeout(resolve, retryDelay); });
      status = await checkOnce();
      if (status !== 'retry') break;
    }
    return status;
  }

  function connectSSE() {
    if (revokedShown || bannedShown || stopped) return;
    var token = getToken();
    if (!token) { goCheck(); return; }

    closeSSE();

    var url = STREAM_API + '?token=' + encodeURIComponent(token);
    var es = new EventSource(url, { withCredentials: true });
    currentES = es;

    es.addEventListener('revoked', function (e) {
      var data = JSON.parse(e.data || '{}');
      clearToken();
      showRevoked(data.reason);
    });

    es.addEventListener('banned', function (e) {
      var data = JSON.parse(e.data || '{}');
      showBanned(data.reason, data.ban_until);
    });

    es.addEventListener('expired', function() {
       clearToken();
       stop();
       installBackInterception();
       goCheck();
    });

    es.onerror = function () {
      if (!revokedShown && !bannedShown && !stopped) {
        checkOnce().then(function (status) {
          if (status === 'retry') showNetworkFailure();
        });
      }
      if (es.readyState === EventSource.CLOSED) {
        currentES = null;
        if (!revokedShown && !bannedShown && !stopped) {
          setTimeout(connectSSE, 5000);
        }
      }
    };
  }

  function closeSSE() {
    if (currentES) {
      try { currentES.close(); } catch (e) {}
      currentES = null;
    }
  }

  async function start() {
    if (revokedShown || bannedShown) return;
    stopped = false;
    var status = await initialCheck();
    if (status === 'ok') {
      connectSSE();
      startNetworkMonitor();
    } else if (status === 'retry') {
      showNetworkFailure();
    }
  }

  function stop() {
    stopped = true;
    stopNetworkMonitor();
    closeSSE();
  }

  document.addEventListener('visibilitychange', function () {
    if (revokedShown || bannedShown) return;
    if (document.visibilityState === 'visible') {
      if (bfCacheRestoreCheckPending) return;
      start();
    } else {
      stop();
    }
  });
  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', function (e) {
    if (!e.persisted || revokedShown || bannedShown) return;
    bfCacheRestoreCheckPending = true;
    checkOnce().then(function (status) {
      bfCacheRestoreCheckPending = false;
      if (status === 'ok') {
        if (networkFailureShown) {
          recoverFromNetworkFailure();
        } else {
          stopped = false;
          connectSSE();
          startNetworkMonitor();
        }
      } else if (status === 'retry') {
        showNetworkFailure();
      }
    });
  });
  window.addEventListener('offline', function () {
    if (!revokedShown && !bannedShown) showNetworkFailure();
  });
  window.addEventListener('online', function () {
    if (networkFailureShown) {
      checkOnce().then(function (status) {
        if (status === 'ok') recoverFromNetworkFailure();
      });
    }
  });

  window.__tokenGuard = {
    start: start,
    stop: stop,
    checkNow: initialCheck
  };

  if (getToken()) {
    if (typeof navigator.onLine === 'boolean' && !navigator.onLine) {
      showNetworkFailure();
    } else {
      start();
    }
  } else {
    goCheck();
  }
})();