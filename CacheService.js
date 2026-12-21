/**
 * CacheService.js - Tầng đệm dữ liệu hiệu năng cao cho Google Apps Script
 * Hỗ trợ lưu trữ chunked cho đối tượng lớn hơn 100KB (vượt giới hạn mặc định của GAS CacheService)
 */

function setAppCacheChunked(key, data, ttlSeconds) {
  try {
    const cache = CacheService.getScriptCache();
    const jsonStr = typeof data === 'string' ? data : JSON.stringify(data);
    const chunkSize = 90000; // An toàn dưới 100KB của GAS
    const totalChunks = Math.ceil(jsonStr.length / chunkSize);
    const ttl = ttlSeconds || 1800; // Mặc định 30 phút

    const batch = {};
    batch[key + '_count'] = String(totalChunks);
    for (let i = 0; i < totalChunks; i++) {
      batch[key + '_' + i] = jsonStr.substring(i * chunkSize, (i + 1) * chunkSize);
    }
    cache.putAll(batch, ttl);
  } catch (e) {
    Logger.log('Cache write error: ' + e);
  }
}

function getAppCacheChunked(key) {
  try {
    const cache = CacheService.getScriptCache();
    const countStr = cache.get(key + '_count');
    if (!countStr) return null;
    const count = parseInt(countStr, 10);
    if (!count || count <= 0) return null;

    const keys = [];
    for (let i = 0; i < count; i++) {
      keys.push(key + '_' + i);
    }
    const fetched = cache.getAll(keys);
    let fullStr = '';
    for (let i = 0; i < count; i++) {
      const chunk = fetched[key + '_' + i];
      if (chunk === undefined || chunk === null) return null; // Cache miss từng phần
      fullStr += chunk;
    }
    return JSON.parse(fullStr);
  } catch (e) {
    Logger.log('Cache read error: ' + e);
    return null;
  }
}

function clearAppCache(key) {
  try {
    const cache = CacheService.getScriptCache();
    const countStr = cache.get(key + '_count');
    if (countStr) {
      const count = parseInt(countStr, 10);
      const keys = [key + '_count'];
      for (let i = 0; i < count; i++) {
        keys.push(key + '_' + i);
      }
      cache.removeAll(keys);
    }
  } catch (e) {
    Logger.log('Cache clear error: ' + e);
  }
}

function invalidateCoreWorkCache() {
  clearAppCache('CORE_APP_DATA');
  clearAppCache('ALL_APP_DATA');
  clearAppCache('TASK_APP_DATA');
}

function invalidateConfigCache() {
  invalidateCoreWorkCache();
  clearAppCache('STAFF_EMAIL_MAP');
  clearAppCache('AUTH_STAFF_LIST_V1');
}

function invalidateAllAppCache() {
  invalidateConfigCache();
  clearAppCache('TS_ENROLLMENT_DATA');
  clearAppCache('PROJECTS_DATA');
}
