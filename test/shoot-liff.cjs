const path=require('path');
const { chromium } = require('/Users/paphawich/Documents/vibe/node_modules/.pnpm/playwright@1.62.1/node_modules/playwright');
(async()=>{
  const b=await chromium.launch({channel:'chrome',headless:true,args:['--use-mock-keychain','--password-store=basic']});
  const p=await b.newPage({viewport:{width:390,height:844},deviceScaleFactor:2});
  const errs=[]; p.on('pageerror',e=>errs.push(e.message));
  const base='file://'+path.resolve(__dirname,'../liff/index.html');
  await p.goto(base+'?mock=1',{waitUntil:'networkidle'}); await p.waitForTimeout(700);
  await p.screenshot({path:'/tmp/claude-501/liff-form.png',fullPage:true});
  // fill + submit → otp → verify
  await p.fill('#nameTh','สมหญิง ใจดี'); await p.fill('#studentId','6612345678'); await p.fill('#email','x@gmail.com');
  await p.setInputFiles('#photo', '/Users/paphawich/Documents/UBS-MBA-LINE/liff/assets/ubs-logo.png'); await p.waitForTimeout(300);
  await p.check('#consent'); await p.click('#btnSend'); await p.waitForTimeout(200);
  console.log('gmail err:', await p.textContent('#formErr'));
  await p.fill('#email','somying.j@ubu.ac.th'); await p.click('#btnSend'); await p.waitForTimeout(700);
  await p.screenshot({path:'/tmp/claude-501/liff-otp.png'});
  await p.fill('#otp','123456'); await p.waitForTimeout(900);
  await p.screenshot({path:'/tmp/claude-501/liff-card.png',fullPage:true});
  console.log('errors:', errs);
  await b.close();
})();
