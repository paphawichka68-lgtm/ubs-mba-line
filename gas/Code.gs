/**
 * UBS MBA – LINE Official Account backend (Google Apps Script)
 * ------------------------------------------------------------------
 * วางไฟล์นี้ใน Apps Script ของ Google Sheet ฐานข้อมูล แล้วรัน setup() ครั้งแรก
 *
 * 1) API ให้หน้าเว็บ LIFF (ยืนยันตัวตน):
 *      status → requestOtp (ส่งรหัส 6 หลักไปอีเมล @ubu.ac.th) → verifyOtp (บันทึกข้อมูล+รูป, ออกเลขบัตร, ส่งบัตรเข้าแชท)
 * 2) Webhook ของ LINE (แชทบอท):
 *      บัตรนักศึกษา / ตารางเรียน / ประกาศคณะฯ / เอกสาร / คำถามที่พบบ่อย / ติดต่อเรา + ตอบ FAQ ตามคำค้น
 *
 * ข้อมูลอยู่ในชีตนี้ (Students, Config, Log + เนื้อหา FAQ, Announcements, Contacts, Programs) รูปถ่ายอยู่ในโฟลเดอร์ Drive ที่ไม่แชร์สาธารณะ
 * PDPA: เมนู "แยกไฟล์เนื้อหา" ย้ายเนื้อหาไปอีกไฟล์ (Script property CONTENT_SHEET_ID) ที่แชร์ให้เจ้าหน้าที่ได้
 *       ไฟล์นี้ (ข้อมูลนักศึกษา + โค้ด + ค่าลับ) เหลือเฉพาะผู้ดูแล
 * ค่าลับเก็บใน Project Settings → Script properties: CHANNEL_SECRET + MESSAGING_CHANNEL_ID (หรือ CHANNEL_ACCESS_TOKEN), LOGIN_CHANNEL_ID
 */

const TZ = 'Asia/Bangkok';
const STATUS_OK = 'ยืนยันแล้ว';
const STATUS_REVOKED = 'ระงับ';
const STATUS_ALUMNI = 'ศิษย์เก่า';
const STATUS_PENDING = 'รออนุมัติ (ศิษย์เก่า)';
const STATUS_REJECTED = 'ไม่อนุมัติ';
const STATUSES = [STATUS_OK, STATUS_ALUMNI, STATUS_PENDING, STATUS_REJECTED, STATUS_REVOKED];
// กลุ่มผู้รับประกาศ (ช่องติ๊ก "ส่งนักศึกษาปัจจุบัน" / "ส่งศิษย์เก่า" ในแท็บ Announcements)
const AUDIENCE = { students: 'นักศึกษาปัจจุบัน', alumni: 'ศิษย์เก่า', all: 'ทุกคน' };
const EVENT_KEEP_DAYS = 365; // เก็บประวัติการใช้งานแชท (Events) ไม่เกิน 1 ปี
const ADMIN_DRAFT_TTL = 1800;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_PER_DAY = 8;
const OTP_MAX_PER_EMAIL_DAY = 6; // กันคนอื่นยิงรหัสใส่อีเมลเดียวซ้ำ ๆ จากหลายบัญชี LINE
const PHOTO_MAX_BYTES = 3 * 1024 * 1024;
const COLOR = { navy: '#0A1F5C', blue: '#1A3FA8', gold: '#D9A93C', goldLight: '#F3CF6E', gray: '#5B6B8C', green: '#1E8E3E', bg: '#F4F7FD' };

// [key ที่โค้ดใช้, หัวคอลัมน์ภาษาไทยในชีต]
const TABLES = {
  Students: [
    ['card_no', 'เลขบัตร'], ['status', 'สถานะ'], ['name_th', 'ชื่อ-นามสกุล'], ['name_en', 'ชื่อ (อังกฤษ)'],
    ['student_id', 'รหัสนักศึกษา'], ['program', 'หลักสูตร'], ['cohort', 'รุ่น'], ['email', 'อีเมล'], ['phone', 'เบอร์โทร'],
    ['photo_link', 'รูปถ่าย'], ['verified_at', 'ยืนยันครั้งแรก'], ['updated_at', 'แก้ไขล่าสุด'], ['line_name', 'ชื่อ LINE'],
    ['line_user_id', 'LINE userId'], ['photo_file_id', 'photo_file_id'], ['note', 'หมายเหตุ']],
  FAQ: [['id', 'รหัส'], ['category', 'หมวด'], ['question', 'คำถาม'], ['answer', 'คำตอบ'], ['keywords', 'คำค้น (คั่นด้วย ,)'],
    ['link', 'ลิงก์ (ถ้ามี)'], ['show', 'แสดง'], ['order', 'ลำดับ']],
  Programs: [['name', 'หลักสูตร/แผน'], ['code', 'ชื่อบนบัตร'], ['schedule_url', 'ลิงก์ตารางเรียน (Drive/Canva)'], ['schedule_image', 'ลิงก์รูปตารางเรียน (ไม่บังคับ)'],
    ['documents_url', 'ลิงก์เอกสาร (ถ้าแยกตามหลักสูตร)'], ['show', 'แสดง']],
  Announcements: [['date', 'วันที่'], ['title', 'หัวข้อ'], ['detail', 'รายละเอียด'], ['link', 'ลิงก์'], ['image', 'ลิงก์รูป (https)'],
    ['aud_students', 'ส่งนักศึกษาปัจจุบัน'], ['aud_alumni', 'ส่งศิษย์เก่า'], ['show', 'แสดง'], ['sent_at', 'ส่งเข้า LINE เมื่อ'], ['source', 'ที่มา (ไฟล์ Drive)']],
  Contacts: [['name', 'ชื่อ'], ['role', 'ตำแหน่ง'], ['phone', 'เบอร์โทร'], ['line_id', 'LINE ID'], ['email', 'อีเมล'], ['show', 'แสดง']],
  Config: [['key', 'คีย์'], ['value', 'ค่า'], ['desc', 'คำอธิบาย']],
  Settings: [['key', 'คีย์'], ['value', 'ค่า'], ['desc', 'คำอธิบาย']],
  Log: [['time', 'เวลา'], ['type', 'ประเภท'], ['user', 'LINE userId'], ['detail', 'รายละเอียด']],
  // ประวัติการใช้งานแชทสำหรับ Dashboard: ไม่มีชื่อ/userId (ใช้รหัสแทนที่ย้อนกลับไม่ได้) ข้อความปิดเบอร์/อีเมล/รหัสแล้ว
  Events: [['time', 'เวลา'], ['uid', 'ผู้ใช้ (รหัสแทน)'], ['group', 'กลุ่ม'], ['kind', 'ชนิด'], ['action', 'เมนู/หัวข้อ'],
    ['text', 'ข้อความ (ปิดข้อมูลส่วนตัว)'], ['answered', 'บอทตอบได้']],
};

const CONFIG_DEFAULTS = [
  ['ALLOWED_EMAIL_DOMAINS', 'ubu.ac.th', 'โดเมนอีเมลที่ใช้ยืนยันได้ (คั่นด้วย , ถ้ามีหลายโดเมน)'],
  ['STUDENT_ID_PATTERN', '^\\d{8,13}$', 'รูปแบบรหัสนักศึกษา (Regular expression)'],
  ['PROGRAMS', 'บริหารธุรกิจมหาบัณฑิต (MBA)', 'สำรอง: ใช้เมื่อแท็บ Programs ว่าง (คั่นด้วย ,)'],
  ['LIFF_URL', '', 'ลิงก์หน้ายืนยันตัวตน เช่น https://liff.line.me/1234567890-AbCdEfGh'],
  ['LOGO_URL', '', 'ลิงก์รูปโลโก้ (https) ใช้ในข้อความบัตร'],
  ['SCHEDULE_URL', '', 'ลิงก์ตารางเรียนรวม (ใช้เมื่อหลักสูตรนั้นไม่มีลิงก์ในแท็บ Programs)'],
  ['SCHEDULE_IMAGE_URL', '', '(ไม่บังคับ) ลิงก์รูปตารางเรียน .png/.jpg แบบ https เพื่อโชว์รูปในแชท'],
  ['DOCUMENTS_URL', '', 'ลิงก์ Google Drive โฟลเดอร์คำร้อง/เอกสาร'],
  ['NEWS_URL', '', '(ไม่บังคับ) ลิงก์หน้าประกาศ เช่น เพจ Facebook คณะ หรือโฟลเดอร์ Google Drive ประกาศ'],
  ['NEWS_FOLDER_SYNC', 'แสดง', 'ถ้า NEWS_URL เป็นโฟลเดอร์ Drive: ไฟล์ใหม่ในโฟลเดอร์ขึ้นเป็นประกาศเอง — แสดง (ขึ้นในเมนูประกาศ) / แสดงและส่ง (ส่งเข้า LINE ตาม AUTO_ANNOUNCE_TO ด้วย) / ปิด'],
  ['OFFICE_NAME', 'สำนักงานหลักสูตร MBA คณะบริหารศาสตร์ มหาวิทยาลัยอุบลราชธานี', 'ชื่อสำนักงานในข้อความติดต่อเรา'],
  ['OFFICE_PLACE', '', 'สถานที่ติดต่อ เช่น อาคาร/ห้อง'],
  ['OFFICE_HOURS', '', 'เวลาทำการ'],
  ['OFFICE_PHONE', '', 'เบอร์โทรสำนักงาน'],
  ['OFFICE_EMAIL', '', 'อีเมลสำนักงาน'],
  ['OFFICE_MAP_URL', '', 'ลิงก์ Google Maps'],
  ['MAIL_SENDER_NAME', 'UBS MBA', 'ชื่อผู้ส่งอีเมลรหัสยืนยัน'],
  ['AUTO_ANNOUNCE_TO', 'ทุกคน', 'ติ๊ก "แสดง" ในแท็บ Announcements แล้วส่งเข้า LINE อัตโนมัติถึง: ทุกคน / นักศึกษา (เฉพาะที่ยืนยันแล้ว) / ปิด — ถ้าแถวไหนติ๊ก "ส่งนักศึกษาปัจจุบัน" / "ส่งศิษย์เก่า" ไว้ จะส่งตามนั้นแทน'],
  ['ADMIN_LINE_IDS', '', 'ผู้ดูแลที่สั่งงานผ่าน LINE ได้ (ส่งประกาศ/อนุมัติศิษย์เก่า/ดูสถิติ) — เพิ่มจากเมนู 👤 เพิ่มผู้ดูแล LINE'],
  ['ALUMNI_APPROVAL', 'อัตโนมัติ', 'ศิษย์เก่ากรอกฟอร์มแล้ว: อัตโนมัติ (ยืนยันทันที ไม่ต้องรอแอดมิน) / แอดมินอนุมัติ (ส่งปุ่มอนุมัติให้ผู้ดูแลใน LINE) — คนที่เจ้าหน้าที่เปลี่ยนสถานะเป็น "ไม่อนุมัติ" ถ้าส่งใหม่ต้องรอแอดมินอนุมัติเสมอ'],
  ['FALLBACK_REPLY', 'TRUE', 'TRUE = ตอบอัตโนมัติเมื่อไม่พบคำตอบ (ไม่เกิน 1 ครั้ง/6 ชม./คน)'],
  ['CONSENT_TEXT', 'ข้าพเจ้ายินยอมให้คณะบริหารศาสตร์ มหาวิทยาลัยอุบลราชธานี เก็บและใช้ข้อมูลชื่อ รหัสนักศึกษา อีเมล เบอร์โทร รูปถ่าย และบัญชี LINE ของข้าพเจ้า เพื่อยืนยันตัวตนและให้บริการนักศึกษาและศิษย์เก่าหลักสูตร MBA ผ่าน LINE Official Account และยินยอมให้บันทึกประวัติการใช้งานแชท (ข้อความที่พิมพ์และเมนูที่กด) แบบไม่ระบุตัวตน เพื่อปรับปรุงบริการ โดยเก็บไว้ไม่เกิน 1 ปี', 'ข้อความขอความยินยอม (PDPA) บนหน้ายืนยันตัวตน'],
];

const LEGACY_CONSENT = 'ข้าพเจ้ายินยอมให้คณะบริหารศาสตร์ มหาวิทยาลัยอุบลราชธานี เก็บและใช้ข้อมูลชื่อ รหัสนักศึกษา อีเมล เบอร์โทร รูปถ่าย และบัญชี LINE ของข้าพเจ้า เพื่อยืนยันตัวตนและให้บริการนักศึกษาหลักสูตร MBA ผ่าน LINE Official Account เท่านั้น';

// ไฟล์เนื้อหา (แชร์ให้เจ้าหน้าที่): แท็บเหล่านี้ + ค่าในแท็บ Settings ที่อยู่ใน CONTENT_KEYS เท่านั้น
// ค่าที่กระทบความปลอดภัย (โดเมนอีเมล, รูปแบบรหัส, ข้อความยินยอม, ผู้รับประกาศ ฯลฯ) อ่านจาก Config ของไฟล์หลักเสมอ
const CONTENT_TABLES = ['FAQ', 'Announcements', 'Contacts', 'Programs', 'Settings'];
const CONTENT_KEYS = ['OFFICE_NAME', 'OFFICE_PLACE', 'OFFICE_HOURS', 'OFFICE_PHONE', 'OFFICE_EMAIL', 'OFFICE_MAP_URL',
  'SCHEDULE_URL', 'SCHEDULE_IMAGE_URL', 'DOCUMENTS_URL', 'NEWS_URL', 'ALUMNI_APPROVAL'];

const FAQ_SEED = [
  ['การใช้งาน LINE', 'ยืนยันตัวตนนักศึกษาทำอย่างไร', 'กดเมนู "บัตรประจำตัวนักศึกษา" → กรอกชื่อ รหัสนักศึกษา และอีเมล @ubu.ac.th → แนบรูปถ่าย → กรอกรหัส 6 หลักที่ส่งไปทางอีเมล เมื่อสำเร็จระบบจะส่งบัตรนักศึกษาเข้าแชทนี้ทันที', 'ยืนยันตัวตน,วิธียืนยัน,ทำบัตร,บัตรนักศึกษาทำยังไง', '', true, 1],
  ['การใช้งาน LINE', 'ไม่ได้รับรหัสยืนยันทางอีเมล', 'ตรวจในโฟลเดอร์ Junk/Spam ของอีเมล @ubu.ac.th และตรวจว่าพิมพ์อีเมลถูกต้อง รอประมาณ 1 นาทีแล้วกด "ส่งรหัสอีกครั้ง" (รหัสมีอายุ 10 นาที) หากยังไม่ได้รับ กรุณาติดต่อเจ้าหน้าที่', 'ไม่ได้รับรหัส,otp,รหัสยืนยัน,ไม่ได้รับอีเมล', '', true, 2],
  ['การใช้งาน LINE', 'ใช้อีเมลส่วนตัว (Gmail/Hotmail) ยืนยันได้ไหม', 'ไม่ได้ ระบบรับเฉพาะอีเมลของมหาวิทยาลัยที่ลงท้ายด้วย @ubu.ac.th เพื่อยืนยันว่าเป็นนักศึกษาจริง', 'gmail,hotmail,อีเมลส่วนตัว', '', true, 3],
  ['การใช้งาน LINE', 'เปลี่ยนบัญชี LINE ใหม่ ต้องทำอย่างไร', 'ถ้ายังใช้บัญชี LINE เดิม (ย้ายเครื่อง) บัตรยังอยู่ หากสมัครบัญชี LINE ใหม่ กรุณาแจ้งเจ้าหน้าที่ให้ระงับบัตรเดิมก่อน แล้วยืนยันตัวตนใหม่', 'เปลี่ยนเครื่อง,บัญชีใหม่,ไลน์ใหม่,line ใหม่', '', true, 4],
  ['การเรียน', 'ดูตารางเรียนได้ที่ไหน', 'กดเมนู "ตารางเรียน MBA" ด้านล่างแชท หรือพิมพ์คำว่า ตารางเรียน', 'ตารางสอน,เรียนวันไหน,ตารางเรียนอยู่ไหน', '', true, 5],
  ['เอกสารและคำร้อง', 'ดาวน์โหลดแบบฟอร์มคำร้องได้ที่ไหน', 'กดเมนู "บริการนักศึกษา MBA" เพื่อเปิดโฟลเดอร์เอกสารและแบบฟอร์มคำร้อง', 'คำร้อง,แบบฟอร์ม,ฟอร์ม', '', true, 6],
  ['การเรียน', 'ค่าธรรมเนียมการศึกษาและการชำระเงิน', '(เจ้าหน้าที่กรุณาใส่คำตอบ แล้วติ๊ก "แสดง")', 'ค่าเทอม,ค่าธรรมเนียม,ชำระเงิน,จ่ายเงิน', '', false, 7],
  ['การเรียน', 'การสอบประมวลความรู้ / การค้นคว้าอิสระ (IS)', '(เจ้าหน้าที่กรุณาใส่คำตอบ แล้วติ๊ก "แสดง")', 'สอบประมวล,comprehensive,การค้นคว้าอิสระ', '', false, 8],
  ['การเรียน', 'การลงทะเบียนเรียนและเพิ่ม-ถอนรายวิชา', '(เจ้าหน้าที่กรุณาใส่คำตอบ แล้วติ๊ก "แสดง")', 'ลงทะเบียนเรียน,เพิ่มถอน,ถอนวิชา', '', false, 9],
  ['สถานที่', 'แผนที่มหาวิทยาลัยอุบลราชธานี', 'แผนที่บริเวณโซนการศึกษา มหาวิทยาลัยอุบลราชธานี กดที่รูปเพื่อเปิดขนาดเต็มแล้วซูมดูอาคารได้', 'แผนที่,map,ทางไป,ไปยังไง,อยู่ตรงไหน,อยู่ที่ไหน,ตึก,อาคาร,ที่ตั้ง,ผังมหาวิทยาลัย', 'https://www.ubu.ac.th/images/map/ubu_map_3d.jpg', true, 10],
];

class UserError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/* ============================ entry points ============================ */

function doGet() {
  return json_({ ok: true, service: 'UBS MBA LINE' });
}

function doPost(e) {
  MEMO_ = { live: true }; // อ่านจากแคชได้เฉพาะคำขอจาก LINE/LIFF (เมนูชีตและทริกเกอร์อ่านชีตสดเสมอ)
  try { return doPost__(e); } finally { MEMO_ = {}; }
}

function doPost__(e) {
  let body;
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return json_({ ok: false, error: 'bad_json' }); }

  if (Array.isArray(body.events)) { // LINE webhook
    const key = (e.parameter && e.parameter.key) || '';
    if (!key || key !== prop_('WEBHOOK_KEY')) return json_({ ok: false });
    try { handleWebhook_(body.events); } catch (err) { log_('webhook_error', '', String(err && err.stack || err)); }
    return json_({ ok: true });
  }

  try {
    return json_(handleApi_(body));
  } catch (err) {
    if (err instanceof UserError) return json_({ ok: false, error: err.code, message: err.message });
    log_('api_error', '', String(err && err.stack || err));
    return json_({ ok: false, error: 'server', message: 'ระบบขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง' });
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* ================================ API ================================= */

function handleApi_(b) {
  const user = verifyIdToken_(b.idToken);
  switch (b.action) {
    case 'status': return apiStatus_(user, !b.lite);
    case 'requestOtp': return apiRequestOtp_(user, b);
    case 'verifyOtp': return apiVerifyOtp_(user, b);
    case 'sendCard': return apiSendCard_(user);
    case 'photo': return apiPhoto_(user);
    case 'alumniApply': return apiAlumniApply_(user, b);
    default: throw new UserError('bad_action', 'คำสั่งไม่ถูกต้อง');
  }
}

function verifyIdToken_(idToken) {
  if (!idToken) throw new UserError('auth', 'กรุณาเปิดหน้านี้ผ่านแอป LINE');
  if (String(idToken).length > 4096) throw new UserError('auth', 'เซสชันหมดอายุ กรุณาปิดหน้านี้แล้วเปิดใหม่จากเมนู');
  // จำผลตรวจไว้สั้น ๆ (ไม่เกิน 5 นาที และไม่เกินอายุโทเคน) → คำขอถัดไปไม่ต้องถาม LINE ซ้ำ
  const cache = CacheService.getScriptCache();
  const ck = 'idt:' + hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(idToken), Utilities.Charset.UTF_8)).slice(0, 40);
  const hit = cacheJson_(cache, ck);
  if (hit && hit.userId) return hit;
  const res = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'post', muteHttpExceptions: true,
    payload: { id_token: idToken, client_id: prop_('LOGIN_CHANNEL_ID') },
  });
  let data = {};
  try { data = JSON.parse(res.getContentText()); } catch (err) { /* ignore */ }
  if (res.getResponseCode() !== 200 || !data.sub) throw new UserError('auth', 'เซสชันหมดอายุ กรุณาปิดหน้านี้แล้วเปิดใหม่จากเมนู');
  const user = { userId: data.sub, name: data.name || '' };
  const ttl = Math.min(300, Math.floor(Number(data.exp) - Date.now() / 1000) - 10);
  if (ttl > 0) cache.put(ck, JSON.stringify(user), ttl);
  return user;
}

function apiStatus_(user, withPhoto) {
  const cfg = getConfig_();
  const base = {
    ok: true, lineName: user.name,
    domains: allowedDomains_(cfg), programs: programs_(cfg).map(p => p.name), consent: str_(cfg.CONSENT_TEXT),
  };
  const st = studentOf_(user.userId);
  const s = st ? str_(st.status) : '';
  if (s === STATUS_REVOKED) return Object.assign(base, { state: 'revoked' });
  if (s === STATUS_ALUMNI || s === STATUS_PENDING) return Object.assign(base, { state: s === STATUS_ALUMNI ? 'alumni' : 'pending', alumni: alumniPayload_(st) });
  if (s === STATUS_REJECTED) return Object.assign(base, { state: 'rejected' });
  if (s !== STATUS_OK) return Object.assign(base, { state: 'new' });
  return Object.assign(base, { state: 'verified', card: cardPayload_(st, withPhoto, cfg) });
}

// รูปถ่ายแยกเป็นอีกคำขอ (หน้าเว็บโชว์บัตรก่อน แล้วรูปตามมา / ใช้รูปที่เครื่องจำไว้)
function apiPhoto_(user) {
  const st = studentOf_(user.userId);
  if (!st || str_(st.status) !== STATUS_OK) throw new UserError('not_verified', 'ยังไม่ได้ยืนยันตัวตน');
  return { ok: true, photoId: str_(st.photo_file_id), photo: cardPayload_(st, true).photo };
}

function apiRequestOtp_(user, b) {
  const cfg = getConfig_();
  const email = normEmail_(b.email);
  assertEmail_(email, cfg);

  const rows = readRows_('Students');
  const mine = studentByLine_(rows, user.userId);
  if (mine && str_(mine.status) === STATUS_REVOKED) throw new UserError('revoked', 'บัญชีนี้ถูกระงับ กรุณาติดต่อเจ้าหน้าที่ MBA');
  if (takenBy_(rows, 'email', email, user.userId)) throw new UserError('email_taken', 'อีเมลนี้ถูกใช้ยืนยันกับบัญชี LINE อื่นแล้ว กรุณาติดต่อเจ้าหน้าที่ MBA');

  const cache = CacheService.getScriptCache();
  const key = 'otp:' + user.userId;
  const now = Date.now();
  const prev = cacheJson_(cache, key);
  if (prev && now - prev.sentAt < OTP_COOLDOWN_MS) {
    throw new UserError('cooldown', 'กรุณารอ ' + Math.ceil((OTP_COOLDOWN_MS - (now - prev.sentAt)) / 1000) + ' วินาที แล้วขอรหัสใหม่');
  }
  const dayKey = 'otpday:' + user.userId + ':' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd');
  const count = Number(cache.get(dayKey) || 0);
  if (count >= OTP_MAX_PER_DAY) throw new UserError('limit', 'ขอรหัสเกินจำนวนที่กำหนดในวันนี้ กรุณาลองใหม่พรุ่งนี้หรือติดต่อเจ้าหน้าที่');
  const mailDayKey = 'otpmail:' + email + ':' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd');
  const mailCount = Number(cache.get(mailDayKey) || 0);
  if (mailCount >= OTP_MAX_PER_EMAIL_DAY) throw new UserError('limit', 'อีเมลนี้ขอรหัสเกินจำนวนที่กำหนดในวันนี้ กรุณาลองใหม่พรุ่งนี้หรือติดต่อเจ้าหน้าที่');
  if (MailApp.getRemainingDailyQuota() < 1) throw new UserError('mail_quota', 'ระบบส่งอีเมลครบโควตาวันนี้แล้ว กรุณาลองใหม่พรุ่งนี้');

  const code = otpCode_();
  cache.put(key, JSON.stringify({ email: email, hash: otpHash_(code, user.userId, email), exp: now + OTP_TTL_MS, attempts: 0, sentAt: now }), 20 * 60);
  cache.put(dayKey, String(count + 1), 24 * 60 * 60);
  cache.put(mailDayKey, String(mailCount + 1), 24 * 60 * 60);
  sendOtpMail_(email, code, cfg);
  log_('otp_sent', user.userId, maskEmail_(email));
  return { ok: true, email: email, expiresIn: OTP_TTL_MS / 1000, cooldown: OTP_COOLDOWN_MS / 1000 };
}

function apiVerifyOtp_(user, b) {
  const cfg = getConfig_();
  const cache = CacheService.getScriptCache();
  const key = 'otp:' + user.userId;
  const email = normEmail_(b.email);
  const profile = validateProfile_(b.profile || {}, cfg);

  let row;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const rec = cacheJson_(cache, key);
    if (!rec || Date.now() > rec.exp) { cache.remove(key); throw new UserError('otp_expired', 'รหัสหมดอายุ กรุณากด "ส่งรหัสอีกครั้ง"'); }
    if (rec.email !== email) throw new UserError('otp_email', 'อีเมลไม่ตรงกับที่ขอรหัส กรุณาขอรหัสใหม่');
    if (rec.attempts >= OTP_MAX_ATTEMPTS) { cache.remove(key); throw new UserError('otp_locked', 'กรอกรหัสผิดเกินกำหนด กรุณาขอรหัสใหม่'); }
    const code = String(b.code || '').replace(/\D/g, '');
    if (otpHash_(code, user.userId, email) !== rec.hash) {
      rec.attempts++;
      cache.put(key, JSON.stringify(rec), 20 * 60);
      const left = OTP_MAX_ATTEMPTS - rec.attempts;
      throw new UserError('otp_wrong', left > 0 ? 'รหัสไม่ถูกต้อง (กรอกได้อีก ' + left + ' ครั้ง)' : 'รหัสไม่ถูกต้อง กรุณาขอรหัสใหม่');
    }

    const rows = readRows_('Students');
    const mine = studentByLine_(rows, user.userId);
    if (mine && str_(mine.status) === STATUS_REVOKED) throw new UserError('revoked', 'บัญชีนี้ถูกระงับ กรุณาติดต่อเจ้าหน้าที่ MBA');
    if (takenBy_(rows, 'student_id', profile.studentId, user.userId)) throw new UserError('sid_taken', 'รหัสนักศึกษานี้ถูกใช้ยืนยันกับบัญชี LINE อื่นแล้ว กรุณาติดต่อเจ้าหน้าที่ MBA');
    if (takenBy_(rows, 'email', email, user.userId)) throw new UserError('email_taken', 'อีเมลนี้ถูกใช้ยืนยันกับบัญชี LINE อื่นแล้ว กรุณาติดต่อเจ้าหน้าที่ MBA');

    let photoId = mine ? str_(mine.photo_file_id) : '';
    if (b.photo) photoId = savePhoto_(b.photo, profile.studentId, photoId);
    if (!photoId) throw new UserError('photo', 'กรุณาแนบรูปถ่าย');

    const now = nowStr_();
    row = Object.assign({}, mine || {}, {
      card_no: mine && str_(mine.card_no) ? str_(mine.card_no) : nextCardNo_(),
      status: STATUS_OK, name_th: profile.nameTh, name_en: profile.nameEn, student_id: profile.studentId,
      program: profile.program, cohort: profile.cohort, email: email, phone: profile.phone,
      photo_file_id: photoId, photo_link: 'https://drive.google.com/file/d/' + photoId + '/view',
      verified_at: mine && mine.verified_at ? mine.verified_at : now, updated_at: now,
      line_name: user.name, line_user_id: user.userId,
    });
    writeRow_('Students', row, mine ? mine._row : 0);
    cache.remove(key);
  } finally {
    lock.releaseLock();
  }

  log_('verified', user.userId, maskId_(row.student_id) + ' ' + maskEmail_(row.email));
  trackApi_(user.userId, 'ยืนยันนักศึกษาสำเร็จ');
  try { push_(user.userId, [cardFlex_(row, cfg)]); } catch (err) { log_('push_error', user.userId, String(err)); }
  return { ok: true, state: 'verified', card: cardPayload_(row, !b.lite, cfg) };
}

function apiSendCard_(user) {
  const cache = CacheService.getScriptCache();
  const k = 'sendcard:' + user.userId;
  if (cache.get(k)) throw new UserError('cooldown', 'ส่งบัตรเข้าแชทแล้ว กรุณารอสักครู่');
  const st = studentOf_(user.userId);
  if (!st || str_(st.status) !== STATUS_OK) throw new UserError('not_verified', 'ยังไม่ได้ยืนยันตัวตน');
  push_(user.userId, [cardFlex_(st, getConfig_())]);
  cache.put(k, '1', 30);
  return { ok: true };
}

/* ============================== programs ============================== */

function programs_(cfg) {
  if (MEMO_.programs) return MEMO_.programs;
  const rows = readCached_('Programs').filter(r => truthy_(r.show) && str_(r.name)).map(r => ({
    name: str_(r.name), code: str_(r.code) || 'MBA', scheduleUrl: str_(r.schedule_url), scheduleImage: str_(r.schedule_image), documentsUrl: str_(r.documents_url),
  }));
  if (rows.length) return (MEMO_.programs = rows);
  return list_(cfg.PROGRAMS).map(n => ({ name: n, code: 'MBA', scheduleUrl: '', scheduleImage: '', documentsUrl: '' }));
}

function programOf_(cfg, name) {
  return programs_(cfg).filter(p => p.name === str_(name))[0] || { name: str_(name), code: 'MBA', scheduleUrl: '', scheduleImage: '', documentsUrl: '' };
}

/* ============================= validation ============================= */

function normEmail_(v) { return String(v || '').trim().toLowerCase(); }

function allowedDomains_(cfg) { return list_(cfg.ALLOWED_EMAIL_DOMAINS || 'ubu.ac.th').map(d => d.toLowerCase().replace(/^@/, '')); }

function assertEmail_(email, cfg) {
  const m = email.length <= 100 ? /^([a-z0-9._%+-]+)@([a-z0-9.-]+)$/.exec(email) : null;
  const domains = allowedDomains_(cfg);
  if (!m || domains.indexOf(m[2]) < 0) {
    throw new UserError('email_domain', 'กรุณาใช้อีเมลของมหาวิทยาลัยที่ลงท้ายด้วย @' + domains.join(' หรือ @') + ' เท่านั้น');
  }
}

function validateProfile_(p, cfg) {
  const clean = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  const out = {
    nameTh: clean(p.nameTh), nameEn: clean(p.nameEn), studentId: clean(p.studentId).replace(/\s/g, ''),
    program: clean(p.program), cohort: clean(p.cohort), phone: clean(p.phone).replace(/[^\d+]/g, ''),
  };
  if (out.nameTh.length < 3 || out.nameTh.length > 100) throw new UserError('name', 'กรุณากรอกชื่อ-นามสกุล');
  if (out.nameEn.length > 100 || /[^A-Za-z .'-]/.test(out.nameEn)) throw new UserError('name_en', 'ชื่อภาษาอังกฤษใช้ได้เฉพาะตัวอักษรอังกฤษ');
  let re;
  try { re = new RegExp(str_(cfg.STUDENT_ID_PATTERN) || '^\\d{8,13}$'); } catch (err) { re = /^\d{8,13}$/; }
  if (!re.test(out.studentId)) throw new UserError('student_id', 'รูปแบบรหัสนักศึกษาไม่ถูกต้อง');
  const programs = programs_(cfg).map(p => p.name);
  if (programs.length && programs.indexOf(out.program) < 0) throw new UserError('program', 'กรุณาเลือกหลักสูตร');
  if (out.cohort.length > 30) throw new UserError('cohort', 'ข้อมูลรุ่นยาวเกินไป');
  if (out.phone && !/^\+?\d{9,15}$/.test(out.phone)) throw new UserError('phone', 'รูปแบบเบอร์โทรไม่ถูกต้อง');
  if (p.consent !== true) throw new UserError('consent', 'กรุณายอมรับเงื่อนไขการใช้ข้อมูลส่วนบุคคล');
  return out;
}

/* =============================== OTP ================================== */

function otpCode_() {
  const hex = Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  return String(parseInt(hex, 16) % 1000000).padStart(6, '0');
}

function otpHash_(code, userId, email) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, [code, userId, email, prop_('OTP_SALT')].join('|'), Utilities.Charset.UTF_8));
}

function sendOtpMail_(email, code, cfg) {
  const html =
    '<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:auto;border:1px solid #e3e8f4;border-radius:12px;overflow:hidden">' +
    '<div style="background:#0A1F5C;color:#fff;padding:16px 20px"><b>UBS MBA</b> · คณะบริหารศาสตร์ มหาวิทยาลัยอุบลราชธานี</div>' +
    '<div style="padding:20px;color:#0A1F5C"><p>รหัสยืนยันตัวตนสำหรับเชื่อมบัญชี LINE กับระบบนักศึกษา MBA ของคุณคือ</p>' +
    '<div style="font-size:34px;font-weight:bold;letter-spacing:8px;background:#F4F7FD;border:2px solid #D9A93C;border-radius:10px;text-align:center;padding:12px">' + code + '</div>' +
    '<p style="color:#5B6B8C;font-size:13px">รหัสมีอายุ 10 นาที ห้ามแจ้งรหัสนี้กับผู้อื่น หากคุณไม่ได้ทำรายการนี้ ให้เพิกเฉยอีเมลฉบับนี้</p></div></div>';
  MailApp.sendEmail({
    to: email, name: str_(cfg.MAIL_SENDER_NAME) || 'UBS MBA',
    subject: 'รหัสยืนยันตัวตน UBS MBA: ' + code,
    body: 'รหัสยืนยันตัวตน UBS MBA ของคุณคือ ' + code + ' (มีอายุ 10 นาที) หากคุณไม่ได้ทำรายการนี้ ให้เพิกเฉยอีเมลฉบับนี้',
    htmlBody: html,
  });
}

/* ============================== students ============================== */

function studentByLine_(rows, userId) {
  return rows.filter(r => str_(r.line_user_id) === userId)[0] || null;
}

// แถวอื่น (บัญชี LINE อื่น) ที่ยังไม่ถูกระงับ และใช้ค่านี้อยู่
function takenBy_(rows, field, value, userId) {
  const v = String(value).toLowerCase();
  return rows.some(r => str_(r.line_user_id) !== userId && str_(r.status) !== STATUS_REVOKED && str_(r[field]).toLowerCase() === v);
}

function nextCardNo_() {
  const seq = Number(prop_('CARD_SEQ') || 0) + 1;
  PropertiesService.getScriptProperties().setProperty('CARD_SEQ', String(seq));
  const be = (Number(Utilities.formatDate(new Date(), TZ, 'yyyy')) + 543) % 100;
  return 'MBA' + be + '-' + String(seq).padStart(4, '0');
}

function savePhoto_(dataUrl, studentId, oldId) {
  const s = String(dataUrl);
  if (s.length > PHOTO_MAX_BYTES * 4 / 3 + 64) throw new UserError('photo', 'รูปมีขนาดใหญ่เกิน 3 MB');
  const m = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(s);
  if (!m) throw new UserError('photo', 'ไฟล์รูปไม่ถูกต้อง (รองรับ JPG/PNG)');
  const bytes = Utilities.base64Decode(m[2]);
  if (bytes.length > PHOTO_MAX_BYTES) throw new UserError('photo', 'รูปมีขนาดใหญ่เกิน 3 MB');
  // ตรวจว่าเป็นไฟล์รูปจริง (JPEG ขึ้นต้น FF D8 FF, PNG ขึ้นต้น 89 50 4E 47) ไม่ใช่ไฟล์อื่นที่ตั้งชื่อเป็นรูป
  const b = i => (bytes[i] + 256) % 256;
  const isJpeg = b(0) === 0xFF && b(1) === 0xD8 && b(2) === 0xFF;
  const isPng = b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4E && b(3) === 0x47;
  if (m[1] === 'image/png' ? !isPng : !isJpeg) throw new UserError('photo', 'ไฟล์รูปไม่ถูกต้อง (รองรับ JPG/PNG)');
  const ext = m[1] === 'image/png' ? 'png' : 'jpg';
  const name = studentId + '_' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '.' + ext;
  const file = DriveApp.getFolderById(prop_('PHOTO_FOLDER_ID')).createFile(Utilities.newBlob(bytes, m[1], name));
  if (oldId) { try { DriveApp.getFileById(oldId).setTrashed(true); } catch (err) { /* ไฟล์เดิมหายไปแล้ว */ } }
  return file.getId();
}

function cardPayload_(st, withPhoto, cfg) {
  let photo = '';
  if (withPhoto && str_(st.photo_file_id)) {
    try {
      const blob = DriveApp.getFileById(str_(st.photo_file_id)).getBlob();
      photo = 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
    } catch (err) { photo = ''; }
  }
  return {
    cardNo: str_(st.card_no), nameTh: str_(st.name_th), nameEn: str_(st.name_en), studentId: str_(st.student_id),
    program: str_(st.program), programCode: cfg ? programOf_(cfg, st.program).code : 'MBA', cohort: str_(st.cohort), email: str_(st.email), phone: str_(st.phone),
    verifiedAt: str_(st.verified_at), updatedAt: str_(st.updated_at), photo: photo, photoId: str_(st.photo_file_id),
  };
}

/* ============================== webhook =============================== */

// [รูปแบบข้อความ, คำตอบ, ชื่อเมนูใน Dashboard]
const ROUTES = [
  [/^(บัตรนักศึกษา|บัตรประจำตัวนักศึกษา|ยืนยันตัวตน|บัตรของฉัน)$/, (ev, cfg) => verifyOrCardMsg_(ev, cfg), 'บัตรนักศึกษา'],
  [/^(ตารางเรียน|ตารางเรียน mba|ตารางสอน)$/i, (ev, cfg) => scheduleMsg_(ev, cfg), 'ตารางเรียน'],
  [/^(ประกาศ|ประกาศคณะ|ประกาศคณะฯ|ข่าว)$/, (ev, cfg) => newsMsg_(cfg, viewerGroup_(ev, cfg)), 'ประกาศคณะฯ'],
  [/^(เอกสาร|คำร้อง|บริการนักศึกษา|บริการนักศึกษา mba|แบบฟอร์ม)$/i, (ev, cfg) => [linkMsg_('บริการนักศึกษา MBA', 'คำร้อง / แบบฟอร์ม / เอกสารต่าง ๆ', docsUrlFor_(ev, cfg), 'เปิดโฟลเดอร์เอกสาร')], 'เอกสาร/คำร้อง'],
  [/^(คำถามที่พบบ่อย|faq|คำถาม)$/i, (ev, cfg) => faqMenuMsg_(cfg), 'คำถามที่พบบ่อย'],
  [/^(ติดต่อเรา|ติดต่อ|contact|ติดต่อเจ้าหน้าที่)$/i, (ev, cfg) => contactMsg_(cfg), 'ติดต่อเรา'],
  [/^(ศิษย์เก่า|ยืนยันศิษย์เก่า|alumni)$/i, (ev, cfg) => alumniMsg_(ev, cfg), 'ศิษย์เก่า'],
  [/^(แอดมิน|admin)$/i, (ev, cfg) => adminEntry_(ev, cfg), 'แอดมิน'],
  [/^(เมนู|menu|help|ช่วยเหลือ)$/i, () => [helpMsg_()], 'เมนูช่วยเหลือ'],
];

function handleWebhook_(events) {
  if (!events.length) return;
  const cfg = getConfig_();
  const rows = [];
  events.forEach(ev => {
    // tr = สิ่งที่บันทึกลง Events (Dashboard): ชนิด, เมนู/หัวข้อ, ข้อความ, ตอบได้ไหม
    const tr = { kind: ev.type, action: '', text: '', answered: '' };
    try {
      if (ev.type === 'message' && ev.message) {
        tr.kind = ev.message.type;
        if (ev.message.type === 'text') onText_(ev, cfg, tr);
        else if (ev.message.type === 'image' && isAdmin_(userOf_(ev), cfg)) adminImage_(ev, cfg, tr);
      } else if (ev.type === 'postback') onPostback_(ev, cfg, tr);
      else if (ev.type === 'follow') tr.action = 'เพิ่มเพื่อน';
      else if (ev.type === 'unfollow') tr.action = 'บล็อก';
    } catch (err) {
      tr.action = tr.action || 'ระบบขัดข้อง';
      log_('event_error', userOf_(ev), String(err && err.stack || err));
    }
    if (ev.source && ev.source.type === 'user' && ev.source.userId && ev.mode !== 'standby') {
      try { rows.push(eventRow_(ev.source.userId, cfg, tr)); } catch (err) { /* ไม่ให้การบันทึกทำให้บอทล่ม */ }
    }
  });
  writeEvents_(rows);
}

function onText_(ev, cfg, tr) {
  tr = tr || {};
  const text = String(ev.message.text || '').replace(/\s+/g, ' ').trim();
  const t = text.toLowerCase();
  tr.text = text;
  for (let i = 0; i < ROUTES.length; i++) {
    if (ROUTES[i][0].test(t)) { tr.action = ROUTES[i][2]; tr.answered = true; return reply_(ev.replyToken, ROUTES[i][1](ev, cfg)); }
  }
  if (isAdmin_(userOf_(ev), cfg) && adminText_(ev, cfg, text, tr)) return;
  const hit = faqMatch_(t);
  if (hit) { tr.action = 'FAQ: ' + str_(hit.question); tr.answered = true; return reply_(ev.replyToken, [faqAnswerMsg_(hit)]); }
  tr.action = 'ตอบไม่ได้'; tr.answered = false;
  if (truthy_(cfg.FALLBACK_REPLY) && ev.source && ev.source.type === 'user') {
    const cache = CacheService.getScriptCache();
    const k = 'fallback:' + ev.source.userId;
    if (!cache.get(k)) {
      cache.put(k, '1', 6 * 60 * 60);
      reply_(ev.replyToken, [helpMsg_('ขอบคุณที่ติดต่อ UBS MBA 🙏 เจ้าหน้าที่จะตอบกลับในเวลาทำการ ระหว่างนี้เลือกเมนูด้านล่างได้เลย')]);
    }
  }
}

function onPostback_(ev, cfg, tr) {
  tr = tr || {};
  const data = String(ev.postback && ev.postback.data || '');
  if (data.indexOf('adm:') === 0) return adminPostback_(ev, cfg, data, tr);
  if (data.indexOf('faq:') === 0) {
    const id = data.slice(4);
    const hit = faqRows_().filter(r => r.id === id)[0];
    tr.action = hit ? 'FAQ: ' + str_(hit.question) : 'FAQ (ไม่พบแล้ว)'; tr.answered = !!hit;
    return reply_(ev.replyToken, [hit ? faqAnswerMsg_(hit) : textMsg_('ไม่พบคำถามนี้แล้ว ลองกด "คำถามที่พบบ่อย" อีกครั้ง')]);
  }
  if (data === 'faq') { tr.action = 'คำถามที่พบบ่อย'; tr.answered = true; return reply_(ev.replyToken, faqMenuMsg_(cfg)); }
  if (data === 'contact') { tr.action = 'ติดต่อเรา'; tr.answered = true; return reply_(ev.replyToken, contactMsg_(cfg)); }
}

function userOf_(ev) { return ev && ev.source && ev.source.userId || ''; }

/* ---------------------------- FAQ ---------------------------- */

function faqRows_() {
  return readCached_('FAQ')
    .filter(r => truthy_(r.show) && str_(r.question) && str_(r.answer))
    .map(r => Object.assign(r, { id: str_(r.id) || 'r' + r._row }))
    .sort((a, b) => (Number(a.order) || 999) - (Number(b.order) || 999));
}

function faqMatch_(t) {
  let best = null, bestLen = 0;
  faqRows_().forEach(r => {
    const keys = list_(r.keywords).concat([str_(r.question)]).map(k => k.toLowerCase()).filter(k => k.length >= 2);
    keys.forEach(k => {
      const hit = /^[a-z0-9 ]+$/.test(k) ? new RegExp('(^|[^a-z0-9])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z0-9])').test(t) : t.indexOf(k) >= 0;
      if (hit && k.length > bestLen) { best = r; bestLen = k.length; }
    });
  });
  return best;
}

function faqMenuMsg_() {
  const rows = faqRows_();
  if (!rows.length) return [textMsg_('ยังไม่มีคำถามที่พบบ่อยในระบบ กดเมนู "ติดต่อเรา" เพื่อสอบถามเจ้าหน้าที่ได้เลย')];
  const cats = [];
  const byCat = {};
  rows.forEach(r => {
    const c = str_(r.category) || 'ทั่วไป';
    if (!byCat[c]) { byCat[c] = []; cats.push(c); }
    byCat[c].push(r);
  });
  const bubbles = [];
  cats.forEach(c => {
    for (let i = 0; i < byCat[c].length; i += 6) {
      const part = byCat[c].slice(i, i + 6);
      bubbles.push({
        type: 'bubble', size: 'mega',
        header: box_('vertical', [txt_('คำถามที่พบบ่อย', { size: 'xs', color: COLOR.goldLight, weight: 'bold' }), txt_(c, { size: 'lg', color: '#FFFFFF', weight: 'bold' })], { backgroundColor: COLOR.navy, paddingAll: '16px' }),
        body: box_('vertical', part.map(r => box_('horizontal', [
          txt_('❓', { flex: 0, size: 'sm' }),
          txt_(str_(r.question), { size: 'sm', color: COLOR.navy, flex: 1 }),
          txt_('›', { flex: 0, size: 'lg', color: COLOR.gold, weight: 'bold' }),
        ], { spacing: 'sm', paddingAll: '10px', backgroundColor: COLOR.bg, cornerRadius: '10px', action: { type: 'postback', label: cut_(str_(r.question), 20), data: 'faq:' + r.id, displayText: cut_(str_(r.question), 300) } })), { spacing: 'sm', paddingAll: '12px' }),
      });
    }
  });
  return [{ type: 'flex', altText: 'คำถามที่พบบ่อย UBS MBA', contents: carousel_(bubbles.slice(0, 12)) }];
}

function faqAnswerMsg_(r) {
  const body = [txt_(str_(r.question), { weight: 'bold', size: 'md', color: COLOR.navy }), { type: 'separator', margin: 'md' }, txt_(str_(r.answer), { size: 'sm', color: '#333333', margin: 'md' })];
  const b = { type: 'bubble', size: 'mega', body: box_('vertical', body, { paddingAll: '16px' }) };
  const link = str_(r.link);
  if (isImageUrl_(link)) {
    // ลิงก์เป็นรูป (เช่น แผนที่) → โชว์รูปในคำตอบ กดแล้วเปิดรูปเต็มเพื่อซูม
    b.hero = { type: 'image', url: link, size: 'full', aspectRatio: '175:124', aspectMode: 'fit', backgroundColor: '#FFFFFF', action: { type: 'uri', label: 'ดูรูปขนาดเต็ม', uri: link } };
    b.footer = box_('vertical', [btn_('ดูรูปขนาดเต็ม (ซูมได้)', link)], { paddingAll: '12px' });
  } else if (isUrl_(link)) b.footer = box_('vertical', [btn_('เปิดลิงก์ที่เกี่ยวข้อง', link)], { paddingAll: '12px' });
  return Object.assign({ type: 'flex', altText: cut_('ตอบ: ' + str_(r.question), 400), contents: b }, quick_([['คำถามอื่น ๆ', 'คำถามที่พบบ่อย'], ['ติดต่อเจ้าหน้าที่', 'ติดต่อเรา']]));
}

/* ------------------------- other replies ------------------------- */

function verifyOrCardMsg_(ev, cfg) {
  const st = studentOf_(userOf_(ev));
  const s = st ? str_(st.status) : '';
  if (s === STATUS_OK) return [cardFlex_(st, cfg)];
  if (s === STATUS_REVOKED) return [textMsg_('บัตรของคุณถูกระงับ กรุณาติดต่อเจ้าหน้าที่ MBA')];
  if (s === STATUS_ALUMNI || s === STATUS_PENDING) return alumniMsg_(ev, cfg);
  if (!isUrl_(cfg.LIFF_URL)) return [linkMsg_('ยืนยันตัวตนนักศึกษา', '', cfg.LIFF_URL, '')];
  return [{
    type: 'flex', altText: 'ยืนยันตัวตนนักศึกษา / ศิษย์เก่า MBA',
    contents: {
      type: 'bubble', size: 'kilo',
      body: box_('vertical', [txt_('ยืนยันตัวตน', { weight: 'bold', size: 'lg', color: COLOR.navy }),
        txt_('นักศึกษาปัจจุบัน: ยืนยันด้วยอีเมล @ubu.ac.th และแนบรูปถ่าย เพื่อรับบัตรนักศึกษาใน LINE', { size: 'sm', color: COLOR.gray }),
        txt_('จบการศึกษาแล้ว: กรอกเท่าที่จำได้ เจ้าหน้าที่จะยืนยันให้ แล้วรับข่าวกิจกรรมศิษย์เก่า', { size: 'sm', color: COLOR.gray })], { spacing: 'sm', paddingAll: '16px' }),
      footer: box_('vertical', [btn_('เริ่มยืนยันตัวตน', str_(cfg.LIFF_URL)),
        btn_('ฉันเป็นศิษย์เก่า (จบแล้ว)', liffWith_(cfg, 'as=alumni'), { style: 'secondary', color: '#E9EEF9' })], { spacing: 'sm', paddingAll: '12px' }),
    },
  }];
}

function myStudent_(ev) {
  const st = studentOf_(userOf_(ev));
  return st && str_(st.status) === STATUS_OK ? st : null;
}

function docsUrlFor_(ev, cfg) {
  const st = myStudent_(ev);
  const p = st ? programOf_(cfg, st.program) : null;
  return (p && isUrl_(p.documentsUrl)) ? p.documentsUrl : cfg.DOCUMENTS_URL;
}

// นักศึกษาที่ยืนยันแล้ว → ตารางของหลักสูตรตัวเอง, ยังไม่ยืนยัน → ให้เลือกหลักสูตร
// ตารางเรียน: เฉพาะนักศึกษาปัจจุบันที่ยืนยันแล้ว (ศิษย์เก่า/ยังไม่ยืนยันเห็นไม่ได้) — แอดมินเห็นทุกหลักสูตร
function scheduleMsg_(ev, cfg) {
  const uid = userOf_(ev);
  const st = myStudent_(ev);
  if (!st && !isAdmin_(uid, cfg)) {
    const g = groupOf_(studentOf_(uid));
    if (g === 'alumni') return [Object.assign(textMsg_('ตารางเรียนเปิดให้เฉพาะนักศึกษาปัจจุบันครับ 🙏\nศิษย์เก่าติดตามข่าวกิจกรรมรวมรุ่นและสัมมนาได้ที่เมนู "ประกาศคณะฯ"'), quick_([['ประกาศคณะฯ', 'ประกาศคณะฯ'], ['ติดต่อเรา', 'ติดต่อเรา']]))];
    if (g === 'pending') return [textMsg_('คำขอยืนยันศิษย์เก่าของคุณรอเจ้าหน้าที่ตรวจสอบอยู่ครับ\n(ตารางเรียนเปิดให้เฉพาะนักศึกษาปัจจุบัน)')];
    if (g === 'revoked') return [textMsg_('บัญชีของคุณถูกระงับ กรุณาติดต่อเจ้าหน้าที่ MBA')];
    return [linkMsg_('ตารางเรียน MBA', 'ตารางเรียนเปิดให้เฉพาะนักศึกษาปัจจุบันที่ยืนยันตัวตนแล้ว — ยืนยันครั้งเดียว ระบบจะส่งตารางของหลักสูตรคุณทุกครั้งที่กดเมนู', cfg.LIFF_URL, 'ยืนยันตัวตนนักศึกษา')];
  }
  if (st) {
    const p = programOf_(cfg, st.program);
    const url = isUrl_(p.scheduleUrl) ? p.scheduleUrl : str_(cfg.SCHEDULE_URL);
    const img = isUrl_(p.scheduleImage) ? p.scheduleImage : str_(cfg.SCHEDULE_IMAGE_URL);
    const msgs = [];
    if (isUrl_(img)) msgs.push({ type: 'image', originalContentUrl: img, previewImageUrl: img });
    msgs.push(linkMsg_('ตารางเรียน ' + p.code, p.name, url, 'ดูตารางเรียน'));
    return msgs;
  }
  const withLinks = programs_(cfg).filter(p => isUrl_(p.scheduleUrl));
  if (!withLinks.length) return [linkMsg_('ตารางเรียน MBA', 'กดปุ่มด้านล่างเพื่อเปิดตารางเรียนล่าสุด', cfg.SCHEDULE_URL, 'ดูตารางเรียน')];
  const bubbles = withLinks.slice(0, 11).map(p => ({
    type: 'bubble', size: 'kilo',
    body: box_('vertical', [txt_('ตารางเรียน', { size: 'xs', color: COLOR.gold, weight: 'bold' }), txt_(p.code, { weight: 'bold', size: 'lg', color: COLOR.navy }), txt_(p.name, { size: 'sm', color: COLOR.gray })], { spacing: 'xs', paddingAll: '16px' }),
    footer: box_('vertical', [btn_('ดูตารางเรียน', p.scheduleUrl)], { paddingAll: '12px' }),
  }));
  return [{ type: 'flex', altText: 'ตารางเรียน MBA', contents: carousel_(bubbles) }];
}

function newsBubble_(r, full, noHero) {
  const b = { type: 'bubble', size: 'kilo' };
  // รูปโปสเตอร์/หน้าแรกของไฟล์ (ส่วนใหญ่เป็นแนวตั้ง) → แสดงทั้งรูป ไม่ครอป กดแล้วเปิดรูปเต็มซูมได้
  if (isUrl_(r.image) && !noHero) b.hero = { type: 'image', url: str_(r.image), size: 'full', aspectRatio: '3:4', aspectMode: 'fit', backgroundColor: '#FFFFFF', action: { type: 'uri', label: 'ดูรูปเต็ม', uri: str_(r.image) } };
  const body = [txt_(fmtDate_(r.date, 'd MMM yyyy') || ' ', { size: 'xxs', color: COLOR.gold, weight: 'bold' }), txt_(str_(r.title), { weight: 'bold', size: 'md', color: COLOR.navy, maxLines: 3 })];
  if (str_(r.detail)) body.push(txt_(str_(r.detail), full ? { size: 'sm', color: COLOR.gray } : { size: 'sm', color: COLOR.gray, maxLines: 6 }));
  b.body = box_('vertical', body, { spacing: 'sm', paddingAll: '14px' });
  if (isUrl_(r.link)) b.footer = box_('vertical', [btn_('อ่านต่อ', str_(r.link))], { paddingAll: '10px' });
  return b;
}

function newsMsg_(cfg, group) {
  maybeSyncNews_(cfg);
  const rows = readCached_('Announcements').filter(r => truthy_(r.show) && str_(r.title) && visibleTo_(r, group))
    .sort((a, b) => dateNum_(b.date) - dateNum_(a.date)).slice(0, 10);
  if (!rows.length) {
    return [isUrl_(cfg.NEWS_URL) ? linkMsg_('ประกาศคณะฯ', 'ติดตามประกาศล่าสุดของคณะได้ที่ลิงก์ด้านล่าง', cfg.NEWS_URL, 'ดูประกาศทั้งหมด') : textMsg_('ยังไม่มีประกาศใหม่ในขณะนี้')];
  }
  const bubbles = rows.map(r => newsBubble_(r));
  if (isUrl_(cfg.NEWS_URL) && bubbles.length < 12) {
    bubbles.push({ type: 'bubble', size: 'kilo', body: box_('vertical', [txt_('ดูประกาศทั้งหมด', { weight: 'bold', color: COLOR.navy, align: 'center' }), btn_('เปิด', str_(cfg.NEWS_URL), { margin: 'md' })], { justifyContent: 'center', paddingAll: '16px' }) });
  }
  return [{ type: 'flex', altText: 'ประกาศคณะฯ ล่าสุด', contents: carousel_(bubbles) }];
}

// LINE ไม่ยอมให้ carousel มี bubble ต่างขนาดกัน (400 "not allowed to mix different bubble size") → ปรับทุกใบให้เท่าใบที่ใหญ่สุด
const BUBBLE_SIZES = ['nano', 'micro', 'deca', 'hecto', 'kilo', 'mega', 'giga'];
function carousel_(bubbles) {
  if (bubbles.length === 1) return bubbles[0];
  const size = BUBBLE_SIZES[Math.max.apply(null, bubbles.map(b => BUBBLE_SIZES.indexOf(b.size || 'mega')))];
  return { type: 'carousel', contents: bubbles.map(b => Object.assign({}, b, { size: size })) };
}

function contactMsg_(cfg) {
  const bubbles = [];
  const office = [['🏢', cfg.OFFICE_PLACE], ['🕘', cfg.OFFICE_HOURS], ['📞', phone_(cfg.OFFICE_PHONE)], ['✉️', cfg.OFFICE_EMAIL]].filter(r => str_(r[1]));
  if (office.length || isUrl_(cfg.OFFICE_MAP_URL)) {
    const btns = [];
    if (str_(cfg.OFFICE_PHONE)) btns.push(btn_('โทรหาสำนักงาน', 'tel:' + telOf_(cfg.OFFICE_PHONE)));
    if (isUrl_(cfg.OFFICE_MAP_URL)) btns.push(btn_('ดูแผนที่', str_(cfg.OFFICE_MAP_URL), { style: 'secondary', color: '#E9EEF9' }));
    const b = {
      type: 'bubble', size: 'mega',
      header: box_('vertical', [txt_('ติดต่อเรา', { size: 'xs', color: COLOR.goldLight, weight: 'bold' }), txt_(str_(cfg.OFFICE_NAME) || 'สำนักงานหลักสูตร MBA', { size: 'md', color: '#FFFFFF', weight: 'bold' })], { backgroundColor: COLOR.navy, paddingAll: '16px' }),
      body: box_('vertical', office.map(r => box_('baseline', [txt_(r[0], { flex: 0, size: 'sm' }), txt_(str_(r[1]), { size: 'sm', color: COLOR.navy, flex: 1 })], { spacing: 'md' })), { spacing: 'md', paddingAll: '16px' }),
    };
    if (btns.length) b.footer = box_('vertical', btns, { spacing: 'sm', paddingAll: '12px' });
    bubbles.push(b);
  }
  readCached_('Contacts').filter(r => truthy_(r.show) && str_(r.name)).forEach(r => {
    const btns = [];
    if (phone_(r.phone)) btns.push(btn_('โทร ' + phone_(r.phone), 'tel:' + telOf_(r.phone)));
    if (str_(r.line_id)) btns.push(btn_('แชท LINE ผู้ดูแล', 'https://line.me/ti/p/~' + encodeURIComponent(str_(r.line_id).replace(/^@?/, '')), { color: '#06C755' }));
    if (str_(r.email)) btns.push(btn_('ส่งอีเมล', 'mailto:' + str_(r.email), { style: 'secondary', color: '#E9EEF9' }));
    const body = [txt_(str_(r.name), { weight: 'bold', size: 'lg', color: COLOR.navy })];
    if (str_(r.role)) body.push(txt_(str_(r.role), { size: 'sm', color: COLOR.gray }));
    if (str_(r.line_id)) body.push(txt_('LINE ID: ' + str_(r.line_id), { size: 'sm', color: COLOR.navy, margin: 'md' }));
    const b = {
      type: 'bubble', size: 'kilo',
      header: box_('vertical', [txt_('ผู้ดูแลหลักสูตร MBA', { size: 'xs', color: COLOR.goldLight, weight: 'bold' })], { backgroundColor: COLOR.navy, paddingAll: '12px' }),
      body: box_('vertical', body, { spacing: 'xs', paddingAll: '16px' }),
    };
    if (btns.length) b.footer = box_('vertical', btns, { spacing: 'sm', paddingAll: '12px' });
    bubbles.push(b);
  });
  if (!bubbles.length) return [textMsg_('เจ้าหน้าที่กำลังอัปเดตข้อมูลการติดต่อ กรุณาพิมพ์คำถามไว้ในแชทนี้ได้เลย')];
  return [{ type: 'flex', altText: 'ติดต่อ UBS MBA', contents: carousel_(bubbles.slice(0, 12)) }];
}

function cardFlex_(st, cfg) {
  const rows = [['รหัสนักศึกษา', st.student_id], ['หลักสูตร', st.program], ['รุ่น', st.cohort], ['เลขบัตร', st.card_no]].filter(r => str_(r[1]));
  const head = [];
  if (isUrl_(cfg.LOGO_URL)) head.push({ type: 'image', url: str_(cfg.LOGO_URL), size: 'xxs', aspectMode: 'fit', aspectRatio: '1:1', flex: 0 });
  head.push(box_('vertical', [
    txt_('UBON RATCHATHANI BUSINESS SCHOOL', { size: 'xxs', color: '#FFFFFF', weight: 'bold' }),
    txt_('บัตรประจำตัวนักศึกษา ' + programOf_(cfg, st.program).code, { size: 'sm', color: COLOR.goldLight, weight: 'bold' }),
  ], { justifyContent: 'center' }));
  const body = [txt_(str_(st.name_th) || '-', { weight: 'bold', size: 'xl', color: COLOR.navy })];
  if (str_(st.name_en)) body.push(txt_(str_(st.name_en), { size: 'xs', color: COLOR.gray }));
  body.push({ type: 'separator', margin: 'md', color: COLOR.gold });
  rows.forEach(r => body.push(box_('baseline', [txt_(r[0], { size: 'sm', color: COLOR.gray, flex: 3 }), txt_(str_(r[1]), { size: 'sm', color: COLOR.navy, weight: 'bold', flex: 5 })], { margin: 'sm' })));
  const domain = (str_(st.email).split('@')[1]) || 'ubu.ac.th';
  body.push(txt_('✓ ยืนยันตัวตนด้วยอีเมล @' + domain + ' แล้ว', { size: 'xs', color: COLOR.green, margin: 'md' }));
  const b = {
    type: 'bubble', size: 'mega',
    header: box_('horizontal', head, { backgroundColor: COLOR.navy, paddingAll: '14px', spacing: 'md' }),
    body: box_('vertical', body, { spacing: 'xs', paddingAll: '16px' }),
  };
  if (isUrl_(cfg.LIFF_URL)) b.footer = box_('vertical', [btn_('เปิดบัตรนักศึกษา', str_(cfg.LIFF_URL), { color: COLOR.gold })], { paddingAll: '12px' });
  return { type: 'flex', altText: cut_('บัตรประจำตัวนักศึกษา UBS MBA — ' + (str_(st.name_th) || ''), 400), contents: b };
}

function linkMsg_(title, desc, url, label) {
  if (!isUrl_(url)) return textMsg_(title + ': เจ้าหน้าที่กำลังอัปเดตลิงก์ กรุณาลองใหม่ภายหลัง');
  return {
    type: 'flex', altText: title,
    contents: {
      type: 'bubble', size: 'kilo',
      body: box_('vertical', [txt_(title, { weight: 'bold', size: 'lg', color: COLOR.navy }), txt_(desc, { size: 'sm', color: COLOR.gray })], { spacing: 'sm', paddingAll: '16px' }),
      footer: box_('vertical', [btn_(label, str_(url))], { paddingAll: '12px' }),
    },
  };
}

function helpMsg_(text) {
  return Object.assign(textMsg_(text || 'เลือกเมนูที่ต้องการได้เลย 👇'), quick_([
    ['บัตรนักศึกษา', 'บัตรนักศึกษา'], ['ตารางเรียน', 'ตารางเรียน'], ['ประกาศคณะฯ', 'ประกาศคณะฯ'],
    ['เอกสาร/คำร้อง', 'เอกสาร'], ['คำถามที่พบบ่อย', 'คำถามที่พบบ่อย'], ['ติดต่อเรา', 'ติดต่อเรา'], ['ศิษย์เก่า', 'ศิษย์เก่า'],
  ]));
}

/* ============================ LINE API ================================ */

function reply_(token, messages) {
  if (!token || !messages || !messages.length) return;
  lineApi_('https://api.line.me/v2/bot/message/reply', { replyToken: token, messages: messages.slice(0, 5) });
}

function push_(to, messages) {
  lineApi_('https://api.line.me/v2/bot/message/push', { to: to, messages: messages.slice(0, 5) });
}

// โทเคน: ใช้ CHANNEL_ACCESS_TOKEN (long-lived) ถ้ามี ไม่งั้นออก stateless token (อายุ 15 นาที) จาก
// MESSAGING_CHANNEL_ID + CHANNEL_SECRET แล้วแคชไว้ 14 นาที — ไม่ต้องคัดลอกโทเคนยาวมาวาง
function accessToken_() {
  const longLived = prop_('CHANNEL_ACCESS_TOKEN');
  const secret = prop_('CHANNEL_SECRET') || (/^[0-9a-f]{32}$/.test(longLived) ? longLived : '');
  if (longLived && longLived !== secret) return longLived;
  const channelId = prop_('MESSAGING_CHANNEL_ID');
  if (!secret || !channelId) throw new Error('ยังไม่ได้ตั้งค่า CHANNEL_SECRET + MESSAGING_CHANNEL_ID (หรือ CHANNEL_ACCESS_TOKEN)');
  const cache = CacheService.getScriptCache();
  const cached = cache.get('line_stateless_token');
  if (cached) return cached;
  const res = UrlFetchApp.fetch('https://api.line.me/oauth2/v3/token', {
    method: 'post', muteHttpExceptions: true,
    payload: { grant_type: 'client_credentials', client_id: channelId, client_secret: secret },
  });
  if (res.getResponseCode() !== 200) throw new Error('ออกโทเคน LINE ไม่ได้ ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
  const tok = JSON.parse(res.getContentText()).access_token;
  cache.put('line_stateless_token', tok, 840);
  return tok;
}

function lineApi_(url, payload, method) {
  const token = accessToken_();
  const opts = { method: method || 'post', muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + token } };
  if (payload !== undefined) { opts.contentType = 'application/json'; opts.payload = JSON.stringify(payload); }
  const res = UrlFetchApp.fetch(url, opts);
  const code = res.getResponseCode();
  if (code < 200 || code >= 300) throw new Error('LINE API ' + code + ': ' + res.getContentText().slice(0, 500));
  return res.getContentText() ? JSON.parse(res.getContentText()) : {};
}

// ตั้ง Webhook URL (พร้อม ?key=) ให้ LINE อัตโนมัติ — ไม่ต้องคัดลอกคีย์ไปวางเอง
function registerWebhook() {
  const url = execUrl_();
  if (!/\/exec$/.test(url)) throw new Error('ยังไม่ได้ Deploy เป็น Web app (หรือใส่ Script property WEBAPP_URL ที่ลงท้าย /exec)');
  const endpoint = url + '?key=' + prop_('WEBHOOK_KEY');
  lineApi_('https://api.line.me/v2/bot/channel/webhook/endpoint', { endpoint: endpoint }, 'put');
  let test = '';
  try { const r = lineApi_('https://api.line.me/v2/bot/channel/webhook/test', { endpoint: endpoint }); test = JSON.stringify({ success: r.success, statusCode: r.statusCode, reason: r.reason }); } catch (err) { test = String(err).slice(0, 200); }
  const msg = 'ตั้ง Webhook URL ให้ LINE แล้ว (มีคีย์ลับต่อท้าย)\nผลทดสอบจาก LINE: ' + test + '\n(ถ้าเป็น 302 จาก Google ถือว่าปกติ)\nอย่าลืมเปิด "Use webhook" ใน LINE Developers';
  try { SpreadsheetApp.getUi().alert(msg); } catch (err) { /* editor */ }
  Logger.log(msg.replace(/key=\w+/, 'key=…'));
  return msg;
}

/* ========================= Flex helpers =============================== */

function txt_(text, o) { return Object.assign({ type: 'text', text: String(text) || ' ', wrap: true }, o || {}); }
function box_(layout, contents, o) { return Object.assign({ type: 'box', layout: layout, contents: contents }, o || {}); }
function btn_(label, uri, o) { return Object.assign({ type: 'button', style: 'primary', color: COLOR.navy, height: 'sm', action: { type: 'uri', label: cut_(label, 40), uri: uri } }, o || {}); }
function textMsg_(text) { return { type: 'text', text: cut_(text, 5000) }; }
function quick_(pairs) { return { quickReply: { items: pairs.map(p => ({ type: 'action', action: { type: 'message', label: cut_(p[0], 20), text: p[1] } })) } }; }

/* ============================ utilities =============================== */

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }
function str_(v) { return v == null ? '' : (v instanceof Date ? fmtDate_(v) : String(v).trim()); }
function list_(v) { return str_(v).split(/[,\n]/).map(s => s.trim()).filter(Boolean); }
function truthy_(v) { return v === true || /^(true|1|yes|y|ใช่|แสดง)$/i.test(str_(v)); }
function isUrl_(v) { return /^https:\/\/\S+$/i.test(str_(v)); }
function isImageUrl_(v) { return isUrl_(v) && /\.(jpe?g|png)(\?\S*)?$/i.test(str_(v)); }
function cut_(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
// ชีตแปลง 0812345678 เป็นตัวเลข 812345678 (เลข 0 หาย) — เบอร์ไทยขึ้นต้นด้วย 0 เสมอ จึงเติมกลับให้
function phone_(v) { return (typeof v === 'number' && v > 0 && Number.isInteger(v)) ? '0' + v : str_(v); }
function telOf_(v) { return phone_(v).replace(/[^\d+]/g, ''); }
// Log ไม่เก็บข้อมูลส่วนบุคคลเต็ม (ข้อมูลเต็มอยู่ในแท็บ Students ที่เดียว)
function maskEmail_(e) { const m = /^([^@]{0,2})[^@]*(@.*)$/.exec(str_(e)); return m ? m[1] + '***' + m[2] : ''; }
function maskId_(v) { const t = str_(v); return t.length > 5 ? t.slice(0, 2) + '***' + t.slice(-3) : '***'; }
function hex_(bytes) { return bytes.map(b => ((b + 256) % 256).toString(16).padStart(2, '0')).join(''); }
function nowStr_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'); }
function fmtDate_(v, pattern) {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(v);
  if (isNaN(d.getTime())) return String(v);
  return Utilities.formatDate(d, TZ, pattern || 'yyyy-MM-dd HH:mm:ss');
}
function dateNum_(v) { const d = v instanceof Date ? v : new Date(v); return isNaN(d.getTime()) ? 0 : d.getTime(); }
// กันการฝังสูตร (formula injection): ข้อความจากผู้ใช้ที่ขึ้นต้นด้วย = + - @ จะถูกเก็บเป็นข้อความธรรมดา
// (ใส่ ' นำหน้า ซึ่ง Google Sheets ไม่แสดง) ไม่ให้กลายเป็นสูตร เช่น =IMPORTXML(...) ที่ดึงข้อมูลนักศึกษาออกไปได้
function safeCell_(v) {
  if (typeof v !== 'string' || !/^[=+\-@\t\r\n]/.test(v) || /^\+?\d+$/.test(v)) return v;
  return "'" + v;
}
function cacheJson_(cache, k) { const v = cache.get(k); if (!v) return null; try { return JSON.parse(v); } catch (err) { return null; } }

/* ------------------------- ความเร็ว: แคชข้อมูลชีต ------------------------- */
// เปิดชีตแต่ละครั้งใช้เวลา ~0.3–1 วินาที → คำขอจาก LINE/LIFF อ่านสำเนาใน CacheService แทน
// ทุกครั้งที่ชีตเปลี่ยน (เจ้าหน้าที่แก้ = onEdit, ระบบเขียนเอง = bumpData_) เลขเวอร์ชันเปลี่ยน → สำเนาเก่าเลิกใช้ทันที
// ข้อมูลที่ต้องถูกต้องเป๊ะ (ขอ OTP / ยืนยันตัวตน / เมนูชีต / ทริกเกอร์) อ่านจากชีตสดเสมอ
var MEMO_ = {};
const DATA_TTL = 600;

function dataVer_() {
  if (MEMO_.ver) return MEMO_.ver;
  const c = CacheService.getScriptCache();
  let v = c.get('dataver');
  if (!v) { v = String(Date.now()); c.put('dataver', v, 21600); }
  return (MEMO_.ver = v);
}

function bumpData_() {
  const live = MEMO_.live;
  MEMO_ = live ? { live: true } : {};
  try { CacheService.getScriptCache().put('dataver', Date.now() + '-' + Math.random().toString(36).slice(2, 8), 21600); } catch (err) { /* ignore */ }
}

// simple trigger: เจ้าหน้าที่แก้อะไรในชีต → ข้อมูลใหม่ขึ้นใน LINE ทันที
function onEdit() { bumpData_(); }

function packRows_(rows) {
  return JSON.stringify(rows.map(r => { const o = {}; Object.keys(r).forEach(k => { o[k] = r[k] instanceof Date ? { $d: r[k].getTime() } : r[k]; }); return o; }));
}
function unpackRows_(s) {
  return JSON.parse(s, (k, v) => (v && typeof v === 'object' && typeof v.$d === 'number' && Object.keys(v).length === 1) ? new Date(v.$d) : v);
}

function readCached_(name) {
  if (!MEMO_.live) return readRows_(name);
  MEMO_.rows = MEMO_.rows || {};
  if (MEMO_.rows[name]) return MEMO_.rows[name];
  const c = CacheService.getScriptCache();
  const key = 'rows:' + dataVer_() + ':' + name;
  let rows = null;
  const hit = c.get(key);
  if (hit) { try { rows = unpackRows_(hit); } catch (err) { rows = null; } }
  if (!rows) {
    rows = readRows_(name);
    try { const packed = packRows_(rows); if (packed.length < 95000) c.put(key, packed, DATA_TTL); } catch (err) { /* ใหญ่เกินแคช */ }
  }
  return (MEMO_.rows[name] = rows);
}

// นักศึกษาของบัญชี LINE นี้ (แคชทีละคน ไม่แคชทั้งแท็บ)
function studentOf_(userId) {
  if (!userId) return null;
  if (!MEMO_.live) return studentByLine_(readRows_('Students'), userId);
  const c = CacheService.getScriptCache();
  const key = 'st:' + dataVer_() + ':' + userId;
  const hit = c.get(key);
  if (hit) { try { return hit === '-' ? null : unpackRows_(hit)[0]; } catch (err) { /* อ่านใหม่ */ } }
  const st = studentByLine_(readRows_('Students'), userId);
  try { c.put(key, st ? packRows_([st]) : '-', DATA_TTL); } catch (err) { /* ignore */ }
  return st;
}

function getConfig_() {
  if (MEMO_.cfg) return MEMO_.cfg;
  const cfg = {};
  CONFIG_DEFAULTS.forEach(r => { cfg[r[0]] = r[1]; });
  if (MEMO_.live) MEMO_.cfg = cfg;
  readCached_('Config').forEach(r => { const k = str_(r.key); if (k) cfg[k] = r.value; });
  if (isSplit_()) readCached_('Settings').forEach(r => { const k = str_(r.key); if (CONTENT_KEYS.indexOf(k) >= 0) cfg[k] = r.value; });
  if (str_(cfg.CONSENT_TEXT) === LEGACY_CONSENT) cfg.CONSENT_TEXT = CONFIG_DEFAULTS.filter(r => r[0] === 'CONSENT_TEXT')[0][1];
  return cfg;
}

/* ------------------------------ sheets ------------------------------ */

function db_() {
  if (MEMO_.ss) return MEMO_.ss;
  const id = prop_('SHEET_ID');
  if (!id) throw new Error('ยังไม่ได้รัน setup()');
  const ss = SpreadsheetApp.openById(id);
  if (MEMO_.live) MEMO_.ss = ss;
  return ss;
}

function isSplit_() {
  if (!MEMO_.live) return !!prop_('CONTENT_SHEET_ID');
  if (MEMO_.split === undefined) MEMO_.split = prop_('CONTENT_SHEET_ID');
  return !!MEMO_.split;
}

function contentDb_() {
  if (!isSplit_()) return db_();
  if (MEMO_.css) return MEMO_.css;
  const ss = SpreadsheetApp.openById(prop_('CONTENT_SHEET_ID'));
  if (MEMO_.live) MEMO_.css = ss;
  return ss;
}

function bookOf_(name) { return CONTENT_TABLES.indexOf(name) >= 0 ? contentDb_() : db_(); }

function sheetOf_(name) {
  const sh = bookOf_(name).getSheetByName(name);
  if (!sh) throw new Error('ไม่พบแท็บ ' + name + ' — เมนู UBS MBA LINE → ตั้งค่าครั้งแรก');
  return sh;
}

// หัวคอลัมน์ชื่อเดิมที่ยังอ่านได้ (ชีตที่สร้างก่อนเปลี่ยนชื่อหัวคอลัมน์)
const LABEL_ALIASES = {
  Programs: { 'ลิงก์ตารางเรียน (Canva)': 'schedule_url', 'ลิงก์ตารางเรียน (Drive)': 'schedule_url' },
  Announcements: { 'ส่งถึง': 'audience' }, // คอลัมน์เดิม (เลือกจากรายการ) ก่อนเปลี่ยนเป็นช่องติ๊ก
};

// คอลัมน์ของ key ในชีตจริง (ดูจากหัวคอลัมน์ — ชีตเก่าอาจเรียงคอลัมน์ต่างจาก TABLES)
function colOf_(sh, table, key) {
  const keyOf = labelMap_(table);
  const head = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
  const i = head.findIndex(h => keyOf[String(h).trim()] === key);
  return i >= 0 ? i + 1 : TABLES[table].findIndex(p => p[0] === key) + 1;
}

function labelMap_(name) {
  const m = Object.assign({}, LABEL_ALIASES[name] || {});
  (TABLES[name] || []).forEach(p => { m[p[1]] = p[0]; m[p[0]] = p[0]; });
  return m;
}

function readRows_(name) {
  const values = sheetOf_(name).getDataRange().getValues();
  if (values.length < 2) return [];
  const keyOf = labelMap_(name);
  const head = values[0].map(h => keyOf[String(h).trim()] || String(h).trim());
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (r.every(v => v === '' || v === null)) continue;
    const o = { _row: i + 1 };
    head.forEach((k, j) => { if (k) o[k] = r[j]; });
    out.push(o);
  }
  return out;
}

function writeRow_(name, obj, rowIndex) {
  const sh = sheetOf_(name);
  const keyOf = labelMap_(name);
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(h => keyOf[String(h).trim()] || String(h).trim());
  const arr = head.map(k => (Object.prototype.hasOwnProperty.call(obj, k) && obj[k] != null) ? safeCell_(obj[k]) : '');
  if (rowIndex) sh.getRange(rowIndex, 1, 1, arr.length).setValues([arr]);
  else sh.appendRow(arr);
  bumpData_();
}

function log_(type, user, detail) {
  try {
    const sh = sheetOf_('Log');
    sh.appendRow([nowStr_(), type, safeCell_(String(user || '')), safeCell_(String(detail || '').slice(0, 2000))]);
    if (sh.getLastRow() > 5000) sh.deleteRows(2, 1000);
  } catch (err) { console.error(type, user, detail, err); }
}

/* ======================= setup & admin tools ========================== */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('UBS MBA LINE')
    .addItem('ตรวจการตั้งค่า', 'checkSetup')
    .addItem('ตั้ง Webhook ให้ LINE อัตโนมัติ', 'registerWebhook')
    .addItem('🔔 เปิดส่งประกาศอัตโนมัติ (ติ๊ก "แสดง" = ส่งเข้า LINE)', 'enableAutoAnnounce')
    .addItem('📢 ส่งประกาศ (แถวที่เลือกในแท็บ Announcements) เข้า LINE', 'sendAnnouncementForSelectedRow')
    .addItem('🔄 ดึงประกาศจากโฟลเดอร์ Drive ตอนนี้ + ตั้งให้ดึงเองทุก 15 นาที', 'enableNewsSync')
    .addItem('ส่งบัตรเข้าแชทอีกครั้ง (แถวที่เลือกในแท็บ Students)', 'resendCardForSelectedRow')
    .addItem('👤 เพิ่มผู้ดูแล LINE (คนที่พิมพ์ "แอดมิน" ในแชท)', 'addLineAdmin')
    .addItem('📊 อัปเดต Dashboard ตอนนี้', 'openDashboard')
    .addItem('👥 อัปเดตกลุ่มเป้าหมายในแอป LINE OA ตอนนี้', 'syncLineAudiencesNow')
    .addSeparator()
    .addItem('⬆️ อัปเกรด: ศิษย์เก่า + ประกาศแยกกลุ่ม + Dashboard', 'upgradeAlumniDashboard')
    .addItem('🔒 แยกไฟล์เนื้อหาให้เจ้าหน้าที่ (PDPA)', 'splitContentSheet')
    .addItem('ตั้งค่าครั้งแรก / ซ่อมแท็บ', 'setup')
    .addToUi();
}

/** รันครั้งแรกจากเมนูหรือจาก Apps Script editor: สร้างแท็บ, โฟลเดอร์รูป, ค่าลับ */
function setup() {
  const props = PropertiesService.getScriptProperties();
  let ss = null;
  if (props.getProperty('SHEET_ID')) { try { ss = SpreadsheetApp.openById(props.getProperty('SHEET_ID')); } catch (err) { ss = null; } }
  if (!ss) ss = SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.create('UBS MBA LINE – ฐานข้อมูล');
  props.setProperty('SHEET_ID', ss.getId());

  MEMO_ = {};
  const content = isSplit_() ? contentDb_() : ss;
  Object.keys(TABLES).forEach(name => {
    if (name === 'Settings' && !isSplit_()) return;
    const book = CONTENT_TABLES.indexOf(name) >= 0 ? content : ss;
    let sh = book.getSheetByName(name);
    const created = !sh;
    if (!sh) sh = book.insertSheet(name);
    if (created || sh.getLastRow() === 0) {
      const head = TABLES[name].map(p => p[1]);
      sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#0A1F5C').setFontColor('#FFFFFF');
      sh.setFrozenRows(1);
      seed_(name, sh);
    }
  });
  const st = ss.getSheetByName('Students');
  st.getRange('A:A').setNumberFormat('@');
  st.getRange('E:E').setNumberFormat('@');
  st.getRange('I:I').setNumberFormat('@');
  content.getSheetByName('Contacts').getRange('C:C').setNumberFormat('@'); // เบอร์โทร: เก็บเป็นข้อความ เลข 0 นำหน้าไม่หาย
  studentValidation_(st);
  ensureAudienceCols_(content.getSheetByName('Announcements'));
  ['FAQ', 'Announcements', 'Contacts', 'Programs'].forEach(n => {
    const sh = content.getSheetByName(n);
    sh.getRange(2, colOf_(sh, n, 'show'), 200, 1).insertCheckboxes();
  });
  const first = ss.getSheets()[0];
  if (first && /^(Sheet1|ชีต1|แผ่น1)$/.test(first.getName()) && first.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(first);

  if (!props.getProperty('PHOTO_FOLDER_ID')) {
    props.setProperty('PHOTO_FOLDER_ID', DriveApp.createFolder('UBS MBA LINE – รูปถ่ายนักศึกษา (ห้ามแชร์)').getId());
  }
  if (!props.getProperty('OTP_SALT')) props.setProperty('OTP_SALT', Utilities.getUuid() + Utilities.getUuid());
  if (!props.getProperty('WEBHOOK_KEY')) props.setProperty('WEBHOOK_KEY', Utilities.getUuid().replace(/-/g, ''));
  checkSetup();
}

function seed_(name, sh) {
  if (name === 'Settings') {
    const rows = CONFIG_DEFAULTS.filter(r => CONTENT_KEYS.indexOf(r[0]) >= 0);
    sh.getRange(2, 1, rows.length, 3).setValues(rows);
  } else if (name === 'Config') {
    sh.getRange(2, 1, CONFIG_DEFAULTS.length, 3).setValues(CONFIG_DEFAULTS);
    sh.setColumnWidth(1, 200); sh.setColumnWidth(2, 380); sh.setColumnWidth(3, 420);
  } else if (name === 'FAQ') {
    sh.getRange(2, 1, FAQ_SEED.length, 8).setValues(FAQ_SEED.map((r, i) => ['q' + (i + 1)].concat(r)));
    sh.setColumnWidth(3, 280); sh.setColumnWidth(4, 420); sh.setColumnWidth(5, 220);
  } else if (name === 'Programs') {
    sh.getRange(2, 1, 2, 6).setValues([
      ['MBA ภาคปกติ', 'MBA', '', '', '', true],
      ['MBA โลจิสติกส์', 'MBA LOGISTICS', '', '', '', true],
    ]);
    sh.setColumnWidth(1, 260); sh.setColumnWidth(3, 320);
  } else if (name === 'Contacts') {
    sh.getRange(2, 1, 1, 6).setValues([['(ชื่อผู้ดูแล MBA)', 'เจ้าหน้าที่หลักสูตร MBA', '', '', '', false]]);
  }
}

// URL ของ Web app (/exec) — ใช้ Script property WEBAPP_URL ถ้ามี เพราะรันจาก editor อาจได้ /dev
function execUrl_() {
  if (prop_('WEBAPP_URL')) return prop_('WEBAPP_URL');
  try { return ScriptApp.getService().getUrl() || ''; } catch (err) { return ''; }
}

function webhookUrl_() {
  const url = execUrl_();
  return url ? url + '?key=' + prop_('WEBHOOK_KEY') : '(ยังไม่ได้ Deploy เป็น Web app)';
}

function checkSetup() {
  const lines = [];
  const ok = (cond, label) => lines.push((cond ? '✅ ' : '❌ ') + label);
  ok(!!prop_('SHEET_ID'), 'ฐานข้อมูล Google Sheet');
  ok(!!prop_('PHOTO_FOLDER_ID'), 'โฟลเดอร์รูปถ่ายใน Drive');
  ok(!!prop_('LOGIN_CHANNEL_ID'), 'Script property LOGIN_CHANNEL_ID (Channel ID ของ LINE Login ที่มี LIFF)');
  let bot = '';
  let tok = '';
  try { tok = accessToken_(); } catch (err) { ok(false, String(err.message || err)); }
  if (tok) {
    const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/info', { headers: { Authorization: 'Bearer ' + tok }, muteHttpExceptions: true });
    if (res.getResponseCode() === 200) bot = JSON.parse(res.getContentText()).displayName;
    ok(res.getResponseCode() === 200, 'เชื่อม LINE Messaging API ได้' + (bot ? ' (บัญชี: ' + bot + ')' : ' — โทเคนไม่ถูกต้อง'));
  }
  const cfg = getConfig_();
  ok(isUrl_(cfg.LIFF_URL), 'Config: LIFF_URL');
  const progs = programs_(cfg);
  progs.forEach(p => ok(isUrl_(p.scheduleUrl) || isUrl_(cfg.SCHEDULE_URL), 'ตารางเรียน: ' + p.name));
  ok(isUrl_(cfg.DOCUMENTS_URL), 'Config: DOCUMENTS_URL (Google Drive เอกสาร)');
  if (isSplit_()) {
    try { ok(true, 'แยกไฟล์เนื้อหาแล้ว (แชร์ไฟล์นี้ให้เจ้าหน้าที่): ' + contentDb_().getUrl()); } catch (err) { ok(false, 'เปิดไฟล์เนื้อหาไม่ได้: ' + String(err.message || err).slice(0, 80)); }
    try {
      const f = DriveApp.getFileById(prop_('SHEET_ID'));
      const n = f.getEditors().length + f.getViewers().length;
      lines.push((n <= 3 ? '✅' : '⚠️') + ' ไฟล์หลัก (ข้อมูลนักศึกษา) แชร์อยู่กับ ' + n + ' บัญชี — ควรมีเฉพาะผู้ดูแล');
    } catch (err) { /* ignore */ }
  } else {
    lines.push('ℹ️ ยังไม่แยกไฟล์เนื้อหา — ใครแก้ไขชีตนี้ได้จะเห็นข้อมูลนักศึกษา (เมนู 🔒 แยกไฟล์เนื้อหา)');
  }
  // ข้อมูลส่วนบุคคล: ชีตและโฟลเดอร์รูปต้องไม่เปิดให้ "ทุกคนที่มีลิงก์"
  [['ชีตฐานข้อมูล (มีข้อมูลนักศึกษา)', prop_('SHEET_ID'), 'file'], ['โฟลเดอร์รูปถ่ายนักศึกษา', prop_('PHOTO_FOLDER_ID'), 'folder'],
    ['ไฟล์เนื้อหา', prop_('CONTENT_SHEET_ID'), 'file']].forEach(x => {
    if (!x[1]) return;
    try {
      const it = x[2] === 'file' ? DriveApp.getFileById(x[1]) : DriveApp.getFolderById(x[1]);
      const a = String(it.getSharingAccess());
      ok(!/ANYONE/.test(a), x[0] + ': ' + (/ANYONE/.test(a) ? 'เปิดให้ทุกคนที่มีลิงก์ — ต้องปิด! (แชร์ → การเข้าถึงทั่วไป → จำกัด)' : /DOMAIN/.test(a) ? 'ทุกคนในมหาวิทยาลัยที่มีลิงก์เปิดได้ (แนะนำ: จำกัด)' : 'จำกัดเฉพาะคนที่แชร์'));
    } catch (err) { ok(false, x[0] + ': ตรวจสิทธิ์ไม่ได้ (' + String(err.message || err).slice(0, 80) + ')'); }
  });
  try {
    const handlers = ScriptApp.getProjectTriggers().map(t => t.getHandlerFunction());
    lines.push((handlers.indexOf('syncNewsFolder') >= 0 ? '✅' : 'ℹ️') + ' ดึงประกาศจาก Drive ทุก 15 นาที: ' + (handlers.indexOf('syncNewsFolder') >= 0 ? 'เปิดอยู่' : 'ยังไม่เปิด (เมนู 🔄)'));
    const auto = handlers.indexOf('onAnnouncementEdit') >= 0 || handlers.indexOf('onContentEdit') >= 0;
    lines.push((auto ? '✅' : 'ℹ️') + ' ติ๊ก "แสดง" แล้วส่งเข้า LINE: ' + (auto ? 'เปิดอยู่ (ส่งถึง ' + (autoTarget_(cfg) === 'students' ? 'นักศึกษาที่ยืนยันแล้ว' : autoTarget_(cfg) ? 'เพื่อนทุกคน' : 'ปิดใน Config') + ')' : 'ยังไม่เปิด (เมนู 🔔)'));
  } catch (err) { /* ไม่มีสิทธิ์ดูทริกเกอร์ */ }
  lines.push('อีเมลส่งได้อีกวันนี้: ' + MailApp.getRemainingDailyQuota() + ' ฉบับ');
  lines.push('Webhook URL (ใส่ใน LINE Developers): ' + webhookUrl_());
  const msg = lines.join('\n');
  try { SpreadsheetApp.getUi().alert('UBS MBA LINE – ตรวจการตั้งค่า', msg, SpreadsheetApp.getUi().ButtonSet.OK); } catch (err) { /* รันจาก editor */ }
  Logger.log(msg.replace(/key=\w+/, 'key=…'));
  return msg;
}

function resendCardForSelectedRow() {
  const sh = SpreadsheetApp.getActiveSheet();
  const ui = SpreadsheetApp.getUi();
  if (sh.getName() !== 'Students') return ui.alert('กรุณาเลือกแถวในแท็บ Students ก่อน');
  const rowIdx = sh.getActiveRange().getRow();
  const st = readRows_('Students').filter(r => r._row === rowIdx)[0];
  if (!st || str_(st.status) !== STATUS_OK) return ui.alert('แถวนี้ยังไม่ได้ยืนยัน หรือถูกระงับ');
  push_(str_(st.line_user_id), [cardFlex_(st, getConfig_())]);
  ui.alert('ส่งบัตรให้ ' + str_(st.name_th) + ' แล้ว');
}

/* ===================== ส่งประกาศเข้า LINE (push) ===================== */

// คอลัมน์ในแถวหัวตาราง (เพิ่มให้ถ้ายังไม่มี เช่น ชีตที่สร้างก่อนมีคอลัมน์นี้)
function ensureHeader_(sh, label) {
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const head = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());
  const idx = head.indexOf(label);
  if (idx >= 0) return idx + 1;
  const col = head.filter(Boolean).length + 1;
  sh.getRange(1, col).setValue(label).setFontWeight('bold').setBackground('#0A1F5C').setFontColor('#FFFFFF');
  return col;
}

function lineGet_(url) {
  const res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + accessToken_() }, muteHttpExceptions: true });
  return res.getResponseCode() === 200 ? JSON.parse(res.getContentText()) : null;
}

function quotaText_() {
  const q = lineGet_('https://api.line.me/v2/bot/message/quota');
  const used = lineGet_('https://api.line.me/v2/bot/message/quota/consumption');
  if (!q || !used) return '';
  if (q.type !== 'limited') return 'โควตาข้อความ: ไม่จำกัด';
  return 'โควตาเดือนนี้: ใช้ไป ' + used.totalUsage + ' / ' + q.value + ' ข้อความ (นับ 1 ข้อความต่อผู้รับ 1 คน)';
}

// ประกาศที่ส่งเข้า LINE: มีรูป → ส่งรูปเต็ม (เด้งในแชท กดซูมได้) ตามด้วยหัวข้อ/รายละเอียด
function announcementMessages_(row) {
  const msgs = [];
  if (isUrl_(row.image)) msgs.push(imageMsg_(str_(row.image)));
  msgs.push({ type: 'flex', altText: cut_('📢 ' + str_(row.title) + (str_(row.detail) ? ' — ' + str_(row.detail) : ''), 400), contents: newsBubble_(row, true, isUrl_(row.image)) });
  return msgs;
}

function imageMsg_(url) {
  const small = /^https:\/\/lh3\.googleusercontent\.com\/d\/[\w-]+=w\d+$/.test(url) ? url.replace(/=w\d+$/, '=w480') : url;
  return { type: 'image', originalContentUrl: url, previewImageUrl: small };
}

// เลือกแถวในแท็บ Announcements แล้วกดเมนู → ยืนยันกลุ่มผู้รับ → ส่ง (มีแจ้งเตือนในไลน์)
function sendAnnouncementForSelectedRow() {
  const ui = SpreadsheetApp.getUi();
  let sh = SpreadsheetApp.getActiveSheet();
  let rowIdx;
  if (isSplit_()) {
    // แท็บ Announcements อยู่ในไฟล์เนื้อหา → ถามเลขแถว
    const ans = ui.prompt('ส่งประกาศเข้า LINE', 'พิมพ์เลขแถวในแท็บ Announcements ของไฟล์เนื้อหา (เช่น 2)', ui.ButtonSet.OK_CANCEL);
    if (ans.getSelectedButton() !== ui.Button.OK) return;
    rowIdx = parseInt(ans.getResponseText(), 10);
    sh = sheetOf_('Announcements');
  } else {
    if (sh.getName() !== 'Announcements') return ui.alert('กรุณาไปที่แท็บ Announcements แล้วคลิกเลือกแถวประกาศที่จะส่งก่อน');
    rowIdx = sh.getActiveRange().getRow();
  }
  const row = readRows_('Announcements').filter(r => r._row === rowIdx)[0];
  if (!row || !str_(row.title)) return ui.alert('แถวที่เลือกยังไม่มีหัวข้อประกาศ');
  const sentCol = ensureHeader_(sh, 'ส่งเข้า LINE เมื่อ');
  const sentBefore = str_(sh.getRange(rowIdx, sentCol).getDisplayValue());
  const aud = audienceOf_(row);
  if (aud) {
    // แถวนี้ติ๊กกลุ่มผู้รับไว้แล้ว → ยืนยันอย่างเดียว
    const n = aud === 'all' ? '' : ' (' + recipients_(aud).length + ' คน)';
    const ok = ui.alert('ส่งประกาศเข้า LINE', 'หัวข้อ: ' + str_(row.title) + (sentBefore ? '\n⚠️ ประกาศนี้เคยส่งแล้วเมื่อ ' + sentBefore : '') +
      '\n\nส่งถึง: ' + (aud === 'all' ? 'เพื่อนทุกคนของ OA' : AUDIENCE[aud] + n) + '\nกด ใช่ (Yes) เพื่อส่ง', ui.ButtonSet.YES_NO_CANCEL);
    if (ok !== ui.Button.YES) return;
    const who1 = deliverAnnouncement_(sh, row, sentCol, aud);
    if (!who1) return ui.alert('ยังไม่มีผู้รับที่ยืนยันตัวตนในกลุ่มนี้ — ยังไม่ได้ส่ง');
    if (!truthy_(row.show)) sh.getRange(rowIdx, colOf_(sh, 'Announcements', 'show')).setValue(true);
    return ui.alert('ส่งแล้ว ✅ ถึง' + who1);
  }

  const students = readRows_('Students').filter(r => str_(r.status) === STATUS_OK && str_(r.line_user_id));
  const quota = quotaText_();
  const pick = ui.alert('ส่งประกาศเข้า LINE',
    'หัวข้อ: ' + str_(row.title) + (sentBefore ? '\n⚠️ ประกาศนี้เคยส่งแล้วเมื่อ ' + sentBefore : '') + '\n\n' +
    'ส่งถึงใคร?\n• ใช่ (Yes) = เพื่อนทุกคนของ MBA UBU Official\n• ไม่ใช่ (No) = เฉพาะนักศึกษาที่ยืนยันตัวตนแล้ว (' + students.length + ' คน)\n• ยกเลิก = ไม่ส่ง' +
    (quota ? '\n\n' + quota : ''),
    ui.ButtonSet.YES_NO_CANCEL);
  if (pick === ui.Button.CANCEL || pick === ui.Button.CLOSE) return;
  if (pick === ui.Button.NO && !students.length) return ui.alert('ยังไม่มีนักศึกษาที่ยืนยันตัวตน — ยังไม่ได้ส่ง');
  const who = deliverAnnouncement_(sh, row, sentCol, pick === ui.Button.YES ? 'all' : 'students');
  if (!truthy_(row.show)) sh.getRange(rowIdx, colOf_(sh, 'Announcements', 'show')).setValue(true);
  ui.alert('ส่งแล้ว ✅ ถึง' + who);
}

// ส่งจริง + ประทับเวลา คืนข้อความว่าส่งถึงใคร (ว่าง = ไม่มีผู้รับ)
function deliverAnnouncement_(sh, row, sentCol, target) {
  const msgs = announcementMessages_(row);
  let who = '';
  if (target === 'all') {
    lineApi_('https://api.line.me/v2/bot/message/broadcast', { messages: msgs });
    who = 'เพื่อนทุกคน';
  } else {
    const ids = recipients_(target);
    if (!ids.length) return '';
    for (let i = 0; i < ids.length; i += 500) lineApi_('https://api.line.me/v2/bot/message/multicast', { to: ids.slice(i, i + 500), messages: msgs });
    who = (target === 'alumni' ? 'ศิษย์เก่าที่ยืนยันแล้ว ' : 'นักศึกษาที่ยืนยันแล้ว ') + ids.length + ' คน';
  }
  sh.getRange(row._row, sentCol).setValue(Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm') + ' (' + who + ')');
  bumpData_();
  log_('announce', '', str_(row.title) + ' → ' + who);
  return who;
}

function autoTarget_(cfg) {
  const v = str_(cfg.AUTO_ANNOUNCE_TO).toLowerCase();
  if (/^(ปิด|off|no|false|0)$/.test(v)) return '';
  return /นักศึกษา|student/.test(v) ? 'students' : 'all';
}

// ทริกเกอร์ onEdit (แบบติดตั้ง) — ติ๊ก "แสดง" ในแถวที่มีหัวข้อและยังไม่เคยส่ง → ส่งเข้า LINE ทันที
function onAnnouncementEdit(e) {
  const sh = e && e.range && e.range.getSheet();
  if (!sh || sh.getName() !== 'Announcements') return;
  const showCol = colOf_(sh, 'Announcements', 'show');
  const titleCol = colOf_(sh, 'Announcements', 'title');
  const r0 = e.range.getRow(), c0 = e.range.getColumn();
  const r1 = r0 + e.range.getNumRows() - 1, c1 = c0 + e.range.getNumColumns() - 1;
  if (r1 < 2 || (showCol < c0 || showCol > c1) && (titleCol < c0 || titleCol > c1)) return;
  const target = autoTarget_(getConfig_());
  if (!target) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    const sentCol = ensureHeader_(sh, 'ส่งเข้า LINE เมื่อ');
    const rows = readRows_('Announcements').filter(r => r._row >= Math.max(r0, 2) && r._row <= r1);
    rows.forEach(row => {
      if (!truthy_(row.show) || !str_(row.title)) return;
      if (str_(sh.getRange(row._row, sentCol).getDisplayValue())) return;
      try {
        const who = deliverAnnouncement_(sh, row, sentCol, audienceOf_(row) || target);
        try { e.source.toast(who ? 'ส่งประกาศ "' + cut_(str_(row.title), 40) + '" ถึง' + who + ' แล้ว' : 'ยังไม่มีผู้รับที่ยืนยันตัวตนในกลุ่มนี้ — ยังไม่ได้ส่ง', 'UBS MBA LINE', 6); } catch (err) { /* no ui */ }
      } catch (err) {
        log_('announce_error', '', String(err).slice(0, 300));
        try { e.source.toast('ส่งไม่สำเร็จ: ' + String(err).slice(0, 120), 'UBS MBA LINE', 10); } catch (e2) { /* no ui */ }
      }
    });
  } finally { lock.releaseLock(); }
}

// ทริกเกอร์แก้ไขของไฟล์เนื้อหา: ล้างแคช (ข้อมูลใหม่ขึ้นใน LINE ทันที) + ส่งประกาศเมื่อติ๊ก "แสดง"
function onContentEdit(e) {
  bumpData_();
  onAnnouncementEdit(e);
}

function installContentTrigger_() {
  ScriptApp.getProjectTriggers().filter(t => ['onAnnouncementEdit', 'onContentEdit'].indexOf(t.getHandlerFunction()) >= 0).forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onContentEdit').forSpreadsheet(contentDb_().getId()).onEdit().create();
}

// ติดตั้งทริกเกอร์ (กดครั้งเดียว ต้องอนุญาตสิทธิ์ "จัดการทริกเกอร์")
function enableAutoAnnounce() {
  if (!readRows_('Config').some(r => str_(r.key) === 'AUTO_ANNOUNCE_TO')) {
    const d = CONFIG_DEFAULTS.filter(r => r[0] === 'AUTO_ANNOUNCE_TO')[0];
    sheetOf_('Config').appendRow(d);
  }
  installContentTrigger_();
  const target = autoTarget_(getConfig_());
  const msg = 'เปิดส่งประกาศอัตโนมัติแล้ว ✅\nติ๊ก "แสดง" ในแท็บ Announcements (แถวที่มีหัวข้อ) → ส่งเข้า LINE ทันที ' +
    (target === 'all' ? 'ถึงเพื่อนทุกคน' : target === 'students' ? 'ถึงนักศึกษาที่ยืนยันแล้ว' : '(ตอนนี้ปิดไว้ใน Config AUTO_ANNOUNCE_TO)') +
    '\nแต่ละประกาศส่งครั้งเดียว (ดูคอลัมน์ "ส่งเข้า LINE เมื่อ") — เปลี่ยนผู้รับ/ปิดได้ที่ Config → AUTO_ANNOUNCE_TO';
  try { SpreadsheetApp.getUi().alert(msg); } catch (err) { /* editor */ }
  return msg;
}

/* ============== ประกาศจากโฟลเดอร์ Google Drive (NEWS_URL) ============== */
// แอดมินแค่อัปโหลดไฟล์ลงโฟลเดอร์ "ประกาศ" → ระบบเพิ่มแถวในแท็บ Announcements ให้เอง
// (ชื่อไฟล์ = หัวข้อ, วันที่สร้างไฟล์ = วันที่, ลิงก์ไฟล์ = ปุ่มอ่านต่อ) ไฟล์ที่ถูกลบ/ย้ายออก → เอาติ๊ก "แสดง" ออก
// แก้หัวข้อ/รายละเอียดในชีตได้ ระบบไม่เขียนทับ

function driveFolderId_(url) {
  const m = /\/folders\/([\w-]{10,})/.exec(str_(url)) || (/drive\.google\.com/.test(str_(url)) && /[?&]id=([\w-]{10,})/.exec(str_(url)));
  return m ? m[1] : '';
}

function newsSyncMode_(cfg) {
  const v = str_(cfg.NEWS_FOLDER_SYNC).toLowerCase();
  if (!v || /^(ปิด|off|no|false|0)$/.test(v)) return '';
  return /ส่ง|send|push/.test(v) ? 'push' : 'show';
}

// แถวว่างแรก (ช่องติ๊กที่ยังไม่ติ๊ก = FALSE นับเป็นว่าง เพราะ setup ใส่ช่องติ๊กไว้ล่วงหน้า 200 แถว)
function firstFreeRow_(sh) {
  const v = sh.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) if (v[i].every(c => c === '' || c === false || c === null)) return i + 1;
  return v.length + 1;
}

function folderFiles_(folder, depth, out) {
  const it = folder.getFiles();
  while (it.hasNext()) { const f = it.next(); if (!f.isTrashed()) out.push(f); }
  if (depth > 0) { const sub = folder.getFolders(); while (sub.hasNext()) folderFiles_(sub.next(), depth - 1, out); }
  return out;
}

// คืน { added, hidden, sent } หรือ null ถ้าไม่ได้ดึง (ปิดอยู่ / ไม่ใช่โฟลเดอร์ / มีอีกงานดึงอยู่)
function syncNewsFolder_(cfg, allowPush) {
  const mode = newsSyncMode_(cfg), folderId = driveFolderId_(cfg.NEWS_URL);
  if (!mode || !folderId) return null;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(allowPush ? 20000 : 3000)) return null;
  try {
    const sh = sheetOf_('Announcements');
    const label = p => TABLES.Announcements.filter(x => x[0] === p)[0][1];
    const srcCol = ensureHeader_(sh, label('source'));
    const sentCol = ensureHeader_(sh, label('sent_at'));
    const showCol = colOf_(sh, 'Announcements', 'show');
    const rows = readRows_('Announcements');
    const srcOf = r => (/^drive:([\w-]+)$/i.exec(str_(r.source)) || [])[1] || '';
    const known = {};
    rows.forEach(r => { if (srcOf(r)) known[srcOf(r)] = r; });

    const files = folderFiles_(DriveApp.getFolderById(folderId), 2, []);
    const live = {};
    const res = { added: 0, hidden: 0, sent: 0 };
    files.sort((a, b) => a.getDateCreated() - b.getDateCreated()).forEach(f => {
      const id = f.getId();
      live[id] = true;
      if (known[id]) return;
      const at = firstFreeRow_(sh);
      writeRow_('Announcements', {
        date: f.getDateCreated(), title: f.getName().replace(/\.[a-z0-9]{2,5}$/i, ''), detail: str_(f.getDescription()),
        link: f.getUrl(), image: driveImageUrl_(f), show: true, sent_at: '', source: 'Drive:' + id,
      }, at);
      try { sh.getRange(at, showCol).insertCheckboxes().setValue(true); } catch (err) { /* ไม่มีช่องติ๊กก็ใช้ TRUE ได้ */ }
      res.added++;
    });
    rows.forEach(r => {
      if (srcOf(r) && !live[srcOf(r)] && truthy_(r.show)) { sh.getRange(r._row, showCol).setValue(false); res.hidden++; }
    });
    // แถวจาก Drive ที่ยังไม่มีรูป (ดึงมาก่อนมีฟีเจอร์นี้) → ใส่รูปจากไฟล์ให้
    const imgCol = colOf_(sh, 'Announcements', 'image');
    const byId = {};
    files.forEach(f => { byId[f.getId()] = f; });
    rows.forEach(r => {
      const f = srcOf(r) && byId[srcOf(r)];
      if (!f || str_(r.image)) return;
      const url = driveImageUrl_(f);
      if (url) { sh.getRange(r._row, imgCol).setValue(url); res.images = (res.images || 0) + 1; }
    });

    // ส่งเข้า LINE เฉพาะโหมด "แสดงและส่ง" + ไฟล์ที่สร้างหลังเปิดโหมดนี้ + ยังไม่เคยส่ง
    const target = autoTarget_(cfg);
    const since = Number(prop_('NEWS_SYNC_SINCE')) || 0;
    if (allowPush && mode === 'push' && target && since) {
      readRows_('Announcements').forEach(r => {
        if (!srcOf(r) || !live[srcOf(r)] || !truthy_(r.show) || !str_(r.title) || dateNum_(r.date) < since) return;
        if (str_(sh.getRange(r._row, sentCol).getDisplayValue())) return;
        try { if (deliverAnnouncement_(sh, r, sentCol, audienceOf_(r) || target)) res.sent++; } catch (err) { log_('announce_error', '', String(err).slice(0, 300)); }
      });
    }
    if (res.added || res.hidden || res.sent || res.images) { bumpData_(); log_('news_sync', '', JSON.stringify(res)); }
    return res;
  } finally { lock.releaseLock(); }
}

// ตอนนักศึกษากดเมนูประกาศ: ดึงไม่เกิน 1 ครั้ง/5 นาที (ไม่ส่งข้อความเข้า LINE จากตรงนี้)
function maybeSyncNews_(cfg) {
  if (!newsSyncMode_(cfg) || !driveFolderId_(cfg.NEWS_URL)) return;
  const cache = CacheService.getScriptCache();
  if (cache.get('news_sync')) return;
  cache.put('news_sync', '1', 300);
  try { syncNewsFolder_(cfg, false); } catch (err) { log_('news_sync_error', '', String(err).slice(0, 300)); }
}

// ทริกเกอร์ตามเวลา (ทุก 15 นาที)
function syncNewsFolder() { return syncNewsFolder_(getConfig_(), true); }

// เมนูชีต: ดึงทันที + ตั้งทริกเกอร์ทุก 15 นาที
function enableNewsSync() {
  const cfg = getConfig_();
  if (!readRows_('Config').some(r => str_(r.key) === 'NEWS_FOLDER_SYNC')) {
    sheetOf_('Config').appendRow(CONFIG_DEFAULTS.filter(r => r[0] === 'NEWS_FOLDER_SYNC')[0]);
  }
  let msg;
  if (!driveFolderId_(cfg.NEWS_URL)) {
    msg = 'ใส่ลิงก์โฟลเดอร์ Google Drive ประกาศใน Config → NEWS_URL ก่อน (รูปแบบ https://drive.google.com/drive/folders/...)';
  } else {
    if (!prop_('NEWS_SYNC_SINCE')) PropertiesService.getScriptProperties().setProperty('NEWS_SYNC_SINCE', String(Date.now()));
    ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'syncNewsFolder').forEach(t => ScriptApp.deleteTrigger(t));
    ScriptApp.newTrigger('syncNewsFolder').timeBased().everyMinutes(15).create();
    const res = syncNewsFolder_(cfg, true);
    const mode = newsSyncMode_(cfg);
    msg = 'ดึงประกาศจากโฟลเดอร์ Drive แล้ว ✅' +
      (res ? '\nเพิ่มใหม่ ' + res.added + ' รายการ, ซ่อน (ไฟล์ถูกลบ) ' + res.hidden + ' รายการ' + (res.sent ? ', ส่งเข้า LINE ' + res.sent + ' รายการ' : '') : '') +
      '\n\nต่อจากนี้ระบบดึงเองทุก 15 นาที และทุกครั้งที่มีคนกดเมนู "ประกาศคณะฯ"' +
      (mode === 'push' ? '\nโหมด: แสดงและส่ง — ไฟล์ใหม่จะถูกส่งเข้า LINE ตาม AUTO_ANNOUNCE_TO (ไฟล์ที่มีอยู่ก่อนเปิดโหมดนี้ไม่ส่ง)'
        : mode ? '\nโหมด: แสดง — ขึ้นในเมนูประกาศ ไม่ส่งแจ้งเตือน (อยากส่ง: เลือกแถว → เมนู 📢 หรือเปลี่ยน Config NEWS_FOLDER_SYNC เป็น "แสดงและส่ง")'
        : '\n(ตอนนี้ Config NEWS_FOLDER_SYNC = ปิด จึงยังไม่ดึง)');
  }
  try { SpreadsheetApp.getUi().alert(msg); } catch (err) { /* editor */ }
  return msg;
}

/* ================= PDPA: แยกไฟล์เนื้อหาออกจากข้อมูลนักศึกษา ================= */
// สร้างไฟล์ใหม่ "เนื้อหา" (FAQ, Announcements, Contacts, Programs, Settings) ที่แชร์ให้เจ้าหน้าที่แก้ได้
// ไฟล์นี้เหลือ Students, Config, Log + Apps Script + ค่าลับ → แชร์เฉพาะผู้ดูแล
// ลิงก์ LINE / LIFF / Web app ไม่เปลี่ยน
function splitContentSheet() {
  let ui = null;
  try { ui = SpreadsheetApp.getUi(); } catch (err) { /* editor */ }
  const say = m => { if (ui) ui.alert(m); return m; };
  if (prop_('CONTENT_SHEET_ID')) { MEMO_ = {}; return say('แยกไฟล์เนื้อหาไว้แล้ว:\n' + contentDb_().getUrl()); }
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let b;
  try {
    MEMO_ = {};
    const a = db_();
    const moved = ['FAQ', 'Announcements', 'Contacts', 'Programs'];
    b = SpreadsheetApp.create('UBS MBA LINE – เนื้อหา (แชร์ให้เจ้าหน้าที่แก้ได้)');
    moved.forEach(n => { const src = a.getSheetByName(n); if (src) src.copyTo(b).setName(n); });

    // Settings = ค่าที่เจ้าหน้าที่แก้ได้ ย้ายมาจาก Config
    const cfgSh = a.getSheetByName('Config');
    const cfgVals = cfgSh.getDataRange().getValues();
    const set = b.insertSheet('Settings');
    const head = TABLES.Settings.map(p => p[1]);
    set.getRange(1, 1, 1, 3).setValues([head]).setFontWeight('bold').setBackground('#0A1F5C').setFontColor('#FFFFFF');
    set.setFrozenRows(1);
    const rows = CONTENT_KEYS.map(k => {
      const cur = cfgVals.filter(v => String(v[0]).trim() === k).pop();
      const def = CONFIG_DEFAULTS.filter(x => x[0] === k)[0] || [k, '', ''];
      return [k, cur ? cur[1] : def[1], (cur && cur[2]) || def[2]];
    });
    set.getRange(2, 1, rows.length, 3).setValues(rows);
    set.setColumnWidth(1, 200); set.setColumnWidth(2, 380); set.setColumnWidth(3, 420);
    b.getSheets().filter(sh => /^(Sheet1|ชีต1|แผ่น1)$/.test(sh.getName())).forEach(sh => b.deleteSheet(sh));

    // สลับไปใช้ไฟล์ใหม่ก่อน แล้วค่อยลบของเดิม (ระหว่างนี้คำขอจาก LINE อ่านไฟล์ใหม่ได้ครบ)
    PropertiesService.getScriptProperties().setProperty('CONTENT_SHEET_ID', b.getId());
    bumpData_();
    moved.forEach(n => { const sh = a.getSheetByName(n); if (sh) a.deleteSheet(sh); });
    for (let i = cfgVals.length - 1; i >= 1; i--) if (CONTENT_KEYS.indexOf(String(cfgVals[i][0]).trim()) >= 0) cfgSh.deleteRow(i + 1);
    try { a.rename('UBS MBA LINE – ระบบ + ข้อมูลนักศึกษา (PDPA ห้ามแชร์)'); } catch (err) { /* ignore */ }
    MEMO_ = {};
    installContentTrigger_();
    bumpData_();
  } finally { lock.releaseLock(); }
  log_('split_content', '', b.getId());
  return say('แยกไฟล์แล้ว ✅\n\nไฟล์เนื้อหา (แชร์ให้เจ้าหน้าที่เป็นผู้แก้ไขได้):\n' + b.getUrl() +
    '\n\nไฟล์นี้ (ข้อมูลนักศึกษา + โค้ด + ค่าลับ) แชร์เฉพาะผู้ดูแลเท่านั้น\nติ๊ก "แสดง" ประกาศในไฟล์เนื้อหาแล้วส่งเข้า LINE ได้เหมือนเดิม');
}

/* ===================== กลุ่มผู้ใช้ + กลุ่มผู้รับประกาศ ===================== */

const GROUP_TH = { student: 'นักศึกษาปัจจุบัน', alumni: 'ศิษย์เก่า', pending: 'ศิษย์เก่ารออนุมัติ', revoked: 'ถูกระงับ', guest: 'ยังไม่ยืนยัน', admin: 'แอดมิน' };

function groupOf_(st) {
  const s = st ? str_(st.status) : '';
  return s === STATUS_OK ? 'student' : s === STATUS_ALUMNI ? 'alumni' : s === STATUS_PENDING ? 'pending' : s === STATUS_REVOKED ? 'revoked' : 'guest';
}

function viewerGroup_(ev, cfg) {
  const uid = userOf_(ev);
  return isAdmin_(uid, cfg) ? 'admin' : groupOf_(studentOf_(uid));
}

// ช่องติ๊กผู้รับของแถวประกาศ → students / alumni / all / '' (ไม่ติ๊กเลย = ใช้ AUTO_ANNOUNCE_TO)
function audienceOf_(row) {
  if (!row) return '';
  const st = truthy_(row.aud_students), al = truthy_(row.aud_alumni);
  if (st && al) return 'all';
  if (st) return 'students';
  if (al) return 'alumni';
  const v = str_(row.audience); // คอลัมน์ "ส่งถึง" แบบเดิม
  if (/ศิษย์เก่า|alumni/i.test(v)) return 'alumni';
  if (/ทุกคน|all/i.test(v)) return 'all';
  if (/นักศึกษา|student/i.test(v)) return 'students';
  return '';
}

// ประกาศเฉพาะศิษย์เก่าไม่ขึ้นให้นักศึกษา/คนทั่วไป และประกาศเฉพาะนักศึกษาไม่ขึ้นให้ศิษย์เก่า
function visibleTo_(row, group) {
  const aud = audienceOf_(row);
  if (!aud || aud === 'all' || !group || group === 'admin') return true;
  return aud === 'alumni' ? group === 'alumni' : group !== 'alumni';
}

function recipients_(target) {
  const status = target === 'alumni' ? STATUS_ALUMNI : STATUS_OK;
  return readRows_('Students').filter(r => str_(r.status) === status && str_(r.line_user_id)).map(r => str_(r.line_user_id));
}

function liffWith_(cfg, q) {
  const u = str_(cfg.LIFF_URL);
  return isUrl_(u) ? u + (u.indexOf('?') >= 0 ? '&' : '?') + q : u;
}

/* ============================== ศิษย์เก่า ============================== */

function alumniPayload_(st) {
  return { nameTh: str_(st.name_th), program: str_(st.program), cohort: str_(st.cohort) };
}

function alumniMsg_(ev, cfg) {
  const st = studentOf_(userOf_(ev));
  const s = st ? str_(st.status) : '';
  if (s === STATUS_ALUMNI) {
    const info = [str_(st.program), str_(st.cohort) ? 'รุ่น/ปีที่จบ ' + str_(st.cohort) : ''].filter(Boolean).join(' · ');
    return [Object.assign(textMsg_('🎓 คุณยืนยันเป็นศิษย์เก่า MBA แล้ว' + (info ? ' (' + info + ')' : '') + '\nข่าวกิจกรรมรวมรุ่นและสัมมนาจะส่งมาทางแชทนี้ ดูย้อนหลังได้ที่เมนู "ประกาศคณะฯ"'),
      quick_([['ประกาศคณะฯ', 'ประกาศคณะฯ'], ['ติดต่อเรา', 'ติดต่อเรา']]))];
  }
  if (s === STATUS_PENDING) return [textMsg_('ได้รับคำขอยืนยันศิษย์เก่าของคุณแล้ว ⏳ รอเจ้าหน้าที่ตรวจสอบ ระบบจะแจ้งผลทางแชทนี้')];
  if (s === STATUS_OK) return [textMsg_('บัญชีนี้ยืนยันเป็นนักศึกษาปัจจุบันอยู่ หากจบการศึกษาแล้ว แจ้งเจ้าหน้าที่ (เมนู "ติดต่อเรา") ให้เปลี่ยนสถานะเป็นศิษย์เก่า')];
  if (s === STATUS_REVOKED) return [textMsg_('บัญชีของคุณถูกระงับ กรุณาติดต่อเจ้าหน้าที่ MBA')];
  return [linkMsg_('ยืนยันตัวตนศิษย์เก่า MBA', 'สำหรับผู้ที่จบการศึกษาแล้ว — กรอกเท่าที่จำได้ (ชื่อ หลักสูตร รุ่นหรือปีที่จบ และรหัสนักศึกษา อีเมล หรือเบอร์โทร อย่างใดอย่างหนึ่ง) แล้วคุณจะได้รับข่าวกิจกรรมรวมรุ่นและสัมมนาทางแชทนี้', liffWith_(cfg, 'as=alumni'), 'ยืนยันศิษย์เก่า')];
}

function validateAlumni_(p, cfg) {
  const clean = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  const out = {
    nameTh: clean(p.nameTh), program: clean(p.program), cohort: clean(p.cohort), studentId: clean(p.studentId).replace(/\s/g, ''),
    email: normEmail_(p.email), phone: clean(p.phone).replace(/[^\d+]/g, ''), hint: cut_(clean(p.hint), 300),
  };
  if (out.nameTh.length < 3 || out.nameTh.length > 100) throw new UserError('name', 'กรุณากรอกชื่อ-นามสกุล');
  const programs = programs_(cfg).map(x => x.name);
  if (programs.length && programs.indexOf(out.program) < 0) throw new UserError('program', 'กรุณาเลือกหลักสูตร');
  if (!out.cohort) throw new UserError('cohort', 'กรุณากรอกรุ่น หรือปีที่จบโดยประมาณ');
  if (out.cohort.length > 30) throw new UserError('cohort', 'ข้อมูลรุ่น/ปีที่จบยาวเกินไป');
  if (out.studentId && !/^\d{5,13}$/.test(out.studentId)) throw new UserError('student_id', 'รหัสนักศึกษาต้องเป็นตัวเลข (ถ้าจำไม่ได้ เว้นว่างไว้)');
  if (out.email && (out.email.length > 100 || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(out.email))) throw new UserError('email', 'รูปแบบอีเมลไม่ถูกต้อง (ถ้าจำไม่ได้ เว้นว่างไว้)');
  if (out.phone && !/^\+?\d{9,15}$/.test(out.phone)) throw new UserError('phone', 'รูปแบบเบอร์โทรไม่ถูกต้อง');
  if (!out.studentId && !out.email && !out.phone) throw new UserError('alumni_contact', 'กรุณากรอกอย่างน้อย 1 อย่าง: รหัสนักศึกษา อีเมล หรือเบอร์โทร');
  if (p.consent !== true) throw new UserError('consent', 'กรุณายอมรับเงื่อนไขการใช้ข้อมูลส่วนบุคคล');
  return out;
}

// ศิษย์เก่าไม่ต้องใช้อีเมลมหาวิทยาลัย/รหัส OTP: กรอกฟอร์ม → ยืนยันทันที (ALUMNI_APPROVAL = อัตโนมัติ)
// หรือรอแอดมินกดอนุมัติใน LINE (แอดมินอนุมัติ / คนที่เคยถูกเปลี่ยนเป็น "ไม่อนุมัติ")
function alumniManual_(cfg) { return /แอดมิน|admin|manual/i.test(str_(cfg.ALUMNI_APPROVAL)); }

function apiAlumniApply_(user, b) {
  const cfg = getConfig_();
  const p = validateAlumni_(b.profile || {}, cfg);
  const cache = CacheService.getScriptCache();
  const dayKey = 'alumday:' + user.userId + ':' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd');
  const count = Number(cache.get(dayKey) || 0);
  if (count >= 3) throw new UserError('limit', 'ส่งคำขอเกินจำนวนที่กำหนดในวันนี้ กรุณาลองใหม่พรุ่งนี้หรือติดต่อเจ้าหน้าที่');
  let row, auto;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const rows = readRows_('Students');
    const mine = studentByLine_(rows, user.userId);
    const s = mine ? str_(mine.status) : '';
    if (s === STATUS_REVOKED) throw new UserError('revoked', 'บัญชีนี้ถูกระงับ กรุณาติดต่อเจ้าหน้าที่ MBA');
    if (s === STATUS_OK) throw new UserError('already_student', 'บัญชีนี้ยืนยันเป็นนักศึกษาปัจจุบันแล้ว หากจบการศึกษาแล้ว กรุณาแจ้งเจ้าหน้าที่ให้เปลี่ยนสถานะเป็นศิษย์เก่า');
    if (s === STATUS_ALUMNI) return { ok: true, state: 'alumni', alumni: alumniPayload_(mine) };
    if (p.studentId && takenBy_(rows, 'student_id', p.studentId, user.userId)) throw new UserError('sid_taken', 'รหัสนักศึกษานี้ถูกใช้ยืนยันกับบัญชี LINE อื่นแล้ว กรุณาติดต่อเจ้าหน้าที่ MBA');
    const now = nowStr_();
    auto = !alumniManual_(cfg) && s !== STATUS_REJECTED;
    row = Object.assign({}, mine || {}, {
      status: auto ? STATUS_ALUMNI : STATUS_PENDING, name_th: p.nameTh, name_en: '', student_id: p.studentId, program: p.program, cohort: p.cohort,
      email: p.email, phone: p.phone, updated_at: now, line_name: user.name, line_user_id: user.userId,
      note: (auto ? 'ยืนยันศิษย์เก่าอัตโนมัติ ' : 'ขอยืนยันศิษย์เก่า ') + now + (p.hint ? ' · ข้อมูลช่วยยืนยัน: ' + p.hint : ''),
    });
    if (auto && !str_(row.verified_at)) row.verified_at = now;
    writeRow_('Students', row, mine ? mine._row : 0);
    cache.put(dayKey, String(count + 1), 24 * 60 * 60);
  } finally {
    lock.releaseLock();
  }
  log_(auto ? 'alumni_auto' : 'alumni_apply', user.userId, (p.studentId ? maskId_(p.studentId) + ' ' : '') + (p.email ? maskEmail_(p.email) : ''));
  if (auto) {
    trackApi_(user.userId, 'ยืนยันศิษย์เก่าสำเร็จ');
    try { push_(user.userId, [alumniWelcome_()]); } catch (err) { log_('push_error', user.userId, String(err).slice(0, 300)); }
    return { ok: true, state: 'alumni', alumni: alumniPayload_(row) };
  }
  trackApi_(user.userId, 'ส่งคำขอศิษย์เก่า');
  notifyAdmins_(cfg, [{ type: 'flex', altText: cut_('คำขอยืนยันศิษย์เก่า: ' + p.nameTh, 400), contents: alumniBubble_(row) }]);
  return { ok: true, state: 'pending', alumni: alumniPayload_(row) };
}

function alumniWelcome_() {
  return Object.assign(textMsg_('🎓 ยืนยันศิษย์เก่า MBA เรียบร้อยแล้ว\nคุณจะได้รับข่าวกิจกรรมรวมรุ่น สัมมนา และประกาศสำหรับศิษย์เก่าทางแชทนี้'), quick_([['ประกาศคณะฯ', 'ประกาศคณะฯ'], ['ติดต่อเรา', 'ติดต่อเรา']]));
}

function notifyAdmins_(cfg, messages) {
  const ids = list_(cfg.ADMIN_LINE_IDS);
  if (!ids.length) return;
  try { lineApi_('https://api.line.me/v2/bot/message/multicast', { to: ids.slice(0, 500), messages: messages }); }
  catch (err) { log_('push_error', '', 'notify admins: ' + String(err).slice(0, 300)); }
}

function alumniBubble_(st) {
  const rows = [['หลักสูตร', st.program], ['รุ่น/ปีที่จบ', st.cohort], ['รหัสนักศึกษา', st.student_id], ['อีเมล', st.email], ['เบอร์โทร', phone_(st.phone)], ['ชื่อ LINE', st.line_name]]
    .filter(r => str_(r[1]));
  const body = [txt_(str_(st.name_th) || '-', { weight: 'bold', size: 'lg', color: COLOR.navy })];
  rows.forEach(r => body.push(box_('baseline', [txt_(r[0], { size: 'xs', color: COLOR.gray, flex: 3 }), txt_(str_(r[1]), { size: 'sm', color: COLOR.navy, flex: 5 })], { margin: 'sm' })));
  const hint = (/ข้อมูลช่วยยืนยัน: (.*)$/.exec(str_(st.note)) || [])[1];
  if (hint) body.push(txt_('💬 ' + hint, { size: 'xs', color: COLOR.gray, margin: 'md' }));
  const uid = str_(st.line_user_id);
  return {
    type: 'bubble', size: 'mega',
    header: box_('vertical', [txt_('คำขอยืนยันศิษย์เก่า', { size: 'xs', color: COLOR.goldLight, weight: 'bold' }), txt_('ตรวจกับทะเบียนแล้วกดปุ่มด้านล่าง', { size: 'sm', color: '#FFFFFF' })], { backgroundColor: COLOR.navy, paddingAll: '14px' }),
    body: box_('vertical', body, { spacing: 'xs', paddingAll: '16px' }),
    footer: box_('horizontal', [pbBtn_('✅ อนุมัติ', 'adm:ok:' + uid, { color: COLOR.green }), pbBtn_('ไม่อนุมัติ', 'adm:no:' + uid, { style: 'secondary', color: '#E9EEF9' })], { spacing: 'sm', paddingAll: '12px' }),
  };
}

/* ======================= ผู้ดูแลสั่งงานผ่าน LINE ======================= */

function isAdmin_(uid, cfg) { return !!uid && list_((cfg || getConfig_()).ADMIN_LINE_IDS).indexOf(uid) >= 0; }

function pbBtn_(label, data, o) {
  return Object.assign({ type: 'button', style: 'primary', color: COLOR.navy, height: 'sm', action: { type: 'postback', label: cut_(label, 40), data: data, displayText: cut_(label, 300) } }, o || {});
}
function quickPb_(pairs) {
  return { quickReply: { items: pairs.map(p => ({ type: 'action', action: { type: 'postback', label: cut_(p[0], 20), data: p[1], displayText: cut_(p[0], 300) } })) } };
}

function adminName_(uid) {
  const c = CacheService.getScriptCache();
  const hit = c.get('admname:' + uid);
  if (hit) return hit;
  let name = '';
  try { const p = lineGet_('https://api.line.me/v2/bot/profile/' + encodeURIComponent(uid)); name = (p && p.displayName) || ''; } catch (err) { /* ignore */ }
  c.put('admname:' + uid, name || 'แอดมิน', 6 * 60 * 60);
  return name || 'แอดมิน';
}

// พิมพ์ "แอดมิน": ผู้ดูแล → เมนู, คนอื่น → บันทึกคำขอไว้ให้เจ้าของระบบกดเพิ่มจากเมนูชีต
function adminEntry_(ev, cfg) {
  const uid = userOf_(ev);
  if (isAdmin_(uid, cfg)) return [adminMenuMsg_()];
  const name = adminName_(uid);
  log_('admin_request', uid, name);
  const hours = str_(cfg.OFFICE_HOURS);
  return [Object.assign(textMsg_('พิมพ์เรื่องที่ต้องการสอบถามทิ้งไว้ได้เลยครับ เจ้าหน้าที่ MBA จะตอบกลับในแชทนี้' + (hours ? '\n(เวลาทำการ ' + hours + ')' : '')),
    quick_([['คำถามที่พบบ่อย', 'คำถามที่พบบ่อย'], ['ติดต่อเรา', 'ติดต่อเรา']]))];
}

function adminMenuMsg_() {
  const pending = readRows_('Students').filter(r => str_(r.status) === STATUS_PENDING).length;
  const btns = [
    pbBtn_('📢 ส่งประกาศใหม่', 'adm:new', { color: COLOR.gold }),
    pbBtn_('✅ อนุมัติศิษย์เก่า' + (pending ? ' (' + pending + ' รอ)' : ''), 'adm:pending'),
    pbBtn_('📋 ประกาศล่าสุด / ซ่อน', 'adm:list'),
    pbBtn_('📊 สถิติ 7 วัน', 'adm:stats'),
  ];
  if (prop_('DASHBOARD_ID')) btns.push(btn_('เปิด Dashboard', 'https://docs.google.com/spreadsheets/d/' + prop_('DASHBOARD_ID') + '/edit', { style: 'secondary', color: '#E9EEF9' }));
  return {
    type: 'flex', altText: 'เมนูผู้ดูแล UBS MBA',
    contents: {
      type: 'bubble', size: 'kilo',
      header: box_('vertical', [txt_('เมนูผู้ดูแล', { size: 'xs', color: COLOR.goldLight, weight: 'bold' }), txt_('UBS MBA LINE', { size: 'lg', color: '#FFFFFF', weight: 'bold' })], { backgroundColor: COLOR.navy, paddingAll: '14px' }),
      body: box_('vertical', btns, { spacing: 'sm', paddingAll: '12px' }),
    },
  };
}

function admState_(uid) { return cacheJson_(CacheService.getScriptCache(), 'adm:' + uid); }
function setAdmState_(uid, s) {
  const c = CacheService.getScriptCache();
  if (s) c.put('adm:' + uid, JSON.stringify(s), ADMIN_DRAFT_TTL); else c.remove('adm:' + uid);
}
function admExpired_(ev) { return reply_(ev.replyToken, [textMsg_('ร่างประกาศหมดเวลาแล้ว (เก็บไว้ 30 นาที) — พิมพ์ "แอดมิน" แล้วเริ่มใหม่')]); }
const ADM_CANCEL = ['ยกเลิก', 'adm:cancel'];

// ข้อความที่แอดมินพิมพ์ระหว่างร่างประกาศ (คืน false = ไม่ได้ร่างอยู่ ให้ตอบตามปกติ)
function adminText_(ev, cfg, text, tr) {
  const uid = userOf_(ev);
  const s = admState_(uid);
  if (!s) return false;
  tr.action = 'แอดมิน: ร่างประกาศ'; tr.answered = true;
  if (/^ยกเลิก$/.test(text)) { admCancel_(ev, uid, s); return true; }
  const skip = /^ข้าม$/.test(text);
  if (s.step === 'title') {
    s.title = cut_(text, 120); s.step = 'detail'; setAdmState_(uid, s);
    reply_(ev.replyToken, [Object.assign(textMsg_('2/4 พิมพ์รายละเอียด (วัน เวลา สถานที่ ลิงก์ลงทะเบียน ฯลฯ)\nไม่มีกด "ข้าม"'), quickPb_([['ข้าม', 'adm:skip'], ADM_CANCEL]))]);
  } else if (s.step === 'detail') {
    s.detail = skip ? '' : cut_(text, 1500);
    admAskMedia_(ev, uid, s);
  } else if (s.step === 'media') {
    if (skip) admAskAudience_(ev, uid, s);
    else if (!isUrl_(text)) reply_(ev.replyToken, [Object.assign(textMsg_('ส่งรูปจากอัลบั้มได้เลย หรือวางลิงก์ที่ขึ้นต้นด้วย https://\nไม่มีกด "ข้าม"'), quickPb_([['ข้าม', 'adm:skip'], ADM_CANCEL]))]);
    else { if (isImageUrl_(text)) s.image = text; else s.link = text; admAskAudience_(ev, uid, s); }
  } else {
    reply_(ev.replyToken, [Object.assign(textMsg_('กรุณากดปุ่มด้านล่าง หรือพิมพ์ "ยกเลิก"'), s.step === 'audience' ? audienceQuick_() : confirmQuick_())]);
  }
  return true;
}

// แอดมินส่งรูปเข้าแชท (ขั้นแนบรูป) → เก็บใน Drive แล้วใช้เป็นรูปประกาศเลย ไม่ต้องแปลงไฟล์
function adminImage_(ev, cfg, tr) {
  const uid = userOf_(ev);
  const s = admState_(uid);
  tr.action = 'แอดมิน: แนบรูป'; tr.answered = true;
  if (!s || s.step !== 'media') return reply_(ev.replyToken, [textMsg_('ถ้าจะส่งประกาศพร้อมรูป พิมพ์ "แอดมิน" → ส่งประกาศใหม่ แล้วส่งรูปตอนขั้นที่ 3 ครับ')]);
  try {
    const saved = saveLineImage_(ev.message.id, s.title);
    s.image = saved.url; s.imageId = saved.id;
  } catch (err) {
    log_('admin_image_error', uid, String(err).slice(0, 300));
    return reply_(ev.replyToken, [Object.assign(textMsg_('บันทึกรูปไม่สำเร็จ (' + cut_(String(err.message || err), 80) + ') — ลองส่งใหม่ หรือกด "ข้าม"'), quickPb_([['ข้าม', 'adm:skip'], ADM_CANCEL]))]);
  }
  admAskAudience_(ev, uid, s);
}

function admAskMedia_(ev, uid, s) {
  s.step = 'media'; setAdmState_(uid, s);
  reply_(ev.replyToken, [Object.assign(textMsg_('3/4 ส่งรูปโปสเตอร์ได้เลย (เลือกจากอัลบั้ม) หรือวางลิงก์ https://\nไม่มีกด "ข้าม"'), quickPb_([['ข้าม', 'adm:skip'], ADM_CANCEL]))]);
}

function audienceQuick_() {
  return quickPb_([['นักศึกษา (' + recipients_('students').length + ')', 'adm:aud:students'], ['ศิษย์เก่า (' + recipients_('alumni').length + ')', 'adm:aud:alumni'], ['ทุกคน (เพื่อนทั้งหมด)', 'adm:aud:all'], ADM_CANCEL]);
}
function confirmQuick_() { return quickPb_([['✅ ส่งเลย', 'adm:send'], ['บันทึกไว้ ไม่ส่ง', 'adm:save'], ADM_CANCEL]); }

function admAskAudience_(ev, uid, s) {
  s.step = 'audience'; setAdmState_(uid, s);
  reply_(ev.replyToken, [Object.assign(textMsg_('4/4 ส่งถึงใคร?\n• นักศึกษา = นักศึกษาปัจจุบันที่ยืนยันตัวตนแล้ว\n• ศิษย์เก่า = ศิษย์เก่าที่ยืนยันแล้ว\n• ทุกคน = เพื่อนทุกคนของ OA'), audienceQuick_())]);
}

function admDraftRow_(s) {
  return { date: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'), title: s.title, detail: s.detail || '', link: s.link || '', image: s.image || '' };
}

function admCancel_(ev, uid, s) {
  setAdmState_(uid, null);
  if (s && s.imageId) { try { DriveApp.getFileById(s.imageId).setTrashed(true); } catch (err) { /* ignore */ } }
  reply_(ev.replyToken, [textMsg_('ยกเลิกแล้ว — พิมพ์ "แอดมิน" เพื่อเปิดเมนูอีกครั้ง')]);
}

function adminPostback_(ev, cfg, data, tr) {
  const uid = userOf_(ev);
  if (!isAdmin_(uid, cfg)) { tr.action = 'แอดมิน (ไม่มีสิทธิ์)'; return; }
  const parts = data.split(':');
  const cmd = parts[1] || '', arg = parts.slice(2).join(':');
  tr.action = 'แอดมิน: ' + cmd; tr.answered = true;
  const s = admState_(uid);
  switch (cmd) {
    case 'menu': return reply_(ev.replyToken, [adminMenuMsg_()]);
    case 'new':
      setAdmState_(uid, { step: 'title' });
      return reply_(ev.replyToken, [Object.assign(textMsg_('📢 ส่งประกาศใหม่\n1/4 พิมพ์หัวข้อประกาศ เช่น "งานคืนสู่เหย้า MBA 2570"'), quickPb_([ADM_CANCEL]))]);
    case 'cancel': return admCancel_(ev, uid, s);
    case 'skip':
      if (!s) return admExpired_(ev);
      if (s.step === 'detail') { s.detail = ''; return admAskMedia_(ev, uid, s); }
      if (s.step === 'media') return admAskAudience_(ev, uid, s);
      return;
    case 'aud': {
      if (!s || (s.step !== 'audience' && s.step !== 'confirm')) return admExpired_(ev);
      if (!AUDIENCE[arg]) return;
      s.audience = arg; s.step = 'confirm'; setAdmState_(uid, s);
      const n = arg === 'all' ? 'เพื่อนทุกคนของ OA' : AUDIENCE[arg] + ' ' + recipients_(arg).length + ' คน';
      const preview = announcementMessages_(admDraftRow_(s));
      return reply_(ev.replyToken, preview.concat([Object.assign(textMsg_('☝️ ตัวอย่างประกาศ\nส่งถึง: ' + n + '\n\nกด "✅ ส่งเลย" เพื่อส่ง'), confirmQuick_())]));
    }
    case 'send': case 'save':
      if (!s || s.step !== 'confirm') return admExpired_(ev);
      return admPublish_(ev, uid, s, cmd === 'send');
    case 'pending': return reply_(ev.replyToken, pendingMsgs_());
    case 'ok': case 'no': return admDecide_(ev, uid, arg, cmd === 'ok');
    case 'list': return reply_(ev.replyToken, [adminListMsg_()]);
    case 'hide': return admHide_(ev, arg);
    case 'stats': return reply_(ev.replyToken, [adminStatsMsg_()]);
  }
}

function admPublish_(ev, uid, s, send) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return reply_(ev.replyToken, [Object.assign(textMsg_('ระบบกำลังส่งงานอื่นอยู่ กรุณากดอีกครั้ง'), confirmQuick_())]);
  const name = adminName_(uid);
  let who = '', rowIdx = 0, err = '';
  try {
    const sh = sheetOf_('Announcements');
    const sentCol = ensureHeader_(sh, 'ส่งเข้า LINE เมื่อ');
    ensureAudienceCols_(sh);
    rowIdx = firstFreeRow_(sh);
    writeRow_('Announcements', Object.assign(admDraftRow_(s), {
      show: true, sent_at: send ? '' : 'ไม่ได้ส่งเข้า LINE (บันทึกจาก LINE)', source: 'LINE: ' + name,
      aud_students: s.audience !== 'alumni', aud_alumni: s.audience !== 'students',
    }), rowIdx);
    setAdmState_(uid, null);
    if (send) {
      const row = readRows_('Announcements').filter(r => r._row === rowIdx)[0];
      try { who = deliverAnnouncement_(sh, row, sentCol, s.audience); } catch (e) { err = String(e.message || e); log_('announce_error', uid, err.slice(0, 300)); }
    }
  } finally { lock.releaseLock(); }
  log_('admin_announce', uid, cut_(s.title, 80) + (send ? ' → ' + (who || 'ไม่มีผู้รับ') : ' (บันทึกไม่ส่ง)'));
  const where = '\n(บันทึกในแท็บ Announcements แถว ' + rowIdx + ' แล้ว)';
  if (!send) return reply_(ev.replyToken, [textMsg_('บันทึกประกาศแล้ว ✅ ขึ้นในเมนู "ประกาศคณะฯ" แต่ยังไม่ได้ส่งเข้าแชท' + where)]);
  if (err) return reply_(ev.replyToken, [textMsg_('บันทึกแล้ว แต่ส่งเข้า LINE ไม่สำเร็จ: ' + cut_(err, 200) + where)]);
  if (!who) return reply_(ev.replyToken, [textMsg_('บันทึกแล้ว แต่ยังไม่มีผู้รับที่ยืนยันตัวตนในกลุ่มนี้ — ยังไม่ได้ส่ง' + where)]);
  return reply_(ev.replyToken, [textMsg_('ส่งแล้ว ✅ ถึง' + who + where)]);
}

function pendingMsgs_() {
  const rows = readRows_('Students').filter(r => str_(r.status) === STATUS_PENDING && str_(r.line_user_id));
  if (!rows.length) return [textMsg_('ไม่มีคำขอศิษย์เก่าค้างอยู่ ✅')];
  const bubbles = rows.slice(0, 10).map(alumniBubble_);
  const msgs = [{ type: 'flex', altText: 'คำขอยืนยันศิษย์เก่า ' + rows.length + ' รายการ', contents: carousel_(bubbles) }];
  if (rows.length > 10) msgs.push(textMsg_('ยังมีอีก ' + (rows.length - 10) + ' คำขอ — อนุมัติชุดนี้แล้วกดดูอีกครั้ง'));
  return msgs;
}

function admDecide_(ev, uid, targetUid, approve) {
  let st, msg;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    st = studentByLine_(readRows_('Students'), targetUid);
    if (!st) msg = 'ไม่พบคำขอนี้แล้ว';
    else if (str_(st.status) !== STATUS_PENDING) msg = 'คำขอของ ' + str_(st.name_th) + ' ดำเนินการไปแล้ว (สถานะ: ' + str_(st.status) + ')';
    else {
      const now = nowStr_();
      st.status = approve ? STATUS_ALUMNI : STATUS_REJECTED;
      if (approve && !str_(st.verified_at)) st.verified_at = now;
      st.updated_at = now;
      st.note = str_(st.note) + ' | ' + (approve ? 'อนุมัติ' : 'ไม่อนุมัติ') + 'โดย ' + adminName_(uid) + ' ' + now;
      writeRow_('Students', st, st._row);
    }
  } finally { lock.releaseLock(); }
  if (msg) return reply_(ev.replyToken, [textMsg_(msg)]);
  log_(approve ? 'alumni_approved' : 'alumni_rejected', targetUid, 'by ' + uid);
  try {
    push_(targetUid, [approve
      ? alumniWelcome_()
      : Object.assign(textMsg_('ขออภัย ยังยืนยันสถานะศิษย์เก่าจากข้อมูลที่ส่งมาไม่ได้\nกรุณาติดต่อเจ้าหน้าที่ หรือส่งคำขอใหม่พร้อมข้อมูลเพิ่มเติม (พิมพ์ "ศิษย์เก่า")'), quick_([['ติดต่อเรา', 'ติดต่อเรา'], ['ส่งคำขอใหม่', 'ศิษย์เก่า']]))]);
  } catch (err) { log_('push_error', targetUid, String(err).slice(0, 300)); }
  const left = readRows_('Students').filter(r => str_(r.status) === STATUS_PENDING).length;
  return reply_(ev.replyToken, [textMsg_((approve ? '✅ อนุมัติ ' : '❌ ไม่อนุมัติ ') + str_(st.name_th) + ' แล้ว และแจ้งผลทางแชทแล้ว' + (left ? '\nเหลือคำขออีก ' + left + ' รายการ' : ''))]);
}

function adminListMsg_() {
  const rows = readRows_('Announcements').filter(r => truthy_(r.show) && str_(r.title))
    .sort((a, b) => dateNum_(b.date) - dateNum_(a.date)).slice(0, 8);
  if (!rows.length) return textMsg_('ยังไม่มีประกาศที่แสดงอยู่');
  const items = rows.map(r => box_('horizontal', [
    box_('vertical', [txt_(str_(r.title), { size: 'sm', color: COLOR.navy, weight: 'bold', maxLines: 2 }),
      txt_([fmtDate_(r.date, 'd MMM yyyy'), AUDIENCE[audienceOf_(r)] || 'ทุกคน (ค่าเริ่มต้น)'].filter(Boolean).join(' · ') || ' ', { size: 'xxs', color: COLOR.gray })], { flex: 5 }),
    pbBtn_('ซ่อน', 'adm:hide:' + r._row + ':' + str_(r.title).slice(0, 30), { style: 'secondary', color: '#E9EEF9', flex: 2, gravity: 'center' }),
  ], { spacing: 'sm', paddingAll: '8px', backgroundColor: COLOR.bg, cornerRadius: '8px' }));
  return {
    type: 'flex', altText: 'ประกาศล่าสุด',
    contents: { type: 'bubble', size: 'mega', header: box_('vertical', [txt_('ประกาศที่แสดงอยู่ (ล่าสุด 8 รายการ)', { size: 'sm', color: '#FFFFFF', weight: 'bold' })], { backgroundColor: COLOR.navy, paddingAll: '12px' }), body: box_('vertical', items, { spacing: 'sm', paddingAll: '10px' }) },
  };
}

function admHide_(ev, arg) {
  const m = /^(\d+):(.*)$/.exec(arg);
  const r = m && readRows_('Announcements').filter(x => x._row === Number(m[1]))[0];
  if (!r || str_(r.title).slice(0, 30) !== m[2]) return reply_(ev.replyToken, [textMsg_('ประกาศนี้ถูกย้ายหรือแก้ไขแล้ว — กด "ประกาศล่าสุด" อีกครั้ง')]);
  const ash = sheetOf_('Announcements');
  ash.getRange(r._row, colOf_(ash, 'Announcements', 'show')).setValue(false);
  bumpData_();
  log_('admin_hide', userOf_(ev), cut_(str_(r.title), 80));
  return reply_(ev.replyToken, [textMsg_('ซ่อน "' + cut_(str_(r.title), 60) + '" แล้ว (ไม่ขึ้นในเมนูประกาศ) — ติ๊ก "แสดง" ในชีตเพื่อเอากลับมา')]);
}

function adminStatsMsg_() {
  const s = statsOf_(readEvents_(), 7);
  const st = readRows_('Students');
  const cnt = k => st.filter(r => str_(r.status) === k).length;
  const top = (o, n) => Object.keys(o).map(k => [k, o[k]]).sort((a, b) => b[1] - a[1]).slice(0, n);
  const asked = s.answered + s.unanswered;
  const lines = ['📊 สถิติ 7 วันล่าสุด',
    'ผู้ใช้งาน ' + Object.keys(s.users).length + ' คน · ข้อความ/การกด ' + s.msgs + ' ครั้ง',
    'บอทตอบได้ ' + (asked ? Math.round(s.answered * 100 / asked) + '%' : '-') + ' · ตอบไม่ได้ ' + s.unanswered + ' ครั้ง',
    'เพิ่มเพื่อน ' + s.follow + ' · บล็อก ' + s.unfollow, '',
    'นักศึกษาที่ยืนยันแล้ว ' + cnt(STATUS_OK) + ' · ศิษย์เก่า ' + cnt(STATUS_ALUMNI) + ' · รออนุมัติ ' + cnt(STATUS_PENDING)];
  const menus = top(s.actions, 5);
  if (menus.length) lines.push('', 'ใช้มากที่สุด:', ...menus.map((m, i) => (i + 1) + '. ' + m[0] + ' (' + m[1] + ')'));
  const un = Object.keys(s.unans).map(k => s.unans[k]).sort((a, b) => b.n - a.n).slice(0, 3);
  if (un.length) lines.push('', 'ถามแล้วบอทตอบไม่ได้:', ...un.map(u => '• ' + cut_(u.text, 60) + (u.n > 1 ? ' (' + u.n + ')' : '')));
  return textMsg_(lines.join('\n'));
}

/* ------------------------ รูปประกาศ (Drive → LINE) ------------------------ */

// ไฟล์ใน Drive ที่เปิดด้วยลิงก์ได้ → ลิงก์รูปที่ LINE แสดงได้ทันที (รูป = รูปนั้นเลย, PDF/Docs/Slides = หน้าแรก)
// ไม่เปลี่ยนสิทธิ์ไฟล์ของเจ้าหน้าที่: ถ้าไฟล์ไม่ได้เปิดลิงก์ไว้ ก็ไม่ใส่รูป (ยังกด "อ่านต่อ" ได้ตามสิทธิ์เดิม)
function driveImageUrl_(f) {
  try {
    const mime = String(f.getMimeType ? f.getMimeType() : '');
    if (!/^image\/|^application\/pdf$|^application\/vnd\.google-apps\.(document|presentation|drawing)$/.test(mime)) return '';
    const acc = f.getSharingAccess ? f.getSharingAccess() : null;
    if (acc !== DriveApp.Access.ANYONE_WITH_LINK && acc !== DriveApp.Access.ANYONE) return '';
    return 'https://lh3.googleusercontent.com/d/' + f.getId() + '=w1200';
  } catch (err) { return ''; }
}

function annImageFolder_() {
  const id = prop_('ANN_IMAGE_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (err) { /* ถูกลบ → สร้างใหม่ */ } }
  const f = DriveApp.createFolder('UBS MBA LINE – รูปประกาศที่ส่งจาก LINE (เปิดดูได้ด้วยลิงก์)');
  try { f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (err) { /* นโยบายโดเมน */ }
  PropertiesService.getScriptProperties().setProperty('ANN_IMAGE_FOLDER_ID', f.getId());
  return f;
}

function saveLineImage_(messageId, title) {
  const res = UrlFetchApp.fetch('https://api-data.line.me/v2/bot/message/' + encodeURIComponent(messageId) + '/content', {
    headers: { Authorization: 'Bearer ' + accessToken_() }, muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error('ดึงรูปจาก LINE ไม่ได้ (' + res.getResponseCode() + ')');
  const blob = res.getBlob();
  const type = String(blob.getContentType() || '').toLowerCase();
  if (!/^image\/(jpeg|png)$/.test(type)) throw new Error('รองรับเฉพาะรูป JPG/PNG');
  const bytes = blob.getBytes();
  if (bytes.length > 10 * 1024 * 1024) throw new Error('รูปใหญ่เกิน 10 MB');
  const name = cut_(String(title || 'ประกาศ').replace(/[\\/:*?"<>|]/g, ' '), 80) + ' ' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + (type === 'image/png' ? '.png' : '.jpg');
  const file = annImageFolder_().createFile(Utilities.newBlob(bytes, type, name));
  try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (err) { /* ได้สิทธิ์จากโฟลเดอร์แล้ว */ }
  return { id: file.getId(), url: 'https://lh3.googleusercontent.com/d/' + file.getId() + '=w1200' };
}

/* =================== ประวัติการใช้งาน (Events) → Dashboard =================== */

const KIND_TH = { text: 'พิมพ์/กดเมนู', postback: 'กดปุ่ม', follow: 'เพิ่มเพื่อน', unfollow: 'บล็อก', image: 'ส่งรูป', sticker: 'สติกเกอร์',
  video: 'ส่งวิดีโอ', audio: 'ส่งเสียง', file: 'ส่งไฟล์', location: 'ส่งตำแหน่ง', web: 'หน้ายืนยันตัวตน' };

// รหัสแทนผู้ใช้ (ย้อนกลับเป็น userId ไม่ได้) — นับจำนวนคนได้ แต่ไม่รู้ว่าเป็นใคร
function uidHash_(uid) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, prop_('OTP_SALT') + ':' + uid, Utilities.Charset.UTF_8)).slice(0, 12);
}

// ปิดอีเมล / เบอร์โทร / รหัสนักศึกษา / เลขยาว ๆ ในข้อความก่อนบันทึก
function maskText_(s) {
  return cut_(String(s || '').replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, '[อีเมล]').replace(/\+?\d[\d\s-]{6,}\d/g, '[ตัวเลข]'), 200);
}

function eventRow_(uid, cfg, tr) {
  const g = isAdmin_(uid, cfg) ? 'admin' : groupOf_(studentOf_(uid));
  const ans = tr.answered === true ? 'ใช่' : tr.answered === false ? 'ไม่' : '';
  return [nowStr_(), uidHash_(uid), GROUP_TH[g], KIND_TH[tr.kind] || str_(tr.kind), cut_(str_(tr.action), 200), g === 'admin' ? '' : maskText_(tr.text), ans];
}

function ensureEventsSheet_() {
  const ss = db_();
  let sh = ss.getSheetByName('Events');
  if (!sh) {
    sh = ss.insertSheet('Events');
    const head = TABLES.Events.map(p => p[1]);
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#0A1F5C').setFontColor('#FFFFFF');
    sh.setFrozenRows(1);
  }
  return sh;
}

function writeEvents_(rows) {
  if (!rows || !rows.length) return;
  try {
    const sh = ensureEventsSheet_();
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows.map(r => r.map(safeCell_)));
  } catch (err) { console.error('events', err); }
}

function trackApi_(uid, action) {
  try { writeEvents_([eventRow_(uid, getConfig_(), { kind: 'web', action: action, text: '', answered: '' })]); } catch (err) { /* ignore */ }
}

function timeStr_(v) { return v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm:ss') : String(v || ''); }

function readEvents_() {
  const sh = db_().getSheetByName('Events');
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, TABLES.Events.length).getValues();
}

function purgeEvents_() {
  const sh = db_().getSheetByName('Events');
  if (!sh || sh.getLastRow() < 2) return 0;
  const cutoff = Utilities.formatDate(new Date(Date.now() - EVENT_KEEP_DAYS * 864e5), TZ, 'yyyy-MM-dd');
  const times = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
  let k = 0;
  while (k < times.length && timeStr_(times[k][0]).slice(0, 10) < cutoff) k++;
  if (k) sh.deleteRows(2, k);
  return k;
}

function statsOf_(events, days) {
  const since = Utilities.formatDate(new Date(Date.now() - (days - 1) * 864e5), TZ, 'yyyy-MM-dd');
  const out = { users: {}, msgs: 0, answered: 0, unanswered: 0, actions: {}, faq: {}, unans: {}, groups: {}, daily: {}, follow: 0, unfollow: 0 };
  events.forEach(r => {
    const ts = timeStr_(r[0]), d = ts.slice(0, 10);
    if (!d || d < since) return;
    const uid = str_(r[1]), group = str_(r[2]), kind = str_(r[3]), action = str_(r[4]), text = str_(r[5]), ans = str_(r[6]);
    if (group === GROUP_TH.admin) return;
    const day = out.daily[d] = out.daily[d] || { users: {}, msgs: 0, answered: 0, unanswered: 0, follow: 0, unfollow: 0 };
    if (kind === KIND_TH.follow) { out.follow++; day.follow++; return; }
    if (kind === KIND_TH.unfollow) { out.unfollow++; day.unfollow++; return; }
    out.users[uid] = group; day.users[uid] = 1;
    out.msgs++; day.msgs++;
    if (ans === 'ใช่') { out.answered++; day.answered++; }
    if (ans === 'ไม่') {
      out.unanswered++; day.unanswered++;
      const key = text.toLowerCase();
      const u = out.unans[key] = out.unans[key] || { text: text, n: 0, last: '' };
      u.n++; u.last = ts.slice(0, 16);
    }
    if (action) {
      const isFaq = action.indexOf('FAQ: ') === 0;
      const a = isFaq ? 'คำถาม (FAQ)' : action;
      out.actions[a] = (out.actions[a] || 0) + 1;
      if (isFaq) out.faq[action.slice(5)] = (out.faq[action.slice(5)] || 0) + 1;
    }
  });
  Object.keys(out.users).forEach(u => { const g = out.users[u]; out.groups[g] = (out.groups[g] || 0) + 1; });
  return out;
}

/* ------------------------------ Dashboard ------------------------------ */
// ไฟล์ Dashboard (ไม่มีข้อมูลส่วนตัว แชร์ให้ผู้บริหารได้)
//  • แท็บ Dashboard = การ์ดตัวเลข + กราฟ + ตัวกรอง (ช่วงเวลา / กลุ่มผู้ใช้) — เป็นสูตรทั้งหมด เปลี่ยนตัวกรองแล้วตัวเลขเปลี่ยนทันที
//  • แท็บ รายละเอียด = คำถาม FAQ ยอดนิยม + ข้อความที่บอทตอบไม่ได้ทั้งหมด (ตามตัวกรองเดียวกัน)
//  • แท็บซ่อน d_daily / d_actions / d_unans / d_users = ตัวเลขรวมรายวัน (ไม่มี userId) เขียนใหม่ทุกชั่วโมง · calc = สูตรช่วยคำนวณ
// หน้าตาสร้างครั้งเดียว (เปลี่ยน DASH_LAYOUT เพื่อสร้างใหม่) — ทุกชั่วโมงเขียนแค่ข้อมูล + ภาพรวมตอนนี้ + เวลาอัปเดต
const DASH_LAYOUT = '15';
const DASH_PERIODS = [['7 วันล่าสุด', 7], ['30 วันล่าสุด', 30], ['90 วันล่าสุด', 90], ['1 ปีล่าสุด', 365]];
const DASH_GROUPS = ['student', 'alumni', 'pending', 'guest'];
const DASH_ALL = 'ทุกกลุ่ม';
const DASH_DATA = ['d_daily', 'd_actions', 'd_unans', 'd_users'];
const DASH_OLD_TABS = ['สรุป', 'รายวัน', 'เมนูที่ใช้', 'คำถามยอดนิยม', 'คำถามที่ตอบไม่ได้', 'กลุ่มผู้ใช้'];
const DASH = { page: '#F3F5F9', card: '#FFFFFF', line: '#E1E6EF', grid: '#EDF0F5', panel: '#EEF2F9', navy: COLOR.navy, text: '#1F2A44', muted: '#5B6B8C', soft: '#C9D3EA', font: 'Sarabun' };
const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
// ตำแหน่งในแท็บ Dashboard (คอลัมน์การ์ด B D F H J L N P R · คั่นด้วยคอลัมน์แคบ)
const DASH_CELL = { updated: 'P2', period: 'P6', group: 'P9', snapRow: 12, snapCol: 18 };

function dashboardBook_() {
  const id = prop_('DASHBOARD_ID');
  if (id) { try { return SpreadsheetApp.openById(id); } catch (err) { /* ถูกลบ → สร้างใหม่ */ } }
  const ss = SpreadsheetApp.create('UBS MBA LINE – Dashboard (ไม่มีข้อมูลส่วนตัว แชร์ให้ผู้บริหารได้)');
  const props = PropertiesService.getScriptProperties();
  props.setProperty('DASHBOARD_ID', ss.getId());
  props.setProperty('DASHBOARD_LAYOUT', '');
  return ss;
}

function thDateTime_(d) {
  const f = p => Utilities.formatDate(d, TZ, p);
  return Number(f('dd')) + ' ' + TH_MONTHS[Number(f('MM')) - 1] + ' ' + (Number(f('yyyy')) + 543) + ' ' + f('HH:mm') + ' น.';
}

// รวมประวัติ 1 ปีเป็นตัวเลขรายวัน × กลุ่ม (ไม่มี userId) + จำนวนคนไม่ซ้ำของแต่ละช่วงเวลา
function dashData_(events) {
  const day = i => Utilities.formatDate(new Date(Date.now() - i * 864e5), TZ, 'yyyy-MM-dd');
  const cut = {}, users = {};
  DASH_PERIODS.forEach(p => { cut[p[1]] = day(p[1] - 1); users[p[1]] = {}; });
  const daily = {}, acts = {}, unans = {};
  events.forEach(r => {
    const d = timeStr_(r[0]).slice(0, 10);
    if (!d || d < cut[365]) return;
    const uid = str_(r[1]), g = str_(r[2]) || GROUP_TH.guest, kind = str_(r[3]), action = str_(r[4]), text = str_(r[5]), ans = str_(r[6]);
    if (g === GROUP_TH.admin) return;
    const dk = d + '|' + g;
    const x = daily[dk] = daily[dk] || [d, g, 0, 0, 0, 0, 0];
    if (kind === KIND_TH.follow) { x[5]++; return; }
    if (kind === KIND_TH.unfollow) { x[6]++; return; }
    x[2]++;
    if (ans === 'ใช่') x[3]++;
    if (ans === 'ไม่') {
      x[4]++;
      if (text) { const k = dk + '|' + text.toLowerCase(); (unans[k] = unans[k] || [d, g, text, 0])[3]++; }
    }
    if (action) {
      const faq = action.indexOf('FAQ: ') === 0;
      const add = (type, name) => { const k = dk + '|' + type + '|' + name; (acts[k] = acts[k] || [d, g, type, name, 0])[4]++; };
      add('เมนู', faq ? 'คำถาม (FAQ)' : action);
      if (faq) add('FAQ', action.slice(5));
    }
    DASH_PERIODS.forEach(p => {
      if (d < cut[p[1]]) return;
      const u = users[p[1]];
      (u[g] = u[g] || {})[uid] = 1;
      (u[DASH_ALL] = u[DASH_ALL] || {})[uid] = 1;
    });
  });
  const rows = o => Object.keys(o).sort().map(k => { const r = o[k].slice(); r[0] = Utilities.parseDate(r[0], TZ, 'yyyy-MM-dd'); return r; });
  const u = [];
  DASH_PERIODS.forEach(p => [DASH_ALL].concat(DASH_GROUPS.map(g => GROUP_TH[g])).forEach(g => u.push([p[1], g, Object.keys(users[p[1]][g] || {}).length])));
  return { daily: rows(daily), acts: rows(acts), unans: rows(unans), users: u };
}

function writeData_(ss, name, head, rows) {
  const sh = ss.getSheetByName(name) || ss.insertSheet(name);
  const all = [head].concat(rows.map(r => r.map(safeCell_)));
  if (sh.getMaxRows() < all.length + 1) sh.insertRowsAfter(sh.getMaxRows(), all.length + 1 - sh.getMaxRows());
  sh.clearContents();
  sh.getRange(1, 1, all.length, head.length).setValues(all);
  return sh;
}

/** ทริกเกอร์รายชั่วโมง + เมนู: เขียนตัวเลขลงไฟล์ Dashboard (ไม่มีชื่อ/ข้อมูลติดต่อ) แล้วลบประวัติเกิน 1 ปี */
function refreshDashboard() {
  try { syncLineAudiences(); } catch (err) { log_('audience_error', '', String(err).slice(0, 300)); }
  // ทริกเกอร์รายชั่วโมงกับเมนูอาจทำงานพร้อมกัน → ให้ทีละรอบ (ไม่ใช้ script lock เพราะจะทำให้บอทตอบช้า)
  const cache = CacheService.getScriptCache();
  if (cache.get('dash_busy')) return prop_('DASHBOARD_ID') ? 'https://docs.google.com/spreadsheets/d/' + prop_('DASHBOARD_ID') + '/edit' : '';
  cache.put('dash_busy', '1', 300);
  try { return refreshDashboardNow_(); } finally { cache.remove('dash_busy'); }
}

function refreshDashboardNow_() {
  purgeEvents_();
  const ss = dashboardBook_();
  try { if (ss.getSpreadsheetTimeZone() !== TZ) ss.setSpreadsheetTimeZone(TZ); } catch (err) { /* ignore */ }
  const data = dashData_(readEvents_());
  writeData_(ss, 'd_daily', ['วันที่', 'กลุ่ม', 'การใช้งาน', 'ตอบได้', 'ตอบไม่ได้', 'เพิ่มเพื่อน', 'บล็อก'], data.daily);
  writeData_(ss, 'd_actions', ['วันที่', 'กลุ่ม', 'ประเภท', 'หัวข้อ', 'ครั้ง'], data.acts);
  writeData_(ss, 'd_unans', ['วันที่', 'กลุ่ม', 'ข้อความ', 'ครั้ง'], data.unans);
  writeData_(ss, 'd_users', ['ช่วง (วัน)', 'กลุ่ม', 'คน'], data.users);
  ensureDashboardLayout_(ss);
  const st = readRows_('Students');
  const cnt = k => st.filter(r => str_(r.status) === k).length;
  let friends = '–', blocks = '–';
  try {
    const y = Utilities.formatDate(new Date(Date.now() - 864e5), TZ, 'yyyyMMdd');
    const f = lineGet_('https://api.line.me/v2/bot/insight/followers?date=' + y);
    if (f && f.status === 'ready') { friends = f.followers; blocks = f.blocks; }
  } catch (err) { /* ไม่มีสิทธิ์ insight ก็ข้าม */ }
  const dash = ss.getSheetByName('Dashboard');
  [friends, blocks, cnt(STATUS_OK), cnt(STATUS_ALUMNI)].forEach((v, i) => dash.getRange(DASH_CELL.snapRow + i, DASH_CELL.snapCol).setValue(v));
  dash.getRange(DASH_CELL.updated).setValue('อัปเดต ' + thDateTime_(new Date()));
  ss.getSheetByName('calc').getRange('B1').setValue(Utilities.parseDate(Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'), TZ, 'yyyy-MM-dd'));
  return ss.getUrl();
}

// สร้างหน้าตา Dashboard (ครั้งแรก / เมื่อเปลี่ยน DASH_LAYOUT) — ลบแท็บแบบเดิมทิ้ง
function ensureDashboardLayout_(ss) {
  const key = ss.getId() + ':' + DASH_LAYOUT;
  if (prop_('DASHBOARD_LAYOUT') === key && ss.getSheetByName('Dashboard') && ss.getSheetByName('calc')) return false;
  try {
    buildDashboardLayout_(ss);
  } catch (err) {
    // ลบแท็บที่มีกราฟแล้วสร้างแท็บใหม่ทันที Sheets มัก timeout ในรอบแรก → รอแล้วสร้างใหม่ทั้งชุดอีกครั้ง
    log_('dashboard_retry', '', String(err).slice(0, 200));
    Utilities.sleep(3000);
    buildDashboardLayout_(ss);
  }
  PropertiesService.getScriptProperties().setProperty('DASHBOARD_LAYOUT', key);
  return true;
}

function buildDashboardLayout_(ss) {
  // Sheets ลบแท็บที่มองเห็นแท็บสุดท้ายไม่ได้ → ใส่แท็บชั่วคราวไว้ระหว่างสร้างใหม่
  const tmp = ss.getSheetByName('_building') || ss.insertSheet('_building');
  DASH_OLD_TABS.concat(['Dashboard', 'รายละเอียด', 'calc']).forEach(n => { const sh = ss.getSheetByName(n); if (sh) ss.deleteSheet(sh); });
  SpreadsheetApp.flush();
  // สร้างทุกแท็บก่อนใส่สูตร (สูตรที่อ้างแท็บที่ยังไม่มีจะค้างเป็น #REF!)
  const calc = ss.insertSheet('calc'), dash = ss.insertSheet('Dashboard'), detail = ss.insertSheet('รายละเอียด');
  buildDashCalc_(calc);
  buildDashboard_(dash);
  buildDashDetail_(detail);
  ss.getSheets().forEach(sh => { if (/^(Sheet1|ชีต1|แผ่น1)$/.test(sh.getName())) ss.deleteSheet(sh); });
  ss.deleteSheet(tmp);
  DASH_DATA.concat(['calc']).forEach(n => { try { ss.getSheetByName(n).hideSheet(); } catch (err) { /* ignore */ } });
  try { ss.setActiveSheet(dash); ss.moveActiveSheet(1); } catch (err) { /* ignore */ }
}

// สูตรกลาง: ตัวกรอง → ช่วงวันที่ / เงื่อนไขกลุ่ม + ข้อมูลของกราฟ
function buildDashCalc_(c) {
  const sw = DASH_PERIODS.map(p => '"' + p[0] + '",' + p[1]).join(',');
  const mon = 'CHOOSE(MONTH(x),' + TH_MONTHS.map(m => '"' + m + '"').join(',') + ')';
  const rows = [
    ['วันที่ข้อมูล', ''],
    ['ช่วงเวลา', '=Dashboard!' + DASH_CELL.period],
    ['จำนวนวัน', '=IFERROR(SWITCH(B2,' + sw + '),30)'],
    ['วันเริ่ม', '=B1-B3+1'],
    ['กลุ่ม', '=IF(Dashboard!' + DASH_CELL.group + '="","' + DASH_ALL + '",Dashboard!' + DASH_CELL.group + ')'],
    ['เงื่อนไข SUMIFS', '=IF(B5="' + DASH_ALL + '","*",B5)'],
    ['เงื่อนไข QUERY', '=IF(B5="' + DASH_ALL + '",""," and B = \'"&B5&"\'")'],
    ['วันเริ่ม QUERY', '="date \'"&YEAR(B4)&"-"&TEXT(MONTH(B4),"00")&"-"&TEXT(DAY(B4),"00")&"\'"'],
    ['ป้ายชื่อ', '=B2&IF(B5="' + DASH_ALL + '",""," · "&B5)'],
  ];
  c.getRange(1, 1, rows.length, 2).setValues(rows.map(r => [r[0], '']));
  rows.forEach((r, i) => { if (r[1]) c.getRange(i + 1, 2).setFormula(r[1]); });
  c.getRange('B1').setNumberFormat('yyyy-mm-dd');
  // กราฟการใช้งาน: ≤30 วัน = รายวัน · 90 วัน = รายสัปดาห์ (13) · 1 ปี = รายเดือน (12)
  c.getRange('D1:E1').setValues([['ช่วง', 'การใช้งาน (ครั้ง)']]);
  c.getRange('D2').setFormula('=LET(days,$B$3,asof,$B$1,n,IF(days<=30,days,IF(days<=90,13,12)),step,IF(days<=30,1,7),' +
    'b,MAP(SEQUENCE(n,1,1-n,1),LAMBDA(i,IF(days<=90,asof+step*i-(step-1),EDATE(DATE(YEAR(asof),MONTH(asof),1),i)))),' +
    // ป้ายสั้นพอให้วางแนวนอนได้: 7 วัน "25 ธ.ค." · 30 วัน "25" · 90 วัน (รายสัปดาห์) "25/12" · 1 ปี "ธ.ค."
    'lab,MAP(b,LAMBDA(x,IF(days<=7,DAY(x)&" "&' + mon + ',IF(days<=30,DAY(x)&"",IF(days<=90,DAY(x)&"/"&MONTH(x),' + mon + '))))),' +
    'v,MAP(b,LAMBDA(x,SUMIFS(d_daily!$C:$C,d_daily!$A:$A,">="&x,d_daily!$A:$A,"<"&IF(days<=30,x+1,IF(days<=90,x+7,EDATE(x,1))),d_daily!$B:$B,$B$6))),' +
    'HSTACK(lab,v))');
  // โดนัท: ผู้ใช้ตามกลุ่ม (ตามช่วงเวลา ไม่ขึ้นกับตัวกรองกลุ่ม)
  c.getRange('G1:H1').setValues([['กลุ่ม', 'คน']]);
  DASH_GROUPS.forEach((g, i) => {
    c.getRange(i + 2, 7).setValue(GROUP_TH[g]);
    c.getRange(i + 2, 8).setFormula('=SUMIFS(d_users!$C:$C,d_users!$A:$A,$B$3,d_users!$B:$B,G' + (i + 2) + ')');
  });
  // เมนูยอดนิยม 8 อันดับ + ข้อความที่ตอบไม่ได้ 10 อันดับ
  c.getRange('J1').setFormula('=IFERROR(QUERY(d_actions!$A:$E,"select D, sum(E) where C = \'เมนู\' and A >= "&$B$8&$B$7&" group by D order by sum(E) desc limit 8 label D \'หัวข้อ\', sum(E) \'ครั้ง\'",1),{"หัวข้อ","ครั้ง"})');
  c.getRange('M1').setFormula('=IFERROR(QUERY(d_unans!$A:$D,"select C, sum(D) where A >= "&$B$8&$B$7&" group by C order by sum(D) desc limit 10 label C \'\', sum(D) \'\'",1),"")');
}

function buildDashboard_(sh) {
  const W = [20, 118, 12, 118, 12, 118, 12, 118, 12, 118, 12, 118, 12, 118, 12, 118, 12, 118, 20];
  const H = [16, 40, 22, 14, 24, 40, 24, 20, 34].concat(new Array(12).fill(21), [12, 16, 34, 24], new Array(10).fill(24), [12, 24, 16]);
  try { if (sh.getMaxColumns() > W.length) sh.deleteColumns(W.length + 1, sh.getMaxColumns() - W.length); } catch (err) { /* ignore */ }
  try { if (sh.getMaxRows() > H.length) sh.deleteRows(H.length + 1, sh.getMaxRows() - H.length); } catch (err) { /* ignore */ }
  W.forEach((w, i) => sh.setColumnWidth(i + 1, w));
  H.forEach((h, i) => sh.setRowHeightsForced(i + 1, 1, h));
  sh.setHiddenGridlines(true);
  sh.getRange(1, 1, H.length, W.length).setBackground(DASH.page).setFontFamily(DASH.font).setFontSize(10).setFontColor(DASH.text)
    .setVerticalAlignment('middle').setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);
  const R = a1 => sh.getRange(a1);
  const card = (a1, bg) => R(a1).setBackground(bg || DASH.card).setBorder(true, true, true, true, null, null, DASH.line, SpreadsheetApp.BorderStyle.SOLID);
  const daily = col => 'SUMIFS(d_daily!$' + col + ':$' + col + ',d_daily!$A:$A,">="&calc!$B$4,d_daily!$B:$B,calc!$B$6)';

  // หัวเรื่อง
  R('B2:N2').merge().setValue('UBS MBA LINE · Dashboard การใช้งาน').setFontSize(18).setFontWeight('bold').setFontColor(DASH.navy);
  R('B3:N3').merge().setValue('สถิติการใช้งานบอท LINE ของหลักสูตร MBA · ไม่มีข้อมูลส่วนตัว').setFontSize(10).setFontColor(DASH.muted);
  R('P2:R2').merge().setHorizontalAlignment('right').setFontSize(9).setFontColor(DASH.muted);
  R('P3:R3').merge().setValue('อัปเดตเองทุกชั่วโมง').setHorizontalAlignment('right').setFontSize(9).setFontColor(DASH.muted);

  // การ์ดตัวเลข (ผู้ใช้งาน = จุดเด่น)
  const kpis = [
    ['B', 'D', 'ผู้ใช้งาน', '=IFERROR(SUMIFS(d_users!$C:$C,d_users!$A:$A,calc!$B$3,d_users!$B:$B,calc!$B$5),0)', '="คน · "&calc!$B$9', '#,##0'],
    ['F', 'F', 'การใช้งาน', '=' + daily('C'), 'ครั้ง', '#,##0'],
    ['H', 'H', 'บอทตอบได้', '=LET(a,' + daily('D') + ',u,' + daily('E') + ',IF(a+u=0,"–",a/(a+u)))', 'ของคำถามและเมนู', '0%'],
    ['J', 'J', 'ตอบไม่ได้', '=' + daily('E'), 'ข้อความ', '#,##0'],
    ['L', 'L', 'เพิ่มเพื่อนใหม่', '=' + daily('F'), 'คน', '#,##0'],
    ['N', 'N', 'บล็อก', '=' + daily('G'), 'คน', '#,##0'],
  ];
  kpis.forEach((k, i) => {
    const hero = i === 0, bg = hero ? DASH.navy : DASH.card;
    card(k[0] + '5:' + k[1] + '7', bg);
    R(k[0] + '5:' + k[1] + '5').merge().setValue(k[2]).setFontSize(10).setFontWeight('bold').setFontColor(hero ? DASH.soft : DASH.muted).setVerticalAlignment('bottom');
    R(k[0] + '6:' + k[1] + '6').merge().setFormula(k[3]).setNumberFormat(k[5]).setFontSize(hero ? 24 : 20).setFontWeight('bold').setFontColor(hero ? '#FFFFFF' : DASH.navy).setHorizontalAlignment('left');
    const sub = R(k[0] + '7:' + k[1] + '7').merge().setFontSize(9).setFontColor(hero ? DASH.soft : DASH.muted).setVerticalAlignment('top');
    if (k[4].charAt(0) === '=') sub.setFormula(k[4]); else sub.setValue(k[4]);
  });

  // การ์ดกราฟ + ตาราง
  const title = (a1, f) => R(a1).merge().setFormula(f).setFontSize(11).setFontWeight('bold').setFontColor(DASH.navy);
  card('B9:H22'); title('B9:H9', '="การใช้งานบอท · "&calc!$B$9');
  card('J9:N22'); title('J9:N9', '="ผู้ใช้แยกตามกลุ่ม · "&calc!$B$2');
  card('B24:H36'); title('B24:H24', '="ข้อความที่บอทตอบไม่ได้ · "&calc!$B$9');
  card('J24:N36'); title('J24:N24', '="เมนูที่ใช้มากที่สุด · "&calc!$B$9');
  R('B25:F25').merge().setValue('ข้อความ (ใช้เพิ่มคำถามใน FAQ)').setFontSize(9).setFontWeight('bold').setFontColor(DASH.muted);
  R('H25').setValue('ครั้ง').setFontSize(9).setFontWeight('bold').setFontColor(DASH.muted).setHorizontalAlignment('right');
  for (let i = 0; i < 10; i++) {
    const r = 26 + i;
    R('B' + (r - 1) + ':H' + (r - 1)).setBorder(null, null, true, null, null, null, DASH.line, SpreadsheetApp.BorderStyle.SOLID);
    R('B' + r + ':F' + r).merge().setFormula(i === 0 ? '=IF(calc!M1="","ยังไม่มีข้อความที่บอทตอบไม่ได้ในช่วงนี้",calc!M1)' : '=IF(calc!M' + (i + 1) + '="","",calc!M' + (i + 1) + ')');
    R('H' + r).setFormula('=IF(calc!N' + (i + 1) + '="","",calc!N' + (i + 1) + ')').setHorizontalAlignment('right').setFontWeight('bold').setFontColor(DASH.navy);
  }
  // เมนูยอดนิยม: ตาราง + แท่งในเซลล์ (SPARKLINE) — กราฟแท่งแนวนอนของ Sheets ตั้งสี/ป้ายค่าจากโค้ดไม่ได้
  R('J25').setValue('เมนู').setFontSize(9).setFontWeight('bold').setFontColor(DASH.muted);
  R('N25').setValue('ครั้ง').setFontSize(9).setFontWeight('bold').setFontColor(DASH.muted).setHorizontalAlignment('right');
  for (let i = 0; i < 8; i++) {
    const r = 26 + i, c = i + 2; // calc!J2:K9 = 8 อันดับ
    R('J' + (r - 1) + ':N' + (r - 1)).setBorder(null, null, true, null, null, null, DASH.line, SpreadsheetApp.BorderStyle.SOLID);
    R('J' + r).setFormula(i === 0 ? '=IF(calc!J2="","ยังไม่มีการใช้เมนูในช่วงนี้",calc!J2)' : '=IF(calc!J' + c + '="","",calc!J' + c + ')');
    R('K' + r + ':M' + r).merge().setFormula('=IF(N(calc!K' + c + ')=0,"",SPARKLINE(calc!K' + c + ',{"charttype","bar";"max",MAX(calc!$K$2:$K$9);"color1","' + DASH.navy + '"}))');
    R('N' + r).setFormula('=IF(calc!K' + c + '="","",calc!K' + c + ')').setHorizontalAlignment('right').setFontWeight('bold').setFontColor(DASH.navy);
  }
  R('B37:N37').merge().setValue('ดูคำถาม FAQ ยอดนิยม และข้อความที่บอทตอบไม่ได้ทั้งหมด ได้ในแท็บ "รายละเอียด"').setFontSize(9).setFontColor(DASH.muted);

  // แผงขวา: ตัวกรอง + ภาพรวมตอนนี้
  card('P5:R36', DASH.panel);
  const dv = list => SpreadsheetApp.newDataValidation().requireValueInList(list, true).setAllowInvalid(false).build();
  const pick = (labelA1, a1, label, list, value) => {
    R(labelA1).merge().setValue(label).setFontSize(9).setFontWeight('bold').setFontColor(DASH.muted).setVerticalAlignment('bottom');
    R(a1).merge().setValue(value).setDataValidation(dv(list)).setBackground(DASH.card).setFontSize(11).setFontWeight('bold').setFontColor(DASH.navy)
      .setBorder(true, true, true, true, null, null, '#B9C3D8', SpreadsheetApp.BorderStyle.SOLID);
  };
  pick('P5:R5', 'P6:R6', 'ช่วงเวลา', DASH_PERIODS.map(p => p[0]), '30 วันล่าสุด');
  pick('P8:R8', 'P9:R9', 'กลุ่มผู้ใช้', [DASH_ALL].concat(DASH_GROUPS.map(g => GROUP_TH[g])), DASH_ALL);
  R('P11:R11').merge().setValue('ภาพรวมตอนนี้').setFontSize(10).setFontWeight('bold').setFontColor(DASH.navy);
  // ไม่มี "ศิษย์เก่ารออนุมัติ": ศิษย์เก่ายืนยันอัตโนมัติ เลยเป็น 0 แทบตลอด และผู้ดูแลเห็นจำนวนรอบนปุ่มอนุมัติในเมนูแอดมินของ LINE อยู่แล้ว
  ['เพื่อนใน LINE OA', 'บล็อกสะสม', 'นักศึกษายืนยันแล้ว', 'ศิษย์เก่ายืนยันแล้ว'].forEach((t, i) => {
    const r = DASH_CELL.snapRow + i;
    R('P' + r + ':Q' + r).merge().setValue(t).setFontColor(DASH.text);
    sh.getRange(r, DASH_CELL.snapCol).setHorizontalAlignment('right').setFontWeight('bold').setFontColor(DASH.navy).setNumberFormat('#,##0');
  });
  R('P18:R22').merge().setValue('ไม่มีชื่อ เบอร์ หรืออีเมลของผู้ใช้ · ข้อความถูกปิดตัวเลขและอีเมลอัตโนมัติ · ไม่นับการใช้งานของแอดมิน\n\nเปลี่ยนตัวกรองได้เฉพาะคนที่มีสิทธิ์แก้ไขไฟล์นี้')
    .setFontSize(9).setFontColor(DASH.muted).setVerticalAlignment('top').setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP);

  // กราฟ (พื้นขาวกลืนกับการ์ด)
  const calc = sh.getParent().getSheetByName('calc');
  // หมายเหตุ: อย่าใส่ option chartArea — Sheets จะวาดกราฟไม่ขึ้นเลย
  const base = chartBase_;
  sh.insertChart(base(sh.newChart().asColumnChart().addRange(calc.getRange('D1:E32')).setPosition(10, 2, 4, 0), 500, 250)
    .setOption('colors', [DASH.navy]).setOption('bar', { groupWidth: '62%' })
    .setOption('vAxis', { minValue: 0, format: '#,##0', gridlines: { color: DASH.grid }, baselineColor: DASH.line, textStyle: { color: DASH.muted, fontSize: 10 } })
    .setOption('hAxis', { textStyle: { color: DASH.muted, fontSize: 10 } }).build());
  sh.insertChart(base(sh.newChart().asPieChart().addRange(calc.getRange('G1:H5')).setPosition(10, 10, 4, 0), 370, 250)
    .setOption('pieHole', 0.55).setOption('colors', [DASH.navy, '#946C12', '#5B6B8C', '#1A3FA8'])
    .setOption('pieSliceText', 'value').setOption('pieSliceTextStyle', { color: '#FFFFFF', fontSize: 11 }).setOption('pieSliceBorderColor', DASH.card)
    .setOption('legend', { position: 'right', alignment: 'center', textStyle: { color: DASH.text, fontSize: 10 } }).build());
  // กันแก้สูตรพลาด (แค่เตือน) — ช่องตัวกรองแก้ได้ปกติ
  try { sh.protect().setDescription('Dashboard สร้างอัตโนมัติ').setWarningOnly(true).setUnprotectedRanges([R(DASH_CELL.period + ':R6'), R(DASH_CELL.group + ':R9')]); } catch (err) { /* ignore */ }
  chartBorders_(sh);
}

function chartBase_(b, w, h) {
  return b.setNumHeaders(1).setOption('width', w).setOption('height', h).setOption('backgroundColor', DASH.card)
    .setOption('titleTextStyle', { color: DASH.navy }).setOption('legend', { position: 'none' });
}


const rgb_ = hex => ({ red: parseInt(hex.slice(1, 3), 16) / 255, green: parseInt(hex.slice(3, 5), 16) / 255, blue: parseInt(hex.slice(5, 7), 16) / 255 });

// เรียก Sheets API ตรง ๆ (ใช้ token ของสคริปต์) — ต้องเปิด "บริการ → Google Sheets API" ในโปรเจกต์ = เปิด API ให้โปรเจกต์
function sheetsBatch_(id, requests) {
  const res = UrlFetchApp.fetch('https://sheets.googleapis.com/v4/spreadsheets/' + id + ':batchUpdate', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: JSON.stringify({ requests: requests }),
  });
  if (res.getResponseCode() >= 300) throw new Error('Sheets API ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
}


// Sheets ใส่ขอบเทาให้กราฟที่ Apps Script สร้าง และ setOption เปลี่ยนไม่ได้ → ทำขอบเป็นสีการ์ดผ่าน Sheets API
// (ถ้าไม่ได้เปิดบริการ Google Sheets API ก็แค่มีขอบเทา)
function chartBorders_(sh) {
  if (typeof Sheets === 'undefined') return false;
  try {
    SpreadsheetApp.flush();
    const requests = sh.getCharts().map(c => ({ updateEmbeddedObjectBorder: { objectId: c.getChartId(), border: { colorStyle: { rgbColor: rgb_(DASH.card) } }, fields: 'colorStyle' } }));
    if (requests.length) sheetsBatch_(sh.getParent().getId(), requests);
    return requests.length > 0;
  } catch (err) {
    log_('dashboard_border', '', String(err).slice(0, 200));
    return false;
  }
}

function buildDashDetail_(sh) {
  [320, 70, 24, 380, 70, 80].forEach((w, i) => sh.setColumnWidth(i + 1, w));
  sh.setHiddenGridlines(true);
  sh.getRange(1, 1, 200, 6).setFontFamily(DASH.font).setFontSize(10).setFontColor(DASH.text).setVerticalAlignment('middle');
  sh.getRange('A1').setFormula('="รายละเอียด · "&calc!$B$9&"  (เปลี่ยนตัวกรองที่แท็บ Dashboard)"');
  sh.getRange('A1').setFontSize(14).setFontWeight('bold').setFontColor(DASH.navy);
  sh.getRange('A3').setValue('คำถามใน FAQ ที่ถูกถาม').setFontWeight('bold').setFontColor(DASH.navy);
  sh.getRange('D3').setValue('ข้อความที่บอทตอบไม่ได้ (ใช้เพิ่มคำถามใน FAQ)').setFontWeight('bold').setFontColor(DASH.navy);
  sh.getRange('A4').setFormula('=IFERROR(QUERY(d_actions!$A:$E,"select D, sum(E) where C = \'FAQ\' and A >= "&calc!$B$8&calc!$B$7&" group by D order by sum(E) desc label D \'คำถาม\', sum(E) \'ครั้ง\'",1),"ยังไม่มีข้อมูลในช่วงนี้")');
  sh.getRange('D4').setFormula('=IFERROR(QUERY(d_unans!$A:$D,"select C, sum(D), max(A) where A >= "&calc!$B$8&calc!$B$7&" group by C order by sum(D) desc label C \'ข้อความ\', sum(D) \'ครั้ง\', max(A) \'ล่าสุด\' format max(A) \'d/m\'",1),"ยังไม่มีข้อมูลในช่วงนี้")');
  sh.getRange('A4:B4').setBackground(DASH.panel).setFontWeight('bold').setFontColor(DASH.muted);
  sh.getRange('D4:F4').setBackground(DASH.panel).setFontWeight('bold').setFontColor(DASH.muted);
  sh.setFrozenRows(4);
}

function enableDashboardTrigger_() {
  if (ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'refreshDashboard')) return;
  ScriptApp.newTrigger('refreshDashboard').timeBased().everyHours(1).create();
}

function openDashboard() {
  const url = refreshDashboard();
  enableDashboardTrigger_();
  const msg = 'อัปเดต Dashboard แล้ว ✅ (อัปเดตเองทุกชั่วโมง)\n' + url + '\n\nไฟล์นี้ไม่มีข้อมูลส่วนตัว แชร์แบบ "ผู้มีสิทธิ์อ่าน" ให้ผู้บริหาร/ลูกค้าได้';
  try { SpreadsheetApp.getUi().alert(msg); } catch (err) { /* run from editor/trigger */ }
  return msg;
}

/* ------------------------- อัปเกรด + ผู้ดูแล LINE ------------------------- */

function studentValidation_(sh) {
  if (!sh) return;
  sh.getRange('B2:B').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).build());
}

// ช่องติ๊กผู้รับ 2 ช่อง วางก่อน "แสดง" (เลือกผู้รับก่อนติ๊กแสดง = ส่ง) + ย้ายค่าจากคอลัมน์ "ส่งถึง" แบบเดิมแล้วลบทิ้ง
const AUD_NOTE = 'เลือกผู้รับก่อนติ๊ก "แสดง" (ติ๊กแสดง = ส่งเข้า LINE ทันที)\n• ติ๊ก "ส่งนักศึกษาปัจจุบัน" อย่างเดียว = นักศึกษาที่ยืนยันตัวตนแล้ว\n• ติ๊ก "ส่งศิษย์เก่า" อย่างเดียว = ศิษย์เก่าที่ยืนยันแล้ว\n• ติ๊กทั้ง 2 ช่อง = เพื่อนทุกคนของ OA\n• ไม่ติ๊กเลย = ตามค่าเริ่มต้น AUTO_ANNOUNCE_TO (ปกติคือทุกคน)';
function ensureAudienceCols_(sh) {
  if (!sh) return false;
  const head = () => sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].map(h => String(h).trim());
  const L = { st: 'ส่งนักศึกษาปัจจุบัน', al: 'ส่งศิษย์เก่า', show: 'แสดง', legacy: 'ส่งถึง' };
  let h = head();
  if (h.indexOf(L.st) >= 0 && h.indexOf(L.al) >= 0) return false;
  const at = (h.indexOf(L.show) + 1) || (TABLES.Announcements.findIndex(p => p[0] === 'show') + 1);
  sh.insertColumnsBefore(at, 2);
  sh.getRange(1, at, 1, 2).setValues([[L.st, L.al]]).setFontWeight('bold').setBackground('#0A1F5C').setFontColor('#FFFFFF');
  sh.getRange(1, at).setNote(AUD_NOTE); sh.getRange(1, at + 1).setNote(AUD_NOTE);
  sh.getRange(2, at, 300, 2).insertCheckboxes();
  sh.setColumnWidth(at, 150); sh.setColumnWidth(at + 1, 110);
  h = head();
  const lc = h.indexOf(L.legacy) + 1;
  if (lc) {
    const n = sh.getLastRow() - 1;
    if (n > 0) {
      const vals = sh.getRange(2, lc, n, 1).getValues().map(r => String(r[0] || ''));
      const out = vals.map(v => {
        const a = audienceOf_({ audience: v });
        return [a === 'students' || a === 'all', a === 'alumni' || a === 'all'];
      });
      sh.getRange(2, at, n, 2).setValues(out);
    }
    sh.deleteColumn(lc);
  }
  bumpData_();
  return true;
}

function setConfigValue_(key, value) {
  const sh = sheetOf_('Config');
  const row = readRows_('Config').filter(r => str_(r.key) === key)[0];
  if (row) sh.getRange(row._row, 2).setValue(value);
  else { const d = CONFIG_DEFAULTS.filter(r => r[0] === key)[0] || [key, '', '']; sh.appendRow([key, value, d[2]]); }
  bumpData_();
}

/** เมนูชีต: เพิ่มผู้ดูแล LINE จากคนที่พิมพ์ "แอดมิน" ในแชทล่าสุด */
function addLineAdmin() {
  const ui = SpreadsheetApp.getUi();
  const cur = list_(getConfig_().ADMIN_LINE_IDS);
  const seen = {};
  const reqs = readRows_('Log').reverse().filter(r => {
    const u = str_(r.user);
    if (str_(r.type) !== 'admin_request' || !u || seen[u] || cur.indexOf(u) >= 0) return false;
    return (seen[u] = true);
  }).slice(0, 9);
  if (!reqs.length) return ui.alert('ยังไม่มีคำขอ\n\nให้เจ้าหน้าที่พิมพ์คำว่า แอดมิน ในแชท LINE ของ OA ก่อน แล้วกดเมนูนี้อีกครั้ง' + (cur.length ? '\n\nผู้ดูแลตอนนี้ ' + cur.length + ' คน (แก้/ลบได้ที่แท็บ Config → ADMIN_LINE_IDS)' : ''));
  const ans = ui.prompt('เพิ่มผู้ดูแล LINE', 'คนที่พิมพ์ "แอดมิน" ล่าสุด:\n' + reqs.map((r, i) => (i + 1) + ') ' + (str_(r.detail) || '(ไม่ทราบชื่อ)') + ' — ' + str_(r.time)).join('\n') +
    '\n\nพิมพ์หมายเลขที่จะเพิ่มเป็นผู้ดูแล (ส่งประกาศถึงทุกคน + เห็นข้อมูลคำขอศิษย์เก่าได้)', ui.ButtonSet.OK_CANCEL);
  if (ans.getSelectedButton() !== ui.Button.OK) return;
  const pick = reqs[parseInt(ans.getResponseText(), 10) - 1];
  if (!pick) return ui.alert('หมายเลขไม่ถูกต้อง');
  setConfigValue_('ADMIN_LINE_IDS', cur.concat([str_(pick.user)]).join(','));
  log_('admin_added', str_(pick.user), str_(pick.detail));
  try { push_(str_(pick.user), [textMsg_('✅ คุณเป็นผู้ดูแล UBS MBA LINE แล้ว\nพิมพ์ "แอดมิน" เพื่อเปิดเมนู: ส่งประกาศ / อนุมัติศิษย์เก่า / ดูสถิติ')]); } catch (err) { /* ignore */ }
  ui.alert('เพิ่ม "' + (str_(pick.detail) || 'ผู้ดูแล') + '" เป็นผู้ดูแลแล้ว ✅');
}

/** เมนูชีต: อัปเกรดระบบที่ติดตั้งไปแล้ว (กดครั้งเดียว กดซ้ำได้ไม่เสียหาย) */
function upgradeAlumniDashboard() {
  MEMO_ = {};
  const done = [];
  if (!readRows_('Config').some(r => str_(r.key) === 'ADMIN_LINE_IDS')) { setConfigValue_('ADMIN_LINE_IDS', ''); done.push('เพิ่มค่า ADMIN_LINE_IDS ในแท็บ Config'); }
  if (ensureSettingRow_('ALUMNI_APPROVAL')) done.push('ศิษย์เก่ายืนยันอัตโนมัติ — เปลี่ยนเป็น "แอดมินอนุมัติ" ได้ที่ ALUMNI_APPROVAL ในแท็บ Settings ของไฟล์เนื้อหา');
  const consent = readRows_('Config').filter(r => str_(r.key) === 'CONSENT_TEXT')[0];
  if (consent && str_(consent.value) === LEGACY_CONSENT) {
    setConfigValue_('CONSENT_TEXT', CONFIG_DEFAULTS.filter(r => r[0] === 'CONSENT_TEXT')[0][1]);
    done.push('ข้อความยินยอม PDPA: เพิ่มศิษย์เก่า + การบันทึกประวัติการใช้งานแชท (เก็บไม่เกิน 1 ปี)');
  }
  studentValidation_(db_().getSheetByName('Students'));
  done.push('แท็บ Students: สถานะเพิ่ม ' + [STATUS_ALUMNI, STATUS_PENDING, STATUS_REJECTED].join(' / '));
  if (ensureAudienceCols_(sheetOf_('Announcements'))) done.push('แท็บ Announcements: ช่องติ๊ก "ส่งนักศึกษาปัจจุบัน" / "ส่งศิษย์เก่า" (ก่อนช่อง "แสดง")');
  ensureEventsSheet_();
  done.push('แท็บ Events: ประวัติการใช้งานแบบไม่ระบุตัวตน');
  const url = refreshDashboard();
  enableDashboardTrigger_();
  done.push('Dashboard (อัปเดตเองทุกชั่วโมง): ' + url);
  bumpData_();
  log_('upgrade', '', 'alumni+dashboard');
  const msg = 'อัปเกรดเรียบร้อย ✅\n\n• ' + done.join('\n• ') + '\n\nขั้นต่อไป: ให้เจ้าหน้าที่พิมพ์ "แอดมิน" ในแชท LINE แล้วกดเมนู 👤 เพิ่มผู้ดูแล LINE';
  try { SpreadsheetApp.getUi().alert(msg); } catch (err) { /* editor */ }
  return msg;
}

// เพิ่มแถวค่าตั้งค่าที่ยังไม่มี (ค่าที่เจ้าหน้าที่แก้ได้ → แท็บ Settings ของไฟล์เนื้อหา)
function ensureSettingRow_(key) {
  const d = CONFIG_DEFAULTS.filter(r => r[0] === key)[0];
  if (!d) return false;
  const table = isSplit_() && CONTENT_KEYS.indexOf(key) >= 0 ? 'Settings' : 'Config';
  if (readRows_(table).some(r => str_(r.key) === key)) return false;
  sheetOf_(table).appendRow(d.slice());
  bumpData_();
  return true;
}

/* ========== กลุ่มเป้าหมายในแอป LINE OA (เลือกผู้รับตอนสร้างบรอดแคสต์ในแอป/เว็บ LINE OA) ========== */
// บอทอัปโหลด LINE userId ของคนที่ยืนยันแล้วเป็นกลุ่มเป้าหมายแบบ "อัปโหลด ID ผู้ใช้" (ไม่มีขั้นต่ำ 50 คน) — ทำทุกชั่วโมงพร้อม Dashboard
// • คนใหม่: เพิ่มเข้ากลุ่มเดิมทันที
// • มีคนต้องออก (เช่น นักศึกษา → ศิษย์เก่า): LINE ลบคนออกจากกลุ่มไม่ได้ → สร้างกลุ่มใหม่แทนตอนตี 1–5
//   (ไม่ลบกลุ่มระหว่างวัน เผื่อเจ้าหน้าที่ตั้งเวลาบรอดแคสต์ไว้) หรือทันทีเมื่อกดเมนูเอง
// • กลุ่มแบบอัปโหลดหมดอายุ 180 วัน → สร้างใหม่เมื่ออายุเกิน 150 วัน
// รายชื่อที่อัปโหลดแล้วเก็บในแท็บซ่อน LineAudience ของไฟล์หลัก (ไฟล์ PDPA)
const LINE_AUD = { students: 'UBS MBA · นักศึกษาปัจจุบัน (ยืนยันแล้ว)', alumni: 'UBS MBA · ศิษย์เก่า (ยืนยันแล้ว)' };
const LINE_AUD_API = 'https://api.line.me/v2/bot/audienceGroup';
const LINE_AUD_RENEW_DAYS = 150;
const LINE_AUD_CHUNK = 10000;

function audSheet_() {
  const ss = db_();
  let sh = ss.getSheetByName('LineAudience');
  if (!sh) {
    sh = ss.insertSheet('LineAudience');
    sh.getRange(1, 1, 1, 2).setValues([['กลุ่ม', 'LINE userId ที่อัปโหลดแล้ว']]).setFontWeight('bold');
    sh.setFrozenRows(1);
    try { sh.hideSheet(); } catch (err) { /* ซ่อนไม่ได้ก็ใช้ได้ */ }
  }
  return sh;
}

function createLineAudience_(g, ids) {
  const note = 'อัปเดตอัตโนมัติ ' + nowStr_();
  const res = lineApi_(LINE_AUD_API + '/upload', { description: LINE_AUD[g], uploadDescription: note, audiences: ids.slice(0, LINE_AUD_CHUNK).map(id => ({ id: id })) });
  for (let i = LINE_AUD_CHUNK; i < ids.length; i += LINE_AUD_CHUNK) {
    lineApi_(LINE_AUD_API + '/upload', { audienceGroupId: res.audienceGroupId, uploadDescription: note, audiences: ids.slice(i, i + LINE_AUD_CHUNK).map(id => ({ id: id })) }, 'put');
  }
  return { id: res.audienceGroupId, created: Number(res.created) || Math.floor(Date.now() / 1000) };
}

// hour: ใส่ได้เพื่อทดสอบ (ปกติใช้เวลาปัจจุบัน)
function syncLineAudiences(force, hour) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return [];
  const out = [];
  try {
    let state = {};
    try { state = JSON.parse(prop_('LINE_AUDIENCES') || '{}'); } catch (err) { state = {}; }
    const sh = audSheet_();
    const up = {};
    Object.keys(LINE_AUD).forEach(g => { up[g] = {}; });
    sh.getDataRange().getValues().slice(1).forEach(r => { const g = str_(r[0]), u = str_(r[1]); if (up[g] && u) up[g][u] = true; });
    const h = hour == null ? Number(Utilities.formatDate(new Date(), TZ, 'HH')) : hour;
    const night = h >= 1 && h <= 5;
    let changed = false;
    Object.keys(LINE_AUD).forEach(g => {
      const cur = recipients_(g).filter((u, i, a) => /^U\w+$/.test(u) && a.indexOf(u) === i);
      let a = state[g];
      const removed = Object.keys(up[g]).some(u => cur.indexOf(u) < 0);
      const old = a && (Date.now() / 1000 - Number(a.created || 0)) > LINE_AUD_RENEW_DAYS * 86400;
      if (!cur.length) { out.push(AUDIENCE[g] + ': ยังไม่มีคนยืนยัน (ยังไม่สร้างกลุ่ม)'); return; }
      const add = cur.filter(u => !up[g][u]);
      if (a && !((removed || old) && (force || night))) {
        try {
          for (let i = 0; i < add.length; i += LINE_AUD_CHUNK) {
            lineApi_(LINE_AUD_API + '/upload', { audienceGroupId: a.id, uploadDescription: 'เพิ่มอัตโนมัติ ' + nowStr_(), audiences: add.slice(i, i + LINE_AUD_CHUNK).map(id => ({ id: id })) }, 'put');
          }
          add.forEach(u => { up[g][u] = true; });
          if (add.length) changed = true;
          out.push(AUDIENCE[g] + ': ' + cur.length + ' คน' + (add.length ? ' (เพิ่ม ' + add.length + ')' : '') + (removed ? ' — มีคนต้องออก จะสร้างกลุ่มใหม่คืนนี้' : ''));
          return;
        } catch (err) {
          log_('audience_error', '', 'add ' + g + ': ' + String(err).slice(0, 300)); // กลุ่มถูกลบ/หมดอายุ → สร้างใหม่
          a = null;
        }
      }
      const made = createLineAudience_(g, cur);
      if (a && a.id) { try { lineApi_(LINE_AUD_API + '/' + a.id, undefined, 'delete'); } catch (err) { log_('audience_error', '', 'delete ' + a.id + ': ' + String(err).slice(0, 200)); } }
      state[g] = made;
      up[g] = {};
      cur.forEach(u => { up[g][u] = true; });
      changed = true;
      log_('audience_sync', '', LINE_AUD[g] + ' → ' + cur.length + ' คน (กลุ่มใหม่ ' + made.id + ')');
      out.push(AUDIENCE[g] + ': ' + cur.length + ' คน (สร้างกลุ่มใหม่)');
    });
    if (changed) {
      const rows = [['กลุ่ม', 'LINE userId ที่อัปโหลดแล้ว']];
      Object.keys(up).forEach(g => Object.keys(up[g]).forEach(u => rows.push([g, u])));
      sh.clearContents();
      sh.getRange(1, 1, rows.length, 2).setValues(rows);
      PropertiesService.getScriptProperties().setProperty('LINE_AUDIENCES', JSON.stringify(state));
    }
  } finally { lock.releaseLock(); }
  return out;
}

/** เมนูชีต: อัปเดตกลุ่มเป้าหมายในแอป LINE OA ทันที */
function syncLineAudiencesNow() {
  const out = syncLineAudiences(true);
  const msg = 'อัปเดตกลุ่มเป้าหมายแล้ว ✅\n' + out.join('\n') +
    '\n\nในแอป/เว็บ LINE OA: สร้างบรอดแคสต์ → ผู้รับ "ระบุ" → กลุ่มเป้าหมาย → เลือก\n• ' + LINE_AUD.students + '\n• ' + LINE_AUD.alumni +
    '\n(ระบบอัปเดตกลุ่มเองทุกชั่วโมง)';
  try { SpreadsheetApp.getUi().alert(msg); } catch (err) { /* editor */ }
  return msg;
}
