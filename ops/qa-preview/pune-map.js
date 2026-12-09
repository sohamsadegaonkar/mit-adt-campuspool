'use strict';
(() => {
  // Full local Pune-area basemap. Camera positions never leave the QA origin.
  const COVERAGE=[[18.288,73.565],[18.782,74.23]];
  const ATTR='© <a href="/__qa/pune-map-notice.txt" target="_blank" rel="noopener">OpenStreetMap contributors</a> · Protomaps';
  // Approximate neighborhood centers, not verified pickup bays or street addresses.
  const LANDMARKS=[
    ['Pune Station',18.5289,73.8744], ['Shivajinagar',18.5366,73.8498],
    ['Swargate',18.5008,73.8627], ['Hadapsar',18.5030,73.9419],
    ['Kharadi',18.5537,73.9476], ['Viman Nagar',18.5679,73.9143],
    ['Kothrud',18.5074,73.8077], ['Baner',18.5510,73.7847],
    ['Pimpri',18.6279,73.8009], ['Loni Kalbhor',18.4819,74.0258],
    ['MIT ADT campus area',18.4905,74.0255],
  ];
  function layer(){
    if(!window.protomapsL?.leafletLayer)throw Error('Pune map renderer unavailable');
    return window.protomapsL.leafletLayer({
      url:'/__qa/pune.pmtiles',flavor:'light',lang:'en',
      maxDataZoom:15,minZoom:8,maxZoom:18,noWrap:true,attribution:ATTR,
    });
  }
  function contain(map){
    const bounds=L.latLngBounds(COVERAGE);
    const fit=()=>{
      const min=map.getBoundsZoom(bounds,true,L.point(12,12));
      map.setMinZoom(Number.isFinite(min)?Math.min(15,Math.max(11,min)):11);
      map.panInsideBounds(bounds,{animate:false});
    };
    map.setMaxBounds(bounds);
    map.options.maxBoundsViscosity=1;
    fit();
    map.on('resize',fit);
    return bounds;
  }
  function labelPicker(map,tiles){
    const viewport=document.getElementById('mobilityMapViewport');
    if(!viewport)return;
    let controls=document.getElementById('cpQaPuneControls');
    if(controls)controls.remove();
    controls=document.createElement('div');
    controls.id='cpQaPuneControls';
    controls.style.cssText='display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0 8px;font-size:13px';
    const label=document.createElement('label');
    label.htmlFor='cpQaPuneLandmark';
    label.textContent='Jump to a Pune landmark';
    const select=document.createElement('select');
    select.id=label.htmlFor;
    select.disabled=true;
    select.style.cssText='background:#fff;color:#183429;border:1px solid #9eada2;border-radius:7px;padding:6px 10px;max-width:100%';
    select.add(new Option('Choose an area…',''));
    for(let i=0;i<LANDMARKS.length;i++)select.add(new Option(LANDMARKS[i][0],String(i)));
    select.addEventListener('change',()=>{
      const item=select.value===''?null:LANDMARKS[Number(select.value)];
      if(!item||select.disabled)return;
      const latlng=L.latLng(item[1],item[2]);
      // Preview on the ready map before recentering/zooming starts a fresh load.
      map.fire('click',{latlng});
      map.setZoom(Math.max(map.getZoom(),14),{animate:false});
    });
    const overview=document.createElement('button');
    overview.type='button';
    overview.className='cp-button cp-button-secondary';
    overview.textContent='Pune overview';
    overview.disabled=true;
    overview.addEventListener('click',()=>{
      select.value='';
      map.setZoom(map.getMinZoom(),{animate:false});
    });
    const setReady=ready=>{select.disabled=overview.disabled=!ready;};
    tiles.on('loading tileerror',()=>setReady(false));
    tiles.on('load',()=>setReady(true));
    controls.append(label,select,overview);
    viewport.before(controls);
    map.once('unload',()=>controls.remove());
    viewport.ownerDocument.getElementById('mobilityMapEditor')?.setAttribute('data-pune-coverage','local');
  }
  window.CampusPoolQAPune={
    picker:(map)=>{contain(map);const tiles=layer();labelPicker(map,tiles);return tiles;},
    overview:(map)=>{contain(map);map.attributionControl?.setPrefix('Leaflet');return layer();},
  };
})();
