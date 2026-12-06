# automatic-vocal-reporting
Automatic Vocal Reporting — Voice &amp; Photo to Google Sheets via Telegram and Gemini.
# Automatic Vocal Reporting

**Serverless Voice, Photo & Text to Google Sheets via Telegram and Gemini**

Automatic Vocal Reporting turns Telegram into a hands-free field assistant. Send a voice note, snap a photo of a receipt, invoice, or product label, or type a quick note—Google Apps Script processes the media through Gemini (`gemini-3.5-flash-lite`) with strict JSON schema validation and logs structured rows straight into Google Sheets.

Built originally to manage a 3,000-tree citrus and olive farm at zero recurring cost, the architecture adapts easily to any field operation, small business, or expense-tracking workflow.

## Key Features

- **Multimodal Input:** Transcribes natural speech (`audio/ogg`), extracts fields from photos (`image/jpeg`), and parses plain text.
- **Strict Structured Output:** Uses Gemini's `response_schema` to guarantee clean, predictable fields every time.
- **Voice Corrections & One-Tap Undo:** Reply *"Scusa, erano 250 euro"* to edit the previous row in place, or tap the inline **Annulla** button on Telegram to delete a mistake immediately.
- **Anti-Loop Webhook Protection:** Deduplicates incoming Telegram updates via `CacheService` and guarantees HTTP `200 OK` responses so retries never pile up.
- **$0 Infrastructure:** Runs 100% on free tiers (Telegram Bot API, Google Apps Script, Google Sheets, and Gemini API).

  <img width="640" height="360" alt="Gemini_Generated_Gif_emlwwqemlwwqemlw" src="https://github.com/user-attachments/assets/c3b50088-6daf-4244-b6ec-5ba5014f1c05" />

## Google Sheet Tabs

Create a Google Sheet with five tabs matching these exact names:

1. `Cassa` — Cash inflows and outflows (`ID | Data | Tipo | Categoria | Descrizione | Quantità | Peso (kg) | Importo (€) | Stato | Metodo | Note`)
2. `Trattamenti` — Treatment and product application logs (`ID | Data | Coltura | Appezzamento | Prodotto | N. Reg | Dose | Superficie (ha) | Avversità | Note`)
3. `Consegne_Sospese` — Pending deliveries awaiting pricing or settlement (`ID | Data | Coltura | Acquirente | Quantità | Peso (kg) | Stato | Note`)
4. `Diario_Note` — General operational notes and reminders (`ID | Data | Categoria | Nota | Importo Collegato (€)`)
5. `Anagrafica` — Reference table for plots, crops, and recurring items injected into Gemini's prompt context

## Setup Guide

1. **Create a Telegram Bot:** Message `@BotFather` with `/newbot` to get your `TELEGRAM_TOKEN`. Message `@userinfobot` to get your numeric Chat ID.
2. **Get a Gemini API Key:** Generate a free key in [Google AI Studio](https://aistudio.google.com/).
3. **Configure Apps Script:** Open your Google Sheet, go to **Extensions > Apps Script**, and paste `Code.gs`. Fill in `TELEGRAM_TOKEN`, `GEMINI_API_KEY`, and `ALLOWED_CHAT_IDS`.
4. **Deploy:** Click **Deploy > New deployment > Web app** (*Execute as: Me*, *Who has access: Anyone*) and copy the `/exec` URL.
5. **Connect Webhook:** Paste your `/exec` URL into `WEB_APP_URL` inside `Code.gs`, save, select `setWebhook` in the top toolbar dropdown, and click **Run**.

## License

MIT
