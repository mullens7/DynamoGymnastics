'use strict';
const app=document.querySelector('#app'),modal=document.querySelector('#modal'),notice=document.querySelector('#notice'),page=document.body.dataset.page;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=p=>new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format(p/100);
const date=d=>d?new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/London'}).format(new Date(d)):'';
const num=n=>'#DYN'+String(n).padStart(4,'0');
const price=q=>100*(Math.floor(q/15)*10+Math.min(q%15,10));
let state,round,eventId,busy=false,quantity=1,receipt,winner,pendingSale,pendingDraw,cardDraft,cardId,cardPoll=false,cardWasHidden=false;
const platform=/Android/i.test(navigator.userAgent)?'android':/iPhone|iPad|iPod/i.test(navigator.userAgent)?'ios':null;
const returnQuery=new URLSearchParams(location.search);
const returnedCard=returnQuery.get('card')?.match(/^[a-f\d-]{36}/i)?.[0];
const handoffFailed=returnQuery.has('cardFailed')||['failed','invalidstate'].includes(returnQuery.get('smp-status'));
const say=s=>notice.textContent=s;
const heading=(title,sub='')=>'<h1>'+esc(title)+'</h1>'+(sub?'<p class="sub">'+esc(sub)+'</p>':'');
async function api(body,query=''){
 const r=await fetch('/api/raffle/'+(query?'?'+query:''),{cache:'no-store',credentials:'same-origin',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 const data=await r.json();if(!r.ok)throw Object.assign(Error(data.message),{status:r.status});return data;
}
function confirmBox(title,description,action,fn,back='Go Back',extra=''){
 modal.innerHTML='<form method="dialog">'+heading(title,description)+extra+'<p id="modal-error" role="alert"></p><div class="actions"><button value="cancel">'+esc(back)+'</button><button id="confirm" class="primary" type="button">'+esc(action)+'</button></div></form>';
 modal.showModal();
 modal.querySelector('#confirm').onclick=async e=>{if(busy)return;busy=true;e.target.disabled=true;const cancel=modal.querySelector('[value=cancel]');cancel.disabled=true;
 try{await fn();modal.close();}catch(err){modal.querySelector('#modal-error').textContent=err.message;}finally{busy=false;e.target.disabled=false;cancel.disabled=false;}};
}
modal.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
const combined=()=>state.event?.draw_mode==='competition';
const current=()=>round===null&&page==='draw'&&combined()?state.rounds.reduce((a,r)=>({sold:a.sold+r.sold,eligible:a.eligible+r.eligible,winners:a.winners+r.winners,raised:a.raised+r.raised}),{sold:0,eligible:0,winners:0,raised:0}):state.rounds.find(r=>r.number===round);
const drawLabel=()=>combined()?'All rounds':'Round '+round;
const roundWinners=()=>state.winners.filter(w=>combined()||w.round===round);
async function refresh(){state=await api(null,new URLSearchParams({view:page,...(eventId?{eventId}:{})}).toString());}
function chooseRound(){
 round=null;receipt=null;winner=null;eventId=null;
 app.innerHTML='<section class="panel">'+heading(page==='draw'?'Dynamo Raffle Draw':'Dynamo Raffle',state.event?(page==='draw'&&combined()?'Draw from all competition rounds.':'Please select your competition round.'):'No raffle event is active.')+(state.event?'<p class="event">'+esc(state.event.name)+'</p><div class="choices">'+(page==='draw'&&combined()?'<button class="primary" data-round="all">All rounds</button>':state.rounds.map(r=>'<button class="primary" data-round="'+r.number+'">Round '+r.number+'</button>').join(''))+'</div>':'')+'</section>';
 app.querySelectorAll('[data-round]').forEach(b=>b.onclick=()=>{round=b.dataset.round==='all'?null:Number(b.dataset.round);quantity=1;if(page==='draw')drawScreen();else sellScreen();});
}
function sellScreen(draft,cardError){
 const r=current();
 const canCard=state.cardPlatforms?.includes(platform);
 app.innerHTML='<section class="panel"><div class="bar"><strong>Round '+round+'</strong><button id="change">Change Round</button></div>'+heading('New sale',state.event.name)+'<p id="closed" role="status" '+(r.closed?'':'hidden')+'>This round has closed. No further sales can be recorded.</p><form id="sale"><fieldset '+(r.closed?'disabled':'')+'><label>Gymnast Name<input name="gymnast" required maxlength="100" autocomplete="off"></label><label>Buyer Name<input name="buyer" required maxlength="100" autocomplete="name"></label><label>Email Address<input name="email" required type="email" maxlength="254" autocomplete="email"></label><label for="quantity">Ticket Quantity</label><div class="bundles"><button type="button" data-qty="1">1 Ticket — £1</button><button type="button" data-qty="5">5 Tickets — £5</button><button type="button" data-qty="15">15 Tickets — £10<small>Buy 2 strips, get 1 FREE</small></button></div><div class="ticket-stepper"><button type="button" id="ticket-minus" aria-label="Fewer tickets">−</button><input id="quantity" name="quantity" type="number" min="1" max="500" step="1" required inputmode="numeric" value="'+quantity+'"><button type="button" id="ticket-plus" aria-label="More tickets">+</button></div><div id="quote" class="summary" aria-live="polite"></div><p id="card-error" class="card-error" role="alert" hidden></p><div class="actions"><button id="cancel-sale" type="button">Cancel Sale</button><button id="paid" class="primary" type="submit">Paid Cash</button>' +(canCard?'<button id="card" class="primary" type="button">Pay Card</button>':'')+'</div></fieldset></form></section>';
 const form=app.querySelector('#sale'),input=form.quantity,card=form.querySelector('#card');
 if(draft){for(const key of ['buyer','gymnast','email','quantity'])form[key].value=draft[key];}
 if(cardError){const error=form.querySelector('#card-error');error.hidden=false;error.textContent=cardError;}
 const minus=form.querySelector('#ticket-minus'),plus=form.querySelector('#ticket-plus');
 const entitlement=q=>q%15>=10?Math.min(500,q+15-q%15):q;
 const calc=()=>{const raw=Number(input.value),valid=Number.isInteger(raw)&&raw>=1&&raw<=500;const q=valid?entitlement(raw):0,p=price(q),f=q-p/100;
 minus.disabled=!valid||q<=1;plus.disabled=valid&&q>=500;
 app.querySelector('#paid').textContent='Paid Cash — '+money(p);app.querySelector('#paid').disabled=!valid;
 if(card){card.textContent='Pay Card — '+money(p);card.disabled=!valid;}
 app.querySelector('#quote').innerHTML=valid?'Tickets purchased: '+(q-f)+(f?'<br>Free tickets included: '+f:'')+'<br><strong>Total tickets being issued: '+q+'</strong><br><strong>Total amount payable: '+money(p)+'</strong>':'Enter a whole number from 1 to 500.';
 form.querySelectorAll('[data-qty]').forEach(b=>b.setAttribute('aria-pressed',Number(b.dataset.qty)===q));};
 const promote=()=>{if(input.validity.valid)input.value=entitlement(Number(input.value));calc();};
 const pick=q=>{input.value=q;promote();};
 minus.onclick=()=>{const q=entitlement(Number(input.value));pick(Math.max(1,q%15===0?q-6:q-1));};
 plus.onclick=()=>pick(Math.min(500,(input.validity.valid?entitlement(Number(input.value)):0)+1));
 form.querySelectorAll('[data-qty]').forEach(b=>b.onclick=()=>pick(Number(b.dataset.qty)));
 input.oninput=calc;input.onchange=promote;calc();
 const dirty=()=>['gymnast','buyer','email'].some(k=>form[k].value)||Number(input.value)!==1;
 const reset=()=>{pendingSale=null;quantity=1;sellScreen();};
 const locked=()=>{if(!pendingSale)return false;say('Resolve the confirmed sale using Paid Cash again before starting another sale.');return true;};
 app.querySelector('#change').onclick=()=>{if(busy||locked())return;dirty()?confirmBox('Change round?','The incomplete sale will be cleared.','Change Round',()=>chooseRound()):chooseRound();};
 app.querySelector('#cancel-sale').onclick=()=>{if(!busy&&!locked())confirmBox('Cancel this sale?','Are you sure you want to cancel this sale? No raffle tickets will be issued.','Yes, Cancel Sale',reset);};
 const getDraft=()=>({id:crypto.randomUUID(),eventId:state.event.id,round,gymnast:form.gymnast.value.trim(),buyer:form.buyer.value.trim(),email:form.email.value.trim(),quantity:Number(input.value),amount:price(Number(input.value))});
 if(card)card.onclick=async()=>{
  if(busy||locked())return;
  promote();if(!form.reportValidity())return;
  busy=true;
  cardDraft=getDraft();cardId=cardDraft.id;remember('card',cardId);
  saveCardDraft();
  try{
   const {url}=await api({...cardDraft,action:'card_begin',platform});
   cardScreen('Complete payment in SumUp.',url);
   app.querySelector('#open-sumup').click();
  }catch(e){
   if(e.status===400||e.status===409){clearCard();say(e.message);}
   else cardScreen('Could not confirm whether SumUp was opened. Check this payment before trying again.');
  }finally{busy=false;}
 };
 form.onsubmit=e=>{
  e.preventDefault();if(busy)return;promote();if(!form.reportValidity())return;
  const b=pendingSale||{...getDraft(),action:'sale'};
  confirmBox('Confirm Cash Payment','Please confirm that you have received cash.','Confirm Cash Payment',async()=>{
   pendingSale=b;remember('sale',b.id);
   try{receipt=await api(b);forget('sale');pendingSale=null;showReceipt();}
   catch(err){if(err.status&&err.status<500&&err.status!==429){forget('sale');pendingSale=null;}throw err;}
  },'Go Back','<dl><dt>Gymnast Name</dt><dd>'+esc(b.gymnast)+'</dd><dt>Buyer Name</dt><dd>'+esc(b.buyer)+'</dd><dt>Email Address</dt><dd>'+esc(b.email)+'</dd><dt>Tickets being issued</dt><dd>'+b.quantity+'</dd><dt>Total amount received</dt><dd>'+money(b.amount)+'</dd></dl>');
 };
}
function remember(kind,id){try{sessionStorage.setItem('dynamo-raffle-'+kind,id);}catch{}}
function forget(kind){try{sessionStorage.removeItem('dynamo-raffle-'+kind);}catch{}}
function remembered(kind){try{return sessionStorage.getItem('dynamo-raffle-'+kind);}catch{return null;}}
function saveCardDraft(){
 try{remember('card-draft',JSON.stringify(cardDraft));}catch{}
}
function clearCard(){
 cardId=null;cardDraft=null;cardWasHidden=false;forget('card');forget('card-draft');
 if(returnedCard)history.replaceState(null,'','/');
}
function cardScreen(message,url,failed=false){
 app.innerHTML='<section class="panel">'+heading('Card payment',cardDraft?'Round '+cardDraft.round+' · '+money(cardDraft.amount):'')+
 '<p class="'+(failed?'card-error':'sub')+'" role="status">'+esc(message)+'</p>'+(cardDraft?'<p>'+esc(cardDraft.buyer)+' · '+esc(cardDraft.gymnast)+' · '+esc(cardDraft.quantity)+' tickets</p>':'')+
 (url?'<a id="open-sumup" class="card-launch" href="'+esc(url)+'">Open SumUp</a>':'')+
 '<button class="wide" id="check-card">Check payment</button></section>';
 app.querySelector('#check-card').onclick=()=>checkCard(failed);
}
async function checkCard(failed=false,fromReturn=false){
 if(cardPoll||!cardId)return;
 cardPoll=true;
 try{
  let result;
  for(let n=0;n<(fromReturn&&!failed?4:1);n++){
   result=await api({action:'card_check',id:cardId});
   if(!['unknown','pending'].includes(result.status))break;
   if(n<3&&fromReturn&&!failed)await new Promise(resolve=>setTimeout(resolve,900));
  }
  if(result.tickets){receipt=result;clearCard();showReceipt();return;}
  if(result.draft){cardDraft=result.draft;saveCardDraft();}
  if(['failed','released'].includes(result.status)){
   const draft=cardDraft;clearCard();
   const error=result.status==='failed'?'Card payment failed. No tickets were issued or emailed.':'The organiser cleared this payment. No tickets were issued or emailed.';
   if(draft&&draft.eventId===state.event?.id&&state.rounds.some(r=>r.number===draft.round)){round=draft.round;sellScreen(draft,error);}
   else{chooseRound();say(error);}
   return;
  }
  cardScreen(failed?'Card payment failed in SumUp. No tickets were issued or emailed. Check with an organiser before taking another payment.':result.status==='mismatch'?'This payment does not match the raffle sale. Ask an organiser to check SumUp.':'SumUp has not confirmed the payment. Check again before taking another payment.',null,failed||result.status==='mismatch');
 }catch(e){
  const message=e.status===404?'This card payment could not be found for your session. Ask an organiser to check it in raffle management.':'Could not verify the payment. No new payment should be taken until it has been checked.';
  cardScreen(message,null,true);
 }
 finally{cardPoll=false;}
}
const emailStatus={sent:'Raffle tickets emailed successfully.',pending:'Email pending.',sending:'Email is being sent. Check again shortly.',failed:'Email failed. Retry the original confirmation.',uncertain:'Delivery could not be verified. Check the inbox before sharing the original ticket numbers.'};
function showReceipt(){
 const s=receipt;round=s.round;
 app.innerHTML='<section class="panel receipt"><div class="tick" aria-hidden="true">✓</div>'+heading('Sale Complete!')+'<p>'+esc(s.buyer)+' · '+esc(s.gymnast)+' · Round '+s.round+'</p><p><strong>'+s.quantity+' tickets · '+money(s.amount)+' received</strong></p><p role="status">'+esc(emailStatus[s.email_state]||'Email status unavailable.')+'</p><div class="numbers">'+s.tickets.map(t=>'<span>'+num(t)+'</span>').join('')+'</div><button class="primary wide" id="next">Next Sale</button></section><section class="print-only">'+s.tickets.map(t=>'<article>Dynamo Gymnastics · Round '+s.round+'<br><strong>'+num(t)+'</strong></article>').join('')+'</section>';
 app.querySelector('#next').onclick=async()=>{if(busy)return;try{await refresh();receipt=null;quantity=1;if(state.event?.id===s.event_id)sellScreen();else chooseRound();}catch(e){say(e.message);}};
}
function winnerList(rows){return rows.length?'<ol class="winners">'+rows.map(w=>'<li><b>'+num(w.ticket)+'</b> · '+esc(w.gymnast||'Name removed')+' · '+esc(w.buyer||'Name removed')+'</li>').join('')+'</ol>':'<p>No winners yet.</p>';}
function drawScreen(){
 const r=current(),prev=roundWinners();
 app.innerHTML='<section class="panel draw">'+heading(drawLabel()+' · Raffle draw',state.event.name)+'<div class="stats"><div>Tickets sold<strong>'+r.sold+'</strong></div><div>Eligible tickets<strong>'+r.eligible+'</strong></div><div>Winners<strong>'+r.winners+'</strong></div><div>Amount raised<strong>'+money(r.raised)+'</strong></div></div><button class="primary wide" id="draw" '+(!r.eligible?'disabled':'')+'>Draw</button>'+(!r.eligible?'<p>No eligible tickets are available.</p>':'')+'<details><summary>Previous winners</summary>'+winnerList(prev)+'</details><button id="back">Return to Round Selection</button></section>';
 app.querySelector('#back').onclick=chooseRound;
 app.querySelector('#draw').onclick=()=>confirmBox('Ready to draw?','You are about to randomly select a winning ticket from '+drawLabel()+'. '+(combined()?'The first draw closes sales for all rounds.':'The first draw closes sales for this round.'),'Draw Winner',async()=>{
  const b=pendingDraw||{action:'draw',id:crypto.randomUUID(),eventId:state.event.id,round,expectedWinners:r.winners};pendingDraw=b;remember('draw',b.id);
  try{winner=await api(b);}catch(e){if(e.status&&e.status<500&&e.status!==429){pendingDraw=null;forget('draw');await refresh();if(state.event)drawScreen();}throw e;}
  pendingDraw=null;forget('draw');animate(winner);
 },'Cancel');
}
function animate(w){
 if(matchMedia('(prefers-reduced-motion: reduce)').matches){reveal(w);return;}
 app.innerHTML='<section class="panel draw"><h1>Drawing '+drawLabel()+'</h1><p id="rolling" class="jackpot" aria-hidden="true"></p></section>';
 const el=app.querySelector('#rolling'),start=performance.now();
 function frame(){const t=performance.now()-start;if(t>=3800){reveal(w);return;}el.textContent=num(1+crypto.getRandomValues(new Uint32Array(1))[0]%Math.max(1,Number(w.ticket)+30));setTimeout(frame,35+200*(t/3800)**3);}
 frame();
}
function reveal(w){
 app.innerHTML='<section class="panel reveal"><div class="sparkle" aria-hidden="true">✦ &nbsp; ✧ &nbsp; ✦ &nbsp; ✧ &nbsp; ✦</div>'+heading('CONGRATULATIONS!','Winning Ticket')+'<p class="jackpot">'+num(w.ticket)+'</p><dl><dt>Gymnast Name</dt><dd>'+esc(w.gymnast)+'</dd><dt>Buyer Name</dt><dd>'+esc(w.buyer)+'</dd></dl><button class="primary wide" id="next-winner">Draw Next Winner</button><details id="previous"><summary>View Previous Winners</summary></details><button id="back">Return to Round Selection</button></section>';
 app.querySelector('#back').onclick=chooseRound;
 app.querySelector('#next-winner').onclick=async()=>{try{await refresh();state.event?.id===w.event_id?drawScreen():chooseRound();}catch(e){say(e.message);}};
 app.querySelector('#previous').ontoggle=async e=>{if(!e.target.open)return;try{await refresh();e.target.innerHTML='<summary>View Previous Winners</summary>'+winnerList(roundWinners().filter(x=>x.event_id===w.event_id));}catch(err){say(err.message);}};
}
function csv(name,rows){
 const output=rows.map(r=>r.map(v=>{let s=String(v??'');if(/^[\s\uFEFF]*[=+@-]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}).join(',')).join('\r\n');
 const url=URL.createObjectURL(new Blob(['\uFEFF',output],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='dynamo-'+name+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function manageScreen(){
 const {event,rounds,events,sales,winners,staff}=state;
 app.innerHTML='<section class="panel">'+heading('Raffle management')+'<label>Event<select id="event"><option value="">Current event</option>'+events.map(e=>'<option value="'+esc(e.id)+'" '+(eventId===e.id?'selected':'')+'>'+esc(e.name)+' · '+esc(e.event_date)+(e.active?'':' · Archived')+'</option>').join('')+'</select></label>'+(!events.some(e=>e.active)?'<form id="create"><label>New event name<input name="name" maxlength="160" required></label><label>Competition date<input name="date" type="date" required></label><label>Number of rounds<input name="roundCount" type="number" min="1" max="20" step="1" required value="2"></label><label>When to draw<select name="drawMode"><option value="round">At the end of each round</option><option value="competition">At the end of the competition (all rounds together)</option></select></label><button class="primary">Create raffle</button></form>':'')+(event?'<h2>'+esc(event.name)+'</h2><p>'+rounds.length+' rounds · '+(event.draw_mode==='competition'?'Draw at end of competition':'Draw after each round')+'</p><p><strong>Total raised: '+money(rounds.reduce((n,r)=>n+r.raised,0))+'</strong></p><div class="stats">'+rounds.map(r=>'<div>Round '+r.number+' · '+(r.closed?'Sales closed':'Open')+'<strong>'+money(r.raised)+'</strong>'+r.sold+' tickets · '+r.purchases+' purchases · '+r.free+' free</div>').join('')+'</div><details><summary>Sales by staff member</summary>'+staff.map(s=>'<p>'+esc(s.staff_name)+' · '+s.purchases+' sales · '+s.tickets+' tickets · '+money(s.raised)+'</p>').join('')+'</details><div class="actions"><button data-export="sales">Sales CSV</button><button data-export="tickets">Tickets CSV</button><button data-export="winners">Winners CSV</button><button id="archive">'+(event.active?'Archive event':'Remove personal data')+'</button></div><label>Search sales<input id="search" type="search" placeholder="Name, email or ticket number"></label><div id="sales"></div><h2>Previous winners</h2><div id="winners"></div>':'')+'</section>';
 app.querySelector('#event').onchange=async e=>{eventId=e.target.value;await refresh();manageScreen();};
 const create=app.querySelector('#create');if(create)create.onsubmit=e=>{e.preventDefault();const f=new FormData(create);confirmBox('Create raffle?','This will become the active event. In-person sales open on the selected UK date.','Create raffle',()=>manageAction({action:'create',id:crypto.randomUUID(),name:f.get('name'),date:f.get('date'),roundCount:Number(f.get('roundCount')),drawMode:f.get('drawMode')}));};
 if(!event)return;
 if(state.cardEnabled){
  const section=document.createElement('section');
  section.className='card-review';section.innerHTML='<h2>Card payments to check</h2><p>Loading…</p>';
  app.querySelector('#sales').before(section);
  api({action:'card_list',eventId:event.id}).then(rows=>{
   if(!section.isConnected)return;
   if(!rows.length){section.remove();return;}
   section.innerHTML='<h2>Card payments to check</h2>'+rows.map(a=>'<details><summary>Round '+a.round+' · '+money(a.amount)+' · '+esc(a.staff)+'</summary><p>'+esc(date(a.created_at))+'</p><p>SumUp reference: '+esc(a.id)+'</p><div class="actions"><button data-check="'+esc(a.id)+'">Check SumUp</button><button data-release="'+esc(a.id)+'">Clear unpaid attempt</button></div></details>').join('');
   const resolve=async(action,id)=>{
    const result=await api({action,id,confirmed:action==='card_release'});
    if(['unknown','pending','mismatch'].includes(result.status))throw new Error(result.status==='unknown'?'No transaction found in SumUp yet.':result.status==='pending'?'SumUp still shows this payment as pending.':'The SumUp payment does not match this sale.');
    await refresh();manageScreen();say(result.tickets?'Payment verified and tickets issued.':'Unpaid attempt cleared. No tickets issued.');
   };
   section.querySelectorAll('[data-check]').forEach(b=>b.onclick=()=>confirmBox('Check SumUp?','If the payment has succeeded, the sale will complete and the tickets will be emailed.','Check payment',()=>resolve('card_check',b.dataset.check)));
   section.querySelectorAll('[data-release]').forEach(b=>b.onclick=()=>confirmBox('Clear unpaid attempt?','Only do this after checking the SumUp app and confirming payment is no longer in progress and no charge was taken.','Confirm no payment',()=>resolve('card_release',b.dataset.release)));
  }).catch(()=>{if(section.isConnected)section.querySelector('p').textContent='Could not load card payments. Refresh to check again.';});
 }
 app.querySelector('#archive').onclick=()=>confirmBox(event.active?'Archive event?':'Remove personal data?',event.active?'This closes sales and ends drawing for both rounds. Existing records remain available.':'Names and addresses will be permanently removed from archived sales. Totals, ticket numbers and draw history remain.','Confirm',()=>manageAction({action:event.active?'archive':'redact',eventId:event.id}));
 const salesList=()=>{
  const q=app.querySelector('#search').value.trim().toLowerCase(),matches=sales.filter(s=>[s.gymnast,s.buyer,s.email,...s.tickets.map(t=>num(t))].some(v=>String(v||'').toLowerCase().includes(q)));
  app.querySelector('#sales').innerHTML=matches.map(s=>'<details class="sale"><summary>'+esc(s.buyer||'Name removed')+' · '+esc(s.gymnast||'Name removed')+' · Round '+s.round+' · '+money(s.amount)+(s.voided_at?' · Voided':'')+'</summary><p>'+esc(s.email)+' · '+esc(date(s.created_at))+' · Sold by '+esc(s.staff_name)+'</p><p>'+esc(s.email_state)+' · '+s.quantity+' tickets ('+s.free+' free)</p><p>'+s.tickets.map(num).join(' · ')+'</p>'+(!s.voided_at&&s.email?'<button data-resend="'+s.id+'">Send / retry original tickets</button> <button data-void="'+s.id+'">Void sale</button>':'')+(event.active&&!winners.some(w=>s.tickets.includes(w.ticket))?'<button data-delete-sale="'+s.id+'">Permanently delete sale</button>':'')+'</details>').join('')||'<p>No matching sales.</p>';
  app.querySelectorAll('[data-resend]').forEach(b=>b.onclick=()=>confirmBox('Send original tickets?','Existing tickets will be used. If already delivered, this sends another copy. Uncertain deliveries are not resent.','Send',()=>manageAction({action:'retry',id:b.dataset.resend,resend:true})));
  app.querySelectorAll('[data-delete-sale]').forEach(b=>b.onclick=()=>confirmBox('Permanently delete this sale?','The order will be deleted and its numbers will be available to the next buyers in this raffle. Any tickets already emailed are no longer valid. This does not refund the buyer.','Delete sale and release numbers',()=>manageAction({action:'delete_sale',id:b.dataset.deleteSale})));
  app.querySelectorAll('[data-void]').forEach(b=>b.onclick=()=>confirmBox('Void this sale?','Tickets become ineligible and the recorded amount is removed from raffle totals. Handle any refund separately.','Void sale',()=>manageAction({action:'void',id:b.dataset.void,reason:modal.querySelector('#reason').value}),'Go Back','<label>Reason<input id="reason" maxlength="300" required></label>'));
 };
 salesList();app.querySelector('#search').oninput=salesList;
 app.querySelector('#winners').innerHTML=winners.map(w=>'<p><b>'+num(w.ticket)+'</b> · Round '+w.round+' · '+esc(w.gymnast)+' · '+esc(w.buyer)+' · '+(w.collected_at?'Collected <time>'+esc(date(w.collected_at))+'</time>':'<button data-collect="'+w.id+'">Mark prize collected</button>')+'</p>').join('')||'<p>No winners yet.</p>';
 app.querySelectorAll('[data-collect]').forEach(b=>b.onclick=()=>confirmBox('Mark prize collected?','','Mark collected',()=>manageAction({action:'collected',id:b.dataset.collect})));
 app.querySelectorAll('[data-export]').forEach(b=>b.onclick=()=>{
 const kind=b.dataset.export;
 if(kind==='winners')csv(kind,[['Ticket','Round','Gymnast','Buyer','Drawn (UK)','Collected (UK)'],...winners.map(w=>[num(w.ticket),w.round,w.gymnast,w.buyer,date(w.created_at),date(w.collected_at)])]);
 else if(kind==='tickets')csv(kind,[['Ticket','Round','Gymnast','Buyer','Email','Sale','Eligible','Winner'],...sales.flatMap(s=>s.tickets.map(t=>{const won=winners.some(w=>w.ticket===t);return [num(t),s.round,s.gymnast,s.buyer,s.email,s.id,!s.voided_at&&!won,won];}))]);
 else csv(kind,[['Sale','Round','Gymnast','Buyer','Email','Tickets','Free tickets','GBP','Staff','Date (UK)','Email status','Void reason'],...sales.map(s=>[s.id,s.round,s.gymnast,s.buyer,s.email,s.quantity,s.free,(s.amount/100).toFixed(2),s.staff_name,date(s.created_at),s.email_state,s.void_reason])]);
 });
}
async function manageAction(body){await api(body);await refresh();manageScreen();say('Saved.');}
async function start(){
 try{
  await refresh();
  if(page==='manage'){manageScreen();return;}
  if(page==='sell'){
   cardId=returnedCard||remembered('card');
   if(!cardId&&state.cardPlatforms?.length)cardId=(await api({action:'card_recover'})).id;
   if(cardId){
    try{cardDraft=JSON.parse(remembered('card-draft'));if(cardDraft?.id!==cardId)cardDraft=null;}catch{}
    remember('card',cardId);
    cardScreen('Checking payment…');
    await checkCard(handoffFailed,!!returnedCard);return;
   }
  }
  if(page==='sell'&&remembered('sale')){
   try{receipt=await api({action:'receipt',id:remembered('sale')});forget('sale');showReceipt();return;}
   catch(e){if(e.status===409)forget('sale');else throw e;}
  }
  if(page==='draw'&&remembered('draw')){const saved=state.winners.find(w=>w.id===remembered('draw'));forget('draw');if(saved){round=combined()?null:saved.round;reveal(saved);return;}}
  chooseRound();
 }catch(e){app.innerHTML='<section class="panel">'+heading('Dynamo Raffle',e.message)+'<button class="primary" id="retry-load">Try again</button></section>';app.querySelector('#retry-load').onclick=start;}
}
if(page==='sell')setInterval(async()=>{if(!round||busy||receipt||pendingSale||cardId||modal.open)return;try{const s=await api();if(s.event?.id!==state.event?.id||s.rounds.find(r=>r.number===round)?.closed){const form=app.querySelector('#sale');if(form){form.querySelector('fieldset').disabled=true;app.querySelector('#closed').hidden=false;}}}catch{}},8000);
if(page==='sell')document.addEventListener('visibilitychange',()=>{
 if(!cardId)return;
 if(document.hidden)cardWasHidden=true;
 else if(cardWasHidden){cardWasHidden=false;checkCard(false,true);}
});
const unlock=document.querySelector('#unlock');
if(unlock&&returnedCard&&!returnQuery.has('resume')){
 returnQuery.set('resume','1');
 location.replace(location.pathname+'?'+returnQuery);
}
if(unlock)unlock.onsubmit=async e=>{e.preventDefault();const button=unlock.querySelector('button');button.disabled=true;try{await api({action:'unlock',...Object.fromEntries(new FormData(unlock))});location.reload();}catch(error){say(error.message);}finally{button.disabled=false;}};
else start();
