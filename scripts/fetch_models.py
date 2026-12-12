"""Download the all-MiniLM-L6-v2 (int8 ONNX, Apache-2.0) embedding model and verify checksums.

The files are the Xenova ONNX export, taken from a version-pinned npm package so that
one registry is enough (no Hugging Face access needed)."""
import hashlib, io, sys, tarfile, urllib.request
from pathlib import Path

URL = "https://registry.npmjs.org/@ryanstark24/sfgraph-models/-/sfgraph-models-1.10.0.tgz"
PREFIX = "package/data/Xenova/all-MiniLM-L6-v2/"
FILES = {
    "onnx/model_quantized.onnx": ("model.onnx", "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1"),
    "tokenizer.json": ("tokenizer.json", "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0"),
}

def main() -> None:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent.parent / "processing/models/minilm")
    if all((out / name).exists() for name, _ in FILES.values()):
        print("Model already present:", out)
        return
    out.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(URL, timeout=120) as response:
        archive = tarfile.open(fileobj=io.BytesIO(response.read()), mode="r:gz")
    for member, (name, expected) in FILES.items():
        data = archive.extractfile(PREFIX + member).read()
        digest = hashlib.sha256(data).hexdigest()
        if not digest.startswith(expected):
            sys.exit(f"Checksum mismatch for {member}: {digest}")
        (out / name).write_bytes(data)
    print("Model saved to", out)

if __name__ == "__main__":
    main()
