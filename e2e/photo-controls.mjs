import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startServer,HALLE} from '../test/helpers.js';
import {generateTasks,berlinDate} from '../server/app.js';
const require=createRequire(process.env.PLAYWRIGHT_MODULE||'/opt/npm-tools/node_modules/');
const {chromium}=require('playwright');
// Chromes eingebautes Testbild ist fast einfarbig und scheitert zu Recht an der Foto-Qualitätsprüfung (photo_quality).
// Deshalb ein fiktives, kontrastreiches Kamerabild (640×480, Y4M) als Testkamera – die Qualitätsprüfung bleibt unverändert scharf.
function fakeCameraFile(){
 const w=640,h=480,y=Buffer.alloc(w*h),c=Buffer.alloc(w*h/2,128);
 for(let r=0;r<h;r++)for(let x=0;x<w;x++)y[r*w+x]=(((x>>4)+(r>>4))&1?175:85)+((x*7+r*13)%23)-11;
 const f=join(mkdtempSync(join(tmpdir(),'fh-cam-')),'kamera.y4m');
 writeFileSync(f,Buffer.concat([Buffer.from('YUV4MPEG2 W640 H480 F15:1 Ip A1:1 C420jpeg\n'),Buffer.from('FRAME\n'),y,c]));
 return f;
}
const srv=await startServer();
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',args:['--no-sandbox','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-video-capture='+fakeCameraFile()]});
 const ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block',permissions:['camera']});
 const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 const admin=await srv.client().as('admin');
 await admin.req('PUT','/api/photo-controls/config',{branch:HALLE,enabled:true,views:4});
 generateTasks(srv.db,HALLE,berlinDate());
 const tid=srv.db.prepare("SELECT o.id FROM task_occurrences o JOIN task_templates t ON t.id=o.template_id WHERE o.branch_id=? AND o.work_date=? AND json_extract(t.title,'$.de')='Spülbecken reinigen'").get(HALLE,berlinDate()).id;
 await page.goto(srv.base);await page.locator('[data-persona=employee_halle]').click();await page.locator('header.top').waitFor();
 await page.goto(srv.base+'/#/task/'+tid);
 await page.locator('[data-action=pc-start]').waitFor();assert.equal(await page.locator('[data-action=complete]').isDisabled(),true);
 await page.locator('[data-action=pc-start]').click();
 await page.locator('#pc-privacy').check();
 await page.locator('[data-action=pc-open-camera]').click();
 await page.waitForFunction(()=>document.querySelector('#pc-video')?.videoWidth>0);
 await page.locator('#pc-take').click();
 await page.waitForFunction(()=>[...document.querySelectorAll('img')].some(i=>i.src.includes('/api/media/')));
 assert.equal(srv.db.prepare('SELECT COUNT(*) n FROM photo_control_evidence').get().n,1);
 mkdirSync('docs/screenshots',{recursive:true});
 await page.screenshot({path:'docs/screenshots/photo-control-mobile-de.png',fullPage:true});
 await page.locator('select[data-change=lang]').selectOption('ar');
 await page.waitForFunction(()=>document.documentElement.dir==='rtl');
 await page.getByText('فحص بالصور',{exact:true}).first().waitFor();
 await page.screenshot({path:'docs/screenshots/photo-control-mobile-ar.png',fullPage:true});
 assert.deepEqual(errors,[]);
 console.log('✅ Pflichtfoto-Kamera mit fiktiver Testkamera, Abschluss-Sperre und DE/AR-RTL');
}finally{if(browser)await browser.close();await srv.close();}
