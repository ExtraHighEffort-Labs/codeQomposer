# Text generation models

codeQomposer uses a model for lightweight background text tasks: thread titles, branch names, commit messages, PR titles/descriptions, and voice transcript cleanup. Configure the default in **Settings → Agents → Text generation → Text generation model** (overridable separately in **Settings → Source Control** and **Settings → Conversations → Voice**).

By default, a coding agent handles these tasks by starting a session per request. Adding a dedicated **text generator** API is usually much faster and cheaper.

## Add a text generator

Open **Settings → Providers & models → Text generators → Add generator** (stored per environment; API keys support [Secrets](./secrets.md)):

- **OpenAI** or **Anthropic**: Enter an API key.
- **OpenRouter**: Enter an OpenRouter API key to use any model it serves.
- **Custom**: Enter the base URL of any other OpenAI-compatible endpoint (e.g. Ollama at `http://localhost:11434/v1` or LM Studio—`localhost` resolves on the environment's server).

Click **Test** beside a model picker to verify the key works, or **Show models** to refresh the catalog. Disabling or removing a generator falls back to the environment's default text generation model. A request that fails stays failed: codeQomposer never retries it on another account.

A reasoning picker appears beside models that have reasoning levels. For a text generator, the levels come from the API's model list, as OpenRouter and Anthropic report them. OpenAI's own model list reports none, so no picker appears for it.

## Suggestions for other agents

Claude, Codex, Pi and some ACP agents [suggest your next prompt](./composer.md#suggested-next-prompt) themselves. For the others, turn on **Next prompt suggestions for other agents** under your text generators, along with **Suggest next prompt**. It is off by default: each finished reply in the conversation you have open sends its latest messages to that generator in one extra request. Cleared, stopped and automated turns are left out, as is any turn with a message the agent may not have received. In Settings, turning that generator off or removing it, or changing its API type or address, turns this off. A hand edit of the settings file is not checked this way: a changed API type or address is used without asking again.

## Limitations

- **Review guides** always require a coding agent (Codex or Claude), not a text generator—choose one under **Settings → Source Control → Review guide model**.
- A [managed policy](./managed-policy.md) that restricts providers also disables text generators.
