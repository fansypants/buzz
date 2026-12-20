// Buzz Service Worker – App-Dateien: Netz zuerst, Cache nur als Rückfall.
// Online kommt immer die aktuelle Version. Ohne Netz (oder wenn das Netz länger als
// 3 s hängt) startet die App aus dem Cache. Das Firebase-SDK hat die Version in der
// Adresse und ändert sich nie: das kommt immer zuerst aus dem Cache.
// Firestore- und Login-Anfragen werden nicht angefasst; die Daten hält Firestore
// selbst offline vor (siehe index.html).
const CACHE='buzz-v1';
const SDK='https://www.gstatic.com/firebasejs/11.0.0/';
const VORAB=['./','index.html','manifest.json','icon-192.png','icon-512.png',SDK+'firebase-app.js',SDK+'firebase-auth.js',SDK+'firebase-firestore.js'];

self.addEventListener('install',e=>{
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c=>Promise.all(VORAB.map(u=>c.add(u).catch(()=>{})))));
});

self.addEventListener('activate',e=>{
  e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});

self.addEventListener('fetch',e=>{
  const r=e.request;
  if(r.method!=='GET')return;
  const eigen=r.url.startsWith(self.registration.scope);
  if(!eigen&&!r.url.startsWith(SDK))return;
  e.respondWith(eigen?netzZuerst(r):cacheZuerst(r));
});

async function cacheZuerst(r){
  const c=await caches.open(CACHE);
  const alt=await c.match(r);
  if(alt)return alt;
  const res=await fetch(r);
  if(res.ok)c.put(r,res.clone());
  return res;
}

async function ausCache(c,r){
  return (await c.match(r,{ignoreSearch:true}))||(r.mode==='navigate'?((await c.match('./'))||(await c.match('index.html'))):undefined);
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
