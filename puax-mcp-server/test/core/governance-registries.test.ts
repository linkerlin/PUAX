import { execFileSync } from 'child_process';
import { join } from 'path';

describe('治理登记守门', () => {
  it('承诺台账与状态写入登记均可执行', () => {
    const root = join(__dirname, '..', '..');
    for (const script of ['check-claims.js', 'check-state-writes.js']) {
      const output = execFileSync(process.execPath, [join(root, 'scripts', script)], {
        cwd: root,
        encoding: 'utf-8',
      });
      expect(output).toContain('✅');
    }
  });
});
