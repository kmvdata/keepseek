import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after } from 'node:test';

// 按需测试入口：只加载 test/ 下当前存在的 *.test.ts（由 tsconfig.test.json 编译到
// out-test/test）。历史用例不长期保存——删除 test/*.test.ts 即完成清理，out-test 里的
// 旧编译产物也不会被执行，不需要维护登记表。
const sourceDir = join(__dirname, '..', '..', 'test');
const caseFiles = readdirSync(sourceDir)
  .filter(name => name.endsWith('.test.ts'))
  .sort();

if (caseFiles.length === 0) {
  console.log('keepseek: no on-demand tests under test/.');
}

for (const name of caseFiles) {
  const compiled = join(__dirname, name.replace(/\.ts$/u, '.js'));
  if (!existsSync(compiled)) {
    console.error(`keepseek: ${compiled} is missing; run bun run build:test first.`);
    process.exitCode = 1;
    continue;
  }
  require(compiled);
}
// The provider's startup schedules interval timers; a completed run must not
// hang waiting for them to be collected.
after(() => { setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });
