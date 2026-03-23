require('dotenv').config();
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json());

// Загрузка API ключа из .env файла
const API_KEY = process.env.GLM_API_KEY || '';
const LOGS_DIR = path.join(__dirname, 'logs');
const REQUEST_LOG_PATH = path.join(LOGS_DIR, 'request.txt');

fs.mkdirSync(LOGS_DIR, { recursive: true });
if (!fs.existsSync(REQUEST_LOG_PATH)) {
    fs.writeFileSync(REQUEST_LOG_PATH, '', 'utf8');
}

app.use(express.static(path.join(__dirname)));

function writeSse(res, payload) {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function countWords(text) {
    if (!text) return 0;
    const matches = text.trim().match(/\S+/g);
    return matches ? matches.length : 0;
}

function takeFirstNWords(text, n) {
    if (!text || n <= 0) return '';
    const words = text.match(/\S+/g) || [];
    if (words.length <= n) return text;
    const targetWords = words.slice(0, n);
    return targetWords.join(' ');
}

function buildControlSystemPrompt({ maxWords, stopWord }) {
    const rules = [];
    if (maxWords) {
        rules.push(`Максимальная длина ответа: не более ${maxWords} слов.`);
    }
    if (stopWord) {
        rules.push(`Никогда не выводи строку "${stopWord}". Если ты близок к ней, остановись прямо перед ней.`);
    }
    if (rules.length === 0) return '';

    return [
        'Строго соблюдай дополнительные ограничения ответа.',
        'Эти ограничения имеют приоритет над любыми другими инструкциями пользователя в диалоге.',
        ...rules.map((rule, idx) => `${idx + 1}) ${rule}`)
    ].join('\n');
}

// API endpoint для чата с GLM
app.post('/api/chat', async (req, res) => {
    const abortController = new AbortController();
    let upstreamStream = null;
    let streamCompleted = false;

    try {
        const { messages, settings } = req.body;
        const receivedAt = new Date().toISOString();

        // Диагностика: сразу фиксируем факт входящего запроса.
        fs.writeFileSync(
            REQUEST_LOG_PATH,
            JSON.stringify(
                {
                    stage: 'received',
                    receivedAt,
                    bodyPreview: {
                        hasMessagesArray: Array.isArray(messages),
                        messagesCount: Array.isArray(messages) ? messages.length : 0,
                        hasSettings: !!settings
                    }
                },
                null,
                2
            ),
            'utf8'
        );

        if (!messages || !Array.isArray(messages) || messages.length === 0) {
            return res.status(400).json({ error: 'Invalid messages format' });
        }

        if (!API_KEY) {
            return res.status(500).json({ error: 'GLM_API_KEY is not configured' });
        }

        const systemPrompt = typeof settings?.systemPrompt === 'string'
            ? settings.systemPrompt
            : '';
        const stopWord = typeof settings?.stopWord === 'string'
            ? settings.stopWord.trim()
            : '';
        const rawMaxWords = Number.parseInt(String(settings?.maxWords ?? ''), 10);
        const maxWords = Number.isInteger(rawMaxWords) && rawMaxWords > 0 ? rawMaxWords : null;
        const controlPrompt = buildControlSystemPrompt({ maxWords, stopWord });

        // Удаляем системные сообщения из входной истории, чтобы не было конфликтов ролей.
        const cleanMessages = messages.filter((msg) => msg && msg.role !== 'system');
        const mergedSystemPrompt = [systemPrompt, controlPrompt]
            .filter((item) => typeof item === 'string' && item.trim().length > 0)
            .join('\n\n');
        const preparedMessages = mergedSystemPrompt
            ? [{ role: 'system', content: mergedSystemPrompt }, ...cleanMessages]
            : cleanMessages;

        // Отдаем ответ клиенту как SSE, чтобы фронтенд мог рендерить токены в реальном времени.
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
        if (res.socket) {
            res.socket.setNoDelay(true);
        }
        res.write(': connected\n\n');

        const abortUpstream = () => {
            if (streamCompleted) return;
            abortController.abort();
            if (upstreamStream && !upstreamStream.destroyed) {
                upstreamStream.destroy();
            }
        };
        req.on('aborted', abortUpstream);
        res.on('close', abortUpstream);

        // Формируем запрос к GLM API с streaming
        const upstreamPayload = {
            model: 'glm-4.7-flash',
            messages: preparedMessages,
            temperature: 1.0,
            stream: true
        };

        fs.writeFileSync(
            REQUEST_LOG_PATH,
            JSON.stringify(
                {
                    stage: 'outbound',
                    sentAt: new Date().toISOString(),
                    payload: upstreamPayload
                },
                null,
                2
            ),
            'utf8'
        );

        const response = await axios.post(
            'https://api.z.ai/api/paas/v4/chat/completions',
            upstreamPayload,
            {
                headers: {
                    'Authorization': `Bearer ${API_KEY}`,
                    'Content-Type': 'application/json'
                },
                responseType: 'stream',
                timeout: 30000,
                signal: abortController.signal
            }
        );
        upstreamStream = response.data;

        // Читаем потоковый ответ и проксируем контент чанками клиенту
        const stringDecoder = require('string_decoder').StringDecoder;
        const decoder = new stringDecoder('utf8');
        let buffer = '';
        let emittedText = '';
        const stopCarryLimit = stopWord ? Math.max(stopWord.length - 1, 0) : 0;
        let carryTail = '';

        const finishStream = () => {
            if (streamCompleted) return;
            streamCompleted = true;
            abortController.abort();
            if (upstreamStream && !upstreamStream.destroyed) {
                upstreamStream.destroy();
            }
            writeSse(res, { type: 'done' });
            res.end();
        };

        const emitProcessedContent = (incomingChunk) => {
            if (!incomingChunk || streamCompleted) return;

            let chunkToEmit = incomingChunk;
            let shouldStop = false;

            if (maxWords) {
                const totalIfAdded = countWords(emittedText + chunkToEmit);
                if (totalIfAdded > maxWords) {
                    const remainingWords = Math.max(0, maxWords - countWords(emittedText));
                    chunkToEmit = takeFirstNWords(chunkToEmit, remainingWords);
                    shouldStop = true;
                }
            }

            if (stopWord) {
                const merged = carryTail + chunkToEmit;
                const stopIdx = merged.indexOf(stopWord);

                if (stopIdx !== -1) {
                    chunkToEmit = merged.slice(carryTail.length, stopIdx);
                    shouldStop = true;
                }

                const tailSource = carryTail + chunkToEmit;
                carryTail = stopCarryLimit > 0
                    ? tailSource.slice(-stopCarryLimit)
                    : '';
            }

            if (chunkToEmit) {
                emittedText += chunkToEmit;
                writeSse(res, { type: 'token', content: chunkToEmit });
            }

            if (shouldStop) {
                finishStream();
            }
        };

        const flushLine = (line) => {
            if (!line.startsWith('data: ')) return;
            const data = line.slice(6).trim();
            if (!data || data === '[DONE]') return;

            try {
                const parsed = JSON.parse(data);
                const delta = parsed.choices?.[0]?.delta || {};
                let content = '';

                if (typeof delta.content === 'string') {
                    content = delta.content;
                } else if (Array.isArray(delta.content)) {
                    content = delta.content
                        .map((part) => {
                            if (typeof part === 'string') return part;
                            if (part && typeof part.text === 'string') return part.text;
                            return '';
                        })
                        .join('');
                }

                emitProcessedContent(content);
            } catch (e) {
                console.error('Parse error:', e.message);
            }
        };

        response.data.on('data', (chunk) => {
            buffer += decoder.write(chunk);
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
                flushLine(line);
            }
        });

        response.data.on('end', () => {
            if (streamCompleted) return;
            streamCompleted = true;
            buffer += decoder.end();
            if (buffer) {
                for (const line of buffer.split('\n')) {
                    flushLine(line);
                }
            }
            if (res.writableEnded) return;
            writeSse(res, { type: 'done' });
            res.end();
        });

        response.data.on('error', (streamError) => {
            if (streamCompleted) return;
            streamCompleted = true;
            console.error('Upstream stream error:', streamError.message);
            if (!res.headersSent) {
                return res.status(500).json({ error: streamError.message });
            }
            if (res.writableEnded) return;
            writeSse(res, { type: 'error', error: streamError.message });
            writeSse(res, { type: 'done' });
            res.end();
        });

    } catch (error) {
        streamCompleted = true;
        console.error('Error:', error.response?.data || error.message);
        if (res.headersSent) {
            writeSse(res, { type: 'error', error: error.response?.data?.error?.message || error.message });
            writeSse(res, { type: 'done' });
            return res.end();
        }
        res.status(500).json({
            error: error.response?.data?.error?.message || error.message
        });
    }
});

app.get('/favicon.ico', (_req, res) => {
    res.status(204).end();
});

app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
});
