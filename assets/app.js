/* T554 GGUF & Safetensors VRAM / License Inspector — Strict-CSP DOM UI (pure DOM nodes, zero inline styles, zero network calls) */
(function () {
  'use strict';

  const Tool = window.Tool;
  const spec = Tool.SPEC;
  const SLICE_LIMIT = 2 * 1024 * 1024;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const deck = document.getElementById('input-deck');
  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('file-input');
  const presetBar = document.getElementById('preset-bar');
  const textarea = document.getElementById('config-input');
  const binaryBanner = document.getElementById('binary-banner');
  const formatPill = document.getElementById('format-pill');
  const slicePill = document.getElementById('slice-pill');
  const statusEl = document.getElementById('status');
  const resultStage = document.getElementById('result');
  const runBtn = document.getElementById('run');
  const loadSampleBtn = document.getElementById('load-sample');
  const dlGgufBtn = document.getElementById('download-gguf-fixture');
  const dlStBtn = document.getElementById('download-st-fixture');
  const clearBtn = document.getElementById('clear-btn');

  const ctrlContext = document.getElementById('ctrl-context');
  const ctrlKv = document.getElementById('ctrl-kv');
  const ctrlQuant = document.getElementById('ctrl-quant');
  const ctrlGpu = document.getElementById('ctrl-gpu');

  let activePresetId = spec.presets[0].id;
  let activeSourceName = spec.presets[0].filename;
  let activeBinaryPayload = null; // { bytes: Uint8Array, totalFileBytes: number, filename: string, formatHint: string }
  let activeSeverityFilter = 'all';
  let lastResult = null;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgEl(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, String(v));
      }
    }
    return node;
  }

  function emitTelemetry(ev, sz, sev, dur) {
    try {
      window.dispatchEvent(new CustomEvent('nl:telemetry', {
        detail: {
          v: 1,
          tool: 'T554',
          ev,
          sz: sz || 'na',
          sev: sev || 'na',
          dur: dur || 'na',
        },
      }));
    } catch (_) {
      // ignore if CustomEvent unavailable
    }
  }

  function sizeBucket(bytes) {
    if (bytes < 100 * 1024) return 'xs';
    if (bytes < 1024 * 1024) return 'sm';
    if (bytes < 10 * 1024 * 1024) return 'md';
    return 'lg';
  }

  function durBucket(ms) {
    if (ms < 50) return 'fast';
    if (ms <= 250) return 'ok';
    return 'slow';
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  function setStatus(msg, tone) {
    statusEl.textContent = msg;
    statusEl.dataset.tone = tone || 'neutral';
  }

  function downloadBlob(filename, content, mime) {
    const blob = new Blob([content], { type: mime || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.className = 'sr-copy-buffer';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (_) {}
    ta.remove();
  }

  function copyText(text, btn, doneLabel) {
    const original = btn.textContent;
    const finish = () => {
      btn.textContent = doneLabel || 'Copied ✓';
      setTimeout(() => { btn.textContent = original; }, 1400);
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(finish, () => {
        fallbackCopy(text);
        finish();
      });
    } else {
      fallbackCopy(text);
      finish();
    }
  }

  function currentOptions() {
    return {
      sourceUri: activeSourceName,
      contextLength: Number(ctrlContext.value) || 8192,
      kvCacheDtype: ctrlKv.value || 'FP16',
      weightQuant: ctrlQuant.value || 'AUTO',
      targetVramGb: Number(ctrlGpu.value) || 24,
      totalFileBytes: activeBinaryPayload ? activeBinaryPayload.totalFileBytes : 0,
    };
  }

  function syncControlsToModel(model) {
    if (!model) return;
    const ctxOptions = [4096, 8192, 32768, 131072, 262144];
    const desiredCtx = Number(model.contextLength || model.maxPositionEmbeddings || 8192);
    let closest = ctxOptions[0];
    for (const c of ctxOptions) {
      if (Math.abs(c - desiredCtx) < Math.abs(closest - desiredCtx)) closest = c;
    }
    ctrlContext.value = String(closest);
    ctrlKv.value = model.defaultKvCacheDtype || 'FP16';
    ctrlQuant.value = 'AUTO';
    if (model.defaultTargetVramGb && ['12', '24', '32', '48', '80', '96'].includes(String(model.defaultTargetVramGb))) {
      ctrlGpu.value = String(model.defaultTargetVramGb);
    } else {
      ctrlGpu.value = '24';
    }
  }

  function updatePayloadMeta(res) {
    if (activeBinaryPayload && res && res.model) {
      const m = res.model;
      formatPill.textContent = m.formatLabel || 'Binary Header';
      slicePill.textContent = 'Sliced ' + formatBytes(m.bytesRead || activeBinaryPayload.bytes.byteLength) + ' / ' + formatBytes(m.totalFileBytes || activeBinaryPayload.totalFileBytes);
      binaryBanner.classList.remove('is-hidden');
      binaryBanner.textContent =
        (m.formatLabel || 'Binary') + ' · File: ' + activeBinaryPayload.filename +
        ' · Read ' + formatBytes(m.bytesRead || activeBinaryPayload.bytes.byteLength) +
        ' of ' + formatBytes(m.totalFileBytes || activeBinaryPayload.totalFileBytes) +
        ' via zero-copy File.slice(0, 2 MB) · ' + (m.tensorCount || 0) + ' tensors' +
        (m.parsedKvCount ? ' · ' + m.parsedKvCount + '/' + m.kvCount + ' KV entries' : '') +
        '. Edit JSON below to override manually.';
    } else {
      binaryBanner.classList.add('is-hidden');
      binaryBanner.textContent = '';
      const raw = textarea.value || '';
      formatPill.textContent = raw.trim() ? 'HF config.json' : 'Empty';
      slicePill.textContent = formatBytes(raw.length);
    }
  }

  function renderPresetBar() {
    presetBar.replaceChildren();
    for (const preset of spec.presets) {
      const btn = el('button', 'preset-btn' + (activePresetId === preset.id ? ' is-active' : ''), preset.label);
      btn.type = 'button';
      btn.dataset.preset = preset.id;
      btn.addEventListener('click', () => loadPreset(preset));
      presetBar.appendChild(btn);
    }
  }

  function loadPreset(preset) {
    activePresetId = preset.id;
    activeSourceName = preset.filename || 'config.json';
    activeSeverityFilter = 'all';

    if (typeof preset.buildBytes === 'function') {
      const bytes = preset.buildBytes();
      const totalBytes = preset.simulatedFileBytes || bytes.byteLength;
      activeBinaryPayload = {
        bytes,
        totalFileBytes: totalBytes,
        filename: preset.filename,
      };
      const preview = Tool.parseExternalFormat(bytes, preset.filename, totalBytes);
      syncControlsToModel(preview.modelMeta);
      const summaryView = {
        _note: 'Parsed directly from real binary ' + preview.modelMeta.formatLabel + ' header bytes (' + bytes.byteLength + ' B)',
        model_name: preview.modelMeta.modelName,
        architecture: preview.modelMeta.architecture,
        quantization: preview.modelMeta.quantization,
        num_hidden_layers: preview.modelMeta.nLayers,
        hidden_size: preview.modelMeta.hiddenSize,
        num_attention_heads: preview.modelMeta.nHeads,
        num_key_value_heads: preview.modelMeta.nKvHeads,
        head_dim: preview.modelMeta.headDim,
        context_length: preview.modelMeta.contextLength,
        vocab_size: preview.modelMeta.vocabSize,
        estimated_params_b: preview.modelMeta.estimatedParamsB,
        license: preview.modelMeta.license || 'missing',
        tensor_count: preview.modelMeta.tensorCount,
      };
      textarea.value = JSON.stringify(summaryView, null, 2);
      renderPresetBar();
      inspectCurrent('sample_run', bytes.byteLength);
    } else {
      activeBinaryPayload = null;
      textarea.value = JSON.stringify(preset.input, null, 2);
      const preview = Tool.parseExternalFormat(preset.input, preset.filename);
      syncControlsToModel(preview.modelMeta);
      renderPresetBar();
      inspectCurrent('sample_run', textarea.value.length);
    }
  }

  function ingestFile(file) {
    if (!file) return;
    const t0 = performance.now();
    const isBinaryExt = /\.(gguf|safetensors)$/i.test(file.name);
    const slice = file.slice(0, SLICE_LIMIT);

    slice.arrayBuffer().then(
      (buf) => {
        const bytes = new Uint8Array(buf);
        activePresetId = null;
        activeSourceName = file.name;
        activeSeverityFilter = 'all';

        const looksGguf = bytes.byteLength >= 4 && bytes[0] === 0x47 && bytes[1] === 0x47 && bytes[2] === 0x55 && bytes[3] === 0x46;
        const looksSafetensors = /\.safetensors$/i.test(file.name) || (bytes.byteLength >= 10 && bytes[8] === 0x7b && bytes[0] !== 0x7b);

        if (isBinaryExt || looksGguf || looksSafetensors) {
          activeBinaryPayload = {
            bytes,
            totalFileBytes: file.size,
            filename: file.name,
          };
          try {
            const parsed = Tool.parseExternalFormat(bytes, file.name, file.size);
            syncControlsToModel(parsed.modelMeta);
            textarea.value = JSON.stringify({
              _source: 'Zero-copy File.slice(0, 2 MB) binary header',
              filename: file.name,
              total_file_bytes: file.size,
              header_bytes_read: bytes.byteLength,
              format: parsed.modelMeta.formatLabel,
              model_name: parsed.modelMeta.modelName,
              architecture: parsed.modelMeta.architecture,
              quantization: parsed.modelMeta.quantization,
              num_hidden_layers: parsed.modelMeta.nLayers,
              hidden_size: parsed.modelMeta.hiddenSize,
              num_attention_heads: parsed.modelMeta.nHeads,
              num_key_value_heads: parsed.modelMeta.nKvHeads,
              context_length: parsed.modelMeta.contextLength,
              estimated_params_b: parsed.modelMeta.estimatedParamsB,
              license: parsed.modelMeta.license || 'missing',
            }, null, 2);
          } catch (err) {
            renderPresetBar();
            setStatus('Binary header parse error: ' + (err && err.message ? err.message : String(err)), 'bad');
            emitTelemetry('real_drop', sizeBucket(file.size), 'parse_err', durBucket(performance.now() - t0));
            return;
          }
          renderPresetBar();
          inspectCurrent('real_drop', file.size);
        } else {
          activeBinaryPayload = null;
          const decoded = new TextDecoder('utf-8').decode(bytes);
          textarea.value = decoded;
          try {
            const parsed = Tool.parseExternalFormat(decoded, file.name);
            syncControlsToModel(parsed.modelMeta);
          } catch (_) {
            // inspectCurrent will display exact error
          }
          renderPresetBar();
          inspectCurrent('real_drop', file.size);
        }
      },
      (err) => {
        setStatus('Could not read local file slice: ' + (err && err.message ? err.message : String(err)), 'bad');
      },
    );
  }

  function buildStackedVramSvg(vram, gpu) {
    const width = 400;
    const height = 18;
    const scaleMax = Math.max(vram.totalVramGb, gpu.usableGb, 1) * 1.04;
    const toX = (gb) => Math.max(0, Math.min(width, (gb / scaleMax) * width));

    const wX = toX(vram.weightsGb);
    const kvX = toX(vram.kvCacheGb);
    const ovX = toX(vram.overheadGb);
    const limitX = toX(gpu.usableGb);
    const totalX = Math.min(width, wX + kvX + ovX);

    const svg = svgEl('svg', {
      class: 'vram-svg',
      viewBox: '0 0 ' + width + ' ' + height,
      preserveAspectRatio: 'none',
      role: 'img',
      'aria-label': gpu.name + ': ' + vram.totalVramGb.toFixed(2) + ' GB used of ' + gpu.usableGb + ' GB usable (' + gpu.status + ')',
    });

    svg.appendChild(svgEl('rect', { class: 'svg-track', x: 0, y: 0, width, height, rx: 4 }));
    if (gpu.status === 'OOM' && totalX > limitX) {
      svg.appendChild(svgEl('rect', { class: 'svg-oom-cap', x: limitX.toFixed(2), y: 0, width: (totalX - limitX).toFixed(2), height }));
    }
    svg.appendChild(svgEl('rect', { class: 'svg-weights', x: 0, y: 2, width: Math.max(1, wX).toFixed(2), height: 14, rx: 2 }));
    svg.appendChild(svgEl('rect', { class: 'svg-kv', x: wX.toFixed(2), y: 2, width: Math.max(0.5, kvX).toFixed(2), height: 14 }));
    svg.appendChild(svgEl('rect', { class: 'svg-overhead', x: (wX + kvX).toFixed(2), y: 2, width: Math.max(0.5, ovX).toFixed(2), height: 14 }));
    svg.appendChild(svgEl('line', { class: 'svg-limit-line', x1: limitX.toFixed(2), y1: 0, x2: limitX.toFixed(2), y2: height }));
    return svg;
  }

  function renderFindingsList(container, findings) {
    container.replaceChildren();
    const filtered = activeSeverityFilter === 'all'
      ? findings
      : findings.filter((f) => f.severity === activeSeverityFilter);

    if (!filtered.length) {
      const emptyMsg = findings.length
        ? 'No findings match the "' + activeSeverityFilter + '" severity filter.'
        : 'Zero VRAM OOM or commercial license blockers detected. Model fits target GPU and satisfies commercial licensing checks.';
      container.appendChild(el('p', 'finding-detail', emptyMsg));
      return;
    }

    for (const f of filtered) {
      const card = el('article', 'finding sev-' + f.severity);
      const top = el('div', 'finding-top');
      top.append(
        el('span', 'sev-tag is-' + f.severity, f.severity.toUpperCase()),
        el('span', 'rule-tag', f.ruleId || 'MODEL-AUDIT'),
        el('span', 'line-tag', (f.uri || activeSourceName) + ':' + (f.startLine || 1)),
      );
      card.append(
        top,
        el('h4', 'finding-title', f.title),
        el('p', 'finding-detail', f.detail),
      );
      if (f.fixPatch) {
        card.appendChild(el('div', 'fix-patch', 'Fix: ' + f.fixPatch));
      }
      container.appendChild(card);
    }
  }

  function renderResults(res) {
    resultStage.replaceChildren();
    const m = res.model;
    const vram = res.vram;
    const lic = res.license;
    const gate = (res.case && res.case.gate) || 'Ready';
    const gateClass = gate === 'Blocked' ? 'is-blocked' : gate === 'Ready' ? 'is-ready' : 'is-review';

    // 1. Verdict Banner + Export Controls
    const banner = el('section', 'panel-block verdict-banner ' + gateClass);
    const vTop = el('div', 'verdict-top');
    const vLeft = el('div', 'verdict-left');
    const vTitleRow = el('div', 'verdict-title-row');
    vTitleRow.append(
      el('span', 'gate-pill ' + gateClass, gate),
      el('h3', null, m.modelName),
      el('span', 'meta-pill', m.formatLabel),
      el('span', 'meta-pill', m.estimatedParamsB.toFixed(2) + 'B · ' + vram.activeQuant),
    );
    vLeft.append(vTitleRow, el('p', 'summary-copy', res.summary));

    const exportBar = el('div', 'export-bar');
    const sarifBtn = el('button', 'btn btn-primary', 'Export SARIF 2.1.0 ↓');
    sarifBtn.type = 'button';
    sarifBtn.addEventListener('click', () => {
      const sarifObj = Tool.toSarif(res, activeSourceName);
      downloadBlob('t554-vram-audit.sarif.json', JSON.stringify(sarifObj, null, 2), 'application/sarif+json');
      emitTelemetry('export_sarif', 'xs', res.findings.length ? 'findings' : 'clean', 'fast');
      setStatus('Exported OASIS SARIF 2.1.0 report (t554-vram-audit.sarif.json).', 'good');
    });

    const mdBtn = el('button', 'btn btn-emerald', 'Copy PR Markdown');
    mdBtn.type = 'button';
    mdBtn.addEventListener('click', () => {
      copyText(Tool.toMarkdown(res, activeSourceName), mdBtn, 'Copied MD ✓');
      emitTelemetry('export_md', 'xs', res.findings.length ? 'findings' : 'clean', 'fast');
    });

    const jsonBtn = el('button', 'btn btn-quiet', 'Export JSON Receipt ↓');
    jsonBtn.type = 'button';
    jsonBtn.addEventListener('click', () => {
      const receipt = {
        format: '500-standalone-result',
        version: Tool.TOOL_META.version,
        generatedAt: new Date().toISOString(),
        tool: Tool.TOOL_META,
        source: activeSourceName,
        result: res,
      };
      downloadBlob('t554-vram-receipt.json', JSON.stringify(receipt, null, 2), 'application/json');
      emitTelemetry('export_json', 'xs', res.findings.length ? 'findings' : 'clean', 'fast');
      setStatus('Exported local JSON receipt (t554-vram-receipt.json).', 'good');
    });

    exportBar.append(sarifBtn, mdBtn, jsonBtn);
    vTop.append(vLeft, exportBar);
    banner.appendChild(vTop);
    resultStage.appendChild(banner);

    // 2. KPI Metrics Strip (.metrics / .metric)
    const metricsGrid = el('div', 'metrics');
    for (const metric of res.metrics || []) {
      const card = el('div', 'metric');
      const toneClass = metric.tone === 'bad' ? ' tone-bad' : metric.tone === 'good' ? ' tone-good' : metric.tone === 'warn' ? ' tone-warn' : '';
      card.append(
        el('span', 'metric-label', metric.label),
        el('strong', 'metric-val' + toneClass, metric.value),
      );
      metricsGrid.appendChild(card);
    }
    resultStage.appendChild(metricsGrid);

    // 3. Commercial License Posture Card (T557) + Architecture & Binary Telemetry Card
    const dualGrid = el('div', 'dual-grid');

    const postureClass = lic.posture === 'PERMISSIVE'
      ? 'posture-safe'
      : lic.posture === 'NON_COMMERCIAL'
        ? 'posture-blocked'
        : 'posture-warn';
    const licCard = el('section', 'panel-block license-card ' + postureClass);
    const licHead = el('div', 'panel-head');
    const licPillClass = lic.posture === 'PERMISSIVE' ? 'is-ready' : lic.posture === 'NON_COMMERCIAL' ? 'is-blocked' : 'is-review';
    licHead.append(
      el('h3', null, 'Commercial License Posture (T557)'),
      el('span', 'gate-pill ' + licPillClass, lic.badge),
    );
    licCard.append(
      licHead,
      el('div', 'license-id', lic.raw),
      el('p', 'license-desc', lic.summary),
    );
    if (lic.link) {
      licCard.appendChild(el('div', 'license-link-row', 'Declared URI: ' + lic.link));
    }

    const archCard = el('section', 'panel-block');
    const archHead = el('div', 'panel-head');
    archHead.append(
      el('h3', null, 'Die Architecture & Binary Telemetry'),
      el('span', 'meta-pill', m.architecture),
    );
    const specGrid = el('div', 'spec-grid');
    const addSpec = (label, val) => {
      const cell = el('div', 'spec-cell');
      cell.append(el('span', null, label), el('strong', null, val));
      specGrid.appendChild(cell);
    };
    addSpec('Layers / Hidden', m.nLayers + 'L · ' + m.hiddenSize);
    addSpec('GQA Heads (Q / KV)', m.nHeads + ' / ' + m.nKvHeads + ' (' + vram.gqaRatio + ':1)');
    addSpec('Head Dim / Vocab', m.headDim + ' · ' + Number(m.vocabSize || 0).toLocaleString('en-US'));
    addSpec('Trained Context', Number(m.maxPositionEmbeddings || 0).toLocaleString('en-US') + ' tok');
    addSpec('KV Footprint / Tok', (vram.kvBytesPerToken / 1024).toFixed(1) + ' KB (' + vram.kvDtype + ')');
    addSpec('Weights Source', vram.activeQuant + ' (' + vram.activeBpw + ' bpw)');
    archCard.append(archHead, specGrid);

    dualGrid.append(licCard, archCard);
    resultStage.appendChild(dualGrid);

    // 4. Visual Hardware Fit & Stacked VRAM Bar Matrix (T563)
    const hwPanel = el('section', 'panel-block');
    const hwHead = el('div', 'panel-head');
    hwHead.append(
      el('h3', null, 'Hardware Fit & Stacked VRAM Telemetry (T563)'),
      el('span', 'meta-pill', vram.totalVramGb.toFixed(2) + ' GB Total @ ' + Math.round(vram.contextLength / 1024) + 'K · ' + vram.kvDtype + ' KV'),
    );

    const legend = el('div', 'vram-legend');
    const addLegend = (swatchCls, text) => {
      const item = el('span', 'legend-item');
      item.append(el('span', 'swatch ' + swatchCls), document.createTextNode(text));
      legend.appendChild(item);
    };
    addLegend('sw-weights', 'Weights: ' + vram.weightsGb.toFixed(2) + ' GB (' + vram.activeQuant + ')');
    addLegend('sw-kv', 'GQA KV-Cache: ' + vram.kvCacheGb.toFixed(2) + ' GB (' + vram.kvDtype + ')');
    addLegend('sw-overhead', 'Runtime Overhead: ' + vram.overheadGb.toFixed(2) + ' GB');
    addLegend('sw-limit', 'GPU Usable Limit');

    const gpuMatrix = el('div', 'gpu-matrix');
    for (const gpu of vram.hardwareFit) {
      const isTarget = gpu.usableGb === vram.targetVramGb && (gpu.id !== 'm4-16' || vram.targetVramGb === 12);
      const row = el('article', 'gpu-row' + (isTarget ? ' is-target' : ''));

      const top = el('div', 'gpu-row-top');
      const left = el('div', 'gpu-name-wrap');
      left.append(
        el('span', 'gpu-name', gpu.name),
        el('span', 'vendor-tag', gpu.vendor),
      );
      if (isTarget) left.appendChild(el('span', 'target-tag', 'TARGET'));

      const right = el('div', 'gpu-readout');
      const fitCls = gpu.status === 'FITS' ? 'fit-fits' : gpu.status === 'TIGHT' ? 'fit-tight' : 'fit-oom';
      right.append(
        el('span', null, vram.totalVramGb.toFixed(1) + ' / ' + gpu.usableGb + ' GB (' + Math.round(gpu.utilizationPct) + '%)'),
        el('span', 'fit-pill ' + fitCls, gpu.status),
      );

      top.append(left, right);
      row.append(
        top,
        buildStackedVramSvg(vram, gpu),
        el('div', 'gpu-rec', gpu.recommendation),
      );
      gpuMatrix.appendChild(row);
    }

    // Context x KV Quant comparison table
    const sweepWrap = el('div', 'sweep-wrap');
    const table = el('table', 'sweep-table');
    const thead = el('thead');
    const hRow = el('tr');
    for (const h of ['Context Window', 'FP16 KV (Total)', 'Q8_0 KV (Total)', 'Q4_0 KV (Total)']) {
      hRow.appendChild(el('th', null, h));
    }
    thead.appendChild(hRow);
    const tbody = el('tbody');
    for (const sRow of vram.contextSweep || []) {
      const tr = el('tr');
      tr.appendChild(el('td', null, sRow.label + ' (' + sRow.contextLength.toLocaleString('en-US') + ')'));
      for (const dt of ['FP16', 'Q8_0', 'Q4_0']) {
        const isCurrent = sRow.contextLength === vram.contextLength && dt === vram.kvDtype;
        const tot = sRow.totalGb[dt];
        const kv = sRow.kvGb[dt];
        const cellCls = isCurrent
          ? 'sweep-cell-active'
          : tot > vram.targetVramGb
            ? 'sweep-cell-oom'
            : 'sweep-cell-fits';
        tr.appendChild(el('td', cellCls, kv.toFixed(2) + ' GB (' + tot.toFixed(1) + ' GB)'));
      }
      tbody.appendChild(tr);
    }
    table.append(thead, tbody);
    sweepWrap.appendChild(table);

    hwPanel.append(hwHead, legend, gpuMatrix, sweepWrap);
    resultStage.appendChild(hwPanel);

    // 5. Diagnostic Findings Ledger
    const findPanel = el('section', 'panel-block');
    const fHead = el('div', 'panel-head');
    const fTitleWrap = el('div');
    fTitleWrap.appendChild(el('h3', null, 'Diagnostic Findings Ledger (' + res.findings.length + ')'));

    const filterRow = el('div', 'filter-row');
    const findingsList = el('div', 'findings');
    const severities = ['all', 'critical', 'high', 'medium'];
    for (const sev of severities) {
      const count = sev === 'all' ? res.findings.length : res.findings.filter((f) => f.severity === sev).length;
      const fBtn = el('button', 'filter-btn' + (activeSeverityFilter === sev ? ' is-active' : ''), sev.toUpperCase() + ' (' + count + ')');
      fBtn.type = 'button';
      fBtn.addEventListener('click', () => {
        activeSeverityFilter = sev;
        for (const child of filterRow.children) child.classList.remove('is-active');
        fBtn.classList.add('is-active');
        renderFindingsList(findingsList, res.findings);
      });
      filterRow.appendChild(fBtn);
    }
    fHead.append(fTitleWrap, filterRow);
    renderFindingsList(findingsList, res.findings);
    findPanel.append(fHead, findingsList);
    resultStage.appendChild(findPanel);

    // 6. Recommended Local Inference CLI Card
    if (res.recommendedCli) {
      const cliPanel = el('section', 'panel-block');
      const cliHead = el('div', 'panel-head');
      const copyCliBtn = el('button', 'btn btn-cobalt-outline', 'Copy Launch Flags');
      copyCliBtn.type = 'button';
      copyCliBtn.addEventListener('click', () => {
        copyText(res.recommendedCli, copyCliBtn, 'Copied CLI ✓');
        emitTelemetry('copy_fix', 'xs', 'na', 'fast');
      });
      cliHead.append(el('h3', null, 'Recommended Local Inference Flags (llama.cpp)'), copyCliBtn);
      cliPanel.append(cliHead, el('pre', 'code-block', res.recommendedCli));
      resultStage.appendChild(cliPanel);
    }

    // 7. CI & Coding Agents Snippet Drawer
    const ciPanel = el('section', 'panel-block');
    const ciHead = el('div', 'panel-head');
    ciHead.append(
      el('h3', null, 'Use in CI Pipelines & Coding Agents (CLI · SARIF 2.1.0 · Zero-Dep Node 20+)'),
      el('span', 'meta-pill', 'T554 Dual Runtime'),
    );
    const snippets = [
      {
        title: 'CLI Audit (.gguf / .safetensors / config.json)',
        code: 'node scripts/run-tool-cli.mjs T554 ./models/model.gguf --sarif > t554-vram-audit.sarif.json',
      },
      {
        title: 'PR Markdown Gate Summary',
        code: 'node scripts/run-tool-cli.mjs T554 ./config.json --md',
      },
      {
        title: 'GitHub Action SARIF Upload',
        code: '- run: node scripts/run-tool-cli.mjs T554 ./config.json --sarif > t554.sarif\n- uses: github/codeql-action/upload-sarif@v3\n  with:\n    sarif_file: t554.sarif',
      },
    ];
    const sGrid = el('div', 'snippet-grid');
    for (const s of snippets) {
      const card = el('div', 'snippet-card');
      const sHead = el('div', 'snippet-head');
      const cBtn = el('button', 'btn btn-quiet', 'Copy');
      cBtn.type = 'button';
      cBtn.addEventListener('click', () => {
        copyText(s.code, cBtn, 'Copied ✓');
        emitTelemetry('copy_ci', 'xs', 'na', 'fast');
      });
      sHead.append(el('strong', null, s.title), cBtn);
      card.append(sHead, el('pre', null, s.code));
      sGrid.appendChild(card);
    }
    ciPanel.append(ciHead, sGrid);
    resultStage.appendChild(ciPanel);
  }

  function inspectCurrent(eventType, rawByteSize) {
    const t0 = performance.now();
    try {
      const opts = currentOptions();
      const input = activeBinaryPayload ? activeBinaryPayload.bytes : textarea.value;
      const res = Tool.run(input, opts);
      const elapsed = performance.now() - t0;
      lastResult = res;
      updatePayloadMeta(res);
      renderResults(res);
      const tone = res.case.gate === 'Blocked' ? 'bad' : res.case.gate === 'Ready' ? 'good' : 'warn';
      setStatus(
        res.case.gate + ' · ' + res.vram.totalVramGb.toFixed(2) + ' GB VRAM (' + res.vram.targetFit.status + ' on ' + res.vram.targetVramGb + 'GB) · ' +
        res.findings.length + ' finding(s) in ' + Math.max(1, Math.round(elapsed)) + 'ms · 0 B uploaded',
        tone,
      );
      emitTelemetry(
        eventType || 'sample_run',
        sizeBucket(rawByteSize || (activeBinaryPayload ? activeBinaryPayload.totalFileBytes : textarea.value.length)),
        res.findings.length ? 'findings' : 'clean',
        durBucket(elapsed),
      );
    } catch (err) {
      const elapsed = performance.now() - t0;
      updatePayloadMeta(null);
      setStatus('Parse error: ' + (err && err.message ? err.message : String(err)), 'bad');
      emitTelemetry(eventType || 'sample_run', sizeBucket(rawByteSize || textarea.value.length), 'parse_err', durBucket(elapsed));
    }
  }

  // Event bindings
  textarea.addEventListener('input', () => {
    if (activeBinaryPayload) {
      activeBinaryPayload = null;
      activePresetId = null;
      renderPresetBar();
    }
    updatePayloadMeta(null);
  });

  textarea.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      inspectCurrent('manual_run', textarea.value.length);
    }
  });

  for (const ctrl of [ctrlContext, ctrlKv, ctrlQuant, ctrlGpu]) {
    ctrl.addEventListener('change', () => {
      if (activeBinaryPayload || textarea.value.trim()) {
        inspectCurrent('control_change');
      }
    });
  }

  runBtn.addEventListener('click', () => inspectCurrent(activePresetId ? 'sample_run' : 'manual_run'));

  loadSampleBtn.addEventListener('click', () => loadPreset(spec.presets[0]));

  dlGgufBtn.addEventListener('click', () => {
    const bytes = Tool.buildDemoGgufHeaderBytes();
    downloadBlob('Qwen2.5-32B-Instruct-Q4_K_M.gguf', bytes, 'application/octet-stream');
    emitTelemetry('fixture_dl', 'xs', 'na', 'fast');
    setStatus('Downloaded real GGUF v3 binary header fixture (' + bytes.byteLength + ' B) — drop it right back into the deck to verify!', 'good');
  });

  dlStBtn.addEventListener('click', () => {
    const bytes = Tool.buildDemoSafetensorsHeaderBytes();
    downloadBlob('Qwen2.5-14B-Instruct-BF16.safetensors', bytes, 'application/octet-stream');
    emitTelemetry('fixture_dl', 'xs', 'na', 'fast');
    setStatus('Downloaded real Safetensors binary header fixture (' + bytes.byteLength + ' B).', 'good');
  });

  clearBtn.addEventListener('click', () => {
    activePresetId = null;
    activeBinaryPayload = null;
    activeSourceName = 'config.json';
    lastResult = null;
    textarea.value = '';
    fileInput.value = '';
    updatePayloadMeta(null);
    renderPresetBar();
    resultStage.replaceChildren();
    setStatus('Cleared. Drop a .gguf/.safetensors file or paste HuggingFace config.json.', 'neutral');
  });

  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files[0]) {
      ingestFile(fileInput.files[0]);
    }
  });

  for (const target of [deck, dropzone]) {
    target.addEventListener('dragover', (e) => {
      e.preventDefault();
      deck.classList.add('is-dragover');
    });
    target.addEventListener('dragleave', () => deck.classList.remove('is-dragover'));
    target.addEventListener('drop', (e) => {
      e.preventDefault();
      deck.classList.remove('is-dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        ingestFile(e.dataTransfer.files[0]);
      }
    });
  }

  // Initial seed
  emitTelemetry('view', 'na', 'na', 'fast');
  loadPreset(spec.presets[0]);
})();
