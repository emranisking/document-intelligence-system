import { label } from '@/lib/api';

const TONE: Record<string, string> = {
  COMPLETED: 'ok', VALID: 'ok', APPROVED: 'ok', MATCH: 'ok', NEEDS_REVIEW: 'warn', FAILED: 'bad', REJECTED: 'bad', MISMATCH: 'bad',
};
export const Badge = ({ value }: { value: string }) => <span className={`badge ${TONE[value] ?? ''}`}>{label(value)}</span>;

const ORDER = ['QUEUED', 'EXTRACTING_TEXT', 'EXTRACTING_DATA', 'VALIDATING_DATA'];

/** Four stages: queued, text/OCR, AI extraction, validation. */
export function Progress({ status }: { status: string }) {
  const at = ORDER.indexOf(status);
  const finished = status === 'COMPLETED' || status === 'NEEDS_REVIEW';
  return (
    <div className="steps" role="progressbar" aria-label={label(status)} aria-valuemin={0} aria-valuemax={4}
      aria-valuenow={finished ? 4 : Math.max(at, 0)}>
      {ORDER.map((stage, i) => (
        <i key={stage} className={status === 'FAILED' ? 'fail' : finished || i < at ? 'done' : i === at ? 'now' : ''} />
      ))}
    </div>
  );
}
