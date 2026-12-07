#!/usr/bin/env node
// L'ingresso di `loom-deck-escalate`, voce `bin` del pacchetto. La logica sta in
// `escalation-client.ts` e `escalation.ts`, che si testano senza lanciare un
// processo.
import { runEscalationClient } from './escalation-client.js';
import { realEscalationIo } from './escalation-io.js';

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => (buf += chunk));
    process.stdin.on('end', () => resolve(buf));
    process.stdin.on('error', reject);
  });
}

runEscalationClient(process.argv.slice(2), {
  cwd: process.cwd(),
  stdout: (s) => process.stdout.write(s),
  stderr: (s) => process.stderr.write(s),
  readStdin,
  escalation: realEscalationIo(),
}).then((code) => {
  process.exitCode = code;
});
