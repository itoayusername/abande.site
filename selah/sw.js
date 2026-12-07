/* Selah service worker: lets the app open offline after the first visit. Keep sw.js next to the HTML file. */
const V="selah-v3", HOSTS=["fonts.googleapis.com","fonts.gstatic.com","www.gstatic.com"];
self.addEventListener("install",()=>self.skipWaiting());
self.addEventListener("activate",e=>e.waitUntil((async()=>{for(const k of await caches.keys())if(k!==V)await caches.delete(k);await clients.claim()})()));
self.addEventListener("fetch",e=>{
  const r=e.request,u=new URL(r.url);
  if(r.method!=="GET"||(u.origin!==location.origin&&!HOSTS.includes(u.host)))return;   /* videos, Firestore and Bible API are not cached here */
  e.respondWith((async()=>{
    const c=await caches.open(V), hit=await c.match(r);
    const net=fetch(r).then(res=>{if(res.ok&&(res.type==="basic"||res.type==="cors"))c.put(r,res.clone());return res}).catch(()=>null);
    if(hit){e.waitUntil(net);return hit}
    const res=await net; if(res)return res;
    return r.mode==="navigate"?((await c.match("./"))||(await c.match("index.html"))||(await c.match("selah.html"))||Response.error()):Response.error();
  })());
});
