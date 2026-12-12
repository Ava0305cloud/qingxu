// Qingxu static application cache. Increment RELEASE for each published update.
const RELEASE = '0.36-task-push-layout-test.1';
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

self.addEventListener('push', event=>{
 event.waitUntil((async()=>{
  let data={};
  try{data=event.data?.json()||{}}catch{}
  const isTest=data.title==='晴序 · 后台推送测试';
  const isTask=data.kind==='task'&&typeof data.taskId==='string'&&data.taskId.length>0&&/^\d{4}-\d{2}-\d{2}$/.test(String(data.taskDate||''));
  if(!isTask&&!isTest)return;
  const title=isTask?'晴序 · 任务提醒':'晴序 · 后台推送测试';
  const body=isTask?String(data.body||'你有一项任务需要处理。').slice(0,300):'后台推送已送达。';
  await self.registration.showNotification(title,{
   body,
   icon:new URL('icon-192.png',SCOPE).href,
   tag:typeof data.tag==='string'?data.tag:'qingxu-reminder',
   data:{url:SCOPE,kind:isTask?'task':'test',taskId:isTask?data.taskId:null,taskDate:isTask?data.taskDate:null}
  });
 })());
});
self.addEventListener('notificationclick',event=>{
 const notification=event.notification;
 notification.close();
 event.waitUntil((async()=>{
  const data=notification.data||{};
  const target=new URL('index.html',SCOPE);
  const isTask=data.kind==='task'&&typeof data.taskId==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(String(data.taskDate||''));
  if(isTask){
   target.searchParams.set('qingxuTaskId',data.taskId);
   target.searchParams.set('qingxuTaskDate',data.taskDate);
  }
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  for(const client of windows){
   if(!client.url.startsWith(SCOPE))continue;
   if(isTask){
    try{await client.navigate(target.href);await client.focus();return;}catch(_){}
   }else{
    await client.focus();return;
   }
  }
  await self.clients.openWindow(target.href);
 })());
});