// Offline structural validation only; NOT a PostgreSQL compiler or remote test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = 'scripts/test-watchdog-v2-reversible-development.sql';
const source = fs.readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const migration = fs.readFileSync('supabase/migrations/20261009123000_watchdog_v2_isolated_runner.sql', 'utf8').replace(/\r\n/g, '\n');

// Split top-level statements without treating PL/pgSQL BEGIN/END, quoted
// semicolons or ON COMMIT DROP as transaction commands.
function statements(sql) {
  const result = [];
  let buffer = '';
  for (let i = 0; i < sql.length;) {
    if (sql.startsWith('--', i)) {
      const end = sql.indexOf('\n', i);
      i = end < 0 ? sql.length : end + 1; buffer += ' '; continue;
    }
    if (sql.startsWith('/*', i)) {
      let depth = 1; i += 2;
      while (i < sql.length && depth) {
        if (sql.startsWith('/*', i)) { depth++; i += 2; }
        else if (sql.startsWith('*/', i)) { depth--; i += 2; }
        else i++;
      }
      assert.equal(depth, 0, 'Unterminated block comment'); buffer += ' '; continue;
    }
    const dollar = sql.slice(i).match(/^\$(?:[A-Za-z_]\w*)?\$/);
    if (dollar) {
      const end = sql.indexOf(dollar[0], i + dollar[0].length);
      assert.notEqual(end, -1, 'Unterminated dollar body');
      buffer += ' BODY '; i = end + dollar[0].length; continue;
    }
    if (sql[i] === "'" || sql[i] === '"') {
      const quote = sql[i++]; let closed = false;
      while (i < sql.length) {
        if (sql[i++] === quote) {
          if (sql[i] === quote) { i++; continue; }
          closed = true; break;
        }
      }
      assert.ok(closed, 'Unterminated quoted value'); buffer += ' VALUE '; continue;
    }
    if (sql[i] === ';') { result.push(buffer.trim()); buffer = ''; i++; }
    else buffer += sql[i++];
  }
  assert.equal(buffer.trim(), '', 'Unterminated final statement');
  return result.filter(Boolean);
}

function validate(sql) {
  const stmts = statements(sql);
  assert.match(stmts[0], /^begin$/i);
  assert.match(stmts.at(-1), /^rollback$/i);
  assert.equal(stmts.filter(s => /^(begin|start transaction)\b/i.test(s)).length, 1);
  assert.equal(stmts.filter(s => /^rollback\b/i.test(s)).length, 1);
  assert.ok(stmts.every(s => !/^(commit|end|prepare transaction|vacuum|notify|copy|call)\b/i.test(s)));
  assert.ok(stmts.every(s => /^(begin|set|create|do|lock|insert|alter|revoke|grant|reset|with|update|delete|select|rollback)\b/i.test(s)),
    'Unexpected top-level statement');
  assert.doesNotMatch(sql, /^\s*\\(?:i|include|connect|gexec)\b/m);
  const match = sql.match(/-- BEGIN EMBEDDED RUNNER DDL\n([\s\S]*?)\n-- END EMBEDDED RUNNER DDL/);
  assert.ok(match, 'DDL boundaries required');
  const expected = migration.replace(/^begin;\s*/, '').replace(/notify pgrst,'reload schema';\s*commit;\s*$/, '').trim();
  assert.equal(match[1].trim(), expected, 'Reviewed migration body must be unchanged');
  const fixture = sql.slice(sql.indexOf('-- END EMBEDDED RUNNER DDL'));
  assert.doesNotMatch(fixture, /<>|if\s+not\s+public\./i, 'NULL-unsafe assertion');
  assert.doesNotMatch(fixture, /(?:perform|select|:=)\s*(?:public\.)?(?:prepare_sos_delivery|http\w*|dblink\w*|net\.)/i);
  assert.match(sql, /insert into phase8b_attestation values\(null,null,false,false,false,false,false\)/);
  for (const flag of ['identity_verified', 'client_gate_off', 'scheduler_off', 'consumer_off', 'host_stopped']) {
    assert.match(sql, new RegExp('p\\.' + flag + ' is distinct from true'));
  }
  assert.match(sql, /p\.project_ref is distinct from 'lwkxufnbjrpsehdkfmgy'/);
  assert.match(sql, /https:\/\/api\.supabase\.com\/v1\/projects\/lwkxufnbjrpsehdkfmgy/);
  assert.match(sql, /to_regclass\('cron.job'\) is null/);
  assert.match(sql, /j\.active and j\.command/);
  assert.match(sql, /pg_catalog\.pg_stat_activity/);
  assert.match(sql, /in access exclusive mode/);
  assert.match(sql, /pg_catalog\.pg_trigger/);
  for (const table of ['safety_watchdog_sessions', 'safety_watchdog_outbox', 'safety_watchdog_deliveries',
    'safety_sos_v2_accounts', 'safety_sos_v2_operations', 'safety_watchdog_v2_resolutions']) {
    assert.match(sql, new RegExp('exists\\(select 1 from public\\.' + table + '\\)'));
  }
  for (const rpc of ['process_next_safety_watchdog_v2','claim_safety_watchdog_outbox_v2',
    'claim_safety_watchdog_delivery_v2','stage_safety_watchdog_deliveries_v2',
    'finish_safety_watchdog_outbox_v2','finish_safety_watchdog_delivery_v2',
    'reconcile_safety_watchdog_deliveries_v2','safety_watchdog_v2_dispatch_action']) {
    assert.match(fixture, new RegExp('public\\.' + rpc + '\\('));
  }
  for (const contract of ['Mismatched provenance owner', 'Unknown retried', 'Legacy rows modified',
    'ABSORBED duplicate dispatch', 'Terminal replay rearmed', 'Stale generation accepted',
    'Stage/replay failed', 'Cross-account dispatch', 'Worker ACL mismatch',
    'Wrong delivery claim', 'Dispatch journal uniqueness', 'UNKNOWN journal result missing',
    'Closure result missing', 'ABSORBED closure result missing', 'Positive outbox finish failed',
    'Bounded retry journal mismatch', 'FAILED outbox retried']) {
    assert.ok(fixture.includes(contract), contract);
  }
  assert.match(fixture, /ev->>'id' is null/);
  assert.match(fixture, /de->>'deliveryId' is null/);
  assert.match(fixture, /w\.operation_id is null/);
  assert.doesNotMatch(fixture, /perform public\.finish_my_sos_v2/, 'Closure result must be checked');
  assert.match(fixture, /for attempt_number in 1\.\.5 loop/);
  assert.match(fixture, /j->>'lifecycle' is distinct from 'terminal'/);
  assert.equal((fixture.match(/u\.email='phase7c-test-[ab]@example\.com'/g) || []).length, 2);
  assert.doesNotMatch(fixture, /delete\s+from\s+public\.sos|truncate|auth\.admin|cron\.schedule/i);
  return stmts.length;
}
const count = validate(source);
assert.throws(() => validate(source.replace(/rollback;\s*$/, 'commit;')), /rollback/i);
assert.throws(() => validate(source.replace(/rollback;\s*$/, 'commit;\nrollback;')));
assert.throws(() => validate(source.replace('p.host_stopped is distinct from true', 'false')));
assert.throws(() => validate(source.replace("j->>'outcome' is distinct from 'created'", "j->>'outcome'<>'created'")));
assert.throws(() => validate(source.replace('reset role;', 'select http_get();\nreset role;')));
assert.throws(() => validate(source.replace('Positive outbox finish failed', 'unchecked finish')));
assert.throws(() => validate(source.replace("j->>'lifecycle' is distinct from 'terminal'", "j->>'lifecycle'<>'terminal'")));
assert.throws(() => statements("select 'unfinished;"));
assert.throws(() => statements('do $$ unfinished;'));
console.log('PASS reversible watchdog package: ' + count + ' top-level statements, one BEGIN/ROLLBACK, identical DDL, fail-closed guards, NULL-safe assertions, mutation tests.');
console.log('PostgreSQL syntax/semantics and actual ROLLBACK still require authorized Development execution; no remote SQL performed.');
