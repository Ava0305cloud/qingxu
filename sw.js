// Qingxu static application cache. Increment RELEASE for each published update.
const RELEASE = '0.35.2-task-push-deeplink-dev1';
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
    event.respondWith((async () => {
      try {
        const response = await fetch(request,{cache:'no-cache'});
        if (response.ok) { try { const cache = await caches.open(CACHE); await cache.put(APP,response.clone()); } catch (_) {} }
        return response;
      } catch (_) {
        return (await caches.open(CACHE)).match(APP).then(response => response || new Response('晴序尚未完成离线缓存，请联网打开一次。',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}}));
      }
    })());
  } else if (ASSETS.includes(url.href)) {
    event.respondWith((async () => (await (await caches.open(CACHE)).match(request)) || fetch(request))());
  }
});

function notificationTarget(data){const target=new URL(typeof data.url==='string'?data.url:SCOPE,SCOPE);if(typeof data.taskId==='string'&&typeof data.taskDate==='string'){target.searchParams.set('pushTask',data.taskId);target.searchParams.set('pushDate',data.taskDate);}return target.href;}
self.addEventListener('push',event=>{event.waitUntil((async()=>{let data={};try{data=event.data?.json()||{}}catch{}const isTest=data.title==='晴序 · 后台推送测试';const isTask=data.kind==='task'||(typeof data.taskId==='string'&&typeof data.taskDate==='string');const title=isTest?'晴序 · 后台推送测试':isTask?'晴序 · 任务提醒':'晴序 · 任务提醒';const body=isTest?'后台推送已送达。':String(data.body||data.taskName||'你有一项待处理的任务。').slice(0,240);await self.registration.showNotification(title,{body,icon:new URL('icon-192.png',SCOPE).href,tag:typeof data.tag==='string'?data.tag:isTask?'qingxu-task-'+data.taskId+'-'+data.taskDate:'qingxu-reminder',data:{url:notificationTarget(data),taskId:data.taskId||null,taskDate:data.taskDate||null}});})());});
self.addEventListener('notificationclick',event=>{event.notification.close();event.waitUntil((async()=>{const data=event.notification.data||{};const target=notificationTarget({url:data.url,taskId:data.taskId,taskDate:data.taskDate});const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});for(const c of windows)if(c.url.startsWith(SCOPE)){try{await c.navigate(target);}catch(_){}await c.focus();return;}await self.clients.openWindow(target);})());});
