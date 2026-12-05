/* Regression guard for the new AOP completion contract.
 * The result screen now offers direct entry or optional personalization; it
 * must not wait on an autoplay/video gate or require a phone/account form. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../aop-entry.html', import.meta.url), 'utf8');

test('result screen offers both direct entry and optional personalization', () => {
  assert.match(source, /data-screen="result"[\s\S]*?id="btnEnterApp"[\s\S]*?id="btnPersonalize"/);
  assert.match(source, /function enterApp\([\s\S]*?syncToApp\(result\)[\s\S]*?location\.replace\(APP_URL\)/);
});

test('completion does not require a video, phone number, or account', () => {
  assert.doesNotMatch(source, /onboardingVideo|doneVideo|VIDEO_START_TIMEOUT/);
  assert.doesNotMatch(source, /data-screen="phone"|id="phoneIn"|PHONE_RE/);
  assert.match(source, /data-screen="name"/);
  assert.match(source, /id="fName" type="text"[^>]*maxlength="40"/);
});

test('optional name can be blank and persists with onboarding answers until sync', () => {
  assert.match(source, /function captureOptionalName\(\)[\s\S]*?S\.firstName = String\(fNameIn\?\.value \|\| ""\)\.trim\(\)/);
  assert.match(source, /const KEY = "aop_onboarding_v1"/);
  assert.match(source, /localStorage\.setItem\(KEY, JSON\.stringify\(S\)\)/);
});
