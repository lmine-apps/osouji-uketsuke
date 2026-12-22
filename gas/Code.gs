/* おそうじ本舗 受付アプリ ― GAS側（スプレッドシートに紐づけて使う）
 * もう1つのファイル core.gs（= core.js と同じ内容）と一緒に貼ります（_全文.gs.txt は2つをつなげた貼り付け用）。
 * 単独のApps Scriptプロジェクトとして動かし、スプレッドシートは setup が作ります。
 *
 * スクリプトプロパティ（URLや鍵はここだけに置く。コードやシートには書かない）
 *   BEACON_<店舗ID>_<種類>   例: BEACON_INAZAWA_RECEIVED = https://autosns.jp/api/call-beacon/xxxx/
 *     お客様向けの種類: RECEIVED(受付完了) CANCELED(キャンセル) DONE(作業完了のお礼)
 *                       COUPON(クーポンが届いた) REMIND(メニューごとの○か月後のリマインド)
 *                       ※ DONE は作業終了の5分後、FOLLOWUP(その後いかがですか) は作業終了の1か月後に送る
 *     管理者向けの種類: ADMIN_NEW ADMIN_CANCEL ADMIN_CONFIRM ADMIN_COUPON ADMIN_REMIND
 *                       （個別に無ければ BEACON_<店舗ID>_ADMIN を使う）
 *     ※ 末尾は「/」まで。uid はこちらで足します。設定の無い種類は送らないだけでエラーにはなりません。
 *   FCM_SERVICE_ACCOUNT      Firebase のサービスアカウントJSON（プッシュ通知を使うときだけ）
 *   ADMIN_URL                管理アプリのURL（プッシュ通知を押したときに開く先）
 */
var TZ = 'Asia/Tokyo';

/* ---------- 入口 ---------- */
var VERSION = 'osouji-uketsuke v22';
function doGet(e) {
  if (e && e.parameter && e.parameter.check === 'read') return out_({ ok: true, data: checkRead_() });
  return out_({ ok: true, data: VERSION });
}
// まとめ読みと、1枚ずつ読む従来の方法で、中身が同じかを照合する（返すのは枚数・行数・かかった時間だけ。中身は返さない）
function checkRead_() {
  var id = prop_('SHEET_ID'), t0 = Date.now(), pre = batchRead_(id), t1 = Date.now();
  if (!pre) return { batch: false };
  var diff = [], rows = 0, shs = SpreadsheetApp.openById(id).getSheets();
  shs.forEach(function (sh) {
    var a = trimGrid_(sh.getDataRange().getDisplayValues()), b = trimGrid_((pre[sh.getName()] || {}).v || []);
    rows += a.length;
    if (JSON.stringify(a) !== JSON.stringify(b)) diff.push(sh.getName());
  });
  return { batch: true, sheets: shs.length, rows: rows, diff: diff, batchMs: t1 - t0, oldMs: Date.now() - t1 };
}
function trimGrid_(v) { // 行末・末尾の空を落としてそろえる
  var out = v.map(function (r) { r = r.map(function (c) { return c == null ? '' : String(c); }); while (r.length && r[r.length - 1] === '') r.pop(); return r; });
  while (out.length && !out[out.length - 1].length) out.pop();
  return out;
}
// 全シートの表示値を1回の通信でまとめて読む（Sheets サービスが無い・失敗したときは null ＝ 従来どおり1枚ずつ読む）
function batchRead_(id) {
  if (typeof Sheets === 'undefined') return null;
  try {
    var r = Sheets.Spreadsheets.get(id, { fields: 'sheets(properties(title,sheetId),data(rowData(values(formattedValue))))' }), out = {};
    (r.sheets || []).forEach(function (s) {
      var rows = ((s.data && s.data[0] && s.data[0].rowData) || []).map(function (rd) {
        return (rd.values || []).map(function (c) { return c.formattedValue == null ? '' : String(c.formattedValue); });
      });
      out[s.properties.title] = { gid: s.properties.sheetId, v: rows };
    });
    return out;
  } catch (err) { console.error('まとめ読みに失敗（1枚ずつ読みます）: ' + err); return null; }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var req = JSON.parse(e.postData.contents);
    lock.waitLock(25000);
    // お客様の操作は、その店舗のシートだけ読めば足りる（管理の操作は全店舗を読む）
    var env = makeEnv_(/^admin/.test(String(req.action || '')) ? '' : String(req.store || ''));
    var data = Core.handle(req, env);
    // 操作のあとの「読み直し」を同じ通信で返す（通信が1回で済み、シートも読み直さない）
    if (req.also === 'init' || req.also === 'adminData') {
      var r2 = {}; Object.keys(req).forEach(function (k) { r2[k] = req[k]; });
      r2.action = req.also; delete r2.also; delete r2.gift; if (req.alsoStore) r2.store = String(req.alsoStore);
      data = { result: data, also: Core.handle(r2, env) };
    }
    SpreadsheetApp.flush();
    lock.releaseLock();
    env.flushNotices(); // 通知はシートの書き込みが終わってから
    return out_({ ok: true, data: data });
  } catch (err) {
    try { lock.releaseLock(); } catch (x) {}
    if (!err.user) console.error(err && err.stack || err);
    return out_({ ok: false, error: err.user ? err.message : 'うまく処理できませんでした。時間をおいてもう一度お試しください。' });
  }
}
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ---------- 毎日のリマインド（installTrigger で毎朝10時台に動く） ---------- */
function dailyReminders() {
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  var env = makeEnv_(), n = Core.runReminders(env);
  SpreadsheetApp.flush(); lock.releaseLock();
  env.flushNotices();
  console.log('リマインド送信: ' + n + '件');
}

/* ---------- 環境（シートの読み書きと通知） ---------- */
function makeEnv_(scope) {
  var notices = [], db = sheetDb_(scope);
  return {
    db: db,
    sheetUrl: function (store) { return db.url(store); },
    now: function () { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'); },
    today: function () { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); },
    id: function (p) { return p + Utilities.formatDate(new Date(), TZ, 'yyMMdd') + '-' + Utilities.getUuid().slice(0, 6); },
    customer: function (store, uid, kind, opt) { notices.push({ to: 'customer', store: store, uid: uid, kind: kind, delayMin: opt && opt.delayMin, orderId: opt && opt.orderId }); },
    admins: function (store, kind, title, body) {
      Core.adminTargets(db, store, kind).forEach(function (t) {
        if (t.lineUid) notices.push({ to: 'adminLine', store: t.lineStore, uid: t.lineUid, kind: kind });
        t.pushTokens.forEach(function (tk) { notices.push({ to: 'push', adminId: t.id, token: tk, title: title, body: body }); });
      });
    },
    flushNotices: function () {
      notices.forEach(function (n) {
        try {
          if (n.to === 'customer' && n.delayMin) queueDelayed_(n);
          else if (n.to === 'customer') beacon_(n.store, n.kind.toUpperCase(), n.uid);
          else if (n.to === 'adminLine') beacon_(n.store, 'ADMIN_' + n.kind.toUpperCase(), n.uid, 'ADMIN');
          else if (n.to === 'push') push_(n);
        } catch (err) { console.error('通知の失敗', n.to, n.kind || '', String(err)); }
      });
    }
  };
}

/* ---------- 少し待ってから送る通知（作業終了の5分後のお礼など） ----------
 * 待ちの一覧はスクリプトプロパティ DELAY_QUEUE に置き、1回きりのトリガーで delayedNotices を動かす。
 * 送る直前に、受付がまだ「作業完了」かを見る（その間に「終了を取り消す」を押していたら送らない）。 */
function queueDelayed_(n) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var p = PropertiesService.getScriptProperties(), q = JSON.parse(p.getProperty('DELAY_QUEUE') || '[]');
    ScriptApp.newTrigger('delayedNotices').timeBased().after(n.delayMin * 60000).create();
    q.push({ s: n.store, u: n.uid, k: n.kind, o: n.orderId || '', at: Date.now() + n.delayMin * 60000 });
    p.setProperty('DELAY_QUEUE', JSON.stringify(q));
  } catch (err) { // 予約できないときは、待たずにすぐ送る（送らないよりよい）
    console.error('予約送信の失敗（すぐ送ります）', String(err));
    beacon_(n.store, n.kind.toUpperCase(), n.uid);
  } finally { lock.releaseLock(); }
}
function delayedNotices() {
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  var due = [], rest = [];
  try {
    var p = PropertiesService.getScriptProperties(), now = Date.now();
    JSON.parse(p.getProperty('DELAY_QUEUE') || '[]').forEach(function (x) { (x.at <= now + 30000 ? due : rest).push(x); });
    p.setProperty('DELAY_QUEUE', JSON.stringify(rest));
    ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'delayedNotices') ScriptApp.deleteTrigger(t); });
    if (rest.length) { // まだ時間の来ていない分は、いちばん早いものに合わせてもう一度予約する
      var next = rest.reduce(function (m, x) { return Math.min(m, x.at); }, Infinity);
      ScriptApp.newTrigger('delayedNotices').timeBased().after(Math.max(60000, next - now)).create();
    }
  } finally { lock.releaseLock(); }
  if (!due.length) return;
  var orders = {}; sheetDb_().all('受付').forEach(function (o) { orders[o.id] = o; });
  due.forEach(function (x) {
    try {
      if (x.o && (!orders[x.o] || orders[x.o]['状態'] !== Core.ST.DONE)) return; // 取り消されていたら送らない
      beacon_(x.s, String(x.k).toUpperCase(), x.u);
    } catch (err) { console.error('予約送信の失敗', x.k, String(err)); }
  });
  console.log('予約送信: ' + due.length + '件');
}

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }

// プロラインの実行URL（call-beacon）を叩く
// 注意: プロライン側の各ステップは「連続送信の間隔」を0分にしておくこと（そうしないと2回目以降が黙って届かない）
function beacon_(store, kind, uid, fallbackKind) {
  var S = String(store).toUpperCase();
  var base = prop_('BEACON_' + S + '_' + kind) || (fallbackKind ? prop_('BEACON_' + S + '_' + fallbackKind) : '');
  if (!base || !uid) return;
  var res = UrlFetchApp.fetch(base.replace(/\/+$/, '') + '/' + encodeURIComponent(uid), { muteHttpExceptions: true });
  if (res.getResponseCode() >= 300) console.error('beacon ' + kind + ' → ' + res.getResponseCode());
}

/* ---------- プッシュ通知（Firebase FCM） ---------- */
function fcmAccessToken_(sa) {
  var cache = CacheService.getScriptCache(), hit = cache.get('fcm_token');
  if (hit) return hit;
  var b64 = function (o) { return Utilities.base64EncodeWebSafe(JSON.stringify(o)).replace(/=+$/, ''); };
  var now = Math.floor(Date.now() / 1000);
  var head = b64({ alg: 'RS256', typ: 'JWT' });
  var claim = b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  var sig = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(head + '.' + claim, sa.private_key)).replace(/=+$/, '');
  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', { method: 'post', muteHttpExceptions: true,
    payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: head + '.' + claim + '.' + sig } });
  var tok = JSON.parse(res.getContentText()).access_token;
  if (!tok) throw new Error('FCMの認証に失敗: ' + res.getResponseCode());
  cache.put('fcm_token', tok, 3000);
  return tok;
}
function push_(n) {
  var raw = prop_('FCM_SERVICE_ACCOUNT'); if (!raw) return;
  var sa = JSON.parse(raw), link = prop_('ADMIN_URL');
  var msg = { message: { token: n.token, webpush: { notification: { title: n.title, body: n.body, icon: link ? link.replace(/[^\/]*$/, '') + 'icon-192.png' : undefined } } } };
  if (link) msg.message.webpush.fcm_options = { link: link };
  var res = UrlFetchApp.fetch('https://fcm.googleapis.com/v1/projects/' + sa.project_id + '/messages:send', { method: 'post', contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + fcmAccessToken_(sa) }, payload: JSON.stringify(msg), muteHttpExceptions: true });
  var code = res.getResponseCode();
  if (code === 404 || code === 400) removeToken_(n.adminId, n.token); // もう使えない端末は名簿から外す
  else if (code >= 300) console.error('push → ' + code + ' ' + res.getContentText().slice(0, 200));
}
function removeToken_(adminId, token) {
  var db = sheetDb_(), ad = db.all('管理者').filter(function (a) { return a.id === adminId; })[0]; if (!ad) return;
  var list = []; try { list = JSON.parse(ad['プッシュ端末'] || '[]'); } catch (e) {}
  db.set('管理者', adminId, { 'プッシュ端末': JSON.stringify(list.filter(function (t) { return t !== token; })) });
}

/* ---------- シートをデータベースとして扱う ----------
 * すべて「書式なしテキスト」で読み書きする（電話番号の先頭0が消える・日付がずれる事故を避けるため） */
// 受付データのスプレッドシート。場所（ID）は setup が作ったときにスクリプトプロパティ SHEET_ID へ覚える
function ss_() {
  var id = prop_('SHEET_ID'); if (!id) throw new Error('スプレッドシートがまだありません。setup を実行してください。');
  return SpreadsheetApp.openById(id);
}
// お客様ごとのデータは店舗別のシートに分ける（例:「大垣墨俣店｜受付」「稲沢店｜受付」）。
// 店舗・メニュー・オプション・管理者は共通で1枚。
var SPLIT_ = ['顧客', '受付', 'クーポン', 'クーポン企画', 'リマインド', 'お知らせ', '友だち追加URL', '通知先'];
function sheetDb_(scope) {
  var sid = prop_('SHEET_ID'); if (!sid) throw new Error('スプレッドシートがまだありません。setup を実行してください。');
  var pre = batchRead_(sid); // 全シートを1回でまとめて読む（読めなければ null）
  var ssObj = null, cache = {}, stores = null, byName = null;
  // スプシ本体は、書くとき・まとめ読みが使えないときにだけ開く（開くだけで時間がかかるため）
  var ss = { get: function () { return ssObj || (ssObj = SpreadsheetApp.openById(sid)); } };
  ['insertSheet', 'getNumSheets', 'deleteSheet', 'getSheets'].forEach(function (k) { ss[k] = function () { var o = ss.get(); return o[k].apply(o, arguments); }; });
  function sheet(name) { // シートの一覧は1回だけ取る
    if (pre && !Object.prototype.hasOwnProperty.call(pre, name)) return null; // 無いと分かっているシートのために開かない
    if (!byName) { byName = {}; ss.getSheets().forEach(function (x) { byName[x.getName()] = x; }); }
    return byName[name] || null;
  }
  function parse(v, getSh) {
    var shObj = null, p = { head: (v[0] || []).slice(), rows: [] };
    Object.defineProperty(p, 'sh', { get: function () { return shObj || (shObj = getSh()); } }); // シート本体は書くときにだけ取りにいく
    for (var i = 1; i < v.length; i++) {
      if (!v[i] || !v[i][0]) continue;
      var o = { _row: i + 1 }; p.head.forEach(function (h, c) { if (h) o[h] = v[i][c] == null ? '' : v[i][c]; });
      Object.defineProperty(o, '_p', { value: p, enumerable: false }); // どのシートの行かを覚える（返す値には出さない）
      p.rows.push(o);
    }
    return p;
  }
  function read(sh) { return parse(sh.getDataRange().getDisplayValues(), function () { return sh; }); } // 1枚を1回の呼び出しで読む
  function readName(name) { // まとめ読みの中にあればそれを使う。無ければ1枚読む。シートが無ければ null
    if (pre && pre[name] && pre[name].v) return parse(pre[name].v, function () { return sheet(name); });
    var sh = sheet(name); return sh ? read(sh) : null;
  }
  function makeTab(name, t) {
    var sh = ss.insertSheet(name, ss.getNumSheets()), head = Core.TABLES[t];
    if (byName) byName[name] = sh;
    if (pre) pre[name] = { gid: sh.getSheetId(), v: null };
    sh.getRange(1, 1, sh.getMaxRows(), Math.max(sh.getMaxColumns(), head.length)).setNumberFormat('@');
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#BBDCF9');
    sh.setFrozenRows(1);
    return sh;
  }
  function appendRow(p, o) {
    var row = p.sh.getLastRow() + 1;
    var vals = p.head.map(function (h) { return o[h] == null ? '' : String(o[h]); });
    p.sh.getRange(row, 1, 1, vals.length).setNumberFormat('@').setValues([vals]);
    var copy = { _row: row }; p.head.forEach(function (h, c) { if (h) copy[h] = vals[c]; });
    Object.defineProperty(copy, '_p', { value: p, enumerable: false });
    p.rows.push(copy);
    return copy;
  }
  function storeList() {
    if (!stores) stores = load('店舗').rows.map(function (s) { return { id: s.id, label: String(s['店舗名'] || '').replace(/^おそうじ本舗[\s　]*/, '') || s.id }; });
    return stores;
  }
  function load(t) {
    if (cache[t]) return cache[t];
    if (SPLIT_.indexOf(t) < 0) {
      var one = readName(t); if (!one) throw new Error('シート「' + t + '」がありません。setup を実行してください。');
      return (cache[t] = { split: false, parts: { '': one }, rows: one.rows });
    }
    var parts = {}, list = storeList();
    // 店舗が決まっている操作では、その店舗のシートだけ読む（クーポン企画は、別店舗のURLを見分けるため全店舗）
    var only = scope && t !== 'クーポン企画' && list.some(function (s) { return s.id === scope; });
    if (only) list = list.filter(function (s) { return s.id === scope; });
    list.forEach(function (s) {
      var name = s.label + '｜' + t, got = readName(name), made = !got;
      parts[s.id] = got || read(makeTab(name, t));
      if (made && t === '友だち追加URL') Core.linkSeed(s.id).forEach(function (r) { appendRow(parts[s.id], r); }); // 作るときに1回だけ最初の中身を入れる
    });
    var old = only ? null : sheet(t);
    if (old) { // 以前は1枚にまとめていた。残っていれば店舗ごとのシートへ移す
      var left = 0;
      read(old).rows.forEach(function (r) { var p = parts[r['店舗']]; if (p) appendRow(p, r); else left++; });
      if (left) old.setName(t + '（旧）'); else ss.deleteSheet(old);
      delete byName[t];
    }
    var rows = []; list.forEach(function (s) { rows = rows.concat(parts[s.id].rows); });
    return (cache[t] = { split: true, parts: parts, rows: rows });
  }
  return {
    // 管理アプリの「スプシ」ボタンの行き先（その店舗の受付シートを直接ひらく）
    url: function (storeId) {
      var s = storeList().filter(function (x) { return x.id === storeId; })[0], nm = s && s.label + '｜受付', gid = null;
      if (nm && pre && pre[nm]) gid = pre[nm].gid; else { var sh = nm && sheet(nm); if (sh) gid = sh.getSheetId(); }
      return 'https://docs.google.com/spreadsheets/d/' + sid + '/edit' + (gid == null ? '' : '#gid=' + gid);
    },
    all: function (t) { return load(t).rows; },
    add: function (t, o) {
      var d = load(t), p = d.parts[d.split ? o['店舗'] : ''];
      if (!p) throw new Error('店舗「' + o['店舗'] + '」のシートがありません。');
      (Core.TABLES[t] || []).forEach(function (k) { // あとから増えた列は、見出しを足してから書く
        if (p.head.indexOf(k) >= 0 || o[k] == null || o[k] === '') return;
        p.head.push(k); p.sh.getRange(1, p.head.length).setNumberFormat('@').setValue(k).setFontWeight('bold').setBackground('#BBDCF9');
      });
      var copy = appendRow(p, o);
      if (d.split) d.rows.push(copy);
    },
    del: function (t, id) { // 行ごと消す（下の行は1つ上へ詰まる）
      var d = load(t), r = d.rows.filter(function (x) { return x.id === id; })[0]; if (!r) return;
      var p = r._p, n = r._row; p.sh.deleteRow(n);
      p.rows.splice(p.rows.indexOf(r), 1); if (d.rows !== p.rows) d.rows.splice(d.rows.indexOf(r), 1);
      p.rows.forEach(function (x) { if (x._row > n) x._row--; });
    },
    set: function (t, id, patch) {
      var d = load(t), r = d.rows.filter(function (x) { return x.id === id; })[0]; if (!r) return;
      var p = r._p;
      Object.keys(patch).forEach(function (k) {
        var c = p.head.indexOf(k);
        if (c < 0) { // あとから増えた列は、見出しを足してから書く
          if (!Core.TABLES[t] || Core.TABLES[t].indexOf(k) < 0) return;
          c = p.head.length; p.head.push(k);
          p.sh.getRange(1, c + 1).setNumberFormat('@').setValue(k).setFontWeight('bold').setBackground('#BBDCF9');
        }
        var val = patch[k] == null ? '' : String(patch[k]);
        p.sh.getRange(r._row, c + 1).setNumberFormat('@').setValue(val); r[k] = val;
      });
    }
  };
}

/* ---------- 最初に1回だけ手で実行する ---------- */
function setup() {
  var ss;
  if (prop_('SHEET_ID')) ss = ss_();
  else { // 初回はスプレッドシートを新しく作る
    ss = SpreadsheetApp.create('おそうじ本舗 受付データ（大垣墨俣店・稲沢店）');
    ss.setSpreadsheetTimeZone(TZ);
    PropertiesService.getScriptProperties().setProperty('SHEET_ID', ss.getId());
  }
  var fresh = !ss.getSheetByName('店舗');
  Object.keys(Core.TABLES).forEach(function (t) {
    if (SPLIT_.indexOf(t) >= 0) return; // 店舗ごとのシートは、あとで sheetDb_ が作る
    var sh = ss.getSheetByName(t) || ss.insertSheet(t), head = Core.TABLES[t];
    sh.getRange(1, 1, sh.getMaxRows(), Math.max(sh.getMaxColumns(), head.length)).setNumberFormat('@');
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#BBDCF9');
    sh.setFrozenRows(1);
  });
  if (fresh) {
    var pass = String(Math.floor(100000 + Math.random() * 900000)); // 管理アプリのパスコード（管理者シートで変えられる）
    Core.seed(sheetDb_(), pass);
  }
  var db = sheetDb_(); SPLIT_.forEach(function (t) { db.all(t); }); // 店舗ごとのシートを用意（古い1枚のシートがあれば中身を移す）
  var first = ss.getSheetByName('シート1'); if (first && ss.getSheets().length > 1) ss.deleteSheet(first);
  console.log('シートを用意しました: ' + ss.getUrl() + '　パスコードは「管理者」シートにあります。');
}
function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'dailyReminders') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('dailyReminders').timeBased().everyDays(1).atHour(10).inTimezone(TZ).create();
}
// 外部への接続の許可を通すための確認用（初回に手で1回実行して「許可」を押す）
function testFetch() { console.log(UrlFetchApp.fetch('https://www.google.com/generate_204', { muteHttpExceptions: true }).getResponseCode()); }
