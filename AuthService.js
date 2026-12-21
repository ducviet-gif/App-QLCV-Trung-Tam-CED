/**
 * XÁC THỰC & PHÂN QUYỀN PHÍA MÁY CHỦ
 * - Mật khẩu chỉ kiểm tra trên máy chủ, lưu dạng băm (h1$salt$hex). Mật khẩu cũ dạng chữ được tự chuyển sang dạng băm ở lần đăng nhập đúng đầu tiên.
 * - Đăng nhập thành công nhận "phiên" (token ký HMAC, có hạn). Đổi mật khẩu thì các phiên cũ hết hiệu lực.
 * - Trình duyệt gọi mọi hàm qua callApi(token, tên hàm, đối số). Máy chủ tự xác định người dùng từ phiên,
 *   thay đối tượng "người dùng hiện tại" do trình duyệt gửi bằng bản ghi thật trong sheet Config, kiểm tra quyền module,
 *   và chỉ trả dữ liệu nhiệm vụ trong phạm vi được xem.
 * - Các hàm nghiệp vụ gọi thẳng (không qua callApi) bị chặn bằng assertApiCall_().
 */

const SESSION_HOURS_DEFAULT = 12;
const SESSION_DAYS_REMEMBER = 30;
const DEFAULT_PASSWORDS_ = ['123', 'admin@123'];

let __CED_API_USER = null;   // người dùng của lượt gọi hiện tại (chỉ đặt bởi callApi)
let __CED_API_ACTIVE = false;

// Bảng các hàm được phép gọi từ trình duyệt
// user: vị trí đối số "người dùng hiện tại" (được thay bằng bản ghi thật)
// self: vị trí đối số userId phải trùng người đăng nhập (Admin được phép thay người khác)
// menu: module bắt buộc có quyền; admin: chỉ Admin
const API_TABLE_ = {
  fetchCoreAppData: {}, fetchAllAppData: {},
  fetchEnrollmentData: { menu: 'enrollment' },
  saveTsContractToSheet: { user: 1, menu: 'enrollment' }, saveTsWishToSheet: { user: 1, menu: 'enrollment' },
  batchUpdateTsContractsInSheet: { user: 1, menu: 'enrollment' }, deleteTsContractFromSheet: { user: 1, menu: 'enrollment' },
  batchImportTsYearData: { user: 3, menu: 'enrollment' }, batchSaveTsContractsToSheet: { user: 1, menu: 'enrollment' },
  fetchProjectsData: { menu: 'projects' }, setupProjectDatabaseSheets: { admin: true },
  updateChecklistStepStatus: { user: 3, menu: 'projects' }, saveProjectProperties: { menu: 'projects' },
  saveChecklistStepToSheet: { user: 2, menu: 'projects' }, deleteChecklistStepFromSheet: { user: 1, menu: 'projects' },
  savePackageWithChecklist: { user: 2, menu: 'projects' }, batchUpdateChecklistDates: { user: 1, menu: 'projects' },
  addPackageWithTemplate: { user: 2, menu: 'projects' }, copyPackageToProject: { user: 8, menu: 'projects' },
  reorderPackageChecklist: { user: 3, menu: 'projects' },
  getTelegramSettings: { user: 0, admin: true }, saveTelegramSettings: { user: 1, admin: true },
  detectTelegramChats: { user: 0, admin: true }, sendTelegramTest: { user: 1, admin: true },
  telegramGenerateWebhookSecret: { user: 0, admin: true }, telegramActivateWebhook: { user: 1, admin: true },
  telegramDeactivateWebhook: { user: 0, admin: true }, sendDigestNow: { user: 0, admin: true }, sendWeeklyDigestNow: { user: 0, admin: true },
  saveTaskToSheet: { user: 1 }, bulkUpdateTasksInSheet: { user: 2 },
  requestDeadlineExtension: { user: 3 }, decideDeadlineExtension: { user: 4 },
  decideTaskApproval: { user: 3 }, batchDecideTaskApprovals: { user: 3 }, cancelTaskApproval: { user: 1 },
  addOrUpdateDirection: { user: 3 }, respondToDirectionInSheet: { user: 3 },
  deleteDirectionFromSheet: { user: 2 }, updateChecklistInSheet: { user: 2 }, importTasksBatch: { user: 1 },
  generateSampleTasksInSheet: { user: 1, admin: true }, clearSampleTasksInSheet: { user: 0, admin: true },
  deleteTaskFromSheet: { user: 1 }, saveTaskGroupToSheet: { user: 1, admin: true }, deleteTaskGroupFromSheet: { user: 1, admin: true },
  saveConfigToSheet: { user: 1, admin: true },
  saveContractToSheet: { user: 1, menu: 'contracts' }, deleteContractFromSheet: { user: 1, menu: 'contracts' },
  saveInvoiceToSheet: { user: 1, menu: 'contracts' }, deleteInvoiceFromSheet: { user: 1, menu: 'contracts' },
  saveContractPartnersInSheet: { menu: 'contracts' },
  toggleWatchTaskInSheet: { self: 1 }, changePasswordInSheet: { self: 0 },
  updateReadNotificationsInSheet: { self: 0 }, updateUserThemeInSheet: { self: 0 }
};

// ---------- Băm mật khẩu ----------
function authHex_(bytes) {
  return bytes.map(b => ('0' + ((b < 0 ? b + 256 : b)).toString(16)).slice(-2)).join('');
}

function authHashPassword_(plain, salt) {
  const s = salt || Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s + '|' + String(plain), Utilities.Charset.UTF_8);
  return 'h1$' + s + '$' + authHex_(digest);
}

function authIsHashed_(stored) {
  return /^h1\$[^$]+\$[0-9a-f]{64}$/.test(String(stored || ''));
}

function authCheckPassword_(plain, stored) {
  const st = String(stored === undefined || stored === null ? '' : stored).trim();
  const p = String(plain === undefined || plain === null ? '' : plain).trim();
  if (!p) return false;
  if (authIsHashed_(st)) {
    const salt = st.split('$')[1];
    return authHashPassword_(p, salt) === st;
  }
  return st !== '' && st === p;
}

// Chuẩn bị giá trị cột mật khẩu để ghi xuống sheet (luôn dạng băm)
function authPasswordForStorage_(plain) {
  return authHashPassword_(String(plain).trim());
}

// ---------- Phiên đăng nhập (token ký HMAC) ----------
function authSecret_() {
  const props = PropertiesService.getScriptProperties();
  let s = props.getProperty('SESSION_SECRET');
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty('SESSION_SECRET', s);
  }
  return s;
}

function authFingerprint_(storedPassword) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'fp|' + String(storedPassword || ''), Utilities.Charset.UTF_8);
  return authHex_(digest).slice(0, 12);
}

function authSign_(payload) {
  const sig = Utilities.computeHmacSha256Signature(payload, authSecret_());
  return Utilities.base64EncodeWebSafe(sig).replace(/=+$/, '');
}

function authMakeToken_(userId, storedPassword, remember) {
  const ms = remember ? SESSION_DAYS_REMEMBER * 86400000 : SESSION_HOURS_DEFAULT * 3600000;
  const exp = Date.now() + ms;
  const payload = String(userId) + '|' + exp + '|' + authFingerprint_(storedPassword) + '|' + (remember ? 1 : 0);
  const body = Utilities.base64EncodeWebSafe(payload, Utilities.Charset.UTF_8).replace(/=+$/, '');
  return { token: body + '.' + authSign_(payload), exp: exp };
}

function authDecodeBody_(body) {
  let b = String(body || '');
  while (b.length % 4) b += '=';
  return Utilities.newBlob(Utilities.base64DecodeWebSafe(b)).getDataAsString('UTF-8');
}

// ---------- Đọc nhân sự từ sheet Config (bản ghi thật, có bộ nhớ đệm để F5 không phải mở Google Sheets) ----------
function authReadStaff_(forceRefresh) {
  if (!forceRefresh && typeof getAppCacheChunked === 'function') {
    const cachedList = getAppCacheChunked('AUTH_STAFF_LIST_V1');
    if (Array.isArray(cachedList) && cachedList.length > 0) {
      return { sheet: null, list: cachedList };
    }
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cfgSheet = getConfigSheet(ss);
  const list = [];
  if (!cfgSheet || cfgSheet.getLastRow() < 2) return { sheet: cfgSheet, list: list };
  const rows = cfgSheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r[0] || !r[1]) continue;
    const role = String(r[2] || 'Chuyên viên').trim();
    const deptNorm = normalizeDepartmentNameServer(r[3] || '');
    const isAdminDeptHead = role === 'Trưởng phòng' && deptNorm.toLowerCase() === 'phòng hành chính';
    const isCenterRole = ['Admin', 'Giám đốc', 'Phó Giám đốc', 'Chánh Văn phòng'].includes(role) || isAdminDeptHead;
    let menus = isCenterRole
      ? ['dashboard', 'work', 'personal', 'stats', 'contracts', 'enrollment', 'projects']
      : ['work', 'personal', 'stats', 'contracts', 'enrollment'];
    const rawMenu = (r[20] && String(r[20]).trim() !== '') ? r[20] : (r[9] && String(r[9]).trim() !== '' ? r[9] : '');
    if (rawMenu) {
      try {
        const parsed = typeof rawMenu === 'string' ? JSON.parse(rawMenu) : rawMenu;
        if (Array.isArray(parsed)) menus = parsed.map(m => String(m).trim() === 'contract' ? 'contracts' : String(m).trim());
      } catch (e) {}
    }
    let managedDepts = [];
    if (r[26] && String(r[26]).trim() !== '') {
      try {
        const md = typeof r[26] === 'string' ? JSON.parse(r[26]) : r[26];
        if (Array.isArray(md)) managedDepts = md.map(x => normalizeDepartmentNameServer(x)).filter(Boolean);
      } catch (e) {
        managedDepts = String(r[26]).split(',').map(x => normalizeDepartmentNameServer(x)).filter(Boolean);
      }
    }
    const rawViewAll = r[28];
    let readNotifs = [];
    if (r[8] && String(r[8]).trim() !== '') {
      try { readNotifs = typeof r[8] === 'string' ? JSON.parse(r[8]) : r[8]; } catch (e) { readNotifs = []; }
    }
    let email = String(r[18] || '').trim();
    if (!email && r[9] && String(r[9]).includes('@')) email = String(r[9]).trim();
    list.push({
      row: i + 1,
      storedPassword: String(r[5] !== undefined && r[5] !== null ? r[5] : '').trim(),
      user: {
        id: String(r[0]),
        name: String(r[1]).trim(),
        role: role,
        dept: deptNorm || (role === 'Chánh Văn phòng' ? 'Phòng Hành chính' : ''),
        username: String(r[4] || '').trim().toLowerCase(),
        status: String(r[6] || 'Active').trim() === 'Inactive' ? 'Inactive' : 'Active',
        theme: String(r[7] || 'indigo').trim() || 'indigo',
        readNotifs: Array.isArray(readNotifs) ? readNotifs : [],
        email: email,
        allowedMenus: menus,
        managedDepts: Array.from(new Set(managedDepts)),
        viewAllCenter: isCenterRole || String(rawViewAll || '').trim().toUpperCase() === 'TRUE' || rawViewAll === true,
        telegram: String(r[30] || '').trim().replace(/^@+/, '')
      }
    });
  }
  if (typeof setAppCacheChunked === 'function' && list.length > 0) {
    setAppCacheChunked('AUTH_STAFF_LIST_V1', list, 1800);
  }
  return { sheet: cfgSheet, list: list };
}

/**
 * Đăng nhập: kiểm tra trên máy chủ, trả phiên. Không bao giờ trả mật khẩu.
 */
function loginUser(username, password, remember) {
  const u = String(username || '').trim().toLowerCase();
  const p = String(password === undefined || password === null ? '' : password).trim();
  if (!u || !p) return { success: false, message: 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu!' };

  const lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) {}
  try {
    const data = authReadStaff_();
    const rec = data.list.find(x => x.user.username === u);
    if (!rec || !authCheckPassword_(p, rec.storedPassword)) {
      Utilities.sleep(400);
      return { success: false, message: 'Tên đăng nhập hoặc mật khẩu không chính xác! Vui lòng kiểm tra lại.' };
    }
    if (rec.user.status === 'Inactive') {
      return { success: false, message: 'Tài khoản của bạn hiện đang bị tạm khóa (Inactive). Vui lòng liên hệ Quản trị viên!' };
    }
    const mustChange = DEFAULT_PASSWORDS_.indexOf(p) !== -1 || p.length < 6;
    // Tự chuyển mật khẩu dạng chữ sang dạng băm
    let stored = rec.storedPassword;
    if (!authIsHashed_(stored)) {
      stored = authPasswordForStorage_(p);
      const targetSheet = data.sheet || getConfigSheet(SpreadsheetApp.getActiveSpreadsheet());
      if (targetSheet) targetSheet.getRange(rec.row, 6).setValue(stored);
      if (typeof safeInvalidateConfigCacheServer === 'function') safeInvalidateConfigCacheServer();
    }
    const tk = authMakeToken_(rec.user.id, stored, !!remember);
    return { success: true, token: tk.token, exp: tk.exp, user: rec.user, mustChangePassword: mustChange };
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

// Xác minh phiên, trả bản ghi người dùng thật (hoặc ném lỗi SESSION_EXPIRED)
function authVerifyToken_(token) {
  const t = String(token || '');
  const dot = t.lastIndexOf('.');
  if (dot <= 0) throw new Error('SESSION_EXPIRED');
  let payload;
  try { payload = authDecodeBody_(t.slice(0, dot)); } catch (e) { throw new Error('SESSION_EXPIRED'); }
  if (authSign_(payload) !== t.slice(dot + 1)) throw new Error('SESSION_EXPIRED');
  const parts = payload.split('|');
  if (parts.length < 3 || Number(parts[1]) < Date.now()) throw new Error('SESSION_EXPIRED');
  const rec = authReadStaff_().list.find(x => x.user.id === parts[0]);
  if (!rec || rec.user.status === 'Inactive') throw new Error('SESSION_EXPIRED');
  if (authFingerprint_(rec.storedPassword) !== parts[2]) throw new Error('SESSION_EXPIRED');
  return { user: rec.user, record: rec, remember: parts[3] === '1' };
}

function assertApiCall_() {
  if (!__CED_API_ACTIVE) throw new Error('Yêu cầu không hợp lệ: vui lòng tải lại trang và đăng nhập.');
}

function authCurrentUser_() {
  return __CED_API_USER;
}

function authHasMenu_(user, menu) {
  if (!user) return false;
  if (user.role === 'Admin') return true;
  return Array.isArray(user.allowedMenus) && user.allowedMenus.indexOf(menu) !== -1;
}

/**
 * Cổng gọi duy nhất từ trình duyệt.
 */
function callApi(token, fnName, args) {
  const name = String(fnName || '');
  const spec = API_TABLE_[name];
  if (!spec) throw new Error('Chức năng không được phép: ' + name);
  const session = authVerifyToken_(token);
  const user = session.user;
  const a = Array.isArray(args) ? args.slice() : [];

  if (spec.admin && user.role !== 'Admin') throw new Error('Chỉ Admin mới có quyền thực hiện thao tác này!');
  if (spec.menu && !authHasMenu_(user, spec.menu)) throw new Error('Tài khoản không có quyền truy cập module này!');
  if (spec.user !== undefined) {
    while (a.length <= spec.user) a.push(undefined);
    a[spec.user] = JSON.parse(JSON.stringify(user));
  }
  if (spec.self !== undefined && user.role !== 'Admin') {
    if (String(a[spec.self]) !== String(user.id)) throw new Error('Không thể thao tác trên tài khoản khác!');
  }

  const fn = (typeof globalThis !== 'undefined' && globalThis[name]) || this[name];
  if (typeof fn !== 'function') throw new Error('Không tìm thấy chức năng: ' + name);

  __CED_API_USER = user;
  __CED_API_ACTIVE = true;
  try {
    let res = fn.apply(null, a);
    if (name === 'fetchCoreAppData' || name === 'fetchAllAppData') res = authFilterCorePayload_(res, user);
    if (name === 'changePasswordInSheet' && res && res.success) {
      const fresh = authReadStaff_(true).list.find(x => x.user.id === String(a[0]));
      if (fresh && String(a[0]) === String(user.id)) {
        const tk = authMakeToken_(fresh.user.id, fresh.storedPassword, session.remember);
        res.token = tk.token;
        res.exp = tk.exp;
      }
    }
    return res;
  } finally {
    __CED_API_ACTIVE = false;
    __CED_API_USER = null;
  }
}

// ---------- Phạm vi dữ liệu nhiệm vụ (khớp quy tắc canViewTask phía giao diện) ----------
function authCanViewTask_(task, user, byId) {
  if (!task || !user) return false;
  const role = String(user.role || '').trim();
  const isAdmin = role === 'Admin';
  const uDept = String(user.dept || '').trim().toLowerCase();
  const hostDept = (function () {
    if (task.parentId) {
      const parent = byId[String(task.parentId)];
      if (parent && parent.department) return String(parent.department).trim().toLowerCase();
    }
    return String(task.department || '').trim().toLowerCase();
  })();
  const isHost = uDept !== '' && hostDept !== '' && uDept === hostDept;
  if (task.parentId) return isAdmin || isHost;
  const isChief = role === 'Chánh Văn phòng' || (role === 'Trưởng phòng' && (uDept === 'phòng hành chính' || uDept === 'phòng hành chính - tổng hợp'));
  if (isAdmin || role === 'Giám đốc' || role === 'Phó Giám đốc' || isChief || user.viewAllCenter === true) return true;
  if (isHost) return true;
  const collabs = Array.isArray(task.collabDepartments) ? task.collabDepartments : [];
  if (uDept && collabs.some(d => String(d || '').trim().toLowerCase() === uDept)) return true;
  const myName = String(user.name || '').trim().toLowerCase();
  if (myName) {
    if (String(task.lead || '').trim().toLowerCase().includes(myName)) return true;
    if (String(task.collab || '').trim().toLowerCase().includes(myName)) return true;
  }
  return false;
}

function authFilterCorePayload_(res, user) {
  if (!res || !res.success) return res;
  const tasks = Array.isArray(res.tasks) ? res.tasks : [];
  const byId = {};
  tasks.forEach(t => { byId[String(t.id)] = t; });
  const visible = tasks.filter(t => authCanViewTask_(t, user, byId));
  const visibleIds = {};
  visible.forEach(t => { visibleIds[String(t.id)] = true; });
  res.tasks = visible;
  if (Array.isArray(res.systemActionLogs)) {
    res.systemActionLogs = res.systemActionLogs.filter(l => {
      const mod = String(l.module || '');
      if (mod === 'Quản lý nhiệm vụ') return visibleIds[String(l.taskId || l.targetId || '')] === true || user.role === 'Admin';
      if (mod === 'Hợp đồng & Hóa đơn') return authHasMenu_(user, 'contracts');
      if (mod === 'Hợp đồng tuyển sinh') return authHasMenu_(user, 'enrollment');
      if (mod === 'Dự án CNTT') return authHasMenu_(user, 'projects');
      return user.role === 'Admin';
    });
  }
  if (!authHasMenu_(user, 'contracts')) { res.contracts = []; res.invoices = []; }
  if (!authHasMenu_(user, 'enrollment')) { if (res.tsContracts) res.tsContracts = []; if (res.tsWishes) res.tsWishes = []; }
  if (Array.isArray(res.taskApprovals)) {
    const role = String(user.role || '').trim();
    const isAllApprover = role === 'Admin' || role === 'Giám đốc' || role === 'Phó Giám đốc';
    const uDept = String(user.dept || '').trim().toLowerCase();
    const uId = String(user.id || '').trim();
    const uName = String(user.name || '').trim().toLowerCase();
    res.taskApprovals = isAllApprover ? res.taskApprovals : res.taskApprovals.filter(a => {
      if (!a) return false;
      const aDept = String(a.department || '').trim().toLowerCase();
      if ((role === 'Trưởng phòng' || role === 'Chánh Văn phòng') && uDept && aDept === uDept) return true;
      if (uId && String(a.requesterId || '').trim() === uId) return true;
      if (uName && String(a.requesterName || '').trim().toLowerCase() === uName) return true;
      if (uDept && aDept === uDept && a.state === 'pending' && a.taskId && visibleIds[String(a.taskId)]) return true;
      return false;
    });
  }
  return res;
}

// Bỏ mật khẩu khỏi danh sách nhân sự trước khi gửi xuống trình duyệt / lưu bộ nhớ đệm
function authStripStaffPasswords_(staff) {
  (staff || []).forEach(s => { if (s) delete s.password; });
  return staff;
}
