import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_RATES_PATH = path.resolve(__dirname, '../data/providers.json');

export const DEFAULT_OPTIONS = {
  dialogsPerDay: 1000,
  daysPerMonth: 30,
  turnsPerDialog: 6,
  systemPromptTokens: 1200,
  userTokensPerTurn: 100,
  assistantTokensPerTurn: 150,
  cyrillic: true,
  cyrillicMultiplier: 1.35,
  voicePct: 20,
  avgVoiceSeconds: 20,
  cacheHitPct: 70,
  currency: 'RUB',
  tiered: false,
  cheapRatio: 0.8,
  sortBy: 'cost',
};

export function loadCatalog(customPath = DEFAULT_RATES_PATH) {
  const raw = fs.readFileSync(customPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.providers) || parsed.providers.length === 0) {
    throw new Error(`Invalid provider catalog in ${customPath}: expected non-empty "providers" array.`);
  }
  return parsed;
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function round(n, digits = 2) {
  const p = 10 ** digits;
  return Math.round((n + Number.EPSILON) * p) / p;
}

/**
 * Computes exact monthly token volume and voice STT minutes for a multi-turn messenger bot.
 * On turn t (1..T), the prompt sent to the LLM contains:
 *   systemPrompt + (t - 1) * (userTurn + assistantTurn) + newUserTurn
 * The prefix [systemPrompt + conversation history] is eligible for Prompt Caching;
 * the newly arrived user message on turn t is always uncached.
 */
export function calculateWorkload(rawOptions = {}) {
  const opts = { ...DEFAULT_OPTIONS, ...rawOptions };
  const dialogsPerDay = Math.max(0, Number(opts.dialogsPerDay));
  const daysPerMonth = Math.max(1, Number(opts.daysPerMonth));
  const turnsPerDialog = Math.max(1, Math.round(Number(opts.turnsPerDialog)));
  const cyrillic = Boolean(opts.cyrillic);
  const cyrillicMultiplier = cyrillic ? Math.max(1, Number(opts.cyrillicMultiplier) || 1.35) : 1.0;

  const systemTokens = Math.max(0, Number(opts.systemPromptTokens)) * cyrillicMultiplier;
  const userTokens = Math.max(0, Number(opts.userTokensPerTurn)) * cyrillicMultiplier;
  const assistantTokens = Math.max(0, Number(opts.assistantTokensPerTurn)) * cyrillicMultiplier;

  const historyTurnPairsPerDialog = (turnsPerDialog * (turnsPerDialog - 1)) / 2;
  const prefixTokensPerDialog = turnsPerDialog * systemTokens + historyTurnPairsPerDialog * (userTokens + assistantTokens);
  const freshUserTokensPerDialog = turnsPerDialog * userTokens;
  const inputTokensPerDialog = prefixTokensPerDialog + freshUserTokensPerDialog;
  const outputTokensPerDialog = turnsPerDialog * assistantTokens;

  const monthlyDialogs = dialogsPerDay * daysPerMonth;
  const monthlyPrefixTokens = monthlyDialogs * prefixTokensPerDialog;
  const monthlyFreshInputTokens = monthlyDialogs * freshUserTokensPerDialog;
  const monthlyInputTokens = monthlyDialogs * inputTokensPerDialog;
  const monthlyOutputTokens = monthlyDialogs * outputTokensPerDialog;

  const voicePct = clamp(Number(opts.voicePct) || 0, 0, 100);
  const avgVoiceSeconds = Math.max(0, Number(opts.avgVoiceSeconds) || 0);
  const monthlyUserMessages = monthlyDialogs * turnsPerDialog;
  const voiceMessages = monthlyUserMessages * (voicePct / 100);
  const voiceMinutes = (voiceMessages * avgVoiceSeconds) / 60;

  return {
    dialogsPerDay,
    daysPerMonth,
    turnsPerDialog,
    cyrillic,
    cyrillicMultiplier,
    cacheHitPct: clamp(Number(opts.cacheHitPct) || 0, 0, 100),
    voicePct,
    avgVoiceSeconds,
    monthlyDialogs,
    monthlyUserMessages,
    inputTokensPerDialog: Math.round(inputTokensPerDialog),
    outputTokensPerDialog: Math.round(outputTokensPerDialog),
    monthlyPrefixTokens: Math.round(monthlyPrefixTokens),
    monthlyFreshInputTokens: Math.round(monthlyFreshInputTokens),
    monthlyInputTokens: Math.round(monthlyInputTokens),
    monthlyOutputTokens: Math.round(monthlyOutputTokens),
    voiceMessages: Math.round(voiceMessages),
    voiceMinutes: round(voiceMinutes, 2),
  };
}

function computeRateCostUsd(workload, rate, sttUsdPerMin, monthlyFixedUsd = 0) {
  const inputRate = Number(rate.usd_per_1m_in);
  const outputRate = Number(rate.usd_per_1m_out);
  const cacheDiscount = clamp(Number(rate.cache_discount) || 0, 0, 1);

  const effectiveHitRate = cacheDiscount > 0 ? workload.cacheHitPct / 100 : 0;
  const cachedTokens = workload.monthlyPrefixTokens * effectiveHitRate;
  const uncachedInputTokens = workload.monthlyInputTokens - cachedTokens;

  const cachedRate = inputRate * (1 - cacheDiscount);
  const uncachedInputCostUsd = (uncachedInputTokens / 1_000_000) * inputRate;
  const cachedInputCostUsd = (cachedTokens / 1_000_000) * cachedRate;
  const outputCostUsd = (workload.monthlyOutputTokens / 1_000_000) * outputRate;
  const llmCostUsd = uncachedInputCostUsd + cachedInputCostUsd + outputCostUsd;
  const sttCostUsd = workload.voiceMinutes * sttUsdPerMin;
  const fixedCostUsd = Math.max(0, Number(monthlyFixedUsd) || 0);
  const totalCostUsd = llmCostUsd + sttCostUsd + fixedCostUsd;

  return {
    cachedTokens: Math.round(cachedTokens),
    uncachedInputTokens: Math.round(uncachedInputTokens),
    effectiveCacheHitPct: round(effectiveHitRate * 100, 1),
    uncachedInputCostUsd,
    cachedInputCostUsd,
    outputCostUsd,
    llmCostUsd,
    sttCostUsd,
    fixedCostUsd,
    totalCostUsd,
  };
}

export function calculateProviderCost(provider, workload, config = {}) {
  const fx = { USD: 1, RUB: 82.5, KZT: 510, ...(config.fxRates || {}) };
  const sttRate = Number(provider.whisper_usd_per_min ?? config.sttUsdPerMin ?? 0.006);
  const tiered = Boolean(config.tiered);
  const cheapRatio = clamp(Number(config.cheapRatio ?? 0.8), 0, 1);
  const flagshipRatio = 1 - cheapRatio;

  let cost;
  let modelLabel = provider.model || provider.id;

  if (tiered && provider.tiers?.cheap && provider.tiers?.flagship) {
    const cheapCost = computeRateCostUsd(workload, provider.tiers.cheap, 0, 0);
    const flagCost = computeRateCostUsd(workload, provider.tiers.flagship, 0, 0);
    const llmCostUsd = cheapCost.llmCostUsd * cheapRatio + flagCost.llmCostUsd * flagshipRatio;
    const sttCostUsd = workload.voiceMinutes * sttRate;
    const fixedCostUsd = Math.max(0, Number(provider.monthly_fixed_usd) || 0);
    const totalCostUsd = llmCostUsd + sttCostUsd + fixedCostUsd;

    cost = {
      cachedTokens: Math.round(cheapCost.cachedTokens * cheapRatio + flagCost.cachedTokens * flagshipRatio),
      uncachedInputTokens: Math.round(
        cheapCost.uncachedInputTokens * cheapRatio + flagCost.uncachedInputTokens * flagshipRatio,
      ),
      effectiveCacheHitPct: round(
        cheapCost.effectiveCacheHitPct * cheapRatio + flagCost.effectiveCacheHitPct * flagshipRatio,
        1,
      ),
      uncachedInputCostUsd: cheapCost.uncachedInputCostUsd * cheapRatio + flagCost.uncachedInputCostUsd * flagshipRatio,
      cachedInputCostUsd: cheapCost.cachedInputCostUsd * cheapRatio + flagCost.cachedInputCostUsd * flagshipRatio,
      outputCostUsd: cheapCost.outputCostUsd * cheapRatio + flagCost.outputCostUsd * flagshipRatio,
      llmCostUsd,
      sttCostUsd,
      fixedCostUsd,
      totalCostUsd,
    };
    const cheapPct = Math.round(cheapRatio * 100);
    const flagPct = 100 - cheapPct;
    modelLabel = `${cheapPct}% ${provider.tiers.cheap.model} + ${flagPct}% ${provider.tiers.flagship.model}`;
  } else {
    cost = computeRateCostUsd(workload, provider, sttRate, provider.monthly_fixed_usd || 0);
  }

  const per1kDialogsUsd = workload.monthlyDialogs > 0 ? (cost.totalCostUsd / workload.monthlyDialogs) * 1000 : 0;

  return {
    id: provider.id,
    name: provider.name,
    category: provider.category || 'custom',
    model: modelLabel,
    tiered: Boolean(tiered && provider.tiers?.cheap && provider.tiers?.flagship),
    paymentMethods: provider.payment_methods || [],
    regionNotes: provider.region_notes || '',
    cachedTokens: cost.cachedTokens,
    uncachedInputTokens: cost.uncachedInputTokens,
    effectiveCacheHitPct: cost.effectiveCacheHitPct,
    llmCostUsd: round(cost.llmCostUsd, 2),
    sttCostUsd: round(cost.sttCostUsd, 2),
    fixedCostUsd: round(cost.fixedCostUsd, 2),
    totalUsd: round(cost.totalCostUsd, 2),
    totalRub: round(cost.totalCostUsd * fx.RUB, 2),
    totalKzt: round(cost.totalCostUsd * fx.KZT, 2),
    per1kDialogsUsd: round(per1kDialogsUsd, 2),
    per1kDialogsRub: round(per1kDialogsUsd * fx.RUB, 2),
    per1kDialogsKzt: round(per1kDialogsUsd * fx.KZT, 2),
  };
}

/**
 * Calculates a cross-provider tiered router (e.g. 80% cheap provider + 20% flagship provider).
 */
export function calculateHybridRouter(cheapProvider, flagshipProvider, rawOptions = {}, catalogMeta = {}) {
  const workload = calculateWorkload(rawOptions);
  const cheapRatio = clamp(Number(rawOptions.cheapRatio ?? 0.8), 0, 1);
  const flagshipRatio = 1 - cheapRatio;
  const fx = { USD: 1, RUB: 82.5, KZT: 510, ...(catalogMeta.fxRates || rawOptions.fxRates || {}) };
  const sttRate = Number(rawOptions.sttUsdPerMin ?? catalogMeta.whisper_stt_usd_per_min ?? 0.006);

  const cheapRes = computeRateCostUsd(workload, cheapProvider, 0, cheapProvider.monthly_fixed_usd || 0);
  const flagRes = computeRateCostUsd(workload, flagshipProvider, 0, flagshipProvider.monthly_fixed_usd || 0);

  const llmCostUsd = cheapRes.llmCostUsd * cheapRatio + flagRes.llmCostUsd * flagshipRatio;
  const sttCostUsd = workload.voiceMinutes * sttRate;
  const fixedCostUsd = (cheapProvider.monthly_fixed_usd || 0) + (flagshipProvider.monthly_fixed_usd || 0);
  const totalCostUsd = llmCostUsd + sttCostUsd + fixedCostUsd;

  return {
    name: `${Math.round(cheapRatio * 100)}% ${cheapProvider.name} + ${Math.round(flagshipRatio * 100)}% ${flagshipProvider.name}`,
    cheapRatio,
    flagshipRatio,
    workload,
    llmCostUsd: round(llmCostUsd, 2),
    sttCostUsd: round(sttCostUsd, 2),
    fixedCostUsd: round(fixedCostUsd, 2),
    totalUsd: round(totalCostUsd, 2),
    totalRub: round(totalCostUsd * fx.RUB, 2),
    totalKzt: round(totalCostUsd * fx.KZT, 2),
  };
}

export function compareProviders(rawOptions = {}, catalogInput = null) {
  const catalog = catalogInput || loadCatalog(rawOptions.ratesPath || DEFAULT_RATES_PATH);
  let merged = { ...DEFAULT_OPTIONS };

  if (rawOptions.preset) {
    const preset = catalog.presets?.[rawOptions.preset];
    if (!preset) {
      const available = Object.keys(catalog.presets || {}).join(', ');
      throw new Error(`Unknown preset "${rawOptions.preset}". Available presets: ${available}`);
    }
    merged = { ...merged, ...preset };
  }

  for (const [key, value] of Object.entries(rawOptions)) {
    if (value !== undefined) merged[key] = value;
  }

  const currency = String(merged.currency || 'RUB').toUpperCase();
  if (!['RUB', 'KZT', 'USD'].includes(currency)) {
    throw new Error(`Unsupported currency "${currency}". Use RUB, KZT, or USD.`);
  }

  const fxRates = {
    USD: 1,
    RUB: Number(merged.fxRub || catalog.fx_defaults?.RUB || 82.5),
    KZT: Number(merged.fxKzt || catalog.fx_defaults?.KZT || 510),
  };
  const sttUsdPerMin = Number(merged.sttUsdPerMin ?? catalog.whisper_stt_usd_per_min ?? 0.006);
  const workload = calculateWorkload(merged);

  const rows = catalog.providers.map(provider =>
    calculateProviderCost(provider, workload, {
      fxRates,
      sttUsdPerMin,
      tiered: merged.tiered,
      cheapRatio: merged.cheapRatio,
    }),
  );

  if (merged.sortBy === 'name') {
    rows.sort((a, b) => a.name.localeCompare(b.name));
  } else {
    rows.sort((a, b) => a.totalUsd - b.totalUsd || a.name.localeCompare(b.name));
  }

  return {
    updatedAt: catalog.updated_at || null,
    disclaimer: catalog.disclaimer || '',
    preset: rawOptions.preset || null,
    currency,
    fxRates,
    sttUsdPerMin,
    tiered: Boolean(merged.tiered),
    cheapRatio: clamp(Number(merged.cheapRatio ?? 0.8), 0, 1),
    workload,
    rows,
  };
}

function currencySymbol(currency) {
  if (currency === 'RUB') return '₽';
  if (currency === 'KZT') return '₸';
  return '$';
}

function formatMoney(amount, currency) {
  const sym = currencySymbol(currency);
  const fixed = amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency === 'USD' ? `${sym}${fixed}` : `${fixed} ${sym}`;
}

function pickCurrencyTotal(row, currency) {
  if (currency === 'RUB') return row.totalRub;
  if (currency === 'KZT') return row.totalKzt;
  return row.totalUsd;
}

function pickCurrencyPer1k(row, currency) {
  if (currency === 'RUB') return row.per1kDialogsRub;
  if (currency === 'KZT') return row.per1kDialogsKzt;
  return row.per1kDialogsUsd;
}

export function formatTable(report) {
  const { workload, currency, fxRates, rows, tiered, cheapRatio } = report;
  const lines = [];
  lines.push(
    `Messenger LLM Monthly Cost Estimate (${currency} | 1 USD = ${fxRates.RUB} ₽ / ${fxRates.KZT} ₸)`,
  );
  lines.push(
    `Workload: ${workload.dialogsPerDay}/day (${workload.monthlyDialogs.toLocaleString('en-US')}/mo) × ${workload.turnsPerDialog} turns | Cyrillic: ${workload.cyrillic ? `ON (×${workload.cyrillicMultiplier})` : 'OFF'} | Cache target: ${workload.cacheHitPct}% | Voice: ${workload.voicePct}% (${workload.voiceMinutes} min/mo)`,
  );
  lines.push(
    `Tokens/mo: ${(workload.monthlyInputTokens / 1e6).toFixed(2)}M input (${(workload.monthlyPrefixTokens / 1e6).toFixed(2)}M cacheable prefix) + ${(workload.monthlyOutputTokens / 1e6).toFixed(2)}M output | Mode: ${tiered ? `Tiered (${Math.round(cheapRatio * 100)}/${Math.round((1 - cheapRatio) * 100)})` : 'Single-model'}`,
  );
  lines.push('');

  const headers = ['Provider', 'Model / Route', `Monthly (${currency})`, `Per 1k dialogs`, 'USD/mo', 'RUB/mo', 'KZT/mo', 'Payments'];
  const tableRows = rows.map(r => [
    r.name,
    r.model,
    formatMoney(pickCurrencyTotal(r, currency), currency),
    formatMoney(pickCurrencyPer1k(r, currency), currency),
    formatMoney(r.totalUsd, 'USD'),
    formatMoney(r.totalRub, 'RUB'),
    formatMoney(r.totalKzt, 'KZT'),
    r.paymentMethods.slice(0, 3).join(', '),
  ]);

  const widths = headers.map((h, i) => Math.max(h.length, ...tableRows.map(r => r[i].length)));
  const fmtRow = cols => cols.map((c, i) => (i >= 2 && i <= 6 ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join(' | ');
  lines.push(fmtRow(headers));
  lines.push(widths.map(w => '-'.repeat(w)).join('-+-'));
  for (const r of tableRows) lines.push(fmtRow(r));

  if (report.disclaimer) {
    lines.push('');
    lines.push(`Note: ${report.disclaimer}`);
  }
  return lines.join('\n');
}

export function formatMarkdown(report) {
  const { workload, currency, fxRates, rows, tiered, cheapRatio } = report;
  const lines = [];
  lines.push(`### Messenger LLM Monthly Cost Estimate (${currency})`);
  lines.push('');
  lines.push(
    `- **Dialogs:** ${workload.dialogsPerDay}/day (${workload.monthlyDialogs.toLocaleString('en-US')}/mo), ${workload.turnsPerDialog} turns/dialog`,
  );
  lines.push(
    `- **Tokens/month:** ${(workload.monthlyInputTokens / 1e6).toFixed(2)}M input + ${(workload.monthlyOutputTokens / 1e6).toFixed(2)}M output (Cyrillic ${workload.cyrillic ? `×${workload.cyrillicMultiplier}` : 'off'}, cache hit target ${workload.cacheHitPct}%)`,
  );
  lines.push(
    `- **Voice STT:** ${workload.voicePct}% of user messages (${workload.voiceMessages.toLocaleString('en-US')} voice notes, ${workload.voiceMinutes} min @ $${report.sttUsdPerMin}/min)`,
  );
  lines.push(
    `- **Routing:** ${tiered ? `Tiered (${Math.round(cheapRatio * 100)}% cheap + ${Math.round((1 - cheapRatio) * 100)}% flagship)` : 'Single model'} | **FX:** 1 USD = ${fxRates.RUB} ₽ / ${fxRates.KZT} ₸`,
  );
  lines.push('');
  lines.push(`| Provider | Model / Route | Monthly (${currency}) | Per 1k dialogs | USD | RUB | KZT | Payments |`);
  lines.push('|---|---|---:|---:|---:|---:|---:|---|');
  for (const r of rows) {
    lines.push(
      `| ${r.name} | ${r.model} | **${formatMoney(pickCurrencyTotal(r, currency), currency)}** | ${formatMoney(pickCurrencyPer1k(r, currency), currency)} | ${formatMoney(r.totalUsd, 'USD')} | ${formatMoney(r.totalRub, 'RUB')} | ${formatMoney(r.totalKzt, 'KZT')} | ${r.paymentMethods.join(', ')} |`,
    );
  }
  if (report.disclaimer) {
    lines.push('');
    lines.push(`> ${report.disclaimer}`);
  }
  return lines.join('\n');
}

function csvEscape(value) {
  const s = String(value ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function formatCsv(report) {
  const header = [
    'id',
    'name',
    'category',
    'model',
    'llm_usd',
    'stt_usd',
    'fixed_usd',
    'total_usd',
    'total_rub',
    'total_kzt',
    'per_1k_dialogs_rub',
    'per_1k_dialogs_kzt',
    'effective_cache_hit_pct',
    'payment_methods',
  ];
  const lines = [header.join(',')];
  for (const r of report.rows) {
    lines.push(
      [
        r.id,
        r.name,
        r.category,
        r.model,
        r.llmCostUsd,
        r.sttCostUsd,
        r.fixedCostUsd,
        r.totalUsd,
        r.totalRub,
        r.totalKzt,
        r.per1kDialogsRub,
        r.per1kDialogsKzt,
        r.effectiveCacheHitPct,
        r.paymentMethods.join('; '),
      ]
        .map(csvEscape)
        .join(','),
    );
  }
  return lines.join('\n');
}

export function formatJson(report) {
  return JSON.stringify(report, null, 2);
}
