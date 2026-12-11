/* Qingxu V0.35.3 task Web Push; task names are queued privately for delivery. */
(()=>{
const KEY='qingxu-push-device-v1';
const cfg=()=>window.QINGXU_PUSH_CONFIG||{};
let message='尚未检查后台推送', deviceState=null, active=false, working=false, lastSchedule='', scheduleBusy=false;
const types=['task'];
const local=()=>{try{return JSON.parse(localStorage.getItem(KEY)||'null')}catch{return null}};
const api=()=>window.qingxuPushBridge;
const status=()=>{const el=document.getElementById('push-status');if(el&&el.textContent!==message)el.textContent=message;};
const setMsg=s=>{message=s;status()};
const b64=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('');
async function rpc(name,args={}){if(name==='qingxu_push_disable'?!api()?.authenticated():!api()?.ready())throw Error('请先登录、解锁并完成云同步');return api().rpc(name,args);}
function supported(){return isSecureContext&&'serviceWorker'in navigator&&'PushManager'in window&&'Notification'in window;}
function zone(){return db.notificationPrefs?.pushZone||Intl.DateTimeFormat().resolvedOptions().timeZone||'Asia/Shanghai';}
function parts(t,z){const a=new Intl.DateTimeFormat('en-CA',{timeZone:z,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(t);return Object.fromEntries(a.map(p=>[p.type,p.value]));}
function isoDay(t,z){const p=parts(t,z);return `${p.year}-${p.month}-${p.day}`;}
function wallTime(d,t,z){const wanted=Date.parse(d+'T'+t+':00Z');let v=wanted;for(let i=0;i<3;i++){const p=parts(v,z),actual=Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);v+=wanted-actual;}return v;}
function addDay(d,n){const t=new Date(d+'T12:00:00Z');t.setUTCDate(t.getUTCDate()+n);return t.toISOString().slice(0,10);}
async function makeJobs(){
 if(!prefs().enabled)return [];
 const z=zone(),now=Date.now(),today=isoDay(now,z),items=[];
 const add=(x,d,due)=>{
  const taskId=String(x.id||''),taskName=String(x.name||'').trim();
  if(!taskId||!taskName)return;
  if(Number.isFinite(due)&&due>=now-5*60000&&due<=now+90*86400000){
   items.push({kind:'task',id:taskId,due,task_id:taskId,task_date:d,task_name:taskName.slice(0,300)});
  }
 };
 for(let i=0;i<=91;i++){
  const d=addDay(today,i);
  for(const x of tasksOn(d)){
   if(!x.done&&validReminder(x))add(x,d,wallTime(d,x.time,z)-Number(x.reminder)*60000);
  }
 }
 if(items.length>10000)throw Error('提醒数量超过上限，请减少周期提醒');
 return Promise.all(items.map(async j=>({
  job_id:await hash(j.kind+'|'+j.id+'|'+j.due),
  kind:j.kind,
  due_at:new Date(j.due).toISOString(),
  task_id:j.task_id,
  task_date:j.task_date,
  task_name:j.task_name
 })));
}
async function refreshSchedule(force=false){if(scheduleBusy||!api()?.ready()||!cfg().publicKey||!navigator.onLine)return;const rev=api().revision(),stamp=api().owner()+'|'+rev+'|'+isoDay(Date.now(),zone());if(!force&&stamp===lastSchedule)return;scheduleBusy=true;try{const jobs=await makeJobs();if(!api().ready()||api().revision()!==rev)return;await rpc('qingxu_push_replace',{p_revision:rev,p_jobs:jobs});lastSchedule=stamp;if(active)setMsg('后台提醒已更新 · 未来90天');}catch(e){setMsg('后台提醒更新失败：'+(e.message||e));}finally{scheduleBusy=false;}}
async function refreshDevices(){if(!api()?.ready()){if(!api()?.authenticated())active=false;setMsg('后台推送需要登录并完成云同步；本机模式仍可前台提醒。');return;}if(!cfg().publicKey){setMsg('管理员尚未配置 Web Push 公钥');return;}try{const rows=await rpc('qingxu_push_devices_list');const l=local();deviceState=(rows||[]).find(r=>r.device_id===l?.id&&l?.owner===api().owner())||null;active=!!(deviceState?.enabled&&supported()&&Notification.permission==='granted');if(l?.owner===api().owner()&&!deviceState?.enabled)localStorage.removeItem(KEY);setMsg(active?`本机后台推送已开启${deviceState.last_result?' · '+deviceState.last_result:''}`:'本机后台推送未开启');const el=document.getElementById('push-devices');if(el){el.replaceChildren();for(const r of rows||[]){const line=document.createElement('div');line.className='line';const info=document.createElement('div');info.textContent=(r.device_id===l?.id?'当前设备':'其他设备 '+r.device_id.slice(0,6))+' · '+(r.enabled?'已开启':'已关闭')+(r.last_result?' · '+r.last_result:'');line.append(info);if(r.enabled){const b=document.createElement('button');b.textContent='关闭';b.onclick=()=>disable(r.device_id).catch(()=>{});line.append(b);}el.append(line);}}}catch(e){setMsg('无法读取后台推送状态：'+(e.message||e));}}
async function enable(){if(working)return;if(!api()?.ready())return setMsg('请先登录、解锁并完成云同步');if(!cfg().publicKey)return setMsg('请管理员配置 Web Push 公钥');if(!supported())return setMsg('iPhone 请先通过 Safari 添加到主屏幕，再从桌面打开晴序。');working=true;try{const perm=Notification.permission==='granted'?'granted':await Notification.requestPermission();if(perm!=='granted')throw Error('通知权限未获准');const reg=await navigator.serviceWorker.ready;let sub=await reg.pushManager.getSubscription();const key=b64(cfg().publicKey);if(sub&&sub.options.applicationServerKey&&Array.from(new Uint8Array(sub.options.applicationServerKey)).join()!=Array.from(key).join()){await sub.unsubscribe();sub=null;}if(!sub)sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});const id=await hash(sub.endpoint);const picked=['task'];await rpc('qingxu_push_register',{p_device:id,p_subscription:sub.toJSON(),p_types:picked});localStorage.setItem(KEY,JSON.stringify({id,owner:api().owner()}));if(!db.notificationPrefs?.pushZone){db.notificationPrefs={...prefs(),pushZone:zone()};save();await window.cloudSyncNow(true);}await refreshDevices();await refreshSchedule(true);}catch(e){setMsg('开启失败：'+(e.message||e));}finally{working=false;}}
async function disable(id=local()?.id){if(!id)return;try{await rpc('qingxu_push_disable',{p_device:id});if(id===local()?.id){active=false;localStorage.removeItem(KEY);const reg=await navigator.serviceWorker.getRegistration();const sub=await reg?.pushManager.getSubscription();if(sub)await sub.unsubscribe();}await refreshDevices();}catch(e){setMsg('关闭失败：'+(e.message||e));throw e;}}
async function test(){try{const l=local();if(!active||!l)throw Error('请先开启本机后台推送');await rpc('qingxu_push_test',{p_device:l.id});setMsg('测试已排队。现在可退到后台或锁屏；服务器每分钟检查一次。');}catch(e){setMsg('测试失败：'+(e.message||e));}}
window.qingxuPushCard=()=>card('后台推送通知',`<p id="push-status" class="muted">${esc(message)}</p><p class="muted">仅推送普通任务和周期任务。通知标题为「晴序 · 任务提醒」，正文显示具体任务名称；点击通知可进入对应日期的任务。iPhone 必须从主屏幕打开晴序。每次联网同步后更新未来90天的任务提醒。</p><div class="tools"><button class="primary" onclick="qingxuPushEnable()">开启 / 保存本机推送设置</button><button onclick="qingxuPushTest()">发送后台测试通知</button><button onclick="qingxuPushRefresh()">刷新设备状态</button></div><div id="push-devices"></div><small>提醒送达依赖网络、系统通知设置及后台服务。</small>`);
window.qingxuPushEnable=enable;window.qingxuPushTest=test;window.qingxuPushRefresh=refreshDevices;window.qingxuPushSchedule=refreshSchedule;window.qingxuPushActive=()=>active;window.qingxuPushRegistered=()=>{const l=local(),owner=api()?.owner();return !!(l?.id&&(!owner||l.owner===owner)&&supported()&&Notification.permission==='granted');};window.qingxuPushBeforeLogout=async()=>{if(local()?.owner===api()?.owner())await disable();};
window.addEventListener('online',()=>{refreshDevices();refreshSchedule();});window.addEventListener('focus',()=>refreshDevices());document.addEventListener('visibilitychange',()=>{if(!document.hidden){refreshDevices();refreshSchedule();}});
let oldPage=-1;setInterval(()=>{status();if(typeof page!=='undefined'&&page===9&&oldPage!==9)refreshDevices();if(typeof page!=='undefined')oldPage=page;},1200);
window.addEventListener('load',()=>refreshDevices());
})();
