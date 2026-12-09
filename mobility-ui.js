'use strict';
/**
 * Staging-only, server-feature-gated mobility UI.
 * No exact location is stored in localStorage, cookies or URL parameters.
 * Never interprets geometric suggestions as route-verified or reserved seats.
 */
(function (root) {
  const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const RIDE_ID=/^ride_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const HOUR=3600000, DAY=24*HOUR;
  function buildIntentPayload(values, now=Date.now()){
    function location(prefix){
      const lat=Number(values[prefix+'Lat']), lon=Number(values[prefix+'Lon']);
      if(values[prefix+'Lat']===''||values[prefix+'Lon']===''||
         !Number.isFinite(lat)||!Number.isFinite(lon)||
         lat<6||lat>37||lon<68||lon>98)throw Error('Choose valid coordinates in India for both locations.');
      return {lat,lon};
    }
    const pickup=location('pickup'),dropoff=location('dropoff');
    const earliest=new Date(values.earliest),latest=new Date(values.latest);
    const start=earliest.getTime(),end=latest.getTime();
    if(!values.earliest||!values.latest||!Number.isFinite(start)||!Number.isFinite(end)||
       start<now-10*60000||start>now+7*DAY||
       end<=start||end-start>3*HOUR||end>now+7*DAY+3*HOUR)
      throw Error('Choose a future departure window of up to 3 hours, within the next 7 days.');
    return {pickup,dropoff,earliestDeparture:earliest.toISOString(),latestDeparture:latest.toISOString()};
  }
  function buildDriverRouteInput(values,now=Date.now()){
    const departure=new Date(values.departureAt);
    if(!values.departureAt||!Number.isFinite(departure.getTime())||
       departure.getTime()<now-10*60000||departure.getTime()>now+7*DAY)
      throw Error('Choose a valid exact departure within the next 7 days for matching.');
    // Reuse the same strict coordinate/window checks for both sides of matching.
    const intent=buildIntentPayload({...values,
      earliest:departure.toISOString(),latest:new Date(departure.getTime()+60000).toISOString()},now);
    return {pickupCoordinates:intent.pickup,destinationCoordinates:intent.dropoff,
      departureAt:intent.earliestDeparture};
  }
  function candidateView(item){
    if(!item || !RIDE_ID.test(String(item.rideId||'')) ||
       item.candidateOnly!==true || item.roadRouteVerificationRequired!==true)
      return null;
    const fare=Number(item.studentFare),seats=Number(item.seatsLeft);
    const pickup=Number(item.pickupDistanceMeters),dropoff=Number(item.dropoffDistanceMeters);
    const when=new Date(item.departureAt);
    if(!['Bike','Car'].includes(item.vehicle) ||
       !Number.isFinite(fare)||fare<0||!Number.isInteger(seats)||seats<1||
       !Number.isFinite(pickup)||pickup<0||pickup>1500||
       !Number.isFinite(dropoff)||dropoff<0||dropoff>1500||
       !Number.isFinite(when.getTime()))return null;
    return {rideId:item.rideId,vehicle:item.vehicle,studentFare:fare,
      seatsLeft:seats,pickupDistanceMeters:Math.round(pickup),
      dropoffDistanceMeters:Math.round(dropoff),
      departureLabel:when.toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'})};
  }
  function failureMessage(status){
    if(status===401||status===403)return 'Sign in with your verified campus account to continue.';
    if(status===409)return 'An active travel request already exists. Refresh your request below.';
    if(status===429)return 'You have reached the matching search limit. Try again later.';
    if(status===404)return 'This request or ride is no longer available.';
    return 'The request could not be completed. Check your connection and try again.';
  }
  const exported={buildIntentPayload,buildDriverRouteInput,candidateView,failureMessage};
  if(typeof module!=='undefined'&&module.exports)module.exports=exported;
  if(!root || !root.document || !root.fetch)return;

  root.CampusPoolMobilityBuildRoute=buildDriverRouteInput;
  const document=root.document;
  const byId=id=>document.getElementById(id);
  const state={enabled:false,csrf:null,intent:null,busy:false,map:null,
    mapTimer:null,mapResize:null,mapStatus:'idle',editing:null,
    confirmed:{Pickup:null,Dropoff:null},requestSeq:0};
  const directions={up:[-1,0],down:[1,0],left:[0,-1],right:[0,1]};
  const mapOrigin=[18.5103,73.9232]; // Viewport only, never a selected location.
  function message(text){const node=byId('mobilityStatus');if(node)node.textContent=text;}
  function pointKind(mode){return mode==='Pickup'?'pickup':'drop-off';}
  function toPoint(lat,lon){
    if(lat===''||lon==='')return null;
    lat=Number(lat);lon=Number(lon);
    if(!Number.isFinite(lat)||!Number.isFinite(lon)||lat<6||lat>37||lon<68||lon>98)return null;
    return {lat:Number(lat.toFixed(6)),lon:Number(lon.toFixed(6))};
  }
  function updateSave(){
    const save=byId('mobilityCreate');
    if(save)save.disabled=state.busy||!!state.editing||!state.confirmed.Pickup||!state.confirmed.Dropoff;
  }
  function updatePointRows(){
    for(const mode of ['Pickup','Dropoff']){
      const label=pointKind(mode);
      byId('mobility'+mode+'Summary').textContent=state.confirmed[mode]?'Confirmed · Pinned location':'Not confirmed';
      const button=byId('mobilityPick'+mode);
      button.textContent=(state.confirmed[mode]?'Edit ':'Choose ')+label;
      button.setAttribute('aria-expanded',String(state.editing?.mode===mode));
    }
    updateSave();
  }
  function stopMapTimer(){
    if(state.mapTimer!==null)root.clearTimeout(state.mapTimer);
    state.mapTimer=null;
  }
  function teardownMap(){
    stopMapTimer();
    state.mapResize?.disconnect();
    state.mapResize=null;
    const map=state.map;
    state.map=null;
    if(map)map.remove();
    byId('mobilityMapViewport').hidden=true;
  }
  function closeEditor(restoreFocus=false){
    const mode=state.editing?.mode;
    state.editing=null;
    state.mapStatus='idle';
    teardownMap();
    byId('mobilityMapEditor').hidden=true;
    byId('mobilityMapNotice').textContent='';
    for(const id of ['mobilityPickupLat','mobilityPickupLon']){
      const input=byId(id);input.value='';input.disabled=true;
    }
    updatePointRows();
    if(restoreFocus&&mode)byId('mobilityPick'+mode).focus();
  }
  function clearLocations(){
    state.confirmed={Pickup:null,Dropoff:null};
    closeEditor();
    for(const id of ['mobilityEarliest','mobilityLatest']){
      const el=byId(id);if(el)el.value='';
    }
  }
  function clearDriverRoute(){
    for(const id of ['offerMobilityPickupLat','offerMobilityPickupLon',
      'offerMobilityDropoffLat','offerMobilityDropoffLon','offerMobilityDepartureAt']){
      const element=byId(id);if(element)element.value='';
    }
    const checkbox=byId('offerMobilityOptIn');if(checkbox)checkbox.checked=false;
    const fields=byId('offerMobilityFields');if(fields)fields.hidden=true;
  }
  function setEnabled(enabled){
    const panel=byId('mobilityIntentPanel');
    if(!panel)return;
    panel.hidden=!enabled;panel.classList.toggle('hidden',!enabled);
    const driverPanel=byId('offerMobilityGeoSection');
    if(driverPanel){driverPanel.hidden=!enabled;driverPanel.classList.toggle('hidden',!enabled);}
    state.enabled=enabled;
    if(!enabled){
      state.intent=null;state.csrf=null;state.requestSeq++;
      clearLocations();
      clearDriverRoute();
      byId('mobilityMatches').replaceChildren();
      byId('mobilityWindow').textContent='';
      byId('mobilityActive').hidden=true;
      byId('mobilityIntentForm').hidden=false;
      if(state.map){state.map.remove();state.map=null;state.mode=null;}
      byId('mobilityMapViewport').hidden=true;
      message('');
    }
  }
  function setBusy(value){
    state.busy=value;
    updateSave();
    for(const id of ['mobilityCancel','mobilitySearch']){
      const button=byId(id);if(button)button.disabled=value;
    }
  }
  async function request(path,options={}){
    const res=await root.fetch(path,{credentials:'same-origin',cache:'no-store',...options});
    let data={};try{data=await res.json();}catch(_){}
    return {status:res.status,ok:res.ok,data};
  }
  function renderIntent(){
    const active=!!state.intent;
    byId('mobilityIntentForm').hidden=active;
    byId('mobilityActive').hidden=!active;
    byId('mobilityMatches').replaceChildren();
    if(active){
      clearLocations();
      const dates=[state.intent.earliestDeparture,state.intent.latestDeparture]
        .map(x=>new Date(x).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'}));
      byId('mobilityWindow').textContent=dates.join(' – ');
      message('Travel request saved privately. Search for candidate rides when ready.');
    }else{
      byId('mobilityWindow').textContent='';
      message('Choose pickup, drop-off and a departure window to search.');
    }
  }
  function renderMatches(items){
    const container=byId('mobilityMatches');
    container.replaceChildren();
    if(!Array.isArray(items))return message('Matching service returned an invalid response.');
    const accepted=items.slice(0,10).map(candidateView).filter(Boolean);
    if(!accepted.length){message('No matching rides yet. Try again later or browse available rides.');return;}
    message(accepted.length+' geometric candidate(s) found. Distances are straight-line estimates, not safe walking routes.');
    for(const match of accepted){
      const card=document.createElement('article');
      card.className='rounded-xl border border-slate-700 bg-slate-950 p-3 space-y-2';
      const headline=document.createElement('p');
      headline.className='font-bold text-white text-sm';
      headline.textContent=match.vehicle+' · ₹'+match.studentFare+' per seat · '+match.seatsLeft+' seat(s) left';
      const info=document.createElement('p');
      info.className='text-xs text-slate-300';
      info.textContent=match.departureLabel+' · pickup ~'+match.pickupDistanceMeters+
        ' m · drop-off ~'+match.dropoffDistanceMeters+' m';
      const warning=document.createElement('p');
      warning.className='text-xs text-amber-300';
      warning.textContent='Unverified road route. No seat is reserved.';
      const button=document.createElement('button');
      button.type='button';
      button.className='rounded-lg bg-brand-600 hover:bg-brand-500 text-white font-semibold text-xs px-3 py-2';
      button.textContent='View ride & booking options';
      button.addEventListener('click',async()=>{
        // Only navigate through the existing booking flow and its restrictions.
        // Never reserve a seat directly from a candidate result.
        try {
          if(typeof root.CampusPoolMobilityBookCandidate==='function' &&
             await root.CampusPoolMobilityBookCandidate(match.rideId))return;
        } catch (_) {}
        message('This candidate is not in the current ride feed. Browse available rides and refresh.');
        byId('ridesGridContainer')?.scrollIntoView({behavior:'smooth',block:'start'});
      });
      card.append(headline,info,warning,button);
      container.append(card);
    }
  }
  async function refresh(){
    const seq=++state.requestSeq;
    try{
      const me=await request('/api/auth/me');
      if(seq!==state.requestSeq)return;
      if(!me.ok||me.data?.user?.isVerified!==true||
         !/^[a-f0-9]{64}$/i.test(me.data?.csrfToken||'')){setEnabled(false);return;}
      const response=await request('/api/mobility/intent');
      if(seq!==state.requestSeq)return;
      // Feature-disabled 404 and unauthorized users must not see the form.
      if(!response.ok){setEnabled(false);return;}
      state.csrf=me.data.csrfToken;
      setEnabled(true);
      state.intent=response.data?.intent||null;
      renderIntent();
    }catch(_){if(seq===state.requestSeq)setEnabled(false);}
  }
  // Session refresh/logout invalidates all in-flight responses. Browser state
  // must never be rebuilt from a request started for an earlier session.
  function isCurrentRequest(epoch){return state.enabled && epoch===state.requestSeq;}
  function values(){
    const read=id=>byId(id)?.value ?? '';
    return {pickupLat:state.confirmed.Pickup?.lat??'',pickupLon:state.confirmed.Pickup?.lon??'',
      dropoffLat:state.confirmed.Dropoff?.lat??'',dropoffLon:state.confirmed.Dropoff?.lon??'',
      earliest:read('mobilityEarliest'),latest:read('mobilityLatest')};
  }
  async function post(path,body){
    if(!state.csrf)throw Error('Session expired');
    // The key provides compatibility with the separate idempotency branch;
    // this UI never blindly retries an ambiguous write with a fresh key.
    return request(path,{method:'POST',headers:{'Content-Type':'application/json',
      'X-CSRF-Token':state.csrf,'Idempotency-Key':root.crypto.randomUUID()},
      body:JSON.stringify(body)});
  }
  async function onCreate(event){
    event.preventDefault();if(state.busy||!state.enabled||state.intent)return;
    if(state.editing||!state.confirmed.Pickup||!state.confirmed.Dropoff){
      message('Confirm pickup and drop-off before saving your request.');return;
    }
    let payload;
    try{payload=buildIntentPayload(values());}
    catch(err){message(err.message);return;}
    const epoch=state.requestSeq;
    setBusy(true);
    try{
      const res=await post('/api/mobility/intents',payload);
      if(!isCurrentRequest(epoch))return;
      if(res.ok && UUID.test(res.data?.intent?.intentId||'')){
        clearLocations();state.intent=res.data.intent;renderIntent();
      }else{message(failureMessage(res.status));if(res.status===409)await refresh();}
    }catch(_){if(isCurrentRequest(epoch))message('Request status is uncertain. Check your active request before trying again.');}
    finally{setBusy(false);}
  }
  async function onCancel(){
    if(state.busy||!state.intent||!state.enabled)return;
    const epoch=state.requestSeq;
    setBusy(true);
    try{
      const res=await post('/api/mobility/intents/cancel',{intentId:state.intent.intentId});
      if(!isCurrentRequest(epoch))return;
      if(res.ok){state.intent=null;clearLocations();renderIntent();}
      else message(failureMessage(res.status));
    }catch(_){if(isCurrentRequest(epoch))message('Cancellation status is uncertain. Refresh to verify before retrying.');}
    finally{setBusy(false);}
  }
  async function onSearch(){
    if(state.busy||!state.intent||!state.enabled)return;
    const epoch=state.requestSeq;
    setBusy(true);
    try{
      const res=await request('/api/mobility/matches?intentId='+encodeURIComponent(state.intent.intentId));
      if(!isCurrentRequest(epoch))return;
      if(res.ok&&res.data?.routeVerificationRequired===true)renderMatches(res.data.candidates);
      else message(failureMessage(res.status));
    }catch(_){if(isCurrentRequest(epoch))message('Matching search failed. Try again later.');}
    finally{setBusy(false);}
  }
  function mapNotice(text){byId('mobilityMapNotice').textContent=text;}
  function manualPoint(){
    return toPoint(byId('mobilityPickupLat').value,byId('mobilityPickupLon').value);
  }
  function nudgeButtons(){
    return byId('mobilityPositionTools').querySelectorAll('[data-mobility-direction]');
  }
  function renderEditor(){
    const {mode,candidate,dragging}=state.editing;
    const failed=state.mapStatus==='failed';
    const ready=state.mapStatus==='ready';
    const available=ready&&!dragging;
    const manual=failed&&mode==='Pickup';
    const label=pointKind(mode);
    byId('mobilityMapEditor').classList.toggle('is-map-unavailable',failed);
    byId('mobilityMapViewport').hidden=failed;
    const guide=byId('mobilityCenterPin');
    guide.hidden=failed||(!candidate&&!dragging);
    guide.textContent=mode==='Pickup'?'A':'B';
    guide.classList.toggle('is-dropoff',mode==='Dropoff');
    byId('mobilityPositionTools').hidden=failed;
    for(const button of nudgeButtons())button.setAttribute('aria-disabled',String(!available));
    byId('mobilityRetryMap').hidden=!failed;
    byId('mobilityManualPickup').hidden=!manual;
    for(const id of ['mobilityPickupLat','mobilityPickupLon'])byId(id).disabled=!manual;
    const confirm=byId('mobilityConfirmPoint');
    const blocksConfirm=!(available&&candidate)&&!(manual&&manualPoint());
    if(!failed&&!ready&&blocksConfirm&&!confirm.disabled&&document.activeElement===confirm){
      state.editing.loadingFocus=true;
      byId('mobilityMapTitle').focus();
    }
    confirm.disabled=blocksConfirm;
    confirm.textContent='Confirm '+label;
    if(failed){
      mapNotice(manual?'Map unavailable. Retry or enter pickup coordinates manually.':
        'Map unavailable. Retry or go back. Drop-off must be chosen on a working map.');
    }else if(!ready){
      mapNotice('Loading map…');
    }else if(!dragging){
      mapNotice(candidate?'Pin preview selected. Confirm '+label+' to keep it.':
        'Nothing selected yet. Choose a location to preview it.');
    }
  }
  function pinIcon(mode){
    return root.L.divIcon({className:'mobility-map-pin'+(mode==='Dropoff'?' is-dropoff':''),
      html:mode==='Pickup'?'A':'B',iconSize:[30,30],iconAnchor:[15,15]});
  }
  function syncMapCenter(map,edit){
    if(state.map!==map||state.editing!==edit||edit.dragging||edit.recentring||
       state.mapStatus==='failed')return;
    const target=edit.candidate?[edit.candidate.lat,edit.candidate.lon]:mapOrigin;
    const center=map.getCenter();
    if(Math.abs(center.lat-target[0])<1e-7&&Math.abs(center.lng-target[1])<1e-7)return;
    // Generic map events reconcile the viewport to the recorded point; they
    // never create or mutate that point. Guard nested setView events.
    edit.recentring=true;
    try{map.setView(target,map.getZoom(),{animate:false,reset:true});}
    finally{edit.recentring=false;}
  }
  function preview(point){
    const edit=state.editing,map=state.map;
    if(!edit||!map||edit.dragging||state.mapStatus!=='ready')return;
    if(!point){mapNotice('Choose a location within India.');return;}
    edit.candidate=point;
    syncMapCenter(map,edit);
    renderEditor();
  }
  function nudge(direction){
    if(!state.editing||state.editing.dragging||state.mapStatus!=='ready'||!directions[direction])return;
    const c=state.editing.candidate;
    const start=state.map.project(c?[c.lat,c.lon]:mapOrigin);
    const [dy,dx]=directions[direction];
    const moved=state.map.unproject([start.x+dx*16,start.y+dy*16]);
    preview(toPoint(moved.lat,moved.lng));
  }
  function markMapUnavailable(){
    const edit=state.editing;
    if(!edit||state.mapStatus==='failed')return;
    const active=document.activeElement;
    const tools=byId('mobilityPositionTools');
    const title=byId('mobilityMapTitle');
    const retry=byId('mobilityRetryMap');
    const confirm=byId('mobilityConfirmPoint');
    if([...nudgeButtons()].includes(active))edit.returnNudge=active;
    const recoverFocus=tools.contains(active)||byId('mobilityMapViewport').contains(active)||
      (active===title&&(edit.retrying||edit.loadingFocus))||active===confirm;
    stopMapTimer();
    edit.dragging=false;
    edit.retrying=false;
    edit.loadingFocus=false;
    state.mapStatus='failed';
    renderEditor();
    if(recoverFocus)retry.focus();
  }
  function loadPickerMap(){
    const edit=state.editing;
    teardownMap();
    const box=byId('mobilityMap');
    state.mapStatus='loading';
    renderEditor();
    if(!root.L){markMapUnavailable();return;}
    try{
      // No kinetic pan: dragend is the actual final displayed centre.
      const map=root.L.map(box,{keyboard:false,scrollWheelZoom:false,inertia:false,
        boxZoom:false,doubleClickZoom:'center',touchZoom:'center',
        trackResize:typeof root.ResizeObserver!=='function',minZoom:4,maxZoom:18});
      state.map=map;
      const current=edit.candidate;
      const sameEdit=()=>state.map===map&&state.editing===edit;
      map.setView(current?[current.lat,current.lon]:mapOrigin,current?14:12);
      const otherMode=edit.mode==='Pickup'?'Dropoff':'Pickup';
      const other=state.confirmed[otherMode];
      if(other)root.L.marker([other.lat,other.lon],{
        icon:pinIcon(otherMode),interactive:false,keyboard:false}).addTo(map);
      map.on('click',event=>{if(sameEdit())preview(toPoint(event.latlng.lat,event.latlng.lng));});
      map.on('dragstart',()=>{
        if(!sameEdit()||state.mapStatus!=='ready')return;
        edit.dragging=true;
        renderEditor();
      });
      map.on('dragend',()=>{
        if(!sameEdit()||!edit.dragging)return;
        edit.dragging=false;
        // Landing elsewhere is explicit only after Leaflet's user drag pair.
        const landed=map.getCenter();
        const point=toPoint(landed.lat,landed.lng);
        if(point&&state.mapStatus!=='failed')edit.candidate=point;
        syncMapCenter(map,edit);
        renderEditor();
        if(!point&&state.mapStatus==='ready')mapNotice('Choose a location within India.');
      });
      map.on('moveend',()=>syncMapCenter(map,edit));
      const layer=root.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
        attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        maxZoom:18,updateWhenIdle:true
      });
      const waitForTiles=()=>{
        if(!sameEdit()||state.mapStatus==='failed')return;
        state.mapStatus='loading';renderEditor();stopMapTimer();
        state.mapTimer=root.setTimeout(()=>{if(sameEdit())markMapUnavailable();},8000);
      };
      layer.on('loading',waitForTiles);
      layer.on('tileerror',()=>{if(sameEdit())markMapUnavailable();});
      layer.on('load',()=>{
        if(!sameEdit()||state.mapStatus==='failed')return;
        stopMapTimer();state.mapStatus='ready';renderEditor();
        const confirm=byId('mobilityConfirmPoint');
        const restore=document.activeElement===byId('mobilityMapTitle')&&
          ((edit.retrying&&edit.returnNudge)||(edit.loadingFocus&&!confirm.disabled&&confirm));
        edit.retrying=false;edit.returnNudge=null;edit.loadingFocus=false;
        if(restore)restore.focus();
      });
      waitForTiles();layer.addTo(map);
      if(typeof root.ResizeObserver==='function'){
        state.mapResize=new root.ResizeObserver(()=>{
          if(sameEdit()&&state.mapStatus!=='failed'){
            map.invalidateSize({pan:true,animate:false});
            syncMapCenter(map,edit);
          }
        });
        state.mapResize.observe(box);
      }
    }catch(_){markMapUnavailable();}
  }
  function chooseOnMap(mode){
    if(!state.enabled||state.busy||state.intent)return;
    if(state.editing?.mode===mode){byId('mobilityMapTitle').focus();return;}
    if(state.editing)closeEditor();
    const saved=state.confirmed[mode];
    state.editing={mode,candidate:saved?{...saved}:null,dragging:false,recentring:false,
      retrying:false,returnNudge:null,loadingFocus:false};
    byId('mobilityMapEditor').hidden=false;
    byId('mobilityMapTitle').textContent='Set your '+pointKind(mode);
    updatePointRows();
    loadPickerMap();
    byId('mobilityMapTitle').focus();
  }
  function confirmPoint(){
    if(!state.editing||state.busy||!state.enabled)return;
    const {mode,candidate,dragging}=state.editing;
    if(dragging)return;
    const point=state.mapStatus==='ready'?candidate:
      state.mapStatus==='failed'&&mode==='Pickup'?manualPoint():null;
    if(!point)return;
    state.confirmed[mode]={...point};
    closeEditor(true);
    message((mode==='Pickup'?'Pickup':'Drop-off')+' confirmed. Your request has not been saved.');
  }
  function boot(){
    if(!byId('mobilityIntentPanel'))return;
    byId('mobilityIntentForm').addEventListener('submit',onCreate);
    byId('mobilityCancel').addEventListener('click',onCancel);
    byId('mobilitySearch').addEventListener('click',onSearch);
    byId('mobilityRefresh').addEventListener('click',refresh);
    byId('mobilityPickPickup').addEventListener('click',()=>chooseOnMap('Pickup'));
    byId('mobilityPickDropoff').addEventListener('click',()=>chooseOnMap('Dropoff'));
    byId('mobilityConfirmPoint').addEventListener('click',confirmPoint);
    byId('mobilityDiscardPoint').addEventListener('click',()=>closeEditor(true));
    byId('mobilityRetryMap').addEventListener('click',()=>{
      if(!state.editing||state.mapStatus!=='failed')return;
      state.editing.retrying=true;
      byId('mobilityMapTitle').focus(); // Move before hiding Retry.
      loadPickerMap();
    });
    for(const id of ['mobilityPickupLat','mobilityPickupLon'])
      byId(id).addEventListener('input',()=>{if(state.editing)renderEditor();});
    document.addEventListener('focusin',event=>{
      const edit=state.editing;
      if(edit&&event.target!==byId('mobilityRetryMap')&&event.target!==byId('mobilityMapTitle')){
        edit.returnNudge=null;edit.loadingFocus=false;
      }
    });
    for(const button of nudgeButtons())
      button.addEventListener('click',()=>nudge(button.dataset.mobilityDirection));
    byId('mobilityMap').addEventListener('keydown',event=>{
      const key=event.key.slice(5).toLowerCase();
      if(event.target!==byId('mobilityMap')||!event.key.startsWith('Arrow')||!directions[key])return;
      event.preventDefault();
      nudge(key);
    });
    byId('mobilityMapEditor').addEventListener('keydown',event=>{
      if(event.key==='Escape'&&!event.defaultPrevented){event.preventDefault();closeEditor(true);}
    });
    byId('offerMobilityOptIn')?.addEventListener('change',event=>{
      const enabled=state.enabled&&event.currentTarget.checked;
      byId('offerMobilityFields').hidden=!enabled;
      if(!enabled)clearDriverRoute();
    });
    byId('offerRideForm')?.addEventListener('reset',()=>root.setTimeout(clearDriverRoute,0));
    root.addEventListener('campuspool:session-changed',()=>{
      clearLocations();
      refresh();
    });
    updatePointRows();
    refresh();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);
  else boot();
})(typeof window!=='undefined'?window:null);
