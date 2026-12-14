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
  // Public reference points, not verified entrances or stopping bays.
  // OpenStreetMap contributors (ODbL), extracted from the pinned Pune
  // Protomaps 2026-12-06 archive. See the ride redesign task record.
  const places = Object.freeze([
    ['World Peace Dome',18.492443,74.025530,['mit adt','mit world peace dome','loni kalbhor'],'dome'],
    ['Loni Railway Station',18.490848,74.020810,['loni station','loni kalbhor railway station']],
    ['Pune Railway Station',18.529760,73.872408,['pune station','pune junction']],
    ['Hadapsar Gadital PMPML Bus Stand',18.500351,73.939273,['hadapsar gadital bus stop','hadapsar']],
    ['Swargate MSRTC Bus Stand',18.499941,73.858906,['swargate bus stand','swargate']],
    ['EON Circle, Kharadi',18.553961,73.950023,['eon circle','kharadi']],
    ['Pune International Airport',18.580374,73.918226,['pune airport','lohegaon']],
  ].map(([label,lat,lon,aliases,model])=>Object.freeze({label,lat,lon,aliases:Object.freeze(aliases),model})));
  function placeKey(value){
    return String(value??'').normalize('NFKD').replace(/\p{M}/gu,'').toLocaleLowerCase('en-IN')
      .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  }
  function isPublicName(value){
    return typeof value==='string' && value.trim().length<=120 && /\p{L}/u.test(value) &&
      !/[<>\x00-\x1f\x7f]/.test(value) &&
      !/^\s*(?:lat(?:itude)?|lon(?:gitude)?|lng|gps|coords?)\b/i.test(value) &&
      !/[+-]?\d{1,3}\.\d{3,}\s*[,; ]\s*[+-]?\d{1,3}\.\d{3,}/.test(value);
  }
  function findPlace(label){
    const key=placeKey(label);
    // Only exact known names or explicit aliases map to a location. A
    // generic neighbourhood search hit is not proof of a specific pickup.
    return places.find(place=>placeKey(place.label)===key ||
      place.aliases.some(alias=>placeKey(alias)===key && !['mit adt','hadapsar','kharadi','swargate','lohegaon','loni kalbhor'].includes(key))) || null;
  }
  function suggestPlaces(query){
    const key=placeKey(query).slice(0,80);
    if(!key)return places.slice(0,2);
    if(key.length<2||!/\p{L}/u.test(key))return [];
    const tokens=key.split(' ');
    return places.filter(place=>{
      const words=placeKey([place.label,...place.aliases].join(' ')).split(' ');
      return tokens.every(token=>words.some(word=>word.startsWith(token)));
    }).slice(0,5);
  }
  function puneInstant(value){
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))return '';
    const wall=new Date(value+'Z');
    if(!Number.isFinite(wall.getTime()) || wall.toISOString().slice(0,16)!==value)return '';
    return new Date(wall.getTime()-330*60000).toISOString();
  }
  function toPuneInput(date){return new Date(date.getTime()+330*60000).toISOString().slice(0,16);}
  const namedPlaces=Object.freeze({find:findPlace,suggest:suggestPlaces,isPublicName,puneInstant});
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
  const exported={buildIntentPayload,buildDriverRouteInput,candidateView,failureMessage,namedPlaces};
  if(typeof module!=='undefined'&&module.exports)module.exports=exported;
  if(!root || !root.document || !root.fetch)return;

  root.CampusPoolMobilityBuildRoute=buildDriverRouteInput;
  root.CampusPoolNamedPlaces=namedPlaces;
  const document=root.document;
  const byId=id=>document.getElementById(id);
  const state={enabled:false,csrf:null,intent:null,busy:false,map:null,mark:null,models:null,
    mode:null,pending:null,confirmed:{Pickup:null,Dropoff:null},minimized:false,expanded:false,requestSeq:0,sessionEpoch:0};
  // The isolated QA gateway may supply its same-origin archive lookup.
  const lookupPinAddress=null;
  function message(text){const node=byId('mobilityStatus');if(node)node.textContent=text;}
  function saveMessage(text){const node=byId('mobilitySaveStatus');if(node)node.textContent=text;}
  function editingButton(){return state.mode?byId('mobilityPick'+state.mode):null;}
  function closePlace(restore=true){
    const trigger=editingButton();
    state.mode=null;state.pending=null;state.minimized=false;state.expanded=false;
    if(state.mark)state.mark.remove();
    state.mark=null;
    if(state.map){state.map.stop();state.map.remove();state.map=null;state.models=null;}
    byId('mobilityMapProblem').hidden=true;
    byId('mobilityMapProblem').textContent='';
    byId('mobilityPlaceQuery').value='';
    byId('mobilityPlaceResults').replaceChildren();
    renderEditor();
    if(restore)trigger?.focus();
  }
  function clearLocations(){
    state.confirmed={Pickup:null,Dropoff:null};
    for(const end of ['Pickup','Dropoff'])for(const field of ['Lat','Lon'])byId('mobility'+end+field).value='';
    for(const id of ['mobilityEarliest','mobilityLatest'])byId(id).value='';
    saveMessage('');
    closePlace(false);
  }
  function clearDriverRoute(){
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
      message('');
    }
  }
  function setBusy(value){
    state.busy=value;
    for(const id of ['mobilityCancel','mobilitySearch']){
      const button=byId(id);if(button)button.disabled=value;
    }
    renderEditor();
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
      const dates=[state.intent.earliestDeparture,state.intent.latestDeparture]
        .map(x=>new Date(x).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}));
      byId('mobilityWindow').textContent=dates.join(' – ')+' IST';
      message('Travel request saved privately. Search for candidate rides when ready.');
    }else{
      byId('mobilityWindow').textContent='';
      message('');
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
  function onSessionChanged(){
    // Hide and discard the previous session's draft before we await fresh state.
    state.sessionEpoch++;
    setEnabled(false);
    setBusy(false);
    refresh();
  }
  // Session refresh/logout invalidates all in-flight responses. Browser state
  // must never be rebuilt from a request started for an earlier session.
  function isCurrentRequest(epoch){return state.enabled && epoch===state.requestSeq;}
  function values(){
    const read=id=>byId(id)?.value ?? '';
    return {pickupLat:read('mobilityPickupLat'),pickupLon:read('mobilityPickupLon'),
      dropoffLat:read('mobilityDropoffLat'),dropoffLon:read('mobilityDropoffLon'),
      earliest:puneInstant(read('mobilityEarliest')),latest:puneInstant(read('mobilityLatest'))};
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
    event.preventDefault();if(state.busy||!state.enabled||state.intent||state.mode)return;
    saveMessage('');
    if(!state.confirmed.Pickup||!state.confirmed.Dropoff){saveMessage('Confirm both places before saving.');return;}
    let payload;
    try{payload=buildIntentPayload(values());}
    catch(err){saveMessage(err.message);return;}
    const epoch=state.requestSeq, session=state.sessionEpoch;
    setBusy(true);
    try{
      const res=await post('/api/mobility/intents',payload);
      if(!isCurrentRequest(epoch))return;
      if(res.ok && UUID.test(res.data?.intent?.intentId||'')){
        clearLocations();state.intent=res.data.intent;renderIntent();
      }else{saveMessage(failureMessage(res.status));if(res.status===409)await refresh();}
    }catch(_){if(isCurrentRequest(epoch))saveMessage('No confirmation came back. Refresh the request before trying again.');}
    finally{if(session===state.sessionEpoch)setBusy(false);}
  }
  async function onCancel(){
    if(state.busy||!state.intent||!state.enabled)return;
    const epoch=state.requestSeq, session=state.sessionEpoch;
    setBusy(true);
    try{
      const res=await post('/api/mobility/intents/cancel',{intentId:state.intent.intentId});
      if(!isCurrentRequest(epoch))return;
      if(res.ok){state.intent=null;clearLocations();renderIntent();}
      else message(failureMessage(res.status));
    }catch(_){if(isCurrentRequest(epoch))message('Cancellation status is uncertain. Refresh to verify before retrying.');}
    finally{if(session===state.sessionEpoch)setBusy(false);}
  }
  async function onSearch(){
    if(state.busy||!state.intent||!state.enabled)return;
    const epoch=state.requestSeq, session=state.sessionEpoch;
    setBusy(true);
    try{
      const res=await request('/api/mobility/matches?intentId='+encodeURIComponent(state.intent.intentId));
      if(!isCurrentRequest(epoch))return;
      if(res.ok&&res.data?.routeVerificationRequired===true)renderMatches(res.data.candidates);
      else message(failureMessage(res.status));
    }catch(_){if(isCurrentRequest(epoch))message('Matching search failed. Try again later.');}
    finally{if(session===state.sessionEpoch)setBusy(false);}
  }
  function placeLabel(id,text){
    const node=byId(id);
    if(node.textContent!==text)node.textContent=text;
  }
  function renderEditor(){
    const active=!!state.mode;
    for(const end of ['Pickup','Dropoff']){
      const confirmed=state.confirmed[end];
      placeLabel('mobility'+end+'Summary',confirmed?.label||'Not selected');
      const btn=byId('mobilityPick'+end);
      btn.textContent=(confirmed?'Change ':'Choose ')+(end==='Pickup'?'pickup':'drop-off');
      btn.setAttribute('aria-expanded',String(state.mode===end));
    }
    byId('mobilityPlaceEditor').hidden=!active;
    const selectionFooter=byId('mobilitySelectionFooter');
    if(selectionFooter)selectionFooter.hidden=!active;
    byId('mobilityMapIntro').hidden=active;
    byId('mobilityMapTools').hidden=!active;
    byId('mobilityMap').hidden=!active||state.minimized||!state.map;
    byId('mobilityMapArea').classList.toggle('cp-atlas-expanded',state.expanded&&active&&!state.minimized);
    const toggle=byId('mobilityMapToggle');
    toggle.textContent=state.minimized?'Show map':'Minimize';
    toggle.setAttribute('aria-label',state.minimized?'Show map':'Minimize map');
    toggle.setAttribute('aria-expanded',String(active&&!state.minimized));
    const expand=byId('mobilityMapExpand');
    expand.hidden=state.minimized||!state.map;
    expand.textContent=state.expanded?'Compact':'Expand';
    expand.setAttribute('aria-label',state.expanded?'Compact map':'Expand map');
    expand.setAttribute('aria-pressed',String(state.expanded));
    byId('mobilityMapCentre').hidden=state.minimized||!state.map;
    placeLabel('mobilitySelectedPlace',state.pending?.label||'No place selected');
    const confirm=byId('mobilityConfirmPlace');
    confirm.disabled=!state.pending||state.busy;
    confirm.textContent='Confirm '+(state.mode==='Dropoff'?'drop-off':'pickup');
    byId('mobilityCreate').disabled=state.busy||active||!state.confirmed.Pickup||!state.confirmed.Dropoff;
  }
  function renderPlaceResults(){
    const host=byId('mobilityPlaceResults');
    const input=byId('mobilityPlaceQuery');
    host.replaceChildren();
    const hits=suggestPlaces(input.value);
    if(!hits.length){
      const empty=document.createElement('p');
      empty.textContent=input.value.trim().length<2?'Type at least two letters.':'No mapped results. Try another name or choose a point on the map.';
      host.append(empty);
      return;
    }
    for(const place of hits){
      const btn=document.createElement('button');
      btn.type='button';
      const title=document.createElement('strong');
      title.textContent=place.label;
      const detail=document.createElement('small');
      detail.textContent='Mapped landmark · Pune';
      btn.append(title,detail);
      btn.setAttribute('aria-pressed',String(state.pending?.label===place.label));
      btn.addEventListener('click',()=>{
        setPending(place,true);
        renderPlaceResults();
        byId('mobilityConfirmPlace').focus();
      });
      host.append(btn);
    }
  }
  function showPendingMarker(recenter=false){
    const map=state.map,point=state.pending;
    if(!map||!point)return;
    state.mark?.remove();
    state.mark=root.L.circleMarker([point.lat,point.lon],{radius:8,color:'#16392c',fillColor:'#dfff43',fillOpacity:1,weight:3,interactive:false}).addTo(map);
    if(point.hasNearbyLabel){
      const name=document.createElement('span');name.textContent=point.label;
      state.mark.bindTooltip(name,{permanent:true,direction:'right',offset:[10,0],className:'cp-model-label'});
    }
    if(recenter)map.setView([point.lat,point.lon],Math.max(map.getZoom(),16),{animate:false});
  }
  function setPending(point,recenter=false){
    if(!state.mode||!point)return;
    const selection={lat:point.lat,lon:point.lon,label:point.label,hasNearbyLabel:point.hasNearbyLabel??true};
    state.pending=selection;
    showPendingMarker(recenter);
    saveMessage('');
    renderEditor();
    return selection;
  }
  async function resolvePinAddress(end,selection){
    let nearby,failed=false;
    try{nearby=await lookupPinAddress(selection.lat,selection.lon);}
    catch(_){failed=true;}
    // Confirm hands the same selection to the endpoint's summary. A
    // re-selection at identical coordinates is still a different selection.
    const inEditor=state.mode===end&&state.pending===selection;
    if(!inEditor&&state.confirmed[end]!==selection)return;
    selection.hasNearbyLabel=!!nearby;
    selection.label=nearby?'Near '+nearby
      :failed?'Address temporarily unavailable':'No mapped address at this point';
    if(inEditor)showPendingMarker();
    renderEditor();
  }
  function choosePoint(point){
    if(!state.mode||!point||point.lat<18.288||point.lat>18.782||point.lng<73.565||point.lng>74.23){
      byId('mobilityMapProblem').hidden=false;
      byId('mobilityMapProblem').textContent='Choose a point in the Pune map area.';
      return;
    }
    const hit=places.map(place=>[place,point.distanceTo([place.lat,place.lon])]).sort((a,b)=>a[1]-b[1])[0];
    const end=state.mode,landmark=hit&&hit[1]<=160?hit[0]:null;
    const needsAddress=!landmark&&typeof lookupPinAddress==='function';
    const label=landmark?'Near '+landmark.label:needsAddress?'Finding address…':'No mapped address at this point';
    const selection=setPending({lat:point.lat,lon:point.lng,label,hasNearbyLabel:!!landmark});
    if(needsAddress&&selection)void resolvePinAddress(end,selection);
  }
  function showModels(){
    const map=state.map;
    if(!map||!state.models)return;
    state.models.clearLayers();
    if(map.getZoom()<17)return;
    for(const place of places.filter(p=>p.model==='dome'&&map.getBounds().contains([p.lat,p.lon]))){
      // A stylized illustration pinned only to the sourced dome POI.
      const icon=root.L.divIcon({className:'cp-atlas-model',html:'<i></i><b></b>',iconSize:[34,24],iconAnchor:[17,24]});
      const marker=root.L.marker([place.lat,place.lon],{icon,keyboard:false,interactive:false,alt:place.label}).addTo(state.models);
      if(state.pending?.label!==place.label)marker.bindTooltip(place.label,{permanent:true,direction:'top',className:'cp-model-label'});
    }
  }
  function chooseOnMap(mode){
    if(state.busy||!state.enabled)return;
    if(state.mode!==mode){
      state.mode=mode;
      state.pending=state.confirmed[mode];
      byId('mobilityPlaceQuery').value='';
      state.mark?.remove();state.mark=null;
    }
    state.minimized=false;
    renderEditor();
    renderPlaceResults();
    const box=byId('mobilityMap'), problem=byId('mobilityMapProblem');
    if(!root.L){problem.hidden=false;problem.textContent='Map unavailable. You can still choose a mapped landmark.';return;}
    box.hidden=false;
    if(!state.map){
      const map=root.L.map(box,{
        zoomControl:false,scrollWheelZoom:false,touchZoom:true,zoomSnap:0.25,
        zoomAnimation:false,fadeAnimation:false,markerZoomAnimation:false,
        minZoom:10,maxZoom:19,maxBounds:[[18.288,73.565],[18.782,74.230]]
      }).setView([18.494,74.026],13);
      state.map=map;
      root.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{
        attribution:'© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>',maxZoom:19
      }).on('tileerror',()=>{
        problem.hidden=false;
        problem.textContent='Some map tiles did not load. You can still choose a mapped landmark.';
      }).on('load',()=>{if(problem.textContent.startsWith('Some map tiles')){problem.hidden=true;problem.textContent='';}}).addTo(map);
      state.models=root.L.layerGroup().addTo(map);
      map.on('zoomend moveend',showModels);
      map.on('click',event=>{if(!state.minimized)choosePoint(event.latlng);});
      let wheelDelta=0,lastWheel=0;
      const zoomFromWheel=event=>{
        if(!state.mode||state.minimized||!event.deltaY||event.shiftKey||Math.abs(event.deltaX)>=Math.abs(event.deltaY))return;
        event.preventDefault();
        const now=root.performance.now();
        if(now-lastWheel>180)wheelDelta=0;
        lastWheel=now;
        wheelDelta+=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?240:1);
        if(Math.abs(wheelDelta)<24)return;
        const zoom=Math.max(map.getMinZoom(),Math.min(map.getMaxZoom(),map.getZoom()-Math.sign(wheelDelta)*.25));
        wheelDelta=0;
        map.setZoomAround(map.mouseEventToContainerPoint(event),zoom,{animate:false});
      };
      box.addEventListener('wheel',zoomFromWheel,{passive:false});
      map.once('unload',()=>box.removeEventListener('wheel',zoomFromWheel));
    }
    // A reopened confirmed pin is still the same selection, including while
    // its address is loading. Rebuild the marker without replacing it.
    if(state.pending)showPendingMarker(true);
    renderEditor();
    root.requestAnimationFrame(()=>state.map?.invalidateSize({pan:false}));
  }
  function confirmPlace(){
    const point=state.pending,end=state.mode;
    if(!end||!point)return;
    state.confirmed[end]=point;
    byId('mobility'+end+'Lat').value=point.lat.toFixed(6);
    byId('mobility'+end+'Lon').value=point.lon.toFixed(6);
    closePlace();
    saveMessage('Confirmed '+(end==='Pickup'?'pickup':'drop-off')+'.');
  }
  function boot(){
    if(!byId('mobilityIntentPanel'))return;
    byId('mobilityIntentForm').addEventListener('submit',onCreate);
    byId('mobilityCancel').addEventListener('click',onCancel);
    byId('mobilitySearch').addEventListener('click',onSearch);
    byId('mobilityRefresh').addEventListener('click',refresh);
    byId('mobilityPickPickup').addEventListener('click',()=>chooseOnMap('Pickup'));
    byId('mobilityPickDropoff').addEventListener('click',()=>chooseOnMap('Dropoff'));
    byId('mobilityPlaceQuery').addEventListener('input',()=>{
      state.pending=null;state.mark?.remove();state.mark=null;
      renderEditor();renderPlaceResults();
    });
    byId('mobilityPlaceQuery').addEventListener('keydown',event=>{if(event.key==='Enter')event.preventDefault();});
    byId('mobilityConfirmPlace').addEventListener('click',confirmPlace);
    byId('mobilityCancelPlace').addEventListener('click',()=>closePlace());
    byId('mobilityMapCentre').addEventListener('click',()=>{if(state.map&&!state.minimized)choosePoint(state.map.getCenter());});
    byId('mobilityMapToggle').addEventListener('click',()=>{
      state.minimized=!state.minimized;renderEditor();
      if(!state.minimized)root.requestAnimationFrame(()=>state.map?.invalidateSize({pan:false}));
    });
    byId('mobilityMapExpand').addEventListener('click',()=>{
      state.expanded=!state.expanded;renderEditor();root.requestAnimationFrame(()=>state.map?.invalidateSize({pan:false}));
    });
    byId('mobilityOneHour').addEventListener('click',()=>{
      const start=Math.ceil((Date.now()+5*60000)/300000)*300000;
      byId('mobilityEarliest').value=toPuneInput(new Date(start));
      byId('mobilityLatest').value=toPuneInput(new Date(start+HOUR));
      saveMessage('Set a 1-hour departure window.');
    });
    for(const id of ['mobilityEarliest','mobilityLatest']){
      byId(id).addEventListener('input',()=>saveMessage(''));
      byId(id).addEventListener('invalid',event=>{event.preventDefault();saveMessage('Choose both departure times in Pune time.');});
    }
    const list=byId('offerPlaceOptions');
    for(const {label} of places)if(list)list.append(new Option(label,label));
    renderEditor();
    byId('offerMobilityOptIn')?.addEventListener('change',event=>{
      const enabled=state.enabled&&event.currentTarget.checked;
      byId('offerMobilityFields').hidden=!enabled;
      if(!enabled)clearDriverRoute();
    });
    byId('offerRideForm')?.addEventListener('reset',()=>root.setTimeout(clearDriverRoute,0));
    root.addEventListener('campuspool:session-changed',onSessionChanged);
    refresh();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);
  else boot();
})(typeof window!=='undefined'?window:null);
