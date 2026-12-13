const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  TOOL_META,
  SPEC,
  run,
  parseExternalFormat,
  parseGgufHeader,
  parseSafetensorsHeader,
  buildDemoGgufHeaderBytes,
  buildDemoSafetensorsHeaderBytes,
  computeVramProfile,
  analyzeArtifact,
  toSarif,
  toMarkdown,
} = require('./logic.js');
const sample = require('./sample.json');

test(`${SPEC.id} sample workflow completes`, () => {
  const result = run(sample.input);
  assert.equal(typeof result.summary, 'string');
  assert.ok(result.summary.length > 10);
  assert.ok(Array.isArray(result.metrics));
  assert.ok(result.metrics.length >= 3);
  assert.ok(Array.isArray(result.findings));
  assert.ok(result.findings.length >= sample.expectedMinFindings, 'sample should exercise at least one review path');
  assert.equal(result.case.gate, 'Blocked');
  const rules = new Set(result.findings.map((f) => f.ruleId));
  assert.ok(rules.has('MODEL-FIT-001'), 'Expected 24GB GPU OOM critical finding on 70B 128K sample');
  assert.ok(rules.has('MODEL-FIT-002'), 'Expected KV-cache memory domination finding on 128K FP16');
  assert.ok(rules.has('MODEL-LIC-004'), 'Expected CC-BY-NC non-commercial license blocker');
});

test(`${SPEC.id} rejects empty evidence`, () => {
  assert.throws(() => run(null));
  assert.throws(() => run(''));
  assert.throws(() => run('   \n  '));
  assert.throws(() => run('{invalid json'));
  assert.throws(() => run('{"unrelated": true}'));
});

test(`${SPEC.id} metadata, TOOL_META, and sample agree`, () => {
  assert.equal(SPEC.id, sample.appId);
  assert.equal(SPEC.name, sample.name);
  assert.equal(SPEC.mode, sample.mode);
  assert.equal(SPEC.categoryLabel, 'Local AI plumbing');
  assert.equal(TOOL_META.id, 'T554');
  assert.equal(TOOL_META.slug, 'model-inventory');
  assert.equal(TOOL_META.version, '3.5.0');
  assert.deepEqual(TOOL_META.acceptedExtensions, ['.gguf', '.safetensors', '.json']);
  assert.deepEqual(SPEC.sample, sample.input);
  assert.ok(SPEC.problem.length > 10);
  assert.ok(SPEC.solution.length > 10);
  assert.ok(SPEC.workflow.length >= 3);
  assert.equal(SPEC.presets.length, 4);
});

test('T554 exposes its catalog case gate', () => {
  const result = run(sample.input);
  assert.equal(result.case.id, SPEC.case.id);
  assert.equal(SPEC.case.id, 'CASE-T554');
  assert.equal(result.case.gate, result.metrics.find((metric) => metric.label === 'Case gate').value);
  assert.ok(['Blocked', 'Review required', 'Review', 'Ready'].includes(result.case.gate));
  assert.ok(result.case.failure.length > 10);
  assert.ok(result.case.objective.length > 10);
  assert.ok(Array.isArray(result.case.acceptance) && result.case.acceptance.length === 3);
});

test('T554 real binary buildDemoGgufHeaderBytes() parses via parseGgufHeader() & analyzeArtifact()', async () => {
  const ggufBytes = buildDemoGgufHeaderBytes();
  assert.ok(ggufBytes instanceof Uint8Array && ggufBytes.byteLength > 200);
  // Magic bytes "GGUF"
  assert.equal(new DataView(ggufBytes.buffer, ggufBytes.byteOffset, 4).getUint32(0, true), 0x46554747);

  const meta = parseGgufHeader(ggufBytes.buffer, 19_864_223_744, 'Qwen2.5-32B-Instruct-Q4_K_M.gguf');
  assert.equal(meta.format, 'gguf');
  assert.equal(meta.version, 3);
  assert.equal(meta.architecture, 'qwen2');
  assert.equal(meta.modelName, 'Qwen2.5-32B-Instruct');
  assert.equal(meta.quantization, 'Q4_K_M');
  assert.equal(meta.nLayers, 64);
  assert.equal(meta.hiddenSize, 5120);
  assert.equal(meta.nHeads, 40);
  assert.equal(meta.nKvHeads, 8);
  assert.equal(meta.contextLength, 32768);
  assert.equal(meta.license, 'apache-2.0');
  assert.ok(meta.estimatedParamsB > 30 && meta.estimatedParamsB < 35);

  const analysis = await analyzeArtifact([
    { name: 'Qwen2.5-32B-Instruct-Q4_K_M.gguf', bytes: ggufBytes, size: 19_864_223_744 },
  ]);
  assert.equal(analysis.summary.status, 'fail', '32B Q4_K_M @ 32K FP16 KV should OOM on default 24GB GPU');
  assert.equal(analysis.visualModel.model.architecture, 'qwen2');
  assert.ok(analysis.diagnostics.some((d) => d.ruleId === 'MODEL-FIT-001'));
  // Same GGUF fits cleanly on 32GB RTX 5090
  const fit32 = analysis.visualModel.hardwareFit.find((h) => h.id === 'rtx-5090-32');
  assert.ok(fit32 && (fit32.status === 'FITS' || fit32.status === 'TIGHT'));
});

test('T554 real binary buildDemoSafetensorsHeaderBytes() computes exact 14.77B params & BF16 weight GB', async () => {
  const stBytes = buildDemoSafetensorsHeaderBytes();
  assert.ok(stBytes instanceof Uint8Array && stBytes.byteLength > 1000);

  const meta = parseSafetensorsHeader(stBytes.buffer, 0, 'Qwen2.5-14B-Instruct-BF16.safetensors');
  assert.equal(meta.format, 'safetensors');
  assert.equal(meta.quantization, 'BF16');
  assert.equal(meta.nLayers, 48);
  assert.equal(meta.nHeads, 40);
  assert.equal(meta.nKvHeads, 8);
  assert.equal(meta.tensorCount, 435);
  assert.equal(meta.estimatedParams, 14_769_689_600);
  assert.equal(meta.estimatedParamsB, 14.77);

  const vram = computeVramProfile(meta, { contextLength: 8192, kvCacheDtype: 'FP16', targetVramGb: 24 });
  assert.ok(Math.abs(vram.weightsGb - 27.51) < 0.05, `Expected ~27.51 GiB BF16 weights, got ${vram.weightsGb}`);
  assert.equal(vram.targetFit.status, 'OOM');

  const analysis = await analyzeArtifact([{ name: 'Qwen2.5-14B-Instruct-BF16.safetensors', bytes: stBytes }]);
  const rules = new Set(analysis.diagnostics.map((d) => d.ruleId));
  assert.ok(rules.has('MODEL-FIT-001'), '14B BF16 weights alone exceed 24GB GPU');
  assert.ok(rules.has('MODEL-HYG-007'), 'Expected unquantized BF16 desktop hygiene finding');
});

test('T554 exact GQA KV-cache math (FP16 vs Q8_0 vs Q4_0 at 32K & 128K) and 24GB OOM vs 80GB FITS', () => {
  const parsed = parseExternalFormat(sample.input, 'llama-70b.json');

  // Llama 70B: 80 layers, 8 KV heads, 128 head_dim
  // 32K FP16: 2 * 80 * 8 * 128 * 32768 * 2 / 1024^3 = 10.00 GiB exactly
  const v32Fp16 = computeVramProfile(parsed.modelMeta, { contextLength: 32768, kvCacheDtype: 'FP16', targetVramGb: 24 });
  assert.equal(v32Fp16.kvCacheGb, 10);
  assert.equal(v32Fp16.targetFit.status, 'OOM');
  assert.equal(v32Fp16.hardwareFit.find((h) => h.id === 'h100-80').status, 'FITS');

  // 128K FP16: 40.00 GiB; Q8_0: 21.20 GiB; Q4_0: 11.20 GiB
  const v128Fp16 = computeVramProfile(parsed.modelMeta, { contextLength: 131072, kvCacheDtype: 'FP16', targetVramGb: 80 });
  const v128Q8 = computeVramProfile(parsed.modelMeta, { contextLength: 131072, kvCacheDtype: 'Q8_0', targetVramGb: 80 });
  const v128Q4 = computeVramProfile(parsed.modelMeta, { contextLength: 131072, kvCacheDtype: 'Q4_0', targetVramGb: 80 });
  assert.equal(v128Fp16.kvCacheGb, 40);
  assert.equal(v128Q8.kvCacheGb, 21.2);
  assert.equal(v128Q4.kvCacheGb, 11.2);
  assert.equal(v128Fp16.targetFit.status, 'OOM', '70B Q4_K_M + 128K FP16 KV (~84.7 GB) exceeds 80GB H100');
  assert.equal(v128Q8.targetFit.status, 'FITS', 'Quantizing KV to Q8_0 (~64.9 GB) makes 128K fit on 80GB H100');
  assert.equal(v128Q4.targetFit.status, 'FITS');
});

test('T554 license rules (CC-BY-NC critical, missing high, Llama restricted medium, Apache-2.0 clean Ready) + Non-GQA MHA', () => {
  // Clean 8B Apache-2.0 preset reaches Ready with 0 findings
  const clean = run(SPEC.presets[1].input);
  assert.equal(clean.case.gate, 'Ready');
  assert.equal(clean.findings.length, 0);
  assert.equal(clean.license.posture, 'PERMISSIVE');

  // Non-commercial CC-BY-NC -> critical Blocked
  const nc = run(Object.assign({}, SPEC.presets[1].input, { license: 'CC-BY-NC-4.0' }));
  assert.equal(nc.case.gate, 'Blocked');
  assert.ok(nc.findings.some((f) => f.ruleId === 'MODEL-LIC-004' && f.severity === 'critical'));

  // Missing license -> high Review required
  const missingLic = run(Object.assign({}, SPEC.presets[1].input, { license: '' }));
  assert.equal(missingLic.case.gate, 'Review required');
  assert.ok(missingLic.findings.some((f) => f.ruleId === 'MODEL-LIC-005' && f.severity === 'high'));

  // Llama Community License + Full MHA (n_kv_heads === n_heads) -> medium Review
  const restrictedMha = run(Object.assign({}, SPEC.presets[1].input, {
    license: 'llama3.3-community',
    num_key_value_heads: 32,
  }));
  assert.equal(restrictedMha.case.gate, 'Review');
  const rules = new Set(restrictedMha.findings.map((f) => f.ruleId));
  assert.ok(rules.has('MODEL-LIC-006'));
  assert.ok(rules.has('MODEL-FIT-003'));
});

test('T554 toSarif() (OASIS 2.1.0), toMarkdown(), and analyzeArtifact() with sample.json', async () => {
  const sampleBytes = new Uint8Array(fs.readFileSync(path.join(__dirname, 'sample.json')));
  const analysis = await analyzeArtifact([{ name: 'T554-model-inventory/sample.json', bytes: sampleBytes }]);
  assert.equal(analysis.summary.status, 'fail');
  assert.ok(analysis.diagnostics.length >= 3);

  const sarif = toSarif(analysis, 'T554-model-inventory/sample.json');
  assert.equal(sarif.version, '2.1.0');
  assert.equal(sarif.$schema, 'https://json.schemastore.org/sarif-2.1.0.json');
  assert.equal(sarif.runs[0].tool.driver.name, '@navigatorslab/t554-model-inventory');
  assert.equal(sarif.runs[0].tool.driver.version, '3.5.0');
  assert.equal(sarif.runs[0].results.length, analysis.diagnostics.length);

  const md = toMarkdown(analysis, 'T554-model-inventory/sample.json');
  assert.ok(md.includes('### T554 · GGUF & Safetensors VRAM & License Inspector (FAIL)'));
  assert.ok(md.includes('MODEL-FIT-001'));
  assert.ok(md.includes('MODEL-LIC-004'));
});

test('T554 strict CSP, zero inline scripts/styles, zero innerHTML, and zero literal secret prefixes', () => {
  const htmlPath = fs.existsSync(path.join(__dirname, 'demo.html'))
    ? path.join(__dirname, 'demo.html')
    : path.join(__dirname, 'index.html');
  const appPath = fs.existsSync(path.join(__dirname, 'assets', 'app.js'))
    ? path.join(__dirname, 'assets', 'app.js')
    : path.join(__dirname, 'app.js');

  const html = fs.readFileSync(htmlPath, 'utf8');
  const appJs = fs.readFileSync(appPath, 'utf8');
  const logicJs = fs.readFileSync(path.join(__dirname, 'logic.js'), 'utf8');
  const sampleRaw = fs.readFileSync(path.join(__dirname, 'sample.json'), 'utf8');

  assert.ok(
    html.includes("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'"),
    'HTML must enforce exact strict CSP header',
  );
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'HTML must not contain inline <script> blocks');
  assert.ok(!/\bstyle\s*=\s*["']/i.test(html), 'HTML must not contain inline style="..." attributes');
  assert.ok(!/\binnerHTML\b/.test(appJs), 'app.js must never use innerHTML');
  assert.ok(!/\.style\./.test(appJs), 'app.js must not mutate inline styles under strict CSP');
  assert.ok(!/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b/.test(appJs), 'app.js must never invoke network APIs');
  const forbiddenPrefixRe = new RegExp('sk_' + 'live_|xox' + 'b-');
  assert.ok(!forbiddenPrefixRe.test(sampleRaw + logicJs), 'Fixtures must never embed literal live secret prefixes');
});
