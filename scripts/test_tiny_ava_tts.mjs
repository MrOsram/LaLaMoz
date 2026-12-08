import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const root = new URL('../', import.meta.url);
const helper = await readFile(new URL('assets/js/tiny-ava-tts.js', root), 'utf8');
const worker = await readFile(new URL('assets/js/tiny-ava-worker.js', root), 'utf8');
const workout = await readFile(new URL('assets/js/aop-workout.js', root), 'utf8');
const index = await readFile(new URL('index.html', root), 'utf8');
const policy = await readFile(new URL('scripts/audit_security.py', root), 'utf8');

assert.match(helper, /new global\.Worker\(workerUrl\)/);
assert.match(helper, /CacheStorage|caches\.open|global\.caches\.open/);
assert.match(helper, /MODEL_REVISION = 'cfc21c2fda8c5808096db5e5fbb6d10ff36adbbf'/);
assert.match(helper, /speechToken/);
assert.match(worker, /ort\.env\.wasm\.numThreads\s*=\s*1/);
assert.match(worker, /raw\.githubusercontent\.com/);
assert.match(worker, /lalamoz-tiny-ava-v2-cfc21c2/);
assert.match(worker, /type:\s*"done"/);
assert.match(workout, /async speakLocal\(text, item, gen\)/);
assert.match(workout, /this\.speakLocal\(text, item, gen\)/);
assert.match(workout, /Powered by tiny-ava/);
assert.match(index, /tiny-ava-tts\.js\?v=1/);
assert.match(policy, /raw\.githubusercontent\.com/);
assert.match(policy, /cdn\.jsdelivr\.net/);

console.log('tiny-ava local Persian TTS wiring: OK');
