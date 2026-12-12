'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import InvoiceEditor from '@/components/InvoiceEditor';
import PdfPreview from '@/components/PdfPreview';
import Shell from '@/components/Shell';
import { Badge, Progress } from '@/components/Status';
import { api, FINISHED, label } from '@/lib/api';
import { usePolling } from '@/lib/usePolling';

export default function DocumentPage() {
  const { id } = useParams<{ id: string }>();
  const [tab, setTab] = useState<'original' | 'text' | 'history'>('original');
  const [page, setPage] = useState(1);
  const { data, error, refresh } = usePolling(async () => {
    const [document, status, results, pages] = await Promise.all(
      [`/documents/${id}`, `/documents/${id}/status`, `/documents/${id}/results?pageSize=10&page=${page}`, `/documents/${id}/pages`].map((u) => api(u)));
    return { document, status, results, pages };
  }, (d) => !FINISHED.includes(d.document.status), `${id}:${page}`);

  const document = data?.document;
  const file = `/api/documents/${id}/file`;
  return (
    <Shell slim eyebrow="Review" title={document?.filename ?? 'Document'}>
      {error && <div className="alert">{error}</div>}
      {data && document && (
        <>
          <div className="card row between">
            <div className="row"><Badge value={document.status} /><Progress status={document.status} /></div>
            {document.status === 'FAILED' && (
              <button onClick={async () => { await api(`/documents/${id}/reprocess`, { method: 'POST' }); refresh(); }}>Reprocess</button>
            )}
          </div>
          {document.error_message && <div className="alert">{document.error_message}</div>}
          <div className="grid two">
            <div className="card">
              <div className="pill-tabs">
                {(['original', 'text', 'history'] as const).map((t) => (
                  <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{label(t === 'text' ? 'extracted text' : t)}</button>
                ))}
              </div>
              <div style={{ marginTop: 14 }}>
                {tab === 'original' && (
                  document.file_type === 'pdf' ? <PdfPreview url={file} />
                    : ['jpg', 'png'].includes(document.file_type) ? <img className="preview" src={file} alt="Original document" />
                    : <p>No browser preview for {document.file_type.toUpperCase()}. <a className="btn small ghost" href={file}>Download original</a></p>
                )}
                {tab === 'text' && data.pages.map((p: any) => (
                  <div key={p.page_number}>
                    <label>Page {p.page_number}{p.sheet && ` · ${p.sheet}`} · {label(p.extraction_method)}{p.ocr_confidence && ` · confidence ${p.ocr_confidence}%`}</label>
                    <pre>{p.extracted_text.slice(0, 20000)}{p.extracted_text.length > 20000 && '\n… shortened for display'}</pre>
                  </div>
                ))}
                {tab === 'history' && (
                  <div className="table-wrap"><table>
                    <thead><tr><th>Stage</th><th>Result</th><th className="num">ms</th><th>Detail</th></tr></thead>
                    <tbody>{data.status.history.map((h: any, i: number) => (
                      <tr key={i}><td>{label(h.stage)}</td><td>{label(h.status)}</td><td className="num">{h.duration_ms ?? ''}</td><td className="muted">{h.message}</td></tr>
                    ))}</tbody>
                  </table></div>
                )}
              </div>
            </div>
            <div>
              {data.results.total > data.results.pageSize && (
                <div className="card row between">
                  <button className="small ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                  <span className="muted">{data.results.total} records · page {page} of {Math.ceil(data.results.total / data.results.pageSize)} · needing review first</span>
                  <button className="small ghost" disabled={page * data.results.pageSize >= data.results.total} onClick={() => setPage(page + 1)}>Next</button>
                </div>
              )}
              {data.results.invoices.map((invoice: any) => (
                <div key={`${invoice.id}:${invoice.revision}:${invoice.reviewStatus}`}>
                  <InvoiceEditor documentId={id} invoice={invoice} onSaved={refresh} />
                  {invoice.comparisons.map((c: any) => {
                    const other = c.invoice_a === invoice.id ? { id: c.document_b, name: c.filename_b } : { id: c.document_a, name: c.filename_a };
                    return (
                      <div className="card row between" key={c.id}>
                        <span>Cross-checked with <Link href={`/documents/${other.id}`}><strong>{other.name}</strong></Link></span>
                        <Badge value={c.status} />
                      </div>
                    );
                  })}
                </div>
              ))}
              {!data.results.invoices.length && <div className="card muted">No invoice data yet.</div>}
            </div>
          </div>
        </>
      )}
    </Shell>
  );
}
