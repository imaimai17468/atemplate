import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { waitReady } from '../src/launch.ts';

/** テストで作った一時ディレクトリ。テストが失敗しても、ファイルの終わりに消す。 */
const made: string[] = [];
function temporary(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const logFile = (text: string): string => {
  const file = path.join(temporary('atemplate-launch-'), 'dev.log');
  writeFileSync(file, text);
  return file;
};

test('ポートが使用中なら、待ち時間を使い切らずにすぐ失敗する', async () => {
  const log = logFile('⨯ Failed to start server\nError: listen EADDRINUSE: address already in use 127.0.0.1:3100\n');
  const started = Date.now();
  await assert.rejects(waitReady('http://127.0.0.1:1/', log, 60_000), /ポートが使用中[\s\S]*ATEMPLATE_PORT[\s\S]*EADDRINUSE/);
  assert.ok(Date.now() - started < 5_000);
});

test('起動したプロセスが終わったら、待ち時間を使い切らずにすぐ失敗する', async () => {
  const child = spawn(process.execPath, ['-e', 'process.exit(1)']);
  await new Promise((resolve) => child.on('exit', resolve));
  const started = Date.now();
  await assert.rejects(waitReady('http://127.0.0.1:1/', logFile('starting\n'), 60_000, child.pid), /起動に失敗した/);
  assert.ok(Date.now() - started < 5_000);
});
