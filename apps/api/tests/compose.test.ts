import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(__dirname, '../../..');
const hasPython = spawnSync('python3', ['--version']).status === 0;

describe('docker-compose.prod.yml', () => {
  it.skipIf(!hasPython)('sinkron dengan template dan skrip deploy/*.sh (jalankan `pnpm compose:build` bila gagal)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sima-compose-'));
    try {
      const out = path.join(dir, 'compose.yml');
      const r = spawnSync('python3', [path.join(root, 'scripts/build-compose.py'), out], { encoding: 'utf8' });
      expect(r.status, r.stderr).toBe(0);
      expect(readFileSync(path.join(root, 'docker-compose.prod.yml'), 'utf8')).toBe(readFileSync(out, 'utf8'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('memisahkan database sebagai service sendiri tanpa port ke host', () => {
    const text = readFileSync(path.join(root, 'docker-compose.prod.yml'), 'utf8');
    const db = text.slice(text.indexOf('\n  db:'), text.indexOf('\n  sima:'));
    expect(db).toContain('image: postgres:16');
    expect(db).not.toMatch(/\n\s+ports:/);
    expect(text).toContain('condition: service_healthy');
  });
});
