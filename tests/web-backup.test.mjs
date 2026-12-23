import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { backupWebPos } from '../scripts/backup-web-pos.mjs';

const settings = {
  service: 'test-pos', recipient: 'age1test', remote: 'test-drive:',
  now: new Date('2026-12-05T02:30:00Z'),
};
const oldCopies = Array.from({ length: 31 }, (_, index) => {
  const date = new Date(Date.UTC(2026, 11, 3 - index)).toISOString().slice(0, 10);
  return `fiambreria-fede-pos-${date}-${'a'.repeat(64)}.dump.age`;
});

function fixture({ corruptDownload = false, failExport = false } = {}) {
  const files = new Map([...oldCopies, 'documento.pdf'].map((name) => [name, 'TEST-copia-anterior']));
  const calls = [];
  const archive = async (path) => {
    calls.push(['export']);
    await writeFile(path, 'TEST-archivo-cifrado');
    if (failExport) throw new Error('TEST-exportación interrumpida');
  };
  const drive = async ([command, source, destination]) => {
    calls.push([command, source, destination]);
    if (command === 'lsf') return [...files.keys()].join('\r\n');
    if (command === 'deletefile') return files.delete(source.slice(settings.remote.length));
    if (source.startsWith(settings.remote)) {
      const content = files.get(source.slice(settings.remote.length));
      return writeFile(destination, corruptDownload ? 'TEST-corrupto' : content);
    }
    files.set(destination.slice(settings.remote.length), await readFile(source));
  };
  return { archive, drive, files, calls };
}

test('verifica la copia diaria, conserva 30 y reutiliza la misma copia al reintentar', async () => {
  const storage = fixture();
  const hash = createHash('sha256').update('TEST-archivo-cifrado').digest('hex');
  const name = await backupWebPos(settings, storage);
  assert.equal(name, `fiambreria-fede-pos-2026-12-04-${hash}.dump.age`);
  assert.deepEqual([...storage.files.keys()], [...oldCopies.slice(0, 29), 'documento.pdf', name]);
  assert.equal(await backupWebPos(settings, storage), name);
  assert.equal(storage.calls.filter(([command]) => command === 'export').length, 1);
  assert.equal(storage.calls.filter(([command]) => command === 'deletefile').length, 2);
});

test('una descarga corrupta conserva todas las copias anteriores', async () => {
  const storage = fixture({ corruptDownload: true });
  await assert.rejects(backupWebPos(settings, storage), /no coincide/);
  assert.equal(storage.files.size, oldCopies.length + 2);
  assert.ok(storage.calls.every(([command]) => command !== 'deletefile'));
});

test('una exportación parcial queda fuera de Drive y no activa la retención', async () => {
  const storage = fixture({ failExport: true });
  await assert.rejects(backupWebPos(settings, storage), /exportación interrumpida/);
  assert.deepEqual(storage.calls.map(([command]) => command), ['lsf', 'export']);
});
