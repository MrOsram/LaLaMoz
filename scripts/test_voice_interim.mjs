// The local Whisper path only reveals complete transcribed segments; no browser-vendor interim text is used.
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const src=await readFile(new URL('../assets/js/voice-control.js',import.meta.url),'utf8');
assert.equal(src.includes('function interimPreview(event){'),false,'browser-vendor interim preview must be absent');
assert(src.includes('createLocalVoiceRecognizer'));
assert(src.includes('onTranscript:phrase=>'));
assert(src.includes('if(!result.isFinal||!result[0])continue;'));
assert(!src.includes('showSubtitle(phrase)'),'recognition transcripts stay out of the AI reply surface');
assert(src.includes('showAssistantReply(data.reply)'));
const stt=await readFile(new URL('../assets/js/voice-stt.js',import.meta.url),'utf8');
assert(stt.includes('SILENCE_MS = 680'));
assert(stt.includes('noiseFloor * 2.8 + 0.003'),'VAD should adapt its threshold to room noise');
assert(stt.includes('MAX_QUEUED_SEGMENTS = 3'),'speech capture should keep listening while Whisper processes a prior segment');
assert(stt.includes('if (!recorder) beginSegment();'),'recording must begin on the first detected speech frame');
assert(stt.includes('enqueueSegment(blob, token)'));
console.log('local Whisper only publishes complete segments; no browser-vendor interim STT: OK');
