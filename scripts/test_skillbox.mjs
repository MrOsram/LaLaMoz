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
  assert.ok(list.length >= 5, "حداقل ۵ مهارت built-in");
  const names = list.map((s) => s.name);
  for (const need of ["run-tests", "visual-audit", "repo-health", "release-notes", "site-e2e"]) {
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
