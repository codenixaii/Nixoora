export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { action = 'chat' } = req.body || {};

  try {
    if (action === 'image') {
      return await handleImage(req, res);
    }
    if (action === 'tts') {
      return await handleTts(req, res);
    }
    return await handleChat(req, res);
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Internal server error' });
  }
}

async function generatePollinationsImage(prompt, width = 1024, height = 1024, model = 'flux') {
  const apiKey = process.env.POLLINATIONS_API;
  const encodedPrompt = encodeURIComponent(prompt.trim());
  const url = `https://gen.pollinations.ai/image/${encodedPrompt}?model=${encodeURIComponent(model)}&width=${width}&height=${height}&nologo=true`;
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};

  let response = await fetch(url, { headers });
  if (!response.ok && !apiKey) {
    response = await fetch(
      `https://image.pollinations.ai/prompt/${encodedPrompt}?model=${encodeURIComponent(model)}&width=${width}&height=${height}&nologo=true`
    );
  }
  if (!response.ok) {
    throw new Error('Pollinations image generation failed');
  }

  const contentType = response.headers.get('content-type') || 'image/jpeg';
  const arrayBuffer = await response.arrayBuffer();
  const base64 = Buffer.from(arrayBuffer).toString('base64');
  return `data:${contentType};base64,${base64}`;
}

async function handleImage(req, res) {
  const { prompt, width = 1024, height = 1024, model = 'flux' } = req.body || {};
  if (!prompt || !prompt.trim()) {
    return res.status(400).json({ error: 'Image prompt is required' });
  }
  const imageUrl = await generatePollinationsImage(prompt, width, height, model);
  return res.status(200).json({ imageUrl, prompt: prompt.trim() });
}

async function handleTts(req, res) {
  const { text, voiceId = '21m00Tcm4TlvDq8ikWAM' } = req.body || {};
  if (!text || !text.trim()) {
    return res.status(400).json({ error: 'Text is required for TTS' });
  }
  const apiKey = process.env.ELEVENLABS_API;
  if (!apiKey) {
    return res.status(500).json({ error: 'ELEVENLABS_API is not configured.' });
  }

  const response = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
    {
      method: 'POST',
      headers: {
        'xi-api-key': apiKey,
        'Content-Type': 'application/json',
        'Accept': 'audio/mpeg'
      },
      body: JSON.stringify({
        text: text.slice(0, 2500),
        model_id: 'eleven_multilingual_v2',
        voice_settings: { stability: 0.45, similarity_boost: 0.75 }
      })
    }
  );
  if (!response.ok) {
    const errText = await response.text();
    return res.status(response.status).json({ error: errText || 'ElevenLabs TTS error' });
  }
  const arrayBuffer = await response.arrayBuffer();
  const base64Audio = Buffer.from(arrayBuffer).toString('base64');
  return res.status(200).json({ audioUrl: `data:audio/mpeg;base64,${base64Audio}` });
}

async function handleChat(req, res) {
  const {
    messages = [],
    memories = [],
    forcedTool = 'auto',
    webSearch = false,
    lang = 'en',
    attachments = []
  } = req.body || {};

  const memoryBlock = memories.length
    ? `\n\nUser Long-Term Memory (from previous chats):\n${memories.map((m) => `- ${m}`).join('\n')}`
    : '';

  const safeAttachments = Array.isArray(attachments) ? attachments : [];
  const imageAssets = safeAttachments.filter((a) => (a?.type || '').startsWith('image/') || a?.type === 'image' || a?.dataUrl);
  const imageAssetContext = imageAssets.length > 0
    ? `\n\nUploaded user images:\n- For HTML websites: use <img src="{{ASSET_0}}"> (or "assets/<name>").\n- For Canvas 2D renderFrame(ctx, w, h, t, assets) images/videos: check \`if (assets["asset_0"] && assets["asset_0"].complete)\` and draw with \`ctx.drawImage(assets["asset_0"], ...)\`.\nAvailable images:\n${imageAssets.map((a, idx) => `- asset_${idx} / {{ASSET_${idx}}} (filename: "${a.name || 'image'}")`).join('\n')}`
    : '';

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
    '   - REALISM & PHYSICS (MANDATORY): Model believable real-world physics using pure functions of `t`:',
    '     * Gravity & ballistic arcs: use parabolic motion (`y = y0 + v0*u + 0.5*g*u*u`), realistic acceleration/deceleration, and damped bounces with subtle squash-and-stretch on impact (preserve area: `scaleX = 1 / scaleY`).',
    '     * Inertia, momentum & friction: objects accelerate smoothly, overshoot slightly only when elastic, and settle naturally; pendulums/waves obey harmonic oscillation (`Math.sin(t * TAU * k)`).',
    '     * Grounded contact shadows: draw dynamic shadows on the floor/surface that widen, lighten, and soften as an object rises away from the surface, and tighten/darken on contact.',
    '     * Material & light realism: soft drop shadows (`ctx.shadowColor`, `ctx.shadowBlur`, `ctx.shadowOffsetY`), 1px specular glass highlights, rim lighting, layered parallax planes, atmospheric depth fog, glowing blooms (`globalCompositeOperation = "lighter"` inside `save()`/`restore()`), and crisp `Inter, sans-serif` typography.',
    '   - REAL-WORLD PHOTOS (OPTIONAL): When a scene depicts a real landmark, person, planet, or recognizable object, you may use uploaded `assets["asset_0"]` (if provided) or a real Wikipedia/Wikimedia image URL preloaded with `crossOrigin = "anonymous"`, ALWAYS wrapped in a safe `.complete && naturalWidth > 0` check with a clean procedural vector fallback so the canvas never blanks or breaks.',
    '   - MUST loop seamlessly from t=1.0 back to t=0.0 using `Math.sin(t * TAU)`, `Math.cos(t * TAU)`, or symmetric enter/hold/exit envelopes. NEVER use `Math.random()`.',
    '',
    '2) IMAGE / POSTER / GRAPHIC DESIGN / PRODUCT MOCKUP REQUESTS ->',
    '   - For posters, banners, infographics, social media feature mockups, UI announcements, charts, or studio graphic design: output a ```javascript code block containing ONLY the body of `renderFrame(ctx, w, h, t, assets)` and end with `[EXPORT_FORMAT:png]`. Render ultra-crisp 2D Canvas artwork at HD resolution with rich multi-stop gradients, realistic lighting, shadows, glassmorphism, custom vector geometry, and polished typography (avoid `Math.random()`).',
    '   - For pure AI-generated illustrations or photos (only when NOT a UI/social media feature mockup/poster): reply ONLY with `[TOOL:IMAGE] <detailed subject-locked prompt>`.',
    '   - STRICT SUBJECT FIDELITY (FOR `[TOOL:IMAGE]`): NEVER generate unrelated landscapes, mountains, forests, sunsets, or generic scenery unless the user explicitly asked for a landscape. Lock the prompt strictly to the exact requested subject, interface/feature, objects, composition, lighting, and style. For example, for a "social media new feature" request, describe the actual sleek smartphone/app interface showcasing that specific feature, NOT a landscape.',
    '',
    '3) WEBSITE / FULL WEB PROJECT REQUESTS (only when explicitly asked to build/code a website, webpage, web app, or HTML project) -> Output a complete, self-contained ```html code block and end with `[EXPORT_FORMAT:html]` (for single-page tools/sites) or `[EXPORT_FORMAT:zip]` (for full multi-section/multi-file projects using `[FILE:path]`).',
    '',
    '4) 3D SCENES & MAPS -> For interactive 3D scenes output self-contained Three.js HTML ending with `[EXPORT_FORMAT:3d]`. For geographic maps emit `[MAP_VIEW:{"lat":0,"lng":0,"zoom":12,"label":"..."}]`.',
    '',
    '5) FORMAT EDITS: If the user asks to change the export format (e.g. "export as mp4", "make it png", "switch to zip"), update the code if needed and output their requested `[EXPORT_FORMAT:...]` tag.',
    '',
    '6) GENERAL CHAT & GROUNDING: On the first turn you may emit `[CHAT_TITLE:Short Title]`. Think cleanly inside `<think>...</think>` when needed. When live data context is provided, ground your answer strictly in it.',
    `Preferred language: ${lang}.`,
    webSearch ? 'Web search enabled: prioritize accurate, up-to-date facts.' : '',
    forcedTool && forcedTool !== 'auto' ? `Requested tool focus: ${forcedTool}.` : ''
  ].filter(Boolean).join('\n');

  const toolRules = forcedTool === 'video'
    ? `\n\nTool Mode: VIDEO (MP4). Strictly follow rule 1: output ONLY the body of \`renderFrame(ctx, w, h, t, assets)\` with realistic physics/gravity/shadows inside a \`\`\`javascript block and end with \`[EXPORT_FORMAT:mp4]\`.\n\n${nix5Directive}`
    : forcedTool === 'canvas'
    ? `\n\nTool Mode: CANVAS. Produce a polished, self-contained deliverable following the rules below.\n\n${nix5Directive}`
    : forcedTool === 'image'
    ? '\n\nTool Mode: IMAGE. Strictly lock the prompt to the EXACT subject requested (NEVER default to generic landscapes or scenery). Reply ONLY with: [TOOL:IMAGE] <detailed, vivid prompt matching the exact requested subject, objects, UI/feature, lighting, composition, and style>.'
    : `\n\nAutonomous Studio Rules (Nix 5):\n${nix5Directive}`;

  const systemPrompt = `${nix5Directive}${memoryBlock}${imageAssetContext}${forcedTool && forcedTool !== 'auto' ? toolRules : ''}`;

  const formattedMessages = [
    { role: 'system', content: systemPrompt },
    ...messages.map((m) => ({ role: m.role, content: m.content }))
  ];

  if (attachments.length > 0 && formattedMessages.length > 1) {
    const last = formattedMessages[formattedMessages.length - 1];
    if (last.role === 'user') {
      const attText = attachments
        .map((a) => `[Attached ${a.type || 'file'}: ${a.name}]\n${a.textContent ? a.textContent.slice(0, 8000) : '(image/binary attached)'}`)
        .join('\n\n');
      last.content = `${last.content}\n\n${attText}`;
    }
  }

  let reply = '';
  let usedProvider = '';
  const providerErrors = [];

  // Primary: NVIDIA Nemotron 3 Ultra (Nix 5)
  if (!process.env.NVIDIA_API) {
    providerErrors.push('NVIDIA: NVIDIA_API env var is missing.');
  } else {
    try {
      const r = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.NVIDIA_API}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: 'nvidia/nemotron-3-ultra-550b-a55b',
          messages: formattedMessages,
          temperature: 1,
          top_p: 0.95,
          max_tokens: 16384,
          chat_template_kwargs: { enable_thinking: true },
          stream: false
        })
      });
      const d = await r.json().catch(() => ({}));
      const nvMsg = d?.choices?.[0]?.message;
      if (r.ok && nvMsg?.content) {
        const nvReasoning = nvMsg.reasoning_content ? `<think>${nvMsg.reasoning_content}</think>

` : '';
        reply = `${nvReasoning}${nvMsg.content}`;
        usedProvider = 'Nix 5 (NVIDIA Nemotron 3 Ultra)';
      } else {
        const msg = d?.error?.message || d?.detail || d?.message || `HTTP ${r.status}`;
        providerErrors.push(`NVIDIA (HTTP ${r.status}): ${String(msg).slice(0, 140)}`);
      }
    } catch (e) {
      providerErrors.push(`NVIDIA: ${e?.message || 'Request error'}`);
    }
  }

  // Fallback 1: Gemini API
  if (!reply) {
    if (!process.env.GEMINI_API) {
      providerErrors.push('Gemini: GEMINI_API env var is missing.');
    } else {
      try {
        const geminiContents = messages.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: String(m.content || '') }]
        }));
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(process.env.GEMINI_API)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents: geminiContents
            })
          }
        );
        const d = await r.json().catch(() => ({}));
        if (r.ok && d?.candidates?.[0]?.content?.parts?.[0]?.text) {
          reply = d.candidates[0].content.parts[0].text;
          usedProvider = 'Nix 5 (Fallback: Gemini)';
        } else {
          const msg = d?.error?.message || d?.message || `HTTP ${r.status}`;
          providerErrors.push(`Gemini (HTTP ${r.status}): ${String(msg).slice(0, 140)}`);
        }
      } catch (e) {
        providerErrors.push(`Gemini: ${e?.message || 'Request error'}`);
      }
    }
  }

  // Fallback 2: OpenRouter API (multiple free fallback models + auto router)
  if (!reply) {
    if (!process.env.OPENROUTER_API) {
      providerErrors.push('OpenRouter: OPENROUTER_API env var is missing.');
    } else {
      const openRouterFreeModels = [
        'z-ai/glm-5.3:free',
        'google/gemma-4-31b-it:free',
        'google/gemma-4-26b-a4b-it:free',
        'nvidia/nemotron-3.5-super-vl:free',
        'nvidia/nemotron-3.5-lightning:free',
        'nvidia/nemotron-3-ultra-550b-a55b:free',
        'recursive/flint-v1.1:free',
        'openrouter/free'
      ];
      for (const orModel of openRouterFreeModels) {
        try {
          const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${process.env.OPENROUTER_API}`,
              'Content-Type': 'application/json',
              'HTTP-Referer': 'https://nixoora.vercel.app',
              'X-Title': 'Nixoora AI'
            },
            body: JSON.stringify({
              model: orModel,
              messages: formattedMessages
            })
          });
          const d = await r.json().catch(() => ({}));
          const orMsg = d?.choices?.[0]?.message;
          if (r.ok && orMsg?.content) {
            const orReasoning = orMsg.reasoning_content ? `<think>${orMsg.reasoning_content}</think>\n\n` : '';
            reply = `${orReasoning}${orMsg.content}`;
            const servedModel = d?.model || orModel;
            usedProvider = `Nix 5 (OpenRouter: ${servedModel})`;
            break;
          }
          const msg = d?.error?.metadata?.raw || d?.error?.message || d?.message || `HTTP ${r.status}`;
          providerErrors.push(`OpenRouter [${orModel}] (HTTP ${r.status}): ${String(msg).slice(0, 100)}`);
        } catch (e) {
          providerErrors.push(`OpenRouter [${orModel}]: ${e?.message || 'Request error'}`);
        }
      }
    }
  }

  if (!reply) {
    return res.status(502).json({
      error: 'All Nix 5 providers failed. See details below:',
      details: providerErrors
    });
  }

  // Check if Nix 4.1 autonomously decided to generate an image
  const imgMatch = reply.trim().match(/^\[TOOL:IMAGE\]\s*([\s\S]+)/i);
  if (imgMatch) {
    const imgPrompt = imgMatch[1].trim();
    const imageUrl = await generatePollinationsImage(imgPrompt);
    return res.status(200).json({
      tool: 'image',
      reply: `Generated image for: **${imgPrompt}**`,
      imageUrl,
      provider: usedProvider
    });
  }

  const hasCode = /```\w*\n[\s\S]*?```/.test(reply);
  return res.status(200).json({
    tool: hasCode ? 'canvas' : 'chat',
    reply,
    provider: usedProvider
  });
}
