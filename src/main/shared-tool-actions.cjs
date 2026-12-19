const { mapNormalizedPoint } = require("../core/computer-actions.cjs");
const { runShellCommand } = require("../core/shell-runner.cjs");
const { controlBrightness, executeClipboardAction, isTaskbarTarget, listOpenWindows, matchWindow } = require("../core/system-tools.cjs");

async function executeSharedToolAction(action, {
  bridge,
  browserBridge,
  clipboard,
  shell,
  overlayController,
  contextMemory,
  mcpClient,
  executionMode = "auto",
  secrets = [],
  signal,
  sessionId,
  captureQuality = 65,
  getFrameBounds,
  onRemembered
} = {}) {
  if (!action || typeof action !== "object") return { handled: false };

  if (action.type === "run_command") {
    const result = await runShellCommand({
      shell: action.shell,
      command: action.command,
      cwd: action.cwd,
      timeoutMs: action.timeoutMs ?? ((action.timeoutSeconds || 15) * 1000),
      secrets,
      signal
    });
    return { handled: true, result };
  }

  if (action.type === "list_windows") {
    const windows = await listOpenWindows({ filter: action.filter, nativeBridge: bridge });
    return { handled: true, result: { count: windows.length, windows } };
  }

  if (action.type === "clipboard_action") {
    const result = executeClipboardAction({ action: action.action, text: action.text }, clipboard);
    return { handled: true, result };
  }

  if (action.type === "open_url") {
    await shell.openExternal(action.url);
    return { handled: true, result: { url: action.url, opened: true } };
  }

  if (action.type === "system_control") {
    if (["brightness_get", "brightness_set", "brightness_delta"].includes(action.action)) {
      const result = await controlBrightness({
        action: action.action,
        value: action.value,
        delta: action.delta
      });
      return { handled: true, result };
    }
    if (!bridge) throw new Error("Anlık sistem/ses kontrolü için yerel C motoru gerekli.");
    const result = await bridge.systemControl({
      action: action.action,
      value: action.value,
      delta: action.delta,
      mute: action.mute
    });
    return { handled: true, result };
  }

  if (action.type === "media_control") {
    if (browserBridge?.isConnected?.()) {
      const result = await browserBridge.execute("media", {
        action: action.action,
        ...(action.rate !== undefined ? { rate: action.rate } : {}),
        ...(action.seconds !== undefined ? { seconds: action.seconds } : {})
      });
      return { handled: true, result };
    }
    if (["play", "pause", "stop"].includes(action.action) && bridge) {
      const sysMap = { play: "media_play", pause: "media_pause", stop: "media_stop" };
      const sysRes = await bridge.systemControl({ action: sysMap[action.action] });
      return {
        handled: true,
        result: {
          ...sysRes,
          fallback: "native_media_key",
          verified: false,
          note: "Tarayıcı eklentisi bağlı değil; yalnızca sistem medya tuşu gönderildi, oynatıcı durumu doğrulanamadı."
        }
      };
    }
    return {
      handled: true,
      result: {
        ok: false,
        executed: false,
        verified: false,
        error: "Tarayıcı eklentisi bağlı değil; oynatıcı hızı/süresi bu yüzden doğrulanamadı."
      }
    };
  }

  if (action.type === "browser_tabs") {
    let result;
    let extensionHandled = false;
    if (browserBridge?.isConnected?.()) {
      try {
        result = await browserBridge.execute("tabs", {
          action: action.action,
          ...(action.index !== undefined ? { index: action.index } : {}),
          ...(action.query !== undefined ? { query: action.query } : {}),
          ...(action.ids !== undefined ? { ids: action.ids } : {})
        });
        extensionHandled = true;
      } catch (extensionError) {
        if (action.action === "close_many") throw extensionError;
      }
    }
    if (!extensionHandled) {
      if (!bridge) throw new Error("İmleçsiz tarayıcı sekme yönetimi için yerel C motoru gerekli.");
      const allowPhysical = executionMode !== "background";
      if (action.action === "close_many") {
        if (!action.query) throw new Error("Tarayıcı eklentisi bağlı değilken çoklu kapatma için anahtar kelime (query) gerekli.");
        result = await bridge.browserTabs({
          action: "close_matching",
          hwnd: action.hwnd || 0,
          query: action.query,
          allowPhysical
        });
        result = { ...result, closedCount: result?.closedCount ?? result?.count };
      } else {
        result = await bridge.browserTabs({
          action: action.action,
          hwnd: action.hwnd || 0,
          index: action.index,
          query: action.query,
          allowPhysical
        });
      }
    }
    if (action.action === "list" && Array.isArray(result?.tabs)) {
      result = { ...result, results: result.tabs };
    }
    return { handled: true, result };
  }

  if (action.type === "inspect_window") {
    if (!bridge) throw new Error("Arka plan UIA incelemesi için yerel C motoru gerekli.");
    let targetHwnd = action.hwnd || 0;
    if (!targetHwnd && action.target) {
      if (isTaskbarTarget(action.target)) {
        targetHwnd = -1;
      } else {
        const windows = await listOpenWindows({ nativeBridge: bridge });
        targetHwnd = matchWindow(windows, { target: action.target }).hwnd;
      }
    }
    const bounds = typeof getFrameBounds === "function" ? (await getFrameBounds()) : {};
    const tree = await bridge.getUiaTree({
      hwnd: targetHwnd,
      maxElements: action.maxElements,
      query: action.query,
      role: action.role,
      includeText: action.includeText === true,
      ...(bounds.screenW ? { originX: bounds.originX, originY: bounds.originY, screenW: bounds.screenW, screenH: bounds.screenH } : {})
    });
    let result = tree;
    let parts;
    if (action.includeScreenshot && tree.hwnd) {
      const shot = await bridge.capture({ mode: "window", hwnd: tree.hwnd, maxWidth: 1280, quality: 65, som: 1 });
      result = {
        ...tree,
        ...(Number.isInteger(shot?.somCount) ? { somCount: shot.somCount } : {}),
        somNote: "Görüntüdeki numaralı kutucuklar ([1], [2], ...) doğrudan UIA elementId değerleridir; koordinat tahmini yapmadan doğrudan uia_action(elementId) çağır."
      };
      if (shot?.jpegBase64) {
        parts = [{
          inlineData: {
            mimeType: "image/jpeg",
            data: shot.jpegBase64,
            displayName: `Arka plan penceresi (SoM etiketli): ${tree.title || tree.processName}`
          }
        }];
      }
    }
    return { handled: true, result, parts };
  }

  if (action.type === "uia_action") {
    if (!bridge) throw new Error("İmleçsiz UIA eylemi için yerel C motoru gerekli.");
    const result = await bridge.uiaAct({
      elementId: action.elementId,
      action: action.action,
      text: action.text,
      direction: action.direction
    });
    return { handled: true, result };
  }

  if (action.type === "scroll") {
    if (action.continuous === "stop") {
      const stopped = overlayController.stopContinuousScroll();
      return { handled: true, result: { stopped, active: false } };
    }
    if (action.continuous === "start") {
      const result = await overlayController.startContinuousScroll({
        direction: action.direction,
        speed: action.speed,
        x: action.x,
        y: action.y,
        maxSeconds: action.maxSeconds,
        ...(sessionId !== undefined ? { sessionId } : {})
      });
      return { handled: true, result };
    }
    overlayController?.stopContinuousScroll?.();
    if (action.zoom) {
      if (!bridge) throw new Error("Yakınlaştırma kaydırması için yerel C motoru gerekli.");
      const scrollOpts = {
        action: "scroll",
        direction: action.direction || "up",
        ticks: action.ticks ?? action.steps ?? 3,
        ...(action.mode ? { mode: action.mode } : {}),
        zoom: 1
      };
      if (Number.isInteger(action.x) && Number.isInteger(action.y)) {
        const bounds = typeof getFrameBounds === "function" ? (await getFrameBounds()) : { originX: 0, originY: 0, screenW: 1920, screenH: 1080 };
        const pt = mapNormalizedPoint(action.x, action.y, bounds.screenW || 1920, bounds.screenH || 1080);
        scrollOpts.x = (bounds.originX || 0) + pt.x;
        scrollOpts.y = (bounds.originY || 0) + pt.y;
      }
      await bridge.sendInput(scrollOpts);
      return { handled: true, result: { ok: true, zoom: true, direction: action.direction || "up", ticks: scrollOpts.ticks } };
    }
    if (!bridge || typeof bridge.scrollWindow !== "function") {
      throw new Error("Arka plan pencere kaydırma için yerel C motoru gerekli.");
    }
    let targetHwnd = action.hwnd || 0;
    if (!targetHwnd && action.target && action.target !== "etkin pencere") {
      try {
        const windows = await listOpenWindows({ nativeBridge: bridge });
        targetHwnd = matchWindow(windows, { target: action.target }).hwnd;
      } catch {}
    }
    let px;
    let py;
    if (Number.isInteger(action.x) && Number.isInteger(action.y)) {
      const bounds = typeof getFrameBounds === "function" ? (await getFrameBounds()) : { originX: 0, originY: 0, screenW: 1920, screenH: 1080 };
      const pt = mapNormalizedPoint(action.x, action.y, bounds.screenW || 1920, bounds.screenH || 1080);
      px = (bounds.originX || 0) + pt.x;
      py = (bounds.originY || 0) + pt.y;
    }
    const result = await bridge.scrollWindow({
      hwnd: targetHwnd,
      direction: action.direction || "down",
      steps: action.steps ?? action.ticks ?? 3,
      mode: action.mode || "large",
      ...(Number.isInteger(px) ? { x: px, y: py } : {})
    });
    return { handled: true, result };
  }

  if (action.type === "annotate_screen") {
    return { handled: true, result: overlayController.handleAnnotateAction(action) };
  }

  if (action.type === "inspect_region") {
    if (!bridge) throw new Error("Bölge yakınlaştırma için yerel C motoru gerekli.");
    const bounds = typeof getFrameBounds === "function" ? (await getFrameBounds()) : { originX: 0, originY: 0, screenW: 1920, screenH: 1080 };
    const screenW = bounds.screenW || 1920;
    const screenH = bounds.screenH || 1080;
    const originX = Number.isFinite(bounds.originX) ? bounds.originX : 0;
    const originY = Number.isFinite(bounds.originY) ? bounds.originY : 0;
    const x1 = Math.max(0, Math.min(980, action.x));
    const y1 = Math.max(0, Math.min(980, action.y));
    const x2 = Math.max(x1 + 20, Math.min(1000, action.x + action.width));
    const y2 = Math.max(y1 + 20, Math.min(1000, action.y + action.height));
    const rx = originX + Math.round((x1 / 1000) * screenW);
    const ry = originY + Math.round((y1 / 1000) * screenH);
    const rw = Math.max(40, Math.round(((x2 - x1) / 1000) * screenW));
    const rh = Math.max(40, Math.round(((y2 - y1) / 1000) * screenH));
    const shot = await bridge.capture({
      mode: "region",
      x: rx,
      y: ry,
      w: rw,
      h: rh,
      maxWidth: 1280,
      quality: captureQuality,
      grid: 1,
      gridX1: x1,
      gridY1: y1,
      gridX2: x2,
      gridY2: y2
    });
    const result = {
      ok: true,
      region: { x: rx, y: ry, width: rw, height: rh },
      normBox: { x1, y1, x2, y2 },
      outputWidth: shot.width,
      outputHeight: shot.height,
      summary: "Bölge yakınlaştırıldı; kenardaki sarı sayılar 0..1000 koordinatlarıdır.",
      hint: "Görselin kenarlarındaki sarı sayılar doğrudan küresel 0..1000 click_at koordinatlarını gösterir."
    };
    const parts = shot?.jpegBase64
      ? [{
          inlineData: {
            mimeType: "image/jpeg",
            data: shot.jpegBase64,
            displayName: "Yakınlaştırılmış ekran bölgesi (küresel 0..1000 cetvelli)"
          }
        }]
      : undefined;
    return { handled: true, result, parts };
  }

  if (action.type === "remember_context") {
    if (!contextMemory) throw new Error("Bağlam hafızası bu ortamda kullanılamıyor.");
    if (action.action === "save") {
      const result = await contextMemory.remember(action.key, action.value);
      if (result?.saved && typeof onRemembered === "function") {
        await onRemembered(result);
      }
      return { handled: true, result };
    }
    if (action.action === "forget") {
      return { handled: true, result: await contextMemory.forget(action.key) };
    }
    return { handled: true, result: { facts: await contextMemory.listFacts() } };
  }

  if (action.type === "mcp_list_tools") {
    if (!mcpClient) throw new Error("Harici MCP istemcisi etkin değil.");
    const tools = await mcpClient.listTools(action.server);
    return { handled: true, result: { count: tools.length, tools } };
  }

  if (action.type === "mcp_call_tool") {
    if (!mcpClient) throw new Error("Harici MCP istemcisi etkin değil.");
    const res = await mcpClient.callTool(action.server, action.tool, action.arguments, { secrets });
    const result = { ok: res.ok, server: res.server, tool: res.tool, text: res.text };
    const parts = Array.isArray(res.images) && res.images.length > 0
      ? res.images.map((img) => ({
          inlineData: { mimeType: img.mimeType, data: img.data, displayName: `MCP (${res.server}/${res.tool})` }
        }))
      : undefined;
    return { handled: true, result, parts };
  }

  return { handled: false };
}

function syncActionSessionContext(sessionContext, { action, result, activeWindow } = {}) {
  if (!sessionContext) return;
  try {
    if (activeWindow) sessionContext.setActiveWindow?.(activeWindow);
    if (!action || !result || typeof result !== "object") return;
    if (action.type === "annotate_screen") {
      if (Array.isArray(result.numbers)) sessionContext.setAnnotations?.(result.numbers);
      else if (action.action === "clear") sessionContext.setAnnotations?.([]);
    }
    if (action.type === "media_control" && result.found) {
      sessionContext.setMedia?.({
        paused: result.paused,
        currentTime: result.currentTime,
        duration: result.duration,
        playbackRate: result.playbackRate
      });
    }
    if (action.type === "browser_tabs") {
      const active = result.activated || (Array.isArray(result.tabs) ? result.tabs.find((tab) => tab?.active) : undefined);
      if (active) sessionContext.setActiveTab?.(active);
      if (Array.isArray(result.tabs)) {
        sessionContext.setTabs?.(result.tabs);
        sessionContext.setSearchResults?.(result.tabs.slice(0, 10));
      }
    }
  } catch {}
}

function isSharedActionVerified(action, result, { screenChanged } = {}) {
  if (!action) return true;
  if (result?.ok === false || result?.verified === false) return false;
  if (action.type === "open_application" && result?.windowFound === false) return false;
  if (action.type === "manage_window" && action.action === "close" && result?.closed === false) return false;
  if (action.type === "system_control" && ["media_play", "media_pause"].includes(action.action) && result?.verified === false) return false;
  if (action.type === "system_control" && action.action === "lock_screen" && result?.locked === false) return false;
  if (action.type === "system_control" && ["sleep", "hibernate"].includes(action.action) && result?.done === false) return false;
  if (action.type === "annotate_screen" && (result?.removed === false || result?.moved === false || result?.updated === false || result?.added === false)) return false;
  if (action.type === "media_control" && (result?.verified === false || result?.ok === false)) return false;
  if (screenChanged === false && ["uia_action", "uia_find_and_act", "browser_tabs", "open_url"].includes(action.type)) return false;
  return true;
}

module.exports = {
  executeSharedToolAction,
  isSharedActionVerified,
  syncActionSessionContext
};
