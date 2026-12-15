/**
 * DigestService.js - C1: Bản tin sáng hằng ngày (chỉ gửi đi, không nhận lệnh)
 *
 * - Nhóm Telegram của phòng: việc quá hạn, đến hạn trong 3 ngày, đề nghị gia hạn chờ duyệt của phòng.
 * - Nhóm Ban lãnh đạo / Toàn Trung tâm: tổng hợp theo phòng + việc BGĐ giao đã quá hạn + gia hạn chờ BGĐ duyệt.
 * - Email (tùy chọn): mỗi người nhận danh sách việc mình chủ trì đã quá hạn hoặc đến hạn trong 3 ngày.
 * - Chạy bằng lịch mỗi giờ (runDailyDigest); mỗi ngày chỉ gửi một lần, từ giờ đã cài đặt.
 * - Cấu hình nằm trong TG_CONFIG.digest (tab "8. Thông Báo Telegram").
 */

const DIGEST_PROP_LAST = 'DIGEST_LAST_SENT';
const DIGEST_DUE_DAYS = 3;
const DIGEST_MAX_LINES = 10;

function digestDefaults_() {
  return { enabled: false, hour: 7, workdaysOnly: true, email: false };
}

function digestClean_(d) {
  const x = Object.assign(digestDefaults_(), d || {});
  let h = Number(x.hour);
  if (!(h >= 5 && h <= 11)) h = 7;
  return { enabled: x.enabled === true, hour: Math.floor(h), workdaysOnly: x.workdaysOnly !== false, email: x.email === true };
}

/** Lịch chạy mỗi giờ (tạo khi bật bản tin) */
function digestEnsureTrigger_(on) {
  try {
    const triggers = ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'runDailyDigest');
    if (on && triggers.length === 0) ScriptApp.newTrigger('runDailyDigest').timeBased().everyHours(1).create();
    if (!on) triggers.forEach(t => ScriptApp.deleteTrigger(t));
  } catch (e) {
    console.warn('Không tạo được lịch bản tin:', e);
  }
}

/** Gọi bởi lịch mỗi giờ. An toàn khi bị gọi nhiều lần: mỗi ngày chỉ gửi một lần, và không gửi trước giờ cài đặt. */
function runDailyDigest() {
  const cfg = tgReadConfig_();
  const dg = cfg.digest;
  if (!dg.enabled) return;
  const tz = Session.getScriptTimeZone();
  const now = new Date();
  const hour = Number(Utilities.formatDate(now, tz, 'H'));
  const today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const p = today.split('-').map(Number);
  const dow = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay(); // 0 = Chủ nhật, 6 = Thứ 7
  if (hour < dg.hour) return;
  if (dg.workdaysOnly && (dow === 0 || dow === 6)) return;
  const props = PropertiesService.getScriptProperties();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    if (props.getProperty(DIGEST_PROP_LAST) === today) return;
    props.setProperty(DIGEST_PROP_LAST, today);
  } finally {
    lock.releaseLock();
  }
  digestSendAll_(cfg, false);
}

/** Admin: gửi thử bản tin ngay (không tính vào lần gửi trong ngày) */
function sendDigestNow(currentUser) {
  assertApiCall_();
  if (!isAdminRoleServer(currentUser)) throw new Error('Chỉ Admin mới được gửi bản tin!');
  const cfg = tgReadConfig_();
  const r = digestSendAll_(cfg, true);
  return { success: true, telegram: r.telegram, email: r.email };
}

function digestLoadData_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = getTasksSheet(ss);
  const tasks = [];
  if (sh && sh.getLastRow() >= 2) {
    const cols = Math.max(sh.getLastColumn(), 29);
    sh.getRange(2, 1, sh.getLastRow() - 1, cols).getValues().forEach(r => {
      if (!r[0] || !String(r[6] || '').trim()) return;
      const ext = extParse_(r[28]);
      tasks.push({
        id: String(r[0]), dept: String(r[1] || '').trim(), title: String(r[6] || '').trim(),
        lead: String(r[7] || '').trim(), deadline: tgToDate_(r[9]), status: String(r[12] || '').trim(),
        parentId: String(r[22] || '').trim(), assignedBy: String(r[23] || '').trim(),
        collabDepts: tgParseCollab_(r[24]).map(d => String(d || '').trim()),
        pendingExt: ext.requests.find(q => q.state === 'pending') || null, row: r
      });
    });
  }
  const staff = [];
  const cfgSheet = getConfigSheet(ss);
  if (cfgSheet && cfgSheet.getLastRow() >= 2) {
    cfgSheet.getDataRange().getValues().slice(1).forEach(r => {
      const name = String(r[1] || '').trim();
      if (!name) return;
      staff.push({ name: name, role: String(r[2] || '').trim(), dept: String(r[3] || '').trim(), email: String(r[18] || '').trim() });
    });
  }
  return { tasks: tasks, staff: staff };
}

function digestOpen_(t) {
  return !['Đã hoàn thành', 'Hủy', 'Tạm dừng'].includes(t.status);
}

function digestBuckets_(list, today) {
  const limit = new Date(today.getTime() + DIGEST_DUE_DAYS * 86400000);
  const open = list.filter(digestOpen_);
  const overdue = open.filter(t => t.deadline && t.deadline < today).sort((a, b) => a.deadline - b.deadline);
  const dueSoon = open.filter(t => t.deadline && t.deadline >= today && t.deadline <= limit).sort((a, b) => a.deadline - b.deadline);
  return { overdue: overdue, dueSoon: dueSoon };
}

function digestLines_(items, today, showDept) {
  const out = items.slice(0, DIGEST_MAX_LINES).map(t => tgTaskLine_({ title: t.title, dept: t.dept, lead: t.lead, deadline: t.deadline, status: t.status }, today, showDept));
  if (items.length > DIGEST_MAX_LINES) out.push('… và ' + (items.length - DIGEST_MAX_LINES) + ' việc khác');
  return out;
}

function digestSendAll_(cfg, isTest) {
  const result = { telegram: 0, email: 0 };
  const data = digestLoadData_();
  const today = tgToday_();
  const dateLabel = tgDdMm_(today);
  const bgdNames = (typeof tgDirectorateNames_ === 'function') ? tgDirectorateNames_() : [];
  const prefix = isTest ? '🧪 <i>Gửi thử</i>\n' : '';

  // ---------- Telegram ----------
  const token = tgGetToken_();
  if (cfg.enabled && token) {
    const sent = {};
    cfg.groups.forEach(g => {
      if (!g.active || !g.events || g.events.daily_digest === false) return;
      const key = g.chatId + '|' + (g.topicId || '');
      if (sent[key]) return;
      let text = '';
      if (g.scope === 'dept') {
        const d = g.dept.toLowerCase();
        const mine = data.tasks.filter(t => t.dept.toLowerCase() === d);
        const b = digestBuckets_(mine, today);
        const pend = mine.filter(t => t.pendingExt);
        if (!b.overdue.length && !b.dueSoon.length && !pend.length) return;
        const lines = [prefix + '☀️ <b>Bản tin sáng ' + dateLabel + '</b> · ' + tgEsc_(tgShortDept_(g.dept))];
        if (b.overdue.length) { lines.push('\n⏰ <b>Quá hạn (' + b.overdue.length + ')</b>'); lines.push.apply(lines, digestLines_(b.overdue, today, false)); }
        if (b.dueSoon.length) { lines.push('\n📅 <b>Đến hạn trong ' + DIGEST_DUE_DAYS + ' ngày (' + b.dueSoon.length + ')</b>'); lines.push.apply(lines, digestLines_(b.dueSoon, today, false)); }
        if (pend.length) lines.push('\n🕒 Đề nghị gia hạn chờ duyệt: <b>' + pend.length + '</b>');
        text = lines.join('\n');
      } else {
        const lv1 = data.tasks.filter(t => !t.parentId);
        const byDept = {};
        lv1.forEach(t => {
          if (!byDept[t.dept]) byDept[t.dept] = [];
          byDept[t.dept].push(t);
        });
        const rows = [];
        Object.keys(byDept).sort().forEach(dep => {
          const b = digestBuckets_(byDept[dep], today);
          if (b.overdue.length || b.dueSoon.length) rows.push((b.overdue.length ? '🔴' : '🟡') + ' <b>' + tgEsc_(tgShortDept_(dep)) + '</b>: quá hạn <b>' + b.overdue.length + '</b> · sắp đến hạn ' + b.dueSoon.length);
        });
        const bgdOver = digestBuckets_(lv1.filter(t => t.assignedBy && bgdNames.includes(t.assignedBy.toLowerCase())), today).overdue;
        const pendBgd = lv1.filter(t => t.pendingExt && t.assignedBy && bgdNames.includes(t.assignedBy.toLowerCase()));
        const lines = [prefix + '☀️ <b>Bản tin sáng ' + dateLabel + '</b> · Toàn Trung tâm'];
        lines.push(rows.length ? '\n<b>Theo phòng (nhiệm vụ Cấp 1)</b>\n' + rows.join('\n') : '\nKhông có việc Cấp 1 quá hạn hay sắp đến hạn.');
        if (bgdOver.length) { lines.push('\n👑 <b>Việc BGĐ giao đã quá hạn (' + bgdOver.length + ')</b>'); lines.push.apply(lines, digestLines_(bgdOver, today, true)); }
        if (pendBgd.length) lines.push('\n🕒 Đề nghị gia hạn chờ BGĐ duyệt: <b>' + pendBgd.length + '</b>');
        text = lines.join('\n');
      }
      if (cfg.appUrl) text += '\n\n<a href="' + tgEsc_(cfg.appUrl) + '">Mở ứng dụng ›</a>';
      if (text.length > 4000) text = text.slice(0, 3990) + '…';
      sent[key] = true;
      tgDispatch_([g], text);
      result.telegram++;
    });
  }

  // ---------- Email cá nhân ----------
  if (cfg.digest.email) {
    data.staff.forEach(s => {
      if (!s.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.email)) return;
      const mine = data.tasks.filter(t => t.lead.toLowerCase() === s.name.toLowerCase());
      const b = digestBuckets_(mine, today);
      if (!b.overdue.length && !b.dueSoon.length) return;
      const li = (t) => '<li>' + tgEsc_(t.title) + ' – hạn <b>' + tgDdMm_(t.deadline) + '</b></li>';
      let html = '<p>Chào ' + tgEsc_(s.name) + ',</p><p>Bản tin công việc ngày ' + dateLabel + ':</p>';
      if (b.overdue.length) html += '<p style="color:#b91c1c"><b>Quá hạn (' + b.overdue.length + ')</b></p><ul>' + b.overdue.slice(0, 20).map(li).join('') + '</ul>';
      if (b.dueSoon.length) html += '<p style="color:#b45309"><b>Đến hạn trong ' + DIGEST_DUE_DAYS + ' ngày (' + b.dueSoon.length + ')</b></p><ul>' + b.dueSoon.slice(0, 20).map(li).join('') + '</ul>';
      if (cfg.appUrl) html += '<p><a href="' + tgEsc_(cfg.appUrl) + '">Mở ứng dụng Quản lý công việc</a></p>';
      try {
        MailApp.sendEmail({ to: s.email, subject: (isTest ? '[Thử] ' : '') + 'Bản tin công việc ' + dateLabel, htmlBody: html, name: 'Hệ thống Quản lý công việc CED' });
        result.email++;
      } catch (e) {
        console.warn('Không gửi được email bản tin:', e);
      }
    });
  }
  return result;
}
