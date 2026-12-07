'use strict';
// Pinned real Leaflet, synthetic image tiles. Never contacts the tile provider.
const {expect}=require('@playwright/test');
const tilePattern='https://tile.openstreetmap.org/**';
// Valid 1x1 gray+alpha PNG. The IDAT CRC is 0xefa2a75b; Firefox rejects invalid CRCs.
const tile=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64');
async function mockRiderMap(page,{onlyTiles=false}={}){
  if(!onlyTiles){
    const headers={'access-control-allow-origin':'*','cache-control':'no-store'};
    for(const [extension,contentType] of [['js','text/javascript'],['css','text/css']]){
      const asset='leaflet/dist/leaflet.'+extension;
      await page.route('https://unpkg.com/leaflet@1.9.4/dist/leaflet.'+extension,
        route=>route.fulfill({path:require.resolve(asset),contentType,headers}));
    }
  }
  await page.route(tilePattern,route=>route.fulfill({status:200,body:tile,contentType:'image/png'}));
}

// Make definite picks near the synthetic driver ride endpoints using the real
// Leaflet viewport at zoom 10. Desktop and mobile get the same actual points.
function waitRiderMapReady(page){
  return expect(page.locator('[data-mobility-direction="right"]')).toHaveAttribute('aria-disabled','false');
}
function readFixturePin(page,label,mapKey){
  return page.evaluate(({label,mapKey})=>{
    const map=window[mapKey],guide=document.getElementById('mobilityCenterPin');
    if(!guide.hidden&&guide.textContent===label){
      const {lat,lng}=map.getCenter();
      return {lat:Number(lat.toFixed(6)),lon:Number(lng.toFixed(6))};
    }
    let point=null;
    map.eachLayer(layer=>{
      if(layer.options?.icon?.options?.html===label){
        const {lat,lng}=layer.getLatLng();point={lat,lon:lng};
      }
    });
    return point;
  },{label,mapKey});
}
async function chooseDefaultMapPoints(page){
  await page.evaluate(()=>{
    if(window.mobilityFixtureMapHook)return;
    window.mobilityFixtureMapHook=true;
    window.L.Map.addInitHook(function(){
      if(this.getContainer().id==='mobilityMap')window.mobilityFixtureMap=this;
    });
  });
  for(const [id,kind,coords] of [
    ['Pickup','pickup',[18.512,73.925]],['Dropoff','drop-off',[18.467,74.019]]
  ]){
    await page.locator('#mobilityPick'+id).click();
    await waitRiderMapReady(page);
    const map=page.locator('#mobilityMap');
    const position=await page.evaluate(coords=>{
      const fixtureMap=window.mobilityFixtureMap;
      fixtureMap.setZoom(10,{animate:false});
      const {x,y}=fixtureMap.latLngToContainerPoint(coords);
      return {x,y};
    },coords);
    await waitRiderMapReady(page);
    await map.click({position});
    await page.getByRole('button',{name:'Confirm '+kind}).click();
  }
}
module.exports={mockRiderMap,chooseDefaultMapPoints,waitRiderMapReady,readFixturePin};
