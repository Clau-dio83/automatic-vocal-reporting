// ============================================================================
// AUTOMATIC VOCAL REPORTING — Telegram + Gemini + Google Sheets
// ============================================================================

const TELEGRAM_TOKEN = 'YOUR_TELEGRAM_BOT_TOKEN';
const TG_API = `https://api.telegram.org/bot${TELEGRAM_TOKEN}`;
const GEMINI_API_KEY = 'YOUR_GEMINI_API_KEY';
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${GEMINI_API_KEY}`;
const WEB_APP_URL = 'https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec';

// Numeric Telegram Chat IDs authorized to write to the spreadsheet
const ALLOWED_CHAT_IDS = [123456789];

// ============================================================================
// WEBHOOK ENTRYPOINT
// ============================================================================

function doPost(e) {
  try {
    const update = JSON.parse(e.postData.contents);

    // Deduplicate Telegram retries via CacheService (6-hour TTL)
    const cache = CacheService.getScriptCache();
    const updateKey = 'upd_' + update.update_id;
    if (cache.get(updateKey)) return ContentService.createTextOutput('OK');
    cache.put(updateKey, '1', 21600);

    if (update.callback_query) {
      handleCallback(update.callback_query);
      return ContentService.createTextOutput('OK');
    }

    const msg = update.message;
    if (!msg || !ALLOWED_CHAT_IDS.includes(msg.chat.id)) {
      return ContentService.createTextOutput('Unauthorized');
    }

    const chatId = msg.chat.id;
    const today = Utilities.formatDate(new Date(), 'Europe/Rome', 'yyyy-MM-dd');
    const farmContext = getReferenceData();
    const pendingContext = getPendingDeliveriesContext();
    const lastRecordContext = getLastRecordContext(chatId);

    let geminiParts = [];

    if (msg.voice) {
      const audioBlob = downloadTelegramFile(msg.voice.file_id);
      geminiParts.push({
        inline_data: {
          mime_type: 'audio/ogg',
          data: Utilities.base64Encode(audioBlob.getBytes())
        }
      });
      geminiParts.push({ text: "Trascrivi mentalmente l'audio ed estrai i dati strutturati." });
    } else if (msg.photo) {
      const largestPhoto = msg.photo[msg.photo.length - 1];
      const imgBlob = downloadTelegramFile(largestPhoto.file_id);
      geminiParts.push({
        inline_data: {
          mime_type: 'image/jpeg',
          data: Utilities.base64Encode(imgBlob.getBytes())
        }
      });
      const caption = msg.caption ? ` Nota utente: ${msg.caption}` : '';
      geminiParts.push({ text: `Analizza questa foto (etichetta, fattura, bolla o scontrino) ed estrai i dati.${caption}` });
    } else if (msg.text) {
      if (msg.text === '/start') {
        sendTelegramMessage(chatId, "Ciao! Mandami un vocale, una foto o un messaggio per registrare spese, vendite, consegne da saldare, trattamenti o note.");
        return ContentService.createTextOutput('OK');
      }
      geminiParts.push({ text: msg.text });
    } else {
      return ContentService.createTextOutput('OK');
    }

    const extracted = callGemini(geminiParts, today, farmContext, pendingContext, lastRecordContext);
    processExtraction(chatId, extracted);

  } catch (err) {
    Logger.log(err.toString());
    try {
      const update = JSON.parse(e.postData.contents);
      if (update.message && ALLOWED_CHAT_IDS.includes(update.message.chat.id)) {
        sendTelegramMessage(update.message.chat.id, `❌ Errore tecnico: ${err.message}`);
      }
    } catch (innerErr) {}
  }

  return ContentService.createTextOutput('OK');
}

// ============================================================================
// GEMINI STRUCTURED EXTRACTION
// ============================================================================

function callGemini(parts, today, farmContext, pendingContext, lastRecordContext) {
  const systemPrompt = `Sei un assistente amministrativo e operativo. Oggi è ${today}.
Estrai i dati dal messaggio dell'utente in formato JSON rigoroso.
- Se l'utente vuole correggere o aggiornare l'ultima registrazione appena inserita, usa record_type = "modifica_ultimo".
- Se mancano dati essenziali (es. importo per una spesa), usa record_type = "incompleto" e formula una domanda breve in missing_info_question.
Contesto anagrafica: ${farmContext}
Consegne sospese: ${pendingContext}
Ultima registrazione: ${lastRecordContext}`;

  const schema = {
    type: 'OBJECT',
    properties: {
      record_type: {
        type: 'STRING',
        enum: ['cassa', 'trattamento', 'consegna_sospesa', 'nota_generica', 'modifica_ultimo', 'incompleto']
      },
      data: { type: 'STRING' },
      tipo_movimento: { type: 'STRING', enum: ['Entrata', 'Uscita', 'Non applicabile'] },
      coltura: { type: 'STRING' },
      categoria: { type: 'STRING' },
      prodotto: { type: 'STRING' },
      quantita: { type: 'NUMBER' },
      peso_kg: { type: 'NUMBER' },
      importo: { type: 'NUMBER' },
      stato_pagamento: { type: 'STRING', enum: ['Pagato', 'Da saldare', 'Non applicabile'] },
      metodo_pagamento: { type: 'STRING' },
      note: { type: 'STRING' },
      missing_info_question: { type: 'STRING' }
    },
    required: ['record_type', 'data', 'note']
  };

  const payload = {
    system_instruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: 'user', parts: parts }],
    generationConfig: {
      response_mime_type: 'application/json',
      response_schema: schema,
      temperature: 0.1
    }
  };

  const res = fetchWithRetry(GEMINI_URL, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload)
  });

  const json = JSON.parse(res.getContentText());
  return JSON.parse(json.candidates[0].content.parts[0].text);
}

// ============================================================================
// SPREADSHEET ROUTING & UNDO
// ============================================================================

function processExtraction(chatId, ext) {
  try {
    if (ext.record_type === 'incompleto') {
      sendTelegramMessage(chatId, `⚠️ ${ext.missing_info_question}`);
      return;
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();

    if (ext.record_type === 'modifica_ultimo') {
      const props = PropertiesService.getScriptProperties();
      const raw = props.getProperty(`LAST_REC_${chatId}`);
      if (!raw) {
        sendTelegramMessage(chatId, "⚠️ Non ho trovato una registrazione recente da modificare.");
        return;
      }
      const last = JSON.parse(raw);
      deleteRowById(ss, last.sheetName, last.rowId);
      ext.record_type = last.data.record_type;
      writeRecordToSheet(ss, chatId, last.rowId, ext, true);
      SpreadsheetApp.flush();
      return;
    }

    const rowId = Math.floor(100000 + Math.random() * 900000).toString();
    writeRecordToSheet(ss, chatId, rowId, ext, false);
    SpreadsheetApp.flush();
  } catch (e) {
    sendTelegramMessage(chatId, `⚠️ Errore scrittura Foglio: ${e.message}`);
  }
}

function writeRecordToSheet(ss, chatId, rowId, ext, isEdit) {
  let sheetName = 'Diario_Note';
  let row = [];
  let summary = '';

  if (ext.record_type === 'cassa') {
    sheetName = 'Cassa';
    row = [
      rowId, ext.data, ext.tipo_movimento || 'Uscita', ext.coltura || '',
      ext.categoria || '', ext.quantita || '', ext.peso_kg || '',
      ext.importo || 0, ext.stato_pagamento || 'Pagato',
      ext.metodo_pagamento || '', ext.note || ''
    ];
    summary = `${isEdit ? '✏️ Aggiornato' : '✅ Registrato'} in Cassa:\n• ${ext.tipo_movimento}: €${ext.importo || 0}\n• Categoria: ${ext.categoria || '-'}\n• Note: ${ext.note}`;
  } else if (ext.record_type === 'trattamento') {
    sheetName = 'Trattamenti';
    row = [rowId, ext.data, ext.coltura || '', '', ext.prodotto || '', '', ext.quantita || '', '', '', ext.note || ''];
    summary = `${isEdit ? '✏️ Aggiornato' : '✅ Registrato'} Trattamento:\n• Coltura: ${ext.coltura || '-'}\n• Prodotto: ${ext.prodotto || '-'}\n• Note: ${ext.note}`;
  } else if (ext.record_type === 'consegna_sospesa') {
    sheetName = 'Consegne_Sospese';
    row = [rowId, ext.data, ext.coltura || '', ext.categoria || '', ext.quantita || '', ext.peso_kg || '', 'Da saldare', ext.note || ''];
    summary = `${isEdit ? '✏️ Aggiornata' : '✅ Registrata'} Consegna Sospesa:\n• Coltura: ${ext.coltura || '-'}\n• Peso: ${ext.peso_kg || '-'} kg\n• Note: ${ext.note}`;
  } else {
    sheetName = 'Diario_Note';
    row = [rowId, ext.data, ext.categoria || 'Generale', ext.note || '', ext.importo || ''];
    summary = `${isEdit ? '✏️ Nota aggiornata' : '✅ Nota salvata'}:\n• ${ext.note}`;
  }

  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) throw new Error(`Tab "${sheetName}" non trovato.`);
  sheet.appendRow(row);

  PropertiesService.getScriptProperties().setProperty(
    `LAST_REC_${chatId}`,
    JSON.stringify({ sheetName: sheetName, rowId: rowId, data: ext })
  );

  sendTelegramMessageWithUndo(chatId, summary, sheetName, rowId);
}

function handleCallback(callbackQuery) {
  const chatId = callbackQuery.message.chat.id;
  const data = callbackQuery.data || '';
  if (data.startsWith('undo_')) {
    const parts = data.split('_');
    const rowId = parts.pop();
    const sheetName = parts.slice(1).join('_');
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    deleteRowById(ss, sheetName, rowId);
    sendTelegramMessage(chatId, '🗑️ Registrazione annullata ed eliminata dal foglio.');
  }
  fetchWithRetry(`${TG_API}/answerCallbackQuery`, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ callback_query_id: callbackQuery.id })
  });
}

function deleteRowById(ss, sheetName, rowId) {
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) return;
  const values = sheet.getDataRange().getValues();
  for (let i = values.length - 1; i >= 1; i--) {
    if (String(values[i][0]) === String(rowId)) {
      sheet.deleteRow(i + 1);
      break;
    }
  }
}

// ============================================================================
// CONTEXT & TELEGRAM HELPERS
// ============================================================================

function getReferenceData() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Anagrafica');
  if (!sheet) return 'Nessuna anagrafica.';
  return JSON.stringify(sheet.getDataRange().getValues().slice(0, 30));
}

function getPendingDeliveriesContext() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Consegne_Sospese');
  if (!sheet) return 'Nessuna consegna sospesa.';
  return JSON.stringify(sheet.getDataRange().getValues().slice(-15));
}

function getLastRecordContext(chatId) {
  return PropertiesService.getScriptProperties().getProperty(`LAST_REC_${chatId}`) || 'Nessuna';
}

function downloadTelegramFile(fileId) {
  const infoRes = fetchWithRetry(`${TG_API}/getFile?file_id=${fileId}`);
  const filePath = JSON.parse(infoRes.getContentText()).result.file_path;
  return fetchWithRetry(`https://api.telegram.org/file/bot${TELEGRAM_TOKEN}/${filePath}`).getBlob();
}

function sendTelegramMessage(chatId, text) {
  fetchWithRetry(`${TG_API}/sendMessage`, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ chat_id: chatId, text: text })
  });
}

function sendTelegramMessageWithUndo(chatId, text, sheetName, rowId) {
  const editHint = `\n\nSe vuoi modificarlo mandami subito un altro messaggio chiedendo di correggere l'ultima registrazione.`;
  fetchWithRetry(`${TG_API}/sendMessage`, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({
      chat_id: chatId,
      text: text + editHint,
      reply_markup: {
        inline_keyboard: [[{ text: '❌ Annulla registrazione', callback_data: `undo_${sheetName}_${rowId}` }]]
      }
    })
  });
}

function fetchWithRetry(url, options) {
  for (let i = 0; i < 3; i++) {
    try {
      return UrlFetchApp.fetch(url, options || {});
    } catch (e) {
      if (i === 2) throw e;
      Utilities.sleep(1500);
    }
  }
}

// ============================================================================
// WEBHOOK MANAGEMENT (Run manually from the Apps Script toolbar)
// ============================================================================

function setWebhook() {
  const res = fetchWithRetry(`${TG_API}/setWebhook?url=${WEB_APP_URL}&drop_pending_updates=true`);
  Logger.log(res.getContentText());
}

function deleteWebhook() {
  const res = fetchWithRetry(`${TG_API}/deleteWebhook?drop_pending_updates=true`);
  Logger.log(res.getContentText());
}
