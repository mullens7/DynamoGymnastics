// Local Chromium; the browser never reaches the live site or SMTP.
const {chromium}=require('playwright-core'),{createServer}=require('node:http'),{readFileSync}=require('node:fs'),assert=require('node:assert/strict');
(async()=>{
 const server=createServer((req,res)=>{const path=req.url;try{if(path.startsWith('/raffle/')){res.setHeader('Content-Type',path.endsWith('.css')?'text/css':'application/javascript');res.end(readFileSync('public'+path));return;}if(path.startsWith('/assets/')){res.setHeader('Content-Type','image/svg+xml');res.end(readFileSync('public'+path));return;}
 const page=path.startsWith('/draw')?'draw':path.startsWith('/manage')?'manage':'sell';res.setHeader('Content-Type','text/html');res.end('<html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/raffle/app.css"><body data-page="'+page+'"><main id="app"></main><dialog id="modal"></dialog><p id="notice"></p><script src="/raffle/app.js"></script></body></html>');}catch{res.statusCode=404;res.end();}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
 try{for(const [width,height] of [[375,812],[768,1024],[1440,900]]){
 const page=await browser.newPage({viewport:{width,height},reducedMotion:'reduce'});
 page.setDefaultTimeout(5000);let sale,winner,posts=0;const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
 await page.route('**/api/raffle/**',async route=>{const req=route.request(),data=req.postDataJSON();let json;
 if(req.method()==='GET')json={event:{id:'fixture',name:'Fixture'},rounds:[1,2].map(number=>({number,sold:15,eligible:15,winners:0,raised:1000})),winners:winner?[winner]:[]};
 else if(data.action==='sale'){posts++;sale={...data,event_id:'fixture',email_state:'sent',tickets:Array.from({length:data.quantity},(_,i)=>String(i+1))};json=sale;}
 else if(data.action==='draw'){winner={id:data.id,event_id:'fixture',ticket:'1',gymnast:'Fixture Child',buyer:'Fixture Parent',round:data.round};json=winner;}
 await route.fulfill({json});});
 const base='http://127.0.0.1:'+server.address().port;
 await page.goto(base);await page.getByRole('button',{name:'Round 1',exact:true}).click();
 await page.getByLabel('Ticket Quantity').fill('9');await page.getByRole('button',{name:'More tickets'}).click();assert.equal(await page.getByLabel('Ticket Quantity').inputValue(),'15');
 await page.getByRole('button',{name:'Fewer tickets'}).click();assert.equal(await page.getByLabel('Ticket Quantity').inputValue(),'9');
 await page.getByLabel('Ticket Quantity').fill('24');await page.getByRole('button',{name:'More tickets'}).click();assert.equal(await page.getByLabel('Ticket Quantity').inputValue(),'30');
 await page.getByLabel('Gymnast Name').fill('Fixture Child');await page.getByRole('button',{name:'Cancel Sale',exact:true}).click();await page.getByRole('button',{name:'Yes, Cancel Sale'}).click();assert.equal(posts,0);assert.equal(await page.getByLabel('Gymnast Name').inputValue(),'');
 await page.getByLabel('Gymnast Name').fill('Fixture Child');await page.getByLabel('Buyer Name').fill('Fixture Parent');await page.getByLabel('Email Address').fill('buyer@example.invalid');await page.getByLabel('Ticket Quantity').fill('10');
 await page.getByRole('button',{name:/Paid —/}).click(); await page.getByRole('button',{name:'Confirm Payment',exact:true}).click();await page.getByText('Sale Complete!').waitFor();assert.equal(sale.quantity,15);assert.equal(sale.amount,1000);assert.equal(posts,1);
 await page.getByRole('button',{name:'Next Sale'}).click();await page.getByLabel('Gymnast Name').waitFor();assert.equal(await page.getByLabel('Gymnast Name').inputValue(),'');
 await page.getByLabel('Gymnast Name').fill('Incomplete');await page.getByRole('button',{name:'Change Round',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Change Round',exact:true}).click();
 await page.getByRole('button',{name:'Round 2',exact:true}).click();await page.reload();await page.getByRole('button',{name:'Round 1',exact:true}).waitFor();
 await page.goto(base+'/draw/');await page.getByRole('button',{name:'Round 1',exact:true}).click();await page.getByRole('button',{name:'Draw',exact:true}).click();await page.getByRole('button',{name:'Draw Winner'}).click();await page.getByText('CONGRATULATIONS!').waitFor();assert.equal(await page.getByText('#DYN0001',{exact:true}).count(),1);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.deepEqual(errors,[]);await page.close();
 }}finally{await browser.close();server.close();}
 console.log('Raffle browser checks passed at phone, tablet and desktop widths.');
})().catch(e=>{console.error(e);process.exit(1);});
