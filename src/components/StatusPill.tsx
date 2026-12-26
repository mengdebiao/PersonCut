import type { JobStatus } from '../types';
import { statusLabels } from '../format';

const statusClasses: Record<JobStatus, string> = {
  queued: 'status-queued', analyzing: 'status-analyzing', ready: 'status-ready',
  exporting: 'status-exporting', exported: 'status-exported', empty: 'status-empty',
  failed: 'status-failed', quarantined: 'status-quarantined',
  trashed: 'status-trashed', deleted: 'status-deleted', removalpending: 'status-removalpending',
};

export function StatusPill({ status }: { status: JobStatus }) {
  return <span className={`status-pill ${statusClasses[status]}`}><span className="status-dot" />{statusLabels[status]}</span>;
}
