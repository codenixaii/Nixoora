/**
 * Vercel Serverless API Route for Nix 5.5 Olé
 * Place at: /api/nix55-ole.js in your Vercel project.
 *
 * Vercel Environment Variables (Secrets):
 *   NVIDIA_Nix5_API       -> nvidia/nemotron-3-nano-omni-30b-a3b-reasoning
 *   GEMINI_NIX5_API       -> Google Gemini API
 *   GROQ_NIX5_API         -> Groq LLM + Whisper STT
 *   ELEVENLABS_NIX5_API   -> ElevenLabs TTS / Live Voice Mode
 *   TAVILY_NIX5_API       -> Tavily Web Search
 *   OPENROUTER_NIX5_API   -> OpenRouter API
 */

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://rnlwrngfgvznndlekmrz.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_mtI0_ZBvU_n5oRuqV58QHg_qJt3Gfyt';
const DEFAULT_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || '21m00Tcm4TlvDq8ikWAM';

function getEnvKeys() {
  const env = (typeof process !== 'undefined' && process.env) ? process.env : {};
  return {
    nvidia: env.NVIDIA_Nix5_API || env.NVIDIA_NIX5_API || '',
    gemini: env.GEMINI_NIX5_API || '',
    groq: env.GROQ_NIX5_API || '',
    elevenlabs: env.ELEVENLABS_NIX5_API || '',
    tavily: env.TAVILY_NIX5_API || '',
    openrouter: env.OPENROUTER_NIX5_API || ''
  };
}

function setCors(res) {
  try {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Ole-Session, Authorization');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
  } catch (_) {}
}

function safeJson(res, status, obj) {
  try {
    return res.status(status).json(obj);
  } catch (_) {
    try {
      res.statusCode = status;
      res.end(JSON.stringify(obj));
    } catch (__) {}
  }
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body || '{}'); } catch (_) { return {}; }
  }
  if (Buffer.isBuffer(req.body)) {
    try { return JSON.parse(req.body.toString('utf8') || '{}'); } catch (_) { return {}; }
  }
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try { resolve(JSON.parse(raw || '{}')); } catch (_) { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

async function fetchWithTimeout(url, options, timeoutMs = 25000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(id);
  }
}

async function verifyInviteSession(sessionToken) {
  if (!sessionToken || typeof sessionToken !== 'string' || sessionToken.length < 16) {
    return { valid: false, reason: 'Missing or invalid X-Ole-Session header.' };
  }
  try {
    const r = await fetchWithTimeout(`${SUPABASE_URL}/rest/v1/rpc/verify_nix55_ole_session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`
      },
      body: JSON.stringify({ p_session_token: sessionToken })
    }, 10000);
    if (!r.ok) {
      const txt = await r.text().catch(() => '');
      return { valid: false, reason: `Supabase RPC HTTP ${r.status}: ${txt.slice(0, 120)}` };
    }
    const data = await r.json();
    const row = Array.isArray(data) ? data[0] : data;
    if (row && row.valid) return { valid: true, session: row };
    return { valid: false, reason: (row && row.reason) || 'Invite session expired or revoked.' };
  } catch (err) {
    return { valid: false, reason: err?.message || 'Session verification error.' };
  }
}

function normalizeMessages(messages, systemPrompt) {
  const out = [];
  if (systemPrompt) out.push({ role: 'system', content: systemPrompt });
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || !m.role) continue;
    const role = m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user';
    const content = typeof m.content === 'string' ? m.content : String(m.content || '');
    if (!content.trim()) continue;
    out.push({ role, content });
  }
  return out;
}

function extractSystemPrompt(voiceMode, sources, lang) {
  const langMap = { ar: 'Arabic (العربية)', es: 'Spanish (Español)', fr: 'French (Français)', en: 'English' };
  const langNote = lang && langMap[lang] ? ` Respond in ${langMap[lang]} unless the user explicitly writes in another language.` : ' Match the user language.';
  const base = voiceMode
    ? 'You are Nix 5.5 Olé, a natural, concise voice assistant. Reply in clean spoken sentences without markdown symbols or tables, matching the user language.' + langNote
    : 'You are Nix 5.5 Olé, the flagship reasoning & architect AI assistant. Be sharp, clear, well-structured (use Markdown headings, lists, and fenced code blocks with language tags when helpful), and match the user language.' + langNote;
  if (sources && sources.length > 0) {
    const ctx = sources
      .map((s, i) => `[${i + 1}] ${s.title}\nURL: ${s.url}\nSnippet: ${s.content}`)
      .join('\n\n');
    return `${base}\n\nUse these live Tavily web search results when relevant and cite source numbers like [1]:\n\n${ctx}`;
  }
  return base;
}

async function callOpenAICompat({ url, apiKey, model, messages, temperature = 0.6, maxTokens = 2048, extraHeaders = {} }) {
  if (!apiKey) throw new Error('API key not configured in Vercel.');
  const r = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...extraHeaders
    },
    body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens, stream: false })
  });
  if (!r.ok) {
    const txt = await r.text().catch(() => '');
    throw new Error(`${model} HTTP ${r.status}: ${txt.slice(0, 180)}`);
  }
  const data = await r.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error(`${model} returned empty content.`);
  return { reply: text, usage: data.usage || null, model: data.model || model };
}

async function callNvidia(apiKey, model, messages) {
  return callOpenAICompat({
    url: 'https://integrate.api.nvidia.com/v1/chat/completions',
    apiKey,
    model: model || 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    messages
  });
}

async function callGroq(apiKey, model, messages) {
  return callOpenAICompat({
    url: 'https://api.groq.com/openai/v1/chat/completions',
    apiKey,
    model: model || 'llama-3.3-70b-versatile',
    messages
  });
}

async function callOpenRouter(apiKey, model, messages) {
  return callOpenAICompat({
    url: 'https://openrouter.ai/api/v1/chat/completions',
    apiKey,
    model: model || 'google/gemini-2.0-flash-001',
    messages,
    extraHeaders: {
      'HTTP-Referer': 'https://nixoora.vercel.app',
      'X-Title': 'Nix 5.5 Ole'
    }
  });
}

async function callGemini(apiKey, model, messages) {
  if (!apiKey) throw new Error('GEMINI_NIX5_API not configured.');
  const targetModel = model || 'gemini-2.5-flash';
  const systemMsgs = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }]
    }));

  const payload = { contents, generationConfig: { temperature: 0.6, maxOutputTokens: 2048 } };
  if (systemMsgs) payload.systemInstruction = { parts: [{ text: systemMsgs }] };

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const r = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!r.ok) {
    const txt = await r.text().catch(() => '');
    throw new Error(`Gemini ${targetModel} HTTP ${r.status}: ${txt.slice(0, 180)}`);
  }
  const data = await r.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
  if (!text) throw new Error(`Gemini ${targetModel} returned empty content.`);
  return { reply: text, usage: data.usageMetadata || null, model: targetModel };
}

function buildFallbackChain(mode, keys) {
  const nvidiaNemotron = { provider: 'nvidia', model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', run: (msgs) => callNvidia(keys.nvidia, 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', msgs) };
  const geminiPro = { provider: 'gemini', model: 'gemini-2.5-pro', run: (msgs) => callGemini(keys.gemini, 'gemini-2.5-pro', msgs) };
  const geminiFlash = { provider: 'gemini', model: 'gemini-2.5-flash', run: (msgs) => callGemini(keys.gemini, 'gemini-2.5-flash', msgs) };
  const gemini20 = { provider: 'gemini', model: 'gemini-2.0-flash', run: (msgs) => callGemini(keys.gemini, 'gemini-2.0-flash', msgs) };
  const groq70b = { provider: 'groq', model: 'llama-3.3-70b-versatile', run: (msgs) => callGroq(keys.groq, 'llama-3.3-70b-versatile', msgs) };
  const groq8b = { provider: 'groq', model: 'llama-3.1-8b-instant', run: (msgs) => callGroq(keys.groq, 'llama-3.1-8b-instant', msgs) };
  const orFlash = { provider: 'openrouter', model: 'google/gemini-2.0-flash-001', run: (msgs) => callOpenRouter(keys.openrouter, 'google/gemini-2.0-flash-001', msgs) };
  const orR1 = { provider: 'openrouter', model: 'deepseek/deepseek-r1:free', run: (msgs) => callOpenRouter(keys.openrouter, 'deepseek/deepseek-r1:free', msgs) };
  const orLlama = { provider: 'openrouter', model: 'meta-llama/llama-3.3-70b-instruct:free', run: (msgs) => callOpenRouter(keys.openrouter, 'meta-llama/llama-3.3-70b-instruct:free', msgs) };

  switch (mode) {
    case 'architect': return [geminiPro, geminiFlash, nvidiaNemotron, orFlash, groq70b, gemini20];
    case 'fast': return [groq70b, groq8b, geminiFlash, orFlash, nvidiaNemotron, gemini20];
    case 'openrouter': return [orFlash, orLlama, orR1, nvidiaNemotron, geminiFlash, groq70b];
    case 'voice': return [groq70b, geminiFlash, groq8b, nvidiaNemotron, orFlash];
    case 'reasoning':
    default: return [nvidiaNemotron, geminiFlash, orR1, geminiPro, groq70b, orLlama, gemini20];
  }
}

async function runTavilySearch(apiKey, query, maxResults = 5) {
  if (!apiKey) throw new Error('TAVILY_NIX5_API not configured.');
  const r = await fetchWithTimeout('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      search_depth: 'basic',
      include_answer: true,
      max_results: Math.min(Math.max(Number(maxResults) || 5, 1), 8)
    })
  }, 15000);
  if (!r.ok) {
    const txt = await r.text().catch(() => '');
    throw new Error(`Tavily HTTP ${r.status}: ${txt.slice(0, 160)}`);
  }
  const data = await r.json();
  return {
    answer: data.answer || '',
    sources: (data.results || []).map((item) => ({
      title: item.title || item.url || 'Source',
      url: item.url || '',
      content: (item.content || '').slice(0, 420),
      score: item.score || 0
    }))
  };
}

async function runElevenLabsTTS(apiKey, text, voiceId) {
  if (!apiKey) throw new Error('ELEVENLABS_NIX5_API not configured.');
  const cleanText = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/[#*_`>~]/g, '').trim().slice(0, 2200);
  if (!cleanText) throw new Error('No text provided for TTS.');
  const targetVoice = voiceId && /^[a-zA-Z0-9]{10,40}$/.test(voiceId) ? voiceId : DEFAULT_VOICE_ID;
  const models = ['eleven_flash_v2_5', 'eleven_multilingual_v2', 'eleven_turbo_v2_5'];
  const errors = [];

  for (const model_id of models) {
    try {
      const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(targetVoice)}?output_format=mp3_44100_128`;
      const r = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'xi-api-key': apiKey, Accept: 'audio/mpeg' },
        body: JSON.stringify({
          text: cleanText,
          model_id,
          voice_settings: { stability: 0.45, similarity_boost: 0.78, style: 0.15, use_speaker_boost: true }
        })
      }, 22000);
      if (!r.ok) {
        const errTxt = await r.text().catch(() => '');
        throw new Error(`${model_id} HTTP ${r.status}: ${errTxt.slice(0, 120)}`);
      }
      const buffer = Buffer.from(await r.arrayBuffer());
      return { audioBase64: buffer.toString('base64'), mimeType: 'audio/mpeg', voiceId: targetVoice, model: model_id, fallbackUsed: model_id !== models[0] };
    } catch (err) {
      errors.push(err.message);
    }
  }
  throw new Error(`All ElevenLabs models failed: ${errors.join(' | ')}`);
}

async function runGroqSTT(apiKey, audioBase64, mimeType = 'audio/webm', lang = '') {
  if (!apiKey) throw new Error('GROQ_NIX5_API not configured.');
  if (!audioBase64) throw new Error('Missing audioBase64 payload.');
  const raw = audioBase64.includes(',') ? audioBase64.split(',')[1] : audioBase64;
  const buffer = Buffer.from(raw, 'base64');
  const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : mimeType.includes('wav') ? 'wav' : 'webm';
  const models = ['whisper-large-v3-turbo', 'whisper-large-v3'];
  const errors = [];

  for (const model of models) {
    try {
      // Node-safe multipart/form-data builder (no browser Blob/FormData incompatibility on older Vercel Node runtimes)
      const boundary = '----Nix55OleBoundary' + Date.now().toString(16);
      const parts = [];
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${model}\r\n`));
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\njson\r\n`));
      if (lang && lang.length === 2) {
        parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\n${lang}\r\n`));
      }
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice-note.${ext}"\r\nContent-Type: ${mimeType || 'audio/webm'}\r\n\r\n`));
      parts.push(buffer);
      parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
      const bodyBuf = Buffer.concat(parts);

      const r = await fetchWithTimeout('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`
        },
        body: bodyBuf
      }, 22000);
      if (!r.ok) {
        const txt = await r.text().catch(() => '');
        throw new Error(`${model} HTTP ${r.status}: ${txt.slice(0, 140)}`);
      }
      const data = await r.json();
      return { text: (data.text || '').trim(), model, fallbackUsed: model !== models[0] };
    } catch (err) {
      errors.push(err.message);
    }
  }
  throw new Error(`All Groq Whisper models failed: ${errors.join(' | ')}`);
}

module.exports = async function handler(req, res) {
  setCors(res);
  try {
    if (req.method === 'OPTIONS') return res.status(204).end();

    const keys = getEnvKeys();
    const providerFlags = {
      nvidia: Boolean(keys.nvidia),
      gemini: Boolean(keys.gemini),
      groq: Boolean(keys.groq),
      elevenlabs: Boolean(keys.elevenlabs),
      tavily: Boolean(keys.tavily),
      openrouter: Boolean(keys.openrouter)
    };

    if (req.method === 'GET') {
      return safeJson(res, 200, { ok: true, service: 'nix-5.5-ole-api', providers: providerFlags });
    }

    if (req.method !== 'POST') {
      return safeJson(res, 405, { ok: false, error: 'Method not allowed.' });
    }

    const body = await readBody(req);
    const action = body.action || 'chat';

    if (action === 'status') {
      return safeJson(res, 200, { ok: true, providers: providerFlags });
    }

    const sessionToken = (req.headers && (req.headers['x-ole-session'] || req.headers['X-Ole-Session'])) || '';
    const auth = await verifyInviteSession(sessionToken);
    if (!auth.valid) {
      return safeJson(res, 401, { ok: false, error: auth.reason || 'Unauthorized Nix 5.5 Olé session.' });
    }

    if (action === 'search') {
      const result = await runTavilySearch(keys.tavily, body.query || '', body.maxResults || 5);
      return safeJson(res, 200, { ok: true, ...result });
    }

    if (action === 'tts') {
      const result = await runElevenLabsTTS(keys.elevenlabs, body.text || '', body.voiceId || '');
      return safeJson(res, 200, { ok: true, ...result });
    }

    if (action === 'stt') {
      const result = await runGroqSTT(keys.groq, body.audioBase64 || '', body.mimeType || 'audio/webm', body.lang || '');
      return safeJson(res, 200, { ok: true, ...result });
    }

    const mode = body.mode || 'reasoning';
    const voiceMode = Boolean(body.voiceMode);
    const webSearch = Boolean(body.webSearch);
    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    let sources = [];
    let searchError = null;

    if (webSearch && keys.tavily) {
      const lastUser = [...rawMessages].reverse().find((m) => m && m.role === 'user');
      if (lastUser && typeof lastUser.content === 'string' && lastUser.content.trim()) {
        try {
          const searchRes = await runTavilySearch(keys.tavily, lastUser.content.trim(), 5);
          sources = searchRes.sources || [];
        } catch (err) {
          searchError = err.message;
        }
      }
    }

    const systemPrompt = extractSystemPrompt(voiceMode, sources, body.lang || '');
    const messages = normalizeMessages(rawMessages, systemPrompt);
    const chain = buildFallbackChain(voiceMode ? 'voice' : mode, keys);
    const attempts = [];

    for (let i = 0; i < chain.length; i++) {
      const step = chain[i];
      if (!keys[step.provider]) {
        attempts.push({ provider: step.provider, model: step.model, status: 'skipped_no_key' });
        continue;
      }
      try {
        const result = await step.run(messages);
        attempts.push({ provider: step.provider, model: result.model, status: 'ok' });
        return safeJson(res, 200, {
          ok: true,
          reply: result.reply,
          provider: step.provider,
          model: result.model,
          fallbackUsed: i > 0,
          attempts,
          sources,
          searchError,
          usage: result.usage
        });
      } catch (err) {
        attempts.push({ provider: step.provider, model: step.model, status: 'failed', error: err.message });
      }
    }

    return safeJson(res, 502, {
      ok: false,
      error: 'All configured AI providers failed or are missing Vercel secret keys.',
      attempts,
      sources,
      searchError
    });
  } catch (err) {
    return safeJson(res, 500, {
      ok: false,
      error: 'Nix 5.5 Olé serverless error: ' + (err && err.message ? err.message : String(err))
    });
  }
};
