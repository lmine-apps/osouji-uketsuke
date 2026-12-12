/* 設定（お客様アプリ・管理アプリ・プッシュ通知の受け口が共通で読む）
 * GAS_URL が空のあいだは「試作モード」＝このブラウザの中だけで動き、スプシにもLINEにも触れません。 */
self.APP_CONFIG = {
  GAS_URL: 'https://script.google.com/macros/s/AKfycbw9jnKNLdC1wli8ogr_Ejd_PPZlpd4PrH3HwdPMGsjGunntIN84mv6VdLMucax_U2bO4A/exec', // 空にすると試作モードに戻る

  // 「LINEに戻る」ボタンの行き先（各店舗の友だち追加URL）。管理アプリの設定に入れたURLがあれば、そちらが優先
  LINE_URL: {
    ogaki: 'https://cvs51pl6.autosns.app/addfriend/s/gbiGN0kSap/@139fjqhn',
    inazawa: 'https://guazhorq.autosns.app/addfriend/s/cMNFfCEISW/@787udyzo'
  },

  // お問い合わせ先。管理アプリの設定（電話・営業時間）に入れた内容があれば、そちらが優先
  CONTACT: {
    ogaki: { tel: '090-9815-1657', hours: '9:00〜18:00' },
    inazawa: { tel: '0120-47-2003', hours: '9:00〜18:00' }
  },

  // プッシュ通知（Firebase）。使うときに Firebase コンソールの値を入れる。どちらも公開してよい値（秘密の鍵はGAS側のスクリプトプロパティ）
  FIREBASE: { apiKey: 'AIzaSyBmT20aqBVg5k0RbxhvA-ytEY25xh2PVnc', authDomain: 'osouji-uketsuke.firebaseapp.com', projectId: 'osouji-uketsuke', messagingSenderId: '224051394134', appId: '1:224051394134:web:17d58e91728cd4bb576df7' },
  VAPID_KEY: 'BC52hTfKJsCYqWA1oyjF2bDF55Qdf8YBG25jsxQ9euf4x8qLu6Ajtu70x1iGFGCqD5JDbwfkOe2dIm6Ddr3rd8w'
};
// URLに ?mock=1 を付けると試作モード（このブラウザの中だけで動き、スプシにもLINEにも触れない）
try { if (/[?&]mock=1(&|$)/.test(self.location.search)) self.APP_CONFIG.GAS_URL = ''; } catch (e) {}
