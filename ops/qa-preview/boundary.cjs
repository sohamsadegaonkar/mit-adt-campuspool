'use strict';
// Both application file transformations and headers are scoped to the QA gateway.
const policy=[
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'none'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');
const permissions='geolocation=(), camera=(), microphone=(), payment=()';
const puneRenderer='/__qa/assets/pune/protomaps-leaflet.js';
const placeholder='/__qa/assets/tile.png';
const leaflet='/__qa/assets/leaflet/';
const pinStyles='<style id="cpQaPunePinStyles">'+
  '#mobilityMapEditor[data-pune-coverage=local]{grid-template-columns:minmax(0,1fr)}'+
  '#mobilityMapEditor[data-pune-coverage=local]>*{min-width:0}'+
  '#mobilityMapEditor[data-pune-coverage=local] #mobilityMap{height:clamp(308px, 43vh, 410px);width:100%}'+
  '#cpQaPuneControls{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:2px 0;font-size:13px}'+
  '#cpQaPinAddressBlock{padding:10px 12px;border:1px solid #b8c8bb;border-radius:10px;background:#f7faf6;color:#203629}'+
  '#cpQaPinAddressBlock p{margin:0}#cpQaPinAddressBlock p:first-child{font-size:12px;color:#42584a}'+
  '#mobilityMapNotice:empty{display:none}</style>';
const fixedAssets=new Map([
  [leaflet+'leaflet.js',['leaflet/leaflet.js','text/javascript; charset=utf-8']],
  [leaflet+'leaflet.css',['leaflet/leaflet.css','text/css; charset=utf-8']],
  [leaflet+'LICENSE',['leaflet/LICENSE','text/plain; charset=utf-8']],
  ...['layers.png','layers-2x.png','marker-icon.png','marker-icon-2x.png','marker-shadow.png'].map(f=>[leaflet+'images/'+f,['leaflet/images/'+f,'image/png']]),
  [placeholder,['tile.png','image/png']],
  [puneRenderer,['pune/protomaps-leaflet.js','text/javascript; charset=utf-8']],
  ['/__qa/assets/pune/protomaps-leaflet.LICENSE',['pune/protomaps-leaflet.LICENSE','text/plain; charset=utf-8']],
]);
function assetFor(urlPath){return fixedAssets.get(urlPath)||null;}
function archiveRange(header,size){
  const parts=typeof header==='string'&&header.match(/^bytes=([0-9]{1,10})-([0-9]{1,10})$/);
  if(!parts||!Number.isSafeInteger(size)||size<1)return null;
  const start=Number(parts[1]),end=Math.min(Number(parts[2]),size-1);
  if(start>end||end-start+1>2*1024*1024)return null;
  return {start,end};
}
function html(source){
  if(!/<head[^>]*>/i.test(source))throw Error('Missing QA markup');
  const atlas=source.includes('class="hidden cp-ride-atlas"');
  if(atlas){
    const directions="if (!link.hidden) {\n        const url = new URL('https://www.google.com/maps/dir/');";
    // The exact URL is only in the checked route action. Fail closed if markup moved.
    const routeLayer=source.match(/L\.tileLayer\('https:\/\/\{s\}\.tile\.openstreetmap\.org[^\n]+\n\s*attribution:[^\n]+\n\s*\}\)/g);
    if(routeLayer?.length!==1||!source.includes(directions))throw Error('Missing pinned QA ride-route integration');
    source=source.replace(routeLayer[0],'window.CampusPoolQAPune.atlas()')
      .replace(/      if \(!link\.hidden\) \{\n        const url = new URL\('https:\/\/www\.google\.com\/maps\/dir\/'\);[\s\S]*?\n      \} else \{\n        link\.removeAttribute\('href'\);\n      \}/,
        "      link.hidden = true;\n      link.removeAttribute('href');")
      .replace('These are the places on this card. Open directions for a map or ask the driver for the meeting spot.',
        'These are the places on this card. Ask the driver to confirm the meeting spot.')
      .replace('The map did not load. You can still open directions from the named stops.',
        'The map did not load. Both stops are listed above.');
    if(source.includes("new URL('https://www.google.com/maps/dir/')"))throw Error('External route link remains in QA');
  }
  const result=source
    .replace(/https:\/\/unpkg\.com\/leaflet@1\.9\.4\/dist\/leaflet\.(css|js)/g,(_,t)=>leaflet+'leaflet.'+t)
    .replace(/<script src="https:\/\/cdn\.tailwindcss\.com"><\/script>/g,'')
    .replace(/<iframe\b[^>]*\bid="campusGoogleMapsIframe"[^>]*><\/iframe>/i,
      '<div id="campusGoogleMapsIframe" class="hidden" aria-label="Online map disabled in QA"></div>')
    .replace(/src="https:\/\/api\.qrserver\.com\/[^"]+"/g,'src="'+placeholder+'"')
    .replace(/onerror="handleQrError\(this\)"/g,'')
    .replace(/const (qrCodeUrl|qrUrl) = \x60https:\/\/api\.qrserver\.com\/[^\x60]+\x60;/g,(_,name)=>'const '+name+' = "'+placeholder+'";')
    .replace(/iframe\.src = \x60https:\/\/maps\.google\.com\/[^\x60]+\x60;/g,'iframe.removeAttribute("src");')
    .replaceAll('Campus Gates &amp; Live Map','Campus Gates &amp; Pune Map')
    .replaceAll('attributionControl: false','attributionControl: true')
    .replace(/L\.tileLayer\('https:\/\/\{s\}\.basemaps\.cartocdn\.com[^']+'\s*,\s*\{[^}]+\}\)\.addTo\((campusLeafletMapInstance|gpsTrackerMapInstance)\)/g,
      (_match,map)=>'window.CampusPoolQAPune.overview('+map+').addTo('+map+')')
    .replace(/<p id="mobilityMapHelp"[^>]*>[\s\S]*?<\/p>/,
      '<p id="mobilityMapHelp" hidden>Arrow keys pan the map.</p>')
    .replace(/<div[^>]+aria-label="Move preview pin"[^>]*>[\s\S]*?<\/div>/,'')
    .replace('<p id="mobilityMapNotice"', '<div id="cpQaPinAddressBlock" class="rounded-xl border p-3" hidden><p class="text-sm">Nearby address</p><p id="cpQaPinAddress" class="font-bold" role="status" aria-live="polite"></p></div><p id="mobilityMapNotice"')
    .replace(/(<button id="mobilityCreate"[^>]*>[^<]+<\/button>)/,(_match,button)=>atlas?button:
      '<div class="flex items-center gap-2 flex-wrap"><button id="cpQaSuggestedWindow" type="button" class="cp-button cp-button-secondary">Use a 1-hour window</button>'+button+'</div><p id="cpQaSaveStatus" class="text-sm font-semibold" role="status" aria-live="polite"></p>')
    .replace(/<\/head>/i,pinStyles+'<script src="'+puneRenderer+'"></script><script src="/__qa/pune-address.js"></script><script src="/__qa/pune-map.js"></script></head>')
    .replaceAll('navigator.geolocation','window.__campusPoolQADevicePosition')
    .replace(/<head[^>]*>/i,x=>x+'<script src="/__qa/browser.js"></script>');
  return result;
}
function mapScript(source){
  if(source.includes("byId('mobilitySelectedPlace')")){
    const layer=/root\.L\.tileLayer\('https:\/\/\{s\}\.tile\.openstreetmap\.org[^\n]+\n\s*attribution:[^\n]+\n\s*\}\)/g;
    const afterPick='    setPending({lat:point.lat,lon:point.lng,label});';
    const invalid='    if(!values.earliest||!values.latest||!Number.isFinite(start)||!Number.isFinite(end)||';
    if(source.match(layer)?.length!==1||!source.includes(afterPick)||!source.includes(invalid))throw Error('Missing pinned QA atlas picker integration');
    return source.replace(layer,'root.CampusPoolQAPune.atlas()')
      .replace(invalid,
        "    if(!values.earliest||!values.latest||!Number.isFinite(start)||!Number.isFinite(end))throw Error('Enter both departure times.');\n"+
        "    if(end<=start)throw Error('Latest departure must be after earliest. If the trip crosses midnight, choose the next date.');\n"+
        "    if(start<now-10*60000)throw Error('Earliest departure has passed. Choose a future time.');\n"+
        "    if(")
      .replace(afterPick,afterPick+`
    if(!label.startsWith('No mapped address'))return;
    const selected=state.pending;
    root.CampusPoolQAPuneAddress.lookup(selected.lat,selected.lon,'').then(nearby=>{
      if(!nearby)return;
      if(state.pending===selected)setPending({...selected,label:'Near '+nearby});
    }).catch(()=>{});`);
  }
  // Apply only to the exact picker layer; don't change confirm, save, or error handling.
  const layer=/root\.L\.tileLayer\('https:\/\/tile\.openstreetmap\.org\/\{z\}\/\{x\}\/\{y\}\.png',\s*\{[\s\S]*?\}\)/;
  if(!layer.test(source))throw Error('Missing pinned map layer in QA picker');
  return source
    .replace(layer,'root.CampusPoolQAPune.picker(map)')
    .replace("map.on('click',event=>{if(sameEdit())preview(toPoint(event.latlng.lat,event.latlng.lng));});",
      "map.on('click',event=>{if(!sameEdit())return;const point=toPoint(event.latlng.lat,event.latlng.lng);"+
      "if(state.mapStatus==='loading'){edit.pendingPunePin=point;return;}preview(point);});")
    .replace("stopMapTimer();state.mapStatus='ready';renderEditor();",
      "stopMapTimer();state.mapStatus='ready';renderEditor();"+
      "if(edit.pendingPunePin){const pin=edit.pendingPunePin;edit.pendingPunePin=null;preview(pin);}")
    .replace("edit.dragging=false;\n    edit.retrying=false;",
      "edit.dragging=false;\n    edit.pendingPunePin=null;\n    edit.retrying=false;")
    .replace("    if(!values.earliest||!values.latest||!Number.isFinite(start)||!Number.isFinite(end)||",
      "    if(!values.earliest||!values.latest||!Number.isFinite(start)||!Number.isFinite(end))throw Error('Enter both departure times.');\n"+
      "    if(end<=start)throw Error('Latest departure must be after earliest. If the trip crosses midnight, choose the next date.');\n"+
      "    if(start<now-10*60000)throw Error('Earliest departure has passed. Choose a future time.');\n"+
      "    if(")
    .replace("byId('mobility'+mode+'Summary').textContent=state.confirmed[mode]?'Confirmed · Pinned location':'Not confirmed';",
      "root.CampusPoolQAPune.describeRow(mode,state.confirmed[mode]);")
    .replace(/mapNotice\(candidate\?'Pin preview selected[^\n]+\n\s*'Nothing selected[^\n]+/,
      "mapNotice('');")
    .replace("    const label=pointKind(mode);\n    byId('mobilityMapEditor')",
      "    const label=pointKind(mode);\n    root.CampusPoolQAPune.describe(candidate);\n    byId('mobilityMapEditor')")
    .replace("event.preventDefault();if(state.busy||!state.enabled||state.intent)return;",
      "event.preventDefault();root.CampusPoolQAPune.formStatus('');if(state.busy||!state.enabled||state.intent)return;")
    .replace("catch(err){message(err.message);return;}","catch(err){root.CampusPoolQAPune.formStatus(err.message);return;}")
    .replace("message('Confirm pickup and drop-off before saving your request.');return;",
      "root.CampusPoolQAPune.formStatus('Confirm pickup and drop-off before saving.');return;")
    .replace("}else{message(failureMessage(res.status));if(res.status===409)await refresh();}",
      "}else{root.CampusPoolQAPune.formStatus(failureMessage(res.status));if(res.status===409)await refresh();}")
    .replace("if(isCurrentRequest(epoch))message('Request status is uncertain. Check your active request before trying again.');",
      "if(isCurrentRequest(epoch))root.CampusPoolQAPune.formStatus('Could not confirm the save. Refresh the request before trying again.');");
}
module.exports={policy,permissions,assetFor,archiveRange,html,mapScript};
