import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Cpu, Lock, RotateCcw, Wallet } from 'lucide-react';
import { api } from '../lib/api';
import type { LLMSettingsState } from '../types';

const PRESET_CAPS = [0.25, 0.5, 1.0];

export function ModelBudgetMenu() {
  const [state, setState] = useState<LLMSettingsState | null>(null);
  const [open, setOpen] = useState(false);
  const [customCap, setCustomCap] = useState('1.00');
  const [saving, setSaving] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const refresh = () => {
    api
      .getLlmSettings()
      .then((res) => {
        setState(res);
        setCustomCap(res.budget_limit_usd.toFixed(2));
      })
      .catch(() => {
        // ignore transient network errors
      });
  };

  useEffect(() => {
    refresh();
    const handler = () => refresh();
    window.addEventListener('llm-usage-updated', handler);
    return () => window.removeEventListener('llm-usage-updated', handler);
  }, []);

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    if (open) document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, [open]);

  const handleSelectModel = async (modelId: string) => {
    setSaving(true);
    try {
      const updated = await api.updateLlmSettings({ active_model: modelId });
      setState(updated);
    } finally {
      setSaving(false);
    }
  };

  const handleSetCap = async (limitUsd: number) => {
    if (!Number.isFinite(limitUsd) || limitUsd <= 0) return;
    const clamped = Math.min(1.0, limitUsd);
    setSaving(true);
    try {
      const updated = await api.updateLlmSettings({ budget_limit_usd: clamped });
      setState(updated);
      setCustomCap(updated.budget_limit_usd.toFixed(2));
    } finally {
      setSaving(false);
    }
  };

  const handleResetSpend = async () => {
    setSaving(true);
    try {
      const updated = await api.updateLlmSettings({ reset_spend: true });
      setState(updated);
    } finally {
      setSaving(false);
    }
  };

  if (!state) return null;

  const pct = Math.min(100, (state.spent_usd / Math.max(0.01, state.budget_limit_usd)) * 100);
  const shortModel = state.active_model.replace('-preview', '');

  return (
    <div ref={menuRef} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        title="Select Vertex AI Gemini model & configure hard USD spend cap"
        className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
          state.budget_exhausted
            ? 'border-rose-400/60 bg-rose-500/20 text-rose-100 hover:bg-rose-500/30'
            : 'border-white/20 bg-white/10 text-white hover:bg-white/20'
        }`}
      >
        <Cpu className="h-3.5 w-3.5 text-sky-300" />
        <span>{shortModel}</span>
        <span className="text-white/50">·</span>
        <span className={state.budget_exhausted ? 'text-rose-200 font-bold' : 'text-emerald-300'}>
          ${state.spent_usd.toFixed(3)} / ${state.budget_limit_usd.toFixed(2)}
        </span>
        <ChevronDown className="h-3 w-3 text-white" />
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-2 w-96 rounded-xl border border-slate-300 bg-white p-4 text-slate-900 shadow-xl">
          {/* Section 1: Model Picker */}
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wide text-[#0F2942]">
              Vertex AI Gemini Model
            </span>
            <span className="text-[11px] font-semibold text-slate-800">Input / Output per 1M</span>
          </div>

          <div className="mt-2 space-y-1.5">
            {state.models.map((m) => {
              const selected = m.id === state.active_model;
              const locked = Boolean(m.disabled_in_demo);
              return (
                <button
                  key={m.id}
                  disabled={saving || locked}
                  onClick={() => handleSelectModel(m.id)}
                  className={`flex w-full items-start justify-between gap-2 rounded-lg border p-2.5 text-left transition ${
                    locked
                      ? 'cursor-not-allowed border-slate-200 bg-slate-100/80 opacity-75'
                      : selected
                        ? 'border-[#0F2942] bg-sky-50/70 ring-1 ring-[#0F2942]'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold text-slate-950">{m.id}</span>
                      {selected && <Check className="h-3.5 w-3.5 text-[#0F2942]" />}
                      {locked && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-950">
                          <Lock className="h-2.5 w-2.5" />
                          Locked in demo
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-800">{m.best_for}</p>
                    {m.vertex_model !== m.id && (
                      <p className="mt-0.5 text-[10.5px] font-medium text-slate-800">
                        Vertex endpoint: <code>{m.vertex_model}</code>
                      </p>
                    )}
                  </div>
                  <div className="shrink-0 text-right">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-bold text-slate-900">
                      ${m.input_per_1m.toFixed(2)} / ${m.output_per_1m.toFixed(2)}
                    </span>
                    <div className="mt-0.5 text-[10.5px] font-medium text-slate-800">{m.context_window} ctx</div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Section 2: Hard Spend Cap */}
          <div className="mt-4 border-t border-slate-200 pt-3">
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 font-bold uppercase tracking-wide text-[#0F2942]">
                <Wallet className="h-3.5 w-3.5" />
                Hard Budget Cap
              </span>
              <span className="font-bold text-slate-900">
                ${state.spent_usd.toFixed(4)} / ${state.budget_limit_usd.toFixed(2)}
              </span>
            </div>

            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className={`h-full transition-all ${
                  state.budget_exhausted
                    ? 'bg-rose-500'
                    : pct > 75
                      ? 'bg-amber-500'
                      : 'bg-emerald-500'
                }`}
                style={{ width: `${pct}%` }}
              />
            </div>

            <div className="mt-1.5 flex items-center justify-between text-[11px] font-medium text-slate-800">
              <span>
                {state.call_count} live call{state.call_count === 1 ? '' : 's'} ·{' '}
                {(state.total_input_tokens / 1000).toFixed(1)}k in /{' '}
                {(state.total_output_tokens / 1000).toFixed(1)}k out
              </span>
              {!state.public_demo_mode ? (
                <button
                  disabled={saving || state.spent_usd === 0}
                  onClick={handleResetSpend}
                  className="inline-flex items-center gap-1 font-semibold text-[#0F2942] hover:underline disabled:opacity-40"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset spend
                </button>
              ) : (
                <span className="inline-flex items-center gap-1 font-semibold text-[#0F2942]">
                  <Lock className="h-3 w-3" />
                  Cap locked
                </span>
              )}
            </div>

            {!state.public_demo_mode ? (
              <div className="mt-2.5 flex items-center gap-1.5">
                {PRESET_CAPS.map((cap) => (
                  <button
                    key={cap}
                    disabled={saving}
                    onClick={() => handleSetCap(cap)}
                    className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition ${
                      Math.abs(state.budget_limit_usd - cap) < 0.005
                        ? 'border-[#0F2942] bg-[#0F2942] text-white'
                        : 'border-slate-300 bg-slate-50 text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    ${cap.toFixed(2)}
                  </button>
                ))}
                <div className="ml-auto flex items-center gap-1">
                  <span className="text-xs font-bold text-slate-900">$</span>
                  <input
                    value={customCap}
                    onChange={(e) => setCustomCap(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSetCap(parseFloat(customCap));
                    }}
                    className="w-16 rounded-md border border-slate-300 px-1.5 py-1 text-xs font-semibold text-slate-900 focus:border-[#0F2942] focus:outline-none"
                  />
                  <button
                    disabled={saving}
                    onClick={() => handleSetCap(parseFloat(customCap))}
                    className="rounded-md bg-slate-900 px-2 py-1 text-[11px] font-semibold text-white hover:bg-slate-950"
                  >
                    Set
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-2.5 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-2 text-[11px] leading-snug text-slate-950">
                <strong>Public demo guardrail active:</strong> Spend cap is locked at{' '}
                <strong>${state.budget_limit_usd.toFixed(2)}</strong> (with per-IP rate limits and response caching). Precomputed audits &amp; PDFs cost $0.00.
              </div>
            )}

            {!state.public_demo_mode && (
              <p className="mt-2 text-[11px] leading-snug text-slate-800">
                Precomputed baselines cost $0.00. Live Gemini calls stop automatically if spend hits the cap.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
