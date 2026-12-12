'use client';
import { useState } from 'react';
import DocumentTable from '@/components/DocumentTable';
import Shell from '@/components/Shell';
import { api, label } from '@/lib/api';
import { usePolling } from '@/lib/usePolling';

export default function Documents() {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const { data, error, refresh } = usePolling(() => api(`/documents?page=${page}&status=${status}`),
    // keep refreshing: a retried job leaves and re-enters a filtered list
    () => true, `${status}:${page}`, 2000);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <Shell slim eyebrow="Library" title="All documents">
      {error && <div className="alert">{error}</div>}
      <div className="card">
        <div className="row between">
          <div className="pill-tabs">
            {['', 'NEEDS_REVIEW', 'FAILED', 'COMPLETED'].map((s) => (
              <button key={s} className={s === status ? 'on' : ''} onClick={() => { setStatus(s); setPage(1); }}>{s ? label(s) : 'All'}</button>
            ))}
          </div>
          <div className="row">
            <button className="small ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span className="muted">Page {page} of {pages}</span>
            <button className="small ghost" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        </div>
        {data && <DocumentTable items={data.items} onChange={refresh} />}
      </div>
    </Shell>
  );
}
