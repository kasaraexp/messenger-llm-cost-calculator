import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  calculateHybridRouter,
  calculateProviderCost,
  calculateWorkload,
  compareProviders,
  formatCsv,
  formatJson,
  formatMarkdown,
  formatTable,
  loadCatalog,
} from '../src/calculator.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../bin/cli.mjs');

test('calculateWorkload computes exact multi-turn tokens and Cyrillic +35% overhead', () => {
  const base = calculateWorkload({
    dialogsPerDay: 100,
    daysPerMonth: 30,
    turnsPerDialog: 4,
    systemPromptTokens: 1000,
    userTokensPerTurn: 100,
    assistantTokensPerTurn: 200,
    cyrillic: false,
    voicePct: 0,
    cacheHitPct: 70,
  });

  // 4 turns:
  // prefix per dialog = 4*1000 + (4*3/2)*(100+200) = 4000 + 6*300 = 5800
  // fresh user per dialog = 4*100 = 400
  // total input per dialog = 6200; output per dialog = 4*200 = 800
  // monthlyDialogs = 3000
  assert.equal(base.monthlyDialogs, 3000);
  assert.equal(base.inputTokensPerDialog, 6200);
  assert.equal(base.outputTokensPerDialog, 800);
  assert.equal(base.monthlyPrefixTokens, 3000 * 5800);
  assert.equal(base.monthlyFreshInputTokens, 3000 * 400);
  assert.equal(base.monthlyInputTokens, 3000 * 6200);
  assert.equal(base.monthlyOutputTokens, 3000 * 800);
  assert.equal(base.voiceMinutes, 0);

  const cyr = calculateWorkload({
    dialogsPerDay: 100,
    daysPerMonth: 30,
    turnsPerDialog: 4,
    systemPromptTokens: 1000,
    userTokensPerTurn: 100,
    assistantTokensPerTurn: 200,
    cyrillic: true,
    cyrillicMultiplier: 1.35,
    voicePct: 0,
  });

  assert.equal(cyr.monthlyInputTokens, Math.round(base.monthlyInputTokens * 1.35));
  assert.equal(cyr.monthlyOutputTokens, Math.round(base.monthlyOutputTokens * 1.35));
});

test('calculateProviderCost applies Prompt Cache discount, voice STT, and RUB/KZT conversion accurately', () => {
  const workload = calculateWorkload({
    dialogsPerDay: 100,
    daysPerMonth: 10, // 1000 dialogs
    turnsPerDialog: 1,
    systemPromptTokens: 1000,
    userTokensPerTurn: 1000,
    assistantTokensPerTurn: 1000,
    cyrillic: false,
    voicePct: 50,
    avgVoiceSeconds: 30,
    cacheHitPct: 80,
  });
  // 1000 dialogs * 1 turn:
  // prefix = 1,000,000 tokens; fresh = 1,000,000 tokens; total input = 2,000,000; output = 1,000,000
  // voice: 500 messages * 30s = 250 minutes -> at $0.006/min = $1.50
  assert.equal(workload.monthlyPrefixTokens, 1_000_000);
  assert.equal(workload.monthlyInputTokens, 2_000_000);
  assert.equal(workload.monthlyOutputTokens, 1_000_000);
  assert.equal(workload.voiceMinutes, 250);

  const providerWithCache = {
    id: 'test-cache',
    name: 'Test Cache',
    usd_per_1m_in: 1.0,
    usd_per_1m_out: 4.0,
    cache_discount: 0.9,
    monthly_fixed_usd: 0,
  };

  // Cached tokens = 1M * 0.8 = 0.8M @ $0.10 = $0.08
  // Uncached input = 2M - 0.8M = 1.2M @ $1.00 = $1.20
  // Output = 1M @ $4.00 = $4.00
  // LLM = $5.28, STT = $1.50, Total = $6.78
  const res = calculateProviderCost(providerWithCache, workload, {
    fxRates: { USD: 1, RUB: 80, KZT: 500 },
    sttUsdPerMin: 0.006,
  });
  assert.equal(res.cachedTokens, 800_000);
  assert.equal(res.llmCostUsd, 5.28);
  assert.equal(res.sttCostUsd, 1.5);
  assert.equal(res.totalUsd, 6.78);
  assert.equal(res.totalRub, 542.4);
  assert.equal(res.totalKzt, 3390);

  // Provider without caching ignores cacheHitPct
  const providerNoCache = {
    ...providerWithCache,
    id: 'test-nocache',
    cache_discount: 0,
  };
  const noCacheRes = calculateProviderCost(providerNoCache, workload, {
    fxRates: { USD: 1, RUB: 80, KZT: 500 },
    sttUsdPerMin: 0.006,
  });
  // Input = 2M @ $1.00 = $2.00; Output = $4.00; LLM = $6.00; STT = $1.50; Total = $7.50
  assert.equal(noCacheRes.cachedTokens, 0);
  assert.equal(noCacheRes.llmCostUsd, 6.0);
  assert.equal(noCacheRes.totalUsd, 7.5);
});

test('tiered routing blends cheap and flagship tiers accurately', () => {
  const workload = calculateWorkload({
    dialogsPerDay: 100,
    daysPerMonth: 10,
    turnsPerDialog: 1,
    systemPromptTokens: 0,
    userTokensPerTurn: 1000,
    assistantTokensPerTurn: 1000,
    cyrillic: false,
    voicePct: 0,
    cacheHitPct: 0,
  });

  const provider = {
    id: 'multi',
    name: 'MultiTier',
    usd_per_1m_in: 1,
    usd_per_1m_out: 1,
    cache_discount: 0,
    tiers: {
      cheap: { model: 'fast', usd_per_1m_in: 1, usd_per_1m_out: 1, cache_discount: 0 }, // $2 total
      flagship: { model: 'pro', usd_per_1m_in: 10, usd_per_1m_out: 10, cache_discount: 0 }, // $20 total
    },
  };

  // 80% * $2 + 20% * $20 = $1.60 + $4.00 = $5.60
  const tiered = calculateProviderCost(provider, workload, {
    tiered: true,
    cheapRatio: 0.8,
    fxRates: { USD: 1, RUB: 100, KZT: 500 },
  });
  assert.equal(tiered.tiered, true);
  assert.equal(tiered.totalUsd, 5.6);
  assert.equal(tiered.totalRub, 560);
  assert.match(tiered.model, /80% fast \+ 20% pro/);

  // Cross-provider hybrid router
  const hybrid = calculateHybridRouter(
    { name: 'CheapA', usd_per_1m_in: 1, usd_per_1m_out: 1, cache_discount: 0 },
    { name: 'FlagB', usd_per_1m_in: 10, usd_per_1m_out: 10, cache_discount: 0 },
    {
      dialogsPerDay: 100,
      daysPerMonth: 10,
      turnsPerDialog: 1,
      systemPromptTokens: 0,
      userTokensPerTurn: 1000,
      assistantTokensPerTurn: 1000,
      cyrillic: false,
      voicePct: 0,
      cacheHitPct: 0,
      cheapRatio: 0.8,
      fxRates: { USD: 1, RUB: 100, KZT: 500 },
    },
  );
  assert.equal(hybrid.totalUsd, 5.6);
});

test('default catalog loads cleanly and all output formatters work', () => {
  const catalog = loadCatalog();
  assert.ok(catalog.providers.length >= 12);

  const report = compareProviders({ preset: 'whatsapp-smb', currency: 'KZT' }, catalog);
  assert.equal(report.currency, 'KZT');
  assert.equal(report.rows.length, catalog.providers.length);
  // Default sort is ascending by cost
  for (let i = 1; i < report.rows.length; i++) {
    assert.ok(report.rows[i].totalUsd >= report.rows[i - 1].totalUsd);
  }

  const table = formatTable(report);
  assert.match(table, /KZT/);
  assert.match(table, /OpenRouter/);
  assert.match(table, /ProxyAPI/);

  const md = formatMarkdown(report);
  assert.match(md, /\| Provider \| Model \/ Route \|/);
  assert.match(md, /₸/);

  const csv = formatCsv(report);
  const csvLines = csv.trim().split('\n');
  assert.equal(csvLines.length, catalog.providers.length + 1);

  const parsedJson = JSON.parse(formatJson(report));
  assert.equal(parsedJson.rows.length, catalog.providers.length);
});

test('CLI supports presets, custom --rates file, --help, and error exit codes', () => {
  const helpOut = execFileSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8' });
  assert.match(helpOut, /messenger-llm-cost/);
  assert.match(helpOut, /--voice-pct/);

  const jsonOut = execFileSync(
    process.execPath,
    [CLI_PATH, '--preset', 'tg-voice', '--currency', 'RUB', '--format', 'json'],
    { encoding: 'utf8' },
  );
  const parsed = JSON.parse(jsonOut);
  assert.equal(parsed.preset, 'tg-voice');
  assert.equal(parsed.workload.voicePct, 65);
  assert.ok(parsed.rows.length >= 12);

  // Test custom rates JSON file
  const tmpFile = path.join(os.tmpdir(), `custom-rates-${Date.now()}.json`);
  fs.writeFileSync(
    tmpFile,
    JSON.stringify({
      fx_defaults: { USD: 1, RUB: 90, KZT: 500 },
      providers: [
        {
          id: 'my-local-vllm',
          name: 'Self-Hosted vLLM',
          usd_per_1m_in: 0.05,
          usd_per_1m_out: 0.15,
          cache_discount: 0.5,
          monthly_fixed_usd: 100,
          payment_methods: ['Local GPU server'],
        },
      ],
    }),
    'utf8',
  );
  try {
    const customOut = execFileSync(
      process.execPath,
      [CLI_PATH, '--rates', tmpFile, '--dialogs', '200', '--format', 'json'],
      { encoding: 'utf8' },
    );
    const customParsed = JSON.parse(customOut);
    assert.equal(customParsed.rows.length, 1);
    assert.equal(customParsed.rows[0].name, 'Self-Hosted vLLM');
    assert.equal(customParsed.rows[0].fixedCostUsd, 100);
  } finally {
    fs.unlinkSync(tmpFile);
  }

  // Invalid preset exits non-zero
  assert.throws(() => {
    execFileSync(process.execPath, [CLI_PATH, '--preset', 'does-not-exist'], { stdio: 'pipe' });
  });
});
