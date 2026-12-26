# hire-me-mcp

An MCP server that lets AI assistants use two live apps as tools:

- [Jobviously](https://jobviously.pages.dev): tailors a resume to a job description
- [Delete Your GitHub](https://deleteyourgithub.pages.dev): reviews a public GitHub profile

> **Work in progress.** The server starts and accepts connections, but has no tools yet.

## Development

You need Node 22.12 or newer.

```bash
npm install
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs the server from the TypeScript source |
| `npm test` | Runs the tests |
| `npm run typecheck` | Checks the types |
| `npm run build` | Compiles `src/` into `dist/` |
| `npm start` | Runs the compiled server |

The server talks over stdin and stdout, so when you start it by hand it waits silently for a client.
Press Ctrl+C to stop it.
