/**
 * EnrollmentService.js - Phục vụ toàn bộ nghiệp vụ Module Quản Lý Hợp Đồng Tuyển Sinh
 */

function saveTsContractToSheet(contractData, currentUser) {
  assertApiCall_();
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const s = getTsContractsSheet(ss);
    const data = s.getDataRange().getValues();
    let headers = data[0].map(h => String(h).trim());
    if (!headers.includes('year')) {
      s.getRange(1, headers.length + 1).setValue('year');
      headers.push('year');
    }
    if (!headers.includes('isComposite')) {
      s.getRange(1, headers.length + 1).setValue('isComposite');
      headers.push('isComposite');
    }
    if (!headers.includes('childSchoolCodes')) {
      s.getRange(1, headers.length + 1).setValue('childSchoolCodes');
      headers.push('childSchoolCodes');
    }
    if (!headers.includes('compositeType')) {
      s.getRange(1, headers.length + 1).setValue('compositeType');
      headers.push('compositeType');
    }

    let rowIndex = -1;
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][0]).trim() === String(contractData.id).trim() || 
          String(data[i][2]).trim() === String(contractData.schoolCode).trim()) {
        rowIndex = i + 1;
        break;
      }
    }
    
    if (contractData.progressHistory && typeof contractData.progressHistory !== 'string') {
      try {
        contractData.progressHistory = JSON.stringify(contractData.progressHistory);
      } catch(e) {}
    }

    // Xử lý childSchoolCodes, compositeType và isComposite
    const sCodeClean = String(contractData.schoolCode || '').trim().toUpperCase();
    let childCodesArr = [];
    if (contractData.childSchoolCodes) {
      if (Array.isArray(contractData.childSchoolCodes)) {
        childCodesArr = contractData.childSchoolCodes;
      } else if (typeof contractData.childSchoolCodes === 'string') {
        try {
          childCodesArr = JSON.parse(contractData.childSchoolCodes);
        } catch(e) {
          childCodesArr = contractData.childSchoolCodes.split(',').map(c => c.trim()).filter(Boolean);
        }
      }
    }
    // Loại trừ chính mã trường mẹ khỏi danh sách con
    childCodesArr = childCodesArr.filter(c => String(c).trim().toUpperCase() !== sCodeClean);

    if (!contractData.compositeType) {
      if (['DT', 'DH', 'DD'].includes(sCodeClean)) {
        contractData.compositeType = 'REGION';
      } else if (childCodesArr.length > 0) {
        contractData.compositeType = 'BRANCH';
      } else {
        contractData.compositeType = 'INDEPENDENT';
      }
    }

    contractData.isComposite = contractData.compositeType !== 'INDEPENDENT' && childCodesArr.length > 0;
    contractData.childSchoolCodes = JSON.stringify(childCodesArr);
    contractData.year = Number(contractData.year) || 2026;
    contractData.updatedAt = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    contractData.updatedBy = (currentUser && currentUser.name) ? currentUser.name : 'System';
    
    const rowValues = headers.map(h => {
      let val = contractData[h];
      if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
      return val !== undefined && val !== null ? val : '';
    });
    
    if (rowIndex > 0) {
      s.getRange(rowIndex, 1, 1, headers.length).setValues([rowValues]);
    } else {
      s.appendRow(rowValues);
    }

    // Ghi nhật ký thao tác vào Lịch sử hệ thống
    try {
      if (typeof logSystemAction === 'function') {
        const actName = rowIndex !== -1 ? ('Cập nhật tiến độ trường ' + contractData.schoolCode) : ('Thêm trường mới ' + contractData.schoolCode);
        const detParts = [];
        if (contractData.isComposite) detParts.push('ĐH Vùng (' + childCodesArr.length + ' đơn vị: ' + childCodesArr.join(', ') + ')');
        if (contractData.hdStatus) detParts.push('HĐ: ' + contractData.hdStatus);
        if (contractData.hdHardReceived) detParts.push('Bản cứng HĐ: ' + contractData.hdHardReceived);
        if (contractData.tlStatus) detParts.push('BBTL: ' + contractData.tlStatus);
        if (contractData.tlHardReceived) detParts.push('Bản cứng TL: ' + contractData.tlHardReceived);
        if (contractData.bkHanded) detParts.push('Đã giao ĐHBK');
        if (contractData.hdNote) detParts.push('Ghi chú: ' + contractData.hdNote);
        logSystemAction('Hợp đồng tuyển sinh', contractData.schoolCode, actName, detParts.join(' | ') || 'Cập nhật thông tin', currentUser);
      }
    } catch(eLog) {
      Logger.log('Lỗi logSystemAction trong EnrollmentService: ' + eLog);
    }

    // ĐỒNG BỘ QUAN HỆ TRƯỜNG CON TRỰC THUỘC SANG TS_SoLieuGoc (tsWishes)
    try {
      const wSheet = getTsWishesSheet(ss);
      if (wSheet && wSheet.getLastRow() > 1) {
        const wData = wSheet.getDataRange().getValues();
        const wHeaders = wData[0].map(h => String(h).trim());
        const scIdx = wHeaders.indexOf('schoolCode');
        const pcIdx = wHeaders.indexOf('parentCode');
        
        if (scIdx >= 0 && pcIdx >= 0) {
          const parentCode = String(contractData.schoolCode || '').trim().toUpperCase();
          const childUpperSet = new Set(contractData.isComposite ? childCodesArr.map(c => String(c).trim().toUpperCase()) : []);

          for (let i = 1; i < wData.length; i++) {
            const sc = String(wData[i][scIdx] || '').trim().toUpperCase();
            const currentPc = String(wData[i][pcIdx] || '').trim().toUpperCase();
            
            if (childUpperSet.has(sc)) {
              if (currentPc !== parentCode) {
                wSheet.getRange(i + 1, pcIdx + 1).setValue(contractData.schoolCode);
              }
            } else if (currentPc === parentCode) {
              // Trường con trước đó bị gỡ bỏ khỏi ĐH Vùng
              wSheet.getRange(i + 1, pcIdx + 1).setValue('');
            }
          }
        }
      }
    } catch(errWishSync) {
      Logger.log('Lỗi đồng bộ parentCode sang TS_SoLieuGoc: ' + errWishSync);
    }

    invalidateEnrollmentCache_();
    return { success: true, contract: contractData };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

/**
 * Lưu hoặc cập nhật một dòng số liệu gốc nguyện vọng
 */
function saveTsWishToSheet(wishData, currentUser) {
  assertApiCall_();
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const s = getTsWishesSheet(ss);
    const data = s.getDataRange().getValues();
    let headers = data[0].map(h => String(h).trim());
    if (!headers.includes('year')) {
      s.getRange(1, headers.length + 1).setValue('year');
      headers.push('year');
    }
    let rowIndex = -1;
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][0]).trim() === String(wishData.id).trim() ||
          (String(data[i][1]).trim() === String(wishData.schoolCode).trim() && String(data[i][4]).trim() === String(wishData.parentCode || '').trim())) {
        rowIndex = i + 1;
        break;
      }
    }
    
    wishData.year = Number(wishData.year) || 2026;
    wishData.amountTT = Number(wishData.paidWishes || 0) * Number(wishData.rateTT || 3100);
    wishData.amountVT = Number(wishData.paidWishes || 0) * Number(wishData.rateVT || 1025);
    wishData.isUnder1M = wishData.amountTT < 1000000;
    wishData.updatedAt = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    wishData.updatedBy = (currentUser && currentUser.name) ? currentUser.name : 'System';

    const rowValues = headers.map(h => {
      let val = wishData[h];
      if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
      return val !== undefined && val !== null ? val : '';
    });
    
    if (rowIndex > 0) {
      s.getRange(rowIndex, 1, 1, headers.length).setValues([rowValues]);
    } else {
      s.appendRow(rowValues);
    }
    invalidateEnrollmentCache_();
    return { success: true, wish: wishData };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

/**
 * Cập nhật trạng thái hàng loạt hợp đồng (Bàn giao Bách Khoa, ...)
 */
function batchUpdateTsContractsInSheet(contractsList, currentUser) {
  assertApiCall_();
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const s = getTsContractsSheet(ss);
    const data = s.getDataRange().getValues();
    const headers = data[0].map(h => String(h).trim());
    const idMap = {};
    for (let i = 1; i < data.length; i++) {
      idMap[String(data[i][0]).trim()] = i + 1;
    }
    
    const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    const uName = (currentUser && currentUser.name) ? currentUser.name : 'System';

    contractsList.forEach(c => {
      const rIdx = idMap[String(c.id).trim()];
      if (rIdx) {
        c.updatedAt = nowStr;
        c.updatedBy = uName;
        const rowVals = headers.map(h => {
          let val = c[h];
          if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
          return val !== undefined && val !== null ? val : '';
        });
        s.getRange(rIdx, 1, 1, headers.length).setValues([rowVals]);
      }
    });
    invalidateEnrollmentCache_();
    return { success: true };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

/**
 * Xóa một trường khỏi danh mục hợp đồng tuyển sinh
 */
function deleteTsContractFromSheet(contractId, currentUser) {
  assertApiCall_();
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const s = getTsContractsSheet(ss);
    const data = s.getDataRange().getValues();
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][0]).trim() === String(contractId).trim() || 
          String(data[i][2]).trim() === String(contractId).trim()) {
        s.deleteRow(i + 1);
        invalidateEnrollmentCache_();
        return { success: true };
      }
    }
    return { success: false, error: 'Không tìm thấy trường cần xóa' };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

/**
 * Đọc toàn bộ dữ liệu Hợp đồng Tuyển sinh (TS_TienDoHopDong + TS_SoLieuGoc) từ Sheet.
 * Dùng chung cho fetchAllAppData và fetchEnrollmentData để hai đường tải luôn cho cùng kết quả.
 */
function readTsEnrollmentData_(ss) {
  // Đọc Tiến độ Hợp đồng Tuyển sinh
  let tsContracts = [];
  try {
    const tsSheet = getTsContractsSheet(ss);
    if (tsSheet && tsSheet.getLastRow() > 1) {
      const tsRows = tsSheet.getDataRange().getValues();
      const headers = tsRows[0].map(h => String(h).trim());
      for (let i = 1; i < tsRows.length; i++) {
        const row = tsRows[i];
        if (!row[0] && !row[1]) continue;
        let obj = {};
        headers.forEach((h, idx) => {
          let val = row[idx];
          if (val instanceof Date) {
            val = Utilities.formatDate(val, Session.getScriptTimeZone(), 'yyyy-MM-dd');
          } else {
            val = val !== undefined && val !== null ? val : '';
          }
          obj[h] = val;
        });
        obj.stt = Number(obj.stt || i);
        if (obj.schoolCode === 'D83') {
          obj.schoolCode = 'E27';
          obj.schoolName = 'TRƯỜNG CAO ĐẲNG Y TẾ THANH HÓA';
          obj.compositeNote = '';
        }
        if (obj.compositeNote && (obj.compositeNote.includes('triệu') || obj.compositeNote.includes('1M') || obj.compositeNote.includes('E27'))) {
          obj.compositeNote = '';
        }
        obj.year = Number(obj.year) || 2026;
        obj.paidWishes = Number(obj.paidWishes || 0);
        obj.amountTT = Number(obj.amountTT || 0);
        obj.amountVT = Number(obj.amountVT || 0);
        obj.isUnder1M = String(obj.isUnder1M).toUpperCase() === 'TRUE' || obj.isUnder1M === true;
        obj.bkHanded = String(obj.bkHanded).toUpperCase() === 'TRUE' || obj.bkHanded === true || String(obj.bkHanded).toLowerCase() === 'đã giao';
        obj.vtHanded = String(obj.vtHanded).toUpperCase() === 'TRUE' || obj.vtHanded === true || String(obj.vtHanded).toLowerCase() === 'đã giao' || obj.bkHanded;
        var rawHistory = obj.progressHistory;
        obj.progressHistory = [];
        if (rawHistory && String(rawHistory).trim() !== '') {
          try {
            var parsedHistory = typeof rawHistory === 'string' ? JSON.parse(rawHistory) : rawHistory;
            if (Array.isArray(parsedHistory)) obj.progressHistory = parsedHistory;
          } catch(e) { obj.progressHistory = []; }
        }
        var rawChildCodes = obj.childSchoolCodes;
        var childArr = [];
        if (rawChildCodes && String(rawChildCodes).trim() !== '') {
          try {
            childArr = typeof rawChildCodes === 'string' ? JSON.parse(rawChildCodes) : rawChildCodes;
          } catch(e) {
            childArr = String(rawChildCodes).split(',').map(function(s) { return s.trim(); }).filter(Boolean);
          }
        }
        var cleanCode = String(obj.schoolCode || '').trim().toUpperCase();
        var filteredChildArr = (Array.isArray(childArr) ? childArr : []).filter(function(c) {
          return String(c).trim().toUpperCase() !== cleanCode;
        });
        obj.childSchoolCodes = filteredChildArr;
        
        if (!obj.compositeType) {
          if (['DT', 'DH', 'DD'].includes(cleanCode)) {
            obj.compositeType = 'REGION';
          } else if (filteredChildArr.length > 0) {
            obj.compositeType = 'BRANCH';
          } else {
            obj.compositeType = 'INDEPENDENT';
          }
        }
        obj.isComposite = obj.compositeType !== 'INDEPENDENT' && obj.childSchoolCodes.length > 0;
                  // Chuẩn hóa tự động trạng thái 3 giai đoạn nếu chưa có
        const hr = String(obj.hdHardReceived || '').toLowerCase();
        const hs = String(obj.hdStatus || '').toLowerCase();
        if (hr.includes('nhận') || hr.includes('đủ') || hr.includes('rồi') || hr.includes('ký') || hr.includes('cứng')) {
          obj.hdState = 'Đã nhận bản cứng';
        } else if (hs.includes('mềm') || hs.includes('xong') || hs.includes('gửi') || hs.includes('hoàn thiện') || hs.includes('file')) {
          obj.hdState = 'Đã gửi bản mềm';
        } else {
          obj.hdState = obj.hdState || 'Đang dự thảo';
        }

        const ps = String(obj.plStatus || '').toLowerCase();
        if (ps.includes('nhận') || ps.includes('đủ') || ps.includes('cứng')) {
          obj.plState = 'Đã nhận bản cứng';
        } else if (ps.includes('gửi') || ps.includes('xong') || ps.includes('mềm')) {
          obj.plState = 'Đã gửi bản mềm';
        } else if (ps.includes('dự thảo') || ps.includes('làm') || ps.includes('đang')) {
          obj.plState = 'Đang dự thảo';
        } else {
          obj.plState = obj.plState || 'Không';
        }

        const tr = String(obj.tlHardReceived || '').toLowerCase();
        const tStatus = String(obj.tlStatus || '').toLowerCase();
        if (tr.includes('nhận') || tr.includes('đủ') || tr.includes('rồi') || tr.includes('cứng')) {
          obj.tlState = 'Đã nhận bản cứng';
        } else if (tStatus.includes('mềm') || tStatus.includes('xong') || tStatus.includes('gửi') || tStatus.includes('file')) {
          obj.tlState = 'Đã gửi bản mềm';
        } else {
          obj.tlState = obj.tlState || 'Đang dự thảo';
        }
        tsContracts.push(obj);
      }
    }
  } catch (e) {
    Logger.log('Lỗi đọc tsContracts: ' + e);
    if (typeof TS_SEED_DATA !== 'undefined' && TS_SEED_DATA.contractProgress) {
      tsContracts = TS_SEED_DATA.contractProgress;
    }
  }

  // Đọc Số liệu gốc Nghiệm thu Tuyển sinh
  let tsWishes = [];
  try {
    const wishSheet = getTsWishesSheet(ss);
    if (wishSheet && wishSheet.getLastRow() > 1) {
      const wishRows = wishSheet.getDataRange().getValues();
      const headers = wishRows[0].map(h => String(h).trim());
      for (let i = 1; i < wishRows.length; i++) {
        const row = wishRows[i];
        if (!row[0] && !row[1]) continue;
        let obj = {};
        headers.forEach((h, idx) => {
          let val = row[idx];
          if (val instanceof Date) {
            val = Utilities.formatDate(val, Session.getScriptTimeZone(), 'yyyy-MM-dd');
          } else {
            val = val !== undefined && val !== null ? val : '';
          }
          obj[h] = val;
        });
        obj.year = Number(obj.year) || 2026;
        obj.paidWishes = Number(obj.paidWishes || 0);
        obj.rateTT = Number(obj.rateTT || 3100);
        obj.rateVT = Number(obj.rateVT || 1025);
        obj.amountTT = Number(obj.amountTT) || (obj.paidWishes * obj.rateTT);
        obj.amountVT = Number(obj.amountVT) || (obj.paidWishes * obj.rateVT);
        obj.isUnder1M = String(obj.isUnder1M).toUpperCase() === 'TRUE' || obj.isUnder1M === true;
        tsWishes.push(obj);
      }
    }
  } catch (e) {
    Logger.log('Lỗi đọc tsWishes: ' + e);
    if (typeof TS_SEED_DATA !== 'undefined' && TS_SEED_DATA.rawWishes) {
      tsWishes = TS_SEED_DATA.rawWishes;
    }
  }

  // Tự động đồng bộ trường con trực thuộc và chuẩn hóa compositeType cho 14 trường
  try {
    const REGION_CODES = ['DT', 'DH', 'DD'];
    const BRANCH_CODES = ['XDA', 'SPS', 'DTT', 'LPS', 'NLS', 'DKS', 'HCP', 'GTA', 'HTC', 'NHH', 'DMS'];

    tsContracts.forEach(c => {
      const pCode = String(c.schoolCode || '').trim().toUpperCase();
      const children = tsWishes
        .filter(w => String(w.parentCode || '').trim().toUpperCase() === pCode && String(w.schoolCode || '').trim().toUpperCase() !== pCode)
        .map(w => w.schoolCode);

      // Hợp nhất danh sách con từ hợp đồng và từ tsWishes
      const currentChildren = Array.isArray(c.childSchoolCodes) ? c.childSchoolCodes : [];
      const mergedChildren = Array.from(new Set([...currentChildren, ...children])).filter(ch => String(ch).trim().toUpperCase() !== pCode);
      c.childSchoolCodes = mergedChildren;

      // Chuẩn hóa compositeType chuẩn xác tuyệt đối
      if (REGION_CODES.includes(pCode)) {
        c.compositeType = 'REGION';
        c.isComposite = true;
      } else if (c.childSchoolCodes.length > 0 || BRANCH_CODES.includes(pCode)) {
        c.compositeType = 'BRANCH';
        c.isComposite = true;
      } else {
        c.compositeType = 'INDEPENDENT';
        c.isComposite = false;
      }
    });
  } catch(eSync) {
    Logger.log('Lỗi sync childSchoolCodes trong Code.js: ' + eSync);
  }

  return { tsContracts: tsContracts, tsWishes: tsWishes };
}

/**
 * Tải riêng số liệu Hợp đồng Tuyển sinh phục vụ On-Demand Loading (Tab 5)
 * Luôn trả về { success: true, ... } vì client chỉ nhận dữ liệu khi có success.
 */
function fetchEnrollmentData(forceRefresh) {
  assertApiCall_();
  try {
    if (!forceRefresh) {
      const cached = getAppCacheChunked('TS_ENROLLMENT_DATA');
      if (cached && cached.success && Array.isArray(cached.tsContracts)) return cached;
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const data = readTsEnrollmentData_(ss);
    const result = {
      success: true,
      tsContracts: data.tsContracts,
      tsWishes: data.tsWishes,
      tsAuditSummary: (typeof TS_SEED_DATA !== 'undefined' ? TS_SEED_DATA.auditSummary : null)
    };
    setAppCacheChunked('TS_ENROLLMENT_DATA', result, 1800);
    return result;
  } catch (err) {
    Logger.log('fetchEnrollmentData error: ' + err);
    return { success: false, error: err.toString() };
  }
}

/**
 * Xóa bộ đệm dữ liệu Tuyển sinh sau mỗi lần ghi để lần tải sau lấy số liệu mới nhất
 */
function invalidateEnrollmentCache_() {
  clearAppCache('TS_ENROLLMENT_DATA');
  clearAppCache('ALL_APP_DATA');
}

/**
 * Nhap du lieu dong loat cho mot nam tu Excel (Contracts & Wishes)
 */
function batchImportTsYearData(year, contractsList, wishesList, currentUser) {
  assertApiCall_();
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    year = Number(year) || 2026;
    const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    const uName = (currentUser && currentUser.name) ? currentUser.name : 'System';

    let countContracts = 0;
    let countWishes = 0;

    // 1. Luu hop dong
    if (contractsList && contractsList.length > 0) {
      const cSheet = getTsContractsSheet(ss);
      const cData = cSheet.getDataRange().getValues();
      let cHeaders = cData[0].map(h => String(h).trim());
      if (!cHeaders.includes('year')) {
        cSheet.getRange(1, cHeaders.length + 1).setValue('year');
        cHeaders.push('year');
      }

      const rowsToAppend = contractsList.map(c => {
        c.year = year;
        c.updatedAt = nowStr;
        c.updatedBy = uName;
        return cHeaders.map(h => {
          let val = c[h];
          if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
          if (h === 'progressHistory' && typeof val !== 'string') return JSON.stringify(val || []);
          if (h === 'childSchoolCodes' && typeof val !== 'string') return JSON.stringify(val || []);
          return val !== undefined && val !== null ? val : '';
        });
      });

      if (rowsToAppend.length > 0) {
        cSheet.getRange(cSheet.getLastRow() + 1, 1, rowsToAppend.length, cHeaders.length).setValues(rowsToAppend);
        countContracts = rowsToAppend.length;
      }
    }

    // 2. Luu nguyen vong
    if (wishesList && wishesList.length > 0) {
      const wSheet = getTsWishesSheet(ss);
      const wData = wSheet.getDataRange().getValues();
      let wHeaders = wData[0].map(h => String(h).trim());
      if (!wHeaders.includes('year')) {
        wSheet.getRange(1, wHeaders.length + 1).setValue('year');
        wHeaders.push('year');
      }

      const rowsToAppend = wishesList.map(w => {
        w.year = year;
        w.updatedAt = nowStr;
        w.updatedBy = uName;
        return wHeaders.map(h => {
          let val = w[h];
          if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
          return val !== undefined && val !== null ? val : '';
        });
      });

      if (rowsToAppend.length > 0) {
        wSheet.getRange(wSheet.getLastRow() + 1, 1, rowsToAppend.length, wHeaders.length).setValues(rowsToAppend);
        countWishes = rowsToAppend.length;
      }
    }

    invalidateEnrollmentCache_();

    return { success: true, countContracts: countContracts, countWishes: countWishes };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}


/**
 * Lưu cập nhật trạng thái hàng loạt cho nhiều hợp đồng tuyển sinh
 */
function batchSaveTsContractsToSheet(contractsList, currentUser) {
  assertApiCall_();
  try {
    if (!contractsList || !Array.isArray(contractsList) || contractsList.length === 0) {
      return { success: true, count: 0 };
    }
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const s = getTsContractsSheet(ss);
    const data = s.getDataRange().getValues();
    let headers = data[0].map(h => String(h).trim());
    if (!headers.includes('year')) {
      s.getRange(1, headers.length + 1).setValue('year');
      headers.push('year');
    }

    const rowMap = {};
    for (let i = 1; i < data.length; i++) {
      const id = String(data[i][0]).trim();
      const code = String(data[i][2]).trim();
      if (id) rowMap[id] = i + 1;
      if (code) rowMap[code] = i + 1;
    }

    const timeStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    const uName = (currentUser && currentUser.name) ? currentUser.name : 'System';

    contractsList.forEach(contractData => {
      if (contractData.progressHistory && typeof contractData.progressHistory !== 'string') {
        try {
          contractData.progressHistory = JSON.stringify(contractData.progressHistory);
        } catch(e) {}
      }
      contractData.year = Number(contractData.year) || 2026;
      contractData.updatedAt = timeStr;
      contractData.updatedBy = uName;

      const rowIndex = rowMap[contractData.id] || rowMap[contractData.schoolCode] || -1;
      const rowValues = headers.map(h => {
        let val = contractData[h];
        if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
        return val !== undefined && val !== null ? val : '';
      });

      if (rowIndex > 0) {
        s.getRange(rowIndex, 1, 1, headers.length).setValues([rowValues]);
      } else {
        s.appendRow(rowValues);
      }
    });

    invalidateEnrollmentCache_();

    return { success: true, count: contractsList.length };
  } catch(err) {
    return { success: false, error: err.toString() };
  }
}
