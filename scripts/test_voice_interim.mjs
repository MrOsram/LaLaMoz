// The local Whisper path only reveals complete transcribed segments; no browser-vendor interim text is used.
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const src=await readFile(new URL('../assets/js/voice-control.js',import.meta.url),'utf8');
assert.equal(src.includes('function interimPreview(event){'),false,'browser-vendor interim preview must be absent');
assert(src.includes('createLocalVoiceRecognizer'));
assert(src.includes('onTranscript:phrase=>'));
assert(src.includes('if(!result.isFinal||!result[0])continue;'));
assert(src.includes('showSubtitle(phrase)'));
const stt=await readFile(new URL('../assets/js/voice-stt.js',import.meta.url),'utf8');
assert(stt.includes('SILENCE_MS = 500'));
assert(stt.includes('sendSegment(blob, blob.type, token)'));
console.log('local Whisper only publishes complete segments; no browser-vendor interim STT: OK');
