/*
 * T554 GGUF & Safetensors VRAM / License Inspector (absorbs T557 Model License Check & T563 Model Memory Profile) — @bespoke-standalone-v3
 * Zero dependencies, zero external imports, zero network calls.
 * UMD: CommonJS in Node 20+, window.Tool in strict-CSP browsers.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Tool = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const GIB = 1024 * 1024 * 1024;
  const HEADER_SLICE_LIMIT = 2 * 1024 * 1024; // 2 MB zero-copy slice cap
  const GGUF_MAGIC = 0x46554747; // "GGUF" little-endian
  const SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };

  const TOOL_META = {
    id: 'T554',
    slug: 'model-inventory',
    title: 'GGUF & Safetensors VRAM & License Inspector',
    version: '3.5.0',
    acceptedExtensions: ['.gguf', '.safetensors', '.json'],
  };

  // Official GGUF general.file_type enum -> quantization label & empirical bits per weight
  const GGUF_FILE_TYPES = {
    0: { label: 'F32', bpw: 32.0, unquantized: true },
    1: { label: 'F16', bpw: 16.0, unquantized: true },
    2: { label: 'Q4_0', bpw: 4.5, unquantized: false },
    3: { label: 'Q4_1', bpw: 5.0, unquantized: false },
    7: { label: 'Q8_0', bpw: 8.5, unquantized: false },
    8: { label: 'Q5_0', bpw: 5.5, unquantized: false },
    9: { label: 'Q5_1', bpw: 6.0, unquantized: false },
    10: { label: 'Q2_K', bpw: 3.35, unquantized: false },
    11: { label: 'Q3_K_S', bpw: 3.5, unquantized: false },
    12: { label: 'Q3_K_M', bpw: 3.9, unquantized: false },
    13: { label: 'Q3_K_L', bpw: 4.3, unquantized: false },
    14: { label: 'Q4_K_S', bpw: 4.58, unquantized: false },
    15: { label: 'Q4_K_M', bpw: 4.85, unquantized: false },
    16: { label: 'Q5_K_S', bpw: 5.54, unquantized: false },
    17: { label: 'Q5_K_M', bpw: 5.69, unquantized: false },
    18: { label: 'Q6_K', bpw: 6.56, unquantized: false },
    19: { label: 'IQ2_XXS', bpw: 2.06, unquantized: false },
    20: { label: 'IQ2_XS', bpw: 2.31, unquantized: false },
    21: { label: 'Q2_K_S', bpw: 2.96, unquantized: false },
    22: { label: 'IQ3_XS', bpw: 3.3, unquantized: false },
    23: { label: 'IQ3_XXS', bpw: 3.06, unquantized: false },
    24: { label: 'IQ1_S', bpw: 1.56, unquantized: false },
    25: { label: 'IQ4_NL', bpw: 4.5, unquantized: false },
    26: { label: 'IQ3_S', bpw: 3.44, unquantized: false },
    27: { label: 'IQ3_M', bpw: 3.66, unquantized: false },
    28: { label: 'IQ2_S', bpw: 2.5, unquantized: false },
    29: { label: 'IQ2_M', bpw: 2.7, unquantized: false },
    30: { label: 'IQ4_XS', bpw: 4.25, unquantized: false },
    31: { label: 'IQ1_M', bpw: 1.75, unquantized: false },
    32: { label: 'BF16', bpw: 16.0, unquantized: true },
  };

  const WEIGHT_QUANT_BPW = {
    FP32: 32.0,
    F32: 32.0,
    FLOAT32: 32.0,
    FP16: 16.0,
    F16: 16.0,
    FLOAT16: 16.0,
    BF16: 16.0,
    BFLOAT16: 16.0,
    FP8: 8.0,
    F8_E4M3: 8.0,
    F8_E5M2: 8.0,
    Q8_0: 8.5,
    INT8: 8.5,
    Q6_K: 6.56,
    Q5_K_M: 5.69,
    Q5_K_S: 5.54,
    Q5_1: 6.0,
    Q5_0: 5.5,
    Q4_K_M: 4.85,
    Q4_K_S: 4.58,
    Q4_1: 5.0,
    Q4_0: 4.5,
    INT4: 4.5,
    AWQ: 4.5,
    GPTQ: 4.5,
    IQ4_XS: 4.25,
    Q3_K_L: 4.3,
    Q3_K_M: 3.9,
    Q3_K_S: 3.5,
    Q2_K: 3.35,
  };

  const KV_CACHE_BYTES = {
    FP16: 2.0,
    Q8_0: 1.06,
    Q4_0: 0.56,
  };

  const CONTEXT_SWEEP = [4096, 8192, 32768, 131072, 262144];

  const SAFETENSORS_DTYPE_BYTES = {
    F64: 8,
    I64: 8,
    U64: 8,
    F32: 4,
    I32: 4,
    U32: 4,
    F16: 2,
    BF16: 2,
    I16: 2,
    U16: 2,
    F8_E4M3: 1,
    F8_E5M2: 1,
    I8: 1,
    U8: 1,
    BOOL: 1,
  };

  // GGUF metadata value type constants
  const GGUF_TYPE = {
    UINT8: 0,
    INT8: 1,
    UINT16: 2,
    INT16: 3,
    UINT32: 4,
    INT32: 5,
    FLOAT32: 6,
    BOOL: 7,
    STRING: 8,
    ARRAY: 9,
    UINT64: 10,
    INT64: 11,
    FLOAT64: 12,
  };

  const GGUF_SCALAR_SIZE = {
    0: 1,
    1: 1,
    2: 2,
    3: 2,
    4: 4,
    5: 4,
    6: 4,
    7: 1,
    10: 8,
    11: 8,
    12: 8,
  };

  const HARDWARE_TARGETS = [
    { id: 'rtx-4070-12', name: 'RTX 4070 / Laptop 12GB', totalGb: 12, usableGb: 12, vendor: 'CUDA' },
    { id: 'm4-16', name: 'MacBook M4 16GB (12GB usable)', totalGb: 16, usableGb: 12, vendor: 'Metal' },
    { id: 'rtx-4090-24', name: 'RTX 3090 / 4090 24GB', totalGb: 24, usableGb: 24, vendor: 'CUDA' },
    { id: 'rtx-5090-32', name: 'RTX 5090 32GB', totalGb: 32, usableGb: 32, vendor: 'CUDA' },
    { id: 'm4-max-64', name: 'Mac Studio M4 Max 64GB (48GB usable)', totalGb: 64, usableGb: 48, vendor: 'Metal' },
    { id: 'h100-80', name: 'A100 / H100 80GB', totalGb: 80, usableGb: 80, vendor: 'CUDA' },
    { id: 'm4-ultra-128', name: 'M4 Ultra 128GB (96GB usable)', totalGb: 128, usableGb: 96, vendor: 'Metal' },
  ];

  // Presets matching sample.json and spec
  const PRESET_70B_RISK = {
    model_name: 'Llama-3.3-70B-Research-Q4_K_M',
    architectures: ['LlamaForCausalLM'],
    model_type: 'llama',
    num_hidden_layers: 80,
    hidden_size: 8192,
    intermediate_size: 28672,
    num_attention_heads: 64,
    num_key_value_heads: 8,
    head_dim: 128,
    vocab_size: 128256,
    max_position_embeddings: 131072,
    tie_word_embeddings: false,
    torch_dtype: 'bfloat16',
    estimated_params_b: 70.55,
    license: 'cc-by-nc-4.0',
    license_link: 'https://creativecommons.org/licenses/by-nc/4.0/',
    quantization_config: {
      quant_method: 'gguf',
      file_type: 'Q4_K_M',
      bits: 4.85,
    },
    gguf_metadata: {
      'general.architecture': 'llama',
      'general.name': 'Llama-3.3-70B-Research-Q4_K_M',
      'general.file_type': 15,
      'general.quantization_version': 2,
      'general.license': 'cc-by-nc-4.0',
      'llama.block_count': 80,
      'llama.embedding_length': 8192,
      'llama.feed_forward_length': 28672,
      'llama.attention.head_count': 64,
      'llama.attention.head_count_kv': 8,
      'llama.context_length': 131072,
    },
    target_vram_gb: 24,
    context_length: 131072,
    kv_cache_dtype: 'FP16',
  };

  const PRESET_CLEAN_8B = {
    model_name: 'OpenWeight-8B-Instruct-Q4_K_M',
    architectures: ['LlamaForCausalLM'],
    model_type: 'llama',
    num_hidden_layers: 32,
    hidden_size: 4096,
    intermediate_size: 14336,
    num_attention_heads: 32,
    num_key_value_heads: 8,
    head_dim: 128,
    vocab_size: 128256,
    max_position_embeddings: 131072,
    tie_word_embeddings: false,
    torch_dtype: 'bfloat16',
    estimated_params_b: 8.03,
    license: 'apache-2.0',
    license_link: 'https://www.apache.org/licenses/LICENSE-2.0',
    quantization_config: {
      quant_method: 'gguf',
      file_type: 'Q4_K_M',
      bits: 4.85,
    },
    target_vram_gb: 24,
    context_length: 8192,
    kv_cache_dtype: 'Q8_0',
  };

  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder('utf-8', { fatal: false });

  function fail(message) {
    throw new Error(message);
  }

  function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function formatContextLabel(ctx) {
    const n = Number(ctx) || 0;
    if (n >= 1024 && n % 1024 === 0) return String(n / 1024) + 'K';
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
    return String(n);
  }

  function normalizeQuantName(raw) {
    if (raw == null || raw === '') return '';
    const upper = String(raw).trim().toUpperCase().replace(/-/g, '_');
    if (upper === 'BFLOAT16') return 'BF16';
    if (upper === 'FLOAT16') return 'FP16';
    if (upper === 'FLOAT32') return 'FP32';
    return upper;
  }

  function isUnquantizedLabel(quant) {
    const q = normalizeQuantName(quant);
    return q === 'FP32' || q === 'F32' || q === 'FP16' || q === 'F16' || q === 'BF16';
  }

  function bitsPerWeightForQuant(quant, fallbackBits) {
    const q = normalizeQuantName(quant);
    if (WEIGHT_QUANT_BPW[q] != null) return WEIGHT_QUANT_BPW[q];
    if (Number.isFinite(fallbackBits) && fallbackBits > 0) return fallbackBits;
    return 16.0;
  }

  function inferQuantFromFilename(filename) {
    const upper = String(filename || '').toUpperCase();
    const match = upper.match(/\b(IQ4_XS|IQ4_NL|IQ3_XXS|IQ3_XS|IQ3_M|IQ3_S|IQ2_XXS|IQ2_XS|IQ2_M|IQ2_S|Q8_0|Q6_K|Q5_K_M|Q5_K_S|Q5_1|Q5_0|Q4_K_M|Q4_K_S|Q4_1|Q4_0|Q3_K_L|Q3_K_M|Q3_K_S|Q2_K|BF16|FP16|F16|FP32|F32|FP8)\b/);
    return match ? match[1] : '';
  }

  // Deterministic GGUF v3 binary header writer (pure JS, zero deps)
  function buildDemoGgufHeaderBytes(customMeta) {
    const meta = Object.assign(
      {
        architecture: 'qwen2',
        name: 'Qwen2.5-32B-Instruct',
        fileType: 15, // Q4_K_M
        license: 'apache-2.0',
        licenseLink: 'https://www.apache.org/licenses/LICENSE-2.0',
        blockCount: 64,
        embeddingLength: 5120,
        feedForwardLength: 27648,
        headCount: 40,
        headCountKv: 8,
        contextLength: 32768,
        vocabSize: 152064,
        tensorCount: 771,
        rmsEps: 1e-6,
      },
      customMeta || {},
    );

    const arch = meta.architecture;
    const entries = [
      { key: 'general.architecture', type: GGUF_TYPE.STRING, value: arch },
      { key: 'general.name', type: GGUF_TYPE.STRING, value: meta.name },
      { key: 'general.file_type', type: GGUF_TYPE.UINT32, value: meta.fileType },
      { key: 'general.quantization_version', type: GGUF_TYPE.UINT32, value: 2 },
      { key: 'general.license', type: GGUF_TYPE.STRING, value: meta.license },
      { key: 'general.license.link', type: GGUF_TYPE.STRING, value: meta.licenseLink },
      { key: arch + '.block_count', type: GGUF_TYPE.UINT32, value: meta.blockCount },
      { key: arch + '.embedding_length', type: GGUF_TYPE.UINT32, value: meta.embeddingLength },
      { key: arch + '.feed_forward_length', type: GGUF_TYPE.UINT32, value: meta.feedForwardLength },
      { key: arch + '.attention.head_count', type: GGUF_TYPE.UINT32, value: meta.headCount },
      { key: arch + '.attention.head_count_kv', type: GGUF_TYPE.UINT32, value: meta.headCountKv },
      { key: arch + '.attention.layer_norm_rms_epsilon', type: GGUF_TYPE.FLOAT32, value: meta.rmsEps },
      { key: arch + '.context_length', type: GGUF_TYPE.UINT32, value: meta.contextLength },
      { key: arch + '.vocab_size', type: GGUF_TYPE.UINT32, value: meta.vocabSize },
      { key: 'tokenizer.ggml.model', type: GGUF_TYPE.STRING, value: 'gpt2' },
      { key: 'tokenizer.ggml.add_bos_token', type: GGUF_TYPE.BOOL, value: false },
      {
        key: 'tokenizer.ggml.tokens',
        type: GGUF_TYPE.ARRAY,
        elemType: GGUF_TYPE.STRING,
        value: ['<|endoftext|>', '<|im_start|>', '<|im_end|>', '!'],
      },
    ];

    // Compute exact byte size first
    const parts = [];
    function pushU32(v) {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, v >>> 0, true);
      parts.push(b);
    }
    function pushU64(v) {
      const b = new Uint8Array(8);
      new DataView(b.buffer).setBigUint64(0, BigInt(v), true);
      parts.push(b);
    }
    function pushF32(v) {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setFloat32(0, v, true);
      parts.push(b);
    }
    function pushU8(v) {
      parts.push(new Uint8Array([v & 0xff]));
    }
    function pushString(s) {
      const encoded = textEncoder.encode(String(s));
      pushU64(encoded.byteLength);
      parts.push(encoded);
    }

    // Header: magic, version=3, tensor_count, metadata_kv_count
    pushU32(GGUF_MAGIC);
    pushU32(3);
    pushU64(meta.tensorCount);
    pushU64(entries.length);

    for (const item of entries) {
      pushString(item.key);
      pushU32(item.type);
      if (item.type === GGUF_TYPE.STRING) {
        pushString(item.value);
      } else if (item.type === GGUF_TYPE.UINT32) {
        pushU32(item.value);
      } else if (item.type === GGUF_TYPE.FLOAT32) {
        pushF32(item.value);
      } else if (item.type === GGUF_TYPE.BOOL) {
        pushU8(item.value ? 1 : 0);
      } else if (item.type === GGUF_TYPE.ARRAY) {
        pushU32(item.elemType);
        pushU64(item.value.length);
        for (const elem of item.value) {
          if (item.elemType === GGUF_TYPE.STRING) pushString(elem);
          else if (item.elemType === GGUF_TYPE.UINT32) pushU32(elem);
          else if (item.elemType === GGUF_TYPE.FLOAT32) pushF32(elem);
        }
      }
    }

    let totalLen = 0;
    for (const p of parts) totalLen += p.byteLength;
    const out = new Uint8Array(totalLen);
    let cursor = 0;
    for (const p of parts) {
      out.set(p, cursor);
      cursor += p.byteLength;
    }
    return out;
  }

  // Deterministic Safetensors binary header writer representing a 14.77B BF16 model (48 layers, 435 tensors)
  function buildDemoSafetensorsHeaderBytes(customMeta) {
    const cfg = Object.assign(
      {
        modelName: 'Qwen2.5-14B-Instruct-BF16',
        architecture: 'Qwen2ForCausalLM',
        license: 'apache-2.0',
        licenseLink: 'https://www.apache.org/licenses/LICENSE-2.0',
        dtype: 'BF16',
        numLayers: 48,
        hiddenSize: 5120,
        intermediateSize: 13824,
        numHeads: 40,
        numKvHeads: 8,
        headDim: 128,
        vocabSize: 152064,
        contextLength: 32768,
      },
      customMeta || {},
    );

    const elemBytes = SAFETENSORS_DTYPE_BYTES[cfg.dtype] || 2;
    const header = {
      __metadata__: {
        format: 'pt',
        model_name: cfg.modelName,
        architecture: cfg.architecture,
        license: cfg.license,
        license_link: cfg.licenseLink,
        context_length: String(cfg.contextLength),
        num_hidden_layers: String(cfg.numLayers),
        hidden_size: String(cfg.hiddenSize),
        num_attention_heads: String(cfg.numHeads),
        num_key_value_heads: String(cfg.numKvHeads),
        head_dim: String(cfg.headDim),
      },
    };

    let offset = 0;
    function addTensor(name, shape) {
      let elems = 1;
      for (const dim of shape) elems *= dim;
      const bytes = elems * elemBytes;
      header[name] = {
        dtype: cfg.dtype,
        shape,
        data_offsets: [offset, offset + bytes],
      };
      offset += bytes;
    }

    const qDim = cfg.numHeads * cfg.headDim;
    const kvDim = cfg.numKvHeads * cfg.headDim;
    addTensor('model.embed_tokens.weight', [cfg.vocabSize, cfg.hiddenSize]);
    for (let i = 0; i < cfg.numLayers; i += 1) {
      const p = 'model.layers.' + i;
      addTensor(p + '.self_attn.q_proj.weight', [qDim, cfg.hiddenSize]);
      addTensor(p + '.self_attn.k_proj.weight', [kvDim, cfg.hiddenSize]);
      addTensor(p + '.self_attn.v_proj.weight', [kvDim, cfg.hiddenSize]);
      addTensor(p + '.self_attn.o_proj.weight', [cfg.hiddenSize, qDim]);
      addTensor(p + '.mlp.gate_proj.weight', [cfg.intermediateSize, cfg.hiddenSize]);
      addTensor(p + '.mlp.up_proj.weight', [cfg.intermediateSize, cfg.hiddenSize]);
      addTensor(p + '.mlp.down_proj.weight', [cfg.hiddenSize, cfg.intermediateSize]);
      addTensor(p + '.input_layernorm.weight', [cfg.hiddenSize]);
      addTensor(p + '.post_attention_layernorm.weight', [cfg.hiddenSize]);
    }
    addTensor('model.norm.weight', [cfg.hiddenSize]);
    addTensor('lm_head.weight', [cfg.vocabSize, cfg.hiddenSize]);

    const jsonBytes = textEncoder.encode(JSON.stringify(header));
    const out = new Uint8Array(8 + jsonBytes.byteLength);
    new DataView(out.buffer).setBigUint64(0, BigInt(jsonBytes.byteLength), true);
    out.set(jsonBytes, 8);
    return out;
  }

  function toArrayBufferView(input) {
    if (input instanceof ArrayBuffer) {
      return { buffer: input, byteOffset: 0, byteLength: input.byteLength };
    }
    if (ArrayBuffer.isView(input)) {
      return { buffer: input.buffer, byteOffset: input.byteOffset, byteLength: input.byteLength };
    }
    fail('Binary parser requires an ArrayBuffer or TypedArray.');
  }

  function estimateParamsFromArch(archInfo) {
    const nLayers = Number(archInfo.nLayers) || 0;
    const hiddenSize = Number(archInfo.hiddenSize) || 0;
    const nHeads = Number(archInfo.nHeads) || 0;
    const nKvHeads = Number(archInfo.nKvHeads) || nHeads;
    const headDim = Number(archInfo.headDim) || (hiddenSize && nHeads ? Math.round(hiddenSize / nHeads) : 128);
    const ffnDim = Number(archInfo.ffnDim) || Math.round(hiddenSize * 2.75);
    const vocabSize = Number(archInfo.vocabSize) || 32000;
    const experts = Number(archInfo.expertCount) > 1 ? Number(archInfo.expertCount) : 1;
    const tieEmbeddings = Boolean(archInfo.tieEmbeddings);

    if (!nLayers || !hiddenSize) return 0;

    const embParams = (tieEmbeddings ? 1 : 2) * vocabSize * hiddenSize;
    const qDim = nHeads > 0 ? nHeads * headDim : hiddenSize;
    const kvDim = nKvHeads > 0 ? nKvHeads * headDim : qDim;
    const attnPerLayer = 2 * qDim * hiddenSize + 2 * kvDim * hiddenSize;
    const ffnPerLayer = 3 * hiddenSize * ffnDim * experts;
    const normPerLayer = 2 * hiddenSize;

    return embParams + nLayers * (attnPerLayer + ffnPerLayer + normPerLayer);
  }

  // Real zero-copy .gguf v2/v3 Binary Header Parser
  function parseGgufHeader(arrayBuffer, totalFileBytes, filename) {
    const viewInfo = toArrayBufferView(arrayBuffer);
    const limit = Math.min(viewInfo.byteLength, HEADER_SLICE_LIMIT);
    if (limit < 24) fail('GGUF header is truncated (< 24 bytes).');

    const view = new DataView(viewInfo.buffer, viewInfo.byteOffset, limit);
    const bytes = new Uint8Array(viewInfo.buffer, viewInfo.byteOffset, limit);

    const magic = view.getUint32(0, true);
    if (magic !== GGUF_MAGIC) {
      fail('Invalid GGUF magic header (expected 0x46554747 "GGUF").');
    }

    const version = view.getUint32(4, true);
    if (version !== 2 && version !== 3) {
      fail('Unsupported GGUF version ' + version + ' (supported: v2, v3).');
    }

    const tensorCount = Number(view.getBigUint64(8, true));
    const kvCount = Number(view.getBigUint64(16, true));
    if (!Number.isFinite(kvCount) || kvCount < 0 || kvCount > 500000) {
      fail('Corrupted GGUF metadata KV count.');
    }

    let offset = 24;
    let truncatedHeader = false;

    function ensure(n) {
      if (offset + n > limit) {
        truncatedHeader = true;
        return false;
      }
      return true;
    }

    function readU64() {
      if (!ensure(8)) return null;
      const val = Number(view.getBigUint64(offset, true));
      offset += 8;
      return val;
    }

    function readString(skipDecode) {
      const len = readU64();
      if (len == null) return null;
      if (len > limit - offset) {
        truncatedHeader = true;
        offset = limit;
        return null;
      }
      if (skipDecode) {
        offset += len;
        return '';
      }
      const str = textDecoder.decode(bytes.subarray(offset, offset + len));
      offset += len;
      return str;
    }

    function readScalar(typeCode) {
      const size = GGUF_SCALAR_SIZE[typeCode];
      if (!size || !ensure(size)) return null;
      let val;
      switch (typeCode) {
        case GGUF_TYPE.UINT8: val = view.getUint8(offset); break;
        case GGUF_TYPE.INT8: val = view.getInt8(offset); break;
        case GGUF_TYPE.UINT16: val = view.getUint16(offset, true); break;
        case GGUF_TYPE.INT16: val = view.getInt16(offset, true); break;
        case GGUF_TYPE.UINT32: val = view.getUint32(offset, true); break;
        case GGUF_TYPE.INT32: val = view.getInt32(offset, true); break;
        case GGUF_TYPE.FLOAT32: val = view.getFloat32(offset, true); break;
        case GGUF_TYPE.BOOL: val = view.getUint8(offset) !== 0; break;
        case GGUF_TYPE.UINT64: val = Number(view.getBigUint64(offset, true)); break;
        case GGUF_TYPE.INT64: val = Number(view.getBigInt64(offset, true)); break;
        case GGUF_TYPE.FLOAT64: val = view.getFloat64(offset, true); break;
        default: return null;
      }
      offset += size;
      return val;
    }

    function readValue(typeCode, keyName, depth) {
      if (depth > 4) fail('Excessive GGUF array nesting depth.');
      if (typeCode === GGUF_TYPE.STRING) return readString(false);
      if (GGUF_SCALAR_SIZE[typeCode]) return readScalar(typeCode);
      if (typeCode === GGUF_TYPE.ARRAY) {
        if (!ensure(12)) return null;
        const elemType = view.getUint32(offset, true);
        offset += 4;
        const count = readU64();
        if (count == null) return null;

        const isLargeArray = count > 64 || /^tokenizer\.ggml\./i.test(keyName || '');
        if (GGUF_SCALAR_SIZE[elemType]) {
          const stride = GGUF_SCALAR_SIZE[elemType];
          const byteSpan = count * stride;
          if (isLargeArray) {
            if (offset + byteSpan > limit) {
              truncatedHeader = true;
              offset = limit;
            } else {
              offset += byteSpan;
            }
            return { __arraySkipped: true, elemType, count };
          }
          const arr = [];
          for (let i = 0; i < count; i += 1) {
            const v = readScalar(elemType);
            if (truncatedHeader) break;
            arr.push(v);
          }
          return arr;
        }

        if (elemType === GGUF_TYPE.STRING) {
          if (isLargeArray) {
            for (let i = 0; i < count; i += 1) {
              const s = readString(true);
              if (s === null || truncatedHeader) break;
            }
            return { __arraySkipped: true, elemType, count };
          }
          const arr = [];
          for (let i = 0; i < count; i += 1) {
            const s = readString(false);
            if (s === null || truncatedHeader) break;
            arr.push(s);
          }
          return arr;
        }

        const nested = [];
        for (let i = 0; i < count; i += 1) {
          const item = readValue(elemType, keyName, depth + 1);
          if (truncatedHeader) break;
          if (!isLargeArray) nested.push(item);
        }
        return isLargeArray ? { __arraySkipped: true, elemType, count } : nested;
      }
      fail('Unknown GGUF metadata value type: ' + typeCode);
    }

    const kv = {};
    let parsedKvCount = 0;
    for (let i = 0; i < kvCount; i += 1) {
      const key = readString(false);
      if (key === null || truncatedHeader) break;
      if (!ensure(4)) break;
      const valType = view.getUint32(offset, true);
      offset += 4;
      const val = readValue(valType, key, 0);
      if (val !== null) {
        kv[key] = val;
        parsedKvCount += 1;
      }
      if (truncatedHeader) break;
    }

    const arch = String(kv['general.architecture'] || 'llama').toLowerCase();
    const fileTypeCode = kv['general.file_type'];
    const fileTypeInfo = GGUF_FILE_TYPES[fileTypeCode] || null;
    const quantLabel = (fileTypeInfo && fileTypeInfo.label) || inferQuantFromFilename(filename) || 'Q4_K_M';
    const bpw = (fileTypeInfo && fileTypeInfo.bpw) || bitsPerWeightForQuant(quantLabel, 4.85);

    const nLayers = Number(kv[arch + '.block_count'] || kv['llama.block_count'] || 0);
    const hiddenSize = Number(kv[arch + '.embedding_length'] || kv['llama.embedding_length'] || 0);
    const nHeads = Number(kv[arch + '.attention.head_count'] || kv['llama.attention.head_count'] || 0);
    const nKvHeads = Number(kv[arch + '.attention.head_count_kv'] || kv['llama.attention.head_count_kv'] || nHeads || 0);
    const headDim = Number(
      kv[arch + '.attention.key_length'] ||
      kv[arch + '.attention.value_length'] ||
      (hiddenSize && nHeads ? Math.round(hiddenSize / nHeads) : 128),
    );
    const ffnDim = Number(kv[arch + '.feed_forward_length'] || (hiddenSize ? Math.round(hiddenSize * 2.75) : 0));
    const contextLength = Number(kv[arch + '.context_length'] || kv['llama.context_length'] || 8192);
    const tokensMeta = kv['tokenizer.ggml.tokens'];
    const vocabSize = Number(
      kv[arch + '.vocab_size'] ||
      (tokensMeta && tokensMeta.__arraySkipped ? tokensMeta.count : Array.isArray(tokensMeta) ? tokensMeta.length : 0) ||
      32000,
    );
    const expertCount = Number(kv[arch + '.expert_count'] || 0);

    let estimatedParams = Number(kv['general.parameter_count'] || 0);
    if (!estimatedParams) {
      estimatedParams = estimateParamsFromArch({
        nLayers,
        hiddenSize,
        nHeads,
        nKvHeads,
        headDim,
        ffnDim,
        vocabSize,
        expertCount,
        tieEmbeddings: false,
      });
    }

    const declaredTotalBytes = Number(totalFileBytes) || 0;
    // Only treat totalFileBytes as full model weights if it looks like a real model file (> 50 MB)
    const exactWeightsBytes = declaredTotalBytes >= 50 * 1024 * 1024 ? declaredTotalBytes : 0;

    return {
      format: 'gguf',
      formatLabel: 'GGUF v' + version + ' Binary',
      version,
      tensorCount,
      kvCount,
      parsedKvCount,
      truncatedHeader,
      bytesRead: limit,
      totalFileBytes: declaredTotalBytes || viewInfo.byteLength,
      modelName: String(kv['general.name'] || filename || 'Unnamed GGUF Model'),
      architecture: arch,
      quantization: quantLabel,
      fileTypeCode: fileTypeCode != null ? fileTypeCode : null,
      bitsPerWeight: bpw,
      license: String(kv['general.license'] || kv['general.license.name'] || '').trim(),
      licenseLink: String(kv['general.license.link'] || '').trim(),
      nLayers,
      hiddenSize,
      nHeads,
      nKvHeads,
      headDim,
      ffnDim,
      vocabSize,
      expertCount,
      maxPositionEmbeddings: contextLength,
      contextLength,
      estimatedParams,
      estimatedParamsB: round2(estimatedParams / 1e9),
      exactWeightsBytes,
      kv,
    };
  }

  // Real zero-copy .safetensors Binary Header Parser
  function parseSafetensorsHeader(arrayBuffer, totalFileBytes, filename) {
    const viewInfo = toArrayBufferView(arrayBuffer);
    const limit = Math.min(viewInfo.byteLength, HEADER_SLICE_LIMIT);
    if (limit < 10) fail('Safetensors header is truncated (< 10 bytes).');

    const view = new DataView(viewInfo.buffer, viewInfo.byteOffset, limit);
    const bytes = new Uint8Array(viewInfo.buffer, viewInfo.byteOffset, limit);

    const headerLenBig = view.getBigUint64(0, true);
    const headerLen = Number(headerLenBig);
    if (!Number.isFinite(headerLen) || headerLen <= 1 || headerLen > 100 * 1024 * 1024) {
      fail('Invalid Safetensors 8-byte header length: ' + String(headerLenBig));
    }
    if (8 + headerLen > limit) {
      fail('Safetensors JSON header (' + headerLen + ' bytes) exceeds 2 MB slice or buffer length (' + limit + ' bytes).');
    }

    const jsonText = textDecoder.decode(bytes.subarray(8, 8 + headerLen));
    let headerObj;
    try {
      headerObj = JSON.parse(jsonText);
    } catch (err) {
      fail('Safetensors header is not valid UTF-8 JSON: ' + err.message);
    }
    if (!headerObj || typeof headerObj !== 'object' || Array.isArray(headerObj)) {
      fail('Safetensors header must be a JSON object.');
    }

    const meta = (headerObj.__metadata__ && typeof headerObj.__metadata__ === 'object') ? headerObj.__metadata__ : {};
    let tensorCount = 0;
    let totalParams = 0;
    let totalTensorBytes = 0;
    const dtypeBreakdown = {};
    const layerIndices = new Set();
    let inferredVocab = 0;
    let inferredHidden = 0;
    let inferredQDim = 0;
    let inferredKvDim = 0;
    let inferredFfn = 0;
    let hasLmHead = false;

    for (const [tName, spec] of Object.entries(headerObj)) {
      if (tName === '__metadata__' || !spec || typeof spec !== 'object') continue;
      const dtype = normalizeQuantName(spec.dtype || 'F16');
      const shape = Array.isArray(spec.shape) ? spec.shape : [];
      const bpe = SAFETENSORS_DTYPE_BYTES[dtype] || 2;
      let elems = shape.length ? 1 : 0;
      for (const dim of shape) elems *= Number(dim) || 0;

      let tBytes = elems * bpe;
      if (Array.isArray(spec.data_offsets) && spec.data_offsets.length === 2) {
        const span = Number(spec.data_offsets[1]) - Number(spec.data_offsets[0]);
        if (Number.isFinite(span) && span > 0) tBytes = span;
      }

      tensorCount += 1;
      totalParams += elems;
      totalTensorBytes += tBytes;
      if (!dtypeBreakdown[dtype]) dtypeBreakdown[dtype] = { tensors: 0, params: 0, bytes: 0 };
      dtypeBreakdown[dtype].tensors += 1;
      dtypeBreakdown[dtype].params += elems;
      dtypeBreakdown[dtype].bytes += tBytes;

      const layerMatch = tName.match(/(?:layers|h|blocks)\.(\d+)\./);
      if (layerMatch) layerIndices.add(Number(layerMatch[1]));

      if (/embed_tokens\.weight$|wte\.weight$/i.test(tName) && shape.length === 2) {
        inferredVocab = Math.max(shape[0], shape[1]);
        inferredHidden = Math.min(shape[0], shape[1]);
      } else if (/lm_head\.weight$/i.test(tName)) {
        hasLmHead = true;
      } else if (/q_proj\.weight$/i.test(tName) && shape.length === 2 && !inferredQDim) {
        inferredQDim = shape[0];
        if (!inferredHidden) inferredHidden = shape[1];
      } else if (/k_proj\.weight$/i.test(tName) && shape.length === 2 && !inferredKvDim) {
        inferredKvDim = shape[0];
      } else if (/(?:gate_proj|up_proj|fc1)\.weight$/i.test(tName) && shape.length === 2 && !inferredFfn) {
        inferredFfn = shape[0];
      }
    }

    if (tensorCount === 0) fail('Safetensors header contains zero tensor entries.');

    // Dominant dtype by byte weight
    let dominantDtype = 'BF16';
    let maxBytes = -1;
    for (const [dt, stats] of Object.entries(dtypeBreakdown)) {
      if (stats.bytes > maxBytes) {
        maxBytes = stats.bytes;
        dominantDtype = dt;
      }
    }

    const nLayers = Number(meta.num_hidden_layers) || (layerIndices.size ? Math.max(...layerIndices) + 1 : 32);
    const hiddenSize = Number(meta.hidden_size) || inferredHidden || 4096;
    const headDim = Number(meta.head_dim) || 128;
    const nHeads = Number(meta.num_attention_heads) || (inferredQDim ? Math.max(1, Math.round(inferredQDim / headDim)) : Math.max(1, Math.round(hiddenSize / headDim)));
    const nKvHeads = Number(meta.num_key_value_heads) || (inferredKvDim ? Math.max(1, Math.round(inferredKvDim / headDim)) : nHeads);
    const contextLength = Number(meta.context_length || meta.max_position_embeddings) || 32768;

    const declaredTotalBytes = Number(totalFileBytes) || 0;
    const exactWeightsBytes = totalTensorBytes > 0 ? totalTensorBytes : declaredTotalBytes;

    return {
      format: 'safetensors',
      formatLabel: 'Safetensors Binary',
      headerBytes: headerLen,
      bytesRead: limit,
      totalFileBytes: declaredTotalBytes || (8 + headerLen + totalTensorBytes),
      tensorCount,
      dtypeBreakdown,
      modelName: String(meta.model_name || meta.name || filename || 'Unnamed Safetensors Model'),
      architecture: String(meta.architecture || meta.model_type || 'transformer'),
      quantization: dominantDtype,
      bitsPerWeight: (totalTensorBytes * 8) / Math.max(1, totalParams),
      license: String(meta.license || '').trim(),
      licenseLink: String(meta.license_link || '').trim(),
      nLayers,
      hiddenSize,
      nHeads,
      nKvHeads,
      headDim,
      ffnDim: inferredFfn || Math.round(hiddenSize * 2.75),
      vocabSize: inferredVocab || 32000,
      tieEmbeddings: !hasLmHead,
      maxPositionEmbeddings: contextLength,
      contextLength,
      estimatedParams: totalParams,
      estimatedParamsB: round2(totalParams / 1e9),
      exactWeightsBytes,
      metadata: meta,
    };
  }

  // Parse HuggingFace config.json (+ optional gguf_metadata)
  function parseHfConfigObject(obj, filename) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      fail('Model specification must be a JSON object.');
    }

    const ggufMeta = (obj.gguf_metadata && typeof obj.gguf_metadata === 'object') ? obj.gguf_metadata : {};
    const archFromList = Array.isArray(obj.architectures) && obj.architectures[0] ? String(obj.architectures[0]) : '';
    const arch = String(
      ggufMeta['general.architecture'] ||
      obj.model_type ||
      archFromList ||
      '',
    ).trim();

    const nLayers = Number(
      obj.num_hidden_layers ??
      obj.n_layer ??
      ggufMeta[arch + '.block_count'] ??
      ggufMeta['llama.block_count'] ??
      0,
    );
    const hiddenSize = Number(
      obj.hidden_size ??
      obj.n_embd ??
      obj.d_model ??
      ggufMeta[arch + '.embedding_length'] ??
      ggufMeta['llama.embedding_length'] ??
      0,
    );
    const nHeads = Number(
      obj.num_attention_heads ??
      obj.n_head ??
      ggufMeta[arch + '.attention.head_count'] ??
      ggufMeta['llama.attention.head_count'] ??
      0,
    );

    if (!arch && !nLayers && !hiddenSize) {
      fail('Unrecognized JSON: expected HuggingFace config.json keys (`num_hidden_layers`, `hidden_size`, `model_type`, `architectures`) or GGUF/Safetensors binary header.');
    }
    if (!Number.isFinite(nLayers) || nLayers <= 0 || !Number.isFinite(hiddenSize) || hiddenSize <= 0) {
      fail('Model config requires positive numeric `num_hidden_layers` and `hidden_size`.');
    }

    const effHeads = nHeads > 0 ? nHeads : Math.max(1, Math.round(hiddenSize / 128));
    const nKvHeads = Number(
      obj.num_key_value_heads ??
      ggufMeta[arch + '.attention.head_count_kv'] ??
      ggufMeta['llama.attention.head_count_kv'] ??
      effHeads,
    );
    const headDim = Number(obj.head_dim || Math.round(hiddenSize / effHeads) || 128);
    const ffnDim = Number(
      obj.intermediate_size ??
      ggufMeta[arch + '.feed_forward_length'] ??
      Math.round(hiddenSize * 2.75),
    );
    const vocabSize = Number(obj.vocab_size || 32000);
    const maxPos = Number(
      obj.max_position_embeddings ??
      ggufMeta[arch + '.context_length'] ??
      ggufMeta['llama.context_length'] ??
      8192,
    );
    const activeCtx = Number(obj.context_length || maxPos || 8192);
    const tieEmbeddings = Boolean(obj.tie_word_embeddings);
    const expertCount = Number(obj.num_local_experts || obj.num_experts || 0);

    // Determine quantization & bits per weight
    let quantLabel = '';
    let bpw = null;
    const qCfg = obj.quantization_config && typeof obj.quantization_config === 'object' ? obj.quantization_config : null;
    if (ggufMeta['general.file_type'] != null && GGUF_FILE_TYPES[ggufMeta['general.file_type']]) {
      quantLabel = GGUF_FILE_TYPES[ggufMeta['general.file_type']].label;
      bpw = GGUF_FILE_TYPES[ggufMeta['general.file_type']].bpw;
    }
    if (!quantLabel && qCfg) {
      if (qCfg.file_type) quantLabel = normalizeQuantName(qCfg.file_type);
      else if (qCfg.bits && qCfg.quant_method) {
        const m = String(qCfg.quant_method).toUpperCase();
        quantLabel = Number(qCfg.bits) <= 4 ? (m === 'AWQ' || m === 'GPTQ' ? m : 'Q4_K_M') : Number(qCfg.bits) <= 8 ? 'Q8_0' : 'FP16';
      } else if (qCfg.bits) {
        quantLabel = Number(qCfg.bits) <= 4 ? 'Q4_K_M' : Number(qCfg.bits) <= 8 ? 'Q8_0' : 'FP16';
      }
      if (Number.isFinite(Number(qCfg.bits)) && Number(qCfg.bits) > 0) {
        bpw = bpw || (WEIGHT_QUANT_BPW[quantLabel] || Number(qCfg.bits));
      }
    }
    if (!quantLabel && obj.torch_dtype) {
      quantLabel = normalizeQuantName(obj.torch_dtype);
    }
    if (!quantLabel) quantLabel = inferQuantFromFilename(obj.model_name || filename) || 'BF16';
    bpw = bpw || bitsPerWeightForQuant(quantLabel, 16.0);

    let estimatedParams = 0;
    if (Number.isFinite(Number(obj.estimated_params_b)) && Number(obj.estimated_params_b) > 0) {
      estimatedParams = Number(obj.estimated_params_b) * 1e9;
    } else {
      estimatedParams = estimateParamsFromArch({
        nLayers,
        hiddenSize,
        nHeads: effHeads,
        nKvHeads,
        headDim,
        ffnDim,
        vocabSize,
        expertCount,
        tieEmbeddings,
      });
    }

    const license = String(obj.license || ggufMeta['general.license'] || '').trim();
    const licenseLink = String(obj.license_link || ggufMeta['general.license.link'] || '').trim();

    return {
      format: 'hf-config-json',
      formatLabel: Object.keys(ggufMeta).length ? 'HF config.json + GGUF Metadata' : 'HuggingFace config.json',
      modelName: String(obj.model_name || ggufMeta['general.name'] || archFromList || filename || 'Local Model'),
      architecture: arch || 'transformer',
      quantization: quantLabel,
      bitsPerWeight: bpw,
      license,
      licenseLink,
      nLayers,
      hiddenSize,
      nHeads: effHeads,
      nKvHeads,
      headDim,
      ffnDim,
      vocabSize,
      expertCount,
      tieEmbeddings,
      maxPositionEmbeddings: maxPos,
      contextLength: activeCtx,
      estimatedParams,
      estimatedParamsB: round2(estimatedParams / 1e9),
      exactWeightsBytes: Number(obj.file_size_bytes) >= 50 * 1024 * 1024 ? Number(obj.file_size_bytes) : 0,
      defaultTargetVramGb: Number(obj.target_vram_gb) || 24,
      defaultKvCacheDtype: KV_CACHE_BYTES[String(obj.kv_cache_dtype || '').toUpperCase()] ? String(obj.kv_cache_dtype).toUpperCase() : 'FP16',
    };
  }

  function isGgufBinary(bytes) {
    return bytes && bytes.byteLength >= 4 &&
      bytes[0] === 0x47 && bytes[1] === 0x47 && bytes[2] === 0x55 && bytes[3] === 0x46;
  }

  function isSafetensorsBinary(bytes, filename) {
    if (!bytes || bytes.byteLength < 10) return false;
    if (/\.safetensors$/i.test(filename || '')) return true;
    // Byte 8 should be '{' (0x7B) and first 8 bytes should be a plausible LE uint64 header length
    if (bytes[8] !== 0x7b) return false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 16));
    const headerLen = Number(view.getBigUint64(0, true));
    return headerLen >= 2 && headerLen <= 100 * 1024 * 1024 && (8 + headerLen <= bytes.byteLength);
  }

  function stripJsonCommentsAndTrailingCommas(str) {
    let out = '';
    let inStr = false;
    let esc = false;
    for (let i = 0; i < str.length; i += 1) {
      const ch = str[i];
      const next = str[i + 1];
      if (inStr) {
        out += ch;
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        out += ch;
        continue;
      }
      if (ch === '/' && next === '/') {
        while (i < str.length && str[i] !== '\n') i += 1;
        out += '\n';
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < str.length && !(str[i] === '*' && str[i + 1] === '/')) i += 1;
        i += 1;
        continue;
      }
      out += ch;
    }
    return out.replace(/,\s*([}\]])/g, '$1');
  }

  function parseExternalFormat(raw, filename, totalFileBytes) {
    if (raw == null) fail('Input is empty. Provide a .gguf, .safetensors, or HuggingFace config.json.');

    if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
      const info = toArrayBufferView(raw);
      const slice = new Uint8Array(info.buffer, info.byteOffset, Math.min(info.byteLength, HEADER_SLICE_LIMIT));
      if (isGgufBinary(slice)) {
        const modelMeta = parseGgufHeader(slice, totalFileBytes || info.byteLength, filename || 'model.gguf');
        return { kind: 'gguf', modelMeta, filename: filename || 'model.gguf' };
      }
      if (isSafetensorsBinary(slice, filename)) {
        const modelMeta = parseSafetensorsHeader(slice, totalFileBytes || info.byteLength, filename || 'model.safetensors');
        return { kind: 'safetensors', modelMeta, filename: filename || 'model.safetensors' };
      }
      // Fallback: decode UTF-8 text from bytes (e.g. CLI passing sample.json or config.json bytes)
      const decoded = textDecoder.decode(slice);
      return parseExternalFormat(decoded, filename, totalFileBytes);
    }

    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) fail('Empty input provided. Load a preset, drop a .gguf/.safetensors file, or paste config.json.');
      let parsed;
      try {
        parsed = JSON.parse(stripJsonCommentsAndTrailingCommas(trimmed));
      } catch (err) {
        fail('Invalid JSON/JSONC input: ' + err.message);
      }
      if (parsed && parsed.appId === 'T554' && parsed.input) {
        parsed = parsed.input;
      }
      const modelMeta = parseHfConfigObject(parsed, filename || 'config.json');
      return { kind: 'hf-config-json', modelMeta, filename: filename || 'config.json', rawText: trimmed };
    }

    if (typeof raw === 'object') {
      const unwrapped = raw.appId === 'T554' && raw.input ? raw.input : raw;
      if (unwrapped.format === 'gguf' || unwrapped.format === 'safetensors' || unwrapped.format === 'hf-config-json') {
        return { kind: unwrapped.format, modelMeta: unwrapped, filename: filename || unwrapped.modelName || 'model' };
      }
      const modelMeta = parseHfConfigObject(unwrapped, filename || 'config.json');
      return { kind: 'hf-config-json', modelMeta, filename: filename || 'config.json' };
    }

    fail('Unsupported input type.');
  }

  // Exact Weights + GQA KV-Cache VRAM & Hardware Fit Calculator
  function computeVramProfile(modelMeta, options) {
    const opts = options || {};
    const nLayers = Number(modelMeta.nLayers) || 0;
    const nHeads = Number(modelMeta.nHeads) || 0;
    const nKvHeads = Number(modelMeta.nKvHeads) || nHeads || 0;
    const headDim = Number(modelMeta.headDim) || 128;
    const params = Number(modelMeta.estimatedParams) || (Number(modelMeta.estimatedParamsB) || 0) * 1e9;

    const contextLength = Number(opts.contextLength || modelMeta.contextLength || modelMeta.maxPositionEmbeddings || 8192);
    const kvDtype = KV_CACHE_BYTES[String(opts.kvCacheDtype || opts.kvDtype || modelMeta.defaultKvCacheDtype || 'FP16').toUpperCase()]
      ? String(opts.kvCacheDtype || opts.kvDtype || modelMeta.defaultKvCacheDtype || 'FP16').toUpperCase()
      : 'FP16';
    const kvBytesPerElem = KV_CACHE_BYTES[kvDtype];

    const quantOverride = opts.weightQuant && String(opts.weightQuant).toUpperCase() !== 'AUTO'
      ? normalizeQuantName(opts.weightQuant)
      : '';
    const activeQuant = quantOverride || normalizeQuantName(modelMeta.quantization) || 'BF16';
    const activeBpw = quantOverride
      ? bitsPerWeightForQuant(quantOverride, 4.85)
      : (Number(modelMeta.bitsPerWeight) || bitsPerWeightForQuant(activeQuant, 16.0));

    let weightsBytes;
    let weightsSource;
    if (!quantOverride && Number(modelMeta.exactWeightsBytes) > 0) {
      weightsBytes = Number(modelMeta.exactWeightsBytes);
      weightsSource = modelMeta.format === 'safetensors' ? 'exact-tensor-sum' : 'exact-file-bytes';
    } else {
      weightsBytes = (params * activeBpw) / 8;
      weightsSource = quantOverride ? 'quant-override' : 'arch-param-estimate';
    }
    const weightsGb = weightsBytes / GIB;

    // Exact GQA KV-Cache formula: 2 * n_layers * n_kv_heads * head_dim * contextLen * kvBytesPerElem
    const kvBytesPerToken = 2 * nLayers * nKvHeads * headDim * kvBytesPerElem;
    const kvBytes = kvBytesPerToken * contextLength;
    const kvCacheGb = kvBytes / GIB;

    // Activation & CUDA/Metal Runtime Overhead: ~0.8 GB + 5% buffer
    const overheadGb = 0.8 + 0.05 * (weightsGb + kvCacheGb);
    const totalVramGb = weightsGb + kvCacheGb + overheadGb;

    // Context sweep across [4K, 8K, 32K, 128K, 262K] x [FP16, Q8_0, Q4_0]
    const contextSweep = CONTEXT_SWEEP.map((ctx) => {
      const row = { contextLength: ctx, label: formatContextLabel(ctx), kvGb: {}, totalGb: {} };
      for (const dt of ['FP16', 'Q8_0', 'Q4_0']) {
        const kv = (2 * nLayers * nKvHeads * headDim * ctx * KV_CACHE_BYTES[dt]) / GIB;
        const ov = 0.8 + 0.05 * (weightsGb + kv);
        row.kvGb[dt] = round2(kv);
        row.totalGb[dt] = round2(weightsGb + kv + ov);
      }
      return row;
    });

    // Helper: suggest smallest quantization or context cap that fits usableGb
    function recommendForGpu(usableGb) {
      if (totalVramGb <= usableGb) {
        const headroom = usableGb - totalVramGb;
        return headroom < usableGb * 0.12
          ? 'Tight fit (' + headroom.toFixed(1) + ' GB free) — consider Q8_0 KV cache for stability'
          : 'Fits cleanly (' + headroom.toFixed(1) + ' GB headroom)';
      }

      const budgetBeforeBuffer = (usableGb - 0.8) / 1.05;
      const availForKv = budgetBeforeBuffer - weightsGb;

      // Check if quantizing KV cache alone fixes OOM
      if (kvDtype === 'FP16') {
        const kvQ8 = (2 * nLayers * nKvHeads * headDim * contextLength * KV_CACHE_BYTES.Q8_0) / GIB;
        if (weightsGb + kvQ8 + 0.8 + 0.05 * (weightsGb + kvQ8) <= usableGb) {
          return 'Use --cache-type-k q8_0 --cache-type-v q8_0 to fit ' + formatContextLabel(contextLength);
        }
      }
      if (kvDtype !== 'Q4_0') {
        const kvQ4 = (2 * nLayers * nKvHeads * headDim * contextLength * KV_CACHE_BYTES.Q4_0) / GIB;
        if (weightsGb + kvQ4 + 0.8 + 0.05 * (weightsGb + kvQ4) <= usableGb) {
          return 'Use --cache-type-k q4_0 --cache-type-v q4_0 to fit ' + formatContextLabel(contextLength);
        }
      }

      if (availForKv > 0 && kvBytesPerToken > 0) {
        const maxCtxTokens = Math.floor((availForKv * GIB) / kvBytesPerToken);
        if (maxCtxTokens >= 2048) {
          const roundedK = Math.floor(maxCtxTokens / 1024);
          return 'Cap context <= ' + roundedK + 'K tokens (or quantize KV cache)';
        }
      }

      // Check if dropping weight quantization fits with at least 8K context
      const candidates = ['Q6_K', 'Q4_K_M', 'Q3_K_M', 'Q2_K'];
      for (const q of candidates) {
        if (WEIGHT_QUANT_BPW[q] >= activeBpw) continue;
        const candW = (params * WEIGHT_QUANT_BPW[q] / 8) / GIB;
        const candKv8k = (2 * nLayers * nKvHeads * headDim * Math.min(contextLength, 8192) * KV_CACHE_BYTES.Q8_0) / GIB;
        if (candW + candKv8k + 0.8 + 0.05 * (candW + candKv8k) <= usableGb) {
          return 'Drop weights ' + activeQuant + ' → ' + q + ' (~' + candW.toFixed(1) + ' GB)';
        }
      }

      const gpusNeeded = Math.max(2, Math.ceil(totalVramGb / usableGb));
      return 'Exceeds single GPU — needs ' + gpusNeeded + '× tensor-parallel or higher-VRAM host';
    }

    const hardwareFit = HARDWARE_TARGETS.map((hw) => {
      const utilPct = round2((totalVramGb / hw.usableGb) * 100);
      const status = totalVramGb > hw.usableGb ? 'OOM' : totalVramGb > hw.usableGb * 0.88 ? 'TIGHT' : 'FITS';
      return {
        id: hw.id,
        name: hw.name,
        vendor: hw.vendor,
        totalGb: hw.totalGb,
        usableGb: hw.usableGb,
        status,
        utilizationPct: utilPct,
        headroomGb: round2(hw.usableGb - totalVramGb),
        recommendation: recommendForGpu(hw.usableGb),
      };
    });

    const targetVramGb = Number(opts.targetVramGb || modelMeta.defaultTargetVramGb || 24);
    const targetMatch = hardwareFit.find((h) => h.usableGb === targetVramGb) || {
      id: 'custom-' + targetVramGb,
      name: targetVramGb + 'GB Target GPU',
      vendor: 'GPU',
      totalGb: targetVramGb,
      usableGb: targetVramGb,
      status: totalVramGb > targetVramGb ? 'OOM' : totalVramGb > targetVramGb * 0.88 ? 'TIGHT' : 'FITS',
      utilizationPct: round2((totalVramGb / targetVramGb) * 100),
      headroomGb: round2(targetVramGb - totalVramGb),
      recommendation: recommendForGpu(targetVramGb),
    };

    const gqaRatio = nKvHeads > 0 && nHeads > 0 ? round2(nHeads / nKvHeads) : 1;

    return {
      weightsGb: round2(weightsGb),
      weightsBytes: Math.round(weightsBytes),
      weightsSource,
      activeQuant,
      activeBpw: round2(activeBpw),
      kvCacheGb: round2(kvCacheGb),
      kvBytes: Math.round(kvBytes),
      kvBytesPerToken: Math.round(kvBytesPerToken),
      kvDtype,
      kvBytesPerElem,
      overheadGb: round2(overheadGb),
      totalVramGb: round2(totalVramGb),
      contextLength,
      targetVramGb,
      targetFit: targetMatch,
      gqaRatio,
      hardwareFit,
      contextSweep,
    };
  }

  // Commercial License Classifier (T557 absorbed)
  function classifyLicense(rawLicense, licenseLink) {
    const raw = String(rawLicense || '').trim();
    const lower = raw.toLowerCase();

    if (!raw || /^(unknown|unspecified|none|n\/a|other|tbd|missing)$/i.test(lower)) {
      return {
        raw: raw || 'Missing',
        link: licenseLink || '',
        posture: 'UNKNOWN',
        commercialSafe: false,
        badge: 'UNKNOWN / LEGAL GAP',
        summary: 'No valid SPDX or model license found in metadata. Enterprise procurement and redistribution require explicit license verification.',
      };
    }

    if (/(?:cc-by-nc|by-nc|non[-_\s]?commercial|research[-_\s]?only|academic[-_\s]?only|nc-4\.0|no[-_\s]?commercial)/i.test(lower)) {
      return {
        raw,
        link: licenseLink || '',
        posture: 'NON_COMMERCIAL',
        commercialSafe: false,
        badge: 'NON-COMMERCIAL BLOCKED',
        summary: 'Non-commercial / research-only weights prohibit commercial production, paid APIs, and internal revenue-generating deployment.',
      };
    }

    if (/^(apache-2\.0|apache 2\.0|mit|bsd-3-clause|bsd-2-clause|isc|cc0-1\.0|unlicense|mpl-2\.0)$/i.test(lower)) {
      return {
        raw,
        link: licenseLink || '',
        posture: 'PERMISSIVE',
        commercialSafe: true,
        badge: 'COMMERCIAL-SAFE',
        summary: 'Permissive open-source license (' + raw + ') permits commercial hosting, fine-tuning, and distribution with standard copyright notice.',
      };
    }

    if (/(llama|gemma|rail|openrail|qwen-research|deepseek|mistral-non-production|mistral-research|agpl|gpl|custom|proprietary|community|terms)/i.test(lower)) {
      let note = 'Requires legal review of acceptable-use, attribution, or redistribution terms before production rollout.';
      if (/llama/i.test(lower)) {
        note = 'Llama Community License enforces a 700M Monthly Active User cap, "Built with Llama" attribution notice, and acceptable-use policy.';
      } else if (/gemma/i.test(lower)) {
        note = 'Gemma Terms of Use mandate prohibited-use flow-down terms and redistribution notice.';
      } else if (/rail/i.test(lower)) {
        note = 'OpenRAIL / RAIL-M imposes behavioral use-based restrictions that must propagate to downstream users.';
      } else if (/agpl|gpl/i.test(lower)) {
        note = 'Strong copyleft license requires source/weight disclosure obligations on network/distributed deployment.';
      }
      return {
        raw,
        link: licenseLink || '',
        posture: 'RESTRICTED',
        commercialSafe: true,
        badge: 'RESTRICTED / ATTRIBUTION',
        summary: note,
      };
    }

    return {
      raw,
      link: licenseLink || '',
      posture: 'RESTRICTED',
      commercialSafe: true,
      badge: 'CUSTOM / REVIEW TERMS',
      summary: 'Custom license identifier ("' + raw + '") is not a standard permissive SPDX tag; verify commercial rights and attribution clauses.',
    };
  }

  function findLineInRaw(rawText, needleRegex) {
    if (!rawText) return 1;
    const lines = String(rawText).split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (needleRegex.test(lines[i])) return i + 1;
    }
    return 1;
  }

  function buildRecommendedCli(modelMeta, vram) {
    const cleanBase = String(modelMeta.modelName || 'model').replace(/[^A-Za-z0-9._-]+/g, '-');
    const quantSuffix = vram.activeQuant && !cleanBase.toUpperCase().endsWith(vram.activeQuant.toUpperCase())
      ? '-' + vram.activeQuant
      : '';
    const safeFile = cleanBase + quantSuffix + '.gguf';
    const recKv = vram.kvCacheGb > 8 || vram.targetFit.status === 'OOM' ? 'q8_0' : vram.kvDtype.toLowerCase();
    const recCtx = vram.targetFit.status === 'OOM'
      ? Math.min(vram.contextLength, 8192)
      : vram.contextLength;

    return [
      '# Recommended local inference profile (' + modelMeta.modelName + ')',
      'llama-server \\',
      '  --model ./models/' + safeFile + ' \\',
      '  --host 127.0.0.1 --port 8080 \\',
      '  --ctx-size ' + recCtx + ' \\',
      '  --cache-type-k ' + recKv + ' --cache-type-v ' + recKv + ' \\',
      '  --flash-attn --n-gpu-layers 999',
    ].join('\n');
  }

  function evaluateModel(modelMeta, options, rawText, sourceUri) {
    const vram = computeVramProfile(modelMeta, options);
    const lic = classifyLicense(modelMeta.license, modelMeta.licenseLink);
    const uri = sourceUri || modelMeta.modelName || 'config.json';
    const findings = [];

    function pushFinding(ruleId, severity, title, detail, fixPatch, lineRe) {
      findings.push({
        ruleId,
        severity,
        title,
        detail,
        fixPatch,
        uri,
        startLine: findLineInRaw(rawText, lineRe || /$^/),
        meta: ruleId + ' · ' + uri,
      });
    }

    // MODEL-FIT-001 (critical — T563): OOM on Target Hardware
    if (vram.totalVramGb > vram.targetVramGb) {
      const overBy = round2(vram.totalVramGb - vram.targetVramGb);
      const kvQ8Gb = round2((2 * modelMeta.nLayers * modelMeta.nKvHeads * modelMeta.headDim * vram.contextLength * KV_CACHE_BYTES.Q8_0) / GIB);
      const q4WeightsGb = round2((modelMeta.estimatedParams * WEIGHT_QUANT_BPW.Q4_K_M / 8) / GIB);
      let fixText = vram.targetFit.recommendation + '.';
      if (isUnquantizedLabel(vram.activeQuant)) {
        fixText = 'Quantize weights ' + vram.activeQuant + ' → Q4_K_M (weights ' + vram.weightsGb.toFixed(2) + ' GB → ~' + q4WeightsGb.toFixed(2) + ' GB) and enable --cache-type-k q8_0 --cache-type-v q8_0.';
      } else if (vram.kvDtype === 'FP16' && vram.kvCacheGb > 4) {
        fixText = vram.targetFit.recommendation + ' (Q8_0 KV cuts KV cache from ' + vram.kvCacheGb.toFixed(2) + ' GB → ' + kvQ8Gb.toFixed(2) + ' GB).';
      }
      pushFinding(
        'MODEL-FIT-001',
        'critical',
        'OOM on ' + vram.targetVramGb + 'GB Target GPU (+' + overBy.toFixed(2) + ' GB over limit)',
        'Required VRAM is ' + vram.totalVramGb.toFixed(2) + ' GB (' + vram.weightsGb.toFixed(2) + ' GB ' + vram.activeQuant + ' weights + ' + vram.kvCacheGb.toFixed(2) + ' GB ' + vram.kvDtype + ' KV cache @ ' + formatContextLabel(vram.contextLength) + ' + ' + vram.overheadGb.toFixed(2) + ' GB runtime overhead), exceeding the ' + vram.targetVramGb + ' GB target.',
        fixText,
        /num_hidden_layers|context_length|target_vram_gb|quantization_config/i,
      );
    }

    // MODEL-FIT-002 (high — T563): KV-Cache Dominates Memory
    if (vram.kvCacheGb > vram.weightsGb * 0.5 || vram.kvCacheGb > 12) {
      const kvQ8Gb = round2((2 * modelMeta.nLayers * modelMeta.nKvHeads * modelMeta.headDim * vram.contextLength * KV_CACHE_BYTES.Q8_0) / GIB);
      const kvQ4Gb = round2((2 * modelMeta.nLayers * modelMeta.nKvHeads * modelMeta.headDim * vram.contextLength * KV_CACHE_BYTES.Q4_0) / GIB);
      pushFinding(
        'MODEL-FIT-002',
        'high',
        'KV-Cache Dominates Memory (' + vram.kvCacheGb.toFixed(2) + ' GB @ ' + formatContextLabel(vram.contextLength) + ' ' + vram.kvDtype + ')',
        'At ' + formatContextLabel(vram.contextLength) + ' context in ' + vram.kvDtype + ', the KV cache consumes ' + vram.kvCacheGb.toFixed(2) + ' GB (' + Math.round((vram.kvCacheGb / Math.max(0.01, vram.weightsGb)) * 100) + '% of model weights), risking sudden OOM spikes during long prompts or parallel batches.',
        'Enable quantized KV cache: --cache-type-k q8_0 --cache-type-v q8_0 (' + kvQ8Gb.toFixed(2) + ' GB) or q4_0 (' + kvQ4Gb.toFixed(2) + ' GB) with --flash-attn.',
        /context_length|max_position_embeddings|kv_cache_dtype/i,
      );
    }

    // MODEL-FIT-003 (medium): Non-GQA / Full MHA Memory Tax
    if (modelMeta.nLayers >= 24 && modelMeta.nHeads > 0 && modelMeta.nKvHeads === modelMeta.nHeads) {
      pushFinding(
        'MODEL-FIT-003',
        'medium',
        'Non-GQA Full Multi-Head Attention Memory Tax (' + modelMeta.nKvHeads + '/' + modelMeta.nHeads + ' KV heads)',
        'Every attention head keeps a dedicated K/V projection across ' + modelMeta.nLayers + ' layers (' + Math.round(vram.kvBytesPerToken / 1024) + ' KB/token), costing 4×–8× more KV VRAM per token than Grouped-Query Attention (GQA) architectures.',
        'Prefer GQA models (e.g. 8 KV heads) for long-context workloads, or enforce Q8_0/Q4_0 KV quantization and cap context <= 8K.',
        /num_key_value_heads|num_attention_heads/i,
      );
    }

    // MODEL-LIC-004 (critical — T557): Non-Commercial License
    if (lic.posture === 'NON_COMMERCIAL') {
      pushFinding(
        'MODEL-LIC-004',
        'critical',
        'Non-Commercial License Blocks Production Deployment (' + lic.raw + ')',
        lic.summary + ' Shipping "' + modelMeta.modelName + '" inside a commercial product or paid inference endpoint creates immediate licensing liability.',
        'Replace with an Apache-2.0 / MIT licensed equivalent weight checkpoint (e.g., Qwen2.5 Apache-2.0 or Mistral Apache-2.0) before staging.',
        /"license"|general\.license/i,
      );
    }

    // MODEL-LIC-005 (high — T557): Missing or Unknown License Metadata
    if (lic.posture === 'UNKNOWN') {
      pushFinding(
        'MODEL-LIC-005',
        'high',
        'Missing or Unknown License Metadata (T557 Procurement Gap)',
        lic.summary + ' Local weights without `general.license` or `license` tags cannot pass automated enterprise compliance gates.',
        'Record the verified upstream SPDX tag in `general.license` / `config.json` (e.g., "license": "apache-2.0") and archive the upstream LICENSE file.',
        /"license"|"model_name"/i,
      );
    }

    // MODEL-LIC-006 (medium — T557): Restricted Commercial / Attribution License
    if (lic.posture === 'RESTRICTED') {
      pushFinding(
        'MODEL-LIC-006',
        'medium',
        'Restricted Commercial / Attribution License (' + lic.raw + ')',
        lic.summary,
        'Document MAU/attribution notices ("Built with ...", acceptable-use flow-down) in your release NOTICE file before commercial rollout.',
        /"license"|general\.license/i,
      );
    }

    // MODEL-HYG-007 (medium): Unquantized FP32/FP16 Desktop Weights or Excess Context Risk
    const exceedsTrainedCtx = modelMeta.maxPositionEmbeddings > 0 && vram.contextLength > modelMeta.maxPositionEmbeddings;
    if ((isUnquantizedLabel(vram.activeQuant) && modelMeta.estimatedParamsB >= 3) || exceedsTrainedCtx) {
      const reasons = [];
      const fixes = [];
      if (isUnquantizedLabel(vram.activeQuant) && modelMeta.estimatedParamsB >= 3) {
        const q4Gb = round2((modelMeta.estimatedParams * WEIGHT_QUANT_BPW.Q4_K_M / 8) / GIB);
        const q6Gb = round2((modelMeta.estimatedParams * WEIGHT_QUANT_BPW.Q6_K / 8) / GIB);
        reasons.push('Unquantized ' + vram.activeQuant + ' weights consume ' + vram.weightsGb.toFixed(2) + ' GB on a ' + modelMeta.estimatedParamsB.toFixed(2) + 'B model where Q4_K_M (~' + q4Gb.toFixed(2) + ' GB) or Q6_K (~' + q6Gb.toFixed(2) + ' GB) cuts VRAM 2.4×–3.3× with minimal quality delta.');
        fixes.push('Convert to GGUF Q4_K_M or Q6_K via llama-quantize for local inference');
      }
      if (exceedsTrainedCtx) {
        reasons.push('Selected context window (' + formatContextLabel(vram.contextLength) + ') exceeds the model\'s trained max_position_embeddings (' + formatContextLabel(modelMeta.maxPositionEmbeddings) + '), causing RoPE degradation without YaRN scaling.');
        fixes.push('Cap --ctx-size to <= ' + modelMeta.maxPositionEmbeddings + ' or configure YaRN RoPE scaling');
      }
      pushFinding(
        'MODEL-HYG-007',
        'medium',
        exceedsTrainedCtx && !isUnquantizedLabel(vram.activeQuant)
          ? 'Requested Context Exceeds Trained Window (' + formatContextLabel(vram.contextLength) + ' > ' + formatContextLabel(modelMeta.maxPositionEmbeddings) + ')'
          : 'Unquantized ' + vram.activeQuant + ' Weights / Local Efficiency Risk',
        reasons.join(' '),
        fixes.join('; ') + '.',
        /torch_dtype|max_position_embeddings|context_length/i,
      );
    }

    findings.sort((a, b) => (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3));

    const critCount = findings.filter((f) => f.severity === 'critical').length;
    const highCount = findings.filter((f) => f.severity === 'high').length;
    const medCount = findings.filter((f) => f.severity === 'medium').length;
    const gate = critCount > 0 ? 'Blocked' : highCount > 0 ? 'Review required' : medCount > 0 ? 'Review' : 'Ready';
    const gateTone = gate === 'Blocked' ? 'bad' : gate === 'Ready' ? 'good' : 'warn';

    const recommendedCli = buildRecommendedCli(modelMeta, vram);

    const summary =
      modelMeta.modelName + ' (' + modelMeta.estimatedParamsB.toFixed(2) + 'B ' + vram.activeQuant + ', ' +
      modelMeta.nLayers + 'L · GQA ' + modelMeta.nKvHeads + '/' + modelMeta.nHeads + ') requires ' +
      vram.totalVramGb.toFixed(2) + ' GB VRAM at ' + formatContextLabel(vram.contextLength) + ' ' + vram.kvDtype + ' KV (' +
      vram.targetFit.status + ' on ' + vram.targetVramGb + 'GB GPU). License: ' + lic.raw + ' (' + lic.badge + '). ' +
      (findings.length ? findings.length + ' finding(s) flagged — gate: ' + gate + '.' : 'Zero VRAM or license blockers — Ready for deployment.');

    const metrics = [
      { label: 'Case gate', value: gate, tone: gateTone },
      { label: 'Total VRAM', value: vram.totalVramGb.toFixed(2) + ' GB', tone: vram.targetFit.status === 'OOM' ? 'bad' : vram.targetFit.status === 'TIGHT' ? 'warn' : 'good' },
      { label: 'Weights / KV', value: vram.weightsGb.toFixed(1) + ' / ' + vram.kvCacheGb.toFixed(1) + ' GB', tone: vram.kvCacheGb > 12 ? 'warn' : 'neutral' },
      { label: 'Target GPU (' + vram.targetVramGb + 'G)', value: vram.targetFit.status, tone: vram.targetFit.status === 'OOM' ? 'bad' : vram.targetFit.status === 'TIGHT' ? 'warn' : 'good' },
      { label: 'License posture', value: lic.posture === 'PERMISSIVE' ? 'Commercial OK' : lic.posture === 'NON_COMMERCIAL' ? 'Non-Commercial' : lic.posture === 'UNKNOWN' ? 'Missing' : 'Restricted', tone: lic.posture === 'PERMISSIVE' ? 'good' : lic.posture === 'NON_COMMERCIAL' || lic.posture === 'UNKNOWN' ? 'bad' : 'warn' },
      { label: 'GQA KV ratio', value: vram.gqaRatio + ':1 (' + modelMeta.nKvHeads + ' KV)', tone: vram.gqaRatio > 1 ? 'good' : 'warn' },
    ];

    return {
      summary,
      metrics,
      findings,
      artifact: recommendedCli,
      recommendedCli,
      tags: [SPEC.categoryLabel, SPEC.mode, 'GGUF', 'Safetensors', 'VRAM', 'License'],
      model: modelMeta,
      vram,
      license: lic,
      case: Object.assign({}, SPEC.case, { gate }),
    };
  }

  const SPEC = {
    id: 'T554',
    slug: 'model-inventory',
    name: 'Model Inventory',
    displayTitle: 'GGUF & Safetensors VRAM / License Inspector',
    category: 'local-ai',
    categoryLabel: 'Local AI plumbing',
    accent: '#3b82f6',
    tier: 'mini',
    score: 94,
    problem: 'Local GGUF and Safetensors checkpoints run across workstations without exact VRAM/KV-cache fit calculations or commercial license verification.',
    solution: 'Parses .gguf v2/v3 and .safetensors binary headers via zero-copy 2 MB File.slice() plus HuggingFace config.json to compute exact weights + GQA KV-cache VRAM across 7 GPU targets and audit commercial licenses offline.',
    gap: '45+ GB weight files cannot be uploaded to web calculators and local runtimes hide FP16 KV-cache OOM cliffs and CC-BY-NC / Llama MAU license restrictions.',
    mode: 'audit',
    modeLabel: 'GGUF & Safetensors VRAM / License Inspector',
    schemaLabel: '.gguf binary / .safetensors binary / HuggingFace config.json',
    workflow: [
      'Drop a local .gguf or .safetensors checkpoint (sliced to first 2 MB with zero RAM blowup) or paste HuggingFace config.json.',
      'Dial Context Window (4K–256K), KV Cache Quant (FP16 / Q8_0 / Q4_0), Weight Quant, and Target GPU to inspect live VRAM & hardware fit.',
      'Review deterministic VRAM & commercial license findings (MODEL-FIT-001..MODEL-HYG-007) and export SARIF 2.1.0, PR Markdown, or JSON receipt.',
    ],
    presets: [
      {
        id: 'llama-70b-128k-nc',
        label: '70B Llama-Class + 128K + CC-BY-NC Risk',
        kind: 'hf-config-json',
        filename: 'llama-3.3-70b-config.json',
        input: PRESET_70B_RISK,
      },
      {
        id: 'clean-8b-apache-ready',
        label: 'Clean 8B Q4_K_M Apache-2.0 (24GB Ready)',
        kind: 'hf-config-json',
        filename: 'openweight-8b-config.json',
        input: PRESET_CLEAN_8B,
      },
      {
        id: 'binary-gguf-32b',
        label: 'Real Binary .gguf Header (32B Q4_K_M GQA)',
        kind: 'gguf-binary',
        filename: 'Qwen2.5-32B-Instruct-Q4_K_M.gguf',
        simulatedFileBytes: 19864223744,
        buildBytes: buildDemoGgufHeaderBytes,
      },
      {
        id: 'binary-safetensors-14b',
        label: 'Real Binary .safetensors Header (14B BF16)',
        kind: 'safetensors-binary',
        filename: 'Qwen2.5-14B-Instruct-BF16.safetensors',
        buildBytes: buildDemoSafetensorsHeaderBytes,
      },
    ],
    sample: PRESET_70B_RISK,
    case: {
      id: 'CASE-T554',
      name: 'Model Inventory',
      failure: 'Local LLM checkpoints OOM on 24GB GPUs due to long-context FP16 KV-cache explosion or silently ship non-commercial CC-BY-NC / unlicensed weights into production.',
      objective: 'Parse real .gguf/.safetensors binary headers and config.json offline under strict CSP to compute exact weights + GQA KV-cache VRAM fit and enforce commercial license posture.',
      gap: 'Engineers lack a zero-upload binary header inspector that unifies model inventory (T554), license compliance (T557), and GQA KV-cache memory profiling (T563).',
      acceptance: [
        'Binary .gguf v2/v3 and .safetensors headers parse from a <= 2 MB slice in <10ms without loading full multi-GB weights into memory.',
        'Exact weights + GQA KV-cache + runtime overhead VRAM are mapped across 7 late-2026 GPU targets with FP16/Q8_0/Q4_0 KV quantization.',
        'Non-commercial, missing, and restricted licenses plus OOM / KV explosion hazards emit OASIS SARIF 2.1.0 diagnostics and PR Markdown.',
      ],
    },
    auditMeta: {
      version: '3.5.0',
      absorbedIds: ['T557', 'T563'],
      v2Score: 94,
      scoreBreakdown: {
        problemWedge: 19,
        domainEngine: 20,
        actionableOutput: 19,
        validationSecurity: 18,
        isolatedE2EProof: 18,
      },
      bespokeFeatures: [
        'Zero-Copy File.slice(0, 2MB) GGUF v2/v3 & Safetensors Binary Header Parsers',
        'Exact GQA KV-Cache & 7-GPU Hardware Fit Matrix (T563 absorbed)',
        'Commercial SPDX & Model License Compliance Engine (T557 absorbed)',
        'Strict-CSP SVG Stacked VRAM Telemetry & SARIF 2.1.0 / PR Markdown Exporter',
      ],
    },
  };

  function run(input, options) {
    if (input == null) fail('Provide a .gguf/.safetensors binary header or HuggingFace config.json.');
    const opts = options || {};
    const parsed = parseExternalFormat(input, opts.sourceUri || opts.filename, opts.totalFileBytes);
    return evaluateModel(parsed.modelMeta, opts, parsed.rawText || '', opts.sourceUri || parsed.filename);
  }

  function toSarif(firstArg, secondArg) {
    // Support both toSarif(result, sourceUri) and toSarif(toolMeta, result)
    let analysisOrLegacy = firstArg;
    let sourceUri = typeof secondArg === 'string' ? secondArg : undefined;
    if (firstArg && firstArg.id && firstArg.slug && secondArg && typeof secondArg === 'object') {
      analysisOrLegacy = secondArg;
      sourceUri = undefined;
    }

    const fallbackUri = sourceUri || (analysisOrLegacy && analysisOrLegacy.model && analysisOrLegacy.model.modelName) || 'config.json';
    const diagnostics = Array.isArray(analysisOrLegacy && analysisOrLegacy.diagnostics)
      ? analysisOrLegacy.diagnostics
      : ((analysisOrLegacy && analysisOrLegacy.findings) || []).map((f, idx) => ({
          ruleId: f.ruleId || ('MODEL-FIT-' + String(idx + 1).padStart(3, '0')),
          title: f.title,
          severity: f.severity === 'critical' || f.severity === 'high' ? 'error' : f.severity === 'medium' ? 'warning' : 'note',
          uri: f.uri || fallbackUri,
          startLine: f.startLine || 1,
          message: f.title + ': ' + (f.detail || ''),
          fixPatch: f.fixPatch || null,
        }));

    const rulesMap = new Map();
    for (const d of diagnostics) {
      if (!rulesMap.has(d.ruleId)) {
        rulesMap.set(d.ruleId, {
          id: d.ruleId,
          shortDescription: { text: d.title || d.ruleId },
          help: { text: d.fixPatch ? 'Suggested fix:\n' + d.fixPatch : d.message },
        });
      }
    }

    return {
      $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: '@navigatorslab/' + TOOL_META.id.toLowerCase() + '-' + TOOL_META.slug,
              version: TOOL_META.version,
              informationUri: 'https://navigatorslab.com/#catalog',
              rules: [...rulesMap.values()],
            },
          },
          results: diagnostics.map((d) => ({
            ruleId: d.ruleId,
            level: d.severity === 'critical' || d.severity === 'error' ? 'error' : d.severity === 'warning' ? 'warning' : 'note',
            message: { text: d.message },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: d.uri || fallbackUri },
                  region: { startLine: Math.max(1, d.startLine || 1) },
                },
              },
            ],
          })),
        },
      ],
    };
  }

  function toMarkdown(firstArg, secondArg) {
    let analysisOrLegacy = firstArg;
    let sourceUri = typeof secondArg === 'string' ? secondArg : undefined;
    if (firstArg && firstArg.id && firstArg.slug && secondArg && typeof secondArg === 'object') {
      analysisOrLegacy = secondArg;
      sourceUri = undefined;
    }

    const legacy = (analysisOrLegacy && analysisOrLegacy.legacyResult) || analysisOrLegacy;
    const fallbackUri = sourceUri || (legacy && legacy.model && legacy.model.modelName) || 'config.json';
    const diagnostics = Array.isArray(analysisOrLegacy && analysisOrLegacy.diagnostics)
      ? analysisOrLegacy.diagnostics
      : ((legacy && legacy.findings) || []).map((f, idx) => ({
          ruleId: f.ruleId || ('MODEL-FIT-' + String(idx + 1).padStart(3, '0')),
          severity: f.severity === 'critical' || f.severity === 'high' ? 'error' : f.severity === 'medium' ? 'warning' : 'note',
          uri: f.uri || fallbackUri,
          startLine: f.startLine || 1,
          message: f.title + ' — ' + (f.detail || ''),
        }));

    const status = analysisOrLegacy && analysisOrLegacy.summary && typeof analysisOrLegacy.summary === 'object'
      ? String(analysisOrLegacy.summary.status || 'pass').toUpperCase()
      : (diagnostics.some((d) => d.severity === 'error') ? 'FAIL' : 'PASS');

    const lines = [
      '### ' + TOOL_META.id + ' · ' + TOOL_META.title + ' (' + status + ')',
    ];

    if (legacy && legacy.model && legacy.vram && legacy.license) {
      lines.push(
        '- **Model:** `' + legacy.model.modelName + '` (`' + legacy.model.architecture + '`, `' + legacy.model.estimatedParamsB.toFixed(2) + 'B`, `' + legacy.vram.activeQuant + '`, GQA `' + legacy.model.nKvHeads + '/' + legacy.model.nHeads + '`)',
        '- **VRAM Profile (@ ' + formatContextLabel(legacy.vram.contextLength) + ' ' + legacy.vram.kvDtype + ' KV):** `' + legacy.vram.totalVramGb.toFixed(2) + ' GB` (`' + legacy.vram.weightsGb.toFixed(2) + ' GB` weights + `' + legacy.vram.kvCacheGb.toFixed(2) + ' GB` KV + `' + legacy.vram.overheadGb.toFixed(2) + ' GB` overhead) — **' + legacy.vram.targetFit.status + '** on ' + legacy.vram.targetVramGb + 'GB GPU',
        '- **License (T557):** `' + legacy.license.raw + '` — **' + legacy.license.badge + '**',
        '',
      );
    }

    lines.push('| Severity | Rule | Location | Finding |');
    lines.push('| :--- | :--- | :--- | :--- |');
    if (diagnostics.length) {
      for (const d of diagnostics.slice(0, 30)) {
        lines.push(
          '| `' + String(d.severity || 'info').toUpperCase() + '` | `' + d.ruleId + '` | `' + (d.uri || fallbackUri) + ':' + (d.startLine || 1) + '` | ' + String(d.message || '').replace(/\|/g, '\\|') + ' |',
        );
      }
    } else {
      lines.push('| `PASS` | `-` | `-` | Zero VRAM OOM or commercial license hazards detected. |');
    }

    return lines.join('\n');
  }

  async function analyzeArtifact(files, options) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const list = Array.isArray(files) ? files : [files];
    if (!list.length) fail('Provide at least one .gguf, .safetensors, or config.json artifact.');

    const allDiagnostics = [];
    let lastLegacy = null;

    for (const item of list) {
      if (!item) fail('Empty artifact entry.');
      const name = item.name || 'config.json';
      const totalSize = Number(item.size || (item.blob && item.blob.size) || (item.bytes && item.bytes.byteLength) || 0);
      let payload;

      if (item.blob && typeof item.blob.slice === 'function') {
        const slicedBlob = item.blob.slice(0, HEADER_SLICE_LIMIT);
        payload = new Uint8Array(await slicedBlob.arrayBuffer());
      } else if (item.bytes instanceof ArrayBuffer || ArrayBuffer.isView(item.bytes)) {
        const info = toArrayBufferView(item.bytes);
        payload = new Uint8Array(info.buffer, info.byteOffset, Math.min(info.byteLength, HEADER_SLICE_LIMIT));
      } else if (typeof item.text === 'string') {
        payload = item.text;
      } else {
        fail('Artifact `' + name + '` missing blob/bytes/text.');
      }

      const legacy = run(payload, Object.assign({}, options, { sourceUri: name, totalFileBytes: totalSize }));
      lastLegacy = legacy;

      for (const f of legacy.findings) {
        allDiagnostics.push({
          ruleId: f.ruleId,
          title: f.title,
          severity: f.severity === 'critical' || f.severity === 'high' ? 'error' : f.severity === 'medium' ? 'warning' : 'note',
          uri: f.uri || name,
          startLine: f.startLine || 1,
          message: f.title + ': ' + f.detail,
          fixPatch: f.fixPatch || null,
        });
      }
    }

    const errorCount = allDiagnostics.filter((d) => d.severity === 'error').length;
    const warningCount = allDiagnostics.filter((d) => d.severity === 'warning').length;
    const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

    return {
      summary: {
        status: errorCount > 0 ? 'fail' : 'pass',
        errorCount,
        warningCount,
        noteCount: allDiagnostics.length - errorCount - warningCount,
        durationMs: Math.round(elapsed),
        text: lastLegacy ? lastLegacy.summary : '',
      },
      diagnostics: allDiagnostics,
      visualModel: {
        filesScanned: list.length,
        model: lastLegacy ? lastLegacy.model : null,
        vram: lastLegacy ? lastLegacy.vram : null,
        license: lastLegacy ? lastLegacy.license : null,
        hardwareFit: lastLegacy && lastLegacy.vram ? lastLegacy.vram.hardwareFit : [],
      },
      legacyResult: lastLegacy,
    };
  }

  return {
    TOOL_META,
    SPEC,
    GGUF_FILE_TYPES,
    HARDWARE_TARGETS,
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
    version: TOOL_META.version,
  };
});
