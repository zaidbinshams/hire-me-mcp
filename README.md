# hire-me-mcp

An MCP server that lets AI assistants use two live apps as tools:

- [Delete Your GitHub](https://deleteyourgithub.pages.dev): reviews a public GitHub profile
- [Jobviously](https://jobviously.pages.dev): tailors a resume to a job description

> **Work in progress.** Reviewing a GitHub profile and reading saved resumes work. Making a new tailored resume is
> coming next.

## Set up

You need Node 22.12 or newer. Clone this repository, then run these in its folder:

```bash
npm install
```

```bash
npm run build
```

### Your resume

Skip this if you only want GitHub reviews. The resume tools need your Jobviously profile, so save one on
[the website](https://jobviously.pages.dev) first. Then run this and follow its steps:

```bash
npm run setup
```

Jobviously has no accounts. Each browser gets a secret code, and everything is saved under it. The setup makes a
separate code for hire-me-mcp, copies your profile to it, and saves it in `.env`.

- **What is not copied:** jobs and resumes made on the website. The tools only see what was made through hire-me-mcp.
- **After changing your profile on the website,** run the setup again. It replaces the copy.
- **Keep `.env` private.** Its code opens your resumes, and is also the only way to erase them.
- **To see or erase hire-me-mcp's data on the website,** open it in a private window, run
  `localStorage.setItem('jobviously.sessionId', 'CODE')` in the console with the code from `.env`, and reload. The
  privacy page has the erase button.

### Connect a client

The client starts the server itself, so you never run it by hand.

#### Claude Code

**In this folder:** nothing to do. [.mcp.json](.mcp.json) already describes the server. Start a new Claude Code
session here and approve `hire-me` when asked.

**In every folder:** run this from the project folder, so that `$PWD` becomes its full path:

```bash
claude mcp add --scope user hire-me -- node "$PWD/dist/index.js"
```

#### Claude Desktop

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

> Which resumes have I made so far?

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

### `list_resume_versions`

Lists your saved tailored resumes, newest first. Jobviously keeps the last 10 versions for each job.

| Input | Type | Default | Meaning |
| --- | --- | --- | --- |
| `job_id` | text | all jobs | Only list the versions made for this job |
| `limit` | 1 to 50 | `10` | How many to return |

| Output | Meaning |
| --- | --- |
| `versions` | For each: `version_id`, `job_id`, `job_title`, `company`, `created_at`, `bullets_reworded`, `overview` |
| `total_versions` | How many exist, which can be more than were returned |

Example call:

```json
{ "limit": 5 }
```

### `get_resume_version`

Returns one saved resume. Your contact details and education are only in the LaTeX, because tailoring never changes
them.

| Input | Type | Default | Meaning |
| --- | --- | --- | --- |
| `job_id`, `version_id` | text | required | From `list_resume_versions` |
| `include_latex` | true or false | `false` | `true` adds the full LaTeX source, which takes longer |

| Output | Meaning |
| --- | --- |
| `version_id`, `job_id`, `created_at` | Which version this is |
| `overview` | What it emphasizes for the job |
| `experience`, `additional_experience`, `leadership`, `projects` | Each entry has `heading`, `details` and `bullets`. A bullet has `text`, plus `reworded_from` and `reason` if it was changed |
| `skill_groups`, `job_skills`, `achievements`, `certifications` | The other sections. `job_skills` were added for this job only |
| `left_out` | What is in your profile but not in this version |
| `refused_rewordings` | Rewordings Jobviously refused because they claimed something new |
| `warnings` | Problems found while tailoring |
| `latex`, `page_count` | `null` unless `include_latex` is `true` |

Example call:

```json
{ "job_id": "a1b2c3d4e5f6", "version_id": "f6e5d4c3b2a1", "include_latex": true }
```

## Slow first calls

The apps run on free servers that sleep after 15 quiet minutes and take about 35 seconds to wake. The server waits
for them. Many MCP clients give up on a call after 60 seconds, so if the result is not ready within 50, the
assistant is told to call again. The work goes on in the meantime, and the second call collects the result.

## Settings

All optional. Copy [.env.example](.env.example) to `.env` to change one, then restart your client.

| Name | Default |
| --- | --- |
| `GITHUB_REVIEW_URL` | `https://deleteyourgithub.pages.dev` |
| `JOBVIOUSLY_URL` | `https://jobviously-do4z.onrender.com` |
| `JOBVIOUSLY_SESSION_ID` | none. `npm run setup` fills it in. **Secret** |

## Development

| Command | What it does |
| --- | --- |
| `npm run setup` | Copies your Jobviously profile for the resume tools |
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
