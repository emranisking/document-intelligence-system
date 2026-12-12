CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'reviewer', 'viewer'))
);

CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  uploaded_by uuid REFERENCES users(id),
  filename text NOT NULL,
  file_type text NOT NULL,
  size_bytes bigint NOT NULL,
  storage_key text NOT NULL,
  file_hash text NOT NULL,
  status text NOT NULL DEFAULT 'QUEUED',
  index_status text NOT NULL DEFAULT 'PENDING',
  error_code text,
  error_message text,
  version int NOT NULL DEFAULT 1,
  parse_meta jsonb,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX documents_tenant_status ON documents (tenant_id, status, uploaded_at DESC);
CREATE INDEX documents_tenant_hash ON documents (tenant_id, file_hash);

CREATE TABLE document_pages (
  id bigserial PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_number int NOT NULL,
  sheet text,
  extracted_text text NOT NULL,
  extraction_method text NOT NULL,
  ocr_confidence numeric(5,1),
  UNIQUE (document_id, page_number)
);

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  record_index int NOT NULL,
  record_type text NOT NULL,
  document_type text NOT NULL,
  invoice_number text,
  invoice_date date,
  supplier_name text,
  customer_name text,
  subtotal numeric(18,4),
  tax numeric(18,4),
  total numeric(18,4),
  discount numeric(18,4),
  shipping numeric(18,4),
  currency text,
  data jsonb NOT NULL,
  original_data jsonb NOT NULL,
  fields jsonb NOT NULL DEFAULT '{}',
  page_numbers int[] NOT NULL DEFAULT '{}',
  source jsonb,
  extraction jsonb NOT NULL,
  review_status text NOT NULL DEFAULT 'PENDING',
  revision int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, record_index)
);
CREATE INDEX invoices_number ON invoices (tenant_id, upper(invoice_number));
CREATE INDEX invoices_supplier ON invoices USING gin (supplier_name gin_trgm_ops);
CREATE INDEX invoices_customer ON invoices USING gin (customer_name gin_trgm_ops);
CREATE INDEX invoices_date ON invoices (tenant_id, invoice_date);
CREATE INDEX invoices_document ON invoices (document_id);

CREATE TABLE invoice_line_items (
  id bigserial PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  position int NOT NULL,
  description text,
  quantity numeric(18,4),
  unit_price numeric(18,4),
  line_total numeric(18,4)
);
CREATE INDEX line_items_invoice ON invoice_line_items (invoice_id);

CREATE TABLE validation_errors (
  id bigserial PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  field_name text,
  error_code text NOT NULL,
  severity text NOT NULL,
  message text NOT NULL,
  expected_value text,
  actual_value text
);
CREATE INDEX validation_errors_invoice ON validation_errors (invoice_id);

CREATE TABLE invoice_corrections (
  id bigserial PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  field_name text NOT NULL,
  old_value text,
  new_value text,
  corrected_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE processing_history (
  id bigserial PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version int NOT NULL,
  stage text NOT NULL,
  status text NOT NULL,
  attempt int NOT NULL DEFAULT 1,
  message text,
  duration_ms int,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX history_document ON processing_history (document_id, id);

CREATE TABLE document_comparisons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  invoice_a uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  invoice_b uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  status text NOT NULL,
  fields jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (invoice_a, invoice_b)
);

CREATE TABLE document_chunks (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  content text NOT NULL,
  embedding vector(384) NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED
);
CREATE INDEX chunks_tsv ON document_chunks USING gin (tsv);
CREATE INDEX chunks_embedding ON document_chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX chunks_document ON document_chunks (document_id);

-- Written in the same transaction as the state change, then published to the queue.
CREATE TABLE outbox_events (
  id bigserial PRIMARY KEY,
  queue text NOT NULL,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX outbox_pending ON outbox_events (id) WHERE published_at IS NULL;
