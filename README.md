# messenger-llm-cost-calculator

Независимый CLI и ESM-библиотека без внешних зависимостей (Node.js 18+) для расчёта **реального месячного бюджета в рублях (`₽`), тенге (`₸`) и долларах (`$`)** на запуск русскоязычного или казахскоязычного **Telegram- или WhatsApp-бота на базе LLM**.

Инструмент учитывает факторы, которые обычно «съедают» 2×–5× бюджета в продакшне СНГ:
1. **Рост контекста в многоходовых диалогах** (`turns`) — каждый следующий ход повторно отправляет историю переписки и системный промпт.
2. **«Налог на кириллицу» (+35% по умолчанию, настраивается)** — русский и казахский текст в BPE-токенизаторах занимает больше токенов, чем английский.
3. **Голосовые сообщения (`.ogg`) + Whisper STT** — в WhatsApp и Telegram 15–65% сообщений приходят голосом, что добавляет отдельную статью расходов на транскрибацию.
4. **Prompt Caching (`--cache-hit`)** — показывает реальную разницу между провайдерами с поддержкой скидки на кэш префикса и без неё.
5. **Двухуровневый роутинг (`--tiered`)** — расчёт гибридной схемы (например, 80% дешёвая модель для FAQ/классификации + 20% флагман для сложных запросов).

> Актуальные снимки цен, формулы и интерактивный веб-калькулятор: **[rullm.org/calculator/](https://rullm.org/calculator/)** и **[rullm.org/prices/](https://rullm.org/prices/)**.  
> Қазақша нұсқасы: [README-KK.md](./README-KK.md)

---

## Быстрый старт (Node.js 18+, 0 зависимостей)

```bash
git clone https://github.com/kasaraexp/messenger-llm-cost-calculator.git
cd messenger-llm-cost-calculator

# Пресет для WhatsApp-бота малого бизнеса (500 диалогов/день, 25% голосовых, кэш 70%)
node ./bin/cli.mjs --preset whatsapp-smb --currency RUB

# Расчёт в тенге (KZT) с выводом Markdown-таблицы
node ./bin/cli.mjs \
  --dialogs 1000 --turns 6 --voice-pct 20 --cache-hit 70 --cyrillic \
  --currency KZT --format markdown

# Двухуровневый роутер (80% базовая модель + 20% флагман)
node ./bin/cli.mjs --preset tg-support --tiered --cheap-ratio 0.8 --currency RUB

# Подключить свой прайс-лист (например, корпоративный договор или свой vLLM)
node ./bin/cli.mjs --rates ./my-rates.json --dialogs 800 --format csv
```

### Основные пресеты

| Пресет (`--preset`) | Сценарий | Диалогов/день | Ходов | Голосовые | Кэш-хит |
|---|---|---:|---:|---:|---:|
| `whatsapp-smb` | WhatsApp-бот продаж и записи (SMB) | 500 | 6 | 25% (18 с) | 70% |
| `tg-support` | Telegram-бот техподдержки и FAQ | 1 000 | 5 | 10% (15 с) | 75% |
| `tg-voice` | Голосовой ассистент / CRM-секретарь | 400 | 8 | 65% (28 с) | 60% |

---

## Пример вывода (`--preset whatsapp-smb --currency RUB`)

> **Дисклеймер:** файл `data/providers.json` содержит открытый редактируемый справочник ориентировочных ставок по 13 официальным API и шлюзам РФ/РК/мира. Тарифы и курсы валют меняются регулярно — проверяйте актуальные цены на [rullm.org/prices/](https://rullm.org/prices/) или передавайте свой файл через `--rates`.

При нагрузке **500 диалогов/день × 6 ходов** (15 000 диалогов/мес, кириллица ×1.35, 25% голосовых по 18 сек = 6 750 мин STT, кэш-хит 70%, курс 1 USD = 82.5 ₽ / 510 ₸):
- Входных токенов в месяц: **226.60M** (из них 215.66M — кэшируемый системный промпт + история).
- Выходных токенов в месяц: **17.01M**.
- Транскрибация голоса (Whisper STT @ $0.006/мин): **$40.50/мес (~3 341 ₽ / ~20 655 ₸)** — эта статья одинаково добавляется поверх LLM-расходов.

| Провайдер / шлюз | Модель / маршрут | В месяц (RUB) | За 1 000 диалогов | USD | KZT | Способы оплаты |
|---|---|---:|---:|---:|---:|---|
| DeepSeek Official | deepseek-chat (V4.1 Flash) | 5 306.03 ₽ | 353.74 ₽ | $64.32 | 32 800.91 ₸ | Foreign cards, PayPal |
| OpenRouter | deepseek/deepseek-v4.1-flash (+5.5%) | 5 437.02 ₽ | 362.47 ₽ | $65.90 | 33 610.64 ₸ | KZ/Foreign cards, USDC/USDT |
| RouterAI | deepseek/deepseek-v4.1-flash | 5 694.33 ₽ | 379.62 ₽ | $69.02 | 35 201.28 ₸ | SBP, RU cards |
| Polza.ai | deepseek-v4.1-flash (400+ catalog) | 7 368.23 ₽ | 491.22 ₽ | $89.31 | 45 549.05 ₸ | SBP, RU cards, B2B UPD |
| ProxyAPI | deepseek-v4.1-flash (RU B2B) | 9 098.89 ₽ | 606.59 ₽ | $110.29 | 56 247.70 ₸ | SBP, RU cards, B2B UPD/EDO |
| BotHub | deepseek-chat (Caps billing) | 12 807.18 ₽ | 853.81 ₽ | $155.24 | 79 171.65 ₸ | SBP, RU cards, USDT |
| GenAPI | deepseek-chat | 15 036.96 ₽ | 1 002.46 ₽ | $182.27 | 92 955.76 ₸ | SBP, RU cards, B2B Invoice |
| AITunnel | deepseek-chat | 16 525.86 ₽ | 1 101.72 ₽ | $200.31 | 102 159.89 ₸ | SBP, RU cards, B2B Invoice |
| VseGPT | deepseek-chat (plan + tokens) | 18 084.41 ₽ | 1 205.63 ₽ | $219.20 | 111 794.54 ₸ | SBP, RU cards, B2B Invoice |
| OpenAI Official | gpt-6.2-sol / mini-class | 36 081.32 ₽ | 2 405.42 ₽ | $437.35 | 223 048.18 ₸ | Foreign cards |
| Anthropic Official | claude-sonnet / opus-class | 61 348.69 ₽ | 4 089.91 ₽ | $743.62 | 379 246.46 ₸ | Foreign cards |

*(Полная таблица всех 13 провайдеров, включая дисконтные шлюзы HydraAI и Modelseed, выводится командой `node ./bin/cli.mjs --preset whatsapp-smb`.)*

---

## Методика расчёта

Для каждого диалога из `T` пар «пользователь → бот»:

```text
prefix_per_dialog = T * system_tokens + (T * (T - 1) / 2) * (user_tokens + assistant_tokens)
fresh_per_dialog  = T * user_tokens
output_per_dialog = T * assistant_tokens
```

1. При включённом `--cyrillic` все текстовые токены умножаются на `1.35` (настраивается флагом `--cyrillic-factor`).
2. Кэшированию подлежит только `prefix_per_dialog`: новое сообщение пользователя на текущем ходу всегда оплачивается по полной входной ставке. Если у провайдера `cache_discount = 0`, скидка не применяется.
3. Голосовые сообщения: `voice_minutes = monthly_dialogs * turns * (voice_pct / 100) * avg_voice_sec / 60`.

---

## Использование как ESM-библиотеки

```js
import { compareProviders, calculateHybridRouter } from './src/calculator.mjs';

const report = compareProviders({
  dialogsPerDay: 1000,
  turnsPerDialog: 6,
  voicePct: 20,
  cacheHitPct: 70,
  cyrillic: true,
  currency: 'RUB',
});

console.log(report.rows[0]);
```

---

## Полезные нейтральные ресурсы сообщества

- [Интерактивный калькулятор стоимости LLM и кэширования](https://rullm.org/calculator/)
- [Сводка цен API по шлюзам РФ, Казахстана и мира](https://rullm.org/prices/)
- [Сравнение тарифов DeepSeek API и шлюзов](https://rullm.org/prices/deepseek-r1-v3/)
- [Независимый рейтинг и телеметрия шлюзов](https://rullm.org/ranking/)

---

## English Summary

`messenger-llm-cost-calculator` is a zero-dependency Node.js 18+ CLI and ESM library that estimates real monthly **RUB, KZT, and USD** bills for Russian and Kazakh Telegram/WhatsApp LLM bots across 13 official APIs and regional gateways.

- Models multi-turn context growth, Cyrillic tokenizer overhead (`+35%` default), Whisper STT voice-note costs, Prompt Caching discounts, and 80/20 tiered routing.
- Ships with an editable `data/providers.json` catalog and supports custom rate files via `--rates custom.json`.
- Exports `table`, `markdown`, `json`, and `csv`.

### Running Tests

```bash
npm test
```

## License

MIT
