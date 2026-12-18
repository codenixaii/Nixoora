export const config = {
  maxDuration: 300 // Highest standard serverless timeout on Vercel Pro (Fluid Compute supports up to 800s)
};

const MAX_WAIT_MS = 25 * 60 * 1000; // 25 minutes (1,500,000 ms)

async function resolveAuthenticatedUserId(req) {
  const authHeader = String(req.headers?.authorization || '');
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const supabaseUrl = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const supabaseKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_KEY || '';
  if (!match || !supabaseUrl || !supabaseKey) return 'nixoora-guest';

  try {
    const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: {
        'Authorization': `Bearer ${match[1].trim()}`,
        'apikey': supabaseKey
      }
    });
    if (!userRes.ok) return 'nixoora-guest';
    const userData = await userRes.json();
    return userData?.id ? String(userData.id) : 'nixoora-guest';
  } catch (e) {
    return 'nixoora-guest';
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use POST.' });
  }

  const difyApiKey = process.env.DIFY_API;
  if (!difyApiKey) {
    return res.status(500).json({ error: 'DIFY_API environment variable is not configured on Vercel.' });
  }

  const difyBaseUrl = (process.env.DIFY_BASE_URL || 'https://api.dify.ai/v1').replace(/\/+$/, '');

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, MAX_WAIT_MS);

  // Abort upstream request if client disconnects
  req.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  let keepaliveTimer = null;

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const {
      messages = [],
      memories = [],
      forcedTool = 'auto',
      webSearch = false,
      attachments = [],
      lang = 'en',
      conversationId = ''
    } = body;

    // Never trust userId from req.body; derive from verified session token on the server.
    const verifiedUserId = await resolveAuthenticatedUserId(req);

    const recentMessages = Array.isArray(messages) ? messages.slice(-20) : [];
    const lastUserMessage = [...recentMessages].reverse().find((m) => m.role === 'user')?.content || '';
    if (!lastUserMessage && (!Array.isArray(attachments) || attachments.length === 0)) {
      return res.status(400).json({ error: 'Missing prompt or messages.' });
    }

    const safeAttachments = Array.isArray(attachments) ? attachments : [];
    const imageAssets = safeAttachments.filter((a) => (a?.type || '').startsWith('image/') || a?.type === 'image' || a?.dataUrl);
    const textAttachments = safeAttachments.filter((a) => !((a?.type || '').startsWith('image/') || a?.type === 'image' || a?.dataUrl));

    const imageAssetContext = imageAssets.length > 0
      ? `\n\nUploaded user images:\n- For HTML websites: use <img src="{{ASSET_0}}"> (or "assets/<name>").\n- For Canvas 2D renderFrame(ctx, w, h, t, assets) images/videos: check \`if (assets["asset_0"] && assets["asset_0"].complete)\` and draw with \`ctx.drawImage(assets["asset_0"], ...)\`.\nAvailable images:\n${imageAssets.map((a, idx) => `- asset_${idx} / {{ASSET_${idx}}} (filename: "${a.name || 'image'}")`).join('\n')}`
      : '';

    const perFileBudget = textAttachments.length > 1 ? Math.max(18000, Math.floor(90000 / textAttachments.length)) : 48000;
    const textAttachmentContext = textAttachments.length > 0
      ? `\n\nAttached files:\n${textAttachments.map((a) => {
          if (a?.extractionStatus === 'failed') {
            return `- ${a.name} (${a.mimeType || a.type || 'file'}) — EXTRACTION FAILED: ${a.extractionError || 'Content could not be read.'}. Do NOT pretend to have analyzed this file.`;
          }
          const meta = a?.metaSummary ? ` | ${a.metaSummary}` : '';
          const bodyText = a?.textContent ? String(a.textContent).slice(0, perFileBudget) : '';
          return `- ${a.name} (${a.mimeType || a.type || 'file'}${meta})${bodyText ? `:\n${bodyText}` : ''}`;
        }).join('\n\n')}`
      : '';

    const safeMemories = Array.isArray(memories)
      ? memories.slice(0, 5).map((m) => String(m || '').trim()).filter(Boolean)
      : [];
    const memoryContext = safeMemories.length > 0
      ? `\n\nUser memories:\n${safeMemories.join('\n')}`
      : '';

    const recentHistory = recentMessages
      .slice(0, -1)
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
      .join('\n');

    const nix5Directive = [
      'You are Nix 5, an intelligent AI assistant and Creative Studio inside Nixoora.',
      'CRITICAL DEFAULT RULE: For normal conversation, greetings (e.g. "hello", "hi"), weather, Quran/Islamic questions, news, math, advice, or general Q&A, respond in clean natural conversational text/Markdown ONLY. NEVER output HTML, CSS, JS, or [EXPORT_FORMAT:html] unless the user EXPLICITLY asks to build a website, web app, video, image, or code file.',
      '',
      '0) NORMAL CHAT / QUESTIONS / LIVE DATA (DEFAULT) -> Answer directly in plain text / Markdown with NO code blocks and NO [EXPORT_FORMAT:...] tag.',
      '',
      '1) VIDEO / MOTION GRAPHIC REQUESTS (only when explicitly asked for a video/animation or forcedTool=video) -> Output a ```javascript code block containing ONLY the body of `renderFrame(ctx, w, h, t, assets)` and end with `[EXPORT_FORMAT:mp4]`.',
      '   - `ctx`: CanvasRenderingContext2D, `w`, `h`: HD pixel dimensions, `t`: normalized loop progress in [0.0, 1.0), `assets`: uploaded HTMLImageElements.',
      '   - Built-in helpers already in scope: `TAU`, `PI`, `clamp`, `clamp01`, `lerp`, `seg`, `easeOutCubic`, `easeInCubic`, `easeInOutCubic`, `easeOutBack`, `easeOutElastic`, `pulseWave`.',
      '   - Scale everything proportionally with `const rs = Math.min(w, h) / 720; const cx = w * 0.5; const cy = h * 0.5;`.',
      '   - ALWAYS draw a rich multi-stop gradient background first (never leave transparent or solid black).',
      '   - Use photorealistic depth: soft drop shadows (`ctx.shadowColor`, `ctx.shadowBlur`, `ctx.shadowOffsetY`), specular 1px glass highlights, layered parallax planes, glowing blooms (`globalCompositeOperation = "lighter"` inside `save()`/`restore()`), and crisp `Inter, sans-serif` typography.',
      '   - MUST loop seamlessly from t=1.0 back to t=0.0 using `Math.sin(t * TAU)`, `Math.cos(t * TAU)`, or symmetric enter/hold/exit envelopes. NEVER use `Math.random()`.',
      '',
      '2) IMAGE / POSTER / GRAPHIC DESIGN REQUESTS -> Output a ```javascript code block containing ONLY the body of `renderFrame(ctx, w, h, t, assets)` and end with `[EXPORT_FORMAT:png]`.',
      '   - Design ultra-crisp, studio-grade 2D Canvas artwork at HD resolution with rich multi-stop gradients, realistic lighting, shadows, glassmorphism, custom vector geometry, and polished typography (avoid `Math.random()`).',
      '',
      '3) WEBSITE / FULL WEB PROJECT REQUESTS (only when explicitly asked to build/code a website, webpage, web app, or HTML project) -> Output a complete, self-contained ```html code block and end with `[EXPORT_FORMAT:html]` (for single-page tools/sites) or `[EXPORT_FORMAT:zip]` (for full multi-section projects).',
      '',
      '4) FORMAT EDITS: If the user asks to change the export format (e.g. "export as mp4", "make it png", "switch to zip"), update the code if needed and output their requested `[EXPORT_FORMAT:...]` tag.',
      `Preferred language: ${lang}.`,
      webSearch ? 'Web search enabled: prioritize accurate, up-to-date facts.' : '',
      forcedTool && forcedTool !== 'auto' ? `Requested tool focus: ${forcedTool}.` : ''
    ].filter(Boolean).join('\n');

    const composedQuery = [
      nix5Directive,
      memoryContext,
      recentHistory ? `\n\nRecent conversation:\n${recentHistory}` : '',
      imageAssetContext,
      `\n\nUser request:\n${lastUserMessage}${textAttachmentContext}`
    ].join('');

    // Use streaming mode so Vercel receives bytes immediately instead of hitting a 504 Gateway Timeout
    // while waiting on Dify's blocking response.
    const difyRes = await fetch(`${difyBaseUrl}/chat-messages`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${difyApiKey}`,
        'Content-Type': 'application/json'
      },
      signal: controller.signal,
      body: JSON.stringify({
        inputs: {
          forcedTool: String(forcedTool || 'auto'),
          lang: String(lang || 'en')
        },
        query: composedQuery,
        response_mode: 'streaming',
        conversation_id: conversationId || '',
        user: verifiedUserId
      })
    });

    if (!difyRes.ok || !difyRes.body) {
      const errText = await difyRes.text();
      let errJson = null;
      try { errJson = JSON.parse(errText); } catch (e) {}
      return res.status(difyRes.status || 502).json({
        error: errJson?.message || errJson?.error || errText || `Dify API error (${difyRes.status})`
      });
    }

    // Stream SSE events back to try.html with periodic keepalives
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    res.write(': connected\n\n');
    keepaliveTimer = setInterval(() => {
      if (!res.writableEnded) {
        try { res.write(': keepalive\n\n'); } catch (e) {}
      }
    }, 15000);

    const reader = difyRes.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let latestConversationId = conversationId || '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload);
          if (parsed.conversation_id) latestConversationId = parsed.conversation_id;

          if (parsed.event === 'error') {
            res.write(`data: ${JSON.stringify({ error: parsed.message || 'Dify streaming error.' })}\n\n`);
            continue;
          }

          const delta = parsed.answer || parsed.delta || parsed.text || '';
          if (delta || parsed.conversation_id) {
            res.write(`data: ${JSON.stringify({
              delta,
              conversationId: latestConversationId
            })}\n\n`);
          }
        } catch (e) {
          // Ignore malformed keepalive fragments
        }
      }
    }

    res.write(`data: ${JSON.stringify({ done: true, conversationId: latestConversationId })}\n\n`);
    res.write('data: [DONE]\n\n');
    return res.end();
  } catch (err) {
    const isAbort = err?.name === 'AbortError';
    const message = timedOut
      ? 'Nix 5 exceeded the 25-minute maximum wait time. Please try again.'
      : (isAbort ? 'Request cancelled.' : (err?.message || 'Nix 5 server error'));

    if (!res.headersSent) {
      return res.status(timedOut ? 504 : 500).json({ error: message });
    }
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ error: message })}\n\n`);
      res.write('data: [DONE]\n\n');
      return res.end();
    }
  } finally {
    clearTimeout(timeoutId);
    if (keepaliveTimer) clearInterval(keepaliveTimer);
  }
}
