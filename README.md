# UBS MBA – LINE OA (MBA UBU Official, @489wqtrc)

## ของจริงที่สร้างแล้ว
- Google Sheet "UBS MBA LINE – ฐานข้อมูล" + Apps Script "UBS MBA LINE Bot" (ผูกกับชีต) อยู่ในบัญชี Google ของมหาวิทยาลัยผู้ดูแล (ลิงก์ชีตไม่ใส่ไว้ในที่เก็บโค้ดสาธารณะนี้)
- Web app (Execute as me, Anyone): URL อยู่ใน `liff/config.js`
- GitHub Pages: https://paphawichka68-lgtm.github.io/ubs-mba-line/ (deploy อัตโนมัติเมื่อ push `liff/`)

## อะไรอยู่ที่ไหน

| ส่วน | อยู่ที่ | หน้าที่ |
|---|---|---|
| ริชเมนู 6 ช่อง | LINE OA Manager → ริชเมนู "เมนูหลัก UBS MBA" (ตั้งแล้ว 2026-12-02) | ทุกช่องส่ง "ข้อความ" ให้แชทบอทตอบ |
| แชทบอท + API ยืนยันตัวตน | Google Apps Script (`gas/Code.gs`) ผูกกับ Google Sheet | ตอบเมนู/FAQ, ส่ง OTP ไปอีเมล @ubu.ac.th, บันทึกข้อมูล, ส่งบัตรเข้าแชท |
| ฐานข้อมูล | Google Sheet แท็บ Students / FAQ / Announcements / Contacts / Config / Log | เจ้าหน้าที่แก้ FAQ ลิงก์ เบอร์ติดต่อ ได้เองในชีต |
| รูปถ่ายนักศึกษา | Google Drive โฟลเดอร์ "รูปถ่ายนักศึกษา (ห้ามแชร์)" | ไม่เปิดสาธารณะ (PDPA) |
| หน้าเว็บยืนยันตัวตน + บัตร | `liff/` โฮสต์แบบ static (GitHub Pages) เปิดผ่าน LIFF | ฟอร์ม → OTP → บัตรนักศึกษา |
| ตารางเรียน | Canva (Public view link) → แท็บ **Programs** คอลัมน์ลิงก์ตารางเรียน แยก MBA ภาคปกติ / MBA โลจิสติกส์ (Config `SCHEDULE_URL` = สำรอง) | นักศึกษาที่ยืนยันแล้วได้ตารางของหลักสูตรตัวเอง |
| คำร้อง/เอกสาร | Google Drive โฟลเดอร์ → Config `DOCUMENTS_URL` | |
| ติดต่อเรา | Config `OFFICE_*` + แท็บ Contacts (ชื่อ, เบอร์, LINE ID ผู้ดูแล) | |

ข้อความที่ริชเมนูส่ง: `บัตรนักศึกษา` · `ตารางเรียน` · `ประกาศคณะฯ` · `บริการนักศึกษา` · `คำถามที่พบบ่อย` · `ติดต่อเรา`

## ขั้นตอนติดตั้ง

1. **เปิด Messaging API** (ต้องเป็นแอดมินของ OA): OA Manager → ตั้งค่า → Messaging API → เปิดใช้งาน → สร้าง/เลือก Provider "UBS MBA"
2. **LINE Developers** (developers.line.biz) ใน Provider เดียวกัน
   - Messaging API channel → ออก *Channel access token (long-lived)*
   - สร้าง *LINE Login channel* → แท็บ LIFF → Add: Size = Full, Endpoint = URL หน้า `liff/` ที่โฮสต์, Scopes = `openid` + `profile`, Add friend option = On → จด **LIFF ID** และ **Channel ID** ของ LINE Login
3. **Google Sheet + Apps Script** (ใช้บัญชี Google ของสำนักงาน MBA — อีเมล OTP จะส่งจากบัญชีนี้)
   - สร้าง Google Sheet → ส่วนขยาย → Apps Script → วาง `gas/Code.gs` → รัน `setup` (อนุญาตสิทธิ์)
   - (ไม่บังคับ) ในหน้า Apps Script: บริการ ➕ → Google Sheets API → เพิ่ม — ให้กราฟใน Dashboard ไม่มีกรอบเทา
   - Project Settings → Script properties: `CHANNEL_SECRET` + `MESSAGING_CHANNEL_ID` (สคริปต์ออกโทเคนเองอายุ 15 นาที — หรือใส่ `CHANNEL_ACCESS_TOKEN` แบบ long-lived แทน), `LOGIN_CHANNEL_ID` (= Channel ID ของ LINE Login ไม่ใช่ Messaging API), `WEBAPP_URL` (URL /exec)
   - Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone → คัดลอก URL `/exec`
4. **หน้าเว็บ** แก้ `liff/config.js` (LIFF_ID, API_URL) แล้วโฮสต์โฟลเดอร์ `liff/` (เช่น GitHub Pages)
5. **Webhook**: เมนูชีต *UBS MBA LINE → ตั้ง Webhook ให้ LINE อัตโนมัติ* (ตั้ง URL + คีย์ผ่าน API), แล้วเปิด Use webhook ใน LINE Developers (ปุ่ม Verify อาจขึ้น 302 จาก Google — ไม่เป็นไร ทดสอบโดยพิมพ์ในแชท)
   OA Manager → ตั้งค่าการตอบกลับ: เปิด Webhook, ปิดข้อความตอบกลับอัตโนมัติของ OA (กันตอบซ้ำ), แชทเปิดได้ถ้าเจ้าหน้าที่จะตอบเอง
6. กรอกแท็บ **Config** (LIFF_URL, LOGO_URL, SCHEDULE_URL, DOCUMENTS_URL, OFFICE_*), **Contacts**, ติ๊ก "แสดง" FAQ ที่เติมคำตอบแล้ว → เมนู *ตรวจการตั้งค่า* ต้องเป็น ✅

แก้โค้ดภายหลัง: Deploy → Manage deployments → Edit → Version: New version (URL เดิม)

## ความปลอดภัย / PDPA
- ยืนยันตัวตนด้วย LINE ID token (ตรวจกับ LINE ทุกครั้ง) + OTP 6 หลักทางอีเมล @ubu.ac.th (อายุ 10 นาที, ผิดได้ 5 ครั้ง, ขอใหม่ทุก 60 วิ, ไม่เกิน 8 ครั้ง/วัน, เก็บเฉพาะค่า hash)
- 1 บัญชี LINE ↔ 1 รหัสนักศึกษา ↔ 1 อีเมล; ซ้ำต้องให้เจ้าหน้าที่ตั้งสถานะ "ระงับ" ก่อน
- Webhook มีคีย์ลับใน URL (Apps Script อ่าน header ลายเซ็นไม่ได้)
- รูปถ่ายเก็บใน Drive แบบไม่แชร์ ส่งให้เฉพาะเจ้าของบัตรผ่าน API (ตรวจว่าเป็น JPEG/PNG จริง ≤ 3 MB)
- กันการฝังสูตร: ข้อความที่ผู้ใช้กรอก/ชื่อ LINE ที่ขึ้นต้นด้วย = + - @ ถูกเก็บเป็นข้อความ ไม่กลายเป็นสูตรในชีต
- อีเมลเดียวขอรหัสได้ไม่เกิน 6 ครั้ง/วัน (รวมทุกบัญชี LINE) กันการยิงอีเมลใส่คนอื่น
- เมนู "ตรวจการตั้งค่า" เตือนถ้าชีตหรือโฟลเดอร์รูปถูกแชร์แบบ "ทุกคนที่มีลิงก์"
- ใครแก้ไขชีตได้ = แก้ Apps Script และเห็นค่าลับได้ ให้สิทธิ์ผู้แก้ไขเฉพาะเจ้าหน้าที่ที่ไว้ใจ

## ทดสอบ
- `node test/gas-harness.cjs` — จำลอง Apps Script, ทดสอบ flow ทั้งหมด (366 checks)
- เปิด `liff/index.html?mock=1` (หรือ `?mock=verified`) ดูหน้าตาโดยไม่ต่อ LINE, รหัส OTP จำลอง = 123456
