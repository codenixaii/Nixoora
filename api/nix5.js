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

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const {
      messages = [],
      memories = [],
      forcedTool = 'auto',
      attachments = [],
      lang = 'en',
      conversationId = '',
      userId = 'nixoora-user'
    } = body;

    const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user')?.content || '';
    if (!lastUserMessage && attachments.length === 0) {
      return res.status(400).json({ error: 'Missing prompt or messages.' });
    }

    const imageAssets = attachments.filter((a) => (a.type || '').startsWith('image/') || a.dataUrl);
    const textAttachments = attachments.filter((a) => !((a.type || '').startsWith('image/') || a.dataUrl));

    const imageAssetContext = imageAssets.length > 0
      ? `\n\nUploaded user images:\n- For HTML websites: use <img src="{{ASSET_0}}"> (or "assets/<name>").\n- For Canvas 2D renderFrame(ctx, w, h, t, assets) images/videos: check \`if (assets["asset_0"] && assets["asset_0"].complete)\` and draw with \`ctx.drawImage(assets["asset_0"], ...)\`.\nAvailable images:\n${imageAssets.map((a, idx) => `- asset_${idx} / {{ASSET_${idx}}} (filename: "${a.name}")`).join('\n')}`
      : '';

    const textAttachmentContext = textAttachments.length > 0
      ? `\n\nAttached files:\n${textAttachments.map((a) => `- ${a.name}${a.textContent ? `:\n${a.textContent.slice(0, 4000)}` : ''}`).join('\n')}`
      : '';

    const memoryContext = memories.length > 0
      ? `\n\nUser memories:\n${memories.slice(0, 8).join('\n')}`
      : '';

    const recentHistory = messages.slice(0, -1).map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n');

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
      forcedTool && forcedTool !== 'auto' ? `Requested tool focus: ${forcedTool}.` : ''
    ].filter(Boolean).join('\n');

    const composedQuery = [
      nix5Directive,
      memoryContext,
      recentHistory ? `\n\nRecent conversation:\n${recentHistory}` : '',
      imageAssetContext,
      `\n\nUser request:\n${lastUserMessage}${textAttachmentContext}`
    ].join('');

    const difyRes = await fetch(`${difyBaseUrl}/chat-messages`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${difyApiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        inputs: {
          forcedTool: String(forcedTool || 'auto'),
          lang: String(lang || 'en')
        },
        query: composedQuery,
        response_mode: 'blocking',
        conversation_id: conversationId || '',
        user: String(userId || 'nixoora-user')
      })
    });

    const rawText = await difyRes.text();
    let difyData = null;
    try {
      difyData = JSON.parse(rawText);
    } catch (e) {
      difyData = null;
    }

    if (!difyRes.ok) {
      return res.status(difyRes.status).json({
        error: difyData?.message || difyData?.error || rawText || `Dify API error (${difyRes.status})`
      });
    }

    const reply = difyData?.answer || '';
    const hasCodeBlock = /```(?:html|svg|css|javascript|js)\s*\n[\s\S]*?```/i.test(reply);
    const fmtMatch = reply.match(/\[EXPORT_FORMAT:(png|mp4|zip|html)\]/i);
    const exportFormat = fmtMatch ? fmtMatch[1].toLowerCase() : (hasCodeBlock ? 'html' : null);

    return res.status(200).json({
      tool: hasCodeBlock ? 'canvas' : 'chat',
      reply,
      exportFormat,
      conversationId: difyData?.conversation_id || conversationId || ''
    });
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'Nix 5 server error' });
  }
}
