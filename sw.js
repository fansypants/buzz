// Buzz Service Worker – die App (index.html) startet sofort aus dem Cache. Im Hintergrund wird
// nachgesehen, ob es eine neue Version gibt; wenn ja, kommt sie in den Cache und die App zeigt
// „Neue Version · neu laden“. Andere Dateien: Netz zuerst, Cache als Rückfall (nach 3 s).
// Das Firebase-SDK hat die Version in der Adresse und ändert sich nie: immer zuerst aus dem Cache.
// Firestore- und Login-Anfragen werden nicht angefasst; die Daten hält Firestore
// selbst offline vor (siehe index.html).
const CACHE='buzz-v2';
const SDK='https://www.gstatic.com/firebasejs/11.0.0/';
const VORAB=['index.html','manifest.json','icon-192.png','icon-512.png',SDK+'firebase-app.js',SDK+'firebase-auth.js',SDK+'firebase-firestore.js',SDK+'firebase-functions.js'];

self.addEventListener('install',e=>{
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c=>Promise.all(VORAB.map(u=>c.add(new Request(u,{cache:'no-cache'})).catch(async()=>{const alt=await caches.match(u);if(alt)await c.put(u,alt);})))));
});

self.addEventListener('activate',e=>{
  e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});

// Die App fragt beim Zurückkommen aus dem Hintergrund nach, dabei lädt der Browser nämlich nichts neu
self.addEventListener('message',e=>{if(e.data==='nach-update-sehen')e.waitUntil(appHolen().catch(()=>{}));});

self.addEventListener('fetch',e=>{
  const r=e.request;
  if(r.method!=='GET')return;
  const eigen=r.url.startsWith(self.registration.scope);
  if(!eigen&&!r.url.startsWith(SDK))return;
  const pfad=r.url.split(/[?#]/)[0],basis=self.registration.scope;
  if(r.mode==='navigate'&&(pfad===basis||pfad===basis+'index.html')){
    const neu=appHolen();e.waitUntil(neu.catch(()=>{}));e.respondWith(appSofort(neu));return;
  }
  e.respondWith(eigen?netzZuerst(r):cacheZuerst(r));
});

async function appSofort(neu){
  const alt=await (await caches.open(CACHE)).match('index.html');
  return alt||neu;
}
// aktuelle index.html holen, mit dem Cache vergleichen, bei Änderung austauschen und Bescheid geben
async function appHolen(){
  const c=await caches.open(CACHE),alt=await c.match('index.html');
  const vorher=alt?await alt.text():null;
  const res=await fetch('index.html',{cache:'no-cache'});
  if(!res.ok||res.redirected)return res;
  const text=await res.clone().text();
  if(text!==vorher&&text.includes('</html>')){
    await c.put('index.html',res.clone());
    if(vorher!==null)(await self.clients.matchAll({type:'window',includeUncontrolled:true})).forEach(x=>x.postMessage('neue-version'));
  }
  return res;
}

async function cacheZuerst(r){
  const c=await caches.open(CACHE);
  const alt=await c.match(r);
  if(alt)return alt;
  const res=await fetch(r);
  if(res.ok)c.put(r,res.clone());
  return res;
}

async function ausCache(c,r){
  return (await c.match(r,{ignoreSearch:true}))||(r.mode==='navigate'?await c.match('index.html'):undefined);
}

async function netzZuerst(r){
  const c=await caches.open(CACHE);
  const netz=fetch(r).then(res=>{if(res.ok&&!res.redirected)c.put(r,res.clone());return res;});
  netz.catch(()=>{}); // Fehler nach Rückfall auf den Cache nicht als unbehandelt melden
  const zuLangsam=new Promise(ok=>setTimeout(ok,3000,'zu-langsam'));
  try{
    const erst=await Promise.race([netz,zuLangsam]);
    if(erst!=='zu-langsam')return erst;
    const alt=await ausCache(c,r);
    return alt||await netz;
  }catch(err){
    const alt=await ausCache(c,r);
    if(alt)return alt;
    throw err;
  }
}
