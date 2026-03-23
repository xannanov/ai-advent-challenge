require('dotenv').config();
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const path = require('path');

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json());

// Загрузка API ключа из .env файла
const API_KEY = process.env.GLM_API_KEY || '';

app.use(express.static(path.join(__dirname)));

// API endpoint для чата с GLM
app.post('/api/chat', async (req, res) => {
    try {
        const { messages } = req.body;

        if (!messages || !Array.isArray(messages) || messages.length === 0) {
            return res.status(400).json({ error: 'Invalid messages format' });
        }

        // Формируем запрос к GLM API с streaming
        const response = await axios.post(
            'https://api.z.ai/api/paas/v4/chat/completions',
            {
                model: 'glm-4.7-flash',
                messages: messages,
                stream: true,
                temperature: 1.0
            },
            {
                headers: {
                    'Authorization': `Bearer ${API_KEY}`,
                    'Content-Type': 'application/json'
                },
                responseType: 'stream',
                timeout: 30000
            }
        );

        // Читаем потоковый ответ
        let assistantMessage = '';

        response.data.on('data', (chunk) => {
            const lines = chunk.toString().split('\n');
            for (const line of lines) {
                if (line.startsWith('data: ')) {
                    const data = line.slice(6);
                    if (data === '[DONE]') break;

                    try {
                        const parsed = JSON.parse(data);
                        const content = parsed.choices?.[0]?.delta?.content;
                        if (content) {
                            assistantMessage += content;
                        }
                    } catch (e) {
                        // Игнорируем ошибку парсинга
                    }
                }
            }
        });

        response.data.on('end', () => {
            res.json({ message: assistantMessage });
        });

    } catch (error) {
        console.error('Error:', error.response?.data || error.message);
        res.status(500).json({
            error: error.response?.data?.error?.message || error.message
        });
    }
});

app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
});
