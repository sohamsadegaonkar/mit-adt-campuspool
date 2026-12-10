'use strict';
(() => {
  const ZOOM=15, SIZE=256, WORLD=40075016.686;
  const caches=new Map();
  const inFlightKeys=new WeakMap();
  const worldLatLng=(lat,lon)=>L.latLng(lat,lon);
  const clean=value=>typeof value==='string'?value.trim().slice(0,110):'';
  const mapName=p=>clean(p['name:en'])||clean(p.name);
  function tileCache(z){
    if(!caches.has(z))caches.set(z,new window.protomapsL.TileCache(new window.protomapsL.PmtilesSource('/__qa/pune.pmtiles',true),SIZE));
    return caches.get(z);
  }
  function pointToLine(point,a,b){
    const dx=b.x-a.x,dy=b.y-a.y;
    const denom=dx*dx+dy*dy;
    const t=denom?Math.max(0,Math.min(1,((point.x-a.x)*dx+(point.y-a.y)*dy)/denom)):0;
    return Math.hypot(point.x-a.x-t*dx,point.y-a.y-t*dy);
  }
  function distance(point,f){
    let best=Infinity;
    for(const line of f.geom){
      if(f.geomType===1||line.length===1){
        for(const q of line)best=Math.min(best,Math.hypot(point.x-q.x,point.y-q.y));
      }else{
        for(let i=1;i<line.length;i++)best=Math.min(best,pointToLine(point,line[i-1],line[i]));
      }
    }
    return best;
  }
  async function features(lat,lon,z,radius){
    const xy=L.CRS.EPSG3857.latLngToPoint(worldLatLng(lat,lon),z);
    const metersPerPixel=WORLD*Math.cos(lat*Math.PI/180)/(SIZE*2**z);
    const d=radius/metersPerPixel;
    const reads=[];
    for(let x=Math.floor((xy.x-d)/SIZE);x<=Math.floor((xy.x+d)/SIZE);x++){
      for(let y=Math.floor((xy.y-d)/SIZE);y<=Math.floor((xy.y+d)/SIZE);y++){
        reads.push({x,y,tile:tileCache(z).get({z,x,y})});
      }
    }
    const snapshots=await Promise.all(reads.map(async({x,y,tile})=>({
      p:{x:xy.x-x*SIZE,y:xy.y-y*SIZE}, data:await tile,
    })));
    return {snapshots,metersPerPixel};
  }
  function nearest(look,layer,valid,radius){
    let hit=null;
    for(const {p,data} of look.snapshots){
      for(const f of data.get(layer)??[]){
        const {minX,minY,maxX,maxY}=f.bbox;
        const bound=Math.hypot(Math.max(minX-p.x,p.x-maxX,0),Math.max(minY-p.y,p.y-maxY,0))*look.metersPerPixel;
        if(bound>radius||bound>(hit?.distance??Infinity)||!valid(f.props,f))continue;
        const best=distance(p,f)*look.metersPerPixel;
        if(best<=radius&&best<(hit?.distance??Infinity))hit={props:f.props,distance:best};
      }
    }
    return hit;
  }
  const labelCache=new Map();
  async function lookup(lat,lon,known){
    const high=await features(lat,lon,ZOOM,125);
    const road=nearest(high,'roads',(p,f)=>f.geomType===2&&!!mapName(p)&&
      ['highway','major_road','medium_road','minor_road','other'].includes(p.kind)&&
      !['cycleway','footway','steps','path','pedestrian','service','track'].includes(p.kind_detail),125);
    const address=nearest(high,'buildings',(p,f)=>f.geomType===1&&p.kind==='address'&&
      /^\d+[A-Za-z0-9 /-]{0,15}$/.test(clean(p.addr_housenumber))&&!!clean(p.addr_street??p['addr:street']),22);
    const point=nearest(high,'pois',(p,f)=>f.geomType===1&&!!mapName(p)&&!['tree','stop_position','bus_stop'].includes(p.kind),70);
    const hasLocal=p=>['neighbourhood','suburb','locality','village','town'].includes(p.kind)&&!!mapName(p)&&mapName(p)!=='Pune';
    let area=nearest(high,'places',hasLocal,900);
    if(!area&&!known){
      try{area=nearest(await features(lat,lon,13,1100),'places',hasLocal,1100);}catch{/* street is still usable */}
    }
    const detail=known||mapName(area?.props??{})||'Pune area';
    if(address)return [clean(address.props.addr_housenumber)+' '+clean(address.props.addr_street??address.props['addr:street']),detail].filter(Boolean).join(', ');
    if(road){
      const label=mapName(road.props);
      return label===detail?label:[label,detail].join(', ');
    }
    if(known)return known+', Pune area';
    if(point){
      const label=mapName(point.props);
      return label===detail?label:label+', '+detail;
    }
    return null;
  }
  function write(node,point,known=''){
    if(!node)return;
    if(!point){
      inFlightKeys.delete(node);
      node.textContent='';
      return;
    }
    const {lat,lon}=point;
    if(!Number.isFinite(lat)||!Number.isFinite(lon)||lat<18.288||lat>18.782||lon<73.565||lon>74.23){
      inFlightKeys.delete(node);
      node.textContent='No mapped address here';
      return;
    }
    const key=lat.toFixed(5)+','+lon.toFixed(5)+':'+known;
    if(inFlightKeys.get(node)===key)return;
    inFlightKeys.set(node,key);
    node.textContent='Finding nearby address…';
    if(!labelCache.has(key)){
      if(labelCache.size>=128)labelCache.delete(labelCache.keys().next().value);
      labelCache.set(key,lookup(lat,lon,known).catch(e=>{labelCache.delete(key);throw e;}));
    }
    labelCache.get(key).then(value=>{
      if(inFlightKeys.get(node)===key)node.textContent=value||'No mapped address here';
    },()=>{
      if(inFlightKeys.get(node)===key){inFlightKeys.delete(node);node.textContent='Address temporarily unavailable';}
    });
  }
  window.CampusPoolQAPuneAddress={write,lookup};
})();
