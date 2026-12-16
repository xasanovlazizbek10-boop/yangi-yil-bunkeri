function summarizeError(error, token = '') {
  const source = error instanceof Error ? error.message : String(error ?? 'Noma’lum xato');
  let message = source;
  if (token) message = message.split(token).join('[TOKEN YASHIRILDI]');
  message = message
    .replace(/https?:\/\/api\.telegram\.org\/bot[^/\s]+/gi, 'https://api.telegram.org/bot[TOKEN YASHIRILDI]')
    .replace(/\b\d{7,}:[A-Za-z0-9_-]{20,}\b/g, '[TOKEN YASHIRILDI]');
  return { name: error?.name || 'Error', code: error?.code || error?.errno || null, message };
}

function logError(context, error, token = '') {
  console.error(`[${new Date().toISOString()}] ${context}`, summarizeError(error, token));
}

module.exports = { summarizeError, logError };
