/**
 * TelegramBot.js - Lệnh trong nhóm Telegram (đọc tin mỗi phút, trả kết quả ngay trong nhóm)
 *
 * Tra cứu: /quahan /sapden /viectoi /phong /chidao /nhom /tim /trogiup
 * Thao tác: /nv (tạo nhiệm vụ), /huy (xóa nhiệm vụ vừa tạo nhầm trong 10 phút)
 *
 * - Chỉ trả lời trong các nhóm đã khai báo ở Cấu hình → Thông Báo Telegram.
 * - Nhóm phòng: kết quả chỉ gồm việc của phòng (chủ trì hoặc phối hợp).
 * - Nhóm Ban lãnh đạo / Toàn Trung tâm: toàn Trung tâm, có thể lọc theo phòng (vd: /quahan TVCGCN).
 * - Người nhắn được nhận diện qua cột "Tài khoản Telegram" (Config cột AE) của nhân sự.
 */

const TG_PROP_OFFSET = 'TG_UPDATE_OFFSET';
const TG_PROP_SEEN = 'TG_SEEN_CHATS';
const TG_PROP_CREATED = 'TG_CREATED_TASKS';
const TG_MAX_LINES = 15;
const TG_UNDO_MS = 10 * 60 * 1000;
const TG_DONE_STATUSES = ['Đã hoàn thành', 'Hủy'];

// Khi tạo nhiệm vụ từ một nhóm, không gửi thêm tin "Nhiệm vụ mới" vào chính nhóm đó (bot đã trả lời rồi)
var TG_SUPPRESS_CHAT_ = '';

const TG_COMMANDS = [
  { command: 'quahan', description: 'Việc quá hạn' },
  { command: 'sapden', description: 'Việc đến hạn trong 7 ngày tới' },
  { command: 'viectoi', description: 'Việc tôi đang chủ trì' },
  { command: 'phong', description: 'Tổng hợp nhanh của phòng' },
  { command: 'chidao', description: 'Chỉ đạo chưa hoàn thành' },
  { command: 'nhom', description: 'Tiến độ một nhóm nhiệm vụ, vd: /nhom I.1' },
  { command: 'tim', description: 'Tìm nhiệm vụ theo từ khóa' },
  { command: 'nv', description: 'Tạo nhiệm vụ: /nv Nội dung | Chủ trì | hạn 20/12 | cao' },
  { command: 'huy', description: 'Xóa nhiệm vụ vừa tạo nhầm (trong 10 phút)' },
  { command: 'trogiup', description: 'Danh sách lệnh' }
];

/* ======================= VÒNG ĐỌC TIN ======================= */

/** Chạy theo lịch mỗi phút */
function processTelegramUpdates() {
  const cfg = tgReadConfig_();
  if (!cfg.enabled) return;
  const token = tgGetToken_();
  if (!token) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const offset = Number(props.getProperty(TG_PROP_OFFSET) || 0);
    const res = tgCallApi_(token, 'getUpdates', { offset: offset || undefined, timeout: 0, limit: 50, allowed_updates: ['message', 'my_chat_member'] });
    if (!res.ok || !Array.isArray(res.result) || !res.result.length) return;
    let maxId = offset - 1;
    res.result.forEach(u => {
      maxId = Math.max(maxId, Number(u.update_id));
      try { tgRememberChat_(u); } catch (e) {}
      const msg = u.message;
      if (!msg || typeof msg.text !== 'string' || msg.text.charAt(0) !== '/') return;
      try {
        tgHandleCommand_(token, cfg, msg);
      } catch (e) {
        console.warn('Lỗi xử lý lệnh Telegram:', e);
        tgReply_(token, msg, '⚠️ Có lỗi khi xử lý lệnh: ' + tgEsc_(String(e && e.message || e)));
      }
    });
    // Ghi offset sau khi xử lý để không xử lý lại
    props.setProperty(TG_PROP_OFFSET, String(maxId + 1));
  } finally {
    lock.releaseLock();
  }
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

function tgEnsureCommandTrigger_() {
  try {
    const exists = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'processTelegramUpdates');
    if (!exists) ScriptApp.newTrigger('processTelegramUpdates').timeBased().everyMinutes(1).create();
  } catch (e) {
    console.warn('Không tạo được lịch đọc lệnh Telegram:', e);
  }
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
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').trim();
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
  const u = String((from && from.username) || '').toLowerCase();
  if (!u) return null;
  return dir.staff.find(s => s.active && s.telegram && s.telegram === u) || null;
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

function tgTaskLine_(t, today, showDept) {
  const parts = ['• ' + tgEsc_(tgCut_(t.title, 110))];
  const meta = [];
  if (showDept) meta.push(tgEsc_(tgShortDept_(t.dept)));
  if (t.lead) meta.push(tgEsc_(t.lead));
  if (t.deadline) {
    const diff = Math.round((t.deadline - today) / 86400000);
    meta.push(tgDdMm_(t.deadline) + (diff < 0 && tgIsOpen_(t) ? ' <b>(trễ ' + (-diff) + ' ngày)</b>' : (diff === 0 ? ' (hôm nay)' : '')));
  }
  if (meta.length) parts.push('\n   ' + meta.join(' · '));
  return parts.join('');
}

function tgListMessage_(title, items, lineFn, cfg) {
  if (!items.length) return title + '\nKhông có việc nào.';
  const lines = [title + ' (' + items.length + ')'];
  items.slice(0, TG_MAX_LINES).forEach(t => lines.push(lineFn(t)));
  if (items.length > TG_MAX_LINES) lines.push('… và ' + (items.length - TG_MAX_LINES) + ' việc khác');
  if (cfg.appUrl) lines.push('🔗 <a href="' + tgEsc_(cfg.appUrl) + '">Mở ứng dụng để xem đầy đủ</a>');
  return lines.join('\n');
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

  if (cmd === 'nv') return tgReply_(token, msg, tgCmdCreate_(token, cfg, msg, scope, dir, sender, arg));
  if (cmd === 'huy') return tgReply_(token, msg, tgCmdUndo_(msg, sender));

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
  const where = dept ? ' – ' + tgEsc_(tgShortDept_(dept)) : ' – Toàn Trung tâm';
  let out = '';

  if (cmd === 'quahan') {
    const items = base.filter(t => tgIsOpen_(t) && t.deadline && t.deadline < today).sort((a, b) => a.deadline - b.deadline);
    out = tgListMessage_('⏰ <b>VIỆC QUÁ HẠN' + where + '</b>', items, t => tgTaskLine_(t, today, showDept), cfg);
  } else if (cmd === 'sapden') {
    const limit = new Date(today.getTime() + 7 * 86400000);
    const items = base.filter(t => tgIsOpen_(t) && t.deadline && t.deadline >= today && t.deadline <= limit).sort((a, b) => a.deadline - b.deadline);
    out = tgListMessage_('📅 <b>ĐẾN HẠN TRONG 7 NGÀY' + where + '</b>', items, t => tgTaskLine_(t, today, showDept), cfg);
  } else if (cmd === 'viectoi') {
    if (!sender) return tgReply_(token, msg, tgNotLinkedText_(msg));
    const me = sender.name.toLowerCase();
    const items = tasks.filter(t => tgIsOpen_(t) && t.lead.toLowerCase() === me)
      .sort((a, b) => (a.deadline ? a.deadline.getTime() : 9e15) - (b.deadline ? b.deadline.getTime() : 9e15));
    out = tgListMessage_('👤 <b>VIỆC CỦA ' + tgEsc_(sender.name.toUpperCase()) + '</b>', items, t => tgTaskLine_(t, today, true), cfg);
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
    out = tgListMessage_('🔎 <b>KẾT QUẢ "' + tgEsc_(rest) + '"' + where + '</b>', items, t => tgTaskLine_(t, today, showDept) + ' · <i>' + tgEsc_(t.status) + '</i>', cfg);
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
  lines.push('/nv Nội dung | Chủ trì | hạn 20/12 | cao – tạo nhiệm vụ' + (scope.leadership ? ' (thêm <code>| phòng TVCGCN</code>)' : ''));
  lines.push('/huy – xóa nhiệm vụ vừa tạo nhầm (trong 10 phút)');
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
  const lines = ['📊 <b>TỔNG HỢP – ' + tgEsc_(tgShortDept_(dept).toUpperCase()) + '</b>'];
  lines.push('Đang làm: <b>' + c.doing + '</b> · Hoàn thành: <b>' + c.done + '</b> · Quá hạn: <b>' + c.overdue + '</b> · Chậm tiến độ: <b>' + c.late + '</b>');
  const top = list.filter(tgIsOpen_).sort((a, b) => tgPriorityRank_(a.priority) - tgPriorityRank_(b.priority) || ((a.deadline ? a.deadline.getTime() : 9e15) - (b.deadline ? b.deadline.getTime() : 9e15))).slice(0, 5);
  if (top.length) {
    lines.push('\n<b>5 việc ưu tiên nhất:</b>');
    top.forEach(t => lines.push(tgTaskLine_(t, today, false)));
  }
  if (cfg.appUrl) lines.push('🔗 <a href="' + tgEsc_(cfg.appUrl) + '">Mở ứng dụng</a>');
  return lines.join('\n');
}

function tgCenterSummary_(tasks, dir, today, cfg) {
  const lv1 = tasks.filter(t => !t.parentId);
  const lines = ['📊 <b>TỔNG HỢP TOÀN TRUNG TÂM</b> (nhiệm vụ Cấp 1)'];
  const c = tgCounts_(lv1, today);
  lines.push('Đang làm: <b>' + c.doing + '</b> · Hoàn thành: <b>' + c.done + '</b> · Quá hạn: <b>' + c.overdue + '</b>');
  lines.push('');
  const depts = Array.from(new Set(lv1.map(t => t.dept).filter(Boolean)));
  depts.sort((a, b) => tgCounts_(lv1.filter(t => t.dept === b), today).overdue - tgCounts_(lv1.filter(t => t.dept === a), today).overdue);
  depts.forEach(d => {
    const dc = tgCounts_(lv1.filter(t => t.dept === d), today);
    lines.push('• ' + tgEsc_(tgShortDept_(d)) + ': ' + dc.doing + ' đang làm, ' + dc.done + ' xong' + (dc.overdue ? ', <b>' + dc.overdue + ' quá hạn</b>' : ''));
  });
  if (cfg.appUrl) lines.push('🔗 <a href="' + tgEsc_(cfg.appUrl) + '">Mở ứng dụng</a>');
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
  return tgListMessage_('📌 <b>CHỈ ĐẠO CHƯA HOÀN THÀNH' + where + '</b>', items, x => {
    const late = x.dl && x.dl < today;
    return '• "' + tgEsc_(tgCut_(x.d.text, 120)) + '" – ' + tgEsc_(x.d.author || '') +
      '\n   Việc: ' + tgEsc_(tgCut_(x.t.title, 80)) + (showDept ? ' (' + tgEsc_(tgShortDept_(x.t.dept)) + ')' : '') +
      ' · ' + tgEsc_(x.d.execStatus || 'Chưa phản hồi') + (x.dl ? ' · hạn BC ' + tgDdMm_(x.dl) + (late ? ' <b>(trễ)</b>' : '') : '');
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
  const lines = ['🗂 <b>NHÓM ' + tgEsc_(g.code ? g.code + '. ' : '') + tgEsc_(g.name) + '</b>' + (dept ? ' – ' + tgEsc_(tgShortDept_(dept)) : '')];
  lines.push('Tổng: <b>' + c.total + '</b> · Hoàn thành: <b>' + c.done + '</b> (' + pct + '%) · Đang làm: <b>' + c.doing + '</b> · Quá hạn: <b>' + c.overdue + '</b>');
  const late = list.filter(t => tgIsOpen_(t) && t.deadline && t.deadline < today).sort((a, b) => a.deadline - b.deadline).slice(0, 5);
  if (late.length) {
    lines.push('\n<b>Việc quá hạn:</b>');
    late.forEach(t => lines.push(tgTaskLine_(t, today, !dept)));
  }
  if (cfg.appUrl) lines.push('🔗 <a href="' + tgEsc_(cfg.appUrl) + '">Mở ứng dụng</a>');
  return lines.join('\n');
}

/* ======================= /nv TẠO NHIỆM VỤ ======================= */

function tgParseDeadline_(s, today) {
  const m = String(s).match(/(\d{1,2})\s*[\/\-.]\s*(\d{1,2})(?:\s*[\/\-.]\s*(\d{2,4}))?/);
  if (!m) return null;
  const d = Number(m[1]), mo = Number(m[2]);
  let y = m[3] ? Number(m[3]) : today.getFullYear();
  if (y < 100) y += 2000;
  if (d < 1 || d > 31 || mo < 1 || mo > 12) return null;
  let dt = new Date(y, mo - 1, d);
  if (dt.getDate() !== d) return null;
  if (!m[3] && dt < today) dt = new Date(y + 1, mo - 1, d); // "20/01" gõ vào tháng 12 -> năm sau
  return dt;
}

function tgFindStaffByName_(dir, text) {
  const q = tgStrip_(String(text).replace(/^@+/, ''));
  if (!q) return { match: null, many: [] };
  const act = dir.staff.filter(s => s.active);
  const exact = act.find(s => tgStrip_(s.name) === q || (s.telegram && s.telegram === q));
  if (exact) return { match: exact, many: [] };
  const part = act.filter(s => tgStrip_(s.name).endsWith(' ' + q) || tgStrip_(s.name).includes(q));
  if (part.length === 1) return { match: part[0], many: [] };
  return { match: null, many: part };
}

function tgYmd_(d) {
  return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
}

function tgCmdCreate_(token, cfg, msg, scope, dir, sender, arg) {
  if (!sender) return tgNotLinkedText_(msg);
  const parts = arg.split('|').map(p => p.trim()).filter(Boolean);
  if (!parts.length) {
    return 'Cú pháp: <code>/nv Nội dung | Chủ trì | hạn 20/12 | cao</code>' + (scope.leadership ? ' và thêm <code>| phòng TVCGCN</code>' : '') + '\nChỉ phần nội dung là bắt buộc.';
  }
  const today = tgToday_();
  const title = parts[0];
  if (title.length < 5) return 'Nội dung nhiệm vụ quá ngắn.';
  let deadline = new Date(today.getTime() + 15 * 86400000);
  let priority = 'Trung bình';
  let lead = null;
  let dept = scope.dept;
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    const ps = tgStrip_(p);
    if (/^(han|deadline)\b/.test(ps) || /^\d{1,2}\s*[\/\-.]\s*\d{1,2}/.test(ps)) {
      if (/khong\s*han/.test(ps)) { deadline = null; continue; }
      const dl = tgParseDeadline_(p, today);
      if (!dl) return 'Không hiểu hạn "' + tgEsc_(p) + '". Ghi dạng <code>hạn 20/12</code> hoặc <code>hạn 20/12/2026</code>.';
      deadline = dl;
    } else if (/^(uu tien\s*)?(cao|thap|trung binh)$/.test(ps)) {
      priority = ps.includes('cao') ? 'Cao' : (ps.includes('thap') ? 'Thấp' : 'Trung bình');
    } else if (/^phong\b/.test(ps)) {
      const d = tgMatchDept_(dir, p);
      if (!d) return 'Không tìm thấy phòng "' + tgEsc_(p) + '".';
      if (!scope.leadership && d.toLowerCase() !== String(scope.dept).toLowerCase()) return 'Trong nhóm phòng chỉ tạo được nhiệm vụ của phòng mình.';
      dept = d;
    } else {
      const f = tgFindStaffByName_(dir, p);
      if (!f.match) {
        return f.many.length
          ? 'Có nhiều người khớp "' + tgEsc_(p) + '": ' + tgEsc_(f.many.slice(0, 5).map(s => s.name).join(', ')) + '. Hãy ghi đầy đủ họ tên.'
          : 'Không tìm thấy nhân sự "' + tgEsc_(p) + '". Ghi đúng họ tên như trong ứng dụng.';
      }
      lead = f.match;
    }
  }
  if (!dept) return 'Nhóm này cần ghi phòng chủ trì, ví dụ <code>| phòng TVCGCN</code>.';
  if (!lead) {
    if (String(sender.dept).toLowerCase() === String(dept).toLowerCase()) lead = sender;
    else {
      // BGĐ / Admin giao cho phòng khác mà không ghi chủ trì: giao cho Trưởng phòng của phòng đó
      lead = dir.staff.find(s => s.active && s.role === 'Trưởng phòng' && String(s.dept).toLowerCase() === String(dept).toLowerCase()) || null;
      if (!lead) return 'Hãy ghi người chủ trì, ví dụ <code>/nv Nội dung | Nguyễn Văn A | phòng TVCGCN</code>.';
    }
  }

  // Quyền: Admin / BGĐ tạo cho mọi phòng; người khác chỉ cho phòng mình
  const isAdmin = sender.role === 'Admin';
  const isBgd = tgIsDirectorateRole_(sender.role);
  if (!isAdmin && !isBgd && String(sender.dept).toLowerCase() !== String(dept).toLowerCase()) {
    return 'Bạn chỉ được tạo nhiệm vụ cho phòng mình (' + tgEsc_(sender.dept || 'chưa có phòng') + ').';
  }
  if (lead !== sender && !isAdmin && !isBgd && !isDeptLeadershipRoleServer(sender)) {
    return 'Chỉ Lãnh đạo phòng, Ban Giám đốc hoặc Admin mới giao việc cho người khác. Bỏ phần chủ trì để tự nhận việc.';
  }

  const now = new Date();
  const y = now.getFullYear(), mo = now.getMonth() + 1;
  const startOfYear = new Date(y, 0, 1);
  const week = Math.max(1, Math.min(52, Math.ceil(((tgToday_() - startOfYear) / 86400000 + startOfYear.getDay() + 1) / 7)));
  const taskData = {
    department: dept, workType: 'Theo kế hoạch', year: y, month: mo, week: week,
    title: title, lead: lead.name, collab: '', deadline: deadline ? tgYmd_(deadline) : '',
    actualDate: '', priority: priority, status: 'Đang thực hiện', result: '', product: '', issues: '', solution: '',
    directionsList: [], weight: 3, watchers: [], checklist: [], collabDepartments: [],
    assignedBy: sender.name, sourceNote: 'Tạo từ Telegram'
  };
  let res;
  TG_SUPPRESS_CHAT_ = String(msg.chat.id);
  try {
    res = saveTaskToSheet(taskData, { name: sender.name, role: sender.role, dept: sender.dept });
  } finally {
    TG_SUPPRESS_CHAT_ = '';
  }
  if (!res || !res.success) return '⚠️ Không tạo được nhiệm vụ.';
  tgRememberCreated_(msg, res.taskId, sender.name);

  return '✅ <b>Đã tạo nhiệm vụ</b>: ' + tgEsc_(title) +
    '\nPhòng: ' + tgEsc_(tgShortDept_(dept)) + ' · Chủ trì: ' + tgEsc_(lead.name) +
    '\nHạn: ' + (deadline ? tgDdMm_(deadline) : 'không hạn') + ' · Ưu tiên: ' + tgEsc_(priority) +
    '\n<i>Tạo nhầm? Trả lời tin này bằng /huy trong 10 phút.</i>';
}

/* ======================= /huy ======================= */

function tgLoadCreated_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(TG_PROP_CREATED) || '[]'); } catch (e) { return []; }
}

function tgSaveCreated_(list) {
  const cutoff = Date.now() - TG_UNDO_MS;
  PropertiesService.getScriptProperties().setProperty(TG_PROP_CREATED, JSON.stringify(list.filter(x => x.at >= cutoff).slice(-30)));
}

function tgRememberCreated_(msg, taskId, byName) {
  const list = tgLoadCreated_();
  list.push({ chatId: String(msg.chat.id), cmdMsgId: msg.message_id, taskId: String(taskId), by: byName, at: Date.now() });
  tgSaveCreated_(list);
}

function tgCmdUndo_(msg, sender) {
  if (!sender) return tgNotLinkedText_(msg);
  const list = tgLoadCreated_();
  const cutoff = Date.now() - TG_UNDO_MS;
  const chatId = String(msg.chat.id);
  const mine = list.filter(x => x.chatId === chatId && x.by === sender.name && x.at >= cutoff);
  let target = null;
  const rep = msg.reply_to_message;
  if (rep) {
    // Trả lời tin xác nhận của bot (tin này trả lời lệnh /nv gốc) hoặc trả lời chính lệnh /nv
    const origId = rep.reply_to_message ? rep.reply_to_message.message_id : rep.message_id;
    target = mine.find(x => x.cmdMsgId === origId) || null;
    if (!target && list.some(x => x.chatId === chatId && x.cmdMsgId === origId)) return 'Chỉ người tạo mới hủy được nhiệm vụ này.';
  } else {
    target = mine[mine.length - 1] || null;
  }
  if (!target) return 'Không có nhiệm vụ nào bạn tạo trong 10 phút qua để hủy.';
  const res = deleteTaskFromSheet(target.taskId, { name: sender.name, role: sender.role, dept: sender.dept });
  tgSaveCreated_(list.filter(x => x !== target && !(x.taskId === target.taskId)));
  if (!res || !res.success) return '⚠️ Không xóa được: ' + tgEsc_((res && res.message) || 'lỗi không rõ');
  try { logSystemAction('Quản lý nhiệm vụ', target.taskId, 'Xóa nhiệm vụ', 'Hủy từ Telegram (/huy)', { name: sender.name, role: sender.role }); } catch (e) {}
  return '🗑 Đã hủy nhiệm vụ vừa tạo.';
}
