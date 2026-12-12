'use client';
import Link from 'next/link';
import { api, when } from '@/lib/api';
import { Badge, Progress } from './Status';

export default function DocumentTable({ items, onChange }: { items: any[]; onChange: () => void }) {
  if (!items.length) return <p className="muted">No documents here yet.</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>File</th><th>Progress</th><th>Status</th><th className="num">Invoices</th><th className="num">Issues</th><th>Uploaded</th><th /></tr></thead>
        <tbody>
          {items.map((d) => (
            <tr key={d.id}>
              <td><Link href={`/documents/${d.id}`}><strong>{d.filename}</strong></Link>
                {d.error_message && <div className="muted">{d.error_message}</div>}</td>
              <td><Progress status={d.status} /></td>
              <td><Badge value={d.status} /></td>
              <td className="num">{d.invoice_count}</td>
              <td className="num">{d.issue_count}</td>
              <td className="muted">{when(d.uploaded_at)}</td>
              <td>
                {d.status === 'FAILED' || d.index_status === 'FAILED' ? (
                  <button className="small ghost" onClick={async () => { await api(`/documents/${d.id}/reprocess`, { method: 'POST' }); onChange(); }}>Retry</button>
                ) : <Link className="btn small ghost" href={`/documents/${d.id}`}>Open</Link>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
