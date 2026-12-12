// todo.js - a todo for you from the Product Owner: its orientation and its questions, each
// with why it matters, options and a suggestion, and a box for your answer. Shared by Home and
// the board's card view. Answers go to POST /api/instructions (action answer, answers {Q1:..});
// when none is left open the card closes and the answers go back to the product owner, who
// then writes the backlog. "Go with your suggestions" answers the rest with its own picks.
(function () {
  'use strict';
  const A = window.Albert;
  if (!A) return;
  const { el } = A;
  // Drafts survive the background refreshes that rebuild Home and the board.
  const drafts = new Map();

  async function post(url, body) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Albert-Board': '1' }, body: JSON.stringify(body || {}) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    return out;
  }

  /**
   * item: { customer, project, card, questions, orientation, request }.
   * opts: { writable, done(message, isError) } where done refreshes the caller's view.
   */
  function form(item, opts = {}) {
    const box = el('div', 'todo');
    const key = (q) => `${item.customer}/${item.project}/${item.card}/${q.id}`;
    const open = (item.questions || []).filter((q) => q.answer == null);
    if (item.orientation) {
      const o = el('div', 'todo-orientation');
      o.append(el('span', 'todo-label', 'ORIENTATION'), el('p', '', item.orientation));
      box.append(o);
    }
    if (item.request) {
      const r = el('details', 'todo-request');
      r.append(el('summary', '', 'What you asked'), el('p', '', item.request));
      box.append(r);
    }
    const list = el('ol', 'todo-questions');
    const inputs = [];
    for (const q of item.questions || []) {
      const li = el('li', `todo-q${q.answer != null ? ' is-answered' : ''}`);
      li.append(el('div', 'todo-q-text', q.q));
      if (q.why) li.append(el('div', 'todo-why', q.why));
      if (q.answer != null) {
        li.append(el('div', 'todo-answer', `${q.assumed ? 'Went with the suggestion: ' : 'Your answer: '}${q.answer}`));
        list.append(li);
        continue;
      }
      const ta = el('textarea');
      ta.rows = 2;
      ta.maxLength = 2000;
      ta.placeholder = q.suggested ? `Your answer (suggested: ${q.suggested})` : 'Your answer';
      ta.setAttribute('aria-label', `Answer to question ${q.id.slice(1)}: ${q.q}`);
      ta.value = drafts.get(key(q)) || '';
      ta.disabled = !opts.writable;
      ta.addEventListener('input', () => drafts.set(key(q), ta.value));
      const picks = [...(q.options || [])];
      if (q.suggested && !picks.includes(q.suggested)) picks.push(q.suggested);
      if (picks.length) {
        const chips = el('div', 'todo-options');
        for (const p of picks) {
          const b = el('button', `board-chip board-chip-btn${p === q.suggested ? ' is-suggested' : ''}`, p === q.suggested ? `${p}  (suggested)` : p);
          b.type = 'button';
          b.disabled = !opts.writable;
          b.title = 'Use this as the answer';
          b.addEventListener('click', () => {
            ta.value = p;
            drafts.set(key(q), p);
            ta.focus();
          });
          chips.append(b);
        }
        li.append(chips);
      }
      li.append(ta);
      inputs.push([q, ta]);
      list.append(li);
    }
    box.append(list);
    if (!open.length) return box;

    const tools = el('div', 'todo-tools');
    const send = el('button', 'board-form-go', 'SEND ANSWERS');
    send.type = 'button';
    const finish = el('button', 'board-chip board-chip-btn', 'GO WITH YOUR SUGGESTIONS');
    finish.type = 'button';
    finish.title = 'Answer what you wrote; every question left empty takes the product owner\'s suggestion';
    const dismiss = el('button', 'board-chip board-chip-btn', 'DISMISS');
    dismiss.type = 'button';
    dismiss.title = 'Drop this request: the product owner gets no answers and writes nothing';
    for (const b of [send, finish, dismiss]) b.disabled = !opts.writable;
    const answers = () => Object.fromEntries(inputs.map(([q, ta]) => [q.id, ta.value.trim()]).filter(([, v]) => v));
    const clear = () => inputs.forEach(([q]) => drafts.delete(key(q)));
    const go = async (fn) => {
      try {
        const out = await fn();
        clear();
        opts.done && opts.done(out?.result?.result || 'Saved', false);
      } catch (e) {
        opts.done && opts.done(e.message, true);
      }
    };
    send.addEventListener('click', () => {
      const a = answers();
      if (!Object.keys(a).length) return opts.done && opts.done('Write at least one answer, or go with the suggestions.', true);
      go(() => post('/api/instructions', { action: 'answer', customer: item.customer, project: item.project, card: item.card, answers: a }));
    });
    finish.addEventListener('click', () => go(() => post('/api/instructions', { action: 'answer', customer: item.customer, project: item.project, card: item.card, answers: answers(), finish: true })));
    dismiss.addEventListener('click', () => go(() => post(`/api/customers/${encodeURIComponent(item.customer)}/projects/${encodeURIComponent(item.project)}/cards/${encodeURIComponent(item.card)}/dismiss`, { note: 'dismissed in the console' }).then(() => ({ result: { result: `${item.card} dismissed` } }))));
    tools.append(send, finish, dismiss);
    box.append(tools);
    if (!opts.writable) box.append(el('p', 'board-hint', 'Read-only console: start it with --allow-board-writes to answer here.'));
    else box.append(el('p', 'board-hint', `${open.length} open. Answers you send close the todo when none is left, and go back to the Product Owner, who then writes the backlog.`));
    return box;
  }

  window.AlbertTodo = { form, typing: () => [...drafts.values()].some((v) => v && v.trim()) };
})();
