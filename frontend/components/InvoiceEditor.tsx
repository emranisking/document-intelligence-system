'use client';
import { useState } from 'react';
import { api, label, when } from '@/lib/api';
import { Badge } from './Status';

const FIELDS = ['invoice_number', 'invoice_date', 'supplier_name', 'customer_name', 'subtotal', 'tax', 'total', 'currency', 'discount', 'shipping'];
const COLUMNS = ['description', 'quantity', 'unit_price', 'total'];

/** Inspect one extracted invoice, see its problems, correct it or approve it. */
export default function InvoiceEditor({ documentId, invoice, onSaved }: { documentId: string; invoice: any; onSaved: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(FIELDS.map((f) => [f, invoice.data[f] ?? ''])));
  const [items, setItems] = useState<any[]>(invoice.data.line_items ?? []);
  const [message, setMessage] = useState<{ tone: string; text: string } | null>(null);

  const changed: Record<string, unknown> = Object.fromEntries(
    FIELDS.filter((f) => values[f] !== (invoice.data[f] ?? '')).map((f) => [f, values[f] || null]));
  const itemsOf = (list: any[]) => JSON.stringify(list.map((i) => COLUMNS.map((c) => i[c] || null)));
  if (itemsOf(items) !== itemsOf(invoice.data.line_items ?? [])) changed.line_items = items;
  const dirty = Object.keys(changed).length > 0;

  async function act(work: () => Promise<unknown>, done: string) {
    try {
      await work();
      setMessage({ tone: 'ok', text: done });
      onSaved();
    } catch (e: any) {
      setMessage({ tone: '', text: e.message });
    }
  }
  const save = () => act(() => api(`/documents/${documentId}/corrections`, {
    method: 'PATCH', body: JSON.stringify({ invoiceId: invoice.id, revision: invoice.revision, changes: changed }),
  }), 'Corrections saved and checks re-run.');

  const problemsFor = (field: string) => invoice.validationErrors.filter((e: any) => e.field === field);

  return (
    <div className="card">
      <div className="row between">
        <h2>{invoice.data.invoice_number ?? 'Invoice number not found'}</h2>
        <div className="row"><Badge value={invoice.documentType} /><Badge value={invoice.reviewStatus} /></div>
      </div>
      <p className="muted">
        Page {invoice.pageNumbers.join(', ')} · extracted by {invoice.extraction.provider} ({invoice.extraction.model})
        {invoice.source && ` · sheet ${invoice.source.sheet}, row ${invoice.source.rows.join(', ')}`}
      </p>

      {invoice.validationErrors.map((e: any, i: number) => (
        <div key={i} className={`alert ${e.severity === 'WARNING' ? 'warn' : ''}`}>
          <strong>{e.field ? `${label(e.field)}: ` : ''}</strong>{e.message}
          {e.expected !== null && ` (expected ${e.expected}, found ${e.actual})`}
        </div>
      ))}

      <div className="fields">
        {FIELDS.map((f) => {
          const meta = invoice.fields[f];
          const problems = problemsFor(f);
          const tone = problems.some((p: any) => p.severity === 'ERROR') ? 'error' : problems.length ? 'flag' : '';
          return (
            <div key={f}>
              <label htmlFor={`${invoice.id}-${f}`}>
                {label(f)}
                {meta && meta.status !== 'EXTRACTED' && ` · ${label(meta.status)}`}
                {meta?.confidence != null && meta.status === 'EXTRACTED' && ` · ${Math.round(meta.confidence * 100)}%`}
              </label>
              <input id={`${invoice.id}-${f}`} className={tone} value={values[f]} placeholder="Not found in document"
                onChange={(e) => setValues({ ...values, [f]: e.target.value })} />
              {meta?.evidence && <div className="evidence">“{meta.evidence}”</div>}
            </div>
          );
        })}
      </div>

      <h3 style={{ marginTop: 22 }}>Line items</h3>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Description</th><th>Quantity</th><th>Unit price</th><th>Line total</th><th /></tr></thead>
          <tbody>
            {items.map((item, row) => (
              <tr key={row}>
                {COLUMNS.map((c) => (
                  <td key={c} style={c === 'description' ? { minWidth: 180 } : { width: 100 }}>
                    <input aria-label={`${label(c)} ${row + 1}`} value={item[c] ?? ''}
                      onChange={(e) => setItems(items.map((it, i) => (i === row ? { ...it, [c]: e.target.value } : it)))} />
                  </td>
                ))}
                <td><button className="small ghost" aria-label={`Remove line ${row + 1}`} onClick={() => setItems(items.filter((_, i) => i !== row))}>×</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button className="small ghost" style={{ marginTop: 8 }} onClick={() => setItems([...items, {}])}>Add line</button>

      {message && <div className={`alert ${message.tone}`} style={{ marginTop: 14 }}>{message.text}</div>}
      <div className="row" style={{ marginTop: 16 }}>
        <button disabled={!dirty} onClick={save}>Save corrections</button>
        {invoice.reviewStatus === 'NEEDS_REVIEW' && (
          <button className="ghost" disabled={dirty}
            onClick={() => act(() => api(`/invoices/${invoice.id}/approve`, { method: 'POST' }), 'Invoice approved.')}>Approve as is</button>
        )}
      </div>

      {invoice.corrections.length > 0 && (
        <>
          <h3 style={{ marginTop: 22 }}>Correction history</h3>
          {invoice.corrections.map((c: any, i: number) => (
            <div key={i} className="muted">{when(c.at)} · {c.by} · {label(c.field)}: {c.field === 'line_items' ? 'updated' : `${c.oldValue ?? 'empty'} → ${c.newValue ?? 'empty'}`}</div>
          ))}
        </>
      )}
    </div>
  );
}
