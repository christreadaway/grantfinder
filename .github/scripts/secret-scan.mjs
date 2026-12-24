/**
 * Looks for real-looking keys in the repository's files and, with --history, in every line ever
 * committed. Prints where, never what. No packages needed.
 *
 *   cd ~/grantfinder && node .github/scripts/secret-scan.mjs --history
 *
 * Made-up keys are short or say what they are inside the key itself (test, fake, example); a line
 * that must stay can carry the words "secret-scan: allow".
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RULES = [
  ['Claude API key', /sk-ant-[A-Za-z0-9]+-[A-Za-z0-9_-]{40,}/],
  ['OpenAI key', /\bsk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{40,}/],
  ['AWS key id', /\bAKIA[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['Netlify token', /\bnf[pc]_[A-Za-z0-9]{36,}/],
  ['Google key', /\bAIza[A-Za-z0-9_-]{35}\b/],
  ['Google client secret', /\bGOCSPX-[A-Za-z0-9_-]{20,}/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{20,}/],
  ['Private key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/],
  ['SECRET_KEY value', /\bSECRET_KEY\s*[:=]\s*["']?[A-Za-z0-9+/=_-]{40,}/],
  ['Signed session token', /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{20,}/],
];
const MADE_UP = /test|fake|dummy|example|throwaway|placeholder|SECRETSECRET|your-|change|0123456789|abcdefgh/i;
const PRIVATE_FILE = /(^|\/)(\.env(?!\.example$)(\.[\w.-]+)?|[^/]+\.(pem|p12|pfx|key)|id_(rsa|ed25519)|service-account[^/]*\.json)$/;

function git(...args) {
  const run = spawnSync('git', ['-C', root, ...args], { encoding: 'latin1', maxBuffer: 1024 * 1024 * 1024 });
  if (run.status !== 0 && !(args.includes('grep') && run.status === 1)) throw new Error(`git ${args[0]} failed: ${run.stderr || run.error}`);
  return run.stdout;
}

const found = [];
function look(where, line) {
  for (const [kind, pattern] of RULES) {
    const match = pattern.exec(line);
    if (match && !MADE_UP.test(match[0]) && !line.includes('secret-scan: allow')) found.push(`${where}: ${kind}`);
  }
}

const files = git('ls-files', '-z').split('\0').filter(Boolean);
for (const file of files) if (PRIVATE_FILE.test(file)) found.push(`${file}: this kind of file should never be committed`);
for (const row of git('grep', '-I', '-n', '-z', '-e', '').split('\n')) {
  const [file, number, ...rest] = row.split('\0');
  if (rest.length) look(`${file}:${number}`, rest.join('\0'));
}

let commits = 0;
if (process.argv.includes('--history')) {
  let commit = '';
  let file = '';
  for (const line of git('log', '--all', '-p', '--no-color', '--no-ext-diff', '--unified=0', '--format=commit %H').split('\n')) {
    if (/^commit [0-9a-f]{40}$/.test(line)) {
      commit = line.slice(7, 15);
      commits += 1;
    } else if (line.startsWith('+++ b/')) file = line.slice(6);
    else if (line.startsWith('+')) look(`commit ${commit} ${file}`, line);
  }
}

const places = [...new Set(found)];
if (places.length) {
  console.error(`Possible secrets in ${places.length} place(s):\n  ${places.join('\n  ')}\n`);
  console.error('If one is real, revoke it where it was made first: removing it from the file does not take it out of the history.');
  process.exit(1);
}
console.log(`No secrets found in ${files.length} files${commits ? ` and ${commits} commits` : ''}.`);
