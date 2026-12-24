# messenger-llm-cost-calculator (Қазақша)

Telegram және WhatsApp AI-боттарының айлық шығынын **теңге (`₸`), рубль (`₽`) және доллар (`$`)** валютасында есептейтін тәуелсіз Node.js 18+ CLI құралы (0 сыртқы тәуелділік).

Қазақстандағы әзірлеушілер мен бизнес командалары үшін негізгі артықшылықтары:
- **Кириллица токен коэффициенті (`+35%`)** — қазақ және орыс тілдеріндегі мәтіннің нақты токен көлемін ескереді.
- **Дауыстық хабарламалар (`.ogg` + Whisper STT)** — WhatsApp/Telegram-дағы аудио хабарламалардың транскрибация шығынын автоматты қосады.
- **Prompt Caching және 80/20 роутинг** — жүйелік промпт пен диалог тарихын кэштеу арқылы үнемдеуді көрсетеді.
- **Ресми API және аймақтық шлюздер** — OpenAI, Anthropic, DeepSeek, OpenRouter (ҚР карталары Kaspi/Halyk/Freedom және USDT қолдайды) мен ТМД шлюздерінің ашық салыстыруы.

## Жылдам іске қосу

```bash
# WhatsApp SMB ботының айлық шығынын теңгемен (KZT) есептеу
node ./bin/cli.mjs --preset whatsapp-smb --currency KZT --format markdown

# Өз параметрлеріңізбен теңгеде есептеу
node ./bin/cli.mjs \
  --dialogs 1000 --turns 6 --voice-pct 25 --cache-hit 70 --cyrillic \
  --currency KZT --fx-kzt 510 --format table
```

> Ескерту: `data/providers.json` файлындағы бағалар анықтамалық болып табылады. Өз тарифтеріңізді `--rates custom.json` арқылы бере аласыз.

## Пайдалы сілтемелер

- [RULLM.ORG — Қазақстан мен ТМД үшін AI API анықтамалығы](https://rullm.org/kk/)
- [Токен мен кэш калькуляторы (₸ / ₽)](https://rullm.org/kk/calculator/)
- [API бағаларының өзекті кестесі](https://rullm.org/kk/prices/)
