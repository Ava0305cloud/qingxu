// Qingxu static application cache. Increment RELEASE for each published update.
const RELEASE = '0.36.1-unified-notification-settings';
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

async function showQingxuNotification(data){
  const isTest=data.kind==='test'||data.title==='晴序 · 后台推送测试';
  const title=isTest?'晴序 · 后台推送测试':'晴序 · 任务提醒';
  const body=isTest?'后台推送已送达。':String(data.body||'有一项任务需要处理。').slice(0,300);
  const target=new URL('./',SCOPE);
  if(!isTest&&typeof data.taskId==='string'&&typeof data.taskDate==='string'){
    target.searchParams.set('qingxuTask',data.taskId);
    target.searchParams.set('qingxuDate',data.taskDate);
  }
  await self.registration.showNotification(title,{
    body,
    icon:new URL('icon-192.png',SCOPE).href,
    badge:new URL('icon-192.png',SCOPE).href,
    tag:typeof data.tag==='string'?data.tag:'qingxu-task-reminder',
    renotify:false,
    data:{url:target.href,taskId:data.taskId||'',taskDate:data.taskDate||''}
  });
}
self.addEventListener('push',event=>{
  event.waitUntil((async()=>{let data={};try{data=event.data?.json()||{}}catch{}await showQingxuNotification(data)})());
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const notificationData=event.notification.data||{};
    let target=notificationData.url||'';
    if(!target&&typeof notificationData.taskId==='string'&&typeof notificationData.taskDate==='string'){
      const taskUrl=new URL('./',SCOPE);
      taskUrl.searchParams.set('qingxuTask',notificationData.taskId);
      taskUrl.searchParams.set('qingxuDate',notificationData.taskDate);
      target=taskUrl.href;
    }
    target=target||SCOPE;
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const client of windows){
      if(client.url.startsWith(SCOPE)){
        try{const navigated=await client.navigate(target);await (navigated||client).focus();return;}catch(_){try{await client.focus();return;}catch(__){}}
      }
    }
    await self.clients.openWindow(target);
  })());
});
