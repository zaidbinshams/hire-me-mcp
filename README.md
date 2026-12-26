# hire-me-mcp

An MCP server that lets AI assistants use two live apps as tools:

- [Delete Your GitHub](https://deleteyourgithub.pages.dev): reviews a public GitHub profile
- [Jobviously](https://jobviously.pages.dev): tailors a resume to a job description (coming next)

> **Work in progress.** `review_github_profile` works. The resume tools are not built yet.

## Set up

You need Node 22.12 or newer. Clone this repository, then run these in its folder:

```bash
npm install
```

```bash
npm run build
```

Next, connect a client. It starts the server itself, so you never run it by hand.

### Claude Code

**In this folder:** nothing to do. [.mcp.json](.mcp.json) already describes the server. Start a new Claude Code
session here and approve `hire-me` when asked.

**In every folder:** run this from the project folder, so that `$PWD` becomes its full path:

```bash
claude mcp add --scope user hire-me -- node "$PWD/dist/index.js"
```

### Claude Desktop

Open **Settings → Developer → Edit Config**, which opens `claude_desktop_config.json`. Add `hire-me` inside
`mcpServers`, keep anything that is already there, and use your own paths:

```json
{
  "mcpServers": {
    "hire-me": {
      "command": "/full/path/to/node",
      "args": ["/full/path/to/hire-me-mcp/dist/index.js"]
    }
  }
}
```

`which node` prints the first path. The full path matters if you use nvm, because desktop apps often cannot find
its `node`. Then quit Claude Desktop completely and open it again.

### Try it

> Review the GitHub profile octocat. Be honest.

## Tools

### `review_github_profile`

Reviews a public GitHub profile the way a recruiter would.

| Input | Type | Default | Meaning |
| --- | --- | --- | --- |
| `username` | text | required | A username or a github.com profile URL. Organizations are not supported. |
| `tone` | `gentle`, `honest`, `savage` or `recruiter` | `honest` | The style of the review |
| `refresh` | true or false | `false` | `true` skips the saved review and writes a new one |

| Output | Meaning |
| --- | --- |
| `username`, `tone` | What was reviewed, and how |
| `overall_score`, `category_scores` | 0 to 100, or `null` if unknown |
| `first_impressions` | What a recruiter notices first |
| `comments` | The review, in the chosen tone |
| `top_fixes` | Up to 5, most important first: `title`, `why`, `how`, `effort`, `repo` |
| `repo_feedback` | Notes on individual repositories |
| `reviewed_at`, `from_cache` | When it was written, and whether it is a saved review |
| `share_url` | Public page with the full review, or `null` if it could not be saved |

Example call:

```json
{ "username": "octocat", "tone": "honest" }
```

Good to know:

- **Each new review is saved on a public page**, the same as on the website. Reviews are reused for 24 hours.
- New reviews are limited to 10 per hour.
- The app uses Gemini's free tier, so it is not available in the EEA, Switzerland or the UK.

## Slow first calls

The apps run on free servers that sleep after 15 quiet minutes and take about 35 seconds to wake. The server waits
for them. Many MCP clients give up on a call after 60 seconds, so if the result is not ready within 50, the
assistant is told to call again. The work goes on in the meantime, and the second call collects the result.

## Settings

All optional. Copy [.env.example](.env.example) to `.env` to change one, then restart your client.

| Name | Default |
| --- | --- |
| `GITHUB_REVIEW_URL` | `https://deleteyourgithub.pages.dev` |

## Development

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs the server from the TypeScript source |
| `npm test` | Runs the tests, with the apps mocked |
| `npm run typecheck` | Checks the types |
| `npm run build` | Compiles `src/` into `dist/`. Clients run this version, so build after every change |

To call the tools by hand, use the [MCP Inspector](https://github.com/modelcontextprotocol/inspector), the official
test page for MCP servers:

```bash
npx @modelcontextprotocol/inspector node dist/index.js
```

Click **Connect**, then open **Tools**. It officially needs Node 22.23.4, 24.22.1 or newer.
