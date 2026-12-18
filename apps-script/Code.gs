/**
 * 만천초등학교 산업안전 회람 서명 — Google Apps Script 백엔드
 * ------------------------------------------------------------------
 * 시트(만천초_산업안전_회람서명_DB)의 Staff / Campaigns / Signatures 탭을 읽고 씁니다.
 * 교직원 이름·연락처는 이 시트에만 있고 GitHub(공개 저장소)에는 없습니다.
 *
 * 배포 방법
 *  1) 시트에서 확장 프로그램 → Apps Script 를 열고 이 파일 내용을 붙여 넣습니다.
 *  2) 배포 → 새 배포 → 유형 '웹 앱'
 *     - 다음 사용자로 실행: 나
 *     - 액세스 권한: 모든 사용자
 *  3) 배포 후 나오는 /exec 주소를 앱의 '서버 연결'에 넣습니다.
 *  4) 프로젝트 설정 → 스크립트 속성 에 ADMIN_PIN 값을 추가합니다(관리자 비밀번호).
 */

var VERSION = '1.4.0';

/* 스프레드시트 ID. 비워 두면 이 스크립트가 붙어 있는 시트를 사용합니다.
   (시트에 붙이지 않고 독립 스크립트로 만들었다면 아래에 ID를 넣으세요.) */
var SPREADSHEET_ID = '1JPLE3EepE8i-CVTxB1NuiSCm-R0JKvTPSA4b7J39GFo';

var TAB_STAFF = 'Staff';
var TAB_CAMPAIGNS = 'Campaigns';
var TAB_SIGNATURES = 'Signatures';

/* 관리자 비밀번호는 코드에 적지 않습니다(공개 저장소).
   Apps Script → 프로젝트 설정 → 스크립트 속성 에  ADMIN_PIN  이름으로 값을 넣어 주세요. */
var ADMIN_PIN_PROP = 'ADMIN_PIN';
var TZ = 'Asia/Seoul';

var MAX_SIG_CHARS = 45000;   // 시트 셀 한도(50,000자) 아래로 유지
var LOCK_WAIT_MS = 20000;

/* ============================================================
 * 진입점
 * ============================================================ */
function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    var action = String(p.action || 'ping').trim();
    if (action === 'ping') return ok_({ action: 'ping', version: VERSION });
    if (action === 'state') return state_();
    return fail_('UNKNOWN_ACTION', '알 수 없는 요청입니다: ' + action);
  } catch (err) {
    return fail_('SERVER_ERROR', errText_(err));
  }
}

function doPost(e) {
  try {
    var body = parseBody_(e);
    var action = String(body.action || '').trim();
    if (!action) return fail_('BAD_REQUEST', 'action 값이 없습니다.');

    if (action === 'ping') return ok_({ action: 'ping', version: VERSION, adminPinSet: !!adminPin_() });
    if (action === 'state') return state_();
    if (action === 'sign') return sign_(body);

    if (action === 'adminCheck') return adminCheck_(body);
    if (action === 'adminSaveCampaign') return adminSaveCampaign_(body);
    if (action === 'adminDeleteCampaign') return adminDeleteCampaign_(body);
    if (action === 'adminDeleteSignature') return adminDeleteSignature_(body);
    if (action === 'adminResetSignatures') return adminResetSignatures_(body);
    if (action === 'adminUpdateStaff') return adminUpdateStaff_(body);
    if (action === 'adminAddStaff') return adminAddStaff_(body);
    if (action === 'adminToggleExclude') return adminToggleExclude_(body);
    if (action === 'adminDeleteStaff') return adminDeleteStaff_(body);

    return fail_('UNKNOWN_ACTION', '알 수 없는 요청입니다: ' + action);
  } catch (err) {
    return fail_('SERVER_ERROR', errText_(err));
  }
}

function errText_(err) {
  if (!err) return '알 수 없는 오류';
  return String(err.message ? err.message : err);
}

/* JSON 본문 · 폼 인코딩 · 쿼리스트링을 하나로 합칩니다. */
function parseBody_(e) {
  var out = {};
  var params = (e && e.parameter) || {};
  for (var k in params) out[k] = params[k];

  var raw = e && e.postData && e.postData.contents;
  if (!raw) return out;
  var text = String(raw).trim();
  if (!text) return out;

  if (text.charAt(0) === '{' || text.charAt(0) === '[') {
    var obj = JSON.parse(text);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      for (var key in obj) out[key] = obj[key];
    }
    return out;
  }

  var pairs = text.split('&');
  for (var i = 0; i < pairs.length; i++) {
    if (!pairs[i]) continue;
    var idx = pairs[i].indexOf('=');
    var name = idx >= 0 ? pairs[i].slice(0, idx) : pairs[i];
    var value = idx >= 0 ? pairs[i].slice(idx + 1) : '';
    try {
      out[decodeURIComponent(name.replace(/\+/g, ' '))] = decodeURIComponent(value.replace(/\+/g, ' '));
    } catch (err) {
      out[name] = value;
    }
  }
  return out;
}

/* ============================================================
 * 시트 읽기·쓰기
 * ============================================================ */
function ss_() {
  if (SPREADSHEET_ID) return SpreadsheetApp.openById(SPREADSHEET_ID);
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('스프레드시트를 찾지 못했습니다. Code.gs의 SPREADSHEET_ID를 확인해 주세요.');
  return ss;
}

function sheet_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('시트 탭을 찾지 못했습니다: ' + name);
  return sh;
}

function header_(name) {
  var sh = sheet_(name);
  var lastCol = Math.max(1, sh.getLastColumn());
  var head = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) {
    return String(h).trim();
  });
  return head;
}

/** 헤더 이름을 키로 하는 객체 배열. 줄 번호는 _row 에 담깁니다. */
function rows_(name) {
  var sh = sheet_(name);
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  var lastCol = Math.max(1, sh.getLastColumn());
  var values = sh.getRange(1, 1, lastRow, lastCol).getValues();
  if (!values.length) return [];

  var head = values[0].map(function (h) {
    return String(h).trim();
  });
  var out = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    var obj = { _row: r + 1 };
    var empty = true;
    for (var c = 0; c < head.length; c++) {
      if (!head[c]) continue;
      obj[head[c]] = row[c];
      var v = row[c];
      if (v !== '' && v !== null && typeof v !== 'undefined') empty = false;
    }
    if (!empty) out.push(obj);
  }
  return out;
}

function truthy_(v) {
  if (v === true) return true;
  var s = String(v === null || typeof v === 'undefined' ? '' : v).trim().toUpperCase();
  return s === 'TRUE' || s === 'Y' || s === '1' || s === '예';
}

function num_(v, fallback) {
  var n = Number(v);
  return isFinite(n) ? n : fallback;
}

function now_() {
  return new Date();
}

function fmt_(date, pattern) {
  return Utilities.formatDate(date, TZ, pattern);
}

function stamp_() {
  return fmt_(now_(), 'yyyy-MM-dd HH:mm:ss');
}

/** 헤더 순서에 맞춰 한 줄 추가 */
function appendByHeader_(name, obj) {
  var sh = sheet_(name);
  var head = header_(name);
  var arr = head.map(function (h) {
    return (obj[h] === undefined || obj[h] === null) ? '' : obj[h];
  });
  sh.appendRow(arr);
}

/** 지정한 줄을 헤더 순서에 맞춰 덮어쓰기 */
function updateRowByHeader_(name, rowIndex, obj) {
  var sh = sheet_(name);
  var head = header_(name);
  var arr = head.map(function (h) {
    return (obj[h] === undefined || obj[h] === null) ? '' : obj[h];
  });
  sh.getRange(rowIndex, 1, 1, head.length).setValues([arr]);
}

/* ============================================================
 * 공통 계산
 * ============================================================ */
function distanceM_(lat1, lng1, lat2, lng2) {
  var R = 6371000;
  var toRad = Math.PI / 180;
  var dLat = (lat2 - lat1) * toRad;
  var dLng = (lng2 - lng1) * toRad;
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** 진행 중인(active) 회람. updatedAt 이 가장 최근인 줄을 씁니다. */
function activeCampaign_() {
  var all = rows_(TAB_CAMPAIGNS).filter(function (c) {
    return truthy_(c.active) && String(c.campaignId || '').trim() !== '';
  });
  if (!all.length) return null;
  var best = all[0];
  for (var i = 1; i < all.length; i++) {
    if (String(all[i].updatedAt || '') >= String(best.updatedAt || '')) best = all[i];
  }
  return best;
}

/* Campaigns 시트의 모든 회람 줄 (campaignId 가 있는 줄만). */
function allCampaigns_() {
  return rows_(TAB_CAMPAIGNS).filter(function (c) {
    return String(c.campaignId || '').trim() !== '';
  });
}

/* campaignId 로 회람 한 줄을 찾습니다. 없으면 null. */
function findCampaign_(campaignId) {
  var id = String(campaignId === undefined || campaignId === null ? '' : campaignId).trim();
  if (!id) return null;
  var all = allCampaigns_();
  for (var i = 0; i < all.length; i++) {
    if (String(all[i].campaignId || '').trim() === id) return all[i];
  }
  return null;
}

function campaignsPublic_() {
  return allCampaigns_().map(function (c) { return campaignPublic_(c); });
}

/* 새 회람에 쓸 campaignId — c + 연월일시분초 (같으면 -2, -3 …) */
function newCampaignId_() {
  var base = 'c' + fmt_(now_(), 'yyyyMMdd-HHmmss');
  var used = {};
  var all = allCampaigns_();
  for (var i = 0; i < all.length; i++) used[String(all[i].campaignId || '').trim()] = true;
  var id = base, n = 1;
  while (used[id]) { n++; id = base + '-' + n; }
  return id;
}

function campaignPublic_(c) {
  if (!c) return null;
  return {
    campaignId: String(c.campaignId || ''),
    title: String(c.title || ''),
    material: String(c.material || ''),
    period: String(c.period || ''),
    method: String(c.method || ''),
    noticeText: String(c.noticeText || ''),
    lat: num_(c.lat, null),
    lng: num_(c.lng, null),
    radiusM: num_(c.radiusM, 0),
    requirePhoneLast4: truthy_(c.requirePhoneLast4),
    active: truthy_(c.active),
    updatedAt: String(c.updatedAt || '')
  };
}

/** 앱으로 내보내는 교직원 정보 — 연락처는 절대 포함하지 않습니다. */
function staffPublic_(rows) {
  return rows.map(function (s) {
    return {
      seq: num_(s.seq, 0),
      name: String(s.name || ''),
      role: String(s.role || ''),
      duty: String(s.duty || ''),
      group: String(s.group || ''),
      excluded: truthy_(s.excluded)   // 회람 대상에서 제외(서명 대상·검색·미서명에서 빠짐)
    };
  }).sort(function (a, b) {
    return a.seq - b.seq;
  });
}

/** 기본 회람 id — 요청한 회람 → 진행 중인 회람 → 목록 첫 줄 순서. */
function defaultCampaignId_(campaigns, prefer) {
  if (prefer && findCampaign_(prefer)) return String(prefer);
  var list = campaigns || allCampaigns_();
  for (var i = 0; i < list.length; i++) {
    if (truthy_(list[i].active)) return String(list[i].campaignId || '');
  }
  return list.length ? String(list[0].campaignId || '') : '';
}

/* 회람 하나의 서명 목록 (관리자·서버 내부용) */
function signaturesPublic_(campaignId) {
  return signaturesAllPublic_([String(campaignId || '')], String(campaignId || ''))
    .map(function (s) {
      var out = {};
      for (var k in s) if (k !== 'campaignId') out[k] = s[k];
      return out;
    });
}

/**
 * 여러 회람의 서명을 campaignId 와 함께 한 번에 내려줍니다.
 * 앱이 회람 제목을 누르면 서버를 다시 부르지 않고 바로 그 회람 현황으로 바꿀 수 있습니다.
 * campaignId 가 비어 있는 옛 행은 기본 회람(defaultId) 것으로 봅니다.
 */
function signaturesAllPublic_(campaignIds, defaultId) {
  var ids = {};
  if (campaignIds) {
    for (var i = 0; i < campaignIds.length; i++) ids[String(campaignIds[i] || '')] = true;
  }
  return rows_(TAB_SIGNATURES)
    .map(function (s) {
      var cid = String(s.campaignId || '').trim() || String(defaultId || '');
      return { row: s, campaignId: cid };
    })
    .filter(function (x) {
      if (!x.campaignId) return false;
      return campaignIds ? !!ids[x.campaignId] : true;
    })
    .map(function (x) {
      var s = x.row;
      return {
        campaignId: x.campaignId,
        seq: num_(s.seq, 0),
        name: String(s.name || ''),
        role: String(s.role || ''),
        sigDataUrl: String(s.sigDataUrl || ''),
        signedDate: String(s.signedDate || ''),
        signedAt: String(s.signedAt || ''),
        distanceM: num_(s.distanceM, null)
      };
    });
}

function last4_(phone) {
  var digits = String(phone === null || typeof phone === 'undefined' ? '' : phone).replace(/[^0-9]/g, '');
  return digits.length >= 4 ? digits.slice(-4) : '';
}

/* ============================================================
 * state
 * ============================================================ */
function state_() {
  var camps = allCampaigns_();
  var camp = activeCampaign_();
  var staffAll = staffPublic_(rows_(TAB_STAFF));
  var staff = staffAll.filter(function (s) { return !s.excluded; });   // 회람 대상(제외 제외)
  var ids = [];
  for (var i = 0; i < camps.length; i++) ids.push(String(camps[i].campaignId || ''));
  var defaultId = defaultCampaignId_(camps, camp ? camp.campaignId : '');
  return ok_({
    version: VERSION,
    campaign: campaignPublic_(camp),              // 하위 호환: 지금 진행 중인 회람 하나
    campaigns: camps.map(function (c) { return campaignPublic_(c); }),  // 모든 회람
    staff: staff,                                 // 회람 대상 교직원 (제외된 사람 빠짐)
    staffAll: staffAll,                           // 명단 전체 (excluded 표시 포함 — 관리자 화면용)
    staffCount: staff.length,
    signatures: signaturesAllPublic_(ids, defaultId)   // 모든 회람의 서명 (campaignId 포함)
  });
}

/* ============================================================
 * sign
 * ============================================================ */
function sign_(body) {
  var wantId = String(body.campaignId === undefined || body.campaignId === null ? '' : body.campaignId).trim();
  var camp = wantId ? findCampaign_(wantId) : activeCampaign_();
  if (!camp) {
    if (wantId) return fail_('CAMPAIGN_NOT_FOUND', '선택한 회람을 찾지 못했습니다. 새로고침 후 다시 시도해 주세요.');
    return fail_('NO_ACTIVE_CAMPAIGN', '진행 중인 회람이 없습니다. 관리자에서 회람을 켜 주세요.');
  }
  if (!truthy_(camp.active)) {
    return fail_('CAMPAIGN_INACTIVE', '이 회람은 마감되었습니다. 진행 중인 다른 회람을 선택해 주세요.');
  }
  var campaignId = String(camp.campaignId || '');

  var seq = parseInt(body.seq, 10);
  if (!seq || seq < 1) return fail_('BAD_REQUEST', '서명할 교직원을 선택해 주세요.');

  var staffRow = null;
  var staffRows = rows_(TAB_STAFF);
  for (var i = 0; i < staffRows.length; i++) {
    if (parseInt(staffRows[i].seq, 10) === seq) { staffRow = staffRows[i]; break; }
  }
  if (!staffRow) return fail_('STAFF_NOT_FOUND', '명단에서 찾을 수 없는 번호입니다. 새로고침 후 다시 시도해 주세요.');
  if (truthy_(staffRow.excluded)) return fail_('STAFF_EXCLUDED', '이 교직원은 이번 회람 대상에서 제외되어 있습니다. 관리자에게 문의해 주세요.');

  var sig = String(body.sigDataUrl || '');
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(sig)) {
    return fail_('BAD_SIGNATURE', '서명 이미지를 읽지 못했습니다. 다시 서명해 주세요.');
  }
  if (sig.length > MAX_SIG_CHARS) {
    return fail_('SIGNATURE_TOO_LARGE', '서명 이미지가 너무 큽니다. 지우고 조금 작게 다시 서명해 주세요.');
  }

  // 위치 확인
  var cLat = num_(camp.lat, null);
  var cLng = num_(camp.lng, null);
  var radius = num_(camp.radiusM, 0);
  var lat = num_(body.lat, null);
  var lng = num_(body.lng, null);
  var distance = null;

  if (radius > 0 && cLat !== null && cLng !== null) {
    if (lat === null || lng === null) {
      return fail_('NO_LOCATION', '위치를 확인하지 못했습니다. 위치 권한을 허용하고 다시 시도해 주세요.');
    }
    distance = distanceM_(lat, lng, cLat, cLng);
    if (distance > radius) {
      return fail_('OUT_OF_RANGE',
        '만천초등학교 반경 ' + radius + 'm 밖에서는 서명할 수 없습니다. (현재 약 ' + Math.round(distance) + 'm)',
        { distanceM: Math.round(distance), radiusM: radius });
    }
  }

  // 연락처 뒤 4자리 확인(관리자가 켠 경우)
  if (truthy_(camp.requirePhoneLast4)) {
    var expect = last4_(staffRow.phoneLast4);
    var given = String(body.phoneLast4 === undefined || body.phoneLast4 === null ? '' : body.phoneLast4).replace(/[^0-9]/g, '');
    if (expect && given !== expect) {
      return fail_('PHONE_MISMATCH', '연락처 뒤 4자리가 명단과 다릅니다. 다시 확인해 주세요.');
    }
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) {
    return fail_('LOCK_TIMEOUT', '다른 사람이 저장 중입니다. 잠시 뒤 다시 시도해 주세요.');
  }
  try {
    var now = now_();
    var record = {
      campaignId: campaignId,
      seq: seq,
      name: String(staffRow.name || ''),
      role: String(staffRow.role || ''),
      sigDataUrl: sig,
      signedDate: fmt_(now, 'yyyy. M. d.'),
      signedAt: fmt_(now, 'yyyy-MM-dd HH:mm:ss'),
      lat: lat === null ? '' : lat,
      lng: lng === null ? '' : lng,
      distanceM: distance === null ? '' : Math.round(distance)
    };

    // 같은 사람이 다시 서명하면 기존 줄을 갱신합니다.
    var existing = null;
    var sigRows = rows_(TAB_SIGNATURES);
    for (var j = 0; j < sigRows.length; j++) {
      if (String(sigRows[j].campaignId || '') === campaignId && parseInt(sigRows[j].seq, 10) === seq) {
        existing = sigRows[j];
        break;
      }
    }
    if (existing) updateRowByHeader_(TAB_SIGNATURES, existing._row, record);
    else appendByHeader_(TAB_SIGNATURES, record);

    return ok_({
      campaignId: campaignId,
      signature: {
        seq: seq,
        name: record.name,
        role: record.role,
        sigDataUrl: sig,
        signedDate: record.signedDate,
        signedAt: record.signedAt,
        distanceM: record.distanceM
      },
      updated: !!existing
    });
  } finally {
    try { lock.releaseLock(); } catch (err) {}
  }
}

/* ============================================================
 * 관리자
 * ============================================================ */
function adminPin_() {
  var v = '';
  try { v = PropertiesService.getScriptProperties().getProperty(ADMIN_PIN_PROP); } catch (e) { v = ''; }
  return String(v === null || typeof v === 'undefined' ? '' : v).trim();
}

function checkPin_(body) {
  var pin = adminPin_();
  if (!pin) return false;
  return String(body.pin === undefined || body.pin === null ? '' : body.pin).trim() === pin;
}

function pinGuard_(body) {
  if (!adminPin_()) {
    return fail_('PIN_NOT_SET', '관리자 비밀번호가 아직 설정되지 않았습니다. Apps Script → 프로젝트 설정 → 스크립트 속성에 ADMIN_PIN 값을 넣어 주세요.');
  }
  if (!checkPin_(body)) return fail_('PIN_MISMATCH', '비밀번호가 맞지 않습니다.');
  return null;
}

function adminCheck_(body) {
  var guard = pinGuard_(body);
  if (guard) return guard;
  return ok_({ unlocked: true });
}

function saveCampaignRow_(camp, fields) {
  var record = {};
  var head = header_(TAB_CAMPAIGNS);
  for (var i = 0; i < head.length; i++) {
    var h = head[i];
    if (!h) continue;
    record[h] = (camp[h] === undefined || camp[h] === null) ? '' : camp[h];
  }
  for (var key in fields) {
    if (fields.hasOwnProperty(key)) record[key] = fields[key];
  }
  record.updatedAt = stamp_();
  updateRowByHeader_(TAB_CAMPAIGNS, camp._row, record);
  return record;
}

function adminSaveCampaign_(body) {
  var guard = pinGuard_(body);
  if (guard) return guard;

  var wantId = String(body.campaignId === undefined || body.campaignId === null ? '' : body.campaignId).trim();
  var create = truthy_(body.create) || truthy_(body.isNew);
  // create 플래그가 있고 id 가 없으면 새 회람을 만듭니다. id 가 있으면 그 회람을 고칩니다.
  var camp = wantId ? findCampaign_(wantId) : null;
  if (!camp && !create && !wantId) camp = activeCampaign_();   // 하위 호환: id 없이 오면 진행 중인 회람을 고침
  if (wantId && !camp) return fail_('CAMPAIGN_NOT_FOUND', '수정할 회람을 찾지 못했습니다. 새로고침 후 다시 시도해 주세요.');

  var fields = {};
  if (body.title !== undefined) fields.title = String(body.title);
  if (body.material !== undefined) fields.material = String(body.material);
  if (body.period !== undefined) fields.period = String(body.period);
  if (body.method !== undefined) fields.method = String(body.method);
  if (body.noticeText !== undefined) fields.noticeText = String(body.noticeText);

  if (body.lat !== undefined) {
    var lat = num_(body.lat, null);
    if (lat === null || lat < -90 || lat > 90) return fail_('BAD_REQUEST', '위도 값이 올바르지 않습니다.');
    fields.lat = lat;
  }
  if (body.lng !== undefined) {
    var lng = num_(body.lng, null);
    if (lng === null || lng < -180 || lng > 180) return fail_('BAD_REQUEST', '경도 값이 올바르지 않습니다.');
    fields.lng = lng;
  }
  if (body.radiusM !== undefined) {
    var radius = num_(body.radiusM, null);
    if (radius === null || radius < 0 || radius > 5000) return fail_('BAD_REQUEST', '반경 값이 올바르지 않습니다.');
    fields.radiusM = Math.round(radius);
  }
  if (body.requirePhoneLast4 !== undefined) {
    fields.requirePhoneLast4 = truthy_(body.requirePhoneLast4);
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return fail_('LOCK_TIMEOUT', '다른 사람이 저장 중입니다. 잠시 뒤 다시 시도해 주세요.');
  try {
    if (!camp) {
      // ➕ 새 회람 — 새 campaignId 로 한 줄을 더합니다(기존 회람·서명은 그대로).
      var record = {
        campaignId: newCampaignId_(),
        title: '', material: '', period: '', method: '', noticeText: '',
        lat: 37.88435, lng: 127.7577, radiusM: 200, requirePhoneLast4: false,
        active: true, updatedAt: stamp_()
      };
      for (var key in fields) {
        if (fields.hasOwnProperty(key)) record[key] = fields[key];
      }
      if (!String(record.title || '').trim()) record.title = '새 회람';
      appendByHeader_(TAB_CAMPAIGNS, record);
      return ok_({ campaign: campaignPublic_(record), created: true, campaigns: campaignsPublic_() });
    }
    var saved = saveCampaignRow_(camp, fields);
    return ok_({ campaign: campaignPublic_(saved), created: false, campaigns: campaignsPublic_() });
  } finally {
    try { lock.releaseLock(); } catch (err) {}
  }
}

/* 회람 삭제 — 고른 회람 줄과 그 회람의 서명 줄을 함께 지웁니다.
   회람이 하나도 남지 않아 화면이 빈 상태가 되지 않도록, 마지막 남은 1개는 지우지 않습니다. */
function adminDeleteCampaign_(body) {
  var guard = pinGuard_(body);
  if (guard) return guard;

  var wantId = String(body.campaignId === undefined || body.campaignId === null ? '' : body.campaignId).trim();
  if (!wantId) return fail_('BAD_REQUEST', '삭제할 회람을 선택해 주세요.');
  if (!findCampaign_(wantId)) return fail_('CAMPAIGN_NOT_FOUND', '삭제할 회람을 찾지 못했습니다. 새로고침 후 다시 시도해 주세요.');

  // 서명도 함께 지우는 것이 기본입니다. deleteSignatures=false 로 오면 회람 줄만 지웁니다.
  var deleteSigs = true;
  var rawFlag = body.deleteSignatures;
  if (rawFlag !== undefined && rawFlag !== null && String(rawFlag).trim() !== '') deleteSigs = truthy_(rawFlag);

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return fail_('LOCK_TIMEOUT', '다른 사람이 저장 중입니다. 잠시 뒤 다시 시도해 주세요.');
  try {
    // 지우기 직전에 다시 확인합니다(그 사이 다른 사람이 새 회람을 만들거나 지웠을 수 있습니다).
    var camp = findCampaign_(wantId);
    if (!camp) return fail_('CAMPAIGN_NOT_FOUND', '이미 지워졌거나 없는 회람입니다. 새로고침 후 다시 시도해 주세요.');
    if (allCampaigns_().length <= 1) {
      return fail_('LAST_CAMPAIGN', '회람이 1개뿐이라 삭제할 수 없습니다. 새 회람을 먼저 추가해 주세요.');
    }

    var removed = 0;
    if (deleteSigs) {
      var sh = sheet_(TAB_SIGNATURES);
      var sigRows = rows_(TAB_SIGNATURES);
      // 아래에서부터 지워야 줄 번호가 밀리지 않습니다.
      for (var i = sigRows.length - 1; i >= 0; i--) {
        if (String(sigRows[i].campaignId || '').trim() === wantId) {
          sh.deleteRow(sigRows[i]._row);
          removed++;
        }
      }
    }

    sheet_(TAB_CAMPAIGNS).deleteRow(camp._row);
    return ok_({ deletedCampaignId: wantId, deletedSignatures: removed, campaigns: campaignsPublic_() });
  } finally {
    try { lock.releaseLock(); } catch (err) {}
  }
}

/** body.campaignId 가 있으면 그 회람, 없으면 진행 중인 회람을 돌려줍니다(없으면 null). */
function campaignFromBody_(body) {
  var wantId = String(body.campaignId === undefined || body.campaignId === null ? '' : body.campaignId).trim();
  if (wantId) return findCampaign_(wantId);
  return activeCampaign_();
}

function adminDeleteSignature_(body) {
  var guard = pinGuard_(body);
  if (guard) return guard;
  var camp = campaignFromBody_(body);
  if (!camp) return fail_('NO_ACTIVE_CAMPAIGN', '진행 중인 회람이 없습니다.');

  var seq = parseInt(body.seq, 10);
  if (!seq) return fail_('BAD_REQUEST', '삭제할 서명을 선택해 주세요.');
  var campaignId = String(body.campaignId || camp.campaignId || '');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return fail_('LOCK_TIMEOUT', '다른 사람이 저장 중입니다. 잠시 뒤 다시 시도해 주세요.');
  try {
    var sigRows = rows_(TAB_SIGNATURES);
    var target = null;
    for (var i = 0; i < sigRows.length; i++) {
      if (String(sigRows[i].campaignId || '') === campaignId && parseInt(sigRows[i].seq, 10) === seq) {
        target = sigRows[i];
        break;
      }
    }
    if (!target) return fail_('NOT_FOUND', '이미 지워졌거나 없는 서명입니다.');
    sheet_(TAB_SIGNATURES).deleteRow(target._row);
    return ok_({ deletedSeq: seq, campaignId: campaignId });
  } finally {
    try { lock.releaseLock(); } catch (err) {}
  }
}

function adminResetSignatures_(body) {
  var guard = pinGuard_(body);
  if (guard) return guard;
  var camp = campaignFromBody_(body);
  if (!camp) {
    if (String(body.campaignId || '').trim()) return fail_('CAMPAIGN_NOT_FOUND', '해당 회람을 찾지 못했습니다.');
    return fail_('NO_ACTIVE_CAMPAIGN', '진행 중인 회람이 없습니다.');
  }
  var campaignId = String(camp.campaignId || '');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return fail_('LOCK_TIMEOUT', '다른 사람이 저장 중입니다. 잠시 뒤 다시 시도해 주세요.');
  try {
    var sh = sheet_(TAB_SIGNATURES);
    var sigRows = rows_(TAB_SIGNATURES);
    var removed = 0;
    // 아래에서부터 지워야 줄 번호가 밀리지 않습니다.
    for (var i = sigRows.length - 1; i >= 0; i--) {
      if (String(sigRows[i].campaignId || '') === campaignId) {
        sh.deleteRow(sigRows[i]._row);
        removed++;
      }
    }
    return ok_({ campaignId: campaignId, removed: removed });
  } finally {
    try { lock.releaseLock(); } catch (err) {}
  }
}

/* ============================================================
 * 교직원 명단 관리 (인사발령·교체)
 * ============================================================ */
/** Staff 행 하나를 찾습니다. */
function findStaffRow_(seq) {
  var staffRows = rows_(TAB_STAFF);
  for (var i = 0; i < staffRows.length; i++) {
    if (parseInt(staffRows[i].seq, 10) === seq) return staffRows[i];
  }
  return null;
}

/** 연락처 뒤 4자리 입력을 검사합니다. 비어 있으면 '' 을 돌려줍니다. */
function cleanLast4_(v) {
  var digits = String(v === undefined || v === null ? '' : v).replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.length !== 4) return null;
  return digits;
}

/** 지정한 회람(없으면 진행 중인 회람)에서 이 seq 의 서명을 모두 지웁니다. 지운 건수를 돌려줍니다. */
function clearSignatureFor_(seq, campaignId) {
  var cid = String(campaignId === undefined || campaignId === null ? '' : campaignId).trim();
  if (!cid) {
    var camp = activeCampaign_();
    if (!camp) return 0;
    cid = String(camp.campaignId || '');
  }
  var sh = sheet_(TAB_SIGNATURES);
  var sigRows = rows_(TAB_SIGNATURES);
  var removed = 0;
  for (var i = sigRows.length - 1; i >= 0; i--) {
    if (String(sigRows[i].campaignId || '') === cid && parseInt(sigRows[i].seq, 10) === seq) {
      sh.deleteRow(sigRows[i]._row);
      removed++;
    }
  }
  return removed;
}

function adminUpdateStaff_(body) {
  var guard = pinGuard_(body);
  if (guard) return guard;

  var seq = parseInt(body.seq, 10);
  if (!seq || seq < 1) return fail_('BAD_REQUEST', '바꿀 교직원을 선택해 주세요.');

  var name = String(body.name === undefined || body.name === null ? '' : body.name).replace(/\s+/g, ' ').trim();
  if (!name) return fail_('BAD_REQUEST', '성명을 입력해 주세요.');

  var phoneLast4 = null;
  if (body.phoneLast4 !== undefined && body.phoneLast4 !== null && String(body.phoneLast4).trim() !== '') {
    phoneLast4 = cleanLast4_(body.phoneLast4);
    if (phoneLast4 === null) return fail_('BAD_REQUEST', '연락처 뒤 4자리는 숫자 4자리로 입력해 주세요.');
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return fail_('LOCK_TIMEOUT', '다른 사람이 저장 중입니다. 잠시 뒤 다시 시도해 주세요.');
  try {
    var staff = findStaffRow_(seq);
    if (!staff) return fail_('STAFF_NOT_FOUND', '명단에서 찾을 수 없는 번호입니다. 새로고침 후 다시 시도해 주세요.');

    var head = header_(TAB_STAFF);
    var record = {};
    for (var i = 0; i < head.length; i++) {
      var h = head[i];
      if (!h) continue;
      record[h] = (staff[h] === undefined || staff[h] === null) ? '' : staff[h];
    }
    record.seq = seq;
    record.name = name;
    if (body.role !== undefined) record.role = String(body.role === null ? '' : body.role).trim();
    if (body.duty !== undefined) record.duty = String(body.duty === null ? '' : body.duty).trim();
    if (body.group !== undefined) record.group = String(body.group === null ? '' : body.group).trim();
    if (phoneLast4) record.phoneLast4 = phoneLast4;
    if (truthy_(body.clearPhoneLast4)) record.phoneLast4 = '';
    updateRowByHeader_(TAB_STAFF, staff._row, record);

    var cleared = 0;
    if (truthy_(body.clearSignature)) {
      cleared = clearSignatureFor_(seq, String(body.campaignId || '').trim());
    }

    var updated = staffPublic_([record])[0];
    return ok_({ staff: updated, clearedSignatures: cleared });
  } finally {
    try { lock.releaseLock(); } catch (err) {}
  }
}

function adminAddStaff_(body) {
  var guard = pinGuard_(body);
  if (guard) return guard;

  var name = String(body.name === undefined || body.name === null ? '' : body.name).replace(/\s+/g, ' ').trim();
  if (!name) return fail_('BAD_REQUEST', '성명을 입력해 주세요.');

  var phoneLast4 = '';
  if (body.phoneLast4 !== undefined && body.phoneLast4 !== null && String(body.phoneLast4).trim() !== '') {
    phoneLast4 = cleanLast4_(body.phoneLast4);
    if (phoneLast4 === null) return fail_('BAD_REQUEST', '연락처 뒤 4자리는 숫자 4자리로 입력해 주세요.');
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return fail_('LOCK_TIMEOUT', '다른 사람이 저장 중입니다. 잠시 뒤 다시 시도해 주세요.');
  try {
    var staffRows = rows_(TAB_STAFF);
    var sigRows = rows_(TAB_SIGNATURES);
    var maxSeq = 0;
    for (var i = 0; i < staffRows.length; i++) {
      var n = parseInt(staffRows[i].seq, 10);
      if (isFinite(n) && n > maxSeq) maxSeq = n;
    }
    // 지운 교직원의 옛 번호가 다시 쓰이지 않도록 서명 시트의 번호도 함께 봅니다.
    for (var j = 0; j < sigRows.length; j++) {
      var sn = parseInt(sigRows[j].seq, 10);
      if (isFinite(sn) && sn > maxSeq) maxSeq = sn;
    }
    var record = {
      seq: maxSeq + 1,
      name: name,
      role: String(body.role === undefined || body.role === null ? '' : body.role).trim(),
      duty: String(body.duty === undefined || body.duty === null ? '' : body.duty).trim(),
      group: String(body.group === undefined || body.group === null ? '' : body.group).trim(),
      phoneLast4: phoneLast4
    };
    appendByHeader_(TAB_STAFF, record);
    return ok_({ staff: staffPublic_([record])[0] });
  } finally {
    try { lock.releaseLock(); } catch (err) {}
  }
}

/** Staff 시트에 열(헤더)이 없으면 맨 끝에 만들고 열 번호를 돌려줍니다. */
function ensureStaffColumn_(colName) {
  var sh = sheet_(TAB_STAFF);
  var head = header_(TAB_STAFF);
  var lastUsed = 0;
  for (var i = 0; i < head.length; i++) {
    if (head[i] === colName) return i + 1;
    if (head[i]) lastUsed = i + 1;
  }
  var col = lastUsed + 1;
  sh.getRange(1, col).setValue(colName);
  return col;
}

/**
 * 회람 대상 제외 / 포함 토글 (adminToggleExclude)
 * body.excluded 가 true 면 제외, false 면 포함(복구). 없으면 현재 상태의 반대로 바꿉니다.
 * 명단 시트 Staff 의 excluded 열에 TRUE 또는 빈칸으로 기록합니다.
 */
function adminToggleExclude_(body) {
  var guard = pinGuard_(body);
  if (guard) return guard;

  var seq = parseInt(body.seq, 10);
  if (!seq || seq < 1) return fail_('BAD_REQUEST', '제외할 교직원을 선택해 주세요.');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return fail_('LOCK_TIMEOUT', '다른 사람이 저장 중입니다. 잠시 뒤 다시 시도해 주세요.');
  try {
    var staff = findStaffRow_(seq);
    if (!staff) return fail_('STAFF_NOT_FOUND', '명단에서 찾을 수 없는 번호입니다. 새로고침 후 다시 시도해 주세요.');

    var want;
    if (body.excluded === undefined || body.excluded === null || body.excluded === '') {
      want = !truthy_(staff.excluded);
    } else {
      want = truthy_(body.excluded);
    }

    var col = ensureStaffColumn_('excluded');
    sheet_(TAB_STAFF).getRange(staff._row, col).setValue(want ? 'TRUE' : '');

    var rec = {};
    for (var k in staff) if (k !== '_row') rec[k] = staff[k];
    rec.excluded = want ? 'TRUE' : '';
    var pub = staffPublic_([rec])[0];
    return ok_({ staff: pub, excluded: want });
  } finally {
    try { lock.releaseLock(); } catch (err) {}
  }
}

/**
 * 교직원 명단에서 삭제 (adminDeleteStaff)
 * 직원이 아닐 때만 씁니다. Staff 시트 줄을 지우고, 그 번호로 남은 서명도 모든 회람에서 함께 지웁니다.
 */
function adminDeleteStaff_(body) {
  var guard = pinGuard_(body);
  if (guard) return guard;

  var seq = parseInt(body.seq, 10);
  if (!seq || seq < 1) return fail_('BAD_REQUEST', '삭제할 교직원을 선택해 주세요.');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return fail_('LOCK_TIMEOUT', '다른 사람이 저장 중입니다. 잠시 뒤 다시 시도해 주세요.');
  try {
    var staff = findStaffRow_(seq);
    if (!staff) return fail_('STAFF_NOT_FOUND', '명단에서 찾을 수 없는 번호입니다. 새로고침 후 다시 시도해 주세요.');

    var name = String(staff.name || '');
    var sigSh = sheet_(TAB_SIGNATURES);
    var sigRows = rows_(TAB_SIGNATURES);
    var removed = 0;
    // 아래 줄부터 지워 위쪽 줄 번호가 밀리지 않게 합니다.
    for (var i = sigRows.length - 1; i >= 0; i--) {
      if (parseInt(sigRows[i].seq, 10) === seq) {
        sigSh.deleteRow(sigRows[i]._row);
        removed++;
      }
    }
    sheet_(TAB_STAFF).deleteRow(staff._row);
    return ok_({ deletedSeq: seq, deletedName: name, clearedSignatures: removed });
  } finally {
    try { lock.releaseLock(); } catch (err) {}
  }
}

/* ============================================================
 * 응답
 * ============================================================ */
function ok_(data) {
  data = data || {};
  data.ok = true;
  data.serverTime = stamp_();
  return out_(data);
}

function fail_(code, message, extra) {
  var payload = { ok: false, error: code, message: message || code };
  if (extra) for (var k in extra) payload[k] = extra[k];
  payload.serverTime = stamp_();
  return out_(payload);
}

function out_(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
