/**
 * TelegramService.js - Thông báo nhiệm vụ / chỉ đạo vào các nhóm Telegram dùng chung
 *
 * - Một bot, nhiều nhóm. Mỗi nhóm có phạm vi:
 *     'leadership' : Nhóm Ban lãnh đạo Trung tâm (chỉ đạo của BGĐ, báo cáo/xác nhận chỉ đạo của BGĐ, việc do BGĐ giao)
 *     'dept'       : Nhóm của một phòng (mọi việc mà phòng là phòng chủ trì hoặc phòng phối hợp)
 *     'all'        : Toàn bộ sự kiện của Trung tâm
 * - Mã bot (token) cất trong Script Properties (TG_BOT_TOKEN), KHÔNG ghi vào Google Sheets và không trả về trình duyệt.
 * - Danh sách nhóm cất trong Script Properties (TG_CONFIG).
 * - Gửi lỗi (mạng, Telegram quá tải) được đưa vào sheet TelegramQueue và tự gửi lại tối đa 3 lần, 10 phút/lần.
 * - Việc gửi Telegram không bao giờ làm hỏng thao tác lưu nhiệm vụ.
 */

const TG_PROP_TOKEN = 'TG_BOT_TOKEN';
const TG_PROP_CONFIG = 'TG_CONFIG';
const TG_PROP_DM_CHATS = 'TG_DM_CHATS';
const TG_QUEUE_SHEET = 'TelegramQueue';
const TG_QUEUE_HEADERS = ['queue_id', 'queued_at', 'group', 'chat', 'topic', 'message', 'tries', 'state', 'error'];
const TG_MAX_TRIES = 3;
const TG_DEFAULT_APP_URL = 'https://script.google.com/macros/s/AKfycbyP25M86pJoV4tfH1lDRhruPlDnNeWtZ7YKJpXNKwQG0y8fPxVuUoA8s1iEzdXm6ABw/exec';

// Danh mục loại sự kiện (khóa dùng chung với giao diện cài đặt)
const TG_EVENT_TYPES = {
  direction_new: 'Chỉ đạo mới',
  direction_edit: 'Chỉ đạo được sửa',
  direction_report: 'Báo cáo thực hiện chỉ đạo',
  direction_done: 'Xác nhận hoàn thành chỉ đạo',
  task_new: 'Giao nhiệm vụ mới',
  task_status: 'Đổi trạng thái nhiệm vụ',
  task_change: 'Đổi người chủ trì / hạn hoàn thành',
  task_import: 'Nhập nhiệm vụ hàng loạt',
  approval_request: 'Đề xuất chờ duyệt / Kết quả duyệt',
  daily_digest: 'Bản tin sáng (quá hạn, sắp đến hạn)',
  weekly_digest: 'Bản tin đầu tuần (tổng hợp kế hoạch tuần)'
};

function tgDefaultEventsForScope_(scope) {
  const all = {};
  Object.keys(TG_EVENT_TYPES).forEach(k => { all[k] = true; });
  if (scope === 'leadership') {
    all.direction_edit = false;
    all.task_change = false;
    all.task_import = false;
    all.approval_request = false;
  } else if (scope === 'dept') {
    // Mặc định nhóm chung phòng luôn gọn sạch: chỉ nhận tin tập thể, không rác cập nhật lặt vặt / chờ duyệt
    all.direction_edit = false;
    all.direction_report = false;
    all.task_status = false;
    all.task_change = false;
    all.approval_request = false;
  }
  return all;
}

function tgDmDefaults_() {
  return {
    enabled: true,
    deptHeadOnApproval: true,
    deptHeadOnTaskUpdate: true,
    requesterOnDecision: true,
    suppressGroupForApprovals: true
  };
}

function tgDmClean_(d) {
  const x = Object.assign(tgDmDefaults_(), d || {});
  return {
    enabled: x.enabled !== false,
    deptHeadOnApproval: x.deptHeadOnApproval !== false,
    deptHeadOnTaskUpdate: x.deptHeadOnTaskUpdate !== false,
    requesterOnDecision: x.requesterOnDecision !== false,
    suppressGroupForApprovals: x.suppressGroupForApprovals !== false
  };
}

function tgReadDmChats_() {
  try {
    const raw = PropertiesService.getScriptProperties().getProperty(TG_PROP_DM_CHATS);
    const parsed = raw ? JSON.parse(raw) : {};
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch (e) { return {}; }
}

function tgSaveDmChat_(username, chatId, displayName) {
  const u = String(username || '').trim().replace(/^@+/, '').toLowerCase();
  const cid = String(chatId || '').trim();
  if (!u || !cid) return false;
  const map = tgReadDmChats_();
  const tz = Session.getScriptTimeZone();
  map[u] = {
    chatId: cid,
    tgName: String(displayName || '').trim().slice(0, 80),
    linkedAt: Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm')
  };
  PropertiesService.getScriptProperties().setProperty(TG_PROP_DM_CHATS, JSON.stringify(map));
  return true;
}

function tgDmLinkedList_() {
  const map = tgReadDmChats_();
  let staffList = [];
  try {
    if (typeof authReadStaff_ === 'function') staffList = authReadStaff_().list.map(x => x.user);
  } catch (e) {}
  const out = [];
  const seenKey = {};
  Object.keys(map).forEach(u => {
    const rec = map[u] || {};
    const matched = staffList.find(s => s && String(s.telegram || '').trim().replace(/^@+/, '').toLowerCase() === u);
    const key = matched ? ('S:' + matched.id) : ('U:' + u);
    if (seenKey[key]) return;
    seenKey[key] = true;
    out.push({
      username: u,
      chatId: String(rec.chatId || ''),
      linkedAt: String(rec.linkedAt || ''),
      staffName: matched ? matched.name : (rec.tgName || (/^\d+$/.test(u) ? ('ID ' + u) : ('@' + u))),
      staffRole: matched ? matched.role : '',
      staffDept: matched ? matched.dept : ''
    });
  });
  // Bổ sung các nhân sự đã nhập thẳng ID số Telegram trong Danh mục Nhân sự
  staffList.forEach(s => {
    if (!s || s.status === 'Inactive') return;
    const raw = String(s.telegram || '').trim().replace(/^@+/, '');
    if (!/^\d{5,20}$/.test(raw)) return;
    const key = 'S:' + s.id;
    if (seenKey[key]) return;
    seenKey[key] = true;
    out.push({
      username: raw,
      chatId: raw,
      linkedAt: 'ID trực tiếp',
      staffName: s.name,
      staffRole: s.role || '',
      staffDept: s.dept || ''
    });
  });
  return out;
}

/**
 * CHẠY TRONG TRÌNH SOẠN APPS SCRIPT để kiểm tra quyền gọi Telegram.
 * Chọn hàm kiemTraKetNoiTelegram -> Chạy -> xem Nhật ký thực thi.
 */
function kiemTraKetNoiTelegram() {
  try {
    const token = tgGetToken_();
    const url = 'https://api.telegram.org/bot' + (token || '0:kiemtra') + '/getMe';
    const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    console.log('1. Quyền kết nối dịch vụ bên ngoài: OK (HTTP ' + resp.getResponseCode() + ')');
    if (!token) console.log('2. Chưa lưu mã bot trong app.');
    else {
      const data = JSON.parse(resp.getContentText());
      console.log(data.ok ? ('2. Mã bot hợp lệ: @' + data.result.username) : ('2. Mã bot KHÔNG hợp lệ: ' + data.description));
    }
  } catch (e) {
    console.log('1. LỖI quyền kết nối dịch vụ bên ngoài: ' + (e && e.message || e));
  }
  try {
    console.log('3. Quyền tạo lịch gửi lại: OK (' + ScriptApp.getProjectTriggers().length + ' lịch đang có)');
  } catch (e) {
    console.log('3. LỖI quyền tạo lịch: ' + (e && e.message || e));
  }
}

/* ======================= ĐỌC / GHI CẤU HÌNH ======================= */

function tgReadConfig_() {
  let cfg = null;
  try {
    const raw = PropertiesService.getScriptProperties().getProperty(TG_PROP_CONFIG);
    if (raw) cfg = JSON.parse(raw);
  } catch (e) { cfg = null; }
  if (!cfg || typeof cfg !== 'object') cfg = {};
  return {
    enabled: cfg.enabled === true,
    appUrl: String(cfg.appUrl || TG_DEFAULT_APP_URL).trim(),
    groups: Array.isArray(cfg.groups) ? cfg.groups.map(tgCleanGroup_).filter(g => g.chatId) : [],
    digest: (typeof digestClean_ === 'function') ? digestClean_(cfg.digest) : { enabled: false, hour: 7, workdaysOnly: true, email: false },
    weeklyDigest: (typeof weeklyDigestClean_ === 'function') ? weeklyDigestClean_(cfg.weeklyDigest) : { enabled: false, dayOfWeek: 1, hour: 7, skipDailyOnWeeklyDay: true },
    dm: tgDmClean_(cfg.dm)
  };
}

function tgCleanGroup_(g) {
  const scope = ['leadership', 'dept', 'all'].includes(g && g.scope) ? g.scope : 'dept';
  const defaults = tgDefaultEventsForScope_(scope);
  const events = {};
  Object.keys(TG_EVENT_TYPES).forEach(k => {
    events[k] = (g && g.events && typeof g.events[k] === 'boolean') ? g.events[k] : defaults[k];
  });
  return {
    id: String((g && g.id) || ('TG_' + Date.now() + Math.floor(Math.random() * 1000))),
    name: String((g && g.name) || '').trim().slice(0, 100),
    chatId: String((g && g.chatId) || '').trim(),
    topicId: String((g && g.topicId) || '').trim(),
    scope: scope,
    dept: scope === 'dept' ? String((g && g.dept) || '').trim() : '',
    active: !(g && g.active === false),
    events: events
  };
}

function tgGetToken_() {
  return String(PropertiesService.getScriptProperties().getProperty(TG_PROP_TOKEN) || '').trim();
}

function tgMaskToken_(token) {
  if (!token) return '';
  const parts = token.split(':');
  return (parts[0] || '') + ':••••••' + token.slice(-4);
}

/** Admin: lấy cấu hình Telegram (không bao giờ trả mã bot đầy đủ) */
function getTelegramSettings(currentUser) {
  assertApiCall_();
  if (!isAdminRoleServer(currentUser)) throw new Error('Chỉ Admin mới được cấu hình thông báo Telegram!');
  const cfg = tgReadConfig_();
  const token = tgGetToken_();
  return {
    success: true,
    settings: cfg,
    hasToken: !!token,
    tokenMasked: tgMaskToken_(token),
    eventTypes: TG_EVENT_TYPES,
    dmLinked: tgDmLinkedList_(),
    queue: tgQueueSummary_(),
    webhook: (typeof tgWebhookStatus_ === 'function') ? tgWebhookStatus_() : null
  };
}

/** Admin: lưu cấu hình Telegram. payload.token chỉ ghi khi có nhập mới; payload.clearToken để xóa. */
function saveTelegramSettings(payload, currentUser) {
  assertApiCall_();
  if (!isAdminRoleServer(currentUser)) throw new Error('Chỉ Admin mới được cấu hình thông báo Telegram!');
  payload = payload || {};
  const props = PropertiesService.getScriptProperties();

  const newToken = String(payload.token || '').trim();
  if (newToken) {
    if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(newToken)) throw new Error('Mã bot không đúng định dạng (dạng 123456789:ABC...).');
    const me = tgCallApi_(newToken, 'getMe', {});
    if (!me.ok) throw new Error('Telegram không nhận mã bot này: ' + (me.description || 'lỗi không rõ'));
    props.setProperty(TG_PROP_TOKEN, newToken);
  } else if (payload.clearToken === true) {
    props.deleteProperty(TG_PROP_TOKEN);
  }

  const groups = (Array.isArray(payload.groups) ? payload.groups : []).map(tgCleanGroup_);
  const bad = groups.find(g => !g.chatId || !/^-?\d+$/.test(g.chatId));
  if (bad) throw new Error('Nhóm "' + (bad.name || '(chưa đặt tên)') + '" có mã nhóm không hợp lệ (mã nhóm là số, thường bắt đầu bằng -100).');
  const noDept = groups.find(g => g.scope === 'dept' && !g.dept);
  if (noDept) throw new Error('Nhóm "' + (noDept.name || noDept.chatId) + '" là nhóm phòng nhưng chưa chọn phòng.');
  const badTopic = groups.find(g => g.topicId && !/^\d+$/.test(g.topicId));
  if (badTopic) throw new Error('Nhóm "' + (badTopic.name || badTopic.chatId) + '" có mã chủ đề (topic) không hợp lệ.');

  const cfg = {
    enabled: payload.enabled === true,
    appUrl: String(payload.appUrl || TG_DEFAULT_APP_URL).trim(),
    groups: groups,
    digest: digestClean_(payload.digest),
    weeklyDigest: weeklyDigestClean_(payload.weeklyDigest),
    dm: tgDmClean_(payload.dm)
  };
  props.setProperty(TG_PROP_CONFIG, JSON.stringify(cfg));
  digestEnsureTrigger_(cfg.digest.enabled || cfg.weeklyDigest.enabled);

  if (cfg.enabled) {
    tgEnsureRetryTrigger_();
    const tk = tgGetToken_();
    if (tk && typeof tgRegisterCommands_ === 'function') tgRegisterCommands_(tk);
  }
  try { logSystemAction('Cấu hình hệ thống', 'TELEGRAM', 'Cập nhật thông báo Telegram', (cfg.enabled ? 'Bật' : 'Tắt') + ', ' + groups.length + ' nhóm', currentUser); } catch (e) {}

  return getTelegramSettings(currentUser);
}

/** Admin: dò các nhóm mà bot đã được thêm vào (qua getUpdates) */
function detectTelegramChats(currentUser, tokenOverride) {
  assertApiCall_();
  if (!isAdminRoleServer(currentUser)) throw new Error('Chỉ Admin mới được cấu hình thông báo Telegram!');
  const token = String(tokenOverride || '').trim() || tgGetToken_();
  if (!token) throw new Error('Chưa có mã bot. Hãy nhập mã bot trước.');
  // Khi đang bật webhook, Telegram không cho getUpdates (409): chỉ dùng danh sách nhóm đã ghi nhận
  const res = tgCallApi_(token, 'getUpdates', { allowed_updates: ['message', 'my_chat_member', 'channel_post'] });
  if (!res.ok && res.httpCode !== 409) throw new Error('Không đọc được danh sách nhóm: ' + (res.description || 'lỗi không rõ'));
  if (!res.ok) res.result = [];
  const seen = {};
  (res.result || []).forEach(u => {
    const m = u.message || u.channel_post || u.my_chat_member || {};
    const chat = m.chat;
    if (!chat || chat.type === 'private') return;
    const key = String(chat.id);
    const topicId = (u.message && u.message.is_topic_message && u.message.message_thread_id) ? String(u.message.message_thread_id) : '';
    if (!seen[key]) seen[key] = { chatId: key, title: chat.title || key, type: chat.type, topics: [] };
    if (topicId && !seen[key].topics.includes(topicId)) seen[key].topics.push(topicId);
  });
  // Gộp các nhóm mà vòng đọc lệnh đã ghi nhận (tin đã đọc không còn trong getUpdates)
  if (typeof tgGetSeenChats_ === 'function') {
    tgGetSeenChats_().forEach(c => { if (!seen[c.chatId]) seen[c.chatId] = c; });
  }
  return { success: true, chats: Object.keys(seen).map(k => seen[k]) };
}

/** Admin: gửi tin thử vào một nhóm (dùng thông tin đang nhập, chưa cần lưu) */
function sendTelegramTest(group, currentUser, tokenOverride) {
  assertApiCall_();
  if (!isAdminRoleServer(currentUser)) throw new Error('Chỉ Admin mới được cấu hình thông báo Telegram!');
  const token = String(tokenOverride || '').trim() || tgGetToken_();
  if (!token) throw new Error('Chưa có mã bot. Hãy nhập mã bot trước.');
  const g = tgCleanGroup_(group || {});
  if (!g.chatId) throw new Error('Chưa nhập mã nhóm.');
  const scopeLabel = g.scope === 'leadership' ? 'Ban lãnh đạo Trung tâm' : (g.scope === 'all' ? 'Toàn Trung tâm' : ('Phòng: ' + g.dept));
  const text = '🔔 <b>Tin thử từ Hệ thống Quản lý Nhiệm vụ</b>\n' +
    'Nhóm: ' + tgEsc_(g.name || g.chatId) + ' (' + tgEsc_(scopeLabel) + ')\n' +
    'Người gửi thử: ' + tgEsc_(currentUser.name || '') + '\n' +
    'Kết nối thành công, nhóm sẽ nhận thông báo nhiệm vụ và chỉ đạo.';
  const res = tgSendOne_(token, g.chatId, g.topicId, text);
  if (!res.ok) throw new Error('Gửi thử thất bại: ' + (res.description || 'lỗi không rõ'));
  return { success: true };
}

/* ======================= GỌI TELEGRAM ======================= */

function tgBuildRequest_(token, method, body) {
  return {
    url: 'https://api.telegram.org/bot' + token + '/' + method,
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(body || {}),
    muteHttpExceptions: true
  };
}

function tgParseResponse_(resp) {
  try {
    const data = JSON.parse(resp.getContentText());
    data.httpCode = resp.getResponseCode();
    return data;
  } catch (e) {
    return { ok: false, httpCode: resp.getResponseCode(), description: 'Phản hồi không hợp lệ (HTTP ' + resp.getResponseCode() + ')' };
  }
}

function tgCallApi_(token, method, body) {
  try {
    const req = tgBuildRequest_(token, method, body);
    const url = req.url; delete req.url;
    return tgParseResponse_(UrlFetchApp.fetch(url, req));
  } catch (e) {
    return { ok: false, httpCode: 0, description: String(e && e.message || e) };
  }
}

function tgMessageBody_(chatId, topicId, text) {
  const body = { chat_id: chatId, text: text, parse_mode: 'HTML', disable_web_page_preview: true };
  if (topicId) body.message_thread_id = Number(topicId);
  return body;
}

function tgSendOne_(token, chatId, topicId, text) {
  return tgCallApi_(token, 'sendMessage', tgMessageBody_(chatId, topicId, text));
}

/** Lỗi có nên gửi lại không: mạng, quá tải (429), lỗi máy chủ Telegram (5xx) */
function tgIsRetriable_(res) {
  const c = Number(res && res.httpCode) || 0;
  return c === 0 || c === 429 || c >= 500;
}

/** Gửi song song tới nhiều nhóm; nhóm lỗi được đưa vào hàng đợi gửi lại */
function tgDispatch_(targets, text) {
  if (!targets.length) return;
  const token = tgGetToken_();
  if (!token) return;
  let results = [];
  try {
    const reqs = targets.map(g => tgBuildRequest_(token, 'sendMessage', tgMessageBody_(g.chatId, g.topicId, text)));
    results = UrlFetchApp.fetchAll(reqs).map(tgParseResponse_);
  } catch (e) {
    results = targets.map(() => ({ ok: false, httpCode: 0, description: String(e && e.message || e) }));
  }
  const failed = [];
  results.forEach((res, i) => {
    if (!res.ok) failed.push({ group: targets[i], res: res });
  });
  if (failed.length) tgQueueFailures_(failed, text);
}

/* ======================= HÀNG ĐỢI GỬI LẠI ======================= */

function tgGetQueueSheet_(create) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(TG_QUEUE_SHEET);
  if (!sh && create) {
    sh = ss.insertSheet(TG_QUEUE_SHEET);
    sh.getRange(1, 1, 1, TG_QUEUE_HEADERS.length).setValues([TG_QUEUE_HEADERS]).setFontWeight('bold');
    try { sh.hideSheet(); } catch (e) {}
  }
  return sh;
}

function tgQueueFailures_(failed, text) {
  try {
    const sh = tgGetQueueSheet_(true);
    const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm:ss');
    const rows = failed.map((f, i) => [
      'Q' + Date.now() + '_' + i,
      nowStr,
      f.group.name || '',
      String(f.group.chatId),
      String(f.group.topicId || ''),
      text,
      1,
      tgIsRetriable_(f.res) ? 'pending' : 'failed',
      String(f.res.description || '').slice(0, 300)
    ]);
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, TG_QUEUE_HEADERS.length).setValues(rows);
    tgEnsureRetryTrigger_();
  } catch (e) {
    console.warn('Không ghi được hàng đợi Telegram:', e);
  }
}

/** Chạy theo lịch 10 phút/lần: gửi lại các tin lỗi, dọn các dòng cũ */
function processTelegramQueue() {
  const sh = tgGetQueueSheet_(false);
  if (!sh || sh.getLastRow() < 2) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const token = tgGetToken_();
    const n = sh.getLastRow() - 1;
    const data = sh.getRange(2, 1, n, TG_QUEUE_HEADERS.length).getValues();
    if (token) {
      data.forEach(r => {
        if (r[7] !== 'pending') return;
        const res = tgSendOne_(token, String(r[3]), String(r[4] || ''), String(r[5]));
        const tries = (Number(r[6]) || 1) + 1;
        r[6] = tries;
        if (res.ok) { r[7] = 'sent'; r[8] = ''; }
        else {
          r[8] = String(res.description || '').slice(0, 300);
          r[7] = (!tgIsRetriable_(res) || tries >= TG_MAX_TRIES) ? 'failed' : 'pending';
        }
      });
    }
    // Giữ lại tin chưa gửi được và tối đa 50 dòng lỗi gần nhất để Admin xem
    const pending = data.filter(r => r[7] === 'pending');
    const failedRows = data.filter(r => r[7] === 'failed').slice(-50);
    const keep = failedRows.concat(pending);
    sh.getRange(2, 1, n, TG_QUEUE_HEADERS.length).clearContent();
    if (keep.length) sh.getRange(2, 1, keep.length, TG_QUEUE_HEADERS.length).setValues(keep);
  } finally {
    lock.releaseLock();
  }
}

function tgQueueSummary_() {
  try {
    const sh = tgGetQueueSheet_(false);
    if (!sh || sh.getLastRow() < 2) return { pending: 0, failed: 0, recentErrors: [] };
    const data = sh.getRange(2, 1, sh.getLastRow() - 1, TG_QUEUE_HEADERS.length).getValues();
    const failedRows = data.filter(r => r[7] === 'failed');
    return {
      pending: data.filter(r => r[7] === 'pending').length,
      failed: failedRows.length,
      recentErrors: failedRows.slice(-5).reverse().map(r => ({ at: String(r[1]), group: String(r[2] || r[3]), error: String(r[8]) }))
    };
  } catch (e) {
    return { pending: 0, failed: 0, recentErrors: [] };
  }
}

function tgEnsureRetryTrigger_() {
  try {
    const exists = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'processTelegramQueue');
    if (!exists) ScriptApp.newTrigger('processTelegramQueue').timeBased().everyMinutes(10).create();
  } catch (e) {
    console.warn('Không tạo được lịch gửi lại Telegram:', e);
  }
}

/* ======================= ĐỊNH TUYẾN & SOẠN TIN ======================= */

function tgEsc_(s) {
  return String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function tgCut_(s, max) {
  const str = String(s || '').trim();
  return str.length > max ? str.slice(0, max - 1) + '…' : str;
}

function tgFormatDate_(d) {
  if (d === null || d === undefined || String(d).trim() === '') return '';
  if (Object.prototype.toString.call(d) === '[object Date]') {
    if (isNaN(d.getTime())) return '';
    return Utilities.formatDate(d, Session.getScriptTimeZone(), 'dd/MM/yyyy');
  }
  const s = String(d).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[3] + '/' + m[2] + '/' + m[1];
  return s;
}

function tgIsDirectorateRole_(role) {
  const r = String(role || '').trim();
  return r === 'Giám đốc' || r === 'Phó Giám đốc';
}

/** Tên những người thuộc Ban Giám đốc (để biết nhiệm vụ nào do BGĐ giao) — có bộ đệm 30 phút */
function tgDirectorateNames_() {
  const cache = CacheService.getScriptCache();
  try {
    const hit = cache.get('TG_BGD_NAMES');
    if (hit) return JSON.parse(hit);
  } catch (e) {}
  const names = [];
  try {
    const rows = getConfigSheet(SpreadsheetApp.getActiveSpreadsheet()).getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      if (tgIsDirectorateRole_(rows[i][2]) && String(rows[i][1] || '').trim()) names.push(String(rows[i][1]).trim().toLowerCase());
    }
    cache.put('TG_BGD_NAMES', JSON.stringify(names), 1800);
  } catch (e) {}
  return names;
}

/**
 * Chọn nhóm nhận tin cho một sự kiện.
 * ev = { type, hostDept, collabDepts[], fromDirectorate (sự kiện thuộc phạm vi BGĐ) }
 */
function tgResolveTargets_(cfg, ev) {
  const host = String(ev.hostDept || '').trim().toLowerCase();
  const collabs = (ev.collabDepts || []).map(d => String(d || '').trim().toLowerCase()).filter(Boolean);
  const chosen = {};
  const out = [];
  cfg.groups.forEach(g => {
    if (!g.active || !g.events[ev.type]) return;
    let relevant = false;
    if (g.scope === 'all') relevant = true;
    else if (g.scope === 'leadership') relevant = ev.fromDirectorate === true;
    else {
      const d = g.dept.toLowerCase();
      relevant = d !== '' && (d === host || collabs.includes(d));
    }
    if (!relevant) return;
    const key = g.chatId + '|' + (g.topicId || '');
    if (chosen[key]) return; // mỗi nhóm chỉ nhận 1 tin
    chosen[key] = true;
    out.push(g);
  });
  return out;
}

const TG_ICONS = {
  direction_new: '📌', direction_edit: '✏️', direction_report: '📝', direction_done: '✅',
  task_new: '🆕', task_status: '🔄', task_change: '🔁', task_import: '📥', approval_request: '📋'
};

/** Giá trị cũ gạch ngang ➜ giá trị mới in đậm (đã escape) */
function tgDiff_(oldVal, newVal) {
  return '<s>' + tgEsc_(oldVal) + '</s> ➜ <b>' + tgEsc_(newVal) + '</b>';
}

function tgShortDeptName_(name) {
  return String(name || '').trim().replace(/^Phòng\s+/i, '');
}

/**
 * Bố cục tin (HTML của Telegram):
 *   1. Biểu tượng + loại sự kiện (in đậm)
 *   2. Tên nhiệm vụ (in đậm) · mã mục
 *   3. Khung trích dẫn: phần thay đổi (ev.changes, hoặc ev.details cho tương thích cũ)
 *   4. Khung thu gọn (bấm để mở): nội dung dài (ev.more)
 *   5. Dòng nghiêng: người cập nhật · phòng chủ trì · chủ trì · phối hợp · Mở ứng dụng
 */
function tgBuildText_(ev, cfg) {
  const parts = [];
  const actor = ev.actor || {};
  const icon = (ev.type === 'task_status' && ev.newStatus === 'Đã hoàn thành') ? '✅' : (TG_ICONS[ev.type] || '🔔');
  parts.push(icon + ' <b>' + tgEsc_(ev.heading || TG_EVENT_TYPES[ev.type] || 'Cập nhật') + '</b>');
  if (ev.taskTitle) parts.push('<b>' + tgEsc_(tgCut_(ev.taskTitle, 300)) + '</b>' + (ev.refCode ? ' · ' + tgEsc_(ev.refCode) : ''));

  const changes = (ev.changes || ev.details || []).filter(Boolean);
  const more = (ev.more || []).filter(Boolean);
  let body = '';
  if (changes.length) body += '<blockquote>' + changes.join('\n') + '</blockquote>';
  if (more.length) body += '<blockquote expandable>' + more.join('\n') + '</blockquote>';

  const meta = [];
  if (actor.name) meta.push('👤 ' + tgEsc_(actor.name) + (actor.role ? ' (' + tgEsc_(actor.role) + ')' : ''));
  if (ev.hostDept) meta.push(tgEsc_(tgShortDeptName_(ev.hostDept)));
  if (ev.lead) meta.push('Chủ trì: ' + tgEsc_(ev.lead));
  if (ev.collabDepts && ev.collabDepts.length) meta.push('Phối hợp: ' + tgEsc_(ev.collabDepts.map(tgShortDeptName_).join(', ')));
  let footer = meta.length ? '<i>' + meta.join(' · ') + '</i>' : '';
  if (cfg.appUrl) footer += (footer ? ' · ' : '') + '<a href="' + tgEsc_(cfg.appUrl) + '">Mở ứng dụng ›</a>';

  let text = parts.join('\n') + (body ? '\n' + body : '\n') + footer;
  if (text.length > 4000) {
    // Quá dài: bỏ khung thu gọn để không cắt ngang thẻ HTML
    text = parts.join('\n') + '\n' + (changes.length ? '<blockquote>' + changes.join('\n') + '</blockquote>' : '') + footer;
  }
  return text;
}

/** Xác định danh sách người nhận tin nhắn riêng 1-1 (Trưởng phòng chủ trì / người đề xuất) */
function tgResolveDmTargets_(cfg, ev) {
  const dm = (cfg && cfg.dm) ? cfg.dm : tgDmDefaults_();
  if (!dm.enabled) return [];
  const dmMap = tgReadDmChats_();

  let staffList = [];
  try {
    if (typeof authReadStaff_ === 'function') staffList = authReadStaff_().list.map(x => x.user);
  } catch (e) {}
  if (!staffList.length) return [];

  const actorName = String((ev.actor && ev.actor.name) || '').trim().toLowerCase();
  const hostDept = String(ev.hostDept || '').trim().toLowerCase();
  const recipients = [];

  const wantDeptHead =
    (ev.dmMode === 'dept_head' && dm.deptHeadOnApproval) ||
    ((ev.type === 'task_status' || ev.type === 'task_change') && dm.deptHeadOnTaskUpdate);

  if (wantDeptHead && hostDept) {
    staffList.forEach(s => {
      if (!s || s.status === 'Inactive') return;
      const r = String(s.role || '').trim();
      const d = String(s.dept || '').trim().toLowerCase();
      if ((r === 'Trưởng phòng' || r === 'Chánh Văn phòng') && d === hostDept) {
        recipients.push(s);
      }
    });
  }

  if (ev.dmMode === 'requester' && dm.requesterOnDecision && ev.requesterName) {
    const reqLower = String(ev.requesterName || '').trim().toLowerCase();
    staffList.forEach(s => {
      if (!s || s.status === 'Inactive') return;
      if (String(s.name || '').trim().toLowerCase() === reqLower) recipients.push(s);
    });
  }

  const seenChat = {};
  const targets = [];
  recipients.forEach(s => {
    if (actorName && String(s.name || '').trim().toLowerCase() === actorName) return; // Không tự nhắn cho chính người thao tác
    const raw = String(s.telegram || '').trim().replace(/^@+/, '').toLowerCase();
    if (!raw) return;
    // Hỗ trợ nhập trực tiếp ID số Telegram (vd: 5123456789) HOẶC @username đã bấm /start
    let chatId = '';
    if (/^\d{5,20}$/.test(raw)) {
      chatId = raw;
    } else if (dmMap && dmMap[raw] && dmMap[raw].chatId) {
      chatId = String(dmMap[raw].chatId);
    }
    if (!chatId || seenChat[chatId]) return;
    seenChat[chatId] = true;
    targets.push({ id: 'DM_' + raw, name: s.name, chatId: chatId, topicId: '' });
  });
  return targets;
}

/** Điểm vào chung: không bao giờ ném lỗi ra ngoài */
function notifyTelegramEvent(ev) {
  try {
    const cfg = tgReadConfig_();
    if (!cfg.enabled) return;
    const text = tgBuildText_(ev, cfg);
    const dm = cfg.dm || tgDmDefaults_();

    // 1. Gửi vào nhóm chung (bỏ qua nếu là đề xuất chờ duyệt và đang bật chế độ chống rác nhóm chung)
    const skipGroup = ev.privateOnly === true || (ev.type === 'approval_request' && dm.suppressGroupForApprovals);
    if (!skipGroup && cfg.groups && cfg.groups.length) {
      const groupTargets = tgResolveTargets_(cfg, ev);
      if (groupTargets.length) tgDispatch_(groupTargets, text);
    }

    // 2. Gửi nhắn riêng 1-1 cho Trưởng phòng / người đề xuất (không làm phiền nhóm chung)
    const dmTargets = tgResolveDmTargets_(cfg, ev);
    if (dmTargets.length) tgDispatch_(dmTargets, text);
  } catch (e) {
    console.warn('Lỗi gửi Telegram:', e);
  }
}

function tgParseCollab_(v) {
  if (Array.isArray(v)) return v;
  try { const a = JSON.parse(String(v || '[]')); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}

/* ======================= CÁC SỰ KIỆN CỤ THỂ ======================= */

/** Gọi từ addOrUpdateDirection. oldDir = {text, deadline} trước khi sửa (chỉ khi sửa) */
function tgNotifyDirection_(taskRow, direction, currentUser, isEdit, oldDir) {
  const changes = ['<b>' + tgEsc_(tgCut_(direction.text, 1500)) + '</b>'];
  const more = [];
  const dl = tgFormatDate_(direction.deadline);
  if (isEdit && oldDir) {
    const oldDl = tgFormatDate_(oldDir.deadline);
    if (oldDl !== dl) changes.push('Hạn báo cáo: ' + tgDiff_(oldDl || 'Không có hạn', dl || 'Không có hạn'));
    else if (dl) changes.push('Hạn báo cáo: ' + dl);
    const oldText = String(oldDir.text || '').trim();
    if (oldText && oldText !== String(direction.text || '').trim()) more.push('Trước đây: <s>' + tgEsc_(tgCut_(oldText, 1200)) + '</s>');
  } else if (dl) {
    changes.push('Hạn báo cáo: ' + dl);
  }
  notifyTelegramEvent({
    type: isEdit ? 'direction_edit' : 'direction_new',
    heading: isEdit ? 'Chỉ đạo được sửa' : 'Chỉ đạo mới',
    actor: currentUser,
    fromDirectorate: tgIsDirectorateRole_(direction.role || currentUser.role),
    taskTitle: taskRow[6], hostDept: taskRow[1], lead: taskRow[7], refCode: taskRow[26],
    collabDepts: tgParseCollab_(taskRow[24]),
    changes: changes, more: more
  });
}

/** Gọi từ respondToDirectionInSheet */
function tgNotifyDirectionResponse_(taskRow, direction, currentUser, verifyDone) {
  const changes = [];
  const more = [];
  if (verifyDone) {
    changes.push('Kết quả: <b>Đã hoàn thành</b>');
  } else {
    changes.push('Tình trạng: <b>' + tgEsc_(direction.execStatus || '') + '</b>');
    if (direction.responseText) {
      const rep = String(direction.responseText);
      if (rep.length <= 200) changes.push('Báo cáo: ' + tgEsc_(rep));
      else more.push('Báo cáo: ' + tgEsc_(tgCut_(rep, 1500)));
    }
  }
  more.push('Chỉ đạo' + (direction.author ? ' của ' + tgEsc_(direction.author) : '') + ': <i>' + tgEsc_(tgCut_(direction.text, 600)) + '</i>');
  notifyTelegramEvent({
    type: verifyDone ? 'direction_done' : 'direction_report',
    heading: verifyDone ? 'Xác nhận hoàn thành chỉ đạo' : 'Báo cáo thực hiện chỉ đạo',
    actor: currentUser,
    fromDirectorate: tgIsDirectorateRole_(direction.role),
    taskTitle: taskRow[6], hostDept: taskRow[1], lead: taskRow[7], refCode: taskRow[26],
    collabDepts: tgParseCollab_(taskRow[24]),
    changes: changes, more: more
  });
}

/** Gọi từ saveTaskToSheet. oldTask = dòng cũ (null nếu tạo mới), rowData = dòng mới */
function tgNotifyTaskSave_(oldTask, rowData, currentUser) {
  const base = {
    actor: currentUser,
    taskTitle: rowData[6], hostDept: rowData[1], lead: rowData[7], refCode: rowData[26],
    collabDepts: tgParseCollab_(rowData[24])
  };
  const isSubtask = String(rowData[22] || '').trim() !== '';
  const assignedBy = String(rowData[23] || '').trim().toLowerCase();
  const byDirectorate = tgIsDirectorateRole_(currentUser && currentUser.role) || (assignedBy !== '' && tgDirectorateNames_().includes(assignedBy));

  if (!oldTask) {
    const changes = [];
    const dl = tgFormatDate_(rowData[9]);
    changes.push('Hạn hoàn thành: <b>' + (dl || 'Không có hạn') + '</b>');
    if (rowData[11]) changes.push('Ưu tiên: ' + tgEsc_(rowData[11]) + ' · Trọng số: ' + (Number(rowData[18]) || 3) + '⭐');
    notifyTelegramEvent(Object.assign({}, base, {
      type: 'task_new',
      heading: isSubtask ? 'Nhiệm vụ Cấp 2 mới' : (tgIsDirectorateRole_(currentUser && currentUser.role) ? 'Ban Giám đốc giao nhiệm vụ mới' : 'Nhiệm vụ mới'),
      fromDirectorate: !isSubtask && byDirectorate,
      changes: changes
    }));
    return;
  }

  const oldStatus = String(oldTask[12] || '').trim();
  const newStatus = String(rowData[12] || '').trim();
  if (oldStatus !== newStatus && newStatus) {
    const changes = [tgDiff_(oldStatus || '(trống)', newStatus)];
    const more = [];
    if (rowData[13]) {
      const res = String(rowData[13]).trim();
      if (res.length <= 200) changes.push('Kết quả: ' + tgEsc_(res));
      else more.push('Kết quả: ' + tgEsc_(tgCut_(res, 1200)));
    }
    if (rowData[15]) more.push('Khó khăn: ' + tgEsc_(tgCut_(rowData[15], 600)));
    notifyTelegramEvent(Object.assign({}, base, {
      type: 'task_status',
      heading: newStatus === 'Đã hoàn thành' ? 'Nhiệm vụ hoàn thành' : 'Đổi trạng thái nhiệm vụ',
      newStatus: newStatus,
      // Nhóm Ban lãnh đạo chỉ nhận khi việc BGĐ giao (Cấp 1) đã hoàn thành
      fromDirectorate: !isSubtask && byDirectorate && newStatus === 'Đã hoàn thành',
      changes: changes, more: more
    }));
  }

  const changes = [];
  const oldLead = String(oldTask[7] || '').trim();
  const newLead = String(rowData[7] || '').trim();
  if (oldLead !== newLead) changes.push('Chủ trì: ' + tgDiff_(oldLead || '(trống)', newLead || '(trống)'));
  const oldDl = tgFormatDate_(oldTask[9]);
  const newDl = tgFormatDate_(rowData[9]);
  if (oldDl !== newDl) changes.push('Hạn hoàn thành: ' + tgDiff_(oldDl || 'Không có hạn', newDl || 'Không có hạn'));
  if (changes.length) {
    notifyTelegramEvent(Object.assign({}, base, {
      type: 'task_change',
      heading: 'Thay đổi nhiệm vụ',
      fromDirectorate: false,
      changes: changes
    }));
  }
}

/** Gọi từ importTasksBatch: một tin tổng hợp cho mỗi phòng có nhiệm vụ được nhập */
function tgNotifyImport_(rows, currentUser) {
  try {
    const cfg = tgReadConfig_();
    if (!cfg.enabled || !cfg.groups.length || !rows.length) return;
    const byDept = {};
    rows.forEach(r => {
      const d = String(r[1] || '').trim();
      if (!byDept[d]) byDept[d] = [];
      byDept[d].push(String(r[6] || ''));
    });
    Object.keys(byDept).forEach(dept => {
      const titles = byDept[dept];
      const list = titles.slice(0, 10).map(t => '• ' + tgEsc_(tgCut_(t, 150)));
      if (titles.length > 10) list.push('… và ' + (titles.length - 10) + ' nhiệm vụ khác');
      notifyTelegramEvent({
        type: 'task_import',
        heading: 'Nhập ' + titles.length + ' nhiệm vụ từ Excel',
        actor: currentUser,
        hostDept: dept,
        fromDirectorate: false,
        details: list
      });
    });
  } catch (e) {
    console.warn('Lỗi gửi Telegram (nhập hàng loạt):', e);
  }
}
