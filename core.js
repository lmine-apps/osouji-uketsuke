/* 受付アプリの中身（共通ロジック）
 * このファイルは ブラウザの試作モード と GAS の両方でそのまま動きます。
 * GAS へは gas/core.gs として同じ内容を貼ります（中身を変えたら両方そろえる）。
 * データの読み書きは env.db、通知は env.customer / env.admins に任せています。 */
var Core = (function () {
  // 受注確定＝日時を入れずに「受注した」印だけ付ける（日程は別のノートなどで管理する店むけ）。未受注＝話したが受注にならなかった
  var ST = { NEW: '仮受付', CALLED: '受注確定', FIX: '日程確定', DONE: '作業完了', LOST: '未受注', CANCEL: 'キャンセル' };
  var CUST_ST = { '受注確定': '受付確定', '未受注': '終了' }; // お客様の画面での見せ方
  var PARKING = ['敷地内にあり', '近隣コインパーキング', 'なし'];
  var DONE_DELAY_MIN = 5;  // 作業終了のお礼（感想のお願い）は、ボタンを押した5分後に送る
  var FOLLOWUP_MONTHS = 1; // 「その後いかがですか」は、作業終了の1か月後に送る
  var KINDS = { new: '新規受付', inquiry: 'お問い合わせ', cancel: 'キャンセル', coupon: 'クーポン使用' }; // 管理者へ知らせるできごと

  var TABLES = {
    '店舗': ['id', '店舗名', '電話', '案内文', 'クーポン期限お知らせ日数', '料金注意書き表示', '料金注意書き', 'LINE URL', '営業時間'],
    'メニュー': ['id', '店舗', 'カテゴリ', 'メニュー名', '料金', 'キャンペーン料金', 'キャンペーン終了日', '単位', '説明', '自由入力', 'リマインド月数', '表示順', '公開'],
    'オプション': ['id', 'メニューID', 'オプション名', '料金', '説明', '表示順', '公開'],
    '顧客': ['id', '店舗', 'uid', 'LINE名', '氏名', '電話', '住所', '初回日時', '最終アクセス'],
    '受付': ['id', '店舗', 'uid', 'LINE名', '氏名', '電話', '住所', '作業住所', '駐車場', 'メニュー', 'メニューID', '見積合計',
      '希望曜日', '希望時間帯', 'メモ', '状態', '作業日', '作業時間', '完了日時',
      '使用クーポン', '割引額', '受付日時', '店メモ', '注文内容', '内容表示'], // 店メモ＝店側だけのメモ（お客様には見せない）／注文内容＝選んだメニュー・台数・オプション（「前回と同じ内容」用）
    'クーポン': ['id', '店舗', 'uid', 'クーポン名', '割引額', '有効期限', '状態', '使用日時', '使用者', '受付ID', '発行日時', '企画ID', '画像'],
    'クーポン企画': ['id', '店舗', 'クーポン名', '割引額', '有効期限', '受取期限', '上限数', '案内文', '状態', '作成日時', '有効月数', '画像'], // 有効月数＝受け取った日から◯か月（入っていれば有効期限より優先）／画像＝Googleドライブの画像
    'リマインド': ['id', '店舗', 'uid', '受付ID', 'メニュー名', '予定日', '状態', '送信日時', '種類'], // 種類: 空＝メニューごとのリマインド / followup＝作業1か月後の「その後いかがですか」
    '管理者': ['id', '名前', 'パスコード', '店舗', 'LINEuid', 'プッシュ端末', '通知設定'],
    'お知らせ': ['id', '店舗', '種類', 'タイトル', '内容', '日時'],
    '友だち追加URL': ['id', '店舗', '名前', 'URL', 'メモ', '表示順', '表示'],
    '通知先': ['id', '店舗', '名前', 'uid', 'メモ'] // 管理者むけLINE通知を受け取る人（何人でも）。名前はだれのuidか分かるようにするためのもの
  };
  // 友だち追加URLの最初の中身（シートを作るときに1回だけ入る。あとは管理アプリかスプシで直す）
  var LINKS0 = {
    ogaki: [['DM入口', 'https://cvs51pl6.autosns.app/addfriend/s/s4Z0HtO7Nd/@139fjqhn'],
      ['通常入口（キャンペーンなし）', 'https://cvs51pl6.autosns.app/line']]
  };
  function linkSeed(sid) {
    return (LINKS0[sid] || []).map(function (x, i) { return { id: 'L-' + sid + '-' + (i + 1), '店舗': sid, '名前': x[0], 'URL': x[1], 'メモ': '', '表示順': String((i + 1) * 10), '表示': '○' }; });
  }

  function err(m) { var e = new Error(m); e.user = true; throw e; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function num(v) { var n = Number(String(v == null ? '' : v).replace(/[^\d.\-]/g, '')); return isNaN(n) ? 0 : n; }
  function str(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 200); }
  function isYmd(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s); }
  // Googleドライブの共有URLを、ページに表示できる画像のURLに直す（空なら空。ドライブ以外は受け付けない）
  function driveImage(v) {
    var s = str(v, 400); if (!s) return '';
    var m = /^https:\/\/(?:drive|docs)\.google\.com\/.*?(?:\/d\/|[?&]id=)([\w-]{20,})/.exec(s);
    if (!m) err('画像は、Googleドライブの共有URLを入れてください。');
    return 'https://drive.google.com/thumbnail?id=' + m[1] + '&sz=w1000';
  }
  function json(s, d) { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } }
  // 管理者の「LINEuid」列：スプシで直せるように「ogaki:xxxx,inazawa:yyyy」の形で持つ（以前の {"ogaki":"xxxx"} も読める）
  function lineMap(ad) {
    var raw = String(ad['LINEuid'] || '').trim(), out = {};
    if (raw.charAt(0) === '{') { var j = json(raw, {}); Object.keys(j).forEach(function (k) { if (j[k]) out[k] = String(j[k]); }); return out; }
    raw.split(/[,\n、]/).forEach(function (p) { var m = /^\s*([\w\-]+)\s*[:：]\s*([\w\-]{6,80})\s*$/.exec(p); if (m) out[m[1]] = m[2]; });
    return out;
  }
  function lineText(m) { return Object.keys(m).filter(function (k) { return m[k]; }).map(function (k) { return k + ':' + m[k]; }).join(','); }

  // 月を足す（1/31 の 1か月後は 2/28 にそろえる）
  function addMonths(ymd, n) {
    var p = ymd.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1 + n, 1));
    var last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(Math.min(p[2], last));
  }

  function one(db, t, id) { var r = db.all(t).filter(function (x) { return x.id === id; }); return r[0] || null; }
  function getStore(db, id) { var s = one(db, '店舗', str(id, 40)); if (!s) err('店舗が見つかりません。LINEのメニューから開き直してください。'); return s; }
  function menusOf(db, storeId) {
    return db.all('メニュー').filter(function (m) { return m['公開'] !== '×' && (!m['店舗'] || m['店舗'] === storeId); })
      .sort(function (a, b) { return num(a['表示順']) - num(b['表示順']); });
  }
  function optionsOf(db) {
    return db.all('オプション').filter(function (o) { return o['公開'] !== '×'; })
      .sort(function (a, b) { return num(a['表示順']) - num(b['表示順']); });
  }
  // 通知設定は「店舗ごと × できごと × LINE／プッシュ」。入っていない項目は「受け取る」
  function prefsOf(ad, sids) {
    var raw = json(ad['通知設定'], null) || {}, out = { stores: {} };
    sids.forEach(function (sid) {
      var src = (raw.stores && raw.stores[sid]) || raw, o = { line: {}, push: {} };
      ['line', 'push'].forEach(function (ch) { Object.keys(KINDS).forEach(function (k) { var v = src[ch] && src[ch][k]; o[ch][k] = v === undefined ? true : !!v; }); });
      out.stores[sid] = o;
    });
    return out;
  }
  function adminStoreIds(db, ad) { return db.all('店舗').map(function (x) { return x.id; }).filter(function (id) { return !ad['店舗'] || ad['店舗'].split(',').indexOf(id) >= 0; }); }
  // 管理者へのお知らせ：一覧に残してから、LINE／プッシュで知らせる
  function note(db, env, sid, kind, title, body) {
    db.add('お知らせ', { id: env.id('N'), '店舗': sid, '種類': kind, 'タイトル': title, '内容': body, '日時': env.now() });
    env.admins(sid, kind, title, body);
  }
  function couponUsable(c, today) { return c['状態'] === '未使用' && (!c['有効期限'] || c['有効期限'] >= today); }

  var NOTICE = '表示は通常料金です。キャンペーン適用後の金額は、お電話でご案内します。';
  function noticeOf(store) { return store['料金注意書き表示'] === '×' ? '' : (store['料金注意書き'] || NOTICE); }
  // キャンペーン料金が入っていて、終了日をすぎていなければそちらを使う
  function campOn(m, today) { return m['キャンペーン料金'] !== '' && m['キャンペーン料金'] != null && num(m['キャンペーン料金']) < num(m['料金']) && (!m['キャンペーン終了日'] || m['キャンペーン終了日'] >= today); }
  function priceOf(m, today) { return campOn(m, today) ? num(m['キャンペーン料金']) : num(m['料金']); }
  function warnDaysOf(store) { var v = store['クーポン期限お知らせ日数']; return v === '' || v == null ? 7 : Math.max(0, Math.floor(num(v))); }

  // URLで配るクーポンを、そのお客様（uid）のものにする。1人1回だけ
  function claimGift(db, store, uid, token, env) {
    var g = one(db, 'クーポン企画', str(token, 60)), today = env.today();
    if (!g || g['店舗'] !== store.id) return { ok: false, msg: 'このクーポンは、こちらの店舗では受け取れません。' };
    var got = db.all('クーポン').filter(function (c) { return c['企画ID'] === g.id; });
    var mine = got.filter(function (c) { return c.uid === uid; })[0];
    if (mine) return { ok: false, already: true, msg: 'このクーポンは受け取り済みです。', name: g['クーポン名'], amount: num(g['割引額']) };
    var months = Math.floor(num(g['有効月数'])), exp = months > 0 ? addMonths(today, months) : g['有効期限'];
    if (g['状態'] !== '配布中') return { ok: false, msg: 'このクーポンの配布は終わりました。' };
    if (g['受取期限'] && g['受取期限'] < today) return { ok: false, msg: 'このクーポンは受け取りの期限をすぎています。' };
    if (exp && exp < today) return { ok: false, msg: 'このクーポンは有効期限をすぎています。' };
    if (num(g['上限数']) > 0 && got.length >= num(g['上限数'])) return { ok: false, msg: 'このクーポンは配布数に達しました。' };
    db.add('クーポン', { id: env.id('C'), '店舗': store.id, uid: uid, 'クーポン名': g['クーポン名'], '割引額': g['割引額'], '有効期限': exp,
      '状態': '未使用', '使用日時': '', '使用者': '', '受付ID': '', '発行日時': env.now(), '企画ID': g.id, '画像': g['画像'] || '' });
    return { ok: true, name: g['クーポン名'], amount: num(g['割引額']), expires: exp, image: g['画像'] || '' };
  }

  // 選んだメニュー（items: [{ id, qty, opts, text }]）から、表示用の文・ID・合計を作る。金額はここで計算する
  // needText: 自由入力のメニューで中身が空ならエラーにする（お客様の申込みのとき）
  function buildItems(all, ops, items, today, needText) {
    var lines = [], mids = [], picked = [], total = 0;
    (Array.isArray(items) ? items : []).slice(0, 30).forEach(function (it) {
      it = it || {};
      var m = all.filter(function (x) { return x.id === String(it.id); })[0];
      if (!m || mids.indexOf(m.id) >= 0) return;
      var unit = m['単位'] || '', qty = unit ? Math.min(Math.max(Math.floor(num(it.qty)) || 1, 1), 20) : 1;
      var want = (Array.isArray(it.opts) ? it.opts : []).map(String);
      var po = ops.filter(function (o) { return o['メニューID'] === m.id && want.indexOf(o.id) >= 0; });
      // オプションは台数ぶん掛ける
      total += (priceOf(m, today) + po.reduce(function (s, o) { return s + num(o['料金']); }, 0)) * qty;
      var free = m['自由入力'] === '○' ? str(it.text, 200) : '';
      if (needText && m['自由入力'] === '○' && !free) err('「' + m['メニュー名'] + '」の内容をご入力ください。');
      lines.push(m['メニュー名'] + (free ? '（' + free + '）' : '') + (unit ? ' ×' + qty + unit : '') + (po.length ? '［' + po.map(function (o) { return o['オプション名']; }).join('・') + '］' : ''));
      mids.push(m.id);
      var pk = { id: m.id, qty: qty, opts: po.map(function (o) { return o.id; }) }; if (free) pk.text = free;
      picked.push(pk);
    });
    if (!lines.length) err('メニューを1つ以上お選びください。');
    return { lines: lines, mids: mids, picked: picked, total: total };
  }

  /* ---------- お客様 ---------- */
  function custOrder(o) {
    // 内容表示が「×」の受付は、お客様の画面にメニューの詳細と金額を出さない（受付後に内容が変わったが、直していないとき用）
    var hide = o['内容表示'] === '×' && !!o['メニューID'];
    return { id: o.id, menus: hide ? 'お申込み（内容は担当よりご案内）' : o['メニュー'], total: hide ? 0 : num(o['見積合計']), hide: hide, wishDays: o['希望曜日'],
      wishTime: o['希望時間帯'], memo: o['メモ'], status: CUST_ST[o['状態']] || o['状態'], date: o['作業日'], time: o['作業時間'],
      coupon: o['使用クーポン'], discount: num(o['割引額']), at: o['受付日時'] };
  }
  function custCoupon(c) { return { id: c.id, name: c['クーポン名'], amount: num(c['割引額']), expires: c['有効期限'], status: c['状態'], usedAt: c['使用日時'], image: c['画像'] || '' }; }

  function customer(req, env) {
    var db = env.db, a = req.action, store = getStore(db, req.store), uid = str(req.uid, 80);
    // LINEとつながっていない人にも見せてよい、店舗の表向きの情報（「LINEに戻る」ボタン用）
    if (a === 'storeInfo') return { name: store['店舗名'], lineUrl: store['LINE URL'] || '' };
    if (!/^[\w\-]{6,80}$/.test(uid)) err('LINEのメニューから開き直してください。');
    var cid = store.id + ':' + uid, cust = one(db, '顧客', cid), today = env.today(), now = env.now();
    var mine = function (t) { return db.all(t).filter(function (r) { return r['店舗'] === store.id && r['uid'] === uid; }); };

    if (a === 'init') {
      var lineName = str(req.name, 60);
      if (/^(\[\[.*\]\]|%%.*%%)$/.test(lineName)) lineName = ''; // 変数が置き換わらずに届いたときは捨てる
      if (!cust) {
        cust = { id: cid, '店舗': store.id, uid: uid, 'LINE名': lineName, '氏名': '', '電話': '', '住所': '', '初回日時': now, '最終アクセス': now };
        db.add('顧客', cust);
      } else {
        // 最終アクセスは日付が変わったときだけ書く（開くたびに書くと遅くなるため）
        var patch = {}; if (String(cust['最終アクセス'] || '').slice(0, 10) !== today) patch['最終アクセス'] = now;
        if (lineName && lineName !== cust['LINE名']) patch['LINE名'] = lineName;
        if (Object.keys(patch).length) { db.set('顧客', cid, patch); cust = one(db, '顧客', cid); }
      }
      var gift = req.gift ? claimGift(db, store, uid, req.gift, env) : null;
      return {
        today: today, gift: gift, parking: PARKING,
        store: { id: store.id, name: store['店舗名'], tel: store['電話'], note: store['案内文'], warnDays: warnDaysOf(store), priceNotice: noticeOf(store), lineUrl: store['LINE URL'] || '', hours: store['営業時間'] || '' },
        menus: (function () {
          var ops = optionsOf(db);
          return menusOf(db, store.id).map(function (m) {
            return { id: m.id, cat: m['カテゴリ'], name: m['メニュー名'], price: priceOf(m, today), base: num(m['料金']), camp: campOn(m, today), campUntil: campOn(m, today) ? (m['キャンペーン終了日'] || '') : '', unit: m['単位'] || '', desc: m['説明'] || '', free: m['自由入力'] === '○',
              opts: ops.filter(function (o) { return o['メニューID'] === m.id; }).map(function (o) { return { id: o.id, name: o['オプション名'], price: num(o['料金']), desc: o['説明'] || '' }; }) };
          });
        })(),
        me: { lineName: cust['LINE名'], name: cust['氏名'], tel: cust['電話'], addr: cust['住所'],
          parking: (function () { var last = mine('受付').filter(function (o) { return o['メニューID']; }).pop(); return last ? last['駐車場'] || '' : ''; })(), // 前回の申込で選んだ駐車場
          last: (function () { // 前回の申込で選んだ内容（「前回と同じ内容を選ぶ」ボタン用）。古い受付は台数・オプションの記録がないのでメニューだけ
            var last = mine('受付').filter(function (o) { return o['メニューID']; }).pop(); if (!last) return [];
            try { var j = JSON.parse(last['注文内容'] || ''); if (Array.isArray(j) && j.length) return j; } catch (e) {}
            return String(last['メニューID']).split(',').map(function (id) { return { id: id, qty: 1, opts: [] }; });
          })() },
        orders: mine('受付').map(custOrder).reverse(),
        coupons: mine('クーポン').map(custCoupon).reverse(),
        nexts: mine('リマインド').filter(function (r) { return r['状態'] === '待機' && !r['種類']; }).map(function (r) { return { menu: r['メニュー名'], date: r['予定日'] }; })
      };
    }
    if (!cust) err('最初の画面から開き直してください。');

    if (a === 'order') {
      // items: [{ id: メニューID, qty: 台数, opts: [オプションID] }]　金額はここで計算し直す（画面の数字は信用しない）
      var built = buildItems(menusOf(db, store.id), optionsOf(db), req.items, today, true);
      var lines = built.lines, mids = built.mids, picked = built.picked, total = built.total;
      var name = str(req.name, 60), tel = str(req.tel, 20), addr = str(req.addr, 200);
      if (!name) err('お名前をご入力ください。');
      if (!/^[\d\-+() ]{9,20}$/.test(tel)) err('電話番号をご確認ください。');
      if (!addr) err('ご住所をご入力ください。');
      var workAddr = str(req.workAddr, 200), parking = str(req.parking, 20);
      if (PARKING.indexOf(parking) < 0) parking = ''; // 任意
      var picks = (Array.isArray(req.wishDays) ? req.wishDays : []).map(String);
      var wishDays = ['月', '火', '水', '木', '金', '土', '日'].filter(function (d) { return picks.indexOf(d) >= 0; }).join('・'); // 任意
      if (!wishDays && picks.indexOf('特にない') >= 0) wishDays = '特にない';
      var o = { id: env.id('R'), '店舗': store.id, uid: uid, 'LINE名': cust['LINE名'], '氏名': name, '電話': tel, '住所': addr, '作業住所': workAddr, '駐車場': parking,
        'メニュー': lines.join('、'), 'メニューID': mids.join(','), '見積合計': String(total),
        '希望曜日': wishDays, '希望時間帯': str(req.wishTime, 20), 'メモ': str(req.memo, 500),
        '状態': ST.NEW, '作業日': '', '作業時間': '', '完了日時': '', '使用クーポン': '', '割引額': '', '受付日時': now, '店メモ': '', '注文内容': JSON.stringify(picked) };
      db.add('受付', o);
      db.set('顧客', cid, { '氏名': name, '電話': tel, '住所': addr });
      env.customer(store.id, uid, 'received');
      note(db, env, store.id, 'new', '【' + store['店舗名'] + '】新規受付', name + '様　' + o['メニュー']);
      return { id: o.id };
    }

    if (a === 'inquiry') {
      // お問い合わせ：メニューを選ばない受付として残す（管理アプリの受付一覧に出る）
      var qText = str(req.text, 1000), qName = str(req.name, 40), qTel = str(req.tel, 20);
      if (!qText) err('お問い合わせの内容を入れてください。');
      if (!qName) err('お名前を入れてください。');
      var oq = { id: env.id('R'), '店舗': store.id, uid: uid, 'LINE名': cust['LINE名'], '氏名': qName, '電話': qTel, '住所': cust['住所'] || '', '作業住所': '', '駐車場': '',
        'メニュー': 'お問い合わせ', 'メニューID': '', '見積合計': '0', '希望曜日': '', '希望時間帯': '', 'メモ': qText,
        '状態': ST.NEW, '作業日': '', '作業時間': '', '完了日時': '', '使用クーポン': '', '割引額': '', '受付日時': now };
      db.add('受付', oq);
      var cp = { '氏名': qName }; if (qTel) cp['電話'] = qTel;
      db.set('顧客', cid, cp);
      env.customer(store.id, uid, 'inquiry');
      note(db, env, store.id, 'inquiry', '【' + store['店舗名'] + '】お問い合わせ', qName + '様　' + qText.slice(0, 60));
      return { id: oq.id };
    }

    if (a === 'cancel') {
      var oc = one(db, '受付', str(req.orderId, 40));
      if (!oc || oc['店舗'] !== store.id || oc.uid !== uid) err('受付が見つかりません。');
      if (oc['状態'] !== ST.NEW && oc['状態'] !== ST.FIX && oc['状態'] !== ST.CALLED) err('この受付はキャンセルできません。お電話でご連絡ください。');
      db.set('受付', oc.id, { '状態': ST.CANCEL });
      env.customer(store.id, uid, 'canceled');
      note(db, env, store.id, 'cancel', '【' + store['店舗名'] + '】キャンセル', oc['氏名'] + '様　' + oc['メニュー']);
      return {};
    }

    if (a === 'useCoupon') { // 作業当日だけ押せる
      var ou = one(db, '受付', str(req.orderId, 40)), c = one(db, 'クーポン', str(req.couponId, 40));
      if (!ou || ou['店舗'] !== store.id || ou.uid !== uid) err('受付が見つかりません。');
      if (!c || c['店舗'] !== store.id || c.uid !== uid) err('クーポンが見つかりません。');
      if ((ou['状態'] !== ST.FIX && ou['状態'] !== ST.DONE) || ou['作業日'] !== today) err('クーポンは作業当日だけお使いいただけます。');
      if (ou['使用クーポン']) err('この受付ではすでにクーポンを使っています。');
      if (!couponUsable(c, today)) err('このクーポンは使えません（使用済み、または期限切れ）。');
      db.set('クーポン', c.id, { '状態': '使用済', '使用日時': now, '使用者': '本人', '受付ID': ou.id });
      db.set('受付', ou.id, { '使用クーポン': c['クーポン名'], '割引額': c['割引額'] });
      note(db, env, store.id, 'coupon', '【' + store['店舗名'] + '】クーポン使用', ou['氏名'] + '様　' + c['クーポン名'] + '（' + c['割引額'] + '円引き）');
      return { name: c['クーポン名'], amount: num(c['割引額']), usedAt: now };
    }
    err('不明な操作です。');
  }

  /* ---------- 管理者 ---------- */
  function admin(req, env) {
    var db = env.db, a = req.action, key = str(req.key, 80), today = env.today(), now = env.now();
    var ad = key ? db.all('管理者').filter(function (x) { return x['パスコード'] && x['パスコード'] === key; })[0] : null;
    if (!ad) err('パスコードが違います。');
    var stores = db.all('店舗').filter(function (s) { return !ad['店舗'] || ad['店舗'].split(',').indexOf(s.id) >= 0; });
    var can = function (sid) { return stores.some(function (s) { return s.id === sid; }); };
    var storeName = function (sid) { var s = one(db, '店舗', sid); return s ? s['店舗名'] : sid; };
    var getOrder = function () { var o = one(db, '受付', str(req.orderId, 40)); if (!o || !can(o['店舗'])) err('受付が見つかりません。'); return o; };

    if (a === 'adminData') {
      var sid = str(req.store, 40) || (stores[0] && stores[0].id);
      if (!can(sid)) err('この店舗は見られません。');
      var inStore = function (t) { return db.all(t).filter(function (r) { return r['店舗'] === sid; }); };
      var lineUid = lineMap(ad);
      return {
        today: today, store: sid, kinds: KINDS,
        sheetUrl: env.sheetUrl ? env.sheetUrl(sid) : '', // スプレッドシート（その店舗の受付シート）を開くURL
        stores: stores.map(function (s) { return { id: s.id, name: s['店舗名'] }; }),
        orders: inStore('受付').reverse(), customers: inStore('顧客').reverse(),
        coupons: inStore('クーポン').reverse(), reminders: inStore('リマインド').reverse(),
        parking: PARKING, warnDays: warnDaysOf(one(db, '店舗', sid)),
        storeInfo: (function () { var s = one(db, '店舗', sid); return { tel: s['電話'], note: s['案内文'], noticeOn: s['料金注意書き表示'] !== '×', noticeText: s['料金注意書き'] || NOTICE, lineUrl: s['LINE URL'] || '', hours: s['営業時間'] || '' }; })(),
        menus: (function () {
          var ops = db.all('オプション').slice().sort(function (a, b) { return num(a['表示順']) - num(b['表示順']); });
          return db.all('メニュー').filter(function (m) { return !m['店舗'] || m['店舗'] === sid; })
            .sort(function (a, b) { return num(a['表示順']) - num(b['表示順']); })
            .map(function (m) { var c = Object.assign({}, m); delete c._row; c.opts = ops.filter(function (o) { return o['メニューID'] === m.id; }).map(function (o) { var x = Object.assign({}, o); delete x._row; return x; }); return c; });
        })(),
        gifts: inStore('クーポン企画').reverse().map(function (g) {
          var c = Object.assign({}, g); delete c._row;
          c.count = db.all('クーポン').filter(function (x) { return x['企画ID'] === g.id; }).length; return c;
        }),
        notifyTo: inStore('通知先').map(function (n) { return { id: n.id, name: n['名前'], uid: n['uid'], memo: n['メモ'] || '' }; }),
        links: inStore('友だち追加URL').filter(function (l) { return l['表示'] !== '×'; })
          .sort(function (x, y) { return num(x['表示順']) - num(y['表示順']); })
          .map(function (l) { return { id: l.id, name: l['名前'], url: l['URL'], memo: l['メモ'] || '' }; }),
        news: db.all('お知らせ').filter(function (n) { return can(n['店舗']); }).reverse()
          .sort(function (x, y) { return x['日時'] < y['日時'] ? 1 : x['日時'] > y['日時'] ? -1 : 0; }).slice(0, 50)
          .map(function (n) { return { id: n.id, store: n['店舗'], storeName: storeName(n['店舗']), kind: n['種類'], title: n['タイトル'], body: n['内容'], at: n['日時'] }; }),
        me: { name: ad['名前'], prefs: prefsOf(ad, stores.map(function (x) { return x.id; })), pushCount: json(ad['プッシュ端末'], []).length,
          line: stores.map(function (s) { return { id: s.id, name: s['店舗名'], linked: !!lineUid[s.id], uid: lineUid[s.id] || '' }; }) }
      };
    }
    if (a === 'adminSetDate') {
      var o1 = getOrder(), d = str(req.date, 10);
      if (!isYmd(d)) err('作業日を選んでください。');
      if (o1['状態'] === ST.DONE || o1['状態'] === ST.CANCEL || o1['状態'] === ST.LOST) err('この受付は日程を変えられません。');
      db.set('受付', o1.id, { '状態': ST.FIX, '作業日': d, '作業時間': str(req.time, 20) });
      // 日程確定のLINEは送らない（オーナーが別の方法で日程を管理していて、ここを押すとは限らないため。お客様の画面には作業日が出る）
      return {};
    }
    if (a === 'adminFinish') { // 作業終了 → リマインドのカウント開始
      var o2 = getOrder();
      if (o2['状態'] !== ST.FIX && o2['状態'] !== ST.NEW && o2['状態'] !== ST.CALLED) err('この受付は終了にできません。');
      db.set('受付', o2.id, { '状態': ST.DONE, '作業日': o2['作業日'] || today, '完了日時': now });
      var ms = db.all('メニュー'), ids2 = o2['メニューID'].split(',');
      ms.filter(function (m) { return ids2.indexOf(m.id) >= 0 && num(m['リマインド月数']) > 0; }).forEach(function (m) {
        // 同じメニューの古い待機分は取り消して、今回の完了日から数え直す
        db.all('リマインド').filter(function (r) { return r['店舗'] === o2['店舗'] && r.uid === o2.uid && !r['種類'] && r['メニュー名'] === m['メニュー名'] && r['状態'] === '待機'; })
          .forEach(function (r) { db.set('リマインド', r.id, { '状態': '取消' }); });
        db.add('リマインド', { id: env.id('M'), '店舗': o2['店舗'], uid: o2.uid, '受付ID': o2.id, 'メニュー名': m['メニュー名'],
          '予定日': addMonths(today, num(m['リマインド月数'])), '状態': '待機', '送信日時': '', '種類': '' });
      });
      if (o2['メニューID']) { // その後のうかがい（お問い合わせだけの受付には送らない）。前の待機分があれば、今回の完了日から数え直す
        db.all('リマインド').filter(function (r) { return r['店舗'] === o2['店舗'] && r.uid === o2.uid && r['種類'] === 'followup' && r['状態'] === '待機'; })
          .forEach(function (r) { db.set('リマインド', r.id, { '状態': '取消' }); });
        db.add('リマインド', { id: env.id('M'), '店舗': o2['店舗'], uid: o2.uid, '受付ID': o2.id, 'メニュー名': '作業後のおうかがい',
          '予定日': addMonths(today, FOLLOWUP_MONTHS), '状態': '待機', '送信日時': '', '種類': 'followup' });
      }
      env.customer(o2['店舗'], o2.uid, 'done', { delayMin: DONE_DELAY_MIN, orderId: o2.id });
      return {};
    }
    if (a === 'adminMark') { // 日時を入れずに印だけ付ける。お客様へのLINEは送らない
      var o6 = getOrder(), to = str(req.to, 10), cur = o6['状態'];
      var ok = (to === 'called' && cur === ST.NEW) || (to === 'lost' && (cur === ST.NEW || cur === ST.CALLED)) || (to === 'new' && (cur === ST.CALLED || cur === ST.LOST));
      if (!ok) err('この受付は変えられません。画面を更新してからやり直してください。');
      var p6 = { '状態': to === 'called' ? ST.CALLED : to === 'lost' ? ST.LOST : ST.NEW };
      if (to === 'called' && req.show != null) p6['内容表示'] = req.show ? '' : '×'; // 受注確定のときに、お客様の画面へ詳細・予定価格を出すかを決める
      db.set('受付', o6.id, p6);
      return {};
    }
    if (a === 'adminOrderItems') { // 受付のあとでメニューを足す・消す・台数を変える。金額はいまの料金で計算し直す（お客様の画面も変わる。LINEは送らない）
      var o8 = getOrder(), st8 = o8['状態'];
      if (st8 !== ST.NEW && st8 !== ST.CALLED && st8 !== ST.FIX) err('この受付はメニューを変えられません。');
      var all8 = db.all('メニュー').filter(function (m) { return !m['店舗'] || m['店舗'] === o8['店舗']; });
      var b8 = buildItems(all8, db.all('オプション'), req.items, today, false);
      db.set('受付', o8.id, { 'メニュー': b8.lines.join('、'), 'メニューID': b8.mids.join(','), '見積合計': String(b8.total), '注文内容': JSON.stringify(b8.picked) });
      return { total: b8.total };
    }
    if (a === 'adminShowDetail') { // お客様の画面に、メニューの詳細と予定価格を出す／出さない
      var o9 = getOrder();
      db.set('受付', o9.id, { '内容表示': req.show ? '' : '×' });
      return {};
    }
    if (a === 'adminMemo') { // 店側だけのメモ。お客様には見えない
      var o7 = getOrder();
      db.set('受付', o7.id, { '店メモ': str(req.memo, 500) });
      return {};
    }
    if (a === 'adminUnfinish') {
      var o3 = getOrder();
      if (o3['状態'] !== ST.DONE) err('作業完了の受付だけ取り消せます。');
      db.set('受付', o3.id, { '状態': ST.FIX, '完了日時': '' });
      db.all('リマインド').filter(function (r) { return r['受付ID'] === o3.id && r['状態'] === '待機'; })
        .forEach(function (r) { db.set('リマインド', r.id, { '状態': '取消' }); });
      return {};
    }
    if (a === 'adminCancel') {
      var o4 = getOrder();
      if (o4['状態'] === ST.DONE || o4['状態'] === ST.LOST) err('この受付はキャンセルできません。');
      db.set('受付', o4.id, { '状態': ST.CANCEL });
      env.customer(o4['店舗'], o4.uid, 'canceled');
      return {};
    }
    if (a === 'adminUseCoupon') { // 管理者は日付の制限なし
      var o5 = getOrder(), c5 = one(db, 'クーポン', str(req.couponId, 40));
      if (!c5 || c5['店舗'] !== o5['店舗'] || c5.uid !== o5.uid) err('クーポンが見つかりません。');
      if (o5['使用クーポン']) err('この受付ではすでにクーポンを使っています。');
      if (!couponUsable(c5, today)) err('このクーポンは使えません（使用済み、または期限切れ）。');
      db.set('クーポン', c5.id, { '状態': '使用済', '使用日時': now, '使用者': ad['名前'], '受付ID': o5.id });
      db.set('受付', o5.id, { '使用クーポン': c5['クーポン名'], '割引額': c5['割引額'] });
      return {};
    }
    if (a === 'adminUndoCoupon') {
      var o6 = getOrder();
      var c6 = db.all('クーポン').filter(function (c) { return c['受付ID'] === o6.id && c['状態'] === '使用済'; })[0];
      if (!c6) err('取り消せるクーポンがありません。');
      db.set('クーポン', c6.id, { '状態': '未使用', '使用日時': '', '使用者': '', '受付ID': '' });
      db.set('受付', o6.id, { '使用クーポン': '', '割引額': '' });
      return {};
    }
    if (a === 'adminIssueCoupon') {
      var s7 = str(req.store, 40); if (!can(s7)) err('この店舗は見られません。');
      var title = str(req.title, 60), amount = num(req.amount), exp = str(req.expires, 10);
      if (!title) err('クーポン名を入れてください。');
      if (amount <= 0) err('割引額を入れてください。');
      if (exp && !isYmd(exp)) err('有効期限をご確認ください。');
      var targets = req.uid ? [str(req.uid, 80)] : db.all('顧客').filter(function (c) { return c['店舗'] === s7; }).map(function (c) { return c.uid; });
      if (!targets.length) err('対象のお客様がいません。');
      targets.forEach(function (u) {
        db.add('クーポン', { id: env.id('C'), '店舗': s7, uid: u, 'クーポン名': title, '割引額': String(amount), '有効期限': exp,
          '状態': '未使用', '使用日時': '', '使用者': '', '受付ID': '', '発行日時': now, '企画ID': '' });
        env.customer(s7, u, 'coupon');
      });
      return { count: targets.length };
    }
    if (a === 'adminGiftCreate') { // URLで配るクーポンを作る（受け取った人のuidに結びつく）
      var s9 = str(req.store, 40); if (!can(s9)) err('この店舗は見られません。');
      var gt = str(req.title, 60), ga = num(req.amount), ge = str(req.expires, 10), gu = str(req.claimUntil, 10), gmo = Math.floor(num(req.months)), gimg = driveImage(req.image);
      if (!gt) err('クーポン名を入れてください。');
      if (ga <= 0) err('割引額を入れてください。');
      if ((ge && !isYmd(ge)) || (gu && !isYmd(gu))) err('日付をご確認ください。');
      var gid = env.id('G') + env.id('').slice(-6); // 当てずっぽうで開けない長さにする
      db.add('クーポン企画', { id: gid, '店舗': s9, 'クーポン名': gt, '割引額': String(ga), '有効期限': ge, '受取期限': gu,
        '上限数': num(req.limit) > 0 ? String(Math.floor(num(req.limit))) : '', '案内文': str(req.message, 500), '状態': '配布中', '作成日時': now, '有効月数': gmo > 0 ? String(Math.min(60, gmo)) : '', '画像': gimg });
      return { id: gid };
    }
    if (a === 'adminGiftSet') { // 配っているクーポンをあとから変える（URLはそのまま）。名前・金額・期限は、これから受け取る人の分に効く。画像だけは受け取り済みの分にも合わせる
      var g2 = one(db, 'クーポン企画', str(req.id, 60)); if (!g2 || !can(g2['店舗'])) err('クーポンが見つかりません。');
      var img2 = driveImage(req.image), p2 = { '画像': img2, '案内文': str(req.message, 500) };
      if (req.title != null) { // 名前・金額・期限も送られてきたとき
        var t2 = str(req.title, 60), a2 = num(req.amount), e2 = str(req.expires, 10), u2 = str(req.claimUntil, 10), m2 = Math.floor(num(req.months));
        if (!t2) err('クーポン名を入れてください。');
        if (a2 <= 0) err('割引額を入れてください。');
        if ((e2 && !isYmd(e2)) || (u2 && !isYmd(u2))) err('日付をご確認ください。');
        p2['クーポン名'] = t2; p2['割引額'] = String(a2); p2['有効期限'] = e2; p2['受取期限'] = u2;
        p2['有効月数'] = m2 > 0 ? String(Math.min(60, m2)) : ''; p2['上限数'] = num(req.limit) > 0 ? String(Math.floor(num(req.limit))) : '';
      }
      db.set('クーポン企画', g2.id, p2);
      db.all('クーポン').filter(function (c) { return c['企画ID'] === g2.id && (c['画像'] || '') !== img2; }).forEach(function (c) { db.set('クーポン', c.id, { '画像': img2 }); });
      return {};
    }
    if (a === 'adminGiftToggle') {
      var g1 = one(db, 'クーポン企画', str(req.id, 60)); if (!g1 || !can(g1['店舗'])) err('クーポンが見つかりません。');
      db.set('クーポン企画', g1.id, { '状態': g1['状態'] === '配布中' ? '停止' : '配布中' }); return {};
    }
    if (a === 'adminStoreSet') { // 店舗ごとの表示設定（送られてきた項目だけ変える）
      var s10 = str(req.store, 40), sp = {}; if (!can(s10)) err('この店舗は見られません。');
      if (req.warnDays != null) sp['クーポン期限お知らせ日数'] = String(Math.min(60, Math.max(0, Math.floor(num(req.warnDays)))));
      if (req.tel != null) sp['電話'] = str(req.tel, 20);
      if (req.note != null) sp['案内文'] = str(req.note, 300);
      if (req.noticeOn != null) sp['料金注意書き表示'] = req.noticeOn ? '○' : '×';
      if (req.noticeText != null) sp['料金注意書き'] = str(req.noticeText, 200);
      if (req.hours != null) sp['営業時間'] = str(req.hours, 40);
      if (req.lineUrl != null) {
        var lu0 = str(req.lineUrl, 200);
        if (lu0 && !/^https:\/\/[\w.\-]+\//.test(lu0 + '/')) err('LINEのURLは https:// から始まる形で入れてください。');
        sp['LINE URL'] = lu0;
      }
      db.set('店舗', s10, sp); return {};
    }
    if (a === 'adminLinkSave') { // 友だち追加URLの追加・編集（del で行ごと消す）
      var s13 = str(req.store, 40), li = req.link || {}; if (!can(s13)) err('この店舗は見られません。');
      var l0 = li.id ? one(db, '友だち追加URL', str(li.id, 60)) : null;
      if (li.id && (!l0 || l0['店舗'] !== s13)) err('URLが見つかりません。');
      if (l0 && li.del) { db.del('友だち追加URL', l0.id); return {}; }
      var lrow = { '名前': str(li.name, 40), 'URL': str(li.url, 300), 'メモ': str(li.memo, 200) };
      if (!lrow['名前']) err('名前を入れてください。');
      if (!/^https:\/\/[\w.\-]+(\/\S*)?$/.test(lrow['URL'])) err('URLは https:// から始まる形で入れてください。');
      if (l0) { db.set('友だち追加URL', l0.id, lrow); return { id: l0.id }; }
      lrow.id = env.id('L'); lrow['店舗'] = s13; lrow['表示'] = '○';
      lrow['表示順'] = String(db.all('友だち追加URL').filter(function (x) { return x['店舗'] === s13; }).reduce(function (m, x) { return Math.max(m, num(x['表示順'])); }, 0) + 10);
      db.add('友だち追加URL', lrow); return { id: lrow.id };
    }
    if (a === 'adminNotifySave') { // 通知を受け取る人の追加・編集（del で行ごと消す）
      var s14 = str(req.store, 40), ni = req.item || {}; if (!can(s14)) err('この店舗は見られません。');
      var n0 = ni.id ? one(db, '通知先', str(ni.id, 60)) : null;
      if (ni.id && (!n0 || n0['店舗'] !== s14)) err('通知先が見つかりません。');
      if (n0 && ni.del) { db.del('通知先', n0.id); return {}; }
      var nrow = { '名前': str(ni.name, 40), 'uid': str(ni.uid, 80).trim(), 'メモ': str(ni.memo, 200) };
      if (!nrow['名前']) err('名前を入れてください（だれのuidか分かるように）。');
      if (!/^[\w\-]{6,80}$/.test(nrow['uid'])) err('uidをご確認ください（英数字のみ・[[uid]] のままは不可）。');
      if (db.all('通知先').some(function (x) { return x['店舗'] === s14 && x['uid'] === nrow['uid'] && (!n0 || x.id !== n0.id); })) err('このuidは、もう登録されています。');
      if (n0) { db.set('通知先', n0.id, nrow); return { id: n0.id }; }
      nrow.id = env.id('T'); nrow['店舗'] = s14;
      db.add('通知先', nrow); return { id: nrow.id };
    }
    if (a === 'adminPasscode') { // 自分のパスコードを変える
      var np = str(req.newKey, 40);
      if (!/^[0-9A-Za-z]{4,40}$/.test(np)) err('パスコードは半角の英数字4文字以上にしてください。');
      if (db.all('管理者').some(function (x) { return x.id !== ad.id && x['パスコード'] === np; })) err('そのパスコードは使えません。別のものにしてください。');
      db.set('管理者', ad.id, { 'パスコード': np }); return {};
    }
    if (a === 'adminMenuSave') { // メニューの追加・編集（消さずに「非公開」にする）
      var s11 = str(req.store, 40), mi = req.menu || {}; if (!can(s11)) err('この店舗は見られません。');
      var mrow = { 'カテゴリ': str(mi.cat, 30) || 'その他', 'メニュー名': str(mi.name, 60), '料金': String(Math.max(0, Math.floor(num(mi.price)))),
        'キャンペーン料金': mi.campPrice === '' || mi.campPrice == null ? '' : String(Math.max(0, Math.floor(num(mi.campPrice)))), 'キャンペーン終了日': isYmd(str(mi.campUntil, 10)) ? str(mi.campUntil, 10) : '',
        '単位': str(mi.unit, 6),
        '説明': str(mi.desc, 200), '自由入力': mi.free ? '○' : '', 'リマインド月数': String(Math.min(60, Math.max(0, Math.floor(num(mi.months))))),
        '表示順': String(Math.floor(num(mi.order))), '公開': mi.pub === false ? '×' : '○' };
      if (!mrow['メニュー名']) err('メニュー名を入れてください。');
      if (mi.id) {
        var m0 = one(db, 'メニュー', str(mi.id, 40));
        if (!m0 || (m0['店舗'] && m0['店舗'] !== s11)) err('メニューが見つかりません。');
        db.set('メニュー', m0.id, mrow); return { id: m0.id };
      }
      mrow.id = env.id('m'); mrow['店舗'] = mi.onlyThisStore ? s11 : '';
      if (!num(mi.order)) mrow['表示順'] = String(db.all('メニュー').reduce(function (x, m) { return Math.max(x, num(m['表示順'])); }, 0) + 10);
      db.add('メニュー', mrow); return { id: mrow.id };
    }
    if (a === 'adminOptionSave') {
      var s12 = str(req.store, 40), oi = req.option || {}; if (!can(s12)) err('この店舗は見られません。');
      var orow = { 'オプション名': str(oi.name, 60), '料金': String(Math.max(0, Math.floor(num(oi.price)))), '説明': str(oi.desc, 200),
        '表示順': String(Math.floor(num(oi.order))), '公開': oi.pub === false ? '×' : '○' };
      if (!orow['オプション名']) err('オプション名を入れてください。');
      var o0 = oi.id ? one(db, 'オプション', str(oi.id, 40)) : null;
      var pm = one(db, 'メニュー', o0 ? o0['メニューID'] : str(oi.menuId, 40));
      if ((oi.id && !o0) || !pm || (pm['店舗'] && pm['店舗'] !== s12)) err('メニューが見つかりません。');
      if (o0) { if (oi.order == null || oi.order === '') delete orow['表示順']; db.set('オプション', o0.id, orow); return { id: o0.id }; }
      orow.id = env.id('p'); orow['メニューID'] = pm.id;
      if (!num(oi.order)) orow['表示順'] = String(db.all('オプション').reduce(function (x, o) { return Math.max(x, num(o['表示順'])); }, 0) + 10);
      db.add('オプション', orow); return { id: orow.id };
    }
    if (a === 'adminPrefs') {
      var inp = (req.prefs && req.prefs.stores) || {}, p = { stores: {} };
      stores.forEach(function (st) {
        var src = inp[st.id] || {}, o = { line: {}, push: {} };
        ['line', 'push'].forEach(function (ch) { Object.keys(KINDS).forEach(function (k) { o[ch][k] = !!(src[ch] && src[ch][k]); }); });
        p.stores[st.id] = o;
      });
      db.set('管理者', ad.id, { '通知設定': JSON.stringify(p) }); return {};
    }
    if (a === 'adminLinkLine') { // その店舗のLINEから管理アプリを開いたときに、通知の宛先として覚える
      var s8 = str(req.store, 40), u8 = str(req.uid, 80);
      if (!can(s8) || !/^[\w\-]{6,80}$/.test(u8)) return {};
      var lu = lineMap(ad); if (lu[s8] !== u8) { lu[s8] = u8; db.set('管理者', ad.id, { 'LINEuid': lineText(lu) }); }
      return {};
    }
    if (a === 'adminSetLineUid') { // 通知を受け取るLINEのuidを、手で入れる／外す（自分の分だけ）
      var s9 = str(req.store, 40), u9 = str(req.uid, 80).trim();
      if (!can(s9)) err('この店舗は変えられません。');
      if (u9 && !/^[\w\-]{6,80}$/.test(u9)) err('uidをご確認ください（英数字のみ・[[uid]] のままは不可）。');
      var lu9 = lineMap(ad); if (u9) lu9[s9] = u9; else delete lu9[s9];
      db.set('管理者', ad.id, { 'LINEuid': lineText(lu9) });
      return {};
    }
    if (a === 'adminPushToken') {
      var tk = str(req.token, 400), list = json(ad['プッシュ端末'], []);
      if (req.remove) list = list.filter(function (t) { return t !== tk; });
      else if (tk && list.indexOf(tk) < 0) list = list.concat([tk]).slice(-10);
      db.set('管理者', ad.id, { 'プッシュ端末': JSON.stringify(list) }); return { count: list.length };
    }
    err('不明な操作です。');
  }

  function handle(req, env) {
    req = req || {};
    return String(req.action || '').indexOf('admin') === 0 ? admin(req, env) : customer(req, env);
  }

  // 毎日1回：予定日が来たリマインドを送る
  function runReminders(env) {
    var db = env.db, today = env.today(), n = 0;
    db.all('リマインド').filter(function (r) { return r['状態'] === '待機' && r['予定日'] && r['予定日'] <= today; }).forEach(function (r) {
      env.customer(r['店舗'], r.uid, r['種類'] === 'followup' ? 'followup' : 'remind');
      db.set('リマインド', r.id, { '状態': '送信済', '送信日時': env.now() });
      var s = one(db, '店舗', r['店舗']), c = one(db, '顧客', r['店舗'] + ':' + r.uid);
      n++;
    });
    return n;
  }

  // 管理者へ知らせる相手の一覧を作る（LINEとプッシュの宛先）
  // LINEは、その店舗のLINEに登録があればそこへ。なければ、登録のある別の店舗のLINEから送る（文面は共通なので、どの店舗のLINEから届いてもよい）
  function adminTargets(db, storeId, kind) {
    var out = [];
    db.all('管理者').forEach(function (ad) {
      var sids = adminStoreIds(db, ad); if (sids.indexOf(storeId) < 0) return;
      var p = prefsOf(ad, sids).stores[storeId], lu = lineMap(ad);
      var via = lu[storeId] ? storeId : Object.keys(lu).filter(function (k) { return lu[k]; })[0] || '';
      out.push({ id: ad.id, name: ad['名前'], lineStore: p.line[kind] ? via : '', lineUid: p.line[kind] && via ? lu[via] : '', pushTokens: p.push[kind] ? json(ad['プッシュ端末'], []) : [] });
    });
    // 「通知先」に入れた人たち（その店舗のLINEから送る）。同じuidには1回だけ
    db.all('通知先').forEach(function (n) {
      if (n['店舗'] !== storeId || !/^[\w\-]{6,80}$/.test(String(n['uid'] || '').trim())) return;
      var u = String(n['uid']).trim();
      if (out.some(function (t) { return t.lineStore === storeId && t.lineUid === u; })) return;
      out.push({ id: n.id, name: n['名前'], lineStore: storeId, lineUid: u, pushTokens: [] });
    });
    return out;
  }

  // 最初のデータ（店舗とメニューは仮。スプシで書きかえる）
  function seed(db, passcode) {
    db.add('店舗', { id: 'ogaki', '店舗名': 'おそうじ本舗 大垣墨俣店', '電話': '', '案内文': 'お申込み後、担当よりお電話で日程をご相談します。', 'クーポン期限お知らせ日数': '7', '料金注意書き表示': '○', '料金注意書き': '', 'LINE URL': '', '営業時間': '' });
    db.add('店舗', { id: 'inazawa', '店舗名': 'おそうじ本舗 稲沢店', '電話': '', '案内文': 'お申込み後、担当よりお電話で日程をご相談します。', 'クーポン期限お知らせ日数': '7', '料金注意書き表示': '○', '料金注意書き': '', 'LINE URL': '', '営業時間': '' });
    // 料金は公式サイトの表示価格（税込）を写したもの。店舗の実際の価格に合わせて管理アプリから直す
    // [カテゴリ, メニュー名, 料金, 単位（入れると台数を選べる）, リマインド月数, 自由入力, [[オプション名, 料金], …]]
    var n = 0;
    [['エアコン', '壁掛けエアコン（お掃除機能なし）', 14300, '台', 12, '', [['完全分解洗浄', 8800], ['防カビチタンコーティング', 3300, 'オススメ‼'], ['室外機クリーニング', 5500, '※設置状況によりクリーニング出来ない場合があります。'], ['室外機防虫キャップ', 1100], ['スチーム除菌', 1100]]],
     ['エアコン', '壁掛けエアコン（お掃除機能付き）', 24200, '台', 12, '', [['完全分解洗浄', 8800], ['防カビチタンコーティング', 3300, 'オススメ‼'], ['室外機クリーニング', 5500, '※設置状況によりクリーニング出来ない場合があります。'], ['室外機防虫キャップ', 1100], ['スチーム除菌', 1100]]],
     ['キッチン', 'レンジフード・換気扇', 19800, '', 12, '', [['コンロセット', 5500], ['食器洗い乾燥機クリーニングセット', 8800], ['お掃除機能（自動洗浄）付きレンジフード', 6600], ['アイランド型', 2200]]],
     ['キッチン', 'キッチン', 19800, '', 12, '', [['お手入れ簡単コーティング', 9900], ['食器洗い乾燥機クリーニングセット', 8800], ['シンク研磨＆撥水コート仕上げ', 4400]]],
     ['水まわり', '浴室', 19800, '', 6, '', [['エプロン内部高圧洗浄＆防カビ仕上げ', 7700], ['浴室乾燥機クリーニング', 7700], ['浴室防カビコート', 3300], ['鏡の水アカ除去＆コーティング仕上げ', 3300], ['鏡の水アカ除去＆曇り止めフィルム仕上げ', 5500], ['追い焚き配管除菌クリーニング', 22000]]],
     ['水まわり', 'トイレ', 9900, '', 6, '', [['お手入れ簡単コーティング', 5500], ['トイレ換気扇クリーニング', 3300], ['便器追加', 5500], ['床ワックス塗布', 1100]]],
     ['水まわり', '洗面台', 9350, '', 6, '', [['お手入れ簡単コーティング', 5500], ['横幅1.2m以上', 2200]]],
     ['その他', 'その他・相談したい', 0, '', 0, '○', []]].forEach(function (m, i) {
      db.add('メニュー', { id: 'm' + (i + 1), '店舗': '', 'カテゴリ': m[0], 'メニュー名': m[1], '料金': String(m[2]), 'キャンペーン料金': '', 'キャンペーン終了日': '', '単位': m[3], '説明': '', '自由入力': m[5],
        'リマインド月数': String(m[4]), '表示順': String((i + 1) * 10), '公開': '○' });
      m[6].forEach(function (o) { n++; db.add('オプション', { id: 'p' + n, 'メニューID': 'm' + (i + 1), 'オプション名': o[0], '料金': String(o[1]), '説明': o[2] || '', '表示順': String(n * 10), '公開': '○' }); });
    });
    ['ogaki', 'inazawa'].forEach(function (sid) { linkSeed(sid).forEach(function (r) { db.add('友だち追加URL', r); }); });
    db.add('管理者', { id: 'a1', '名前': 'オーナー', 'パスコード': passcode, '店舗': '', 'LINEuid': '', 'プッシュ端末': '', '通知設定': '' });
  }

  return { handle: handle, runReminders: runReminders, adminTargets: adminTargets, seed: seed, linkSeed: linkSeed, TABLES: TABLES, KINDS: KINDS, PARKING: PARKING, ST: ST, addMonths: addMonths };
})();
