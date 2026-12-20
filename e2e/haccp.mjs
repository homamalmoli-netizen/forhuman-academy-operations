import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {startServer} from '../test/helpers.js';
const require=createRequire(process.env.PLAYWRIGHT_MODULE||'/opt/npm-tools/node_modules/');
const {chromium}=require('playwright');
const srv=await startServer();
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(srv.base);
 await page.locator('[data-persona=employee_halle]').click();
 await page.locator('header.top').waitFor();
 const id=srv.db.prepare("SELECT m.id FROM train_modules m JOIN train_areas a ON a.id=m.area_id WHERE a.code='reinigung' AND level=1").get().id;
 await page.goto(srv.base+'/#/train/'+id);
 await page.getByText('HACCP – prüfungsrelevante Grundlagen',{exact:true}).waitFor();
 const notes=await page.getByText('HACCP – prüfungsrelevante Grundlagen',{exact:true}).locator('..').locator('li').count();
 assert.equal(notes,7);assert.deepEqual(errors,[]);
 console.log('✅ HACCP: sieben Grundlagen-Lernhinweise in mobiler Academy-Ansicht');
}finally{if(browser)await browser.close();await srv.close();}
