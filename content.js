// media 控制 content script: 响应 popup 的 播放/暂停 请求。
// 页面里可能有多个 media 元素(主视频+预览视频等),只动"正在播放"的那个;
// 都没在播时动第一个(恢复播放场景)

if (globalThis.__tgsContentLoaded) {
  // already active in this isolated world
} else {
  globalThis.__tgsContentLoaded = true;

  // ---- worker 心跳保活 ----
  // MV3 service worker 闲置 30s 被 Chrome 回收;回收后 _execute_action 快捷键
  // 要先冷启动 worker 才开弹窗(磁盘忙时数秒——"快捷键偶发延迟"的根因)。
  // 消息本身就是 activity,收到即重置休眠计时器:每 25s 一条心跳让 worker 常醒。
  // 仅页面可见时发(后台/冻结标签不发,浏览器闲置时允许 worker 正常休眠省电);
  // worker 重启间隙消息失败(promise 拒绝)静默即可,下一轮自然恢复。
  // 但扩展"重载/更新"后旧页面的扩展上下文被销毁且不可恢复: sendMessage 改为
  // 同步抛 Extension context invalidated(catch 接不住)——预检 runtime.id +
  // try-catch 兜底,命中即停跳,等页面刷新重新注入新 content script
  let lastKeepaliveAt = 0;
  let keepaliveTimer = null;
  function sendKeepalive() {
    if (document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (now - lastKeepaliveAt < 5000) return;
    if (!chrome.runtime?.id) {
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
      return;
    }
    lastKeepaliveAt = now;
    try {
      chrome.runtime.sendMessage({ type: 'keepalive' }).catch(() => {});
    } catch {
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
    }
  }
  keepaliveTimer = setInterval(sendKeepalive, 25000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sendKeepalive();
  });
  window.addEventListener('focus', sendKeepalive);

  // 最后一次鼠标位置(视口坐标) —— ⌘E 唤起独立窗口时, background 来问,
  // 换算成屏幕坐标后把窗口开在指针旁(2026-10-14 用户口径"跟随指针位置唤起,
  // 更方便选中")。passive 监听, 只存数字, 零开销。
  let lastMouse = null; // 没动过就没有位置 —— (0,0) 是假位置, 不如不报
  window.addEventListener('mousemove', (e) => {
    lastMouse = { cx: e.clientX, cy: e.clientY, ts: Date.now() };
  }, { passive: true });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    // 鼠标位置查询: screenX/Y 是内容区在屏幕上的原点, 加视口内偏移 = 指针的
    // 屏幕坐标(background 据此放独立窗口; chrome:// 页没有本脚本, 查询方超时兜底)
    if (msg?.type === 'get-mouse-pos') {
      if (!lastMouse) { sendResponse({ ok: false, reason: 'no-move' }); return; }
      if (Date.now() - lastMouse.ts > 30000) { sendResponse({ ok: false, reason: 'stale' }); return; }
      sendResponse({ ok: true, x: window.screenX + lastMouse.cx, y: window.screenY + lastMouse.cy });
      return;
    }
    // media 控制: 响应 popup 的 播放/暂停 请求。
    // 页面里可能有多个 media 元素(主视频+预览视频等),只动"正在播放"的那个;
    // 都没在播时动第一个(恢复播放场景)
    if (msg?.type === 'toggle-media') {
      const medias = [...document.querySelectorAll('video, audio')];
      if (!medias.length) {
        sendResponse({ ok: false, reason: 'no-media' });
        return;
      }
      const playing = medias.filter(m => !m.paused && !m.ended);
      if (playing.length) {
        playing.forEach(m => m.pause());
        sendResponse({ ok: true, action: 'paused', count: playing.length });
      } else {
        // 恢复播放: 只播第一个(同时播多个会是灾难)
        const target = medias.find(m => m.src || m.currentSrc) || medias[0];
        target.play().then(
          () => sendResponse({ ok: true, action: 'playing' }),
          err => sendResponse({ ok: false, reason: String(err) })
        );
        return true; // play() 是 Promise,异步 sendResponse
      }
      return;
    }

    // 小窗播放(PiP): 找正在播放的视频请求画中画;已在画中画则退出
    if (msg?.type === 'pip') {
      if (document.pictureInPictureElement) {
        // 退出是异步(等 PiP 窗口关闭),必须 return true 保持消息通道,
        // 否则 sendResponse 未送达,popup 会把它当“小窗失败”。
        document.exitPictureInPicture()
          .then(() => sendResponse({ ok: true, action: 'exited' }))
          .catch(e => sendResponse({ ok: false, reason: String(e) }));
        return true;
      }
      const video = [...document.querySelectorAll('video')].find(v => !v.paused && !v.ended)
        || [...document.querySelectorAll('video')].find(v => v.src || v.currentSrc);
      if (!video) { sendResponse({ ok: false, reason: 'no-video' }); return; }
      if (typeof video.requestPictureInPicture !== 'function') {
        sendResponse({ ok: false, reason: 'unsupported' });
        return;
      }
      video.requestPictureInPicture()
        .then(() => sendResponse({ ok: true, action: 'entered' }))
        .catch(e => sendResponse({ ok: false, reason: String(e) }));
      return true; // requestPictureInPicture 是 Promise,异步 sendResponse
    }

    // 媒体 tab 探测(popup 唤起时批量探,命中即回发 media-report 给 popup
    // 补按钮)。判定与 macOS 控制中心同源: 只认 MediaSession——播放器页面
    // 才会注册 metadata(暂停后依然保留),首页预览小视频/广告位不注册,
    // 避免信息流误报。兜底: 正在播放且未静音的元素(个别站点不注册
    // MediaSession,但播放中本就该可控)
    if (msg?.type === 'probe-media') {
      let hit = false;
      if (navigator.mediaSession?.metadata) {
        hit = true;
      } else {
        // 暂停中的视频/音频也认可(用户可能随时恢复): 只要未静音、未播完、有源即可。
        // 仍排除 muted(信息流自动预览/广告位),避免误报。
        hit = [...document.querySelectorAll('video, audio')].some(m =>
          !m.ended && !m.muted && (m.src || m.currentSrc));
      }
      if (hit) chrome.runtime.sendMessage({ type: 'media-report' }).catch(() => {});
      sendResponse({ ok: hit });
      return;
    }
  });
}
