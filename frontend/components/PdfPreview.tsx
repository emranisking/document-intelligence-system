'use client';
import { useEffect, useRef, useState } from 'react';

const MAX_PAGES = 10;

/** Draws PDF pages on canvases, so the preview also works where the browser has no PDF viewer. */
export default function PdfPreview({ url }: { url: string }) {
  const holder = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState('Loading preview…');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
        pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).toString();
        const document_ = await pdfjs.getDocument({ url, isEvalSupported: false } as any).promise;
        const canvases: HTMLCanvasElement[] = [];
        for (let number = 1; number <= Math.min(document_.numPages, MAX_PAGES) && !cancelled; number++) {
          const page = await document_.getPage(number);
          const viewport = page.getViewport({ scale: 1.6 });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          canvas.setAttribute('aria-label', `Page ${number}`);
          await page.render({ canvas, viewport } as any).promise;
          canvases.push(canvas);
        }
        if (cancelled) return;
        holder.current?.replaceChildren(...canvases);
        setNote(document_.numPages > MAX_PAGES ? `Showing the first ${MAX_PAGES} of ${document_.numPages} pages.` : '');
      } catch {
        if (!cancelled) setNote('The preview could not be drawn. The file may be damaged.');
      }
    })();
    return () => { cancelled = true; };
  }, [url]);

  return (
    <>
      <div ref={holder} className="preview pdf" />
      <p className="muted">{note} <a href={url} target="_blank" rel="noreferrer"><strong>Open original</strong></a></p>
    </>
  );
}
