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

  // プッシュ通知（Firebase）。使うときに Firebase コンソールの値を入れる。空なら管理アプリに「未設定」と出るだけ
  FIREBASE: null, // { apiKey:'', authDomain:'', projectId:'', messagingSenderId:'', appId:'' }
  VAPID_KEY: ''
};
// URLに ?mock=1 を付けると試作モード（このブラウザの中だけで動き、スプシにもLINEにも触れない）
try { if (/[?&]mock=1(&|$)/.test(self.location.search)) self.APP_CONFIG.GAS_URL = ''; } catch (e) {}
