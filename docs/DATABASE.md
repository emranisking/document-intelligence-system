# Database schema

Source of truth: [`backend/src/database/migrations/001_init.sql`](../backend/src/database/migrations/001_init.sql). Money is `numeric(18,4)`; arithmetic uses Python `Decimal`.

![ER diagram](diagrams/database.png)

```mermaid
erDiagram
  tenants ||--o{ users : has
  tenants ||--o{ documents : owns
  users ||--o{ documents : uploads
  documents ||--o{ document_pages : "extracted text"
  documents ||--o{ invoices : contains
  documents ||--o{ processing_history : records
  documents ||--o{ outbox_events : emits
  documents ||--o{ document_chunks : "indexed as"
  invoices ||--o{ invoice_line_items : has
  invoices ||--o{ validation_errors : has
  invoices ||--o{ invoice_corrections : "audited by"
  invoices ||--o{ document_comparisons : "compared in"
  users ||--o{ invoice_corrections : makes
  documents {
    uuid id PK
    uuid tenant_id FK
    text filename
    text file_type
    text storage_key
    text file_hash
    text status
    text index_status
    text error_code
    int version
  }
  document_pages {
    uuid document_id FK
    int page_number
    text sheet
    text extracted_text
    text extraction_method
    numeric ocr_confidence
  }
  invoices {
    uuid id PK
    uuid document_id FK
    text record_type
    text invoice_number
    date invoice_date
    text supplier_name
    text customer_name
    numeric subtotal
    numeric tax
    numeric total
    text currency
    jsonb data
    jsonb original_data
    jsonb fields "evidence and confidence"
    jsonb extraction "provider, model, prompt"
    text review_status
    int revision
  }
  invoice_line_items {
    uuid invoice_id FK
    text description
    numeric quantity
    numeric unit_price
    numeric line_total
  }
  validation_errors {
    uuid invoice_id FK
    text field_name
    text error_code
    text severity
    text expected_value
    text actual_value
  }
  invoice_corrections {
    uuid invoice_id FK
    uuid user_id FK
    text field_name
    text old_value
    text new_value
    timestamptz corrected_at
  }
  document_comparisons {
    uuid invoice_a FK
    uuid invoice_b FK
    text status
    jsonb fields
  }
  document_chunks {
    uuid document_id FK
    text content
    vector embedding
    tsvector tsv
  }
```
