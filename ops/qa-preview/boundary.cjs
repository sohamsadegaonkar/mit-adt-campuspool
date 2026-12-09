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
  return source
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
    .replace(/<\/head>/i,'<script src="'+puneRenderer+'"></script><script src="/__qa/pune-map.js"></script></head>')
    .replaceAll('navigator.geolocation','window.__campusPoolQADevicePosition')
    .replace(/<head[^>]*>/i,x=>x+'<script src="/__qa/browser.js"></script>');
}
function mapScript(source){
  // Apply only to the exact picker layer; don't change confirm, save, or error handling.
  const layer=/root\.L\.tileLayer\('https:\/\/tile\.openstreetmap\.org\/\{z\}\/\{x\}\/\{y\}\.png',\s*\{[\s\S]*?\}\)/;
  if(!layer.test(source))throw Error('Missing pinned map layer in QA picker');
  return source.replace(layer,'root.CampusPoolQAPune.picker(map)');
}
module.exports={policy,permissions,assetFor,archiveRange,html,mapScript};
