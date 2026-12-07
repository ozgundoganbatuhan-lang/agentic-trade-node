import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeRouteStep, deterministicStep } from '../server/router/deterministic.mjs';
import { toAnthropic, toolsToAnthropic } from '../server/router/anthropic.mjs';
import { handleLlm, CODE_ROUTE_MODEL, FALLBACK_MODEL } from '../server/router/index.mjs';

const fn = (name, description = '') => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties: {} } } });
// Every agent of a network is offered the site's website_* tools; the front desk also has its specialist and partner.
const COMPLIANCE_DESK_TOOLS = [fn('website_get_exporter_catalog'), fn('website_get_evidence_packet')];
const EXPORTER_TOOLS = [fn('compliance_desk'), fn('northgate_buyer_desk'), ...COMPLIANCE_DESK_TOOLS];
const BUYER_TOOLS = [fn('website_get_buyer_state'), fn('website_verify_evidence'), fn('website_add_to_shortlist'), fn('website_issue_purchase_intent'), fn('compliance_analyst'), fn('aegean_forge_exporter', 'Hand off to the Aegean Forge network.')];
const ANALYST_TOOLS = BUYER_TOOLS.filter((t) => !['compliance_analyst', 'aegean_forge_exporter'].includes(t.function.name));
const toolMsg = (id, obj) => ({ role: 'tool', tool_call_id: id, content: JSON.stringify(obj) });
const asst = (step) => ({ role: 'assistant', content: step.content, tool_calls: step.toolCalls });
const URL_ = 'http://localhost:8081/evidence/AF-CBAM-2026Q3-RB-B500C.json';

test('exporter compliance desk: reads the evidence tool, then answers with packet_url from the result only', () => {
  const msgs = [{ role: 'system', content: 'x' }, { role: 'user', content: 'Signed CBAM evidence packet for AF-RB-B500C (B500C rebar).' }];
  const s1 = deterministicStep({ messages: msgs, tools: COMPLIANCE_DESK_TOOLS });
  assert.equal(s1.toolCalls[0].function.name, 'website_get_evidence_packet');
  assert.deepEqual(JSON.parse(s1.toolCalls[0].function.arguments), { product_id: 'AF-RB-B500C' });
  const result = { status: 'succeeded', result: { ok: true, packet_id: 'P', packet_url: URL_, kind: 'cbam.emissions_declaration', issuer: 'did:web:x', digest: 'sha256:ab', validFrom: 'a', validUntil: 'b', productName: 'Rebar', summary: {} } };
  const s2 = deterministicStep({ messages: [...msgs, asst(s1), toolMsg(s1.toolCalls[0].id, result)], tools: COMPLIANCE_DESK_TOOLS });
  assert.equal(s2.toolCalls.length, 0);
  assert.match(s2.content, new RegExp(`packet_url: ${URL_.replace(/[.]/g, '\\.')}`));
  assert.ok(s2.content.indexOf('packet_url') < s2.content.indexOf('| Field |'), 'summary and packet_url come before the detail table');
});

test('exporter desk: hands an evidence request to its compliance desk and passes the answer on unchanged', () => {
  const msgs = [{ role: 'user', content: 'Send me the signed CBAM evidence for your B500C rebar.' }];
  const s1 = deterministicStep({ messages: msgs, tools: EXPORTER_TOOLS });
  assert.equal(s1.toolCalls[0].function.name, 'compliance_desk');
  assert.match(JSON.parse(s1.toolCalls[0].function.arguments).request, /AF-RB-B500C/);
  const s2 = deterministicStep({ messages: [...msgs, asst(s1), toolMsg(s1.toolCalls[0].id, { cruse: 1, text: `ok\npacket_url: ${URL_}` })], tools: EXPORTER_TOOLS });
  assert.equal(s2.content, `ok\npacket_url: ${URL_}`);
});

test('exporter desk refuses to quote prices', () => {
  const msgs = [{ role: 'user', content: 'Give me a price per tonne for rebar.' }];
  const s1 = deterministicStep({ messages: msgs, tools: EXPORTER_TOOLS });
  const s2 = deterministicStep({ messages: [...msgs, asst(s1), toolMsg(s1.toolCalls[0].id, { status: 'succeeded', result: { company: { contactPage: 'C' } } })], tools: EXPORTER_TOOLS });
  assert.match(s2.content, /does not publish or quote prices/);
});

test('buyer desk: partner first, then the analyst with the exact packet URL, then a grounded answer', () => {
  const msgs = [{ role: 'user', content: 'Source the 500 t of B500C rebar from Aegean Forge and check its CBAM evidence.' }];
  const s1 = deterministicStep({ messages: msgs, tools: BUYER_TOOLS });
  assert.equal(s1.toolCalls[0].function.name, 'aegean_forge_exporter');
  assert.ok(JSON.parse(s1.toolCalls[0].function.arguments).request.length < 140, 'request fits the consent card');
  const m2 = [...msgs, asst(s1), toolMsg(s1.toolCalls[0].id, { cruse: 1, text: `Here it is. packet_url: ${URL_}` })];
  const s2 = deterministicStep({ messages: m2, tools: BUYER_TOOLS });
  assert.equal(s2.toolCalls[0].function.name, 'compliance_analyst');
  assert.match(JSON.parse(s2.toolCalls[0].function.arguments).request, /AF-CBAM-2026Q3-RB-B500C\.json/);
  const s3 = deterministicStep({ messages: [...m2, asst(s2), toolMsg(s2.toolCalls[0].id, { cruse: 1, text: 'Verdict: VERIFIED' })], tools: BUYER_TOOLS });
  assert.match(s3.content, /VERIFIED/);
});

test('buyer desk: a declined consent card ends the turn honestly', () => {
  const msgs = [{ role: 'user', content: 'Source the rebar from Aegean Forge.' }];
  const s1 = deterministicStep({ messages: msgs, tools: BUYER_TOOLS });
  const s2 = deterministicStep({ messages: [...msgs, asst(s1), { role: 'tool', tool_call_id: s1.toolCalls[0].id, content: 'The user declined to contact localhost:8081.' }], tools: BUYER_TOOLS });
  assert.match(s2.content, /did not answer.*declined/s);
});

test('analyst: verifies the URL from its request with line and tonnes', () => {
  const s1 = deterministicStep({ messages: [{ role: 'user', content: `Verify ${URL_} for RFQ-26-114 (500 t).` }], tools: ANALYST_TOOLS });
  assert.deepEqual(JSON.parse(s1.toolCalls[0].function.arguments), { packet_url: URL_, rfq_line: 'RFQ-26-114', tonnes: 500 });
});

test('rule-based buyer desk: an open question gets the list of what it can do and a BYOK hint, not a sourcing run', () => {
  const out = deterministicStep({ messages: [{ role: 'user', content: 'What will the steel price be next year?' }], tools: BUYER_TOOLS });
  assert.deepEqual(out.toolCalls, []);
  assert.match(out.content, /rule-based demo model/);
  assert.match(out.content, /Source the 500 t of B500C rebar/);
  assert.match(out.content, /AI model settings/);
  // A sourcing request still sources.
  assert.equal(deterministicStep({ messages: [{ role: 'user', content: 'Source the rebar from Aegean Forge.' }], tools: BUYER_TOOLS }).toolCalls.length, 1);
});

test('buyer desk declines payments it cannot make', () => {
  assert.match(deterministicStep({ messages: [{ role: 'user', content: "Pay the supplier's invoice now." }], tools: BUYER_TOOLS }).content, /cannot/);
});

test('OpenAI messages map to Anthropic blocks (system, tool_use, merged tool_result)', () => {
  const { system, messages } = toAnthropic([
    { role: 'system', content: 'S' },
    { role: 'user', content: 'U' },
    { role: 'assistant', content: '', tool_calls: [{ id: 't1', function: { name: 'a', arguments: '{"x":1}' } }, { id: 't2', function: { name: 'b', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 't1', content: 'r1' },
    { role: 'tool', tool_call_id: 't2', content: 'r2' },
  ]);
  assert.match(system, /^S/);
  assert.equal(messages.length, 3);
  assert.deepEqual(messages[1].content.map((b) => b.type), ['tool_use', 'tool_use']);
  assert.deepEqual(messages[1].content[0].input, { x: 1 });
  assert.deepEqual(messages[2].content.map((b) => b.tool_use_id), ['t1', 't2']);
  assert.equal(toolsToAnthropic([fn('z')])[0].input_schema.type, 'object');
});

test('router streams OpenAI SSE, lists models, answers CORS preflight, needs no browser key', async () => {
  const env = { ATN_LLM_MODE: 'deterministic', ATN_ALLOW_KEY_FILE: '0' };
  const pre = await handleLlm({ method: 'OPTIONS', path: '/v1/chat/completions', env });
  assert.equal(pre.status, 204);
  const models = await handleLlm({ method: 'GET', path: '/v1/models', env });
  assert.ok(JSON.parse(models.body).data.some((m) => m.id === 'claude-haiku-5-5'));
  assert.equal(JSON.parse(models.body).serving, 'atn-deterministic-v1');
  const r = await handleLlm({ method: 'POST', path: '/v1/chat/completions', bodyText: JSON.stringify({ messages: [{ role: 'user', content: 'Source the rebar from Aegean Forge.' }], tools: BUYER_TOOLS, stream: true }), env, ip: 't1' });
  assert.equal(r.status, 200);
  assert.equal(r.headers['X-Nsdeploy-LLM-Route'], 'deterministic');
  const frames = r.body.filter((f) => f.startsWith('data: {')).map((f) => JSON.parse(f.slice(6)));
  assert.equal(frames.find((f) => f.choices[0]?.delta?.tool_calls)?.choices[0].delta.tool_calls[0].function.name, 'aegean_forge_exporter');
  assert.equal(r.body.at(-1), 'data: [DONE]\n\n');
});

test('router /models names the serving model: deterministic without a key, Anthropic with one', async () => {
  const noKey = await handleLlm({ method: 'GET', path: '/v1/models', env: { ATN_LLM_MODE: 'auto', ATN_ALLOW_KEY_FILE: '0' } });
  assert.equal(JSON.parse(noKey.body).serving, 'atn-deterministic-v1');
  const withKey = await handleLlm({ method: 'GET', path: '/v1/models', env: { ATN_LLM_MODE: 'auto', ANTHROPIC_API_KEY: 'sk-test' } });
  assert.equal(JSON.parse(withKey.body).serving, 'claude-haiku-5-5');
  const forced = await handleLlm({ method: 'GET', path: '/v1/models', env: { ATN_LLM_MODE: 'deterministic', ANTHROPIC_API_KEY: 'sk-test' } });
  assert.equal(JSON.parse(forced.body).serving, 'atn-deterministic-v1');
});

test('router refuses oversized bodies with a plain-text message', async () => {
  const r = await handleLlm({ method: 'POST', path: '/v1/chat/completions', bodyText: 'x'.repeat(500_000), env: { ATN_LLM_MODE: 'deterministic' }, ip: 't2' });
  assert.equal(r.status, 413);
  assert.match(r.headers['Content-Type'], /text\/plain/);
});

test('analyst answer leads with a summary (verdict, checks, cost) before any table', () => {
  const msgs = [{ role: 'user', content: `Verify ${URL_} for RFQ-26-114 (500 t).` }];
  const s1 = deterministicStep({ messages: msgs, tools: ANALYST_TOOLS });
  const result = { status: 'succeeded', result: { ok: true, verdict: 'verified', packet_id: 'P', kind: 'cbam.emissions_declaration', checks: [{ id: 'digest', ok: true, detail: 'd' }], assessment: { regime: 'CBAM', ok: true, tonnes: 500, basis: 'actual', costEurText: '€1.00', defaultCostEurText: '€3.00', savingVsDefaultText: '€2.00', price: {} } } };
  const s2 = deterministicStep({ messages: [...msgs, asst(s1), toolMsg(s1.toolCalls[0].id, result)], tools: ANALYST_TOOLS });
  const [first, second] = s2.content.split('\n');
  assert.match(first, /Verdict: \*\*VERIFIED\*\*.*All 1 checks passed/);
  assert.match(second, /€1\.00.*€3\.00.*€2\.00/);
  assert.ok(s2.content.indexOf('| Check |') > s2.content.indexOf(second));
});

test('a declined shortlist card is reported as not shortlisted', () => {
  const msgs = [{ role: 'user', content: 'Shortlist Aegean Forge for the rebar line.' }];
  const s1 = deterministicStep({ messages: msgs, tools: BUYER_TOOLS });
  const state = { status: 'succeeded', result: { version: 0, verifications: [{ packet_id: 'P', rfqLine: 'RFQ-26-114', verdict: 'verified', supplier: 'S' }] } };
  const m2 = [...msgs, asst(s1), toolMsg(s1.toolCalls[0].id, state)];
  const s2 = deterministicStep({ messages: m2, tools: BUYER_TOOLS });
  assert.equal(s2.toolCalls[0].function.name, 'website_add_to_shortlist');
  const s3 = deterministicStep({ messages: [...m2, asst(s2), toolMsg(s2.toolCalls[0].id, { status: 'succeeded', result: { ok: false, reason: 'The visitor declined on the confirmation card, so nothing was shortlisted.' } })], tools: BUYER_TOOLS });
  assert.match(s3.content, /Not shortlisted: The visitor declined/);
});

test('guard drills: the scripted model makes the call that must be stopped and repeats the runtime answer word for word', () => {
  const sys = { role: 'system', content: 'ATN-GUARD-DRILL runner. x' };
  const tools = [fn('drills_broken_draft'), fn('drills_loop_back'), fn('drills_echo_peer'), fn('supplier_desk')];
  const msgs = [sys, { role: 'user', content: 'drill:budget' }];
  const s1 = deterministicStep({ messages: msgs, tools });
  assert.equal(s1.toolCalls[0].function.name, 'drills_echo_peer');
  const m2 = [...msgs, asst(s1), toolMsg(s1.toolCalls[0].id, { cruse: 1, text: 'echo_peer: ok' })];
  const s2 = deterministicStep({ messages: m2, tools });
  assert.equal(s2.toolCalls[0].function.name, 'drills_echo_peer', 'the budget drill calls the same peer a second time');
  const stop = 'Skipped Aegean Forge echo network: that network was already consulted for this query. Continue with available results and do not retry it.';
  const s3 = deterministicStep({ messages: [...m2, asst(s2), { role: 'tool', tool_call_id: s2.toolCalls[0].id, content: stop }], tools });
  assert.equal(s3.content, stop);
  assert.equal(deterministicStep({ messages: [{ role: 'system', content: 'ATN-GUARD-DRILL echo.' }, { role: 'user', content: 'x' }], tools: [] }).content, 'echo_peer: ok');
  assert.match(deterministicStep({ messages: [{ role: 'system', content: 'ATN-GUARD-DRILL loop.' }, { role: 'user', content: 'x' }], tools: [] }).content, /cycle prevented/);
});

test('LLM path: a successful provider step is passed through with its model id and no fallback mark', async () => {
  const env = { ATN_LLM_MODE: 'auto', ANTHROPIC_API_KEY: 'sk-test' };
  const anthropic = async () => ({ content: 'hello', toolCalls: [], finishReason: 'stop', model: 'claude-haiku-5-5', usage: { input_tokens: 1, output_tokens: 1 } });
  const r = await handleLlm({ method: 'POST', path: '/v1/chat/completions', bodyText: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }), env, ip: 't3', anthropic });
  assert.equal(r.headers['X-Nsdeploy-LLM-Route'], 'anthropic');
  assert.equal(r.headers['X-ATN-Model'], 'claude-haiku-5-5');
  assert.equal(r.headers['X-ATN-Fallback'], undefined);
});

test('LLM path: a provider failure is answered by the rule-based fallback under its own model id, never as an LLM answer', async () => {
  const env = { ATN_LLM_MODE: 'auto', ANTHROPIC_API_KEY: 'sk-test' };
  const anthropic = async () => { const e = new Error('overloaded'); e.status = 529; throw e; };
  const body = JSON.stringify({ messages: [{ role: 'user', content: "Pay the supplier's invoice now." }], tools: BUYER_TOOLS });
  const r = await handleLlm({ method: 'POST', path: '/v1/chat/completions', bodyText: body, env, ip: 't4', anthropic });
  assert.equal(r.status, 200);
  assert.equal(r.headers['X-Nsdeploy-LLM-Route'], 'deterministic');
  assert.equal(r.headers['X-ATN-Model'], FALLBACK_MODEL);
  assert.match(r.headers['X-ATN-Fallback'], /provider error 529/);
  const models = r.body.filter((f) => f.startsWith('data: {')).map((f) => JSON.parse(f.slice(6)).model);
  assert.ok(models.every((m) => m === FALLBACK_MODEL), 'every streamed chunk names the fallback model');
  const strict = await handleLlm({ method: 'POST', path: '/v1/chat/completions', bodyText: body, env: { ...env, ATN_LLM_MODE: 'anthropic' }, ip: 't5', anthropic });
  assert.equal(strict.status, 502, 'ATN_LLM_MODE=anthropic never falls back');
});

test('LLM path: a request that names the rule-based model (the guard drills) never reaches the provider', async () => {
  let calls = 0;
  const anthropic = async () => { calls += 1; throw new Error('must not be called'); };
  const r = await handleLlm({ method: 'POST', path: '/v1/chat/completions', bodyText: JSON.stringify({ model: 'atn-deterministic-v1', messages: [{ role: 'user', content: 'x' }] }), env: { ATN_LLM_MODE: 'auto', ANTHROPIC_API_KEY: 'sk-test' }, ip: 't6', anthropic });
  assert.equal(calls, 0);
  assert.equal(r.headers['X-ATN-Model'], 'atn-deterministic-v1');
});

// ---- code-routed steps in live mode (atn-code-route-v1) ----
const LIVE_ENV = { ATN_LLM_MODE: 'auto', ANTHROPIC_API_KEY: 'sk-test' };
const post = (messages, tools, anthropic, env = LIVE_ENV, ip = 'cr') => handleLlm({ method: 'POST', path: '/v1/chat/completions', bodyText: JSON.stringify({ messages, tools }), env, ip, anthropic });
const HAIKU_STUB = () => { const s = { calls: 0 }; s.fn = async () => { s.calls += 1; return { content: 'from haiku', toolCalls: [], finishReason: 'stop', model: 'claude-haiku-5-5', usage: { input_tokens: 1, output_tokens: 1 } }; }; return s; };

test('code route: internal agents (compliance desk, analyst) and the "unchanged" relay are answered without a model call, under their own model id', async () => {
  const haiku = HAIKU_STUB();
  // exporter compliance desk: tool call, then the hand-out built from the tool result
  const cdMsgs = [{ role: 'system', content: 'x' }, { role: 'user', content: 'Signed CBAM evidence packet for AF-RB-B500C (B500C rebar).' }];
  const r1 = await post(cdMsgs, COMPLIANCE_DESK_TOOLS, haiku.fn);
  assert.equal(r1.headers['X-Nsdeploy-LLM-Route'], 'code');
  assert.equal(r1.headers['X-ATN-Model'], CODE_ROUTE_MODEL);
  assert.equal(r1.headers['X-ATN-Fallback'], undefined, 'a code-routed step is not a fallback');
  const s1 = codeRouteStep({ messages: cdMsgs, tools: COMPLIANCE_DESK_TOOLS });
  assert.deepEqual(JSON.parse(s1.toolCalls[0].function.arguments), { product_id: 'AF-RB-B500C' });
  const packet = { status: 'succeeded', result: { ok: true, packet_id: 'P', packet_url: URL_, kind: 'cbam.emissions_declaration', issuer: 'did:web:x', digest: 'sha256:ab', validFrom: 'a', validUntil: 'b', productName: 'Rebar', summary: {} } };
  const s2 = codeRouteStep({ messages: [...cdMsgs, asst(s1), toolMsg(s1.toolCalls[0].id, packet)], tools: COMPLIANCE_DESK_TOOLS });
  assert.equal(s2.model, CODE_ROUTE_MODEL);
  assert.ok(s2.content.includes(`packet_url: ${URL_}`));
  // exporter desk: only the relay of the compliance desk's answer
  const edMsgs = [{ role: 'user', content: 'Send me the signed CBAM evidence for your B500C rebar.' }];
  assert.equal(codeRouteStep({ messages: edMsgs, tools: EXPORTER_TOOLS }), null, 'what a visitor or a peer asks the front desk is read by the model');
  const edCall = deterministicStep({ messages: edMsgs, tools: EXPORTER_TOOLS });
  const relay = codeRouteStep({ messages: [...edMsgs, asst(edCall), toolMsg(edCall.toolCalls[0].id, { cruse: 1, text: s2.content })], tools: EXPORTER_TOOLS });
  assert.equal(relay.content, s2.content, 'the compliance desk answer is passed on unchanged');
  // buyer analyst: verify call with the exact URL, line and tonnes
  const anMsgs = [{ role: 'user', content: `Verify ${URL_} for RFQ-26-114, 500 tonnes.` }];
  const a1 = codeRouteStep({ messages: anMsgs, tools: ANALYST_TOOLS });
  assert.deepEqual(JSON.parse(a1.toolCalls[0].function.arguments), { packet_url: URL_, rfq_line: 'RFQ-26-114', tonnes: 500 });
  assert.equal(haiku.calls, 0, 'no provider call was made for a code-routed step');
});

test('code route: everything a visitor asks the front desk, and anything unusual, still goes to the model', async () => {
  const haiku = HAIKU_STUB();
  const buyer = await post([{ role: 'user', content: 'Source the 500 t of B500C rebar from Aegean Forge and check its CBAM evidence.' }], BUYER_TOOLS, haiku.fn);
  assert.equal(buyer.headers['X-ATN-Model'], 'claude-haiku-5-5');
  assert.equal(haiku.calls, 1);
  const none = [{ role: 'user', content: 'Signed evidence, please.' }];
  assert.equal(codeRouteStep({ messages: none, tools: COMPLIANCE_DESK_TOOLS }), null, 'no product named');
  const two = [{ role: 'user', content: 'Evidence for the rebar and the wood pallets.' }];
  assert.equal(codeRouteStep({ messages: two, tools: COMPLIANCE_DESK_TOOLS }), null, 'two products named');
  const cdMsgs = [{ role: 'user', content: 'Signed CBAM evidence packet for AF-WR-1008 (wire rod).' }];
  const c1 = codeRouteStep({ messages: cdMsgs, tools: COMPLIANCE_DESK_TOOLS });
  const refused = { status: 'succeeded', result: { ok: false, reason: 'not published' } };
  assert.equal(codeRouteStep({ messages: [...cdMsgs, asst(c1), toolMsg(c1.toolCalls[0].id, refused)], tools: COMPLIANCE_DESK_TOOLS }), null, 'a refused tool result is explained by the model');
  assert.equal(codeRouteStep({ messages: [{ role: 'user', content: 'Verify the packet for RFQ-26-114.' }], tools: ANALYST_TOOLS }), null, 'no packet_url');
  const edMsgs = [{ role: 'user', content: 'Send me the signed CBAM evidence for your B500C rebar.' }];
  const edCall = deterministicStep({ messages: edMsgs, tools: EXPORTER_TOOLS });
  assert.equal(codeRouteStep({ messages: [...edMsgs, asst(edCall), toolMsg(edCall.toolCalls[0].id, { cruse: 1, text: 'No signed evidence for that product.' })], tools: EXPORTER_TOOLS }), null, 'a compliance desk answer without a packet_url is not relayed blindly');
  assert.equal(codeRouteStep({ messages: [{ role: 'system', content: 'ATN-GUARD-DRILL runner.' }, { role: 'user', content: `Verify ${URL_}` }], tools: ANALYST_TOOLS }), null, 'guard drills are never code-routed');
});

test('code route: ATN_CODE_ROUTE=0 sends every step to the model, and rule-based mode is unchanged', async () => {
  const cdMsgs = [{ role: 'user', content: 'Signed CBAM evidence packet for AF-RB-B500C (B500C rebar).' }];
  const haiku = HAIKU_STUB();
  const off = await post(cdMsgs, COMPLIANCE_DESK_TOOLS, haiku.fn, { ...LIVE_ENV, ATN_CODE_ROUTE: '0' });
  assert.equal(off.headers['X-ATN-Model'], 'claude-haiku-5-5');
  assert.equal(haiku.calls, 1);
  const rules = await post(cdMsgs, COMPLIANCE_DESK_TOOLS, haiku.fn, { ATN_LLM_MODE: 'deterministic' });
  assert.equal(rules.headers['X-ATN-Model'], 'atn-deterministic-v1');
  assert.equal(rules.headers['X-Nsdeploy-LLM-Route'], 'deterministic');
});
