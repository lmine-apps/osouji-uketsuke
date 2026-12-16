/* 両アプリ共通：通信・試作モード・小さな部品 */
var $ = function (s, el) { return (el || document).querySelector(s); };
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function yen(n) { return '¥' + Number(n || 0).toLocaleString('ja-JP'); }
function jdate(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}/.test(ymd || '')) return ymd || '';
  var p = ymd.slice(0, 10).split('-').map(Number), d = new Date(p[0], p[1] - 1, p[2]);
  return p[1] + '月' + p[2] + '日(' + '日月火水木金土'[d.getDay()] + ')';
}
function toast(msg, kind) {
  var box = $('#toasts'); if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
  var t = document.createElement('div'); t.className = 'toast ' + (kind || ''); t.textContent = msg; box.appendChild(t);
  setTimeout(function () { t.remove(); }, kind === 'mock' ? 6000 : 3500);
}
// 確認の小窓。OKなら true
function ask(title, bodyHtml, okLabel, danger, okOnly, cancelLabel) {
  return new Promise(function (res) {
    var w = document.createElement('div'); w.className = 'modal';
    w.innerHTML = '<div class="modal-card"><h3>' + esc(title) + '</h3><div class="modal-body">' + (bodyHtml || '') + '</div>' +
      '<div class="row">' + (okOnly ? '' : '<button class="btn ghost" data-x="0">' + esc(cancelLabel || 'やめる') + '</button>') + '<button class="btn ' + (danger ? 'red' : 'primary') + '" data-x="1">' + esc(okLabel || 'OK') + '</button></div></div>';
    w.addEventListener('click', function (e) { var x = e.target.getAttribute('data-x'); if (x == null && e.target !== w) return; w.remove(); res(x === '1'); });
    document.body.appendChild(w);
  });
}

/* ---------- 通信 ---------- */
/* 通信中の表示：0.3秒より長くかかるときだけ、画面の上に動くバーと「通信中」の札を出す */
var busyN_ = 0, busyT_ = null;
function busy_(on) {
  busyN_ += on ? 1 : -1; if (busyN_ < 0) busyN_ = 0;
  var el = document.getElementById('busy');
  if (!el) { el = document.createElement('div'); el.id = 'busy'; el.className = 'busy'; el.innerHTML = '<div class="busybar"></div><div class="busypill"><span class="minisponge">🧽</span>通信中<span class="dots"><i>.</i><i>.</i><i>.</i></span></div>'; document.body.appendChild(el); }
  clearTimeout(busyT_);
  if (busyN_ > 0) busyT_ = setTimeout(function () { el.classList.add('on'); }, 300);
  else el.classList.remove('on');
}
async function api(action, data) {
  busy_(true);
  try { return await api_(action, data); } finally { busy_(false); }
}
async function api_(action, data) {
  var req = Object.assign({ action: action }, data || {});
  if (!APP_CONFIG.GAS_URL) { // 試作モードでも本番と同じ形（操作＋読み直し）で返す
    if (!req.also) return Mock.call(req);
    var one = Object.assign({}, req), two = Object.assign({}, req, { action: req.also });
    delete one.also; delete two.also; delete two.gift; if (req.alsoStore) two.store = req.alsoStore;
    var res = await Mock.call(one); return { result: res, also: await Mock.call(two) };
  }
  // text/plain で送る（GASは事前確認の通信に答えられないため）
  var r = await fetch(APP_CONFIG.GAS_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(req) });
  var j = await r.json();
  if (!j.ok) throw new Error(j.error || 'エラーが起きました');
  return j.data;
}

/* ---------- 試作モード：スプシの代わりにこのブラウザの保存領域を使う ---------- */
var Mock = (function () {
  var KEY = 'osouji_mock_db_v14', PASS = '0000';
  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch (e) { return null; } }
  function makeDb(data) {
    return {
      all: function (t) { return data[t] || (data[t] = []); },
      add: function (t, o) { (data[t] || (data[t] = [])).push(Object.assign({}, o)); },
      del: function (t, id) { data[t] = (data[t] || []).filter(function (x) { return x.id !== id; }); },
      set: function (t, id, patch) { var r = (data[t] || []).filter(function (x) { return x.id === id; })[0]; if (r) Object.assign(r, patch); }
    };
  }
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); }
  var CUST = { received: '受付完了', confirmed: '日程確定', canceled: 'キャンセル', done: '作業完了のお礼', coupon: 'クーポンのお知らせ', remind: 'リマインド', followup: '作業後のおうかがい（1か月後）' };
  function env(data) {
    var db = makeDb(data);
    return {
      db: db,
      now: function () { var d = new Date(); return ymd(d) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()); },
      today: function () { return ymd(new Date()); },
      id: function (p) { return p + ymd(new Date()).slice(2).replace(/-/g, '') + '-' + Math.random().toString(16).slice(2, 8); },
      customer: function (store, uid, kind, opt) { toast('（試作）お客様のLINEへ：' + (CUST[kind] || kind) + (opt && opt.delayMin ? '（' + opt.delayMin + '分後に送信）' : ''), 'mock'); },
      admins: function (store, kind, title, body) { var to = Core.adminTargets(db, store, kind).filter(function (t) { return t.lineUid || t.pushTokens.length; }).length; toast('（試作）管理者へ通知（LINE/プッシュの宛先 ' + to + '人）：' + title + ' ' + body, 'mock'); }
    };
  }
  function open() { var data = load(); if (!data) { data = {}; Core.seed(makeDb(data), PASS); } return data; }
  return {
    PASS: PASS,
    call: function (req) {
      return new Promise(function (res, rej) {
        setTimeout(function () {
          try { var data = open(), out = Core.handle(req, env(data)); localStorage.setItem(KEY, JSON.stringify(data)); res(JSON.parse(JSON.stringify(out))); }
          catch (e) { rej(e.user ? e : new Error('エラー: ' + e.message)); }
        }, 150);
      });
    },
    runReminders: function () { var data = open(), n = Core.runReminders(env(data)); localStorage.setItem(KEY, JSON.stringify(data)); return n; },
    // 試作用：待機中のリマインドの予定日を今日にして、すぐ送れるようにする
    dueNow: function () { var data = open(), e = env(data); (data['リマインド'] || []).forEach(function (r) { if (r['状態'] === '待機') r['予定日'] = e.today(); }); localStorage.setItem(KEY, JSON.stringify(data)); },
    reset: function () { localStorage.removeItem(KEY); }
  };
})();
// お客様アプリの見出し。本部の公式ページと間違われないよう「◯◯店 専用受付ページ」と出す
function pageName(n) { return (n ? n + ' ' : '') + '専用受付ページ'; }
