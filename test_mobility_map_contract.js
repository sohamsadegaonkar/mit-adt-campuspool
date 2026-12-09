'use strict';
// Local DOM/Leaflet event doubles. No browser, tiles, external services or DB.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const src=fs.readFileSync(require('node:path').join(__dirname,'mobility-ui.js'),'utf8');

function emitter(object={}){
  const listeners=new Map();
  return Object.assign(object,{
    on(type,fn){const fns=listeners.get(type)||[];fns.push(fn);listeners.set(type,fns);return this;},
    addEventListener(type,fn){this.on(type,fn);},
    emit(type,event={}){for(const fn of listeners.get(type)||[])fn(event);}
  });
}
async function fixture(){
  const doc=emitter({readyState:'complete',activeElement:null});
  const nodes=new Map();
  const id=name=>{
    if(!nodes.has(name)){
      const attrs={};
      nodes.set(name,emitter({name,attrs,classList:{toggle(){}},dataset:{},value:'',hidden:false,
        textContent:'',disabled:false,parent:null,
        setAttribute(key,value){attrs[key]=value;},
        querySelectorAll(){return this.children||[];},
        contains(node){for(let el=node;el;el=el.parent)if(el===this)return true;return false;},
        focus(){doc.activeElement=this;doc.emit('focusin',{target:this});},
        replaceChildren(){}
      }));
    }
    return nodes.get(name);
  };
  doc.getElementById=id;
  const tools=id('mobilityPositionTools');
  const nudges=Object.fromEntries(['up','down','left','right'].map(dir=>{
    const b=id('direction:'+dir);b.dataset.mobilityDirection=dir;b.parent=tools;return [dir,b];
  }));
  tools.children=Object.values(nudges);
  id('mobilityMap').parent=id('mobilityMapViewport');
  const periods=[],maps=[],posts=[],timers=new Map();
  let nextTimer=0;
  const window=emitter({
    document:doc,
    crypto:{randomUUID:()=> '00000000-0000-4000-8000-000000000000'},
    fetch:async(path,opt={})=>{
      let out={};
      if(opt.method==='POST'){
        posts.push({path,body:JSON.parse(opt.body)});
        out={intent:{intentId:'00000000-0000-4000-8000-000000000000',...posts.at(-1).body}};
      }else if(path==='/api/auth/me')out={user:{isVerified:true},csrfToken:'a'.repeat(64)};
      return {ok:true,status:200,json:async()=>out};
    },
    setTimeout(cb){const n=++nextTimer;timers.set(n,cb);return n;},
    clearTimeout(n){timers.delete(n);},
    ResizeObserver:class{
      constructor(cb){this.cb=cb;periods.push(this);}
      observe(){}
      disconnect(){this.disconnected=true;}
    },
    L:{
      divIcon:o=>o,marker:()=>({addTo(){}}),
      map(box,options){
        const m=emitter({options,center:null,
          setView([lat,lng],zoom){this.center={lat,lng};this.zoom=zoom;this.emit('moveend');return this;},
          getCenter(){return this.center;},
          getZoom(){return this.zoom;},
          project([lat,lng]){return {x:lng*1000,y:-lat*1000};},
          unproject([x,y]){return {lat:-y/1000,lng:x/1000};},
          invalidateSize(){this.center={lat:this.center.lat+.01,lng:this.center.lng};this.emit('moveend');},
          remove(){this.removed=true;this.emit('moveend');}
        });
        maps.push(m);return m;
      },
      tileLayer(){
        return emitter({addTo(map){map.tiles=this;return this;}});
      }
    }
  });
  vm.runInNewContext(src,{window});
  await new Promise(resolve=>setImmediate(resolve));
  const click=name=>id(name).emit('click');
  function open(mode,ready=true){click('mobilityPick'+mode);const m=maps.at(-1);if(ready)m.tiles.emit('load');return m;}
  function drag(map,lat,lng){
    map.emit('dragstart');map.center={lat,lng};map.emit('drag');map.emit('dragend');map.emit('moveend');
  }
  return {id,doc,nudges,periods,maps,posts,timers,click,open,drag};
}
const A={lat:18.51,lng:73.92},B0={lat:18.47,lng:74.01},B2={lat:18.48,lng:74.02};
const centre=m=>[m.getCenter().lat,m.getCenter().lng];
const confirm='mobilityConfirmPoint',back='mobilityDiscardPoint',retry='mobilityRetryMap',heading='mobilityMapTitle';

test('only deliberate placement changes the fixed-centre preview; Cancel preserves exact A/B/time',async()=>{
  const f=await fixture();
  const a=f.open('Pickup');
  assert.equal(a.options.inertia,false);
  assert.equal(f.id(confirm).disabled,true);
  a.setView([18.7,74.3],14); // Generic moveend, with no candidate or Confirm.
  assert.equal(f.id(confirm).disabled,true);
  assert.equal(f.id('mobilityCenterPin').hidden,true);
  a.emit('click',{latlng:A});assert.deepEqual(centre(a),[A.lat,A.lng]);
  f.click(confirm);
  const b=f.open('Dropoff');
  b.emit('click',{latlng:B0});f.click(confirm);
  const e=f.open('Dropoff');
  assert.deepEqual(centre(e),[B0.lat,B0.lng]);
  assert.equal(f.id('mobilityCenterPin').textContent,'B');
  f.periods.at(-1).cb();e.setView([B0.lat,B0.lng],12);
  e.setView([18.9,74.4],13); // A programmatic recenter is not placement.
  assert.deepEqual(centre(e),[B0.lat,B0.lng]);
  e.emit('dragstart');assert.equal(f.id(confirm).disabled,true);
  f.click(confirm);assert.equal(f.id('mobilityMapEditor').hidden,false);
  e.center=B2;e.emit('dragend');e.emit('moveend');
  assert.deepEqual(centre(e),[B2.lat,B2.lng]);
  assert.equal(f.id(confirm).disabled,false);
  assert.equal(f.id('mobilityCreate').disabled,true);
  const now=Date.now();
  const start=new Date(now+3600000).toISOString(),end=new Date(now+7200000).toISOString();
  f.id('mobilityEarliest').value=start;f.id('mobilityLatest').value=end;
  f.click(back);
  assert.equal(f.doc.activeElement,f.id('mobilityPickDropoff'));
  assert.equal(f.posts.length,0);
  const final=f.open('Dropoff');assert.deepEqual(centre(final),[B0.lat,B0.lng]);
  e.tiles.emit('tileerror'); // Callback from a removed map is ignored.
  assert.equal(f.id(retry).hidden,true);
  f.click(back);
  f.id('mobilityIntentForm').emit('submit',{preventDefault(){}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(f.posts,[{path:'/api/mobility/intents',
    body:{pickup:{lat:A.lat,lon:A.lng},dropoff:{lat:B0.lat,lon:B0.lng},
      earliestDeparture:start,latestDeparture:end}}]);
});

test('drag on a fresh end previews without confirming; valid explicit Confirm changes only that end',async()=>{
  const f=await fixture();
  const a=f.open('Pickup');
  a.emit('click',{latlng:A});f.click(confirm);
  const b=f.open('Dropoff');
  f.drag(b,B2.lat,B2.lng);
  assert.deepEqual(centre(b),[B2.lat,B2.lng]);
  assert.equal(f.id('mobilityDropoffSummary').textContent,'Not confirmed');
  f.click(back);
  assert.equal(f.id('mobilityDropoffSummary').textContent,'Not confirmed');
  const next=f.open('Dropoff');
  f.drag(next,B2.lat,B2.lng);f.click(confirm);
  const reopened=f.open('Dropoff');assert.deepEqual(centre(reopened),[B2.lat,B2.lng]);
  f.click(back);
  const pickup=f.open('Pickup');assert.deepEqual(centre(pickup),[A.lat,A.lng]);
  assert.equal(f.posts.length,0);
});

test('nudge focus holds during loading, goes to Retry on failure, and conditionally recovers',async()=>{
  const f=await fixture();
  let map=f.open('Dropoff');
  const east=f.nudges.right;
  east.focus();east.emit('click');
  const target=centre(map);
  map.tiles.emit('loading');
  assert.equal(f.doc.activeElement,east);
  assert.equal(east.attrs['aria-disabled'],'true');
  assert.equal(f.id('mobilityPositionTools').hidden,false);
  east.emit('click');assert.deepEqual(centre(map),target);
  assert.equal(f.id(confirm).disabled,true);
  map.tiles.emit('tileerror');
  assert.equal(f.doc.activeElement,f.id(retry));
  assert.equal(f.id('mobilityManualPickup').hidden,true);
  f.click(retry);
  assert.equal(f.doc.activeElement,f.id(heading));
  assert.equal(f.id('mobilityMapNotice').textContent,'Loading map…');
  map=f.maps.at(-1);map.tiles.emit('tileerror');
  assert.equal(f.doc.activeElement,f.id(retry));
  f.click(retry);map=f.maps.at(-1);map.tiles.emit('load');
  assert.equal(f.doc.activeElement,east);
  assert.equal(east.attrs['aria-disabled'],'false');
  assert.deepEqual(centre(map),target);
  assert.equal(f.id(confirm).disabled,false);
  map.tiles.emit('loading');map.tiles.emit('tileerror');f.click(retry);
  f.id(back).focus();map=f.maps.at(-1);map.tiles.emit('load');
  assert.equal(f.doc.activeElement,f.id(back));
  f.click(back);
  assert.equal(f.doc.activeElement,f.id('mobilityPickDropoff'));
  assert.equal(f.posts.length,0);
});

test('Confirm does not drop focus when loading disables it',async()=>{
  const f=await fixture();
  const map=f.open('Dropoff');
  map.emit('click',{latlng:B0});
  f.id(confirm).focus();map.tiles.emit('loading');
  assert.equal(f.doc.activeElement,f.id(heading));
  assert.equal(f.id(confirm).disabled,true);
  map.tiles.emit('load');assert.equal(f.doc.activeElement,f.id(confirm));
  map.tiles.emit('loading');map.tiles.emit('tileerror');
  assert.equal(f.doc.activeElement,f.id(retry));
  assert.equal(f.id(confirm).disabled,true);
});
