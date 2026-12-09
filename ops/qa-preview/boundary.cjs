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
const tile='/__qa/tiles/{z}/{x}/{y}.png';
const placeholder='/__qa/assets/tile.png';
const leaflet='/__qa/assets/leaflet/';
const fixedAssets=new Map([
  [leaflet+'leaflet.js',['leaflet/leaflet.js','text/javascript; charset=utf-8']],
  [leaflet+'leaflet.css',['leaflet/leaflet.css','text/css; charset=utf-8']],
  [leaflet+'LICENSE',['leaflet/LICENSE','text/plain; charset=utf-8']],
  ...['layers.png','layers-2x.png','marker-icon.png','marker-icon-2x.png','marker-shadow.png'].map(f=>[leaflet+'images/'+f,['leaflet/images/'+f,'image/png']]),
  [placeholder,['tile.png','image/png']],
]);
function assetFor(urlPath){
  const exact=fixedAssets.get(urlPath);
  if(exact)return exact;
  const m=urlPath.match(/^\/__qa\/tiles\/([0-9]{1,2})\/([0-9]{1,6})\/([0-9]{1,6})\.png$/);
  if(!m)return null;
  const [z,x,y]=m.slice(1).map(Number);
  if(z>19||x>=2**z||y>=2**z)return null;
  return fixedAssets.get(placeholder);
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
    .replaceAll('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',tile)
    .replaceAll('navigator.geolocation','window.__campusPoolQADevicePosition')
    .replace(/<head[^>]*>/i,x=>x+'<script src="/__qa/browser.js"></script>');
}
function mapScript(source){
  return source
    .replaceAll('https://tile.openstreetmap.org/{z}/{x}/{y}.png',tile)
    .replaceAll('© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors','CampusPool QA · synthetic grid');
}
module.exports={policy,permissions,assetFor,html,mapScript};
