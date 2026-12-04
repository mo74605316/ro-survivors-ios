/**
 * RO Survivors - Native iOS Offline I/O Layer (Capacitor Filesystem)
 *
 * Design principles:
 * 1. NEVER overrides global window.fetch or XMLHttpRequest.
 * 2. Directly serves the game's internal API dispatcher (et / lobbies / offline WS)
 *    with 1:1 schema compatibility against PC local_save.json & local_presets.json.
 * 3. In Capacitor Native iOS (window.Capacitor?.isNativePlatform()), persists directly
 *    to Directory.Documents/local_save.json via @capacitor/filesystem so files appear
 *    in iOS Files App -> "On My iPhone / RO Survivors".
 * 4. Supports dual-layer hot-update discovery at Directory.Documents/patch/version.json.
 */
(function () {
  'use strict';

  const SAVE_FILENAME = 'local_save.json';
  const PRESETS_FILENAME = 'local_presets.json';
  const PATCH_DIR = 'patch';
  const PATCH_VERSION_PATH = 'patch/version.json';
  const PATCH_DISABLED_KEY = 'ro_ios_patch_disabled_build';
  const WEB_FS_PREFIX = 'ro_ios_documents::';

  const STAGE_BOSS_CAPS = {
    prontera: { eclipse: 1, toad: 1, dragon_fly: 1, vocal: 1, mastering: 1 },
    sewer: { golden_thief_bug: 1, cramp: 1, tarou_plague: 1 },
    sunken: { drake: 1, ghostring: 1, whisper: 1 },
    byalan: { kraken: 1, king_dramoh: 1, strouf: 1 },
    payon: { eddga: 1, angeling: 1, deviling: 1, vagabond_wolf: 1 },
    payon_cave: { moonlight: 1, cat_o_nine_tail: 1, sohee: 1 },
    prt_castle: { high_orc: 1, orc_hero: 1, orc_lord: 1 },
    geffen: { goblin_leader: 1, kobold_leader: 1, doppelganger: 1 },
    goblin_camp: { goblin_leader: 1, steam_goblin: 1 },
    goblin_throne: { goblin_king: 1, goblin_king_t: 1 },
    louyang: { bacsojin: 1, dark_snake_lord: 1 },
    pyramid: { osiris: 1, amon_ra: 1 },
    osiris: { osiris: 1 },
    ghostring: { ghostring: 1 },
    deviling: { deviling: 1 },
  };

  function isNative() {
    try {
      return !!(
        window.Capacitor &&
        typeof window.Capacitor.isNativePlatform === 'function' &&
        window.Capacitor.isNativePlatform()
      );
    } catch (_) {
      return false;
    }
  }

  function getFilesystem() {
    if (window.__RO_MOCK_FS__) return window.__RO_MOCK_FS__;
    try {
      const cap = window.Capacitor;
      if (!cap || !cap.Plugins) return null;
      return cap.Plugins.Filesystem || null;
    } catch (_) {
      return null;
    }
  }

  function convertFileSrc(uri) {
    if (window.__RO_MOCK_CONVERT_SRC__) return window.__RO_MOCK_CONVERT_SRC__(uri);
    try {
      if (window.Capacitor && typeof window.Capacitor.convertFileSrc === 'function') {
        return window.Capacitor.convertFileSrc(uri);
      }
    } catch (_) {}
    return uri;
  }

  // ---- Low-level Document Storage Adapter (Capacitor Filesystem / Web Fallback) ----
  async function docReadText(relPath) {
    const fs = getFilesystem();
    if (fs && (isNative() || window.__RO_MOCK_FS__)) {
      try {
        const res = await fs.readFile({
          path: relPath,
          directory: 'DOCUMENTS',
          encoding: 'utf8',
        });
        return typeof res.data === 'string' ? res.data : '';
      } catch (_) {
        return null;
      }
    }
    try {
      return window.localStorage.getItem(WEB_FS_PREFIX + relPath);
    } catch (_) {
      return null;
    }
  }

  async function docWriteText(relPath, content) {
    const fs = getFilesystem();
    if (fs && (isNative() || window.__RO_MOCK_FS__)) {
      await fs.writeFile({
        path: relPath,
        data: content,
        directory: 'DOCUMENTS',
        encoding: 'utf8',
        recursive: true,
      });
      return;
    }
    try {
      window.localStorage.setItem(WEB_FS_PREFIX + relPath, content);
    } catch (_) {}
  }

  async function docDeleteFile(relPath) {
    const fs = getFilesystem();
    if (fs && (isNative() || window.__RO_MOCK_FS__)) {
      try {
        await fs.deleteFile({ path: relPath, directory: 'DOCUMENTS' });
      } catch (_) {}
      return;
    }
    try {
      window.localStorage.removeItem(WEB_FS_PREFIX + relPath);
    } catch (_) {}
  }

  async function docRmdir(relPath) {
    const fs = getFilesystem();
    if (fs && (isNative() || window.__RO_MOCK_FS__)) {
      try {
        await fs.rmdir({ path: relPath, directory: 'DOCUMENTS', recursive: true });
      } catch (_) {}
      return;
    }
    try {
      const prefix = WEB_FS_PREFIX + relPath + '/';
      for (const k of Object.keys(window.localStorage)) {
        if (k === WEB_FS_PREFIX + relPath || k.startsWith(prefix)) {
          window.localStorage.removeItem(k);
        }
      }
    } catch (_) {}
  }

  async function docGetUrl(relPath) {
    const fs = getFilesystem();
    if (fs && (isNative() || window.__RO_MOCK_FS__)) {
      try {
        const res = await fs.getUri({ path: relPath, directory: 'DOCUMENTS' });
        if (res && res.uri) return convertFileSrc(res.uri);
      } catch (_) {}
    }
    return null;
  }

  // ---- Pure JS LocalGameState (1:1 compatible with PC local_server.py) ----
  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h >>> 0);
  }

  function randomTokenSuffix(len) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let out = '';
    try {
      const buf = new Uint8Array(len);
      window.crypto.getRandomValues(buf);
      for (let i = 0; i < len; i++) out += chars[buf[i] % chars.length];
      return out;
    } catch (_) {
      for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
      return out;
    }
  }

  function isUnfinishedRunKey(key) {
    return typeof key === 'string' && (key.startsWith('run.v1.') || key.startsWith('ro-survivors.run.v1.'));
  }

  function stripUnfinishedRunsFromDoc(doc) {
    if (!doc || typeof doc !== 'object') return false;
    let removed = false;
    for (const k of Object.keys(doc)) {
      if (isUnfinishedRunKey(k)) {
        delete doc[k];
        removed = true;
      }
    }
    return removed;
  }

  function stripUnfinishedRunsFromStore(store) {
    if (!store || typeof store !== 'object' || !store.accounts || typeof store.accounts !== 'object') {
      return false;
    }
    let removed = false;
    for (const acct of Object.values(store.accounts)) {
      if (acct && typeof acct === 'object' && acct.doc && typeof acct.doc === 'object') {
        if (stripUnfinishedRunsFromDoc(acct.doc)) removed = true;
      }
    }
    return removed;
  }

  function wrapSingleToMulti(single) {
    const uname = String(single.name || 'player');
    const key = uname.toLowerCase();
    return {
      multi_account: true,
      active_default: key,
      accounts: { [key]: single },
    };
  }

  function buildMs008Mail(atMs, read, claimed) {
    return {
      id: 217769,
      at: atMs || 1796200663188,
      kind: 'gift',
      title: {
        es: 'Desafío de Ms008',
        en: "Ms008's Challenge",
        zh: 'Ms008的挑戰',
      },
      body: {
        es: 'Has vencido a todos los jefes del Desafío de Ms008. Aquí tienes tu premio: una Baphomet Card [Premio].',
        en: "You defeated every boss in Ms008's Challenge. Here is your prize: a Baphomet Card [Prize].",
        zh: '你擊敗了Ms008的挑戰中的所有首領。這是你的獎品：巴風特卡片[獎品]。',
      },
      attach: {
        cards: { '94147': 1 },
      },
      read: !!read,
      claimed: !!claimed,
    };
  }

  function mailPendingCount(list) {
    if (!Array.isArray(list)) return 0;
    return list.filter((m) => m && typeof m === 'object' && m.attach && !m.claimed).length;
  }

  let _initialized = false;
  let _initPromise = null;
  let _writeChain = Promise.resolve();
  let _store = { multi_account: true, active_default: '', accounts: {} };
  let _presets = {};
  const _sessions = new Map();
  let _runSeq = 20000000 + (Math.floor(Date.now() / 1000) % 100000);

  function normalizeStore(raw) {
    if (!raw || typeof raw !== 'object') {
      return { multi_account: true, active_default: '', accounts: {} };
    }
    if (raw.multi_account && raw.accounts && typeof raw.accounts === 'object') {
      const norm = {};
      for (const [k, v] of Object.entries(raw.accounts)) {
        if (v && typeof v === 'object') norm[k.toLowerCase()] = v;
      }
      return {
        ...raw,
        multi_account: true,
        active_default: raw.active_default ? String(raw.active_default).toLowerCase() : '',
        accounts: norm,
      };
    }
    if (raw.doc && typeof raw.doc === 'object') {
      return wrapSingleToMulti(raw);
    }
    return { multi_account: true, active_default: '', accounts: {} };
  }

  function enqueueWrite(fn) {
    _writeChain = _writeChain.then(fn, fn);
    return _writeChain;
  }

  async function persistStore() {
    stripUnfinishedRunsFromStore(_store);
    const serialized = JSON.stringify(_store, null, 2);
    return enqueueWrite(() => docWriteText(SAVE_FILENAME, serialized));
  }

  async function persistPresets() {
    const serialized = JSON.stringify(_presets, null, 2);
    return enqueueWrite(() => docWriteText(PRESETS_FILENAME, serialized));
  }

  async function loadStoreFromDisk(createIfMissing) {
    const rawText = await docReadText(SAVE_FILENAME);
    if (rawText !== null && rawText.trim() !== '') {
      try {
        const parsed = JSON.parse(rawText);
        _store = normalizeStore(parsed);
        if (stripUnfinishedRunsFromStore(_store)) {
          await persistStore();
        }
        return _store;
      } catch (err) {
        console.warn('[ROOfflineIO] Failed to parse local_save.json, re-initializing:', err);
      }
    }
    if (createIfMissing) {
      _store = { multi_account: true, active_default: '', accounts: {} };
      await persistStore();
    }
    return _store;
  }

  async function loadPresetsFromDisk() {
    const rawText = await docReadText(PRESETS_FILENAME);
    if (rawText && rawText.trim()) {
      try {
        const parsed = JSON.parse(rawText);
        if (parsed && typeof parsed === 'object') {
          _presets = parsed;
          return _presets;
        }
      } catch (_) {}
    }
    _presets = {};
    return _presets;
  }

  async function init() {
    if (_initialized) return _store;
    if (_initPromise) return _initPromise;
    _initPromise = (async () => {
      await loadStoreFromDisk(true);
      await loadPresetsFromDisk();
      _initialized = true;
      return _store;
    })();
    return _initPromise;
  }

  function newAccountEntry(username) {
    const existingIds = new Set(
      Object.values(_store.accounts || {})
        .map((a) => Number(a && a.id) || 0)
        .filter((n) => n > 0)
    );
    let uid = 300000 + (hashString(username.toLowerCase()) % 500000);
    while (existingIds.has(uid)) uid++;
    return {
      id: uid,
      name: username,
      rev: 1,
      doc: {
        'account.v1': JSON.stringify({
          inventory: [],
          cards: {},
          kafra: 0,
          materials: {},
          unlocks: [
            'swordsman', 'mage', 'archer', 'acolyte', 'thief', 'merchant',
            'taekwon', 'ninja', 'gunslinger',
            'knight', 'crusader', 'wizard', 'sage', 'hunter', 'bard', 'dancer',
            'priest', 'monk', 'assassin', 'rogue', 'blacksmith', 'alchemist',
            'star_gladiator', 'soul_linker',
          ],
        }),
        'characters.v1': '[]',
        'cosmetics.v1': JSON.stringify({ owned: [], worn: {} }),
        'pets.v1': JSON.stringify({ pets: {} }),
        'achievements.v1': '{}',
      },
      px: 1,
      trade: { uids: [], bound: [], kafra: 0, cards: {}, ores: {} },
      recovery: 'declined',
    };
  }

  function resolveAccountKey(sessionToken, explicitName) {
    const accounts = _store.accounts || (_store.accounts = {});
    if (explicitName && String(explicitName).trim()) {
      return String(explicitName).trim().toLowerCase();
    }
    if (sessionToken && String(sessionToken).trim()) {
      const tok = String(sessionToken).trim();
      if (_sessions.has(tok)) return _sessions.get(tok);
      if (tok.startsWith('loc.')) {
        const parts = tok.split('.');
        if (parts.length >= 2 && parts[1]) return parts[1].toLowerCase();
      }
    }
    const defKey = String(_store.active_default || '').toLowerCase();
    if (defKey && accounts[defKey]) return defKey;
    const keys = Object.keys(accounts);
    if (keys.length) return keys[0];
    return 'player';
  }

  async function getOrCreateAccount(key, displayName) {
    const accounts = _store.accounts || (_store.accounts = {});
    if (!accounts[key]) {
      accounts[key] = newAccountEntry(displayName || key);
      await persistStore();
    }
    return accounts[key];
  }

  function ensureMailInitialized(acct) {
    let changed = false;
    if (!Array.isArray(acct.mail)) {
      acct.mail = [];
      changed = true;
      if (!acct.mail_217769_deleted) {
        acct.mail.push(buildMs008Mail(null, false, !!acct.arena_prize_claimed));
      }
    }
    return changed;
  }

  function parseEndpoint(endpoint) {
    const str = String(endpoint || '').replace(/^\/+/, '').replace(/^api\/+/, '');
    const qIdx = str.indexOf('?');
    const path = qIdx >= 0 ? str.slice(0, qIdx) : str;
    const qs = qIdx >= 0 ? new URLSearchParams(str.slice(qIdx + 1)) : new URLSearchParams();
    return { path, qs };
  }

  async function handleApi(method, endpoint, body, sessionToken) {
    await init();
    const m = String(method || 'GET').toUpperCase();
    const { path, qs } = parseEndpoint(endpoint);
    const payload = body && typeof body === 'object' ? body : {};

    // 0. List accounts (refresh from disk so user dropping local_save.json via Files App is picked up!)
    if (path === 'accounts' && m === 'GET') {
      await loadStoreFromDisk(false);
      const list = Object.entries(_store.accounts || {}).map(([k, v]) => {
        let chars = [];
        try {
          const parsed = JSON.parse((v && v.doc && v.doc['characters.v1']) || '[]');
          if (Array.isArray(parsed)) chars = parsed.map((c) => c && c.name).filter(Boolean);
        } catch (_) {}
        return {
          key: k,
          name: (v && v.name) || k,
          id: v && v.id,
          rev: v && v.rev,
          characters: chars,
        };
      });
      return { ok: true, status: 200, body: { accounts: list } };
    }

    // 1. Login / Register (passwordless local multi-account)
    if ((path === 'login' || path === 'register') && m === 'POST') {
      await loadStoreFromDisk(false);
      const allowCreate = !!payload.create || path === 'register';
      const rawName = String(payload.name || payload.username || '').trim();
      if (!rawName) {
        return { ok: false, status: 400, body: { error: 'bad', message: '請輸入帳號' } };
      }
      const key = rawName.toLowerCase();
      const accounts = _store.accounts || (_store.accounts = {});
      let acct;
      if (!accounts[key]) {
        if (!allowCreate) {
          return { ok: false, status: 404, body: { error: 'not_found', name: rawName } };
        }
        acct = await getOrCreateAccount(key, rawName);
      } else {
        acct = accounts[key];
      }
      _store.active_default = key;
      await persistStore();

      const prefix = `loc.${key}.`;
      const token = (prefix + randomTokenSuffix(Math.max(12, 43 - prefix.length))).slice(0, Math.max(43, prefix.length + 12));
      _sessions.set(token, key);
      return {
        ok: true,
        status: 200,
        body: {
          token,
          id: Number(acct.id) || 300001,
          name: String(acct.name || key),
          recovery: acct.recovery || 'declined',
        },
      };
    }

    if (path === 'logout' && m === 'POST') {
      return { ok: true, status: 200, body: { ok: true } };
    }

    // 2. GET /api/save
    if (path === 'save' && m === 'GET') {
      await loadStoreFromDisk(false);
      const explicitUser = qs.get('user');
      const key = resolveAccountKey(sessionToken, explicitUser);
      const acct = await getOrCreateAccount(key);
      if (stripUnfinishedRunsFromDoc(acct.doc)) {
        await persistStore();
      }
      return { ok: true, status: 200, body: deepClone(acct) };
    }

    // 3. PUT / POST /api/save
    if (path === 'save' && (m === 'PUT' || m === 'POST')) {
      const key = resolveAccountKey(sessionToken);
      const acct = await getOrCreateAccount(key);
      const curRev = Number(acct.rev) || 0;
      const reqRev = payload.rev;

      if (Number.isInteger(reqRev) && reqRev < curRev) {
        return {
          ok: false,
          status: 409,
          body: {
            error: 'conflict',
            rev: curRev,
            doc: deepClone(acct.doc || {}),
          },
        };
      }

      const doc = acct.doc && typeof acct.doc === 'object' ? acct.doc : (acct.doc = {});
      if (payload.wipe) {
        for (const k of Object.keys(doc)) delete doc[k];
      }

      const applyMap = (src) => {
        if (!src || typeof src !== 'object') return;
        for (const [k, v] of Object.entries(src)) {
          if (isUnfinishedRunKey(k) || v === null || v === undefined) {
            delete doc[k];
          } else {
            doc[k] = typeof v === 'string' ? v : JSON.stringify(v);
          }
        }
      };
      applyMap(payload.doc);
      applyMap(payload.patch);

      if (Array.isArray(payload.drop)) {
        for (const k of payload.drop) {
          if (typeof k === 'string') delete doc[k];
        }
      }

      stripUnfinishedRunsFromDoc(doc);
      acct.rev = curRev + 1;
      await persistStore();
      return {
        ok: true,
        status: 200,
        body: {
          rev: acct.rev,
          px: acct.px !== undefined ? acct.px : 1,
          trade: acct.trade || { uids: [], bound: [], kafra: 0, cards: {}, ores: {} },
        },
      };
    }

    // 4. POST /api/run
    if (path === 'run' && m === 'POST') {
      _runSeq += 1;
      const stage = String(payload.stage || 'prontera');
      let multVal = parseInt(payload.mult, 10);
      if (!Number.isFinite(multVal) || multVal < 1) multVal = 1;
      const bossCap = deepClone(STAGE_BOSS_CAPS[stage] || { boss: 1 });
      const cap = {
        mob: Math.max(4, 4 * multVal),
        card: Math.max(9, 9 * multVal),
        boss: bossCap,
      };
      const seed = 100000000 + Math.floor(Math.random() * 2000000000);
      return { ok: true, status: 200, body: { run: _runSeq, cap, seed } };
    }

    // 5. Lobbies
    if (path === 'lobbies' && m === 'GET') {
      return {
        ok: true,
        status: 200,
        body: {
          lobbies: [
            {
              id: 1,
              name: 'Asgard (Offline)',
              plaza: 1,
              max: 1500,
              queue: 0,
              up: true,
              state: 'ok',
            },
          ],
        },
      };
    }

    // 6. Mail & Arena Prize
    if (path === 'mail' && m === 'GET') {
      const key = resolveAccountKey(sessionToken);
      const acct = await getOrCreateAccount(key);
      if (ensureMailInitialized(acct)) await persistStore();
      return {
        ok: true,
        status: 200,
        body: { mail: deepClone(acct.mail || []), pending: mailPendingCount(acct.mail) },
      };
    }

    if (path === 'mail/read' && m === 'POST') {
      const key = resolveAccountKey(sessionToken);
      const acct = await getOrCreateAccount(key);
      ensureMailInitialized(acct);
      let dirty = false;
      for (const item of acct.mail || []) {
        if (item && !item.read) {
          item.read = true;
          dirty = true;
        }
      }
      if (dirty) await persistStore();
      return { ok: true, status: 200, body: { ok: true } };
    }

    if (path === 'mail/delete' && m === 'POST') {
      const key = resolveAccountKey(sessionToken);
      const acct = await getOrCreateAccount(key);
      ensureMailInitialized(acct);
      const targetId = Number.isFinite(Number(payload.id)) ? Number(payload.id) : payload.id;
      const before = (acct.mail || []).length;
      acct.mail = (acct.mail || []).filter((item) => item && item.id !== targetId);
      if (acct.mail.length !== before) {
        if (targetId === 217769) acct.mail_217769_deleted = true;
        await persistStore();
      }
      return {
        ok: true,
        status: 200,
        body: { mail: deepClone(acct.mail || []), pending: mailPendingCount(acct.mail) },
      };
    }

    if (path === 'arena-prize' && m === 'POST') {
      const key = resolveAccountKey(sessionToken);
      const acct = await getOrCreateAccount(key);
      ensureMailInitialized(acct);
      if (acct.arena_prize_claimed || acct.arena_prize_sent) {
        return { ok: true, status: 200, body: { got: 0 } };
      }
      acct.arena_prize_sent = true;
      acct.mail_217769_deleted = false;
      const existing = (acct.mail || []).find((item) => item && item.id === 217769);
      if (existing) {
        existing.at = Date.now();
        existing.read = false;
        existing.claimed = false;
      } else {
        acct.mail.unshift(buildMs008Mail(Date.now(), false, false));
      }
      await persistStore();
      return { ok: true, status: 200, body: { got: 1 } };
    }

    // 7. POST /api/op
    if (path === 'op' && m === 'POST') {
      const op = payload.op;
      const key = resolveAccountKey(sessionToken);
      const acct = await getOrCreateAccount(key);
      if (op === 'mail') {
        ensureMailInitialized(acct);
        const targetId = Number.isFinite(Number(payload.id)) ? Number(payload.id) : payload.id;
        const target = (acct.mail || []).find((item) => item && item.id === targetId);
        if (!target || target.claimed || !target.attach) {
          return { ok: false, status: 400, body: { error: 'missing' } };
        }
        if (targetId === 217769 && acct.arena_prize_claimed) {
          target.claimed = true;
          await persistStore();
          return { ok: false, status: 400, body: { error: 'missing' } };
        }
        const doc = acct.doc || (acct.doc = {});
        let accV1 = {};
        try {
          accV1 = JSON.parse(doc['account.v1'] || '{}') || {};
        } catch (_) {
          accV1 = {};
        }
        const attach = target.attach || {};
        if (attach.cards && typeof attach.cards === 'object') {
          accV1.cards = accV1.cards || {};
          for (const [cid, qty] of Object.entries(attach.cards)) {
            const q = parseInt(qty, 10) || 0;
            if (q > 0) accV1.cards[String(cid)] = (parseInt(accV1.cards[String(cid)], 10) || 0) + q;
          }
        }
        if (attach.kafra) {
          accV1.kafra = (parseInt(accV1.kafra, 10) || 0) + (parseInt(attach.kafra, 10) || 0);
        }
        if (attach.materials && typeof attach.materials === 'object') {
          accV1.materials = accV1.materials || {};
          for (const [mid, qty] of Object.entries(attach.materials)) {
            const q = parseInt(qty, 10) || 0;
            if (q > 0) accV1.materials[String(mid)] = (parseInt(accV1.materials[String(mid)], 10) || 0) + q;
          }
        }
        if (attach.jewels && typeof attach.jewels === 'object') {
          accV1.jewels = accV1.jewels || {};
          for (const [jid, qty] of Object.entries(attach.jewels)) {
            const q = parseInt(qty, 10) || 0;
            if (q > 0) accV1.jewels[String(jid)] = (parseInt(accV1.jewels[String(jid)], 10) || 0) + q;
          }
        }
        doc['account.v1'] = JSON.stringify(accV1);
        target.claimed = true;
        target.read = true;
        if (targetId === 217769) {
          acct.arena_prize_claimed = true;
          acct.arena_prize_sent = true;
        }
        acct.rev = (Number(acct.rev) || 0) + 1;
        await persistStore();
        return {
          ok: true,
          status: 200,
          body: { rev: acct.rev, doc: deepClone(doc), trade: acct.trade || {} },
        };
      }
      if (op === 'runstate') {
        return { ok: true, status: 200, body: { s: 'open' } };
      }
      if (op === 'loot') {
        return {
          ok: true,
          status: 200,
          body: {
            rev: acct.rev || 1,
            doc: deepClone(acct.doc || {}),
            trade: acct.trade || {},
            granted: { gear: [], cards: [], eggs: [] },
          },
        };
      }
      return {
        ok: true,
        status: 200,
        body: { ok: true, rev: acct.rev || 1, doc: deepClone(acct.doc || {}), trade: acct.trade || {} },
      };
    }

    // 8. Endless / Ladder / Rare
    if (path === 'endless' && m === 'GET') {
      return {
        ok: true,
        status: 200,
        body: {
          progress: { reached: 1, best: 0, earned: 0, spent: 0, ups: {}, skills: [] },
          bestScore: 0,
          suspended: null,
          pending: { runs: 0, points: 0 },
        },
      };
    }
    if (path === 'ladder' && m === 'GET') {
      return { ok: true, status: 200, body: { season: 'all', rows: [], me: [] } };
    }
    if (path === 'rare' && m === 'POST') {
      return { ok: true, status: 200, body: { rare: true } };
    }

    // 9. Presets (Documents/local_presets.json)
    if (path === 'presets' && m === 'GET') {
      await loadPresetsFromDisk();
      const charId = qs.get('char') || '';
      return { ok: true, status: 200, body: { presets: deepClone(_presets[charId] || {}) } };
    }
    if (path === 'presets/forget' && m === 'POST') {
      const charId = String(payload.char || '');
      delete _presets[charId];
      await persistPresets();
      return { ok: true, status: 200, body: { ok: true } };
    }
    if (path === 'presets/save' && m === 'POST') {
      const charId = String(payload.char || '');
      const slot = String(payload.slot !== undefined && payload.slot !== null ? payload.slot : '');
      const cMap = _presets[charId] || (_presets[charId] = {});
      if (payload.data === null || payload.data === undefined) {
        delete cMap[slot];
      } else {
        cMap[slot] = payload.data;
      }
      await persistPresets();
      return { ok: true, status: 200, body: { ok: true } };
    }
    if (path === 'presets/rename' && m === 'POST') {
      const charId = String(payload.char || '');
      const slot = String(payload.slot !== undefined && payload.slot !== null ? payload.slot : '');
      const cMap = _presets[charId] || (_presets[charId] = {});
      if (cMap[slot] && typeof cMap[slot] === 'object') {
        if (payload.name) cMap[slot].name = payload.name;
        else delete cMap[slot].name;
      }
      await persistPresets();
      return { ok: true, status: 200, body: { name: payload.name || null } };
    }

    // 10. Telemetry / misc harmless endpoints
    return { ok: true, status: 200, body: { ok: true } };
  }

  // ---- Dual-Layer Hot-Update Helpers (Documents/patch/version.json) ----
  function compareSemver(a, b) {
    const pa = String(a || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
      const da = pa[i] || 0;
      const db = pb[i] || 0;
      if (da !== db) return da > db ? 1 : -1;
    }
    return 0;
  }

  function isPatchNewer(patchMeta, builtinMeta) {
    if (!patchMeta || typeof patchMeta !== 'object') return false;
    const pBuild = Number(patchMeta.build) || 0;
    const bBuild = Number(builtinMeta && builtinMeta.build) || 0;
    if (pBuild > bBuild) return true;
    if (pBuild === bBuild && compareSemver(patchMeta.version, builtinMeta && builtinMeta.version) > 0) {
      return true;
    }
    return false;
  }

  async function detectHotUpdate(builtinMeta) {
    try {
      const raw = await docReadText(PATCH_VERSION_PATH);
      if (!raw || !raw.trim()) return { active: false, reason: 'none' };
      const patchMeta = JSON.parse(raw);
      if (!isPatchNewer(patchMeta, builtinMeta)) {
        return { active: false, reason: 'older_or_same', patchMeta };
      }
      let disabledBuild = 0;
      try {
        disabledBuild = Number(window.localStorage.getItem(PATCH_DISABLED_KEY)) || 0;
      } catch (_) {}
      const pBuild = Number(patchMeta.build) || 0;
      if (disabledBuild > 0 && pBuild <= disabledBuild) {
        return { active: false, reason: 'disabled_by_user', patchMeta };
      }

      const patchBaseUrl = await docGetUrl(PATCH_DIR);
      if (!patchBaseUrl) {
        return { active: false, reason: 'no_native_uri', patchMeta };
      }
      return {
        active: true,
        patchMeta,
        patchBaseUrl: patchBaseUrl.replace(/\/+$/, ''),
        files: Array.isArray(patchMeta.files) ? patchMeta.files : [],
      };
    } catch (err) {
      console.warn('[ROOfflineIO] Hot-update check failed, falling back to builtin:', err);
      return { active: false, reason: 'error', error: String(err) };
    }
  }

  async function markPatchDisabled(buildNum) {
    try {
      window.localStorage.setItem(PATCH_DISABLED_KEY, String(Number(buildNum) || 999999));
    } catch (_) {}
  }

  async function restoreBuiltin(reloadAfter) {
    // Remove Documents/patch/ directory (and version.json) and clear fallback state
    await docDeleteFile(PATCH_VERSION_PATH);
    await docRmdir(PATCH_DIR);
    try {
      window.localStorage.removeItem(PATCH_DISABLED_KEY);
    } catch (_) {}
    if (reloadAfter !== false) {
      window.location.reload();
    }
  }

  window.ROOfflineIO = {
    isOffline: () => true,
    isNative,
    init,
    handleApi,
    detectHotUpdate,
    markPatchDisabled,
    restoreBuiltin,
    // Diagnostics helpers
    _readDoc: docReadText,
    _writeDoc: docWriteText,
    _compareSemver: compareSemver,
  };
})();
