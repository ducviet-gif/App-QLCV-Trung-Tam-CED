/**
 * TaskService.js - Phục vụ toàn bộ nghiệp vụ Quản Lý Công Việc & Hợp Đồng Chung
 */

function saveTaskToSheet(taskData, currentUser) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let taskSheet = getTasksSheet(ss);
  let histSheet = getHistorySheet(ss);

  const taskRows = taskSheet.getDataRange().getValues();
  const now = new Date();
  const nowStr = Utilities.formatDate(now, Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm:ss');
  
  let targetRowIndex = -1;
  let oldTask = null;

  if (taskData.id) {
    for (let i = 1; i < taskRows.length; i++) {
      if (String(taskRows[i][0]) === String(taskData.id)) {
        targetRowIndex = i + 1;
        oldTask = taskRows[i];
        break;
      }
    }
  }

  if (targetRowIndex !== -1 && oldTask) {
    const isLead = String(oldTask[7]).trim().toLowerCase() === currentUser.name.trim().toLowerCase();
    const isAdmin = currentUser.role === 'Admin';
    const isDeptLead = currentUser.role === 'Trưởng phòng' && currentUser.dept === oldTask[1];

    if (!isAdmin && !isDeptLead && !isLead) {
      throw new Error('Chỉ Admin, Trưởng phòng phụ trách hoặc Chủ trì nhiệm vụ mới được phép sửa!');
    }
  }

  const taskId = taskData.id ? String(taskData.id) : String(Date.now());
  const directionsStr = JSON.stringify(taskData.directionsList || []);
  const watchersStr = JSON.stringify(taskData.watchers || []);
  const checklistStr = JSON.stringify(taskData.checklist || []);
  const createdAtVal = taskData.createdAt || (oldTask && oldTask[21]) || Date.now();

  const rowData = [
    taskId,
    taskData.department || '',
    taskData.workType || 'Theo kế hoạch',
    taskData.year || 2026,
    taskData.month || 10,
    taskData.week || 40,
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
    taskData.weight || 3,
    watchersStr,
    checklistStr,
    createdAtVal,
    taskData.parentId || ''
  ];

  // Đảm bảo tiêu đề cột parent_id ở hàng 1 cột 23 nếu chưa có
  try {
    if (taskSheet.getLastColumn() < 23 || !taskSheet.getRange(1, 23).getValue()) {
      taskSheet.getRange(1, 23).setValue('parent_id').setFontWeight('bold');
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
    if (String(oldTask[1]) !== String(taskData.department)) changes.push(`Phòng ban: "${oldTask[1]}" -> "${taskData.department}"`);
    if (String(oldTask[6]) !== String(taskData.title)) changes.push(`Nội dung: "${oldTask[6]}" -> "${taskData.title}"`);
    if (String(oldTask[7]) !== String(taskData.lead)) changes.push(`Chủ trì: [${oldTask[7]}] -> [${taskData.lead}]`);
    if (String(oldTask[12]) !== String(taskData.status)) changes.push(`Trạng thái: [${oldTask[12]}] -> [${taskData.status}]`);

    taskSheet.getRange(targetRowIndex, 1, 1, rowData.length).setValues([rowData]);
    logAction = 'Chỉnh sửa chi tiết nhiệm vụ';
    logDetails = changes.length > 0 ? changes.join(' | ') : 'Cập nhật lại thông tin nhiệm vụ';
  } else {
    taskSheet.appendRow(rowData);
    logAction = 'Khởi tạo nhiệm vụ mới';
    logDetails = `Tạo mới: "${taskData.title}" (Chủ trì: ${taskData.lead}, Hạn: ${formatVNDate(taskData.deadline)})`;
  }

  histSheet.appendRow([
    String(Date.now()),
    taskId,
    currentUser.name,
    currentUser.role,
    logAction,
    logDetails,
    nowStr
  ]);

  try {
    notifyTaskEmail(taskData, currentUser, logAction);
  } catch(e) {
    console.warn('Lỗi khi gửi email:', e);
  }

  return { success: true, taskId: taskId };
}

/**
 * Gửi email thông báo tự động khi thay đổi nhiệm vụ hoặc có chỉ đạo
 */
function notifyTaskEmail(task, actor, actionTitle) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cfgSheet = getConfigSheet(ss);
  if (!cfgSheet) return;

  const cfgRows = cfgSheet.getDataRange().getValues();
  const targetNames = [String(task.lead || '').trim().toLowerCase()];
  if (task.collab) {
    String(task.collab).split(',').forEach(c => targetNames.push(c.trim().toLowerCase()));
  }

  const emails = [];
  for (let i = 1; i < cfgRows.length; i++) {
    const sName = String(cfgRows[i][1] || '').trim().toLowerCase();
    const sEmail = String(cfgRows[i][18] || '').trim(); // Cột S (18)
    if (sEmail && targetNames.includes(sName) && sName !== actor.name.trim().toLowerCase()) {
      emails.push(sEmail);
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
 * 3. Thêm hoặc Chỉnh sửa ý kiến chỉ đạo
 */
function addOrUpdateDirection(taskId, directionId, directionText, currentUser) {
  if (currentUser.role !== 'Admin' && currentUser.role !== 'Trưởng phòng') {
    throw new Error('Chỉ Trưởng phòng hoặc Quản trị viên mới có quyền xử lý ý kiến chỉ đạo!');
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  let histSheet = getHistorySheet(ss);

  const taskRows = taskSheet.getDataRange().getValues();
  const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm:ss');
  
  for (let i = 1; i < taskRows.length; i++) {
    if (String(taskRows[i][0]) === String(taskId)) {
      let currentDirections = [];
      const rawDirections = taskRows[i][17];
      if (rawDirections && String(rawDirections).trim() !== '') {
        try {
          currentDirections = JSON.parse(rawDirections);
        } catch(e) {
          currentDirections = [];
        }
      }

      let isEdit = false;
      if (directionId) {
        const idx = currentDirections.findIndex(d => String(d.id) === String(directionId));
        if (idx !== -1) {
          currentDirections[idx].text = directionText.trim();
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
          timestamp: nowStr
        });
      }

      taskSheet.getRange(i + 1, 18).setValue(JSON.stringify(currentDirections));

      histSheet.appendRow([
        String(Date.now()),
        String(taskId),
        currentUser.name,
        currentUser.role,
        isEdit ? 'Chỉnh sửa ý kiến chỉ đạo' : 'Ý kiến chỉ đạo',
        `Chỉ đạo: "${directionText.trim()}"`,
        nowStr
      ]);

      try {
        const dummyTask = {
          title: taskRows[i][6],
          lead: taskRows[i][7],
          collab: taskRows[i][8],
          deadline: taskRows[i][9],
          weight: taskRows[i][18],
          status: taskRows[i][12],
          result: `CHỈ ĐẠO MỚI TỪ LÃNH ĐẠO: "${directionText.trim()}"`
        };
        notifyTaskEmail(dummyTask, currentUser, isEdit ? 'Đã chỉnh sửa ý kiến chỉ đạo' : 'Ý kiến chỉ đạo mới từ Lãnh đạo');
      } catch(e) {}

      return { success: true, directionsList: currentDirections };
    }
  }
  return { success: false, message: 'Không tìm thấy nhiệm vụ!' };
}

/**
 * 4. Bật / Tắt theo dõi nhiệm vụ
 */
function toggleWatchTaskInSheet(taskId, userId) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  const rows = taskSheet.getDataRange().getValues();

  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(taskId)) {
      let watchers = [];
      if (rows[i][19] && String(rows[i][19]).trim() !== '') {
        try { watchers = JSON.parse(rows[i][19]); } catch(e) {}
      }
      const idx = watchers.indexOf(String(userId));
      let isWatching = false;
      if (idx !== -1) {
        watchers.splice(idx, 1);
      } else {
        watchers.push(String(userId));
        isWatching = true;
      }
      taskSheet.getRange(i + 1, 20).setValue(JSON.stringify(watchers));
      return { success: true, isWatching: isWatching, watchers: watchers };
    }
  }
  return { success: false };
}

/**
 * 5. Cập nhật Checklist công việc con
 */
function updateChecklistInSheet(taskId, checklistItems) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  const rows = taskSheet.getDataRange().getValues();

  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(taskId)) {
      taskSheet.getRange(i + 1, 21).setValue(JSON.stringify(checklistItems || []));
      return { success: true };
    }
  }
  return { success: false };
}

/**
 * 6. Lưu / Cập nhật Hợp đồng (Hỗ trợ phân quyền Cán bộ quản lý HĐ)
 */
function saveContractToSheet(cData, currentUser) {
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
  const hasAccess = currentUser.role === 'Admin' || 
                    currentUser.role === 'Trưởng phòng' || 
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
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cSheet = getContractsSheet(ss);
  const rows = cSheet.getDataRange().getValues();
  const uName = String((currentUser && currentUser.name) || '').trim().toLowerCase();

  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(cid)) {
      const existingManager = String(rows[i][17] || '').trim().toLowerCase();
      const isManager = uName !== '' && existingManager === uName;
      const hasAccess = currentUser.role === 'Admin' || 
                        currentUser.role === 'Trưởng phòng' || 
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
  const hasAccess = currentUser.role === 'Admin' || 
                    currentUser.role === 'Trưởng phòng' || 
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

      const hasAccess = currentUser.role === 'Admin' || 
                        currentUser.role === 'Trưởng phòng' || 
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
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cfgSheet = getConfigSheet(ss);
  if (!cfgSheet) return { success: false, message: 'Không tìm thấy bảng cấu hình' };

  const rows = cfgSheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(userId)) {
      // Cột F là cột số 6 (Password)
      cfgSheet.getRange(i + 1, 6).setValue(newPassword);
      SpreadsheetApp.flush();
      return { success: true };
    }
  }
  return { success: false, message: 'Không tìm thấy tài khoản để đổi mật khẩu' };
}

/**
 * 9. Các hàm đồng bộ hệ thống khác
 */
function updateReadNotificationsInSheet(userId, readNotifsList) {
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
  if (currentUser.role !== 'Admin') {
    throw new Error('Chỉ Admin mới có quyền cập nhật cấu hình hệ thống!');
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let cfgSheet = getConfigSheet(ss);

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

  if (configData.staff && configData.staff.length > 0) {
    const staffArr = configData.staff.map(s => [
      s.id,
      s.name,
      s.role,
      s.dept,
      s.username,
      s.password,
      s.status || 'Active',
      s.theme || 'indigo',
      JSON.stringify(s.readNotifs || [])
    ]);
    cfgSheet.getRange(2, 1, staffArr.length, 9).setValues(staffArr);

    // Ghi email và menu ở cột S và U
    const emailArr = configData.staff.map(s => [s.email || '']);
    cfgSheet.getRange(2, 19, emailArr.length, 1).setValues(emailArr);

    const menuArr = configData.staff.map(s => [JSON.stringify(s.allowedMenus || ['work', 'personal', 'stats', 'contracts', 'enrollment'])]);
    cfgSheet.getRange(2, 21, menuArr.length, 1).setValues(menuArr);
  }

  if (configData.departments && configData.departments.length > 0) {
    const deptArr = configData.departments.map(d => [typeof d === 'object' && d ? (d.name || '') : String(d)]);
    cfgSheet.getRange(2, 11, deptArr.length, 1).setValues(deptArr);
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

  SpreadsheetApp.flush();
  return { success: true };
}

function importTasksBatch(tasksList, currentUser) {
  if (currentUser.role !== 'Admin' && currentUser.role !== 'Trưởng phòng') {
    throw new Error('Chỉ Admin và Trưởng phòng mới có quyền nhập dữ liệu từ Excel!');
  }
  if (!tasksList || tasksList.length === 0) return { success: false, message: 'Danh sách rỗng' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  let histSheet = getHistorySheet(ss);

  const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm:ss');
  const rows = [];
  const logs = [];

  tasksList.forEach((t, idx) => {
    const taskId = String(Date.now() + idx);
    rows.push([
      taskId,
      t.department || '',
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
      t.parentId || ''
    ]);

    logs.push([
      String(Date.now() + idx),
      taskId,
      currentUser.name,
      currentUser.role,
      'Nhập từ file Excel',
      `Import nhiệm vụ: "${t.title}"`,
      nowStr
    ]);
  });

  if (rows.length > 0) {
    taskSheet.getRange(taskSheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
    histSheet.getRange(histSheet.getLastRow() + 1, 1, logs.length, logs[0].length).setValues(logs);
  }

  return { success: true, count: rows.length };
}

function deleteTaskFromSheet(taskId, currentUser) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const taskSheet = getTasksSheet(ss);
  const taskRows = taskSheet.getDataRange().getValues();

  for (let i = 1; i < taskRows.length; i++) {
    if (String(taskRows[i][0]) === String(taskId)) {
      const task = taskRows[i];
      const isLead = String(task[7]).trim().toLowerCase() === currentUser.name.trim().toLowerCase();
      const isAdmin = currentUser.role === 'Admin';
      const isDeptLead = currentUser.role === 'Trưởng phòng' && currentUser.dept === task[1];

      if (!isAdmin && !isDeptLead && !isLead) {
        throw new Error('Bạn không có quyền xóa nhiệm vụ này!');
      }

      taskSheet.deleteRow(i + 1);
      return { success: true };
    }
  }
  return { success: false, message: 'Không tìm thấy dòng nhiệm vụ' };
}

/**
 * ========================================================
 * MODULE QUẢN LÝ HỢP ĐỒNG TUYỂN SINH
 * ========================================================
 */

/**
 * Lưu hoặc cập nhật một hợp đồng trường tuyển sinh
 */
