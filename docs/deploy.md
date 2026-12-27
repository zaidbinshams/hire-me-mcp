# Deploy the hosted version on Render

[render.yaml](../render.yaml) describes the service, so there is little to fill in. It uses Render's free plan.

## 1. Create the service

1. Push this repository to GitHub.
2. In the [Render dashboard](https://dashboard.render.com), choose **New → Blueprint** and pick the repository.
3. Check that it shows one free web service called `hire-me-mcp`, then apply it.

The region is Singapore and cannot be changed later. If you prefer another one, edit `render.yaml` first. Do not use
Frankfurt: Delete Your GitHub refuses calls from the EEA, Switzerland and the UK.

## 2. Check that it runs

Open `https://<your-service>.onrender.com/health`. You should see `{"status":"ok","version":"0.1.0"}`.

## 3. Get the key

Render made a random `MCP_API_KEY`. Find it in the service under **Environment**. Anyone with the key can use up the
server's hourly limits, so treat it like a password. To replace it, change the value there and save.

## 4. Connect a client

In Claude Code, with your own values:

```bash
claude mcp add --transport http hire-me-hosted https://<your-service>.onrender.com/mcp --header "Authorization: Bearer YOUR_KEY" --header "X-Jobviously-Session: YOUR_CODE"
```

The README explains [where to find your code](../README.md#hosted-version).

## 5. Check the rate limit

Render's proxies add the visitor's address to a header that visitors can also fake. `TRUSTED_PROXY_HOPS=3` makes the
server skip the faked part. This sends 65 requests that each claim another address:

```bash
for i in $(seq 65); do curl -s -o /dev/null -w '%{http_code}\n' -X POST -H "X-Forwarded-For: 6.6.6.$i" https://<your-service>.onrender.com/mcp; done | sort | uniq -c
```

You should see `401` (no key) 60 times and then `429` (too many requests). If there is no `429`, the server believes
faked addresses, and the number of proxies has changed.

## Good to know

- **It sleeps after 15 quiet minutes** and takes up to a minute to wake. If a client cannot connect, open `/health`,
  wait for the answer, and connect again. The two apps sleep separately, so the first tool call can be slow too.
- **Every push to `main` redeploys it.** Work that is still running is lost, but anything Jobviously already saved is
  not.
- **All free services in a Render workspace share 750 hours per month.** Sleeping services do not use any.
- **It keeps no files and no database.** Limits are counted in memory and start again after a restart.
- The logs show which tool was called, how long it took and the result. They hold no keys, codes, visitor addresses or
  resume text.
