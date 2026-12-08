/**
 * قرارداد skillbox: کشف مهارت‌ها، CLI، scaffold، سلامت bootstrap — بدون شبکه/مرورگر.
 * اجرا: node scripts/test_skillbox.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { discover, getSkill } from "./skillbox/skills.mjs";

test("کشف: مهارت‌های built-in با قرارداد معتبر", () => {
  const list = discover({ repo: process.cwd() });
  assert.ok(list.length >= 6, "حداقل ۶ مهارت built-in");
  const names = list.map((s) => s.name);
  for (const need of ["run-tests", "visual-audit", "onboarding-debug", "repo-health", "release-notes", "site-e2e"]) {
    assert.ok(names.includes(need), "مهارت گمشده: " + need);
  }
  for (const s of list) {
    assert.match(s.name, /^[a-z0-9][a-z0-9-]*$/, s.name);
    assert.ok(existsSync(s.entry), "entry ناموجود: " + s.entry);
    assert.ok(s.title.length > 0);
  }
});

test("کشف: .skills/ ریپوی میزبان روی هم‌نام built-in می‌نشیند", () => {
  const tmp = mkdtempSync(join(tmpdir(), "skillbox-"));
  try {
    writeFileSync(join(tmp, "skill.json"), JSON.stringify({
      name: "repo-health", title: "نسخهٔ ریپو", description: "override", version: 2, entry: "run.mjs",
    }));
    writeFileSync(join(tmp, "run.mjs"), "console.log('repo skill')");
    const repo = mkdtempSync(join(tmpdir(), "skillbox-repo-"));
    const dir = join(repo, ".skills", "repo-health");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "skill.json"), JSON.stringify({
      name: "repo-health", title: "ریپو", description: "از خودِ ریپو", version: 1, entry: "run.mjs",
    }));
    writeFileSync(join(dir, "run.mjs"), "process.exit(0)");
    const found = getSkill("repo-health", { repo, builtinRoot: join(tmp) });
    assert.equal(found.title, "ریپو", "اولویت با .skills ریپو");
    rmSync(repo, { recursive: true, force: true });
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("context-budget: کپسول، حفظ خطوط شکست، بازیابی کامل، و --lines", () => {
  const repo = mkdtempSync(join(tmpdir(), "skillbox-cb-"));
  try {
    const original = [
      "run step 1", "run step 1", "run step 1",
      "config loaded", "", "", "",
      "progress 50%", "progress 50%",
      "ERROR: database refused connection",
      "progress 50%",
      "done",
    ].join("\n") + "\n";
    writeFileSync(join(repo, "out.log"), original);

    const r = spawnSync(process.execPath, [
      "scripts/skillbox/run.mjs", "run", "context-budget", "--repo", repo, "--", "--compress", "out.log",
    ], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    // خط شکست عیناً در کپسول می‌ماند
    assert.match(r.stdout, /ERROR: database refused connection/);
    const sha = /CAPSULE sha=([0-9a-f]{12})/.exec(r.stdout);
    assert.ok(sha, "sha در خروجی کپسول نیست");
    // آرشیو = اصلِ کامل
    const archive = join(repo, ".skills", "capsules", sha[1] + ".log");
    assert.ok(existsSync(archive), "بایگانی ساخته نشد: " + archive);
    // بازیابی کامل (roundtrip)
    const rr = spawnSync(process.execPath, [
      "scripts/skillbox/run.mjs", "run", "context-budget", "--repo", repo, "--", "--retrieve", sha[1],
    ], { encoding: "utf8" });
    assert.equal(rr.status, 0, rr.stderr);
    assert.equal(rr.stdout, original);
    // بازیابی بازه‌ای
    const rl = spawnSync(process.execPath, [
      "scripts/skillbox/run.mjs", "run", "context-budget", "--repo", repo, "--", "--retrieve", sha[1], "--lines", "10-10",
    ], { encoding: "utf8" });
    assert.equal(rl.status, 0, rl.stderr);
    assert.equal(rl.stdout.trim(), "ERROR: database refused connection");
    // آمار: بایت‌سنجی بدون ادعای توکن
    const st = spawnSync(process.execPath, [
      "scripts/skillbox/run.mjs", "run", "context-budget", "--repo", repo, "--", "--stats", "out.log",
    ], { encoding: "utf8" });
    assert.equal(st.status, 0, st.stderr);
    const stats = JSON.parse(st.stdout);
    assert.equal(typeof stats.bytes, "number");
    assert.ok(stats.failureLines >= 1);
    assert.match(stats.note, /توکن/);
    // ورودیِ کوچک: بدون درصد منفی
    assert.doesNotMatch(r.stdout, /--\d+%/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("CLI: list و scaffold", () => {
  const r = spawnSync(process.execPath, ["scripts/skillbox/run.mjs", "list", "--json"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const list = JSON.parse(r.stdout);
  assert.ok(Array.isArray(list) && list.length >= 5);

  const repo = mkdtempSync(join(tmpdir(), "skillbox-sc-"));
  try {
    const s = spawnSync(process.execPath, ["scripts/skillbox/run.mjs", "scaffold", "my-skill", "--repo", repo], { encoding: "utf8" });
    assert.equal(s.status, 0, s.stderr);
    assert.ok(existsSync(join(repo, ".skills", "my-skill", "skill.json")));
    const r2 = spawnSync(process.execPath, ["scripts/skillbox/run.mjs", "run", "my-skill", "--repo", repo], { encoding: "utf8" });
    assert.equal(r2.status, 0, r2.stderr + r2.stdout);
    assert.match(r2.stdout, /my-skill/);
    // skill.json نامعتبر → خطای واضح
    writeFileSync(join(repo, ".skills", "my-skill", "skill.json"), "{oops");
    const r3 = spawnSync(process.execPath, ["scripts/skillbox/run.mjs", "list", "--repo", repo], { encoding: "utf8" });
    assert.notEqual(r3.status, 0);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("مهارت‌ها ریپوی میزبان را از SKILL_REPO می‌خوانند (repo-health روی همین ریپو)", () => {
  const r = spawnSync(process.execPath, ["scripts/skillbox/run.mjs", "run", "repo-health", "--repo", process.cwd()],
    { encoding: "utf8", env: process.env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /شاخه:/);
});

test("bootstrap --check گزارش می‌دهد (در صورت نبود chromium کد 1، نه crash)", () => {
  const r = spawnSync(process.execPath, ["scripts/skillbox/bootstrap.mjs", "--check"], { encoding: "utf8" });
  assert.ok([0, 1].includes(r.status), "status=" + r.status);
  const rep = JSON.parse(r.stdout);
  assert.ok(rep.node);
  assert.ok(Array.isArray(rep.problems));
});
