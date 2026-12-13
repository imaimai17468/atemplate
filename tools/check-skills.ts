/**
 * スキルの形を調べる。
 * - SKILL.md に frontmatter があり name がフォルダ名と同じで description がある
 * - 相対リンクと `../<skill>/...` の参照先があり、スキルのフォルダ（skills/）の外を指さない。
 *   プラグインや npx skills add ではスキルのフォルダだけが入るため、外を指す参照は解決しない
 * - `<formal>/...` の参照先が formal/ にある（アプリでは atemplate/vendor/atemplate/formal/）
 * - pstack のスキル名と重ならない
 * - agents/openai.yaml が codex-policy の出力と同じ
 * - マニフェストの版がそろっている
 *
 * 使い方: node tools/check-skills.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { expectedPolicies, frontmatter } from './codex-policy.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const SKILLS = path.join(ROOT, 'skills');

/** pstack 0.15.51 のスキル名。同じ名前は別のハーネスで上書きし合う。 */
const PSTACK_SKILLS = new Set([
  'architect', 'arena', 'automate-me', 'benchmark-checklist', 'blast-radius', 'bro', 'correct',
  'create-formal-verification-skill', 'create-verification-skill', 'figure-it-out', 'how', 'in-your-own-words',
  'interrogate', 'ketchup', 'ketchup-video', 'maintain-formal-verification-skill', 'maintain-verification-skill',
  'make-bot-ui', 'no-comments', 'no-prose', 'poteto-help', 'poteto-mode', 'reflect', 'reframe', 'recall',
  'setup-pstack', 'sharpen', 'show-me-your-work', 'statechart', 'swarm', 'tdd', 'teach', 'technical-writing',
  'typescript-best-practices', 'unslop', 'why',
]);

function markdownFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules') continue;
    const file = path.join(dir, entry);
    if (statSync(file).isDirectory()) out.push(...markdownFiles(file));
    else if (entry.endsWith('.md')) out.push(file);
  }
  return out;
}

/** 相対リンクと `../` の参照が実在し、スキルの中では skills/ の外を指さないかを調べる。 */
export function linkProblems(file: string, text: string, root: string, skills: string | null): string[] {
  const problems: string[] = [];
  const body = text.replace(/```[\s\S]*?```/g, '');
  const name = path.relative(root, file);
  const outside = (target: string): boolean => skills !== null && path.relative(skills, target).startsWith('..');
  for (const match of body.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = (match[1] ?? '').split('#')[0] ?? '';
    if (target === '' || /^[a-z]+:/.test(target)) continue;
    const resolved = path.resolve(path.dirname(file), target);
    if (outside(resolved)) problems.push(`${name}: スキルのフォルダの外を指すリンク ${target}`);
    else if (!existsSync(resolved)) problems.push(`${name}: リンク先が無い ${target}`);
  }
  if (skills === null) return problems;
  const skillDir = path.join(skills, path.relative(skills, file).split(path.sep)[0] ?? '');
  for (const match of body.matchAll(/`(\.\.\/[A-Za-z0-9._/-]+)`/g)) {
    const target = match[1] ?? '';
    const resolved = path.resolve(skillDir, target);
    if (outside(resolved)) problems.push(`${name}: スキルのフォルダの外を指す参照 ${target}`);
    else if (!existsSync(resolved)) problems.push(`${name}: 参照先が無い ${target}`);
  }
  for (const match of body.matchAll(/`<formal>\/([A-Za-z0-9._/-]*)`/g)) {
    const target = match[1] ?? '';
    if (!existsSync(path.join(root, 'formal', target))) problems.push(`${name}: formal/ に無い <formal>/${target}`);
  }
  return problems;
}

function checkLinks(file: string, problems: string[], skills: string | null): void {
  problems.push(...linkProblems(file, readFileSync(file, 'utf8'), ROOT, skills));
}

function main(): number {
  const problems: string[] = [];
  for (const name of readdirSync(SKILLS)) {
    const dir = path.join(SKILLS, name);
    if (!statSync(dir).isDirectory()) continue;
    const skill = path.join(dir, 'SKILL.md');
    if (!existsSync(skill)) {
      problems.push(`skills/${name}: SKILL.md が無い`);
      continue;
    }
    const fields = frontmatter(readFileSync(skill, 'utf8'));
    if (fields === null) problems.push(`skills/${name}/SKILL.md: frontmatter が無い`);
    else {
      if (fields.name !== name) problems.push(`skills/${name}/SKILL.md: name がフォルダ名と違う (${fields.name ?? '無し'})`);
      if ((fields.description ?? '').length < 20) problems.push(`skills/${name}/SKILL.md: description が短い`);
    }
    if (PSTACK_SKILLS.has(name)) problems.push(`skills/${name}: pstack のスキルと同じ名前`);
    for (const file of markdownFiles(dir)) checkLinks(file, problems, SKILLS);
  }
  for (const file of markdownFiles(path.join(ROOT, 'docs')).concat(path.join(ROOT, 'README.md'))) checkLinks(file, problems, null);

  for (const [file, body] of expectedPolicies()) {
    const current = existsSync(file) ? readFileSync(file, 'utf8') : null;
    if (body !== null && current !== body) problems.push(`${path.relative(ROOT, file)}: node tools/codex-policy.ts で書き直す`);
  }

  const versions = ['plugin.json', '.claude-plugin/plugin.json', '.cursor-plugin/plugin.json'].map(
    (file) => (JSON.parse(readFileSync(path.join(ROOT, file), 'utf8')) as { version: string }).version,
  );
  const market = JSON.parse(readFileSync(path.join(ROOT, '.claude-plugin/marketplace.json'), 'utf8')) as {
    plugins: Array<{ version: string }>;
  };
  versions.push(...market.plugins.map((plugin) => plugin.version));
  if (new Set(versions).size !== 1) problems.push(`マニフェストの版がそろっていない: ${versions.join(', ')}`);

  for (const problem of problems) console.error(problem);
  console.log(problems.length === 0 ? 'check-skills: ok' : `check-skills: ${problems.length} 件`);
  return problems.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exitCode = main();
