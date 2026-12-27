# Recording the demo

One recording of about 40 seconds: an assistant uses both apps in one conversation. Use a made-up person, because the
resume and its contact details are visible.

## Prepare

1. **Make a fictional profile.** Open [Jobviously](https://jobviously.pages.dev) in a private window, import a made-up
   resume and save it. Run `localStorage.getItem('jobviously.sessionId')` in the console and keep the code. Leave the
   window open.
2. **Connect Claude Code to that profile.** In a new, empty folder, so that your own setup is not used:
   ```bash
   claude mcp add --scope local hire-me-demo --env JOBVIOUSLY_SESSION_ID=DEMO_CODE --env RESUME_FOLDER=/tmp/demo -- node /full/path/to/hire-me-mcp/dist/index.js
   ```
3. **Wake both apps.** Open their websites and wait until they answer.
4. **Do one full practice run.** The GitHub review is then saved for 24 hours, so the recording gets it at once.
5. Make the terminal about 100 columns wide with a large font. Hide notifications and anything personal.

## Script

| Time | What you do | What viewers see |
| --- | --- | --- |
| 0–3 s | Show an empty Claude Code prompt | A clean start |
| 3–18 s | Send the first prompt below | `review_github_profile` runs. Scores and top fixes appear |
| 18–32 s | Send the second prompt | `tailor_resume` runs. Match score, missing skills and before/after bullets appear |
| 32–40 s | Open the PDF from `/tmp/demo` | The finished one-page resume |

First prompt:

> Review the GitHub profile YOUR_USERNAME like a recruiter would. Give me the score and the top 3 fixes.

Second prompt:

> Now tailor my resume to this job at Example Co and show me what you changed: Junior Backend Engineer. You will build
> REST APIs in Python, work with PostgreSQL, write automated tests and deploy with Docker.

Approve both tools during the practice run ("don't ask again"), so no questions interrupt the recording.

## Turn it into a GIF

Cut the waiting time, then run:

```bash
ffmpeg -i demo.mp4 -vf "fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse" docs/demo.gif
```

Keep it under 10 MB. Add it to the README below the introduction:

```markdown
![An assistant reviews a GitHub profile, then tailors a resume to a job](docs/demo.gif)

*Recorded with a fictional resume and job. Waiting times are shortened.*
```

## Clean up

Press the erase button on Jobviously's privacy page in the private window, and run
`claude mcp remove hire-me-demo` in the demo folder.
