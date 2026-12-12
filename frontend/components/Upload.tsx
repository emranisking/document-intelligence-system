'use client';
import { useRef, useState } from 'react';
import { api } from '@/lib/api';

export default function Upload({ onDone }: { onDone: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(0);
  const [problems, setProblems] = useState<string[]>([]);

  async function send() {
    setBusy(true);
    setProblems([]);
    const failed: string[] = [];
    // one request per file: one bad or oversized file cannot sink the rest, and progress is visible
    for (const [index, file] of files.entries()) {
      setSent(index + 1);
      const form = new FormData();
      form.append('files', file);
      try {
        const { documents } = await api('/documents/upload', { method: 'POST', body: form });
        failed.push(...documents.filter((d: any) => d.status === 'REJECTED').map((d: any) => `${d.filename}: ${d.error}`));
        onDone();
      } catch (e: any) {
        failed.push(`${file.name}: ${e.message}`);
      }
    }
    setProblems(failed);
    setFiles([]);
    if (input.current) input.current.value = '';
    setBusy(false);
  }

  return (
    <div className="card">
      <div className={`drop ${over ? 'over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); setFiles(Array.from(e.dataTransfer.files)); }}>
        <h3>Drop documents here</h3>
        <p className="muted">PDF, JPG, PNG, TIFF, XLSX, XLS or CSV · up to 50 MB per file</p>
        <input ref={input} type="file" multiple hidden accept=".pdf,.jpg,.jpeg,.png,.tif,.tiff,.xlsx,.xls,.csv"
          onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
        <div className="row" style={{ justifyContent: 'center' }}>
          <button className="ghost" onClick={() => input.current?.click()}>Choose files</button>
          <button disabled={!files.length || busy} onClick={send}>{busy ? `Uploading ${sent} of ${files.length}…` : `Upload ${files.length || ''}`}</button>
        </div>
        {files.length > 0 && (
          <p className="muted">{files.map((f) => `${f.name} (${(f.size / 1024).toFixed(0)} KB)`).join(' · ')}</p>
        )}
      </div>
      {problems.map((p) => <div key={p} className="alert" style={{ marginTop: 12 }}>{p}</div>)}
    </div>
  );
}
