import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

const prefix = 'fiambreria-fede-pos-';
const archivePattern = /^fiambreria-fede-pos-(\d{4}-\d{2}-\d{2})-([a-f0-9]{64})\.dump\.age$/;
const timeZone = 'America/Argentina/Buenos_Aires';

function run(program, args, { input, capture = false } = {}) {
  const process = spawn(program, args, {
    stdio: [input ? 'pipe' : 'ignore', capture ? 'pipe' : 'ignore', 'ignore'],
    windowsHide: true,
  });
  const output = [];
  process.stdout?.on('data', (chunk) => output.push(chunk));
  const completed = new Promise((resolve, reject) => {
    process.on('error', () => reject(new Error(`No se pudo iniciar ${program}.`)));
    process.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(output).toString('utf8'));
      else reject(new Error(`Falló ${program} (${code ?? 'interrumpido'}).`));
    });
  });
  return input ? Promise.all([completed, pipeline(input, process.stdin)]) : completed;
}

async function digest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function archiveNames(list) {
  return list.split(/\r?\n/).filter((name) => archivePattern.test(name)).sort().reverse();
}

async function createEncryptedArchive(path, service, recipient) {
  const dump = spawn('pg_dump', [
    '--no-password', '--format=custom', '--data-only', '--strict-names',
    '--table=pos_private.*', '--table=public.pos_*', '--table=auth.users',
    '--table=auth.identities', `--dbname=service=${service}`,
  ], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const completed = new Promise((resolve, reject) => {
    dump.on('error', () => reject(new Error('No se pudo iniciar pg_dump.')));
    dump.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('Falló la exportación de PostgreSQL.'));
    });
  });
  try {
    await Promise.all([completed, run('age', ['--encrypt', '--recipient', recipient, '--output', path], {
      input: dump.stdout,
    })]);
  } finally {
    dump.kill();
  }
}

export async function backupWebPos({ service, recipient, remote, now = new Date() }, {
  archive = createEncryptedArchive, drive = (args, options) => run('rclone', args, options),
} = {}) {
  if (!/^[a-zA-Z0-9_-]+$/.test(service ?? '') || !/^age1[a-z0-9]+$/.test(recipient ?? '') ||
      !/^[a-zA-Z0-9_-]+:$/.test(remote ?? '')) {
    throw new Error('Configurá POS_BACKUP_PG_SERVICE, POS_BACKUP_AGE_RECIPIENT y POS_BACKUP_DRIVE.');
  }
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short' }).format(now);
  const directory = await mkdtemp(join(tmpdir(), 'pos-backup-'));
  const encrypted = join(directory, 'new.age');
  const downloaded = join(directory, 'verified.age');
  const list = async () => archiveNames(await drive(['lsf', remote, '--files-only'], { capture: true }));
  try {
    let copies = await list();
    const today = copies.filter((file) => file.startsWith(`${prefix}${date}-`));
    if (today.length > 1) throw new Error('Drive contiene más de una copia para este día.');
    let [name] = today;
    if (!name) {
      await archive(encrypted, service, recipient);
      name = `${prefix}${date}-${await digest(encrypted)}.dump.age`;
      await drive(['copyto', encrypted, `${remote}${name}`, '--immutable']);
    }

    await drive(['copyto', `${remote}${name}`, downloaded]);
    if (await digest(downloaded) !== archivePattern.exec(name)[2]) {
      throw new Error('La copia descargada de Drive no coincide con el archivo cifrado.');
    }

    copies = await list();
    if (new Set(copies.map((file) => archivePattern.exec(file)[1])).size !== copies.length ||
        !copies.slice(0, 30).includes(name)) {
      throw new Error('La lista de copias en Drive cambió. Se suspendió la retención.');
    }
    for (const old of copies.slice(30)) {
      await drive(['deletefile', `${remote}${old}`, '--drive-use-trash=true']);
    }
    return name;
  } finally {
    await rm(encrypted, { force: true });
    await rm(downloaded, { force: true });
    await rmdir(directory);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const name = await backupWebPos({
      service: process.env.POS_BACKUP_PG_SERVICE,
      recipient: process.env.POS_BACKUP_AGE_RECIPIENT,
      remote: process.env.POS_BACKUP_DRIVE,
    });
    console.log(`Copia verificada en Drive: ${name}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
