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
  uses (`nuc/openclaw/mcp-servers.json`): 42 read-only World Monitor tools
  chosen for this wall. OpenClaw's own tools are limited to its `minimal`
  profile (no shell, files, browser or gateway maintenance), which also keeps
  each question's prompt small.

## Which tools Ask has

`nuc/openclaw/mcp-servers.json` (shared by OpenShift, the Mac and the NUC)
lists 42 of World Monitor's ~100 read-only MCP tools. Fewer tools means
smaller prompts and better tool choice from a small model (OpenClaw warns
above 64), so the list covers what this wall shows and drops the rest
(company and stock research, tariffs, flight search, Toronto police data,
tools that run the dashboard's own LLM). Checked against every view on the
wall and the panel's suggested questions:

| Question or view | Tools that answer it |
|---|---|
| "What changed in the last 24 hours?" | `get_world_brief`, `get_alert_digest`, `search_intel_history` mode `timeline` |
| "When did the US last strike Iran?" / "Has this happened before?" | `search_intel_history`, modes `search` / `timeline` / `similar` (this deployment's own archive, `containers/intel-archive/`: up to 180 days, from the day it started) |
| "Where are the carrier strike groups?" | `get_country_brief_section` section `fleet` (weekly USNI report; the panel's brief points the model at it) |
| "Where are the Marine Expeditionary Units?" | `get_country_brief_section` section `fleet`: each amphibious ready group is named with its embarked MEU (added by `containers/usni-fleet-parser/`) |
| "Which countries have new embassy or evacuation warnings?" | `get_news_intelligence` (government security advisories), `get_country_risk` |
| "Highest escalation risk today?" | `get_hotspot_escalation`, `get_military_posture`, `get_forecast_theaters` |
| "Brief me on the First Island Chain" (Japan, Taiwan, Philippines; replaced the Taiwan Strait question) | `get_country_brief`, `get_military_posture`, `get_maritime_activity`, `get_chokepoint_status`, `get_conflict_events` |
| "Give me a SITREP for the conflict with Iran, including the Strait of Hormuz" | `get_country_brief`, `get_conflict_events`, `get_military_posture`, `get_country_brief_section` section `fleet`, `get_chokepoint_status`, `get_country_risk`, `get_news_intelligence` |
| "What cyberattacks were reported this week?" | `get_cyber_incidents` (the map's Cyber Incidents layer; the panel's brief points the model at it rather than `get_cyber_threats`) |
| Crisis Desk | `get_conflict_events`, `get_military_posture`, `get_military_surge`, `get_country_risk`, `get_news_intelligence`, `get_cyber_incidents` |
| Supply-Chain Risk | `get_chokepoint_status`, `get_chokepoint_dependencies`, `get_supply_chain_data`, `get_market_data` |
| Energy Security | `get_energy_intelligence`, `get_chokepoint_status`, `get_infrastructure_status` |
| News Seeker | `get_news_clusters`, `get_news_intelligence`, `verify_claim`, `get_sources` (no social-media feeds) |
| Stock Geek / NQ Day Trader | `get_market_data`, `get_economic_data`, `get_prediction_markets` (no single-stock research) |
| Tech / AI Watcher | `get_cyber_incidents` (reported attacks by victim country; added by `containers/patch-mcp-cyber-incidents.mjs`), `get_cyber_threats`, `get_infrastructure_status`, news tools |
| Good News Explorer | `get_positive_events` |
| Country Watcher | `get_country_risk`, `get_country_brief`, `get_sanctions_data`, `get_displacement_data` |
| Protective Travel | `get_aviation_status`, `get_health_signals`, `get_infrastructure_status`, `get_country_risk` |

Also in the list for this audience: `get_test_site_seismicity`,
`get_signal_convergence`, `get_defense_industrial_base`, `get_airspace`,
`get_global_air_activity`, `get_natural_disasters`, `get_climate_data`,
`get_imd_cyclone_marine`, `get_radiation_data`, `get_forecast_predictions`,
`get_focal_points`, `search_intel_history`.

`search_intel_history` (one tool; its `mode` picks search, timeline or similar
events) reads upstream's hosted event archive on worldmonitor.app. Here they read our own instead
(`containers/intel-archive/`, the `intel-archive` Deployment): the relay and
seeders already build the records, embedded with OpenRouter, and the archive
keeps them for 180 days. It starts empty, so early answers reach back only to
the day it was deployed.

It authenticates with its own key, `WORLDMONITOR_MCP_KEY`,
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
