/* プッシュ通知の受け口（管理アプリ用）。通知の表示はブラウザが行い、押すと管理アプリが開きます。 */
importScripts('config.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');
if (self.APP_CONFIG && self.APP_CONFIG.FIREBASE) {
  firebase.initializeApp(self.APP_CONFIG.FIREBASE);
  firebase.messaging();
}
