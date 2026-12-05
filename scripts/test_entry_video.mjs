/* Regression guard for final onboarding playback.
 * Browser integration (including actual playback) lives in test_onboarding_flow.mjs. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../aop-entry.html', import.meta.url), 'utf8');

test('the obsolete estimate page and its direct-entry controls are gone', () => {
  assert.doesNotMatch(source, /data-screen="result"|data-screen="calc"|id="resultCal"|id="btnEnterApp"|id="btnPersonalize"/);
  assert.match(source, /function beginOptionalSetup\(\)[\s\S]*?S\.optionalStarted = true;[\s\S]*?go\("diet"\)/);
});

test('the final screen embeds a real inline MP4 with native playback controls', () => {
  assert.match(source, /data-screen="done"[\s\S]*?id="onboardingVideo"[^>]*playsinline[^>]*controls[^>]*preload="auto"/);
  assert.match(source, /<source src="\.\/VID_20261201_113305_613\.mp4" type="video\/mp4">/);
  assert.match(source, /id="btnRetryDoneVideo"/);
  assert.match(source, /id="btnContinueAfterVideo"[^>]*disabled/);
});

test('entering the final screen calls play and exposes a manual retry if autoplay is blocked', () => {
  assert.match(source, /function enterDoneScreen\(\)[\s\S]*?doneVideo\.load\(\);[\s\S]*?startDoneVideo\(\)/);
  assert.match(source, /function startDoneVideo\(\)[\s\S]*?doneVideo\.play\(\)/);
  assert.match(source, /پخش خودکار شروع نشد[\s\S]*?doneVideoRetry\.hidden = false/);
  assert.match(source, /enterHooks\.done = enterDoneScreen/);
  assert.doesNotMatch(source, /VIDEO_START_TIMEOUT|setTimeout\([^)]*enterApp/);
});

test('the app can be entered only after the video ended and the user confirms', () => {
  assert.match(source, /doneVideo\.addEventListener\("ended",[\s\S]*?doneVideoContinue\.disabled = false/);
  assert.match(source, /doneVideoContinue\.addEventListener\("click", \(\) => \{\s*if \(!doneVideo\.ended\) return;\s*enterApp\(\$\("#doneSaveError"\)\);/);
  assert.doesNotMatch(source, /doneVideo\.addEventListener\("ended"[\s\S]{0,500}?location\.replace/);
});

test('the optional display name remains optional and there is no phone/account gate', () => {
  assert.doesNotMatch(source, /data-screen="phone"|id="phoneIn"|PHONE_RE/);
  assert.match(source, /data-screen="name"/);
  assert.match(source, /id="fName" type="text"[^>]*maxlength="40"/);
  assert.match(source, /function captureOptionalName\(\)[\s\S]*?S\.firstName = String\(fNameIn\?\.value \|\| ""\)\.trim\(\)/);
  assert.match(source, /const KEY = "aop_onboarding_v1"/);
  assert.match(source, /localStorage\.setItem\(KEY, JSON\.stringify\(S\)\)/);
});
