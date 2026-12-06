/* تست حالت گفت‌وگوی سریع هستهٔ AI (assets/js/ai-fast-chat.js)
 * بدون مرورگر: اسکریپت در vm با fetch/localStorage تقلبی بارگذاری می‌شود.
 * اجرا: node scripts/test_ai_fast_chat.mjs
 */
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../assets/js/ai-fast-chat.js', import.meta.url), 'utf8');

function makeEnv() {
  const store = new Map();
  const calls = [];
  const sandbox = {
    console,
    CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts && opts.detail; } },
    Response,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'پاسخ مدل' } }] }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    },
    dispatchEvent: () => true,
    addEventListener: () => {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { api: sandbox.AOPFastChat, calls, store, sandbox };
}

const { api, calls } = makeEnv();
assert.ok(api, 'AOPFastChat باید ساخته شود');

// ── طبقه‌بندی: آنی (سلام/ممنون/خداحافظی خالص) ──
for (const t of ['سلام', 'سلام خوبی؟', 'درود', 'hello', 'hi', 'صبح بخیر', 'سلام سلام']) {
  assert.equal(api.classify(t).kind, 'instant', `greeting should be instant: ${t}`);
}
for (const t of ['ممنون', 'مرسی', 'thanks', 'خداحافظ', 'بای', 'bye', 'چطوری؟', 'خوبی؟', 'how are you']) {
  assert.equal(api.classify(t).kind, 'instant', `smalltalk should be instant: ${t}`);
}

// ── طبقه‌بندی: ابزار (سوگیری امن) ──
for (const t of [
  'برام یه ماموریت بساز', 'امروز چی کار کنم؟', 'وضعیتم چطوره؟',
  'خوردم ۲۰۰ گرم برنج', 'داده‌های سلامت امروزم را تحلیل کن',
  'برنامه‌ام چیه؟', 'چند تا ماموریت دارم؟', 'سلام، برام ماموریت بساز',
]) {
  assert.equal(api.classify(t).kind, 'tool', `work request should be tool: ${t}`);
}

// ── طبقه‌بندی: گفت‌وگو ──
for (const t of [
  'به نظرت بهترین کتاب چیه؟', 'دلم گرفته', 'قصه بگو', 'جوک بگو',
  'what is the meaning of life', 'حرف بزنیم', 'نظر تو دربارهٔ فیلم چیه؟',
]) {
  assert.equal(api.classify(t).kind, 'chat', `chat should be chat: ${t}`);
}

// ── دستورهای تغییر حالت ──
{
  const env = makeEnv();
  const d = env.api.classify('حالت چت');
  assert.equal(d.kind, 'instant');
  assert.equal(d.mode, 'chat');
  const d2 = env.api.classify('حالت ابزار');
  assert.equal(d2.mode, 'tool');
  const d3 = env.api.classify('حالت خودکار');
  assert.equal(d3.mode, 'auto');
}

// ── fetch: آنی هیچ درخواستی نمی‌زند ──
{
  const env = makeEnv();
  const res = await env.sandbox.fetch('/api/v1/ai/chat/completions', {
    method: 'POST',
    body: JSON.stringify({ model: 'gemini-3-8-flash', tools: [{ type: 'function', function: { name: 'create_quest' } }], messages: [{ role: 'user', content: 'سلام' }] }),
  });
  assert.equal(env.calls.length, 0, 'greeting must not hit the network');
  const data = JSON.parse(await res.text());
  assert.ok(data.choices[0].message.content.length > 0, 'instant reply must carry content');
}

// ── fetch: گفت‌وگو بدون tools و با پرامپت کوتاه ──
{
  const env = makeEnv();
  await env.sandbox.fetch('/api/v1/ai/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model: 'gemini-3-8-flash', max_tokens: 1800,
      tools: [{ type: 'function', function: { name: 'create_quest' } }],
      messages: [
        { role: 'system', content: 'تو «هستهٔ» هستی.' },
        { role: 'user', content: 'به نظرت بهترین کتاب چیه؟' },
      ],
    }),
  });
  assert.equal(env.calls.length, 1);
  const sent = JSON.parse(env.calls[0].init.body);
  assert.equal(sent.tools, undefined, 'chat path must drop tools');
  assert.ok(sent.max_tokens <= 600, `chat max_tokens must be small, got ${sent.max_tokens}`);
  assert.ok(!sent.messages[0].content.includes('SNAPSHOT'), 'chat path must use the short prompt');
  assert.equal(sent.messages.at(-1).content, 'به نظرت بهترین کتاب چیه؟');
}

// ── fetch: ابزار ابزارها را نگه می‌دارد و snapshot را سبک می‌کند ──
{
  const env = makeEnv();
  const snap = JSON.stringify({ shop: ['a:1'], ranks: ['E'], achievementsLocked: ['x'], mindNodes: [{ id: '1' }], openQuests: [{ id: 'q' }] });
  await env.sandbox.fetch('/api/v1/ai/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model: 'gemini-3-8-flash', max_tokens: 1800,
      tools: [{ type: 'function', function: { name: 'create_quest' } }],
      messages: [
        { role: 'system', content: `تو «هستهٔ» هستی — مدیر مرکزی.\nSNAPSHOT وضعیت فعلی (JSON):\n${snap}` },
        { role: 'user', content: 'برام یه ماموریت بساز' },
      ],
    }),
  });
  assert.equal(env.calls.length, 1);
  const sent = JSON.parse(env.calls[0].init.body);
  assert.equal(sent.tools.length, 1, 'tool path must keep tools');
  assert.ok(!sent.messages[0].content.includes('"shop"'), 'snapshot must drop shop');
  assert.ok(sent.messages[0].content.includes('بدون فراخوانی ابزار'), 'tool path must allow pure chat replies');
}

// ── fetch: درخواست غیر-AI دست‌نخورده می‌ماند ──
{
  const env = makeEnv();
  const body = JSON.stringify({ hello: 'world' });
  await env.sandbox.fetch('/api/v1/state/', { method: 'POST', body });
  assert.equal(env.calls.length, 1);
  assert.equal(env.calls[0].init.body, body);
}

// ── حالت دستی: chat اجباری / tool اجباری ──
{
  const env = makeEnv();
  env.api.setMode('chat');
  assert.equal(env.api.classify('برام ماموریت بساز').kind, 'chat', 'forced chat must win');
  env.api.setMode('tool');
  assert.equal(env.api.classify('به نظرت بهترین کتاب چیه؟').kind, 'tool', 'forced tool must win');
  assert.equal(env.api.getMode(), 'tool');
  env.api.setMode('auto');
  assert.equal(env.api.getMode(), 'auto');
}

// ── سرویس‌های ساختاری (جعبهٔ جادویی، تحلیل تمرین) دست‌نخورده می‌مانند ──
{
  const env = makeEnv();
  const gridMessages = [
    { role: 'system', content: "You edit a Persian planning grid from the user prompt. Return ONLY JSON {\"cells\":[]}." },
    { role: 'user', content: JSON.stringify({ instruction: 'ستون A تا A10 بشه سلام و سطون B متناظر با سطر های A ترجمه انگلیسی بشه', targets: ['B1','B2'], context: [] }) },
  ];
  await env.sandbox.fetch('/api/v1/ai/chat/completions', {
    method: 'POST',
    body: JSON.stringify({ model: 'gemini-3-8-flash', max_tokens: 4000, messages: gridMessages }),
  });
  assert.equal(env.calls.length, 1, 'magicbox request must reach the network');
  const sent = JSON.parse(env.calls[0].init.body);
  assert.equal(sent.messages.length, gridMessages.length, 'magicbox messages must not be rewritten');
  assert.deepEqual(sent.messages, gridMessages, 'magicbox prompt must stay byte-identical');
  assert.equal(sent.max_tokens, 4000, 'magicbox token budget must stay untouched');
}
{
  const env = makeEnv();
  const plan = [
    { role: 'system', content: 'فقط JSON معتبر بدون markdown برگردان. یک ماموریت ویژه چندطبقه بساز.' },
    { role: 'user', content: 'برای من یک ماموریت ویژه بساز' },
  ];
  await env.sandbox.fetch('/api/v1/ai/chat/completions', {
    method: 'POST',
    body: JSON.stringify({ model: 'gemini-3-8-flash', max_tokens: 1600, messages: plan }),
  });
  assert.deepEqual(JSON.parse(env.calls[0].init.body).messages, plan, 'special-quest JSON prompt must stay untouched');
}
{
  const env = makeEnv();
  assert.equal(env.api.isCoreChat({ messages: [{ role: 'user', content: '{"a":1}' }] }), false, 'raw JSON user input is not core chat');
  assert.equal(env.api.isCoreChat({ messages: [{ role: 'system', content: 'تو «هستهٔ» هستی.' }, { role: 'user', content: 'سلام' }] }), true);
  // سرویس ساختاری است، حتی اگر tools هم داشته باشد
  assert.equal(env.api.isCoreChat({ tools: [{ type: 'function', function: { name: 'x' } }], messages: [{ role: 'system', content: 'You fill a Persian planning spreadsheet. Return ONLY JSON.' }, { role: 'user', content: 'x' }] }), false, 'JSON service must stay untouched even with tools');
  assert.equal(env.api.isCoreChat({ tools: [{ type: 'function', function: { name: 'create_quest' } }], messages: [{ role: 'system', content: 'تو «هستهٔ» هستی.' }, { role: 'user', content: 'برام ماموریت بساز' }] }), true, 'tool-capable core chat is still core chat');
  assert.equal(env.api.isCoreChat({ tools: [{ type: 'function', function: { name: 'x' } }], messages: [{ role: 'user', content: 'سلام' }] }), true, 'tool list without system prompt = core chat');
  assert.equal(env.api.isCoreChat({ messages: [{ role: 'user', content: 'سلام' }] }), false, 'no system and no tools = unknown service, leave untouched');
}

// ── رگرسیون: پیام JSON بزرگ هرگز بریده نمی‌شود (خرابی جعبهٔ جادویی) ──
{
  const env = makeEnv();
  const big = JSON.stringify({ instruction: 'x'.repeat(3000), targets: ['A1'], context: [] });
  const out = env.api.transformPayload({
    model: 'm', max_tokens: 4000,
    messages: [
      { role: 'system', content: 'You edit a Persian planning grid. Return ONLY JSON.' },
      { role: 'user', content: big },
    ],
  }, 'tool');
  assert.equal(out.messages.at(-1).content, big, 'JSON payload must not be truncated');
  assert.doesNotThrow(() => JSON.parse(out.messages.at(-1).content), 'JSON payload must stay parseable');
}

console.log('AI fast-chat: OK (instant / chat / tool classification + fetch transforms)');
