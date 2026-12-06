import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import vm from 'node:vm';
const source=await readFile(new URL('../assets/js/app.js',import.meta.url),'utf8');
assert(source.includes('var R4="https://coarena.ai/api/v1",'));
assert(source.includes('`${P?P.base:AIBase()}/chat/completions`'));
assert(source.includes('pe=()=>"gpt-6-luna"'));
const start=source.indexOf('function O4('),end=source.indexOf('var Hx=',start);
assert(start>=0&&end>start);
const context=vm.createContext({Dt:class extends Error{constructor(code,message,status){super(message);this.code=code;this.status=status}}});
const classify=vm.runInContext(source.slice(start,end)+';O4',context);
assert.equal(classify(404,'Not Found').code,'ENDPOINT');
assert.equal(classify(404,'model not found').code,'MODEL');
assert.equal(classify(400,'unknown model').code,'MODEL');
assert.equal(classify(401,'unauthorized').code,'AUTH');
assert.equal(classify(402,'insufficient balance').code,'PAY');
assert.equal(classify(429,'rate limited').code,'RATE');
// کدهای سهمیهٔ سرور → QUOTA (نمایش بدون retry تا درخواست بیشتر نزند)
const q=(code,detail)=>classify(429,JSON.stringify({code,detail,retry_after:30}));
assert.equal(q('rate_limited','ظرفیت پر شد').code,'QUOTA');
assert.equal(q('daily_limit','سهمیه روز تمام شد').code,'QUOTA');
assert.equal(q('quota_exceeded','سهمیه سراسری تمام شد').code,'QUOTA');
assert.equal(q('duplicate_request','درخواست تکراری').code,'QUOTA');
// پیام کاربر همان detail فارسی سرور است
assert.equal(q('daily_limit','سهمیه روز تمام شد').message,'سهمیه روز تمام شد');
// خطای «همهٔ کلیدها» در بک‌اند 503 است → SERVER (retry)، نه QUOTA
assert.equal(classify(503,JSON.stringify({code:'ai_all_keys_failed'})).code,'SERVER');
// پروکسی: مسیر هم‌مبدأ و آدرس origin به‌جای رشتهٔ خالی
assert(source.includes('${k}/api/v1/ai/chat/completions'));
assert(source.includes('W1=()=>typeof location<"u"&&location.origin||""'));
console.log('Coarena endpoint and error classification: OK');
