const main = document.querySelector('#main');
let me = JSON.parse(localStorage.getItem('me') ?? 'null');
let refresh = null; // interval of the current page
let generation = 0; // grows with every navigation, so late answers are ignored

/** Builds an element. Text always goes through textContent, so it cannot inject HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class' || k.startsWith('aria-') || k === 'for') el.setAttribute(k, v);
    else el[k] = v;
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

function toast(text) {
  const t = document.querySelector('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 4000);
}

async function api(method, path, data) {
  let response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers: { ...(data && { 'Content-Type': 'application/json' }), ...(me && { Authorization: `Bearer ${me.token}` }) },
      body: data && JSON.stringify(data),
    });
  } catch {
    throw new Error('A szerver nem érhető el');
  }
  const result = await response.json().catch(() => null);
  if (response.ok) return result;
  if (response.status === 401 && me) { logout(); throw new Error('Lejárt a belépés, jelentkezz be újra'); }
  if (response.status === 429) throw new Error('Túl sok kérés, várj egy kicsit');
  throw new Error(result?.error ?? 'A szolgáltatás most nem elérhető, próbáld később');
}

/** Runs an action of a button or form; shows the error if it fails. */
async function act(work, done) {
  try {
    const result = await work();
    if (done) toast(done);
    return result ?? true;
  } catch (e) {
    toast(e.message);
    return null;
  }
}

const field = (label, name, props = {}, options) =>
  h('label', {}, label, options ? h('select', { name, required: true, ...props }, options) : h('input', { name, required: true, ...props }));

function form(button, fields, submit) {
  return h('form', {
    async onsubmit(event) {
      event.preventDefault();
      const f = event.target;
      const b = f.querySelector('button');
      b.disabled = true;
      await submit(Object.fromEntries(new FormData(f)), f);
      b.disabled = false;
    },
  }, fields, h('button', { class: 'main' }, button));
}

const date = (s) => new Date(s).toLocaleString('hu-HU', { month: 'short', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });
const time = (s) => new Date(s).toLocaleTimeString('hu-HU');

/* ---------- Belépés ---------- */

function login(user) {
  me = user;
  localStorage.setItem('me', JSON.stringify(me));
  if (location.hash === '#board') route(); else location.hash = '#board';
}
function logout() {
  me = null;
  localStorage.removeItem('me');
  route();
}

function welcome() {
  const enter = (path) => async (data) => {
    const r = await act(() => api('POST', path, data));
    if (r) login({ ...r.user, token: r.token });
  };
  const email = () => field('E-mail', 'email', { type: 'email', autocomplete: 'email' });
  main.replaceChildren(
    h('h1', {}, 'Ülj le egy asztalhoz'),
    h('p', { class: 'muted' }, 'Hirdess játékalkalmat, foglalj helyet a karaktereddel, és játsszatok élőben közös kockákkal.'),
    h('div', { class: 'grid' },
      h('section', { class: 'card' }, h('h2', {}, 'Belépés'), form('Belépek',
        [email(), field('Jelszó', 'password', { type: 'password', autocomplete: 'current-password' })], enter('/auth/login'))),
      h('section', { class: 'card' }, h('h2', {}, 'Új fiók'), form('Regisztrálok',
        [field('Név', 'name', { maxLength: 40, autocomplete: 'nickname' }), email(),
          field('Jelszó (legalább 8 karakter)', 'password', { type: 'password', minLength: 8, autocomplete: 'new-password' })],
        enter('/auth/register')))),
  );
}

/* ---------- Játékalkalmak ---------- */

const STATUS = { OPEN: ['Nyitott', 'good'], RUNNING: ['Folyamatban', 'warn'], FINISHED: ['Lejátszva', ''], CANCELLED: ['Elmarad', 'bad'] };
const STATE = { PENDING: ['Ellenőrzés…', 'warn'], CONFIRMED: ['Megerősítve', 'good'], REJECTED: ['Elutasítva', 'bad'], LEFT: ['Lemondva', ''] };
const tag = ([text, cls]) => h('span', { class: `tag ${cls}` }, text);

async function board() {
  const list = h('div', { class: 'grid' });
  main.replaceChildren(h('h1', {}, 'Játékalkalmak'), list);
  const heroes = await api('GET', '/characters');
  let last = '';

  await poll(2000, async () => {
    const sessions = await api('GET', '/sessions');
    const now = JSON.stringify(sessions);
    if (now === last) return; // keep focus and open selects while nothing changed
    last = now;
    list.replaceChildren(...sessions.map((s) => sessionCard(s, heroes)));
    if (!sessions.length) list.append(h('p', { class: 'muted' }, 'Még nincs meghirdetett játékalkalom. Hirdess egyet a Kalandmester oldalon!'));
  });
}

function sessionCard(s, heroes) {
  const isDm = s.dmId === me.id;
  const mine = s.party.find((p) => p.userId === me.id && ['PENDING', 'CONFIRMED'].includes(p.state));
  const refused = s.party.filter((p) => p.userId === me.id && p.state === 'REJECTED').at(-1);
  const active = s.party.filter((p) => ['PENDING', 'CONFIRMED'].includes(p.state));
  const select = h('select', { 'aria-label': 'Karakter' }, heroes.map((c) => h('option', { value: c.id }, `${c.name} (${c.level}. szint)`)));
  const post = (path, data, done) => act(() => api('POST', path, data), done);

  return h('article', { class: 'card' },
    h('div', { class: 'row between' }, h('h2', {}, s.title), tag(STATUS[s.status])),
    h('div', {}, date(s.startsAt)),
    h('p', { class: 'muted' }, `${s.campaign ?? '…'}, kalandmester: ${s.dmName ?? '…'}`),
    h('div', { class: 'row' },
      h('span', { class: 'tag' }, `${s.seatsTaken}/${s.seats} hely`), h('span', { class: 'tag' }, `${s.minLevel}–${s.maxLevel}. szint`)),
    active.length > 0 && h('ul', { class: 'plain' }, active.map((p) => h('li', { class: 'row between' },
      `${p.character ?? '…'} (${p.class ?? '…'}, ${p.player ?? '…'})`, tag(STATE[p.state])))),
    !mine && refused && s.status === 'OPEN' && h('p', {}, tag(STATE.REJECTED), ` ${refused.reason}`),
    h('div', { class: 'row' },
      s.status === 'OPEN' && !isDm && !mine && (s.seatsTaken >= s.seats ? h('span', { class: 'tag' }, 'Betelt') : heroes.length
        ? [select, h('button', { class: 'main', onclick: () => post(`/sessions/${s.id}/join`, { characterId: select.value }, 'Jelentkezés elküldve') }, 'Jelentkezem')]
        : h('a', { href: '#heroes', class: 'tag warn' }, 'Előbb készíts karaktert')),
      s.status === 'OPEN' && mine && h('button', { onclick: () => post(`/enrollments/${mine.id}/leave`, {}, 'Lemondtad a helyed') }, 'Lemondom'),
      s.status === 'OPEN' && isDm && [
        h('button', { class: 'main', onclick: async () => { if (await post(`/sessions/${s.id}/start`, {})) setTimeout(() => { location.hash = `#table/${s.id}`; }, 800); } }, 'Játék indítása'),
        h('button', { onclick: () => confirm('Biztosan elmarad?') && post(`/sessions/${s.id}/cancel`, {}, 'Lemondva') }, 'Elmarad')],
      ['RUNNING', 'FINISHED'].includes(s.status) && (isDm || mine) && h('button', { class: s.status === 'RUNNING' ? 'main' : '', onclick: () => { location.hash = `#table/${s.id}`; } }, 'Asztalhoz'),
      h('button', { onclick: () => { location.hash = `#timeline/${s.id}`; } }, 'Napló')));
}

/* ---------- Napló: a saga lépései ---------- */

const EVENTS = {
  'session.changed': (d) => `Játékalkalom: ${STATUS[d.status][0].toLowerCase()}, foglalt hely ${d.seatsTaken}/${d.seats}`,
  'enrollment.changed': (d) => `Jelentkezés: ${STATE[d.state][0].toLowerCase()}${d.reason ? ` (${d.reason})` : ''}`,
  'character.locked': (d) => `${d.character.name} lefoglalva ehhez az asztalhoz`,
  'character.refused': (d) => `Karakter elutasítva: ${d.reason}`,
  'character.unlocked': (d) => `${d.name} újra szabad`,
  'character.levelled': (d) => `${d.name} szintet lépett: ${d.level}`,
  'session.started': (d) => `Elindult a játék ${d.party.length} hőssel`,
  'table.closed': (d) => `Vége a játéknak, fejenként ${d.xp} tapasztalat`,
};

async function timeline(id) {
  const list = h('ul', { class: 'plain' });
  main.replaceChildren(h('h1', {}, 'A játékalkalom naplója'),
    h('p', { class: 'muted' }, 'Az események, ahogyan a szolgáltatások üzenetsoron keresztül egymásnak elküldték.'),
    h('div', { class: 'card log' }, list));
  await poll(2000, async () => {
    const rows = await api('GET', `/sessions/${id}/timeline`);
    list.replaceChildren(...rows.map((r) => h('li', {}, h('time', {}, time(r.at)), EVENTS[r.type]?.(r.data) ?? r.type, ' ', h('span', { class: 'tag' }, r.type))));
  });
}

/* ---------- Karakterek ---------- */

async function heroes() {
  const list = h('div', { class: 'grid' });
  const options = await api('GET', '/options');
  const load = async () => {
    const all = await api('GET', '/characters');
    list.replaceChildren(...all.map((c) => h('article', { class: 'card' },
      h('div', { class: 'row between' }, h('h2', {}, c.name), tag(c.sessionId ? ['Asztalnál', 'warn'] : ['Szabad', 'good'])),
      h('div', { class: 'muted' }, `${c.race} ${c.class}, ${c.level}. szint, ${c.xp} tapasztalat`),
      h('div', { class: 'stats' }, Object.entries(c.abilities).map(([k, v]) => h('div', {}, h('b', {}, v), k))),
      h('div', { class: 'row' }, h('span', { class: 'tag' }, `Életerő ${c.maxHp}`), h('span', { class: 'tag' }, `Védettség ${c.armorClass}`)))));
    if (!all.length) list.append(h('p', { class: 'muted' }, 'Még nincs karaktered.'));
  };
  main.replaceChildren(h('h1', {}, 'Karaktereim'), h('div', { class: 'split' }, list,
    h('section', { class: 'card' }, h('h2', {}, 'Új karakter'), h('p', { class: 'muted' }, 'A tulajdonságokat a szerver dobja ki: 4d6, a legkisebb nélkül.'),
      form('Létrehozom', [field('Név', 'name', { maxLength: 40 }), field('Faj', 'race', {}, options.races.map((o) => h('option', {}, o))),
        field('Kaszt', 'class', {}, options.classes.map((o) => h('option', {}, o)))],
      async (data, f) => { if (await act(() => api('POST', '/characters', data), 'Megszületett egy hős')) { f.reset(); await load(); } }))));
  await load();
}

/* ---------- Kalandmester ---------- */

async function master() {
  const select = h('select', { name: 'campaignId', required: true });
  const load = async () => {
    const mine = (await api('GET', '/campaigns')).filter((c) => c.dmId === me.id);
    if (select.options.length !== mine.length) select.replaceChildren(...mine.map((c) => h('option', { value: c.id }, c.name)));
  };
  const start = new Date(Date.now() + 7 * 864e5);
  start.setHours(18, 0, 0, 0);
  const local = new Date(start - start.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
  main.replaceChildren(h('h1', {}, 'Kalandmester'), h('div', { class: 'grid' },
    h('section', { class: 'card' }, h('h2', {}, 'Új kampány'), form('Létrehozom',
      [field('Név', 'name', { maxLength: 80 }), h('label', {}, 'Leírás', h('textarea', { name: 'description', required: true, rows: 4, maxLength: 1000 }))],
      async (data, f) => { if (await act(() => api('POST', '/campaigns', data), 'Kampány létrehozva')) f.reset(); })),
    h('section', { class: 'card' }, h('h2', {}, 'Játékalkalom hirdetése'), form('Meghirdetem',
      [h('label', {}, 'Kampány', select), field('Cím', 'title', { maxLength: 80 }), field('Kezdés', 'startsAt', { type: 'datetime-local', value: local }),
        h('div', { class: 'fields' }, field('Helyek', 'seats', { type: 'number', min: 1, max: 8, value: 4 }),
          field('Szinttől', 'minLevel', { type: 'number', min: 1, max: 20, value: 1 }), field('Szintig', 'maxLevel', { type: 'number', min: 1, max: 20, value: 4 }))],
      async (d) => {
        const data = { ...d, startsAt: new Date(d.startsAt).toISOString(), seats: +d.seats, minLevel: +d.minLevel, maxLevel: +d.maxLevel };
        if (await act(() => api('POST', '/sessions', data), 'Meghirdetve')) location.hash = '#board';
      }))));
  await poll(1500, load); // a new campaign reaches the read model a moment later
}

/* ---------- Élő asztal ---------- */

async function table(id) {
  const fighters = h('ul', { class: 'plain' });
  const log = h('ul', { class: 'plain' });
  const logBox = h('div', { class: 'log' }, log);
  const title = h('h1', {}, 'Asztal');
  const round = h('p', { class: 'muted' });
  const controls = h('div');
  let seq = 0;
  let built = false;

  const send = async (data, done) => { const ok = await act(() => api('POST', `/tables/${id}/actions`, data), done); if (ok) await update(); return ok; };

  const story = {
    opened: (e) => `Megnyílt az asztal: ${e.title}`,
    said: (e) => [h('b', {}, `${e.by}: `), e.text],
    rolled: (e) => [h('b', {}, e.by), ` ${e.label || 'dobás'} (${e.roll.notation}): `, h('span', { class: 'total' }, e.roll.total), h('span', { class: 'muted' }, ` [${e.roll.dice.join(', ')}]`)],
    monsterAdded: (e) => `Megjelenik: ${e.monster.name}`,
    initiativeRolled: () => 'Harc! Mindenki kezdeményezést dobott.',
    turnPassed: () => 'Következő kör',
    hpChanged: (e, t) => `${t.combatants.find((c) => c.id === e.id)?.name}: ${e.delta < 0 ? `${-e.delta} sebzés` : `${e.delta} gyógyulás`}`,
    closed: (e) => `Az asztal bezárt, jutalom: ${e.xp} tapasztalat fejenként`,
  };

  function buildControls(t) {
    const isDm = t.dmId === me.id;
    const dice = (label, notation) => h('button', { onclick: () => send({ type: 'roll', notation, label }) }, notation);
    const number = (props) => ({ type: 'number', ...props });
    controls.replaceChildren(...(t.closed ? [h('p', { class: 'muted' }, 'Ez az asztal már bezárt.')] : [
      h('h3', {}, 'Dobás'), h('div', { class: 'row' }, ['d20', 'd4', 'd6', 'd8', 'd10', 'd12', 'd100'].map((n) => dice('', n))),
      h('div', { class: 'grid' },
        form('Dobok', [field('Egyéni dobás', 'notation', { placeholder: '2d6+3', maxLength: 20 }), field('Mire?', 'label', { required: false, maxLength: 60, placeholder: 'támadás' })], (d) => send({ type: 'roll', ...d })),
        form('Elmondom', [field('Szólj hozzá', 'text', { maxLength: 500 })], async (d, f) => { if (await send({ type: 'say', ...d })) f.reset(); })),
      ...(isDm ? [
        h('h3', {}, 'Kalandmester'),
        h('div', { class: 'row' }, h('button', { class: 'main', onclick: () => send({ type: 'rollInitiative' }) }, 'Kezdeményezés'),
          h('button', { onclick: () => send({ type: 'nextTurn' }) }, 'Következő')),
        h('h3', {}, 'Szörny hozzáadása'),
        form('Megjelenik', [h('div', { class: 'fields' }, field('Név', 'name', { maxLength: 40 }), field('Életerő', 'hp', number({ min: 1, max: 999, value: 7 })), field('Védettség', 'armorClass', number({ min: 1, max: 30, value: 13 })))],
          async (d, f) => { if (await send({ type: 'addMonster', name: d.name, hp: +d.hp, armorClass: +d.armorClass })) f.reset(); }),
        h('h3', {}, 'Játék vége'),
        form('Bezárom és jutalmazok', [field('Tapasztalat fejenként', 'xp', number({ min: 0, max: 50000, value: 300 }))], (d) => send({ type: 'close', xp: +d.xp })),
      ] : [])]));
  }

  async function update() {
    const t = await api('GET', `/tables/${id}?after=${seq}`);
    const fresh = t.events.filter((e) => e.seq > seq); // two updates may overlap
    if (built && !fresh.length) return;
    seq = Math.max(seq, t.seq);
    title.textContent = t.title;
    round.textContent = t.round ? `${t.round}. kör, soron: ${t.combatants[t.turn].name}` : 'Nincs harc';
    if (!built || t.closed) buildControls(t);
    built = true;
    const isDm = t.dmId === me.id && !t.closed;
    fighters.replaceChildren(...t.combatants.map((c, i) => {
      const amount = h('input', { type: 'number', min: 1, max: 999, value: 5, 'aria-label': 'Mennyiség' });
      amount.style.width = '4.5rem';
      const change = (sign) => () => send({ type: 'changeHp', id: c.id, delta: sign * Math.trunc(+amount.value) });
      return h('li', { class: `fighter ${t.round && i === t.turn ? 'active' : ''} ${c.hp === 0 ? 'down' : ''}` },
        h('div', { class: 'row between' }, h('b', {}, c.name), h('span', { class: 'muted' }, `${c.hp}/${c.maxHp} ÉP, védettség ${c.armorClass}${c.initiative !== undefined ? `, kezd. ${c.initiative}` : ''}`)),
        h('progress', { max: c.maxHp, value: c.hp }),
        isDm && h('div', { class: 'row' }, amount, h('button', { class: 'small', onclick: change(-1) }, 'Sebzés'), h('button', { class: 'small', onclick: change(1) }, 'Gyógyítás')));
    }));
    log.append(...fresh.map((e) => h('li', {}, h('time', {}, time(e.at)), story[e.event.type](e.event, t))));
    logBox.scrollTop = logBox.scrollHeight;
  }

  main.replaceChildren(title, round, h('div', { class: 'split' },
    h('div', {}, h('section', { class: 'card' }, h('h2', {}, 'Történet'), logBox), controls),
    h('section', { class: 'card' }, h('h2', {}, 'Résztvevők'), fighters)));
  await poll(1500, update);
}

/* ---------- Hősök csarnoka ---------- */

async function hall() {
  const rows = await api('GET', '/heroes');
  main.replaceChildren(h('h1', {}, 'Hősök csarnoka'), h('div', { class: 'card scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Hős', 'Kaszt', 'Játékos'].map((t) => h('th', {}, t)), ['Szint', 'Tapasztalat'].map((t) => h('th', { class: 'num' }, t)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, r.name), h('td', {}, `${r.race} ${r.class}`), h('td', {}, r.player ?? '…'),
      h('td', { class: 'num' }, r.level), h('td', { class: 'num' }, r.xp)))))));
}

/* ---------- Útvonalak ---------- */

/** Runs `work` now and then repeatedly until the user leaves the page. */
async function poll(interval, work) {
  const mine = generation;
  await work();
  if (mine !== generation) return;
  let busy = false;
  refresh = setInterval(async () => {
    if (busy || document.hidden) return;
    busy = true;
    await work().catch(() => {}); // a missed refresh is not worth a message
    busy = false;
  }, interval);
}

const PAGES = { board: ['Játékalkalmak', board], heroes: ['Karaktereim', heroes], master: ['Kalandmester', master], hall: ['Hősök csarnoka', hall] };

async function route() {
  clearInterval(refresh);
  const mine = ++generation;
  const [page, id] = (location.hash.slice(1) || 'board').split('/');
  document.querySelector('#nav').replaceChildren(...(me ? Object.entries(PAGES).map(([key, [name]]) =>
    h('a', { href: `#${key}`, 'aria-current': key === page && 'page' }, name)) : []));
  document.querySelector('#account').replaceChildren(...(me ? [me.name, h('button', { class: 'small', onclick: logout }, 'Kilépés')] : []));
  if (!me) return welcome();
  const show = { table, timeline }[page] ?? PAGES[page]?.[1] ?? board;
  try {
    await show(id);
  } catch (e) {
    if (mine === generation && me) main.replaceChildren(h('h1', {}, 'Nem sikerült betölteni'), h('p', {}, e.message), h('button', { onclick: route }, 'Újra'));
  }
}

addEventListener('hashchange', route);
route();
