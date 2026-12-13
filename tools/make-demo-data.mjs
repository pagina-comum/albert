// Synthetic demo-data generator for the Albert Console.
//
// Produces a fully fabricated run store and a set of fabricated Claude Code
// transcripts so a screenshotting pass can show the console fully alive with
// zero real user data. Everything here is invented: project names, goals, task
// titles, agent traffic and token counts. Nothing is read from the machine.
//
// Usage: node make-demo-data.mjs <output-dir>
//   writes <out>/agent-runs/  (run store the server reads via --store)
//         <out>/projects/     (transcripts the tailer reads via --projects)
//         <out>/workspace/    (customers, projects and Kanban boards, via --workspace)
//
// Real Node runs this, so Date.now() is used deliberately: every timestamp is
// relative to now, which is what makes the active run and active session read
// as live at screenshot time.

import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';

const outArg = process.argv[2];
if (!outArg) {
  console.error('usage: node make-demo-data.mjs <output-dir>');
  process.exit(1);
}

const OUT = outArg;
const RUNS_ROOT = join(OUT, 'agent-runs');
const PROJECTS_ROOT = join(OUT, 'projects');

const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const agoIso = (sec) => iso(NOW - sec * 1000);

/* ---------------- fs helpers ---------------- */

function writeJson(file, obj) {
  writeFileSync(file, JSON.stringify(obj, null, 2) + '\n');
}

function writeJsonl(file, rows) {
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

function writeText(file, text) {
  writeFileSync(file, text);
}

// Clean overwrite: remove only the two generated subtrees so pointing the
// script at a shared scratch dir cannot nuke unrelated siblings, then recreate.
const WORKSPACE_ROOT = join(OUT, 'workspace');
rmSync(RUNS_ROOT, { recursive: true, force: true });
rmSync(PROJECTS_ROOT, { recursive: true, force: true });
rmSync(WORKSPACE_ROOT, { recursive: true, force: true });
mkdirSync(RUNS_ROOT, { recursive: true });
mkdirSync(PROJECTS_ROOT, { recursive: true });

/* ---------------- run store ---------------- */

// Four fabricated runs. The first is the live one the graph and ACTIVITY panel
// light up from; the rest are quieter history.
const RUNS = [
  { id: 'run-7f3ac2', project: 'acme-store', path: 'C:\\demo\\acme-store', status: 'running' },
  { id: 'run-4b19de', project: 'widgetworks-ui', path: 'C:\\demo\\widgetworks-ui', status: 'checkpoint' },
  { id: 'run-2c88a1', project: 'demo-blog', path: 'C:\\demo\\demo-blog', status: 'done' },
  { id: 'run-9de034', project: 'pixel-forge', path: 'C:\\demo\\pixel-forge', status: 'done' },
  { id: 'run-5a61f0', project: 'globex-site', path: 'C:\\demo\\globex-site', status: 'sleeping' },
  { id: 'run-6e20b7', project: 'tagus-orders', path: 'C:\\demo\\tagus-orders', status: 'running' },
];
const ACTIVE_RUN_ID = RUNS[0].id;

writeJson(join(RUNS_ROOT, 'index.json'), {
  active_run_id: ACTIVE_RUN_ID,
  runs: RUNS.map((r) => ({ id: r.id, project_path: r.path, status: r.status })),
});

function makeTasks(run, chunkA, chunkB, doneThrough) {
  const tasks = [];
  let n = 0;
  const push = (chunk, def) => {
    n += 1;
    const id = 'T' + n;
    const done = n <= doneThrough;
    tasks.push({
      id,
      role: def.role,
      model: def.model,
      chunk,
      description: def.description,
      depends_on: def.depends_on || [],
      verify: {
        kind: 'dev',
        commands: def.commands,
        gates: def.gates,
        expect: def.expect,
      },
      status: done ? 'done' : 'pending',
      passes: done ? true : false,
    });
  };
  for (const d of chunkA) push('chunk-a', d);
  for (const d of chunkB) push('chunk-b', d);
  return { run_id: run.id, profile: 'dev', project_path: run.path, tasks };
}

function runEvents(run, timeline) {
  return timeline.map((t) => {
    const e = {
      ts: agoIso(t.sec),
      run_id: run.id,
      project: run.project,
      type: t.type,
      actor: t.actor,
      target: t.target ?? null,
      summary: t.summary,
    };
    if (t.task_id) e.task_id = t.task_id;
    if (t.chunk) e.chunk = t.chunk;
    if (t.iteration != null) e.iteration = t.iteration;
    return e;
  });
}

/* ---- run 1: acme-store, LIVE ---- */
{
  const run = RUNS[0];
  const dir = join(RUNS_ROOT, run.id);
  mkdirSync(dir, { recursive: true });

  writeText(join(dir, 'goal.md'), [
    '# Goal: checkout flow for acme-store',
    '',
    'Build a working checkout API for the acme-store demo backend so an active',
    'cart can be turned into a paid order with correct totals.',
    '',
    '## Acceptance criteria',
    '- POST /checkout converts an active cart into an order and returns an order id.',
    '- Line-item totals, tax, and shipping are computed server side and unit tested.',
    '- An idempotency key prevents a double charge on retry.',
    '- The build passes and test coverage stays above 85 percent.',
    '',
    '## Git-flow',
    'base_branch: develop',
    'stop_after: chunk',
    'merge_policy: squash-on-green',
    '',
  ].join('\n'));

  writeJson(join(dir, 'project.json'), {
    project_path: run.path,
    git_root: run.path,
    stack: ['node', 'express', 'postgres'],
    verify: { build: 'npm run build', test: 'npm test' },
    docs_convention: {},
    profile: 'dev',
  });

  writeJson(join(dir, 'tasks.json'), makeTasks(
    run,
    [
      { role: 'worker', model: 'sonnet', description: 'Define the order schema and migration', commands: ['npm run build', 'npm test'], gates: ['code-reviewer'], expect: 'migration applies and order table exists' },
      { role: 'worker', model: 'sonnet', description: 'Build the cart repository layer', commands: ['npm test'], gates: ['code-reviewer'], expect: 'cart CRUD covered by unit tests' },
      { role: 'worker', model: 'haiku', description: 'Add tax and shipping calculators', commands: ['npm test'], gates: ['code-reviewer'], expect: 'calculators match fixture totals' },
      { role: 'worker', model: 'sonnet', description: 'Add idempotency key handling', commands: ['npm test'], gates: ['code-reviewer'], expect: 'retry with same key returns first order' },
      { role: 'devops', model: 'haiku', description: 'Provision the staging deploy target', commands: ['npm run deploy:dry-run'], gates: [], expect: 'dry-run reports a clean plan' },
      { role: 'worker', model: 'sonnet', description: 'Wire cart totals into the order builder', commands: ['npm test'], gates: ['code-reviewer'], expect: 'order total equals cart total plus tax' },
    ],
    [
      { role: 'worker', model: 'opus', description: 'Build the checkout API endpoint', depends_on: ['T6'], commands: ['npm run build', 'npm test'], gates: ['code-reviewer'], expect: 'POST /checkout returns an order id' },
      { role: 'designer', model: 'sonnet', description: 'Design the order confirmation email', commands: ['npm run lint:email'], gates: ['code-reviewer'], expect: 'email renders in the three target clients' },
      { role: 'worker', model: 'sonnet', description: 'Add checkout integration tests', depends_on: ['T7'], commands: ['npm run test:int'], gates: ['code-reviewer'], expect: 'happy path and retry path both pass' },
      { role: 'worker', model: 'haiku', description: 'Add rate limiting to the checkout route', commands: ['npm test'], gates: ['code-reviewer'], expect: 'over-limit requests return 429' },
      { role: 'data-scientist', model: 'sonnet', description: 'Backfill order analytics events', commands: ['npm run test:analytics'], gates: [], expect: 'each order emits one analytics event' },
      { role: 'devops', model: 'haiku', description: 'Publish the checkout runbook', commands: [], gates: [], expect: 'runbook lists rollback steps' },
    ],
    6,
  ));

  writeJson(join(dir, 'progress.json'), {
    run_id: run.id,
    status: 'running',
    iteration: 7,
    iterations_spent: 7,
    tokens_spent: 812000,
    tasks_done: 6,
    stuck_counter: 0,
    iters_since_cleanup: 2,
    budget: { max_iterations: 40, max_tokens: 6000000, wall_deadline: iso(NOW + 6 * 3600 * 1000) },
    current_chunk: 'chunk-b in progress',
    last_action: 'dispatched loop-worker for T7 checkout endpoint',
    blockers: 'none',
  });

  writeJsonl(join(dir, 'events.jsonl'), runEvents(run, [
    { sec: 1800, type: 'run.init', actor: 'controller', target: null, iteration: 0, summary: 'run initialized for acme-store checkout flow' },
    { sec: 1740, type: 'plan.created', actor: 'loop-planner', target: null, iteration: 1, summary: 'planned 12 tasks across chunk-a schema and chunk-b endpoints' },
    { sec: 1500, type: 'producer.dispatched', actor: 'controller', target: 'loop-worker', task_id: 'T1', chunk: 'chunk-a', iteration: 1, summary: 'T1: define the order schema and migration' },
    { sec: 1440, type: 'task.done', actor: 'loop-worker', target: 'T1', task_id: 'T1', chunk: 'chunk-a', iteration: 1, summary: 'T1 done: order schema migration added' },
    { sec: 1380, type: 'verify.result', actor: 'loop-verifier-dev', target: 'T1', task_id: 'T1', chunk: 'chunk-a', iteration: 1, summary: 'T1 verify PASS 22/22' },
    { sec: 1200, type: 'producer.dispatched', actor: 'controller', target: 'loop-worker', task_id: 'T2', chunk: 'chunk-a', iteration: 2, summary: 'T2: build the cart repository layer' },
    { sec: 1140, type: 'task.done', actor: 'loop-worker', target: 'T2', task_id: 'T2', chunk: 'chunk-a', iteration: 2, summary: 'T2 done: cart repository implemented' },
    { sec: 1080, type: 'gate.result', actor: 'loop-qa', target: 'T2', task_id: 'T2', chunk: 'chunk-a', iteration: 2, summary: 'T2 code-reviewer PASS: no blocking issues' },
    { sec: 900, type: 'merge', actor: 'controller', target: 'harness/acme-checkout', chunk: 'chunk-a', iteration: 3, summary: 'merged chunk-a into harness/acme-checkout' },
    // Live batch, within the last ~90 seconds. loop-devops returns (closed);
    // loop-worker (T7) and loop-designer (T8) do not, so they light gold.
    { sec: 75, type: 'producer.dispatched', actor: 'controller', target: 'loop-devops', task_id: 'T5', chunk: 'chunk-b', iteration: 7, summary: 'T5: provision the staging deploy target' },
    { sec: 60, type: 'verify.result', actor: 'loop-devops', target: 'T5', task_id: 'T5', chunk: 'chunk-b', iteration: 7, summary: 'T5 deploy dry-run OK on staging' },
    { sec: 50, type: 'producer.dispatched', actor: 'controller', target: 'loop-worker', task_id: 'T7', chunk: 'chunk-b', iteration: 7, summary: 'T7: build the checkout API endpoint' },
    { sec: 42, type: 'producer.dispatched', actor: 'controller', target: 'loop-designer', task_id: 'T8', chunk: 'chunk-b', iteration: 7, summary: 'T8: design the order confirmation email' },
    { sec: 30, type: 'verify.result', actor: 'loop-verifier-dev', target: 'T6', task_id: 'T6', chunk: 'chunk-b', iteration: 7, summary: 'T6 verify PASS 88/88' },
    { sec: 18, type: 'gate.result', actor: 'loop-qa', target: 'T6', task_id: 'T6', chunk: 'chunk-b', iteration: 7, summary: 'T6 code-reviewer PASS: checkout totals correct' },
    { sec: 8, type: 'qa.result', actor: 'loop-qa', target: 'T6', task_id: 'T6', chunk: 'chunk-b', iteration: 7, summary: 'T6 QA PASS: cart edge cases covered' },
  ]));

  mkdirSync(join(dir, 'iterations', '1'), { recursive: true });
  mkdirSync(join(dir, 'iterations', '2'), { recursive: true });
  writeText(join(dir, 'iterations', '1', 'build.log'), [
    '> acme-store@1.0.0 build',
    '> tsc -p tsconfig.json && node scripts/bundle.mjs',
    '',
    'src/checkout/order.service.ts compiled',
    'src/cart/cart.repository.ts compiled',
    'bundle written to dist/server.js (412 kb)',
    'build OK in 3.8s',
    '',
  ].join('\n'));
  writeText(join(dir, 'iterations', '2', 'build.log'), [
    '> acme-store@1.0.0 test',
    '> node --test',
    '',
    'PASS src/checkout/order.service.spec.ts (41 tests)',
    'PASS src/cart/cart.repository.spec.ts (22 tests)',
    'Tests: 88 passed, 88 total',
    'Time: 5.104 s',
    '',
  ].join('\n'));
}

/* ---- run 2: widgetworks-ui, CHECKPOINT ---- */
{
  const run = RUNS[1];
  const dir = join(RUNS_ROOT, run.id);
  mkdirSync(dir, { recursive: true });

  writeText(join(dir, 'goal.md'), [
    '# Goal: refactor the widget grid in widgetworks-ui',
    '',
    'Rework the widget grid component so it renders large datasets without',
    'change-detection thrash and keeps the terminal-style theme intact.',
    '',
    '## Acceptance criteria',
    '- The grid uses OnPush change detection and trackBy on every list.',
    '- Scrolling a 5000 row dataset stays above 55 fps in the demo profile.',
    '- Existing unit tests keep passing and new ones cover the trackBy paths.',
    '',
    '## Git-flow',
    'base_branch: develop',
    'stop_after: chunk',
    'merge_policy: rebase-on-green',
    '',
  ].join('\n'));

  writeJson(join(dir, 'project.json'), {
    project_path: run.path,
    git_root: run.path,
    stack: ['angular', 'typescript', 'scss'],
    verify: { build: 'ng build', test: 'ng test --watch=false' },
    docs_convention: {},
    profile: 'dev',
  });

  writeJson(join(dir, 'tasks.json'), makeTasks(
    run,
    [
      { role: 'worker', model: 'sonnet', description: 'Extract the grid data source', commands: ['ng build'], gates: ['code-reviewer'], expect: 'data source compiles standalone' },
      { role: 'worker', model: 'sonnet', description: 'Move the grid to OnPush change detection', commands: ['ng test --watch=false'], gates: ['code-reviewer'], expect: 'no change-detection warnings in the profile' },
      { role: 'designer', model: 'sonnet', description: 'Restyle the grid header for the terminal theme', commands: ['ng build'], gates: ['code-reviewer'], expect: 'header matches the theme tokens' },
      { role: 'worker', model: 'haiku', description: 'Add trackBy to every grid list', commands: ['ng test --watch=false'], gates: ['code-reviewer'], expect: 'row identity is stable across updates' },
      { role: 'worker', model: 'sonnet', description: 'Virtualize the grid viewport', commands: ['ng test --watch=false'], gates: ['code-reviewer'], expect: 'only visible rows are in the DOM' },
    ],
    [
      { role: 'worker', model: 'sonnet', description: 'Add a fps benchmark harness', commands: ['ng test --watch=false'], gates: ['code-reviewer'], expect: 'benchmark reports frames above 55 fps' },
      { role: 'worker', model: 'haiku', description: 'Debounce the grid filter input', commands: ['ng test --watch=false'], gates: ['code-reviewer'], expect: 'filter fires at most once per 150 ms' },
      { role: 'designer', model: 'sonnet', description: 'Polish the empty-state panel', commands: ['ng build'], gates: ['code-reviewer'], expect: 'empty state matches the design board' },
      { role: 'worker', model: 'sonnet', description: 'Add keyboard navigation to the grid', commands: ['ng test --watch=false'], gates: ['code-reviewer'], expect: 'arrow keys move the focused cell' },
      { role: 'devops', model: 'haiku', description: 'Wire the grid demo into the preview build', commands: ['ng build'], gates: [], expect: 'preview build includes the grid route' },
    ],
    5,
  ));

  writeJson(join(dir, 'progress.json'), {
    run_id: run.id,
    status: 'checkpoint',
    iteration: 5,
    iterations_spent: 5,
    tokens_spent: 496000,
    tasks_done: 5,
    stuck_counter: 0,
    iters_since_cleanup: 1,
    budget: { max_iterations: 30, max_tokens: 4000000, wall_deadline: iso(NOW + 20 * 3600 * 1000) },
    current_chunk: 'chunk-a merged, awaiting go for chunk-b',
    last_action: 'reached checkpoint after chunk-a merge',
    note: 'paused at checkpoint for a design review of the grid header',
  });

  writeJsonl(join(dir, 'events.jsonl'), runEvents(run, [
    { sec: 7200, type: 'run.init', actor: 'controller', target: null, iteration: 0, summary: 'run initialized for widgetworks-ui grid refactor' },
    { sec: 7000, type: 'plan.created', actor: 'loop-planner', target: null, iteration: 1, summary: 'planned 10 tasks across chunk-a and chunk-b' },
    { sec: 6600, type: 'producer.dispatched', actor: 'controller', target: 'loop-worker', task_id: 'T1', chunk: 'chunk-a', iteration: 1, summary: 'T1: extract the grid data source' },
    { sec: 6400, type: 'task.done', actor: 'loop-worker', target: 'T1', task_id: 'T1', chunk: 'chunk-a', iteration: 1, summary: 'T1 done: grid data source extracted' },
    { sec: 6000, type: 'verify.result', actor: 'loop-verifier-dev', target: 'T1', task_id: 'T1', chunk: 'chunk-a', iteration: 1, summary: 'T1 verify PASS 30/30' },
    { sec: 5400, type: 'producer.dispatched', actor: 'controller', target: 'loop-designer', task_id: 'T3', chunk: 'chunk-a', iteration: 3, summary: 'T3: restyle the grid header for the terminal theme' },
    { sec: 5200, type: 'gate.result', actor: 'loop-qa', target: 'T3', task_id: 'T3', chunk: 'chunk-a', iteration: 3, summary: 'T3 code-reviewer PASS: theme tokens consistent' },
    { sec: 4800, type: 'checkpoint', actor: 'controller', target: null, chunk: 'chunk-a', iteration: 5, summary: 'checkpoint: chunk-a merged, pausing for design review' },
  ]));
}

/* ---- run 3: demo-blog, DONE ---- */
{
  const run = RUNS[2];
  const dir = join(RUNS_ROOT, run.id);
  mkdirSync(dir, { recursive: true });

  writeText(join(dir, 'goal.md'), [
    '# Goal: add dark mode to demo-blog',
    '',
    'Give the demo-blog static site a dark theme that respects the reader system',
    'preference and can be toggled by hand.',
    '',
    '## Acceptance criteria',
    '- The site follows prefers-color-scheme on first load.',
    '- A toggle lets the reader override the system preference and it persists.',
    '- Color contrast passes AA in both themes.',
    '',
    '## Git-flow',
    'base_branch: develop',
    'stop_after: run',
    'merge_policy: squash-on-green',
    '',
  ].join('\n'));

  writeJson(join(dir, 'project.json'), {
    project_path: run.path,
    git_root: run.path,
    stack: ['eleventy', 'markdown', 'css'],
    verify: { build: 'npm run build', test: 'npm run test:links' },
    docs_convention: {},
    profile: 'dev',
  });

  writeJson(join(dir, 'tasks.json'), makeTasks(
    run,
    [
      { role: 'designer', model: 'sonnet', description: 'Define the dark theme color tokens', commands: ['npm run build'], gates: ['code-reviewer'], expect: 'tokens cover text, surface, and accent' },
      { role: 'worker', model: 'haiku', description: 'Add a prefers-color-scheme stylesheet', commands: ['npm run build'], gates: ['code-reviewer'], expect: 'dark theme applies with no toggle' },
      { role: 'worker', model: 'sonnet', description: 'Build the theme toggle and persist it', commands: ['npm run test:links'], gates: ['code-reviewer'], expect: 'choice survives a reload' },
      { role: 'worker', model: 'haiku', description: 'Add a theme meta color tag', commands: ['npm run build'], gates: ['code-reviewer'], expect: 'browser chrome matches the theme' },
      { role: 'designer', model: 'sonnet', description: 'Recolor the code block syntax theme', commands: ['npm run build'], gates: ['code-reviewer'], expect: 'code blocks stay readable in dark' },
    ],
    [
      { role: 'worker', model: 'haiku', description: 'Audit color contrast in both themes', commands: ['npm run test:a11y'], gates: ['code-reviewer'], expect: 'AA contrast passes everywhere' },
      { role: 'worker', model: 'sonnet', description: 'Add a no-flash theme boot script', commands: ['npm run test:links'], gates: ['code-reviewer'], expect: 'no light flash on a dark reload' },
      { role: 'devops', model: 'haiku', description: 'Rebuild and publish the preview', commands: ['npm run build'], gates: [], expect: 'preview shows both themes' },
    ],
    8,
  ));

  writeJson(join(dir, 'progress.json'), {
    run_id: run.id,
    status: 'done',
    iteration: 6,
    iterations_spent: 6,
    tokens_spent: 318000,
    tasks_done: 5,
    stuck_counter: 0,
    iters_since_cleanup: 0,
    budget: { max_iterations: 20, max_tokens: 2500000, wall_deadline: iso(NOW - 40 * 3600 * 1000) },
    current_chunk: 'complete',
    last_action: 'merged and closed the run',
    note: 'completed and merged, dark mode shipped',
  });

  writeJsonl(join(dir, 'events.jsonl'), runEvents(run, [
    { sec: 190000, type: 'run.init', actor: 'controller', target: null, iteration: 0, summary: 'run initialized for demo-blog dark mode' },
    { sec: 189000, type: 'plan.created', actor: 'loop-planner', target: null, iteration: 1, summary: 'planned 5 tasks across chunk-a and chunk-b' },
    { sec: 188000, type: 'producer.dispatched', actor: 'controller', target: 'loop-worker', task_id: 'T2', chunk: 'chunk-a', iteration: 2, summary: 'T2: add a prefers-color-scheme stylesheet' },
    { sec: 187500, type: 'task.done', actor: 'loop-worker', target: 'T2', task_id: 'T2', chunk: 'chunk-a', iteration: 2, summary: 'T2 done: dark stylesheet added' },
    { sec: 187000, type: 'verify.result', actor: 'loop-verifier-dev', target: 'T2', task_id: 'T2', chunk: 'chunk-a', iteration: 2, summary: 'T2 verify PASS 12/12' },
    { sec: 186000, type: 'gate.result', actor: 'loop-qa', target: 'T2', task_id: 'T2', chunk: 'chunk-a', iteration: 2, summary: 'T2 code-reviewer PASS: tokens applied cleanly' },
    { sec: 185000, type: 'merge', actor: 'controller', target: 'harness/demo-blog-dark', iteration: 6, summary: 'merged all chunks, run complete' },
    { sec: 184900, type: 'notify', actor: 'controller', target: null, iteration: 6, summary: 'run complete, notified the owner' },
  ]));
}

/* ---- run 4: pixel-forge, DONE ---- */
{
  const run = RUNS[3];
  const dir = join(RUNS_ROOT, run.id);
  mkdirSync(dir, { recursive: true });

  writeText(join(dir, 'goal.md'), [
    '# Goal: fix collision detection in pixel-forge',
    '',
    'Stop the player sprite from clipping through walls at high speed in the',
    'pixel-forge demo game.',
    '',
    '## Acceptance criteria',
    '- The sprite never passes through a wall at any tested velocity.',
    '- The physics step stays inside its frame budget.',
    '- A regression test covers the fast-contact case.',
    '',
    '## Git-flow',
    'base_branch: develop',
    'stop_after: run',
    'merge_policy: squash-on-green',
    '',
  ].join('\n'));

  writeJson(join(dir, 'project.json'), {
    project_path: run.path,
    git_root: run.path,
    stack: ['typescript', 'canvas', 'vite'],
    verify: { build: 'npm run build', test: 'npm run test' },
    docs_convention: {},
    profile: 'dev',
  });

  writeJson(join(dir, 'tasks.json'), makeTasks(
    run,
    [
      { role: 'worker', model: 'sonnet', description: 'Reproduce the wall clip bug in a test', commands: ['npm run test'], gates: ['code-reviewer'], expect: 'a failing test captures the clip' },
      { role: 'worker', model: 'opus', description: 'Switch to swept collision detection', commands: ['npm run test'], gates: ['code-reviewer'], expect: 'the sprite stops at the wall' },
      { role: 'worker', model: 'haiku', description: 'Clamp velocity at contact', commands: ['npm run test'], gates: ['code-reviewer'], expect: 'no tunneling at max speed' },
      { role: 'worker', model: 'sonnet', description: 'Add sub-stepping for high velocity', commands: ['npm run test'], gates: ['code-reviewer'], expect: 'fast frames sub-step correctly' },
    ],
    [
      { role: 'worker', model: 'sonnet', description: 'Add a fast-contact regression test', commands: ['npm run test'], gates: ['code-reviewer'], expect: 'regression test guards the fix' },
      { role: 'data-scientist', model: 'sonnet', description: 'Log collision events for tuning', commands: ['npm run test'], gates: [], expect: 'each contact emits one log line' },
      { role: 'worker', model: 'haiku', description: 'Profile the physics step budget', commands: ['npm run test'], gates: ['code-reviewer'], expect: 'physics step stays under 4 ms' },
      { role: 'devops', model: 'haiku', description: 'Publish the collision demo build', commands: ['npm run build'], gates: [], expect: 'demo build runs at 60 fps' },
    ],
    8,
  ));

  writeJson(join(dir, 'progress.json'), {
    run_id: run.id,
    status: 'done',
    iteration: 4,
    iterations_spent: 4,
    tokens_spent: 274000,
    tasks_done: 4,
    stuck_counter: 0,
    iters_since_cleanup: 0,
    budget: { max_iterations: 16, max_tokens: 2000000, wall_deadline: iso(NOW - 60 * 3600 * 1000) },
    current_chunk: 'complete',
    last_action: 'merged and closed the run',
    note: 'completed and merged, tunneling fixed',
  });

  writeJsonl(join(dir, 'events.jsonl'), runEvents(run, [
    { sec: 270000, type: 'run.init', actor: 'controller', target: null, iteration: 0, summary: 'run initialized for pixel-forge collision fix' },
    { sec: 269000, type: 'plan.created', actor: 'loop-planner', target: null, iteration: 1, summary: 'planned 4 tasks across chunk-a and chunk-b' },
    { sec: 268000, type: 'producer.dispatched', actor: 'controller', target: 'loop-worker', task_id: 'T2', chunk: 'chunk-a', iteration: 2, summary: 'T2: switch to swept collision detection' },
    { sec: 267500, type: 'task.done', actor: 'loop-worker', target: 'T2', task_id: 'T2', chunk: 'chunk-a', iteration: 2, summary: 'T2 done: swept collision landed' },
    { sec: 267000, type: 'verify.result', actor: 'loop-verifier-dev', target: 'T2', task_id: 'T2', chunk: 'chunk-a', iteration: 2, summary: 'T2 verify PASS 17/17' },
    { sec: 266000, type: 'gate.result', actor: 'loop-qa', target: 'T2', task_id: 'T2', chunk: 'chunk-a', iteration: 2, summary: 'T2 code-reviewer PASS: no tunneling observed' },
    { sec: 265000, type: 'merge', actor: 'controller', target: 'harness/pixel-forge-collision', iteration: 4, summary: 'merged all chunks, run complete' },
  ]));
}

/* ---- 2.0 additions: spans, narration, a sleeping run, a workspace ---- */

// Span pairs for the live run, written the way chunk-exec and _emit write them. T7 and T8 have
// no end yet, so the trace view draws them as open bars and the world view shows them working.
function spanEvents(run, rows) {
  return rows.map((r) => {
    const e = {
      ts: agoIso(r.sec), run_id: run.id, project: run.project, type: r.type, actor: r.actor,
      target: r.target || '', trace_id: run.id, span_id: r.span, parent_id: r.parent || null,
      phase: r.phase, summary: r.summary || '',
    };
    if (r.task) e.task_id = r.task;
    if (r.chunk) e.chunk = r.chunk;
    if (r.phase === 'end') { e.span_status = r.status || 'ok'; if (r.dur) e.duration_ms = r.dur * 1000; }
    return e;
  });
}
{
  const run = RUNS[0];
  const rows = [
    { sec: 120, type: 'wake', actor: 'controller', target: 'run', span: 'w8', phase: 'start', summary: 'wake 8' },
    { sec: 115, type: 'chunk.run', actor: 'controller', target: 'chunk-b', span: 'c-chunk-b-8', parent: 'w8', phase: 'start', chunk: 'chunk-b', summary: 'chunk chunk-b' },
    { sec: 110, type: 'producer.run', actor: 'loop-devops', target: 'T5', span: 'p.chunk-b.T5.haiku', parent: 'c-chunk-b-8', phase: 'start', task: 'T5', chunk: 'chunk-b', summary: 'T5: provision the staging deploy target' },
    { sec: 62, type: 'producer.run', actor: 'loop-devops', target: 'T5', span: 'p.chunk-b.T5.haiku', parent: 'c-chunk-b-8', phase: 'end', dur: 48, task: 'T5', chunk: 'chunk-b' },
    { sec: 108, type: 'producer.run', actor: 'loop-worker', target: 'T6', span: 'p.chunk-b.T6.sonnet', parent: 'c-chunk-b-8', phase: 'start', task: 'T6', chunk: 'chunk-b', summary: 'T6: wire cart totals into the order builder' },
    { sec: 45, type: 'producer.run', actor: 'loop-worker', target: 'T6', span: 'p.chunk-b.T6.sonnet', parent: 'c-chunk-b-8', phase: 'end', dur: 63, task: 'T6', chunk: 'chunk-b' },
    { sec: 44, type: 'verify.run', actor: 'loop-verifier-dev', target: 'T6', span: 'v.chunk-b.T6.sonnet', parent: 'c-chunk-b-8', phase: 'start', task: 'T6', chunk: 'chunk-b', summary: 'T6 verify' },
    { sec: 31, type: 'verify.run', actor: 'loop-verifier-dev', target: 'T6', span: 'v.chunk-b.T6.sonnet', parent: 'c-chunk-b-8', phase: 'end', dur: 13, task: 'T6', chunk: 'chunk-b' },
    { sec: 29, type: 'gate.run', actor: 'code-reviewer', target: 'T6', span: 'g.chunk-b.T6.code-reviewer', parent: 'c-chunk-b-8', phase: 'start', task: 'T6', chunk: 'chunk-b', summary: 'T6 code-reviewer' },
    { sec: 19, type: 'gate.run', actor: 'code-reviewer', target: 'T6', span: 'g.chunk-b.T6.code-reviewer', parent: 'c-chunk-b-8', phase: 'end', dur: 10, task: 'T6', chunk: 'chunk-b' },
    { sec: 17, type: 'qa.run', actor: 'loop-qa', target: 'T6', span: 'q.chunk-b.T6', parent: 'c-chunk-b-8', phase: 'start', task: 'T6', chunk: 'chunk-b', summary: 'T6 qa' },
    { sec: 9, type: 'qa.run', actor: 'loop-qa', target: 'T6', span: 'q.chunk-b.T6', parent: 'c-chunk-b-8', phase: 'end', dur: 8, task: 'T6', chunk: 'chunk-b' },
    { sec: 50, type: 'producer.run', actor: 'loop-worker', target: 'T7', span: 'p.chunk-b.T7.opus', parent: 'c-chunk-b-8', phase: 'start', task: 'T7', chunk: 'chunk-b', summary: 'T7: build the checkout API endpoint' },
    { sec: 42, type: 'producer.run', actor: 'loop-designer', target: 'T8', span: 'p.chunk-b.T8.sonnet', parent: 'c-chunk-b-8', phase: 'start', task: 'T8', chunk: 'chunk-b', summary: 'T8: design the order confirmation email' },
  ];
  const thoughts = [
    { sec: 38, actor: 'loop-worker', target: 'T7', parent: 'p.chunk-b.T7.opus', summary: 'Reading the cart service to reuse its total calculation instead of duplicating it.' },
    { sec: 26, actor: 'loop-designer', target: 'T8', parent: 'p.chunk-b.T8.sonnet', summary: 'Checking the email at 375px: the order table needs to stack.' },
    { sec: 14, actor: 'loop-worker', target: 'T7', parent: 'p.chunk-b.T7.opus', summary: 'Writing the idempotency test first so the retry path is pinned down.' },
    { sec: 4, actor: 'loop-designer', target: 'T8', parent: 'p.chunk-b.T8.sonnet', summary: 'Capturing desktop and narrow screenshots for the verifier.' },
  ].map((t) => ({ ts: agoIso(t.sec), run_id: run.id, project: run.project, type: 'thought', actor: t.actor, target: t.target, trace_id: run.id, span_id: 'e' + t.sec, parent_id: t.parent, phase: 'instant', task_id: t.target, summary: t.summary }));
  const all = spanEvents(run, rows).concat(thoughts).sort((a, b) => a.ts.localeCompare(b.ts));
  appendFileSync(join(RUNS_ROOT, run.id, 'events.jsonl'), all.map((e) => JSON.stringify(e)).join('\n') + '\n');
}

/* ---- run 5: globex-site, SLEEPING on a usage limit ---- */
{
  const run = RUNS[4];
  const dir = join(RUNS_ROOT, run.id);
  mkdirSync(dir, { recursive: true });
  const resets = new Date(NOW + 47 * 60 * 1000);
  writeText(join(dir, 'goal.md'), [
    '# Goal: Fix the hero layout at 390px',
    '',
    'The hero CTA overflows at narrow widths.',
    '',
    '## Policy',
    'profile: dev',
    'allow_deploy: false',
    'merge_policy: none',
    'telemetry: narrated',
    'initiator: human',
    '',
  ].join('\n'));
  writeJson(join(dir, 'project.json'), { project_path: run.path, git_root: run.path, stack: ['astro', 'css'], profile: 'dev' });
  writeJson(join(dir, 'tasks.json'), makeTasks(run, [
    { role: 'designer', model: 'sonnet', description: 'Stack the hero CTA below the headline under 420px', commands: [], gates: ['design-review'], expect: 'no horizontal scroll at 390px' },
    { role: 'worker', model: 'haiku', description: 'Add a visual regression snapshot for the hero', commands: ['npm test'], gates: [], expect: 'snapshot test passes' },
  ], [], 0));
  const limit = { resets_at: resets.toISOString(), wake_at: new Date(resets.getTime() + 60000).toISOString(), type: 'five_hour', source: 'stream', matched: "You've hit your limit", recorded_at: agoIso(600) };
  writeJson(join(dir, 'rate_limit.json'), limit);
  writeJson(join(dir, 'progress.json'), {
    run_id: run.id, status: 'sleeping', iteration: 2, iterations_spent: 2, tokens_spent: 1460000, tasks_done: 0,
    stuck_counter: 0, iters_since_cleanup: 2, telemetry: 'narrated', initiator: 'human',
    budget: { max_iterations: 30, max_tokens: 3000000, wall_deadline: iso(NOW + 20 * 3600 * 1000) },
    rate_limit: limit,
    last_action: 'usage limit hit mid-chunk; T1 deferred, resumes after the reset',
  });
  writeJsonl(join(dir, 'events.jsonl'), spanEvents(run, [
    { sec: 1500, type: 'wake', actor: 'controller', target: 'run', span: 'w2', phase: 'start', summary: 'wake 2' },
    { sec: 1490, type: 'chunk.run', actor: 'controller', target: 'chunk-a', span: 'c-chunk-a-2', parent: 'w2', phase: 'start', chunk: 'chunk-a', summary: 'chunk chunk-a' },
    { sec: 1480, type: 'producer.run', actor: 'loop-designer', target: 'T1', span: 'p.chunk-a.T1.sonnet', parent: 'c-chunk-a-2', phase: 'start', task: 'T1', chunk: 'chunk-a', summary: 'T1: stack the hero CTA' },
    { sec: 610, type: 'producer.run', actor: 'loop-designer', target: 'T1', span: 'p.chunk-a.T1.sonnet', parent: 'c-chunk-a-2', phase: 'end', status: 'rate_limited', dur: 870, task: 'T1', chunk: 'chunk-a' },
    { sec: 605, type: 'chunk.run', actor: 'controller', target: 'chunk-a', span: 'c-chunk-a-2', parent: 'w2', phase: 'end', status: 'rate_limited', dur: 885, chunk: 'chunk-a' },
    { sec: 600, type: 'wake', actor: 'controller', target: 'run', span: 'w2', phase: 'end', status: 'rate_limited', dur: 900 },
  ]).concat([{ ts: agoIso(600), run_id: run.id, project: run.project, type: 'run.sleeping', actor: 'controller', target: 'run', trace_id: run.id, span_id: 'e600', parent_id: null, phase: 'instant', summary: 'usage limit; sleeping until ' + limit.wake_at }]));
}

/* ---- run 6: tagus-orders, a second LIVE run, so the office floor has two busy rooms ---- */
// A research team at work: the researcher and the data scientist are mid-task, and the
// verifier has just failed the first forecast (an angry face in the office).
{
  const run = RUNS[5];
  const dir = join(RUNS_ROOT, run.id);
  mkdirSync(dir, { recursive: true });
  writeText(join(dir, 'goal.md'), ['# Goal: Forecast weekend bread orders', '', 'Predict Saturday and Sunday orders per shop so the ovens start at the right time.', '', '## Policy', 'profile: research', 'allow_deploy: false', 'merge_policy: none', 'telemetry: narrated', 'initiator: human', ''].join('\n'));
  writeJson(join(dir, 'project.json'), { project_path: run.path, git_root: run.path, stack: ['python', 'pandas'], profile: 'research' });
  writeJson(join(dir, 'tasks.json'), makeTasks(run, [
    { role: 'researcher', model: 'sonnet', description: 'Survey weekend demand signals (weather, holidays, events)', commands: [], gates: ['loop-skeptic-research'], expect: 'a ranked list of signals with sources' },
    { role: 'data-scientist', model: 'sonnet', description: 'Fit a baseline forecast per shop', commands: ['pytest -q'], gates: [], expect: 'MAPE under 15% on the last 8 weekends' },
  ], [
    { role: 'data-scientist', model: 'opus', description: 'Add weather features to the forecast', commands: ['pytest -q'], gates: [], expect: 'MAPE improves on rainy weekends' },
  ], 0));
  writeJson(join(dir, 'progress.json'), {
    run_id: run.id, status: 'running', iteration: 3, iterations_spent: 3, tokens_spent: 640000, tasks_done: 1,
    stuck_counter: 0, iters_since_cleanup: 3, telemetry: 'narrated', initiator: 'human',
    budget: { max_iterations: 20, max_tokens: 2500000, wall_deadline: iso(NOW + 10 * 3600 * 1000) },
    current_chunk: 'chunk-a', last_action: 'verifier failed the baseline; the data scientist is refitting',
  });
  const rows = [
    { sec: 900, type: 'wake', actor: 'controller', target: 'run', span: 'w3', phase: 'start', summary: 'wake 3' },
    { sec: 895, type: 'chunk.run', actor: 'controller', target: 'chunk-a', span: 'c-chunk-a-3', parent: 'w3', phase: 'start', chunk: 'chunk-a', summary: 'chunk chunk-a' },
    { sec: 880, type: 'producer.run', actor: 'loop-data-scientist', target: 'T2', span: 'p.chunk-a.T2.sonnet', parent: 'c-chunk-a-3', phase: 'start', task: 'T2', chunk: 'chunk-a', summary: 'T2: fit a baseline forecast per shop' },
    { sec: 420, type: 'producer.run', actor: 'loop-data-scientist', target: 'T2', span: 'p.chunk-a.T2.sonnet', parent: 'c-chunk-a-3', phase: 'end', dur: 460, task: 'T2', chunk: 'chunk-a' },
    { sec: 410, type: 'verify.run', actor: 'loop-verifier-dev', target: 'T2', span: 'v.chunk-a.T2.sonnet', parent: 'c-chunk-a-3', phase: 'start', task: 'T2', chunk: 'chunk-a', summary: 'T2 verify' },
    { sec: 140, type: 'verify.run', actor: 'loop-verifier-dev', target: 'T2', span: 'v.chunk-a.T2.sonnet', parent: 'c-chunk-a-3', phase: 'end', status: 'fail', dur: 270, task: 'T2', chunk: 'chunk-a' },
    { sec: 130, type: 'producer.run', actor: 'loop-data-scientist', target: 'T2', span: 'p.chunk-a.T2.sonnet.r1', parent: 'c-chunk-a-3', phase: 'start', task: 'T2', chunk: 'chunk-a', summary: 'T2: refit with holiday flags (retry 1)' },
    { sec: 95, type: 'producer.run', actor: 'loop-researcher', target: 'T1', span: 'p.chunk-a.T1.sonnet', parent: 'c-chunk-a-3', phase: 'start', task: 'T1', chunk: 'chunk-a', summary: 'T1: survey weekend demand signals' },
  ];
  const thoughts = [
    { sec: 60, actor: 'loop-researcher', target: 'T1', parent: 'p.chunk-a.T1.sonnet', summary: 'Lisbon holiday calendar explains three of the four misses.' },
    { sec: 20, actor: 'loop-data-scientist', target: 'T2', parent: 'p.chunk-a.T2.sonnet.r1', summary: 'Adding a holiday flag; the Easter weekend was 40% above trend.' },
  ].map((t) => ({ ts: agoIso(t.sec), run_id: run.id, project: run.project, type: 'thought', actor: t.actor, target: t.target, trace_id: run.id, span_id: 'e' + t.sec, parent_id: t.parent, phase: 'instant', task_id: t.target, summary: t.summary }));
  writeJsonl(join(dir, 'events.jsonl'), runEvents(run, [
    { sec: 3600, type: 'run.init', actor: 'controller', target: null, iteration: 0, summary: 'run initialized for tagus-orders weekend forecast' },
    { sec: 3500, type: 'plan.created', actor: 'loop-planner', target: null, iteration: 1, summary: 'planned 3 tasks: signals, baseline, weather features' },
  ]).concat(spanEvents(run, rows), thoughts).sort((a, b) => a.ts.localeCompare(b.ts)));
}

/* ---- a month of finished runs, so the COSTS view has history ---- */
// Not listed in index.json: they only exist for cost accounting, and the live views stay on
// the five runs above. Deterministic, so screenshots are stable.
function historyRuns() {
  const owners = [['acme', 'store', 'acme-store'], ['acme', 'widgets', 'widgetworks-ui'], ['globex', 'site', 'globex-site']];
  const models = [['sonnet', 'haiku', 'sonnet'], ['opus', 'sonnet'], ['haiku', 'haiku', 'sonnet'], ['sonnet', 'sonnet', 'opus', 'haiku']];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 26; i++) {
    const [cust, proj, project] = owners[i % 3 === 2 && i % 2 ? 2 : i % 3];
    const id = `run-h${String(i).padStart(2, '0')}${cust.slice(0, 2)}`;
    const dir = join(RUNS_ROOT, id);
    mkdirSync(dir, { recursive: true });
    const daysAgo = 1 + Math.floor((i / 26) * 29 + rnd() * 2);
    const span = 1 + Math.floor(rnd() * 2);
    const tokens = Math.round((300000 + rnd() * 2200000) / 1000) * 1000;
    writeJson(join(dir, 'progress.json'), { run_id: id, status: rnd() > 0.15 ? 'done' : 'stuck', iteration: 6, iterations_spent: 6, tokens_spent: tokens, tasks_done: 4 });
    writeJson(join(dir, 'tasks.json'), { tasks: models[i % models.length].map((m, k) => ({ id: `T${k + 1}`, model: m, role: 'worker', status: 'done' })) });
    writeJson(join(dir, 'card.json'), { customer: cust, project: proj, card: { id: `C-${100 + i}`, title: 'history' } });
    const rows = [];
    for (let d = 0; d < span; d++) {
      for (let e = 0; e < 6; e++) rows.push({ ts: iso(NOW - (daysAgo - d) * 86400000 + e * 600000), run_id: id, project, type: e ? 'producer.dispatched' : 'run.init', actor: 'controller', summary: 'history' });
    }
    writeJsonl(join(dir, 'events.jsonl'), rows);
  }
}

/* ---- a background image, encoded with node:zlib so the demo stays dependency-free ---- */
function demoBackgroundPng(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  // A soft dusk gradient with low rolling hills: enough shape to prove images render.
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const t = y / h;
      const hill = h * (0.72 + 0.06 * Math.sin(x / 70) + 0.03 * Math.sin(x / 23));
      const ground = y > hill;
      const r = ground ? 18 + 10 * t : 40 + 120 * t;
      const g = ground ? 40 + 20 * t : 36 + 50 * t;
      const b = ground ? 46 : 92 + 40 * (1 - t);
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/* ---- workspace: two customers, boards wired to the demo runs ---- */
{
  process.env.ALBERT_WORKSPACE_ROOT = WORKSPACE_ROOT;
  const W = await import(new URL('../harness/runtime/_workspace.mjs', import.meta.url).href);
  W.addCustomer('acme', { name: 'Acme Retail', timezone: 'Europe/Lisbon', allowedHours: '07:00-23:00', days: '1-5', weekTokens: 20000000, conventions: 'Branch off develop. Conventional commits.' });
  W.addProject('acme', 'store', { path: 'acme-store', name: 'acme-store', baseBranch: 'develop' });
  W.setRoles('acme', 'store', { allowed_roles: ['worker', 'designer', 'devops', 'data-scientist', 'documenter'], model_cap: 'opus', extra_gates: ['security-reviewer'], telemetry: 'narrated', wip: { in_progress: 2 } });
  W.addProject('acme', 'widgets', { path: 'widgetworks-ui', name: 'widgetworks-ui', baseBranch: 'develop' });
  W.addCustomer('globex', { name: 'Globex', timezone: 'America/New_York', weekTokens: 8000000 });
  W.addProject('globex', 'site', { path: 'globex-site', name: 'globex-site' });
  W.setRoles('globex', 'site', { allowed_roles: ['worker', 'designer'], model_cap: 'sonnet', telemetry: 'narrated' });

  const live = (cust, proj, input, column, runId, extra = {}) => {
    const c = W.addCard(cust, proj, { ...input, column: 'ready' });
    W.moveCard(cust, proj, c.id, column, { by: 'dispatcher', note: runId ? 'run ' + runId : undefined, ask: extra.ask, patch: { active_run_id: column === 'done' ? null : runId, run_ids: runId ? [runId] : [], sleeping_until: extra.sleeping_until || null, last_run_status: extra.status || null } });
  };
  live('acme', 'store', { title: 'Checkout flow for acme-store', goal: 'Build a working checkout API.', role: 'worker', model: 'sonnet', priority: 1, labels: 'api' }, 'in_progress', 'run-7f3ac2', { status: 'running' });
  W.addCard('acme', 'store', { title: 'Add pagination to the orders API', goal: 'Paginate GET /orders with cursor and limit.', role: 'worker', model: 'sonnet', priority: 2, column: 'ready', labels: 'api' });
  W.addCard('acme', 'store', { title: 'Empty state for the order history page', goal: 'Friendly empty state with a catalogue link.', role: 'designer', priority: 3, column: 'backlog', labels: 'ui' });
  W.addCard('acme', 'store', { title: 'Rotate the staging database password', goal: 'Rotate and update the secret store.', role: 'devops', priority: 4, column: 'blocked', note: 'Needs a human: allow_deploy is off for this project' });
  W.addSchedule('acme', 'store', { cron: '30 7 * * 1-5', title: 'Weekday regression sweep', goal: 'Pull develop, run the full suite, file regressions as backlog cards.', role: 'worker', model: 'haiku', recurring: true, ends_when_met: false });
  W.addTrigger('acme', 'store', { kind: 'github', repository: 'acme/store', title: 'Review incoming PR', goal: 'Review the new pull request and leave findings as a card note.', role: 'worker', model: 'sonnet' });
  // The pull request watcher's view of the store's checkout run (_prs.mjs): one open PR whose
  // build failed, so the board shows the badge and Home the CI email.
  const storeCard = W.readBoard('acme', 'store').cards.find((c) => c.active_run_id === 'run-7f3ac2');
  if (storeCard && W.setCardPullRequests) {
    W.setCardPullRequests('acme', 'store', storeCard.id, [
      { number: 41, repository: 'acme/store', url: 'https://github.com/acme/store/pull/41', title: 'Order schema and migration', branch: 'harness/run-7f3ac2-chunk-a', base: 'develop', run_id: 'run-7f3ac2', state: 'merged', checks: 'success', merged_at: agoIso(200) },
      { number: 42, repository: 'acme/store', url: 'https://github.com/acme/store/pull/42', title: 'Checkout API endpoint', branch: 'harness/run-7f3ac2-chunk-b', base: 'develop', run_id: 'run-7f3ac2', state: 'open', checks: 'failure', failed_checks: ['build', 'e2e'], head_sha: 'a1b2c3d' },
    ]);
  }
  live('acme', 'widgets', { title: 'Refactor the widget grid', goal: 'OnPush, trackBy, virtualized viewport.', role: 'worker', model: 'sonnet', priority: 2, labels: 'perf' }, 'needs_you', 'run-4b19de', { status: 'checkpoint', ask: 'Chunk A is up as a PR against develop. Review it, then resume the run for chunk B.' });
  live('acme', 'widgets', { title: 'Fix collision tunneling (pixel-forge port)', goal: 'Swept collision detection.', role: 'worker', priority: 3 }, 'done', 'run-9de034', { status: 'done' });
  // A third customer, planned by the product team in chat: one room busy, one waiting to start.
  W.addCustomer('tagus', { name: 'Tagus Bakery', timezone: 'Europe/Lisbon', weekTokens: 6000000 });
  W.addProject('tagus', 'orders', { path: 'tagus-orders', name: 'tagus-orders' });
  W.setRoles('tagus', 'orders', { allowed_roles: ['researcher', 'data-scientist', 'worker'], model_cap: 'opus', telemetry: 'narrated' });
  W.addProject('tagus', 'menu', { path: 'tagus-menu', name: 'tagus-menu' });
  W.setRoles('tagus', 'menu', { allowed_roles: ['worker', 'designer'], model_cap: 'sonnet' });
  live('tagus', 'orders', { title: 'Forecast weekend bread orders', goal: 'Predict weekend orders per shop.', role: 'data-scientist', model: 'sonnet', priority: 1, labels: 'forecast' }, 'in_progress', 'run-6e20b7', { status: 'running' });
  const survey = W.addCard('tagus', 'orders', { title: 'Survey weekend demand signals', goal: 'Weather, holidays, local events.', role: 'researcher', priority: 1, column: 'ready', labels: 'research' }, { by: 'project-manager' });
  W.moveCard('tagus', 'orders', survey.id, 'in_progress', { by: 'dispatcher', note: 'run run-6e20b7', patch: { active_run_id: 'run-6e20b7', run_ids: ['run-6e20b7'], last_run_status: 'running' } });
  W.addCard('tagus', 'orders', { title: 'Oven start-time report', goal: 'Daily PDF for each shop manager.', role: 'worker', priority: 3, column: 'backlog' }, { by: 'product-owner' });
  W.addCard('tagus', 'menu', { title: 'Seasonal menu page', goal: 'Autumn pastries with photos and allergens.', role: 'designer', priority: 2, column: 'ready', labels: 'ui' }, { by: 'product-owner' });
  W.addCard('tagus', 'menu', { title: 'Allergen filter', goal: 'Filter the menu by allergen.', role: 'worker', priority: 2, column: 'ready', depends_on: [] }, { by: 'project-manager' });
  live('tagus', 'menu', { title: 'Opening hours banner', goal: 'Show holiday hours.', role: 'worker', priority: 3 }, 'done', null, { status: 'done' });
  W.setCustomerBackground('tagus', { preset: 'blueprint' });
  W.setProjectBackground('tagus', 'menu', { preset: 'dots', tint: '#f5b300' });
  live('globex', 'site', { title: 'Fix the hero layout at 390px', goal: 'The hero CTA overflows at narrow widths.', role: 'designer', priority: 1, labels: 'ui,mobile' }, 'in_progress', 'run-5a61f0', { status: 'sleeping', sleeping_until: new Date(NOW + 48 * 60 * 1000).toISOString() });
  live('globex', 'site', { title: 'Publish the launch blog post', goal: 'Write and publish the post.', role: 'worker', priority: 3 }, 'done', 'run-2c88a1', { status: 'done' });
  W.addCard('globex', 'site', { title: 'Lighthouse pass on the pricing page', goal: 'Accessibility 100, performance 90+.', role: 'designer', priority: 2, column: 'ready', labels: 'a11y' });

  // Floors: acme's office is inherited by store and overridden by widgets (an image);
  // globex's night is overridden by site's garden. A couple of agents are customized.
  W.setCustomerBackground('acme', { preset: 'office', tint: '#f5b300' });
  mkdirSync(W.backgroundsDir(), { recursive: true });
  writeFileSync(join(W.backgroundsDir(), 'widgetworks.png'), demoBackgroundPng(800, 450));
  W.setProjectBackground('acme', 'widgets', { preset: 'plain', image: 'widgetworks.png' });
  W.setCustomerBackground('globex', { preset: 'night' });
  W.setProjectBackground('globex', 'site', { preset: 'garden', tint: '#2ed67a' });
  W.setLook('loop-worker', { color: 'coral', accessory: 'headset' });
  W.setLook('code-reviewer', { accessory: 'crown' });
  // Spend controls for the COSTS view: a weekly dollar budget on Acme, a token budget on the
  // Globex site project, and Acme's widgets project paused.
  W.setSpendControls('acme', null, { week_cost_budget: 40 });
  W.setSpendControls('globex', 'site', { week_token_budget: 9000000, week_cost_budget: 12 });
  W.setSpendControls('acme', 'widgets', { paused: true, paused_reason: 'waiting on the design review' });
  // Integrations for the board chip and the imported-card badges: the shop pulls labeled
  // GitHub issues, the Globex site pulls tagged ClickUp tasks. The cards are written the way
  // _integrations.mjs writes them, so the demo needs no network.
  // Standing direction: Acme wants every change through a pull request to develop, merged
  // by a person; the store project adds its own goals and a rule checked on every task.
  if (W.setGoals) {
    W.setGoals('acme', null, {
      goals: [{ text: 'Every storefront page passes WCAG AA' }],
      rules: [{ text: 'Conventional commits' }, { text: 'No new runtime dependencies without a note in the pull request' }],
      delivery: { base_branch: 'develop', merge: 'human', require_pr: true, protected_branches: ['main'] },
    });
    W.setGoals('acme', 'store', {
      goals: [{ text: 'One-page checkout live', target: 'by 31 March' }, { text: 'Checkout p95 under 300 ms', target: '300 ms' }],
      rules: [{ text: 'Every API change ships with a contract test', check: true }],
      delivery: {},
    });
  }
  // Project memory: what the team learned. Kept entries go into every run's goal.md; the
  // curator's proposals from finished cards wait for the owner on HOME and in CONFIG.
  if (W.addMemory) {
    W.addMemory('acme', null, { kind: 'convention', text: 'Commit messages follow Conventional Commits in English; scope is the package name.' }, { by: 'user' });
    W.addMemory('acme', null, { kind: 'glossary', text: '"Basket" is the customer-facing word for cart; code uses Cart, copy says basket.' }, { by: 'user' });
    W.addMemory('acme', 'store', { kind: 'command', text: 'Run tests with `TZ=UTC npm test`; date tests fail in other time zones.', pinned: true, evidence: 'T3 verify failed twice before TZ was set' }, { by: 'user' });
    W.addMemory('acme', 'store', { kind: 'architecture', text: 'The cart API lives in services/cart; the storefront only calls it through src/api/cart.ts.' }, { by: 'curator', run: 'run-2c88a1', card: 'C-0' });
    W.setMemorySettings('acme', 'store', { auto_accept: ['architecture'] });
    W.addMemory('acme', 'store', { kind: 'pitfall', text: 'Stripe test webhooks need the CLI forwarder running; without it checkout e2e times out instead of failing.', evidence: 'e2e gate timed out on T6, passed after forwarding' }, { by: 'curator', run: 'run-7f3ac2', card: 'C-1' });
    W.addMemory('acme', 'store', { kind: 'decision', text: 'Prices are integers in cents end to end; never floats, to avoid rounding in totals.', evidence: 'code-reviewer FAIL on T4, fixed in T5' }, { by: 'curator', run: 'run-7f3ac2', card: 'C-1' });
    W.addMemory('acme', 'store', { kind: 'convention', text: 'API handlers validate input with zod schemas in src/schemas; reviewers reject ad hoc checks.' }, { by: 'user' });
    const old = W.addMemory('acme', 'store', { kind: 'command', text: 'Seed data with npm run seed:dev before e2e.' }, { by: 'user' });
    W.updateMemory('acme', 'store', old.id, { status: 'retired' });
    W.addMemory('globex', 'site', { kind: 'convention', text: 'Pages are Astro components; client JavaScript only through islands.' }, { by: 'user' });
    W.addMemory('globex', 'site', { kind: 'pitfall', text: 'The CMS preview token expires hourly; builds that fetch drafts must use the build token.' }, { by: 'curator', run: 'run-9de034', card: 'C-2' });
    for (let i = 0; i < 4; i++) W.markMemoryUsed('acme', 'store', [{ scope: 'project', id: 'M-1' }, { scope: 'customer', id: 'M-1' }]);
    W.markMemoryUsed('acme', 'store', [{ scope: 'project', id: 'M-5' }, { scope: 'customer', id: 'M-2' }]);
  }
  W.setIntegration('acme', 'store', 'github', { enabled: true, repository: 'acme/store', labels: ['albert'], close_on_done: true });
  W.recordSync('acme', 'store', 'github', { ok: true, imported: 2, written: 1 });
  W.addCard('acme', 'store', {
    id: 'GH-142', title: '#142 Coupon codes ignore the minimum basket', column: 'backlog', priority: 2, initiator: 'event',
    goal: 'Resolve GitHub issue #142 in acme/store: Coupon codes ignore the minimum basket',
    labels: ['github', 'bug'], note: 'imported from https://github.com/acme/store/issues/142',
    external: { source: 'github', ref: 'acme/store#142', url: 'https://github.com/acme/store/issues/142', number: 142 },
  }, { by: 'dispatcher' });
  W.addCard('acme', 'store', {
    id: 'GH-147', title: '#147 Show stock levels on the product page', column: 'backlog', priority: 3, initiator: 'event',
    goal: 'Resolve GitHub issue #147 in acme/store: Show stock levels on the product page',
    labels: ['github', 'feature'], note: 'imported from https://github.com/acme/store/issues/147',
    external: { source: 'github', ref: 'acme/store#147', url: 'https://github.com/acme/store/issues/147', number: 147 },
  }, { by: 'dispatcher' });
  // The documenter: acme/store publishes to a ClickUp Doc. A done documentation card with the
  // pages it published, and a new request waiting in BACKLOG.
  W.setIntegration('acme', 'store', 'wiki', { enabled: true, provider: 'clickup', workspace_id: '9012345', doc_id: '8cnq4-1180', assets_task_id: '86c1z9' });
  {
    const doc = W.addCard('acme', 'store', {
      title: 'Guides for the new checkout', role: 'documenter', model: 'sonnet', priority: 2, column: 'ready', labels: ['docs', 'walkthrough', 'feature', 'faq'],
      goal: 'Document the new checkout for the support team.\n\nWiki pages to write or update: walkthrough, feature, faq. Audience: business users. Published to the project\'s wiki when this card is done.',
    });
    W.updateBoard('acme', 'store', (b) => {
      const c = b.cards.find((x) => x.id === doc.id);
      c.column = 'done';
      c.run_ids = ['run-d0c5a1'];
      c.history = [...(c.history || []), { ts: agoIso(5400), by: 'dispatcher', from: 'ready', to: 'in_progress' }, { ts: agoIso(1800), by: 'dispatcher', from: 'in_progress', to: 'done' }];
      return b;
    });
    const pages = [
      ['checkout-walkthrough', 'walkthrough', 'Checking out as a guest', 5400],
      ['saved-carts', 'feature', 'Saved carts', 5000],
      ['checkout-faq', 'faq', 'Checkout: questions from customers', 4800],
      ['order-to-dispatch', 'process', 'From order to dispatch', 86400 * 6],
      ['release-notes-2026-49', 'release-notes', 'What changed in week 49', 86400 * 4],
    ];
    for (const [slug, kind, title, ago] of pages) {
      const id = `${slug.length}${slug.charCodeAt(0)}x${slug.charCodeAt(1)}`;
      W.recordWikiPage('acme', 'store', slug, { kind, title, page_id: id, url: `https://app.clickup.com/9012345/v/dc/8cnq4-1180/${id}`, published_at: agoIso(ago < 6000 ? 1700 : ago), run: 'run-d0c5a1', card: doc.id }, `# ${title}\n`);
    }
    W.addCardNote('acme', 'store', doc.id, 'Published to the wiki:\nNew: Checking out as a guest https://app.clickup.com/9012345/v/dc/8cnq4-1180/2099x104\nNew: Saved carts https://app.clickup.com/9012345/v/dc/8cnq4-1180/11115x97\nUpdated: Checkout: questions from customers https://app.clickup.com/9012345/v/dc/8cnq4-1180/1299x104', { by: 'dispatcher' });
    W.recordPublish('acme', 'store', { ok: true, card: doc.id, run: 'run-d0c5a1', pages: 3 });
    W.addCard('acme', 'store', {
      title: 'Release notes for week 50', role: 'documenter', model: 'haiku', priority: 3, column: 'backlog', labels: ['docs', 'release-notes'],
      goal: 'Release notes for the support team from the cards done this week.\n\nWiki pages to write or update: release-notes. Audience: business users. Published to the project\'s wiki when this card is done.',
    });
  }
  // Local models and playbooks: Ollama on for the small jobs; one starter in use (published to
  // the ClickUp Doc), and a playbook the team drafted from three similar requests, waiting.
  if (W.setModelSettings) {
    W.setModelSettings({ ollama: { enabled: true, url: 'http://host.docker.internal:11434', model: 'qwen2.5:7b-instruct' }, jobs: { curator: { provider: 'ollama' }, playbooks: { provider: 'ollama' }, 'product-owner': { provider: 'claude' } } });
    writeJson(join(RUNS_ROOT, '_ollama.json'), { at: agoIso(120), url: 'http://host.docker.internal:11434', ok: true, models: [{ name: 'qwen2.5:7b-instruct', size: 4683087332 }, { name: 'llama3.1:8b', size: 4920753328 }] });
    const usage = [];
    for (let d = 0; d < 14; d++) {
      usage.push({ at: agoIso(86400 * d + 3600), job: 'curator', provider: 'ollama', model: 'qwen2.5:7b-instruct', customer: 'acme', project: 'store', ok: true, input_tokens: 2400 + d * 37, output_tokens: 310, cost_usd: 0 });
      if (d % 3 === 0) usage.push({ at: agoIso(86400 * d + 7200), job: 'playbooks', provider: 'ollama', model: 'qwen2.5:7b-instruct', customer: 'acme', project: 'store', ok: true, input_tokens: 1800, output_tokens: 240, cost_usd: 0 });
      if (d % 4 === 1) usage.push({ at: agoIso(86400 * d + 5400), job: 'product-owner', provider: 'claude', model: 'sonnet', customer: 'acme', project: 'store', ok: true, input_tokens: 9100, output_tokens: 1400, cost_usd: 0.048 });
    }
    usage.push({ at: agoIso(86400 * 9), job: 'curator', provider: 'claude', model: 'haiku', customer: 'globex', project: 'site', ok: true, input_tokens: 2600, output_tokens: 300, cost_usd: 0.004 });
    writeJsonl(join(RUNS_ROOT, '_jobs-usage.jsonl'), usage);
  }
  if (W.adoptStarter) {
    const flaky = W.adoptStarter('acme', 'store', 'flaky-tests');
    W.updatePlaybook('acme', 'store', flaky.id, { schedule: { cron: '41 2 * * 0', enabled: true } });
    W.adoptStarter('acme', 'store', 'security-sweep');
    const ids = [];
    for (const [t, ago] of [['Size guide for shoes', 86400 * 20], ['Size guides for jackets', 86400 * 11], ['Size guide for the shirts', 86400 * 3]]) {
      const c = W.addCard('acme', 'store', { title: t, goal: `${t}, sizes from the catalogue API`, role: 'worker', model: 'haiku', priority: 4, column: 'ready', labels: ['catalogue'] });
      W.updateBoard('acme', 'store', (b) => {
        const x = b.cards.find((y) => y.id === c.id);
        x.column = 'done';
        x.history = [...(x.history || []), { ts: agoIso(ago + 3600), by: 'dispatcher', from: 'ready', to: 'in_progress' }, { ts: agoIso(ago), by: 'dispatcher', from: 'in_progress', to: 'done' }];
        return b;
      });
      ids.push(c.id);
    }
    W.addPlaybook('acme', 'store', {
      name: 'Product page size guide', description: 'Add a size guide table to every product page in one category.', role: 'worker', model: 'haiku',
      title: 'Size guide for {{category}}', goal: 'Add a size guide to every product page in {{category}}, with sizes from the catalogue API and the {{unit}} measurements the brand uses.',
      success_criteria: 'Every {{category}} product page shows the size table; the e2e test opens one.', labels: ['catalogue'],
      variables: [{ name: 'category', label: 'Which category', required: true }, { name: 'unit', label: 'Units', default: 'cm' }],
    }, { status: 'proposed', source: 'self', by: 'dispatcher', evidence: { cards: ids, reason: '3 similar cards done in the last 90 days', drafted_by: 'local model qwen2.5:7b-instruct' } });
    W.recordPlaybookPage('acme', 'store', flaky.id, { page_id: '41flk1', url: 'https://app.clickup.com/9012345/v/dc/8cnq4-1180/41flk1', hash: 'demo', published_at: agoIso(7200), name: 'Hunt flaky tests' });
    W.recordWikiSection('acme', 'store', 'playbook', '9pbidx');
    W.recordWikiState('acme', 'store', { playbook_sync: { ok: true, at: agoIso(7200), stamp: 'demo', pages: 2 } });
  }
  W.setIntegration('globex', 'site', 'clickup', { enabled: true, list_id: '901234567', tags: ['albert'], done_status: 'complete' });
  W.recordSync('globex', 'site', 'clickup', { ok: true, imported: 1, written: 0 });
  W.addCard('globex', 'site', {
    id: 'CU-86c1x2', title: 'Refresh the careers page copy', column: 'backlog', priority: 3, initiator: 'event',
    goal: 'Complete ClickUp task 86c1x2: Refresh the careers page copy',
    labels: ['clickup', 'content'], note: 'imported from ClickUp https://app.clickup.com/t/86c1x2',
    external: { source: 'clickup', ref: '86c1x2', url: 'https://app.clickup.com/t/86c1x2', task_id: '86c1x2' },
  }, { by: 'dispatcher' });
  historyRuns();

  // Home: email on, instructions in both directions and a notification history. The feed is
  // written the way _notify.mjs writes it, from the events the boards above produce, and every
  // event is marked seen so a runner started on this store does not send them again.
  process.env.ALBERT_STORE_ROOT = RUNS_ROOT;
  const N = await import(new URL('../harness/runtime/_notify.mjs', import.meta.url).href);
  const I = await import(new URL('../harness/runtime/_instruct.mjs', import.meta.url).href);
  N.setSettings({ email: { enabled: true, to: ['you@example.com'], timezone: 'Europe/Lisbon', digest_hour: 8 }, inbound: { enabled: true } });
  I.submitInstruction({ text: 'Add a size guide to every product page\nPull sizes from the catalogue API; one table per category.', action: 'backlog', target: { customer: 'acme', project: 'store' } }, { by: 'console' });
  I.submitInstruction({
    source: 'email', from: 'you@example.com', subject: '[albert globex/site] Cookie banner copy', message_id: '<demo-1@example.com>',
    text: 'Cookie banner copy\n\nLegal sent new wording; replace the banner text and keep the two buttons.', action: 'backlog', target: { customer: 'globex', project: 'site' },
  }, { apply: false });
  // A message to the Product Owner with "ask me questions first": its reply, as the runner's
  // product desk records it, is a todo for you in NEEDS YOU with its questions and orientation.
  const P = await import(new URL('../harness/runtime/_product.mjs', import.meta.url).href);
  // A FIX reply to the CI email on #42, already carried out by the runner
  if (I.queueCommand) {
    const sc = W.readBoard('acme', 'store').cards.find((c) => c.active_run_id === 'run-7f3ac2');
    if (sc) {
      const fx = I.queueCommand({ from: 'you@example.com', subject: 'Re: Checks failed on #42', text: 'Make the failing checks on #42 pass (build, e2e).', command: 'fix', target: { customer: 'acme', project: 'store', card: sc.id, pr: 42 } });
      I.patchInstruction(fx.id, (x) => Object.assign(x, { status: 'applied', result: 'sent to run run-7f3ac2 (applied)' }));
    }
  }
  const ask = I.submitInstruction({ text: 'Let shoppers save a cart for later and come back to it', action: 'po', mode: 'questions', target: { customer: 'acme', project: 'store' } }, { by: 'console' });
  const out = P.parsePoOutput(JSON.stringify({
    reply: 'Saved carts touch accounts, stock and email, so I would rather ask than guess. Three questions in your todo; my suggestions are filled in.',
    cards: [],
    questions: {
      title: 'Questions about saved carts',
      orientation: 'I would start with signed-in shoppers only, keep a saved cart for 30 days and re-check prices and stock when it is restored. Reminder emails can come later as their own card.',
      items: [
        { q: 'Who can save a cart?', why: 'Guests need a cookie-based store and a merge on sign-in.', options: ['signed-in shoppers only', 'guests too'], suggested: 'signed-in shoppers only' },
        { q: 'How long should a saved cart be kept?', why: 'Sets the clean-up job and what we promise in the UI.', options: ['7 days', '30 days', 'forever'], suggested: '30 days' },
        { q: 'Should we email a reminder about a saved cart?', why: 'Needs consent and a template from marketing.', options: ['not now', 'after 3 days'], suggested: 'not now' },
      ],
    },
  }), 'questions');
  const applied = P.applyPoOutput(ask, out);
  I.patchPo(ask.id, { status: 'done', reply: out.reply, cards: applied.added, todo: applied.todo?.card || null, done_at: new Date().toISOString() }, applied.summary);
  const events = N.detect({ now: NOW });
  const ago = { needs_you: 1500, card_done: 3 * 3600, sleeping: 3300, card_blocked: 5 * 3600, instruction: 600 };
  const feed = events.map((ev, i) => ({
    id: `N-demo${i}`, ts: agoIso(ago[ev.kind] || 7200), kind: ev.kind, key: ev.key, title: ev.title, text: ev.text, ref: ev.ref,
    email: ['needs_you', 'card_done', 'instruction', 'card_blocked'].includes(ev.kind) ? 'sent' : 'off', attempts: 0, sent_at: agoIso((ago[ev.kind] || 7200) - 20),
  }));
  feed.push({ id: 'N-demo-digest', ts: agoIso(4 * 3600), kind: 'digest', key: 'digest:demo', title: `Amalia daily summary for ${iso(NOW).slice(0, 10)}`, text: '(digest)', ref: null, email: 'sent', attempts: 0 });
  feed.sort((a, b) => a.ts.localeCompare(b.ts));
  mkdirSync(join(WORKSPACE_ROOT, 'notifications'), { recursive: true });
  writeJson(join(WORKSPACE_ROOT, 'notifications', 'outbox.json'), { items: feed });
  writeJson(join(WORKSPACE_ROOT, 'notifications', 'seen.json'), { keys: Object.fromEntries([...events.map((e) => e.key), `digest:${iso(NOW).slice(0, 10)}`].map((k) => [k, iso(NOW)])) });

  writeJson(join(RUNS_ROOT, '_dispatcher.json'), {
    updated_at: iso(NOW), children: [
      { run_id: 'run-7f3ac2', kind: 'wake', started_at: agoIso(120) },
    ], runs: {}, github: {},
    mail: { provider: 'gmail', smtp: true, imap: true, from: 'you@example.com', inbox: 'you+albert@example.com', poll_seconds: 120, last_poll_at: agoIso(60), last_sent_at: agoIso(600), last_error: null },
  });
}

/* ---------------- transcripts (Claude Code sessions) ---------------- */

const slugForCwd = (cwd) => cwd.replace(/[:\\]/g, '-');

function usage(inp, out, cacheRead, cacheCreate) {
  return {
    input_tokens: inp,
    output_tokens: out,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheCreate,
  };
}

function envelope(sessionId, cwd, sec, type) {
  return {
    parentUuid: null,
    isSidechain: false,
    type,
    uuid: randomUUID(),
    timestamp: agoIso(sec),
    sessionId,
    cwd,
    gitBranch: 'main',
    version: '2.1.0',
    userType: 'external',
    entrypoint: 'claude-vscode',
  };
}

function titleLine(sid, cwd, sec, aiTitle) {
  const e = envelope(sid, cwd, sec, 'ai-title');
  e.aiTitle = aiTitle;
  return e;
}

function textLine(sid, cwd, sec, text, u) {
  const e = envelope(sid, cwd, sec, 'assistant');
  e.message = { role: 'assistant', model: 'claude-sonnet-5', content: [{ type: 'text', text }], usage: u };
  return e;
}

function dispatchLine(sid, cwd, sec, toolId, description, subagentType, u) {
  const e = envelope(sid, cwd, sec, 'assistant');
  e.message = {
    role: 'assistant',
    content: [{
      type: 'tool_use',
      id: toolId,
      name: 'Agent',
      input: { description, prompt: '(omitted)', subagent_type: subagentType, run_in_background: false },
    }],
    usage: u,
  };
  return e;
}

function resultLine(sid, cwd, sec, toolId, agentType, model, durMs, tokens, toolCount, agentNum) {
  const e = envelope(sid, cwd, sec, 'user');
  e.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: 'done' }] };
  e.toolUseResult = {
    status: 'completed',
    agentId: 'a' + agentNum,
    agentType,
    resolvedModel: model,
    totalDurationMs: durMs,
    totalTokens: tokens,
    totalToolUseCount: toolCount,
  };
  return e;
}

function writeSession(cwd, lines) {
  const sid = randomUUID();
  const dir = join(PROJECTS_ROOT, slugForCwd(cwd));
  mkdirSync(dir, { recursive: true });
  writeJsonl(join(dir, sid + '.jsonl'), lines.map((fn) => fn(sid)));
  return sid;
}

// S1: acme-store, ACTIVE. Newest line 40 s ago; two open dispatches (no result)
// so general-purpose and Explore light on the graph and the session reads ACTIVE.
writeSession('C:\\demo\\acme-store', [
  (s) => titleLine(s, 'C:\\demo\\acme-store', 900, 'Build the checkout flow for acme-store'),
  (s) => textLine(s, 'C:\\demo\\acme-store', 880, 'Reviewing the cart module and mapping the checkout endpoints.', usage(1500, 950, 52000, 4200)),
  (s) => dispatchLine(s, 'C:\\demo\\acme-store', 820, 'toolu_101', 'Find the cart total bug', 'general-purpose', usage(400, 120, 53000, 300)),
  (s) => resultLine(s, 'C:\\demo\\acme-store', 700, 'toolu_101', 'general-purpose', 'claude-haiku-4-5', 5200, 48000, 3, 101),
  (s) => textLine(s, 'C:\\demo\\acme-store', 650, 'Cart total off-by-one confirmed, drafting the fix.', usage(1800, 1100, 54000, 5200)),
  (s) => dispatchLine(s, 'C:\\demo\\acme-store', 600, 'toolu_102', 'Map the payment module', 'Explore', usage(380, 140, 55000, 280)),
  (s) => resultLine(s, 'C:\\demo\\acme-store', 520, 'toolu_102', 'Explore', 'claude-haiku-4-5', 8100, 61000, 5, 102),
  (s) => textLine(s, 'C:\\demo\\acme-store', 120, 'Payment module mapped, wiring the confirmation email next.', usage(2100, 1300, 56000, 6100)),
  (s) => dispatchLine(s, 'C:\\demo\\acme-store', 55, 'toolu_103', 'Wire the order confirmation email', 'general-purpose', usage(420, 160, 57000, 320)),
  (s) => dispatchLine(s, 'C:\\demo\\acme-store', 40, 'toolu_104', 'Trace the checkout session state', 'Explore', usage(410, 150, 57500, 310)),
]);

// S2: widgetworks-ui, idle ~15 min, still today (feeds TODAY burn).
writeSession('C:\\demo\\widgetworks-ui', [
  (s) => titleLine(s, 'C:\\demo\\widgetworks-ui', 2400, 'Refactor the widget grid component in widgetworks-ui'),
  (s) => textLine(s, 'C:\\demo\\widgetworks-ui', 2300, 'Auditing the grid component for change-detection thrash.', usage(1600, 1000, 40000, 3800)),
  (s) => dispatchLine(s, 'C:\\demo\\widgetworks-ui', 2100, 'toolu_201', 'Review the grid change detection', 'code-reviewer', usage(360, 110, 41000, 260)),
  (s) => resultLine(s, 'C:\\demo\\widgetworks-ui', 1900, 'toolu_201', 'code-reviewer', 'claude-sonnet-5', 12000, 72000, 6, 201),
  (s) => textLine(s, 'C:\\demo\\widgetworks-ui', 1500, 'Applying OnPush and trackBy across the grid lists.', usage(1900, 1200, 42000, 4400)),
  (s) => dispatchLine(s, 'C:\\demo\\widgetworks-ui', 1200, 'toolu_202', 'Run the widget unit tests', 'test-runner', usage(340, 100, 43000, 240)),
  (s) => resultLine(s, 'C:\\demo\\widgetworks-ui', 900, 'toolu_202', 'test-runner', 'claude-haiku-4-5', 9400, 38000, 4, 202),
]);

// S3: demo-blog, idle ~3 h.
writeSession('C:\\demo\\demo-blog', [
  (s) => titleLine(s, 'C:\\demo\\demo-blog', 12000, 'Add dark mode to the demo-blog static site'),
  (s) => textLine(s, 'C:\\demo\\demo-blog', 11800, 'Scanning the theme tokens and layout partials.', usage(1400, 900, 30000, 3200)),
  (s) => dispatchLine(s, 'C:\\demo\\demo-blog', 11600, 'toolu_301', 'Find the theme token definitions', 'Explore', usage(320, 100, 31000, 220)),
  (s) => resultLine(s, 'C:\\demo\\demo-blog', 11400, 'toolu_301', 'Explore', 'claude-haiku-4-5', 6200, 41000, 3, 301),
  (s) => textLine(s, 'C:\\demo\\demo-blog', 11000, 'Adding prefers-color-scheme tokens and a toggle.', usage(1700, 1050, 32000, 3900)),
  (s) => dispatchLine(s, 'C:\\demo\\demo-blog', 10900, 'toolu_302', 'Audit color contrast', 'general-purpose', usage(300, 90, 33000, 200)),
  (s) => resultLine(s, 'C:\\demo\\demo-blog', 10800, 'toolu_302', 'general-purpose', 'claude-sonnet-5', 15000, 55000, 7, 302),
]);

// S4: pixel-forge, idle ~26 h.
writeSession('C:\\demo\\pixel-forge', [
  (s) => titleLine(s, 'C:\\demo\\pixel-forge', 95000, 'Fix collision detection in pixel-forge'),
  (s) => textLine(s, 'C:\\demo\\pixel-forge', 94800, 'Reproducing the wall clip bug in the physics step.', usage(1300, 850, 28000, 3000)),
  (s) => dispatchLine(s, 'C:\\demo\\pixel-forge', 94600, 'toolu_401', 'Reproduce the collision bug', 'general-purpose', usage(300, 90, 29000, 210)),
  (s) => resultLine(s, 'C:\\demo\\pixel-forge', 94000, 'toolu_401', 'general-purpose', 'claude-haiku-4-5', 7200, 44000, 4, 401),
  (s) => textLine(s, 'C:\\demo\\pixel-forge', 93600, 'Clamping velocity at contact, added a regression test.', usage(1600, 980, 30000, 3600)),
]);

// S5: acme-store harness session, idle ~2 days. Dispatches loop-* agents so it
// reads as a harness run and enriches the harness band.
writeSession('C:\\demo\\acme-store', [
  (s) => titleLine(s, 'C:\\demo\\acme-store', 174000, 'Run the acme-store checkout hardening loop'),
  (s) => textLine(s, 'C:\\demo\\acme-store', 173800, 'Kicking off the agent loop for checkout hardening.', usage(2000, 1300, 60000, 5000)),
  (s) => dispatchLine(s, 'C:\\demo\\acme-store', 173600, 'toolu_501', 'Harden the checkout endpoint', 'loop-worker', usage(350, 120, 61000, 250)),
  (s) => resultLine(s, 'C:\\demo\\acme-store', 173400, 'toolu_501', 'loop-worker', 'claude-sonnet-5', 42000, 88000, 9, 501),
  (s) => dispatchLine(s, 'C:\\demo\\acme-store', 173200, 'toolu_502', 'Verify the checkout endpoint', 'loop-verifier-dev', usage(330, 110, 62000, 240)),
  (s) => resultLine(s, 'C:\\demo\\acme-store', 172800, 'toolu_502', 'loop-verifier-dev', 'claude-haiku-4-5', 18000, 52000, 5, 502),
]);

console.log('demo data written to ' + OUT);
console.log('  runs:     ' + RUNS.length + ' (active ' + ACTIVE_RUN_ID + ')');
console.log('  sessions: 5 transcripts under projects/');
console.log('  workspace: 3 customers, 5 projects with boards under workspace/');
