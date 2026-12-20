// Il cappello di prova: il progetto su cui ogni gate pty avvia il deck quando
// non ne indica uno proprio.
//
// Non è il cappello vero, perché lì il risultato dipende da chi lancia i test: la
// sede della lista task, il filtro salvato in `deck-view.json` e le conversazioni
// sotto `~/.claude/projects`, che il deck legge tutte a ogni avvio. Qui la
// lista sta in `docs/`, la sede di default, e `HOME` è dirottato con la cwd.
//
// Non è un file di test: il runner non lo esegue, lo importano.
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeCappello, git } from './gitlink-kit.js';

interface HatTask {
  id: string;
  pri: '🔥' | '⚡' | '🔹';
  prog: '🔵' | '🟢' | '🟡' | '✔️';
  title: string;
  size?: string;
  parent?: string;
  members?: string[];
}

const LONG = 'con una descrizione più larga di ogni pane, che il deck deve tagliare prima del bordo, '.repeat(3);

const OPEN_TASKS: HatTask[] = [
  { id: 'T140', pri: '🔥', prog: '🟡', title: `Deck: riga lunga ${LONG}` },
  { id: 'T139', pri: '⚡', prog: '🟢', title: 'Compass: glifo largo 🧵 in mezzo e `codice` nel titolo' },
  { id: 'T138', pri: '⚡', prog: '🔵', title: 'Epica: porting del deck «su un’altra piattaforma»', size: 'Epic' },
  { id: 'T137', pri: '🔥', prog: '🔵', title: 'Plugin: ⬇️ e ✔️ nel titolo, due glifi a larghezza incerta', parent: 'T138' },
  { id: 'T136', pri: '🔹', prog: '🟡', title: `Epica, figlia con testo lungo ${LONG}`, parent: 'T138' },
  { id: 'T135', pri: '⚡', prog: '🔵', title: 'Epica, figlia corta', parent: 'T138' },
  { id: 'T134', pri: '⚡', prog: '🔵', title: 'Lista custom del cappello di prova', size: 'Custom', members: ['T139', 'T136', 'T118'] },
  { id: 'T133', pri: '🔹', prog: '🔵', title: 'corta' },
  ...Array.from({ length: 14 }, (_, i): HatTask => ({
    id: `T${132 - i}`,
    pri: (['🔥', '⚡', '🔹'] as const)[i % 3]!,
    prog: (['🔵', '🟢', '🟡'] as const)[i % 3]!,
    title: i % 2 === 0 ? `Task di riempimento ${i} 🎴 ${LONG}` : `Task di riempimento ${i}`,
  })),
];

const DONE_TASKS: HatTask[] = Array.from({ length: 18 }, (_, i) => ({
  id: `T${118 - i}`,
  pri: (['⚡', '🔹', '🔥'] as const)[i % 3]!,
  prog: '✔️',
  title: i % 2 === 0 ? `Task chiusa ${i}: ${LONG}` : `Task chiusa ${i}`,
}));

/** La lista task del cappello di prova, per i progetti che ne copiano la sola lista. */
export function hatTaskList(): string {
  return (
    ['# Tasks', '', '## Tasks Overview', '', '| ID | Pri | Prog | Task |', '| --- | --- | --- | --- |']
      .concat([...OPEN_TASKS, ...DONE_TASKS].map((t) => `| ${t.id} | ${t.pri} | ${t.prog} | ${t.title} |`))
      .join('\n') + '\n'
  );
}

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

function taskFile(t: HatTask): string {
  const progress = t.prog === '✔️' ? `✔️ Done at ${isoDaysAgo(90)}` : `${t.prog} Todo`;
  return [
    `# Task: ${t.title}`,
    '',
    `- **ID**: ${t.id}`,
    `- **Size**: ${t.size ?? 'M'}`,
    `- **Parent Task**: ${t.parent ?? ''}`,
    `- **Progress**: ${progress}`,
    '',
    '## Description',
    '',
    ...Array.from(
      { length: 40 },
      (_, i) => `Riga ${i + 1} della task, con \`codice\`, **grassetto** e un glifo largo 🧵: ${LONG}`,
    ),
    '',
    ...(t.members ? ['## Membri', '', ...t.members.map((id) => `- ${id}`), ''] : []),
    '## Deliverables Checklist',
    '',
    '- [x] DLV1 · **primo** deliverable della task',
    ...Array.from({ length: 5 }, (_, i) => `- [ ] DLV${i + 2} · **voce ${i + 2}** della task, ${LONG}`),
    '',
    '## Decisions',
    '',
    '### Preflight 2026-11-01 10:00',
    '',
    '- nessuna ambiguità',
    '',
  ].join('\n');
}

const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-haiku-5-5'];
const SESSION_COUNT = 40;

function writeSessions(proj: string, home: string): void {
  const dir = join(home, '.claude', 'projects', proj.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const bound = [...OPEN_TASKS.slice(0, 6), ...DONE_TASKS.slice(0, 3)];
  const sidecar: string[] = [];
  for (let i = 0; i < SESSION_COUNT; i++) {
    const sid = `${(0xa1b20000 + i).toString(16)}-1111-4222-8333-444455556666`;
    const at = Date.now() - (i + 1) * 3_600_000 * (i < SESSION_COUNT / 2 ? 1 : 48);
    const record = (ms: number, rest: object) =>
      JSON.stringify({ sessionId: sid, cwd: proj, timestamp: new Date(at + ms).toISOString(), ...rest });
    const path = join(dir, `${sid}.jsonl`);
    writeFileSync(
      path,
      [
        record(0, { type: 'user', message: { role: 'user', content: `prompt ${i} sul deck: che cosa manca alla task? ${LONG}` } }),
        record(1000, {
          type: 'assistant',
          message: {
            role: 'assistant',
            model: MODELS[i % MODELS.length],
            content: [{ type: 'text', text: `risposta ${i} 🧵 sulla task del deck: ${LONG}` }],
          },
        }),
        ...(i % 3 === 0
          ? [JSON.stringify({ type: 'custom-title', sessionId: sid, customTitle: `🧵 cappello · T${140 - i} 🚀 ${LONG}` })]
          : []),
      ].join('\n') + '\n',
    );
    utimesSync(path, new Date(at), new Date(at));
    if (i % 2 === 0) sidecar.push(JSON.stringify({ sessionId: sid, taskId: bound[(i / 2) % bound.length]!.id }));
  }
  writeFileSync(join(proj, '.claude', 'loom', 'session-tasks.jsonl'), sidecar.join('\n') + '\n');
}

export interface Hat {
  proj: string;
  env: NodeJS.ProcessEnv;
}

let built: Hat | null = null;

/** Il cappello di prova, uno per processo: i file di test sono processi distinti, e
 *  dentro un file nessuno scenario di questo progetto scrive sul disco. */
export function hatProject(): Hat {
  if (built) return built;
  const root = mkdtempSync(join(tmpdir(), 'deck-hat-'));
  const proj = fakeCappello(root);
  const home = join(root, 'home');
  mkdirSync(join(proj, '.claude', 'loom'), { recursive: true });
  mkdirSync(join(proj, 'docs', 'tasks'), { recursive: true });
  writeFileSync(
    join(proj, '.claude', 'loom-works.json'),
    JSON.stringify({
      id: 'cappello',
      emoji: '🧵',
      name: 'cappello',
      launch: [
        { emoji: '📝', label: 'codium', command: 'codium .' },
        { emoji: '📥', label: 'pull all', command: "GIT_TERMINAL_PROMPT=0 git pull --ff-only && GIT_TERMINAL_PROMPT=0 git submodule foreach 'git pull --ff-only'", capture: true, key: '9' },
        { emoji: '🔃', label: 'refresh registry', command: 'refresh.sh', header: false },
      ],
    }) + '\n',
  );
  // Il filtro che nasconde le task chiuse: senza, la vista «nascoste» non esiste e
  // gli scenari che la aprono non misurerebbero niente.
  writeFileSync(
    join(proj, '.claude', 'loom', 'deck-view.json'),
    JSON.stringify({ sort: [{ key: 'id', dir: 'desc' }], hiddenPri: [], hiddenProg: ['done'] }),
  );
  writeFileSync(join(proj, 'docs', 'tasks.md'), hatTaskList());
  for (const t of [...OPEN_TASKS, ...DONE_TASKS]) {
    writeFileSync(join(proj, 'docs', 'tasks', `${t.id}-prova.md`), taskFile(t));
  }
  git(proj, 'add', '--', 'docs', '.claude/loom-works.json');
  git(proj, 'commit', '-q', '-m', 'lista task del cappello di prova');
  writeSessions(proj, home);
  built = { proj, env: { HOME: home } };
  return built;
}
