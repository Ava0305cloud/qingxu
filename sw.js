// Qingxu static application cache. Increment RELEASE for each published update.
const RELEASE = '0.36.0-local-first-left-rail';
const SCOPE = self.registration.scope;
const PREFIX = 'qingxu-static:' + SCOPE + ':';
const CACHE = PREFIX + RELEASE;
const APP = new URL('index.html', SCOPE).href;
const ASSETS = ['index.html','manifest.json','cloud-config.js','cloud-sync.js','push-config.js','push-client.js','icon-192.png','icon-512.png','apple-touch-icon.png'].map(p => new URL(p,SCOPE).href);
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(ASSETS.map(url => new Request(url,{cache:'reload'})));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || !url.href.startsWith(SCOPE)) return;
  // Only cache the application shell, never user records, attachments or external links.
  if (request.mode === 'navigate' && (url.pathname === new URL(SCOPE).pathname || url.pathname === new URL(APP).pathname)) {
    // Return the cached app shell immediately; refresh the cache without blocking this launch.
    const updatePromise = fetch(request,{cache:'no-cache'}).then(async response => {
      if (response.ok) { try { const cache = await caches.open(CACHE); await cache.put(APP,response.clone()); } catch (_) {} }
      return response;
    }).catch(() => null);
    event.waitUntil(updatePromise.then(() => undefined));
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(APP);
      if (cached) return cached;
      const network = await updatePromise;
      return network || new Response('晴序尚未完成首次缓存，请联网打开一次。',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}});
    })());
  } else if (ASSETS.includes(url.href)) {
    event.respondWith((async () => (await (await caches.open(CACHE)).match(request)) || fetch(request))());
  }
});

self.addEventListener('push', event=>{event.waitUntil((async()=>{let data={};try{data=event.data?.json()||{}}catch{}await self.registration.showNotification(data.title==='晴序 · 后台推送测试'?'晴序 · 后台推送测试':'晴序 · 提醒',{body:data.title==='晴序 · 后台推送测试'?'后台推送已送达。':'你有一项待处理的提醒，请打开晴序查看。',icon:new URL('icon-192.png',SCOPE).href,tag:typeof data.tag==='string'?data.tag:'qingxu-reminder',data:{url:SCOPE}})})());});
self.addEventListener('notificationclick',event=>{event.notification.close();event.waitUntil((async()=>{const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});for(const c of windows)if(c.url.startsWith(SCOPE)){await c.focus();return;}await self.clients.openWindow(SCOPE);})());});
