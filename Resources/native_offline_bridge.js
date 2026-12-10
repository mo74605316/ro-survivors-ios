(function () {
  "use strict";
  if (window.__RO_NATIVE_BRIDGE_INSTALLED__) return;
  window.__RO_NATIVE_BRIDGE_INSTALLED__ = true;

  // Global on-screen error bar for iOS WKWebView diagnostics (never fail silently)
  if (!window.__RO_ERR_BANNER_INSTALLED__) {
    window.__RO_ERR_BANNER_INSTALLED__ = true;
    const showErr = function (msg) {
      try {
        const s = String(msg || "Unknown error");
        let el = document.getElementById("ro-err-bar");
        if (!el) {
          el = document.createElement("div");
          el.id = "ro-err-bar";
          el.style.cssText =
            "position:fixed;left:8px;right:8px;top:max(8px,env(safe-area-inset-top));z-index:999999;" +
            "background:rgba(150,20,25,.94);color:#fff;font:600 12px/1.4 -apple-system,sans-serif;" +
            "padding:8px 10px;border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,.45);" +
            "word-break:break-word;max-height:36vh;overflow:auto;-webkit-user-select:text;user-select:text;";
          const row = document.createElement("div");
          row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;font-weight:800;";
          row.innerHTML =
            '<span>JS Error</span><div>' +
            '<button id="ro-err-cp" type="button" style="margin-right:6px;padding:2px 8px;border:0;border-radius:6px;background:#fff;color:#7a1015;font-weight:800;">複製</button>' +
            '<button id="ro-err-x" type="button" style="padding:2px 8px;border:0;border-radius:6px;background:rgba(255,255,255,.22);color:#fff;font-weight:800;">✕</button></div>';
          const pre = document.createElement("pre");
          pre.id = "ro-err-txt";
          pre.style.cssText = "margin:0;white-space:pre-wrap;font:11px/1.35 ui-monospace,monospace;";
          el.append(row, pre);
          (document.body || document.documentElement).appendChild(el);
          document.getElementById("ro-err-x").onclick = () => el.remove();
          document.getElementById("ro-err-cp").onclick = () => {
            try { navigator.clipboard && navigator.clipboard.writeText(pre.textContent); } catch (_) {}
          };
        }
        const pre = document.getElementById("ro-err-txt");
        if (pre) pre.textContent = (pre.textContent ? pre.textContent + "\n" : "") + s;
      } catch (_) {}
    };
    window.__RO_SHOW_ERR__ = showErr;
    window.addEventListener("error", (e) => {
      showErr("[Error] " + (e.message || e) + " @ " + (e.filename || "") + ":" + (e.lineno || 0));
    });
    window.addEventListener("unhandledrejection", (e) => {
      const r = e && e.reason;
      showErr("[Promise] " + ((r && r.stack) || (r && r.message) || r));
    });
  }

  const vaultPayload = window.__RO_NATIVE_VAULT__ || {};

  function postVault(msg) {
    try {
      const h =
        window.webkit &&
        window.webkit.messageHandlers &&
        window.webkit.messageHandlers.roSaveVault;
      if (h && typeof h.postMessage === "function") {
        h.postMessage(msg);
      }
    } catch (_) {}
  }

  // =========================================================================
  // 1. Mobile Fullscreen / Touch UX Style Guard (disable text selection & bounce)
  // =========================================================================
  function injectMobileGuardStyle() {
    if (document.getElementById("ro-ios-touch-guard")) return;
    const style = document.createElement("style");
    style.id = "ro-ios-touch-guard";
    style.textContent =
      "html,body{" +
      "overscroll-behavior:none!important;" +
      "-webkit-user-select:none!important;" +
      "user-select:none!important;" +
      "-webkit-touch-callout:none!important;" +
      "-webkit-tap-highlight-color:transparent!important;" +
      "touch-action:manipulation;" +
      "}" +
      "input,textarea,[contenteditable]{" +
      "-webkit-user-select:text!important;" +
      "user-select:text!important;" +
      "-webkit-touch-callout:default!important;" +
      "}";
    (document.head || document.documentElement).appendChild(style);
  }
  if (document.documentElement) {
    injectMobileGuardStyle();
  }
  window.addEventListener("DOMContentLoaded", injectMobileGuardStyle, { once: true });

  // =========================================================================
  // 2. Independent Save Vault: localStorage Hydration & Write-Through Mirror
  // =========================================================================
  function isUnfinishedRunKey(k) {
    return (
      typeof k === "string" &&
      (k.startsWith("run.v1.") || k.startsWith("ro-survivors.run.v1."))
    );
  }

  (function setupLocalStorageVault() {
    let origSet, origRemove, origClear;
    try {
      origSet = Storage.prototype.setItem;
      origRemove = Storage.prototype.removeItem;
      origClear = Storage.prototype.clear;
    } catch (_) {
      return;
    }

    // Hydrate from Documents/saves/localStorage_backup.json before game JS boots
    const backup = vaultPayload.localStorage;
    if (backup && typeof backup === "object") {
      try {
        for (const [k, v] of Object.entries(backup)) {
          if (typeof k === "string" && typeof v === "string" && !isUnfinishedRunKey(k)) {
            if (window.localStorage.getItem(k) === null) {
              origSet.call(window.localStorage, k, v);
            }
          }
        }
      } catch (_) {}
    }

    // Also snapshot any existing localStorage keys on first boot
    try {
      const merged = {};
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && !isUnfinishedRunKey(k)) {
          const v = window.localStorage.getItem(k);
          if (typeof v === "string") merged[k] = v;
        }
      }
      if (Object.keys(merged).length > 0) {
        postVault({ op: "syncLocalStorage", data: merged });
      }
    } catch (_) {}

    Storage.prototype.setItem = function (key, value) {
      const k = String(key);
      const v = String(value);
      origSet.call(this, k, v);
      try {
        if (this === window.localStorage && !isUnfinishedRunKey(k)) {
          postVault({ op: "setLocalStorageItem", key: k, value: v });
        }
      } catch (_) {}
    };

    Storage.prototype.removeItem = function (key) {
      const k = String(key);
      origRemove.call(this, k);
      try {
        if (this === window.localStorage) {
          postVault({ op: "removeLocalStorageItem", key: k });
        }
      } catch (_) {}
    };

    Storage.prototype.clear = function () {
      origClear.call(this);
      try {
        if (this === window.localStorage) {
          postVault({ op: "clearLocalStorage" });
        }
      } catch (_) {}
    };
  })();

  // =========================================================================
  // 3. LocalGameState (1:1 Compatible with PC local_server.py & local_save.json)
  // =========================================================================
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

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function hashString32(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function randomToken(len) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let out = "";
    try {
      const buf = new Uint8Array(len);
      crypto.getRandomValues(buf);
      for (let i = 0; i < len; i++) out += alphabet[buf[i] % alphabet.length];
      return out;
    } catch (_) {
      for (let i = 0; i < len; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
      return out;
    }
  }

  function stripUnfinishedRunsFromDoc(doc) {
    if (!doc || typeof doc !== "object") return false;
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
    if (!store || typeof store !== "object" || !store.accounts) return false;
    let removed = false;
    for (const acct of Object.values(store.accounts)) {
      if (acct && typeof acct === "object" && acct.doc) {
        if (stripUnfinishedRunsFromDoc(acct.doc)) removed = true;
      }
    }
    return removed;
  }

  function wrapSingleToMulti(single) {
    const uname = String(single.name || "player");
    const key = uname.toLowerCase();
    return {
      multi_account: true,
      active_default: key,
      accounts: { [key]: single },
    };
  }

  class NativeGameState {
    constructor(initialSaveText, initialPresetsText) {
      this.sessions = Object.create(null);
      this.activeRuns = Object.create(null);
      this.runSeq = 20000000 + (Math.floor(Date.now() / 1000) % 100000);
      this.store = this._initStore(initialSaveText);
      this.presets = this._initPresets(initialPresetsText);
    }

    _initStore(rawText) {
      if (typeof rawText === "string" && rawText.trim().length > 0) {
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === "object") {
            if (parsed.multi_account && parsed.accounts && typeof parsed.accounts === "object") {
              const norm = {};
              for (const [k, v] of Object.entries(parsed.accounts)) {
                if (v && typeof v === "object") norm[k.toLowerCase()] = v;
              }
              parsed.accounts = norm;
              if (parsed.active_default) {
                parsed.active_default = String(parsed.active_default).toLowerCase();
              }
              if (stripUnfinishedRunsFromStore(parsed)) {
                this._persistStore(parsed);
              }
              return parsed;
            }
            if (parsed.doc && typeof parsed.doc === "object") {
              const multi = wrapSingleToMulti(parsed);
              stripUnfinishedRunsFromStore(multi);
              this._persistStore(multi);
              return multi;
            }
          }
        } catch (_) {}
      }
      const empty = { multi_account: true, active_default: "", accounts: {} };
      this._persistStore(empty);
      return empty;
    }

    _initPresets(rawText) {
      if (typeof rawText === "string" && rawText.trim().length > 0) {
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === "object") return parsed;
        } catch (_) {}
      }
      return {};
    }

    _persistStore(storeObj) {
      const target = storeObj || this.store;
      stripUnfinishedRunsFromStore(target);
      try {
        postVault({ op: "writeSave", data: JSON.stringify(target, null, 2) });
      } catch (_) {}
    }

    _persistPresets() {
      try {
        postVault({ op: "writePresets", data: JSON.stringify(this.presets, null, 2) });
      } catch (_) {}
    }

    _newAccountEntry(username, userId) {
      let uid = userId;
      if (uid == null) {
        const existingIds = new Set();
        const accts = (this.store && this.store.accounts) || {};
        for (const a of Object.values(accts)) {
          if (a && typeof a === "object") existingIds.add(Number(a.id || 0));
        }
        uid = 300000 + (hashString32(String(username).toLowerCase()) % 500000);
        while (existingIds.has(uid)) uid += 1;
      }
      return {
        id: uid,
        name: username,
        rev: 1,
        doc: {
          "account.v1": JSON.stringify({
            inventory: [],
            cards: {},
            kafra: 0,
            materials: {},
            jewels: {},
            dust: 0,
            unlocks: [],
          }),
          "characters.v1": "[]",
          "cosmetics.v1": JSON.stringify({ owned: [], worn: {} }),
          "pets.v1": JSON.stringify({ pets: {} }),
          "achievements.v1": "{}",
        },
        px: 1,
        trade: { uids: [], bound: [], kafra: 0, cards: {}, ores: {} },
        recovery: "declined",
      };
    }

    _resolveAccountKey(sessionToken, explicitName) {
      const accounts = (this.store.accounts = this.store.accounts || {});
      if (explicitName) {
        const k = String(explicitName).trim().toLowerCase();
        if (k) return k;
      }
      if (sessionToken) {
        const tok = String(sessionToken).trim();
        if (this.sessions[tok]) return this.sessions[tok];
        if (tok.startsWith("loc.")) {
          const parts = tok.split(".");
          if (parts.length >= 2 && parts[1]) return parts[1].toLowerCase();
        }
      }
      const defK = String(this.store.active_default || "").toLowerCase();
      if (defK && accounts[defK]) return defK;
      const keys = Object.keys(accounts);
      if (keys.length > 0) return keys[0];
      return "player";
    }

    _getOrCreateAccount(key, displayName) {
      const accounts = (this.store.accounts = this.store.accounts || {});
      if (!accounts[key]) {
        accounts[key] = this._newAccountEntry(displayName || key);
        this._persistStore();
      }
      return accounts[key];
    }

    listAccounts() {
      const out = [];
      const accounts = this.store.accounts || {};
      for (const [k, v] of Object.entries(accounts)) {
        if (!v || typeof v !== "object") continue;
        let chars = [];
        try {
          chars = JSON.parse((v.doc && v.doc["characters.v1"]) || "[]");
          if (!Array.isArray(chars)) chars = [];
        } catch (_) {
          chars = [];
        }
        out.push({
          key: k,
          name: v.name || k,
          id: v.id,
          rev: v.rev,
          characters: chars.filter((c) => c && typeof c === "object").map((c) => c.name),
        });
      }
      return out;
    }

    login(username, allowCreate) {
      const rawName = String(username || "").trim();
      if (!rawName) {
        return { status: 400, body: { error: "bad", message: "請輸入帳號" } };
      }
      const key = rawName.toLowerCase();
      const accounts = (this.store.accounts = this.store.accounts || {});
      let acct;
      if (!accounts[key]) {
        if (!allowCreate) {
          return { status: 404, body: { error: "not_found", name: rawName } };
        }
        acct = this._getOrCreateAccount(key, rawName);
      } else {
        acct = accounts[key];
      }
      this.store.active_default = key;
      this._persistStore();

      const prefix = "loc." + key + ".";
      const padLen = Math.max(8, 43 - prefix.length);
      const token = (prefix + randomToken(padLen + 8)).slice(0, Math.max(43, prefix.length + 8));
      this.sessions[token] = key;

      return {
        status: 200,
        body: {
          token,
          id: Number(acct.id || 300001),
          name: String(acct.name || key),
          recovery: acct.recovery || "declined",
        },
      };
    }

    getSave(sessionToken, explicitName) {
      const key = this._resolveAccountKey(sessionToken, explicitName);
      const acct = this._getOrCreateAccount(key);
      if (stripUnfinishedRunsFromDoc(acct.doc)) {
        this._persistStore();
      }
      return deepClone(acct);
    }

    putSave(payload, sessionToken) {
      const key = this._resolveAccountKey(sessionToken);
      const acct = this._getOrCreateAccount(key);
      const curRev = Number(acct.rev || 0);
      const reqRev = payload && payload.rev;

      if (typeof reqRev === "number" && Number.isInteger(reqRev) && reqRev < curRev) {
        return {
          status: 409,
          body: { error: "conflict", rev: curRev, doc: deepClone(acct.doc || {}) },
        };
      }

      const doc = (acct.doc = acct.doc || {});
      if (payload && payload.wipe) {
        for (const k of Object.keys(doc)) delete doc[k];
      }
      if (payload && payload.doc && typeof payload.doc === "object") {
        for (const [k, v] of Object.entries(payload.doc)) {
          if (isUnfinishedRunKey(k)) {
            delete doc[k];
            continue;
          }
          if (v === null || v === undefined) delete doc[k];
          else doc[k] = typeof v === "string" ? v : JSON.stringify(v);
        }
      }
      if (payload && payload.patch && typeof payload.patch === "object") {
        for (const [k, v] of Object.entries(payload.patch)) {
          if (isUnfinishedRunKey(k)) {
            delete doc[k];
            continue;
          }
          if (v === null || v === undefined) delete doc[k];
          else doc[k] = typeof v === "string" ? v : JSON.stringify(v);
        }
      }
      if (payload && Array.isArray(payload.drop)) {
        for (const k of payload.drop) {
          if (typeof k === "string") delete doc[k];
        }
      }

      stripUnfinishedRunsFromDoc(doc);
      const newRev = curRev + 1;
      acct.rev = newRev;
      this._persistStore();

      return {
        status: 200,
        body: { rev: newRev, px: acct.px ?? 1, trade: acct.trade },
      };
    }

    createRun(payload) {
      this.runSeq += 1;
      const runId = this.runSeq;
      const stage = String((payload && payload.stage) || "prontera");
      let multVal = parseInt(Number((payload && payload.mult) || 1), 10);
      if (!Number.isFinite(multVal) || multVal < 1) multVal = 1;

      const bossCap = Object.assign({}, STAGE_BOSS_CAPS[stage] || { boss: 1 });
      const cap = {
        mob: Math.max(4, 4 * multVal),
        card: Math.max(9, 9 * multVal),
        boss: bossCap,
      };
      const seed = 100000000 + Math.floor(Math.random() * 2000000000);
      this.activeRuns[runId] = {
        run: runId,
        stage,
        char: (payload && payload.char) || "",
        key: (payload && payload.key) || "",
        seed,
        cap,
        started_at: Date.now() / 1000,
      };
      return { run: runId, cap, seed };
    }

    _buildMs008Mail(atMs, read, claimed) {
      return {
        id: 217769,
        at: atMs || 1796200663188,
        kind: "gift",
        title: { es: "Desafío de Ms008", en: "Ms008's Challenge", zh: "Ms008的挑戰" },
        body: {
          es: "Has vencido a todos los jefes del Desafío de Ms008. Aquí tienes tu premio: una Baphomet Card [Premio].",
          en: "You defeated every boss in Ms008's Challenge. Here is your prize: a Baphomet Card [Prize].",
          zh: "你擊敗了Ms008的挑戰中的所有首領。這是你的獎品：巴風特卡片[獎品]。",
        },
        attach: { cards: { "94147": 1 } },
        read: Boolean(read),
        claimed: Boolean(claimed),
      };
    }

    _ensureMailInit(acct) {
      if (!Array.isArray(acct.mail)) {
        acct.mail = [];
        if (!acct.mail_217769_deleted) {
          acct.mail.push(this._buildMs008Mail(null, false, Boolean(acct.arena_prize_claimed)));
        }
        return true;
      }
      return false;
    }

    _mailResponse(acct) {
      const list = Array.isArray(acct.mail) ? acct.mail : [];
      const pending = list.filter((m) => m && m.attach && !m.claimed).length;
      return { mail: deepClone(list), pending };
    }

    getMail(sessionToken) {
      const acct = this._getOrCreateAccount(this._resolveAccountKey(sessionToken));
      if (this._ensureMailInit(acct)) this._persistStore();
      return this._mailResponse(acct);
    }

    markMailRead(sessionToken) {
      const acct = this._getOrCreateAccount(this._resolveAccountKey(sessionToken));
      this._ensureMailInit(acct);
      let dirty = false;
      for (const m of acct.mail) {
        if (m && !m.read) {
          m.read = true;
          dirty = true;
        }
      }
      if (dirty) this._persistStore();
      return { ok: true };
    }

    deleteMail(sessionToken, mailId) {
      const acct = this._getOrCreateAccount(this._resolveAccountKey(sessionToken));
      this._ensureMailInit(acct);
      const targetId = Number.isFinite(Number(mailId)) ? Number(mailId) : mailId;
      const oldLen = acct.mail.length;
      acct.mail = acct.mail.filter((m) => !m || m.id !== targetId);
      if (acct.mail.length !== oldLen) {
        if (targetId === 217769) acct.mail_217769_deleted = true;
        this._persistStore();
      }
      return this._mailResponse(acct);
    }

    claimMail(sessionToken, mailId) {
      const acct = this._getOrCreateAccount(this._resolveAccountKey(sessionToken));
      this._ensureMailInit(acct);
      const targetId = Number.isFinite(Number(mailId)) ? Number(mailId) : mailId;
      const target = acct.mail.find((m) => m && m.id === targetId);
      if (!target || target.claimed || !target.attach) {
        return { status: 400, body: { error: "missing" } };
      }
      if (targetId === 217769 && acct.arena_prize_claimed) {
        target.claimed = true;
        this._persistStore();
        return { status: 400, body: { error: "missing" } };
      }

      const doc = (acct.doc = acct.doc || {});
      let accV1 = {};
      try {
        accV1 = JSON.parse(doc["account.v1"] || "{}") || {};
      } catch (_) {
        accV1 = {};
      }

      const attach = target.attach || {};
      if (attach.cards && typeof attach.cards === "object") {
        accV1.cards = accV1.cards || {};
        for (const [cid, qty] of Object.entries(attach.cards)) {
          const q = parseInt(qty, 10) || 0;
          if (q > 0) accV1.cards[String(cid)] = (Number(accV1.cards[String(cid)]) || 0) + q;
        }
      }
      if (attach.kafra) {
        accV1.kafra = (Number(accV1.kafra) || 0) + (parseInt(attach.kafra, 10) || 0);
      }
      if (attach.materials && typeof attach.materials === "object") {
        accV1.materials = accV1.materials || {};
        for (const [mid, qty] of Object.entries(attach.materials)) {
          const q = parseInt(qty, 10) || 0;
          if (q > 0) accV1.materials[String(mid)] = (Number(accV1.materials[String(mid)]) || 0) + q;
        }
      }
      if (attach.jewels && typeof attach.jewels === "object") {
        accV1.jewels = accV1.jewels || {};
        for (const [jid, qty] of Object.entries(attach.jewels)) {
          const q = parseInt(qty, 10) || 0;
          if (q > 0) accV1.jewels[String(jid)] = (Number(accV1.jewels[String(jid)]) || 0) + q;
        }
      }

      doc["account.v1"] = JSON.stringify(accV1);
      target.claimed = true;
      target.read = true;
      if (targetId === 217769) {
        acct.arena_prize_claimed = true;
        acct.arena_prize_sent = true;
      }
      acct.rev = Number(acct.rev || 0) + 1;
      this._persistStore();

      return {
        status: 200,
        body: { rev: acct.rev, doc: deepClone(doc), trade: acct.trade },
      };
    }

    grantArenaPrize(sessionToken) {
      const acct = this._getOrCreateAccount(this._resolveAccountKey(sessionToken));
      this._ensureMailInit(acct);
      if (acct.arena_prize_claimed || acct.arena_prize_sent) {
        return { status: 200, body: { got: 0 } };
      }
      acct.arena_prize_sent = true;
      acct.mail_217769_deleted = false;
      const existing = acct.mail.find((m) => m && m.id === 217769);
      if (existing) {
        existing.at = Date.now();
        existing.read = false;
        existing.claimed = false;
      } else {
        acct.mail.unshift(this._buildMs008Mail(Date.now(), false, false));
      }
      this._persistStore();
      return { status: 200, body: { got: 1 } };
    }

    handleOp(sessionToken, body) {
      const op = body && body.op;
      if (op === "mail") {
        return this.claimMail(sessionToken, body.id);
      }
      if (op === "runstate") {
        return { status: 200, body: { s: "open" } };
      }
      if (op === "loot") {
        const grantedJewels = [];
        const rawJewels = body && body.jewels;
        if (rawJewels) {
          const acct = this._getOrCreateAccount(this._resolveAccountKey(sessionToken));
          const doc = (acct.doc = acct.doc || {});
          let accV1 = {};
          try {
            accV1 = JSON.parse(doc["account.v1"] || "{}") || {};
          } catch (_) {
            accV1 = {};
          }
          accV1.jewels = accV1.jewels || {};
          if (Array.isArray(rawJewels)) {
            for (const jk of rawJewels) {
              if (typeof jk === "string" && jk) {
                accV1.jewels[jk] = (Number(accV1.jewels[jk]) || 0) + 1;
                grantedJewels.push(jk);
              }
            }
          } else if (typeof rawJewels === "object") {
            for (const [jk, qty] of Object.entries(rawJewels)) {
              const qn = parseInt(qty, 10) || 0;
              if (jk && qn > 0) {
                accV1.jewels[jk] = (Number(accV1.jewels[jk]) || 0) + qn;
                for (let i = 0; i < qn; i++) grantedJewels.push(jk);
              }
            }
          }
          if (grantedJewels.length > 0) {
            doc["account.v1"] = JSON.stringify(accV1);
            acct.rev = Number(acct.rev || 0) + 1;
            this._persistStore();
          }
        }
        const snap = this.getSave(sessionToken);
        return {
          status: 200,
          body: {
            rev: snap.rev || 1,
            doc: snap.doc || {},
            trade: snap.trade || {},
            granted: { gear: [], cards: [], eggs: [], jewels: grantedJewels },
          },
        };
      }
      const snap = this.getSave(sessionToken);
      return {
        status: 200,
        body: { ok: true, rev: snap.rev || 1, doc: snap.doc || {}, trade: snap.trade || {} },
      };
    }

    getPresets(charId) {
      return { presets: (this.presets && this.presets[charId]) || {} };
    }

    savePreset(body) {
      const charId = String((body && body.char) || "");
      const slot = body && body.slot != null ? String(body.slot) : "";
      const cMap = (this.presets[charId] = this.presets[charId] || {});
      if (body && body.data === null) delete cMap[slot];
      else cMap[slot] = body ? body.data : null;
      this._persistPresets();
      return { ok: true };
    }

    renamePreset(body) {
      const charId = String((body && body.char) || "");
      const slot = body && body.slot != null ? String(body.slot) : "";
      const name = body ? body.name : undefined;
      const cMap = this.presets[charId];
      if (cMap && cMap[slot] && typeof cMap[slot] === "object") {
        if (name) cMap[slot].name = name;
        else delete cMap[slot].name;
      }
      this._persistPresets();
      return { name };
    }

    forgetPreset(body) {
      const charId = String((body && body.char) || "");
      delete this.presets[charId];
      this._persistPresets();
      return { ok: true };
    }
  }

  const gameState = new NativeGameState(vaultPayload.saveText || "", vaultPayload.presetsText || "");

  // =========================================================================
  // 4. Selective fetch() Interceptor (ONLY /api/* and /status.json)
  //    All static assets pass untouched to OverlaySchemeHandler (rogame://)
  // =========================================================================
  const origFetch = window.fetch.bind(window);

  function jsonResponse(obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  function extractHeader(headers, targetLower) {
    if (!headers) return null;
    if (typeof headers.get === "function") {
      return headers.get(targetLower) || headers.get("X-Session");
    }
    if (Array.isArray(headers)) {
      for (const [k, v] of headers) {
        if (String(k).toLowerCase() === targetLower) return v;
      }
      return null;
    }
    for (const [k, v] of Object.entries(headers)) {
      if (String(k).toLowerCase() === targetLower) return v;
    }
    return null;
  }

  async function parseRequestBody(input, init) {
    let raw = init && init.body;
    if (raw === undefined && input && typeof input === "object" && typeof input.text === "function") {
      try {
        raw = await input.clone().text();
      } catch (_) {
        raw = "";
      }
    }
    if (!raw) return {};
    if (typeof raw === "string") {
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch (_) {
        return {};
      }
    }
    return {};
  }

  window.fetch = async function (input, init) {
    let urlObj;
    try {
      const rawUrl = typeof input === "string" ? input : input && input.url ? input.url : String(input);
      urlObj = new URL(rawUrl, window.location.href);
    } catch (_) {
      return origFetch(input, init);
    }

    const pathname = urlObj.pathname;
    const isApi = pathname === "/api" || pathname.startsWith("/api/");
    const isStatus = pathname === "/status.json";

    if (!isApi && !isStatus) {
      return origFetch(input, init);
    }

    const method = (
      (init && init.method) ||
      (input && typeof input === "object" && input.method) ||
      "GET"
    ).toUpperCase();

    if (isStatus) {
      return jsonResponse({ state: "ok" }, 200);
    }

    const tok =
      extractHeader(init && init.headers, "x-session") ||
      extractHeader(input && typeof input === "object" && input.headers, "x-session");
    const body = method === "POST" || method === "PUT" || method === "PATCH"
      ? await parseRequestBody(input, init)
      : {};

    if (pathname === "/api/accounts" && method === "GET") {
      return jsonResponse({ accounts: gameState.listAccounts() });
    }
    if ((pathname === "/api/login" || pathname === "/api/register") && method === "POST") {
      const allowCreate = Boolean(body.create) || pathname === "/api/register";
      const res = gameState.login(body.name || body.username, allowCreate);
      return jsonResponse(res.body, res.status);
    }
    if (pathname === "/api/logout" && method === "POST") {
      return jsonResponse({ ok: true });
    }
    if (pathname === "/api/save" && method === "GET") {
      const explicitUser = urlObj.searchParams.get("user");
      return jsonResponse(gameState.getSave(tok, explicitUser));
    }
    if (pathname === "/api/save" && (method === "PUT" || method === "POST")) {
      const res = gameState.putSave(body, tok);
      return jsonResponse(res.body, res.status);
    }
    if (pathname === "/api/run" && method === "POST") {
      return jsonResponse(gameState.createRun(body));
    }
    if (pathname === "/api/lobbies" && method === "GET") {
      return jsonResponse({
        lobbies: [{ id: 1, name: "Asgard (Local)", plaza: 1, max: 1500, queue: 0, up: true, state: "ok" }],
      });
    }
    if (pathname === "/api/mail" && method === "GET") {
      return jsonResponse(gameState.getMail(tok));
    }
    if (pathname === "/api/mail/read" && method === "POST") {
      return jsonResponse(gameState.markMailRead(tok));
    }
    if (pathname === "/api/mail/delete" && method === "POST") {
      return jsonResponse(gameState.deleteMail(tok, body.id));
    }
    if (pathname === "/api/arena-prize" && method === "POST") {
      const res = gameState.grantArenaPrize(tok);
      return jsonResponse(res.body, res.status);
    }
    if (pathname === "/api/endless" && method === "GET") {
      return jsonResponse({
        progress: { reached: 1, best: 0, earned: 0, spent: 0, ups: {}, skills: [] },
        bestScore: 0,
        suspended: null,
        pending: { runs: 0, points: 0 },
      });
    }
    if (pathname === "/api/ladder" && method === "GET") {
      return jsonResponse({ season: "all", rows: [], me: [] });
    }
    if (pathname === "/api/rare" && method === "POST") {
      return jsonResponse({ rare: true });
    }
    if (pathname === "/api/op" && method === "POST") {
      const res = gameState.handleOp(tok, body);
      return jsonResponse(res.body, res.status);
    }
    if (pathname === "/api/presets" && method === "GET") {
      return jsonResponse(gameState.getPresets(urlObj.searchParams.get("char") || ""));
    }
    if (pathname === "/api/presets/save" && method === "POST") {
      return jsonResponse(gameState.savePreset(body));
    }
    if (pathname === "/api/presets/rename" && method === "POST") {
      return jsonResponse(gameState.renamePreset(body));
    }
    if (pathname === "/api/presets/forget" && method === "POST") {
      return jsonResponse(gameState.forgetPreset(body));
    }
    if (pathname === "/api/questions/status" && method === "GET") {
      return jsonResponse({ ask: false });
    }
    if (
      pathname === "/api/visit" ||
      pathname === "/api/enter" ||
      pathname === "/api/env" ||
      pathname === "/api/crash" ||
      pathname === "/api/name" ||
      pathname === "/api/guest-name" ||
      pathname === "/api/guest-names" ||
      pathname === "/api/questions" ||
      pathname === "/api/questions/asked" ||
      pathname === "/api/client-close"
    ) {
      return jsonResponse({ ok: true });
    }

    return jsonResponse({}, 200);
  };

  // =========================================================================
  // 5. Offline Plaza WebSocket Stub (zero network errors in Prontera Plaza)
  // =========================================================================
  class OfflineWebSocket {
    constructor(url) {
      this.url = String(url || "");
      this.readyState = 0; // CONNECTING
      this.bufferedAmount = 0;
      this.extensions = "";
      this.protocol = "";
      this.binaryType = "blob";
      this._listeners = { open: [], message: [], close: [], error: [] };
      this.onopen = null;
      this.onmessage = null;
      this.onclose = null;
      this.onerror = null;

      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1; // OPEN
        this._emit("open", { type: "open" });
        this._emitMessage({ t: "status", s: { state: "ok" } });
      }, 15);
    }

    addEventListener(type, fn) {
      if (this._listeners[type] && typeof fn === "function") {
        this._listeners[type].push(fn);
      }
    }

    removeEventListener(type, fn) {
      if (!this._listeners[type]) return;
      this._listeners[type] = this._listeners[type].filter((f) => f !== fn);
    }

    _emit(type, ev) {
      const prop = this["on" + type];
      if (typeof prop === "function") {
        try { prop.call(this, ev); } catch (_) {}
      }
      for (const fn of (this._listeners[type] || []).slice()) {
        try { fn.call(this, ev); } catch (_) {}
      }
    }

    _emitMessage(obj) {
      if (this.readyState !== 1) return;
      this._emit("message", { type: "message", data: JSON.stringify(obj) });
    }

    send(raw) {
      if (this.readyState !== 1) return;
      try {
        const msg = JSON.parse(String(raw));
        if (!msg || typeof msg !== "object") return;
        if (msg.t === "hello") {
          setTimeout(() => {
            this._emitMessage({ t: "welcome", id: 1, name: msg.name || "Player", players: [], gm: false });
          }, 10);
        } else if (msg.t === "ping") {
          this._emitMessage({ t: "pong", ts: Date.now() });
        }
      } catch (_) {}
    }

    close() {
      if (this.readyState >= 2) return;
      this.readyState = 3; // CLOSED
      this._emit("close", { type: "close", code: 1000, reason: "", wasClean: true });
    }
  }

  OfflineWebSocket.CONNECTING = 0;
  OfflineWebSocket.OPEN = 1;
  OfflineWebSocket.CLOSING = 2;
  OfflineWebSocket.CLOSED = 3;

  try {
    window.WebSocket = OfflineWebSocket;
  } catch (_) {}
})();
