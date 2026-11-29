const {test}=require('node:test'),assert=require('node:assert/strict');
const {makeHandler,price,ticket}=require('../api/raffle.js');
const host='raffle.dynamogymnastics.co.uk',id='11111111-1111-4111-8111-111111111111';
const user={id,roster_staff:true,email:'staff@example.invalid'};
async function call(handler,{method='POST',headers={host,origin:'https://'+host},query={},body={}}={}){
 const res={setHeader(){},status(n){this.code=n;return this;},json(v){this.body=v;return this;},send(v){this.body=v;return this;}};
 await handler({method,headers,query,body},res);return res;
}
test('raffle prices are best-price integer pence and ticket numbers expand past four digits',()=>{
 assert.deepEqual([1,5,10,15,16,20,30,45].map(price),[100,500,1000,1000,1100,1500,2000,3000]);
 assert.equal(ticket(1),'#DYN0001');assert.equal(ticket(10000),'#DYN10000');
});
test('raffle API rejects other hosts, public visitors, cross-origin writes and ordinary staff draws',async()=>{
 const db=()=>assert.fail('unexpected database call');
 assert.equal((await call(makeHandler({actor:async()=>null,db}))).code,401);
 const h=makeHandler({actor:async()=>user,db});
 assert.equal((await call(h,{headers:{host:'dynamogymnastics.co.uk'}})).code,404);
 assert.equal((await call(h,{headers:{host,origin:'https://evil.invalid'}})).code,403);
 assert.equal((await call(h,{body:{action:'draw',id,eventId:id,round:1}})).code,403);
 assert.equal((await call(h,{method:'GET',query:{view:'manage'}})).code,403);
});
const sale={action:'sale',id,eventId:id,round:1,gymnast:'Gymnast Fixture',buyer:'Buyer Fixture',email:'buyer@example.invalid',quantity:15,amount:1000};
test('validates required fields and confirmed server price before writing',async()=>{
 const h=makeHandler({actor:async()=>user,db:()=>assert.fail('unexpected database call')});
 for(const change of [{email:'invalid'},{buyer:''},{gymnast:''},{amount:999},{quantity:501}]){
  assert.equal((await call(h,{body:{...sale,...change}})).code,400);
 }
});
for(const mailError of [null,'EMAIL_AUTH_FAILED','EMAIL_CONNECTION_TIMEOUT']){
 test('committed tickets survive email outcome '+mailError+' without duplicate sends',async()=>{
  let state='pending',sends=0,committed=false;
  const row={id,tickets:['1','2'],email:sale.email};
  const h=makeHandler({actor:async()=>user,db:async(env,name,{p_action,p_body})=>{
   if(p_action==='sale')committed=true;
   if(p_action==='email_claim'&&state==='pending'){state='sending';return {...row,email_state:state,claimed:true};}
   if(p_action==='email_finish')state=p_body.state;
   return {...row,email_state:state};
  },mail:async(m,e)=>{assert.equal(committed,true);assert.equal(m.subject,'Your raffle tickets');assert.match(m.text,/#DYN0001\n#DYN0002/);assert.equal(e.EMAIL_FROM_NAME,'The Fundraising Team');sends++;if(mailError)throw Object.assign(Error(),{code:mailError});}});
  assert.equal((await call(h,{body:sale})).body.email_state,mailError==='EMAIL_AUTH_FAILED'?'failed':mailError?'uncertain':'sent');
  await call(h,{body:sale});assert.equal(sends,1);
 });
}
test('new Vercel rewrites only match the raffle host',()=>{
 const cfg=require('../vercel.json');
 assert.deepEqual(cfg.redirects.filter(r=>r.destination.startsWith('/raffle/')).map(r=>[r.source,r.has[0].value]),[['/manage/',host],['/draw/',host],['/',host]]);
 assert.deepEqual(cfg.rewrites.filter(r=>r.destination.startsWith('/api/raffle/')).map(r=>[r.source,r.has[0].value]),[['/raffle/sell/',host],['/raffle/draw/',host],['/raffle/manage/',host]]);
});
test('staff code issues only a raffle cookie; organiser code unlocks management; attempts are throttled',async()=>{
 const env={RAFFLE_AUTH_CODE:'1951',RAFFLE_ADMIN_CODE:'123456',RAFFLE_SESSION_SECRET:'fixture-session-secret-1234567890123456789'};
 let allowed=true;const db=async(e,n,args)=>args.p_action==='auth'?{allowed}:{event:null,rounds:[]};
 const handler=makeHandler({env,db});
 const unlock=async code=>{const headers={};let codeOut;await handler({method:'POST',headers:{host,origin:'https://'+host},body:{action:'unlock',name:'Fixture',code}}, {setHeader(k,v){headers[k]=v;},status(x){codeOut=x;return this;},json(){}});return {headers,codeOut};};
 assert.equal((await unlock('0000')).codeOut,403);
 const staff=await unlock('1951');assert.equal(staff.codeOut,200);assert.match(staff.headers['Set-Cookie'],/HttpOnly; SameSite=Strict/);
 const get=(x,view)=>call(handler,{method:'GET',headers:{host,cookie:x.headers['Set-Cookie'].split(';')[0]},query:{view}});
 assert.equal((await get(staff,'sell')).code,200);assert.equal((await get(staff,'manage')).code,403);
 assert.equal((await get(await unlock('123456'),'manage')).code,200);
 allowed=false;assert.equal((await unlock('1951')).codeOut,429);
});

test('raffle menu reflects the session and staff cannot use organiser pages or mutations',async()=>{
 const staff=makeHandler({actor:async()=>user,db:()=>assert.fail('unexpected database call')});
 const seller=await call(staff,{method:'GET',query:{page:'sell'}});
 assert.match(seller.body,/Sell tickets/);assert.doesNotMatch(seller.body,/href="\/(?:draw|manage)\//);
 for(const page of ['draw','manage'])assert.equal((await call(staff,{method:'GET',query:{page}})).code,403);
 for(const action of ['draw','create','void','delete_sale','archive','collected','redact'])assert.equal((await call(staff,{body:{action,id}})).code,403);
 const admin=makeHandler({actor:async()=>({...user,websiteAdmin:true})});
 const organiser=await call(admin,{method:'GET',query:{page:'draw'}});
 assert.equal(organiser.code,200);assert.match(organiser.body,/href="\/draw\/" aria-current="page"/);assert.match(organiser.body,/href="\/manage\/"/);
});
