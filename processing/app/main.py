"""Internal HTTP API used by the NestJS workers. Stateless; not meant to be public."""
import hmac
import logging

from fastapi import Depends, FastAPI, File, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from . import comparison, embeddings, pipeline, validation
from .config import settings
from .errors import ProcessingError

log = logging.getLogger("processing")
app = FastAPI(title="DocIntel processing service")


def require_token(x_internal_token: str = Header(default="")):
    if settings.internal_token and not hmac.compare_digest(x_internal_token, settings.internal_token):
        raise HTTPException(401, "invalid internal token")


@app.exception_handler(ProcessingError)
def processing_error(_request, exc: ProcessingError):
    return JSONResponse({"code": exc.code, "message": exc.message, "transient": exc.transient}, exc.status)


class ExtractBody(BaseModel):
    pages: list[dict]
    register_records: list[dict] = Field(default_factory=list)
    register_pages: list[int] = Field(default_factory=list)


class ValidateBody(BaseModel):
    records: list[dict]


class CompareBody(BaseModel):
    a: dict
    b: dict


class EmbedBody(BaseModel):
    texts: list[str] = Field(max_length=2000)
    chunk: bool = False


@app.get("/health")
def health():
    return {"status": "ok", "llm_provider": settings.llm_provider,
            "embedding_model": (settings.model_dir / "model.onnx").exists()}


# sync handlers run in a thread pool, so OCR does not block the event loop
@app.post("/internal/parse", dependencies=[Depends(require_token)])
def parse(file: UploadFile = File(...)):
    data = file.file.read(settings.max_file_bytes + 1)
    return pipeline.parse(file.filename or "", data)


@app.post("/internal/extract", dependencies=[Depends(require_token)])
def extract(body: ExtractBody):
    return {"records": pipeline.extract(body.model_dump())}


@app.post("/internal/validate", dependencies=[Depends(require_token)])
def validate(body: ValidateBody):
    return {"results": [validation.validate(record) for record in body.records]}


@app.post("/internal/compare", dependencies=[Depends(require_token)])
def compare(body: CompareBody):
    return comparison.compare(body.a, body.b)


@app.post("/internal/embed", dependencies=[Depends(require_token)])
def embed(body: EmbedBody):
    texts = [c for t in body.texts for c in embeddings.chunk(t)] if body.chunk else body.texts
    return {"texts": texts, "vectors": embeddings.embed(texts) if texts else []}
