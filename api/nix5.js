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

    const attachmentContext = attachments.length > 0
      ? `\n\nAttached files:\n${attachments.map((a) => `- ${a.name}${a.textContent ? `:\n${a.textContent.slice(0, 4000)}` : ''}`).join('\n')}`
      : '';

    const memoryContext = memories.length > 0
      ? `\n\nUser memories:\n${memories.slice(0, 8).join('\n')}`
      : '';

    const recentHistory = messages.slice(-6, -1).map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n');

    const nix5Directive = [
      'You are Nix 5, a code-first AI inside Nixoora.',
      'You generate content using HTML, CSS, and JavaScript.',
      '- For code, apps, UI, or web content: output clean, self-contained HTML/CSS/JS inside a ```html code block.',
      '- For image generation or graphic design requests: design and render the image using HTML, CSS, SVG, or HTML5 <canvas> inside a ```html code block with crisp visuals, rich styling, and a download button.',
      '- For video or motion graphic requests: build an animated motion-graphic scene using HTML, CSS keyframes, SVG, and JavaScript (requestAnimationFrame / Canvas) inside a ```html code block with Play/Pause and Replay controls.',
      `Preferred language: ${lang}.`,
      forcedTool && forcedTool !== 'auto' ? `Requested tool focus: ${forcedTool}.` : ''
    ].filter(Boolean).join('\n');

    const composedQuery = [
      nix5Directive,
      memoryContext,
      recentHistory ? `\n\nRecent conversation:\n${recentHistory}` : '',
      `\n\nUser request:\n${lastUserMessage}${attachmentContext}`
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

    return res.status(200).json({
      tool: hasCodeBlock ? 'canvas' : 'chat',
      reply,
      conversationId: difyData?.conversation_id || conversationId || ''
    });
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'Nix 5 server error' });
  }
}
