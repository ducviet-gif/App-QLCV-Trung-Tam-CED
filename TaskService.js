/**
 * TaskService.js - Phục vụ toàn bộ nghiệp vụ Quản Lý Công Việc & Hợp Đồng Chung
 */

function isAdminRoleServer(user) {
  return !!(user && String(user.role || '').trim() === 'Admin');
}

function isDirectorateRoleServer(user) {
  const r = String((user && user.role) || '').trim();
  return r === 'Giám đốc' || r === 'Phó Giám đốc';
}

function isDeptLeadershipRoleServer(user) {
  const r = String((user && user.role) || '').trim();
  return r === 'Trưởng phòng' || r === 'Phó phòng' || r === 'Chánh Văn phòng';
}

/**
 * Quyền trực tiếp ghi/sửa/xóa nhiệm vụ không cần chờ duyệt & quyền duyệt đề xuất của nhân sự:
 * - Admin, Giám đốc, Phó Giám đốc: toàn Trung tâm
 * - Trưởng phòng, Chánh Văn phòng: trong phạm vi phòng mình
 * - Chuyên viên (và các vai trò khác): mọi thay đổi thêm/sửa/tiến độ/hoàn thành/xóa phải chờ Trưởng phòng duyệt.
 */
function canDirectModifyTaskServer_(user, hostDept) {
  if (!user) return false;
  if (isAdminRoleServer(user) || isDirectorateRoleServer(user)) return true;
  const r = String(user.role || '').trim();
  if (r === 'Trưởng phòng' || r === 'Chánh Văn phòng') {
    return !hostDept || isSameDeptServer(user.dept, hostDept);
  }
  return false;
}

function canApproveTaskChangeServer_(dept, user) {
  if (!user) return false;
  if (isAdminRoleServer(user) || isDirectorateRoleServer(user)) return true;
  const r = String(user.role || '').trim();
  return (r === 'Trưởng phòng' || r === 'Chánh Văn phòng') && isSameDeptServer(user.dept, dept);
}

function taskRowToObjServer_(row) {
  if (!row) return null;
  const tz = Session.getScriptTimeZone();
  const fmtIso = function(v) {
    if (v instanceof Date) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
    return String(v || '').trim();
  };
  const parseArr = function(v) {
    if (Array.isArray(v)) return v;
    if (!v) return [];
    try { const p = JSON.parse(String(v)); return Array.isArray(p) ? p : []; } catch (e) { return []; }
  };
  return {
    id: String(row[0] || ''),
    department: normalizeDepartmentNameServer(row[1] || ''),
    workType: String(row[2] || 'Theo kế hoạch'),
    year: Number(row[3]) || 2026,
    month: Number(row[4]) || 10,
    week: Number(row[5]) || 40,
    title: String(row[6] || ''),
    lead: String(row[7] || ''),
    collab: String(row[8] || ''),
    deadline: fmtIso(row[9]),
    actualDate: fmtIso(row[10]),
    priority: String(row[11] || 'Trung bình'),
    status: String(row[12] || 'Đang thực hiện'),
    result: String(row[13] || ''),
    product: String(row[14] || ''),
    issues: String(row[15] || ''),
    solution: String(row[16] || ''),
    directionsList: parseArr(row[17]),
    weight: Number(row[18]) || 3,
    watchers: parseArr(row[19]),
    checklist: parseArr(row[20]),
    createdAt: row[21] || '',
    parentId: String(row[22] || ''),
    assignedBy: String(row[23] || ''),
    collabDepartments: parseArr(row[24]),
    groupId: String(row[25] || ''),
    refCode: String(row[26] || ''),
    attachments: parseTaskAttachments_(row[27]),
    deadlineExt: extParse_(row[28])
  };
}

function approvalActionLabelServer_(actionType) {
  const map = {
    create: 'Thêm mới nhiệm vụ',
    complete: 'Hoàn thành công việc',
    progress: 'Cập nhật tiến độ',
    update: 'Chỉnh sửa nhiệm vụ',
    delete: 'Xóa nhiệm vụ'
  };
  return map[actionType] || 'Cập nhật nhiệm vụ';
}

function buildTaskApprovalMeta_(oldObj, newObj, forcedType) {
  const fmtD = function(v) {
    const s = String(v || '').trim();
    if (!s) return 'Trống';
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? (m[3] + '/' + m[2] + '/' + m[1]) : s;
  };
  const norm = function(v) { return String(v === undefined || v === null ? '' : v).trim(); };

  if (forcedType === 'create' || !oldObj) {
    const n = newObj || {};
    const diffs = [
      { field: 'title', label: 'Tên nhiệm vụ', oldVal: '', newVal: norm(n.title) },
      { field: 'department', label: 'Phòng chủ trì', oldVal: '', newVal: norm(n.department) },
      { field: 'lead', label: 'Người chủ trì', oldVal: '', newVal: norm(n.lead) },
      { field: 'deadline', label: 'Hạn hoàn thành', oldVal: '', newVal: fmtD(n.deadline) },
      { field: 'priority', label: 'Độ ưu tiên', oldVal: '', newVal: norm(n.priority || 'Trung bình') },
      { field: 'status', label: 'Trạng thái', oldVal: '', newVal: norm(n.status || 'Đang thực hiện') }
    ];
    if (norm(n.parentId)) diffs.push({ field: 'parentId', label: 'Cấp nhiệm vụ', oldVal: '', newVal: 'Nhiệm vụ Cấp 2' });
    if (norm(n.result)) diffs.push({ field: 'result', label: 'Kết quả / Tiến độ', oldVal: '', newVal: norm(n.result) });
    return {
      actionType: 'create',
      diffs: diffs,
      summary: 'Đề xuất thêm mới: "' + norm(n.title) + '" (Chủ trì: ' + norm(n.lead) + ', Hạn: ' + fmtD(n.deadline) + ')'
    };
  }

  if (forcedType === 'delete') {
    return {
      actionType: 'delete',
      diffs: [
        { field: 'title', label: 'Nhiệm vụ đề nghị xóa', oldVal: norm(oldObj.title), newVal: '(Đề nghị xóa)' },
        { field: 'status', label: 'Trạng thái hiện tại', oldVal: norm(oldObj.status), newVal: 'Giữ nguyên chờ duyệt' },
        { field: 'lead', label: 'Chủ trì', oldVal: norm(oldObj.lead), newVal: '' }
      ],
      summary: 'Đề xuất xóa nhiệm vụ: "' + norm(oldObj.title) + '"'
    };
  }

  const fields = [
    { key: 'title', label: 'Tên nhiệm vụ' },
    { key: 'department', label: 'Phòng chủ trì' },
    { key: 'workType', label: 'Loại công việc' },
    { key: 'lead', label: 'Người chủ trì' },
    { key: 'collab', label: 'Phối hợp' },
    { key: 'deadline', label: 'Hạn hoàn thành', fmt: fmtD },
    { key: 'actualDate', label: 'Ngày hoàn thành thực tế', fmt: fmtD },
    { key: 'priority', label: 'Độ ưu tiên' },
    { key: 'weight', label: 'Trọng số (sao)' },
    { key: 'status', label: 'Trạng thái' },
    { key: 'result', label: 'Kết quả / Tiến độ' },
    { key: 'product', label: 'Sản phẩm đầu ra' },
    { key: 'issues', label: 'Khó khăn / Vướng mắc' },
    { key: 'solution', label: 'Giải pháp / Kiến nghị' },
    { key: 'refCode', label: 'Mã mục QĐ' },
    { key: 'groupId', label: 'Nhóm nhiệm vụ' }
  ];

  const diffs = [];
  fields.forEach(f => {
    const oRaw = norm(oldObj[f.key]);
    const nRaw = newObj[f.key] !== undefined ? norm(newObj[f.key]) : oRaw;
    if (oRaw !== nRaw) {
      diffs.push({
        field: f.key,
        label: f.label,
        oldVal: f.fmt ? f.fmt(oRaw) : (oRaw || 'Trống'),
        newVal: f.fmt ? f.fmt(nRaw) : (nRaw || 'Trống')
      });
    }
  });

  // Phòng phối hợp
  const oldCollabDepts = Array.isArray(oldObj.collabDepartments) ? oldObj.collabDepartments : [];
  const newCollabDepts = Array.isArray(newObj.collabDepartments) ? newObj.collabDepartments : oldCollabDepts;
  if (JSON.stringify(oldCollabDepts) !== JSON.stringify(newCollabDepts)) {
    diffs.push({
      field: 'collabDepartments',
      label: 'Phòng phối hợp',
      oldVal: oldCollabDepts.length ? oldCollabDepts.join(', ') : 'Không',
      newVal: newCollabDepts.length ? newCollabDepts.join(', ') : 'Không'
    });
  }

  // Tài liệu đính kèm
  const oldAtt = Array.isArray(oldObj.attachments) ? oldObj.attachments : [];
  const newAtt = Array.isArray(newObj.attachments) ? cleanTaskAttachments_(newObj.attachments) : oldAtt;
  if (JSON.stringify(oldAtt) !== JSON.stringify(newAtt)) {
    diffs.push({
      field: 'attachments',
      label: 'Tài liệu đính kèm',
      oldVal: oldAtt.length + ' tài liệu',
      newVal: newAtt.length + ' tài liệu'
    });
  }

  const progressFields = ['status', 'actualDate', 'result', 'product', 'issues', 'solution', 'attachments'];
  let actionType = forcedType || 'update';
  if (!forcedType) {
    const newStatus = newObj.status !== undefined ? norm(newObj.status) : norm(oldObj.status);
    if (newStatus === 'Đã hoàn thành' && norm(oldObj.status) !== 'Đã hoàn thành') {
      actionType = 'complete';
    } else if (diffs.length > 0 && diffs.every(d => progressFields.indexOf(d.field) !== -1)) {
      actionType = 'progress';
    } else {
      actionType = 'update';
    }
  }

  const summary = diffs.map(d => d.label + ': [' + d.oldVal + '] -> [' + d.newVal + ']').join(' | ');
  return { actionType: actionType, diffs: diffs, summary: summary };
}

function findApprovalRowById_(sheet, approvalId) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  const target = String(approvalId || '').trim();
  const vals = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < vals.length; i++) {
    if (String(vals[i][0] || '').trim() === target) return i + 2;
  }
  return -1;
}

function notifyTaskApprovalTelegram_(approvalObj, actor, heading, extraLines) {
  try {
    if (typeof notifyTelegramEvent !== 'function') return;
    const esc = typeof tgEsc_ === 'function' ? tgEsc_ : (v => String(v || ''));
    const lines = [];
    lines.push('Loại đề xuất: <b>' + esc(approvalActionLabelServer_(approvalObj.actionType)) + '</b>');
    if (approvalObj.reason) lines.push('Lý do: ' + esc(approvalObj.reason));
    if (Array.isArray(approvalObj.diffs) && approvalObj.diffs.length > 0) {
      approvalObj.diffs.slice(0, 4).forEach(d => {
        if (d.oldVal && d.newVal) lines.push('• ' + esc(d.label) + ': <s>' + esc(d.oldVal.slice(0, 80)) + '</s> ➜ <b>' + esc(d.newVal.slice(0, 80)) + '</b>');
        else if (d.newVal) lines.push('• ' + esc(d.label) + ': <b>' + esc(d.newVal.slice(0, 80)) + '</b>');
      });
    }
    if (Array.isArray(extraLines)) extraLines.filter(Boolean).forEach(x => lines.push(x));
    notifyTelegramEvent({
      type: 'approval_request',
      dmMode: approvalObj.state === 'pending' ? 'dept_head' : 'requester',
      requesterName: approvalObj.requesterName || '',
      heading: heading,
      actor: actor,
      fromDirectorate: false,
      taskTitle: approvalObj.taskTitle,
      hostDept: approvalObj.department,
      lead: (approvalObj.payload && approvalObj.payload.lead) || (approvalObj.beforeSnapshot && approvalObj.beforeSnapshot.lead) || approvalObj.requesterName,
      refCode: (approvalObj.payload && approvalObj.payload.refCode) || (approvalObj.beforeSnapshot && approvalObj.beforeSnapshot.refCode) || '',
      collabDepts: [],
      details: lines
    });
  } catch (e) {
    console.warn('Telegram phê duyệt:', e);
  }
}

function enqueueTaskApproval_(ss, params) {
  const appSheet = getTaskApprovalsSheet(ss);
  const histSheet = getHistorySheet(ss);
  const tz = Session.getScriptTimeZone();
  const nowStr = Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm:ss');
  const appId = 'APR_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
  const user = params.currentUser || {};
  const hostDept = normalizeDepartmentNameServer(params.department || user.dept || '');
  const diffs = Array.isArray(params.diffs) ? params.diffs : [];

  const row = [
    appId,
    String(params.actionType || 'update'),
    String(params.taskId || ''),
    hostDept,
    String(params.taskTitle || ''),
    String(user.id || ''),
    String(user.name || ''),
    String(user.role || 'Chuyên viên'),
    nowStr,
    'pending',
    String(params.reason || '').trim().slice(0, 1000),
    params.beforeSnapshot ? JSON.stringify(params.beforeSnapshot) : '',
    params.payload ? JSON.stringify(params.payload) : '',
    JSON.stringify(diffs),
    '', '', '', ''
  ];
  appSheet.appendRow(row);

  const label = approvalActionLabelServer_(params.actionType);
  const logId = String(Date.now());
  const logAction = 'Gửi duyệt: ' + label;
  const logDetails = (params.summary || label) + (params.reason ? (' | Lý do: ' + params.reason) : '');
  histSheet.appendRow([
    logId,
    String(params.taskId || appId),
    user.name || '',
    user.role || '',
    logAction,
    logDetails,
    nowStr,
    'Quản lý nhiệm vụ'
  ]);

  safeInvalidateCoreCacheServer();

  const approvalObj = {
    id: appId,
    actionType: String(params.actionType || 'update'),
    taskId: String(params.taskId || ''),
    department: hostDept,
    taskTitle: String(params.taskTitle || ''),
    requesterId: String(user.id || ''),
    requesterName: String(user.name || ''),
    requesterRole: String(user.role || 'Chuyên viên'),
    requestedAt: nowStr,
    state: 'pending',
    reason: String(params.reason || '').trim().slice(0, 1000),
    beforeSnapshot: params.beforeSnapshot || null,
    payload: params.payload || null,
    diffs: diffs,
    decidedBy: '',
    decidedRole: '',
    decidedAt: '',
    decisionNote: ''
  };

  notifyTaskApprovalTelegram_(approvalObj, user, 'Đề xuất chờ Trưởng phòng duyệt', ['<i>Vui lòng vào mục "Duyệt đề xuất" để xem và phê duyệt</i>']);

  const logEntry = {
    id: logId,
    taskId: String(params.taskId || appId),
    targetId: String(params.taskId || appId),
    author: user.name || '',
    role: user.role || '',
    action: logAction,
    details: logDetails,
    timestamp: nowStr,
    module: 'Quản lý nhiệm vụ'
  };

  return { approval: approvalObj, logEntry: logEntry };
}

function isSameDeptServer(deptA, deptB) {
  const a = String(deptA || '').trim().toLowerCase();
  const b = String(deptB || '').trim().toLowerCase();
  return a !== '' && a === b;
}

function safeInvalidateCacheServer() {
  try {
    if (typeof invalidateAllAppCache === 'function') invalidateAllAppCache();
  } catch(e) {}
}

function safeInvalidateCoreCacheServer() {
  try {
    if (typeof invalidateCoreWorkCache === 'function') invalidateCoreWorkCache();
    else if (typeof invalidateAllAppCache === 'function') invalidateAllAppCache();
  } catch(e) {}
}

function safeInvalidateConfigCacheServer() {
  try {
    if (typeof invalidateConfigCache === 'function') invalidateConfigCache();
    else if (typeof invalidateAllAppCache === 'function') invalidateAllAppCache();
  } catch(e) {}
}

/**
 * Tra cứu nhanh chỉ số hàng (1-based) theo ID bằng cách chỉ đọc duy nhất cột A
 */
function findTaskRowById_(taskSheet, taskId) {
  if (!taskSheet || !taskId) return -1;
  const lastRow = taskSheet.getLastRow();
  if (lastRow < 2) return -1;
  const target = String(taskId).trim();
  const idCol = taskSheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < idCol.length; i++) {
    if (String(idCol[i][0]).trim() === target) {
      return i + 2;
    }
  }
  return -1;
}

/** Tài liệu đính kèm: chỉ nhận đường dẫn http(s), tối đa 20 mục */
function cleanTaskAttachments_(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.forEach(a => {
    const url = String((a && a.url) || '').trim().slice(0, 1000);
    if (!/^https?:\/\/[^\s]+$/i.test(url)) return;
    const name = String((a && a.name) || '').trim().slice(0, 150);
    if (out.some(x => x.url === url)) return;
    out.push({ name: name, url: url });
  });
  return out.slice(0, 20);
}

function parseTaskAttachments_(raw) {
  if (!raw || String(raw).trim() === '') return [];
  try { return cleanTaskAttachments_(typeof raw === 'string' ? JSON.parse(raw) : raw); } catch (e) { return []; }
}

function saveTaskToSheet(taskData, currentUser) {
  assertApiCall_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  const histSheet = getHistorySheet(ss);

  const now = new Date();
  const nowStr = Utilities.formatDate(now, Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm:ss');

  let targetRowIndex = -1;
  let oldTask = null;

  if (taskData.id) {
    targetRowIndex = findTaskRowById_(taskSheet, taskData.id);
    if (targetRowIndex !== -1) {
      const colsToRead = Math.max(taskSheet.getLastColumn(), 29);
      oldTask = taskSheet.getRange(targetRowIndex, 1, 1, colsToRead).getValues()[0];
    }
  }

  const isAdmin = isAdminRoleServer(currentUser);
  const isDirectorate = isDirectorateRoleServer(currentUser);

  if (targetRowIndex !== -1 && oldTask) {
    const isLead = String(oldTask[7] || '').trim().toLowerCase() === String((currentUser && currentUser.name) || '').trim().toLowerCase();
    const isHostMember = isSameDeptServer(currentUser && currentUser.dept, oldTask[1]);
    const isDeptLead = isDeptLeadershipRoleServer(currentUser) && isHostMember;
    const isExistingSubtask = String(oldTask[22] || '').trim() !== '';

    if (isExistingSubtask) {
      if (!isAdmin && !(isHostMember && (isDeptLead || isLead))) {
        throw new Error('Nhiệm vụ Cấp 2 thuộc nội bộ phòng chủ trì — chỉ nhân sự được phân quyền trong phòng chủ trì mới được phép sửa!');
      }
    } else {
      if (!isAdmin && !isDirectorate && !isDeptLead && !isLead) {
        throw new Error('Phòng phối hợp hoặc người theo dõi chỉ được xem. Chỉ Ban Giám đốc, Admin, Lãnh đạo phòng chủ trì hoặc Chủ trì nhiệm vụ mới được phép sửa!');
      }
    }
  } else if (taskData.parentId && String(taskData.parentId).trim() !== '') {
    // Tạo mới nhiệm vụ Cấp 2: chỉ phòng chủ trì của nhiệm vụ cha (hoặc Admin) mới được tạo
    const parentRowIdx = findTaskRowById_(taskSheet, taskData.parentId);
    const parentDept = parentRowIdx !== -1 ? taskSheet.getRange(parentRowIdx, 2).getValue() : taskData.department;
    if (!isAdmin && !isSameDeptServer(currentUser && currentUser.dept, parentDept)) {
      throw new Error('Chỉ nhân sự thuộc phòng chủ trì mới được tạo nhiệm vụ Cấp 2 cho nhiệm vụ này!');
    }
  }

  // Nếu là nhân sự (Chuyên viên / không thuộc Trưởng phòng, Chánh VP, BGĐ, Admin):
  // KHÔNG ghi trực tiếp vào sheet Tasks -> đưa vào hàng đợi chờ Trưởng phòng duyệt!
  const normDeptEarly = (typeof normalizeDepartmentNameServer === 'function') ? normalizeDepartmentNameServer : (v => String(v || '').trim());
  let effectiveHostDept = '';
  if (targetRowIndex !== -1 && oldTask) {
    effectiveHostDept = normDeptEarly(oldTask[1] || '');
  } else if (taskData.parentId && String(taskData.parentId).trim() !== '') {
    const pIdx = findTaskRowById_(taskSheet, taskData.parentId);
    effectiveHostDept = normDeptEarly((pIdx !== -1 ? taskSheet.getRange(pIdx, 2).getValue() : taskData.department) || (currentUser && currentUser.dept) || '');
  } else {
    effectiveHostDept = normDeptEarly(taskData.department || (currentUser && currentUser.dept) || '');
  }

  if (!canDirectModifyTaskServer_(currentUser, effectiveHostDept)) {
    // Giữ nguyên quy tắc C3: đổi hạn hoàn thành trên việc đã có phải dùng Đề nghị gia hạn
    if (targetRowIndex !== -1 && oldTask) {
      const oldDl = extDeadlineIso_(oldTask[9]);
      const newDl = String(taskData.deadline || '').trim();
      if (oldDl !== newDl) {
        const bgd = String(oldTask[22] || '').trim() === '' && String(oldTask[23] || '').trim() && typeof tgDirectorateNames_ === 'function' && tgDirectorateNames_().includes(String(oldTask[23]).trim().toLowerCase());
        throw new Error('Đổi hạn hoàn thành cần ' + (bgd ? 'Ban Giám đốc' : 'Trưởng phòng chủ trì') + ' duyệt. Vui lòng dùng nút "Đề nghị gia hạn".');
      }
    }
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      const oldObj = oldTask ? taskRowToObjServer_(oldTask) : null;
      const newPayload = JSON.parse(JSON.stringify(taskData || {}));
      newPayload.department = effectiveHostDept;
      if (newPayload.status === 'Đã hoàn thành' && !String(newPayload.actualDate || '').trim()) {
        newPayload.actualDate = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
      }
      if (!oldObj) {
        newPayload.id = '';
        newPayload.assignedBy = newPayload.assignedBy || (currentUser && currentUser.name) || '';
      }
      const meta = buildTaskApprovalMeta_(oldObj, newPayload, oldObj ? null : 'create');
      if (oldObj && meta.diffs.length === 0) {
        throw new Error('Chưa có thông tin nào thay đổi để gửi duyệt!');
      }
      const enq = enqueueTaskApproval_(ss, {
        actionType: meta.actionType,
        taskId: oldObj ? oldObj.id : '',
        department: effectiveHostDept,
        taskTitle: String(newPayload.title || (oldObj && oldObj.title) || '').trim(),
        currentUser: currentUser,
        reason: String(taskData.approvalReason || '').trim(),
        beforeSnapshot: oldObj,
        payload: newPayload,
        diffs: meta.diffs,
        summary: meta.summary
      });
      return {
        success: true,
        pendingApproval: true,
        approval: enq.approval,
        logEntry: enq.logEntry,
        message: 'Đã gửi đề xuất "' + approvalActionLabelServer_(meta.actionType) + '" chờ Trưởng phòng phê duyệt!'
      };
    } finally {
      lock.releaseLock();
    }
  }

  return executeSaveTaskDirect_(ss, taskData, currentUser, null);
}

/** Ghi trực tiếp nhiệm vụ vào sheet Tasks (dùng cho Trưởng phòng/BGĐ/Admin hoặc khi duyệt đề xuất) */
function executeSaveTaskDirect_(ss, taskData, currentUser, approvalOpts) {
  const taskSheet = getTasksSheet(ss);
  const histSheet = getHistorySheet(ss);
  const now = new Date();
  const nowStr = Utilities.formatDate(now, Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm:ss');

  let targetRowIndex = -1;
  let oldTask = null;
  if (taskData.id) {
    targetRowIndex = findTaskRowById_(taskSheet, taskData.id);
    if (targetRowIndex !== -1) {
      const colsToRead = Math.max(taskSheet.getLastColumn(), 29);
      oldTask = taskSheet.getRange(targetRowIndex, 1, 1, colsToRead).getValues()[0];
    }
  }

  const isDirectorate = isDirectorateRoleServer(currentUser);

  // C3: nhiệm vụ đã có — chỉ người duyệt gia hạn mới đổi hạn trực tiếp; người khác dùng "Đề nghị gia hạn"
  let extObj = extParse_(oldTask ? oldTask[28] : '');
  if (targetRowIndex !== -1 && oldTask) {
    const oldDl = extDeadlineIso_(oldTask[9]);
    const newDl = String(taskData.deadline || '').trim();
    if (oldDl !== newDl) {
      if (!canApproveExtensionServer_(oldTask, currentUser)) {
        const bgd = String(oldTask[22] || '').trim() === '' && String(oldTask[23] || '').trim() && typeof tgDirectorateNames_ === 'function' && tgDirectorateNames_().includes(String(oldTask[23]).trim().toLowerCase());
        throw new Error('Đổi hạn hoàn thành cần ' + (bgd ? 'Ban Giám đốc' : 'Trưởng phòng chủ trì') + ' duyệt. Vui lòng dùng nút "Đề nghị gia hạn".');
      }
      extObj = extRecordChange_(extObj, oldDl, newDl);
    }
  }
  const extStr = extIsEmpty_(extObj) ? '' : JSON.stringify(extObj);

  const taskId = taskData.id ? String(taskData.id) : String(Date.now());
  // Khi áp dụng bản đề xuất đã duyệt trên việc cũ: bảo toàn checklist, chỉ đạo, người theo dõi mới nhất đang có trên sheet
  const liveOldObj = (approvalOpts && oldTask) ? taskRowToObjServer_(oldTask) : null;
  const directionsArr = liveOldObj ? liveOldObj.directionsList : (Array.isArray(taskData.directionsList) ? taskData.directionsList : []);
  const watchersArr = liveOldObj ? liveOldObj.watchers : (Array.isArray(taskData.watchers) ? taskData.watchers : []);
  const checklistArr = liveOldObj ? liveOldObj.checklist : (Array.isArray(taskData.checklist) ? taskData.checklist : []);
  const directionsStr = JSON.stringify(directionsArr);
  const watchersStr = JSON.stringify(watchersArr);
  const checklistStr = JSON.stringify(checklistArr);
  const createdAtVal = taskData.createdAt || (oldTask && oldTask[21]) || Date.now();
  const assignedByVal = String(taskData.assignedBy || (oldTask && oldTask[23]) || (!oldTask && currentUser ? currentUser.name : '') || '').trim();
  const normDeptFn = (typeof normalizeDepartmentNameServer === 'function') ? normalizeDepartmentNameServer : (v => String(v || '').trim());
  const hostDeptTrim = normDeptFn(taskData.department || '');
  const rawCollabDepts = Array.isArray(taskData.collabDepartments) ? taskData.collabDepartments : [];
  const cleanCollabDepts = Array.from(new Set(
    rawCollabDepts.map(d => normDeptFn(d)).filter(d => d && d.toLowerCase() !== hostDeptTrim.toLowerCase())
  ));
  const collabDeptsStr = JSON.stringify(cleanCollabDepts);
  // Nhóm nhiệm vụ & Mã mục QĐ: nếu client không gửi thì giữ giá trị cũ trên sheet
  const groupIdVal = String(taskData.groupId !== undefined && taskData.groupId !== null ? taskData.groupId : ((oldTask && oldTask[25]) || '')).trim();
  const refCodeVal = String(taskData.refCode !== undefined && taskData.refCode !== null ? taskData.refCode : ((oldTask && oldTask[26]) || '')).trim();
  // Tài liệu đính kèm dạng đường dẫn (Cột AB - 28): nếu client không gửi thì giữ giá trị cũ
  const attachArr = Array.isArray(taskData.attachments)
    ? cleanTaskAttachments_(taskData.attachments)
    : parseTaskAttachments_(oldTask ? oldTask[27] : '');
  const attachStr = attachArr.length ? JSON.stringify(attachArr) : '';

  const rowData = [
    taskId,
    hostDeptTrim,
    taskData.workType || 'Theo kế hoạch',
    Number(taskData.year) || 2026,
    Number(taskData.month) || 10,
    Number(taskData.week) || 40,
    taskData.title || '',
    taskData.lead || '',
    taskData.collab || '',
    taskData.deadline || '',
    taskData.actualDate || '',
    taskData.priority || 'Trung bình',
    taskData.status || 'Đang thực hiện',
    taskData.result || '',
    taskData.product || '',
    taskData.issues || '',
    taskData.solution || '',
    directionsStr,
    Number(taskData.weight) || 3,
    watchersStr,
    checklistStr,
    createdAtVal,
    taskData.parentId || '',
    assignedByVal,
    collabDeptsStr,
    groupIdVal,
    refCodeVal,
    attachStr,
    extStr
  ];

  // Chỉ bổ sung tiêu đề cột mở rộng khi bảng chưa đủ 28 cột (tránh gọi getRange thừa mỗi lần lưu)
  try {
    if (taskSheet.getLastColumn() < 29) {
      taskSheet.getRange(1, 23, 1, 7).setValues([['parent_id', 'assigned_by', 'collab_departments', 'group_id', 'ref_code', 'attachments', 'deadline_ext']]).setFontWeight('bold');
    }
  } catch(e) {}

  let logAction = '';
  let logDetails = '';
  const formatVNDate = function(dStr) {
    if (!dStr || String(dStr).trim() === '') return 'Không có hạn';
    const s = String(dStr).trim();
    if (s.includes('-')) {
      const p = s.split('-');
      if (p.length === 3) return p[0].length === 4 ? `${p[2]}/${p[1]}/${p[0]}` : `${p[0]}/${p[1]}/${p[2]}`;
    }
    return s;
  };

  if (targetRowIndex !== -1) {
    const changes = [];
    if (String(oldTask[1]) !== String(hostDeptTrim)) changes.push(`Phòng chủ trì: "${oldTask[1]}" -> "${hostDeptTrim}"`);
    if (String(oldTask[6]) !== String(taskData.title)) changes.push(`Nội dung: "${oldTask[6]}" -> "${taskData.title}"`);
    if (String(oldTask[7]) !== String(taskData.lead)) changes.push(`Chủ trì: [${oldTask[7]}] -> [${taskData.lead}]`);
    if (String(oldTask[12]) !== String(taskData.status)) changes.push(`Trạng thái: [${oldTask[12]}] -> [${taskData.status}]`);
    const oldCollabStr = String(oldTask[24] || '[]');
    if (oldCollabStr !== collabDeptsStr) changes.push(`Phòng phối hợp: ${cleanCollabDepts.length > 0 ? cleanCollabDepts.join(', ') : 'Không'}`);
    if (String(oldTask[25] || '') !== groupIdVal) changes.push(`Nhóm nhiệm vụ: ${groupIdVal || 'Chưa phân nhóm'}`);
    if (String(oldTask[27] || '') !== attachStr) changes.push(`Tài liệu đính kèm: ${attachArr.length} đường dẫn`);

    taskSheet.getRange(targetRowIndex, 1, 1, rowData.length).setValues([rowData]);
    logAction = 'Chỉnh sửa chi tiết nhiệm vụ';
    logDetails = changes.length > 0 ? changes.join(' | ') : 'Cập nhật lại thông tin nhiệm vụ';
  } else {
    taskSheet.appendRow(rowData);
    logAction = isDirectorate ? 'Ban Giám đốc giao nhiệm vụ mới' : 'Khởi tạo nhiệm vụ mới';
    logDetails = `Tạo mới: "${taskData.title}" (Phòng chủ trì: ${hostDeptTrim}, Chủ trì: ${taskData.lead}${cleanCollabDepts.length ? ', Phối hợp: ' + cleanCollabDepts.join(', ') : ''}, Hạn: ${formatVNDate(taskData.deadline)})`;
  }

  const logId = String(Date.now());
  histSheet.appendRow([
    logId,
    taskId,
    currentUser.name,
    currentUser.role,
    logAction,
    logDetails,
    nowStr,
    'Quản lý nhiệm vụ'
  ]);

  safeInvalidateCoreCacheServer();

  try {
    notifyTaskEmail(Object.assign({}, taskData, { collabDepartments: cleanCollabDepts }), currentUser, logAction);
  } catch(e) {
    console.warn('Lỗi khi gửi email:', e);
  }

  try {
    if (typeof tgNotifyTaskSave_ === 'function') tgNotifyTaskSave_(oldTask, rowData, currentUser);
  } catch(e) {
    console.warn('Lỗi khi gửi Telegram:', e);
  }

  const savedTask = {
    id: taskId,
    department: hostDeptTrim,
    workType: rowData[2],
    year: rowData[3],
    month: rowData[4],
    week: rowData[5],
    title: rowData[6],
    lead: rowData[7],
    collab: rowData[8],
    deadline: rowData[9],
    actualDate: rowData[10],
    priority: rowData[11],
    status: rowData[12],
    result: rowData[13],
    product: rowData[14],
    issues: rowData[15],
    solution: rowData[16],
    directionsList: directionsArr,
    weight: rowData[18],
    watchers: watchersArr,
    checklist: checklistArr,
    createdAt: createdAtVal,
    parentId: rowData[22],
    assignedBy: assignedByVal,
    collabDepartments: cleanCollabDepts,
    groupId: groupIdVal,
    refCode: refCodeVal,
    attachments: attachArr,
    deadlineExt: extObj
  };

  const logEntry = {
    id: logId,
    taskId: taskId,
    targetId: taskId,
    author: currentUser.name,
    role: currentUser.role,
    action: logAction,
    details: logDetails,
    timestamp: nowStr,
    module: 'Quản lý nhiệm vụ'
  };

  return { success: true, taskId: taskId, task: savedTask, logEntry: logEntry };
}

/** Quyền sửa một dòng nhiệm vụ (cùng quy tắc với saveTaskToSheet) */
function canEditTaskRowServer_(row, currentUser) {
  if (!row || !currentUser) return false;
  if (isAdminRoleServer(currentUser)) return true;
  const isLead = String(row[7] || '').trim().toLowerCase() === String(currentUser.name || '').trim().toLowerCase();
  const isHostMember = isSameDeptServer(currentUser.dept, row[1]);
  const isDeptLead = isDeptLeadershipRoleServer(currentUser) && isHostMember;
  if (String(row[22] || '').trim() !== '') return isHostMember && (isDeptLead || isLead);
  return isDirectorateRoleServer(currentUser) || isDeptLead || isLead;
}

/**
 * C4: Sửa hàng loạt nhiệm vụ (trạng thái, hạn hoàn thành, chủ trì, nhóm, độ ưu tiên).
 * Chỉ ghi các cột thay đổi; nhiệm vụ không có quyền sửa sẽ bị bỏ qua và báo lại.
 */
function bulkUpdateTasksInSheet(ids, changes, currentUser) {
  assertApiCall_();
  if (!Array.isArray(ids) || ids.length === 0) throw new Error('Chưa chọn nhiệm vụ nào!');
  if (ids.length > 300) throw new Error('Mỗi lần chỉ sửa tối đa 300 nhiệm vụ.');
  const c = changes || {};
  const VALID_STATUS = ['Chưa bắt đầu', 'Đang thực hiện', 'Tạm dừng', 'Đã hoàn thành', 'Hủy'];
  const VALID_PRIORITY = ['Cao', 'Trung bình', 'Thấp'];
  const want = {};
  if (c.status !== undefined && c.status !== '') {
    if (!VALID_STATUS.includes(c.status)) throw new Error('Trạng thái không hợp lệ!');
    want.status = c.status;
  }
  if (c.deadline !== undefined && c.deadline !== '') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(c.deadline))) throw new Error('Hạn hoàn thành không hợp lệ!');
    want.deadline = String(c.deadline);
  }
  if (c.lead !== undefined && String(c.lead).trim() !== '') want.lead = String(c.lead).trim().slice(0, 100);
  if (c.groupId !== undefined && c.groupId !== null && c.groupId !== '__keep__') want.groupId = String(c.groupId).trim();
  if (c.priority !== undefined && c.priority !== '') {
    if (!VALID_PRIORITY.includes(c.priority)) throw new Error('Độ ưu tiên không hợp lệ!');
    want.priority = c.priority;
  }
  if (Object.keys(want).length === 0) throw new Error('Chưa chọn nội dung cần thay đổi!');

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const taskSheet = getTasksSheet(ss);
    const histSheet = getHistorySheet(ss);
    const lastRow = taskSheet.getLastRow();
    if (lastRow < 2) throw new Error('Không có dữ liệu nhiệm vụ!');
    const nCols = Math.max(taskSheet.getLastColumn(), 29);
    const data = taskSheet.getRange(2, 1, lastRow - 1, nCols).getValues();
    const idSet = new Set(ids.map(x => String(x)));
    const tz = Session.getScriptTimeZone();
    const nowStr = Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm:ss');
    const todayIso = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
    const fmt = v => {
      if (v instanceof Date) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
      return String(v || '');
    };
    const updated = [];
    const skipped = [];
    const pendingApprovals = [];
    const logs = [];
    const tgPairs = [];
    let seq = 0;

    data.forEach((row, i) => {
      const id = String(row[0] || '');
      if (!idSet.has(id)) return;
      if (!canEditTaskRowServer_(row, currentUser)) { skipped.push({ id: id, title: String(row[6] || '') }); return; }

      // Nếu không phải Trưởng phòng / Chánh VP / BGĐ / Admin -> gửi đề xuất duyệt thay vì ghi trực tiếp
      if (!canDirectModifyTaskServer_(currentUser, row[1])) {
        if (want.deadline && fmt(row[9]) !== want.deadline) {
          skipped.push({ id: id, title: String(row[6] || ''), reason: 'deadline' });
          return;
        }
        const oldObj = taskRowToObjServer_(row);
        const newPayload = JSON.parse(JSON.stringify(oldObj));
        if (want.status && String(oldObj.status) !== want.status) {
          newPayload.status = want.status;
          if (want.status === 'Đã hoàn thành' && !String(oldObj.actualDate || '').trim()) newPayload.actualDate = todayIso;
        }
        if (want.lead && String(oldObj.lead) !== want.lead) newPayload.lead = want.lead;
        if (want.groupId !== undefined && String(oldObj.groupId || '') !== want.groupId && !String(oldObj.parentId || '').trim()) newPayload.groupId = want.groupId;
        if (want.priority && String(oldObj.priority) !== want.priority) newPayload.priority = want.priority;
        const meta = buildTaskApprovalMeta_(oldObj, newPayload, null);
        if (meta.diffs.length === 0) return;
        const enq = enqueueTaskApproval_(ss, {
          actionType: meta.actionType,
          taskId: id,
          department: oldObj.department,
          taskTitle: oldObj.title,
          currentUser: currentUser,
          reason: '',
          beforeSnapshot: oldObj,
          payload: newPayload,
          diffs: meta.diffs,
          summary: meta.summary
        });
        pendingApprovals.push(enq.approval);
        return;
      }

      const old = row.slice();
      const parts = [];
      if (want.status && String(row[12]) !== want.status) {
        parts.push('Trạng thái: [' + row[12] + '] -> [' + want.status + ']');
        row[12] = want.status;
        if (want.status === 'Đã hoàn thành' && !String(row[10] || '').trim()) row[10] = todayIso;
      }
      if (want.deadline && fmt(row[9]) !== want.deadline) {
        if (!canApproveExtensionServer_(row, currentUser)) { skipped.push({ id: id, title: String(row[6] || ''), reason: 'deadline' }); return; }
        parts.push('Hạn hoàn thành: ' + (fmt(row[9]) || 'Không có hạn') + ' -> ' + want.deadline);
        const ext = extRecordChange_(extParse_(row[28]), extDeadlineIso_(row[9]), want.deadline);
        row[28] = JSON.stringify(ext);
        row[9] = want.deadline;
      }
      if (want.lead && String(row[7]) !== want.lead) {
        parts.push('Chủ trì: [' + row[7] + '] -> [' + want.lead + ']');
        row[7] = want.lead;
      }
      if (want.groupId !== undefined && String(row[25] || '') !== want.groupId && !String(row[22] || '').trim()) {
        parts.push('Nhóm nhiệm vụ: ' + (want.groupId || 'Chưa phân nhóm'));
        row[25] = want.groupId;
      }
      if (want.priority && String(row[11]) !== want.priority) {
        parts.push('Độ ưu tiên: ' + row[11] + ' -> ' + want.priority);
        row[11] = want.priority;
      }
      if (parts.length === 0) return;
      taskSheet.getRange(i + 2, 1, 1, nCols).setValues([row]);
      const logId = String(Date.now() + (seq++));
      logs.push([logId, id, currentUser.name, currentUser.role, 'Sửa hàng loạt', parts.join(' | '), nowStr, 'Quản lý nhiệm vụ']);
      updated.push({
        id: id, status: row[12], deadline: fmt(row[9]), actualDate: fmt(row[10]), lead: String(row[7] || ''),
        groupId: String(row[25] || ''), priority: String(row[11] || ''), deadlineExt: extParse_(row[28]),
        logEntry: { id: logId, taskId: id, targetId: id, author: currentUser.name, role: currentUser.role, action: 'Sửa hàng loạt', details: parts.join(' | '), timestamp: nowStr, module: 'Quản lý nhiệm vụ' }
      });
      tgPairs.push([old, row]);
    });

    if (logs.length) histSheet.getRange(histSheet.getLastRow() + 1, 1, logs.length, logs[0].length).setValues(logs);
    safeInvalidateCoreCacheServer();

    // Thông báo Telegram từng việc khi số lượng nhỏ (tránh làm ngập nhóm)
    if (tgPairs.length > 0 && tgPairs.length <= 10 && typeof tgNotifyTaskSave_ === 'function') {
      tgPairs.forEach(p => { try { tgNotifyTaskSave_(p[0], p[1], currentUser); } catch (e) { console.warn('Telegram:', e); } });
    }
    return { success: true, updated: updated, skipped: skipped, pendingApprovals: pendingApprovals };
  } finally {
    lock.releaseLock();
  }
}

/* ======================= C3: GIA HẠN NHIỆM VỤ ======================= */
// Cột AC (29): JSON { original: 'yyyy-mm-dd', count: n, requests: [...] }

function extParse_(raw) {
  let o = null;
  if (raw && String(raw).trim() !== '') { try { o = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { o = null; } }
  if (!o || typeof o !== 'object') o = {};
  return {
    original: String(o.original || ''),
    count: Number(o.count) || 0,
    requests: Array.isArray(o.requests) ? o.requests.slice(-30) : []
  };
}

function extIsEmpty_(ext) {
  return !ext || (!ext.original && !ext.count && (!ext.requests || ext.requests.length === 0));
}

function extDeadlineIso_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const s = String(v || '').trim();
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  return s;
}

/** Ghi nhận một lần đổi hạn (trực tiếp hoặc qua duyệt): giữ hạn gốc, tăng số lần gia hạn */
function extRecordChange_(ext, oldDl, newDl) {
  if (!oldDl || oldDl === newDl) return ext;
  if (!ext.original) ext.original = oldDl;
  if (newDl > oldDl || !newDl) ext.count = (ext.count || 0) + 1;
  return ext;
}

/** Người duyệt gia hạn: Trưởng phòng (hoặc Chánh Văn phòng) của phòng chủ trì; việc do BGĐ giao thì BGĐ duyệt. BGĐ và Admin duyệt được mọi việc. */
function canApproveExtensionServer_(row, user) {
  if (!row || !user) return false;
  if (isAdminRoleServer(user) || isDirectorateRoleServer(user)) return true;
  const assignedBy = String(row[23] || '').trim().toLowerCase();
  const isSub = String(row[22] || '').trim() !== '';
  if (!isSub && assignedBy && typeof tgDirectorateNames_ === 'function' && tgDirectorateNames_().includes(assignedBy)) return false;
  const role = String(user.role || '').trim();
  return (role === 'Trưởng phòng' || role === 'Chánh Văn phòng') && isSameDeptServer(user.dept, row[1]);
}

function extTaskRow_(taskSheet, taskId) {
  const idx = findTaskRowById_(taskSheet, taskId);
  if (idx === -1) throw new Error('Không tìm thấy nhiệm vụ!');
  const nCols = Math.max(taskSheet.getLastColumn(), 29);
  return { idx: idx, nCols: nCols, row: taskSheet.getRange(idx, 1, 1, nCols).getValues()[0] };
}

function extEnsureHeader_(taskSheet) {
  try {
    if (taskSheet.getLastColumn() < 29 || !taskSheet.getRange(1, 29).getValue()) {
      taskSheet.getRange(1, 28, 1, 2).setValues([['attachments', 'deadline_ext']]).setFontWeight('bold');
    }
  } catch (e) {}
}

function extNotify_(row, user, heading, details, opts) {
  try {
    if (typeof notifyTelegramEvent === 'function') {
      const o = opts || {};
      notifyTelegramEvent({
        type: 'approval_request',
        dmMode: o.dmMode || 'dept_head',
        requesterName: o.requesterName || '',
        heading: heading, actor: user, fromDirectorate: false,
        taskTitle: row[6], hostDept: row[1], lead: row[7], refCode: row[26],
        collabDepts: (typeof tgParseCollab_ === 'function') ? tgParseCollab_(row[24]) : [],
        details: details
      });
    }
  } catch (e) { console.warn('Telegram gia hạn:', e); }
}

function extFmtVN_(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? (m[3] + '/' + m[2] + '/' + m[1]) : (iso || 'Không có hạn');
}

/** Chủ trì (hoặc người được sửa nhiệm vụ) gửi đề nghị gia hạn */
function requestDeadlineExtension(taskId, newDeadline, reason, currentUser) {
  assertApiCall_();
  const nd = String(newDeadline || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(nd)) throw new Error('Hạn mới không hợp lệ!');
  const why = String(reason || '').trim().slice(0, 1000);
  if (!why) throw new Error('Vui lòng nêu lý do gia hạn!');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const taskSheet = getTasksSheet(ss);
    const t = extTaskRow_(taskSheet, taskId);
    const row = t.row;
    if (!canEditTaskRowServer_(row, currentUser)) throw new Error('Bạn không có quyền đề nghị gia hạn nhiệm vụ này!');
    if (['Đã hoàn thành', 'Hủy'].includes(String(row[12]))) throw new Error('Nhiệm vụ đã kết thúc, không cần gia hạn.');
    const ext = extParse_(row[28]);
    if (ext.requests.some(r => r.state === 'pending')) throw new Error('Nhiệm vụ đang có một đề nghị gia hạn chờ duyệt.');
    const curDl = extDeadlineIso_(row[9]);
    if (curDl && nd <= curDl) throw new Error('Hạn mới phải sau hạn hiện tại (' + extFmtVN_(curDl) + ').');
    const tz = Session.getScriptTimeZone();
    const req = {
      id: 'EXT_' + Date.now(), oldDeadline: curDl, newDeadline: nd, reason: why,
      by: currentUser.name, at: Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm'),
      state: 'pending', decidedBy: '', decidedAt: '', note: ''
    };
    ext.requests.push(req);
    extEnsureHeader_(taskSheet);
    taskSheet.getRange(t.idx, 29).setValue(JSON.stringify(ext));
    const nowStr = Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm:ss');
    const details = 'Đề nghị gia hạn: ' + extFmtVN_(curDl) + ' -> ' + extFmtVN_(nd) + ' | Lý do: ' + why;
    const logId = String(Date.now());
    getHistorySheet(ss).appendRow([logId, String(taskId), currentUser.name, currentUser.role, 'Đề nghị gia hạn', details, nowStr, 'Quản lý nhiệm vụ']);
    safeInvalidateCoreCacheServer();
    extNotify_(row, currentUser, 'Đề nghị gia hạn nhiệm vụ', [
      'Hạn: <s>' + extFmtVN_(curDl) + '</s> ➜ đề nghị <b>' + extFmtVN_(nd) + '</b>',
      'Lý do: ' + (typeof tgEsc_ === 'function' ? tgEsc_(why) : why),
      '<i>Chờ ' + (canApproveExtensionServer_(row, { role: 'Trưởng phòng', dept: row[1] }) ? 'Trưởng phòng chủ trì' : 'Ban Giám đốc') + ' duyệt</i>'
    ]);
    return { success: true, taskId: String(taskId), deadlineExt: ext, logEntry: { id: logId, taskId: String(taskId), targetId: String(taskId), author: currentUser.name, role: currentUser.role, action: 'Đề nghị gia hạn', details: details, timestamp: nowStr, module: 'Quản lý nhiệm vụ' } };
  } finally {
    lock.releaseLock();
  }
}

/** Người có thẩm quyền duyệt / từ chối đề nghị gia hạn */
function decideDeadlineExtension(taskId, requestId, approve, note, currentUser) {
  assertApiCall_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const taskSheet = getTasksSheet(ss);
    const t = extTaskRow_(taskSheet, taskId);
    const row = t.row;
    if (!canApproveExtensionServer_(row, currentUser)) throw new Error('Bạn không có quyền duyệt gia hạn nhiệm vụ này!');
    const ext = extParse_(row[28]);
    const req = ext.requests.find(r => String(r.id) === String(requestId));
    if (!req || req.state !== 'pending') throw new Error('Đề nghị này không còn chờ duyệt.');
    const tz = Session.getScriptTimeZone();
    req.state = approve ? 'approved' : 'rejected';
    req.decidedBy = currentUser.name;
    req.decidedAt = Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm');
    req.note = String(note || '').trim().slice(0, 500);
    const curDl = extDeadlineIso_(row[9]);
    if (approve) {
      extRecordChange_(ext, curDl, req.newDeadline);
      taskSheet.getRange(t.idx, 10).setValue(req.newDeadline);
    }
    extEnsureHeader_(taskSheet);
    taskSheet.getRange(t.idx, 29).setValue(JSON.stringify(ext));
    const nowStr = Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm:ss');
    const action = approve ? 'Duyệt gia hạn' : 'Từ chối gia hạn';
    const details = action + ': ' + extFmtVN_(req.oldDeadline) + ' -> ' + extFmtVN_(req.newDeadline) + (req.note ? ' | Ý kiến: ' + req.note : '');
    const logId = String(Date.now());
    getHistorySheet(ss).appendRow([logId, String(taskId), currentUser.name, currentUser.role, action, details, nowStr, 'Quản lý nhiệm vụ']);
    safeInvalidateCoreCacheServer();
    extNotify_(row, currentUser, approve ? 'Đã duyệt gia hạn' : 'Không duyệt gia hạn', [
      (approve ? 'Hạn: <s>' + extFmtVN_(req.oldDeadline) + '</s> ➜ <b>' + extFmtVN_(req.newDeadline) + '</b>' : 'Giữ hạn: <b>' + extFmtVN_(curDl) + '</b>') + ' (đề nghị của ' + (typeof tgEsc_ === 'function' ? tgEsc_(req.by) : req.by) + ')',
      req.note ? 'Ý kiến: ' + (typeof tgEsc_ === 'function' ? tgEsc_(req.note) : req.note) : ''
    ], { dmMode: 'requester', requesterName: req.by });
    return { success: true, taskId: String(taskId), deadline: approve ? req.newDeadline : curDl, deadlineExt: ext, logEntry: { id: logId, taskId: String(taskId), targetId: String(taskId), author: currentUser.name, role: currentUser.role, action: action, details: details, timestamp: nowStr, module: 'Quản lý nhiệm vụ' } };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Gửi email thông báo tự động khi thay đổi nhiệm vụ hoặc có chỉ đạo (có bộ đệm danh bạ email)
 */
function notifyTaskEmail(task, actor, actionTitle) {
  let staffEmails = null;
  try {
    if (typeof getAppCacheChunked === 'function') {
      staffEmails = getAppCacheChunked('STAFF_EMAIL_MAP');
    }
  } catch(e) {}

  if (!Array.isArray(staffEmails)) {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const cfgSheet = getConfigSheet(ss);
    if (!cfgSheet) return;
    const cfgRows = cfgSheet.getDataRange().getValues();
    staffEmails = [];
    for (let i = 1; i < cfgRows.length; i++) {
      const sEmail = String(cfgRows[i][18] || '').trim();
      if (!sEmail) continue;
      staffEmails.push({
        name: String(cfgRows[i][1] || '').trim().toLowerCase(),
        role: String(cfgRows[i][2] || '').trim(),
        dept: String(cfgRows[i][3] || '').trim().toLowerCase(),
        email: sEmail
      });
    }
    try {
      if (typeof setAppCacheChunked === 'function') {
        setAppCacheChunked('STAFF_EMAIL_MAP', staffEmails, 1800);
      }
    } catch(e) {}
  }

  if (staffEmails.length === 0) return;

  const targetNames = [String(task.lead || '').trim().toLowerCase()];
  if (task.collab) {
    String(task.collab).split(',').forEach(c => targetNames.push(c.trim().toLowerCase()));
  }

  const collabDeptsLower = Array.isArray(task.collabDepartments)
    ? task.collabDepartments.map(d => String(d || '').trim().toLowerCase()).filter(Boolean)
    : [];
  const actorNameLower = String((actor && actor.name) || '').trim().toLowerCase();

  const emails = [];
  for (let i = 0; i < staffEmails.length; i++) {
    const item = staffEmails[i];
    if (!item.email || item.name === actorNameLower) continue;
    const isDirectTarget = targetNames.includes(item.name);
    const isCollabDeptLeader = collabDeptsLower.length > 0 && collabDeptsLower.includes(item.dept) && (item.role === 'Trưởng phòng' || item.role === 'Phó phòng' || item.role === 'Chánh Văn phòng');
    if ((isDirectTarget || isCollabDeptLeader) && !emails.includes(item.email)) {
      emails.push(item.email);
    }
  }

  if (emails.length > 0) {
    const formatDeadlineStr = function(dStr) {
      if (!dStr || String(dStr).trim() === '') return 'Không có hạn';
      const s = String(dStr).trim();
      if (s.includes('-')) {
        const p = s.split('-');
        if (p.length === 3) return p[0].length === 4 ? `${p[2]}/${p[1]}/${p[0]}` : `${p[0]}/${p[1]}/${p[2]}`;
      }
      return s;
    };
    const subject = `[Hệ Thống Nhiệm Vụ] ${actionTitle}: ${task.title}`;
    const htmlBody = `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #1e293b;">
        <h2 style="color: #4338ca;">Thông Báo Nhiệm Vụ & Tiến Độ</h2>
        <p><strong>Người thực hiện:</strong> ${actor.name} (${actor.role})</p>
        <p><strong>Nhiệm vụ:</strong> <span style="font-size: 15px; color: #0f172a; font-weight: bold;">${task.title}</span></p>
        <p><strong>Chủ trì:</strong> ${task.lead} | <strong>Hạn hoàn thành:</strong> ${formatDeadlineStr(task.deadline)}</p>
        <p><strong>Trọng số KPI:</strong> ${task.weight || 3} ⭐ | <strong>Trạng thái:</strong> ${task.status}</p>
        <p><strong>Kết quả / Tiến độ:</strong> ${task.result || 'Chưa có'}</p>
        ${task.issues ? `<p style="color: #b91c1c;"><strong>Khó khăn vướng mắc:</strong> ${task.issues}</p>` : ''}
        <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 15px 0;">
        <p style="font-size: 12px; color: #64748b;">Hệ thống gửi thông báo tự động từ Quản Lý Kế Hoạch & Tiến Độ Nhiệm Vụ.</p>
      </div>
    `;
    MailApp.sendEmail({
      to: emails.join(','),
      subject: subject,
      htmlBody: htmlBody
    });
  }
}

/**
 * 3. Thêm hoặc Chỉnh sửa ý kiến chỉ đạo (Tra cứu 1 dòng siêu nhanh + trả về delta)
 */
function addOrUpdateDirection(taskId, directionId, directionText, currentUser, directionDeadline) {
  assertApiCall_();
  const isAdmin = isAdminRoleServer(currentUser);
  const isDirectorate = isDirectorateRoleServer(currentUser);
  const isDeptLeadRole = isDeptLeadershipRoleServer(currentUser);

  if (!isAdmin && !isDirectorate && !isDeptLeadRole) {
    throw new Error('Chỉ Ban Giám đốc, Lãnh đạo phòng chủ trì hoặc Quản trị viên mới có quyền ghi ý kiến chỉ đạo!');
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  const histSheet = getHistorySheet(ss);

  const rowIdx = findTaskRowById_(taskSheet, taskId);
  if (rowIdx === -1) return { success: false, message: 'Không tìm thấy nhiệm vụ!' };

  const taskRow = taskSheet.getRange(rowIdx, 1, 1, Math.max(taskSheet.getLastColumn(), 25)).getValues()[0];
  const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm:ss');
  const cleanDeadline = String(directionDeadline || '').trim();

  if (!isAdmin && !isDirectorate && !isSameDeptServer(currentUser.dept, taskRow[1])) {
    throw new Error('Trưởng phòng / Phó phòng chỉ được ghi ý kiến chỉ đạo trên nhiệm vụ do phòng mình chủ trì!');
  }

  let currentDirections = [];
  const rawDirections = taskRow[17];
  if (rawDirections && String(rawDirections).trim() !== '') {
    try {
      currentDirections = JSON.parse(rawDirections);
    } catch(e) {
      currentDirections = [];
    }
  }

  let isEdit = false;
  let tgOldDir = null;
  if (directionId) {
    const idx = currentDirections.findIndex(d => String(d.id) === String(directionId));
    if (idx !== -1) {
      if (!isAdmin && String(currentDirections[idx].author || '').trim().toLowerCase() !== String(currentUser.name || '').trim().toLowerCase()) {
        throw new Error('Chỉ Admin hoặc chính người ghi ý kiến chỉ đạo mới được phép sửa!');
      }
      tgOldDir = { text: currentDirections[idx].text, deadline: currentDirections[idx].deadline };
      currentDirections[idx].text = directionText.trim();
      currentDirections[idx].deadline = cleanDeadline;
      currentDirections[idx].timestamp = nowStr + ' (Đã sửa)';
      isEdit = true;
    }
  }

  if (!isEdit) {
    currentDirections.unshift({
      id: 'DIR_' + Date.now(),
      author: currentUser.name,
      role: currentUser.role,
      text: directionText.trim(),
      timestamp: nowStr,
      deadline: cleanDeadline,
      execStatus: 'Chưa phản hồi',
      responseText: '',
      responseBy: '',
      responseAt: '',
      verifiedBy: '',
      verifiedAt: ''
    });
  }

  taskSheet.getRange(rowIdx, 18).setValue(JSON.stringify(currentDirections));

  const logId = String(Date.now());
  const logAction = isEdit ? 'Chỉnh sửa ý kiến chỉ đạo' : (isDirectorate ? 'Chỉ đạo của Ban Giám đốc' : 'Ý kiến chỉ đạo');
  const logDetails = `Chỉ đạo: "${directionText.trim()}"${cleanDeadline ? ' (Hạn báo cáo: ' + cleanDeadline + ')' : ''}`;
  histSheet.appendRow([
    logId,
    String(taskId),
    currentUser.name,
    currentUser.role,
    logAction,
    logDetails,
    nowStr,
    'Quản lý nhiệm vụ'
  ]);

  safeInvalidateCoreCacheServer();

  try {
    const dummyTask = {
      title: taskRow[6],
      lead: taskRow[7],
      collab: taskRow[8],
      deadline: taskRow[9],
      weight: taskRow[18],
      status: taskRow[12],
      result: `CHỈ ĐẠO TỪ ${String(currentUser.role || 'LÃNH ĐẠO').toUpperCase()}: "${directionText.trim()}"`
    };
    notifyTaskEmail(dummyTask, currentUser, isEdit ? 'Đã chỉnh sửa ý kiến chỉ đạo' : 'Ý kiến chỉ đạo mới từ Lãnh đạo');
  } catch(e) {}

  try {
    const tgDir = isEdit ? currentDirections.find(d => String(d.id) === String(directionId)) : currentDirections[0];
    if (tgDir && typeof tgNotifyDirection_ === 'function') tgNotifyDirection_(taskRow, tgDir, currentUser, isEdit, tgOldDir);
  } catch(e) {
    console.warn('Lỗi khi gửi Telegram:', e);
  }

  return {
    success: true,
    taskId: String(taskId),
    directionsList: currentDirections,
    logEntry: {
      id: logId,
      taskId: String(taskId),
      targetId: String(taskId),
      author: currentUser.name,
      role: currentUser.role,
      action: logAction,
      details: logDetails,
      timestamp: nowStr,
      module: 'Quản lý nhiệm vụ'
    }
  };
}

/**
 * 3.1. Phòng chủ trì báo cáo phản hồi thực hiện Ý kiến chỉ đạo / Ban Giám đốc xác nhận hoàn thành
 */
function respondToDirectionInSheet(taskId, directionId, payload, currentUser) {
  assertApiCall_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  const histSheet = getHistorySheet(ss);
  const rowIdx = findTaskRowById_(taskSheet, taskId);
  if (rowIdx === -1) return { success: false, message: 'Không tìm thấy nhiệm vụ!' };

  const taskRow = taskSheet.getRange(rowIdx, 1, 1, Math.max(taskSheet.getLastColumn(), 25)).getValues()[0];
  const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm:ss');

  const isAdmin = isAdminRoleServer(currentUser);
  const isDirectorate = isDirectorateRoleServer(currentUser);

  const hostDept = taskRow[1];
  const taskLead = String(taskRow[7] || '').trim().toLowerCase();
  const uName = String((currentUser && currentUser.name) || '').trim().toLowerCase();
  const isHostLeader = isDeptLeadershipRoleServer(currentUser) && isSameDeptServer(currentUser && currentUser.dept, hostDept);
  const isLead = uName !== '' && taskLead === uName;

  if (!isAdmin && !isDirectorate && !isHostLeader && !isLead) {
    throw new Error('Chỉ Phòng chủ trì (Trưởng/Phó phòng, Người chủ trì) hoặc Ban Giám đốc mới có quyền phản hồi/xác nhận thực hiện chỉ đạo!');
  }

  let currentDirections = [];
  const rawDirections = taskRow[17];
  if (rawDirections && String(rawDirections).trim() !== '') {
    try { currentDirections = JSON.parse(rawDirections); } catch(e) { currentDirections = []; }
  }

  const idx = currentDirections.findIndex(d => String(d.id) === String(directionId));
  if (idx === -1) return { success: false, message: 'Không tìm thấy ý kiến chỉ đạo cần cập nhật!' };

  const targetDir = currentDirections[idx];
  let actionLabel = 'Báo cáo thực hiện chỉ đạo';
  let logDet = '';

  if (payload && payload.verifyDone) {
    if (!isAdmin && !isDirectorate && String(targetDir.author || '').trim().toLowerCase() !== uName) {
      throw new Error('Chỉ Ban Giám đốc, Admin hoặc người ra chỉ đạo mới có quyền xác nhận hoàn thành chỉ đạo!');
    }
    targetDir.execStatus = 'Đã hoàn thành';
    targetDir.verifiedBy = currentUser.name;
    targetDir.verifiedAt = nowStr;
    actionLabel = 'Xác nhận hoàn thành chỉ đạo';
    logDet = `Xác nhận hoàn thành chỉ đạo: "${targetDir.text}"`;
  } else {
    const nextStatus = (payload && payload.execStatus) ? String(payload.execStatus).trim() : 'Đang thực hiện';
    const respText = (payload && payload.responseText !== undefined) ? String(payload.responseText).trim() : '';
    targetDir.execStatus = nextStatus;
    targetDir.responseText = respText;
    targetDir.responseBy = currentUser.name;
    targetDir.responseAt = nowStr;
    if (nextStatus !== 'Đã hoàn thành') {
      targetDir.verifiedBy = '';
      targetDir.verifiedAt = '';
    }
    logDet = `[${nextStatus}] Phản hồi chỉ đạo "${targetDir.text}": ${respText || '(Không kèm ghi chú)'}`;
  }

  taskSheet.getRange(rowIdx, 18).setValue(JSON.stringify(currentDirections));

  const logId = String(Date.now());
  histSheet.appendRow([
    logId,
    String(taskId),
    currentUser.name,
    currentUser.role,
    actionLabel,
    logDet,
    nowStr,
    'Quản lý nhiệm vụ'
  ]);

  safeInvalidateCoreCacheServer();

  try {
    const notifyTarget = {
      title: taskRow[6],
      lead: targetDir.author || taskRow[7],
      collab: taskRow[7],
      deadline: taskRow[9],
      weight: taskRow[18],
      status: targetDir.execStatus,
      result: logDet
    };
    notifyTaskEmail(notifyTarget, currentUser, actionLabel);
  } catch(e) {}

  try {
    if (typeof tgNotifyDirectionResponse_ === 'function') tgNotifyDirectionResponse_(taskRow, targetDir, currentUser, !!(payload && payload.verifyDone));
  } catch(e) {
    console.warn('Lỗi khi gửi Telegram:', e);
  }

  return {
    success: true,
    taskId: String(taskId),
    directionsList: currentDirections,
    logEntry: {
      id: logId,
      taskId: String(taskId),
      targetId: String(taskId),
      author: currentUser.name,
      role: currentUser.role,
      action: actionLabel,
      details: logDet,
      timestamp: nowStr,
      module: 'Quản lý nhiệm vụ'
    }
  };
}

/**
 * 3.2. Xóa Ý kiến chỉ đạo (Chỉ người tạo chỉ đạo hoặc Admin mới được phép xóa)
 */
function deleteDirectionFromSheet(taskId, directionId, currentUser) {
  assertApiCall_();
  if (!currentUser || !currentUser.name) {
    throw new Error('Không xác định được tài khoản thực hiện xóa chỉ đạo!');
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  const histSheet = getHistorySheet(ss);
  const rowIdx = findTaskRowById_(taskSheet, taskId);
  if (rowIdx === -1) return { success: false, message: 'Không tìm thấy nhiệm vụ!' };

  const rawDirections = taskSheet.getRange(rowIdx, 18).getValue();
  const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm:ss');
  const isAdmin = isAdminRoleServer(currentUser);
  const uNameLower = String(currentUser.name || '').trim().toLowerCase();

  let currentDirections = [];
  if (rawDirections && String(rawDirections).trim() !== '') {
    try { currentDirections = JSON.parse(rawDirections); } catch(e) { currentDirections = []; }
  }

  const idx = currentDirections.findIndex(d => String(d.id) === String(directionId));
  if (idx === -1) {
    return { success: false, message: 'Không tìm thấy ý kiến chỉ đạo cần xóa!' };
  }

  const targetDir = currentDirections[idx];
  const authorLower = String(targetDir.author || '').trim().toLowerCase();
  if (!isAdmin && authorLower !== uNameLower) {
    throw new Error('Chỉ người đã tạo ý kiến chỉ đạo này (hoặc Quản trị viên) mới có quyền xóa!');
  }

  currentDirections.splice(idx, 1);
  taskSheet.getRange(rowIdx, 18).setValue(JSON.stringify(currentDirections));

  const logId = String(Date.now());
  const logDetails = `Đã xóa chỉ đạo của ${targetDir.author || 'Lãnh đạo'}: "${targetDir.text || ''}"`;
  histSheet.appendRow([
    logId,
    String(taskId),
    currentUser.name,
    currentUser.role,
    'Xóa ý kiến chỉ đạo',
    logDetails,
    nowStr,
    'Quản lý nhiệm vụ'
  ]);

  safeInvalidateCoreCacheServer();
  return {
    success: true,
    taskId: String(taskId),
    directionsList: currentDirections,
    logEntry: {
      id: logId,
      taskId: String(taskId),
      targetId: String(taskId),
      author: currentUser.name,
      role: currentUser.role,
      action: 'Xóa ý kiến chỉ đạo',
      details: logDetails,
      timestamp: nowStr,
      module: 'Quản lý nhiệm vụ'
    }
  };
}

/**
 * 4. Bật / Tắt theo dõi nhiệm vụ
 */
function toggleWatchTaskInSheet(taskId, userId, wantWatch) {
  assertApiCall_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  const rowIdx = findTaskRowById_(taskSheet, taskId);
  if (rowIdx === -1) return { success: false };

  const rawWatchers = taskSheet.getRange(rowIdx, 20).getValue();
  let watchers = [];
  if (rawWatchers && String(rawWatchers).trim() !== '') {
    try { watchers = JSON.parse(rawWatchers); } catch(e) {}
  }
  if (!Array.isArray(watchers)) watchers = [];
  const uid = String(userId).trim();
  watchers = watchers.map(w => String(w).trim());
  const has = watchers.indexOf(uid) !== -1;
  // wantWatch: trạng thái người dùng chọn (true/false); không truyền thì đảo trạng thái như cũ
  const isWatching = (typeof wantWatch === 'boolean') ? wantWatch : !has;
  if (isWatching === has) return { success: true, isWatching: isWatching, watchers: watchers };
  watchers = isWatching ? watchers.concat([uid]) : watchers.filter(w => w !== uid);
  taskSheet.getRange(rowIdx, 20).setValue(JSON.stringify(watchers));
  safeInvalidateCoreCacheServer();
  return { success: true, isWatching: isWatching, watchers: watchers };
}

/**
 * 5. Cập nhật Checklist công việc con
 */
function updateChecklistInSheet(taskId, checklistItems, currentUser) {
  assertApiCall_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  const rowIdx = findTaskRowById_(taskSheet, taskId);
  if (rowIdx === -1) return { success: false };

  if (currentUser && !isAdminRoleServer(currentUser)) {
    const taskDept = taskSheet.getRange(rowIdx, 2).getValue();
    if (!isSameDeptServer(currentUser.dept, taskDept)) {
      throw new Error('Checklist thuộc nội bộ phòng chủ trì — bạn không có quyền cập nhật checklist của phòng khác!');
    }
  }
  taskSheet.getRange(rowIdx, 21).setValue(JSON.stringify(checklistItems || []));
  safeInvalidateCoreCacheServer();
  return { success: true };
}

/**
 * 6. Lưu / Cập nhật Hợp đồng (Hỗ trợ phân quyền Cán bộ quản lý HĐ)
 */
function saveContractToSheet(cData, currentUser) {
  assertApiCall_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let contractSheet = getContractsSheet(ss);

  const STANDARD_CONTRACT_HEADERS = [
    'id', 'contract_type_io', 'code', 'name', 'partner', 'form', 'category',
    'signed_date', 'duration_days', 'end_date', 'product', 'value',
    'extension_date', 'status', 'parent_contract_id', 'note', 'created_at', 'manager'
  ];
  if (contractSheet.getLastRow() === 0) {
    contractSheet.getRange(1, 1, 1, STANDARD_CONTRACT_HEADERS.length)
      .setValues([STANDARD_CONTRACT_HEADERS])
      .setFontWeight('bold')
      .setBackground('#e0e7ff');
  }

  const cRows = contractSheet.getDataRange().getValues();
  const cid = cData.id ? String(cData.id) : ('CTR_' + Date.now());
  const createdAt = cData.createdAt || Date.now();

  let targetRow = -1;
  let existingManager = '';
  if (cData.id) {
    for (let i = 1; i < cRows.length; i++) {
      if (String(cRows[i][0]) === String(cData.id)) {
        targetRow = i + 1;
        existingManager = String(cRows[i][17] || '').trim();
        break;
      }
    }
  }

  const uName = String((currentUser && currentUser.name) || '').trim().toLowerCase();
  const isManager = uName !== '' && (
    String(cData.manager || '').trim().toLowerCase() === uName ||
    existingManager.toLowerCase() === uName
  );
  const hasAccess = isAdminRoleServer(currentUser) || 
                    isDirectorateRoleServer(currentUser) ||
                    isDeptLeadershipRoleServer(currentUser) || 
                    isManager ||
                    (currentUser.allowedMenus && (currentUser.allowedMenus.includes('contracts') || currentUser.allowedMenus.includes('contract')));
  if (!hasAccess) {
    throw new Error('Bạn không có quyền quản lý hợp đồng này!');
  }

  const row = [
    cid,
    cData.contract_type_io || 'OUT',
    cData.code || '',
    cData.name || '',
    cData.partner || '',
    cData.form || 'Trọn gói',
    cData.category || 'Xây dựng phần mềm',
    cData.signed_date || '',
    cData.duration_days || 0,
    cData.end_date || '',
    cData.product || '',
    cData.value || 0,
    cData.extension_date || '',
    cData.status || 'Đang thực hiện',
    cData.parent_contract_id || '',
    cData.note || '',
    createdAt,
    cData.manager || currentUser.name || ''
  ];

  if (targetRow !== -1) {
    contractSheet.getRange(targetRow, 1, 1, row.length).setValues([row]);
  } else {
    contractSheet.appendRow(row);
  }

  SpreadsheetApp.flush();
  try {
    if (typeof logSystemAction === 'function') {
      const act = targetRow !== -1 ? 'Chỉnh sửa hợp đồng' : 'Tạo hợp đồng mới';
      const det = `[${cData.code || cid}] ${cData.name || ''} (Đối tác: ${cData.partner || ''}, Giá trị: ${cleanNumberServer(cData.value || 0)} đ)`;
      logSystemAction('Hợp đồng & Hóa đơn', cid, act, det, currentUser);
    }
  } catch(e) {}

  return { success: true, contractId: cid };
}

/**
 * 7. Xóa hợp đồng
 */
function deleteContractFromSheet(cid, currentUser) {
  assertApiCall_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cSheet = getContractsSheet(ss);
  const rows = cSheet.getDataRange().getValues();
  const uName = String((currentUser && currentUser.name) || '').trim().toLowerCase();

  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(cid)) {
      const existingManager = String(rows[i][17] || '').trim().toLowerCase();
      const isManager = uName !== '' && existingManager === uName;
      const hasAccess = isAdminRoleServer(currentUser) || 
                        isDirectorateRoleServer(currentUser) ||
                        isDeptLeadershipRoleServer(currentUser) || 
                        isManager ||
                        (currentUser.allowedMenus && (currentUser.allowedMenus.includes('contracts') || currentUser.allowedMenus.includes('contract')));
      if (!hasAccess) {
        throw new Error('Bạn không có quyền xóa hợp đồng này!');
      }
      cSheet.deleteRow(i + 1);
      SpreadsheetApp.flush();
      return { success: true };
    }
  }
  return { success: false };
}

/**
 * 7.0.1. Lưu / Cập nhật Hóa đơn & Kiểm soát điều kiện xuất hóa đơn đầu ra
 */
function saveInvoiceToSheet(invData, currentUser) {
  assertApiCall_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const contractSheet = getContractsSheet(ss);
  const invoiceSheet = getInvoicesSheet(ss);

  const STANDARD_INVOICE_HEADERS = [
    'id', 'contract_id', 'contract_code', 'invoice_type_io', 'date',
    'symbol', 'invoice_no', 'vat_rate', 'pre_tax_amount', 'vat_amount',
    'total_amount', 'status', 'partner_name', 'note', 'created_at', 'created_by'
  ];
  if (invoiceSheet.getLastRow() === 0) {
    invoiceSheet.getRange(1, 1, 1, STANDARD_INVOICE_HEADERS.length)
      .setValues([STANDARD_INVOICE_HEADERS])
      .setFontWeight('bold')
      .setBackground('#fef3c7');
  }

  const cRows = contractSheet.getLastRow() > 1 ? contractSheet.getDataRange().getValues() : [];
  const iRows = invoiceSheet.getLastRow() > 0 ? invoiceSheet.getDataRange().getValues() : [];

  const contractId = String(invData.contract_id || '').trim();
  let linkedContract = null;
  const childInputContractIds = [];

  for (let i = 1; i < cRows.length; i++) {
    const rId = String(cRows[i][0] || '').trim();
    const rIo = String(cRows[i][1] || 'OUT').toUpperCase();
    const rCode = String(cRows[i][2] || '').trim();
    const rParent = String(cRows[i][14] || '').trim();
    const rManager = String(cRows[i][17] || '').trim();

    if (rId === contractId) {
      linkedContract = { id: rId, io: rIo, code: rCode, partner: String(cRows[i][4] || '').trim(), manager: rManager };
    }
    if (rIo === 'IN' && rParent && (rParent === contractId || (invData.contract_code && rParent === invData.contract_code))) {
      childInputContractIds.push(rId);
    }
  }

  // Kiểm tra phân quyền: Admin, Trưởng phòng, có menu Hợp đồng, hoặc là Cán bộ quản lý HĐ
  const uName = String((currentUser && currentUser.name) || '').trim().toLowerCase();
  const isContractManager = uName !== '' && linkedContract && String(linkedContract.manager || '').trim().toLowerCase() === uName;
  const hasAccess = isAdminRoleServer(currentUser) || 
                    isDirectorateRoleServer(currentUser) ||
                    isDeptLeadershipRoleServer(currentUser) || 
                    isContractManager ||
                    (currentUser.allowedMenus && (currentUser.allowedMenus.includes('contracts') || currentUser.allowedMenus.includes('contract')));
  if (!hasAccess) {
    return { success: false, message: 'Bạn không có quyền quản lý hóa đơn của hợp đồng này!' };
  }

  const invIo = String(invData.invoice_type_io || 'OUT').toUpperCase() === 'IN' ? 'IN' : 'OUT';
  const status = String(invData.status || 'Chưa xuất').trim();
  const invId = invData.id ? String(invData.id).trim() : ('INV_' + Date.now());

  // KIỂM SOÁT NGHIỆP VỤ: Khi chuyển hóa đơn Đầu Ra sang "Đã xuất", bắt buộc phải có ít nhất 1 hóa đơn đầu vào
  if (invIo === 'OUT' && status === 'Đã xuất') {
    const validTargetIds = [contractId, ...childInputContractIds].filter(Boolean);
    let hasInputInvoice = false;

    for (let i = 1; i < iRows.length; i++) {
      const rowInvId = String(iRows[i][0] || '').trim();
      const rowCid = String(iRows[i][1] || '').trim();
      const rowCcode = String(iRows[i][2] || '').trim();
      const rowIo = String(iRows[i][3] || '').toUpperCase();

      if (rowInvId === invId) continue; // Bỏ qua chính nó nếu đang sửa
      if (rowIo === 'IN') {
        if (validTargetIds.includes(rowCid) || (linkedContract && linkedContract.code && rowCcode === linkedContract.code)) {
          hasInputInvoice = true;
          break;
        }
      }
    }

    if (!hasInputInvoice) {
      return {
        success: false,
        message: 'CHẶN XUẤT HÓA ĐƠN: Hợp đồng đầu ra "' + (linkedContract ? (linkedContract.code || linkedContract.id) : contractId) + '" chưa có ít nhất 01 hóa đơn đầu vào tương ứng! Vui lòng cập nhật hóa đơn đầu vào trước khi chuyển sang trạng thái "Đã xuất".'
      };
    }
  }

  let targetRow = -1;
  if (invData.id) {
    for (let i = 1; i < iRows.length; i++) {
      if (String(iRows[i][0]) === invId) {
        targetRow = i + 1;
        break;
      }
    }
  }

  const preTax = Number(invData.pre_tax_amount) || 0;
  const vatRate = Number(invData.vat_rate) || 0;
  const vatAmt = invData.vat_amount !== undefined && invData.vat_amount !== '' ? Number(invData.vat_amount) : Math.round(preTax * vatRate / 100);
  const totalAmt = invData.total_amount !== undefined && invData.total_amount !== '' ? Number(invData.total_amount) : (preTax + vatAmt);
  const createdAt = invData.createdAt || Date.now();
  const createdBy = invData.createdBy || (currentUser ? currentUser.name : '');

  const row = [
    invId,
    contractId,
    invData.contract_code || (linkedContract ? linkedContract.code : ''),
    invIo,
    invData.date || '',
    invData.symbol || '',
    invData.invoice_no || '',
    vatRate,
    preTax,
    vatAmt,
    totalAmt,
    status,
    invData.partner_name || (linkedContract ? linkedContract.partner : ''),
    invData.note || '',
    createdAt,
    createdBy
  ];

  if (targetRow !== -1) {
    invoiceSheet.getRange(targetRow, 1, 1, row.length).setValues([row]);
  } else {
    invoiceSheet.appendRow(row);
  }

  SpreadsheetApp.flush();
  return { success: true, invoiceId: invId };
}

/**
 * 7.0.2. Xóa Hóa đơn
 */
function deleteInvoiceFromSheet(invId, currentUser) {
  assertApiCall_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const invoiceSheet = getInvoicesSheet(ss);
  const contractSheet = getContractsSheet(ss);
  const iRows = invoiceSheet.getDataRange().getValues();
  const cRows = contractSheet.getLastRow() > 1 ? contractSheet.getDataRange().getValues() : [];

  const uName = String((currentUser && currentUser.name) || '').trim().toLowerCase();

  for (let i = 1; i < iRows.length; i++) {
    if (String(iRows[i][0]) === String(invId)) {
      const cId = String(iRows[i][1] || '').trim();
      const createdBy = String(iRows[i][15] || '').trim().toLowerCase();
      let isContractManager = false;
      for (let j = 1; j < cRows.length; j++) {
        if (String(cRows[j][0] || '').trim() === cId) {
          if (String(cRows[j][17] || '').trim().toLowerCase() === uName) {
            isContractManager = true;
          }
          break;
        }
      }

      const hasAccess = isAdminRoleServer(currentUser) || 
                        isDirectorateRoleServer(currentUser) ||
                        isDeptLeadershipRoleServer(currentUser) || 
                        isContractManager ||
                        (uName !== '' && createdBy === uName) ||
                        (currentUser.allowedMenus && (currentUser.allowedMenus.includes('contracts') || currentUser.allowedMenus.includes('contract')));
      if (!hasAccess) {
        return { success: false, message: 'Bạn không có quyền xóa hóa đơn này!' };
      }

      invoiceSheet.deleteRow(i + 1);
      SpreadsheetApp.flush();
      return { success: true };
    }
  }
  return { success: false, message: 'Không tìm thấy hóa đơn cần xóa!' };
}

/**
 * 7.1. Cập nhật Đơn vị ký kết (Đối tác) trực tiếp từ Module Hợp đồng
 */
function saveContractPartnersInSheet(partnersList) {
  assertApiCall_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cfgSheet = getConfigSheet(ss);
  if (!cfgSheet) throw new Error('Không tìm thấy bảng cấu hình!');

  const maxRow = Math.max(cfgSheet.getLastRow(), 2);
  cfgSheet.getRange(2, 17, maxRow, 1).clearContent();

  if (partnersList && partnersList.length > 0) {
    const cpArr = partnersList.map(p => [typeof p === 'object' && p ? (p.name || p) : String(p).trim()]).filter(r => r[0] !== '');
    if (cpArr.length > 0) {
      cfgSheet.getRange(2, 17, cpArr.length, 1).setValues(cpArr);
    }
  }

  // Đồng bộ sang sheet Partners nếu sheet này tồn tại
  let partnerSheet = ss.getSheetByName('Partners');
  if (partnerSheet) {
    const pMax = Math.max(partnerSheet.getLastRow(), 2);
    partnerSheet.getRange(2, 1, pMax, 5).clearContent();
    if (partnersList && partnersList.length > 0) {
      const pArr = partnersList.map((p, idx) => {
        const pName = typeof p === 'object' && p ? (p.name || p) : String(p).trim();
        return [idx + 1, pName, '', '', ''];
      });
      partnerSheet.getRange(2, 1, pArr.length, 5).setValues(pArr);
    }
  }

  SpreadsheetApp.flush();
  return { success: true, partners: partnersList };
}

/**
 * 8. Đổi mật khẩu tài khoản (ĐẢM BẢO CHUẨN CỘT F)
 */
function changePasswordInSheet(userId, newPassword) {
  assertApiCall_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cfgSheet = getConfigSheet(ss);
  if (!cfgSheet) return { success: false, message: 'Không tìm thấy bảng cấu hình' };

  const rows = cfgSheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(userId)) {
      // Cột F là cột số 6 (Password) - lưu dạng băm
      cfgSheet.getRange(i + 1, 6).setValue(authPasswordForStorage_(newPassword));
      safeInvalidateConfigCacheServer();
      return { success: true };
    }
  }
  return { success: false, message: 'Không tìm thấy tài khoản để đổi mật khẩu' };
}

/**
 * 9. Các hàm đồng bộ hệ thống khác
 */
function updateReadNotificationsInSheet(userId, readNotifsList) {
  assertApiCall_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cfgSheet = getConfigSheet(ss);
  if (!cfgSheet) return { success: false };

  const rows = cfgSheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(userId)) {
      cfgSheet.getRange(i + 1, 9).setValue(JSON.stringify(readNotifsList || []));
      SpreadsheetApp.flush();
      return { success: true };
    }
  }
  return { success: false };
}

function updateUserThemeInSheet(userId, themeKey) {
  assertApiCall_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cfgSheet = getConfigSheet(ss);
  if (!cfgSheet) return { success: false };

  const rows = cfgSheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(userId)) {
      cfgSheet.getRange(i + 1, 8).setValue(themeKey);
      SpreadsheetApp.flush();
      return { success: true };
    }
  }
  return { success: false };
}

function saveConfigToSheet(configData, currentUser) {
  assertApiCall_();
  if (currentUser.role !== 'Admin') {
    throw new Error('Chỉ Admin mới có quyền cập nhật cấu hình hệ thống!');
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let cfgSheet = getConfigSheet(ss);

  // Giữ mật khẩu hiện có (giao diện không còn nhận mật khẩu); chỉ ghi mới khi Admin nhập mật khẩu mới
  const oldPasswords = {};
  if (cfgSheet.getLastRow() > 1) {
    cfgSheet.getRange(2, 1, cfgSheet.getLastRow() - 1, 6).getValues().forEach(r => {
      if (r[0] !== '' && r[0] !== null) oldPasswords[String(r[0])] = r[5];
    });
  }
  const passwordCell = function(s) {
    const typed = String(s.newPassword !== undefined && s.newPassword !== null ? s.newPassword : '').trim();
    if (typed) return authPasswordForStorage_(typed);
    const old = oldPasswords[String(s.id)];
    if (old !== undefined && old !== null && String(old).trim() !== '') return old;
    return authPasswordForStorage_('123');
  };

  cfgSheet.clear();

  // Tiêu đề các cột chuẩn
  cfgSheet.getRange('A1:I1').setValues([['staff_id', 'staff_name', 'staff_role', 'staff_dept', 'staff_username', 'staff_password', 'staff_status', 'staff_theme', 'staff_read_notifs']]).setFontWeight('bold').setBackground('#e0e7ff');
  cfgSheet.getRange('K1').setValue('department_name').setFontWeight('bold').setBackground('#ccfbf1');
  cfgSheet.getRange('M1').setValue('role_name').setFontWeight('bold').setBackground('#fef3c7');
  cfgSheet.getRange('O1').setValue('work_type_name').setFontWeight('bold').setBackground('#f3e8ff');
  cfgSheet.getRange('Q1').setValue('contract_partners').setFontWeight('bold').setBackground('#e0f2fe');
  cfgSheet.getRange('S1').setValue('staff_email').setFontWeight('bold').setBackground('#fef9c3');
  cfgSheet.getRange('U1').setValue('staff_menus').setFontWeight('bold').setBackground('#f1f5f9');
  cfgSheet.getRange('W1').setValue('contract_forms').setFontWeight('bold').setBackground('#f0fdf4');
  cfgSheet.getRange('Y1').setValue('contract_types').setFontWeight('bold').setBackground('#fdf2f8');
  cfgSheet.getRange('AA1').setValue('staff_managed_depts').setFontWeight('bold').setBackground('#ede9fe');
  cfgSheet.getRange('AC1').setValue('staff_view_all_center').setFontWeight('bold').setBackground('#e0f2fe');
  cfgSheet.getRange('AE1').setValue('staff_telegram').setFontWeight('bold').setBackground('#e0f2fe');

  if (configData.staff && configData.staff.length > 0) {
    const normDeptFn = (typeof normalizeDepartmentNameServer === 'function') ? normalizeDepartmentNameServer : (v => String(v || '').trim());
    const staffArr = configData.staff.map(s => [
      s.id,
      s.name,
      s.role,
      normDeptFn(s.dept || ''),
      s.username,
      passwordCell(s),
      s.status || 'Active',
      s.theme || 'indigo',
      JSON.stringify(s.readNotifs || [])
    ]);
    cfgSheet.getRange(2, 1, staffArr.length, 9).setValues(staffArr);

    // Ghi email và menu ở cột S (19) và U (21)
    const emailArr = configData.staff.map(s => [s.email || '']);
    cfgSheet.getRange(2, 19, emailArr.length, 1).setValues(emailArr);

    const menuArr = configData.staff.map(s => [JSON.stringify(s.allowedMenus || ['work', 'personal', 'stats', 'contracts', 'enrollment'])]);
    cfgSheet.getRange(2, 21, menuArr.length, 1).setValues(menuArr);

    // Ghi phòng phụ trách (AA=27) và quyền theo dõi toàn Trung tâm (AC=29)
    const managedArr = configData.staff.map(s => [JSON.stringify(Array.isArray(s.managedDepts) ? s.managedDepts : [])]);
    cfgSheet.getRange(2, 27, managedArr.length, 1).setValues(managedArr);

    const viewAllArr = configData.staff.map(s => {
      const rTrim = String(s.role || '').trim();
      const dNorm = normDeptFn(s.dept || '').toLowerCase();
      const isCoreCenter = ['Admin', 'Giám đốc', 'Phó Giám đốc', 'Chánh Văn phòng'].includes(rTrim) || (rTrim === 'Trưởng phòng' && dNorm === 'phòng hành chính');
      return [(isCoreCenter || s.viewAllCenter === true) ? 'TRUE' : 'FALSE'];
    });
    cfgSheet.getRange(2, 29, viewAllArr.length, 1).setValues(viewAllArr);

    // Tài khoản Telegram (AE=31) để dùng lệnh trong nhóm Telegram
    const tgArr = configData.staff.map(s => [String(s.telegram || '').trim().replace(/^@+/, '')]);
    cfgSheet.getRange(2, 31, tgArr.length, 1).setValues(tgArr);
  }

  if (configData.departments && configData.departments.length > 0) {
    const normDeptFn = (typeof normalizeDepartmentNameServer === 'function') ? normalizeDepartmentNameServer : (v => String(v || '').trim());
    const uniqueDepts = Array.from(new Set(configData.departments.map(d => normDeptFn(typeof d === 'object' && d ? (d.name || '') : String(d))).filter(Boolean)));
    const deptArr = uniqueDepts.map(name => [name]);
    if (deptArr.length > 0) cfgSheet.getRange(2, 11, deptArr.length, 1).setValues(deptArr);
  }

  if (configData.roles && configData.roles.length > 0) {
    const roleArr = configData.roles.map(r => [typeof r === 'object' && r ? (r.name || r) : String(r)]);
    cfgSheet.getRange(2, 13, roleArr.length, 1).setValues(roleArr);
  }

  if (configData.workTypes && configData.workTypes.length > 0) {
    const wtArr = configData.workTypes.map(w => [typeof w === 'object' && w ? (w.name || w) : String(w)]);
    cfgSheet.getRange(2, 15, wtArr.length, 1).setValues(wtArr);
  }

  if (configData.contractPartners && configData.contractPartners.length > 0) {
    const cpArr = configData.contractPartners.map(p => [typeof p === 'object' && p ? (p.name || p) : String(p)]);
    cfgSheet.getRange(2, 17, cpArr.length, 1).setValues(cpArr);
  }

  if (configData.contractForms && configData.contractForms.length > 0) {
    const cfArr = configData.contractForms.map(f => [typeof f === 'object' && f ? (f.name || f) : String(f)]);
    cfgSheet.getRange(2, 23, cfArr.length, 1).setValues(cfArr);
  }

  if (configData.contractTypes && configData.contractTypes.length > 0) {
    const ctArr = configData.contractTypes.map(t => [typeof t === 'object' && t ? (t.name || t) : String(t)]);
    cfgSheet.getRange(2, 25, ctArr.length, 1).setValues(ctArr);
  }

  safeInvalidateConfigCacheServer();
  return { success: true };
}

function importTasksBatch(tasksList, currentUser) {
  assertApiCall_();
  if (!isAdminRoleServer(currentUser) && !isDirectorateRoleServer(currentUser) && !isDeptLeadershipRoleServer(currentUser)) {
    throw new Error('Chỉ Admin, Ban Giám đốc hoặc Trưởng/Phó phòng mới có quyền nhập dữ liệu từ Excel!');
  }
  if (!tasksList || tasksList.length === 0) return { success: false, message: 'Danh sách rỗng' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  let histSheet = getHistorySheet(ss);

  const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm:ss');
  const rows = [];
  const logs = [];

  const normDeptFn = (typeof normalizeDepartmentNameServer === 'function') ? normalizeDepartmentNameServer : (v => String(v || '').trim());

  // Đảm bảo tiêu đề các cột mở rộng ở hàng 1 (W=23, X=24, Y=25)
  try {
    if (taskSheet.getLastColumn() < 23 || !taskSheet.getRange(1, 23).getValue()) taskSheet.getRange(1, 23).setValue('parent_id').setFontWeight('bold');
    if (taskSheet.getLastColumn() < 24 || !taskSheet.getRange(1, 24).getValue()) taskSheet.getRange(1, 24).setValue('assigned_by').setFontWeight('bold');
    if (taskSheet.getLastColumn() < 25 || !taskSheet.getRange(1, 25).getValue()) taskSheet.getRange(1, 25).setValue('collab_departments').setFontWeight('bold');
    if (taskSheet.getLastColumn() < 27 || !taskSheet.getRange(1, 27).getValue()) taskSheet.getRange(1, 26, 1, 2).setValues([['group_id', 'ref_code']]).setFontWeight('bold');
  } catch(e) {}

  tasksList.forEach((t, idx) => {
    const taskId = String(Date.now() + idx);
    const hostDept = normDeptFn(t.department || '');
    const cleanCollabDepts = Array.from(new Set(
      (Array.isArray(t.collabDepartments) ? t.collabDepartments : [])
        .map(d => normDeptFn(d))
        .filter(d => d && d.toLowerCase() !== hostDept.toLowerCase())
    ));
    rows.push([
      taskId,
      hostDept,
      t.workType || 'Theo kế hoạch',
      t.year || 2026,
      t.month || 10,
      t.week || 40,
      t.title || '',
      t.lead || currentUser.name,
      t.collab || '',
      t.deadline || '',
      t.actualDate || '',
      t.priority || 'Trung bình',
      t.status || 'Đang thực hiện',
      t.result || '',
      t.product || '',
      t.issues || '',
      t.solution || '',
      '[]',
      t.weight || 3,
      '[]',
      '[]',
      Date.now() + idx,
      t.parentId || '',
      t.assignedBy || currentUser.name || '',
      JSON.stringify(cleanCollabDepts),
      String(t.groupId || '').trim(),
      String(t.refCode || '').trim(),
      '',
      ''
    ]);

    logs.push([
      String(Date.now() + idx),
      taskId,
      currentUser.name,
      currentUser.role,
      'Nhập từ file Excel',
      `Import nhiệm vụ: "${t.title}" (${hostDept})`,
      nowStr,
      'Quản lý nhiệm vụ'
    ]);
  });

  if (rows.length > 0) {
    taskSheet.getRange(taskSheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
    histSheet.getRange(histSheet.getLastRow() + 1, 1, logs.length, logs[0].length).setValues(logs);
  }

  safeInvalidateCoreCacheServer();
  try {
    if (typeof tgNotifyImport_ === 'function') tgNotifyImport_(rows, currentUser);
  } catch(e) {}
  return { success: true, count: rows.length };
}

/**
 * Lưu hàng loạt dữ liệu mẫu đủ các phòng ban lên Google Sheets (Chỉ Admin)
 */
function generateSampleTasksInSheet(tasksList, currentUser, replaceOldSamples) {
  assertApiCall_();
  if (!isAdminRoleServer(currentUser)) {
    throw new Error('Chỉ Admin mới có quyền tạo dữ liệu mẫu trên hệ thống!');
  }
  if (!tasksList || !Array.isArray(tasksList) || tasksList.length === 0) {
    return { success: false, message: 'Danh sách dữ liệu mẫu rỗng!' };
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  const histSheet = getHistorySheet(ss);
  const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm:ss');
  const normDeptFn = (typeof normalizeDepartmentNameServer === 'function') ? normalizeDepartmentNameServer : (v => String(v || '').trim());

  // Nếu bật thay mới dữ liệu mẫu: xóa sạch các bản ghi SAMPLE_ cũ trước (giữ nguyên 100% nhiệm vụ thật)
  if (replaceOldSamples !== false && taskSheet.getLastRow() > 1) {
    const existingIds = taskSheet.getRange(2, 1, taskSheet.getLastRow() - 1, 1).getValues();
    for (let i = existingIds.length - 1; i >= 0; i--) {
      if (String(existingIds[i][0] || '').indexOf('SAMPLE_') === 0) {
        taskSheet.deleteRow(i + 2);
      }
    }
  }

  try {
    if (taskSheet.getLastColumn() < 23 || !taskSheet.getRange(1, 23).getValue()) taskSheet.getRange(1, 23).setValue('parent_id').setFontWeight('bold');
    if (taskSheet.getLastColumn() < 24 || !taskSheet.getRange(1, 24).getValue()) taskSheet.getRange(1, 24).setValue('assigned_by').setFontWeight('bold');
    if (taskSheet.getLastColumn() < 25 || !taskSheet.getRange(1, 25).getValue()) taskSheet.getRange(1, 25).setValue('collab_departments').setFontWeight('bold');
  } catch(e) {}

  const rows = tasksList.map((t, idx) => {
    const hostDept = normDeptFn(t.department || '');
    const cleanCollabDepts = Array.from(new Set(
      (Array.isArray(t.collabDepartments) ? t.collabDepartments : [])
        .map(d => normDeptFn(d))
        .filter(d => d && d.toLowerCase() !== hostDept.toLowerCase())
    ));
    return [
      String(t.id || ('SAMPLE_' + (Date.now() + idx))),
      hostDept,
      t.workType || 'Theo kế hoạch',
      t.year || 2026,
      t.month || 12,
      t.week || 49,
      t.title || '',
      t.lead || '',
      t.collab || '',
      t.deadline || '',
      t.actualDate || '',
      t.priority || 'Trung bình',
      t.status || 'Đang thực hiện',
      t.result || '',
      t.product || '',
      t.issues || '',
      t.solution || '',
      JSON.stringify(Array.isArray(t.directionsList) ? t.directionsList : []),
      t.weight || 3,
      JSON.stringify(Array.isArray(t.watchers) ? t.watchers : []),
      JSON.stringify(Array.isArray(t.checklist) ? t.checklist : []),
      t.createdAt || (Date.now() + idx),
      t.parentId || '',
      t.assignedBy || '',
      JSON.stringify(cleanCollabDepts)
    ];
  });

  if (rows.length > 0) {
    taskSheet.getRange(taskSheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
    histSheet.appendRow([
      String(Date.now()),
      'SAMPLE_BATCH',
      currentUser.name,
      currentUser.role,
      'Khởi tạo dữ liệu mẫu đa phòng ban',
      `Đã tạo ${rows.length} nhiệm vụ mẫu đầy đủ các phòng ban lên Google Sheets`,
      nowStr,
      'Quản lý nhiệm vụ'
    ]);
  }
  SpreadsheetApp.flush();
  safeInvalidateCoreCacheServer();
  return { success: true, count: rows.length };
}

/**
 * Xóa dữ liệu mẫu (mode='sample' chỉ xóa bản ghi SAMPLE_, mode='all' xóa toàn bộ nhiệm vụ để chạy thật) - Chỉ Admin
 */
function clearSampleTasksInSheet(currentUser, mode) {
  assertApiCall_();
  if (!isAdminRoleServer(currentUser)) {
    throw new Error('Chỉ Admin mới có quyền xóa dữ liệu mẫu!');
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  const lastRow = taskSheet.getLastRow();
  if (lastRow <= 1) return { success: true, deletedCount: 0 };

  let deletedCount = 0;
  if (mode === 'all') {
    deletedCount = lastRow - 1;
    taskSheet.deleteRows(2, deletedCount);
  } else {
    const vals = taskSheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = vals.length - 1; i >= 0; i--) {
      if (String(vals[i][0] || '').indexOf('SAMPLE_') === 0) {
        taskSheet.deleteRow(i + 2);
        deletedCount++;
      }
    }
  }
  SpreadsheetApp.flush();
  safeInvalidateCacheServer();
  return { success: true, deletedCount: deletedCount };
}

function deleteTaskFromSheet(taskId, currentUser, reason) {
  assertApiCall_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  const targetRowIdx = findTaskRowById_(taskSheet, taskId);
  if (targetRowIdx === -1) return { success: false, message: 'Không tìm thấy dòng nhiệm vụ' };

  const lastCol = Math.max(taskSheet.getLastColumn(), 29);
  const task = taskSheet.getRange(targetRowIdx, 1, 1, lastCol).getValues()[0];
  const isLead = String(task[7] || '').trim().toLowerCase() === String((currentUser && currentUser.name) || '').trim().toLowerCase();
  const isAdmin = isAdminRoleServer(currentUser);
  const isDirectorate = isDirectorateRoleServer(currentUser);
  const isHostMember = isSameDeptServer(currentUser && currentUser.dept, task[1]);
  const isDeptLead = isDeptLeadershipRoleServer(currentUser) && isHostMember;
  const isSubtask = String(task[22] || '').trim() !== '';

  const canDelete = isSubtask
    ? (isAdmin || (isHostMember && (isDeptLead || isLead)))
    : (isAdmin || isDirectorate || isDeptLead || isLead);

  if (!canDelete) {
    throw new Error('Bạn không có quyền xóa nhiệm vụ này!');
  }

  // Nhân sự không thuộc Trưởng phòng/Chánh VP/BGĐ/Admin: TUYỆT ĐỐI không xóa trực tiếp -> gửi duyệt xóa
  if (!canDirectModifyTaskServer_(currentUser, task[1])) {
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      const existingApprovals = readTaskApprovals_(ss);
      if (existingApprovals.some(a => a.state === 'pending' && a.actionType === 'delete' && String(a.taskId) === String(taskId))) {
        throw new Error('Nhiệm vụ này đã có đề nghị xóa đang chờ Trưởng phòng duyệt!');
      }
      const oldObj = taskRowToObjServer_(task);
      const meta = buildTaskApprovalMeta_(oldObj, null, 'delete');
      const cleanReason = String(reason || '').trim().slice(0, 1000) || 'Nhân sự đề nghị xóa nhiệm vụ';
      const enq = enqueueTaskApproval_(ss, {
        actionType: 'delete',
        taskId: String(taskId),
        department: oldObj.department,
        taskTitle: oldObj.title,
        currentUser: currentUser,
        reason: cleanReason,
        beforeSnapshot: oldObj,
        payload: { id: String(taskId) },
        diffs: meta.diffs,
        summary: meta.summary
      });
      return {
        success: true,
        pendingApproval: true,
        approval: enq.approval,
        logEntry: enq.logEntry,
        message: 'Đã gửi đề nghị xóa nhiệm vụ chờ Trưởng phòng phê duyệt (dữ liệu gốc vẫn được giữ nguyên)!'
      };
    } finally {
      lock.releaseLock();
    }
  }

  return executeDeleteTaskDirect_(ss, taskId, currentUser, null);
}

function executeDeleteTaskDirect_(ss, taskId, currentUser, approvalOpts) {
  const taskSheet = getTasksSheet(ss);
  const targetRowIdx = findTaskRowById_(taskSheet, taskId);
  if (targetRowIdx === -1) return { success: false, message: 'Không tìm thấy dòng nhiệm vụ' };

  const lastCol = Math.max(taskSheet.getLastColumn(), 25);
  const task = taskSheet.getRange(targetRowIdx, 1, 1, lastCol).getValues()[0];
  const isSubtask = String(task[22] || '').trim() !== '';

  const deletedIds = [String(taskId)];
  if (isSubtask) {
    taskSheet.deleteRow(targetRowIdx);
  } else {
    const lastRow = taskSheet.getLastRow();
    const idVals = taskSheet.getRange(2, 1, lastRow - 1, 1).getValues();
    const parentVals = lastCol >= 23 ? taskSheet.getRange(2, 23, lastRow - 1, 1).getValues() : [];
    const targetStr = String(taskId).trim();
    const rowsToDelete = [];
    for (let i = 0; i < idVals.length; i++) {
      const rId = String(idVals[i][0] || '').trim();
      const rParent = parentVals[i] ? String(parentVals[i][0] || '').trim() : '';
      if (rId === targetStr || rParent === targetStr) {
        rowsToDelete.push(i + 2);
        if (rId && !deletedIds.includes(rId)) deletedIds.push(rId);
      }
    }
    for (let k = rowsToDelete.length - 1; k >= 0; k--) {
      taskSheet.deleteRow(rowsToDelete[k]);
    }
  }

  try {
    const tz = Session.getScriptTimeZone();
    const nowStr = Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm:ss');
    const details = 'Đã xóa nhiệm vụ: "' + String(task[6] || '') + '"' + (deletedIds.length > 1 ? (' (gồm ' + (deletedIds.length - 1) + ' việc Cấp 2)') : '');
    getHistorySheet(ss).appendRow([String(Date.now()), String(taskId), (currentUser && currentUser.name) || '', (currentUser && currentUser.role) || '', 'Xóa nhiệm vụ', details, nowStr, 'Quản lý nhiệm vụ']);
  } catch (eLog) {}

  safeInvalidateCoreCacheServer();
  return { success: true, deletedIds: deletedIds };
}

/**
 * ==================== PHÊ DUYỆT ĐỀ XUẤT THAY ĐỔI NHIỆM VỤ ====================
 */
function decideTaskApproval(approvalId, approve, note, currentUser) {
  assertApiCall_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    return decideTaskApprovalInternal_(ss, approvalId, !!approve, note, currentUser);
  } finally {
    lock.releaseLock();
  }
}

function decideTaskApprovalInternal_(ss, approvalId, approve, note, currentUser) {
  const appSheet = getTaskApprovalsSheet(ss);
  const rowIdx = findApprovalRowById_(appSheet, approvalId);
  if (rowIdx === -1) throw new Error('Không tìm thấy đề xuất phê duyệt!');
  const r = appSheet.getRange(rowIdx, 1, 1, 18).getValues()[0];
  const state = String(r[9] || '');
  if (state !== 'pending') throw new Error('Đề xuất này đã được xử lý trước đó.');

  const dept = normalizeDepartmentNameServer(r[3] || '');
  if (!canApproveTaskChangeServer_(dept, currentUser)) {
    throw new Error('Chỉ Trưởng phòng chủ trì (hoặc Ban Giám đốc / Admin) mới có quyền phê duyệt đề xuất này!');
  }

  const parseSafe = function(v, fb) {
    if (!v) return fb;
    try { return typeof v === 'string' ? JSON.parse(v) : v; } catch (e) { return fb; }
  };
  const actionType = String(r[1] || 'update');
  const taskId = String(r[2] || '');
  const taskTitle = String(r[4] || '');
  const payload = parseSafe(r[12], null);
  const beforeSnapshot = parseSafe(r[11], null);
  const diffs = parseSafe(r[13], []);
  const cleanNote = String(note || '').trim().slice(0, 500);
  const tz = Session.getScriptTimeZone();
  const nowStr = Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm:ss');

  let appliedTask = null;
  let deletedIds = [];

  if (approve) {
    if (actionType === 'delete') {
      const delRes = executeDeleteTaskDirect_(ss, taskId, currentUser, { approvalId: approvalId });
      if (!delRes || !delRes.success) throw new Error((delRes && delRes.message) || 'Nhiệm vụ không còn tồn tại để xóa.');
      deletedIds = delRes.deletedIds || [taskId];
    } else {
      if (!payload) throw new Error('Dữ liệu đề xuất không hợp lệ!');
      const saveRes = executeSaveTaskDirect_(ss, payload, currentUser, { approvalId: approvalId });
      appliedTask = saveRes.task || null;
    }
  }

  const newState = approve ? 'approved' : 'rejected';
  appSheet.getRange(rowIdx, 10).setValue(newState);
  appSheet.getRange(rowIdx, 15, 1, 4).setValues([[
    currentUser.name || '',
    currentUser.role || '',
    nowStr,
    cleanNote
  ]]);

  const label = approvalActionLabelServer_(actionType);
  const logId = String(Date.now());
  const logAction = (approve ? 'Duyệt đề xuất: ' : 'Từ chối đề xuất: ') + label;
  const logDetails = logAction + ' — "' + taskTitle + '" (đề xuất bởi ' + String(r[6] || '') + ')' + (cleanNote ? (' | Ý kiến: ' + cleanNote) : '');
  getHistorySheet(ss).appendRow([
    logId,
    appliedTask ? String(appliedTask.id) : (taskId || String(approvalId)),
    currentUser.name || '',
    currentUser.role || '',
    logAction,
    logDetails,
    nowStr,
    'Quản lý nhiệm vụ'
  ]);

  safeInvalidateCoreCacheServer();

  const updatedApproval = {
    id: String(r[0]),
    actionType: actionType,
    taskId: appliedTask ? String(appliedTask.id) : taskId,
    department: dept,
    taskTitle: taskTitle,
    requesterId: String(r[5] || ''),
    requesterName: String(r[6] || ''),
    requesterRole: String(r[7] || ''),
    requestedAt: r[8] instanceof Date ? Utilities.formatDate(r[8], tz, 'dd/MM/yyyy HH:mm:ss') : String(r[8] || ''),
    state: newState,
    reason: String(r[10] || ''),
    beforeSnapshot: beforeSnapshot,
    payload: payload,
    diffs: diffs,
    decidedBy: currentUser.name || '',
    decidedRole: currentUser.role || '',
    decidedAt: nowStr,
    decisionNote: cleanNote
  };

  notifyTaskApprovalTelegram_(
    updatedApproval,
    currentUser,
    approve ? ('Đã duyệt đề xuất (' + label + ')') : ('Từ chối đề xuất (' + label + ')'),
    [
      'Người đề xuất: <b>' + (typeof tgEsc_ === 'function' ? tgEsc_(updatedApproval.requesterName) : updatedApproval.requesterName) + '</b>',
      cleanNote ? ('Ý kiến: ' + (typeof tgEsc_ === 'function' ? tgEsc_(cleanNote) : cleanNote)) : ''
    ]
  );

  return {
    success: true,
    approval: updatedApproval,
    appliedTask: appliedTask,
    deletedIds: deletedIds,
    logEntry: {
      id: logId,
      taskId: updatedApproval.taskId || updatedApproval.id,
      targetId: updatedApproval.taskId || updatedApproval.id,
      author: currentUser.name || '',
      role: currentUser.role || '',
      action: logAction,
      details: logDetails,
      timestamp: nowStr,
      module: 'Quản lý nhiệm vụ'
    }
  };
}

function batchDecideTaskApprovals(approvalIds, approve, note, currentUser) {
  assertApiCall_();
  if (!Array.isArray(approvalIds) || approvalIds.length === 0) throw new Error('Chưa chọn đề xuất nào!');
  if (approvalIds.length > 50) throw new Error('Mỗi lần chỉ duyệt tối đa 50 đề xuất.');
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const results = [];
    const errors = [];
    approvalIds.forEach(aid => {
      try {
        results.push(decideTaskApprovalInternal_(ss, aid, !!approve, note, currentUser));
      } catch (e) {
        errors.push({ id: String(aid), message: e.message || String(e) });
      }
    });
    return { success: true, results: results, errors: errors };
  } finally {
    lock.releaseLock();
  }
}

function cancelTaskApproval(approvalId, currentUser) {
  assertApiCall_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const appSheet = getTaskApprovalsSheet(ss);
    const rowIdx = findApprovalRowById_(appSheet, approvalId);
    if (rowIdx === -1) throw new Error('Không tìm thấy đề xuất!');
    const r = appSheet.getRange(rowIdx, 1, 1, 18).getValues()[0];
    if (String(r[9] || '') !== 'pending') throw new Error('Chỉ có thể rút đề xuất đang ở trạng thái Chờ duyệt.');
    const isOwner = (String(r[5] || '') && String(r[5]) === String(currentUser.id || '')) ||
      (String(r[6] || '').trim().toLowerCase() === String(currentUser.name || '').trim().toLowerCase());
    if (!isOwner && !isAdminRoleServer(currentUser)) {
      throw new Error('Bạn chỉ có thể rút lại đề xuất do chính mình gửi!');
    }
    const tz = Session.getScriptTimeZone();
    const nowStr = Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm:ss');
    appSheet.getRange(rowIdx, 10).setValue('cancelled');
    appSheet.getRange(rowIdx, 15, 1, 4).setValues([[currentUser.name || '', currentUser.role || '', nowStr, 'Người đề xuất tự rút']]);
    safeInvalidateCoreCacheServer();
    return { success: true, approvalId: String(approvalId), state: 'cancelled', decidedBy: currentUser.name || '', decidedAt: nowStr };
  } finally {
    lock.releaseLock();
  }
}

/**
 * ========================================================
 * MODULE QUẢN LÝ HỢP ĐỒNG TUYỂN SINH
 * ========================================================
 */

/**
 * Lưu hoặc cập nhật một hợp đồng trường tuyển sinh
 */


/**
 * ==================== NHÓM NHIỆM VỤ (chỉ Admin được thêm / sửa / xóa) ====================
 */
function saveTaskGroupToSheet(groupData, currentUser) {
  assertApiCall_();
  if (!isAdminRoleServer(currentUser)) throw new Error('Chỉ Admin mới được quản lý Nhóm nhiệm vụ!');
  const code = String((groupData && groupData.code) || '').trim();
  const name = String((groupData && groupData.name) || '').trim();
  if (!name) throw new Error('Vui lòng nhập Tên nhóm nhiệm vụ!');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = getTaskGroupsSheet(ss, true);
    const lastRow = sheet.getLastRow();
    const rows = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, TASK_GROUP_HEADERS.length).getValues() : [];
    const id = String(groupData.id || '').trim() || ('GRP_' + Date.now());
    const dup = rows.find(r => String(r[0]) !== id && code && String(r[1]).trim().toLowerCase() === code.toLowerCase());
    if (dup) throw new Error('Mã nhóm "' + code + '" đã tồn tại!');
    const idx = rows.findIndex(r => String(r[0]) === id);
    const maxOrder = rows.reduce((m, r) => Math.max(m, Number(r[4]) || 0), 0);
    const order = (groupData.order !== undefined && groupData.order !== '' && !isNaN(Number(groupData.order))) ? Number(groupData.order) : (idx >= 0 ? Number(rows[idx][4]) || 0 : maxOrder + 1);
    const record = [
      id, code, name, String(groupData.section || '').trim(), order,
      groupData.active === false ? 'FALSE' : 'TRUE',
      idx >= 0 ? rows[idx][6] : Date.now(),
      idx >= 0 ? rows[idx][7] : String((currentUser && currentUser.name) || '')
    ];
    if (idx >= 0) sheet.getRange(idx + 2, 1, 1, record.length).setValues([record]);
    else sheet.getRange(lastRow + 1, 1, 1, record.length).setValues([record]);
    logSystemAction('Quản lý nhiệm vụ', id, idx >= 0 ? 'Sửa nhóm nhiệm vụ' : 'Thêm nhóm nhiệm vụ', (code ? code + '. ' : '') + name, currentUser);
    safeInvalidateCoreCacheServer();
    return { success: true, groups: readTaskGroups_(ss) };
  } finally {
    lock.releaseLock();
  }
}

function deleteTaskGroupFromSheet(groupId, currentUser) {
  assertApiCall_();
  if (!isAdminRoleServer(currentUser)) throw new Error('Chỉ Admin mới được quản lý Nhóm nhiệm vụ!');
  const id = String(groupId || '').trim();
  if (!id) throw new Error('Thiếu mã nhóm cần xóa!');
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  if (taskSheet.getLastRow() > 1 && taskSheet.getLastColumn() >= 26) {
    const used = taskSheet.getRange(2, 26, taskSheet.getLastRow() - 1, 1).getValues().filter(r => String(r[0]).trim() === id).length;
    if (used > 0) throw new Error('Nhóm đang có ' + used + ' nhiệm vụ. Hãy chuyển các nhiệm vụ sang nhóm khác hoặc chọn "Ngừng dùng" thay vì xóa.');
  }
  const sheet = getTaskGroupsSheet(ss, false);
  if (!sheet || sheet.getLastRow() < 2) return { success: true, groups: [] };
  const ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  const idx = ids.findIndex(r => String(r[0]).trim() === id);
  if (idx >= 0) {
    const name = sheet.getRange(idx + 2, 2, 1, 2).getValues()[0].join('. ');
    sheet.deleteRow(idx + 2);
    logSystemAction('Quản lý nhiệm vụ', id, 'Xóa nhóm nhiệm vụ', name, currentUser);
  }
  safeInvalidateCoreCacheServer();
  return { success: true, groups: readTaskGroups_(ss) };
}
