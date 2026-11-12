import { useEffect, useState } from 'react';
import { CircleDollarSign, Plus, RefreshCw, Trash2, X, Wallet } from 'lucide-react';
import {
    getCostSummary, getCredits, addCredit, removeCredit, refreshFromServer, formatUsd,
    USAGE_UPDATED_EVENT, type CostSummary, type CreditEntry,
} from '@/lib/apiCostTracker';

// Pill de gasto real da API + saldo pré-pago + painel de breakdown por modelo.
// Gasto = tokens reais do usageMetadata × tabela oficial de preços (Supabase, sincronizado
// entre aparelhos). Saldo = recargas registradas − gasto desde a 1ª recarga.
export function ApiCostBadge() {
    const [summary, setSummary] = useState<CostSummary>(() => getCostSummary());
    const [credits, setCredits] = useState<CreditEntry[]>(() => getCredits());
    const [open, setOpen] = useState(false);
    const [addingCredit, setAddingCredit] = useState(false);
    const [amount, setAmount] = useState('');
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);

    useEffect(() => {
        const refresh = () => { setSummary(getCostSummary()); setCredits(getCredits()); };
        window.addEventListener(USAGE_UPDATED_EVENT, refresh);
        refreshFromServer();
        return () => window.removeEventListener(USAGE_UPDATED_EVENT, refresh);
    }, []);

    const balance = summary.balance;
    const low = balance !== null && balance < 2;
    const empty = balance !== null && balance <= 0;

    const submitCredit = async () => {
        const v = Number(String(amount).replace(',', '.'));
        if (!Number.isFinite(v) || v <= 0) { setErr('Valor inválido'); return; }
        setBusy(true); setErr(null);
        const r = await addCredit(v, note.trim() || undefined);
        setBusy(false);
        if (r.error) { setErr(r.error); return; }
        setAmount(''); setNote(''); setAddingCredit(false);
    };

    const pillColor = open
        ? 'bg-lime-400/15 text-lime-300 border-lime-300/30'
        : empty
            ? 'bg-red-500/15 text-red-300 border-red-400/30'
            : low
                ? 'bg-amber-400/15 text-amber-300 border-amber-300/30'
                : 'bg-white/[0.06] text-white/60 border-white/[0.12] hover:bg-white/[0.1] hover:text-white/80 backdrop-blur-xl';

    return (
        <div className="relative">
            <button
                onClick={() => setOpen(o => !o)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold transition-all duration-200 active:scale-[0.97] border shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] ${pillColor}`}
                title={balance !== null ? 'Saldo restante · gasto hoje' : 'Gasto hoje · mês — registre uma recarga pra ver o saldo'}
            >
                {balance !== null ? <Wallet className="w-3 h-3" /> : <CircleDollarSign className="w-3 h-3" />}
                {balance !== null
                    ? <>{formatUsd(balance)} <span className="opacity-50">·</span> {formatUsd(summary.todayCost)} hoje</>
                    : <>{formatUsd(summary.todayCost)} <span className="opacity-50">·</span> {formatUsd(summary.monthCost)}</>}
            </button>

            {open && (
                <div className="absolute right-0 top-full mt-2 w-80 z-50 rounded-2xl border border-white/[0.12] bg-[#141414]/90 backdrop-blur-2xl shadow-2xl shadow-black/50 p-4 animate-in fade-in slide-in-from-top-2 duration-200">
                    <div className="flex items-center justify-between mb-3">
                        <span className="text-[10px] font-extrabold uppercase tracking-[0.08em] text-white/70">Gasto real da API</span>
                        <div className="flex items-center gap-2">
                            <button
                                onClick={() => refreshFromServer()}
                                className="text-white/40 hover:text-white/80 transition-colors"
                                title="Sincronizar com o servidor"
                            >
                                <RefreshCw className="w-3.5 h-3.5" />
                            </button>
                            <button onClick={() => setOpen(false)} className="text-white/40 hover:text-white/80 transition-colors">
                                <X className="w-3.5 h-3.5" />
                            </button>
                        </div>
                    </div>

                    {/* Saldo */}
                    <div className={`rounded-xl border p-3 mb-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] ${empty ? 'bg-red-500/10 border-red-400/25' : low ? 'bg-amber-400/10 border-amber-300/25' : 'bg-lime-400/10 border-lime-300/20'}`}>
                        <div className="flex items-center justify-between">
                            <div>
                                <div className="text-[9px] uppercase font-bold text-white/50 mb-0.5">Saldo restante</div>
                                {balance !== null ? (
                                    <div className={`text-xl font-black ${empty ? 'text-red-300' : low ? 'text-amber-300' : 'text-lime-300'}`}>{formatUsd(balance)}</div>
                                ) : (
                                    <div className="text-[11px] text-white/60">Registre sua recarga pra ver o saldo</div>
                                )}
                                {balance !== null && (
                                    <div className="text-[9px] text-white/40 mt-0.5">
                                        {formatUsd(summary.creditsTotal)} recarregado · {formatUsd(summary.spentSinceCredit)} gasto
                                    </div>
                                )}
                            </div>
                            <button
                                onClick={() => setAddingCredit(a => !a)}
                                className="flex items-center gap-1 px-2 py-1 rounded-lg text-[9px] font-bold bg-white/[0.08] border border-white/[0.12] text-white/80 hover:bg-white/[0.14] transition-colors"
                            >
                                <Plus className="w-3 h-3" /> Recarga
                            </button>
                        </div>

                        {addingCredit && (
                            <div className="mt-3 space-y-2">
                                <div className="flex gap-2">
                                    <input
                                        value={amount}
                                        onChange={e => setAmount(e.target.value)}
                                        inputMode="decimal"
                                        placeholder="Valor em USD (ex: 20)"
                                        className="flex-1 min-w-0 rounded-lg bg-black/40 border border-white/[0.12] px-2.5 py-1.5 text-[11px] text-white placeholder:text-white/30 outline-none focus:border-lime-300/40"
                                    />
                                </div>
                                <input
                                    value={note}
                                    onChange={e => setNote(e.target.value)}
                                    placeholder="Observação (opcional)"
                                    className="w-full rounded-lg bg-black/40 border border-white/[0.12] px-2.5 py-1.5 text-[11px] text-white placeholder:text-white/30 outline-none focus:border-lime-300/40"
                                />
                                {err && <div className="text-[9px] text-red-300">{err}</div>}
                                <div className="flex gap-2 justify-end">
                                    <button onClick={() => { setAddingCredit(false); setErr(null); }} className="text-[9px] font-bold text-white/40 hover:text-white/70 px-2 py-1">Cancelar</button>
                                    <button
                                        onClick={submitCredit}
                                        disabled={busy}
                                        className="text-[9px] font-bold px-3 py-1 rounded-lg bg-lime-400 text-black hover:bg-lime-300 disabled:opacity-50 transition-colors"
                                    >
                                        {busy ? 'Salvando…' : 'Registrar'}
                                    </button>
                                </div>
                                <div className="text-[8px] text-white/30">Valor igual ao que você pagou no AI Studio → Billing. O Google não expõe o saldo por API; o medidor desconta o gasto real daqui pra frente.</div>
                            </div>
                        )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 mb-3">
                        <div className="rounded-xl bg-white/[0.05] border border-white/[0.08] p-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
                            <div className="text-[9px] uppercase font-bold text-white/40 mb-0.5">Hoje</div>
                            <div className="text-sm font-bold text-white">{formatUsd(summary.todayCost)}</div>
                        </div>
                        <div className="rounded-xl bg-white/[0.05] border border-white/[0.08] p-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
                            <div className="text-[9px] uppercase font-bold text-white/40 mb-0.5">Este Mês</div>
                            <div className="text-sm font-bold text-white">{formatUsd(summary.monthCost)}</div>
                        </div>
                    </div>

                    <div className="text-[9px] text-white/40 mb-2">
                        {summary.monthImages} imagens · {Math.round((summary.monthInTok + summary.monthOutTok) / 1000)}k tokens no mês
                    </div>

                    {summary.byModelMonth.length > 0 && (
                        <div className="space-y-1 mb-3 max-h-36 overflow-y-auto">
                            {summary.byModelMonth.map(m => (
                                <div key={m.model} className="flex items-center justify-between rounded-lg bg-white/[0.04] px-2.5 py-1.5">
                                    <div className="min-w-0">
                                        <div className="text-[10px] font-bold text-white/70 truncate">{m.model}</div>
                                        <div className="text-[8px] text-white/35">
                                            {m.images > 0 ? `${m.images} img · ` : ''}{Math.round((m.inTok + m.outTok + m.imgTok) / 1000)}k tok
                                        </div>
                                    </div>
                                    <span className="text-[10px] font-bold text-white/80 shrink-0 ml-2">{formatUsd(m.cost)}</span>
                                </div>
                            ))}
                        </div>
                    )}

                    {credits.length > 0 && (
                        <div className="mb-3">
                            <div className="text-[9px] uppercase font-bold text-white/40 mb-1">Recargas</div>
                            <div className="space-y-1 max-h-24 overflow-y-auto">
                                {[...credits].reverse().map(c => (
                                    <div key={c.id} className="flex items-center justify-between rounded-lg bg-white/[0.04] px-2.5 py-1.5">
                                        <div className="min-w-0">
                                            <div className="text-[10px] font-bold text-white/70">{formatUsd(c.amount_usd)}</div>
                                            <div className="text-[8px] text-white/35 truncate">
                                                {new Date(c.created_at).toLocaleDateString('pt-BR')}{c.note ? ` · ${c.note}` : ''}
                                            </div>
                                        </div>
                                        <button
                                            onClick={() => { if (confirm('Remover esta recarga do histórico?')) removeCredit(c.id); }}
                                            className="text-white/30 hover:text-red-400 transition-colors ml-2"
                                            title="Remover recarga"
                                        >
                                            <Trash2 className="w-3 h-3" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    <div className="text-[8px] text-white/30">
                        {summary.synced ? 'Sincronizado com o servidor' : 'Só cache local — sincronizando…'} · tokens reais do Google × tabela oficial de preços
                    </div>
                </div>
            )}
        </div>
    );
}
