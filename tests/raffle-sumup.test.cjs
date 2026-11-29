const {test}=require('node:test');
const assert=require('node:assert/strict');
const {makeHandler}=require('../api/raffle.js');

const host='raffle.dynamogymnastics.co.uk';
const id='11111111-1111-4111-8111-111111111111';
const user={id,roster_staff:true,owner_name:'Test seller'};
const env={RAFFLE_SUMUP_MERCHANT_CODE:'MFIXTURE',RAFFLE_SUMUP_API_KEY:'private-fixture',
 RAFFLE_SUMUP_ANDROID_AFFILIATE_KEY:'affiliate-android',RAFFLE_SUMUP_ANDROID_APP_ID:'uk.co.example.raffle',
 RAFFLE_SUMUP_IOS_AFFILIATE_KEY:'affiliate-ios'};
const draft={id,eventId:id,round:1,buyer:'Test Buyer',gymnast:'Test Gymnast',email:'buyer@example.invalid',quantity:15,amount:1000};
const transaction={id:'provider-tx-1',status:'SUCCESSFUL',currency:'GBP',payment_type:'POS',amount:10,foreign_transaction_id:id,merchant_code:'MFIXTURE'};
function fixture(provider,admin=false,settings=env){
 let sends=0,allocations=0,attempt,claimed=false;
 const receipt={...draft,tickets:['1','2'],email_state:'sent'};
 const seen=[];
 const handler=makeHandler({env:settings,actor:async()=>({...user,websiteAdmin:admin}),mail:async()=>{assert.equal(allocations,1);sends++;},
  sumupFetch:async(url,opts)=>{
   assert.equal(url.origin,'https://api.sumup.com');
   assert.equal(url.searchParams.get('foreign_transaction_id'),id);
   assert.equal(opts.headers.Authorization,'Bearer private-fixture');
   return provider();
  },db:async(_env,name,{p_action:a,p_body:b})=>{
   seen.push(a);
   if(name==='dynamo_raffle_card'){
    if(a==='begin'){attempt={id,status:'pending',draft:b.draft,amount:1000,merchant:b.merchant};return attempt;}
    if(a==='get')return {...attempt};
    if(a==='fail'||a==='release'){attempt.status=a==='fail'?'failed':'released';return attempt;}
    if(a==='approve'){assert.equal(b.transaction,'provider-tx-1');if(attempt.status==='pending')allocations++;attempt.status='approved';return receipt;}
   }
   if(a==='receipt')return receipt;
   if(a==='email_claim'){const claim=!claimed;claimed=true;return {...receipt,claimed:claim};}
   if(a==='email_finish')return receipt;
   assert.fail('Unexpected DB call: '+a);
  }});
 const post=async body=>{
  const res={setHeader(){},status(n){this.code=n;return this;},json(data){this.data=data;return this;}};
  await handler({method:'POST',headers:{host,origin:'https://'+host},body},res);return res;
 };
 return {post,seen,counts:()=>({sends,allocations})};
}
const response=(body,status=200)=>({ok:status===200,status,json:async()=>body});
for(const platform of ['android','ios']){
 test(platform+' app switch contains the server price and omits buyer contact and private credentials',async()=>{
  const f=fixture(()=>assert.fail());
  const result=await f.post({...draft,action:'card_begin',platform});
  assert.equal(result.code,200);
  const url=new URL(result.data.url);
  assert.equal(url.protocol,'sumupmerchant:');
  assert.equal(url.searchParams.get(platform==='android'?'total':'amount'),'10.00');
  assert.equal(url.searchParams.get('currency'),'GBP');
  assert.equal(url.searchParams.get('foreign-tx-id'),id);
  assert.equal(new URL(url.searchParams.get(platform==='android'?'callback':'callbacksuccess')).searchParams.get('card'),id);
  assert.doesNotMatch(result.data.url,/private-fixture|example\.invalid|receipt-email/i);
  assert.deepEqual(f.counts(),{sends:0,allocations:0});
 });
}
test('disabled or tampered card setup never creates an attempt',async()=>{
 const disabled=fixture(()=>assert.fail(),false,{});
 assert.equal((await disabled.post({...draft,action:'card_begin',platform:'android'})).code,503);
 assert.deepEqual(disabled.seen,[]);
 const configured=fixture(()=>assert.fail());
 assert.equal((await configured.post({...draft,amount:1,action:'card_begin',platform:'android'})).code,400);
 assert.deepEqual(configured.seen,[]);
 assert.equal((await configured.post({id,action:'card_release',confirmed:true})).code,403);
});
for(const [label,payload,expected] of [
 ['declined',{status:'FAILED'},'failed'],['cancelled',{status:'CANCELLED'},'failed'],
 ['processing',{status:'PENDING'},'pending'],['wrong amount',{amount:11},'mismatch'],
 ['wrong currency',{currency:'USD'},'mismatch'],['different sale',{foreign_transaction_id:'wrong'},'mismatch'],
 ['wrong merchant',{merchant_code:'MOTHER'},'mismatch'],['non-card sale',{payment_type:'CASH'},'mismatch'],
 ['not in SumUp',null,'unknown']
]){
 test(label+' issues no tickets and sends no email even with a forged success callback',async()=>{
  const f=fixture(()=>payload?response({...transaction,...payload}):response(null,404));
  await f.post({...draft,action:'card_begin',platform:'android'});
  const check=await f.post({action:'card_check',id,status:'SUCCESSFUL',transaction:'untrusted'});
  assert.equal(check.code,200);
  assert.equal(check.data.status,expected);
  assert.deepEqual(f.counts(),{sends:0,allocations:0});
 });
}
test('approved card returns the same tickets and only one email during repeated concurrent verification',async()=>{
 const f=fixture(()=>response(transaction));
 await f.post({...draft,action:'card_begin',platform:'android'});
 const results=await Promise.all(Array.from({length:5},()=>f.post({action:'card_check',id})));
 for(const r of results)assert.deepEqual(r.data.tickets,['1','2']);
 assert.deepEqual(f.counts(),{sends:1,allocations:1});
});
test('provider outage does not fulfill or release a sale',async()=>{
 const f=fixture(()=>response(null,503));
 await f.post({...draft,action:'card_begin',platform:'android'});
 assert.equal((await f.post({action:'card_check',id})).code,503);
 assert.deepEqual(f.counts(),{sends:0,allocations:0});
});
