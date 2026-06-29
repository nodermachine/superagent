# SuperAgent

[中文文档](./README.zh-CN.md)

A local AI Agent powered by Claude SDK with **Plan-Execute-Reflect** architecture. Zero-build, browser-ready.

## Features

- **Plan-Execute-Reflect** — Structured 3-phase pipeline: Planner outputs structured plan → Executor runs each step independently (prevents context avalanche) → Reflector auto-diagnoses and fixes failures
- **Multimodal Input** — Supports image uploads (up to 8 images per message)
- **Tool Calling** — File read/write, shell execution, web search & fetch
- **Skills System** — Dynamically extensible via `.claude/skills/` directory
- **SSE Streaming** — Real-time streaming output to browser
- **Session Archive** — Automatic conversation history persistence
- **Content Safety Fallback** — Auto-switches to fallback model on content moderation triggers
- **Customizable Persona** — Edit `agent-persona.md` to change personality (hot-reload, no restart needed)

## Quick Start

### Install via npm

```bash
# Global install
npm install -g superagent-ai-agent

# Initialize config in a new directory
mkdir my-agent && cd my-agent
superagent init

# Edit .env with your API credentials
# Then start
superagent
```

### Install via curl

```bash
curl -fsSL https://raw.githubusercontent.com/nodermachine/superagent/main/install.sh | bash
```

### Install via npx (no global install)

```bash
npx superagent-ai-agent init
npx superagent-ai-agent
```

### Run from source

```bash
git clone git@github.com:nodermachine/superagent.git
cd superagent
npm install
cp .env.example .env
# Edit .env with your credentials
npm start
```

## Configuration

### Environment Variables (`.env`)

| Variable | Required | Description |
|----------|----------|-------------|
| `ANTHROPIC_BASE_URL` | Yes | API gateway URL (supports Anthropic, AWS Bedrock, OpenAI-compatible endpoints, etc.) |
| `ANTHROPIC_AUTH_TOKEN` | Yes | API authentication token |
| `PORT` | No | Server port (default: 3000) |
| `ANTHROPIC_MODEL` | No | Text model name (default: claude-sonnet-4-6) |
| `ANTHROPIC_MODEL_VISION` | No | Vision model name (default: same as text model) |
| `ANTHROPIC_MODEL_FALLBACK` | No | Fallback model for content moderation |
| `SUPERAGENT_PLAN` | No | Set to `0` to disable Plan-Execute pipeline |

### Agent Config (`agent-config.json`)

```json
{
  "agentName": "SuperAgent",
  "userName": "User",
  "avatar": "avatar.png"
}
```

### Persona (`agent-persona.md`)

Customize your agent's personality, tone, and behavior rules. Changes take effect immediately without server restart.

## CLI Usage

```bash
superagent [options]

Commands:
  superagent              Start the agent server
  superagent init         Initialize config files in current directory

Options:
  --port, -p <port>       Server port (default: 3000)
  --help, -h              Show help
  --version, -v           Show version
```

## Architecture

```
┌─────────────────────────────────────────┐
│              Browser (Web UI)            │
│         http://localhost:3000            │
└───────────────┬─────────────────────────┘
                │ SSE
┌───────────────▼─────────────────────────┐
│            Express Server                │
│         (src/server.js)                  │
└───────────────┬─────────────────────────┘
                │
┌───────────────▼─────────────────────────┐
│         Plan-Execute-Reflect            │
│           (src/agent.js)                │
│                                         │
│  ┌─────────┐ ┌──────────┐ ┌─────────┐  │
│  │ Planner │→│ Executor │→│Reflector│  │
│  └─────────┘ └──────────┘ └─────────┘  │
└───────────────┬─────────────────────────┘
                │
┌───────────────▼─────────────────────────┐
│        Claude Agent SDK                  │
│   Tools: Read/Write/Edit/Bash/Web        │
└──────────────────────────────────────────┘
```

## Skills

SuperAgent supports a dynamic skills system. Place skill definitions in `.claude/skills/<name>/`:

```
.claude/skills/<name>/
├── SKILL.md          ← Required: frontmatter + instructions
└── helpers/          ← Optional: helper scripts/templates
```

## Requirements

- Node.js >= 20
- An API key for a Claude-compatible endpoint

## License

MIT
