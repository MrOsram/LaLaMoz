/* Web and installed-app updates share the same release check. No data/cache purge. */
(function(){
  'use strict';
  var meta=document.querySelector('meta[name="aop-release"]');
  var current=meta&&meta.content;
  if(!/^[a-f0-9]{40}$/.test(current||''))return; // Unstamped local development.
  var endpoint=new URL('./assets/data/release.json',document.baseURI);
  var CHECK_MS=60000, retryAt=0, failures=0, publicRecord=null, nextCheck=0;
  var recordKey="aop.release.check.v1:"+endpoint.pathname;
  var pending='',checking=false,navigating=false,lastInput=0,dirty=new Set(),notice=null;
  // Text-like editors only: a <select>, checkbox or range keeps a value forever,
  // so tracking it would defer the update for the rest of the session.
  var TEXT_EDITOR='input:not([type]),input[type=text],input[type=search],input[type=email],input[type=url],input[type=tel],input[type=password],input[type=number],input[type=date],input[type=time],input[type=datetime-local],input[type=month],input[type=week],textarea,[contenteditable=true]';
  function editable(el){return !!(el&&el.matches&&el.matches('input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]),textarea,select,[contenteditable=true]'));}
  function textEditor(el){return !!(el&&el.matches&&el.matches(TEXT_EDITOR));}
  function painted(el){
    if(!el||el.isConnected===false)return false;
    try{if(el.closest&&el.closest('[hidden],[inert]'))return false;}catch(_){}
    return typeof el.getClientRects!=='function'||el.getClientRects().length>0;
  }
  // Re-validate every tracked draft instead of trusting the moment it was typed.
  // React clears the composer (and every other controlled field) by assigning .value,
  // which fires no event — the old set-only tracker kept that element in `dirty` for
  // the rest of the session, so the banner promised an update that never came.
  function unsaved(){
    dirty.forEach(function(el){
      if(!textEditor(el)||el.isConnected===false||!(el.value||el.textContent))dirty.delete(el);
    });
    return dirty.size>0;
  }
  function chatBusy(){
    // A reply being typed out, or a message still waiting for its answer, is an
    // operation in progress. Having the chat page open is not.
    var msgs=document.querySelector('.aop-msgs');
    if(!msgs)return false;
    if(msgs.querySelector('.anim-blink'))return true;
    var last=msgs.lastElementChild;
    return !!(last&&last.classList&&last.classList.contains('aop-msg-user'));
  }
  function show(reason){
    if(notice){
      if(reason){var t=notice.querySelector('.aop-update-text');if(t)t.textContent=reason;}
      return;
    }
    notice=document.createElement('div');notice.className='aop-update-notice';notice.setAttribute('role','status');
    // دکمهٔ صریح: کاربر نباید منتظر «خودکار» بماند (چت باز، فوکوس، pending…).
    var go=document.createElement('button');
    go.type='button';go.className='aop-update-go';go.textContent='به‌روزرسانی';
    go.addEventListener('click',function(){pending&&apply(true);});
    // بستن بدون بارگذاری مجدد: یک ساعت مزاحمت نکند؛ نسخه فعلی سالم کار می‌کند.
    var close=document.createElement('button');
    close.type='button';close.className='aop-update-close';close.setAttribute('aria-label','بستن');
    close.textContent='✕';
    close.addEventListener('click',function(){
      try{sessionStorage.setItem('aop.update.dismiss',pending||'1');}catch(_){}
      hide();
    });
    var text=document.createElement('span');
    text.className='aop-update-text';
    text.textContent=reason||'نسخهٔ تازه آماده است؛ برای اعمال، دکمه را بزن.';
    // نکتهٔ مهم: قبلاً بعد از ساخت متن و دکمه‌ها یک notice.textContent ست می‌شد و
    // کل پیکربندی را پاک می‌کرد (دکمه‌ها حذف می‌شدند و پیام هم می‌گفت «✕ را بزن»
    // که دیگر وجود نداشت) → کاربر نمی‌توانست به‌روزرسانی کند. حالا ترتیب درست است.
    notice.append(text,go,close);
    document.body.append(notice);
  }
  function hide(){if(notice){notice.remove();notice=null;}}
  function dismissed(){try{return pending&&sessionStorage.getItem('aop.update.dismiss')===pending;}catch(_){return false;}}
  // نگهبان حلقهٔ به‌روزرسانی: هر تلاش {v, at, n} ثبت می‌شود — نه یک رشتهٔ خام
  // که فقط «شد» را می‌گفت و تا بستن کامل تب پابرجا می‌ماند. حالا: ۴۵ ثانیه فاصله
  // بین تلاش‌ها، حداکثر ۳ تلاش خودکار، و بعد پیام خطای قابل‌اقدام؛ دکمهٔ همان
  // پیام با force سد را دور می‌زند پس هیچ‌وقت بن‌بست («صفحه را کامل ببند») نیست.
  var warnedAt=0;
  var ATTEMPT_COOLDOWN=45000, ATTEMPT_MAX=3;
  function readAttempt(){
    var raw=null;
    try{raw=sessionStorage.getItem('aop.update.attempt');}catch(_){return null;}
    if(!raw)return null;
    try{
      var o=JSON.parse(raw);
      if(o&&typeof o.v==='string')return{v:o.v,at:Number(o.at)||0,n:Number(o.n)||0};
    }catch(_){}
    // قالب قدیمی (رشتهٔ خام نسخه): «همین حالا تلاش شده» فرض می‌شود تا سد حلقه پابرجا بماند
    return{v:raw,at:Date.now(),n:1};
  }
  function writeAttempt(v,n){
    try{sessionStorage.setItem('aop.update.attempt',JSON.stringify({v:v,at:Date.now(),n:n}));return true;}catch(_){return false;}
  }
  function unsafe(){
    if(unsaved())return true;
    if(Date.now()-lastInput<2000)return true;
    // A focused editor inside a closed dialog keeps document.activeElement without
    // being something the user is working in.
    if(editable(document.activeElement)&&painted(document.activeElement))return true;
    var state=window.AOPControlState||{};
    if(state.voice||state.dictationTarget)return true;
    if(chatBusy())return true;
    if(document.querySelector('[aria-busy="true"],.aop-meal-form.is-busy'))return true;
    var fill=document.querySelector('.aop-fs-request');
    if(fill&&/در حال پر کردن/.test(fill.textContent||''))return true;
    return Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).some(painted);
  }
  function apply(force){
    if(!pending||navigating)return;
    if(!force&&dismissed())return;
    if(!force&&document.hidden)return;
    // کلیک صریح کاربر = اجازهٔ به‌روزرسانی، حتی اگر ویرایشگر باز باشد. اما اگر متنی
    // واقعاً ذخیره نشده باشد، باز هم اول هشدار می‌دهیم تا داده از دست نرود.
    if(force&&unsaved()&&Date.now()-warnedAt>10000){
      // هشدار فقط یک بار؛ بار دوم دکمه حتماً کار می‌کند (بن‌بست ندارد).
      warnedAt=Date.now();
      show('متنی ذخیره‌نشده داری. اگر مهم نیست، دوباره «به‌روزرسانی» را بزن.');
      return;
    }
    if(!force&&unsafe()){show();return;}
    // Prevent stale-CDN reload loops — but never dead-end the tab (see readAttempt).
    var st=readAttempt();
    if(!force&&st&&st.v===pending){
      if(st.n>=ATTEMPT_MAX){show('به‌روزرسانی قبلی کامل نشد؛ دوباره امتحان کن.');return;}
      if(Date.now()-(st.at||0)<ATTEMPT_COOLDOWN)return; // سکوت؛ check بعدی خودش دوباره می‌آید
    }
    if(!writeAttempt(pending,force?1:((st&&st.v===pending?st.n:0)+1))){
      // Storage blocked: only a same-release URL proves a reload already happened.
      if(!force&&new URL(location.href).searchParams.get('_aop_release')===pending){show('به‌روزرسانی قبلی کامل نشد؛ دوباره امتحان کن.');return;}
    }
    navigating=true;
    var url=new URL(location.href);url.searchParams.set('_aop_release',pending);
    location.replace(url.href); // Cache-bust HTML; its versioned assets follow the new release.
    setTimeout(function(){navigating=false;},8000); // ناوبری ناموفق دکمه را برای همیشه قفل نکند.
  }
  function readRecord(){
    try{
      var saved=JSON.parse(localStorage.getItem(recordKey)||'null');
      if(saved&&Number.isFinite(saved.at)&&saved.at<=Date.now()&&/^[a-f0-9]{40}$/.test(saved.version||'')&&(!publicRecord||saved.at>publicRecord.at))publicRecord=saved;
    }catch(_){} // Storage blocked/full: per-document coalescing still works.
    return publicRecord;
  }
  function accept(version){
    if(version!==current){pending=version;return;}
    pending='';
    hide();
    try{sessionStorage.removeItem('aop.update.dismiss');}catch(_){}
    // The reload landed: release the loop guard so a failed CDN reload can retry.
    // (قالب جدید JSON است و با رشتهٔ نسخه قابل‌مقایسه نیست → هر دو قالب پاک می‌شوند)
    try{sessionStorage.removeItem('aop.update.attempt');}catch(_){}
  }
  function reuse(){
    var record=readRecord(),age=record?Date.now()-record.at:-1;
    if(record&&age>=0&&age<CHECK_MS){accept(record.version);return true;}
    return false;
  }
  async function refresh(){
    // Recheck after acquiring a cross-tab lock: another tab may have just fetched.
    if(reuse()||Date.now()<retryAt)return;
    var controller=typeof AbortController!=='undefined'?new AbortController():null;
    var timer=controller?setTimeout(function(){controller.abort();},10000):0;
    try{
      // Stable URL enables ETag/Last-Modified revalidation instead of new CDN keys.
      var res=await fetch(endpoint.href,{cache:'no-cache',credentials:'same-origin',signal:controller?controller.signal:undefined});
      if(!res.ok)throw new Error('release');
      var data=await res.json();
      if(!/^[a-f0-9]{40}$/.test(data.version||''))throw new Error('release');
      publicRecord={at:Date.now(),version:data.version};
      try{localStorage.setItem(recordKey,JSON.stringify(publicRecord));}catch(_){}
      failures=0;retryAt=0;accept(data.version);
    }catch(_){
      failures=Math.min(failures+1,4);
      retryAt=Date.now()+Math.min(CHECK_MS*Math.pow(2,failures-1),300000);
    }finally{clearTimeout(timer);}
  }
  async function check(){
    if(checking||navigating||document.hidden||navigator.onLine===false)return;
    checking=true;
    try{
      if(!reuse()){
        // Only public release metadata is shared; never profile/AI data or keys.
        if(navigator.locks&&navigator.locks.request){
          try{await navigator.locks.request(recordKey,{ifAvailable:true},async function(lock){if(lock)await refresh();});}
          catch(_){await refresh();} // A denied lock API must not disable update checks.
        }else await refresh();
      }
    }catch(_){} // Release checks must never interrupt the app.
    finally{checking=false;}
    apply();
    // Keep the original one-minute freshness bound even if focus checks shift phase.
    clearTimeout(nextCheck);
    if(!navigating&&!document.hidden){
      var record=readRecord();
      var due=Math.max(retryAt,record?record.at+CHECK_MS:Date.now()+CHECK_MS);
      nextCheck=setTimeout(check,Math.max(1000,due-Date.now()));
    }
  }
  document.addEventListener('input',function(ev){
    lastInput=Date.now();var el=ev.target;
    // These editors persist immediately in the existing region store.
    if(textEditor(el)&&!el.matches('.aop-magic-input,.aop-fs-lane-name,.aop-fs-size-controls input')){if(el.value||el.textContent)dirty.add(el);else dirty.delete(el);}
  },true);
  document.addEventListener('submit',function(ev){
    // A submit alone is not proof of save: retain fields until their form disappears
    // or the user explicitly clears/resets them.
    lastInput=Date.now();
  },true);
  document.addEventListener('change',function(ev){if(editable(ev.target)&&!ev.target.value)dirty.delete(ev.target);},true);
  document.addEventListener('reset',function(ev){dirty.forEach(function(el){if(ev.target.contains(el))dirty.delete(el);});},true);
  document.addEventListener('focusout',function(){setTimeout(apply,2200);});
  document.addEventListener('visibilitychange',function(){if(!document.hidden)check();});
  window.addEventListener('storage',function(ev){if(ev.key===recordKey)check();});
  window.addEventListener('online',function(){retryAt=0;check();});window.addEventListener('focus',check);
  window.addEventListener('aop:voice-control',function(){setTimeout(apply,2200);});
  setInterval(check,CHECK_MS);setInterval(apply,5000);
  check();
})();
