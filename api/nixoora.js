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

async function understandImageForEdit(imageDataUrl, editPrompt) {
  const match = String(imageDataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return editPrompt;
  const [, mimeType, base64Data] = match;

  if (process.env.GEMINI_API) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(process.env.GEMINI_API)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              role: 'user',
              parts: [
                {
                  text: `Describe this uploaded image in vivid, concrete visual detail (subject, composition, lighting, colors, style) and seamlessly apply this user edit request: "${editPrompt}". Output ONLY a single concise image-generation prompt describing the final edited image.`
                },
                { inlineData: { mimeType, data: base64Data } }
              ]
            }]
          })
        }
      );
      const d = await r.json();
      const text = d?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (r.ok && text && text.trim()) return text.trim();
    } catch (e) {}
  }
  return editPrompt;
}

async function handleImage(req, res) {
  const { prompt, image = null, width = 1024, height = 1024, model = 'flux' } = req.body || {};
  if (!prompt || !prompt.trim()) {
    return res.status(400).json({ error: 'Image prompt is required' });
  }
  const finalPrompt = image ? await understandImageForEdit(image, prompt.trim()) : prompt.trim();
  const imageUrl = await generatePollinationsImage(finalPrompt, width, height, model);
  return res.status(200).json({ imageUrl, prompt: finalPrompt });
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
    ? `\n\nUser Long-Term Memory (from previous chats — always remember and use these facts naturally):\n${memories.map((m) => `- ${m}`).join('\n')}`
    : '';

  const toolRules = forcedTool === 'canvas'
    ? '\n\nTool Mode: CANVAS. Put your main code or HTML deliverable inside a single clean fenced code block (e.g. ```html ... ```) so Nixoora Canvas renders it.'
    : `\n\nAutonomous Tool Rules:\n- You are Nix 4.1. Decide the best tool automatically:\n- If the user asks to generate, draw, or create an image/picture/artwork, reply ONLY with: [TOOL:IMAGE] <detailed image prompt>\n- If the user asks to build, design, or write code/HTML/web app/UI, provide a brief explanation and wrap the code in a single fenced code block (e.g. \`\`\`html ... \`\`\`) so Canvas opens automatically.\n- Otherwise reply normally in chat.`;

  const systemPrompt = `You are Nixoora, powered by Nix 4.1 — a fast, helpful, and creative AI assistant.${memoryBlock}${toolRules}`;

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

  // Primary: NVIDIA Nemotron 3 Ultra (Nix 4.1)
  if (process.env.NVIDIA_API) {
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
          temperature: 0.7,
          top_p: 0.95,
          max_tokens: 4096
        })
      });
      const d = await r.json();
      if (r.ok && d?.choices?.[0]?.message?.content) {
        reply = d.choices[0].message.content;
        usedProvider = 'Nix 4.1 (NVIDIA Nemotron 3 Ultra)';
      }
    } catch (e) {}
  }

  // Fallback 1: Gemini API
  if (!reply && process.env.GEMINI_API) {
    try {
      const geminiContents = messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }]
      }));
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(process.env.GEMINI_API)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: geminiContents
          })
        }
      );
      const d = await r.json();
      if (r.ok && d?.candidates?.[0]?.content?.parts?.[0]?.text) {
        reply = d.candidates[0].content.parts[0].text;
        usedProvider = 'Nix 4.1 (Fallback: Gemini)';
      }
    } catch (e) {}
  }

  // Fallback 2: OpenRouter API
  if (!reply && process.env.OPENROUTER_API) {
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
      const d = await r.json();
      if (r.ok && d?.choices?.[0]?.message?.content) {
        reply = d.choices[0].message.content;
        usedProvider = 'Nix 4.1 (Fallback: OpenRouter)';
      }
    } catch (e) {}
  }

  if (!reply) {
    return res.status(502).json({
      error: 'All Nix 4.1 providers failed. Check NVIDIA_API, GEMINI_API, and OPENROUTER_API in Vercel Environment Variables.'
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
