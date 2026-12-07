/* simple-ui.js — FP Compass シンプル画面（サンドベージュ × スカーレット）
   ------------------------------------------------------------------
   やること: 「お客様を選ぶ → Zoomで面談 / 録音を上げる → 議事録がカードに入る」だけの画面。
   公式LINEまわり（メッセージ・タグ・配信・名寄せ）は、この画面には出さない（消してはいない）。
   ------------------------------------------------------------------
   この file が触るのは:
     - 自前の #fps-root / .fps-modal-bg / .fps-toast / #fps-switch だけ
     - 読むだけ: window.DUMMY_CLIENTS / window.LineAppLiveData / window.FP_ZOOM_PENDING / window.__fpJobs
     - 呼ぶ: startInstantZoom (Cloud Function) / startAsyncStorageUpload / getCustomerDetailApi / save-ai-result
     - 書く: tenants/{tid}/customers/{id} の 名前・ふりがな・生年月日・職業・メモ（お客様の追加と編集）
   切り替え: URL に ?simple=1 で ON、?simple=0 で OFF（localStorage 'fp-simple-ui'）。
             事務所の設定 tenants/{tid}.ui.simple === true なら、本人が OFF にしない限り ON。
   ------------------------------------------------------------------ */
(function () {
  'use strict';
  if (window.__fpsLoaded) return;
  window.__fpsLoaded = true;

  var LS_KEY = 'fp-simple-ui';
  var CLOUD_RUN = 'https://fp-compass-webhook-527726449426.asia-northeast1.run.app';
  var FS_URL = 'https://www.gstatic.com/firebasejs/10.13.2/firebase-firestore.js';
  var FN_URL = 'https://www.gstatic.com/firebasejs/10.13.2/firebase-functions.js';

  /* ---------- 小道具 ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  var WD = ['日', '月', '火', '水', '木', '金', '土'];
  function toDate(v) {
    if (!v) return null;
    if (v instanceof Date) return isNaN(v) ? null : v;
    if (typeof v === 'object' && typeof v.toDate === 'function') { try { return v.toDate(); } catch (_) { return null; } }
    if (typeof v === 'number') return new Date(v);
    var s = String(v);
    var d = new Date(s);
    if (isNaN(d)) { d = new Date(s.replace(/-/g, '/')); }
    return isNaN(d) ? null : d;
  }
  function sameDay(a, b) { return a && b && a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
  function fmtDay(v) {
    var d = toDate(v); if (!d) return '';
    var now = new Date();
    if (sameDay(d, now)) return '今日';
    var y = d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '/';
    return y + (d.getMonth() + 1) + '/' + d.getDate() + '（' + WD[d.getDay()] + '）';
  }
  function fmtDateTime(v) {
    var d = toDate(v); if (!d) return '';
    return d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function fmtTime(v) { var d = toDate(v); return d ? pad(d.getHours()) + ':' + pad(d.getMinutes()) : ''; }
  // 「予約 機能 が 整理 されて」のように、ひらがなの前後に入った空白を詰めて読みやすくする（氏名の空白は残す）
  function tidy(t) {
    return String(t == null ? '' : t)
      .replace(/([ぁ-んー、。])[ \u3000]+(?=[ぁ-んァ-ヶ一-龠々A-Za-z0-9「（])/g, '$1')
      .replace(/([ァ-ヶ一-龠々A-Za-z0-9」）])[ \u3000]+(?=[ぁ-ん、。])/g, '$1');
  }
  function plain(md) {
    return String(md || '')
      .replace(/^#{1,6}\s+.*$/gm, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/^[\s]*[-・•*●]\s+/gm, '')
      .replace(/^\s*\d+[.)]\s+/gm, '')
      .replace(/[（(]\s*該当なし\s*[)）]/g, '')
      .replace(/\n{2,}/g, '\n').trim();
  }
  function firstSentences(text, max) {
    var t = tidy(plain(text).replace(/\n+/g, ' '));
    if (t.length <= max) return t;
    var cut = t.slice(0, max);
    var i = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('．'));
    return (i > max * 0.4 ? cut.slice(0, i + 1) : cut + '…');
  }
  function asArray(v) {
    if (Array.isArray(v)) return v.filter(Boolean);
    if (typeof v === 'string' && v.trim()) {
      try { var j = JSON.parse(v); if (Array.isArray(j)) return j.filter(Boolean); } catch (_) {}
      return v.split(/\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
    }
    return [];
  }
  var ICON = {
    logo: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#F02300" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/></svg>',
    video: '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="13" height="12" rx="2.5"/><path d="M15 10.5l6-3.5v10l-6-3.5z"/></svg>',
    mic: '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/></svg>',
    cal: '<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#1D4A42" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
    doc: '<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#C41D00" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h9l4 4v13a1 1 0 01-1 1H6a1 1 0 01-1-1V4a1 1 0 011-1z"/><path d="M9 11h7M9 15h7"/></svg>',
    people: '<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#2B2622" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 010 7M18 14.6c1.8.7 3 2.5 3.5 5.4"/></svg>',
    plus: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>'
  };

  /* 公式キャラクター（mascot/ の画像） */
  var MV = '?v=' + (window.FP_VER || '1');
  function M(name, size, cls) {
    return '<img class="fps-m' + (cls ? ' ' + cls : '') + '" src="mascot/' + name + '.png' + MV + '" alt="" width="' + size + '" style="width:' + size + 'px" onerror="this.remove()">';
  }
  function decorate(el) {
    if (!el) return;
    try { if (el.querySelector('[data-tree]')) { drawTree(el); setTimeout(function () { drawTree(el); }, 60); if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { drawTree(el); }); } } catch (_) {}
    Array.prototype.forEach.call(el.querySelectorAll('.fps-loading'), function (n) {
      if (n.querySelector('.fps-load')) return;
      var w = n.getAttribute('data-small') ? 96 : 168;
      n.insertAdjacentHTML('afterbegin', '<img class="fps-load" src="mascot/loading.gif' + MV + '" alt="" width="' + w + '" style="width:' + w + 'px" onerror="this.remove()">');
    });
    [['.fps-empty', 'think', 78]].forEach(function (d) {
      Array.prototype.forEach.call(el.querySelectorAll(d[0]), function (n) {
        if (n.querySelector('.fps-m')) return;
        n.insertAdjacentHTML('afterbegin', M(n.getAttribute('data-face') || d[1], d[2], 'is-top'));
      });
    });
  }

  /* ---------- データ ---------- */
  function fp() { return window.__fp || {}; }
  function tenantId() { return fp().tenantId || (window.AccountInfo && window.AccountInfo.tenantId) || lsGet('fp-tenantId') || ''; }
  function clients() {
    return (Array.isArray(window.DUMMY_CLIENTS) ? window.DUMMY_CLIENTS : []).filter(function (c) { return c && String(c.name || '').trim(); });
  }
  function fsId(c) {
    if (!c) return '';
    if (c._fsCustomerId) return c._fsCustomerId;
    if (c.docId) return c.docId;
    var id = String(c.id || '');
    return id.indexOf('fs-') === 0 ? id.slice(3) : id;
  }
  function findClient(key) {
    var list = clients();
    for (var i = 0; i < list.length; i++) { if (String(list[i].id) === String(key) || fsId(list[i]) === String(key)) return list[i]; }
    return null;
  }
  // サーバーが「このお客様の議事録」として返した、別のID（LINEのIDや、まとめる前のID）をおぼえておく
  var aliasOf = {};      // 別のID -> fsId
  function idsOf(c) {
    var o = {}, me = fsId(c);
    [c.id, me, c.lineFriendId, c._fsCustomerId].forEach(function (v) { if (v) { o[String(v)] = 1; o['fs-' + String(v)] = 1; } });
    for (var k in aliasOf) { if (aliasOf[k] === me) o[k] = 1; }
    return o;
  }
  // だれの議事録かの見分け。まず ID で合わせる。名前で合わせるのは、ID が無く、同じ名前のお客様が1人だけのときに限る
  // （同じ名前の人が2人いる・ID が別の人を指している、という議事録を、ちがうお客様に出さないため）
  var ownerIdx = { src: null, n: -1, ids: {}, names: {} };
  function owners() {
    var list = clients();
    if (ownerIdx.src === window.DUMMY_CLIENTS && ownerIdx.n === list.length) return ownerIdx;
    var ids = {}, names = {};
    list.forEach(function (c) {
      Object.keys(idsOf(c)).forEach(function (k) { ids[k] = (ids[k] || 0) + 1; });
      var nm = String(c.name || '').replace(/\s+/g, ''); if (nm) names[nm] = (names[nm] || 0) + 1;
    });
    ownerIdx = { src: window.DUMMY_CLIENTS, n: list.length, ids: ids, names: names };
    return ownerIdx;
  }
  function belongs(r, c, ids) {
    if (!r || r.deleted === true) return false;
    ids = ids || idsOf(c);
    var rid = [r.userId, r.customerId].filter(Boolean).map(String);
    for (var i = 0; i < rid.length; i++) { if (ids[rid[i]]) return true; }
    var ow = owners();
    for (var j = 0; j < rid.length; j++) { if (ow.ids[rid[j]]) return false; }   // その ID は別のお客様のもの
    var rn = String(r.customerName || '').replace(/\s+/g, ''), cn = String(c.name || '').replace(/\s+/g, '');
    return !!(rn && rn === cn && ow.names[cn] === 1);
  }
  function mTime(r) { return toDate(r.ts || r.createdAt || r.date || r.zoomStartTime); }
  function mKey(r) { return String(r.bookingTs || r._fsMeetingDocId || r.zoomMeetingId || r.ts || r.createdAt || ''); }
  function mTitle(r) {
    var t = tidy(String(r.title || r.zoomTopic || '').trim());
    if (t && !/^(zoom|quick|instant)/i.test(t) && !/即時相談|FP\s?Compass|ハカドル|面談 記録 \(手入力\)/.test(t) && t.length < 60) return t;
    var kc = asArray(r.key_concerns);
    if (kc.length) return tidy(String(kc[0]).replace(/^[・\-\s]+/, '')).slice(0, 40);
        return '面談の記録';
  }
  function mGist(r, max) {
    max = max || 110;
    if (String(r.transcript_summary || '').trim()) return firstSentences(r.transcript_summary, max);
    var src = String(r.summary || '');
    // 最初の見出しの中の、最初の1〜2行だけを「ひとこと」に使う（箇条書きを全部つなげない）
    var parts = src.split(/^#{1,4}\s+.*$/m).map(function (x) { return x.trim(); }).filter(Boolean);
    var lines = (parts.length ? parts[0] : src).split(/\n+/).map(function (l) { return plain(l).trim(); }).filter(Boolean);
    var g = lines[0] || '';
    if (g && g.length < 28 && lines[1]) g += (/[。．！？]$/.test(g) ? '' : '。') + lines[1];
    g = firstSentences(g, max);
    return g || (r.transcript ? firstSentences(r.transcript, max) : '');
  }
  function mKind(r) {
    var s = String(r.source || '');
    if (/manual|手入力/.test(s)) return '手入力';
    if (/upload|mobile|inperson|voice|transcript/.test(s) || /^upload-/.test(String(r.bookingTs || ''))) return '録音';
    return 'Zoom';
  }
  function mTasks(r) {
    var t = asArray(r.tasks).map(function (x) { return typeof x === 'string' ? x : (x.task || x.title || ''); }).filter(Boolean);
    if (!t.length) {
      var live = window.LineAppLiveData || {};
      var rw = String(r.userId || ''), rn = String(r.customerName || '').replace(/\s+/g, '');
      t = (live.ai_tasks || []).filter(function (x) {
        if ((x.bookingTs || '') !== (r.bookingTs || '_')) return false;
        // 同じ時刻でも、別のお客様の宿題はまぜない
        if (x.userId && rw && String(x.userId) !== rw) return false;
        var xn = String(x.customerName || '').replace(/\s+/g, '');
        if (xn && rn && xn !== rn) return false;
        return true;
      })
        .map(function (x) { return x.task || x.title || ''; }).filter(Boolean);
    }
    return t;
  }
  /* ---------- 消した議事録の印（どこから読み込んだ分でも、一覧に出さない） ----------
     議事録は 3 か所（最近の一覧・お客様ごとのくわしい版・保管庫）から来る。保管庫の分は消すときに別の場所へ移し、
     ほかの 2 か所の分は、この印に当てはまるものを画面に出さない。印は事務所ごとに保管庫に置く（どの端末でも同じ） */
  var tomb = { list: [], map: {} };
  var GONE_SPAN = 36 * 3600 * 1000;   // 同じZoomの番号でも、日がちがえば別の面談
  function tombLs() { return 'fp-simple-gone:' + tenantId(); }
  function tombKeys(r) {
    var out = [], add = function (p, v) { v = String(v == null ? '' : v); if (v && out.indexOf(p + v) < 0) out.push(p + v); };
    add('b:', r.bookingTs); add('z:', r.zoomMeetingId); add('d:', r._fsMeetingDocId); add('d:', r._fsDocId);
    if (!r.bookingTs) add('t:', r.ts || r.createdAt);
    return out;
  }
  function tombSet(list) {
    tomb.list = (Array.isArray(list) ? list : []).filter(function (t) { return t && Array.isArray(t.keys) && t.keys.length; });
    tomb.map = {};
    tomb.list.forEach(function (t) { t.keys.forEach(function (k) { (tomb.map[k] = tomb.map[k] || []).push({ cid: String(t.customerId || ''), when: Number(t.when) || 0, who: String(t.who || '') }); }); });
    lsSet(tombLs(), JSON.stringify(tomb.list.map(function (t) { return { id: t.id || '', keys: t.keys, customerId: t.customerId || '', when: Number(t.when) || 0, who: t.who || '' }; })));
    // もう読み込んである分からも外す
    var k;
    for (k in cache) { if (cache[k]) cache[k] = cache[k].filter(function (r) { return !isGone(r, k); }); }
    for (k in stash) { if (stash[k]) stash[k] = stash[k].filter(function (r) { return !isGone(r, k); }); }
  }
  function isGone(r, cid) {
    if (!tomb.list.length || !r) return false;
    var keys = tombKeys(r), i, j, own, mine = cid || r._cid || '';
    for (i = 0; i < keys.length; i++) {
      own = tomb.map[keys[i]]; if (!own) continue;
      for (j = 0; j < own.length; j++) {
        // Zoomの番号・保管庫の番号で当たったときは、日時も近いことを確かめる（同じZoomを別の日に使った議事録まで消さない）
        if (keys[i].charAt(0) !== 'b' && keys[i].charAt(0) !== 't' && own[j].when) { var d = mTime(r); if (d && Math.abs(d.getTime() - own[j].when) > GONE_SPAN) continue; }
        // お客様が決まっていない議事録は、「だれの」まで同じものだけ（同じ時刻の議事録が別のお客様にもあるため）
        if (!own[j].cid) { if (whoOf(r) === own[j].who) return true; continue; }
        if (mine) { if (mine === own[j].cid) return true; continue; }
        var c = findClient(own[j].cid); if (c && belongs(r, c)) return true;
      }
    }
    return false;
  }
  // 開いた直後に出す「前回の一覧」の中に、消した議事録が残っていたら外す
  function snapGone(x) {
    if (!tomb.list.length || !x) return false;
    return tomb.list.some(function (t) { return String(t.customerId || '') === String(x.cid || '') && t.keys.some(function (k) { return k.slice(2) === String(x.key); }); });
  }
  var tombTries = 0;
  function loadTombs() {
    if (!tomb.list.length) { try { var l = JSON.parse(lsGet(tombLs()) || '[]'); if (Array.isArray(l) && l.length) tombSet(l); } catch (_) {} }
    return api.tombs().then(function (list) {
      if (!list) { if (++tombTries < 8) setTimeout(loadTombs, 2500); return; }
      var had = tomb.list.length; tombSet(list);
      if ((had || list.length) && mounted && !$('.fps-modal-bg')) render();
    });
  }
  function liveMinutes() {
    var live = window.LineAppLiveData || {};
    return (Array.isArray(live.ai_results) ? live.ai_results : []).filter(function (r) { return r && r.deleted !== true && (r.summary || r.transcript_summary || r.transcript || r._transcriptStripped) && !isGone(r); });
  }
  // 一覧に出す議事録：お客様ごとに読み込んだ分と、最近の分を合わせる。だれのものか分からない議事録は orphans に分ける
  function allMinutes() {
    var lists = [], k;
    for (k in cache) lists.push(cache[k]);
    var att = [], orphans = [];
    liveMinutes().forEach(function (r) { var c = clientOfMinute(r); if (c) { if (!r._cid) r._cid = fsId(c); att.push(r); } else orphans.push(r); });
    var seen = {}, out = [];
    lists.concat([att]).forEach(function (l) { (l || []).forEach(function (r) {
      var key = (r._cid || '') + '|' + (r.zoomMeetingId ? 'z' + r.zoomMeetingId : mKey(r));
      if (seen[key]) return; seen[key] = 1; out.push(r);
    }); });
    return { list: out.sort(byTimeDesc), orphans: orphans.sort(byTimeDesc) };
  }
  function byTimeDesc(a, b) { return (mTime(b) ? mTime(b).getTime() : 0) - (mTime(a) ? mTime(a).getTime() : 0); }
  function clientOfMinute(r) {
    if (r && r._cid) { var cc = findClient(r._cid); if (cc) return cc; }
    var list = clients();
    for (var i = 0; i < list.length; i++) { if (belongs(r, list[i])) return list[i]; }
    return null;
  }
  function lastMeetingOf(c) {
    var ids = idsOf(c), best = null;
    liveMinutes().forEach(function (r) { if (belongs(r, c, ids)) { var d = mTime(r); if (d && (!best || d > best)) best = d; } });
    (cache[fsId(c)] || []).forEach(function (r) { var d = mTime(r); if (d && (!best || d > best)) best = d; });
    return best || toDate(c.lastContact);
  }
  function nextSlotOf(c) {
    var d = toDate(c.confirmedSlot);
    return d && d.getTime() > Date.now() - 3 * 3600 * 1000 ? d : null;
  }
  function pendingList() {
    var out = [];
    (Array.isArray(window.FP_ZOOM_PENDING) ? window.FP_ZOOM_PENDING : []).forEach(function (p) {
      // 何時間も前の「作成中」は、もう出来上がらない面談（録画なしなど）。いつまでも作成中と出さない
      var at = toDate(p.startTime || p.updatedAt);
      if (!at || Date.now() - at.getTime() > 6 * 3600 * 1000) return;
      out.push({ name: p.name || '', customerId: p.customerId || '', at: p.startTime || p.updatedAt, kind: 'Zoom' });
    });
    try {
      var jc = window.__fpJobs && window.__fpJobs.jobsCache;
      if (jc && typeof jc.forEach === 'function') {
        jc.forEach(function (arr, cid) {
          (arr || []).forEach(function (j) {
            if (j.status === 'done' || /fail/.test(String(j.status || ''))) return;
            if (j.updatedAt && Date.now() - j.updatedAt > 6 * 3600 * 1000) return;
            var c = findClient(cid);
            out.push({ name: c ? c.name : (j.customerName || ''), customerId: cid, at: j.updatedAt, kind: '録音' });
          });
        });
      }
    } catch (_) {}
    return out;
  }

  /* お客様ごとの議事録（くわしい版）を取りにいく */
  var cache = {};        // fsId -> minutes[]
  var loading = {};      // fsId -> Promise
  var api = {
    detail: async function (c) {
      if (typeof window.getCustomerDetailApi !== 'function') return [];
      var h = window.getFpAuthHeaders ? await window.getFpAuthHeaders() : { 'Content-Type': 'application/json' };
      var ctl = new AbortController(); var t = setTimeout(function () { ctl.abort(); }, 30000);
      try {
        var r = await fetch(window.getCustomerDetailApi(fsId(c)), { headers: h, signal: ctl.signal });
        if (!r.ok) return [];
        var d = await r.json();
        return Array.isArray(d.ai_results) ? d.ai_results.filter(function (a) { return a && a.deleted !== true; }) : [];
      } catch (_) { return []; } finally { clearTimeout(t); }
    },
    fsMeetings: async function (c) {
      var tid = tenantId(), cid = fsId(c);
      if (!tid || !cid || !fp().db) return [];
      try {
        var fs = await import(FS_URL);
        var snap = await fs.getDocs(fs.collection(fp().db, 'tenants/' + tid + '/customers/' + cid + '/meetings'));
        return snap.docs.map(function (d) {
          var md = d.data() || {};
          var start = md.zoomStartTime || (md.createdAt && md.createdAt.toDate ? md.createdAt.toDate().toISOString() : '');
          return {
            userId: cid, customerId: cid, customerName: c.name || '',
            bookingTs: md.bookingTs || start || ('fs-' + d.id), ts: md.ts || start, createdAt: md.ts || start,
            transcript: md.transcript || '', summary: md.summary || '', transcript_summary: md.transcript_summary || '',
            key_concerns: md.key_concerns || [], tasks: md.tasks || [], next_meeting_suggestion: md.next_meeting_suggestion || '',
            zoomMeetingId: String(md.zoomMeetingId || ''), zoomTopic: md.zoomTopic || '', zoomDurationMin: md.zoomDurationMin || null,
            title: md.title || '', source: md.source || 'firestore-meetings', deleted: md.deleted === true, _fsMeetingDocId: d.id
          };
        }).filter(function (r) { return !r.deleted; });
      } catch (e) { console.warn('[fps] meetings read fail:', e && e.message); return []; }
    },
    // 消した議事録の印を読む
    tombs: async function () {
      var tid = tenantId(); if (!tid || !fp().db) return null;
      try {
        var fs = await import(FS_URL);
        var snap = await fs.getDocs(fs.collection(fp().db, 'tenants', tid, 'minute_tombstones'));
        return snap.docs.map(function (d) { var x = d.data() || {}; return { id: d.id, keys: Array.isArray(x.keys) ? x.keys : [], customerId: x.customerId || '', when: Number(x.when) || 0, who: x.who || '', moved: Array.isArray(x.moved) ? x.moved : [], title: x.title || '' }; });
      } catch (e) { console.warn('[fps] tombstones read fail:', e && e.message); return null; }
    },
    // 議事録を消す：保管庫にある分は「消したもの置き場」（meetings_trash）へ移し、印を付ける。ひとまとめに書くので、途中で止まっても半端にならない
    deleteMinute: async function (info) {
      var tid = tenantId(); if (!tid || !fp().db) throw new Error('ログインの状態を確認できませんでした');
      var fs = await import(FS_URL), db = fp().db, batch = fs.writeBatch(db), moved = [];
      if (info.cid) {
        var base = 'tenants/' + tid + '/customers/' + info.cid;
        var snap = await fs.getDocs(fs.collection(db, base + '/meetings'));
        snap.docs.forEach(function (d) {
          var md = d.data() || {};
          var start = md.zoomStartTime || (md.createdAt && md.createdAt.toDate ? md.createdAt.toDate().toISOString() : '');
          var bk = md.bookingTs || start || ('fs-' + d.id);
          var hit = !!info.bookingTs && bk === info.bookingTs;
          // 保管庫の番号・Zoomの番号で当たったときは、日時も近いことを確かめる（同じZoomを別の日に使った議事録まで動かさない）
          if (!hit && ((info.ids || []).indexOf(d.id) >= 0 || (info.zoomMeetingId && String(md.zoomMeetingId || '') === String(info.zoomMeetingId)))) {
            var at = toDate(md.ts || start);
            hit = !info.when || !at || Math.abs(at.getTime() - info.when) <= GONE_SPAN;
          }
          if (!hit) return;
          batch.set(fs.doc(db, base + '/meetings_trash/' + d.id), Object.assign({}, md, { trashedAt: fs.serverTimestamp() }));
          batch.delete(d.ref);
          moved.push(d.id);
        });
      }
      var u = fp().auth && fp().auth.currentUser;
      var tref = fs.doc(fs.collection(db, 'tenants', tid, 'minute_tombstones'));
      batch.set(tref, { keys: info.keys, customerId: info.cid || '', when: info.when || 0, who: info.who || '', title: String(info.title || '').slice(0, 80), moved: moved, deletedAt: fs.serverTimestamp(), deletedBy: (u && u.uid) || '' });
      await batch.commit();
      return { id: tref.id, keys: info.keys, customerId: info.cid || '', when: info.when || 0, who: info.who || '', moved: moved, title: info.title || '' };
    },
    // 消した議事録を元に戻す：置き場から戻して、印を外す
    restoreMinute: async function (t) {
      var tid = tenantId(); if (!tid || !fp().db) throw new Error('ログインの状態を確認できませんでした');
      var fs = await import(FS_URL), db = fp().db, batch = fs.writeBatch(db);
      if (t.customerId) {
        var base = 'tenants/' + tid + '/customers/' + t.customerId;
        for (var i = 0; i < (t.moved || []).length; i++) {
          var ref = fs.doc(db, base + '/meetings_trash/' + t.moved[i]);
          var d = await fs.getDoc(ref);
          if (!d.exists()) continue;
          var md = Object.assign({}, d.data()); delete md.trashedAt;
          batch.set(fs.doc(db, base + '/meetings/' + t.moved[i]), md);
          batch.delete(ref);
        }
      }
      if (t.id) batch.delete(fs.doc(db, 'tenants', tid, 'minute_tombstones', t.id));
      await batch.commit();
      return true;
    },
    call: async function (name, data) {
      var f = await import(FN_URL);
      var fns = fp().functions || f.getFunctions(fp().auth.app, 'asia-northeast1');
      var res = await f.httpsCallable(fns, name, { timeout: 120000 })(data);
      return (res && res.data) || {};
    },
    saveCustomer: async function (id, patch, isNew) {
      var tid = tenantId(); if (!tid || !fp().db) throw new Error('ログインの状態を確認できませんでした');
      var fs = await import(FS_URL);
      var data = Object.assign({}, patch, { updatedAt: fs.serverTimestamp() });
      if (isNew) {
        data.source = 'manual'; data.status = 'new'; data.lineFriendId = ''; data.lineSubscribed = false; data.createdAt = fs.serverTimestamp();
        var ref = await fs.addDoc(fs.collection(fp().db, 'tenants', tid, 'customers'), data);
        return ref.id;
      }
      // 台帳に無いIDへ書くと、中身のない別のお客様ができてしまうので、先にあるか確かめる
      var ref0 = fs.doc(fp().db, 'tenants', tid, 'customers', id);
      var cur = await fs.getDoc(ref0);
      if (!cur.exists()) throw new Error('このお客様は台帳にまだ登録されていないため、保存できません');
      await fs.setDoc(ref0, data, { merge: true });
      return id;
    },
    // 決めた面談の日時を消す（Zoomの番号は残す。同じZoomで面談した時に、議事録がこの人に入るため）
    clearSlot: async function (id) {
      var tid = tenantId(); if (!tid || !id || !fp().db) throw new Error('ログインの状態を確認できませんでした');
      var fs = await import(FS_URL);
      var ref0 = fs.doc(fp().db, 'tenants', tid, 'customers', id);
      var cur = await fs.getDoc(ref0);
      if (!cur.exists()) throw new Error('このお客様は台帳にまだ登録されていないため、保存できません');
      await fs.setDoc(ref0, { confirmedSlot: fs.deleteField(), confirmedAt: fs.deleteField(), slotCancelledAt: fs.serverTimestamp(), updatedAt: fs.serverTimestamp() }, { merge: true });
      return id;
    },
    getCustomer: async function (id) {
      var tid = tenantId(); if (!tid || !id || !fp().db) return null;
      try {
        var fs = await import(FS_URL);
        var d = await fs.getDoc(fs.doc(fp().db, 'tenants', tid, 'customers', id));
        return d.exists() ? d.data() : null;
      } catch (e) { console.warn('[fps] customer read fail:', e && e.message); return null; }
    },
    saveSummary: async function (entry) {
      var h = window.getFpAuthHeaders ? await window.getFpAuthHeaders() : { 'Content-Type': 'application/json' };
      var res = await fetch(CLOUD_RUN + '/api/save-ai-result', { method: 'POST', headers: h, body: JSON.stringify({ entry: entry, tasks: [] }) });
      var d = await res.json().catch(function () { return {}; });
      if (!res.ok || d.ok === false) throw new Error(d.error || ('保存できませんでした（' + res.status + '）'));
      return d;
    },
    tenantFlag: async function () {
      var tid = tenantId(); if (!tid || !fp().db) return null;
      try {
        var fs = await import(FS_URL);
        var s = await fs.getDoc(fs.doc(fp().db, 'tenants', tid));
        var d = s.exists() ? s.data() : {};
        return { simple: !!(d.ui && d.ui.simple === true), name: d.name || d.officeName || d.companyName || '' };
      } catch (_) { return null; }
    }
  };
  if (window.FPS_API_OVERRIDE) Object.assign(api, window.FPS_API_OVERRIDE);   // テスト用

  function mergeMinutes(lists) {
    var out = [], seen = {};
    lists.forEach(function (list) {
      (list || []).forEach(function (r) {
        var keys = [r.zoomMeetingId ? 'z:' + r.zoomMeetingId : '', r.bookingTs ? 'b:' + r.bookingTs : ''].filter(Boolean);
        var hit = -1;
        keys.forEach(function (k) { if (hit < 0 && seen[k] != null) hit = seen[k]; });
        if (hit >= 0) {
          var ex = out[hit];
          var a = String(ex.transcript || '').length + String(ex.summary || '').length;
          var b = String(r.transcript || '').length + String(r.summary || '').length;
          out[hit] = b > a ? Object.assign({}, ex, r) : Object.assign({}, r, ex);
        } else { hit = out.push(r) - 1; }
        keys.forEach(function (k) { seen[k] = hit; });
      });
    });
    return out.filter(function (r) { return r.summary || r.transcript || r.transcript_summary; }).sort(byTimeDesc);
  }
  function loadMinutes(c, force) {
    var id = fsId(c);
    if (!id) return Promise.resolve([]);
    if (loading[id] && !force) return loading[id];
    var ids = idsOf(c);
    var fromLive = liveMinutes().filter(function (r) { return belongs(r, c, ids); });
    loading[id] = Promise.all([api.detail(c), api.fsMeetings(c)]).then(function (res) {
      var cn = String(c.name || '').replace(/\s+/g, ''), ow = owners(), learned = false;
      var mine = res[0].filter(function (r) {
        if (belongs(r, c, ids)) return true;
        // サーバーはお客様ごとに返してくる。別のお客様のID・名前が付いているものだけ外す
        var rid = [r.userId, r.customerId].filter(Boolean).map(String);
        for (var i = 0; i < rid.length; i++) { if (ow.ids[rid[i]]) return false; }
        var nm = String(r.customerName || '').replace(/\s+/g, '');
        if (nm && nm !== 'お客様' && nm !== cn && ow.names[nm]) return false;
        rid.forEach(function (x) { if (!aliasOf[x]) { aliasOf[x] = id; learned = true; } });
        return true;
      });
      if (learned) ownerIdx.n = -1;
      cache[id] = mergeMinutes([mine, res[1], liveMinutes().filter(function (r) { return belongs(r, c, idsOf(c)); })]).filter(function (r) { return !isGone(r, id); });
      cache[id].forEach(function (r) { r._cid = id; });
      stash[id] = null; stashPut(id, cache[id]);
      return cache[id];
    }).catch(function () { cache[id] = mergeMinutes([fromLive]).filter(function (r) { return !isGone(r, id); }); return cache[id]; });
    return loading[id];
  }
  var stash = {};   // 端末に覚えてある分（開いた瞬間に出す用）
  function stashKey(id) { return 'fp-simple-m:' + tenantId() + ':' + id; }
  function stashPut(id, list) {
    try {
      var lite = list.slice(0, 20).map(function (r) {
        var o = {}; for (var k in r) { if (k !== 'transcript' && k.charAt(0) !== '_') o[k] = r[k]; }
        o.transcript = ''; if (typeof o.summary === 'string' && o.summary.length > 5000) o.summary = o.summary.slice(0, 5000);
        return o;
      });
      localStorage.setItem(stashKey(id), JSON.stringify(lite));
    } catch (e) {
      // いっぱいになったら、覚えてある分をいったん全部消す
      try { Object.keys(localStorage).forEach(function (k) { if (k.indexOf('fp-simple-m:') === 0) localStorage.removeItem(k); }); } catch (_) {}
    }
  }
  function stashGet(id) {
    if (id in stash) return stash[id];
    var list = null;
    try { var raw = localStorage.getItem(stashKey(id)); if (raw) { list = JSON.parse(raw); if (!Array.isArray(list)) list = null; } } catch (_) { list = null; }
    if (list) { list.forEach(function (r) { r._cid = id; r._stale = true; }); list = list.filter(function (r) { return !isGone(r, id); }); }
    stash[id] = list;
    return list;
  }
  function minutesOf(c) {
    var id = fsId(c);
    if (cache[id]) return cache[id];
    var ids = idsOf(c);
    var live = liveMinutes().filter(function (r) { return belongs(r, c, ids); });
    var old = stashGet(id);
    return mergeMinutes(old ? [live, old] : [live]);
  }

  /* ---------- 画面の状態 ---------- */
  var st = { view: 'home', cid: '', mid: '', q: '', mq: '', tab: 'minutes', office: '', showTranscript: false, showFull: false, cf: '', hl: '' };
  var root = null, mounted = false;

  function parseHash() {
    var m = String(location.hash || '').match(/^#s\/([a-z]+)(?:\/([^/]+))?(?:\/(.+))?$/);
    if (!m) return null;
    return { view: m[1], cid: m[2] ? decodeURIComponent(m[2]) : '', mid: m[3] ? decodeURIComponent(m[3]) : '' };
  }
  var modalPopping = false, queuedGo = null;
  var composing = false, renderLater = false;   // 日本語を変換している間は画面を描き直さない（変換が途中で切れるため）
  function go(view, cid, mid) {
    if (modalPopping) { queuedGo = [view, cid, mid]; return; }   // ポップアップを閉じる「戻る」が終わってから進む
    var h = '#s/' + view + (cid ? '/' + encodeURIComponent(cid) : '') + (mid ? '/' + encodeURIComponent(mid) : '');
    if (location.hash === h) { applyHash(); return; }
    location.hash = h;
  }
  var TABS = ['minutes', 'todo', 'contracts', 'reports', 'life', 'data', 'hub'];
  function applyHash() {
    var p = parseHash() || { view: 'home', cid: '', mid: '' };
    st.view = p.view; st.cid = p.cid; st.mid = p.mid; st.showTranscript = false; st.showFull = false;
    if (st.view === 'customer') st.tab = TABS.indexOf(p.mid) >= 0 ? p.mid : (isPhone() ? 'hub' : 'minutes');
    render();
    if (root) root.scrollTop = 0;
  }
  // 「戻る」ボタン：いまの画面のひとつ上へ
  function goUp() {
    if (st.view === 'minute') return st.cid && st.cid !== '_' ? go('customer', st.cid, 'minutes') : go('minutes');
    if (st.view === 'customer') return (isPhone() && st.tab !== 'hub') ? go('customer', st.cid) : go('customers');
    return go('home');
  }
  function onPop() {
    if (modalPopping) { modalPopping = false; if (queuedGo) { var q = queuedGo; queuedGo = null; go.apply(null, q); } return; }
    if ($('.fps-modal-bg')) closeModalDom();      // スマホの「戻る」でポップアップを閉じる
  }

  /* ---------- 部品 ---------- */
  function avatar(c, size, font) {
    var pic = c && (c.linePictureUrl || c.pictureUrl);
    var ch = esc(String((c && c.name) || '?').trim().charAt(0));
    return '<span class="fps-avatar" style="width:' + size + 'px;height:' + size + 'px;font-size:' + font + 'px">' +
      (pic ? '<img src="' + esc(pic) + '" alt="" onerror="this.remove()">' : '') + (pic ? '' : ch) + '</span>';
  }
  function toast(msg, ms, act) {
    var old = $('.fps-toast'); if (old) old.remove();
    var t = document.createElement('div'); t.className = 'fps-toast'; t.id = 'fps-toast'; t.setAttribute('role', 'status'); t.innerHTML = M(/できません|すぎ|入れてください|準備中/.test(msg) ? 'oh' : 'smile', 34) + '<span>' + esc(msg) + '</span>';
    if (act) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'fps-linkbtn'; b.id = 'fps-toast-act'; b.textContent = act.label;
      b.addEventListener('click', function () { t.remove(); act.fn(); });
      t.appendChild(b); t.classList.add('has-act');
    }
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, ms || 3200);
  }
  function modal(html, onMount, face) {
    var replacing = !!$('.fps-modal-bg');
    closeModalDom();
    if (!replacing && !modalPopping) { try { history.pushState({ fpsModal: 1 }, '', location.href); } catch (_) {} }
    var bg = document.createElement('div'); bg.className = 'fps-modal-bg'; bg.id = 'fps-modal-root';
    bg.innerHTML = '<div class="fps-modal' + (face ? ' has-m' : '') + '" role="dialog" aria-modal="true">' + '<button type="button" class="fps-x" data-x aria-label="とじる">×</button>' + (face ? M(face, 84, 'modal-m') : '') + html + '</div>';
    bg.querySelector('[data-x]').addEventListener('click', closeModal);
    decorate(bg);
    bg.addEventListener('input', function (e) { var t = e.target; if (t && t.type !== 'search' && t.type !== 'file') bg.setAttribute('data-dirty', '1'); });
    bg.addEventListener('mousedown', function (e) { if (e.target !== bg) return; if (modalDirty()) return keepHint(); closeModal(); });
    document.body.appendChild(bg);
    document.addEventListener('keydown', escClose);
    if (onMount) onMount(bg.firstChild);
    // 入力欄に勝手にカーソルを入れない（スマホでキーボードが出てしまうため）
    try { bg.firstChild.setAttribute('tabindex', '-1'); bg.firstChild.focus({ preventScroll: true }); } catch (_) {}
    return bg.firstChild;
  }
  function modalDirty() { var m = $('.fps-modal-bg'); return !!(m && m.getAttribute('data-dirty')); }
  function keepHint() { toast('書いた内容があります。とじるときは「やめる」か × を押してください', 3600); }
  function escClose(e) { if (e.key !== 'Escape' || e.isComposing) return; if (modalDirty()) return keepHint(); closeModal(); }
  function closeModalDom() {
    var m = $('.fps-modal-bg'); if (m) m.remove();
    document.removeEventListener('keydown', escClose);
  }
  var listStale = false;   // ポップアップが開いている間に、下の一覧の中身が変わった（閉じたら描き直す）
  function closeModal() {
    var had = !!$('.fps-modal-bg');
    closeModalDom();
    if (listStale) { listStale = false; setTimeout(function () { if (mounted && !$('.fps-modal-bg')) render(); }, 0); }
    if (had && history.state && history.state.fpsModal) {
      modalPopping = true;
      try { history.back(); } catch (_) { modalPopping = false; }
      setTimeout(function () { if (modalPopping) onPop(); }, 500);
    }
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (_) {}
    try {
      var ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta); ta.select(); var ok = document.execCommand('copy'); ta.remove(); return ok;
    } catch (_) { return false; }
  }

  /* 議事録の本文。見出しの言葉から種類を見分けて、種類ごとに見た目を変える */
  var SEC_ICON = {
    note: '<path d="M6 3h9l4 4v13a1 1 0 01-1 1H6a1 1 0 01-1-1V4a1 1 0 011-1z"/><path d="M9 11h7M9 15h5"/>',
    done: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l3 3 5-6"/>',
    worry: '<path d="M12 3l9.5 16.5h-19z"/><path d="M12 10v4M12 17v.5"/>',
    next: '<path d="M5 12h13M13 6l6 6-6 6"/>',
    info: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1-4 4-5.5 7-5.5s6 1.500 7 5.5"/>',
    money: '<circle cx="12" cy="12" r="9"/><path d="M9 8l3 4 3-4M12 12v5M9.500 13h5M9.500 15.500h5"/>'
  };
  function secKind(h) {
    h = String(h || '');
    if (/次回|次に|宿題|アクション|やること|TODO|フォロー|今後|対応/i.test(h)) return 'next';
    if (/決ま|合意|結論|決定|方針|提案/.test(h)) return 'done';
    if (/気にな|懸念|不安|課題|悩み|リスク|関心|ニーズ|要望|希望/.test(h)) return 'worry';
    if (/資産|収入|支出|家計|保険|ローン|貯蓄|投資|年金|お金|費用/.test(h)) return 'money';
    if (/家族|プロフィール|情報|現状|状況|ライフ|イベント|背景/.test(h)) return 'info';
    return 'note';
  }
  function renderSummary(text) {
    var raw = String(text || '').replace(/^##\s+[^\n]+\n\s*[（(]?\s*該当なし\s*[)）]?\s*(?=\n##|\n*$)/gim, '').trim();
    if (!raw) return '<p class="fps-sub">まだ議事録の本文がありません。</p>';
    var inl = function (x) { return esc(tidy(x)).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>'); };
    var secs = [], cur = null;
    raw.split(/\n/).forEach(function (line) {
      var l = line.trim(); if (!l) return;
      var h = l.match(/^#{1,4}\s+(.+)$/) || l.match(/^【(.+?)】$/) || l.match(/^■\s*(.+)$/);
      if (h) { cur = { h: h[1].replace(/[:：]$/, ''), items: [] }; secs.push(cur); return; }
      if (!cur) { cur = { h: '', items: [] }; secs.push(cur); }
      var b = l.match(/^(?:[-・•*●▪]|\d+[.)．]|[①-⑳])\s*(.+)$/);
      cur.items.push(b ? { li: b[1] } : { p: l });
    });
    secs = secs.filter(function (x) { return x.items.length; });
    secs.forEach(function (x) { x.kind = x.h ? secKind(x.h) : 'note'; });
    var itemHtml = function (it, kind, n) {
      if (it.p) return '<p>' + inl(it.p) + '</p>';
      var kv = it.li.match(/^(?:\*\*)?([^：:*]{1,16}?)(?:\*\*)?[：:]\s*(.+)$/);
      var mark = kind === 'next' ? '<i class="num">' + n + '</i>' : kind === 'done' ? '<i><svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></i>' : '<i></i>';
      return '<div class="fps-item' + (kv ? ' kv' : '') + '">' + mark + (kv ? '<span class="k">' + inl(kv[1]) + '</span><span class="v">' + inl(kv[2]) + '</span>' : '<span class="v">' + inl(it.li) + '</span>') + '</div>';
    };
    var icon = function (kind) { return '<span class="fps-sec-ic"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + SEC_ICON[kind].replace(/(\d)\.500/g, '$1.5') + '</svg></span>'; };
    var rowsOf = function (sec, from, to) { var n = from; return sec.items.slice(from, to).map(function (it) { if (it.li) n++; return itemHtml(it, sec.kind, n); }).join(''); };
    // 大事なところ：決まったこと → 次にやること → 気になっていること
    var key = [], rest = [];
    ['done', 'next', 'worry'].forEach(function (k) { for (var q = 0; q < secs.length; q++) { if (secs[q].kind === k) { key.push(secs[q]); break; } } });
    secs.forEach(function (x) { if (key.indexOf(x) < 0) rest.push(x); });
    var LABEL = { done: '決まったこと', next: 'これからやること', worry: '気をつけること' };
    var keyHtml = key.map(function (sec) {
      var more = sec.items.length > 4;
      return '<section class="fps-key k-' + sec.kind + '"><h3>' + icon(sec.kind) + '<span><small>' + LABEL[sec.kind] + '</small>' + inl(sec.h) + '</span><em class="num">' + sec.items.length + '</em></h3>' +
        '<div class="fps-sec-body">' + rowsOf(sec, 0, more ? 4 : sec.items.length) + '</div>' +
        (more ? '<details class="fps-more"><summary>ほか ' + (sec.items.length - 4) + '件を見る</summary><div class="fps-sec-body">' + rowsOf(sec, 4, sec.items.length) + '</div></details>' : '') + '</section>';
    }).join('');
    var openN = key.length ? 0 : 2;     // 大事なところが見つからない議事録は、最初の2つを開けておく
    var restHtml = rest.map(function (sec, i) {
      var first = sec.items[0] ? (sec.items[0].li || sec.items[0].p || '') : '';
      return '<details class="fps-fold k-' + sec.kind + '"' + (i < openN ? ' open' : '') + '><summary>' + icon(sec.kind) + '<span class="fps-fold-t"><b>' + (sec.h ? inl(sec.h) : '内容') + '</b><small>' + esc(plain(first).slice(0, 40)) + '</small></span><em class="num">' + sec.items.length + '</em><span class="fps-fold-go" aria-hidden="true">›</span></summary>' +
        '<div class="fps-sec-body">' + rowsOf(sec, 0, sec.items.length) + '</div></details>';
    }).join('');
    return (keyHtml ? '<p class="fps-eyebrow fps-sec-label">大事なところ</p><div class="fps-keys">' + keyHtml + '</div>' : '') +
      (restHtml ? '<p class="fps-eyebrow fps-sec-label">' + (keyHtml ? 'くわしい内容（押すと開きます）' : '内容') + '</p><div class="fps-folds">' + restHtml + '</div>' : '');
  }

  /* ---------- 画面 ---------- */
  function header() {
    var u = fp().auth && fp().auth.currentUser;
    var who = (st.office ? st.office + '　' : '') + ((u && (u.displayName || u.email)) || '');
    var nav = [['home', 'ホーム'], ['customers', 'お客様'], ['minutes', '議事録']].map(function (n) {
      var on = st.view === n[0] || (n[0] === 'customers' && st.view === 'customer') || (n[0] === 'minutes' && st.view === 'minute');
      return '<button type="button" data-go="' + n[0] + '"' + (on ? ' aria-current="page"' : '') + '>' + n[1] + '</button>';
    }).join('');
    return '<header class="fps-head">' +
      (st.view !== 'home' ? '<button type="button" class="fps-back" data-act="back" aria-label="前の画面に戻る"><span aria-hidden="true">‹</span>戻る</button>' : '') +
      '<button type="button" class="fps-logo" data-go="home" aria-label="ハカドル ホームへ"><img src="mascot/logo-white.png' + MV + '" alt="ハカドル" height="40"></button>' +
      '<nav class="fps-nav" aria-label="メニュー">' + nav + '</nav>' +
      '<div class="fps-head-right">' +
        '<button type="button" class="fps-menu-btn" id="fps-menu-btn" aria-haspopup="true">' + '<span class="fps-who">' + esc(who || 'メニュー') + '</span><span class="fps-who-sm">メニュー</span> ▾</button>' +
        '<div class="fps-menu" id="fps-menu">' +
          '<button type="button" data-act="account">' + (window.FP_NATIVE ? 'アカウントとアプリの設定' : 'アカウントの設定') + '</button>' +
          // iPhoneアプリの中では、パソコン向けの「使い方」と「前の画面」は出さない
          (window.FP_NATIVE ? '' : '<button type="button" data-act="manual">使い方</button>' +
          '<button type="button" data-act="classic">前の画面に切り替える</button>') +
          '<button type="button" data-act="logout">ログアウト</button>' +
        '</div>' +
      '</div></header>';
  }

  /* 議事録の1行（日付のカード・お客様・方法・題名・ひとこと・やること） */
  function dayTile(d) {
    if (!d) return '<span class="fps-mr-date"><b>—</b></span>';
    var now = new Date(), t0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var dd = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), diff = Math.round((t0 - dd) / 86400000);
    var lab = diff === 0 ? '今日' : diff === 1 ? '昨日' : (d.getMonth() + 1) + '月';
    return '<span class="fps-mr-date num' + (diff === 0 ? ' is-today' : diff === 1 ? ' is-yday' : '') + '"><i>' + lab + '</i><b>' + d.getDate() + '</b><small>' + (d.getFullYear() !== now.getFullYear() ? d.getFullYear() + '年' : WD[d.getDay()] + ' ' + fmtTime(d)) + '</small></span>';
  }
  var KIND_IC = {
    '録音': '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/></svg>',
    'Zoom': '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="13" height="12" rx="2.5"/><path d="M15 10.5l6-3.5v10l-6-3.5z"/></svg>',
    '手入力': '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20l1-4L16 5l3 3L8 19z"/></svg>'
  };
  function kindChip(k) { return '<span class="fps-mr-kind k-' + ({ '録音': 'rec', 'Zoom': 'zoom', '手入力': 'memo' }[k] || 'rec') + '">' + (KIND_IC[k] || '') + esc(k) + '</span>'; }
  function minuteRow(r, c, withName, toClient) {
    var d = mTime(r), k = mKind(r), title = mTitle(r), tasks = mTasks(r);
    var gist = mGist(r, 70);
    if (title === '面談の記録' && gist) { title = gist.replace(/[。．.]\s*$/, ''); gist = ''; }
    if (gist && (gist.indexOf(title) === 0 || title.indexOf(gist.slice(0, 20)) === 0)) gist = '';
    var fresh = d && Date.now() - d.getTime() < 36 * 3600000;
    var nm = c ? c.name : (String(r.customerName || '').trim() && String(r.customerName).trim() !== 'お客様' ? r.customerName : '');
    // toClient: ホームから。まずお客様のページ（議事録の一覧）を開き、押した議事録に印を付ける。お客様の決まっていない議事録は、そのまま開く
    return '<button type="button" class="fps-mrow is-rich" ' + (toClient && c ? 'data-open-client="' + esc(fsId(c)) + '" data-tab-to="minutes" data-hl="' + esc(mKey(r)) + '"' : 'data-open-minute="' + esc(c ? fsId(c) : '') + '" data-mid="' + esc(mKey(r) + (c ? '' : '~~' + whoOf(r))) + '"') + '>' +
      dayTile(d) +
      '<span class="fps-mr-body">' +
        '<span class="fps-mr-top">' +
          (withName ? (c ? avatar(c, 24, 11) : '<span class="fps-avatar is-none" style="width:24px;height:24px;font-size:11px">?</span>') + '<em>' + (nm ? esc(nm) + ' 様' : 'お客様未設定') + '</em>' : '') +
          kindChip(k) + (fresh ? '<span class="fps-mr-new">NEW</span>' : '') +
        '</span>' +
        '<b class="fps-mr-title">' + esc(title) + '</b>' +
        (gist ? '<span class="fps-mr-gist">' + esc(gist) + '</span>' : '') +
      '</span>' +
      '<span class="fps-mr-side">' + (tasks.length ? '<span class="fps-mr-todo"><small>やること</small><b class="num">' + tasks.length + '</b></span>' : '') + '<span class="fps-mrow-go" aria-hidden="true">›</span></span>' +
      '</button>';
  }
  function minuteCard(r, c) {
    var d = mTime(r), tasks = mTasks(r);
    var kc = asArray(r.key_concerns).map(function (x) { return typeof x === 'string' ? x : (x.text || x.title || ''); }).filter(Boolean).slice(0, 2);
    return '<li class="fps-tl-item"><button type="button" class="fps-tl-card' + (st.hl && st.hl === mKey(r) ? ' is-hl' : '') + '" data-open-minute="' + esc(fsId(c)) + '" data-mid="' + esc(mKey(r)) + '">' +
      '<span class="fps-tl-date num">' + (d ? '<b>' + (d.getMonth() + 1) + '/' + d.getDate() + '</b><small>' + WD[d.getDay()] + '曜 ' + fmtTime(d) + '</small>' : '<b>—</b>') + '</span>' +
      '<span class="fps-tl-body">' +
        '<span class="fps-tl-meta"><span class="fps-chip plain">' + esc(mKind(r)) + '</span>' + (r.zoomDurationMin ? '<span class="fps-chip plain num">' + esc(r.zoomDurationMin) + '分</span>' : '') +
          (tasks.length ? '<span class="fps-chip ok">やること ' + tasks.length + '件</span>' : '') + '</span>' +
        '<b class="fps-tl-title">' + esc(mTitle(r)) + '</b>' +
        '<span class="fps-tl-gist">' + esc(mGist(r, 60)) + '</span>' +
        (kc.length ? '<span class="fps-tl-kc">' + kc.map(function (x) { return '<span>' + esc(tidy(x).slice(0, 24)) + '</span>'; }).join('') + '</span>' : '') +
      '</span><span class="fps-tl-go" aria-hidden="true">ひらく ›</span></button></li>';
  }
  function pendingRow(p) {
    var d = toDate(p.at);
    return '<div class="fps-mrow is-rich is-wait">' + dayTile(d) +
      '<span class="fps-mr-body"><span class="fps-mr-top"><em>' + esc(p.name || 'お客様') + ' 様</em>' + kindChip(p.kind) + '</span><b class="fps-mr-title">いま議事録を作っています</b><span class="fps-mr-gist">できたら、ここに中身が出ます（5〜15分ほど）</span></span>' +
      '<span class="fps-chip wait">' + M('laptop', 24) + '作成中</span></div>';
  }

  var mountedAt = 0;
  function booting() { return Date.now() - mountedAt < 9000 && !clients().length && !liveMinutes().length; }
  function bootView() { return '<div class="fps-wrap"><div class="fps-panel fps-loading" style="padding:70px 16px">お客様と議事録を読み込んでいます…</div></div>'; }
  function viewHome() {
    if (booting()) return bootView();
    var list = clients(), now = new Date();
    var today = list.map(function (c) { return { c: c, at: nextSlotOf(c) }; }).filter(function (x) { return x.at && sameDay(x.at, now); })
      .sort(function (a, b) { return a.at - b.at; });
    var pend = pendingList();
    var ready = recentReady();
    var nShow = isWide() ? 8 : 6;   // 広い画面は、サイドバーと高さがそろうように少し多めに出す
    var recent = ready ? allMinutes().list.slice(0, nShow) : [];
    var snap = ready ? [] : readSnap().filter(function (x) { return !snapGone(x); }).slice(0, nShow);
    var u = fp().auth && fp().auth.currentUser;
    var hello = (u && u.displayName) ? 'こんにちは、' + esc(u.displayName.split(/\s+/)[0]) + 'さん' : 'ホーム';

    var todayHtml = today.length ? today.map(function (x) {
      return '<div style="display:flex;gap:16px;align-items:stretch;margin-top:12px">' +
        '<span class="num" style="width:56px;font-size:18px;font-weight:700;color:var(--fps-red-text);padding-top:14px">' + fmtTime(x.at) + '</span>' +
        '<div style="flex:1;background:var(--fps-soft);border-radius:12px;padding:14px 16px">' +
          '<a data-open-client="' + esc(fsId(x.c)) + '" style="font-size:16px;font-weight:800;color:var(--fps-ink)">' + esc(x.c.name) + ' 様</a>' +
          (x.c.zoomUrl ? '<div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">' +
            '<a class="fps-btn is-main is-sm" href="' + esc(x.c.hostZoomUrl || x.c.zoomUrl) + '" target="_blank" rel="noopener">Zoomを開く</a>' +
            '<button type="button" class="fps-btn is-quiet is-sm" data-copy="' + esc(x.c.zoomUrl) + '">URLをコピー</button>' +
            '<button type="button" class="fps-btn is-quiet is-sm" data-act="slot" data-id="' + esc(fsId(x.c)) + '">変更・取り消し</button></div>'
            : '<div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap"><button type="button" class="fps-btn is-quiet is-sm" data-act="slot" data-id="' + esc(fsId(x.c)) + '">変更・取り消し</button></div>') +
        '</div></div>';
    }).join('') : '<div class="fps-empty" data-face="sleep">今日の面談の予定はありません。<br>「Zoomで面談」で日時を決めると、ここに入ります。</div>';
    var coming = list.map(function (c) { return { c: c, at: nextSlotOf(c) }; }).filter(function (x) { return x.at && !sameDay(x.at, now) && x.at > now; }).sort(function (a, b) { return a.at - b.at; }).slice(0, 5);
    if (coming.length) todayHtml += '<h3 class="fps-sub-h" style="margin-top:22px">この先の予定</h3><div class="fps-mlist">' + coming.map(function (x) {
      return '<div class="fps-hs-crow"><button type="button" class="fps-mrow" data-open-client="' + esc(fsId(x.c)) + '"><span class="fps-mrow-d num"><b>' + (x.at.getMonth() + 1) + '/' + x.at.getDate() + '</b><small>' + WD[x.at.getDay()] + ' ' + fmtTime(x.at) + '</small></span>' +
        '<span class="fps-mrow-b"><small>Zoom</small><b>' + esc(x.c.name) + ' 様</b></span></button>' +
        '<button type="button" class="fps-hs-chg is-box" data-act="slot" data-id="' + esc(fsId(x.c)) + '" aria-label="' + esc(x.c.name) + ' 様の予定を変える・取り消す">変更・取消</button></div>';
    }).join('') + '</div>';

    var rows = pend.map(pendingRow).join('') + recent.map(function (r) { return minuteRow(r, clientOfMinute(r), true, true); }).join('') +
      snap.map(function (x) {            // 前回の一覧をすぐ出しておく（新しい分は読み終わったら入れ替わる）
        var c = findClient(x.cid), d = x.ts ? new Date(x.ts) : null;
        return '<button type="button" class="fps-mrow" ' + (c ? 'data-open-client="' + esc(x.cid) + '" data-tab-to="minutes" data-hl="' + esc(x.key) + '"' : 'data-open-minute="' + esc(x.cid) + '" data-mid="' + esc(x.key) + '"') + '>' +
          '<span class="fps-mrow-d num">' + (d ? '<b>' + (d.getMonth() + 1) + '/' + d.getDate() + '</b><small>' + WD[d.getDay()] + ' ' + fmtTime(d) + '</small>' : '<b>—</b>') + '</span>' +
          '<span class="fps-mrow-b"><small>' + (c ? esc(c.name) + ' 様' : '') + ' ・ ' + esc(x.kind || '') + '</small><b>' + esc(x.t || '面談の記録') + '</b></span><span class="fps-mrow-go" aria-hidden="true">›</span></button>';
      }).join('');
    var recentNote = ready ? '' : (snap.length ? '<p class="fps-mr-note"><i></i>新しい議事録がないか確認しています…</p>' : '');

    if (isWide()) {
      // パソコンの広い画面: お客様のページと同じく、左にサイドバー（あいさつ・議事録をつくる・予定）、右に数字と最近の議事録
      var evHtml = today.length ? '<div class="fps-hs-evs">' + today.map(function (x) {
        return '<div class="fps-hs-ev"><span class="num">' + fmtTime(x.at) + '</span>' +
          '<a data-open-client="' + esc(fsId(x.c)) + '">' + esc(x.c.name) + ' 様</a>' +
          (x.c.zoomUrl ? '<span class="fps-hs-evb"><a class="fps-btn is-main is-sm" href="' + esc(x.c.hostZoomUrl || x.c.zoomUrl) + '" target="_blank" rel="noopener">Zoomを開く</a>' +
            '<button type="button" class="fps-btn is-quiet is-sm" data-copy="' + esc(x.c.zoomUrl) + '">URLをコピー</button></span>' : '') +
          '<button type="button" class="fps-hs-chg" data-act="slot" data-id="' + esc(fsId(x.c)) + '">日時を変える・取り消す</button>' +
          '</div>';
      }).join('') + '</div>' : '<div class="fps-hs-none">' + M('sleep', 52) + '<span>今日の面談はありません。<br>日時を決めると入ります。</span></div>';
      var comingHtml = coming.length ? '<div class="fps-hblock"><b>この先の予定</b><div class="fps-mlist fps-hs-coming">' + coming.map(function (x) {
        return '<div class="fps-hs-crow"><button type="button" class="fps-mrow" data-open-client="' + esc(fsId(x.c)) + '"><span class="fps-mrow-d num"><b>' + (x.at.getMonth() + 1) + '/' + x.at.getDate() + '</b><small>' + WD[x.at.getDay()] + ' ' + fmtTime(x.at) + '</small></span>' +
          '<span class="fps-mrow-b"><small>Zoom</small><b>' + esc(x.c.name) + ' 様</b></span></button>' +
          '<button type="button" class="fps-hs-chg is-box" data-act="slot" data-id="' + esc(fsId(x.c)) + '" aria-label="' + esc(x.c.name) + ' 様の予定を変える・取り消す">変更・取消</button></div>';
      }).join('') + '</div></div>' : '';
      return '<div class="fps-wrap"><div class="fps-panel fps-homecard">' +
        '<aside class="fps-haside">' +
          '<div class="fps-hhead">' + M('kira', 112, 'hello') +
            '<p class="fps-eyebrow num">' + now.getFullYear() + '.' + pad(now.getMonth() + 1) + '.' + pad(now.getDate()) + '（' + WD[now.getDay()] + '）</p>' +
            '<h1 class="fps-title">' + hello + '</h1></div>' +
          '<div class="fps-hblock"><b>議事録をつくる</b>' +
            '<button type="button" class="fps-btn is-main with-m" data-act="zoom" style="height:56px;font-size:16px">' + M('wink', 58, 'peek') + ICON.video + 'Zoomで面談</button>' +
            '<button type="button" class="fps-btn" data-act="upload" style="height:46px;font-size:14px">' + ICON.mic + '録音から作る</button>' +
            '<button type="button" class="fps-btn" data-act="paste-transcript" style="height:46px;font-size:14px"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + SEC_ICON.note + '</svg>文字起こしから作る</button>' +
          '</div>' +
          '<div class="fps-hblock"><b>今日の予定' + (today.length ? '<em class="num">' + today.length + '件</em>' : '') + '</b>' + evHtml + '</div>' +
          comingHtml +
        '</aside>' +
        '<section class="fps-hmain">' +
          '<div class="fps-stats">' +
            '<div class="fps-stat"><i>' + M('ic-cal', 60) + '</i><span><span class="fps-sub" style="display:block;font-size:13px;font-weight:700">今日の面談</span><b class="num">' + today.length + '</b><span style="font-size:13px;margin-left:3px">件</span></span></div>' +
            '<div class="fps-stat"><i>' + M('ic-doc', 60) + '</i><span><span class="fps-sub" style="display:block;font-size:13px;font-weight:700">議事録を作成中</span><b class="num"' + (pend.length ? ' style="color:var(--fps-red-text)"' : '') + '>' + pend.length + '</b><span style="font-size:13px;margin-left:3px">件</span></span></div>' +
            '<button type="button" class="fps-stat" data-go="customers"><i>' + M('ic-people', 60) + '</i><span><span class="fps-sub" style="display:block;font-size:13px;font-weight:700">お客様</span><b class="num">' + list.length + '</b><span style="font-size:13px;margin-left:3px">名</span></span><em aria-hidden="true">一覧 ›</em></button>' +
          '</div>' +
          '<div><h2 class="fps-h">最近の議事録<small><a data-go="minutes">すべて見る ›</a></small></h2>' +
            (rows ? '<div class="fps-mlist" style="margin-top:14px">' + rows + '</div>' + recentNote
                  : (ready ? '<div class="fps-empty">まだ議事録がありません。<br>Zoomで面談するか、録音をアップロードすると、ここに出ます。</div>' : '<div class="fps-loading" data-small="1">最新の議事録を読み込んでいます…</div>')) +
          '</div>' +
        '</section></div></div>';
    }

    return '<div class="fps-wrap">' +
      '<div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">' +
        M('kira', 92, 'hello') + '<div style="flex:1;min-width:200px"><p class="fps-eyebrow num">' + now.getFullYear() + '.' + pad(now.getMonth() + 1) + '.' + pad(now.getDate()) + '（' + WD[now.getDay()] + '）</p>' +
          '<h1 class="fps-title">' + hello + '</h1></div>' +
        '<button type="button" class="fps-btn" data-act="upload">' + ICON.mic + '<span class="fps-w">録音から議事録を作る</span><span class="fps-n">録音・文字起こし</span></button>' +
        '<button type="button" class="fps-btn fps-wide-only" data-act="paste-transcript"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + SEC_ICON.note + '</svg>文字起こしから議事録を作る</button>' +
        '<button type="button" class="fps-btn is-main with-m" data-act="zoom">' + M('wink', 58, 'peek') + ICON.video + 'Zoomで面談</button>' +
      '</div>' +
      '<div class="fps-stats">' +
        '<div class="fps-panel fps-stat"><i>' + M('ic-cal', 60) + '</i><span><span class="fps-sub" style="display:block;font-size:13px;font-weight:700">今日の面談</span><b class="num">' + today.length + '</b><span style="font-size:13px;margin-left:3px">件</span></span></div>' +
        '<div class="fps-panel fps-stat"><i>' + M('ic-doc', 60) + '</i><span><span class="fps-sub" style="display:block;font-size:13px;font-weight:700">議事録を作成中</span><b class="num"' + (pend.length ? ' style="color:var(--fps-red-text)"' : '') + '>' + pend.length + '</b><span style="font-size:13px;margin-left:3px">件</span></span></div>' +
        '<button type="button" class="fps-panel fps-stat" data-go="customers" style="border:none;text-align:left;color:inherit"><i>' + M('ic-people', 60) + '</i><span><span class="fps-sub" style="display:block;font-size:13px;font-weight:700">お客様</span><b class="num">' + list.length + '</b><span style="font-size:13px;margin-left:3px">名</span></span></button>' +
      '</div>' +
      '<div style="display:flex;gap:22px;flex-wrap:wrap;align-items:flex-start">' +
        '<section class="fps-panel" style="flex:1 1 340px;min-width:0;padding:24px 26px"><h2 class="fps-h">今日の予定' + M('smile', 44, 'h-m') + '</h2>' + todayHtml + '</section>' +
        '<section class="fps-panel" style="flex:999 1 520px;min-width:0;padding:24px 26px"><h2 class="fps-h">最近の議事録<small><a data-go="minutes">すべて見る ›</a></small></h2>' +
          (rows ? '<div class="fps-mlist">' + rows + '</div>' + recentNote
                : (ready ? '<div class="fps-empty">まだ議事録がありません。<br>Zoomで面談するか、録音をアップロードすると、ここに出ます。</div>' : '<div class="fps-loading" data-small="1">最新の議事録を読み込んでいます…</div>')) +
        '</section>' +
      '</div></div>';
  }

  /* ---------- お客様のタグ（自分で付ける札）と、状態（自動で付く札） ---------- */
  var LABEL_PRESETS = ['NISA', 'iDeCo', '生命保険', '医療保険', '学資保険', '住宅ローン', '投資信託', '老後資金', '教育資金', '相続'];
  var labelMem = {};   // fsId -> [] （保存した直後は、こちらを先に見る）
  function cleanLabels(a) {
    var out = [];
    (Array.isArray(a) ? a : []).forEach(function (x) { var t = String(x == null ? '' : x).replace(/\s+/g, ' ').trim().slice(0, 12); if (t && out.indexOf(t) < 0 && out.length < 8) out.push(t); });
    return out;
  }
  function labelsOf(c) {
    var id = fsId(c);
    if (labelMem[id]) return labelMem[id];
    if (Array.isArray(c.labels)) return cleanLabels(c.labels);
    var raw = (Array.isArray(window._fpFirestoreCustomers) ? window._fpFirestoreCustomers : []).filter(function (d) { return d && (d.docId === id || d.id === id); })[0];
    return cleanLabels(raw && raw.labels);
  }
  function allLabels() {
    var n = {};
    clients().forEach(function (c) { labelsOf(c).forEach(function (t) { n[t] = (n[t] || 0) + 1; }); });
    return Object.keys(n).sort(function (a, b) { return n[b] - n[a] || a.localeCompare(b, 'ja'); }).map(function (t) { return { t: t, n: n[t] }; });
  }
  // 状態: 予定あり／まだ面談なし／最近会った（30日以内）／しばらく会っていない（90日より前）
  function statusOf(x) {
    if (x.next) return { key: 'plan', label: '予定あり', cls: 'ok' };
    if (!x.last) return { key: 'new', label: 'まだ面談なし', cls: 'plain' };
    var days = (Date.now() - x.last.getTime()) / 86400000;
    if (days <= 30) return { key: 'recent', label: '最近会った', cls: 'new' };
    if (days > 90) return { key: 'long', label: 'しばらく会っていない', cls: 'wait' };
    return { key: '', label: '', cls: '' };
  }
  function labelForm(c) {
    var cur = labelsOf(c).slice();
    var pool = []; LABEL_PRESETS.concat(allLabels().map(function (x) { return x.t; })).concat(cur).forEach(function (t) { if (pool.indexOf(t) < 0) pool.push(t); });
    var chips = function () { return pool.map(function (t) { return '<button type="button" class="fps-lab' + (cur.indexOf(t) >= 0 ? ' on' : '') + '" data-lab="' + esc(t) + '" aria-pressed="' + (cur.indexOf(t) >= 0) + '">' + esc(t) + '</button>'; }).join(''); };
    modal('<h2>' + esc(c.name) + ' 様のタグ</h2><p>相談の内容や、入っている商品を押してください。お客様の一覧で、タグごとにしぼりこめます。</p>' +
      '<div class="fps-labs" id="fps-lab-pool">' + chips() + '</div>' +
      '<div style="display:flex;gap:8px;margin-top:14px"><label style="flex:1;min-width:0"><span class="fps-sr">新しいタグ</span><input class="fps-input" id="fps-lab-new" type="text" maxlength="12" placeholder="新しいタグ（12文字まで）"></label><button type="button" class="fps-btn is-quiet" id="fps-lab-add">足す</button></div>' +
      '<div class="fps-actions"><button type="button" class="fps-btn is-quiet" data-close>やめる</button><button type="button" class="fps-btn is-main" id="fps-lab-save">保存する</button></div>', function (el) {
      var add = function () {
        var t = cleanLabels([$('#fps-lab-new', el).value])[0]; if (!t) return;
        if (pool.indexOf(t) < 0) pool.push(t);
        if (cur.indexOf(t) < 0) { if (cur.length >= 8) { toast('タグは8つまでです'); return; } cur.push(t); }
        $('#fps-lab-new', el).value = ''; $('#fps-lab-pool', el).innerHTML = chips();
      };
      el.addEventListener('click', function (e) {
        var b = e.target.closest('[data-lab],[data-close],#fps-lab-add,#fps-lab-save'); if (!b) return;
        if (b.hasAttribute('data-close')) return closeModal();
        if (b.id === 'fps-lab-add') return add();
        if (b.dataset.lab) {
          var t = b.dataset.lab, i = cur.indexOf(t);
          if (i >= 0) cur.splice(i, 1); else { if (cur.length >= 8) { toast('タグは8つまでです'); return; } cur.push(t); }
          $('#fps-lab-pool', el).innerHTML = chips(); return;
        }
        if (b.id === 'fps-lab-save') {
          add();
          var next = cleanLabels(cur);
          b.disabled = true; b.textContent = '保存しています…';
          api.saveCustomer(fsId(c), { labels: next }, false).then(function () {
            labelMem[fsId(c)] = next; c.labels = next;
            try { lsSet('fp-crm-clients-v1', JSON.stringify(window.DUMMY_CLIENTS)); } catch (_) {}
            closeModal(); toast('タグを保存しました'); render();
          }).catch(function (err) { b.disabled = false; b.textContent = '保存する'; toast('保存できませんでした：' + ((err && err.message) || err), 5000); });
        }
      });
      $('#fps-lab-new', el).addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    }, 'smile');
  }
  function labelChips(c) { return labelsOf(c).map(function (t) { return '<span class="fps-lab is-s">' + esc(t) + '</span>'; }).join(''); }

  function viewCustomers() {
    if (booting()) return bootView();
    var q = st.q.trim().toLowerCase();
    var all = clients().map(function (c) { var x = { c: c, last: lastMeetingOf(c), next: nextSlotOf(c) }; x.st = statusOf(x); x.labs = labelsOf(c); return x; });
    // しぼりこみ（状態・タグ）。当てはまる人がいなくなったタグは、えらんでいない扱いに戻す
    var labs = allLabels(), cf = st.cf || '';
    if (cf.indexOf('l:') === 0 && !labs.some(function (l) { return 'l:' + l.t === cf; })) cf = st.cf = '';
    var cnt = function (k) { return all.filter(function (x) { return x.st.key === k; }).length; };
    var fbtn = function (key, label, n) { return n || key === '' ? '<button type="button" class="fps-fchip' + (cf === key ? ' on' : '') + '" data-cf="' + esc(key) + '" aria-pressed="' + (cf === key) + '">' + esc(label) + '<em class="num">' + n + '</em></button>' : ''; };
    var filters = '<div class="fps-fbar" id="fps-cf">' + fbtn('', 'すべて', all.length) + fbtn('s:plan', '予定あり', cnt('plan')) + fbtn('s:recent', '最近会った', cnt('recent')) + fbtn('s:long', 'しばらく会っていない', cnt('long')) + fbtn('s:new', 'まだ面談なし', cnt('new')) +
      labs.map(function (l) { return fbtn('l:' + l.t, l.t, l.n); }).join('') + '</div>';
    var list = all
      .filter(function (x) { return !cf || (cf.indexOf('s:') === 0 ? x.st.key === cf.slice(2) : x.labs.indexOf(cf.slice(2)) >= 0); })
      .filter(function (x) { return !q || String(x.c.name).toLowerCase().indexOf(q) >= 0 || String(x.c.kana || '').toLowerCase().indexOf(q) >= 0 || x.labs.some(function (t) { return t.toLowerCase().indexOf(q) >= 0; }); })
      .sort(function (a, b) { return (b.last ? b.last.getTime() : 0) - (a.last ? a.last.getTime() : 0) || String(a.c.name).localeCompare(String(b.c.name), 'ja'); });
    var rows = list.map(function (x) {
      var tagRow = (x.st.key && x.st.key !== 'plan' && x.st.key !== 'new' ? '<span class="fps-chip ' + x.st.cls + '">' + x.st.label + '</span>' : '') + labelChips(x.c);
      return '<tr class="click" data-open-client="' + esc(fsId(x.c)) + '">' +
        '<td style="width:60px">' + avatar(x.c, 42, 17) + '</td>' +
        '<td><b style="font-size:16px">' + esc(x.c.name) + '</b>' + (x.c.kana ? '<span class="lead" style="font-size:12px">' + esc(x.c.kana) + '</span>' : '') + (tagRow ? '<span class="fps-ctags">' + tagRow + '</span>' : '') + '</td>' +
        '<td class="num">' + (x.next ? '<span class="fps-chip ok">次回 ' + esc(fmtDay(x.next) + ' ' + fmtTime(x.next)) + '</span>' : (x.last ? '<span class="fps-sub">前回 ' + esc(fmtDay(x.last)) + '</span>' : '<span class="fps-chip plain">まだ面談していません</span>')) + '</td>' +
        '<td style="width:40px;text-align:right;color:var(--fps-sub);font-size:20px" aria-hidden="true">›</td></tr>';
    }).join('');
    return '<div class="fps-wrap"><div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">' +
        M('smile', 64, 'hello') + '<h1 class="fps-title" style="flex:1;min-width:120px">お客様 <span class="num fps-sub" style="font-size:16px;font-weight:700">' + clients().length + '名</span></h1>' +
        '<label style="flex:1 1 240px;max-width:360px"><span class="fps-sr">名前でさがす</span>' +
          '<input id="fps-q" class="fps-input" type="search" placeholder="名前でさがす" value="' + esc(st.q) + '"></label>' +
        '<button type="button" class="fps-btn is-main" data-act="new-client">' + ICON.plus + '新しいお客様</button>' +
      '</div>' + (all.length ? filters : '') +
      '<section class="fps-panel" style="padding:10px 18px 14px">' +
        (rows ? '<div class="fps-table-wrap"><table class="fps-table" style="min-width:480px"><tbody id="fps-clist">' + rows + '</tbody></table></div>'
              : '<div class="fps-empty">' + (q ? '「' + esc(st.q) + '」に当てはまるお客様がいません。' : cf ? 'このしぼりこみに当てはまるお客様がいません。' : 'まだお客様がいません。<br>「新しいお客様」から登録できます。') + '</div>') +
      '</section></div>';
  }

  /* 契約（買ってもらった保険など）: tenants/{tid}/customers/{id}.contracts に入れる */
  var contractsCache = {};   // fsId -> [] （読み込み前は undefined）
  var reportsCache = {};     // fsId -> [] つくった報告書（読み込み前は undefined）
  /* つくった報告書を、お客様の記録にのこす（同じ議事録の分は上書き。新しい順に30件まで）
     pdfAt = PDF にした日時。PDF にした報告書は、直していなくても必ずのこす（「報告書を見る」から、そのまま PDF を開けるように） */
  async function saveReport(c, r, text, saved, pdfAt) {
    try {
      if (!c || !String(text || '').trim()) return;
      var id = fsId(c); if (!id) return;
      // 自動でできた報告書から何も直していないときは、のこさない（一覧には自動の分がそのまま出る）
      if (r && !saved && !pdfAt && String(text).trim() === String(reportText(r, c)).trim()) return;
      if (!reportsCache[id]) { var d0 = await api.getCustomer(id); if (!d0) return; reportsCache[id] = (Array.isArray(d0.reports) ? d0.reports : []).filter(Boolean); }
      var key = saved ? saved.minuteKey : (r ? mKey(r) : '');
      var when = saved ? saved.date : (r && mTime(r) ? mTime(r).toISOString() : '');
      var title = saved ? saved.title : (r ? mTitle(r) : '面談の記録');
      var list = reportsCache[id], prev = list.filter(function (x) { return x.minuteKey === key; })[0];
      var body = String(text).slice(0, 8000), same = !!(prev && prev.text === body);
      if (same && (!pdfAt || prev.pdfAt)) return;
      var entry = { id: prev ? prev.id : 'r' + Date.now().toString(36), minuteKey: key, title: title, date: when, text: body, createdAt: same && prev.createdAt ? prev.createdAt : new Date().toISOString() };
      if (pdfAt) entry.pdfAt = pdfAt;   // 中身を直して PDF にしていない時は付けない
      // 自動でできた文のままなら印を付ける（auto）。議事録の中身が変わったら作り直せるよう、作った時の議事録の指紋も残す（srcSig）
      if (r && opGet(r) && body.trim() === String(reportText(r, c)).slice(0, 8000).trim()) { entry.auto = true; entry.srcSig = opSig(r); }
      var next = [entry].concat(list.filter(function (x) { return x.minuteKey !== key; })).slice(0, 30);
      reportsCache[id] = next;
      if (st.view === 'customer' && st.cid === id && !$('.fps-modal-bg')) render(); else listStale = true;   // 一覧をすぐ新しくする（ポップアップが開いている間は、閉じた時に描き直す）
      await api.saveCustomer(id, { reports: next }, false);
    } catch (e) { console.warn('[fps] report save fail:', e && e.message); }
  }
  // この議事録の、のこしてある報告書（無ければ null）
  function savedReportOf(c, r) {
    if (!c || !r) return null;
    var k = mKey(r);
    return (reportsCache[fsId(c)] || []).filter(function (x) { return x.minuteKey === k; })[0] || null;
  }
  /* 報告書の一覧＝議事録ごとに自動でできる報告書 ＋ 自分で直した報告書・PDF にした報告書 */
  function reportsOf(c) {
    var id = fsId(c), saved = reportsCache[id] || [], byKey = {};
    saved.forEach(function (x) { if (x.minuteKey) byKey[x.minuteKey] = x; });
    var list = minutesOf(c).map(function (r) {
      var k = mKey(r), sv = byKey[k];
      var d = mTime(r);
      // 前の版でのこした分（auto の印が無い）も、自動の文と同じなら「自動でできた報告書」として見せる
      var same = sv && !sv.auto && opGet(r) && String(sv.text || '').trim() === String(reportText(r, c)).slice(0, 8000).trim();
      return sv ? Object.assign({ edited: !(sv.auto || same) }, sv) : { id: 'auto:' + k, minuteKey: k, title: mTitle(r), date: d ? d.toISOString() : '', auto: true };
    });
    var have = {}; list.forEach(function (x) { have[x.minuteKey] = 1; });
    saved.forEach(function (x) { if (!x.minuteKey || !have[x.minuteKey]) list.push(Object.assign({ edited: !x.auto }, x)); });
    return list.sort(function (a, b) { return (toDate(b.date) || 0) - (toDate(a.date) || 0); });
  }
  function reportsHtml(c) {
    var id = fsId(c);
    if (!cache[id] && !minutesOf(c).length) return '<div class="fps-loading">報告書を読み込んでいます…</div>';
    var list = reportsOf(c);
    if (!list.length) return '<div class="fps-empty" data-face="laptop">まだ報告書がありません。<br>議事録ができると、ここに会社への報告書が自動でできます。</div>';
    return banner('laptop', '会社への報告書', '議事録ができると、自動でここに報告書ができます。押すと、報告書（PDF）がそのまま開きます。直したい時は、開いた画面の「内容を直す」から。') +
      '<div class="fps-mlist" style="margin-top:6px">' + list.map(function (x) {
        var d = toDate(x.date), m = toDate(x.createdAt);
        return '<button type="button" class="fps-mrow is-rich" data-report="' + esc(x.id) + '">' + dayTile(d) +
          '<span class="fps-mr-body"><span class="fps-mr-top">' + (x.edited ? '<span class="fps-mr-kind k-memo">直した報告書</span>' + (m ? '<em style="font-weight:600;color:var(--fps-sub)">' + esc(fmtDay(m)) + '</em>' : '') : '<span class="fps-mr-kind k-rec">自動でできた報告書</span>') + '</span>' +
          '<b class="fps-mr-title">' + esc(x.title || '面談の記録') + '</b></span>' +
          '<span class="fps-mr-side"><span class="fps-mrow-go" aria-hidden="true">›</span></span></button>';
      }).join('') + '</div>';
  }
  function loadContracts(c) {
    var id = fsId(c);
    if (contractsCache[id] || loading['c:' + id]) return;
    loading['c:' + id] = api.getCustomer(id).then(function (d) {
      contractsCache[id] = (d && Array.isArray(d.contracts) ? d.contracts : []).filter(Boolean);
      if (!reportsCache[id]) reportsCache[id] = (d && Array.isArray(d.reports) ? d.reports : []).filter(Boolean);
      if (st.view === 'customer' && st.cid === id && !$('.fps-modal-bg')) render();
    });
  }
  function yen(v) { var n = Number(String(v || '').replace(/[^0-9.]/g, '')); return n ? n.toLocaleString('ja-JP') + '円' : ''; }
  function contractsHtml(c) {
    var list = contractsCache[fsId(c)];
    if (!list) return '<div class="fps-loading">契約を読み込んでいます…</div>';
    var sorted = list.slice().sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
    return banner('heart', '買っていただいた商品', '保険などを、商品名と契約した日でのこせます。', '<button type="button" class="fps-btn is-main is-sm" data-act="new-contract">' + ICON.plus + '契約を足す</button>') +
      (sorted.length ? '<div class="fps-contracts">' + sorted.map(function (k) {
        var d = toDate(k.date);
        return '<button type="button" class="fps-contract" data-contract="' + esc(k.id) + '">' +
          '<span class="fps-contract-date num">' + (d ? '<small>' + d.getFullYear() + '年</small><b>' + (d.getMonth() + 1) + '/' + d.getDate() + '</b>' : '<b>—</b>') + '</span>' +
          '<span class="fps-contract-body"><b>' + esc(k.product || '（商品名なし）') + '</b>' +
            '<span class="fps-sub">' + esc([k.company, k.kind].filter(Boolean).join(' ・ ')) + '</span>' +
            (k.note ? '<span class="fps-sub" style="font-size:13px">' + esc(k.note) + '</span>' : '') + '</span>' +
          '<span class="fps-contract-fee num">' + (yen(k.premium) ? '<b>' + yen(k.premium) + '</b><small>' + esc(k.cycle || '月払い') + '</small>' : '') + '</span>' +
          '<span class="fps-tl-go" aria-hidden="true">直す ›</span></button>';
      }).join('') + '</div>' : '<div class="fps-empty" data-face="read">まだ契約の記録がありません。<br>「契約を足す」から入れられます。</div>');
  }
  function contractForm(c, k) {
    var isNew = !k; k = k || { date: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10), cycle: '月払い' };
    var f = function (id, label, val, ph, type) {
      return '<label class="fps-field"><span>' + label + '</span><input class="fps-input" id="' + id + '" type="' + (type || 'text') + '" value="' + esc(val || '') + '" placeholder="' + esc(ph || '') + '" autocomplete="off"' + (type === 'number' ? ' inputmode="numeric"' : '') + '></label>';
    };
    var sel = function (id, label, val, opts) {
      return '<label class="fps-field"><span>' + label + '</span><select class="fps-input" id="' + id + '">' + opts.map(function (o) { return '<option' + (o === val ? ' selected' : '') + '>' + o + '</option>'; }).join('') + '</select></label>';
    };
    modal('<h2>' + (isNew ? '契約を足す' : '契約を直す') + '</h2><p>' + esc(c.name) + ' 様が買ってくださったものを書きます。商品名と日付だけでも大丈夫です。</p>' +
      f('fps-k-product', '商品名', k.product, '例：終身医療保険 ○○') + f('fps-k-company', '保険会社', k.company, '例：○○生命') +
      sel('fps-k-kind', '種類', k.kind || '', ['', '医療保険', 'がん保険', '死亡保険', '学資保険', '個人年金', '変額保険', '火災・地震保険', '自動車保険', '投資信託・NISA', 'iDeCo', 'そのほか']) +
      f('fps-k-date', '契約した日', k.date, '', 'date') +
      '<div style="display:grid;grid-template-columns:minmax(0,1fr) 130px;gap:10px">' + f('fps-k-premium', '保険料（円）', k.premium, '例：8500', 'number') + sel('fps-k-cycle', '払い方', k.cycle || '月払い', ['月払い', '年払い', '一括']) + '</div>' +
      '<label class="fps-field"><span>メモ</span><textarea class="fps-input" id="fps-k-note" style="min-height:80px" placeholder="証券番号の下4けた、特約、見直しの時期など">' + esc(k.note || '') + '</textarea></label>' +
      '<div class="fps-actions">' + (isNew ? '' : '<button type="button" class="fps-btn is-quiet" id="fps-k-del" style="margin-right:auto">この契約を消す</button>') +
        '<button type="button" class="fps-btn is-quiet" data-close>やめる</button><button type="button" class="fps-btn is-main" id="fps-k-save">' + (isNew ? '足す' : '保存する') + '</button></div>', function (el) {
      var id = fsId(c);
      var write = async function (next, btn, label, done) {
        btn.disabled = true; btn.textContent = '保存しています…';
        try { await api.saveCustomer(id, { contracts: next }, false); contractsCache[id] = next; closeModal(); toast(done); render(); }
        catch (err) { btn.disabled = false; btn.textContent = label; toast('保存できませんでした：' + (err.message || err), 5000); }
      };
      $('[data-close]', el).addEventListener('click', closeModal);
      $('#fps-k-save', el).addEventListener('click', function () {
        var v = { id: k.id || ('k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)), product: $('#fps-k-product', el).value.trim(), company: $('#fps-k-company', el).value.trim(),
          kind: $('#fps-k-kind', el).value, date: $('#fps-k-date', el).value, premium: $('#fps-k-premium', el).value.trim(), cycle: $('#fps-k-cycle', el).value, note: $('#fps-k-note', el).value.trim() };
        if (!v.product) { toast('商品名を入れてください'); $('#fps-k-product', el).focus(); return; }
        var cur = (contractsCache[id] || []).filter(function (x) { return x.id !== v.id; });
        write(cur.concat([v]), this, isNew ? '足す' : '保存する', isNew ? '契約を足しました' : '保存しました');
      });
      var del = $('#fps-k-del', el);
      if (del) del.addEventListener('click', function () {
        if (!this.dataset.sure) { this.dataset.sure = '1'; this.textContent = 'もう一度押すと消えます'; this.style.color = 'var(--fps-red-text)'; this.style.borderColor = 'var(--fps-red)'; return; }
        write((contractsCache[id] || []).filter(function (x) { return x.id !== k.id; }), this, 'この契約を消す', '契約を消しました');
      });
    }, 'heart');
  }

  /* 文字起こしを貼って、AI に議事録にしてもらう（ボイスメモなどの文字起こし） */
  function transcriptField(minH) {
    return '<label class="fps-field"><span>文字起こし <small id="fps-t-count" class="num" style="font-weight:600;color:var(--fps-sub)">0字</small></span>' +
      '<textarea class="fps-input" id="fps-t-body" style="min-height:' + minH + 'px" placeholder="ボイスメモの「文字起こしを表示」→ すべて選んでコピー → ここに貼り付け"></textarea></label>';
  }
  function transcriptBind(el, c) {
    var ta = $('#fps-t-body', el), cnt = $('#fps-t-count', el);
    var count = function () { cnt.textContent = ta.value.length.toLocaleString('ja-JP') + '字'; };
    ta.addEventListener('input', count);
    $('#fps-t-save', el).addEventListener('click', async function () {
      var btn = this, text = ta.value.trim();
      if (text.length < 30) { toast('文字起こしを30文字以上入れてください'); ta.focus(); return; }
      if (text.length > 100000) { toast('長すぎます（10万字まで）。2回に分けて入れてください', 5000); return; }
      if (typeof window.startTranscriptOnlyUpload !== 'function') { toast('まだ準備中です。数秒待って、もう一度お試しください', 4500); return; }
      btn.disabled = true; btn.textContent = '送っています…';
      try {
        var r = await window.startTranscriptOnlyUpload(text, fsId(c), c.name || 'お客様');
        if (r && r.ok === false) throw new Error(String(r.error || '送れませんでした').slice(0, 80));
        closeModal(); toast('送りました。数分で議事録ができます', 5000);
        setTimeout(refreshSoon, 4000);
      } catch (e) { btn.disabled = false; btn.textContent = '議事録を作る'; toast('送れませんでした：' + ((e && e.message) || e), 6000); }
    });
    return { set: function (t) { ta.value = t; count(); var bg = el.closest('.fps-modal-bg'); if (bg) bg.setAttribute('data-dirty', '1'); } };
  }
  function transcriptForm(c) {
    modal('<h2>文字起こしから議事録を作る</h2><p>' + esc(c.name) + ' 様との面談の文字起こしを、下に貼ってください。AI が議事録にします（数分かかります）。</p>' +
      transcriptField(240) +
      '<div class="fps-actions"><button type="button" class="fps-btn is-quiet" data-close>やめる</button><button type="button" class="fps-btn is-main" id="fps-t-save">議事録を作る</button></div>', function (el) {
      $('[data-close]', el).addEventListener('click', closeModal);
      transcriptBind(el, c);
    }, 'read');
  }

  /* 手で書く議事録（録音がないとき） */
  function manualMinuteForm(c) {
    var today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    modal('<h2>メモから議事録を書く</h2><p>録音がないときは、ここに ' + esc(c.name) + ' 様との話を書いてのこせます。</p>' +
      '<div style="display:grid;grid-template-columns:minmax(0,1fr) 130px;gap:10px"><label class="fps-field"><span>面談した日</span><input class="fps-input" id="fps-n-date" type="date" value="' + today + '"></label>' +
      '<label class="fps-field"><span>時刻</span><input class="fps-input" id="fps-n-time" type="time" value="10:00"></label></div>' +
      '<label class="fps-field"><span>題名</span><input class="fps-input" id="fps-n-title" placeholder="例：医療保険の見直し" autocomplete="off"></label>' +
      '<label class="fps-field"><span>話した内容</span><textarea class="fps-input" id="fps-n-body" style="min-height:200px" placeholder="例：\n・いまの医療保険は入院1日5,000円。先進医療の特約なし\n・上のお子さんが来年小学校。教育費が気になっている\n・次回までに見積もりを2つ用意する"></textarea></label>' +
      '<div class="fps-actions"><button type="button" class="fps-btn is-quiet" data-close>やめる</button><button type="button" class="fps-btn is-main" id="fps-n-save">保存する</button></div>', function (el) {
      $('[data-close]', el).addEventListener('click', closeModal);
      $('#fps-n-save', el).addEventListener('click', async function () {
        var btn = this, date = $('#fps-n-date', el).value, body = $('#fps-n-body', el).value.trim();
        if (!date) { toast('面談した日を入れてください'); return; }
        if (body.length < 10) { toast('話した内容を10文字以上入れてください'); $('#fps-n-body', el).focus(); return; }
        var iso = date + 'T' + ($('#fps-n-time', el).value || '10:00') + ':00+09:00';
        var entry = { bookingTs: 'manual-' + Date.parse(iso) + '-' + Math.random().toString(36).slice(2, 7), ts: iso, createdAt: iso,
          userId: fsId(c) || c.lineFriendId || '', customerName: c.name || '', date: date, title: $('#fps-n-title', el).value.trim() || '面談の記録',
          transcript: '', summary: body, transcript_summary: '', key_concerns: [], predicted_next_questions: [], next_meeting_suggestion: '', source: 'manual' };
        btn.disabled = true; btn.textContent = '保存しています…';
        try {
          var d = await api.saveSummary(entry);
          if (d && d.skipped) throw new Error('内容が空と判定されて、保存されませんでした');
          try { if (window.FpLifeSync) window.FpLifeSync.afterMeetingSaved({ customerId: fsId(c), userId: c.lineFriendId, name: c.name }); } catch (_) {}
          var id = fsId(c); cache[id] = mergeMinutes([[entry], cache[id] || minutesOf(c)]);
          closeModal(); toast('議事録をのこしました'); go('customer', id, 'minutes');
        } catch (err) { btn.disabled = false; btn.textContent = '保存する'; toast(String(err.message || err), 5000); }
      });
    }, 'read');
  }

  /* ---------- 1枚の要点（AI が議事録を A4 1枚ぶんの短い項目にまとめたもの） ---------- */
  //   サーバー makeMeetingOnePager が作る。同じ中身なら2回目からは AI を呼ばずに返ってくる。
  //   端末にも覚えておく（議事録の中身が変わったら作り直す）
  var OP_LS = 'fp-simple-op', opBusy = {}, opFail = {};
  function opSig(r) {
    var s = 'v2|' + String(r.summary || '') + '|' + String(r.transcript_summary || '') + '|' + mTasks(r).join('/') + '|' + (r.summary || r.transcript_summary ? '' : String(r.transcript || '').length);
    var h = 5381; for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return tenantId() + ':' + mKey(r) + ':' + h.toString(36);
  }
  function opMap() { try { var m = JSON.parse(localStorage.getItem(OP_LS) || '{}'); return m && typeof m === 'object' ? m : {}; } catch (_) { return {}; } }
  function opPut(sig, d) {
    try {
      var m = opMap(); m[sig] = { d: d, t: Date.now() };
      var keys = Object.keys(m).sort(function (a, b) { return (m[b].t || 0) - (m[a].t || 0); });
      keys.slice(80).forEach(function (k) { delete m[k]; });
      localStorage.setItem(OP_LS, JSON.stringify(m));
    } catch (_) {}
  }
  function opGet(r) {
    if (!r) return null;
    var sig = opSig(r);
    if (r.one_pager && r._opSig === sig) return r.one_pager;
    var x = opMap()[sig];
    if (x && x.d) { r.one_pager = x.d; r._opSig = sig; return x.d; }
    return null;
  }
  function ensureOnePager(r, c) {
    var have = opGet(r); if (have) return Promise.resolve(have);
    var sig = opSig(r);
    if (opBusy[sig]) return opBusy[sig];
    var kc = asArray(r.key_concerns).map(function (x) { return typeof x === 'string' ? x : (x.text || x.title || ''); }).filter(Boolean);
    var payload = {
      tenantId: tenantId(), customerId: c ? fsId(c) : '', meetingId: r._fsMeetingDocId || '', zoomMeetingId: r.zoomMeetingId || '',
      customerName: c ? c.name : (r.customerName || ''),
      fpName: (function () { var u = fp().auth && fp().auth.currentUser; return (u && u.displayName) || ''; })(),
      rawSummary: String(r.summary || '').slice(0, 16000), rawGist: String(r.transcript_summary || '').slice(0, 2000),
      rawTranscript: String(r.transcript || '').slice(0, 40000), rawTasks: mTasks(r).slice(0, 15), rawConcerns: kc.slice(0, 10),
      rawNext: String(r.next_meeting_suggestion || '').slice(0, 2000)
    };
    var pr = api.call('makeMeetingOnePager', payload).then(function (res) {
      var d = res && res.onePager;
      if (!d || !(asArray(d.gist).length || asArray(d.decisions).length || asArray(d.todos).length)) throw new Error('要点が空でした');
      r.one_pager = d; r._opSig = sig; opPut(sig, d); delete opFail[sig];
      return d;
    });
    opBusy[sig] = pr;
    pr.then(function () { delete opBusy[sig]; }, function () { delete opBusy[sig]; opFail[sig] = 1; });
    return pr;
  }
  // まとめが無ければ作ってから fn。途中で閉じられたら何もしない。AI が失敗したら今までの形で fn
  function withOnePager(r, c, fn, opening) {
    if (!r || opGet(r)) return fn();
    var box = modal(opening ? '<h2>報告書を開いています…</h2><div class="fps-loading">はじめて開く報告書は、少し時間がかかることがあります</div>' : '<h2>要点を1枚にまとめています…</h2><div class="fps-loading">AIが議事録を読んでいます。20〜40秒ほどかかります</div>', null, null);
    ensureOnePager(r, c).then(function () {
      if (document.body.contains(box)) fn();
    }, function () {
      if (!document.body.contains(box)) return;
      toast('要点のまとめに失敗したので、議事録をそのまま並べました', 5000); fn();
    });
  }
  function reportHead(r, c, title) {
    var d = mTime(r), u = fp().auth && fp().auth.currentUser;
    var who = c ? c.name : (r.customerName || '');
    return ['日時：' + (d ? d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日（' + WD[d.getDay()] + '）' + fmtTime(d) + '〜' + (r.zoomDurationMin ? '（' + r.zoomDurationMin + '分）' : '') : ''),
      'お客様：' + who + ' 様',
      '方法：' + ({ 'Zoom': 'Zoom', '録音': '対面（録音）', '手入力': '対面' }[mKind(r)] || mKind(r)),
      '担当：' + ((u && (u.displayName || u.email)) || ''),
      '件名：' + title];
  }
  function opTodo(t) { return '【' + (t.who || 'FP') + '】' + t.what + (t.due ? '（' + t.due + '）' : ''); }
  function onePagerText(r, c, op) {
    var sec = function (t, arr) { arr = asArray(arr); return arr.length ? ['', '■ ' + t].concat(arr.map(function (x) { return '・' + x; })) : []; };
    var dec = asArray(op.decisions);
    var ppl = asArray(op.participants).map(function (x) { return x && x.name ? String(x.name) : ''; }).filter(Boolean);
    return ['【面談報告】'].concat(reportHead(r, c, op.title || mTitle(r)), ppl.length > 1 ? ['参加者：' + ppl.join('・')] : [],
      sec('要点', op.gist),
      dec.length ? sec('決まったこと', dec) : ['', '■ 決まったこと', 'この面談で決まったことはありません'],
      sec('次にやること', asArray(op.todos).map(opTodo)),
      sec('お客様の状況', op.situation), sec('ご意向', op.wishes), sec('ご提案と理由', op.proposals), sec('気をつけること', op.cautions),
      op.next ? ['', '■ 次回', op.next] : [], ['', '以上']).join('\n');
  }
  /* 会社に出す報告文。1枚の要点があればそれで作る。無ければ、いまある議事録を報告の形にならべ直す */
  function reportText(r, c) {
    var op0 = opGet(r);
    if (op0) return onePagerText(r, c, op0);
    var d = mTime(r), u = fp().auth && fp().auth.currentUser, tasks = mTasks(r);
    var kc = asArray(r.key_concerns).map(function (x) { return typeof x === 'string' ? x : (x.text || x.title || ''); }).filter(Boolean);
    var bodyTxt = String(r.summary || r.transcript_summary || '')
      .replace(/^##?#?\s+[^\n]+\n\s*[（(]?\s*該当なし\s*[)）]?\s*$/gim, '')
      .replace(/^#{1,4}\s+(.+)$/gm, '\n■ $1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/^\s*[-•*●▪]\s+/gm, '・').replace(/\n{3,}/g, '\n\n').trim();
    if (bodyTxt && !/^■/.test(bodyTxt)) bodyTxt = '■ 内容\n' + bodyTxt;
    var who = c ? c.name : (r.customerName || '');
    return ['【面談報告】',
      '日時：' + (d ? d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日（' + WD[d.getDay()] + '）' + fmtTime(d) + '〜' + (r.zoomDurationMin ? '（' + r.zoomDurationMin + '分）' : '') : ''),
      'お客様：' + who + ' 様',
      '方法：' + ({ 'Zoom': 'Zoom', '録音': '対面（録音）', '手入力': '対面' }[mKind(r)] || mKind(r)),
      '担当：' + ((u && (u.displayName || u.email)) || ''),
      '件名：' + mTitle(r), '',
      '■ 要点', mGist(r, 200), '',
      bodyTxt,
      kc.length ? '\n■ お客様の関心ごと\n' + kc.map(function (x) { return '・' + x; }).join('\n') : '',
      tasks.length ? '\n■ 次にやること\n' + tasks.map(function (x) { return '・' + x; }).join('\n') : '',
      r.next_meeting_suggestion ? '\n■ 次回に向けて\n' + r.next_meeting_suggestion : '',
      '', '以上'].filter(function (x, i, a) { return x !== '' || (a[i - 1] !== ''); }).join('\n').replace(/\n{3,}/g, '\n\n');
  }
  function reportModal(r, c, saved) {
    modal('<h2>会社への報告文</h2><p>' + (saved ? '前につくった報告文です。' : '議事録を報告の形にならべました。') + '足りないところは、ここで直してからコピーできます。' + (c ? 'コピーやPDFにしたものは、' + esc(c.name) + ' 様の「報告書」に残ります。' : '') + '</p>' +
      '<textarea class="fps-input" id="fps-r-text" style="min-height:340px;font-size:14px;line-height:1.8">' + esc(saved ? saved.text : reportText(r, c)) + '</textarea>' +
      '<div class="fps-actions"><button type="button" class="fps-btn is-quiet" data-close>とじる</button><button type="button" class="fps-btn" id="fps-r-pdf">報告書（PDF）にする</button><button type="button" class="fps-btn is-main" id="fps-r-copy">コピーする</button></div>', function (el) {
      $('[data-close]', el).addEventListener('click', closeModal);
      $('#fps-r-pdf', el).addEventListener('click', function () { reportPdf($('#fps-r-text', el).value, { c: c, r: r, saved: saved, editor: true }); });
      $('#fps-r-copy', el).addEventListener('click', async function () { var t = $('#fps-r-text', el).value; this.textContent = (await copyText(t)) ? 'コピーしました' : 'コピーできませんでした'; saveReport(c, r, t, saved); });
    }, 'laptop');
  }

  /* ---------- 1枚の報告書（PDF） ---------- */
  var SHEET_W = 794, SHEET_H = 1123;   // A4（96dpi）
  function parseReport(text) {
    var head = {}, secs = [], cur = null;
    String(text || '').split('\n').forEach(function (ln) {
      var t = ln.trim(), m;
      if (/^【.*】$/.test(t) || t === '以上') return;
      if ((m = t.match(/^■\s*(.+)$/))) { cur = { t: m[1].trim(), lines: [] }; secs.push(cur); return; }
      if (!cur && (m = t.match(/^(日時|お客様|方法|担当|件名|参加者)[：:]\s*(.*)$/))) { head[m[1]] = m[2].trim(); return; }
      if (cur && t) cur.lines.push(t);
    });
    return { head: head, secs: secs.filter(function (x) { return x.lines.length; }) };
  }
  // 「・【だれ】やること（期限）」を分ける
  function nextParts(ln) {
    var b = String(ln).match(/^[・\-•●▪]\s*(.+)$/), tx = b ? b[1] : String(ln), wm = tx.match(/^【([^】]{1,16})】\s*(.+)$/), who = wm ? wm[1] : '', due = '';
    if (wm) tx = wm[2];
    var dm = tx.match(/^(.+?)[（(]([^（()）]{1,16})[)）]$/); if (dm) { tx = dm[1]; due = dm[2]; }
    return { who: who, tx: tx, due: due };
  }
  function isFpWho(w) { return /FP|ＦＰ|担当|プランナー/.test(String(w || '')); }
  function whoLabel(w) { return !w || /^(未定|不明|だれか)$/.test(w) ? '担当がまだ決まっていないこと' : w + ' がやること'; }
  // やることが3人以上に分かれる時は、人ごとにならべる（出てきた順）。そうでなければ null
  function groupNext(lines) {
    var parts = lines.map(nextParts), whos = [];
    parts.forEach(function (x) { if (whos.indexOf(x.who) < 0) whos.push(x.who); });
    if (whos.filter(Boolean).length < 3) return null;
    var out = [];
    whos.forEach(function (w) { lines.forEach(function (ln, i) { if (parts[i].who === w) out.push(ln); }); });
    return out;
  }
  // dn = 詰めた形（中身が多い時）。余白と行間をつめ、期限はやることの文のうしろに付ける
  function sheetSection(sec, kind, dn) {
    var num = sec.numFrom || 0, lastWho = null;
    var items = sec.lines.map(function (ln) {
      var b = ln.match(/^[・\-•●▪]\s*(.+)$/);
      if (kind === 'next') {
        num++;
        var np = nextParts(ln), hd = '', fpw = isFpWho(np.who), wc = fpw ? '#C41D00' : '#1D4A42';
        if (sec.group && np.who !== lastWho) {
          hd = '<div style="font-size:.86em;font-weight:700;color:' + wc + ';margin:' + (lastWho === null ? '0' : (dn ? '.5em' : '.7em')) + ' 0 ' + (dn ? '.3em' : '.45em') + ';padding:0 0 ' + (dn ? '.15em' : '.25em') + ';border-bottom:1px solid ' + (fpw ? '#F8C9BD' : '#C5E3DB') + '">' + esc(whoLabel(np.who)) + '</div>';
          lastWho = np.who;
        }
        return hd + '<div style="display:flex;gap:.7em;align-items:flex-start;margin:0 0 ' + (dn ? '.4em' : '.6em') + '"><span style="flex:0 0 auto;width:1.7em;height:1.7em;border-radius:50%;background:#F02300;color:#fff;font-weight:700;font-size:.85em;line-height:1;display:flex;align-items:center;justify-content:center">' + num + '</span><span style="flex:1;min-width:0;line-height:' + (dn ? '1.5' : '1.6') + '">' +
          (np.who && !sec.group ? '<span style="display:block;font-size:.78em;font-weight:700;line-height:1.4;color:' + wc + ';margin:0 0 .1em">' + esc(np.who) + '</span>' : '') +
          '<span style="display:block;font-weight:600">' + esc(np.tx) + (dn && np.due ? '<span style="font-weight:400;font-size:.82em;color:#8A7762">（' + esc(np.due) + '）</span>' : '') + '</span>' +
          (!dn && np.due ? '<span style="display:block;font-size:.82em;color:#8A7762;margin-top:.05em">期限：' + esc(np.due) + '</span>' : '') + '</span></div>';
      }
      if (b) return '<div style="display:flex;gap:.55em;align-items:flex-start;margin:0 0 ' + (dn ? '.18em' : '.35em') + '"><span style="flex:0 0 auto;width:.42em;height:.42em;border-radius:50%;background:' + (kind === 'care' ? '#1D4A42' : '#C9B79A') + ';margin-top:' + (dn ? '.56em' : '.65em') + '"></span><span style="flex:1;min-width:0;line-height:' + (dn ? '1.5' : '1.65') + '">' + esc(b[1]) + '</span></div>';
      return '<div style="margin:0 0 ' + (dn ? '.25em' : '.4em') + ';line-height:' + (dn ? '1.55' : '1.7') + '">' + esc(ln) + '</div>';
    }).join('');
    var box = kind === 'next' ? 'background:#FFF4F0;border:1px solid #F8C9BD;' : kind === 'care' ? 'background:#EAF5F2;border:1px solid #C5E3DB;' : kind === 'plan' ? 'background:#F7F1E5;border:1px solid #E6DCC8;' : 'background:#fff;border:1px solid #E6DCC8;';
    var col = kind === 'next' ? '#C41D00' : kind === 'care' ? '#1D4A42' : '#6B5A46';
    return '<section style="' + box + 'border-radius:12px;padding:' + (dn ? '.65em .95em .4em' : '.95em 1.15em .65em') + ';margin:0 0 ' + (dn ? '.55em' : '.85em') + '">' +
      '<div style="font-size:.86em;font-weight:700;color:' + col + ';margin:0 0 ' + (dn ? '.35em' : '.55em') + '">' + esc(sec.t) + '</div>' + items +
      (sec.more ? '<div style="font-size:.8em;color:#8A7762;margin:.1em 0 .45em">ほか ' + sec.more + '件（くわしくはハカドルの議事録へ）</div>' : '') + '</section>';
  }
  /* ---- 1枚に収めるための整理 ---- */
  function secRank(t) {
    if (/^要点/.test(t)) return 0;
    if (/決定|決ま|合意|結論/.test(t)) return 1;
    if (/次にやること|やること|宿題|タスク|アクション|対応|TODO|ToDo|ＴＯＤＯ/i.test(t)) return 2;
    if (/関心|懸念|不安|気にな|悩み|気をつけ|注意|リスク/.test(t)) return 3;
    if (/次回/.test(t)) return 4;
    if (/現状|状況|家計|資産|保有|家族|収入|契約/.test(t)) return 5;
    return 6;
  }
  // 入りきらない時に外す順（大きいほど先に外す）。ご意向は保険の話で大事なので、状況より後まで残す
  function secDrop(x) { if (x.rank <= 4) return x.rank; if (/意向|要望|希望/.test(x.t)) return 4.5; if (/提案/.test(x.t)) return 5.5; return x.rank + 1; }
  function sheetKind(t) {
    var r = secRank(t);
    return r === 2 ? 'next' : r === 3 ? 'care' : r === 4 ? 'plan' : '';
  }
  function normLine(x) { return String(x).replace(/^[・\-•●▪\s]+/, '').replace(/[\s、。,.・()（）「」]/g, ''); }
  function clipText(t, max) {
    t = String(t).trim();
    if (t.length <= max) return t;
    var cut = t.slice(0, max), i = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('、'), cut.lastIndexOf('（'), cut.lastIndexOf(' '));
    if (i > max * 0.6) cut = cut.slice(0, i);
    return cut.replace(/[、（(\s]+$/, '') + '…';
  }
  /* level が上がるほど短くする（0：削らない → 9：要点と大事なところだけ） */
  // hi = 決まったこと・やることの件数、lo = そのほかの件数（大事なまとまりほど多く残す）
  var FIT = [
    { hi: 99, lo: 99, chars: 9999, para: 99999, keep: 99, gistN: 6, gistC: 9999, gistP: 99999 },
    { hi: 9, lo: 6, chars: 120, para: 260, keep: 9, gistN: 4, gistC: 90, gistP: 220 },
    { hi: 8, lo: 5, chars: 90, para: 200, keep: 9, gistN: 4, gistC: 90, gistP: 220 },
    { hi: 8, lo: 4, chars: 80, para: 180, keep: 9, gistN: 4, gistC: 80, gistP: 200 },
    { hi: 7, lo: 4, chars: 72, para: 160, keep: 8, gistN: 4, gistC: 80, gistP: 200 },
    { hi: 7, lo: 3, chars: 64, para: 140, keep: 8, gistN: 4, gistC: 64, gistP: 150 },
    { hi: 6, lo: 3, chars: 60, para: 130, keep: 7, gistN: 4, gistC: 64, gistP: 150 },
    { hi: 5, lo: 3, chars: 52, para: 110, keep: 6, gistN: 3, gistC: 64, gistP: 150 },
    { hi: 4, lo: 2, chars: 46, para: 90, keep: 5, gistN: 3, gistC: 56, gistP: 120 },
    { hi: 3, lo: 2, chars: 40, para: 70, keep: 3, gistN: 3, gistC: 48, gistP: 100 }
  ];
  function condense(p, level) {
    var L = FIT[Math.min(level, FIT.length - 1)], seen = {}, cut = false;
    var clip = function (t, max) { var o = clipText(t, max); if (o !== String(t).trim()) cut = true; return o; };
    var secs = p.secs.map(function (x, i) { return { t: x.t, lines: x.lines.slice(), rank: secRank(x.t), i: i }; });
    secs.sort(function (a, b) { return a.rank - b.rank || a.i - b.i; });
    var out = [];
    secs.forEach(function (x) {
      if (x.rank === 0) {
        if (out.some(function (y) { return y.rank === 0; })) { x.lines.forEach(function (l) { seen[normLine(l)] = 1; }); return; }
        if (x.lines.length > L.gistN) cut = true;
        var gl = x.lines.length > 1 ? x.lines.slice(0, L.gistN).map(function (l) { return clip(l, L.gistC); }) : [clip(x.lines.join(''), L.gistP)];
        out.push({ t: x.t, lines: gl, rank: 0, more: 0 });
        x.lines.forEach(function (l) { seen[normLine(l)] = 1; });
        return;
      }
      var lines = x.lines.filter(function (l) { var k = normLine(l); if (!k || seen[k]) return false; seen[k] = 1; return true; });
      if (!lines.length) return;
      var bullets = lines.filter(function (l) { return /^[・\-•●▪]/.test(l); });
      var kept, more = 0;
      if (level === 0) kept = lines;
      else if (bullets.length >= lines.length / 2) {
        var cap = x.rank <= 2 ? L.hi : L.lo;
        kept = lines.slice(0, cap).map(function (l) { var b = l.match(/^[・\-•●▪]\s*(.+)$/); return '・' + clip(b ? b[1] : l, L.chars); });
        more = Math.max(0, lines.length - cap);
        if (more) cut = true;
      } else {
        kept = [clip(lines.join(''), L.para)];
      }
      var gk = x.rank === 2 ? groupNext(kept) : null;
      out.push({ t: x.t, lines: gk || kept, rank: x.rank, more: more, group: !!gk });
    });
    // 入りきらないときは、大事でないまとまりから外す（要点・決まったこと・やることは残す）
    var body = out.filter(function (x) { return x.rank !== 0; });
    if (body.length > L.keep) {
      var drop = body.slice().sort(function (a, b) { return secDrop(b) - secDrop(a); }).slice(0, body.length - L.keep);
      out = out.filter(function (x) { return drop.indexOf(x) < 0; });
      cut = true;
    }
    return { head: p.head, secs: out, cut: cut };
  }
  var BAND1 = 74, FOOT = 56;
  // 昔の画面の CSS に「style に font-size:11px と書いてある要素は、スマホでは 12.5px にする」という決まりがある。紙の中に効かないよう、px の大きさは calc() で書く
  function fz(n) { return 'font-size:calc(' + n + 'px)'; }
  var BODY_MAX = SHEET_H - BAND1 - FOOT;   // 本文（上の余白こみ）が使える高さ。これより下は「ハカドルで作成」の帯
  /* 紙の中の文字の決まり。
     PDF は html2canvas が canvas に描いて作る。canvas は「字詰め」（font-feature-settings: palt。前の画面の CSS が body に付けている）を使えないので、
     字詰めが効いたままだと、画面より字の幅が広く描かれて、となりの字に重なる。→ 紙の中では字詰めを切る。
     さらに letter-spacing をほんの少し付けると、html2canvas は 1 文字ずつ「画面と同じ位置」に描く（言葉のかたまりで描かない）ので、字の幅がずれても重ならない */
  var SHEET_TEXT = 'font-family:\'Noto Sans JP\',\'Hiragino Sans\',\'Hiragino Kaku Gothic ProN\',\'Yu Gothic\',sans-serif;line-height:1.6;letter-spacing:.01px;font-feature-settings:normal;font-variant-ligatures:none;font-variant-numeric:normal;font-weight:400;font-style:normal;' +
    'text-align:left;text-indent:0;text-transform:none;white-space:normal;word-break:normal;overflow-wrap:anywhere;-webkit-text-size-adjust:100%;text-size-adjust:100%;text-spacing-trim:space-all;';
  function sheetTile(k, v, dn) { return v ? '<div style="flex:1 1 0;min-width:0;background:#F7F1E5;border-radius:10px;padding:' + (dn ? '.45em .8em' : '.7em .95em') + '"><div style="font-size:.74em;color:#8A7762;font-weight:700;margin-bottom:.2em">' + k + '</div><div style="font-weight:700;line-height:1.45;overflow-wrap:anywhere">' + esc(clipText(String(v).replace(/（\d+分）$/, ''), 40)) + '</div></div>' : ''; }
  // 紙の上: 件名・お客様などの欄・参加者・要点
  function sheetIntro(p, dn) {
    var h = p.head, gist = null;
    p.secs.forEach(function (x) { if (!gist && x.rank === 0) gist = x; });
    return '<div style="font-size:1.55em;font-weight:700;line-height:1.4;margin:0 0 ' + (dn ? '.4em' : '.6em') + '">' + esc(clipText(h['件名'] || '面談の記録', 48)) + '</div>' +
      '<div style="display:flex;gap:.7em;margin:0 0 ' + (h['参加者'] ? (dn ? '.4em' : '.6em') : (dn ? '.7em' : '1.1em')) + '">' + sheetTile('お客様', h['お客様'], dn) + sheetTile('日時', h['日時'], dn) + sheetTile('方法', h['方法'], dn) + sheetTile('担当', h['担当'], dn) + '</div>' +
      (h['参加者'] ? '<div style="display:flex;gap:.8em;align-items:baseline;margin:0 0 ' + (dn ? '.7em' : '1.1em') + ';line-height:1.6"><span style="flex:none;font-size:.78em;font-weight:700;color:#8A7762">参加者</span><span style="flex:1;min-width:0;font-weight:600">' + esc(clipText(h['参加者'], 110)) + '</span></div>' : '') +
      (gist ? '<section style="background:#EAF5F2;border-left:6px solid #1D4A42;border-radius:0 12px 12px 0;padding:' + (dn ? '.65em 1em' : '.95em 1.2em') + ';margin:0 0 ' + (dn ? '.7em' : '1.1em') + '"><div style="font-size:.86em;font-weight:700;color:#1D4A42;margin-bottom:' + (dn ? '.2em' : '.35em') + '">要点</div><div style="font-size:' + (dn ? '1.04em' : '1.08em') + ';font-weight:600;line-height:' + (dn ? '1.55' : '1.7') + '">' +
        gist.lines.map(function (l) { var b = String(l).match(/^[・\-•●▪]\s*(.+)$/); return b ? '<div style="display:flex;gap:.6em;align-items:flex-start;margin:0 0 ' + (dn ? '.1em' : '.2em') + '"><span style="flex:0 0 auto;width:.44em;height:.44em;border-radius:50%;background:#1D4A42;margin-top:' + (dn ? '.56em' : '.63em') + '"></span><span style="flex:1;min-width:0">' + esc(b[1]) + '</span></div>' : '<div>' + esc(l) + '</div>'; }).join('') + '</div></section>' : '');
  }
  // 紙の枠（上の赤い帯・下の「ハカドルで作成」）。本文は必ず帯の上で止める（下の帯に重ねない）
  var SHEET_DATE = null;   // 紙の「作成日」に出す日（null なら今日）
  function sheetPage(inner, h, fs, dn) {
    var now = SHEET_DATE || new Date();
    return '<div data-sheet style="width:' + SHEET_W + 'px;height:' + SHEET_H + 'px;background:#fff;color:#2B2118;' + fz(fs) + ';position:relative;overflow:hidden;box-sizing:border-box;' + SHEET_TEXT + '">' +
      '<style>#fps-sheet-host [data-sheet] *{box-sizing:border-box}</style>' +
      '<div style="height:' + BAND1 + 'px;background:#F02300;display:flex;align-items:center;justify-content:space-between;padding:0 38px">' +
        '<img src="/mascot/logo-white.png" alt="" style="height:42px;width:auto;max-width:none;display:block">' +
        '<div style="color:#fff;text-align:right"><div style="' + fz(21) + ';font-weight:700;letter-spacing:.14em;line-height:1.2">面談報告書</div><div style="' + fz(11) + ';opacity:.9;margin-top:3px;line-height:1.3">' + esc(clipText(h['日時'] || '', 40)) + '</div></div></div>' +
      '<div data-body style="padding:' + (dn ? 20 : 26) + 'px 38px 0;display:flow-root;max-height:' + BODY_MAX + 'px;overflow:hidden">' + inner + '</div>' +
      '<div data-foot style="position:absolute;left:38px;right:38px;bottom:20px;display:flex;align-items:center;justify-content:space-between;border-top:1px solid #E6DCC8;padding-top:9px;' + fz(10.5) + ';line-height:1.6;color:#8A7762;background:#fff">' +
        '<span style="display:flex;align-items:center;gap:7px"><img src="/mascot/smile.png" alt="" style="height:22px;width:auto;max-width:none">ハカドルで作成</span>' +
        '<span>作成日 ' + now.getFullYear() + '年' + (now.getMonth() + 1) + '月' + now.getDate() + '日</span></div>' +
      '</div>';
  }
  function sheetCols(L, R, ratio, dn) {
    var sec = function (x) { return sheetSection(x.s, x.k, dn); };
    if (!R.length) return '<div data-col>' + L.map(sec).join('') + '</div>';
    return '<div style="display:flex;gap:' + (dn ? '1em' : '1.3em') + ';align-items:flex-start"><div data-col style="flex:' + ratio + ' 1 0;min-width:0">' + L.map(sec).join('') + '</div><div data-col style="flex:1 1 0;min-width:0">' + R.map(sec).join('') + '</div></div>';
  }
  /* 1枚に収まる並べ方をさがす。実際に置いて高さを測る（文字数からの見積もりではなく）。
     ① いつもの並べ方（左：決まったこと・状況・意向・提案／右：やること・気をつけること・次回）
     ② 左右の高さがそろうように入れかえた並べ方（左右の幅も 2 通り）
     ③ 1 列
     収まるものが無ければ null */
  function sheetArrange(host, p, fs, dn) {
    var items = [];
    p.secs.forEach(function (x) { if (x.rank !== 0) items.push({ s: x, k: sheetKind(x.t) }); });
    var intro = sheetIntro(p, dn);
    var put = function (cols) { host.innerHTML = sheetPage(intro + cols, p.head, fs, dn); return host.firstChild; };
    var fits = function (node) { var b = node.querySelector('[data-body]'); return b.scrollHeight <= BODY_MAX; };
    var ord = function (arr) { return arr.slice().sort(function (a, b) { return (b.k === 'next') - (a.k === 'next') || items.indexOf(a) - items.indexOf(b); }); };
    if (items.length < 2) { var n1 = put(sheetCols(items, [], 1, dn)); return fits(n1) ? n1 : null; }
    var natR = items.filter(function (x) { return x.k; }), natL = items.filter(function (x) { return !x.k; });
    if (!natL.length) { natL = natR; natR = []; }
    // 各まとまりの高さを、左の列・右の列それぞれで測る
    var measure = function (ratio) {
      var node = put(sheetCols(items, items, ratio, dn)), cols = node.querySelectorAll('[data-col]');
      var hs = function (col) { return [].map.call(col.children, function (el) { return el.offsetHeight + (parseFloat(getComputedStyle(el).marginBottom) || 0); }); };
      var b = node.querySelector('[data-body]');
      return { l: hs(cols[0]), r: hs(cols[1]), top: cols[0].parentNode.offsetTop - b.offsetTop };   // top = 本文の上の余白 ＋ 件名・要点の高さ
    };
    var tried = {};
    var attempt = function (L, R, ratio) {
      var key = ratio + '|' + L.map(function (x) { return items.indexOf(x); }).join(',');
      if (tried[key]) return null; tried[key] = 1;
      var node = put(sheetCols(ord(L), ord(R), ratio, dn));
      return fits(node) ? node : null;
    };
    var got = null, m1 = measure(1.45), sum = function (arr, hs) { return arr.reduce(function (n, x) { return n + hs[items.indexOf(x)]; }, 0); };
    if (natR.length && m1.top + Math.max(sum(natL, m1.l), sum(natR, m1.r)) <= BODY_MAX + 1) got = attempt(natL, natR, 1.45);
    if (got) return got;
    var best = null;
    [[1.45, m1], [1, null]].forEach(function (pr) {
      var m = pr[1] || measure(pr[0]), n = items.length, pick = null;
      if (n <= 14) {
        for (var mask = 1; mask < (1 << n) - 1; mask++) {
          var a = 0, c = 0, off = 0;
          for (var i = 0; i < n; i++) { if (mask >> i & 1) { c += m.r[i]; if (!items[i].k) off++; } else { a += m.l[i]; if (items[i].k) off++; } }
          var cost = Math.max(a, c) + off * 0.01;
          if (!pick || cost < pick.cost) pick = { cost: cost, mask: mask };
        }
      } else {
        // まとまりがとても多い時: 高いものから、低いほうの列へ
        var idx = items.map(function (_, i) { return i; }).sort(function (x, y) { return m.l[y] - m.l[x]; }), a2 = 0, c2 = 0, mk = 0;
        idx.forEach(function (i) { if (a2 <= c2) a2 += m.l[i]; else { c2 += m.r[i]; mk |= (1 << i); } });
        pick = { cost: Math.max(a2, c2), mask: mk };
      }
      if (pick && (!best || pick.cost < best.cost)) best = { cost: pick.cost, mask: pick.mask, ratio: pr[0], top: m.top };
    });
    if (best && best.top + best.cost <= BODY_MAX + 1) {
      got = attempt(items.filter(function (_, i) { return !(best.mask >> i & 1); }), items.filter(function (_, i) { return best.mask >> i & 1; }), best.ratio);
      if (got) return got;
    }
    var one = put(sheetCols(items, [], 1, dn));
    return fits(one) ? one : null;
  }
  // 試す順: [短くする度合い, 詰めた形か, 文字の大きさ…]。
  //   まず削らずに：ふつうの形 13→12px → 詰めた形 12.5→11px。それでも入らなければ、詰めた形のまま、少しずつ短くする
  var FIT_PLAN = [[0, 0, 13, 12.5, 12], [0, 1, 12.5, 12, 11.5, 11], [1, 1, 12, 11.5, 11], [2, 1, 12, 11.5, 11], [3, 1, 11.5, 11], [4, 1, 11.5, 11], [5, 1, 11.5, 11], [6, 1, 11.5, 11], [7, 1, 11.5, 11], [8, 1, 11], [9, 1, 11, 10.5, 10]];
  /* 報告書を組む（画面の外に置く）。必ず A4・1枚。入らない時は、字を小さく → 余白をつめる → 大事なところを残して短く */
  function buildSheet(text, madeAt) {
    SHEET_DATE = toDate(madeAt) || null;
    var host = document.getElementById('fps-sheet-host');
    if (host) host.remove();
    host = document.createElement('div'); host.id = 'fps-sheet-host';
    host.style.cssText = 'position:fixed;left:-10000px;top:0;width:' + SHEET_W + 'px;pointer-events:none;z-index:-1';
    document.body.appendChild(host);
    var parsed = parseReport(text), node = null, p = null, fs = 0, level = 0, dn = 0, last = '';
    for (var a = 0; a < FIT_PLAN.length && !node; a++) {
      level = FIT_PLAN[a][0]; dn = FIT_PLAN[a][1];
      var q = condense(parsed, level), sig = dn + JSON.stringify(q.secs);
      if (p && sig === last) continue;   // 前の度合いと中身が同じなら、やり直さない
      p = q; last = sig;
      for (var b = 2; b < FIT_PLAN[a].length && !node; b++) { fs = FIT_PLAN[a][b]; node = sheetArrange(host, p, fs, dn); }
    }
    var cut = false;
    if (!node) {
      // ここまで来るのは、1 つの文がとても長い時だけ。いちばん短い形で置く（本文は下の帯の手前で止まる。重ならない）
      host.innerHTML = sheetPage(sheetIntro(p, 1) + sheetCols(p.secs.filter(function (x) { return x.rank !== 0; }).map(function (x) { return { s: x, k: sheetKind(x.t) }; }), [], 1, 1), p.head, fs, 1);
      node = host.firstChild; cut = true;
    }
    return { host: host, node: node, nodes: [node], pages: 1, fontSize: fs, level: level, dense: !!dn, cut: cut, trimmed: !!(p.cut || cut) };
  }
  var scriptCache = {};
  function loadScript(url) {
    if (!scriptCache[url]) scriptCache[url] = new Promise(function (ok, ng) {
      var sc = document.createElement('script'); sc.src = url; sc.async = true;
      sc.onload = ok; sc.onerror = function () { delete scriptCache[url]; ng(new Error('読み込めませんでした')); };
      document.head.appendChild(sc);
    });
    return scriptCache[url];
  }
  // 紙に使う字の形（Noto Sans JP）を、測る前に読み込んでおく（あとから字の形が変わると、行の折れ方が変わってしまうため）
  async function sheetFonts(text) {
    try {
      if (!document.fonts || !document.fonts.load) return;
      var sample = String(text || '').slice(0, 8000) + '面談報告書お客様日時方法担当参加者要点期限作成日年月ハカドルで作成がやること担当がまだ決まっていないことほか件（くわしくは議事録へ）●…0123456789';
      await Promise.race([
        Promise.all(['400', '600', '700'].map(function (w) { return document.fonts.load(w + ' 13px "Noto Sans JP"', sample); })),
        new Promise(function (r) { setTimeout(r, 2500); })
      ]);
      if (document.fonts.ready) await Promise.race([document.fonts.ready, new Promise(function (r) { setTimeout(r, 1500); })]);
    } catch (_) {}
  }
  // 紙を組んで、PDF に入れる絵（canvas）にする
  async function sheetRender(text, madeAt) {
    await Promise.all([
      window.html2canvas ? null : loadScript('https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js'),
      sheetFonts(text)
    ]);
    var sh = buildSheet(text, madeAt);
    await Promise.all([].map.call(sh.host.querySelectorAll('img'), function (im) { return im.complete ? null : new Promise(function (r) { im.onload = im.onerror = r; }); }));
    var canvas = await window.html2canvas(sh.node, {
      scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false, width: SHEET_W, height: SHEET_H, windowWidth: SHEET_W,
      // 念のため: 描く直前の写し（html2canvas が作る複製）でも高さを確かめる。機種や字の形の違いで伸びていたら、字を少し小さくして必ず 1 枚に収める
      onclone: function (doc, el) {
        try {
          var b = el && el.querySelector('[data-body]'), f = parseFloat(getComputedStyle(el).fontSize) || 12;
          while (b && b.scrollHeight > BODY_MAX && f > 9) { f -= 0.25; el.style.fontSize = 'calc(' + f + 'px)'; }
        } catch (_) {}
      }
    });
    return { sh: sh, canvases: [canvas] };
  }
  /* つくった PDF は、この端末にものこす（次に開く時は作り直さない）。端末に無い時（別の端末など）は、のこしてある中身から同じものを組み直す */
  var SHEET_VER = '20261203D';   // 紙の組み方を変えたら上げる（端末にのこした PDF は使わず、組み直す）
  var pdfMem = {};
  function pdfKey(text, madeAt) {
    var s = SHEET_VER + '|' + String(madeAt || '').slice(0, 10) + '|' + String(text || ''), h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return tenantId() + ':' + h.toString(36) + ':' + s.length;
  }
  function pdfDb() {
    return Promise.race([new Promise(function (ok) {
      try {
        var q = indexedDB.open('fps-pdf', 1);
        q.onupgradeneeded = function () { var os = q.result.createObjectStore('pdf', { keyPath: 'k' }); os.createIndex('t', 't'); };
        q.onsuccess = function () { ok(q.result); };
        q.onerror = q.onblocked = function () { ok(null); };
      } catch (_) { ok(null); }
    }), new Promise(function (ok) { setTimeout(function () { ok(null); }, 1200); })]);
  }
  async function pdfGet(k) {
    if (pdfMem[k]) return pdfMem[k];
    var db = await pdfDb(); if (!db) return null;
    return new Promise(function (ok) {
      var done = function (v) { try { db.close(); } catch (_) {} ok(v); };
      try {
        var q = db.transaction('pdf').objectStore('pdf').get(k);
        q.onsuccess = function () {
          var v = q.result;
          if (!v || !v.buf || !v.shot) return done(null);
          pdfMem[k] = { blob: new Blob([v.buf], { type: 'application/pdf' }), shot: v.shot, trimmed: !!v.trimmed };
          done(pdfMem[k]);
        };
        q.onerror = function () { done(null); };
      } catch (_) { done(null); }
    });
  }
  async function pdfPut(k, v) {
    pdfMem[k] = v;
    try {
      var buf = await v.blob.arrayBuffer(), db = await pdfDb(); if (!db) return;
      var tx = db.transaction('pdf', 'readwrite'), os = tx.objectStore('pdf');
      os.put({ k: k, buf: buf, shot: v.shot, trimmed: !!v.trimmed, t: Date.now() });
      // 新しい順に 20 件まで
      var n = 0, cur = os.index('t').openKeyCursor(null, 'prev');
      cur.onsuccess = function () { var c = cur.result; if (!c) return; if (++n > 20) os.delete(c.primaryKey); c.continue(); };
      tx.oncomplete = tx.onerror = tx.onabort = function () { try { db.close(); } catch (_) {} };
    } catch (_) {}
  }
  /* 「報告書を見る」の行を押した時: そのまま報告書（PDF）を開く
     ・のこしてある報告書（直したもの／前に開いたもの）は、その中身で
     ・自動の報告書で、作った後に議事録の中身が変わっていたら、新しい中身で作り直す
     ・まだ一度も開いていない議事録は、要点（サーバーが議事録と一緒に作ってある）を受け取って PDF にする */
  function openReport(c, r, sv) {
    if (sv && (!r || !sv.auto || !sv.srcSig || sv.srcSig === opSig(r))) return reportPdf(sv.text, { c: c, r: r, saved: sv, list: true });
    if (!r) return null;
    return withOnePager(r, c, function () { reportPdf(reportText(r, c), { c: c, r: r, saved: sv || null, list: true }); }, true);
  }
  /* 報告書（PDF）を出す。o = { c: お客様, r: 議事録, saved: のこしてある報告書, list: 一覧から開いた, editor: 報告文の画面から }
     ・同じ中身で前に PDF にしてあれば、作り直さずに開く（紙の「作成日」も、つくった日のまま）
     ・初めての時はつくって、お客様の「報告書」にのこす */
  async function reportPdf(text, o) {
    o = o || {};
    var c = o.c || null, r = o.r || null;
    var prev = o.saved || savedReportOf(c, r);
    var again = !!(prev && prev.pdfAt && String(prev.text || '').trim() === String(text || '').slice(0, 8000).trim());
    var madeAt = again ? prev.pdfAt : new Date().toISOString();
    var p = parseReport(text);
    var name = ('面談報告_' + String(p.head['お客様'] || '').replace(/\s*様$/, '') + '_' + String(p.head['日時'] || '').replace(/[（(].*$/, '')).replace(/[\\/:*?"<>|\s]/g, '') + '.pdf';
    var key = pdfKey(text, madeAt), hit = null;
    try { hit = await pdfGet(key); } catch (_) { hit = null; }
    try {
      if (!hit) {
        modal('<h2>' + (again || o.list ? '報告書（PDF）を開いています…' : '報告書（PDF）をつくっています…') + '</h2><div class="fps-loading">数秒かかります</div>', null, null);
        var out = (await Promise.all([
          sheetRender(text, madeAt),
          (window.jspdf && window.jspdf.jsPDF) ? null : loadScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js')
        ]))[0];
        var sh = out.sh, canvas = out.canvases[0];
        var doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4', compress: true });
        doc.addImage(canvas.toDataURL('image/jpeg', 0.93), 'JPEG', 0, 0, 595.28, 841.89);
        hit = { blob: doc.output('blob'), shot: canvas.toDataURL('image/jpeg', 0.7), trimmed: !!sh.trimmed };
        sh.host.remove();
        pdfPut(key, hit);
      }
      // のこす。ただし AI が要点を作れず、議事録をそのまま並べただけの時（r があるのに要点が無い）は、のこさない（次に開いた時に作り直せるように）
      if (!again && (o.editor || !r || opGet(r) || o.saved)) saveReport(c, r, text, o.saved || null, madeAt);
      var blob = hit.blob, md = toDate(madeAt);
      var entry = again ? prev : { minuteKey: r ? mKey(r) : (o.saved ? o.saved.minuteKey : ''), title: o.saved ? o.saved.title : (r ? mTitle(r) : '面談の記録'), date: o.saved ? o.saved.date : (r && mTime(r) ? mTime(r).toISOString() : ''), text: String(text).slice(0, 8000), pdfAt: madeAt };
      var quiet = again || o.list;   // 一覧から開いた時は「できました」ではなく、報告書そのものとして見せる
      modal('<h2>' + (quiet ? '報告書（PDF）' : '報告書（PDF）ができました') + '</h2>' +
        '<p>' + (again && md ? md.getFullYear() + '年' + (md.getMonth() + 1) + '月' + md.getDate() + '日につくった報告書です。' : 'A4・1枚のPDFです。') +
        (hit.trimmed ? '1枚に収まるように、大事なところを残して短くまとめました。全文はハカドルの議事録にあります。' : '') +
        (quiet ? '' : '会社へのメールや社内チャットに、そのまま添付できます。' + (c ? esc(c.name) + ' 様の「報告書」に残りました。次からは、つくり直さずに開けます。' : '')) + '</p>' +
        '<div style="border:1px solid var(--fps-line,#E6DCC8);border-radius:10px;overflow:hidden;background:#fff"><img alt="報告書の見本" src="' + hit.shot + '" style="display:block;width:100%;height:auto"></div>' +
        '<div class="fps-actions is-main-first"><button type="button" class="fps-btn is-quiet" data-close>とじる</button>' + (c ? '<button type="button" class="fps-btn" id="fps-pdf-edit">内容を直す</button>' : '') +
        '<button type="button" class="fps-btn is-main" id="fps-pdf-save">' + ((isPhone() || window.FP_NATIVE) ? '保存・共有する' : 'PDFを保存する') + '</button></div>', function (el) {
        $('[data-close]', el).addEventListener('click', closeModal);
        var eb = $('#fps-pdf-edit', el); if (eb) eb.addEventListener('click', function () { reportModal(r, c, savedReportOf(c, r) || entry); });
        $('#fps-pdf-save', el).addEventListener('click', async function () {
          var file = null;
          try { file = new File([blob], name, { type: 'application/pdf' }); } catch (_) {}
          if (file && (isPhone() || window.FP_NATIVE) && navigator.canShare && navigator.canShare({ files: [file] })) {
            try { await navigator.share({ files: [file], title: name }); } catch (_) {}
            return;
          }
          var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(function () { try { URL.revokeObjectURL(a.href); } catch (_) {} }, 60000);
          this.textContent = '保存しました';
        });
      }, null);
    } catch (e) {
      var hh = document.getElementById('fps-sheet-host'); if (hh) hh.remove();
      closeModal(); toast('報告書をつくれませんでした。通信を確かめて、もう一度お試しください', 6000);
    }
  }

  var phoneMq = window.matchMedia ? window.matchMedia('(max-width: 760px)') : { matches: false };
  function isPhone() { return !!phoneMq.matches; }
  // パソコンの広い画面（ホームを、左にサイドバーのある形で出す）
  var wideMq = window.matchMedia ? window.matchMedia('(min-width: 1181px)') : { matches: false };
  function isWide() { return !!wideMq.matches && !isPhone(); }
  var HUB_IC = {
    doc: SEC_ICON.note, video: '<rect x="2" y="6" width="13" height="12" rx="2.5"/><path d="M15 10.5l6-3.5v10l-6-3.5z"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/>',
    pen: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6z"/><path d="M8.500 12l2.500 2.500 4.500-5"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.500" cy="6" r="1.200"/><circle cx="4.500" cy="12" r="1.200"/><circle cx="4.500" cy="18" r="1.200"/>',
    life: '<path d="M3 18c4 0 4-10 9-10s5 6 9 6"/><circle cx="12" cy="8" r="2"/>',
    person: SEC_ICON.info
  };
  function hubCard(attr, face, title, sub, cls) {
    return '<button type="button" class="fps-hub-card' + (cls ? ' ' + cls : '') + '" ' + attr + '><span class="fps-hub-m">' + M(face, 66) + '</span>' +
      '<span class="fps-hub-t"><b>' + title + '</b>' + (sub ? '<small>' + sub + '</small>' : '') + '</span><span class="fps-hub-go" aria-hidden="true">›</span></button>';
  }
  // ページやタブの頭に出す、キャラクターつきの案内
  function banner(face, title, desc, extra) {
    return '<div class="fps-banner">' + M(face, 64) + '<span class="fps-banner-t">' + (title ? '<b>' + title + '</b>' : '') + '<small>' + desc + '</small></span>' + (extra || '') + '</div>';
  }
  var REL_MORE = { grandfather: '祖父', grandmother: '祖母', grandfather_p: '祖父（父方）', grandmother_p: '祖母（父方）', grandfather_m: '祖父（母方）', grandmother_m: '祖母（母方）', grandparent: '祖父母',
    father: '父', mother: '母', parent: '親', father_in_law: '義父', mother_in_law: '義母', parent_in_law: '義理の親',
    uncle_p: 'おじ（父方）', aunt_p: 'おば（父方）', uncle_m: 'おじ（母方）', aunt_m: 'おば（母方）', uncle: 'おじ', aunt: 'おば',
    elder_brother: '兄', elder_sister: '姉', younger_brother: '弟', younger_sister: '妹', sibling: 'きょうだい',
    brother_in_law: '義兄弟', sister_in_law: '義姉妹', sibling_in_law: '義理のきょうだい', cousin: 'いとこ',
    child_in_law: 'お子様の配偶者', nephew: '甥', niece: '姪', grandson: '孫', granddaughter: '孫', grandchild: '孫', self: 'ご本人', other: 'ご家族' };
  function relName(f) {
    var r = ''; try { r = window.LifeEvents && window.LifeEvents.relLabel ? window.LifeEvents.relLabel(f.rel) : ''; } catch (_) {}
    var k = String(f.rel || '').toLowerCase();
    return r || REL_MORE[k] || f.relation || (/^[a-z0-9_]*$/.test(k) ? '' : f.rel) || 'ご家族';
  }
  function ageOf(birth) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(birth || '')); if (!m) return null;
    var n = new Date(), a = n.getFullYear() - +m[1]; if (n.getMonth() + 1 < +m[2] || (n.getMonth() + 1 === +m[2] && n.getDate() < +m[3])) a--;
    return a >= 0 && a < 130 ? a : null;
  }
  function familyHtml(c) {
    var mem = [{ me: 1, name: c.name, rel: 'ご本人', birth: c.birth, approx: c.birthApprox }];
    (Array.isArray(c.family) ? c.family : []).forEach(function (f) { if (f && typeof f === 'object') mem.push({ name: f.name || '', rel: relName(f), birth: f.birth, approx: f.birthApprox, child: /子|男|女/.test(relName(f)) && !/配偶/.test(relName(f)) }); });
    return '<div class="fps-fam">' + mem.map(function (m) {
      var a = ageOf(m.birth), y = /^(\d{4})/.exec(String(m.birth || ''));
      return '<div class="fps-fam-c' + (m.me ? ' me' : m.child ? ' child' : '') + '"><span class="fps-fam-r">' + esc(m.rel) + '</span>' +
        '<b>' + esc(m.name || m.rel) + '</b>' +
        '<span class="fps-fam-a num">' + (a != null ? '<em>' + a + '</em>歳' : '<small>年齢はまだ</small>') + '</span>' +
        '<small class="num">' + (y ? y[1] + '年生まれ' + (m.approx ? '（おおよそ）' : '') : '生年月日を入れると出ます') + '</small></div>';
    }).join('') + '<button type="button" class="fps-fam-c add" data-act="edit-client"><span aria-hidden="true">＋</span><small>' + (c.birth ? '情報を直す' : '生年月日を入れる') + '</small></button></div>';
  }
  /* ---------- 家系図（組織図のように、世代ごとの段と線で見せる） ---------- */
  var TREE_GEN = { grandfather: -2, grandmother: -2, grandfather_p: -2, grandmother_p: -2, grandfather_m: -2, grandmother_m: -2, grandparent: -2,
    father: -1, mother: -1, parent: -1, father_in_law: -1, mother_in_law: -1, parent_in_law: -1,
    self: 0, spouse: 0, elder_brother: 0, elder_sister: 0, younger_brother: 0, younger_sister: 0, sibling: 0,
    child: 1, son_1st: 1, daughter_1st: 1, son_2nd: 1, daughter_2nd: 1, son_3rd: 1, daughter_3rd: 1, child_other: 1, child_in_law: 1,
    grandson: 2, granddaughter: 2, grandchild: 2 };
  function treeMember(f) {
    var k = String(f.rel || '').toLowerCase(), a = ageOf(f.birth);
    if (a == null && f.aiAge != null && isFinite(+f.aiAge)) a = +f.aiAge;
    if (a == null && f.age != null && isFinite(+f.age)) a = +f.age;
    var y = /^(\d{4})/.exec(String(f.birth || ''));
    var sub = [];
    if (f.aiGrade || f.grade) sub.push(String(f.aiGrade || f.grade));
    if (f.living === 'together') sub.push('同居'); else if (f.living === 'apart') sub.push('別居');
    if (!sub.length && y) sub.push(y[1] + '年生まれ' + (f.birthApprox ? 'ごろ' : ''));
    return { k: k, gen: TREE_GEN.hasOwnProperty(k) ? TREE_GEN[k] : 9, rel: f.me ? 'ご本人' : relName(f), name: f.name || '', age: a, sub: sub.join('・'), note: String(f.note || '').slice(0, 22), live: f.living === 'together' ? 'together' : f.living === 'apart' ? 'apart' : '',
      ai: !!f.addedByAI, day: f.aiMeetingDay || '', me: !!f.me, inlaw: /_in_law$/.test(k) && TREE_GEN[k] === -1 };
  }
  function treeCard(m, cls) {
    var d = m.day ? toDate(m.day) : null;
    return '<div class="fps-tc ' + cls + (m.me ? ' me' : '') + '" data-tc>' +
      '<span class="fps-tc-top">' + (m.name ? '<span class="fps-tc-r">' + esc(m.rel) + '</span>' : '') + (m.ai ? '<span class="fps-tc-ai">議事録から' + (d ? ' ' + (d.getMonth() + 1) + '/' + d.getDate() : '') + '</span>' : '') + '</span>' +
      '<b>' + esc(m.name || m.rel) + '</b>' +
      '<span class="fps-tc-a num">' + (m.age != null ? '<em>' + m.age + '</em>歳' : '<small>年齢はまだ</small>') + '</span>' +
      (m.sub ? '<small class="num">' + esc(m.sub) + '</small>' : '') +
      (m.note ? '<small class="fps-tc-n">' + esc(m.note) + '</small>' : '') + '</div>';
  }
  function familyTreeHtml(c, big) {
    var all = [treeMember({ me: 1, rel: 'self', name: c.name, birth: c.birth, birthApprox: c.birthApprox })];
    (Array.isArray(c.family) ? c.family : []).forEach(function (f) { if (f && typeof f === 'object') all.push(treeMember(f)); });
    // お子様は、年上から（年齢が分かる人どうしだけ入れかえる）
    var kids = all.filter(function (m) { return m.gen === 1 && m.k !== 'child_in_law' && m.age != null; }).sort(function (a, b) { return b.age - a.age; }), ki = 0;
    all = all.map(function (m) { return m.gen === 1 && m.k !== 'child_in_law' && m.age != null ? kids[ki++] : m; });
    var by = function (fn) { return all.filter(fn); };
    var gp = by(function (m) { return m.gen === -2; }), sp = by(function (m) { return m.gen === -1 && !m.inlaw; }), ip = by(function (m) { return m.gen === -1 && m.inlaw; });
    var sib = by(function (m) { return m.gen === 0 && !m.me && m.k !== 'spouse'; }), me = by(function (m) { return m.me; }), sps = by(function (m) { return m.k === 'spouse'; });
    var ch = by(function (m) { return m.gen === 1 && m.k !== 'child_in_law'; }), cil = by(function (m) { return m.k === 'child_in_law'; }), gc = by(function (m) { return m.gen === 2; }), other = by(function (m) { return m.gen === 9; });
    var grp = function (id, list, cls) { return list.length ? '<div class="fps-tree-grp" data-grp="' + id + '">' + list.map(function (m) { return treeCard(m, cls); }).join('') + '</div>' : ''; };
    var row = function (label, inner) { return inner ? '<div class="fps-tree-row"><span class="fps-tree-gl">' + label + '</span><div class="fps-tree-cells">' + inner + '</div></div>' : ''; };
    var together = all.filter(function (m) { return m.live === 'together' || m.me; }), apart = all.filter(function (m) { return m.live === 'apart'; }), ai = all.filter(function (m) { return m.ai; });
    var chips = '<span class="fps-chip plain">' + (all.length > 1 ? 'ご家族 ' + all.length + '人' : 'ご本人だけ') + '</span>' +
      (together.length > 1 ? '<span class="fps-chip ok">同居 ' + together.length + '人</span>' : '') +
      (apart.length ? '<span class="fps-chip plain">別居 ' + apart.length + '人</span>' : '') +
      (ai.length ? '<span class="fps-chip wait">議事録から入った人 ' + ai.length + '人</span>' : '');
    var top = '<div class="fps-tree-top">' + chips + '<button type="button" class="fps-btn is-quiet is-sm" data-act="edit-client">ご家族を直す</button></div>';
    return (big ? '' : top) +
      '<div class="fps-tree-scroll' + (big ? ' is-big' : '') + '"><div class="fps-tree" data-tree><svg class="fps-tree-lines" aria-hidden="true"></svg>' +
      row('祖父母', grp('gp', gp, 'elder')) +
      row('ご両親', grp('sp', sp, 'elder') + grp('ip', ip, 'elder')) +
      row('ご本人', grp('sib', sib, 'side') + '<div class="fps-tree-grp" data-grp="me">' + me.concat(sps).map(function (m) { return treeCard(m, m.me ? '' : 'mate'); }).join('') + '</div>') +
      row('お子様', grp('ch', ch, 'child') + grp('cil', cil, 'side')) +
      row('お孫様', grp('gc', gc, 'child')) +
      row('そのほか', grp('ot', other, 'side')) +
      '</div></div>' + (big ? '' : '<button type="button" class="fps-tree-zoom" data-act="tree-zoom" hidden>大きく見る</button>') +
      (!big && all.length === 1 ? '<p class="fps-tree-hint">面談でご家族の話が出ると、ここに自動で入ります。「ご家族を直す」から手で入れることもできます。</p>' : '');
  }
  // 家系図の線を引く（カードの場所を測って、親子・夫婦を線でつなぐ）
  function drawTree(root) {
    Array.prototype.forEach.call((root || document).querySelectorAll('[data-tree]'), function (t) {
      var svg = t.querySelector('.fps-tree-lines'); if (!svg) return;
      t.style.transform = ''; t.style.marginBottom = '';   // 測る時は、縮める前の大きさで
      svg.setAttribute('width', 0); svg.setAttribute('height', 0);   // 前に引いた線の大きさが、幅の測り方に混ざらないように
      var T = t.getBoundingClientRect(), W = t.scrollWidth, H = t.scrollHeight;
      var box = function (el) { var r = el.getBoundingClientRect(); return { l: r.left - T.left, r: r.right - T.left, t: r.top - T.top, b: r.bottom - T.top, cx: (r.left + r.right) / 2 - T.left, cy: (r.top + r.bottom) / 2 - T.top }; };
      var cards = function (id) { var g = t.querySelector('[data-grp="' + id + '"]'); return g ? Array.prototype.map.call(g.querySelectorAll('[data-tc]'), box) : []; };
      var d = [];
      var couple = function (a, b) { d.push('M' + a.r + ' ' + a.cy + 'H' + b.l); return { x: (a.r + b.l) / 2, y: a.cy }; };
      // 上の点（夫婦の線のまん中 か、1人のカードの下）から、下の段の人たちへ
      var down = function (from, kids) {
        if (!from || !kids.length) return;
        var top = Math.min.apply(null, kids.map(function (k) { return k.t; })), mid = Math.round((from.b + top) / 2);
        var xs = kids.map(function (k) { return k.cx; }).concat([from.x]), l = Math.min.apply(null, xs), r = Math.max.apply(null, xs);
        d.push('M' + from.x + ' ' + from.y + 'V' + mid); if (r - l > 1) d.push('M' + l + ' ' + mid + 'H' + r);
        kids.forEach(function (k) { d.push('M' + k.cx + ' ' + mid + 'V' + k.t); });
      };
      var unit = function (list) { if (!list.length) return null; if (list.length === 1) return { x: list[0].cx, y: list[0].b, b: list[0].b }; var c = couple(list[0], list[1]); return { x: c.x, y: c.y, b: Math.max(list[0].b, list[1].b) }; };
      var gp = cards('gp'), sp = cards('sp'), ip = cards('ip'), sib = cards('sib'), me = cards('me'), ch = cards('ch'), gc = cards('gc');
      var self = me[0], mate = me[1];
      if (gp.length && sp.length) down(unit(gp), [sp[0]]);
      if (self) down(unit(sp), sib.concat([self]));
      if (mate) down(unit(ip), [mate]);
      if (self) down(unit(mate ? [self, mate] : [self]), ch);
      if (ch.length && gc.length) down({ x: ch[0].cx, y: ch[0].b, b: ch[0].b }, gc);
      svg.setAttribute('width', W); svg.setAttribute('height', H); svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      svg.innerHTML = '<path d="' + d.join('') + '" fill="none" stroke="#CDBFA6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>';
      // 幅に入りきらない時（スマホで人数が多い時）は、全体が見えるように縮める。大きく見たい時は「大きく見る」
      var sc = t.parentNode, zb = sc && sc.parentNode ? sc.parentNode.querySelector('.fps-tree-zoom') : null;
      if (sc && !/is-big/.test(sc.className)) {
        var cs = getComputedStyle(sc), avail = sc.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        var k = W > avail + 1 ? avail / W : 1;
        if (k < 1) { t.style.transform = 'scale(' + k + ')'; t.style.marginBottom = (-(1 - k) * H) + 'px'; }
        if (zb) zb.hidden = !(k < 0.999);
      }
    });
  }
  try { window.addEventListener('resize', function () { drawTree(document); }); } catch (_) {}

  function lifeHtml(c) {
    var ev = [];
    try { if (window.LifeEvents && window.LifeEvents.generate) ev = (window.LifeEvents.generate(c) || []).slice(); } catch (_) {}
    ev = ev.filter(function (e) { return e && toDate(e.date); }).sort(function (a, b) { return toDate(a.date) - toDate(b.date); });
    var head = banner('kira', 'ご家族とこれからの節目', '面談で聞いたご家族の話は、自動で家系図に入ります。進学や退職の時期もならべています。') +
      '<h3 class="fps-sub-h">家系図</h3>' + familyTreeHtml(c) + '<h3 class="fps-sub-h">これからの節目</h3>';
    if (!ev.length) return head + '<div class="fps-empty" data-face="think">まだ節目を出せません。<br>ご本人の生年月日がわかると、自動でならびます。</div>';
    var age0 = null; try { age0 = window.LifeEvents.currentAge(c); } catch (_) {}
    var y0 = new Date().getFullYear(), year = 0, out = '';
    ev.forEach(function (e) {
      var d = toDate(e.date), y = d.getFullYear();
      if (y !== year) { year = y; out += '<li class="fps-tl-year num">' + y + '年<small>' + (y - y0 > 0 ? (y - y0) + '年後' : '今年') + (age0 != null ? ' ・ ご本人 ' + (age0 + (y - y0)) + '歳' : '') + '</small></li>'; }
      var tag = ''; try { tag = window.LifeEvents.tagText(e) || ''; } catch (_) {}
      out += '<li class="fps-tl-item"><div class="fps-life' + (e.major ? ' major' : '') + '"><span class="num">' + (d.getMonth() + 1) + '月</span><span class="fps-life-b"><b>' + esc(e.label || '') + '</b><small><span class="fps-life-who">' + esc(e.who || '') + '</span>' + (tag ? '　' + esc(tag) : '') + '</small></span></div></li>';
    });
    return head + '<ol class="fps-tl">' + out + '</ol>';
  }

  /* ---------- やること（面談ごと） ---------- */
  //   最近 3 回の面談の宿題。1枚の要点があれば、その短い「次にやること」（だれ・期限）を使う。
  //   同じ宿題は新しい面談の分だけ残す
  function todoGroups(c) {
    var seen = {}, groups = [];
    minutesOf(c).slice(0, 3).forEach(function (r) {
      var op = opGet(r), items;
      if (op && asArray(op.todos).length) {
        items = asArray(op.todos).map(function (t) { return { what: String(t.what || ''), who: t.who || '', due: t.due || '' }; });
      } else if (asArray(r.tasks).length) {
        items = asArray(r.tasks).map(function (t) {
          if (typeof t === 'string') return { what: t, who: '', due: '' };
          var dd = String(t.dueDate || '').match(/^\d{4}-(\d{2})-(\d{2})$/);
          return { what: String(t.task || t.title || ''), who: '', due: dd ? (+dd[1]) + '/' + (+dd[2]) + 'まで' : '' };
        });
      } else {
        items = mTasks(r).map(function (t) { return { what: t, who: '', due: '' }; });
      }
      items = items.filter(function (x) { var k = normLine(x.what); if (!k || seen[k]) return false; seen[k] = 1; return true; });
      if (items.length) groups.push({ r: r, op: op, items: items });
    });
    return groups;
  }
  var todoWait = {};
  function todoHtml(c) {
    // まだ要点の無い面談は裏で作る（できたら描き直す）
    var redraw = function () { if (st.view === 'customer' && st.tab === 'todo' && !$('.fps-modal-bg')) render(); };
    minutesOf(c).slice(0, 3).forEach(function (r) {
      var sg = opSig(r);
      var pr = opBusy[sg] || (!opGet(r) && !opFail[sg] && (r.summary || r.transcript_summary) ? ensureOnePager(r, c) : null);
      if (pr && !todoWait[sg]) { todoWait[sg] = 1; pr.then(redraw, redraw).then(function () { delete todoWait[sg]; }); }
    });
    var groups = todoGroups(c);
    if (!groups.length) return '<div class="fps-empty" data-face="idea">次にやることは、議事録ができると自動で出ます。</div>';
    var item = function (x, i) {
      return '<li><i class="num">' + (i + 1) + '</i><span class="v">' +
        (x.who ? '<b class="fps-op-who' + (isFpWho(x.who) ? ' is-fp' : '') + '">' + esc(x.who) + '</b>' : '') + esc(x.what) +
        (x.due ? '<small class="fps-op-due">期限：' + esc(x.due) + '</small>' : '') + '</span></li>';
    };
    var head = function (g) {
      var d = mTime(g.r);
      return '<span class="fps-todo-day num">' + esc(d ? fmtDay(d) : '') + '</span><b class="fps-todo-t">' + esc((g.op && g.op.title) || mTitle(g.r)) + '</b>';
    };
    var link = function (g) { return '<a class="fps-todo-go" data-open-minute="' + esc(fsId(c)) + '" data-mid="' + esc(mKey(g.r)) + '">議事録 ›</a>'; };
    var busy = minutesOf(c).slice(0, 3).some(function (r) { return !!opBusy[opSig(r)]; });
    return banner('fight', '次にやること', '最近の面談で決まった宿題です。新しい面談の分が上です。' + (busy ? '（いま、短くまとめ直しています…）' : '')) +
      groups.map(function (g, gi) {
        if (!gi) return '<section class="fps-todo-g is-new"><header>' + head(g) + link(g) + '</header><ol class="fps-todo-list">' + g.items.map(item).join('') + '</ol></section>';
        return '<details class="fps-todo-g"><summary>' + head(g) + '<span class="fps-chip plain num">' + g.items.length + '件</span></summary>' +
          '<ol class="fps-todo-list">' + g.items.map(item).join('') + '</ol><div class="fps-todo-foot">' + link(g) + '</div></details>';
      }).join('');
  }

  function viewCustomer() {
    var c = findClient(st.cid);
    if (!c) return '<div class="fps-wrap"><div class="fps-panel fps-empty">このお客様が見つかりませんでした。<br><a data-go="customers">お客様の一覧にもどる</a></div></div>';
    var id = fsId(c);
    if (!cache[id]) loadMinutes(c).then(function () { if (st.view === 'customer' && st.cid === id) render(); });
    loadContracts(c);
    var kn = contractsCache[id] ? contractsCache[id].length : 0;
    var rn = reportsOf(c).length;
    if (!isPhone() && st.tab === 'hub') st.tab = 'minutes';
    if (TABS.indexOf(st.tab) < 0) st.tab = isPhone() ? 'hub' : 'minutes';
    var mins = minutesOf(c), last = mins[0] ? mTime(mins[0]) : toDate(c.lastContact), next = nextSlotOf(c);
    var todos = []; todoGroups(c).forEach(function (g) { g.items.forEach(function (x) { todos.push(x); }); });
    var fam = Array.isArray(c.family) ? c.family.map(function (f) { if (!f) return ''; if (typeof f === 'string') return f; var a = ageOf(f.birth); return [relName(f), f.name || '', a != null ? a + '歳' : (f.age ? f.age + '歳' : '')].filter(Boolean).join(' '); }).filter(Boolean).join('・') : '';
    var kv = [['ふりがな', c.kana], ['生年月日', c.birth], ['ご家族', fam], ['お仕事', c.occupation], ['前回の面談', last ? fmtDay(last) + (mins[0] ? '　' + mGist(mins[0], 40) : '') : ''], ['メモ', c.note]]
      .filter(function (x) { return String(x[1] || '').trim(); })
      .map(function (x) { return '<div><dt>' + x[0] + '</dt><dd>' + esc(x[1]) + '</dd></div>'; }).join('');
    var tags = (Array.isArray(c.autoTags) ? c.autoTags : []).slice(0, 4).map(function (t) { return '<span class="fps-tag">' + esc(t.name || t.label || t) + '</span>'; }).join('');

    var body;
    if (st.tab === 'todo') {
      body = todoHtml(c);
    } else if (st.tab === 'life') {
      body = lifeHtml(c);
    } else if (st.tab === 'contracts') {
      body = contractsHtml(c);
    } else if (st.tab === 'reports') {
      body = reportsHtml(c);
    } else if (st.tab === 'data') {
      body = kv ? banner('smile', 'お客様のこと', '生年月日やご家族を入れておくと、ライフプランに使われます。', isPhone() ? '' : '<button type="button" class="fps-btn is-quiet is-sm" data-act="edit-client">直す</button>') + '<dl class="fps-kv">' + kv + '</dl>' : '<div class="fps-empty">まだ情報がありません。「お客様の情報を直す」から入れられます。</div>';
    } else {
      var q = st.mq.trim().toLowerCase();
      var shown = !q ? mins : mins.filter(function (r) { return (mTitle(r) + ' ' + (r.summary || '') + ' ' + (r.transcript_summary || '') + ' ' + asArray(r.key_concerns).join(' ')).toLowerCase().indexOf(q) >= 0; });
      var year = '', tl = '';
      shown.forEach(function (r) {
        var d = mTime(r), y = d ? String(d.getFullYear()) : '';
        if (y && y !== year) { year = y; tl += '<li class="fps-tl-year num">' + y + '年</li>'; }
        tl += minuteCard(r, c);
      });
      body = (mins.length > 4 ? '<label style="display:block;margin-top:14px"><span class="fps-sr">議事録の中をさがす</span><input id="fps-mq" class="fps-input" type="search" placeholder="議事録の中をさがす（例：保険、教育費）" value="' + esc(st.mq) + '"></label>' : '') +
        (shown.length ? '<ol class="fps-tl">' + tl + '</ol>' : '') +
        (!shown.length && mins.length ? '<div class="fps-empty">「' + esc(st.mq) + '」が出てくる議事録はありません。</div>' : '') +
        (!cache[id] ? '<div class="fps-loading"' + (mins.length ? ' data-small="1"' : '') + '>' + (mins.length ? 'もっと前の議事録をさがしています…' : '議事録を読み込んでいます…') + '</div>'
          : (!mins.length ? '<div class="fps-empty">まだ議事録がありません。<br>「Zoomで面談」か「録音から議事録を作る」で作れます。</div>' : ''));
    }
    var pend = pendingList().filter(function (p) { return p.customerId && (p.customerId === id || p.customerId === c.id); });

    if (isPhone()) {
      var pendBar = pend.length ? '<div class="fps-panel" style="background:var(--fps-amber-soft);color:var(--fps-amber-text);padding:12px 14px;font-size:14px;font-weight:700;display:flex;align-items:center;gap:12px">' + M('laptop', 48) + '<span>いま議事録を作っています。できたら「議事録を見る」に出ます。</span></div>' : '';
      if (st.tab === 'hub') {
        return '<div class="fps-wrap"><div><a data-go="customers" style="font-size:14px;font-weight:700">‹ お客様の一覧</a></div>' +
          '<section class="fps-panel fps-hub-head">' + avatar(c, 68, 28) + '<span class="fps-hub-name">' + (c.kana ? '<small>' + esc(c.kana) + '</small>' : '') + '<b>' + esc(c.name) + '<i>様</i></b>' +
            '<small class="num">' + (last ? '前回 ' + esc(fmtDay(last)) : 'まだ面談していません') + (next ? '　次回 ' + esc(fmtDay(next) + ' ' + fmtTime(next)) : '') + '</small></span></section>' +
          '<div class="fps-tagbox is-phone"><div class="fps-tagbox-l">' + labelChips(c) + '<button type="button" class="fps-lab is-add" data-act="labels">＋ タグを付ける</button></div></div>' +
          (next ? '<button type="button" class="fps-btn is-quiet" data-act="slot" style="width:100%;font-size:14px">次回の予定（' + esc((next.getMonth() + 1) + '/' + next.getDate() + ' ' + fmtTime(next)) + '）を変える・取り消す</button>' : '') + pendBar +
          '<div class="fps-hub">' +
            hubCard('data-tab="minutes"', 'read', '議事録を見る', mins.length ? mins.length + '件　いちばん新しいのは ' + esc(fmtDay(mTime(mins[0]))) : (cache[id] ? 'まだありません' : '読み込んでいます…'), 'wide') +
            hubCard('data-act="zoom"', 'laptop', 'Zoomで面談する', '案内を作って、自分のLINEで送ります', 'wide is-hot') +
            hubCard('data-act="upload"', 'oh', '録音・文字起こし', '貼る・上げると議事録に', 't-mint') +
            hubCard('data-act="manual-minute"', 'idea', 'メモを取る', '録音がないときに書く', 't-sand') +
            hubCard('data-tab="contracts"', 'heart', '買った商品', kn ? kn + '件' : '保険などをのこす', 't-peach') +
            hubCard('data-tab="reports"', 'laptop', '報告書を見る', rn ? rn + '件　議事録から自動でできます' : '議事録から自動でできます', 't-mint') +
            hubCard('data-tab="todo"', 'fight', 'やること', todos.length ? todos.length + '件' : 'ありません', 't-sand') +
            hubCard('data-tab="life"', 'kira', 'ライフプランを見る', 'ご家族と、進学・退職の節目', 't-mint') +
            hubCard('data-tab="data"', 'smile', 'お客様データ', '生年月日・ご家族・メモ', 't-peach') +
          '</div></div>';
      }
      var ttl = { minutes: '議事録', todo: 'やること', contracts: '買った商品・契約', reports: '報告書', life: 'ライフプラン', data: 'お客様データ' }[st.tab] || '';
      return '<div class="fps-wrap"><div><a data-tab="hub" style="font-size:14px;font-weight:700">‹ ' + esc(c.name) + ' 様</a></div>' + (st.tab === 'minutes' ? pendBar : '') +
        '<section class="fps-panel" style="padding:18px 16px"><h1 class="fps-h" style="font-size:17px">' + ttl + '<small>' + esc(c.name) + ' 様</small></h1>' + body +
        (st.tab === 'data' ? '<button type="button" class="fps-btn is-quiet" data-act="edit-client" style="margin-top:14px;width:100%">お客様の情報を直す</button>' : '') + '</section></div>';
    }
    return '<div class="fps-wrap"><div><a data-go="customers" style="font-size:14px;font-weight:700">‹ お客様の一覧</a></div>' +
      '<div class="fps-panel fps-card">'
 +
        '<aside class="fps-aside">' +
          '<div class="fps-person">' + avatar(c, 132, 52) +
            (c.kana ? '<span class="fps-kana">' + esc(c.kana) + '</span>' : '') +
            '<span class="fps-name">' + esc(c.name) + '<small>様</small></span>' +
            '<button type="button" class="fps-btn is-quiet is-sm" data-act="edit-client" style="margin-top:6px">お客様の情報を直す</button>' +
          '</div>' +
          '<div class="fps-tagbox"><b>タグ</b><div class="fps-tagbox-l">' + labelChips(c) + tags + '<button type="button" class="fps-lab is-add" data-act="labels">＋ タグを付ける</button></div></div>' +
          '<div class="fps-block"><b>面談</b>' +
            '<div class="fps-row"><span class="fps-sub">これまで</span><span class="num" style="font-weight:700">' + mins.length + '回</span></div>' +
            '<div class="fps-row"><span class="fps-sub">前回</span><span class="num" style="font-weight:700">' + esc(last ? fmtDay(last) : 'まだ') + '</span></div>' +
            '<div class="fps-row"><span class="fps-sub">契約</span><span class="num" style="font-weight:700">' + kn + '件</span></div>' +
            (next ? '<div class="fps-row"><span class="fps-sub">次回</span><span class="num" style="font-weight:700;color:var(--fps-red-text)">' + esc(fmtDay(next) + ' ' + fmtTime(next)) + '</span></div>' : '') +
          '</div>' +
          (next ? '<button type="button" class="fps-btn is-quiet is-sm" data-act="slot" style="margin-top:-8px">次回の予定を変える・取り消す</button>' : '') +
          '<b style="font-size:13px;margin-top:auto">議事録をつくる</b><button type="button" class="fps-btn is-main with-m" data-act="zoom" style="height:56px;font-size:16px">' + M('wink', 58, 'peek') + ICON.video + 'Zoomで面談</button>' +
          '<button type="button" class="fps-btn" data-act="upload" style="height:44px;font-size:14px">' + ICON.mic + '録音から作る</button>' +
          '<button type="button" class="fps-btn is-quiet" data-act="paste-transcript" style="height:44px;font-size:14px">文字起こしを貼る</button>' +
          '<button type="button" class="fps-btn is-quiet" data-act="manual-minute" style="height:44px;font-size:14px">メモから書く</button>' +
        '</aside>' +
        '<section class="fps-main">' +
          (pend.length ? '<div style="background:var(--fps-amber-soft);color:var(--fps-amber-text);border-radius:12px;padding:12px 16px;font-size:14px;font-weight:700;display:flex;align-items:center;gap:12px">' + M('laptop', 52) + '<span>いま議事録を作っています。できたら、下の一覧に出ます。</span></div>' : '') +
          '<div><h1 class="fps-h" style="font-size:17px">' + esc(c.name) + ' 様の記録</h1>' +
          '<div class="fps-tabs" role="tablist">' +
            '<button type="button" role="tab" data-tab="minutes" aria-selected="' + (st.tab === 'minutes') + '">議事録<span class="fps-chip plain num" style="margin-left:6px">' + mins.length + '</span></button>' +
            '<button type="button" role="tab" data-tab="todo" aria-selected="' + (st.tab === 'todo') + '">やること' + (todos.length ? '<span class="fps-chip ok num" style="margin-left:6px">' + todos.length + '</span>' : '') + '</button>' +
            '<button type="button" role="tab" data-tab="contracts" aria-selected="' + (st.tab === 'contracts') + '">契約' + (kn ? '<span class="fps-chip plain num" style="margin-left:6px">' + kn + '</span>' : '') + '</button>' +
            '<button type="button" role="tab" data-tab="reports" aria-selected="' + (st.tab === 'reports') + '">報告書' + (rn ? '<span class="fps-chip plain num" style="margin-left:6px">' + rn + '</span>' : '') + '</button>' +
            '<button type="button" role="tab" data-tab="life" aria-selected="' + (st.tab === 'life') + '">ライフプラン</button>' +
            '<button type="button" role="tab" data-tab="data" aria-selected="' + (st.tab === 'data') + '">データ</button>' +
          '</div>' + body + '</div>' +
        '</section></div></div>';
  }

  function viewMinutes() {
    var pend = pendingList();
    var am = allMinutes();
    var rows = pend.map(pendingRow).join('') + am.list.map(function (r) { return minuteRow(r, clientOfMinute(r), true); }).join('');
    var orph = am.orphans.length ? '<details class="fps-fold" style="margin-top:4px"><summary><span class="fps-fold-t"><b>お客様が決まっていない議事録</b><small>お試しの録音や、台帳から消したお客様の分です</small></span><em class="num">' + am.orphans.length + '</em><span class="fps-fold-go" aria-hidden="true">›</span></summary><div class="fps-mlist" style="padding:0 10px 8px">' + am.orphans.map(function (r) { return minuteRow(r, null, true); }).join('') + '</div></details>' : '';
    return '<div class="fps-wrap"><div style="display:flex;align-items:center;gap:12px">' + M('read', 64, 'hello') + '<div><h1 class="fps-title">議事録</h1><p class="fps-sub" style="margin:2px 0 0;font-size:14px">お客様と題名だけをならべています。押すと中身が開きます。</p></div></div><section class="fps-panel" style="padding:10px 18px 14px">' +
      (rows ? '<div class="fps-mlist">' + rows + '</div>'
            : '<div class="fps-empty">まだ議事録がありません。</div>') +
      '</section>' + orph + '<p class="fps-sub" style="font-size:13px;margin:0">' + (warmDone ? '新しいものから並んでいます。' : 'ほかの議事録も読み込んでいます…（読み終わると、新しい順に並び直します）') + '</p></div>';
  }

  // 議事録を1件さがす。同じ時刻の議事録が別のお客様にもあるので、かならず「だれの」まで合わせる
  function whoOf(r) { return String(r.customerName || r.userId || '').replace(/\s+/g, ''); }
  function findMinute(c, mid) {
    var parts = String(mid || '').split('~~'), key = parts[0], who = parts.length > 1 ? parts[1] : null, i;
    if (c) {
      var list = minutesOf(c);
      for (i = 0; i < list.length; i++) { if (mKey(list[i]) === key) return list[i]; }
      var ids = idsOf(c), live = liveMinutes();
      for (i = 0; i < live.length; i++) { if (mKey(live[i]) === key && belongs(live[i], c, ids)) return live[i]; }
      return null;
    }
    var all = liveMinutes();
    for (i = 0; i < all.length; i++) { if (mKey(all[i]) === key && (who === null || whoOf(all[i]) === who) && !clientOfMinute(all[i])) return all[i]; }
    return null;
  }
  function viewMinute() {
    var c = st.cid && st.cid !== '_' ? findClient(st.cid) : null;
    if (c && !cache[fsId(c)]) loadMinutes(c).then(function () { if (st.view === 'minute') render(); });
    var r = findMinute(c, st.mid);
    if (!r) return '<div class="fps-wrap"><div class="fps-panel ' + (c && !cache[fsId(c)] ? 'fps-loading">議事録を読み込んでいます…' : 'fps-empty">この議事録が見つかりませんでした。<br><a data-go="minutes">議事録の一覧にもどる</a>') + '</div></div>';
    if (!c) c = clientOfMinute(r);
    var d = mTime(r), tasks = mTasks(r), kc = asArray(r.key_concerns).map(function (x) { return typeof x === 'string' ? x : (x.text || x.title || ''); }).filter(Boolean);
    var gist = mGist(r, 160);
    var hasT = !!String(r.transcript || '').trim();
    var op = opGet(r), opS = opSig(r);
    if (!op && !opFail[opS] && !opBusy[opS] && (r.summary || r.transcript_summary || hasT)) {
      ensureOnePager(r, c).then(function () { if (st.view === 'minute') render(); }, function () { if (st.view === 'minute') render(); });
    }
    var showFull = !op || st.showFull;
    if (op) tasks = asArray(op.todos).map(function (t) { return t.what; });
    return '<div class="fps-wrap"><div style="font-size:14px;font-weight:700">' +
        (c ? '<a data-open-client="' + esc(fsId(c)) + '">‹ ' + esc(c.name) + ' 様のページ</a>' : '<a data-go="minutes">‹ 議事録の一覧</a>') + '</div>' +
      '<div style="display:flex;gap:22px;flex-wrap:wrap;align-items:flex-start">' +
        '<article class="fps-panel" style="flex:999 1 520px;min-width:0;padding:30px 32px"><div class="fps-doc">' +
          '<header><div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px"><span class="fps-chip ok">できました</span><span class="fps-chip plain">' + esc(mKind(r)) + '</span>' +
            (r.zoomDurationMin ? '<span class="fps-chip plain num">' + esc(r.zoomDurationMin) + '分</span>' : '') + '</div>' +
            '<h1 class="fps-title" style="line-height:1.45">' + esc(mTitle(r)) + '</h1>' +
            '<div class="fps-meta">' +
              '<span><small>日時</small><b class="num">' + esc(d ? fmtDay(d) + ' ' + fmtTime(d) : '—') + '</b></span>' +
              '<span><small>お客様</small><b>' + esc(c ? c.name : (r.customerName || '—')) + ' 様</b></span>' +
              '<span><small>方法</small><b>' + esc(mKind(r)) + (r.zoomDurationMin ? '・' + esc(r.zoomDurationMin) + '分' : '') + '</b></span>' +
              '<span><small>やること</small><b class="num">' + tasks.length + '件</b></span></div></header>' +
          '<div class="fps-usebar"><button type="button" class="fps-btn is-main" data-act="report">会社への報告文をつくる</button>' +
            '<button type="button" class="fps-btn" data-act="report-pdf">報告書（PDF）にする</button></div>' +
          (op ? onePagerHtml(op) : (gist ? '<section class="fps-gist has-m">' + M('idea', 56, 'corner-in') + '<p class="fps-eyebrow" style="margin-bottom:8px">ひとことで言うと</p><p>' + esc(gist) + '</p>' +
            (opBusy[opS] ? '<p class="fps-sub" style="margin:10px 0 0;font-size:13px">要点を1枚にまとめています…</p>' : '') + '</section>' : '')) +
          (op ? '<div><button type="button" class="fps-btn is-quiet" data-act="toggle-full">' + (st.showFull ? 'くわしい議事録を閉じる' : 'くわしい議事録を見る') + '</button></div>' : '') +
          (showFull ? '<div id="fps-sum">' + renderSummary(r.summary || r.transcript_summary || '') + '</div>' : '') +
          (showFull && (function () { var body0 = String(r.summary || r.transcript_summary || ''); if (/^#{1,4}\s*.*(関心|懸念|気にな)/m.test(body0)) kc = []; return (kc.length || (r.next_meeting_suggestion && !/^#{1,4}\s*.*次回/m.test(body0))); })() ? renderSummary((kc.length ? '## お客様の関心ごと\n' + kc.map(function (x) { return '- ' + x; }).join('\n') + '\n' : '') + (r.next_meeting_suggestion && !/^#{1,4}\s*.*次回/m.test(String(r.summary || '')) ? '## 次回に向けて\n' + r.next_meeting_suggestion : '')) : '') +
          '<div><button type="button" class="fps-btn is-quiet" data-act="toggle-transcript">' + (st.showTranscript ? '話した内容の全文を閉じる' : '話した内容の全文を見る') + '</button>' +
            (st.showTranscript ? '<div class="fps-transcript" style="margin-top:12px">' + (hasT ? esc(r.transcript) : '全文はまだ読み込めていません。少し待ってから、もう一度開いてください。') + '</div>' : '') + '</div>' +
        '</div></article>' +
        '<aside style="flex:1 1 280px;min-width:0;display:flex;flex-direction:column;gap:16px">' +
          (op ? '' : '<section class="fps-panel" style="padding:20px 22px"><h2 class="fps-h">次にやること' + M('fight', 44, 'h-m') + '</h2>' +
            (tasks.length ? '<div class="fps-sec2 k-next bare"><div class="fps-sec-body">' + tasks.map(function (t, i) { return '<div class="fps-item"><i class="num">' + (i + 1) + '</i><span class="v">' + esc(t) + '</span></div>'; }).join('') + '</div></div>' : '<div class="fps-empty" data-face="smile" style="padding:16px 0 4px">この面談からの宿題はありません。</div>') + '</section>') +
          '<section class="fps-panel" style="padding:20px 22px;display:flex;flex-direction:column;gap:10px"><h2 class="fps-h">この議事録を使う' + M('laptop', 44, 'h-m') + '</h2>' +
            '<button type="button" class="fps-btn is-main" data-act="report">会社への報告文をつくる</button>' +
            '<button type="button" class="fps-btn" data-act="report-pdf">報告書（PDF）にする</button>' +
            '<button type="button" class="fps-btn" data-act="copy-minute">要点をコピーする</button>' +
            '<button type="button" class="fps-btn is-quiet" data-act="edit-minute">内容を直す</button>' +
            '<button type="button" class="fps-delbtn" data-act="del-minute">この議事録を消す</button>' +
            '<p class="fps-sub" style="margin:0;font-size:13px">報告文は、日時・お客様・要点・次にやることを報告の形にならべたものです。コピーして、メールや社内チャットに貼れます。</p></section>' +
        '</aside></div></div>';
  }

  // 議事録の画面の上に出す「この面談の要点」
  function onePagerHtml(op) {
    // やることが3人以上に分かれる時は、人ごとにならべる
    var todos = asArray(op.todos), whos = [];
    todos.forEach(function (t) { if (whos.indexOf(t.who || '') < 0) whos.push(t.who || ''); });
    var grouped = whos.filter(Boolean).length >= 3;
    if (grouped) { var gt = []; whos.forEach(function (w) { todos.forEach(function (t) { if ((t.who || '') === w) gt.push(t); }); }); todos = gt; }
    var li = function (arr, kind) {
      var prev = null;
      return asArray(arr).map(function (x, i) {
        var ph = '';
        if (kind === 'next' && grouped && (x.who || '') !== prev) { prev = x.who || ''; ph = '<div class="fps-op-person' + (isFpWho(prev) ? ' is-fp' : '') + '">' + esc(whoLabel(prev)) + '</div>'; }
        var mark = kind === 'next' ? '<i class="num">' + (i + 1) + '</i>' : kind === 'done' ? '<i><svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></i>' : '<i></i>';
        var v = kind === 'next'
          ? '<span class="v">' + (grouped ? '' : '<b class="fps-op-who' + (isFpWho(x.who) ? ' is-fp' : '') + '">' + esc(x.who || 'FP') + '</b>') + esc(x.what) + (x.due ? '<small class="fps-op-due">期限：' + esc(x.due) + '</small>' : '') + '</span>'
          : '<span class="v">' + esc(x) + '</span>';
        return ph + '<div class="fps-item">' + mark + v + '</div>';
      }).join('');
    };
    var box = function (kind, title, arr, empty) {
      if (!asArray(arr).length && !empty) return '';
      return '<section class="fps-sec2 k-' + kind + '"><h3>' + esc(title) + '<small class="num">' + asArray(arr).length + '</small></h3><div class="fps-sec-body">' +
        (asArray(arr).length ? li(arr, kind) : '<p class="fps-sub" style="margin:0;font-size:14px">' + esc(empty) + '</p>') + '</div></section>';
    };
    var kv = function (k, arr) { return asArray(arr).length ? '<div class="fps-item kv"><span class="k">' + esc(k) + '</span><span class="v">' + asArray(arr).map(esc).join('<br>') + '</span></div>' : ''; };
    var info = kv('お客様の状況', op.situation) + kv('ご意向', op.wishes) + kv('ご提案と理由', op.proposals) + kv('次回', op.next ? [op.next] : []);
    var ppl = asArray(op.participants).filter(function (x) { return x && x.name; });
    return '<section class="fps-gist has-m">' + M('idea', 56, 'corner-in') + '<p class="fps-eyebrow" style="margin-bottom:8px">この面談の要点</p>' +
        asArray(op.gist).map(function (g) { return '<p class="fps-op-g">' + esc(g) + '</p>'; }).join('') +
        (ppl.length > 1 ? '<div class="fps-op-ppl"><small>参加者</small>' + ppl.map(function (x) { return '<span' + (isFpWho(x.name + x.role) ? ' class="is-fp"' : '') + '>' + esc(x.name) + '</span>'; }).join('') + '</div>' : '') + '</section>' +
      '<div class="fps-op-grid">' + box('done', '決まったこと', op.decisions, 'この面談で決まったことはありません') + box('next', grouped ? 'だれが何をするか' : '次にやること', todos, 'この面談からの宿題はありません') +
        box('worry', '気をつけること', op.cautions) + '</div>' +
      (info ? '<section class="fps-sec2 k-info"><h3>お客様のこと</h3><div class="fps-sec-body">' + info + '</div></section>' : '');
  }

  var NAVI = {
    home: '<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11l8-7 8 7v8a1 1 0 01-1 1h-4v-6h-6v6H5a1 1 0 01-1-1z"/></svg>',
    people: '<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 010 7M18 14.6c1.8.7 3 2.5 3.5 5.4"/></svg>',
    doc: '<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h9l4 4v13a1 1 0 01-1 1H6a1 1 0 01-1-1V4a1 1 0 011-1z"/><path d="M9 11h7M9 15h7"/></svg>'
  };
  // スマホ用：画面の下に出す、親指でとどくメニュー
  function bottomNav() {
    var cur = function (v) { return (st.view === v || (v === 'customers' && st.view === 'customer') || (v === 'minutes' && st.view === 'minute')) ? ' aria-current="page"' : ''; };
    return '<nav class="fps-bnav" aria-label="メニュー">' +
      '<button type="button" data-go="home"' + cur('home') + '>' + NAVI.home + '<span>ホーム</span></button>' +
      '<button type="button" data-go="customers"' + cur('customers') + '>' + NAVI.people + '<span>お客様</span></button>' +
      '<button type="button" class="fps-bnav-main" data-act="zoom"><i>' + ICON.video + '</i><span>Zoom面談</span></button>' +
      '<button type="button" data-go="minutes"' + cur('minutes') + '>' + NAVI.doc + '<span>議事録</span></button>' +
      '<button type="button" data-act="upload">' + ICON.mic + '<span>録音</span></button>' +
      '</nav>';
  }

  var renderFails = 0;
  function render() {
    try { renderInner(); renderFails = 0; }
    catch (e) {
      // 新しい画面でつまずいたら、画面を真っ白にせず前の画面に戻す
      console.error('[fps] render error', e);
      if (++renderFails >= 2) { try { setEnabled(false); } catch (_) {} }
    }
  }
  function renderInner() {
    if (!mounted || !root) return;
    if (composing && document.activeElement && root.contains(document.activeElement)) { renderLater = true; return; }
    composing = false;
    var body = st.view === 'customers' ? viewCustomers() : st.view === 'customer' ? viewCustomer() : st.view === 'minutes' ? viewMinutes() : st.view === 'minute' ? viewMinute() : viewHome();
    var keepQ = document.activeElement && /^fps-m?q$/.test(document.activeElement.id) ? document.activeElement.id : '';
    root.innerHTML = header() + body + bottomNav() + '<input type="file" id="fps-file" accept="audio/*,video/mp4,.m4a,.mp3,.wav,.aac,.webm" hidden>';
    decorate(root);
    if (keepQ) { var q = $('#' + keepQ, root); if (q) { q.focus(); try { q.setSelectionRange(q.value.length, q.value.length); } catch (_) {} } }
  }

  /* ---------- 操作 ---------- */
  var uploadTarget = null;

  function pickClient(title, lead, onPick) {
    modal('<h2>' + esc(title) + '</h2><p>' + esc(lead) + '</p>' +
      '<input class="fps-input" id="fps-pick-q" type="search" placeholder="名前でさがす・新しい人の名前を入れる" autocomplete="off">' +
      '<div class="fps-pick" id="fps-pick-list"></div>' +
      '<div class="fps-actions"><button type="button" class="fps-btn is-quiet" data-close>やめる</button></div>', function (el) {
      el.insertAdjacentHTML('afterbegin', M('think', 84, 'modal-m')); el.classList.add('has-m');
      var draw = function () {
        var q = $('#fps-pick-q', el).value.trim(), ql = q.toLowerCase();
        var list = clients().filter(function (c) { return !ql || String(c.name).toLowerCase().indexOf(ql) >= 0 || String(c.kana || '').toLowerCase().indexOf(ql) >= 0; })
          .sort(function (a, b) { var x = lastMeetingOf(a), y = lastMeetingOf(b); return (y ? y.getTime() : 0) - (x ? x.getTime() : 0); }).slice(0, 40);
        var exact = clients().some(function (c) { return String(c.name).replace(/\s/g, '') === q.replace(/\s/g, ''); });
        $('#fps-pick-list', el).innerHTML =
          (q && !exact ? '<button type="button" data-new="' + esc(q) + '"><span class="fps-avatar" style="width:36px;height:36px;font-size:18px;background:var(--fps-red-soft);color:var(--fps-red-text)">＋</span>「' + esc(q) + '」さんを新しく登録する</button>' : '') +
          list.map(function (c) { return '<button type="button" data-id="' + esc(fsId(c)) + '">' + avatar(c, 36, 15) + esc(c.name) + '</button>'; }).join('') ||
          '<div class="fps-empty">お客様がいません。上に名前を入れると、新しく登録できます。</div>';
      };
      draw();
      $('#fps-pick-q', el).addEventListener('input', draw);
      el.addEventListener('click', async function (e) {
        var b = e.target.closest('button'); if (!b) return;
        if (b.hasAttribute('data-close')) return closeModal();
        if (b.dataset.id) { var c = findClient(b.dataset.id); closeModal(); if (c) onPick(c); return; }
        if (b.dataset.new) {
          b.disabled = true; b.textContent = '登録しています…';
          try { var nc = await createClient({ name: b.dataset.new }); closeModal(); onPick(nc); }
          catch (err) { b.disabled = false; toast('登録できませんでした：' + (err.message || err), 5000); }
        }
      });
    });
  }

  async function createClient(v) {
    var name = String(v.name || '').trim();
    if (!name) throw new Error('名前を入れてください');
    var patch = { name: name, kana: v.kana || '', birth: v.birth || '', occupation: v.occupation || '', note: v.note || '', contactVia: 'personal_line' };
    var id = await api.saveCustomer(null, patch, true);
    var c = Object.assign({ id: 'fs-' + id, _fsCustomerId: id, gender: 'O', family: [], proposals: [], source: 'manual', status: 'new', aum: 0, lineFriendId: '', autoFromFirestore: true, viaKeyboard: true, lastContact: new Date().toISOString() }, patch);
    if (!Array.isArray(window.DUMMY_CLIENTS)) window.DUMMY_CLIENTS = [];
    window.DUMMY_CLIENTS.push(c);
    try { lsSet('fp-crm-clients-v1', JSON.stringify(window.DUMMY_CLIENTS)); } catch (_) {}
    return c;
  }

  function clientForm(c) {
    var isNew = !c; c = c || {};
    var f = function (id, label, val, ph, type) {
      return '<label class="fps-field"><span>' + label + '</span>' + (type === 'area'
        ? '<textarea class="fps-input" id="' + id + '" placeholder="' + esc(ph || '') + '">' + esc(val || '') + '</textarea>'
        : '<input class="fps-input" id="' + id + '" type="' + (type || 'text') + '" value="' + esc(val || '') + '" placeholder="' + esc(ph || '') + '" autocomplete="off">') + '</label>';
    };
    modal('<h2>' + (isNew ? '新しいお客様' : 'お客様の情報を直す') + '</h2><p>' + (isNew ? '名前だけで登録できます。ほかは、あとから入れられます。' : '直したいところだけ書きかえてください。') + '</p>' +
      f('fps-f-name', '名前', c.name, '山田 花子') + f('fps-f-kana', 'ふりがな', c.kana, 'やまだ はなこ') +
      f('fps-f-birth', '生年月日', c.birth, '', 'date') + f('fps-f-job', 'お仕事', c.occupation, '会社員') +
      f('fps-f-note', 'メモ', c.note, '紹介してくれた人、話しやすい時間など', 'area') +
      '<div class="fps-actions"><button type="button" class="fps-btn is-quiet" data-close>やめる</button><button type="button" class="fps-btn is-main" id="fps-f-save">' + (isNew ? '登録する' : '保存する') + '</button></div>', function (el) {
      $('[data-close]', el).addEventListener('click', closeModal);
      $('#fps-f-save', el).addEventListener('click', async function () {
        var btn = this, v = { name: $('#fps-f-name', el).value.trim(), kana: $('#fps-f-kana', el).value.trim(), birth: $('#fps-f-birth', el).value, occupation: $('#fps-f-job', el).value.trim(), note: $('#fps-f-note', el).value.trim() };
        if (!v.name) { toast('名前を入れてください'); $('#fps-f-name', el).focus(); return; }
        btn.disabled = true; btn.textContent = '保存しています…';
        try {
          if (isNew) { var nc = await createClient(v); closeModal(); toast(v.name + 'さんを登録しました'); go('customer', fsId(nc)); }
          else {
            await api.saveCustomer(fsId(c), v, false); try { if (window.LifeEvents && window.LifeEvents.invalidate) window.LifeEvents.invalidate(c); } catch (_) {}
            Object.assign(c, v);
            try { lsSet('fp-crm-clients-v1', JSON.stringify(window.DUMMY_CLIENTS)); } catch (_) {}
            closeModal(); toast('保存しました'); render();
          }
        } catch (err) { btn.disabled = false; btn.textContent = isNew ? '登録する' : '保存する'; toast('保存できませんでした：' + (err.message || err), 5000); }
      });
    }, 'smile');
  }

  // Zoomで面談：まず「いつ？」を聞く
  function startZoom(c) {
    var d0 = new Date(Date.now() + 9 * 3600e3), today = d0.toISOString().slice(0, 10);
    var hh = new Date(Date.now() + 3600e3).getHours();
    modal('<h2>' + esc(c.name) + ' 様とZoomで面談</h2><p>いつ面談しますか？</p>' +
      '<div class="fps-when">' +
        '<button type="button" class="fps-when-c is-hot" data-when="now">' + M('wink', 56) + '<span><b>いますぐ</b><small>この場でZoomを用意します</small></span></button>' +
        '<button type="button" class="fps-when-c" data-when="later">' + M('read', 56) + '<span><b>日時を決める</b><small>予定として入れて、案内を送ります</small></span></button>' +
      '</div>' +
      '<div id="fps-when-form" hidden>' +
        '<div style="display:grid;grid-template-columns:minmax(0,1fr) 120px 110px;gap:10px;margin-top:6px">' +
          '<label class="fps-field"><span>日にち</span><input class="fps-input" id="fps-z-date" type="date" min="' + today + '" value="' + today + '"></label>' +
          '<label class="fps-field"><span>時刻</span><input class="fps-input" id="fps-z-time" type="time" step="300" value="' + pad(hh) + ':00"></label>' +
          '<label class="fps-field"><span>長さ</span><select class="fps-input" id="fps-z-dur"><option value="30">30分</option><option value="60" selected>60分</option><option value="90">90分</option><option value="120">120分</option></select></label>' +
        '</div>' +
        (c.lineFriendId ? '<p style="margin:10px 0 0;font-size:13px;color:var(--fps-amber-text);background:var(--fps-amber-soft);border-radius:10px;padding:10px 12px">このお客様は公式LINEにつながっています。日時を決めると、公式LINEからも案内が届くことがあります。</p>' : '') +
        '<div class="fps-actions"><button type="button" class="fps-btn is-quiet" data-close>やめる</button><button type="button" class="fps-btn is-main" id="fps-z-go">この日時でZoomを用意する</button></div>' +
      '</div>', function (el) {
      el.addEventListener('click', function (e) {
        var b = e.target.closest('[data-when],[data-close],#fps-z-go'); if (!b) return;
        if (b.hasAttribute('data-close')) return closeModal();
        if (b.dataset.when === 'now') return startZoomNow(c);
        if (b.dataset.when === 'later') { $('#fps-when-form', el).hidden = false; $('.fps-when', el).querySelectorAll('.fps-when-c').forEach(function (x) { x.classList.toggle('is-hot', x === b); }); return; }
        if (b.id === 'fps-z-go') {
          var date = $('#fps-z-date', el).value, time = $('#fps-z-time', el).value, dur = parseInt($('#fps-z-dur', el).value, 10) || 60;
          if (!date || !time) { toast('日にちと時刻を入れてください'); return; }
          if (toDate(date + ' ' + time) && toDate(date + ' ' + time).getTime() < Date.now() - 5 * 60000) { toast('これからの日時を入れてください'); return; }
          return scheduleZoom(c, date, time, dur);
        }
      });
    });
  }
  /* ---------- Googleカレンダー（つないである人は、決めた予定が自動で入る。変えた・取り消した時も合わせる） ----------
     つなぐ仕組みは、前からある連携（app.js の __fpEnsureGcalToken など）をそのまま使う。無い時・つないでいない時は何もしない */
  var gcal = {
    ready: function () { return typeof window.__fpEnsureGcalToken === 'function' && typeof window.__fpGcalInsertEvent === 'function'; },
    token: async function () { try { return gcal.ready() ? ((await window.__fpEnsureGcalToken()) || null) : null; } catch (_) { return null; } },
    // 前に入れた予定を消す（doc に残っている番号を見る。画面の手元の情報は古いことがあるため）
    drop: async function (c, tk, keepDoc) {
      try {
        tk = tk || (await gcal.token()); if (!tk || typeof window.__fpGcalDeleteEvent !== 'function') return false;
        var d = await api.getCustomer(fsId(c)), id = (d && d.gcalEventId) || c.gcalEventId || '';
        if (!id) return false;
        await window.__fpGcalDeleteEvent(tk, (d && d.gcalCalendarId) || 'primary', id);
        c.gcalEventId = ''; c.gcalEventHtmlLink = '';
        if (!keepDoc) { try { await api.saveCustomer(fsId(c), { gcalEventId: '', gcalEventHtmlLink: '' }, false); } catch (_) {} }
        return true;
      } catch (e) { console.warn('[fps] gcal delete fail:', e && e.message); return false; }
    },
    // 予定を入れる。つないでいない時は null、入れられなかった時は false
    put: async function (c, at, dur, z) {
      var tk = await gcal.token(); if (!tk) return null;
      try {
        await gcal.drop(c, tk, true);
        var end = new Date(at.getTime() + (dur || 60) * 60000);
        var desc = ['Zoom：' + z.url, z.id ? 'ミーティングID：' + z.id : '', z.pass ? 'パスコード：' + z.pass : '', '', 'ハカドルから自動で入った予定です'].filter(function (x, i) { return x || i === 3; }).join('\n');
        var ev = await window.__fpGcalInsertEvent({ summary: '面談：' + c.name + ' 様', description: desc, location: z.url,
          start: { dateTime: at.toISOString(), timeZone: 'Asia/Tokyo' }, end: { dateTime: end.toISOString(), timeZone: 'Asia/Tokyo' }, reminders: { useDefault: true } });
        if (!ev || !ev.id) return false;
        c.gcalEventId = ev.id; c.gcalEventHtmlLink = ev.htmlLink || '';
        try { await api.saveCustomer(fsId(c), { gcalEventId: ev.id, gcalEventHtmlLink: ev.htmlLink || '', gcalCalendarId: 'primary' }, false); } catch (_) {}
        return ev;
      } catch (e) { console.warn('[fps] gcal insert fail:', e && e.message); return false; }
    }
  };
  // 予定を入れたあとの画面に、Googleカレンダーの結果を1行で出す
  function gcalAfter(el, c, at, dur, z) {
    var box = $('#fps-gcal', el); if (!box || !gcal.ready()) return;
    var set = function (html) { if (document.body.contains(box)) { box.hidden = false; box.innerHTML = html; } };
    var run = function () {
      set('Googleカレンダーに入れています…');
      gcal.put(c, at, dur, z).then(function (ev) {
        if (ev && ev.id) return set('<b>Googleカレンダーにも入れました。</b>' + (ev.htmlLink ? ' <a href="' + esc(ev.htmlLink) + '" target="_blank" rel="noopener">カレンダーで見る</a>' : ''));
        if (ev === false) return set('Googleカレンダーには入れられませんでした。 <button type="button" class="fps-linkbtn" data-gcal="retry">もう一度</button>');
        if (window.FP_NATIVE) return set('Googleカレンダーにも自動で入れたい時は、パソコンのブラウザでつないでください。');
        set('Googleカレンダーにも自動で入れられます。 <button type="button" class="fps-linkbtn" data-gcal="link">Googleカレンダーにつなぐ</button>');
      });
    };
    box.addEventListener('click', function (e) {
      var b = e.target.closest('[data-gcal]'); if (!b) return;
      if (b.dataset.gcal === 'retry') return run();
      if (typeof window.__fpStartGcalOauthPopup !== 'function') return;
      set('Googleの画面で「許可」を押してください…');
      window.__fpStartGcalOauthPopup().then(run).catch(function (err) { set('つなげませんでした（' + esc(String((err && err.message) || err).slice(0, 60)) + '）。 <button type="button" class="fps-linkbtn" data-gcal="link">もう一度</button>'); });
    });
    run();
  }

  // 決めた予定を直す：日時を変える／取り消す
  function slotModal(c) {
    var at = nextSlotOf(c); if (!at) { toast('この予定は、もう終わっています'); return; }
    var label = (at.getMonth() + 1) + '月' + at.getDate() + '日（' + WD[at.getDay()] + '）' + fmtTime(at);
    var d0 = new Date(Date.now() + 9 * 3600e3), today = d0.toISOString().slice(0, 10);
    var dv = at.getFullYear() + '-' + pad(at.getMonth() + 1) + '-' + pad(at.getDate());
    modal('<h2>' + esc(c.name) + ' 様との面談の予定</h2><p class="num" style="font-size:18px;font-weight:800;color:var(--fps-ink);margin:2px 0 0">' + esc(label) + '〜</p>' +
      '<div id="fps-slot-pick"><div class="fps-when">' +
        '<button type="button" class="fps-when-c" data-slot="change">' + M('read', 56) + '<span><b>日時を変える</b><small>新しい日時でZoomを用意し直します</small></span></button>' +
        '<button type="button" class="fps-when-c" data-slot="cancel">' + M('oh', 56) + '<span><b>予定を取り消す</b><small>ハカドルの予定から消します</small></span></button>' +
      '</div><div class="fps-actions"><button type="button" class="fps-btn is-quiet" data-close>とじる</button></div></div>' +
      '<div id="fps-slot-change" hidden>' +
        '<div style="display:grid;grid-template-columns:minmax(0,1fr) 120px 110px;gap:10px;margin-top:6px">' +
          '<label class="fps-field"><span>日にち</span><input class="fps-input" id="fps-s-date" type="date" min="' + today + '" value="' + (dv < today ? today : dv) + '"></label>' +
          '<label class="fps-field"><span>時刻</span><input class="fps-input" id="fps-s-time" type="time" step="300" value="' + fmtTime(at) + '"></label>' +
          '<label class="fps-field"><span>長さ</span><select class="fps-input" id="fps-s-dur"><option value="30">30分</option><option value="60" selected>60分</option><option value="90">90分</option><option value="120">120分</option></select></label>' +
        '</div>' +
        '<p style="margin:10px 0 0;font-size:13px;color:var(--fps-amber-text);background:var(--fps-amber-soft);border-radius:10px;padding:10px 12px">ZoomのURLが新しくなります。できた案内を、もう一度お客様に送ってください。' + (c.lineFriendId ? '<br>このお客様は公式LINEにつながっているので、公式LINEからも案内が届くことがあります。' : '') + '</p>' +
        '<div class="fps-actions"><button type="button" class="fps-btn is-quiet" data-slot="back">もどる</button><button type="button" class="fps-btn is-main" id="fps-s-go">この日時に変える</button></div>' +
      '</div>' +
      '<div id="fps-slot-cancel" hidden>' +
        '<p style="margin:14px 0 0;font-size:14px;line-height:1.8">取り消すと、ホームの予定から消えます。<br>お客様への連絡は、ご自分でお願いします。Zoomのアプリに入っている予定は、そのまま残ります。</p>' +
        '<div class="fps-actions"><button type="button" class="fps-btn is-quiet" data-slot="back">もどる</button><button type="button" class="fps-btn is-main" id="fps-s-del">予定を取り消す</button></div>' +
      '</div>', function (el) {
      var show = function (w) {
        $('#fps-slot-pick', el).hidden = !!w;
        $('#fps-slot-change', el).hidden = w !== 'change'; $('#fps-slot-cancel', el).hidden = w !== 'cancel';
      };
      el.addEventListener('click', function (e) {
        var b = e.target.closest('[data-slot],[data-close],#fps-s-go,#fps-s-del'); if (!b) return;
        if (b.hasAttribute('data-close')) return closeModal();
        if (b.dataset.slot === 'back') return show('');
        if (b.dataset.slot) return show(b.dataset.slot);
        if (b.id === 'fps-s-go') {
          var date = $('#fps-s-date', el).value, time = $('#fps-s-time', el).value, dur = parseInt($('#fps-s-dur', el).value, 10) || 60;
          if (!date || !time) { toast('日にちと時刻を入れてください'); return; }
          if (toDate(date + ' ' + time) && toDate(date + ' ' + time).getTime() < Date.now() - 5 * 60000) { toast('これからの日時を入れてください'); return; }
          return scheduleZoom(c, date, time, dur);
        }
        if (b.id === 'fps-s-del') {
          b.disabled = true; b.textContent = '取り消しています…';
          api.clearSlot(fsId(c)).then(function () {
            c.confirmedSlot = '';
            try { lsSet('fp-crm-clients-v1', JSON.stringify(window.DUMMY_CLIENTS)); } catch (_) {}
            closeModal(); toast(c.name + ' 様の予定を取り消しました'); render();
            gcal.drop(c).then(function (ok) { if (ok) toast('Googleカレンダーからも消しました'); try { if (window.refreshFirestoreCustomers) window.refreshFirestoreCustomers(); } catch (_) {} });
          }).catch(function (err) { b.disabled = false; b.textContent = '予定を取り消す'; toast('取り消せませんでした：' + ((err && err.message) || err), 5000); });
        }
      });
    }, 'smile');
  }
  function scheduleZoom(c, date, time, dur) {
    var when = toDate(date + ' ' + time);
    var label = (when.getMonth() + 1) + '月' + when.getDate() + '日（' + WD[when.getDay()] + '）' + fmtTime(when);
    modal('<h2>' + esc(label) + ' のZoomを用意しています…</h2><div class="fps-loading">10秒ほどかかります</div>', null, null);
    api.call('scheduleZoomDirect', { customerId: fsId(c), confirmedSlot: date + ' ' + time, customMessage: '', durationMin: dur, lineFriendId: null, skipLine: true }).then(function (d) {
      if (!d || !d.ok || !d.zoomUrl) throw new Error((d && d.error) || 'Zoomを用意できませんでした');
      c.confirmedSlot = date + ' ' + time; c.zoomUrl = d.zoomUrl; c.hostZoomUrl = d.startUrl || d.zoomUrl; c.zoomMeetingId = String(d.zoomMeetingId || '');
      try { lsSet('fp-crm-clients-v1', JSON.stringify(window.DUMMY_CLIENTS)); } catch (_) {}
      var idn = String(d.zoomMeetingId || '').replace(/\D/g, '');
      var idLabel = idn.length === 11 ? idn.replace(/^(\d{3})(\d{4})(\d{4})$/, '$1 $2 $3') : idn.length === 10 ? idn.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1 $2 $3') : idn;
      var invite = ['Zoomのご案内です。', '日時：' + label + '〜（' + dur + '分ほど）', '参加URL：' + d.zoomUrl, idLabel ? 'ミーティングID：' + idLabel : '', d.passcode ? 'パスコード：' + d.passcode : ''].filter(Boolean).join('\n');
      modal('<h2>' + esc(label) + ' に予定を入れました</h2><p>① 下の案内をコピーして、自分のLINEなどで ' + esc(c.name) + ' 様に送ります。<br>② 当日は、ホームの「今日の予定」から Zoom を開けます。</p>' +
        '<div class="fps-copybox">' + esc(invite) + '</div>' +
        (d.lineSent ? '<p style="margin:12px 0 0;font-size:13px;color:var(--fps-amber-text)">公式LINEからも、このお客様に案内が送られました。</p>' : '') +
        '<p class="fps-gcal" id="fps-gcal" hidden></p>' +
        '<div class="fps-actions" style="justify-content:stretch"><button type="button" class="fps-btn is-main" id="fps-copy-invite" style="flex:1">案内をコピー</button><button type="button" class="fps-btn is-quiet" data-close style="flex:1">とじる</button></div>' +
        '<p style="margin:14px 0 0;font-size:13px">面談が終わると、5〜15分ほどで議事録が ' + esc(c.name) + ' 様のページに入ります。</p>', function (el) {
        $('[data-close]', el).addEventListener('click', function () { closeModal(); render(); });
        $('#fps-copy-invite', el).addEventListener('click', async function () { this.textContent = (await copyText(invite)) ? 'コピーしました' : 'コピーできませんでした'; });
        gcalAfter(el, c, when, dur, { url: d.zoomUrl, id: idLabel, pass: d.passcode || '' });
      }, 'kira');
      try { if (window.refreshFirestoreCustomers) window.refreshFirestoreCustomers(); } catch (_) {}
    }).catch(function (e) {
      var msg = String((e && e.message) || e), noZoom = /Zoom 未連携|failed-precondition/.test(msg);
      modal('<h2>Zoomを用意できませんでした</h2><p>' + (noZoom ? 'まだZoomとつながっていません。アカウントの設定で、Zoomの連携をしてください。' : esc(msg.slice(0, 200))) + '</p>' +
        '<div class="fps-actions">' + (noZoom ? '<a class="fps-btn is-main" href="/account.html" target="_blank" rel="noopener">アカウントの設定をひらく</a>' : '') +
        '<button type="button" class="fps-btn is-quiet" data-close>とじる</button></div>', function (el) { $('[data-close]', el).addEventListener('click', closeModal); }, 'oh');
    });
  }
  function startZoomNow(c) {
    modal('<h2>' + esc(c.name) + ' 様とZoomで面談</h2><p>Zoomを用意しています…</p><div class="fps-loading">10秒ほどかかります</div>', null, null);
    api.call('startInstantZoom', { customerId: fsId(c), lineFriendId: null }).then(function (d) {
      if (!d || !d.joinUrl) throw new Error((d && d.error) || 'Zoomを用意できませんでした');
      try { if (typeof window.armTabRecorder === 'function') window.armTabRecorder(fsId(c), c.name, tenantId()); } catch (_) {}
      c.zoomUrl = d.joinUrl; c.hostZoomUrl = d.startUrl || d.joinUrl; c.zoomMeetingId = String(d.meetingId || '');
      var idn = String(d.meetingId || '').replace(/\D/g, '');
      var idLabel = idn.length === 11 ? idn.replace(/^(\d{3})(\d{4})(\d{4})$/, '$1 $2 $3') : idn.length === 10 ? idn.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1 $2 $3') : idn;
      var invite = ['Zoomのご案内です。', '参加URL：' + d.joinUrl, idLabel ? 'ミーティングID：' + idLabel : '', d.passcode ? 'パスコード：' + d.passcode : ''].filter(Boolean).join('\n');
      modal('<h2>Zoomの用意ができました</h2><p>① 下の案内をコピーして、自分のLINEなどで ' + esc(c.name) + ' 様に送ります。<br>② 「自分がZoomに入る」を押して、面談を始めます。</p>' +
        '<div class="fps-copybox" id="fps-invite">' + esc(invite) + '</div>' +
        '<div class="fps-actions" style="justify-content:stretch">' +
          '<button type="button" class="fps-btn" id="fps-copy-invite" style="flex:1">案内をコピー</button>' +
          '<a class="fps-btn is-main" style="flex:1" href="' + esc(d.startUrl || d.joinUrl) + '" target="_blank" rel="noopener">自分がZoomに入る</a></div>' +
        '<p style="margin:14px 0 0;font-size:13px">面談が終わると、5〜15分ほどで議事録が ' + esc(c.name) + ' 様のページに入ります。</p>' +
        '<div class="fps-actions"><button type="button" class="fps-btn is-quiet is-sm" data-close>とじる</button></div>', function (el) {
        $('[data-close]', el).addEventListener('click', closeModal);
        $('#fps-copy-invite', el).addEventListener('click', async function () { this.textContent = (await copyText(invite)) ? 'コピーしました' : 'コピーできませんでした'; });
      }, 'kira');
      try { if (window.refreshFirestoreCustomers) window.refreshFirestoreCustomers(); } catch (_) {}
    }).catch(function (e) {
      var msg = String((e && e.message) || e);
      var noZoom = /Zoom 未連携|failed-precondition/.test(msg);
      modal('<h2>Zoomを用意できませんでした</h2><p>' + (noZoom ? 'まだZoomとつながっていません。アカウントの設定で、Zoomの連携をしてください。' : esc(msg.slice(0, 200))) + '</p>' +
        '<div class="fps-actions">' + (noZoom ? '<a class="fps-btn is-main" href="/account.html" target="_blank" rel="noopener">アカウントの設定をひらく</a>' : '') +
        '<button type="button" class="fps-btn is-quiet" data-close>とじる</button></div>', function (el) { $('[data-close]', el).addEventListener('click', closeModal); }, 'oh');
    });
  }

  function pickFile(c) {
    uploadTarget = c;
    var inp = $('#fps-file', root); if (inp) { inp.value = ''; inp.click(); }
  }
  function nativeCall(method, opts) {
    var cap = window.Capacitor;
    if (!cap || typeof cap.nativePromise !== 'function') return Promise.reject(new Error('no-bridge'));
    return cap.nativePromise('FPNative', method, opts || {});
  }
  /* iPhoneアプリ：ボイスメモでコピーした録音を、そのまま貼り付けて送る */
  async function pasteRecording(c, btn) {
    var info = null;
    if (btn) { btn.disabled = true; btn.textContent = '読み込んでいます…'; }
    try { info = await nativeCall('pasteAudio', {}); }
    catch (e) { if (btn) { btn.disabled = false; btn.textContent = 'ボイスメモでコピーした録音を使う'; } toast('アプリを新しくすると、貼り付けが使えます。今回は「ファイルから選ぶ」をお使いください', 6000); return; }
    if (!info || !info.ok || !info.size) {
      if (btn) { btn.disabled = false; btn.textContent = 'ボイスメモでコピーした録音を使う'; }
      toast('コピーした録音が見つかりません。ボイスメモで録音を選んで「コピー」してから、もう一度押してください', 7000);
      return;
    }
    closeModal();
    var file = {
      name: info.name || '録音.m4a', size: info.size, type: info.type || 'audio/m4a',
      _nativePut: function (url, type) {
        return nativeCall('uploadPasted', { url: url, contentType: type }).then(function (r) {
          var st = r && r.status;
          if (!(st >= 200 && st < 300)) throw new Error('Storage PUT HTTP ' + st);
        }, function (e) { throw new Error('Storage PUT network error (' + ((e && e.message) || e) + ')'); });
      }
    };
    uploadTarget = c;
    onFile(file);
  }
  function startUpload(c) {
    var bridge = !!(window.FP_NATIVE && window.Capacitor && typeof window.Capacitor.nativePromise === 'function');
    if (!bridge && !window.FP_NATIVE && !isPhone()) { pickFile(c); return; }
    // 赤いボタンは「議事録を作る」1 つだけ。録音のファイルから作る時は、下の 1 つの入口から
    modal('<h2>' + esc(c.name || 'お客様') + ' 様の議事録を作る</h2>' +
      '<p>文字起こしを下の欄に貼って「議事録を作る」を押してください。数分で議事録ができます。</p>' +
      transcriptField(150) +
      '<button type="button" class="fps-btn is-main" id="fps-t-save" style="width:100%">議事録を作る</button>' +
      '<div class="fps-rec-alt"><button type="button" class="fps-btn is-quiet" id="fps-pick-rec">録音のファイルから作る</button></div>', function (el) {
      transcriptBind(el, c);
      $('#fps-pick-rec', el).addEventListener('click', function () { if (bridge) recordingSource(c); else { closeModal(); pickFile(c); } });
    }, 'laptop');
  }
  /* iPhoneアプリ：録音の入れ方をえらぶ（ファイル／ボイスメモでコピーした録音） */
  function recordingSource(c) {
    modal('<h2>録音のファイルから作る</h2>' +
      '<p>録音を送ると、数分で議事録ができます。</p>' +
      '<div class="fps-actions" style="flex-direction:column;align-items:stretch;gap:10px;margin-top:0">' +
      '<button type="button" class="fps-btn is-main" id="fps-pick-rec2">ファイルから選ぶ</button>' +
      '<button type="button" class="fps-btn" id="fps-paste-rec">ボイスメモでコピーした録音を使う</button></div>' +
      '<p style="margin:14px 0 0;font-size:13px">ボイスメモの録音は、録音を開いて「…」→「コピー」を押してから、「ボイスメモでコピーした録音を使う」を押してください。「ペーストを許可しますか」と出たら「許可」を押します。</p>' +
      '<div class="fps-actions"><button type="button" class="fps-btn is-quiet" data-back>もどる</button></div>', function (el) {
      $('#fps-pick-rec2', el).addEventListener('click', function () { closeModal(); pickFile(c); });
      $('#fps-paste-rec', el).addEventListener('click', function () { pasteRecording(c, this); });
      $('[data-back]', el).addEventListener('click', function () { startUpload(c); });
    }, 'laptop');
  }
  async function onFile(file) {
    var c = uploadTarget; uploadTarget = null;
    if (!file || !c) return;
    if (file.size / 1024 / 1024 > 400) { toast('ファイルが大きすぎます（上限 400MB）', 5000); return; }
    if (typeof window.startAsyncStorageUpload !== 'function') { toast('まだ準備中です。数秒待って、もう一度お試しください', 4500); return; }
    toast(c.name + ' 様の録音をアップロードしています…', 4000);
    try {
      var r = await window.startAsyncStorageUpload(file, fsId(c), c.name || 'お客様');
      if (r && r.ok === false) { toast('アップロードできませんでした：' + String(r.error || '').slice(0, 80), 6000); return; }
      toast('アップロードしました。数分で議事録ができます', 5000);
      setTimeout(refreshSoon, 4000);
    } catch (e) { toast('アップロードできませんでした：' + ((e && e.message) || e), 6000); }
  }

  function editMinute(r, c) {
    modal('<h2>議事録の内容を直す</h2><p>本文を書きかえて「保存する」を押してください。</p>' +
      '<textarea class="fps-input" id="fps-m-text" style="min-height:320px">' + esc(r.summary || '') + '</textarea>' +
      '<div class="fps-actions"><button type="button" class="fps-btn is-quiet" data-close>やめる</button><button type="button" class="fps-btn is-main" id="fps-m-save">保存する</button></div>', function (el) {
      $('[data-close]', el).addEventListener('click', closeModal);
      $('#fps-m-save', el).addEventListener('click', async function () {
        var btn = this, text = $('#fps-m-text', el).value.trim();
        btn.disabled = true; btn.textContent = '保存しています…';
        var entry = {
          bookingTs: r.bookingTs, userId: r.userId || (c ? (c.lineFriendId || fsId(c)) : ''), customerName: r.customerName || (c ? c.name : ''),
          date: r.date || '', transcript: r.transcript || '', summary: text, transcript_summary: r.transcript_summary || '',
          key_concerns: r.key_concerns || [], next_meeting_suggestion: r.next_meeting_suggestion || '', lifeEventCandidates: r.lifeEventCandidates || []
        };
        if (r.source) entry.source = r.source;
        if (/manual/.test(String(r.source || ''))) { if (r.title) entry.title = r.title; if (r.ts) entry.ts = r.ts; if (r.createdAt) entry.createdAt = r.createdAt; }
        try { await api.saveSummary(entry); r.summary = text; closeModal(); toast('保存しました'); render(); }
        catch (err) { btn.disabled = false; btn.textContent = '保存する'; toast(String(err.message || err), 5000); }
      });
    }, 'idea');
  }

  // 議事録を消す（たしかめてから）。消したあと少しの間は「元に戻す」が押せる
  function delMinute(r, c) {
    var d = mTime(r), cid = c ? fsId(c) : '';
    modal('<h2>この議事録を消しますか？</h2>' +
      '<div class="fps-delbox"><b>' + esc(mTitle(r)) + '</b><span class="num">' + esc(d ? fmtDay(d) + ' ' + fmtTime(d) : '') + (c ? '　' + esc(c.name) + ' 様' : '') + '</span></div>' +
      '<p style="margin:12px 0 0;font-size:14px;line-height:1.8">消すと、議事録の一覧やお客様のページに出なくなります。</p>' +
      '<div class="fps-actions"><button type="button" class="fps-btn is-quiet" data-close>やめる</button><button type="button" class="fps-btn is-main" id="fps-md-go">消す</button></div>', function (el) {
      $('[data-close]', el).addEventListener('click', closeModal);
      $('#fps-md-go', el).addEventListener('click', function () {
        var btn = this; btn.disabled = true; btn.textContent = '消しています…';
        api.deleteMinute({
          cid: cid, keys: tombKeys(r), when: d ? d.getTime() : 0, who: cid ? '' : whoOf(r), title: mTitle(r),
          ids: [r._fsMeetingDocId, r._fsDocId].filter(Boolean), bookingTs: r.bookingTs || '', zoomMeetingId: r.zoomMeetingId || ''
        }).then(function (t) {
          tombSet(tomb.list.concat([t]));
          if (cid && cache[cid]) { stash[cid] = null; stashPut(cid, cache[cid]); }
          try { saveSnap(); } catch (_) {}
          closeModal(); st.hl = '';
          if (cid) go('customer', cid, 'minutes'); else go('minutes');
          toast('議事録を消しました', 12000, { label: '元に戻す', fn: function () { undoDelMinute(t, c); } });
        }).catch(function (err) { btn.disabled = false; btn.textContent = '消す'; toast('消せませんでした：' + ((err && err.message) || err), 5000); });
      });
    }, 'oh');
  }
  function undoDelMinute(t, c) {
    toast('元に戻しています…', 8000);
    api.restoreMinute(t).then(function () {
      tombSet(tomb.list.filter(function (x) { return x.id !== t.id; }));
      var done = function () { toast('議事録を元に戻しました'); if (!$('.fps-modal-bg')) render(); };
      if (c) { var id = fsId(c); delete cache[id]; delete loading[id]; stash[id] = null; try { localStorage.removeItem(stashKey(id)); } catch (_) {} loadMinutes(c, true).then(done, done); }
      else done();
    }).catch(function (err) { toast('元に戻せませんでした：' + ((err && err.message) || err), 5000); });
  }

  function refreshSoon() {
    try { if (window.__fpJobs && window.__fpJobs.fetchAllJobs) window.__fpJobs.fetchAllJobs().then(function () { if (!$('.fps-modal-bg')) render(); }); } catch (_) {}
  }

  function onClick(e) {
    var menu = $('#fps-menu', root);
    var t = e.target;
    if (t.closest('#fps-menu-btn')) { menu.classList.toggle('open'); return; }
    if (menu && menu.classList.contains('open') && !t.closest('#fps-menu')) menu.classList.remove('open');

    var el = t.closest('[data-go],[data-open-client],[data-open-minute],[data-act],[data-tab],[data-copy],[data-contract],[data-report],[data-cf]');
    if (!el) return;
    if (el.hasAttribute('data-cf')) { st.cf = el.dataset.cf || ''; return render(); }
    if (el.dataset.go) { e.preventDefault(); if (el.dataset.go !== 'customers') st.q = ''; return go(el.dataset.go); }
    if (el.dataset.openClient) { e.preventDefault(); st.mq = ''; st.hl = el.dataset.hl || ''; return go('customer', el.dataset.openClient, el.dataset.tabTo || ''); }
    if (el.hasAttribute('data-open-minute')) { return go('minute', el.dataset.openMinute || '_', el.dataset.mid); }
    if (el.dataset.tab) { e.preventDefault(); return go('customer', st.cid, el.dataset.tab === 'hub' ? '' : el.dataset.tab); }
    if (el.dataset.copy) { copyText(el.dataset.copy).then(function (ok) { toast(ok ? 'コピーしました' : 'コピーできませんでした'); }); return; }
    if (el.dataset.report) {
      var rc = findClient(st.cid); if (!rc) return null;
      var rid = el.dataset.report;
      if (rid.indexOf('auto:') === 0) { var mk = rid.slice(5), mr = minutesOf(rc).filter(function (x) { return mKey(x) === mk; })[0]; return mr ? openReport(rc, mr, null) : null; }
      var rr = (reportsCache[fsId(rc)] || []).filter(function (x) { return x.id === rid; })[0];
      if (!rr) return null;
      var mr2 = rr.minuteKey ? minutesOf(rc).filter(function (x) { return mKey(x) === rr.minuteKey; })[0] : null;
      return openReport(rc, mr2 || null, rr);
    }
    if (el.dataset.contract) { var cc = findClient(st.cid); var kk = cc && (contractsCache[fsId(cc)] || []).filter(function (x) { return x.id === el.dataset.contract; })[0]; return kk ? contractForm(cc, kk) : null; }
    var c = (st.view === 'customer' || st.view === 'minute') && st.cid && st.cid !== '_' ? findClient(st.cid) : null;
    switch (el.dataset.act) {
      case 'zoom': return c && st.view === 'customer' ? startZoom(c) : pickClient('だれとZoomで面談しますか？', 'お客様を選ぶと、Zoomの用意をします。', startZoom);
      case 'upload': return c && st.view === 'customer' ? startUpload(c) : ((isPhone() || window.FP_NATIVE)
        ? pickClient('だれとの面談ですか？', 'お客様を選ぶと、文字起こしを貼る・録音を入れる画面が開きます。', startUpload)   // スマホ・アプリは、次の画面で文字起こしも録音も入れられる
        : pickClient('だれとの面談の録音ですか？', 'お客様を選ぶと、録音のファイルを選べます。', startUpload));
      case 'back': return goUp();
      case 'new-client': return clientForm(null);
      case 'new-contract': return c ? contractForm(c, null) : null;
      case 'manual-minute': return c ? manualMinuteForm(c) : null;
      case 'paste-transcript': return c && st.view === 'customer' ? transcriptForm(c) : pickClient('だれとの面談の文字起こしですか？', 'お客様を選ぶと、文字起こしを貼る画面が開きます。', transcriptForm);
      case 'report': { var r3 = findMinute(c, st.mid); if (!r3) return null; var c3 = c || clientOfMinute(r3); return withOnePager(r3, c3, function () { reportModal(r3, c3); }); }
      case 'report-pdf': {
        var r4 = findMinute(c, st.mid); if (!r4) return null;
        var c4 = c || clientOfMinute(r4), sv4 = savedReportOf(c4, r4);
        if (sv4 && sv4.pdfAt) return reportPdf(sv4.text, { c: c4, r: r4, saved: sv4 });   // 前に PDF にしてあれば、それを開く
        return withOnePager(r4, c4, function () { reportPdf(sv4 ? sv4.text : reportText(r4, c4), { c: c4, r: r4, saved: sv4 }); });
      }
      case 'toggle-full': st.showFull = !st.showFull; return render();
      case 'edit-client': return c ? clientForm(c) : null;
      case 'tree-zoom': return c ? modal('<h2>' + esc(c.name) + ' 様の家系図</h2>' + familyTreeHtml(c, true) + '<div class="fps-actions"><button type="button" class="fps-btn is-quiet" data-x2>とじる</button></div>', function (el) { $('[data-x2]', el).addEventListener('click', closeModal); }) : null;
      case 'slot': var sc = el.dataset.id ? findClient(el.dataset.id) : c; return sc ? slotModal(sc) : null;
      case 'labels': return c ? labelForm(c) : null;
      case 'toggle-transcript': st.showTranscript = !st.showTranscript; return render();
      case 'copy-minute': {
        var r = findMinute(c, st.mid); if (!r) return;
        var tasks = mTasks(r), op1 = opGet(r);
        if (op1) return copyText(onePagerText(r, c || clientOfMinute(r), op1).replace(/^【面談報告】\n/, '').replace(/\n\n以上$/, '')).then(function (ok) { toast(ok ? '要点をコピーしました' : 'コピーできませんでした'); });
        var text = [mTitle(r) + '（' + fmtDay(mTime(r)) + '）', '', plain(r.summary || r.transcript_summary || ''), tasks.length ? '\n次にやること\n' + tasks.map(function (x) { return '・' + x; }).join('\n') : ''].join('\n').trim();
        return copyText(text).then(function (ok) { toast(ok ? '要点をコピーしました' : 'コピーできませんでした'); });
      }
      case 'edit-minute': { var r2 = findMinute(c, st.mid); return r2 ? editMinute(r2, c || clientOfMinute(r2)) : null; }
      case 'del-minute': { var r3 = findMinute(c, st.mid); return r3 ? delMinute(r3, c || clientOfMinute(r3)) : null; }
      case 'classic': return setEnabled(false);
      case 'account': return window.FP_NATIVE ? location.assign('/account.html') : window.open('/account.html', '_blank', 'noopener');
      case 'manual': return window.FP_NATIVE ? location.assign('/manual.html') : window.open('/manual.html', '_blank', 'noopener');
      case 'logout':
        if (fp().signOut && fp().auth) { fp().signOut(fp().auth).then(function () { location.reload(); }).catch(function () { location.reload(); }); }
        return;
    }
  }

  /* ---------- 出し入れ ---------- */
  function mount() {
    if (mounted) return;
    root = document.getElementById('fps-root');
    if (!root) { root = document.createElement('div'); root.id = 'fps-root'; document.body.appendChild(root); }
    root.addEventListener('click', onClick);
    var qInput = function (e) {
      if (composing || e.isComposing) return;
      if (e.target.id === 'fps-q') { st.q = e.target.value; render(); }
      if (e.target.id === 'fps-mq') { st.mq = e.target.value; render(); }
    };
    root.addEventListener('compositionstart', function () { composing = true; });
    root.addEventListener('compositionend', function (e) {
      composing = false;
      var t = e.target, isQ = t && (t.id === 'fps-q' || t.id === 'fps-mq');
      if (isQ) { if (t.id === 'fps-q') st.q = t.value; else st.mq = t.value; }
      if (isQ || renderLater) { renderLater = false; render(); }
    });
    root.addEventListener('input', qInput);
    root.addEventListener('change', function (e) { if (e.target.id === 'fps-file') onFile(e.target.files && e.target.files[0]); });
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onPop);
    prevTitle = document.title; document.title = 'ハカドル';
    try { phoneMq.addEventListener('change', function () { if (mounted && !$('.fps-modal-bg')) render(); }); } catch (_) {}
    try { wideMq.addEventListener('change', function () { if (mounted && st.view === 'home' && !$('.fps-modal-bg')) render(); }); } catch (_) {}
    document.documentElement.classList.add('fps-on');
    mounted = true; mountedAt = Date.now();
    dropSplash();
    // 開いたときは、いつもホームから。前の画面が「最後に見ていた場所」をアドレスごと復元するため、
    // 何もしないと前回のお客様のページにいきなり飛んでしまう（再読み込みのときだけは、いまの場所を保つ）
    try {
      if (!firstMountDone) {
        firstMountDone = true;
        var nav = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
        var ph = parseHash();
        if (!(nav && nav.type === 'reload') && ph && ph.view !== 'home') history.replaceState(history.state, '', location.pathname + location.search + '#s/home');
      }
    } catch (_) {}
    // 前の画面は、アドレスの ?view=…&customer=… を見てお客様カードを勝手に開く。新しい画面では使わないので外す
    try {
      var u = new URL(location.href), ch = false;
      ['view', 'customer', 'tab'].forEach(function (k) { if (u.searchParams.has(k)) { u.searchParams.delete(k); ch = true; } });
      if (ch) history.replaceState(history.state, '', u.pathname + (u.search || '') + u.hash);
    } catch (_) {}
    applyHash();
    setTimeout(function () { if (mounted && !$('.fps-modal-bg')) render(); }, 9200);
    api.tenantFlag().then(function (f) { if (f && f.name && !st.office) { st.office = f.name; render(); } });
    tombTries = 0; loadTombs();
    refreshSoon();
    setTimeout(warmUp, 1200);
    tick = setInterval(function () {
      if (!mounted || document.hidden || $('.fps-modal-bg')) return;
      var a = document.activeElement; if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) return;
      var sig = clients().length + '|' + liveMinutes().length + '|' + pendingList().length;
      if (sig !== lastSig) { lastSig = sig; render(); }
    }, 4000);
  }
  var tick = null, lastSig = '', prevTitle = '';
  var firstMountDone = false;
  var warming = false;
  var warmLoaded = 0, warmTotal = 0, warmDone = false;
  function recencyOf(c) { var d = toDate(c.lastInstantZoomAt) || toDate(c.lastContactAt) || toDate(c.lastContact) || toDate(c.createdAt); return d ? d.getTime() : 0; }
  function snapKey() { return 'fp-simple-recent-' + tenantId(); }
  function readSnap() { try { var v = JSON.parse(lsGet(snapKey()) || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; } }
  function saveSnap() {
    try {
      var top = allMinutes().list.slice(0, 8).map(function (r) { var d = mTime(r); return { cid: r._cid || '', key: mKey(r), t: mTitle(r), ts: d ? d.getTime() : 0, kind: mKind(r) }; });
      lsSet(snapKey(), JSON.stringify(top));
    } catch (_) {}
  }
  // 最近の議事録が「そろった」と言えるか（最近やりとりしたお客様の分が読めたら、上のほうはもう変わらない）
  function recentReady() { return warmDone || (warmTotal > 0 && warmLoaded >= Math.min(6, warmTotal)); }
  var lastTouch = 0;
  try { window.addEventListener('pointerdown', function (e) {
    lastTouch = Date.now();
    try {
      var t = e.target && e.target.closest ? e.target.closest('[data-open-client],[data-open-minute]') : null;
      var cid = t ? (t.getAttribute('data-open-client') || t.getAttribute('data-open-minute')) : '';
      var cc = cid && cid !== '_' ? findClient(cid) : null;
      if (cc && !cache[fsId(cc)]) loadMinutes(cc);
    } catch (_) {}
  }, { capture: true, passive: true }); } catch (_) {}
  function warmUp() {
    if (warming || !mounted) return;
    var list = clients().filter(function (c) { return !cache[fsId(c)]; });
    if (!list.length) { if (!clients().length) setTimeout(warmUp, 2000); else { warmDone = true; } return; }
    if (list.length > 80) { warmDone = true; return; }            // 人数が多い事務所では、開いたお客様の分だけ読む
    list.sort(function (a, b) { return recencyOf(b) - recencyOf(a); });   // 最近やりとりしたお客様から読む
    warming = true; warmTotal = list.length; warmLoaded = 0;
    var i = 0, running = 0, wasReady = false;
    var draw = function () {
      var a = document.activeElement, typing = a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');
      if ((st.view === 'home' || st.view === 'minutes' || st.view === 'customers') && !typing && !$('.fps-modal-bg')) render();
    };
    var waitTimer = null;
    var next = function () {
      if (!mounted) { warming = false; return; }
      // さわった直後・お客様や議事録を開いている間は、裏の読み込みを待たせる（押した操作を先に通す）
      var busyView = (st.view === 'customer' || st.view === 'minute') && Date.now() - lastTouch < 15000;
      if (i < list.length && (Date.now() - lastTouch < 3500 || busyView || !!$('.fps-modal-bg'))) {
        if (!waitTimer) waitTimer = setTimeout(function () { waitTimer = null; next(); }, 1500);
        return;
      }
      while (running < 2 && i < list.length) {
        running++;
        loadMinutes(list[i++]).then(function () {
          running--; warmLoaded++;
          // 1件ごとに描き直すと並びが何度も入れ替わるので、「そろった時」と「全部終わった時」だけ描く
          if (!wasReady && recentReady()) { wasReady = true; draw(); }
          next();
        });
      }
      if (i >= list.length && running === 0 && !warmDone) { warming = false; warmDone = true; saveSnap(); draw(); }
    };
    next();
  }
  function onHash() { if (mounted) applyHash(); }
  function unmount() {
    if (!mounted) return;
    mounted = false; clearInterval(tick);
    window.removeEventListener('hashchange', onHash);
    window.removeEventListener('popstate', onPop);
    if (prevTitle) document.title = prevTitle;
    document.documentElement.classList.remove('fps-on');
    closeModalDom();
    if (root) { root.remove(); root = null; }
    if (/^#s\//.test(location.hash)) { try { history.replaceState(null, '', location.pathname + location.search); } catch (_) {} }
  }
  function dropSplash() { var sp = document.getElementById('fps-splash'); if (sp) sp.remove(); }
  function switchButton(show) {
    if (show) dropSplash();
    var b = document.getElementById('fps-switch');
    if (!show) { if (b) b.remove(); return; }
    if (b) return;
    b = document.createElement('button'); b.id = 'fps-switch'; b.type = 'button'; b.textContent = 'シンプルな画面にする';
    b.addEventListener('click', function () { setEnabled(true); });
    document.body.appendChild(b);
  }
  function setEnabled(on) {
    lsSet(LS_KEY, on ? '1' : '0');
    if (on) { switchButton(false); mount(); } else { unmount(); switchButton(true); setTimeout(function () { try { window.dispatchEvent(new Event('resize')); } catch (_) {} }, 60); }
  }
  function loggedIn() { return !!(fp().auth && fp().auth.currentUser && tenantId()); }

  // URL の ?simple=1 / ?simple=0
  try {
    var sp = new URL(location.href).searchParams.get('simple');
    if (sp === '1' || sp === '0') lsSet(LS_KEY, sp);
  } catch (_) {}

  var flagChecked = false;
  function boot() {
    if (!loggedIn()) { if (mounted) unmount(); switchButton(false); return; }
    var pref = lsGet(LS_KEY);
    if (pref === '0') { switchButton(true); return; }   // 本人が「前の画面」を選んだときだけ、前の画面のまま
    if (!mounted) mount();                               // それ以外は、新しい画面（ハカドル）を出す
  }
  // ログインした直後に前の画面が見えないよう、出るまではこまめに確かめる
  var fast = setInterval(function () { boot(); if (mounted) clearInterval(fast); }, 200);
  setTimeout(function () { clearInterval(fast); }, 60000);
  setInterval(boot, 1500);
  boot();

  window.FPSimple = { _sheet: { build: buildSheet, render: sheetRender, parse: parseReport, pdf: reportPdf, group: groupNext }, _op: { text: onePagerText, html: onePagerHtml, ensure: ensureOnePager, get: opGet, sig: opSig }, on: function () { setEnabled(true); }, off: function () { setEnabled(false); }, render: render, _api: api, _state: st };
})();
