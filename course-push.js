const api = 'https://my-courses-push.aichi0121-courses.workers.dev';
const publicKey = 'BAfm7fLfUJpNOcwrtnj84Uly0vTwkYRQRkquSfARVwGEV0Hef6Ah2QJn_o6BBj9WrDiLh14xr-SwavmYh-rJZrE';
let auth, getCourses;
let registration;
let queue = Promise.resolve();
const enrolledAccounts = new Set();

function standalone() {
  return navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
}

function supported() {
  return isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

async function request(user, action, data = {}) {
  const response = await fetch(api + '/' + action, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + await user.getIdToken(), 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function upcomingEvents(courses) {
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  return courses.flatMap(course => (Array.isArray(course.openingSchedules) ? course.openingSchedules : [])
    .filter(schedule => typeof schedule?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(schedule.date) && schedule.date >= today)
    .map(schedule => ({
      date: schedule.date,
      name: String(course.name || '課程').slice(0, 100),
      batch: String(schedule.batch || '課程安排').slice(0, 40)
    })));
}

export function syncReminders(user, courses) {
  const events = upcomingEvents(courses);
  queue = queue.catch(() => {}).then(async () => {
    if (!user || auth.currentUser?.uid !== user.uid) return;
    let enabled;
    try {
      ({ enabled } = await request(user, 'sync-status'));
    } catch (error) {
      if (enrolledAccounts.has(user.uid)) throw error;
      return;
    }
    if (enabled) {
      enrolledAccounts.add(user.uid);
      await request(user, 'sync', { events });
    } else {
      enrolledAccounts.delete(user.uid);
    }
  });
  return queue;
}

function note(value) {
  document.getElementById('push-status').textContent = value;
}

function showButtons(enabled) {
  document.getElementById('push-enable').hidden = enabled;
  document.getElementById('push-disable').hidden = !enabled;
  document.getElementById('push-test').hidden = !enabled;
}

async function getRegistration() {
  registration ||= navigator.serviceWorker.register('./course-push-sw.js', { scope: './' })
    .then(() => navigator.serviceWorker.ready).catch(error => {
      registration = undefined;
      throw error;
    });
  return registration;
}

export function initReminders(firebaseAuth, courses) {
  auth = firebaseAuth;
  getCourses = courses;
  const enable = document.getElementById('push-enable');
  const disable = document.getElementById('push-disable');
  const test = document.getElementById('push-test');
  enable.onclick = () => change('enable');
  disable.onclick = () => change('disable');
  test.onclick = () => change('test');
  if (!standalone() || !supported()) {
    note('在 iPhone 的 Safari 選「分享 → 加入主畫面」，再從主畫面打開網站。');
    enable.hidden = true;
    return;
  }

  showButtons(false);
  enable.disabled = true;
  note('每天早上 9 點（台灣時間）提醒當天的課程安排。啟用後會將課程名稱、批次和日期同步至推播服務。');
  getRegistration().then(async reg => {
    const user = auth.currentUser;
    const subscription = await reg.pushManager.getSubscription();
    if (user && subscription && Notification.permission === 'granted') {
      const { enabled } = await request(user, 'status', { endpoint: subscription.endpoint });
      if (auth.currentUser?.uid === user.uid && enabled) {
        showButtons(true);
        note('已開啟。當天有課程安排時，早上 9 點會收到通知。');
      }
    }
  }).catch(() => note('目前無法讀取推播狀態，請重新整理後再試。'))
    .finally(() => { enable.disabled = false; });

  async function change(action) {
    const user = auth.currentUser;
    if (!user) return;
    for (const button of [enable, disable, test]) button.disabled = true;
    try {
      if (action === 'enable' && await Notification.requestPermission() !== 'granted') {
        note('請在 iPhone「設定 → 通知」允許課程管理的通知。');
        return;
      }
      const reg = await getRegistration();
      let subscription = await reg.pushManager.getSubscription();
      if (action === 'enable' && !subscription) {
        subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
      }
      if (!subscription) {
        showButtons(false);
        note('裝置訂閱已失效，請重新開啟通知。');
        return;
      }
      const endpoint = subscription.endpoint;
      if (action === 'enable') {
        await request(user, 'enable', { endpoint, subscription: subscription.toJSON(), events: upcomingEvents(getCourses()) });
        showButtons(true);
        note('已開啟。當天有課程安排時，早上 9 點會收到通知。');
      } else if (action === 'disable') {
        await request(user, 'disable', { endpoint });
        showButtons(false);
        note('已關閉這台裝置的課程通知。');
      } else {
        await request(user, 'test', { endpoint });
        note('測試通知已送出。');
      }
    } catch (error) {
      if (action === 'test' && (error.message === '404' || error.message === '410')) {
        const reg = await getRegistration();
        const expired = await reg.pushManager.getSubscription();
        if (expired) await expired.unsubscribe().catch(() => {});
        showButtons(false);
        note('裝置訂閱已失效，請重新開啟通知。');
      } else {
        note(error.message === '429' ? '請等 10 秒再試。' : '目前無法完成操作，請稍後再試。');
      }
    } finally {
      for (const button of [enable, disable, test]) button.disabled = false;
    }
  }
}
