# GGUF & Safetensors VRAM / License Inspector (`T554`)

> **Live on NavigatorsLab:** [https://navigatorslab.com/GGUF-VRAM-Inspector](https://navigatorslab.com/GGUF-VRAM-Inspector) · **GitHub Pages:** [https://kayforkind.github.io/NavigatorsLab-GGUF-VRAM-Inspector/](https://kayforkind.github.io/NavigatorsLab-GGUF-VRAM-Inspector/) · **Catalog:** [navigatorslab.com/#catalog](https://navigatorslab.com/#catalog)

![GGUF & Safetensors VRAM / License Inspector](./shot.png)

Zero-copy 2 MB File.slice() binary header inspector for .gguf, .safetensors & HuggingFace config.json — computes exact weights + GQA KV-cache VRAM across 7 GPUs and commercial license rules (+T557/+T563) + SARIF 2.1.0.

---

# T554 · GGUF & Safetensors VRAM / License Inspector (`v3.5.0`)

> **Absorbs:** `T557` Model License Check & `T563` Model Memory Profile

Zero-copy local model inspector for `.gguf` (v2/v3), `.safetensors`, and HuggingFace `config.json`. Reads **only the first 2 MB** via `File.slice(0, 2 * 1024 * 1024)` so 45+ GB quantized weights parse in `<10ms` with zero RAM blowup and `0 B` network egress under strict `CSP: default-src 'none'`.

## Run It

```bash
npm test
npm start
# http://127.0.0.1:5653
```

### Dual-Runtime CLI (SARIF 2.1.0 & PR Markdown)

```bash
node scripts/run-tool-cli.mjs T554 --sample --sarif --no-fail
node scripts/run-tool-cli.mjs T554 ./models/model.gguf --sarif > t554-vram-audit.sarif.json
node scripts/run-tool-cli.mjs T554 ./config.json --md
```

## Capabilities

- **Zero-Copy `.gguf` v2/v3 Binary Header Reader (`parseGgufHeader`):** Validates magic `0x46554747`, skips large tokenizer arrays in O(1), extracts architecture, `general.file_type` quantization map, GQA head counts, context length, license metadata, and parameter estimates.
- **Zero-Copy `.safetensors` Binary Header Reader (`parseSafetensorsHeader`):** Parses the 8-byte LE uint64 header length and UTF-8 JSON tensor map to sum exact parameter count and exact weight byte size across `BF16` / `F16` / `F32` / `F8_E4M3` / `I8` / `U8`.
- **Exact Weights + GQA KV-Cache VRAM Calculator (`computeVramProfile`):** Computes weights GB, GQA KV-cache GB (`2 * n_layers * n_kv_heads * head_dim * contextLen * kvBytesPerElem`) across `4K–256K` and `FP16 / Q8_0 / Q4_0`, CUDA/Metal runtime overhead (`0.8 GB + 5%`), and fit status across 7 late-2026 GPU targets (`12GB Laptop`, `M4 16GB`, `RTX 3090/4090 24GB`, `RTX 5090 32GB`, `M4 Max 64GB`, `A100/H100 80GB`, `M4 Ultra 128GB`).
- **7 Deterministic SARIF `2.1.0` Rules:**
  - `MODEL-FIT-001` (`critical` — `T563`): Target GPU VRAM OOM overflow
  - `MODEL-FIT-002` (`high` — `T563`): KV-cache dominates memory (`>50%` of weights or `>12 GB`)
  - `MODEL-FIT-003` (`medium`): Non-GQA / Full MHA memory tax
  - `MODEL-LIC-004` (`critical` — `T557`): Non-commercial license (`CC-BY-NC`, `research-only`)
  - `MODEL-LIC-005` (`high` — `T557`): Missing or unknown `license` metadata
  - `MODEL-LIC-006` (`medium` — `T557`): Restricted commercial / attribution / MAU terms
  - `MODEL-HYG-007` (`medium`): Unquantized FP32/FP16/BF16 desktop weights or RoPE context overflow

## Case Acceptance (`CASE-T554`)

- **Failure tested:** Local LLM checkpoints OOM on 24GB GPUs due to long-context FP16 KV-cache explosion or silently ship non-commercial CC-BY-NC / unlicensed weights into production.
- **Objective:** Parse real `.gguf`/`.safetensors` binary headers and `config.json` offline under strict CSP to compute exact weights + GQA KV-cache VRAM fit and enforce commercial license posture.
- **Standalone guarantee:** Zero `node_modules`, zero external URLs, zero inline scripts/styles, zero `innerHTML`.


## License

MIT © NavigatorsLab
