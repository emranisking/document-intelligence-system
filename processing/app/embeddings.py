"""Local sentence embeddings (all-MiniLM-L6-v2, 384 dimensions) for semantic search."""
from functools import lru_cache

import numpy as np
import onnxruntime
from tokenizers import Tokenizer

from .config import settings
from .errors import ProcessingError


@lru_cache(maxsize=1)
def _load():
    model, vocabulary = settings.model_dir / "model.onnx", settings.model_dir / "tokenizer.json"
    if not model.exists():
        raise ProcessingError("EMBEDDING_MODEL_MISSING", "Run scripts/fetch_models.py", transient=True, status=503)
    tokenizer = Tokenizer.from_file(str(vocabulary))
    tokenizer.enable_truncation(max_length=256)
    tokenizer.enable_padding()
    return tokenizer, onnxruntime.InferenceSession(str(model), providers=["CPUExecutionProvider"])


def embed(texts: list[str]) -> list[list[float]]:
    tokenizer, session = _load()
    vectors: list[list[float]] = []
    for start in range(0, len(texts), 32):
        encoded = tokenizer.encode_batch(texts[start:start + 32])
        ids = np.array([e.ids for e in encoded], dtype=np.int64)
        mask = np.array([e.attention_mask for e in encoded], dtype=np.int64)
        feed = {"input_ids": ids, "attention_mask": mask, "token_type_ids": np.zeros_like(ids)}
        hidden = session.run(None, {i.name: feed[i.name] for i in session.get_inputs()})[0]
        pooled = (hidden * mask[..., None]).sum(axis=1) / mask.sum(axis=1, keepdims=True)
        pooled /= np.linalg.norm(pooled, axis=1, keepdims=True)
        vectors.extend(pooled.tolist())
    return vectors


def chunk(text: str, size: int = 700) -> list[str]:
    chunks, current = [], ""
    for line in text.splitlines():
        line = " ".join(line.split())
        if current and len(current) + len(line) > size:
            chunks.append(current)
            current = ""
        current = f"{current}\n{line}".strip()
    if current:
        chunks.append(current)
    return chunks
