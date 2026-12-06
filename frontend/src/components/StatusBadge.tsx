import type { ComplianceStatus } from '../types';
import {
  AlertTriangle,
  CheckCircle2,
  XCircle,
  AlertOctagon,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';

export function ComplianceStatusBadge({ status }: { status: ComplianceStatus }) {
  const styles: Record<ComplianceStatus, { cls: string; label: string; Icon: typeof CheckCircle2 }> = {
    COMPLIANT: {
      cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      label: 'Compliant',
      Icon: CheckCircle2,
    },
    PARTIAL: {
      cls: 'bg-amber-50 text-amber-800 border-amber-200',
      label: 'Partial / Needs Review',
      Icon: AlertTriangle,
    },
    GAP: {
      cls: 'bg-rose-50 text-rose-700 border-rose-200',
      label: 'Gap — Update Needed',
      Icon: XCircle,
    },
    CONTRADICTION_RISK: {
      cls: 'bg-orange-50 text-orange-800 border-orange-200',
      label: 'Contradiction Risk',
      Icon: AlertOctagon,
    },
  };

  const { cls, label, Icon } = styles[status] || styles.PARTIAL;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${cls}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" />
      {label}
    </span>
  );
}

export function StatusDot({ status }: { status: ComplianceStatus | null | undefined }) {
  const color =
    status === 'COMPLIANT'
      ? 'bg-emerald-500'
      : status === 'PARTIAL'
      ? 'bg-amber-500'
      : status === 'GAP'
      ? 'bg-rose-500'
      : status === 'CONTRADICTION_RISK'
      ? 'bg-orange-500'
      : 'bg-slate-300';
  return <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${color}`} />;
}

export function StrengthBadge({ strength }: { strength: 'MANDATORY' | 'EXPECTED' | 'RECOMMENDED' }) {
  const cls =
    strength === 'MANDATORY'
      ? 'bg-slate-900 text-white'
      : strength === 'EXPECTED'
      ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
      : 'bg-slate-100 text-slate-900 border border-slate-300';
  return (
    <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${cls}`}>
      {strength}
    </span>
  );
}

export function VerifiedQuoteBadge({ verified }: { verified: boolean }) {
  return verified ? (
    <span
      title="Quote verified verbatim against extracted PDF page text"
      className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 border border-emerald-200"
    >
      <ShieldCheck className="h-3 w-3" />
      Verified verbatim
    </span>
  ) : (
    <span
      title="Formatting differed slightly from raw PDF text — click Inspect Page to verify"
      className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 border border-amber-200"
    >
      <AlertTriangle className="h-3 w-3" />
      Check source page
    </span>
  );
}

export function Jan2026Badge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 border border-sky-200 px-2 py-0.5 text-[10px] font-semibold text-sky-700">
      <Sparkles className="h-2.5 w-2.5" />
      Updated Jan 2026
    </span>
  );
}
