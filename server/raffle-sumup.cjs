const RETURN='https://raffle.dynamogymnastics.co.uk/';

function settings(env,platform){
 const merchant=env.RAFFLE_SUMUP_MERCHANT_CODE?.trim(),key=env.RAFFLE_SUMUP_API_KEY?.trim();
 if(!/^[A-Z0-9]{4,32}$/.test(merchant||'')||!key)return null;
 if(!platform)return {merchant,key};
 const affiliate=env['RAFFLE_SUMUP_'+platform.toUpperCase()+'_AFFILIATE_KEY']?.trim();
 const appId=env.RAFFLE_SUMUP_ANDROID_APP_ID?.trim();
 if(!affiliate||platform==='android'&&!/^[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+$/.test(appId||''))return null;
 return {merchant,key,affiliate,appId};
}
function launch(platform,config,id,pence){
 const back=new URL(RETURN);
 back.searchParams.set('card',id);
 const amount=(pence/100).toFixed(2);
 const qs=new URLSearchParams({'affiliate-key':config.affiliate,amount,currency:'GBP',title:'Dynamo raffle','foreign-tx-id':id,'skip-screen-success':'true'});
 if(platform==='android'){
  qs.set('total',amount);
  qs.set('app-id',config.appId);
  qs.set('callback',back.href);
 }else{
  qs.set('callbacksuccess',back.href);
  back.searchParams.set('cardFailed','1');
  qs.set('callbackfail',back.href);
 }
 return 'sumupmerchant://pay/1.0?'+qs;
}
async function verify(config,attempt,fetcher=fetch){
 const url=new URL('https://api.sumup.com/v2.1/merchants/'+config.merchant+'/transactions');
 url.searchParams.set('foreign_transaction_id',attempt.id);
 const r=await fetcher(url,{headers:{Authorization:'Bearer '+config.key},redirect:'error',signal:AbortSignal.timeout(5000)});
 if(r.status===404)return {status:'unknown'};
 if(!r.ok)throw new Error('SumUp lookup unavailable');
 const t=await r.json();
 if(t.foreign_transaction_id!==attempt.id||t.currency!=='GBP'||(t.merchant_code&&t.merchant_code!==config.merchant)||
    !attempt.amount||!['number','string'].includes(typeof t.amount)||Number(t.amount)!==attempt.amount/100)return {status:'mismatch'};
 if(['FAILED','CANCELLED','REFUNDED'].includes(t.status))return {status:'failed'};
 if(t.status!=='SUCCESSFUL')return {status:'pending'};
 if(t.payment_type!=='POS'||typeof t.id!=='string'||!t.id||t.id.length>128)return {status:'mismatch'};
 return {status:'approved',transaction:t.id};
}
module.exports={settings,launch,verify};
