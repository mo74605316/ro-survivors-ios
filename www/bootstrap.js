/**
 * RO Survivors - Dual-Layer Hot-Update Bootstrap & Version Escape Hatch
 *
 * Boot sequence:
 * 1. Read built-in ./version.json (read-only app bundle).
 * 2. Initialize window.ROOfflineIO (ensures Documents/local_save.json exists on first launch).
 * 3. Check Documents/patch/version.json via Capacitor Filesystem.
 *    - If a newer patch exists, configure a W3C Import Map so patched JS/CSS files load
 *      from Documents/patch/ while unchanged JS chunks & all built-in assets/ seamlessly
 *      fall back to the read-only app bundle (with ZERO window.fetch override!).
 *    - If patch loading fails, auto-disable the broken patch build and fall back safely.
 * 4. Mount the lobby corner version badge with a 1.5s long-press escape hatch to restore
 *    the pristine built-in version at any time without touching local_save.json.
 */
(async function bootROSurvivors() {
  'use strict';

  const DEFAULT_BUILTIN = {
    version: '1.0.0',
    build: 1,
    date: '2026-12-05',
    channel: 'builtin',
    entry: 'build/main-B5fPZH1M.js',
    css: 'build/main-hOcO6pzu.css',
    chunks: [],
  };

  async function loadBuiltinMeta() {
    try {
      const res = await fetch('./version.json', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        return Object.assign({}, DEFAULT_BUILTIN, data);
      }
    } catch (err) {
      console.warn('[Bootstrap] Failed to load built-in version.json, using default:', err);
    }
    return Object.assign({}, DEFAULT_BUILTIN);
  }

  function loadStylesheet(href) {
    return new Promise((resolve) => {
      let link = document.getElementById('ro-main-css');
      if (!link) {
        link = document.createElement('link');
        link.id = 'ro-main-css';
        link.rel = 'stylesheet';
        link.crossOrigin = 'anonymous';
        document.head.appendChild(link);
      }
      link.onload = () => resolve(true);
      link.onerror = () => resolve(false);
      link.href = href;
    });
  }

  function injectImportMap(builtinMeta, hot) {
    if (!hot || !hot.active) return;
    const patchedSet = new Set(hot.files || []);
    const allChunks = new Set(builtinMeta.chunks || []);
    for (const f of patchedSet) {
      if (f.startsWith('build/') && f.endsWith('.js')) allChunks.add(f);
    }

    const imports = {};
    const patchBuildScope = {};
    const patchBuildPrefix = `${hot.patchBaseUrl}/build/`;

    for (const rel of allChunks) {
      const builtinUrl = new URL('./' + rel, window.location.href).href;
      const resolvedUrl = patchedSet.has(rel) ? `${hot.patchBaseUrl}/${rel}` : builtinUrl;
      const baseName = rel.slice('build/'.length);

      if (patchedSet.has(rel)) {
        // When built-in main imports ./soul_linker-*.js -> redirect to patch
        imports[builtinUrl] = resolvedUrl;
        imports['./' + rel] = resolvedUrl;
      }
      // When patched main (living under patch/build/) imports ./sibling.js -> resolve to patch or fallback to built-in
      patchBuildScope['./' + baseName] = resolvedUrl;
    }

    const mapObj = {
      imports,
      scopes: {
        [patchBuildPrefix]: patchBuildScope,
      },
    };
    const script = document.createElement('script');
    script.type = 'importmap';
    script.textContent = JSON.stringify(mapObj);
    document.head.appendChild(script);
  }

  function mountVersionBadge(state) {
    if (document.getElementById('ro-ios-ver-badge')) return;

    const style = document.createElement('style');
    style.textContent = `
      #ro-ios-ver-badge {
        position: fixed;
        left: max(10px, env(safe-area-inset-left));
        bottom: max(10px, env(safe-area-inset-bottom));
        z-index: 99990;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 5px 10px;
        border-radius: 999px;
        background: rgba(15, 22, 38, 0.78);
        border: 1px solid rgba(154, 184, 240, 0.35);
        color: #dce8ff;
        font: 700 11px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        letter-spacing: 0.2px;
        backdrop-filter: blur(6px);
        -webkit-backdrop-filter: blur(6px);
        user-select: none;
        -webkit-user-select: none;
        -webkit-touch-callout: none;
        touch-action: none;
        cursor: pointer;
        overflow: hidden;
        transition: opacity 0.2s ease, transform 0.15s ease;
      }
      #ro-ios-ver-badge.ro-hidden {
        opacity: 0;
        pointer-events: none;
      }
      #ro-ios-ver-badge .ro-ver-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #52d68a;
        box-shadow: 0 0 6px rgba(82, 214, 138, 0.7);
        flex-shrink: 0;
      }
      #ro-ios-ver-badge.is-patch .ro-ver-dot {
        background: #ffbe4f;
        box-shadow: 0 0 6px rgba(255, 190, 79, 0.85);
      }
      #ro-ios-ver-badge .ro-ver-fill {
        position: absolute;
        left: 0;
        top: 0;
        bottom: 0;
        width: 0%;
        background: rgba(255, 107, 107, 0.42);
        pointer-events: none;
        transition: none;
      }
      #ro-ios-ver-badge.holding .ro-ver-fill {
        width: 100%;
        transition: width 1.5s linear;
      }
      #ro-ios-ver-badge > span {
        position: relative;
        z-index: 1;
      }
      #ro-ios-ver-toast {
        position: fixed;
        left: max(10px, env(safe-area-inset-left));
        bottom: calc(max(10px, env(safe-area-inset-bottom)) + 36px);
        z-index: 99991;
        padding: 6px 10px;
        border-radius: 8px;
        background: rgba(12, 18, 32, 0.92);
        border: 1px solid rgba(154, 184, 240, 0.35);
        color: #eef4ff;
        font: 600 12px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        max-width: min(320px, 85vw);
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.2s ease;
      }
      #ro-ios-ver-toast.show { opacity: 1; }
      #ro-ios-restore-modal {
        position: fixed;
        inset: 0;
        z-index: 100000;
        display: none;
        align-items: center;
        justify-content: center;
        background: rgba(5, 9, 18, 0.72);
        padding: 16px;
      }
      #ro-ios-restore-modal.open { display: flex; }
      #ro-ios-restore-modal .ro-modal-card {
        width: min(360px, 92vw);
        background: #172033;
        border: 1px solid rgba(154, 184, 240, 0.4);
        border-radius: 12px;
        padding: 16px;
        color: #eef4ff;
        font: 500 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.55);
      }
      #ro-ios-restore-modal h3 {
        margin: 0 0 8px;
        font-size: 16px;
        color: #ffd37a;
      }
      #ro-ios-restore-modal p {
        margin: 0 0 14px;
        color: #cfdcf5;
        font-size: 13px;
      }
      #ro-ios-restore-modal .ro-modal-btns {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
      }
      #ro-ios-restore-modal button {
        border: 1px solid rgba(154, 184, 240, 0.35);
        background: #243250;
        color: #fff;
        border-radius: 8px;
        padding: 8px 14px;
        font: 700 13px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        cursor: pointer;
      }
      #ro-ios-restore-modal button.danger {
        background: #c94242;
        border-color: #ef6b6b;
      }
    `;
    document.head.appendChild(style);

    const badge = document.createElement('button');
    badge.id = 'ro-ios-ver-badge';
    badge.type = 'button';
    if (state.isHotUpdate) badge.classList.add('is-patch');
    badge.setAttribute('aria-label', '版本資訊與長按還原內建版');
    badge.innerHTML = `<i class="ro-ver-fill"></i><span class="ro-ver-dot"></span><span>v${state.version} · ${state.isHotUpdate ? '熱更新' : '內建版'}</span>`;

    const toast = document.createElement('div');
    toast.id = 'ro-ios-ver-toast';

    const modal = document.createElement('div');
    modal.id = 'ro-ios-restore-modal';
    modal.innerHTML = `
      <div class="ro-modal-card">
        <h3>還原內建母版</h3>
        <p>目前運行版本：<b>v${state.version}（${state.isHotUpdate ? '熱更新' : '內建版'}）</b><br/>
        確定要清除 <code>Documents/patch/</code> 熱更新包並還原回內建母版 <b>v${state.builtinVersion}</b> 嗎？<br/>
        <small style="color:#9db4de">※ 不會刪除或影響你的角色存檔 local_save.json。</small></p>
        <div class="ro-modal-btns">
          <button type="button" id="ro-restore-cancel">取消</button>
          <button type="button" class="danger" id="ro-restore-confirm">確定還原並重啟</button>
        </div>
      </div>
    `;

    document.body.appendChild(badge);
    document.body.appendChild(toast);
    document.body.appendChild(modal);

    let toastTimer = 0;
    function showToast(msg) {
      toast.textContent = msg;
      toast.classList.add('show');
      window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => toast.classList.remove('show'), 2600);
    }

    const HOLD_MS = 1500;
    let holdTimer = 0;
    let didTriggerHold = false;

    function startHold(e) {
      e.preventDefault();
      didTriggerHold = false;
      badge.classList.add('holding');
      window.clearTimeout(holdTimer);
      holdTimer = window.setTimeout(() => {
        didTriggerHold = true;
        badge.classList.remove('holding');
        modal.classList.add('open');
      }, HOLD_MS);
    }

    function cancelHold(showHint) {
      window.clearTimeout(holdTimer);
      badge.classList.remove('holding');
      if (showHint && !didTriggerHold) {
        showToast(
          state.isHotUpdate
            ? `目前為熱更新 v${state.version}（長按 1.5 秒可還原內建版 v${state.builtinVersion}）`
            : `目前為內建母版 v${state.version}（長按 1.5 秒可強制重置熱更新快取）`
        );
      }
    }

    badge.addEventListener('pointerdown', startHold);
    badge.addEventListener('pointerup', () => cancelHold(true));
    badge.addEventListener('pointercancel', () => cancelHold(false));
    badge.addEventListener('pointerleave', () => cancelHold(false));

    modal.querySelector('#ro-restore-cancel').addEventListener('click', () => {
      modal.classList.remove('open');
    });
    modal.querySelector('#ro-restore-confirm').addEventListener('click', async () => {
      modal.classList.remove('open');
      showToast('正在還原內建版本…');
      if (window.ROOfflineIO && window.ROOfflineIO.restoreBuiltin) {
        await window.ROOfflineIO.restoreBuiltin(true);
      } else {
        window.location.reload();
      }
    });

    // Auto-hide badge during active combat (#hud visible) so it stays strictly in splash/charselect/lobby
    function syncVisibility() {
      const hud = document.getElementById('hud');
      const inCombat = !!(hud && !hud.classList.contains('hidden'));
      badge.classList.toggle('ro-hidden', inCombat);
    }
    syncVisibility();
    const hudEl = document.getElementById('hud');
    if (hudEl && typeof MutationObserver !== 'undefined') {
      new MutationObserver(syncVisibility).observe(hudEl, { attributes: true, attributeFilter: ['class'] });
    }
  }

  // ---- Main Boot Pipeline ----
  const builtinMeta = await loadBuiltinMeta();

  if (window.ROOfflineIO && typeof window.ROOfflineIO.init === 'function') {
    await window.ROOfflineIO.init();
  }

  let hot = { active: false };
  if (window.ROOfflineIO && typeof window.ROOfflineIO.detectHotUpdate === 'function') {
    hot = await window.ROOfflineIO.detectHotUpdate(builtinMeta);
  }

  const patchedSet = new Set((hot && hot.files) || []);
  const activeVersion = hot.active && hot.patchMeta && hot.patchMeta.version
    ? String(hot.patchMeta.version)
    : String(builtinMeta.version);
  const activeBuild = hot.active && hot.patchMeta && hot.patchMeta.build
    ? Number(hot.patchMeta.build)
    : Number(builtinMeta.build);

  window.ROAppVersion = {
    version: activeVersion,
    build: activeBuild,
    isHotUpdate: !!hot.active,
    builtinVersion: String(builtinMeta.version),
    builtinBuild: Number(builtinMeta.build),
    patchMeta: hot.active ? hot.patchMeta : null,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => mountVersionBadge(window.ROAppVersion), { once: true });
  } else {
    mountVersionBadge(window.ROAppVersion);
  }

  // Apply Import Map + CSS + Entry Module (with automatic fallback to built-in on error)
  try {
    if (hot.active) {
      injectImportMap(builtinMeta, hot);
    }
    const cssHref = hot.active && patchedSet.has(builtinMeta.css)
      ? `${hot.patchBaseUrl}/${builtinMeta.css}`
      : `./${builtinMeta.css}`;
    await loadStylesheet(cssHref);

    const entryHref = hot.active && patchedSet.has(builtinMeta.entry)
      ? `${hot.patchBaseUrl}/${builtinMeta.entry}`
      : `./${builtinMeta.entry}`;
    await import(entryHref);
  } catch (err) {
    console.error('[Bootstrap] Failed to start game entry:', err);
    if (hot.active && window.ROOfflineIO) {
      console.warn('[Bootstrap] Hot-update failed! Marking disabled and falling back to built-in...');
      await window.ROOfflineIO.markPatchDisabled(hot.patchMeta && hot.patchMeta.build);
      window.location.reload();
      return;
    }
    throw err;
  }
})();
