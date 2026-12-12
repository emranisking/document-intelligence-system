'use client';
import Link from 'next/link';
import DocumentTable from '@/components/DocumentTable';
import Shell from '@/components/Shell';
import Upload from '@/components/Upload';
import { api, FINISHED } from '@/lib/api';
import { usePolling } from '@/lib/usePolling';

export default function Dashboard() {
  const { data, error, refresh } = usePolling(
    async () => ({ stats: await api('/documents/stats'), recent: await api('/documents?pageSize=10') }),
    (d) => d.stats.processing > 0 || d.recent.items.some((i: any) => !FINISHED.includes(i.status)), 'dashboard');
  const stats = data?.stats;
  const tiles = [['Total documents', stats?.total], ['Completed', stats?.completed], ['Needs review', stats?.needsReview],
    ['Failed', stats?.failed], ['Processing', stats?.processing]];
  return (
    <Shell eyebrow="Document intelligence" title="From paper pile to verified data."
      intro="Upload invoices, receipts and spreadsheets. Extraction and checks run in the background.">
      {error && <div className="alert">{error}</div>}
      <div className="grid stats">
        {tiles.map(([name, value], i) => (
          <div className="card stat" key={name as string}><em>0{i + 1}</em><b>{value ?? '–'}</b><span>{name}</span></div>
        ))}
      </div>
      <Upload onDone={refresh} />
      <div className="card">
        <div className="row between"><h2>Recent documents</h2><Link className="btn small ghost" href="/documents">View all</Link></div>
        {data && <DocumentTable items={data.recent.items} onChange={refresh} />}
      </div>
    </Shell>
  );
}
