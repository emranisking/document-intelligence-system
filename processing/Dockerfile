# build context: repository root
FROM python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng tesseract-ocr-ben \
    tesseract-ocr-osd && rm -rf /var/lib/apt/lists/*
WORKDIR /srv/processing
COPY processing/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY scripts/fetch_models.py /srv/scripts/
RUN python /srv/scripts/fetch_models.py /srv/processing/models/minilm
COPY processing/app app
RUN useradd --system app
USER app
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2"]
