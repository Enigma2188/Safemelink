const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

const routeCode = ts.transpileModule(fs.readFileSync('app/received-emergencies.tsx', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const home = fs.readFileSync('app/(tabs)/index.tsx', 'utf8');
assert.match(home, /<Link href=\{'\/received-emergencies' as Href\} asChild>[\s\S]*?SOS ricevuti/);

const jsx = (type, props, key) => ({ type, props, key });
const nodes = (tree) => {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.props?.children)];
};

async function checkPlatform(platform) {
  let user = 'recipient-A', focused = true, listener, rendering;
  const calls = [];
  const deps = {
    react: {
      useState(initial) { return rendering.state(initial); },
      useEffect(effect, dependencies) { rendering.effect(effect, dependencies); },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    '@react-navigation/native': { useIsFocused: () => focused },
    'expo-router': { Link: 'Link' },
    '@/backend/auth/AuthProvider': { useAuth: () => ({ session: user && { user: { id: user } }, isInitializing: false }) },
    '@/backend/repositories/ReceivedSOSRepository': { ReceivedSOSRepository: {
      listActive: () => new Promise((resolve, reject) => calls.push({ resolve, reject })),
    } },
    'react-native': { Platform: { OS: platform }, AppState: { currentState: 'active',
      addEventListener: (_, fn) => { listener = fn; return { remove() {} }; } },
      StyleSheet: { create: (styles) => styles }, Pressable: 'Pressable', Text: 'Text', ScrollView: 'ScrollView', View: 'View' },
  };
  const exports = {};
  vm.runInNewContext(routeCode, { exports, require: (name) => { assert.ok(deps[name], name); return deps[name]; } });
  function mount(component) {
    const states = [], effects = [];
    let index = 0, e = 0;
    return {
      state(initial) {
        const i = index++;
        if (!(i in states)) states[i] = initial;
        return [states[i], (v) => { states[i] = typeof v === 'function' ? v(states[i]) : v; }];
      },
      effect(fn, args) {
        const i = e++, old = effects[i];
        if (!old || args.some((v, j) => v !== old.args[j])) {
          old?.cleanup?.();
          effects[i] = { args, cleanup: fn() };
        }
      },
      render() { index = e = 0; rendering = this; return nodes(component()); },
      unmount() { effects.forEach((effect) => effect.cleanup?.()); },
    };
  }
  const screen = mount(exports.default);
  const child = () => screen.render().find((node) => typeof node.type === 'function');
  const first = child();
  assert.equal(first.key, user);
  const inbox = mount(first.type);
  const rows = ['aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002']
    .map((id) => ({ sos_id: id, event_time: '2026-12-02T10:00:00Z' }));
  const links = (render) => render.filter((node) => node.type === 'Link');

  inbox.render();
  calls.at(-1).resolve(rows);
  await Promise.resolve();
  assert.deepEqual(links(inbox.render()).map((node) => node.props.href.params.id), rows.map((row) => row.sos_id));
  assert.ok(links(inbox.render()).every((node) => node.props.href.pathname === '/sos/[id]'));

  focused = false; assert.equal(child(), undefined); inbox.unmount();
  focused = true;
  const reopened = mount(child().type);
  reopened.render(); calls.at(-1).resolve([rows[1]]); await Promise.resolve();
  assert.equal(links(reopened.render())[0].props.href.params.id, rows[1].sos_id);
  const refresh = () => reopened.render().find((node) => node.props.onPress).props.onPress();
  refresh(); reopened.render(); calls.at(-1).reject(new Error('offline')); await Promise.resolve();
  assert.equal(links(reopened.render()).length, 0);
  assert.ok(reopened.render().some((node) => node.props.children === 'Riprova'));
  refresh(); reopened.render(); calls.at(-1).resolve([]); await Promise.resolve();
  assert.ok(reopened.render().some((node) => node.props.children === 'Nessun SOS ricevuto attivo.'));

  refresh(); reopened.render(); const oldRequest = calls.at(-1);
  user = 'recipient-B'; assert.equal(child().key, user); reopened.unmount();
  const newInbox = mount(child().type); newInbox.render();
  calls.at(-1).resolve([]); oldRequest.resolve(rows); await Promise.resolve();
  assert.equal(links(newInbox.render()).length, 0);
  listener('background'); assert.equal(child(), undefined); newInbox.unmount();
  listener('active'); assert.ok(child());
  user = null; assert.equal(child(), undefined); screen.unmount();
}
(async () => {
  for (const platform of ['android', 'ios']) await checkPlatform(platform);
  console.log('PASS reopen same received SOS, multiple events, focus, foreground, account isolation, retry and closure');
})().catch((error) => { console.error(error); process.exitCode = 1; });
