'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import Shell from '@/components/Shell';
import { Badge } from '@/components/Status';
import { api, label } from '@/lib/api';

function Fields({ fields }: { fields: any[] }) {
  return (
    <div className="table-wrap"><table>
      <thead><tr><th>Field</th><th>First</th><th>Second</th><th>Result</th></tr></thead>
      <tbody>{fields.map((f) => (
        <tr key={f.field}><td>{label(f.field)}</td><td>{f.value_a ?? '–'}</td><td>{f.value_b ?? '–'}</td>
          <td><Badge value={f.result} />{f.difference && <span className="muted"> {f.difference}</span>}</td></tr>
      ))}</tbody>
    </table></div>
  );
}

export default function Compare() {
  const [documents, setDocuments] = useState<any[]>([]);
  const [automatic, setAutomatic] = useState<any[]>([]);
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api('/documents?pageSize=100').then((d) => setDocuments(d.items.filter((i: any) => i.invoice_count > 0))).catch((e) => setError(e.message));
    api('/comparisons').then(setAutomatic).catch((e) => setError(e.message));
  }, []);

  async function compare() {
    try {
      setResult(await api('/comparisons', { method: 'POST', body: JSON.stringify({ documentA: a, documentB: b }) }));
      setError('');
    } catch (e: any) {
      setError(e.message);
      setResult(null);
    }
  }
  const picker = (value: string, set: (v: string) => void, text: string) => (
    <div style={{ flex: 1, minWidth: 220 }}>
      <label>{text}</label>
      <select value={value} onChange={(e) => set(e.target.value)} aria-label={text}>
        <option value="">Select a document</option>
        {documents.map((d) => <option key={d.id} value={d.id}>{d.filename}</option>)}
      </select>
    </div>
  );

  return (
    <Shell slim eyebrow="Verification" title="PDF to PDF and PDF to Excel cross-check">
      <div className="card">
        <div className="row" style={{ alignItems: 'flex-end' }}>
          {picker(a, setA, 'First document')}
          {picker(b, setB, 'Second document')}
          <button disabled={!a || !b || a === b} onClick={compare}>Compare</button>
        </div>
        {error && <div className="alert" style={{ marginTop: 12 }}>{error}</div>}
        {result && (result.results.length ? result.results.map((r: any, i: number) => (
          <div key={i} style={{ marginTop: 18 }}>
            <h3>{r.invoiceNumber} <Badge value={r.status} /></h3>
            <Fields fields={r.fields} />
          </div>
        )) : <p>No invoice number appears in both documents.</p>)}
      </div>
      <div className="card">
        <h2>Found automatically</h2>
        {!automatic.length && <p className="muted">Documents that share an invoice number appear here.</p>}
        {automatic.map((c) => (
          <details key={c.id} style={{ borderTop: '1px solid var(--line)', padding: '10px 0' }}>
            <summary className="row between" style={{ cursor: 'pointer' }}>
              <span><strong>{c.invoice_number}</strong> · <Link href={`/documents/${c.document_a}`}>{c.filename_a}</Link> ↔ <Link href={`/documents/${c.document_b}`}>{c.filename_b}</Link></span>
              <Badge value={c.status} />
            </summary>
            <Fields fields={c.fields} />
          </details>
        ))}
      </div>
    </Shell>
  );
}
