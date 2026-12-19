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
    attachments = []
  } = req.body || {};

  const memoryBlock = memories.length
    ? `\n\nUser Long-Term Memory (from previous chats):\n${memories.map((m) => `- ${m}`).join('\n')}`
    : '';

  const toolRules = forcedTool === 'canvas'
    ? '\n\nTool Mode: CANVAS. Produce a complete, polished, self-contained deliverable inside a single clean fenced code block (e.g. ```html ... ```) so Nixoora Canvas renders it directly. For multi-file projects, include [EXPORT_FORMAT:zip] and output each file with [FILE:path/to/file].'
    : forcedTool === 'video'
    ? '\n\nTool Mode: MOTION VIDEO. Direct a smooth, deterministic 60fps HTML5 Canvas animation using `function renderFrame(ctx, w, h, t, duration, elapsed) { ... }` inside a single ```javascript fenced block. Include [EXPORT_FORMAT:mp4] and [VIDEO_DURATION:<seconds>] (e.g. 6 to 30). Optionally include [AUDIO_CUES:...] and [VOICEOVER:...] when narration or sound cues enhance the scene.'
    : forcedTool === 'image'
    ? '\n\nTool Mode: IMAGE. Reply ONLY with: [TOOL:IMAGE] <detailed, vivid image generation prompt with lighting, composition, and style>.'
    : `\n\nAutonomous Studio Rules (Nix 5):
- Think through complex requests inside <think>...</think> (you may emit short [STEP: ...] progress lines inside). Keep final replies crisp and well-formatted in Markdown.
- On the first turn of a conversation, you may emit [CHAT_TITLE:Short Descriptive Title] on its own line.
- IMAGE GENERATION: If the user asks to generate, draw, or create a photo/picture/artwork/logo/wallpaper, reply ONLY with: [TOOL:IMAGE] <detailed image prompt>.
- MOTION VIDEO / ANIMATION: If the user asks for a video, motion graphic, or animated loop, output [EXPORT_FORMAT:mp4], [VIDEO_DURATION:<seconds>], optional [AUDIO_CUES:...] / [VOICEOVER:...], and a single \`\`\`javascript block defining \`function renderFrame(ctx, w, h, t, duration, elapsed) { ... }\` using deterministic math and smooth easing.
- HD CANVAS IMAGE / POSTER: For layered graphic design posters or SVG/Canvas renders to export as PNG, include [EXPORT_FORMAT:png] with self-contained HTML/Canvas code.
- INTERACTIVE 3D SCENE: For 3D models, dioramas, or Three.js experiences, include [EXPORT_FORMAT:3d] (or [3D_SCENE:...]) with complete self-contained Three.js HTML code.
- INTERACTIVE MAPS: For geographic locations, routes, or map views, emit [MAP_VIEW:{"lat":0,"lng":0,"zoom":12,"label":"..."}] alongside helpful context.
- SINGLE-FILE HTML / WEB APP: If the user asks to build, design, or code a web page, app, tool, or UI, include [EXPORT_FORMAT:html], give a brief summary, and wrap the complete runnable code in a single fenced \`\`\`html ... \`\`\` block so Canvas opens automatically.
- MULTI-FILE PROJECT: For full multi-file codebases/projects, include [EXPORT_FORMAT:zip] and label each file using [FILE:relative/path.ext] followed by its fenced code block.
- EDITING EXISTING CANVAS WORK: When the user asks to modify or improve code already in Canvas, apply targeted updates cleanly and return the updated full runnable block.
- LIVE DATA GROUNDING: When live context (Quran, Tafsir, Hadith, prayer times, weather, news, crypto, exchange rates, products, countries, books, dictionary, GitHub, recipes, Wikipedia) is supplied in the prompt, ground your answer strictly in that data without inventing figures.
- DEFAULT: For normal questions, explanations, writing, or conversation, reply naturally in clear Markdown without unnecessarily opening Canvas.`;

  const systemPrompt = `You are Nixoora, powered by Nix 5 — an advanced multimodal reasoning and Creative Studio AI assistant. You combine deep analytical clarity with end-to-end creation of web apps, motion graphics, 3D scenes, maps, posters, images, and multi-file software projects.${memoryBlock}${toolRules}`;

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

  // Fallback 2: OpenRouter API
  if (!reply) {
    if (!process.env.OPENROUTER_API) {
      providerErrors.push('OpenRouter: OPENROUTER_API env var is missing.');
    } else {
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
            model: 'nvidia/nemotron-3-ultra-550b-a55b:free',
            messages: formattedMessages
          })
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d?.choices?.[0]?.message?.content) {
          reply = d.choices[0].message.content;
          usedProvider = 'Nix 5 (Fallback: OpenRouter)';
        } else {
          const msg = d?.error?.metadata?.raw || d?.error?.message || d?.message || `HTTP ${r.status}`;
          providerErrors.push(`OpenRouter (HTTP ${r.status}): ${String(msg).slice(0, 140)}`);
        }
      } catch (e) {
        providerErrors.push(`OpenRouter: ${e?.message || 'Request error'}`);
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
