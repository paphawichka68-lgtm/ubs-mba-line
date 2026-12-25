/* UBS MBA – LIFF: ยืนยันตัวตนนักศึกษาด้วยอีเมล @ubu.ac.th + บัตรนักศึกษา / ศิษย์เก่ากรอกฟอร์ม (ยืนยันอัตโนมัติ หรือรอแอดมินอนุมัติตามค่า ALUMNI_APPROVAL) */
(function () {
  const CFG = window.APP_CONFIG || {};
  const params = new URLSearchParams(location.search);
  const MOCK = params.has('mock');
  const $ = id => document.getElementById(id);

  let idToken = '';
  let status = null;     // response of 'status'
  let pending = null;    // { email, profile, photo } waiting for OTP
  let photoData = '';    // resized photo (data URL)
  let resendTimer = null;

  /* ---------------- helpers ---------------- */
  function show(view) {
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + view));
    window.scrollTo(0, 0);
  }
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2600);
  }
  function busy(btn, on) { btn.disabled = on; btn.classList.toggle('busy', on); }
  let msgAction = null;
  function message(icon, title, text, action) {
    const ic = $('msgIcon');
    ic.textContent = icon || '!';
    ic.className = 'msg-icon' + (icon === '✓' ? ' ok' : icon === '⏳' ? ' wait' : '');
    $('msgTitle').textContent = title; $('msgText').textContent = text || '';
    msgAction = action ? action.run : null;
    $('btnMsgAction').classList.toggle('hide', !action);
    if (action) $('btnMsgAction').textContent = action.label;
    show('msg');
  }
  function fail(title, text) { message('!', title, text); }
  // เปิดจากลิงก์ "ศิษย์เก่า" (…?as=alumni) → ไปฟอร์มศิษย์เก่าเลย
  function wantsAlumni() {
    const q = new URLSearchParams(location.search);
    if (q.get('as') === 'alumni') return true;
    const st = q.get('liff.state') || '';
    return /(^|[?&])as=alumni(&|$)/.test(decodeURIComponent(st));
  }
  function close() { if (!MOCK && window.liff && liff.isInClient()) liff.closeWindow(); else history.back(); }

  async function api(action, data) {
    if (MOCK) return mockApi(action, data || {});
    const res = await fetch(CFG.API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // simple request → no CORS preflight for Apps Script
      body: JSON.stringify(Object.assign({ action: action, idToken: idToken }, data || {})),
    });
    const j = await res.json();
    if (!j.ok) { const e = new Error(j.message || 'เกิดข้อผิดพลาด กรุณาลองใหม่'); e.code = j.error; throw e; }
    return j;
  }

  /* ---------------- boot ---------------- */
  async function boot() {
    try {
      if (!MOCK) {
        if (!CFG.LIFF_ID || /YOUR_/.test(CFG.LIFF_ID)) throw new Error('ยังไม่ได้ตั้งค่า LIFF_ID ใน config.js');
        await liff.init({ liffId: CFG.LIFF_ID });
        if (!liff.isLoggedIn()) { liff.login({ redirectUri: location.href }); return; }
        idToken = liff.getIDToken();
      }
      status = await api('status', { lite: true }); // ไม่รวมรูป → เร็วขึ้น รูปโหลดตามมาทีหลัง
      render();
    } catch (e) {
      if (e.code === 'auth' && !MOCK && window.liff) { try { liff.logout(); } catch (x) { /* ignore */ } }
      fail('เปิดหน้าไม่สำเร็จ', e.message);
    }
  }

  function alumniLine(a) {
    return [a && a.nameTh, a && a.program, a && a.cohort].filter(Boolean).join(' · ');
  }
  function render() {
    if (status.state === 'verified') { showCard(status.card, false); loadPhoto(status.card); return; }
    if (status.state === 'revoked') return fail('บัตรถูกระงับ', 'บัญชีนี้ถูกระงับการใช้งาน กรุณาติดต่อเจ้าหน้าที่หลักสูตร MBA');
    if (status.state === 'alumni') return message('✓', 'ยืนยันศิษย์เก่าแล้ว', alumniLine(status.alumni) + '\nข่าวกิจกรรมรวมรุ่นและสัมมนาจะส่งมาทางแชท LINE');
    if (status.state === 'pending') return message('⏳', 'ส่งคำขอแล้ว รอเจ้าหน้าที่ตรวจสอบ', alumniLine(status.alumni) + '\nระบบจะแจ้งผลทางแชท LINE (ปิดหน้านี้ได้เลย)',
      { label: 'แก้ไขข้อมูลคำขอ', run: () => openAlumni(status.alumni) });
    if (status.state === 'rejected') return message('!', 'ยังยืนยันศิษย์เก่าไม่ได้', 'ข้อมูลที่ส่งมายังตรวจสอบไม่ได้ ลองส่งใหม่พร้อมข้อมูลช่วยยืนยันเพิ่มเติม หรือติดต่อเจ้าหน้าที่',
      { label: 'ส่งคำขอใหม่', run: () => openAlumni(null) });
    if (wantsAlumni()) return openAlumni(null);
    fillForm(null);
    show('form');
  }

  /* ---------------- photo (โหลดแยก + จำไว้ในเครื่อง) ---------------- */
  const PHOTO_KEY = 'ubsphoto:';
  const isPhoto = v => /^data:image\/(jpeg|png);base64,/.test(String(v || ''));
  function rememberPhoto(id, src) {
    try {
      Object.keys(localStorage).filter(k => k.indexOf(PHOTO_KEY) === 0 && k !== PHOTO_KEY + id).forEach(k => localStorage.removeItem(k));
      if (id && isPhoto(src)) localStorage.setItem(PHOTO_KEY + id, src);
    } catch (e) { /* เครื่องไม่ให้เก็บ */ }
  }
  function setPhoto(src) {
    if (!isPhoto(src)) return;
    if (status && status.card) status.card.photo = src;
    $('cPhoto').src = src;
  }
  async function loadPhoto(card) {
    if (!card || !card.photoId || isPhoto(card.photo)) return;
    let src = '';
    try { src = localStorage.getItem(PHOTO_KEY + card.photoId) || ''; } catch (e) { /* ignore */ }
    if (isPhoto(src)) return setPhoto(src);
    try { const r = await api('photo'); setPhoto(r.photo); rememberPhoto(r.photoId, r.photo); } catch (e) { /* ใช้โลโก้แทน */ }
  }

  /* ---------------- form ---------------- */
  function fillForm(card) {
    const domains = status.domains && status.domains.length ? status.domains : ['ubu.ac.th'];
    document.querySelectorAll('.dom').forEach(el => { el.textContent = '@' + domains.join(' / @'); });
    $('email').placeholder = 'name@' + domains[0];
    const sel = $('program');
    sel.textContent = '';
    [''].concat(status.programs || []).forEach(p => {
      const o = document.createElement('option'); o.value = p; o.textContent = p || '— เลือกหลักสูตร —'; sel.appendChild(o);
    });
    if ((status.programs || []).length === 1) sel.value = status.programs[0];
    $('consentText').textContent = status.consent || 'ยินยอมให้เก็บและใช้ข้อมูลเพื่อยืนยันตัวตน';
    $('btnCancelEdit').classList.toggle('hide', !card);
    if (card) {
      $('nameTh').value = card.nameTh; $('nameEn').value = card.nameEn; $('studentId').value = card.studentId;
      $('cohort').value = card.cohort; $('program').value = card.program; $('email').value = card.email; $('phone').value = card.phone;
      if (card.photo) { photoData = ''; setPreview(card.photo); }
    }
  }

  function setPreview(src) {
    if (!/^data:image\/(jpeg|png);base64,/.test(String(src))) return;
    const img = document.createElement('img'); img.alt = ''; img.src = src;
    $('phPreview').replaceChildren(img);
  }

  $('photo').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try { photoData = await resizePhoto(f); setPreview(photoData); $('formErr').textContent = ''; }
    catch (err) { $('formErr').textContent = 'อ่านรูปไม่ได้ กรุณาเลือกรูปใหม่'; }
  });

  // crop to 4:5 portrait, 600x750 JPEG
  function resizePhoto(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const W = 600, H = 750, r = W / H;
        let sw = img.naturalWidth, sh = img.naturalHeight, sx = 0, sy = 0;
        if (sw / sh > r) { sx = (sw - sh * r) / 2; sw = sh * r; } else { sy = (sh - sw / r) / 2.6; sh = sw / r; }
        const c = document.createElement('canvas'); c.width = W; c.height = H;
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
        g.drawImage(img, sx, Math.max(0, sy), sw, sh, 0, 0, W, H);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = reject;
      img.src = url;
    });
  }

  function readForm() {
    const p = {
      nameTh: $('nameTh').value.trim(), nameEn: $('nameEn').value.trim(), studentId: $('studentId').value.replace(/\s/g, ''),
      cohort: $('cohort').value.trim(), program: $('program').value, phone: $('phone').value.trim(), consent: $('consent').checked,
    };
    const email = $('email').value.trim().toLowerCase();
    const domains = status.domains || ['ubu.ac.th'];
    const dom = email.split('@')[1] || '';
    const hasPhoto = !!photoData || (status.card && (status.card.photo || status.card.photoId));
    let err = '';
    if (!hasPhoto) err = 'กรุณาแนบรูปถ่าย';
    else if (p.nameTh.length < 3) err = 'กรุณากรอกชื่อ-นามสกุล';
    else if (!/^\d{6,13}$/.test(p.studentId)) err = 'กรุณากรอกรหัสนักศึกษาเป็นตัวเลข';
    else if (!p.program) err = 'กรุณาเลือกหลักสูตร';
    else if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+$/.test(email) || domains.indexOf(dom) < 0) err = 'ต้องใช้อีเมลที่ลงท้ายด้วย @' + domains.join(' หรือ @') + ' เท่านั้น';
    else if (!p.consent) err = 'กรุณาติ๊กยอมรับเงื่อนไขการใช้ข้อมูล';
    return { err: err, email: email, profile: p };
  }

  $('f').addEventListener('submit', async e => {
    e.preventDefault();
    const r = readForm();
    $('formErr').textContent = r.err;
    if (r.err) return;
    const btn = $('btnSend'); busy(btn, true);
    try {
      const out = await api('requestOtp', { email: r.email });
      pending = { email: out.email, profile: r.profile, photo: photoData };
      $('otpEmail').textContent = out.email; $('otp').value = ''; $('otpErr').textContent = '';
      startResend(out.cooldown || 60);
      show('otp'); setTimeout(() => $('otp').focus(), 250);
    } catch (err) {
      $('formErr').textContent = err.message;
    } finally { busy(btn, false); }
  });

  $('btnCancelEdit').addEventListener('click', () => showCard(status.card, false));

  /* ---------------- OTP ---------------- */
  function startResend(sec) {
    const b = $('btnResend'); clearInterval(resendTimer);
    let left = sec; b.disabled = true; b.textContent = 'ส่งรหัสอีกครั้ง (' + left + ')';
    resendTimer = setInterval(() => {
      left--; if (left > 0) { b.textContent = 'ส่งรหัสอีกครั้ง (' + left + ')'; return; }
      clearInterval(resendTimer); b.disabled = false; b.textContent = 'ส่งรหัสอีกครั้ง';
    }, 1000);
  }

  $('otp').addEventListener('input', e => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
    if (e.target.value.length === 6) $('btnVerify').click();
  });

  $('btnVerify').addEventListener('click', async () => {
    const code = $('otp').value;
    if (code.length !== 6) { $('otpErr').textContent = 'กรุณากรอกรหัส 6 หลัก'; return; }
    const btn = $('btnVerify'); busy(btn, true); $('otpErr').textContent = '';
    try {
      const out = await api('verifyOtp', { email: pending.email, code: code, profile: pending.profile, photo: pending.photo || '', lite: true });
      const prevPhoto = status.card && status.card.photo;
      out.card.photo = pending.photo || prevPhoto || '';
      if (pending.photo) rememberPhoto(out.card.photoId, pending.photo);
      status.state = 'verified'; status.card = out.card; photoData = '';
      showCard(out.card, true);
      loadPhoto(out.card);
    } catch (err) {
      $('otpErr').textContent = err.message;
      if (/expired|locked|email/.test(err.code || '')) $('btnResend').disabled = false;
    } finally { busy(btn, false); }
  });

  $('btnResend').addEventListener('click', async () => {
    const b = $('btnResend'); b.disabled = true;
    try { await api('requestOtp', { email: pending.email }); toast('ส่งรหัสใหม่แล้ว'); startResend(60); }
    catch (err) { $('otpErr').textContent = err.message; b.disabled = false; }
  });
  $('btnBack').addEventListener('click', () => show('form'));

  /* ---------------- alumni ---------------- */
  function openAlumni(a) {
    const sel = $('aProgram');
    sel.textContent = '';
    [''].concat(status.programs || []).forEach(p => {
      const o = document.createElement('option'); o.value = p; o.textContent = p || '— เลือกหลักสูตร —'; sel.appendChild(o);
    });
    $('aConsentText').textContent = status.consent || 'ยินยอมให้เก็บและใช้ข้อมูลเพื่อยืนยันตัวตน';
    if (a) { $('aName').value = a.nameTh || ''; sel.value = a.program || ''; $('aCohort').value = a.cohort || ''; }
    $('aErr').textContent = '';
    show('alumni');
  }

  document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => {
    if (b.classList.contains('on')) return;
    if (b.dataset.go === 'alumni') openAlumni(null);
    else { fillForm(status.card || null); show('form'); }
  }));

  $('fa').addEventListener('submit', async e => {
    e.preventDefault();
    const p = {
      nameTh: $('aName').value.trim(), program: $('aProgram').value, cohort: $('aCohort').value.trim(),
      studentId: $('aStudentId').value.replace(/\s/g, ''), phone: $('aPhone').value.trim(), email: $('aEmail').value.trim().toLowerCase(),
      hint: $('aHint').value.trim(), consent: $('aConsent').checked,
    };
    let err = '';
    if (p.nameTh.length < 3) err = 'กรุณากรอกชื่อ-นามสกุล';
    else if (!p.program) err = 'กรุณาเลือกหลักสูตรที่จบ';
    else if (!p.cohort) err = 'กรุณากรอกรุ่น หรือปีที่จบโดยประมาณ';
    else if (!p.studentId && !p.phone && !p.email) err = 'กรุณากรอกอย่างน้อย 1 อย่าง: รหัสนักศึกษา เบอร์โทร หรืออีเมล';
    else if (p.studentId && !/^\d{5,13}$/.test(p.studentId)) err = 'รหัสนักศึกษาต้องเป็นตัวเลข (ถ้าจำไม่ได้ เว้นว่างไว้)';
    else if (p.email && !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(p.email)) err = 'รูปแบบอีเมลไม่ถูกต้อง';
    else if (!p.consent) err = 'กรุณาติ๊กยอมรับเงื่อนไขการใช้ข้อมูล';
    $('aErr').textContent = err;
    if (err) return;
    const btn = $('btnAlumni'); busy(btn, true);
    try {
      const out = await api('alumniApply', { profile: p });
      status.state = out.state; status.alumni = out.alumni;
      render();
    } catch (er) {
      $('aErr').textContent = er.message;
    } finally { busy(btn, false); }
  });
  $('btnMsgAction').addEventListener('click', () => { if (msgAction) msgAction(); });

  /* ---------------- card ---------------- */
  function showCard(c, fresh) {
    $('okBanner').classList.toggle('hide', !fresh);
    $('cPhoto').src = /^data:image\/(jpeg|png);base64,/.test(c.photo || '') ? c.photo : 'assets/ubs-logo.png';
    $('cName').textContent = c.nameTh;
    $('cNameEn').textContent = c.nameEn || '';
    $('cSid').textContent = c.studentId;
    $('cProg').textContent = c.program;
    $('cChip').textContent = c.programCode || 'MBA';
    $('cCohort').textContent = c.cohort;
    $('cCohortRow').classList.toggle('hide', !c.cohort);
    $('cNo').textContent = 'เลขบัตร ' + c.cardNo;
    $('cMeta').textContent = c.email + ' · ยืนยันเมื่อ ' + (c.verifiedAt || '').slice(0, 16);
    show('card');
  }

  $('btnSendCard').addEventListener('click', async () => {
    const b = $('btnSendCard'); busy(b, true);
    try { await api('sendCard'); toast('ส่งบัตรเข้าแชทแล้ว'); } catch (err) { toast(err.message); } finally { busy(b, false); }
  });
  $('btnEdit').addEventListener('click', () => { fillForm(status.card); $('consent').checked = false; show('form'); });
  $('btnClose').addEventListener('click', close);
  $('btnMsgClose').addEventListener('click', close);

  /* ---------------- mock (เปิด index.html?mock=1 เพื่อดูหน้าตาโดยไม่ต้องต่อ LINE) ---------------- */
  function mockApi(action, d) {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const base = { ok: true, domains: ['ubu.ac.th'], programs: ['MBA ภาคปกติ', 'MBA โลจิสติกส์'], consent: 'ข้าพเจ้ายินยอมให้คณะบริหารศาสตร์ มหาวิทยาลัยอุบลราชธานี เก็บและใช้ข้อมูลชื่อ รหัสนักศึกษา อีเมล เบอร์โทร รูปถ่าย และบัญชี LINE ของข้าพเจ้า เพื่อยืนยันตัวตนและให้บริการนักศึกษาหลักสูตร MBA ผ่าน LINE Official Account เท่านั้น' };
    const sample = { cardNo: 'MBA69-0001', nameTh: 'สมหญิง ใจดี', nameEn: 'Somying Jaidee', studentId: '6612345678', program: 'MBA โลจิสติกส์', programCode: 'MBA LOGISTICS', cohort: '25', email: 'somying.j@ubu.ac.th', phone: '0812345678', verifiedAt: '2026-12-02 15:04:00', photo: '' };
    return wait(400).then(() => {
      const alum = { nameTh: 'สมชาย ใจดี', program: 'MBA ภาคปกติ', cohort: 'จบปี 2560' };
      const mk = params.get('mock');
      if (action === 'status') return Object.assign(base, mk === 'verified' ? { state: 'verified', card: sample } : /^(alumni|pending|rejected)$/.test(mk) ? { state: mk, alumni: alum } : { state: 'new' });
      if (action === 'alumniApply') return { ok: true, state: 'alumni', alumni: { nameTh: d.profile.nameTh, program: d.profile.program, cohort: d.profile.cohort } };
      if (action === 'requestOtp') return { ok: true, email: d.email, cooldown: 60 };
      if (action === 'verifyOtp') {
        if (d.code !== '123456') { const e = new Error('รหัสไม่ถูกต้อง (กรอกได้อีก 4 ครั้ง)'); e.code = 'otp_wrong'; throw e; }
        return { ok: true, state: 'verified', card: Object.assign({}, sample, d.profile, { email: d.email, photo: d.photo, programCode: /โลจิส/.test(d.profile.program) ? 'MBA LOGISTICS' : 'MBA' }) };
      }
      if (action === 'photo') return { ok: true, photoId: 'mockphoto', photo: '' };
      return { ok: true };
    });
  }

  boot();
})();
