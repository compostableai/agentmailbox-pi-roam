# Working on the plugin

```bash
npm ci
npm run check      # types, format, and the plugin as Pi Roam would load it
npm test           # real Pi Roam servers and agents against a stand-in for AgentMailbox
npm run test:page  # the page
```

The tests stay on your machine and email nobody. To try the plugin by hand, install this folder with `pi-roam plugin install .`. To use another AgentMailbox server, start Roam with `AGENTMAILBOX_API_URL` and `AGENTMAILBOX_TOKEN_URL` set.
