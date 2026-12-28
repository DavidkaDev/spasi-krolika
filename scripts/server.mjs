// Запускает go с кэшем внутри проекта, чтобы не занимать системный диск.
//   node scripts/server.mjs        собрать и запустить сервер
//   node scripts/server.mjs test   запустить тесты
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../server/', import.meta.url));
const cache = fileURLToPath(new URL('../server/.cache/', import.meta.url));
const env = {
  GOCACHE: `${cache}build`,
  GOMODCACHE: `${cache}mod`,
  GOTMPDIR: `${cache}tmp`,
  ...process.env,
};
mkdirSync(env.GOTMPDIR, { recursive: true });

const go = (...args) => {
  const { status, error } = spawnSync('go', args, { cwd, env, stdio: 'inherit' });
  if (error) console.error('Не удалось запустить Go. Установите его: https://go.dev/dl/');
  if (status !== 0) process.exit(status ?? 1);
};

const args = process.argv.slice(2);
if (args[0] === 'test' && args.length === 1) go('test', './...');
else if (args.length) go(...args);
else {
  const binary = `${cwd}bin/${process.platform === 'win32' ? 'server.exe' : 'server'}`;
  go('build', '-o', binary, '.');
  const child = spawn(binary, { cwd, env, stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code) => process.exit(code ?? 0));
}
