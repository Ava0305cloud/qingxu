/* Qingxu Cloud Sync V0.36 测试版
 * Supabase Auth + Postgres + private Storage.
 * App data and attachments are encrypted in the browser before upload (AES-256-GCM).
 * The encryption key is derived from a separate user passphrase and stored locally
 * as a non-extractable CryptoKey in IndexedDB. Never place a service-role key here.
 */
(() => {
  'use strict';
  const CONFIG_KEY = 'qingxu-cloud-config';
  const META_KEY = 'qingxu-cloud-meta';
  const DB_KEY = 'qingxu-v1';
  const KEY_DB = 'qingxu-cloud-keyring';
  const KEY_STORE = 'keys';
  const TABLE = 'qingxu_vault';
  const BUCKET = 'qingxu-private';
  const ITERATIONS = 310000;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  // Prefer the deployment configuration, with a compatible legacy-device fallback.
  const deployed = window.QINGXU_CLOUD_CONFIG || {};
  function validPublicConfig(c) {
    if (!c || typeof c.url !== 'string' || typeof c.key !== 'string') return false;
    try { if (new URL(c.url).protocol !== 'https:') return false; } catch (_) { return false; }
    if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(c.key)) return true;
    // Legacy JWT is allowed only when its decoded role is anon, never service_role.
    try { const part = c.key.split('.')[1]; return c.key.split('.').length === 3 && JSON.parse(atob(part.replace(/-/g,'+').replace(/_/g,'/'))).role === 'anon'; } catch (_) { return false; }
  }
  const legacy = readJson(CONFIG_KEY, null);
  let config = validPublicConfig(deployed) ? deployed : (validPublicConfig(legacy) && (!deployed.url || legacy.url === deployed.url) ? legacy : null);
  let client = null;
  let session = null;
  let user = null;
  let vault = null;
  let vaultLoaded = false;
  let cryptoKey = null;
  let keySalt = null;
  let busy = false;
  let applyingCloud = false;
  let debounceTimer = null;
  let pollTimer = null;
  let statusText = config ? '正在连接晴序账号服务……' : '账号服务尚未由管理员配置';
  let statusKind = 'neutral';
  let conflictOpen = false;
  let deferredConflictKey = '';
  let recoveryMode = false;
  let authSubscription = null;
  let connecting = false, authResolved = false, entryGranted = false, offlineEntry = false, entryMode = 'login', cachedEntryGranted = false, vaultLoading = false;
  const ENTRY_SIGNED_OUT = 'qingxu-entry-signed-out';
  const LOCAL_MODE_KEY = 'qingxu-entry-local-only';
  let localOnly = localStorage.getItem(LOCAL_MODE_KEY) === '1' && !meta().userId;
  function mayChooseLocal() { return !user && !meta().userId && !recoveryMode && !(statusKind === 'busy' && /正在登录|正在创建账号/.test(statusText)); }
  window.cloudUseLocal = () => {
    if (!mayChooseLocal()) return;
    localStorage.setItem(LOCAL_MODE_KEY, '1'); localOnly = true; entryGranted = false;
    clearTimeout(debounceTimer); setStatus('仅在本机使用 · 云同步未启用', 'neutral');
  };
  window.cloudEnableAccount = () => {
    localStorage.removeItem(LOCAL_MODE_KEY); localOnly = false; entryMode = 'login';
    setStatus('正在检查账号服务……', 'neutral');
    if (!client) connectClient(); else if (user) loadVaultState(); else refreshPanel();
  };
  function localOwnerMismatch() { const owner = meta().userId; return !!(user && owner && owner !== user.id); }
  function canUseOffline() { return !navigator.onLine && !!meta().lastSyncAt && !!meta().userId && localStorage.getItem(ENTRY_SIGNED_OUT) !== '1' && !localOwnerMismatch(); }
  function setEntryLock(locked) {
    const root = document.documentElement, wasLocked = root.classList.contains('entry-locked');
    root.classList.toggle('entry-locked', locked);
    if (locked && !wasLocked) { for(const d of document.querySelectorAll('dialog[open]:not(.cloud-choice-dialog)')) d.close(); window.scrollTo(0,0); }
    if (!locked && wasLocked) { if(typeof go === 'function') go(0); if(typeof checkReminders === 'function') checkReminders(); }
  }
  function refreshEntry() {
    const panel = document.getElementById('entry-body'); if (!panel) return;
    const m = meta();
    if (localOnly) { setEntryLock(false); return; }
    // Restore an already-unlocked local workspace while the saved Supabase session is checked.
    if (cachedEntryGranted) {
      if (!authResolved) { setEntryLock(false); return; }
      if (user && user.id === m.userId && cryptoKey && !recoveryMode && !localOwnerMismatch()) { entryGranted = true; setEntryLock(false); return; }
      if (!user && canUseOffline()) { cachedEntryGranted = false; offlineEntry = true; setEntryLock(false); return; }
      cachedEntryGranted = false; entryGranted = false;
    }
    if (user && !localOwnerMismatch() && cryptoKey && !busy && m.userId === user.id && m.lastSyncAt && !recoveryMode) entryGranted = true;
    if (localOwnerMismatch() || recoveryMode || (authResolved && !user && !offlineEntry)) entryGranted = false;
    if ((entryGranted && user && !recoveryMode && !localOwnerMismatch()) || (offlineEntry && canUseOffline())) { setEntryLock(false); return; }
    setEntryLock(true);
    const title = document.getElementById('entry-title'), st = document.getElementById('entry-status');
    const showStatus = statusKind === 'error' || statusKind === 'busy' || /注册请求|邮件|已退出|密码已更新/.test(statusText);
    st.hidden = !showStatus; st.className = 'entry-status cloud-sync-status cloud-' + statusKind;
    st.textContent = showStatus ? statusText : '';
    let mode, html;
    if (localOwnerMismatch()) {
      mode = 'mismatch'; title.textContent = '此设备已有其他账号的数据';
      html = '<p>为防止私人记录被上传到其他账号，请退出并登录原账号，或使用独立浏览器用户资料。原有记录不会被删除。</p><button class="primary entry-submit" onclick="cloudLogout()">退出当前账号</button>';
    } else if (!config) {
      mode = 'unconfigured'; title.textContent = '晴序账号'; html = '<p>账号服务尚未完成部署配置，请网站管理员检查 cloud-config.js。</p><button class="entry-submit" onclick="location.reload()">重新加载</button>';
    } else if (!authResolved || !client) {
      mode = 'connecting'; title.textContent = '晴序账号'; html = '<p>正在连接账号服务并检查登录状态。</p><button class="entry-submit" onclick="cloudRetryConnect()">重新连接</button>';
    } else if (!user) {
      mode = 'auth-' + entryMode; title.textContent = entryMode === 'signup' ? '注册晴序账号' : entryMode === 'reset' ? '找回登录密码' : '晴序账号';
      const reset = entryMode === 'reset', signup = entryMode === 'signup';
      html = `<p>${reset?'输入注册邮箱，接收密码重置链接。':signup?'创建账号，在不同设备同步你的生活记录。':'登录后，在不同设备同步你的生活记录。'}</p><form id="entry-auth-form"><label>邮箱<input id="entry-email" type="email" autocomplete="username" placeholder="请输入邮箱" required></label>${reset?'':`<label>密码<div class="entry-password"><input id="entry-password" type="password" autocomplete="${signup?'new-password':'current-password'}" placeholder="${signup?'至少 8 位':'请输入密码'}" required minlength="8"><button type="button" class="entry-eye" aria-label="显示密码" onclick="cloudToggleEntryPassword()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></button></div></label>`}<button type="submit" class="primary entry-submit">${reset?'发送重置邮件':signup?'注册账号':'登录'}</button></form><div class="entry-links">${entryMode==='login'?'<button onclick="cloudEntryMode(&quot;signup&quot;)">注册账号</button><button onclick="cloudEntryMode(&quot;reset&quot;)">忘记密码</button>':'<button onclick="cloudEntryMode(&quot;login&quot;)">返回登录</button>'}</div>`;
    } else if (recoveryMode) {
      mode = 'recovery'; title.textContent = '设置新登录密码'; html = '<p>同步加密密码不会随登录密码改变。</p><label>新密码<input id="cloud-reset-pass" type="password" autocomplete="new-password" minlength="8"></label><button class="primary entry-submit" onclick="cloudSetNewLoginPassword()">保存新密码</button>';
    } else if (!vaultLoaded) {
      mode = 'loading'; title.textContent = '准备你的工作台'; html = '<p>正在检查云端数据……</p><button class="entry-submit" onclick="cloudRetryVault()">重新检查</button><div class="entry-links"><button onclick="cloudLogout()">退出账号</button></div>';
    } else if (!cryptoKey) {
      mode = vault ? 'unlock' : 'create'; title.textContent = vault ? '解锁同步数据' : '保护你的数据';
      html = vault ? '<p>新设备首次登录，请输入原来设置的同步加密密码。</p><label>同步加密密码<input id="cloud-unlock-pass" type="password" autocomplete="off" placeholder="请输入同步加密密码"></label><button class="primary entry-submit" onclick="cloudUnlockExisting()">解锁并同步</button>' : '<p>首次使用，请设置独立的同步加密密码（至少 12 位）。请妥善保存，忘记后可能无法恢复云端数据。</p><label>同步加密密码<input id="cloud-new-pass" type="password" autocomplete="new-password" placeholder="至少 12 位"></label><label>确认同步加密密码<input id="cloud-new-pass2" type="password" autocomplete="new-password" placeholder="再次输入"></label><button class="primary entry-submit" onclick="cloudCreateVault()">创建并首次同步</button>';
      html += '<div class="entry-links"><button onclick="cloudLogout()">退出账号</button></div>';
    } else {
      mode = 'syncing'; title.textContent = '准备你的工作台'; html = '<p>正在同步你的记录和附件。首次同步完成后会自动进入今日概览。</p><button class="primary entry-submit" onclick="cloudRetryInitialSync()">重新同步</button><div class="entry-links"><button onclick="cloudLogout()">退出账号</button></div>';
    }
    if(panel.dataset.mode !== mode) { panel.dataset.mode = mode; panel.innerHTML = html; const form = panel.querySelector('form'); if(form) form.addEventListener('submit', e => {e.preventDefault(); if(statusKind==='busy')return; if(entryMode==='signup')window.cloudSignUp(); else if(entryMode==='reset')window.cloudResetPassword(); else window.cloudSignIn();}); }
    const submit = panel.querySelector('button[type=submit]'); if(submit) submit.disabled = statusKind==='busy';
    const extra = document.getElementById('entry-extra');
    const extras = (mayChooseLocal()?'<div class="entry-local-option"><button class="entry-local-button" onclick="cloudUseLocal()">仅在本机使用</button><small>无需注册，记录仅保存在此浏览器。以后可在「我的空间」启用云同步。</small></div>':'') + (canUseOffline()?'<button onclick="cloudEnterOffline()">离线使用本机记录</button>':'') + (localHasData(db)?'<button onclick="backupFull()">导出本机完整备份</button>':'');
    if(extra.innerHTML !== extras) extra.innerHTML = extras;
  }
  window.cloudEntryMode = mode => { const email = document.getElementById('entry-email')?.value || ''; entryMode=mode; setStatus('', 'neutral'); const field=document.getElementById('entry-email'); if(field) field.value=email; };
  window.cloudToggleEntryPassword = () => { const el=document.getElementById('entry-password'); if(!el)return; el.type=el.type==='password'?'text':'password'; document.querySelector('.entry-eye')?.setAttribute('aria-label',el.type==='password'?'显示密码':'隐藏密码'); };
  window.cloudEnterOffline = () => { if(canUseOffline()){offlineEntry=true;setEntryLock(false);} };
  window.cloudRetryVault = () => loadVaultState();
  window.cloudRetryInitialSync = () => {deferredConflictKey='';return cloudSyncNow(true);};
  function authInput(id) { return document.querySelector((document.documentElement.classList.contains('entry-locked') ? '#entry-body #' : '.cloud-sync-card #') + id); }


  function readJson(key, fallback) {
    try { const value = localStorage.getItem(key); return value ? JSON.parse(value) : fallback; }
    catch (_) { return fallback; }
  }
  function writeJson(key, value) { localStorage.setItem(key, JSON.stringify(value)); }
  function safeText(value) { return typeof esc === 'function' ? esc(value) : String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function meta() { return readJson(META_KEY, {}); }
  function setMeta(value) { writeJson(META_KEY, value); }
  function setStatus(message, kind = 'neutral', refresh = true) {
    statusText = message; statusKind = kind;
    if (refresh) refreshPanel();
  }
  function refreshPanel() {
    try {
      refreshEntry();
      if (typeof page === 'undefined' || page !== 9) return;
      const old = document.querySelector('.cloud-sync-card');
      if (!old) { if (typeof render === 'function') render(); return; }
      const template = document.createElement('template');
      template.innerHTML = cloudSyncCard();
      const fresh = template.content.firstElementChild;
      // Never replace the settings page or an unchanged login/unlock form during polling.
      const status = old.querySelector('.cloud-sync-status');
      const nextStatus = fresh.querySelector('.cloud-sync-status');
      if (status.className !== nextStatus.className) status.className = nextStatus.className;
      if (status.textContent !== nextStatus.textContent) status.querySelector('b').textContent = nextStatus.textContent;
      const body = old.querySelector('.cloud-sync-body'), nextBody = fresh.querySelector('.cloud-sync-body');
      if (!body || !nextBody) { old.replaceWith(fresh); return; }
      if (body.dataset.state !== nextBody.dataset.state) { old.querySelector(".cloud-heading h2").textContent = fresh.querySelector(".cloud-heading h2").textContent; body.replaceWith(nextBody); return; }
      const details = body.querySelector('.cloud-sync-details'), nextDetails = nextBody.querySelector('.cloud-sync-details');
      if (details && nextDetails && details.innerHTML !== nextDetails.innerHTML) details.innerHTML = nextDetails.innerHTML;
    } catch (error) { console.warn('晴序同步状态更新失败', error); }
  }
  function formatTime(value) {
    if (!value) return '尚未同步';
    try { return new Date(value).toLocaleString('zh-CN', {hour12:false}); } catch (_) { return value; }
  }
  function statusIcon() { return statusKind === 'success' ? '✓' : statusKind === 'error' ? '!' : statusKind === 'busy' ? '↻' : '·'; }

  function cloudSyncCard() {
    const status = localOnly ? '<div class="cloud-sync-status cloud-neutral"><b>· 仅在本机使用 · 云同步未启用</b></div>' : `<div class="cloud-sync-status cloud-${statusKind}"><b>${statusIcon()} ${safeText(statusText)}</b></div>`;
    let body = '';
    if (localOnly) {
      body = '<p class="muted">当前记录仅保存在本机浏览器，不会上传云端。需要跨设备使用时，可登录或注册晴序账号，并迁移现有记录。</p><div class="tools"><button class="primary" onclick="cloudEnableAccount()">登录 / 注册 · 启用云同步</button></div>';
    } else if (!config?.url || !config?.key) {
      body = `<p class="muted">晴序账号服务尚未完成部署配置，请联系网站管理员。本机记录仍可正常使用。</p>`;
    } else if (!client) {
      body = `<p class="muted">正在连接晴序账号服务。若暂时无法连接，请检查网络后重试；本地功能仍可使用。</p><div class="tools"><button class="primary" onclick="cloudRetryConnect()">重新连接</button></div>`;
    } else if (!user) {
      body = `<p class="muted">使用邮箱和密码注册或登录晴序，所有设备使用同一账号。首次注册可能需要验证邮箱。</p>
        <label>邮箱<input id="cloud-auth-email" type="email" autocomplete="username" placeholder="name@example.com"></label>
        <label>登录密码<input id="cloud-auth-password" type="password" autocomplete="current-password" minlength="8" placeholder="至少 8 位"></label>
        <div class="tools"><button class="primary" onclick="cloudSignIn()">登录</button><button onclick="cloudSignUp()">注册账号</button><button onclick="cloudResetPassword()">忘记登录密码</button></div>`;
    } else {
      body = `<div class="cloud-user-row"><b>已登录</b><span>${safeText(user.email || user.id)}</span></div>`;
      if (recoveryMode) {
        body += `<p class="muted">请设置新的邮箱登录密码。此操作不会改变云端数据的同步加密密码。</p><label>新登录密码<input id="cloud-reset-pass" type="password" minlength="8" autocomplete="new-password"></label><div class="tools"><button class="primary" onclick="cloudSetNewLoginPassword()">保存新登录密码</button></div>`;
      } else if (!vaultLoaded) {
        body += `<p class="muted">正在检查该账号的云端数据……</p>`;
      } else if (!cryptoKey) {
        if (vault) {
          body += `<p class="muted">云端已有加密数据。请在此设备输入首次设置的「同步加密密码」以解锁。它与邮箱登录密码不同。</p>
            <label>同步加密密码<input id="cloud-unlock-pass" type="password" autocomplete="off" placeholder="输入同步加密密码"></label>
            <div class="tools"><button class="primary" onclick="cloudUnlockExisting()">解锁并同步</button><button onclick="cloudLogout()">退出账号</button></div>`;
        } else {
          body += `<p class="muted">这是该账号的首次云同步。请设置一个独立的同步加密密码，其他设备需要输入同一个密码才能解密数据。</p>
            <label>设置同步加密密码<input id="cloud-new-pass" type="password" autocomplete="new-password" placeholder="至少 12 位，建议使用长句"></label>
            <label>再次输入同步加密密码<input id="cloud-new-pass2" type="password" autocomplete="new-password" placeholder="再次输入"></label>
            <small class="cloud-warning">重要：云端数据采用端到端加密。忘记同步加密密码且没有仍可解锁的设备时，云端数据无法恢复。请妥善保管。</small>
            <div class="tools"><button class="primary" onclick="cloudCreateVault()">创建加密密钥并首次同步</button><button onclick="cloudLogout()">退出账号</button></div>`;
        }
      } else {
        const m = meta();
        body += `<div class="cloud-sync-details"><span>云端版本：${vault ? Number(vault.revision || 0) : '尚未创建'}</span><span>上次同步：${safeText(formatTime(m.lastSyncAt))}</span></div>
          <p class="muted">本机保存后约 2 秒尝试同步；其他设备有更新时，联网状态下约每 30 秒检查一次。离线修改会留在本机，恢复网络后再同步。</p>
          <div class="tools"><button class="primary" onclick="cloudSyncNow(true)">↻ 立即同步</button><button onclick="cloudShowHistory()">云端历史版本</button><button onclick="cloudLogout()">退出当前设备账号</button></div>`;
      }
    }
    const mode = localOnly ? 'local' : !config ? 'unconfigured' : !client ? 'connecting' : !user ? 'login' : recoveryMode ? 'recovery' : !vaultLoaded ? 'loading' : !cryptoKey ? (vault ? 'unlock' : 'create') : 'ready';
    const state = safeText(mode + ':' + (user?.id || ''));
    return `<section class="card cloud-sync-card"><div class="cloud-heading"><h2>☁ ${localOnly ? '本机使用与云同步' : !user ? '晴序账号' : '云端账号与多设备同步'}</h2><span class="pill">V0.36 测试版</span></div>${status}<div class="cloud-sync-body" data-state="${state}">${body}</div><div class="cloud-privacy"><b>隐私保护</b><small>记录和附件在设备上加密后才上传。云端账号之间有独立访问权限；同步加密密码不会上传。请勿在公共或多人共用的浏览器中保存私人资料。</small></div></section>`;
  }
  window.cloudSyncCard = cloudSyncCard;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src; script.async = true;
      script.onload = () => resolve();
      script.onerror = () => { script.remove(); reject(new Error('加载 Supabase 客户端失败：' + src)); };
      document.head.appendChild(script);
    });
  }
  async function ensureSdk() {
    if (window.supabase?.createClient) return;
    const urls = [
      'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0',
      'https://unpkg.com/@supabase/supabase-js@2.120.0'
    ];
    let last;
    for (const url of urls) {
      try { await loadScript(url); if (window.supabase?.createClient) return; }
      catch (error) { last = error; }
    }
    throw last || new Error('Supabase SDK 未加载。请检查网络或 CDN 访问。');
  }
  async function connectClient() {
    if (localOnly || !config?.url || !config?.key) return;
    if (connecting || (client && authResolved)) return;
    connecting = true;
    setStatus('正在连接 Supabase……', 'busy');
    try {
      await ensureSdk();
      if (localOnly) { connecting = false; return; }
      client = window.supabase.createClient(config.url, config.key, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' }
      });
      if (authSubscription?.data?.subscription) authSubscription.data.subscription.unsubscribe();
      authSubscription = client.auth.onAuthStateChange((event, nextSession) => {
        if (event === 'PASSWORD_RECOVERY') recoveryMode = true;
        const nextUser = nextSession?.user || null;
        const changed = user?.id !== nextUser?.id;
        session = nextSession; user = nextUser;
        authResolved = true;
        if (event === 'SIGNED_OUT') { cachedEntryGranted=false; entryGranted=false; offlineEntry=false; localStorage.setItem(ENTRY_SIGNED_OUT,'1'); }
        if (changed) {
          const cachedOwnerMatches = !!(cachedEntryGranted && nextUser && meta().userId === nextUser.id);
          if (!cachedOwnerMatches) { cachedEntryGranted=false; entryGranted=false; offlineEntry=false; cryptoKey = null; keySalt = null; vault = null; vaultLoaded = false; }
        }
        setTimeout(async () => {
          if (localOnly) return;
          if (user) { if (!vaultLoaded || event === 'PASSWORD_RECOVERY') await loadVaultState(); }
          else { vaultLoaded = false; setStatus('已连接，请登录或注册。', 'success'); }
          refreshPanel();
        }, 0);
      });
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      session = data.session; user = session?.user || null; authResolved = true;
      if (localOnly) { connecting = false; return; }
      if (user) await loadVaultState();
      else setStatus('连接成功，请登录或注册。', 'success');
    } catch (error) {
      client = null; setStatus(error.message || '连接失败', 'error');
    }
    connecting = false;
    refreshPanel();
  }
  window.cloudRetryConnect = () => connectClient();
  function authFields() {
    const email = (authInput('entry-email') || authInput('cloud-auth-email'))?.value.trim();
    const password = (authInput('entry-password') || authInput('cloud-auth-password'))?.value || '';
    if (!email || !password) throw new Error('请填写邮箱和登录密码。');
    if (password.length < 8) throw new Error('登录密码至少 8 位。');
    return { email, password };
  }
  window.cloudSignUp = async () => {
    try {
      if (!client) throw new Error('晴序账号服务尚未连接，请检查网络后重试。');
      const { email, password } = authFields();
      setStatus('正在创建账号……', 'busy');
      const { data, error } = await client.auth.signUp({ email, password, options: { emailRedirectTo: location.href.split('#')[0] } });
      if (error) throw error;
      if (data.session) { session = data.session; user = data.user; authResolved=true; await loadVaultState(); }
      else setStatus('注册请求已提交。请打开邮箱中的验证链接，再返回晴序登录。', 'success');
    } catch (error) { setStatus(error.message || '注册失败', 'error'); }
  };
  window.cloudSignIn = async () => {
    try {
      if (!client) throw new Error('晴序账号服务尚未连接，请检查网络后重试。');
      const { email, password } = authFields();
      setStatus('正在登录……', 'busy');
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw error;
      session = data.session; user = data.user; authResolved=true; await loadVaultState();
    } catch (error) { setStatus(error.message || '登录失败', 'error'); }
  };
  window.cloudResetPassword = async () => {
    try {
      const email = (authInput('entry-email') || authInput('cloud-auth-email'))?.value.trim();
      if (!email) throw new Error('请先填写邮箱。');
      const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: location.href.split('#')[0] });
      if (error) throw error;
      setStatus('已发送登录密码重置邮件，请检查邮箱。同步加密密码不会随登录密码重置。', 'success');
    } catch (error) { setStatus(error.message || '发送失败', 'error'); }
  };
  window.cloudSetNewLoginPassword = async () => {
    try {
      const password = authInput('cloud-reset-pass')?.value || '';
      if (password.length < 8) throw new Error('新登录密码至少 8 位。');
      const { error } = await client.auth.updateUser({ password });
      if (error) throw error;
      recoveryMode = false;
      setStatus('邮箱登录密码已更新。同步加密密码保持不变。', 'success');
    } catch (error) { setStatus(error.message || '更新登录密码失败', 'error'); }
  };
  window.cloudLogout = async () => {
    try {
      if(busy) throw new Error('同步进行中，请完成后再退出。');
      await window.qingxuPushBeforeLogout?.();
      if (client) { const { error } = await client.auth.signOut({ scope: 'local' }); if (error) throw error; }
      localStorage.setItem(ENTRY_SIGNED_OUT,'1'); cachedEntryGranted=false; entryGranted=false; offlineEntry=false; recoveryMode=false; entryMode='login';
      user = null; session = null; cryptoKey = null; keySalt = null; vault = null; vaultLoaded = false;
      setStatus('已退出当前设备账号。其他设备的登录状态不受影响。', 'success');
    } catch (error) { setStatus(error.message || '退出失败', 'error'); }
  };

  function bytesToBase64(bytes) {
    let binary = ''; const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    return btoa(binary);
  }
  function base64ToBytes(value) {
    const binary = atob(value); const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }
  function randomBytes(size) { const bytes = new Uint8Array(size); crypto.getRandomValues(bytes); return bytes; }
  async function deriveEncryptionKey(passphrase, saltB64) {
    if (!crypto?.subtle) throw new Error('当前浏览器不支持 Web Crypto。请通过 HTTPS 打开晴序。');
    const material = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: base64ToBytes(saltB64), iterations: ITERATIONS, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function encryptBytes(plainBytes, aad) {
    const iv = randomBytes(12);
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(aad) }, cryptoKey, plainBytes));
    const packed = new Uint8Array(iv.length + encrypted.length); packed.set(iv, 0); packed.set(encrypted, iv.length); return packed;
  }
  async function decryptBytes(packed, aad, key = cryptoKey) {
    if (!key) throw new Error('同步加密密钥尚未解锁。');
    const bytes = packed instanceof Uint8Array ? packed : new Uint8Array(packed);
    if (bytes.length < 29) throw new Error('云端密文格式不正确。');
    const iv = bytes.slice(0, 12), ciphertext = bytes.slice(12);
    try { return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(aad) }, key, ciphertext)); }
    catch (_) { throw new Error('同步加密密码不正确，或云端数据已损坏。'); }
  }
  async function encryptSnapshot(data) {
    const bytes = encoder.encode(JSON.stringify(data));
    return bytesToBase64(await encryptBytes(bytes, `qingxu-vault:${user.id}:v1`));
  }
  async function decryptSnapshot(ciphertext, key = cryptoKey) {
    const bytes = await decryptBytes(base64ToBytes(ciphertext), `qingxu-vault:${user.id}:v1`, key);
    const data = JSON.parse(decoder.decode(bytes));
    validateCloudData(data);
    return data;
  }
  async function sha256(text) {
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
    return bytesToBase64(new Uint8Array(digest));
  }

  function openKeyDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(KEY_DB, 1);
      request.onupgradeneeded = () => { const db = request.result; if (!db.objectStoreNames.contains(KEY_STORE)) db.createObjectStore(KEY_STORE, { keyPath: 'userId' }); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('无法打开本机加密密钥存储。'));
      request.onblocked = () => reject(new Error('加密密钥存储被其他页面占用，请关闭其他晴序页面后重试。'));
    });
  }
  async function keyringGet(userId) {
    const db = await openKeyDb();
    return new Promise((resolve, reject) => { const tx = db.transaction(KEY_STORE, 'readonly'); const req = tx.objectStore(KEY_STORE).get(userId); req.onsuccess = () => resolve(req.result || null); req.onerror = () => reject(req.error); });
  }
  async function keyringPut(userId, key, salt) {
    const db = await openKeyDb();
    return new Promise((resolve, reject) => { const tx = db.transaction(KEY_STORE, 'readwrite'); tx.objectStore(KEY_STORE).put({ userId, key, salt, savedAt: new Date().toISOString() }); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error || new Error('无法保存本机加密密钥。')); tx.onabort = () => reject(tx.error || new Error('保存本机加密密钥失败。')); });
  }
  async function keyringDelete(userId) {
    const db = await openKeyDb();
    return new Promise((resolve, reject) => { const tx = db.transaction(KEY_STORE, 'readwrite'); tx.objectStore(KEY_STORE).delete(userId); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
  }

  async function restoreLocalFirst() {
    if (localOnly || localStorage.getItem(ENTRY_SIGNED_OUT) === '1') return false;
    const m = meta();
    if (!m.userId || !m.lastSyncAt) return false;
    try {
      const saved = await keyringGet(m.userId);
      if (!saved?.key || !saved?.salt) return false;
      cryptoKey = saved.key; keySalt = saved.salt;
      cachedEntryGranted = true; entryGranted = true;
      setStatus('本机记录已就绪，正在后台连接云端……', 'neutral', false);
      setEntryLock(false);
      return true;
    } catch (error) {
      console.warn('晴序本机快速解锁暂不可用：', error);
      return false;
    }
  }

  async function fetchVault() {
    const { data, error } = await client.from(TABLE).select('user_id,salt,encrypted_payload,revision,updated_at').eq('user_id', user.id).maybeSingle();
    if (error) throw error;
    vault = data || null; vaultLoaded = true; return vault;
  }
  async function loadVaultState() {
    if (localOnly || !client || !user || vaultLoading) return;
    if (localOwnerMismatch()) {
      cachedEntryGranted=false; entryGranted=false; setEntryLock(true);
      setStatus('本机已有其他账号的数据，已阻止同步。','error'); return;
    }
    vaultLoading = true;
    let remoteFetched = false;
    const owner = user.id;
    try {
      const m = meta();
      const saved = cachedEntryGranted && cryptoKey && keySalt && m.userId === owner
        ? { key: cryptoKey, salt: keySalt }
        : await keyringGet(owner);
      // Show the last successfully synced local snapshot before waiting for Supabase.
      if (saved && m.userId === owner && m.lastSyncAt && localStorage.getItem(ENTRY_SIGNED_OUT) !== '1') {
        cryptoKey = saved.key; keySalt = saved.salt;
        cachedEntryGranted = true; entryGranted = true;
        setEntryLock(false);
        setStatus('本机记录已打开，正在后台检查云端更新……','neutral',false);
      }
      localStorage.removeItem(ENTRY_SIGNED_OUT);
      vaultLoaded = false;
      await fetchVault(); remoteFetched = true;
      if (saved && (!vault || saved.salt === vault.salt)) {
        cryptoKey = saved.key; keySalt = saved.salt;
        if (vault) await decryptSnapshot(vault.encrypted_payload, cryptoKey);
        cachedEntryGranted = false;
        entryGranted = !!(m.userId === owner && m.lastSyncAt);
      } else {
        cryptoKey = null; keySalt = vault?.salt || null;
        cachedEntryGranted = false; entryGranted = false;
        setEntryLock(true);
      }
      setStatus(vault ? (cryptoKey ? '本机记录已打开，正在后台检查同步状态……' : '已找到云端数据，请输入同步加密密码。') : (cryptoKey ? '本机数据已就绪，准备首次上传。' : '账号已就绪，请设置同步加密密码。'), 'success', false);
      refreshPanel();
      if (cryptoKey) await cloudSyncNow(false, vault);
    } catch (error) {
      if (!remoteFetched && cachedEntryGranted && user?.id === meta().userId && cryptoKey) {
        setStatus('云端暂时无法连接，本机记录仍可使用；恢复网络后会自动同步。','neutral');
        setEntryLock(false);
      } else {
        cachedEntryGranted = false; entryGranted = false; cryptoKey = null; keySalt = vault?.salt || null;
        setStatus(error.message || '读取云端状态失败', 'error');
      }
    } finally {
      vaultLoading = false;
      refreshPanel();
    }
  }

  window.cloudUnlockExisting = async () => {
    try {
      if (!vault || !user) throw new Error('未找到该账号的云端数据。');
      const pass = authInput('cloud-unlock-pass')?.value || '';
      if (!pass) throw new Error('请输入同步加密密码。');
      setStatus('正在解锁加密数据……', 'busy');
      const candidate = await deriveEncryptionKey(pass, vault.salt);
      await decryptSnapshot(vault.encrypted_payload, candidate);
      cryptoKey = candidate; keySalt = vault.salt;
      await keyringPut(user.id, cryptoKey, keySalt);
      await cloudSyncNow(false);
    } catch (error) { setStatus(error.message || '解锁失败', 'error'); }
  };
  window.cloudCreateVault = async () => {
    try {
      if (!user || vault) throw new Error('当前账号已存在云端数据，或尚未登录。');
      const pass = authInput('cloud-new-pass')?.value || '';
      const confirmPass = authInput('cloud-new-pass2')?.value || '';
      if (pass.length < 12) throw new Error('同步加密密码至少 12 位。');
      if (pass !== confirmPass) throw new Error('两次输入的同步加密密码不一致。');
      setStatus('正在生成本机加密密钥……', 'busy');
      keySalt = bytesToBase64(randomBytes(16));
      cryptoKey = await deriveEncryptionKey(pass, keySalt);
      await keyringPut(user.id, cryptoKey, keySalt);
      await cloudSyncNow(false);
    } catch (error) { setStatus(error.message || '创建加密密钥失败', 'error'); }
  };

  function allAttachments(data) {
    const found = new Map();
    for (const owner of backupOwners(data)) for (const item of owner.attachments || []) if (item?.id) found.set(item.id, item);
    return [...found.values()];
  }
  function validateCloudData(data) {
    if (!data || typeof data !== 'object') throw new Error('云端数据格式不正确。');
    if (typeof schemas !== 'undefined') for (const key of Object.keys(schemas)) if (!Array.isArray(data[key])) data[key] = [];
    if (!Array.isArray(data.medical)) data.medical = [];
    if (data.sleep !== undefined && typeof validateSleepRecords === 'function') validateSleepRecords(data.sleep);
    if (typeof validateLife === 'function') validateLife(data);
  }
  async function listCloudFiles() {
    const names = new Set();
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await client.storage.from(BUCKET).list(user.id, { limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } });
      if (error) throw error;
      for (const item of data || []) if (item.name) names.add(item.name);
      if (!data || data.length < 1000) break;
    }
    return names;
  }
  async function uploadAttachments(snapshot) {
    const refs = allAttachments(snapshot);
    if (!refs.length) return;
    const existing = await listCloudFiles();
    for (let i = 0; i < refs.length; i++) {
      const a = refs[i], path = `${user.id}/${a.id}.bin`;
      if (existing.has(`${a.id}.bin`)) continue;
      setStatus(`正在加密并上传附件 ${i + 1}/${refs.length}：${a.name || '附件'}`, 'busy');
      const blob = await attachmentBlob(a);
      if (!blob) throw new Error(`本机找不到附件「${a.name || a.id}」。请先在原设备恢复完整 ZIP 备份。`);
      const encrypted = await encryptBytes(new Uint8Array(await blob.arrayBuffer()), `qingxu-file:${user.id}:${a.id}:v1`);
      const { error } = await client.storage.from(BUCKET).upload(path, new Blob([encrypted], { type: 'application/octet-stream' }), { contentType: 'application/octet-stream', upsert: false });
      if (error && !/already exists|duplicate|409/i.test(error.message || '')) throw error;
      existing.add(`${a.id}.bin`);
    }
  }
  async function downloadAttachments(data) {
    const refs = allAttachments(data);
    for (let i = 0; i < refs.length; i++) {
      const a = refs[i];
      const local = await idbGet(a.id);
      if (local?.blob) continue;
      setStatus(`正在下载并解密附件 ${i + 1}/${refs.length}：${a.name || '附件'}`, 'busy');
      const { data: blob, error } = await client.storage.from(BUCKET).download(`${user.id}/${a.id}.bin`);
      if (error || !blob) throw new Error(`下载附件「${a.name || a.id}」失败：${error?.message || '云端文件不存在'}`);
      const packed = new Uint8Array(await blob.arrayBuffer());
      const plain = await decryptBytes(packed, `qingxu-file:${user.id}:${a.id}:v1`);
      await idbPut({ id: a.id, blob: new Blob([plain], { type: a.type || 'application/octet-stream' }), name: a.name || 'attachment', type: a.type || 'application/octet-stream', size: a.size || plain.length });
    }
  }
  async function archivePreviousVault(previous) {
    if (!previous || !user) return;
    const { error } = await client.from('qingxu_vault_history').insert({
      user_id: user.id,
      revision: Number(previous.revision),
      salt: previous.salt,
      encrypted_payload: previous.encrypted_payload,
      created_at: previous.updated_at || new Date().toISOString()
    });
    if (error && error.code !== '23505') {
      console.warn('Cloud history archive failed:', error.message);
      return;
    }
    const { data: rows, error: listError } = await client.from('qingxu_vault_history')
      .select('revision').eq('user_id', user.id).order('revision', { ascending: false }).limit(20);
    if (listError || !rows || rows.length < 20) return;
    const cutoff = Number(rows[rows.length - 1].revision);
    const { error: pruneError } = await client.from('qingxu_vault_history').delete()
      .eq('user_id', user.id).lt('revision', cutoff);
    if (pruneError) console.warn('Cloud history pruning skipped:', pruneError.message);
  }
  async function cleanupCloudOrphans(snapshot) {
    try {
      const keep = new Set(allAttachments(snapshot).map(a => `${a.id}.bin`));
      const { data: history, error: historyError } = await client.from('qingxu_vault_history')
        .select('encrypted_payload').eq('user_id', user.id).order('revision', { ascending: false }).limit(20);
      if (historyError) return; // Keep files if history cannot be inspected; safer than deleting recoverable attachments.
      for (const version of history || []) {
        try {
          const historicalData = await decryptSnapshot(version.encrypted_payload);
          for (const item of allAttachments(historicalData)) keep.add(`${item.id}.bin`);
        } catch (_) { return; }
      }
      const names = await listCloudFiles();
      const remove = [...names].filter(name => !keep.has(name)).map(name => `${user.id}/${name}`);
      for (let i = 0; i < remove.length; i += 100) {
        const { error } = await client.storage.from(BUCKET).remove(remove.slice(i, i + 100));
        if (error) console.warn('Cloud attachment cleanup skipped:', error.message);
      }
    } catch (error) { console.warn('Cloud attachment cleanup skipped:', error.message); }
  }
  async function uploadSnapshot(snapshot, expectedRevision) {
    await uploadAttachments(snapshot);
    const encryptedPayload = await encryptSnapshot(snapshot);
    const expected = Number(expectedRevision || 0);
    const previousVault = expected > 0 && vault ? { ...vault } : null;
    const nextRevision = expected + 1;
    const row = { user_id: user.id, salt: keySalt, encrypted_payload: encryptedPayload, revision: nextRevision, updated_at: new Date().toISOString() };
    setStatus('正在保存加密数据到云端……', 'busy');
    if (expected === 0) {
      const { data, error } = await client.from(TABLE).insert(row).select('user_id,salt,encrypted_payload,revision,updated_at').single();
      if (error) throw error;
      vault = data;
    } else {
      const { data, error } = await client.from(TABLE).update({ salt: row.salt, encrypted_payload: row.encrypted_payload, revision: nextRevision, updated_at: row.updated_at }).eq('user_id', user.id).eq('revision', expected).select('user_id,salt,encrypted_payload,revision,updated_at').maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('云端版本在同步期间发生变化，请重新检查冲突后再试。');
      vault = data;
      await archivePreviousVault(previousVault);
    }
    await cleanupCloudOrphans(snapshot);
    const hash = await sha256(JSON.stringify(db));
    const currentMeta = meta();
    const unchanged = hash === await sha256(JSON.stringify(snapshot));
    setMeta({ userId: user.id, revision: Number(vault.revision), lastLocalHash: hash, lastSyncAt: vault.updated_at || new Date().toISOString(), dirty: !unchanged || !!currentMeta.dirty && !unchanged });
    if (!unchanged) scheduleSync();
    setStatus(unchanged ? '同步成功，云端与本机数据一致。' : '已上传当前快照；本机随后又有新修改，将继续同步。', 'success');
  }
  async function downloadSnapshot(row, expectedLocalHash) {
    setStatus('正在解密云端记录……', 'busy');
    const next = await decryptSnapshot(row.encrypted_payload);
    await downloadAttachments(next);
    // Local-first allows editing while sync runs. Never overwrite edits made during the download.
    if (expectedLocalHash) {
      const localAtCheck = JSON.stringify(db);
      const currentLocalHash = await sha256(localAtCheck);
      if (currentLocalHash !== expectedLocalHash || JSON.stringify(db) !== localAtCheck || meta().dirty) {
        await resolveDivergence(row, 'conflict');
        return;
      }
    }
    const oldIds = allAttachments(db).map(a => a.id);
    applyingCloud = true;
    try {
      localStorage.setItem(DB_KEY, JSON.stringify(next));
      db = next;
    } finally { applyingCloud = false; }
    const keep = new Set(allAttachments(db).map(a => a.id));
    for (const id of oldIds) if (!keep.has(id)) { try { await idbDelete(id); } catch (_) {} }
    const hash = await sha256(JSON.stringify(db));
    setMeta({ userId: user.id, revision: Number(row.revision), lastLocalHash: hash, lastSyncAt: row.updated_at || new Date().toISOString(), dirty: false });
    vault = row;
    if (typeof render === 'function') render();
    if (typeof refreshStorageInfo === 'function') await refreshStorageInfo();
    setStatus('已从云端下载并恢复数据，当前设备已与云端一致。', 'success');
  }
  function localHasData(data = db) {
    if (!data || typeof data !== 'object') return false;
    return Object.keys(data).some(key => Array.isArray(data[key]) && data[key].length > 0);
  }
  async function choose(title, description, options) {
    return new Promise(resolve => {
      const dialog = document.createElement('dialog');
      dialog.className = 'cloud-choice-dialog';
      dialog.innerHTML = `<h2>${safeText(title)}</h2><p>${safeText(description)}</p><div class="tools"></div>`;
      const tools = dialog.querySelector('.tools');
      let result = 'later';
      for (const option of options) {
        const button = document.createElement('button');
        button.textContent = option.label;
        if (option.primary) button.className = 'primary';
        button.addEventListener('click', () => { result = option.value; dialog.close(); });
        tools.appendChild(button);
      }
      dialog.addEventListener('close', () => { dialog.remove(); resolve(result); }, { once: true });
      document.body.appendChild(dialog); dialog.showModal();
    });
  }
  function mergeRecord(local, remote) {
    if (!local || typeof local !== 'object' || !remote || typeof remote !== 'object') return local ?? remote;
    const result = { ...remote, ...local };
    for (const key of new Set([...Object.keys(remote), ...Object.keys(local)])) {
      const a = local[key], b = remote[key];
      if (Array.isArray(a) && Array.isArray(b)) {
        const map = new Map();
        for (const item of b) map.set(item && typeof item === 'object' && item.id ? `id:${item.id}` : `json:${JSON.stringify(item)}`, item);
        for (const item of a) map.set(item && typeof item === 'object' && item.id ? `id:${item.id}` : `json:${JSON.stringify(item)}`, item);
        result[key] = [...map.values()];
      } else if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
        result[key] = { ...b, ...a };
      }
    }
    return result;
  }
  function mergeSnapshots(local, remote) {
    const merged = { ...remote, ...local };
    const collections = [...Object.keys(schemas), 'sleep', 'ideas', 'events', 'wish', 'subscriptions'];
    for (const collection of collections) {
      const left = Array.isArray(local?.[collection]) ? local[collection] : [];
      const right = Array.isArray(remote?.[collection]) ? remote[collection] : [];
      const map = new Map();
      const recordKey = item => item && typeof item === 'object' && item.id ? `id:${item.id}` : `json:${JSON.stringify(item)}`;
      for (const item of right) map.set(recordKey(item), item);
      for (const item of left) {
        const key = recordKey(item);
        map.set(key, map.has(key) ? mergeRecord(item, map.get(key)) : item);
      }
      merged[collection] = [...map.values()];
    }
    validateCloudData(merged);
    return merged;
  }
  async function mergeWithCloud(row) {
    setStatus('正在读取云端数据，准备合并……', 'busy');
    const remoteData = await decryptSnapshot(row.encrypted_payload);
    await downloadAttachments(remoteData);
    const merged = mergeSnapshots(db, remoteData);
    // Verify every remote and local attachment is available before replacing the local snapshot.
    await downloadAttachments(merged);
    applyingCloud = true;
    try { localStorage.setItem(DB_KEY, JSON.stringify(merged)); db = merged; }
    finally { applyingCloud = false; }
    if (typeof render === 'function') render();
    await uploadSnapshot(merged, Number(row.revision || 0));
    setStatus('两边记录已合并并上传。相同 ID 的记录以本机字段为优先，日志和附件列表已合并。', 'success');
  }
  async function applyChoice(action, row) {
    if (action === 'merge') {
      if (!confirm('合并会保留两边不同 ID 的记录；同一 ID 的字段以本机为优先，日志和附件列表会合并。旧版本无法识别离线删除记录，某些已删除记录可能重新出现。请先导出完整 ZIP。确认合并？')) return;
      await mergeWithCloud(row); return;
    }
    if (action === 'download') {
      if (!confirm('下载云端版本将覆盖本机当前记录。建议先在本机导出完整 ZIP 备份。确认继续？')) return;
      await downloadSnapshot(row); return;
    }
    if (action === 'upload') {
      if (!confirm('上传本机版本将覆盖云端当前版本，其他设备下次同步时会收到本机版本。请确认本机数据完整，且已导出备份。继续？')) return;
      const local = JSON.parse(JSON.stringify(db));
      await uploadSnapshot(local, Number(row?.revision || 0)); return;
    }
    setStatus('检测到版本冲突，尚未覆盖任何一侧数据。请先导出备份，再点击「立即同步」处理。', 'error');
  }
  async function resolveDivergence(row, reason) {
    if (conflictOpen) return;
    const conflictKey = `${Number(row?.revision || 0)}:${await sha256(JSON.stringify(db))}`;
    if (deferredConflictKey === conflictKey) { setStatus('本机与云端仍有未处理的版本冲突；数据未被覆盖。修改任一侧或手动处理后再同步。', 'error'); return; }
    conflictOpen = true;
    try {
      const action = await choose(reason === 'first' ? '发现已有云端数据' : '检测到本机与云端均有新修改', reason === 'first'
        ? '这是本设备首次连接此账号，但本机也有记录。可以合并两边记录，或选择一侧覆盖另一侧。建议先导出完整 ZIP。'
        : '为避免覆盖另一台设备的新记录，晴序暂停自动同步。可以合并两边记录，或选择一侧覆盖另一侧。', [
          { value: 'merge', label: '合并两边记录（推荐）', primary: true },
          { value: 'download', label: '下载云端，覆盖本机' },
          { value: 'upload', label: '上传本机，覆盖云端' },
          { value: 'later', label: '暂不处理' }
        ]);
      if (action === 'later') deferredConflictKey = conflictKey;
      else deferredConflictKey = '';
      await applyChoice(action, row);
    } finally { conflictOpen = false; }
  }
  window.cloudShowHistory = async () => {
    try {
      if (!client || !user || !cryptoKey) throw new Error('请先登录并解锁同步加密密码。');
      setStatus('正在读取云端历史版本……', 'busy');
      const { data, error } = await client.from('qingxu_vault_history')
        .select('revision,created_at').eq('user_id', user.id).order('revision', { ascending: false }).limit(20);
      if (error) throw error;
      const dialog = document.createElement('dialog');
      dialog.className = 'cloud-choice-dialog';
      dialog.innerHTML = `<h2>云端历史版本</h2><p>最多保留最近 20 个已替换版本。恢复历史版本会将它重新设为当前版本，并把恢复前的当前版本存入历史记录。</p><div class="cloud-history-list"></div><div class="tools"><button type="button">关闭</button></div>`;
      const list = dialog.querySelector('.cloud-history-list');
      if (!data?.length) list.innerHTML = '<p class="muted">目前还没有历史版本；首次上传后的下一次更新才会产生历史快照。</p>';
      else for (const item of data) {
        const row = document.createElement('div'); row.className = 'line';
        const info = document.createElement('div'); info.innerHTML = `<b>版本 ${safeText(item.revision)}</b><small>${safeText(formatTime(item.created_at))}</small>`;
        const button = document.createElement('button'); button.textContent = '恢复此版本';
        button.addEventListener('click', async () => { dialog.close(); await cloudRestoreHistory(Number(item.revision)); });
        row.append(info, button); list.appendChild(row);
      }
      dialog.querySelector('.tools button').addEventListener('click', () => dialog.close());
      dialog.addEventListener('close', () => dialog.remove(), { once: true });
      document.body.appendChild(dialog); dialog.showModal();
      setStatus('已读取云端历史版本。', 'success');
    } catch (error) { setStatus(error.message || '读取历史版本失败', 'error'); }
  };
  window.cloudRestoreHistory = async revision => {
    if (busy) return;
    busy = true;
    try {
      if (!client || !user || !cryptoKey) throw new Error('请先登录并解锁同步加密密码。');
      if (!confirm(`恢复云端历史版本 V${revision}？当前本机记录会被该历史版本替换；恢复前的云端当前版本会先进入历史记录。建议先导出本机完整 ZIP。`)) return;
      await fetchVault();
      const { data: old, error } = await client.from('qingxu_vault_history').select('revision,salt,encrypted_payload,created_at').eq('user_id', user.id).eq('revision', revision).maybeSingle();
      if (error) throw error;
      if (!old) throw new Error('该历史版本已不存在。');
      const restored = await decryptSnapshot(old.encrypted_payload);
      await downloadAttachments(restored);
      const oldIds = allAttachments(db).map(a => a.id);
      applyingCloud = true;
      try { localStorage.setItem(DB_KEY, JSON.stringify(restored)); db = restored; }
      finally { applyingCloud = false; }
      const keep = new Set(allAttachments(db).map(a => a.id));
      for (const id of oldIds) if (!keep.has(id)) { try { await idbDelete(id); } catch (_) {} }
      if (typeof render === 'function') render();
      await uploadSnapshot(restored, Number(vault?.revision || 0));
      setStatus(`已恢复历史版本 V${revision}，并设为新的云端当前版本。`, 'success');
    } catch (error) { setStatus(error.message || '恢复历史版本失败', 'error'); }
    finally { busy = false; refreshPanel(); }
  };
  async function cloudSyncNow(manual = false, prefetchedRow) {
    if (localOnly) return;
    if(localOwnerMismatch()){setStatus('本机已有其他账号的数据，已阻止同步。','error');return;}
    if (!client || !user) { setStatus('请先连接 Supabase 并登录。', 'error'); return; }
    if (!cryptoKey || !keySalt) { setStatus('请先设置或解锁同步加密密码。', 'error'); return; }
    if (busy) return;
    if (!navigator.onLine) { setStatus('当前离线，修改已保存在本机；联网后会自动重试。', 'neutral'); return; }
    busy = true;
    try {
      const row = arguments.length > 1 ? prefetchedRow : await fetchVault();
      const currentMeta = meta();
      const sameUser = currentMeta.userId === user.id;
      const localHash = await sha256(JSON.stringify(db));
      const dirty = sameUser ? !!currentMeta.dirty || (!!currentMeta.lastLocalHash && currentMeta.lastLocalHash !== localHash) : localHasData(db);
      if (!row) {
        const local = JSON.parse(JSON.stringify(db));
        await uploadSnapshot(local, 0);
        return;
      }
      if (!sameUser) {
        if (!localHasData(db)) { await downloadSnapshot(row); return; }
        await resolveDivergence(row, 'first'); return;
      }
      const lastRevision = Number(currentMeta.revision || 0), remoteRevision = Number(row.revision || 0);
      if (remoteRevision > lastRevision) {
        if (dirty) { await resolveDivergence(row, 'conflict'); return; }
        await downloadSnapshot(row, localHash); return;
      }
      if (remoteRevision < lastRevision) {
        await resolveDivergence(row, 'conflict'); return;
      }
      if (dirty) {
        const local = JSON.parse(JSON.stringify(db));
        await uploadSnapshot(local, remoteRevision); return;
      }
      vault = row;
      if (manual || statusKind !== 'success' || !/一致|同步成功/.test(statusText)) setStatus(manual ? '已检查：本机与云端数据一致。' : '已同步，数据保持一致。', 'success');
    } catch (error) {
      setStatus(error.message || '同步失败。请检查 Supabase 表、RLS 策略及网络。', 'error');
    } finally { busy = false; refreshPanel(); window.qingxuPushSchedule?.(); }
  }
  window.cloudSyncNow = cloudSyncNow;
  window.qingxuPushBridge = {
    ready:()=>!!(client&&user&&cryptoKey&&vaultLoaded&&!localOnly&&!localOwnerMismatch()&&!busy&&!meta().dirty&&meta().userId===user.id&&Number(meta().revision)>0),
    authenticated:()=>!!(client&&user&&!localOnly&&!localOwnerMismatch()), owner:()=>user?.id, revision:()=>Number(meta().revision||0),
    rpc:async(name,args)=>{if(!['qingxu_push_register','qingxu_push_devices_list','qingxu_push_disable','qingxu_push_replace','qingxu_push_test'].includes(name))throw Error('Invalid push action');const {data,error}=await client.rpc(name,args);if(error)throw error;return data;}
  };

  function markLocalDirty() {
    if (localOnly || applyingCloud || !user || localOwnerMismatch()) return;
    const old = meta();
    setMeta({ ...old, userId: user.id, dirty: true, localChangedAt: new Date().toISOString() });
    if (cryptoKey) scheduleSync();
  }
  function scheduleSync() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => cloudSyncNow(false), 2200);
  }
  const nativeSetItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    nativeSetItem.call(this, key, value);
    if (this === localStorage && key === DB_KEY) markLocalDirty();
  };
  window.addEventListener('online', () => { if(localOnly)return; if(offlineEntry){offlineEntry=false;refreshPanel();} if(!client)connectClient(); else if(user&&!cryptoKey)loadVaultState(); else if(cryptoKey)scheduleSync(); });
  window.addEventListener('offline', refreshPanel);
  window.addEventListener('focus', () => { if (cryptoKey) cloudSyncNow(false); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && cryptoKey) cloudSyncNow(false); });
  pollTimer = setInterval(() => { if (cryptoKey && user && !document.hidden) cloudSyncNow(false); }, 30000);

  // V0.36 测试版: restore the trusted local workspace first; then start remote auth and sync.
  refreshEntry();
  restoreLocalFirst().finally(() => {
    refreshEntry();
    if (!localOnly && config?.url && config?.key) connectClient();
  });
})();
