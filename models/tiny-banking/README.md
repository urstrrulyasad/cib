# CIB Tiny Banking Language Model

A compact **word-level recurrent causal language model trained from scratch** on original synthetic English/Arabic banking navigation phrases. It is deliberately narrow, not a general-purpose pretrained LLM or a financial advice engine. It predicts next tokens with a weighted intent target and uses rejection rules and an uncertainty threshold.

| Item | Value |
|---|---|
| Architecture | Recurrent neural language model, 12-dimensional embeddings, 24 hidden units |
| Parameters | 5,032 |
| Model artifact | `model.json`, 49,010 bytes, JSON weights (no executable pickle) |
| Training | 4,860 generated examples, 40 epochs, seed 1729 |
| Held-out synthetic test | 1,009 / 1,080 (93.43%) |
| Small adversarial/OOD test | 12 / 12 abstentions |
| SHA-256 | `8d3b62aa15ddb6fc96f5c81ec548038cd2df24064cbd74a7d5f7def38494e9d5` |

The holdout uses unseen template phrasing but overlapping banking task terms. Adversarial test coverage is small. These are not evidence of general model competence, multilingual coverage outside the examples, or production AI security. No customer data, external model, pretrained weights, or third-party corpus was used.

## Reproduce

Python 3 and NumPy are required. Run from the repository root:

```bash
python -m pip install numpy
OPENBLAS_NUM_THREADS=1 python models/tiny-banking/train.py
sha256sum models/tiny-banking/model.json
```

The script writes the weights and evaluation report. Numeric libraries/versions can produce slight differences. Inference runs locally in Node via `server/tiny-banking-model.ts`; the model has no tools, permissions or transaction API. It supports navigation intents and abstains for unsupported requests. In enterprise mode the BFF obtains factual summaries directly from the actor's authorized Java workspace and never sends account records to the model.

An optional private, externally installed Ollama model (e.g. Qwen) may classify additional navigation questions; actual pretrained model inference was not validated in this increment. Neither model can approve, initiate or execute a monetary instruction.
