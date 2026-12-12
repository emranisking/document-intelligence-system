'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import Shell from '@/components/Shell';
import { Badge } from '@/components/Status';
import { api } from '@/lib/api';

const FILTERS = [['invoiceNumber', 'Invoice number', 'text'], ['supplier', 'Supplier', 'text'], ['customer', 'Customer', 'text'],
  ['dateFrom', 'Date from', 'date'], ['dateTo', 'Date to', 'date'], ['currency', 'Currency', 'text'],
  ['minTotal', 'Minimum total', 'number'], ['maxTotal', 'Maximum total', 'number']];

export default function Search() {
  const [mode, setMode] = useState('hybrid');
  const [response, setResponse] = useState<any>(null);
  const [error, setError] = useState('');

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams({ mode });
    new FormData(event.currentTarget).forEach((value, key) => value && params.set(key, String(value)));
    try {
      setResponse(await api(`/documents/search?${params}`));
      setError('');
    } catch (e: any) {
      setError(e.message);
    }
  }

  return (
    <Shell eyebrow="Search" title="Find any invoice." intro="Search exact values, or describe what you are looking for in your own words.">
      <form className="card" onSubmit={search}>
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <input name="q" aria-label="Search" placeholder="e.g. furniture for the new office, or INV-2026-001" />
          <button>Search</button>
        </div>
        <div className="row between" style={{ margin: '14px 0' }}>
          <div className="pill-tabs">
            {['hybrid', 'keyword', 'semantic'].map((m) => (
              <button type="button" key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>{m[0].toUpperCase() + m.slice(1)}</button>
            ))}
          </div>
        </div>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
          {FILTERS.map(([name, text, type]) => (
            <div key={name}><label htmlFor={name}>{text}</label><input id={name} name={name} type={type} step="any" /></div>
          ))}
        </div>
      </form>
      {error && <div className="alert">{error}</div>}
      {response && (
        <div className="card">
          <h2>{response.results.length} result{response.results.length === 1 ? '' : 's'}</h2>
          <div className="table-wrap"><table>
            <thead><tr><th>Document</th><th>Invoice</th><th>Supplier → Customer</th><th className="num">Total</th><th>Matched by</th><th>Status</th></tr></thead>
            <tbody>
              {response.results.map((r: any) => {
                const first = r.invoices[0] ?? {};
                return (
                  <tr key={r.id}>
                    <td><Link href={`/documents/${r.id}`}><strong>{r.filename}</strong></Link></td>
                    <td>{first.invoiceNumber ?? '–'}{r.invoiceCount > 1 && <span className="muted"> +{r.invoiceCount - 1}</span>}<div className="muted">{first.date}</div></td>
                    <td>{first.supplier ?? '–'}<div className="muted">{first.customer}</div></td>
                    <td className="num">{first.total ? `${Number(first.total).toLocaleString(undefined, { minimumFractionDigits: 2 })} ${first.currency ?? ''}` : '–'}</td>
                    <td>{r.matched.join(' + ')}{r.similarity != null && <div className="muted">similarity {r.similarity.toFixed(2)}</div>}</td>
                    <td><Badge value={r.status} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        </div>
      )}
    </Shell>
  );
}
