const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const load = (file, modules) => {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, { exports, require: name => { assert.ok(modules[name], name); return modules[name]; },
    console: { info() {}, log() {}, error() {} }, setTimeout, clearTimeout });
  return exports;
};
const policy = load('services/TrustedContactLimit.ts', {});
const row = (n, priority = n) => ({ id: 'r' + n, name: 'Contact ' + n, phone: '+3912345670' + n,
  phone_e164: '+3912345670' + n, priority, preferred_channel: 'sms', linked_profile_id: null });
const local = r => ({ id: 'remote:' + r.id, remoteId: r.id, name: r.name, phone: r.phone,
  phoneE164: r.phone_e164, priority: r.priority, preferredChannel: 'sms', hasApp: false, isLegacyLocal: false });
function serviceFixture(count = 0) {
  let rows = Array.from({ length: count }, (_, i) => row(i + 1)), cache = rows.map(local), actor = 'A';
  const calls = { create: 0, update: 0, remove: 0, send: 0, accept: 0, reject: 0 };
  let failList = false, changeOnList = false;
  const modules = {
    '@/services/PhoneIdentity': load('services/PhoneIdentity.ts', {}),
    '@/services/TrustedContactLimit': policy,
    '@/backend/auth/AuthService': { AuthService: { getSession: async () => ({ user: { id: actor } }) } },
    '@/storage/ContactsStorage': { ContactsStorage: { getContacts: async () => cache,
      saveContacts: async (_id, next) => { cache = next; } } },
    '@/backend/repositories/TrustedContactsRepository': { TrustedContactsRepository: {
      listOwn: async () => { if (failList) throw new Error('offline'); if (changeOnList) actor = 'B'; return rows; },
      create: async input => { calls.create++; const next = { ...input, id: 'new' }; rows = [...rows, next]; return next; },
      update: async (id, changes) => { calls.update++; rows = rows.map(r => r.id === id ? { ...r, ...changes } : r); },
      remove: async id => { calls.remove++; rows = rows.filter(r => r.id !== id); },
    } },
    '@/backend/repositories/TrustedLinksRepository': { TrustedLinksRepository: {
      createRequest: async () => { calls.send++; },
      respond: async (_id, accept) => { if (accept) { calls.accept++; rows.push({ ...row(8), linked_profile_id: 'B' }); } else calls.reject++; },
      cancel: async () => {},
    } },
  };
  const links = load('services/TrustedLinksService.ts', modules).TrustedLinksService;
  modules['@/services/TrustedLinksService'] = { TrustedLinksService: links };
  const contacts = load('services/ContactsService.ts', modules).ContactsService;
  return { contacts, links, calls, modules, get rows() { return rows; }, get cache() { return cache; },
    setRows(value) { rows = value; }, addLegacy() { cache.push({ id: 'legacy', name: 'Legacy', phone: '+39888888888', isLegacyLocal: true }); },
    failList() { failList = true; }, changeOnList() { changeOnList = true; } };
}
const input = { name: 'New', phone: '+39999999999' };
const tests = [
  ['third contact succeeds; fourth add is stopped before remote create', async () => {
    const f = serviceFixture(2);
    assert.equal((await f.contacts.add(input)).length, 3);
    await assert.rejects(f.contacts.add({ name: 'Fourth', phone: '+39777777777' }), error => error.name === 'TrustedContactLimitError');
    assert.equal(f.calls.create, 1); assert.equal(f.rows.length, 3);
  }],
  ['a free priority is reused after removal and existing contacts remain editable', async () => {
    const f = serviceFixture(3);
    await f.contacts.update('remote:r1', { name: 'Edited', phone: f.rows[0].phone });
    assert.equal(f.calls.update, 1);
    await f.contacts.remove('remote:r1');
    await f.contacts.add(input);
    assert.equal(f.rows.length, 3); assert.equal(f.rows.at(-1).priority, 1);
  }],
  ['legacy import cannot bypass the limit or discard its local source', async () => {
    const f = serviceFixture(3); f.addLegacy();
    await assert.rejects(f.contacts.importLegacy('legacy'), error => error.name === 'TrustedContactLimitError');
    assert.equal(f.calls.create, 0); assert.ok(f.cache.some(c => c.id === 'legacy'));
  }],
  ['sending and accepting links check capacity; rejecting remains available', async () => {
    const f = serviceFixture(3);
    await assert.rejects(f.links.sendRequest('SML-12345678'), error => error.name === 'TrustedContactLimitError');
    await assert.rejects(f.links.respond('request', true), error => error.name === 'TrustedContactLimitError');
    await f.links.respond('request', false);
    assert.equal(f.calls.send, 0); assert.equal(f.calls.accept, 0); assert.equal(f.calls.reject, 1);
    const g = serviceFixture(2); await g.links.sendRequest('SML-12345678'); await g.links.respond('request', true);
    assert.equal(g.calls.send, 1); assert.equal(g.calls.accept, 1); assert.equal(g.rows.length, 3);
  }],
  ['existing contacts over the limit are retained and can be edited/removed', async () => {
    const f = serviceFixture(4);
    await assert.rejects(f.contacts.add(input), error => error.name === 'TrustedContactLimitError');
    assert.equal(f.rows.length, 4);
    await f.contacts.update('remote:r1', { name: 'Edited', phone: f.rows[0].phone });
    assert.equal(f.rows.length, 4); await f.contacts.remove('remote:r4'); assert.equal(f.rows.length, 3);
  }],
  ['fresh remote capacity overrides a stale local list', async () => {
    const f = serviceFixture(2);
    f.modules['@/services/TrustedLinksService'].TrustedLinksService = { syncLocalContacts: async () => [local(row(1)), local(row(2))] };
    f.setRows([row(1), row(2), row(3)]);
    await assert.rejects(f.contacts.add(input), error => error.name === 'TrustedContactLimitError');
    assert.equal(f.calls.create, 0);
  }],
  ['unavailable remote count does not permit a new contact', async () => {
    const f = serviceFixture(2); f.failList();
    await assert.rejects(f.contacts.add(input)); await assert.rejects(f.links.sendRequest('SML-12345678'));
    assert.equal(f.calls.create, 0); assert.equal(f.calls.send, 0);
  }],
  ['account change during the final count blocks creation', async () => {
    const f = serviceFixture(2); f.changeOnList();
    await assert.rejects(f.contacts.add(input), /Sessione cambiata/);
    assert.equal(f.calls.create, 0);
  }],
];

function screenFixture(count, os = 'android', offline = false) {
  const states = [], refs = [], effects = [], alerts = [];
  let si = 0, ri = 0, mounted = false, focus, contacts = Array.from({ length: count }, (_, i) => local(row(i + 1)));
  const calls = { add: 0, update: 0, remove: 0 };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    '@/services/TrustedContactLimit': policy,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: { useCallback: f => f, useRef: initial => { const i = ri++; return refs[i] ?? (refs[i] = { current: initial }); },
      useState: initial => { const i = si++; if (!(i in states)) states[i] = initial; return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value; }]; },
      useEffect: f => { if (!mounted) effects.push(f); } },
    'expo-router': { useLocalSearchParams: () => ({}), useFocusEffect: f => { focus = f; } },
    '@/backend/auth/AuthProvider': { useAuth: () => ({ session: { user: { id: 'A' } }, isInitializing: false, isOffline: offline }) },
    'react-native': { Alert: { alert: (...args) => alerts.push(args) }, AppState: { addEventListener: () => ({ remove() {} }) },
      Linking: {}, Platform: { OS: os }, KeyboardAvoidingView: 'container', Pressable: 'button', StyleSheet: { create: x => x }, Switch: 'switch', Text: 'text', View: 'view' },
    'react-native-qrcode-svg': { default: 'qr' }, '@/components/ContactPickerButton': { ContactPickerButton: 'picker' },
    '@/components/KeyboardSafeForm': { KeyboardSafeScrollView: 'scroll', KeyboardSafeTextInput: 'input' },
    '@/services/TrustedContactLink': { parseTrustedContactToken: () => null, trustedContactUrl: () => null },
    '@/services/ContactsService': { ContactsService: { listCached: async () => contacts,
      add: async () => { calls.add++; contacts = [...contacts, local(row(9))]; return contacts; },
      update: async () => { calls.update++; return contacts; },
      remove: async id => { calls.remove++; contacts = contacts.filter(c => c.id !== id); return contacts; } } },
    '@/services/TrustedLinksService': { TrustedLinksService: { loadOverview: async () => ({ contacts, legacyContacts: [{ id: 'legacy', name: 'Old' }], publicCode: 'SML-12345678', requests: [{ request_id: 'pending', display_name: 'Someone', direction: 'received', request_status: 'pending' }] }) } },
    '@/services/SOSAutomaticSmsService': { SOSAutomaticSmsService: { isSupported: () => false, getAuthorizationState: async () => ({ verified: true, problem: null, supported: false }) },
      smsAuthorizationMessage: () => '', smsPermissionHelp: () => '', smsDiagnosticSummary: () => '', smsDeviceMessage: () => '' },
  };
  const component = load('screens/TrustedContactsScreen.tsx', modules).TrustedContactsScreen;
  const render = () => { si = 0; ri = 0; const result = component(); mounted = true; return result; };
  const text = node => typeof node === 'string' || typeof node === 'number' ? String(node)
    : Array.isArray(node) ? node.map(text).join('') : node ? text(node.props?.children) : '';
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node)
    ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
  const button = (tree, label) => nodes(tree).find(n => n.type === 'button' && text(n) === label);
  const initial = render(); effects.forEach(f => f()); focus();
  return { initial, render, text, nodes, button, calls, alerts,
    ready: async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); return render(); } };
}
tests.push(['screen shows capacity, blocks additions, allows edit/delete and reopens a slot', async () => {
  for (const os of ['android', 'ios']) {
    const f = screenFixture(3, os);
    assert.equal(f.button(f.initial, 'Aggiungi contatto').props.disabled, true);
    let tree = await f.ready();
    assert.ok(f.text(tree).includes('Contatti fidati · 3/3'));
    assert.ok(f.text(tree).includes('Hai aggiunto tutti e 3 i contatti fidati disponibili.'));
    for (const name of ['Aggiungi contatto', 'Invia richiesta', 'Accetta', 'Importa']) assert.equal(f.button(tree, name).props.disabled, true);
    assert.equal(f.button(tree, 'Rifiuta').props.disabled, false);
    await f.button(tree, 'Aggiungi contatto').props.onPress(); assert.equal(f.calls.add, 0);
    f.button(tree, 'Modifica').props.onPress(); tree = f.render();
    assert.equal(f.button(tree, 'Salva modifiche').props.disabled, false);
    assert.equal(f.nodes(tree).find(n => n.type === 'picker').props.disabled, false);
    await f.button(tree, 'Salva modifiche').props.onPress(); assert.equal(f.calls.update, 1);
    tree = f.render(); f.button(tree, 'Elimina').props.onPress();
    await f.alerts.at(-1)[2].find(b => b.text === 'Elimina').onPress(); tree = f.render();
    assert.equal(f.calls.remove, 1); assert.ok(f.text(tree).includes('Contatti fidati · 2/3'));
    assert.equal(f.button(tree, 'Aggiungi contatto').props.disabled, false);
  }
}]);
tests.push(['screen counts 0/1/2, preserves over-limit lists and explains offline mode', async () => {
  for (const count of [0, 1, 2, 4]) {
    const f = screenFixture(count); const tree = await f.ready();
    assert.ok(f.text(tree).includes(`Contatti fidati · ${count}/3`));
    assert.equal(f.button(tree, 'Aggiungi contatto').props.disabled, count >= 3);
    if (count === 4) assert.equal(f.nodes(tree).filter(n => n.type === 'button' && f.text(n) === 'Modifica').length, 4);
  }
  const f = screenFixture(2, 'android', true); const tree = await f.ready();
  assert.equal(f.button(tree, 'Aggiungi contatto').props.disabled, true);
  assert.ok(f.text(tree).includes('Collegati per aggiungere una persona.'));
}]);
(async () => {
  for (const [name, run] of tests) { await run(); console.log('PASS ' + name); }
  console.log('Actual TypeScript and screen handlers with mocks; no device UI or backend operations.');
})().catch(error => { console.error(error); process.exitCode = 1; });
