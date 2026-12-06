/* AOP — حالت گفت‌وگوی سریع هستهٔ هوش مصنوعی (ai-fast-chat)
 *
 * چرا این فایل هست: هستهٔ AI در app.js همیشه با ابزارها (tools) و snapshot
 * کامل کار می‌کند؛ حتی برای «سلام» یا «فقط می‌خوام حرف بزنم» هم کل زنجیرهٔ
 * ابزار + حلقهٔ تا ۵ دور اجرا می‌شود و پاسخ دیر می‌رسد. این پچ، بدون هیچ
 * تغییری در app.js (قرارداد ریپو)، درخواست chat/completions را پیش از ارسال
 * طبقه‌بندی می‌کند:
 *   - سلام/ممنون/خداحافظیِ خالص → پاسخ آنیِ محلی (بدون هیچ درخواست شبکه‌ای).
 *   - گفت‌وگوی آزاد (نظر، سؤال عمومی، حرف زدن) → مسیر سریع: بدون tools،
 *     پرامپت کوتاه، سقف توکن کمتر؛ مدل فقط حرف می‌زند.
 *   - درخواست کاری (ماموریت/هدف/ثبت/تحلیل/…) → مسیر ابزار مثل قبل، فقط با
 *     snapshot سبک‌تر و تاریخچهٔ کوتاه‌تر تا ورودی کمتر و پاسخ سریع‌تر شود.
 * حالت دستی هم هست (خودکار/گفت‌وگو/ابزار) با دکمه‌ای بالای کادر پیام.
 * تست: scripts/test_ai_fast_chat.mjs
 */
(function (root) {
  'use strict';
  if (root.AOPFastChat) return;

  var MODE_KEY = 'aop.ai.mode.v1';
  var MODES = ['auto', 'chat', 'tool'];
  var MODE_LABELS = { auto: 'خودکار', chat: 'گفت‌وگو', tool: 'ابزار' };

  /* ── حالت (auto = تشخیص خودکار، chat = همیشه گفت‌وگو، tool = همیشه ابزار) ── */
  function getMode() {
    try {
      var m = root.localStorage.getItem(MODE_KEY);
      return MODES.indexOf(m) >= 0 ? m : 'auto';
    } catch (_) { return 'auto'; }
  }
  function setMode(m) {
    if (MODES.indexOf(m) < 0) return getMode();
    try { root.localStorage.setItem(MODE_KEY, m); } catch (_) {}
    try { root.dispatchEvent(new CustomEvent('aop:ai-mode', { detail: { mode: m } })); } catch (_) {}
    return m;
  }

  /* ── نرمال‌سازی متن فارسی/انگلیسی برای تطبیق ── */
  function normalize(text) {
    var s = String(text == null ? '' : text).trim().toLowerCase();
    s = s.replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/‌/g, ' ').replace(/‍/g, ' ');
    s = s.replace(/[ً-ٰٟ]/g, ''); /* اعراب و همزهٔ روی حروف (نقشهٔ → نقشه) */
    s = s.replace(/\s+/g, ' ');
    return s;
  }
  function stripPunct(s) {
    return s.replace(/[.!؟?،,؛:«»"“”'’()[\]{}…\-–—]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function hasAny(s, phrases) {
    for (var i = 0; i < phrases.length; i++) if (s.indexOf(phrases[i]) >= 0) return true;
    return false;
  }

  /* ── سیگنال‌های «کار با سیستم» (اولویت با این‌هاست؛ سوگیری به سمت ابزار) ── */
  var TOOL_PHRASES = [
    'بساز', 'بسازید', 'ثبت کن', 'ثبت', 'اضافه کن', 'اضافه', 'حذف', 'پاک کن', 'پاک',
    'کامل کن', 'انجام بده', 'انجام', 'ایجاد کن', 'ایجاد', 'تنظیم کن', 'تغییر بده',
    'به روز', 'به‌روز', 'ماموریت', 'هدف', 'پروژه', 'گزارش', 'ذخیره', 'یادداشت',
    'خوردم', 'خورده', 'نوشیدم', 'خوابیدم', 'وزنم', 'تمرین کردم', 'ورزش کردم',
    'کالری', 'غذا', 'خوراک', 'لیوان آب', 'آب خوردم', 'تحلیل', 'بررسی کن', 'بررسی',
    'وضعیتم', 'وضعیت', 'پیشرفت', 'امروزم', 'امروز چی', 'امروز چه', 'برنامه‌ام',
    'برنامه ام', 'برنامه', 'سکه', 'فروشگاه', 'مهارت', 'صفت', 'نقشه ذهنی', 'گره',
    'دستاورد', 'سطحم', 'رتبه', 'پیشنهاد', 'استراحت بده', 'کمکم کن', 'کمک کن',
    'چی کار کنم', 'چه کار کنم', 'باید چی', 'وظیفه', 'تسک', 'یادآوری', 'هشدار',
    'زمان بندی', 'تقویم', 'هدفم', 'ماموریتم', 'اهدافم', 'پروژه‌ام', 'پروژه ام',
    'create', 'add', 'delete', 'remove', 'complete', 'quest', 'goal', 'project',
    'report', 'save', 'log ', 'track', 'analy', 'progress', 'status', 'plan',
    'schedule', 'remind', 'water', 'sleep', 'weight', 'workout', 'meal', 'food',
    'calorie', 'coin', 'skill', 'rank', 'level', 'achievement', 'suggestion'
  ];

  /* ── سیگنال‌های «فقط حرف زدن» (فقط اگر هیچ سیگنال ابزاری نباشد) ── */
  var CHAT_PHRASES = [
    'سلام', 'درود', 'های', 'hello', 'hi', 'hey', 'ممنون', 'مرسی', 'thanks', 'thank',
    'خداحافظ', 'بای', 'bye', 'goodbye', 'چطوری', 'خوبی', 'چه خبر', 'چخبر',
    'how are you', 'whats up', "what's up", 'what is', 'what are', 'who is',
    'why is', 'why do', 'how do', 'how does', 'how can', 'explain', 'meaning',
    'opinion', 'recommend', 'tell me', 'can you', 'could you', 'do you think',
    'what do you think', 'دلم گرفته', 'ناراحت', 'خوشحال',
    'حوصله', 'بیکار', 'حرف بزن', 'باهام حرف', 'قصه', 'جوک', 'شوخی', 'به نظرت',
    'نظر تو', 'نظر شما', 'توصیه', 'ترجمه', 'یعنی چی', 'یعنی چه', 'چیست', 'چیه',
    'معنی', 'توضیح بده', 'آموزش', 'یاد بده', 'سؤال', 'سوال', 'پرسش', 'فقط حرف',
    'گفتگو', 'گفت و گو', 'گفت‌وگو', 'دوست', 'عشق', 'ازدواج', 'فلسفه', 'تاریخ',
    'جغرافیا', 'علوم', 'ریاضی', 'فیزیک', 'شیمی', 'زیست', 'ادبیات', 'شعر', 'کتاب',
    'فیلم', 'سریال', 'موسیقی', 'آهنگ', 'فوتبال', 'بازی', 'فیلم', 'داستان',
    'حرف', 'گپ', 'صحبت', 'بگو', 'بگو ببینم', 'چطوری؟', 'خوبی؟', 'صبح بخیر',
    'شب بخیر', 'عصر بخیر', 'روز بخیر', 'آفرین', 'آفرین!', 'تبریک', 'متاسف',
    'متأسف', 'نگران', 'استرس', 'اضطراب', 'خسته', 'خوش', 'غمگین', 'عصبانی',
    'می خوام حرف', 'میخوام حرف', 'دلم می خواد حرف', 'دلم میخواد حرف'
  ];

  var GREETINGS = ['سلام', 'درود', 'های', 'hello', 'hi', 'hey', 'صبح بخیر', 'شب بخیر', 'عصر بخیر', 'روز بخیر'];
  var SINGLE_GREETINGS = ['سلام', 'درود', 'های', 'hello', 'hi', 'hey'];
  var GREET_EXTRA = ['خوبی', 'چطوری', 'خوبی؟', 'چطوری؟', 'چه خبر', 'چخبر', 'خوبی؟', 'سلام'];
  var THANKS = ['ممنون', 'مرسی', 'ممنونم', 'thanks', 'thank you', 'thankyou', 'thank'];
  var BYES = ['خداحافظ', 'بای', 'خداحافظی', 'bye', 'goodbye', 'فعلا', 'فعلاً', 'خدانگهدار'];
  var HOWRU = ['چطوری', 'خوبی', 'چه خبر', 'چخبر', 'how are you', 'whats up', "what's up", 'how r u'];

  function userName() {
    try {
      var raw = root.localStorage.getItem('aop.state.v1');
      if (!raw) return '';
      var data = JSON.parse(raw);
      var n = data && data.profile && data.profile.name;
      return typeof n === 'string' ? n.trim().slice(0, 40) : '';
    } catch (_) { return ''; }
  }

  var counters = { greeting: 0, thanks: 0, bye: 0, howru: 0 };
  function pick(kind, list) {
    counters[kind] = (counters[kind] + 1) % list.length;
    return list[counters[kind]];
  }

  function instantReply(text) {
    var s = normalize(text);
    var bare = stripPunct(s);
    var name = userName();
    var hi = name ? name + '، ' : '';
    if (THANKS.indexOf(bare) >= 0) {
      return pick('thanks', ['خواهش می‌کنم! خوشحالم که کمک کردم.', 'قابلی نداشت! هر وقت لازم داشتی من اینجام.']);
    }
    if (BYES.indexOf(bare) >= 0) {
      return pick('bye', ['خداحافظ! مراقب خودت باش.', 'فعلاً خداحافظ! منتظرتم.']);
    }
    if (HOWRU.indexOf(bare) >= 0) {
      return pick('howru', ['خوبم، ممنون! تو چطوری؟ امروز چه خبر؟', 'عالی‌ام! تو بگو چطوری؟']);
    }
    if (GREETINGS.indexOf(bare) >= 0) {
      return pick('greeting', [
        'سلام ' + hi + 'خوشحالم که اینجایی. امروز چطور پیش می‌ره؟',
        'درود ' + hi + 'بگو چه کمکی از دستم برمیاد؟',
        'سلام ' + hi + 'من اینجام؛ حرف بزنیم یا کاری انجام بدیم؟'
      ]);
    }
    var words = bare.split(' ').filter(Boolean);
    if (words.length >= 1 && words.length <= 4 && SINGLE_GREETINGS.indexOf(words[0]) >= 0) {
      var restOk = words.slice(1).every(function (w) { return GREET_EXTRA.indexOf(w) >= 0; });
      if (restOk) {
        return pick('greeting', [
          'سلام ' + hi + 'خوشحالم که اینجایی. امروز چطور پیش می‌ره؟',
          'درود ' + hi + 'بگو چه کمکی از دستم برمیاد؟',
          'سلام ' + hi + 'من اینجام؛ حرف بزنیم یا کاری انجام بدیم؟'
        ]);
      }
    }
    return null;
  }

  /* دستورهای تغییر حالت — آنی پاسخ داده می‌شوند و حالت را عوض می‌کنند */
  function modeCommand(text) {
    var s = normalize(text);
    if (hasAny(s, ['حالت چت', 'حالت گفت', 'فقط حرف', 'بدون ابزار', 'حالت حرف'])) return { mode: 'chat' };
    if (hasAny(s, ['حالت ابزار', 'حالت کاری', 'حالت کار'])) return { mode: 'tool' };
    if (hasAny(s, ['حالت خودکار', 'حالت اتو', 'حالت عادی'])) return { mode: 'auto' };
    return null;
  }
  var MODE_ACK = {
    chat: 'حالت گفت‌وگو فعال شد؛ از این به بعد فقط حرف می‌زنیم، بدون ابزار.',
    tool: 'حالت ابزار فعال شد؛ کارها را با ابزار انجام می‌دهم.',
    auto: 'حالت خودکار فعال شد؛ اگر کاری لازم باشد ابزار می‌زنم، وگرنه فقط حرف می‌زنیم.'
  };

  /* طبقه‌بندی پیام کاربر: instant (محلی) | chat (سریع، بدون ابزار) | tool (ابزار) */
  function classify(text) {
    var raw = String(text == null ? '' : text);
    var s = normalize(raw);
    if (!s) return { kind: 'tool' };
    var mc = modeCommand(raw);
    if (mc) return { kind: 'instant', reply: MODE_ACK[mc.mode], mode: mc.mode };
    var mode = getMode();
    if (mode === 'chat') {
      var local = instantReply(raw);
      if (local) return { kind: 'instant', reply: local };
      return { kind: 'chat' };
    }
    if (mode === 'tool') return { kind: 'tool' };
    /* auto: اول ابزار (سوگیری امن)، بعد گفت‌وگو، وگرنه ابزار */
    if (hasAny(s, TOOL_PHRASES)) return { kind: 'tool' };
    var local2 = instantReply(raw);
    if (local2) return { kind: 'instant', reply: local2 };
    if (hasAny(s, CHAT_PHRASES)) return { kind: 'chat' };
    return { kind: 'tool' };
  }

  /* ── پرامپت کوتاه گفت‌وگو (جایگزین پرامپت بلند + snapshot در مسیر چت) ── */
  function chatSystemPrompt() {
    var name = userName();
    return 'تو «هسته» هستی — یک چت‌بات گرم، صمیمی و فارسی‌زبان. الان فقط گفت‌وگو می‌کنی: هیچ ابزاری لازم نیست و هیچ تغییری در سیستم انجام نمی‌دهی.' +
      (name ? ' نام کاربر: ' + name + '.' : '') +
      ' کوتاه و طبیعی جواب بده (معمولاً ۱ تا ۴ جمله)، مثل یک دوست خوب که گوش می‌دهد و همراهی می‌کند. اگر کاربر دربارهٔ داده‌های سیستمش (ماموریت، هدف، سلامت و…) پرسید، بگو برای آن بخش باید از حالت ابزار استفاده کند و سؤال را همان‌جا بپرسد؛ خودت عدد یا داده‌ای نساز. زبان را با زبان کاربر هماهنگ کن و از نیم‌فاصلهٔ معیار فارسی استفاده کن.';
  }

  /* سبک‌سازی snapshot داخل پرامپت سیستم (مسیر ابزار): حذف فیلدهای سنگین/تکراری */
  function shrinkSnapshot(content) {
    if (typeof content !== 'string') return content;
    var marker = 'SNAPSHOT';
    var idx = content.indexOf(marker);
    if (idx < 0) return content;
    var brace = content.indexOf('{', idx);
    if (brace < 0) return content;
    var head = content.slice(0, brace);
    var tail = content.slice(brace);
    try {
      var snap = JSON.parse(tail);
      if (!snap || typeof snap !== 'object') return content;
      delete snap.shop;
      delete snap.ranks;
      delete snap.achievementsLocked;
      if (Array.isArray(snap.mindNodes)) snap.mindNodes = { count: snap.mindNodes.length };
      if (Array.isArray(snap.openQuests)) snap.openQuests = snap.openQuests.slice(0, 5);
      if (snap.memory && Array.isArray(snap.memory.notes)) snap.memory.notes = snap.memory.notes.slice(0, 4);
      return head + JSON.stringify(snap);
    } catch (_) { return content; }
  }

  var TOOL_CLARIFY = '\n\nتوجه: اگر کاربر فقط می‌خواهد گفت‌وگو کند و هیچ تغییری در سیستم لازم نیست، بدون فراخوانی ابزار پاسخ بده.';

  /* کوتاه‌سازی ایمن: هرگز JSON ساختاری را از وسط نمی‌بریم (پاسخ سرویس‌های دیگر
   * باید سالم بماند). فقط پیام‌های متنیِ ساده بریده می‌شوند. */
  function truncateMessages(messages, keep, maxLen) {
    if (!Array.isArray(messages)) return messages;
    var out = messages.slice(-keep);
    return out.map(function (m) {
      if (m && typeof m.content === 'string' && m.content.length > maxLen) {
        if (/^\s*[{[]/.test(m.content.trim())) return m; /* JSON: دست نزن */
        return Object.assign({}, m, { content: m.content.slice(0, maxLen) + '…' });
      }
      return m;
    });
  }

  /* تبدیل بدنهٔ درخواست: chat = بدون ابزار + پرامپت کوتاه؛ tool = snapshot سبک */
  function transformPayload(payload, kind) {
    if (!payload || typeof payload !== 'object') return payload;
    var out = Object.assign({}, payload);
    var messages = Array.isArray(out.messages) ? out.messages : [];
    if (kind === 'chat') {
      var history = messages.filter(function (m) { return m && m.role !== 'system'; });
      out.messages = [{ role: 'system', content: chatSystemPrompt() }]
        .concat(truncateMessages(history, 6, 1500));
      delete out.tools;
      delete out.tool_choice;
      out.max_tokens = Math.min(Number(out.max_tokens) || 600, 600);
      return out;
    }
    /* tool: همان ابزارها، فقط ورودی سبک‌تر */
    if (messages.length && messages[0] && messages[0].role === 'system') {
      var sys = shrinkSnapshot(messages[0].content);
      if (typeof sys === 'string' && sys.indexOf(TOOL_CLARIFY.trim()) < 0) sys += TOOL_CLARIFY;
      var rest = truncateMessages(messages.slice(1), 8, 2000);
      out.messages = [Object.assign({}, messages[0], { content: sys })].concat(rest);
    }
    return out;
  }

  function lastUserText(payload) {
    var messages = payload && payload.messages;
    if (!Array.isArray(messages)) return '';
    for (var i = messages.length - 1; i >= 0; i--) {
      var m = messages[i];
      if (m && m.role === 'user') return typeof m.content === 'string' ? m.content : '';
    }
    return '';
  }

  /* ── فقط چتِ هسته را لمس می‌کنیم ──
   * همین مسیر /chat/completions برای «جعبهٔ جادویی»، تحلیل تمرین و برآورد
   * تغذیه هم استفاده می‌شود؛ آن‌ها JSON ساختاری می‌خواهند و نباید دست‌کاری شوند
   * (وگرنه پاسخ JSON آن‌ها با پرامپت کوتاه چت خراب می‌شود).
   * نشانهٔ چت هسته: Abزار تعریف‌شده (tools) یا پرامپت سیستمیِ «هستهٔ».
   * نشانهٔ سرویس‌های دیگر: پیام کاربرِ JSON یا نقش assistant/tool در ابتدا. */
  function isCoreChat(payload) {
    if (!payload || !Array.isArray(payload.messages) || !payload.messages.length) return false;
    var lastUser = lastUserText(payload);
    if (!lastUser) return false;
    if (/^\s*[{[]/.test(lastUser)) return false; /* ورودی JSON = سرویس ساختاری */
    var first = payload.messages[0];
    var sys = first && first.role === 'system' && typeof first.content === 'string' ? first.content : '';
    /* پرامپت‌های JSONسازِ بقیهٔ قابلیت‌ها: هرگز دست نزن (حتی اگر tools داشته باشند) */
    if (/فقط JSON|JSON با کلید|فقط مبدل|You (fill|edit) a Persian planning|موتور برآورد/i.test(sys)) return false;
    if (sys) return /هستهٔ|مدیر مرکزی|Arman of Polaris/.test(sys);
    /* بدون پرامپت سیستمی: فقط اگر ابزار داشته باشد (چت هسته همیشه Gx دارد) */
    return Array.isArray(payload.tools) && payload.tools.length > 0;
  }

  function syntheticResponse(text) {
    var body = JSON.stringify({
      id: 'local-chat',
      object: 'chat.completion',
      model: 'local-chat',
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }]
    });
    try {
      return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json', 'X-AI-Cache': 'LOCAL' } });
    } catch (_) {
      /* محیط بدون Response (تست قدیمی): شیء سازگار با مصرف‌کنندهٔ app.js */
      return {
        ok: true, status: 200,
        headers: { get: function () { return 'application/json'; } },
        text: function () { return Promise.resolve(body); },
        json: function () { return Promise.resolve(JSON.parse(body)); }
      };
    }
  }

  /* ── رهگیری fetch: فقط POST به chat/completions را لمس می‌کند ── */
  function installFetch() {
    if (typeof root.fetch !== 'function') return;
    var origFetch = root.fetch.bind(root);
    root.fetch = function (input, init) {
      try {
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        var method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
        var body = init && init.body;
        if (method === 'POST' && url.indexOf('/chat/completions') >= 0 && typeof body === 'string') {
          var payload;
          try { payload = JSON.parse(body); } catch (_) { payload = null; }
          /* فقط چت اصلیِ هسته؛ ابزارهای ساختاری (جعبهٔ جادویی و…) دست‌نخورده می‌مانند */
          if (payload && typeof payload === 'object' && isCoreChat(payload)) {
            var decision = classify(lastUserText(payload));
            if (decision.kind === 'instant') {
              if (decision.mode) setMode(decision.mode);
              return Promise.resolve(syntheticResponse(decision.reply));
            }
            var next = transformPayload(payload, decision.kind);
            var opts = {};
            for (var k in init) opts[k] = init[k];
            opts.body = JSON.stringify(next);
            return origFetch(input, opts);
          }
        }
      } catch (_) { /* در صورت خطا، رفتار اصلی حفظ می‌شود */ }
      return origFetch(input, init);
    };
  }

  /* ── دکمهٔ حالت بالای کادر پیام (تزریق DOM؛ React دوباره می‌سازد، پس دیده‌بان) ── */
  function installToggle() {
    if (typeof document === 'undefined' || !document.body) return;
    var bar = document.createElement('div');
    bar.className = 'aop-fastchat-bar';
    bar.setAttribute('dir', 'rtl');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'aop-fastchat-btn';
    btn.setAttribute('aria-label', 'حالت پاسخ هسته: خودکار، گفت‌وگو یا ابزار');
    function paint() {
      var m = getMode();
      var label = 'حالت: ' + MODE_LABELS[m];
      /* This button lives under the body observer: rewriting identical text would
         emit childList again and recursively schedule ensure() forever. */
      if (btn.textContent !== label) btn.textContent = label;
      if (btn.getAttribute('data-mode') !== m) btn.setAttribute('data-mode', m);
      var ta = document.querySelector('.aop-composer textarea');
      var placeholder = m === 'chat' ? 'فقط حرف بزن…' : 'درخواست کاری را وارد کنید…';
      if (ta && ta.getAttribute('placeholder') !== placeholder) ta.setAttribute('placeholder', placeholder);
    }
    btn.addEventListener('click', function () {
      var order = ['auto', 'chat', 'tool'];
      var next = order[(order.indexOf(getMode()) + 1) % order.length];
      setMode(next);
      paint();
    });
    bar.appendChild(btn);
    var style = document.createElement('style');
    style.textContent =
      '.aop-fastchat-bar{display:flex;justify-content:flex-start;padding:0 2px 6px}' +
      '.aop-fastchat-btn{min-height:32px;padding:4px 12px;font-size:12px;line-height:1.6;border-radius:999px;' +
      'border:1px solid var(--line,#2a3441);background:var(--panel,#0b1220);color:var(--mute,#9fb0c3);cursor:pointer}' +
      '.aop-fastchat-btn[data-mode="chat"]{border-color:var(--cyan,#22d3ee);color:var(--cyan,#22d3ee)}' +
      '.aop-fastchat-btn[data-mode="tool"]{border-color:var(--gold,#f2b23d);color:var(--gold,#f2b23d)}';
    document.head.appendChild(style);
    function ensure() {
      var composer = document.querySelector('.aop-composer');
      if (!composer || !composer.parentNode) return;
      if (bar.parentNode !== composer.parentNode || composer.previousSibling !== bar) {
        composer.parentNode.insertBefore(bar, composer);
      }
      paint();
    }
    try {
      var obs = new MutationObserver(function () { ensure(); });
      obs.observe(document.body, { childList: true, subtree: true });
    } catch (_) {}
    ensure();
    root.addEventListener('aop:ai-mode', paint);
  }

  root.AOPFastChat = {
    getMode: getMode,
    setMode: setMode,
    classify: classify,
    transformPayload: transformPayload,
    instantReply: instantReply,
    shrinkSnapshot: shrinkSnapshot,
    chatSystemPrompt: chatSystemPrompt,
    isCoreChat: isCoreChat,
    _internals: { normalize: normalize, stripPunct: stripPunct, lastUserText: lastUserText, syntheticResponse: syntheticResponse }
  };

  installFetch();
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installToggle);
    else installToggle();
  }
})(typeof window !== 'undefined' ? window : globalThis);
