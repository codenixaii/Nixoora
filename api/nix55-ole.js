/**
 * Vercel Serverless API Route for Nix 5.5 Olé
 * Place this file at: /api/nix55-ole.js in your Vercel project.
 *
 * Required Vercel Environment Variables (Secrets):
 * - NVIDIA_Nix5_API       (nvidia/nemotron-3-nano-omni-30b-a3b-reasoning)
 * - GEMINI_NIX5_API       (Google Gemini API)
 * - GROQ_NIX5_API         (Groq LLM + Whisper STT)
 * - ELEVENLABS_NIX5_API   (ElevenLabs TTS / Live Voice Mode)
 * - TAVILY_NIX5_API       (Tavily Web Search)
 * - OPENROUTER_NIX5_API   (OpenRouter API)
 *
 * Optional:
 * - SUPABASE_URL          (defaults to Nixoora project URL)
 * - SUPABASE_ANON_KEY     (defaults to Nixoora publishable key)
 * - ELEVENLABS_VOICE_ID   (default ElevenLabs voice ID)
 */

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://rnlwrngfgvznndlekmrz.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_mtI0_ZBvU_n5oRuqV58QHg_qJt3Gfyt';

const DEFAULT_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || '21m00Tcm4TlvDq8ikWAM'; // Rachel

// Secret getters (read-only from Vercel env)
function getEnvKeys() {
  return {
    nvidia: process.env.NVIDIA_Nix5_API || process.env.NVIDIA_NIX5_API || '',
    gemini: process.env.GEMINI_NIX5_API || '',
    groq: process.env.GROQ_NIX5_API || '',
    elevenlabs: process.env.ELEVENLABS_NIX5_API || '',
    tavily: process.env.TAVILY_NIX5_API || '',
    openrouter: process.env.OPENROUTER_NIX5_API || ''
  };
}

// ============================================================================
// CORS & AUTH HELPERS
// ============================================================================
function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Ole-Session, Authorization');
}

async function verifyInviteSession(sessionToken) {
  if (!sessionToken || typeof sessionToken !== 'string' || sessionToken.length < 16) {
    return { valid: false, reason: 'Missing or invalid X-Ole-Session header.' };
  }
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/verify_nix55_ole_session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`
      },
      body: JSON.stringify({ p_session_token: sessionToken })
    });
    if (!r.ok) {
      return { valid: false, reason: `Supabase RPC failed (${r.status}).` };
    }
    const data = await r.json();
    const row = Array.isArray(data) ? data[0] : data;
    if (row && row.valid) return { valid: true, session: row };
    return { valid: false, reason: (row && row.reason) || 'Session expired or revoked.' };
  } catch (err) {
    return { valid: false, reason: err.message || 'Session verification error.' };
  }
}

async function fetchWithTimeout(url, options, timeoutMs = 28000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(id);
  }
}

// ============================================================================
// MESSAGE NORMALIZATION
// ============================================================================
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

function extractSystemPrompt(voiceMode, sources) {
  const base = voiceMode
    ? 'You are Nix 5.5 Olé, a fast, natural, intelligent voice assistant. Reply conversationally in concise spoken-friendly sentences (no markdown symbols, no tables, no bullet spam) matching the user language.'
    : 'You are Nix 5.5 Olé, the flagship reasoning & architect AI assistant. Be sharp, clear, structured, and helpful, matching the user language.';
  if (sources && sources.length > 0) {
    const ctx = sources
      .map((s, i) => `[${i + 1}] ${s.title}\nURL: ${s.url}\nSnippet: ${s.content}`)
      .join('\n\n');
    return `${base}\n\nUse the following live Tavily web search results when relevant and cite source numbers like [1]:\n\n${ctx}`;
  }
  return base;
}

// ============================================================================
// PROVIDER ADAPTERS
// ============================================================================
async function callOpenAICompat({ url, apiKey, model, messages, temperature = 0.6, maxTokens = 2048, extraHeaders = {} }) {
  if (!apiKey) throw new Error('API key not configured in Vercel.');
  const r = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...extraHeaders
    },
    body: JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream: false
    })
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
    messages,
    temperature: 0.6,
    maxTokens: 2048
  });
}

async function callGroq(apiKey, model, messages) {
  return callOpenAICompat({
    url: 'https://api.groq.com/openai/v1/chat/completions',
    apiKey,
    model: model || 'llama-3.3-70b-versatile',
    messages,
    temperature: 0.6,
    maxTokens: 2048
  });
}

async function callOpenRouter(apiKey, model, messages) {
  return callOpenAICompat({
    url: 'https://openrouter.ai/api/v1/chat/completions',
    apiKey,
    model: model || 'google/gemini-2.0-flash-001',
    messages,
    temperature: 0.6,
    maxTokens: 2048,
    extraHeaders: {
      'HTTP-Referer': 'https://nixoora.vercel.app',
      'X-Title': 'Nix 5.5 Ole'
    }
  });
}

async function callGemini(apiKey, model, messages) {
  if (!apiKey) throw new Error('GEMINI_NIX5_API not configured in Vercel.');
  const targetModel = model || 'gemini-2.5-flash';
  const systemMsgs = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }]
    }));

  const payload = {
    contents,
    generationConfig: { temperature: 0.6, maxOutputTokens: 2048 }
  };
  if (systemMsgs) {
    payload.systemInstruction = { parts: [{ text: systemMsgs }] };
  }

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

// ============================================================================
// FALLBACK CHAINS PER MODE
// ============================================================================
function buildFallbackChain(mode, keys) {
  const nvidiaNemotron = {
    provider: 'nvidia',
    model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    run: (msgs) => callNvidia(keys.nvidia, 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', msgs)
  };
  const geminiPro = {
    provider: 'gemini',
    model: 'gemini-2.5-pro',
    run: (msgs) => callGemini(keys.gemini, 'gemini-2.5-pro', msgs)
  };
  const geminiFlash = {
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    run: (msgs) => callGemini(keys.gemini, 'gemini-2.5-flash', msgs)
  };
  const gemini20 = {
    provider: 'gemini',
    model: 'gemini-2.0-flash',
    run: (msgs) => callGemini(keys.gemini, 'gemini-2.0-flash', msgs)
  };
  const groq70b = {
    provider: 'groq',
    model: 'llama-3.3-70b-versatile',
    run: (msgs) => callGroq(keys.groq, 'llama-3.3-70b-versatile', msgs)
  };
  const groq8b = {
    provider: 'groq',
    model: 'llama-3.1-8b-instant',
    run: (msgs) => callGroq(keys.groq, 'llama-3.1-8b-instant', msgs)
  };
  const openrouterAuto = {
    provider: 'openrouter',
    model: 'google/gemini-2.0-flash-001',
    run: (msgs) => callOpenRouter(keys.openrouter, 'google/gemini-2.0-flash-001', msgs)
  };
  const openrouterR1 = {
    provider: 'openrouter',
    model: 'deepseek/deepseek-r1:free',
    run: (msgs) => callOpenRouter(keys.openrouter, 'deepseek/deepseek-r1:free', msgs)
  };
  const openrouterLlama = {
    provider: 'openrouter',
    model: 'meta-llama/llama-3.3-70b-instruct:free',
    run: (msgs) => callOpenRouter(keys.openrouter, 'meta-llama/llama-3.3-70b-instruct:free', msgs)
  };

  switch (mode) {
    case 'architect':
      return [geminiPro, geminiFlash, nvidiaNemotron, openrouterAuto, groq70b, gemini20];
    case 'fast':
      return [groq70b, groq8b, geminiFlash, openrouterAuto, nvidiaNemotron, gemini20];
    case 'openrouter':
      return [openrouterAuto, openrouterLlama, openrouterR1, nvidiaNemotron, geminiFlash, groq70b];
    case 'voice':
      return [groq70b, geminiFlash, groq8b, nvidiaNemotron, openrouterAuto];
    case 'reasoning':
    default:
      return [nvidiaNemotron, geminiFlash, openrouterR1, geminiPro, groq70b, openrouterLlama, gemini20];
  }
}

// ============================================================================
// TAVILY WEB SEARCH
// ============================================================================
async function runTavilySearch(apiKey, query, maxResults = 5) {
  if (!apiKey) throw new Error('TAVILY_NIX5_API not configured in Vercel.');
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
  const sources = (data.results || []).map((item) => ({
    title: item.title || item.url || 'Source',
    url: item.url || '',
    content: (item.content || '').slice(0, 420),
    score: item.score || 0
  }));
  return { answer: data.answer || '', sources };
}

// ============================================================================
// ELEVENLABS TTS (With Model Fallback)
// ============================================================================
async function runElevenLabsTTS(apiKey, text, voiceId) {
  if (!apiKey) throw new Error('ELEVENLABS_NIX5_API not configured in Vercel.');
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
        headers: {
          'Content-Type': 'application/json',
          'xi-api-key': apiKey,
          Accept: 'audio/mpeg'
        },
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
      return {
        audioBase64: buffer.toString('base64'),
        mimeType: 'audio/mpeg',
        voiceId: targetVoice,
        model: model_id,
        fallbackUsed: model_id !== models[0]
      };
    } catch (err) {
      errors.push(err.message);
    }
  }
  throw new Error(`All ElevenLabs models failed: ${errors.join(' | ')}`);
}

// ============================================================================
// GROQ WHISPER STT (With Model Fallback)
// ============================================================================
async function runGroqSTT(apiKey, audioBase64, mimeType = 'audio/webm', lang = '') {
  if (!apiKey) throw new Error('GROQ_NIX5_API not configured in Vercel.');
  if (!audioBase64) throw new Error('Missing audioBase64 payload.');
  const raw = audioBase64.includes(',') ? audioBase64.split(',')[1] : audioBase64;
  const buffer = Buffer.from(raw, 'base64');
  const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : mimeType.includes('wav') ? 'wav' : 'webm';
  const models = ['whisper-large-v3-turbo', 'whisper-large-v3'];
  const errors = [];

  for (const model of models) {
    try {
      const form = new FormData();
      const blob = new Blob([buffer], { type: mimeType || 'audio/webm' });
      form.append('file', blob, `voice-note.${ext}`);
      form.append('model', model);
      form.append('response_format', 'json');
      if (lang && lang.length === 2) form.append('language', lang);

      const r = await fetchWithTimeout('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form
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

// ============================================================================
// MAIN HANDLER
// ============================================================================
module.exports = async function handler(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  const keys = getEnvKeys();

  // Lightweight GET health check (exposes booleans only, never secrets)
  if (req.method === 'GET') {
    return res.status(200).json({
      ok: true,
      service: 'nix-5.5-ole-api',
      providers: {
        nvidia: Boolean(keys.nvidia),
        gemini: Boolean(keys.gemini),
        groq: Boolean(keys.groq),
        elevenlabs: Boolean(keys.elevenlabs),
        tavily: Boolean(keys.tavily),
        openrouter: Boolean(keys.openrouter)
      }
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const action = body.action || 'chat';

  // Status check requires no secret exposure
  if (action === 'status') {
    return res.status(200).json({
      ok: true,
      providers: {
        nvidia: Boolean(keys.nvidia),
        gemini: Boolean(keys.gemini),
        groq: Boolean(keys.groq),
        elevenlabs: Boolean(keys.elevenlabs),
        tavily: Boolean(keys.tavily),
        openrouter: Boolean(keys.openrouter)
      }
    });
  }

  // Server-side Supabase invite gate check on every action
  const sessionToken = req.headers['x-ole-session'] || req.headers['X-Ole-Session'] || '';
  const auth = await verifyInviteSession(sessionToken);
  if (!auth.valid) {
    return res.status(401).json({ error: auth.reason || 'Unauthorized Nix 5.5 Olé session.' });
  }

  try {
    // 1. WEB SEARCH (Tavily)
    if (action === 'search') {
      const result = await runTavilySearch(keys.tavily, body.query || '', body.maxResults || 5);
      return res.status(200).json({ ok: true, ...result });
    }

    // 2. TEXT-TO-SPEECH (ElevenLabs with model fallbacks)
    if (action === 'tts') {
      const result = await runElevenLabsTTS(keys.elevenlabs, body.text || '', body.voiceId || '');
      return res.status(200).json({ ok: true, ...result });
    }

    // 3. SPEECH-TO-TEXT (Groq Whisper with model fallbacks)
    if (action === 'stt') {
      const result = await runGroqSTT(keys.groq, body.audioBase64 || '', body.mimeType || 'audio/webm', body.lang || '');
      return res.status(200).json({ ok: true, ...result });
    }

    // 4. CHAT COMPLETION (Multi-provider fallback chains + optional Tavily search)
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

    const systemPrompt = extractSystemPrompt(voiceMode, sources);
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
        return res.status(200).json({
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
        attempts.push({
          provider: step.provider,
          model: step.model,
          status: 'failed',
          error: err.message
        });
      }
    }

    return res.status(502).json({
      ok: false,
      error: 'All configured AI providers failed or are missing Vercel secret keys.',
      attempts,
      sources,
      searchError
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || 'Internal server error.' });
  }
};
