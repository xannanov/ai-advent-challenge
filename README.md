# GLM API Chat Interface

Minimal web interface for chatting with GLM-4.7-flash model via ZhipuAI API.

## Features

- Clean, dark-themed chat UI
- Real-time conversation with GLM model
- Automatic message history management
- Responsive design for desktop and mobile

## Requirements

- Node.js 16+
- GLM API key from ZhipuAI (https://open.bigmodel.cn/)

## Installation

1. Clone the repository:
```bash
git clone <repository-url>
cd ai-advent-challenge
```

2. Install dependencies:
```bash
npm install
```

3. Configure API key:
```bash
# Copy example file and add your API key
cp .env.example .env

# Edit .env and add your GLM_API_KEY
```

## Usage

Start the server:
```bash
npm start
```

Open your browser and navigate to `http://localhost:3000`

## Project Structure

```
.
├── server.js          # Express server with GLM API integration
├── index.html         # Frontend chat interface
├── package.json       # Node.js dependencies
├── .env.example       # Environment variables template
├── .env               # Your API key (not committed to git)
└── .gitignore         # Git ignore rules
```

## API Integration

The server connects to ZhipuAI's GLM API at:
- URL: `https://api.z.ai/api/paas/v4/chat/completions`
- Model: `glm-4.7-flash`
- Streaming: disabled (full response)

## Security

- API key is stored in `.env` file
- `.env` is excluded from git using `.gitignore`
- Never commit `.env` file with real credentials

## License

MIT
