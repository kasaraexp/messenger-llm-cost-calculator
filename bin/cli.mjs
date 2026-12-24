#!/usr/bin/env node
import {
  compareProviders,
  formatCsv,
  formatJson,
  formatMarkdown,
  formatTable,
} from '../src/calculator.mjs';

const VERSION = '1.0.0';

function printHelp() {
  console.log(`messenger-llm-cost v${VERSION} — Monthly RUB/KZT/USD cost calculator for RU/KZ Telegram & WhatsApp LLM bots

Usage:
  messenger-llm-cost [options]

Options:
  --preset <name>          Load bot profile: whatsapp-smb | tg-support | tg-voice
  --dialogs <n>            Dialogs per day (default: 1000)
  --turns <n>              Average user-assistant turn pairs per dialog (default: 6)
  --days <n>               Days per month (default: 30)
  --system-tokens <n>      Base system prompt tokens before Cyrillic factor (default: 1200)
  --user-tokens <n>        Base user message tokens per turn (default: 100)
  --assistant-tokens <n>   Base assistant reply tokens per turn (default: 150)
  --voice-pct <0..100>     Share of user messages sent as voice notes (default: 20)
  --voice-sec <n>          Average voice note length in seconds (default: 20)
  --stt-rate <usd>         Whisper STT rate in USD per minute (default: 0.006)
  --cache-hit <0..100>     Prompt Cache hit rate on repeated prefix tokens (default: 70)
  --cyrillic               Apply Cyrillic tokenizer overhead (default: ON, +35%)
  --no-cyrillic            Disable Cyrillic tokenizer overhead (1.0x)
  --cyrillic-factor <n>    Custom Cyrillic multiplier (default: 1.35)
  --tiered                 Enable tiered router mode (cheap + flagship blend per provider)
  --cheap-ratio <0..1>     Share of traffic routed to cheap tier when --tiered is set (default: 0.8)
  --currency <code>        Primary currency: RUB | KZT | USD (default: RUB)
  --fx-rub <n>             Override RUB per 1 USD rate
  --fx-kzt <n>             Override KZT per 1 USD rate
  --sort <field>           Sort providers by: cost | name (default: cost)
  --format <type>          Output format: table | markdown | json | csv (default: table)
  --rates <path>           Path to custom provider rates JSON file
  --version, -v            Print version
  --help, -h               Show this help

Examples:
  messenger-llm-cost --preset whatsapp-smb --currency RUB
  messenger-llm-cost --dialogs 1000 --turns 6 --voice-pct 20 --cache-hit 70 --cyrillic --currency KZT --format markdown
  messenger-llm-cost --preset tg-support --tiered --cheap-ratio 0.8 --format table

Live community rates & methodology: https://rullm.org/calculator/`);
}

function parseNumberFlag(flag, raw) {
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid numeric value for ${flag}: "${raw}"`);
  }
  return value;
}

export function parseArgs(argv) {
  const opts = {
    format: 'table',
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--version' || arg === '-v') opts.version = true;
    else if (arg === '--preset') opts.preset = argv[++i];
    else if (arg === '--dialogs') opts.dialogsPerDay = parseNumberFlag(arg, argv[++i]);
    else if (arg === '--turns') opts.turnsPerDialog = parseNumberFlag(arg, argv[++i]);
    else if (arg === '--days') opts.daysPerMonth = parseNumberFlag(arg, argv[++i]);
    else if (arg === '--system-tokens') opts.systemPromptTokens = parseNumberFlag(arg, argv[++i]);
    else if (arg === '--user-tokens') opts.userTokensPerTurn = parseNumberFlag(arg, argv[++i]);
    else if (arg === '--assistant-tokens') opts.assistantTokensPerTurn = parseNumberFlag(arg, argv[++i]);
    else if (arg === '--voice-pct') opts.voicePct = parseNumberFlag(arg, argv[++i]);
    else if (arg === '--voice-sec') opts.avgVoiceSeconds = parseNumberFlag(arg, argv[++i]);
    else if (arg === '--stt-rate') opts.sttUsdPerMin = parseNumberFlag(arg, argv[++i]);
    else if (arg === '--cache-hit') opts.cacheHitPct = parseNumberFlag(arg, argv[++i]);
    else if (arg === '--cyrillic') opts.cyrillic = true;
    else if (arg === '--no-cyrillic') opts.cyrillic = false;
    else if (arg === '--cyrillic-factor') opts.cyrillicMultiplier = parseNumberFlag(arg, argv[++i]);
    else if (arg === '--tiered') opts.tiered = true;
    else if (arg === '--cheap-ratio') opts.cheapRatio = parseNumberFlag(arg, argv[++i]);
    else if (arg === '--currency') opts.currency = String(argv[++i] || '').toUpperCase();
    else if (arg === '--fx-rub') opts.fxRub = parseNumberFlag(arg, argv[++i]);
    else if (arg === '--fx-kzt') opts.fxKzt = parseNumberFlag(arg, argv[++i]);
    else if (arg === '--sort') opts.sortBy = String(argv[++i] || 'cost').toLowerCase();
    else if (arg === '--format') opts.format = String(argv[++i] || 'table').toLowerCase();
    else if (arg === '--rates') opts.ratesPath = argv[++i];
    else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

try {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  if (opts.version) {
    console.log(VERSION);
    process.exit(0);
  }

  const report = compareProviders(opts);
  if (opts.format === 'json') console.log(formatJson(report));
  else if (opts.format === 'markdown') console.log(formatMarkdown(report));
  else if (opts.format === 'csv') console.log(formatCsv(report));
  else if (opts.format === 'table') console.log(formatTable(report));
  else {
    throw new Error(`Unsupported format "${opts.format}". Use table, markdown, json, or csv.`);
  }
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
