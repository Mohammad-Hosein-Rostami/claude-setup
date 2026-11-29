// Tests for redact() of home/tools/agent-tree/lib/redact.mjs (ADR 0036), through events.mjs, the callers' interface: private key
// blocks masked as spans, the token rows, Bearer/Basic and `Authorization: token`, JSON fields, NAME=value, prose and public keys
// kept, redact(redact(x)) === redact(x), and linear time on hostile 256K inputs. Pure text in, text out: every key body and token
// below is fake, and nothing reads the disk, the environment or the network.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { describe, test } from 'node:test';
import { redact } from '../home/tools/agent-tree/lib/events.mjs';

const REDACTED = '<redacted>';
const KEY_BODY = 'MIIEowIBAAKCAQEAsecretbodyQWERTY';
const SECRET_CORE = 'secretbody';
const FAKE_GITHUB_BODY = 'FAKEFAKEFAKEFAKEFAKE'; // 20 characters, the shortest GitHub body the row matches
const FAKE_JWT = 'eyJhbGciOi.J9abc-123';
const HOSTILE_SIZE = 256 * 1024;
const TIME_LIMIT_MS = 500; // generous: the design measures 1-6 ms, a slow CI machine must not flake

/**
 * One masked case: `secrets` must be gone from the output, `kept` must still be there (so "mask everything" cannot pass).
 * `exact`, when set, is the whole expected output.
 */
const maskedCase = (name, input, secrets, kept = [], exact = undefined) => ({ name, input, secrets, kept, exact });

// The marker lines are built, never written whole: a scanner for secrets flags a whole fake key block in the source.
const begin = (kind) => `-----BEGIN ${kind}-----`;
const end = (kind) => `-----END ${kind}-----`;

const pem = (headers, newline) => `${begin('RSA PRIVATE KEY')}${newline}Proc-Type: 4,ENCRYPTED${newline}${headers}`
  + `DEK-Info: AES-128-CBC,0123456789ABCDEF${newline}${newline}${KEY_BODY}${newline}${end('RSA PRIVATE KEY')}`;
const HEADED_ESCAPED = `Proc-Type: 4,ENCRYPTED\\nDEK-Info: AES-128-CBC,0123456789ABCDEF\\n\\n${KEY_BODY}`;

const KEY_BLOCK_CASES = [
  maskedCase('a block with an END line is one span, text around it kept',
    `before\n${begin('PRIVATE KEY')}\n${KEY_BODY}\n${end('PRIVATE KEY')}\nafter`,
    [SECRET_CORE, 'BEGIN PRIVATE', 'END PRIVATE'], ['before', 'after'], `before\n${REDACTED}\nafter`),
  maskedCase('a block with escaped \\n in JSON text, END line included',
    `{"k":"${begin('PRIVATE KEY')}\\n${KEY_BODY}\\n${end('PRIVATE KEY')}\\n"}`,
    [SECRET_CORE, 'END PRIVATE'], ['{"k":"']),
  maskedCase('an unterminated escaped block with a ":" in its body is masked to the closing quote',
    `{"k":"${begin('PRIVATE KEY')}\\nABC${KEY_BODY}:DEFhiddenrest"}`,
    [SECRET_CORE, 'DEFhiddenrest'], [], `{"k":"${REDACTED}"}`),
  maskedCase('an unterminated escaped block is masked to the quote and the rest of the JSON is kept',
    `{"k":"${begin('PRIVATE KEY')}\\n${KEY_BODY}\\nMORE${KEY_BODY}","n":1}`,
    [SECRET_CORE], ['"n":1'], `{"k":"${REDACTED}","n":1}`),
  maskedCase('an unterminated block with real newlines is masked to the end of the text',
    `x ${begin('PRIVATE KEY')}\n${KEY_BODY}\n${KEY_BODY}`,
    [SECRET_CORE], ['x '], `x ${REDACTED}`),
  maskedCase('\\u000A escapes instead of \\n',
    `{"k":"${begin('PRIVATE KEY')}\\u000A${KEY_BODY}\\u000A${end('PRIVATE KEY')}"}`,
    [SECRET_CORE, 'END PRIVATE']),
  maskedCase('\\r\\n and \\/ escapes',
    `{"k":"${begin('PRIVATE KEY')}\\r\\n${KEY_BODY}\\/x\\r\\n${end('PRIVATE KEY')}\\r\\n"}`,
    [SECRET_CORE, 'END PRIVATE']),
  maskedCase('an encrypted PEM with Proc-Type and DEK-Info headers, real newlines',
    pem('', '\n'), [SECRET_CORE, 'ENCRYPTED', 'DEK-Info']),
  maskedCase('an encrypted PEM with Proc-Type and DEK-Info headers, escaped \\n in JSON text',
    `{"k":"${begin('RSA PRIVATE KEY')}\\n${HEADED_ESCAPED}\\n${end('RSA PRIVATE KEY')}"}`,
    [SECRET_CORE, 'ENCRYPTED']),
  maskedCase('an encrypted PEM quoted twice (\\\\n)',
    `{"k":"${begin('RSA PRIVATE KEY')}\\\\nProc-Type: 4,ENCRYPTED\\\\nDEK-Info: AES-128-CBC,0123456789ABCDEF\\\\n\\\\n${KEY_BODY}\\\\n`
    + `${end('RSA PRIVATE KEY')}"}`,
    [SECRET_CORE, 'ENCRYPTED', 'END RSA']),
  maskedCase('an encrypted PEM with real CRLF, text after it kept',
    `${begin('RSA PRIVATE KEY')}\r\nProc-Type: 4,ENCRYPTED\r\nDEK-Info: AES-128-CBC,0123456789ABCDEF\r\n\r\n${KEY_BODY}\r\n`
    + `${end('RSA PRIVATE KEY')}\r\nafter`,
    [SECRET_CORE, 'DEK-Info'], ['after']),
  maskedCase('an encrypted PEM without END line is masked to the quote',
    `{"k":"${begin('RSA PRIVATE KEY')}\\n${HEADED_ESCAPED}","z":2}`,
    [SECRET_CORE], ['"z":2']),
  maskedCase('a PKCS#8 encrypted block (no header lines)',
    `{"k":"${begin('ENCRYPTED PRIVATE KEY')}\\n${KEY_BODY}\\n${end('ENCRYPTED PRIVATE KEY')}"}`,
    [SECRET_CORE]),
  maskedCase('a header line with a quoted value',
    pem('Comment: "backup"\n', '\n'), [SECRET_CORE]),
  maskedCase('a header line with a quoted value, as JSON text (\\" and \\n)',
    `{"k":"${pem('Comment: \\"backup\\"\\n', '\\n')}"}`, [SECRET_CORE]),
  maskedCase('a header line with a 42-character name',
    pem(`X-${'a'.repeat(40)}: v\n`, '\n'), [SECRET_CORE]),
  maskedCase('an indented continuation header line with a comma',
    pem('Comment: kept\n  for ops, archived\n', '\n'), [SECRET_CORE]),
  maskedCase('a PGP private key block',
    `${begin('PGP PRIVATE KEY BLOCK')}\nlQOYBF secretbody\n${end('PGP PRIVATE KEY BLOCK')}\nafter`,
    [SECRET_CORE, 'PGP PRIVATE'], ['after']),
  maskedCase('a one-line block with spaces instead of newlines, text after kept',
    `K=${begin('PRIVATE KEY')} MIIEsecretbody ${end('PRIVATE KEY')} tail`,
    [SECRET_CORE, 'END PRIVATE'], ['tail']),
  maskedCase('two blocks, the text between them kept',
    `${begin('EC PRIVATE KEY')}\nAAsecretbody\n${end('EC PRIVATE KEY')}\nmiddle\n`
    + `${begin('OPENSSH PRIVATE KEY')}\nBBsecretbody\n${end('OPENSSH PRIVATE KEY')}`,
    [SECRET_CORE], ['middle'], `${REDACTED}\nmiddle\n${REDACTED}`),
  // The over-masking default of ADR 0036 (decision 4): with no END line the span runs to the end of the text, so the
  // words after the BEGIN line go too.
  maskedCase('a BEGIN line with no END line masks the words after it (over-masking on purpose)',
    `${begin('PRIVATE KEY')} note: keep me!`, ['keep me'], [], REDACTED),
];

const TOKEN_ROW_CASES = [
  maskedCase('an sk-ant key', 'key sk-ant-api03-FAKEFAKE_fake-body here',
    ['FAKEFAKE'], ['key ', ' here'], `key ${REDACTED} here`),
  maskedCase('a GitHub ghp_ token', `use ghp_${FAKE_GITHUB_BODY} now`,
    [FAKE_GITHUB_BODY], ['use ', ' now'], `use ${REDACTED} now`),
  maskedCase('a GitHub fine-grained github_pat_ token', `use github_pat_${FAKE_GITHUB_BODY}_FAKE now`,
    [FAKE_GITHUB_BODY], ['use ', ' now']),
  maskedCase('TOKEN=ghp_<20>_tail masks the tail after the "_" too', `TOKEN=ghp_${FAKE_GITHUB_BODY}_tailpart next`,
    [FAKE_GITHUB_BODY, 'tailpart'], ['next'], `TOKEN=${REDACTED} next`),
  maskedCase('an AWS access key id (AKIA)', 'id AKIAFAKEFAKEFAKE1234 ok',
    ['AKIAFAKE'], ['id ', ' ok'], `id ${REDACTED} ok`),
  maskedCase('an AWS temporary key id (ASIA)', 'id ASIAFAKEFAKEFAKE1234 ok',
    ['ASIAFAKE'], ['id ', ' ok'], `id ${REDACTED} ok`),
  maskedCase('a Slack token', 'hook xoxb-1234567890-FAKEFAKEFAKE done',
    ['xoxb-1234567890'], ['hook ', ' done'], `hook ${REDACTED} done`),
];

const AUTH_CASES = [
  maskedCase('an Authorization: Bearer header', `curl -H "Authorization: Bearer ${FAKE_JWT}"`,
    ['eyJhbGciOi'], ['curl -H "Authorization: Bearer '], `curl -H "Authorization: Bearer ${REDACTED}"`),
  maskedCase('an Authorization: Basic header', 'Authorization: Basic dXNlcjpwYXNzd29yZA==',
    ['dXNlcjpw'], ['Authorization: Basic'], `Authorization: Basic ${REDACTED}`),
  maskedCase('GitHub Authorization: token header with a "_" in the token', `Authorization: token ghp_${FAKE_GITHUB_BODY}_tail next`,
    [FAKE_GITHUB_BODY, '_tail'], ['next'], `Authorization: token ${REDACTED} next`),
];

const JSON_FIELD_CASES = [
  maskedCase('a JSON "password" field, a neighbour field kept', '{"password": "hunter2xyz", "user": "bob"}',
    ['hunter2'], ['"user": "bob"'], `{"password": "${REDACTED}", "user": "bob"}`),
  maskedCase('a JSON field escaped once', '{\\"client_secret\\":\\"s3cr3tvalue\\",\\"n\\":1}',
    ['s3cr3t'], ['\\"n\\":1']),
  maskedCase('a JSON field escaped twice', '{\\\\"client_secret\\\\":\\\\"s3cr3tvalue\\\\"}', ['s3cr3t']),
  maskedCase('a JSON field named x-api-key', '{"x-api-key": "fakeheadervalue", "ok": true}',
    ['fakeheadervalue'], ['"ok": true']),
  maskedCase('a JSON field named Authorization', '{"Authorization": "Zm9vYmFyZmFrZQ", "ok": true}',
    ['Zm9vYmFy'], ['"ok": true']),
];

const NAME_VALUE_CASES = [
  maskedCase('a quoted capital NAME=value keeps the text after it', 'TOKEN="x", next',
    ['"x"'], ['next'], `TOKEN=${REDACTED}, next`),
  maskedCase('a capital NAME=value', 'API_KEY=fakefakefake run', ['fakefake'], ['run'], `API_KEY=${REDACTED} run`),
  maskedCase('a lower-case api_key=', 'api_key=fakefakefake', ['fakefake'], ['api_key='], `api_key=${REDACTED}`),
  maskedCase('a mixed-case Api_Key=', 'Api_Key=fakefakefake', ['fakefake'], ['Api_Key=']),
  maskedCase('a single-quoted value with a space keeps the word after it', "api_key='q w' z", ['q w'], ['z'], `api_key=${REDACTED} z`),
  maskedCase('a lower-case password=', 'password=fakepass99 and more', ['fakepass99'], ['and more']),
];

const MASKED_CASES = [...KEY_BLOCK_CASES, ...TOKEN_ROW_CASES, ...AUTH_CASES, ...JSON_FIELD_CASES, ...NAME_VALUE_CASES];

function defineMaskedTests(cases) {
  for (const { name, input, secrets, kept, exact } of cases) {
    test(name, () => {
      const out = redact(input);
      for (const secret of secrets) assert.ok(!out.includes(secret), `"${secret}" is still in ${JSON.stringify(out)}`);
      for (const word of kept) assert.ok(out.includes(word), `"${word}" is gone from ${JSON.stringify(out)}`);
      if (exact !== undefined) assert.equal(out, exact);
    });
  }
}

describe('private key blocks', () => defineMaskedTests(KEY_BLOCK_CASES));
describe('token rows', () => defineMaskedTests(TOKEN_ROW_CASES));
describe('Bearer, Basic and Authorization: token', () => defineMaskedTests(AUTH_CASES));
describe('JSON fields', () => defineMaskedTests(JSON_FIELD_CASES));
describe('NAME=value', () => defineMaskedTests(NAME_VALUE_CASES));

describe('header lines', () => {
  // ADR 0036 (Consequences, leaks left): a plain `name: value` header line is not read, because prose such as `tokens: 12k` would
  // be masked. The test states the wanted result, so it reports as todo until the leak is closed.
  test('an x-api-key header line has its value masked', { todo: 'ADR 0036: name: value header lines are not read' }, () => {
    const out = redact('x-api-key: fakeheadervalue');
    assert.ok(!out.includes('fakeheadervalue'), `the value is still in ${JSON.stringify(out)}`);
  });
});

describe('text kept as it is', () => {
  const KEPT = [
    ['a text with no key', 'keep this line\nno key here: value'],
    ['prose with bearer and basic', 'the bearer of bad news and basic support'],
    ['sortKey= and apiKeySource= (names that hold no secret)', 'sortKey=x and apiKeySource="none"'],
    ['a JSON apiKeySource field', '{"apiKeySource": "none"}'],
    ['prose about tokens', 'used 12k tokens today; token use is fine'],
    ['a public key block', `${begin('PUBLIC KEY')}\nMIIBpublic\n${end('PUBLIC KEY')}`],
    ['a certificate block', `${begin('CERTIFICATE')}\nMIIBcertbody\n${end('CERTIFICATE')}`],
  ];
  for (const [name, text] of KEPT) test(name, () => assert.equal(redact(text), text));
});

describe('idempotence: redact(redact(x)) === redact(x)', () => {
  const EXTRA_INPUTS = [
    ['Bearer with a trailing word', 'Bearer abc.def-123 x'],
    ['a JSON password of one character', '{"password": "a"}'],
    ['an unterminated key block', `${begin('PRIVATE KEY')}\nA`],
    ['an unterminated key block in quotes', `x "${begin('PRIVATE KEY')}\\nA" y`],
  ];
  const inputs = [...MASKED_CASES.map(({ name, input }) => [name, input]), ...EXTRA_INPUTS];
  for (const [name, input] of inputs) {
    test(name, () => {
      const once = redact(input);
      assert.equal(redact(once), once);
    });
  }
});

describe('time on hostile 256K inputs', () => {
  const hostile = [
    ['10k BEGIN lines with a quote each and no END', `${begin('PRIVATE KEY')}x"`.repeat(9000)],
    ['256K backslashes', `${'\\'.repeat(HOSTILE_SIZE)}x`],
    ['"token" repeated with no "="', 'token'.repeat(HOSTILE_SIZE / 5)],
    ['"token-" repeated 43690 times', 'token-'.repeat(43690)],
    ['Bearer and 256K token characters with no digit', `Bearer ${'a'.repeat(HOSTILE_SIZE)}`],
    ['many Bearer words', 'Bearer aaaaaaaa '.repeat(HOSTILE_SIZE / 16)],
    ['4.5k BEGIN and END pairs', `${begin('PRIVATE KEY')}\nA\n${end('PRIVATE KEY')}\n`.repeat(4500)],
    ['"password repeated with no closing quote', '"password'.repeat(HOSTILE_SIZE / 9)],
    ['typical 256K prose', 'The agent reported: done, lane landed at abc123. '.repeat(HOSTILE_SIZE / 50)],
    ['BEGIN and 200k escaped newlines', `${begin('PRIVATE KEY')}${'\\n'.repeat(200000)}!`],
    ['20k BEGIN lines each with a header-like line', `${begin('PRIVATE KEY')}\\nA${'b'.repeat(40)}x`.repeat(20000)],
    ['BEGIN and 50k header-like lines', `${begin('PRIVATE KEY')}${'\\nAbc-def'.repeat(50000)}"`],
    ['BEGIN and 200k mixed spaces and newlines', `${begin('PRIVATE KEY')}${' \\n\\r'.repeat(70000)}${'A'.repeat(40)}!`],
  ];
  for (const [name, input] of hostile) {
    test(`${name} is redacted in under ${TIME_LIMIT_MS} ms`, () => {
      const start = performance.now();
      redact(input);
      const elapsed = performance.now() - start;
      assert.ok(elapsed < TIME_LIMIT_MS, `took ${elapsed.toFixed(1)} ms on ${input.length} characters`);
    });
  }
});

describe('the module redact.mjs', () => {
  test('exports SECRET_SHAPES as rows of [RegExp, string] and the same redact as events.mjs', async () => {
    const module = await import('../home/tools/agent-tree/lib/redact.mjs');
    assert.ok(Array.isArray(module.SECRET_SHAPES) && module.SECRET_SHAPES.length > 0);
    for (const [shape, replacement] of module.SECRET_SHAPES) {
      assert.ok(shape instanceof RegExp, `${shape} is not a RegExp`);
      assert.equal(typeof replacement, 'string');
    }
    assert.equal(module.redact, redact);
  });
});
