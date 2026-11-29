const {randomUUID,createHmac,timingSafeEqual}=require('node:crypto');
const {rpc}=require('../server/store.cjs');
const {sendEmail}=require('../server/email.cjs');
const sumup=require('../server/raffle-sumup.cjs');
const HOST='raffle.dynamogymnastics.co.uk';
const id=v=>typeof v==='string'&&/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(v);
const label=(v,max=100)=>typeof v==='string'&&v.trim().length>0&&v.trim().length<=max&&!/[\x00-\x1f]/.test(v);
const ticket=n=>'#DYN'+String(n).padStart(4,'0');
const price=q=>100*(Math.floor(q/15)*10+Math.min(q%15,10));
const validDate=d=>typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const messages={RAFFLE_CARD_PENDING:'A card payment still needs to be checked. Resolve it in raffle management before closing this round or taking another payment.',RAFFLE_SALE_DELETED:'This sale was permanently deleted. Start a new sale.',RAFFLE_EMAIL_SENDING:'Wait for the ticket email to finish before deleting this sale.',RAFFLE_INVALID:'This draw does not match the event settings.',RAFFLE_CLOSED:'Sales are closed for this round.',RAFFLE_EMPTY:'There are no eligible tickets.',RAFFLE_DRAW_CHANGED:'Another winner has been drawn. Review the latest result before drawing again.',RAFFLE_ACTIVE:'Archive the existing event before creating another.',RAFFLE_WINNING_SALE:'A sale containing a winning ticket cannot be voided.',RAFFLE_CONFLICT:'This request conflicts with a saved record.',RAFFLE_RATE_LIMIT:'Too many requests. Wait a moment and retry.',RAFFLE_NOT_FOUND:'Sale not found.',RAFFLE_PRICE:'The confirmed price does not match the ticket count.'};
function equal(a,b){const aa=Buffer.from(a),bb=Buffer.from(b);return aa.length===bb.length&&timingSafeEqual(aa,bb);}
function keyFor(env){return /^[0-9]{4}$/.test(env.RAFFLE_AUTH_CODE||'')&&typeof env.RAFFLE_SESSION_SECRET==='string'&&env.RAFFLE_SESSION_SECRET.length>=32?env.RAFFLE_SESSION_SECRET:null;}
function sign(key,payload){return createHmac('sha256',key).update(payload).digest('base64url');}
function session(req,env){
 const key=keyFor(env),raw=String(req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith('__Host-dynamo-raffle='))?.slice('__Host-dynamo-raffle='.length);
 if(!key||!raw||raw.length>1000)return null;
 const [p,s,...rest]=raw.split('.');if(!s||rest.length||!equal(sign(key,p),s))return null;
 const v=JSON.parse(Buffer.from(p,'base64url'));if(v.exp<Date.now()||v.version!==sign(key,env.RAFFLE_AUTH_CODE+'|'+(env.RAFFLE_ADMIN_CODE||'')))return null;return v;
}
function html(page,access,{sell,draw,admin}){
 const title=page==='draw'?'Dynamo Raffle Draw':page==='manage'?'Dynamo Raffle Management':'Dynamo Raffle';
 const menu=[['sell','/','Sell tickets'],['draw','/draw/','Draw winners'],['manage','/manage/','Manage raffle']].filter(([id])=>({sell,draw,manage:admin})[id]).map(([id,href,label])=>'<a href="'+href+'"'+(page===id?' aria-current="page"':'')+'>'+label+'</a>').join('');
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>'+title+'</title><link rel="stylesheet" href="/raffle/app.css?v=card-payment"></head><body data-page="'+page+'"><header class="raffle-header"><div class="raffle-brand"><a href="/" aria-label="Dynamo raffle home"><img src="/assets/dynamo-logo.svg" alt="Dynamo Gymnastics"></a><span>Fundraising <b>Raffle</b></span></div>'+(menu?'<nav class="raffle-menu" aria-label="Raffle menu">'+menu+'</nav>':'')+'</header><main id="app">'+(access?'<p role="status">Loading raffle…</p>':'<section class="panel"><h1>'+title+'</h1><p>Enter your '+(page==='sell'?'staff':'organiser')+' code.</p><form id="unlock"><label>Staff name<input name="name" required maxlength="80" autocomplete="name"></label><label>Access code<input name="code" required type="password" inputmode="numeric" pattern="'+(page==='sell'?'[0-9]{4,12}':'[0-9]{6,12}')+'" autocomplete="off"></label><button class="primary wide">Unlock raffle</button></form></section>')+'</main><dialog id="modal"></dialog><p id="notice" role="status"></p>'+'<script src="/raffle/app.js?v=card-payment" defer></script>'+'</body></html>';
}
function makeHandler({actor=session,db=rpc,mail=sendEmail,env=process.env,sumupFetch=fetch}={}){
 return async(req,res)=>{
  res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Robots-Tag','noindex, nofollow');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  if(req.headers.host!==HOST)return res.status(404).json({message:'Not found.'});
  if(!['GET','POST'].includes(req.method))return res.status(405).json({message:'Method not allowed.'});
  if(req.method==='POST'&&req.headers.origin!=='https://'+HOST)return res.status(403).json({message:'Invalid origin.'});
  const page=['sell','draw','manage'].includes(req.query?.page)?req.query.page:null;
  try{
   if(req.method==='POST'&&req.body?.action==='unlock'){
    const key=keyFor(env),{name,code}=req.body;
    if(!key)return res.status(503).json({message:'Raffle access has not been configured.'});
    if(!label(name,80)||typeof code!=='string'||!/^\d{4,12}$/.test(code))return res.status(400).json({message:'Enter your name and access code.'});
    const address=String(req.headers['x-vercel-forwarded-for']||'unknown').split(',')[0].trim();
    const attempt=await db(env,'dynamo_raffle',{p_action:'auth',p_actor:'00000000-0000-0000-0000-000000000000',p_body:{key:sign(key,address)}});
    if(!attempt.allowed)return res.status(429).json({message:'Too many sign-in attempts. Wait 15 minutes.'});
    const admin=/^\d{6,12}$/.test(env.RAFFLE_ADMIN_CODE||'')&&equal(code,env.RAFFLE_ADMIN_CODE);
    if(!admin&&!equal(code,env.RAFFLE_AUTH_CODE))return res.status(403).json({message:'Incorrect access code.'});
    const p=Buffer.from(JSON.stringify({id:randomUUID(),owner_name:name.trim(),websiteAdmin:admin,roster_staff:true,exp:Date.now()+43200000,version:sign(key,env.RAFFLE_AUTH_CODE+'|'+(env.RAFFLE_ADMIN_CODE||''))})).toString('base64url');
    res.setHeader('Set-Cookie','__Host-dynamo-raffle='+p+'.'+sign(key,p)+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=43200');
    return res.status(200).json({ok:true});
   }
   const user=await actor(req,env);
   const admin=!!user?.websiteAdmin,draw=admin,sell=admin||!!user?.roster_staff;
   if(page&&req.method==='GET'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.status(!user?401:!(page==='manage'?admin:page==='draw'?draw:sell)?403:200).send(html(page,page==='manage'?admin:page==='draw'?draw:sell,{sell,draw,admin}));}
   if(!sell)return res.status(user?403:401).json({message:'Authorised raffle staff only.'});
   const invoke=(action,body={})=>db(env,'dynamo_raffle',{p_action:action,p_actor:user.id,p_body:body});
   if(req.method==='GET'){
    if(req.query?.view==='manage'&&!admin||req.query?.view==='draw'&&!draw)return res.status(403).json({message:'Raffle permission required.'});
    if(req.query?.eventId&&!id(req.query.eventId))return res.status(400).json({message:'Invalid event.'});
    const state=await invoke(req.query?.view==='manage'?'manage':'state',{eventId:req.query?.eventId,draw:req.query?.view==='draw'});
    if(!state.event?.id)state.event=null;
    if(req.query?.view==='manage')state.cardEnabled=!!sumup.settings(env);
    if(req.query?.view==='sell'){
     state.cardPlatforms=['android','ios'].filter(platform=>sumup.settings(env,platform));
    }
    return res.status(200).json(state);
   }
   const b=req.body||{},a=b.action;
   const allowed=['card_begin','card_check','card_release','card_list','card_recover','sale','retry','draw','create','archive','void','delete_sale','collected','redact','receipt'];
   if(!allowed.includes(a)||JSON.stringify(b).length>5000)return res.status(400).json({message:'Invalid raffle request.'});
   if(a==='draw'&&!draw||['create','archive','void','delete_sale','collected','redact','card_release','card_list'].includes(a)&&!admin)return res.status(403).json({message:'Raffle permission required.'});
   if(['sale','card_begin','card_check','card_release','retry','draw','create','void','delete_sale','collected','receipt'].includes(a)&&!id(b.id)||['sale','card_begin','card_list','draw','archive','redact'].includes(a)&&!id(b.eventId)||(['sale','card_begin'].includes(a)||a==='draw'&&b.round!==null)&&(!Number.isInteger(b.round)||b.round<1||b.round>20))return res.status(400).json({message:'Invalid raffle reference.'});
   const data={id:b.id,eventId:b.eventId,round:b.round,admin};
   if(['sale','card_begin'].includes(a)){
    if(!label(b.gymnast)||!label(b.buyer)||typeof b.email!=='string'||b.email.length>254||!/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(b.email)||!Number.isInteger(b.quantity)||b.quantity<1||b.quantity>500||b.amount!==price(b.quantity))return res.status(400).json({message:'Check the names, email, ticket quantity and confirmed amount.'});
    Object.assign(data,{gymnast:b.gymnast.trim(),buyer:b.buyer.trim(),email:b.email.trim(),quantity:b.quantity,amount:b.amount,staffName:user.owner_name||user.email});
   }
   if(a==='draw'){if(!Number.isSafeInteger(b.expectedWinners)||b.expectedWinners<0)return res.status(400).json({message:'Reload the draw before continuing.'});data.expectedWinners=b.expectedWinners;}
   if(a==='create'){if(!label(b.name,160)||!validDate(b.date))return res.status(400).json({message:'Enter a valid event name and date.'});const roundCount=b.roundCount??2,drawMode=b.drawMode??'round';if(!Number.isInteger(roundCount)||roundCount<1||roundCount>20||!['round','competition'].includes(drawMode))return res.status(400).json({message:'Choose 1–20 rounds and a draw timing.'});Object.assign(data,{name:b.name.trim(),date:b.date,roundCount,drawMode});}
   if(a==='void'){if(!label(b.reason,300))return res.status(400).json({message:'Enter a reason for voiding the sale.'});data.reason=b.reason.trim();}
   let sale;
   const card=(action,body={})=>db(env,'dynamo_raffle_card',{p_action:action,p_actor:user.id,p_body:{...body,admin}});
   if(a==='card_list')return res.status(200).json(await card('list',data));
   if(a==='card_recover')return res.status(200).json(await card('recover'));
   if(a==='card_begin'){
    const platform=b.platform;
    const config=['android','ios'].includes(platform)&&sumup.settings(env,platform);
    if(!config)return res.status(503).json({message:'SumUp card payments are not enabled on this device.'});
    await card('begin',{...data,draft:{...data,admin:false},platform,merchant:config.merchant});
    return res.status(200).json({url:sumup.launch(platform,config,b.id,data.amount)});
   }
   if(a==='card_check'||a==='card_release'){
    let attempt;
    try{attempt=await card('get',{id:b.id});}
    catch(e){if(e.code==='RAFFLE_NOT_FOUND')return res.status(404).json({message:'No saved card payment for this session.'});throw e;}
    if(attempt.status==='approved')sale=await invoke('receipt',data);
    else if(attempt.status!=='pending')return res.status(200).json({status:attempt.status});
    else {
     const config=sumup.settings(env);
     if(!config||attempt.merchant!==config.merchant)throw new Error('SumUp merchant unavailable');
     const result=await sumup.verify(config,attempt,sumupFetch);
     if(result.status==='approved')sale=await card('approve',{id:b.id,transaction:result.transaction});
     else if(result.status==='failed'||a==='card_release'&&result.status==='unknown'&&b.confirmed===true){
      const settled=await card(result.status==='failed'?'fail':'release',{id:b.id});
      if(settled.status==='approved')sale=await invoke('receipt',data);
      else return res.status(200).json({status:settled.status,draft:admin?undefined:attempt.draft});
     }else return res.status(200).json({status:result.status,draft:admin?undefined:attempt.draft});
    }
   }else{
    if(!['sale','retry'].includes(a))return res.status(200).json(await invoke(a,data));
    sale=a==='sale'?await invoke('sale',data):await invoke('receipt',data);
   }
   try{
    const claim=randomUUID(),claimed=await invoke('email_claim',{id:sale.id,admin,claim,resend:a==='retry'&&admin&&b.resend===true});
    sale=claimed;
    if(claimed.claimed){
     const numbers=claimed.tickets.map(ticket),subject='Your raffle tickets';
     const text=['Hi,','','Thank you for purchasing raffle tickets.','','Here are your numbers:','',...numbers,'','Kind Regards,','The Fundraising Team'].join('\n');
     const html='<div style="max-width:520px;margin:auto;padding:24px;font:17px Arial,sans-serif"><p>Hi,</p><p>Thank you for purchasing raffle tickets.</p><p>Here are your numbers:</p><p>'+numbers.join('<br>')+'</p><p>Kind Regards,<br>The Fundraising Team</p></div>';
     let state='sent';
     try{await mail({to:claimed.email,subject,text,html},{...env,EMAIL_FROM_NAME:'The Fundraising Team'});}
     catch(error){state=['EMAIL_NOT_CONFIGURED','EMAIL_AUTH_FAILED','EMAIL_RECIPIENT_REJECTED','EMAIL_INVALID_MESSAGE'].includes(error.code)?'failed':'uncertain';}
     sale={...claimed,email_state:state==='sent'?'uncertain':state};
     sale=await invoke('email_finish',{id:sale.id,claim,state});
    }
   }catch{}
   delete sale.claimed;
   return res.status(200).json(sale);
  }catch(e){return res.status(e.code==='RAFFLE_RATE_LIMIT'?429:messages[e.code]?409:503).json({message:messages[e.code]||'The raffle is temporarily unavailable. Retry the same request to recover any saved result.'});}
 };
}
module.exports=makeHandler();module.exports.makeHandler=makeHandler;module.exports.ticket=ticket;module.exports.price=price;
