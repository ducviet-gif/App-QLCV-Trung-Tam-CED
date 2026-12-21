/**
 * TelegramBot.js - Lệnh TRA CỨU trong nhóm Telegram (chỉ đọc, không tạo/sửa/xóa nhiệm vụ)
 *
 * Lệnh: /quahan /sapden /viectoi /phong /chidao /nhom /tim /trogiup
 * Nhận tin tức thì qua webhook: Telegram -> Cloudflare Worker (trả 200 ngay) -> doPost của Web App (?k=mã bí mật).
 *
 * - Chỉ trả lời trong các nhóm đã khai báo ở Cấu hình → Thông Báo Telegram.
 * - Nhóm phòng: kết quả chỉ gồm việc của phòng (chủ trì hoặc phối hợp).
 * - Nhóm Ban lãnh đạo / Toàn Trung tâm: toàn Trung tâm, có thể lọc theo phòng (vd: /quahan TVCGCN).
 * - Người nhắn được nhận diện qua cột "Tài khoản Telegram" (Config cột AE) của nhân sự.
 */

const TG_PROP_SEEN = 'TG_SEEN_CHATS';
const TG_PROP_WEBHOOK_SECRET = 'TG_WEBHOOK_SECRET';
const TG_PROP_WEBHOOK_URL = 'TG_WEBHOOK_URL';
const TG_MAX_LINES = 15;
const TG_DONE_STATUSES = ['Đã hoàn thành', 'Hủy'];

const TG_COMMANDS = [
  { command: 'quahan', description: 'Việc quá hạn' },
  { command: 'sapden', description: 'Việc đến hạn trong 7 ngày tới' },
  { command: 'viectoi', description: 'Việc tôi đang chủ trì' },
  { command: 'phong', description: 'Tổng hợp nhanh của phòng' },
  { command: 'chidao', description: 'Chỉ đạo chưa hoàn thành' },
  { command: 'nhom', description: 'Tiến độ một nhóm nhiệm vụ, vd: /nhom I.1' },
  { command: 'tim', description: 'Tìm nhiệm vụ theo từ khóa' },
  { command: 'trogiup', description: 'Danh sách lệnh' }
];

/* ======================= NHẬN TIN QUA WEBHOOK ======================= */

/**
 * Điểm vào POST của Web App: Cloudflare Worker chuyển tin Telegram sang đây kèm ?k=<mã bí mật>.
 * Luôn trả "OK" (Worker đã trả lời Telegram trước đó nên không có gửi lại).
 */
function doPost(e) {
  try {
    const secret = String(PropertiesService.getScriptProperties().getProperty(TG_PROP_WEBHOOK_SECRET) || '');
    const k = String((e && e.parameter && e.parameter.k) || '');
    if (!secret || k !== secret) return ContentService.createTextOutput('OK');
    const update = JSON.parse((e.postData && e.postData.contents) || '{}');
    tgProcessUpdate_(update);
  } catch (err) {
    console.warn('Lỗi doPost Telegram:', err);
  }
  return ContentService.createTextOutput('OK');
}

function tgProcessUpdate_(u) {
  if (!u || u.update_id === undefined) return;
  // Chống xử lý trùng một tin (phòng khi bị chuyển 2 lần)
  const cache = CacheService.getScriptCache();
  const key = 'TG_UPD_' + u.update_id;
  if (cache.get(key)) return;
  cache.put(key, '1', 21600);

  try { tgRememberChat_(u); } catch (e) {}
  const msg = u.message;
  if (!msg || typeof msg.text !== 'string') return;
  const cfg = tgReadConfig_();
  if (!cfg.enabled) return;
  const token = tgGetToken_();
  if (!token) return;

  // Xử lý chat riêng 1-1 với Bot (/start để liên kết nhận thông báo riêng cho Trưởng phòng / nhân sự)
  if (msg.chat && msg.chat.type === 'private') {
    try {
      tgHandlePrivateChat_(token, msg);
    } catch (ePriv) {
      console.warn('Lỗi xử lý chat riêng Telegram:', ePriv);
    }
    return;
  }

  if (msg.text.charAt(0) !== '/') return;
  try {
    tgHandleCommand_(token, cfg, msg);
  } catch (e) {
    console.warn('Lỗi xử lý lệnh Telegram:', e);
    tgReply_(token, msg, '⚠️ Có lỗi khi xử lý lệnh: ' + tgEsc_(String(e && e.message || e)));
  }
}

/** Liên kết hộp thư riêng 1-1 giữa nhân sự/Trưởng phòng với Bot qua lệnh /start (khớp theo ID số hoặc @username) */
function tgHandlePrivateChat_(token, msg) {
  const from = msg.from || {};
  const uid = String(from.id || (msg.chat && msg.chat.id) || '').trim();
  const uname = String(from.username || '').trim().replace(/^@+/, '').toLowerCase();
  const displayName = [from.first_name || '', from.last_name || ''].join(' ').trim();
  const dir = tgLoadDirectory_(SpreadsheetApp.getActiveSpreadsheet());
  const staff = dir.staff.find(s => s.active && s.telegram && ((uid && s.telegram === uid) || (uname && s.telegram === uname)));
  if (!staff) {
    const idInfo = uid ? ('Mã ID Telegram của bạn: <code>' + tgEsc_(uid) + '</code>') : '';
    const userInfo = uname ? ('\nUsername của bạn: <code>@' + tgEsc_(uname) + '</code>') : '';
    tgReply_(
      token,
      msg,
      '⚠️ Chưa tìm thấy tài khoản của bạn trong Danh mục Nhân sự của hệ thống QLCV CED.\n\n' +
      idInfo + userInfo +
      '\n\nVui lòng gửi mã ID (hoặc @username) trên cho Quản trị viên điền vào cột <b>Telegram</b> của bạn, sau đó bấm <code>/start</code> lại.'
    );
    return;
  }
  if (typeof tgSaveDmChat_ === 'function') {
    if (uname) tgSaveDmChat_(uname, msg.chat.id, staff.name || displayName);
    if (uid) tgSaveDmChat_(uid, msg.chat.id, staff.name || displayName);
  }
  const roleLabel = staff.role ? (staff.role + (staff.dept ? ' · ' + staff.dept : '')) : (staff.dept || '');
  tgReply_(
    token,
    msg,
    '✅ <b>Đã kết nối thông báo riêng 1-1 thành công!</b>\n' +
    '👤 ' + tgEsc_(staff.name) + (roleLabel ? (' (' + tgEsc_(roleLabel) + ')') : '') +
    (uid ? ('\n🆔 ID: <code>' + tgEsc_(uid) + '</code>') : '') + '\n\n' +
    'Từ bây giờ các đề xuất chờ duyệt, đề nghị gia hạn và cập nhật quan trọng liên quan đến bạn sẽ được Bot gửi thẳng vào đây, không làm trôi tin nhóm chung.'
  );
}

/** Bản trước đọc tin mỗi phút: nếu lịch cũ còn chạy thì tự gỡ */
function processTelegramUpdates() {
  tgRemoveTrigger_('processTelegramUpdates');
}

function tgRemoveTrigger_(fnName) {
  try {
    ScriptApp.getProjectTriggers().forEach(t => { if (t.getHandlerFunction() === fnName) ScriptApp.deleteTrigger(t); });
  } catch (e) {}
}

function tgWebhookStatus_() {
  const props = PropertiesService.getScriptProperties();
  const out = {
    workerUrl: String(props.getProperty(TG_PROP_WEBHOOK_URL) || ''),
    secret: String(props.getProperty(TG_PROP_WEBHOOK_SECRET) || ''),
    active: false, pending: 0, lastError: '', lastErrorAt: ''
  };
  const token = tgGetToken_();
  if (!token) return out;
  const info = tgCallApi_(token, 'getWebhookInfo', {});
  if (info.ok && info.result) {
    out.active = !!info.result.url && info.result.url === out.workerUrl;
    out.currentUrl = info.result.url || '';
    out.pending = info.result.pending_update_count || 0;
    out.lastError = info.result.last_error_message || '';
    out.lastErrorAt = info.result.last_error_date ? Utilities.formatDate(new Date(info.result.last_error_date * 1000), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm') : '';
  }
  return out;
}

/** Admin: tạo (hoặc tạo lại) mã bí mật dùng chung giữa Telegram, Worker và app */
function telegramGenerateWebhookSecret(currentUser) {
  assertApiCall_();
  if (!isAdminRoleServer(currentUser)) throw new Error('Chỉ Admin mới được cấu hình Telegram!');
  const secret = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 48);
  PropertiesService.getScriptProperties().setProperty(TG_PROP_WEBHOOK_SECRET, secret);
  return { success: true, webhook: tgWebhookStatus_() };
}

/** Admin: bật nhận lệnh tức thì qua Worker */
function telegramActivateWebhook(workerUrl, currentUser) {
  assertApiCall_();
  if (!isAdminRoleServer(currentUser)) throw new Error('Chỉ Admin mới được cấu hình Telegram!');
  const url = String(workerUrl || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(url)) throw new Error('Địa chỉ Worker không hợp lệ (dạng https://ten.taikhoan.workers.dev).');
  const token = tgGetToken_();
  if (!token) throw new Error('Chưa lưu mã bot.');
  const props = PropertiesService.getScriptProperties();
  const secret = props.getProperty(TG_PROP_WEBHOOK_SECRET);
  if (!secret) throw new Error('Hãy bấm "Tạo mã bí mật" và dán mã vào biến SECRET của Worker trước.');
  // Kiểm tra Worker đã có đúng mã chưa: gửi thử không kèm mã phải bị từ chối (403)
  try {
    const probe = UrlFetchApp.fetch(url, { method: 'post', payload: '{}', contentType: 'application/json', muteHttpExceptions: true });
    if (probe.getResponseCode() !== 403) throw new Error('Worker chưa đúng mã nguồn (gửi thử không mã mà không bị chặn, HTTP ' + probe.getResponseCode() + ').');
  } catch (e) {
    throw new Error('Không gọi được Worker: ' + (e && e.message || e));
  }
  const res = tgCallApi_(token, 'setWebhook', { url: url, secret_token: secret, allowed_updates: ['message', 'my_chat_member'], drop_pending_updates: true });
  if (!res.ok) throw new Error('Telegram không nhận webhook: ' + (res.description || 'lỗi không rõ'));
  props.setProperty(TG_PROP_WEBHOOK_URL, url);
  tgRemoveTrigger_('processTelegramUpdates');
  tgRegisterCommands_(token);
  try { logSystemAction('Cấu hình hệ thống', 'TELEGRAM', 'Bật nhận lệnh Telegram', url, currentUser); } catch (e) {}
  return { success: true, webhook: tgWebhookStatus_() };
}

/** Admin: tắt nhận lệnh */
function telegramDeactivateWebhook(currentUser) {
  assertApiCall_();
  if (!isAdminRoleServer(currentUser)) throw new Error('Chỉ Admin mới được cấu hình Telegram!');
  const token = tgGetToken_();
  if (token) tgCallApi_(token, 'deleteWebhook', { drop_pending_updates: true });
  PropertiesService.getScriptProperties().deleteProperty(TG_PROP_WEBHOOK_URL);
  try { logSystemAction('Cấu hình hệ thống', 'TELEGRAM', 'Tắt nhận lệnh Telegram', '', currentUser); } catch (e) {}
  return { success: true, webhook: tgWebhookStatus_() };
}

/** Ghi nhớ các nhóm bot đã thấy (cho nút "Dò nhóm", vì tin đã đọc sẽ không còn trong getUpdates) */
function tgRememberChat_(u) {
  const m = u.message || u.my_chat_member || {};
  const chat = m.chat;
  if (!chat || chat.type === 'private') return;
  const props = PropertiesService.getScriptProperties();
  let seen = [];
  try { seen = JSON.parse(props.getProperty(TG_PROP_SEEN) || '[]'); } catch (e) { seen = []; }
  const key = String(chat.id);
  const topicId = (u.message && u.message.is_topic_message && u.message.message_thread_id) ? String(u.message.message_thread_id) : '';
  let item = seen.find(c => c.chatId === key);
  if (!item) { item = { chatId: key, title: chat.title || key, type: chat.type, topics: [] }; seen.push(item); }
  item.title = chat.title || item.title;
  if (topicId && !item.topics.includes(topicId)) item.topics.push(topicId);
  props.setProperty(TG_PROP_SEEN, JSON.stringify(seen.slice(-30)));
}

function tgGetSeenChats_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(TG_PROP_SEEN) || '[]'); } catch (e) { return []; }
}

/** Đăng menu lệnh để trong nhóm gõ "/" là hiện danh sách */
function tgRegisterCommands_(token) {
  try {
    tgCallApi_(token, 'setMyCommands', { commands: TG_COMMANDS, scope: { type: 'all_group_chats' } });
  } catch (e) {}
}

function tgReply_(token, msg, text) {
  const body = { chat_id: msg.chat.id, text: text, parse_mode: 'HTML', disable_web_page_preview: true, reply_to_message_id: msg.message_id, allow_sending_without_reply: true };
  if (msg.is_topic_message && msg.message_thread_id) body.message_thread_id = msg.message_thread_id;
  return tgCallApi_(token, 'sendMessage', body);
}

/* ======================= NGỮ CẢNH ======================= */

function tgStrip_(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').trim();
}

/** Đọc nhân sự + danh mục phòng từ Config */
function tgLoadDirectory_(ss) {
  const rows = getConfigSheet(ss).getDataRange().getValues();
  const staff = [];
  const depts = [];
  const norm = (typeof normalizeDepartmentNameServer === 'function') ? normalizeDepartmentNameServer : (v => String(v || '').trim());
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r[0] && r[1]) {
      const role = String(r[2] || '').trim();
      staff.push({
        name: String(r[1]).trim(),
        role: role,
        dept: norm(r[3] || '') || (role === 'Chánh Văn phòng' ? 'Phòng Hành chính' : ''),
        active: String(r[6] || 'Active').trim() !== 'Inactive',
        telegram: String(r[30] || '').trim().replace(/^@+/, '').toLowerCase()
      });
    }
    if (r[10] && String(r[10]).trim()) {
      const d = norm(r[10]);
      if (d && !depts.includes(d)) depts.push(d);
    }
  }
  return { staff: staff, depts: depts };
}

function tgFindSender_(dir, from) {
  const uid = String((from && from.id) || '').trim();
  const u = String((from && from.username) || '').toLowerCase();
  if (!uid && !u) return null;
  return dir.staff.find(s => s.active && s.telegram && ((uid && s.telegram === uid) || (u && s.telegram === u))) || null;
}

/** Viết tắt tên phòng: "Phòng Tư vấn & Chuyển giao công nghệ" -> TVCGCN */
function tgDeptAbbrs_(name) {
  const words = tgStrip_(name).replace(/^phong\s+/, '').replace(/^ban\s+/, '').split(/[^a-z0-9]+/).filter(Boolean);
  const all = words.map(w => w[0]).join('');
  const noVa = words.filter(w => w !== 'va').map(w => w[0]).join('');
  return [all, noVa];
}

function tgMatchDept_(dir, text) {
  const q = tgStrip_(text).replace(/^phong\s+/, '');
  if (!q) return '';
  const exact = dir.depts.find(d => tgStrip_(d) === tgStrip_(text) || tgStrip_(d).replace(/^phong\s+/, '') === q);
  if (exact) return exact;
  const byAbbr = dir.depts.find(d => tgDeptAbbrs_(d).includes(q.replace(/[^a-z0-9]/g, '')));
  if (byAbbr) return byAbbr;
  const partial = dir.depts.filter(d => tgStrip_(d).includes(q));
  return partial.length === 1 ? partial[0] : '';
}

function tgShortDept_(name) {
  return String(name || '').replace(/^Phòng\s+/i, '');
}

function tgToDate_(v) {
  if (!v) return null;
  if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v.getTime()) ? null : new Date(v.getFullYear(), v.getMonth(), v.getDate());
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  return null;
}

function tgToday_() {
  const s = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return tgToDate_(s);
}

function tgDdMm_(d) {
  if (!d) return 'không hạn';
  return ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2) + '/' + d.getFullYear();
}

/** Đọc toàn bộ nhiệm vụ */
function tgLoadTasks_(ss) {
  const sh = getTasksSheet(ss);
  if (!sh || sh.getLastRow() < 2) return [];
  const cols = Math.max(sh.getLastColumn(), 27);
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, cols).getValues();
  return rows.filter(r => r[0] && String(r[6] || '').trim()).map(r => ({
    id: String(r[0]), dept: String(r[1] || '').trim(), title: String(r[6] || '').trim(),
    lead: String(r[7] || '').trim(), deadline: tgToDate_(r[9]), priority: String(r[11] || '').trim(),
    status: String(r[12] || '').trim(), directions: r[17], parentId: String(r[22] || '').trim(),
    collabDepts: tgParseCollab_(r[24]).map(d => String(d || '').trim()), groupId: String(r[25] || '').trim(),
    refCode: String(r[26] || '').trim()
  }));
}

/**
 * Phạm vi của nhóm đang nhắn.
 * Trả về { group, dept (lọc theo phòng, '' = toàn Trung tâm), leadership }
 */
function tgScopeForChat_(cfg, msg) {
  const chatId = String(msg.chat.id);
  const topicId = msg.is_topic_message && msg.message_thread_id ? String(msg.message_thread_id) : '';
  const groups = cfg.groups.filter(g => g.active && g.chatId === chatId);
  if (!groups.length) return null;
  const g = groups.find(x => x.topicId && x.topicId === topicId) || groups.find(x => !x.topicId) || groups[0];
  return { group: g, dept: g.scope === 'dept' ? g.dept : '', leadership: g.scope !== 'dept' };
}

function tgInScope_(t, dept) {
  if (!dept) return true;
  const d = dept.toLowerCase();
  return t.dept.toLowerCase() === d || t.collabDepts.some(c => c.toLowerCase() === d);
}

function tgIsOpen_(t) {
  return !TG_DONE_STATUSES.includes(t.status);
}

/** Tên gọi ngắn: "Nguyễn Hà My" -> "Hà My" */
function tgShortName_(name) {
  const w = String(name || '').trim().split(/\s+/).filter(Boolean);
  return w.length >= 3 ? w.slice(-2).join(' ') : w.join(' ');
}

function tgDiffDays_(d, today) {
  return Math.round((d - today) / 86400000);
}

/** dd/MM (thêm năm nếu khác năm hiện tại) */
function tgDdMmShort_(d, today) {
  const s = ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2);
  return (today && d.getFullYear() !== today.getFullYear()) ? s + '/' + d.getFullYear() : s;
}

/** Chấm màu theo độ gấp của hạn: 🔴 quá hạn · 🟠 hôm nay/ngày mai · 🟡 2–7 ngày · 🟢 > 7 ngày */
function tgDueDot_(diff) {
  if (diff < 0) return '🔴';
  if (diff <= 1) return '🟠';
  if (diff <= 7) return '🟡';
  return '🟢';
}

/** Hạn nổi bật: chấm màu + chữ kiểu code */
function tgDueBadge_(t, today) {
  if (!t.deadline) return '⚪ <code>không hạn</code>';
  const diff = tgDiffDays_(t.deadline, today);
  if (!tgIsOpen_(t)) return '✔️ <code>' + tgDdMmShort_(t.deadline, today) + '</code>';
  if (diff < 0) return '🔴 <code>trễ ' + (-diff) + ' ngày</code>';
  if (diff === 0) return '🟠 <code>hôm nay</code>';
  return tgDueDot_(diff) + ' <code>' + tgDdMmShort_(t.deadline, today) + '</code>';
}

let TG_NAME_LINK_URL_ = null;
/** Đường link gắn vào tên người phụ trách để tên hiện màu xanh (mở ứng dụng) */
function tgNameLinkUrl_() {
  if (TG_NAME_LINK_URL_ === null) {
    try { TG_NAME_LINK_URL_ = String((tgReadConfig_() || {}).appUrl || ''); } catch (e) { TG_NAME_LINK_URL_ = ''; }
  }
  return TG_NAME_LINK_URL_;
}

/** Đuôi dòng: người phụ trách (tên ngắn, màu xanh) · phòng */
function tgTaskTail_(t, showDept) {
  let out = '';
  if (t.lead) {
    const name = tgEsc_(tgShortName_(t.lead));
    const url = tgNameLinkUrl_();
    out += ' ' + (url ? '<a href="' + tgEsc_(url) + '">' + name + '</a>' : '<b>' + name + '</b>');
  }
  if (showDept && t.dept) out += ' · ' + tgEsc_(tgShortDept_(t.dept));
  return out;
}

/** Một việc trên 1 dòng: hạn (màu) · tên việc · người chủ trì */
function tgTaskLine_(t, today, showDept) {
  return tgDueBadge_(t, today) + ' ' + tgEsc_(tgCut_(String(t.title || '').replace(/\s+/g, ' '), 70)) + tgTaskTail_(t, showDept);
}

/** Giữ tin dưới giới hạn 4096 ký tự của Telegram: bỏ link ở tên người trước khi phải cắt */
function tgFitLength_(text) {
  if (text.length <= 4000) return text;
  text = text.replace(/<a href="[^"]*">([^<]*)<\/a>/g, '<b>$1</b>');
  if (text.length <= 4000) return text;
  const cut = text.lastIndexOf('\n', 3900);
  return text.slice(0, cut > 0 ? cut : 3900) + '\n…';
}

function tgAppLink_(cfg) {
  return cfg && cfg.appUrl ? '<a href="' + tgEsc_(cfg.appUrl) + '">Mở ứng dụng ›</a>' : '';
}

function tgListMessage_(title, items, lineFn, cfg) {
  if (!items.length) return title + '\nKhông có việc nào.';
  const lines = [title + ' (' + items.length + ')', ''];
  items.slice(0, TG_MAX_LINES).forEach(t => lines.push(lineFn(t)));
  if (items.length > TG_MAX_LINES) lines.push('<i>… và ' + (items.length - TG_MAX_LINES) + ' việc khác</i>');
  const link = tgAppLink_(cfg);
  if (link) lines.push('', link);
  return tgFitLength_(lines.join('\n'));
}

function tgPriorityRank_(p) {
  const s = tgStrip_(p);
  return s === 'cao' ? 0 : (s === 'thap' ? 2 : 1);
}

/* ======================= ĐIỀU PHỐI LỆNH ======================= */

function tgHandleCommand_(token, cfg, msg) {
  const text = msg.text.trim();
  const m = text.match(/^\/([A-Za-z_]+)(?:@(\S+))?\s*([\s\S]*)$/);
  if (!m) return;
  const cmd = m[1].toLowerCase();
  const arg = (m[3] || '').trim();
  const known = TG_COMMANDS.some(c => c.command === cmd) || cmd === 'start' || cmd === 'help';
  if (!known) return;

  const scope = tgScopeForChat_(cfg, msg);
  if (!scope) {
    if (msg.chat.type !== 'private') {
      tgReply_(token, msg, 'Nhóm này chưa được khai báo trong ứng dụng (Cấu hình → Thông Báo Telegram). Mã nhóm: <code>' + tgEsc_(msg.chat.id) + '</code>');
    }
    return;
  }
  if (cmd === 'start' || cmd === 'help' || cmd === 'trogiup') return tgReply_(token, msg, tgHelpText_(scope));

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const dir = tgLoadDirectory_(ss);
  const sender = tgFindSender_(dir, msg.from);

  // Lệnh tra cứu: nhóm lãnh đạo có thể lọc theo phòng
  let dept = scope.dept;
  let rest = arg;
  if (scope.leadership && arg && cmd !== 'tim' && cmd !== 'nhom') {
    const d = tgMatchDept_(dir, arg);
    if (!d) return tgReply_(token, msg, 'Không tìm thấy phòng "' + tgEsc_(arg) + '".');
    dept = d; rest = '';
  }
  const tasks = tgLoadTasks_(ss);
  const today = tgToday_();
  const showDept = !dept;
  // Nhóm lãnh đạo không lọc phòng: chỉ xét nhiệm vụ Cấp 1 để gọn
  const base = tasks.filter(t => tgInScope_(t, dept) && (dept || !t.parentId));
  const where = dept ? ' · ' + tgEsc_(tgShortDept_(dept)) : ' · Toàn Trung tâm';
  let out = '';

  if (cmd === 'quahan') {
    const items = base.filter(t => tgIsOpen_(t) && t.deadline && t.deadline < today).sort((a, b) => a.deadline - b.deadline);
    out = tgListMessage_('⏰ <b>Việc quá hạn</b>' + where, items, t => tgTaskLine_(t, today, showDept), cfg);
  } else if (cmd === 'sapden') {
    const limit = new Date(today.getTime() + 7 * 86400000);
    const items = base.filter(t => tgIsOpen_(t) && t.deadline && t.deadline >= today && t.deadline <= limit).sort((a, b) => a.deadline - b.deadline);
    out = tgListMessage_('📅 <b>Đến hạn trong 7 ngày</b>' + where, items, t => tgTaskLine_(t, today, showDept), cfg);
  } else if (cmd === 'viectoi') {
    if (!sender) return tgReply_(token, msg, tgNotLinkedText_(msg));
    const me = sender.name.toLowerCase();
    const items = tasks.filter(t => tgIsOpen_(t) && t.lead.toLowerCase() === me)
      .sort((a, b) => (a.deadline ? a.deadline.getTime() : 9e15) - (b.deadline ? b.deadline.getTime() : 9e15));
    out = tgListMessage_('👤 <b>Việc của ' + tgEsc_(sender.name) + '</b>', items, t => tgTaskLine_(t, today, true), cfg);
  } else if (cmd === 'phong') {
    out = dept ? tgDeptSummary_(base, dept, today, cfg) : tgCenterSummary_(tasks, dir, today, cfg);
  } else if (cmd === 'chidao') {
    out = tgDirectionsText_(base, today, showDept, where, cfg);
  } else if (cmd === 'nhom') {
    out = tgGroupText_(ss, tasks, dept, rest, today, cfg);
  } else if (cmd === 'tim') {
    const kw = tgStrip_(rest);
    if (kw.length < 2) return tgReply_(token, msg, 'Gõ từ khóa sau lệnh, ví dụ: <code>/tim hợp đồng</code>');
    const items = base.filter(t => tgStrip_(t.title).includes(kw) || tgStrip_(t.refCode) === kw)
      .sort((a, b) => (tgIsOpen_(a) ? 0 : 1) - (tgIsOpen_(b) ? 0 : 1)).slice(0, 10);
    out = tgListMessage_('🔎 <b>Kết quả "' + tgEsc_(rest) + '"</b>' + where, items, t => tgTaskLine_(t, today, showDept) + ' <i>· ' + tgEsc_(t.status) + '</i>', cfg);
  }
  if (out) tgReply_(token, msg, out);
}

function tgHelpText_(scope) {
  const lines = ['🤖 <b>CÁC LỆNH</b>' + (scope.dept ? ' (nhóm ' + tgEsc_(tgShortDept_(scope.dept)) + ')' : '')];
  lines.push('/quahan – việc quá hạn');
  lines.push('/sapden – việc đến hạn trong 7 ngày');
  lines.push('/viectoi – việc tôi đang chủ trì');
  lines.push('/phong – tổng hợp nhanh');
  lines.push('/chidao – chỉ đạo chưa hoàn thành');
  lines.push('/nhom I.1 – tiến độ một nhóm nhiệm vụ');
  lines.push('/tim từ khóa – tìm nhiệm vụ');
  if (scope.leadership) lines.push('\nCó thể lọc theo phòng: <code>/quahan TVCGCN</code>');
  return lines.join('\n');
}

function tgNotLinkedText_(msg) {
  const u = msg.from && msg.from.username;
  return u
    ? 'Tài khoản Telegram @' + tgEsc_(u) + ' chưa được gắn với nhân sự nào. Nhờ Admin nhập "' + tgEsc_(u) + '" vào ô Tài khoản Telegram trong Cấu hình → Nhân sự.'
    : 'Tài khoản Telegram của bạn chưa đặt tên người dùng (@username). Hãy đặt trong Cài đặt Telegram, rồi nhờ Admin nhập vào Cấu hình → Nhân sự.';
}

/* ======================= TỔNG HỢP ======================= */

function tgCounts_(list, today) {
  const c = { total: list.length, done: 0, doing: 0, overdue: 0, late: 0 };
  list.forEach(t => {
    if (t.status === 'Đã hoàn thành') c.done++;
    else if (t.status !== 'Hủy') {
      c.doing++;
      if (t.deadline && t.deadline < today) c.overdue++;
      if (t.status === 'Chậm tiến độ') c.late++;
    }
  });
  return c;
}

function tgDeptSummary_(list, dept, today, cfg) {
  const c = tgCounts_(list, today);
  const lines = ['📊 <b>Tổng hợp · ' + tgEsc_(tgShortDept_(dept)) + '</b>'];
  lines.push('🔵 Đang làm <b>' + c.doing + '</b> · ✅ Xong <b>' + c.done + '</b> · 🔴 Quá hạn <b>' + c.overdue + '</b> · 🟠 Chậm <b>' + c.late + '</b>');
  const top = list.filter(tgIsOpen_).sort((a, b) => tgPriorityRank_(a.priority) - tgPriorityRank_(b.priority) || ((a.deadline ? a.deadline.getTime() : 9e15) - (b.deadline ? b.deadline.getTime() : 9e15))).slice(0, 5);
  if (top.length) {
    lines.push('\n<b>5 việc ưu tiên nhất</b>');
    top.forEach(t => lines.push(tgTaskLine_(t, today, false)));
  }
  if (cfg.appUrl) lines.push('', tgAppLink_(cfg));
  return lines.join('\n');
}

function tgCenterSummary_(tasks, dir, today, cfg) {
  const lv1 = tasks.filter(t => !t.parentId);
  const lines = ['📊 <b>Tổng hợp toàn Trung tâm</b> <i>(nhiệm vụ Cấp 1)</i>'];
  const c = tgCounts_(lv1, today);
  lines.push('🔵 Đang làm <b>' + c.doing + '</b> · ✅ Xong <b>' + c.done + '</b> · 🔴 Quá hạn <b>' + c.overdue + '</b>');
  lines.push('');
  const depts = Array.from(new Set(lv1.map(t => t.dept).filter(Boolean)));
  depts.sort((a, b) => tgCounts_(lv1.filter(t => t.dept === b), today).overdue - tgCounts_(lv1.filter(t => t.dept === a), today).overdue);
  depts.forEach(d => {
    const dc = tgCounts_(lv1.filter(t => t.dept === d), today);
    lines.push((dc.overdue ? '🔴' : '🟢') + ' <b>' + tgEsc_(tgShortDept_(d)) + '</b>: ' + dc.doing + ' đang làm · ' + dc.done + ' xong' + (dc.overdue ? ' · <b>' + dc.overdue + ' quá hạn</b>' : ''));
  });
  if (cfg.appUrl) lines.push('', tgAppLink_(cfg));
  return lines.join('\n');
}

function tgDirectionsText_(list, today, showDept, where, cfg) {
  const items = [];
  list.forEach(t => {
    let dirs = [];
    try { dirs = typeof t.directions === 'string' && t.directions.trim() ? JSON.parse(t.directions) : (Array.isArray(t.directions) ? t.directions : []); } catch (e) { dirs = []; }
    dirs.forEach(d => {
      if (d && d.execStatus !== 'Đã hoàn thành') items.push({ t: t, d: d, dl: tgToDate_(d.deadline) });
    });
  });
  items.sort((a, b) => (a.dl ? a.dl.getTime() : 9e15) - (b.dl ? b.dl.getTime() : 9e15));
  return tgListMessage_('📌 <b>Chỉ đạo chưa hoàn thành</b>' + where, items, x => {
    const badge = tgDueBadge_({ deadline: x.dl, status: '' }, today);
    return badge + ' "' + tgEsc_(tgCut_(x.d.text, 100)) + '" – ' + tgEsc_(tgShortName_(x.d.author || '')) +
      '\n      ↳ ' + tgEsc_(tgCut_(x.t.title, 60)) + (showDept ? ' · ' + tgEsc_(tgShortDept_(x.t.dept)) : '') +
      ' · <i>' + tgEsc_(x.d.execStatus || 'Chưa phản hồi') + '</i>';
  }, cfg);
}

function tgGroupText_(ss, tasks, dept, code, today, cfg) {
  const groups = (typeof readTaskGroups_ === 'function') ? readTaskGroups_(ss) : [];
  if (!code) {
    return 'Gõ mã nhóm sau lệnh, ví dụ <code>/nhom I.1</code>. Các nhóm: ' + tgEsc_(groups.filter(g => g.active !== false && g.code).map(g => g.code).join(', '));
  }
  const q = tgStrip_(code);
  const g = groups.find(x => tgStrip_(x.code) === q) || groups.find(x => tgStrip_(x.name).includes(q));
  if (!g) return 'Không tìm thấy nhóm nhiệm vụ "' + tgEsc_(code) + '".';
  const list = tasks.filter(t => t.groupId === g.id && !t.parentId && tgInScope_(t, dept));
  const c = tgCounts_(list, today);
  const pct = c.total ? Math.round(c.done * 100 / Math.max(1, c.total - list.filter(t => t.status === 'Hủy').length)) : 0;
  const lines = ['🗂 <b>Nhóm ' + tgEsc_(g.code ? g.code + '. ' : '') + tgEsc_(g.name) + '</b>' + (dept ? ' · ' + tgEsc_(tgShortDept_(dept)) : '')];
  lines.push('Tổng <b>' + c.total + '</b> · ✅ Xong <b>' + c.done + '</b> (' + pct + '%) · 🔵 Đang làm <b>' + c.doing + '</b> · 🔴 Quá hạn <b>' + c.overdue + '</b>');
  const late = list.filter(t => tgIsOpen_(t) && t.deadline && t.deadline < today).sort((a, b) => a.deadline - b.deadline).slice(0, 5);
  if (late.length) {
    lines.push('\n<b>Việc quá hạn</b>');
    late.forEach(t => lines.push(tgTaskLine_(t, today, !dept)));
  }
  if (cfg.appUrl) lines.push('', tgAppLink_(cfg));
  return lines.join('\n');
}
