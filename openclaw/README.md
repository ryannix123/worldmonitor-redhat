# OpenClaw on OpenShift — the dashboard's Ask button

World Monitor's **Ask** button (bottom-right, Ctrl-/) replaces upstream's
Pro-only WM Analyst with an analyst backed by your own
[OpenClaw](https://github.com/ryannix123/openclaw-on-openshift) agent. On
OpenShift, OpenClaw runs in the same project as World Monitor:

```
browser ──/ask/──▶ worldmonitor (nginx adds the gateway token, 6 questions/min)
                        │  POST /v1/chat/completions
                        ▼
                    openclaw ──MCP (read-only tools)──▶ worldmonitor:8080/api/mcp
                        │
                        └──▶ OpenRouter (anthropic/claude-haiku-5.5)
```

## Deploy

After World Monitor is up (`./deploy.sh -o overlays/sandbox-quay`, current
version — it generates the MCP key), from the repo root:

```bash
./openclaw/deploy-openclaw.sh
```

It runs the OpenClaw-on-OpenShift Ansible playbook with values taken from World
Monitor's Secrets (OpenRouter key, MCP key), waits for OpenClaw, then restarts
the dashboard so it picks up the gateway token. Reload the page: the Ask button
appears. Prerequisites are the playbook's own: `ansible-core`,
`ansible-galaxy collection install kubernetes.core`, `pip install kubernetes`.

- Another model: `OPENCLAW_MODEL=anthropic/claude-sonnet-5.5 ./openclaw/deploy-openclaw.sh`
- Remove OpenClaw (PVCs kept): `./openclaw/deploy-openclaw.sh -d`
- Use your own clone of the playbook: `OPENCLAW_REPO=~/src/openclaw-on-openshift ./openclaw/deploy-openclaw.sh`

## How it's put together

- **No credential in the browser.** The page only calls `/ask/` on the
  dashboard. nginx inside the dashboard pod adds `Authorization: Bearer
  <gateway token>` and allows only `POST /v1/chat/completions`; the token comes
  from Secret `openclaw-credentials`, which the playbook creates. The dashboard
  reads it as an *optional* Secret key: without OpenClaw there's no token, `/ask/`
  answers 404 and no button is shown.
- **Read-only tools.** OpenClaw's MCP allowlist is the same one the NUC kit
  uses (`nuc/openclaw/mcp-servers.json`): 20 read-only World Monitor tools
  chosen for this wall. OpenClaw's own tools are limited to its `minimal`
  profile (no shell, files, browser or gateway maintenance), which also keeps
  each question's prompt small. It authenticates with its own key, `WORLDMONITOR_MCP_KEY`,
  which `deploy.sh` adds to the dashboard's `WORLDMONITOR_VALID_KEYS`.
- **The dashboard is OpenClaw's direct client.** OpenClaw trusts only loopback
  as a proxy here (`openclaw_trusted_proxies`), and the dashboard's nginx strips
  forwarded-client headers. A side effect: OpenClaw's Route no longer serves its
  gateway-authenticated Control UI; use `oc port-forward deploy/openclaw 18789`
  and open http://localhost:18789 when you need it.
- **Network policies** (`overlays/sno`): `openclaw` pods may reach the
  dashboard on 8080 for MCP. The Sandbox overlays don't ship policies.
- **Sandbox fit.** OpenClaw requests 768 Mi and is limited to 2 Gi; with World
  Monitor that's about 10 Gi of the Sandbox's 14 Gi. After the Sandbox's
  12-hour idle scale-down, scale `openclaw` back up with the rest.
