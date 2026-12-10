'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');
const vm=require('node:vm');

// A clock-controlled client contract test. No server, real accounts or network.
class Element extends EventTarget {
  constructor(){super();this.value='';this.textContent='';this.children=[];this.classList={toggle(){}};}
  append(...children){this.children.push(...children);}
  replaceChildren(){this.children=[];}
  setAttribute(){}
  focus(){}
  click(){this.dispatchEvent(new Event('click'));}
}
const verified={user:{isVerified:true},csrfToken:'a'.repeat(64)};
const response=(data,status=200)=>({ok:status>=200&&status<300,status,json:async()=>data});
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const defer=()=>{let resolve;return {promise:new Promise(r=>{resolve=r;}),resolve};};
async function fixture(){
  const dom=new Map(),reads=[],window=new EventTarget();
  const byId=id=>{if(!dom.has(id))dom.set(id,new Element());return dom.get(id);};
  window.document={readyState:'complete',getElementById:byId,createElement:()=>new Element()};
  window.fetch=async url=>{
    reads.push(url);
    if(url==='/api/auth/me')return window.readIdentity();
    assert.equal(url,'/api/mobility/intent');
    return response({intent:null});
  };
  window.readIdentity=()=>response(verified);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'mobility-ui.js'),'utf8'),{window,Option:Element});
  await flush();
  assert.equal(byId('mobilityIntentPanel').hidden,false);
  return {window,byId,reads,change:()=>window.dispatchEvent(new Event('campuspool:session-changed'))};
}
function draft({byId}){
  const pick=(end,query)=>{
    byId('mobilityPick'+end).click();
    const field=byId('mobilityPlaceQuery');
    field.value=query;
    field.dispatchEvent(new Event('input'));
    byId('mobilityPlaceResults').children[0].click();
  };
  byId('mobilityOneHour').click();
  pick('Pickup','peace dome');
  byId('mobilityConfirmPlace').click();
  pick('Dropoff','pune railway');
  assert.equal(byId('mobilityPickupSummary').textContent,'World Peace Dome');
  assert.equal(byId('mobilitySelectedPlace').textContent,'Pune Railway Station');
  assert.notEqual(byId('mobilityLatest').value,'');
}
function cleared({byId},panelHidden){
  for(const key of ['PickupLat','PickupLon','DropoffLat','DropoffLon','Earliest','Latest','PlaceQuery']){
    assert.equal(byId('mobility'+key).value,'',key);
  }
  for(const type of ['Pickup','Dropoff'])assert.equal(byId('mobility'+type+'Summary').textContent,'Not selected');
  assert.equal(byId('mobilitySelectedPlace').textContent,'No place selected');
  assert.equal(byId('mobilityPlaceResults').children.length,0);
  assert.equal(byId('mobilityPlaceEditor').hidden,true);
  assert.equal(byId('mobilityMap').hidden,true);
  assert.equal(byId('mobilityIntentPanel').hidden,panelHidden);
  assert.equal(byId('mobilityCreate').disabled,true);
}
test('the normal account-change event clears ride entry synchronously, before a delayed successful refresh',async()=>{
  const f=await fixture();draft(f);
  const next=defer();f.window.readIdentity=()=>next.promise;
  f.change();cleared(f,true);
  next.resolve(response(verified));await flush();cleared(f,false);
});
test('the normal sign-out event keeps ride entry empty when the refresh has no signed-in user',async()=>{
  const f=await fixture();draft(f);
  const next=defer();f.window.readIdentity=()=>next.promise;
  f.change();cleared(f,true);
  next.resolve(response({},401));await flush();cleared(f,true);
});
test('an ordinary refresh within the same session keeps the current draft and editor',async()=>{
  const f=await fixture();draft(f);
  f.byId('mobilityRefresh').click();await flush();
  assert.equal(f.byId('mobilityPickupSummary').textContent,'World Peace Dome');
  assert.equal(f.byId('mobilitySelectedPlace').textContent,'Pune Railway Station');
  assert.notEqual(f.byId('mobilityLatest').value,'');
  assert.equal(f.byId('mobilityPlaceEditor').hidden,false);
});
test('a refresh from before sign-out cannot reopen ride entry',async()=>{
  const f=await fixture();draft(f);
  const prior=defer();
  f.window.readIdentity=()=>prior.promise;
  f.byId('mobilityRefresh').click();
  f.window.readIdentity=()=>response({},401);
  f.change();await flush();cleared(f,true);
  const readCount=f.reads.length;
  prior.resolve(response(verified));await flush();
  assert.equal(f.reads.length,readCount);
  cleared(f,true);
});
