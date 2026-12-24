# CIB Tiny Banking Language Model v2

A compact **word-level recurrent causal language model trained from scratch** on original synthetic English/Arabic banking navigation phrases. This is a narrow banking intent router, not a general-purpose pretrained LLM, transaction executor or financial adviser. It predicts next tokens with a weighted intent target and a cumulative causal embedding context; an uncertainty threshold and safety/abstention gates prevent unsupported routing.

| Item | Value |
|---|---|
| Architecture | Recurrent neural language model, 16-dimensional embeddings, 32 hidden units |
| Trainable parameters | 25,748 |
| Model artifact | `model.json`, 248,175 bytes, JSON weights (no executable pickle) |
| Training | 14,729 unique synthetic examples, 42 epochs, seed 1729 |
| Checkpoint selection | Epoch 40, 4,284 separate development examples, 98.53% development accuracy before domain gating |
| Original synthetic benchmark | 1,078 / 1,080 (99.81%), compared with v1: 1,009 / 1,080 (93.43%) |
| Separate English/Arabic challenge | 83 / 84 (98.81%) |
| Safety regression examples | 38 / 38 abstentions |
| Additional post-calibration safety regression | 32 / 32 abstentions |
| SHA-256 | `ac5ba8b2d1d8e832fec0a2052443f2afc75e6803e743ca8aa7b1cda561613a69` |

## Evaluation scope

- The original benchmark is frozen from v1 and contains unseen template phrasing but shared banking task terms. The challenge contains separately authored examples, not real customer traffic. No exact normalized overlap between the generated training set and the evaluation or development sets was found.
- Checkpoint selection uses development data rather than the legacy benchmark. The domain-content gate is a post-training safeguard, calibrated with the safety regression examples; those examples are not an independent security assessment. The legacy and challenge scores measure the complete routing system with that gate. See `evaluation.json` for per-intent counts, remaining errors, training history, artifact hashes, and overlap checks.
- Three in-scope requests were conservatively rejected across the legacy and challenge sets. The model has not achieved 99% on the separate challenge or development set. These results are not evidence of general 99% model competence, real-world accuracy, or production security. No customer data, external model, pretrained weights or third-party corpus was used.

## Reproduce

Python 3 and NumPy are required. Run from the repository root:

```bash
python -m pip install numpy==2.3.5
OPENBLAS_NUM_THREADS=1 python models/tiny-banking/train.py
sha256sum models/tiny-banking/model.json
npm test
```

Training writes the weights and evaluation report. Numeric libraries/platforms can produce slight differences. To re-evaluate the existing checkpoint without updating its weights:

```bash
OPENBLAS_NUM_THREADS=1 python models/tiny-banking/finalize.py
```

The Node regression test validates the artifact and benchmark hashes, verifies the documented evaluation counts against the actual runtime and enforces at least 99% original benchmark accuracy and full safety regression abstention.

## Runtime integration

Inference runs locally in Node via `server/tiny-banking-model.ts`; the model has no tools, permissions or transaction API. It supports navigation intents and abstains for unsupported requests. In enterprise mode the BFF obtains factual summaries directly from the actor's authorized Java workspace and never sends account records to the model.

An optional private, externally installed Ollama model (e.g. Qwen) may classify additional navigation questions; actual pretrained model inference was not validated in this increment. Neither model can approve, initiate or execute a monetary instruction.
