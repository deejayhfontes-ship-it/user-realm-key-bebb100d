// ============================================================
// Medidor de gasto REAL da API Gemini + saldo pré-pago.
//
// O Google não expõe saldo nem fatura por API — só na aba Billing do
// AI Studio. O que a API devolve em cada resposta é o usageMetadata com a
// contagem exata de tokens (inclusive separada por modalidade: texto vs
// imagem). Gasto = esses tokens × tabela oficial de preços abaixo.
//
// Fonte da verdade: Supabase (api_usage / api_credits) — mesmo número em
// qualquer aparelho. localStorage fica só como cache pra UI abrir instantânea
// e como fila de retry se o insert falhar (offline, sessão expirada).
//
// Saldo restante = soma das recargas registradas − gasto desde a 1ª recarga.
// ============================================================
import { supabase } from '@/integrations/supabase/client';

export interface UsageEvent {
    model: string;
    kind: 'text' | 'image';
    /** usageMetadata da resposta do SDK — preferido, traz tokens por modalidade */
    usage?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
        candidatesTokensDetails?: Array<{ modality?: string; tokenCount?: number }>;
    } | null;
    /** Compatibilidade: campos soltos quando não há usageMetadata */
    inputTokens?: number;
    outputTokens?: number;
    images?: number;
}

export interface ModelAgg {
    inTok: number;
    outTok: number;
    imgTok: number;
    images: number;
    cost: number;
}

export interface CostSummary {
    todayCost: number;
    monthCost: number;
    monthImages: number;
    monthInTok: number;
    monthOutTok: number;
    byModelMonth: Array<{ model: string } & ModelAgg>;
    /** Soma das recargas registradas (USD) */
    creditsTotal: number;
    /** Gasto desde a primeira recarga registrada (USD) */
    spentSinceCredit: number;
    /** creditsTotal − spentSinceCredit; null se nunca registrou recarga */
    balance: number | null;
    /** Data da última recarga registrada */
    lastCreditAt: string | null;
    /** true quando o número veio do Supabase; false = só cache local */
    synced: boolean;
}

export interface CreditEntry {
    id: string;
    created_at: string;
    amount_usd: number;
    note: string | null;
}

const CACHE_KEY = 'designer-api-usage-cache';
const PENDING_KEY = 'designer-api-usage-pending';
export const USAGE_UPDATED_EVENT = 'designer-api-usage-updated';

// ── Tabela oficial de preços (USD, Paid Tier) — aistudio.google.com/docs/pricing
//    Conferida em 12/11/2026. Imagem é cobrada POR TOKEN de imagem
//    (ex.: 1K/2K no Pro = 1.120 tokens × $120/1M = $0.134).
interface ModelPrice {
    /** USD por 1M tokens de entrada */
    textIn: number;
    /** USD por 1M tokens de saída (texto + thinking) */
    textOut: number;
    /** USD por 1M tokens de IMAGEM na saída */
    imageOut: number;
    /** Fallback por imagem quando a resposta não separa modalidade (tier 2K) */
    perImage: number;
}

const PRICE_TABLE: Record<string, ModelPrice> = {
    'gemini-3-pro-image':          { textIn: 2.00, textOut: 12.00, imageOut: 120.00, perImage: 0.134 },
    'gemini-nano-banana-2.1':      { textIn: 1.50, textOut: 7.50,  imageOut: 30.00,  perImage: 0.0504 },
    'gemini-3.1-flash-image':      { textIn: 0.50, textOut: 3.00,  imageOut: 60.00,  perImage: 0.101 },
    'gemini-3.1-flash-lite-image': { textIn: 0.25, textOut: 1.50,  imageOut: 30.00,  perImage: 0.0336 },
    'gemini-2.5-flash-image':      { textIn: 0.30, textOut: 2.50,  imageOut: 30.00,  perImage: 0.039 },
    'gemini-3.1-pro-preview':      { textIn: 2.00, textOut: 12.00, imageOut: 0, perImage: 0 }, // >200k tokens: $4/$18
    'gemini-3.8-flash':            { textIn: 0.75, textOut: 3.75,  imageOut: 0, perImage: 0 }, // promo até 31/12/2026 ($1.50/$7.50 depois)
    'gemini-3.7-flash':            { textIn: 0.75, textOut: 3.75,  imageOut: 0, perImage: 0 }, // não listado; assume igual 3.6/3.8
    'gemini-3.6-flash':            { textIn: 0.75, textOut: 3.75,  imageOut: 0, perImage: 0 }, // promo até 31/12/2026
    'gemini-3.5-flash':            { textIn: 1.50, textOut: 9.00,  imageOut: 0, perImage: 0 },
    'gemini-2.5-flash':            { textIn: 0.30, textOut: 2.50,  imageOut: 0, perImage: 0 },
};

const DEFAULT_PRICE: ModelPrice = { textIn: 1.00, textOut: 6.00, imageOut: 60.00, perImage: 0.10 };

interface NormalizedUsage {
    inTok: number;
    outTok: number;   // texto + thinking
    imgTok: number;   // tokens de imagem na saída
    images: number;
}

/** Extrai tokens por modalidade do usageMetadata (ou dos campos soltos). */
function normalize(event: UsageEvent): NormalizedUsage {
    const u = event.usage;
    const images = event.images || 0;
    if (!u) {
        return { inTok: event.inputTokens || 0, outTok: event.outputTokens || 0, imgTok: 0, images };
    }
    const inTok = u.promptTokenCount || 0;
    const candidates = u.candidatesTokenCount || 0;
    const thoughts = u.thoughtsTokenCount || 0;
    let imgTok = 0;
    for (const d of u.candidatesTokensDetails || []) {
        if (String(d.modality).toUpperCase() === 'IMAGE') imgTok += d.tokenCount || 0;
    }
    // candidatesTokenCount inclui os tokens de imagem; separa pra cobrar no preço certo
    const outTok = Math.max(0, candidates - imgTok) + thoughts;
    return { inTok, outTok, imgTok, images };
}

function costOf(model: string, n: NormalizedUsage): number {
    const p = PRICE_TABLE[model] || DEFAULT_PRICE;
    const inCost = (n.inTok / 1_000_000) * p.textIn;
    const outCost = (n.outTok / 1_000_000) * p.textOut;
    // Se a API separou os tokens de imagem, cobra por token (exato).
    // Senão, cai no preço médio por imagem.
    const imgCost = n.imgTok > 0 ? (n.imgTok / 1_000_000) * p.imageOut : n.images * p.perImage;
    return inCost + outCost + imgCost;
}

// ── Cache local (UI instantânea + fila de retry) ──────────────────────

interface UsageRow {
    created_at: string;
    model: string;
    kind: 'text' | 'image';
    input_tokens: number;
    output_tokens: number;
    image_tokens: number;
    images: number;
    cost_usd: number;
}

interface CacheShape {
    rows: UsageRow[];       // últimos 60 dias
    credits: CreditEntry[];
    fetchedAt: number;
}

function loadCache(): CacheShape {
    try {
        const raw = localStorage.getItem(CACHE_KEY);
        if (raw) return JSON.parse(raw);
    } catch { }
    return { rows: [], credits: [], fetchedAt: 0 };
}

function saveCache(c: CacheShape) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch { }
}

function loadPending(): UsageRow[] {
    try {
        const raw = localStorage.getItem(PENDING_KEY);
        if (raw) return JSON.parse(raw);
    } catch { }
    return [];
}

function savePending(rows: UsageRow[]) {
    try { localStorage.setItem(PENDING_KEY, JSON.stringify(rows)); } catch { }
}

function emit() {
    window.dispatchEvent(new CustomEvent(USAGE_UPDATED_EVENT));
}

// ── Gravação ───────────────────────────────────────────────────────────

/** Reenvia linhas que falharam antes (offline, sessão expirada). */
async function flushPending() {
    const pending = loadPending();
    if (!pending.length) return;
    const { error } = await (supabase.from('api_usage') as any).insert(pending);
    if (!error) {
        savePending([]);
        console.log(`[ApiCost] ${pending.length} registro(s) pendente(s) sincronizado(s)`);
    }
}

export function recordUsage(event: UsageEvent) {
    const n = normalize(event);
    const row: UsageRow = {
        created_at: new Date().toISOString(),
        model: event.model,
        kind: event.kind,
        input_tokens: n.inTok,
        output_tokens: n.outTok,
        image_tokens: n.imgTok,
        images: n.images,
        cost_usd: Number(costOf(event.model, n).toFixed(6)),
    };

    // UI primeiro (otimista), banco depois
    const cache = loadCache();
    cache.rows.push(row);
    saveCache(cache);
    emit();

    (async () => {
        const { error } = await (supabase.from('api_usage') as any).insert(row);
        if (error) {
            console.warn('[ApiCost] insert falhou, guardando pra reenviar:', error.message);
            savePending([...loadPending(), row]);
        } else {
            flushPending();
        }
    })();
}

export async function addCredit(amountUsd: number, note?: string): Promise<{ error: string | null }> {
    const { error } = await (supabase.from('api_credits') as any).insert({ amount_usd: amountUsd, note: note || null });
    if (error) return { error: error.message };
    await refreshFromServer();
    return { error: null };
}

export async function removeCredit(id: string): Promise<{ error: string | null }> {
    const { error } = await (supabase.from('api_credits') as any).delete().eq('id', id);
    if (error) return { error: error.message };
    await refreshFromServer();
    return { error: null };
}

// ── Leitura ────────────────────────────────────────────────────────────

let refreshing: Promise<void> | null = null;

/** Baixa do Supabase os últimos 60 dias de uso + todas as recargas e atualiza o cache. */
export function refreshFromServer(): Promise<void> {
    if (refreshing) return refreshing;
    refreshing = (async () => {
        await flushPending();
        const since = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
        const [usage, credits] = await Promise.all([
            (supabase.from('api_usage') as any)
                .select('created_at, model, kind, input_tokens, output_tokens, image_tokens, images, cost_usd')
                .gte('created_at', since)
                .order('created_at', { ascending: true })
                .limit(5000),
            (supabase.from('api_credits') as any)
                .select('id, created_at, amount_usd, note')
                .order('created_at', { ascending: true }),
        ]);
        if (usage.error || credits.error) {
            console.warn('[ApiCost] refresh falhou:', usage.error?.message || credits.error?.message);
            return;
        }
        // Gasto desde a 1ª recarga pode ser mais antigo que 60 dias — busca o total à parte
        let spentSinceCredit: number | null = null;
        const firstCredit = credits.data?.[0]?.created_at as string | undefined;
        if (firstCredit && firstCredit < since) {
            const { data } = await (supabase.from('api_usage') as any)
                .select('cost_usd')
                .gte('created_at', firstCredit)
                .limit(50000);
            spentSinceCredit = (data || []).reduce((s: number, r: any) => s + Number(r.cost_usd || 0), 0);
        }
        saveCache({
            rows: (usage.data || []).map((r: any) => ({ ...r, cost_usd: Number(r.cost_usd) })),
            credits: (credits.data || []).map((c: any) => ({ ...c, amount_usd: Number(c.amount_usd) })),
            fetchedAt: Date.now(),
            ...(spentSinceCredit !== null ? { spentOverride: spentSinceCredit } : {}),
        } as CacheShape);
        emit();
    })().finally(() => { refreshing = null; });
    return refreshing;
}

export function getCostSummary(): CostSummary {
    const cache = loadCache() as CacheShape & { spentOverride?: number };
    const today = new Date().toISOString().slice(0, 10);
    const monthPrefix = today.slice(0, 7);

    let todayCost = 0, monthCost = 0, monthImages = 0, monthInTok = 0, monthOutTok = 0;
    const byModel: Record<string, ModelAgg> = {};

    const credits = cache.credits || [];
    const creditsTotal = credits.reduce((s, c) => s + c.amount_usd, 0);
    const firstCreditAt = credits[0]?.created_at ?? null;
    const lastCreditAt = credits[credits.length - 1]?.created_at ?? null;
    let spentSinceCredit = 0;

    for (const r of cache.rows) {
        const day = r.created_at.slice(0, 10);
        if (day === today) todayCost += r.cost_usd;
        if (firstCreditAt && r.created_at >= firstCreditAt) spentSinceCredit += r.cost_usd;
        if (day.startsWith(monthPrefix)) {
            monthCost += r.cost_usd;
            monthImages += r.images;
            monthInTok += r.input_tokens;
            monthOutTok += r.output_tokens + r.image_tokens;
            const agg = byModel[r.model] || { inTok: 0, outTok: 0, imgTok: 0, images: 0, cost: 0 };
            agg.inTok += r.input_tokens;
            agg.outTok += r.output_tokens;
            agg.imgTok += r.image_tokens;
            agg.images += r.images;
            agg.cost += r.cost_usd;
            byModel[r.model] = agg;
        }
    }
    if (typeof cache.spentOverride === 'number') spentSinceCredit = cache.spentOverride;

    return {
        todayCost,
        monthCost,
        monthImages,
        monthInTok,
        monthOutTok,
        byModelMonth: Object.entries(byModel)
            .map(([model, m]) => ({ model, ...m }))
            .sort((a, b) => b.cost - a.cost),
        creditsTotal,
        spentSinceCredit,
        balance: firstCreditAt ? creditsTotal - spentSinceCredit : null,
        lastCreditAt,
        synced: cache.fetchedAt > 0,
    };
}

export function getCredits(): CreditEntry[] {
    return loadCache().credits || [];
}

/** Limpa só o cache local; o histórico no banco é preservado. */
export function resetUsage() {
    try {
        localStorage.removeItem(CACHE_KEY);
    } catch { }
    emit();
}

export function formatUsd(v: number): string {
    const sign = v < 0 ? '-' : '';
    const a = Math.abs(v);
    if (a >= 1) return `${sign}$${a.toFixed(2)}`;
    return `${sign}$${a.toFixed(3)}`;
}
