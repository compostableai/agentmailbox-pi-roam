# AgentMailbox

Gives your Pi Roam agent its own email address, from [AgentMailbox](https://agentmailbox.to). The agent reads what comes in, writes new emails and answers them. Before an email goes out, you see all of it and press Send or Don't send.

## Set it up

You need Pi Roam 1.11 or later.

1. Install the plugin:

   ```bash
   pi-roam plugin install git:github.com/compostableai/agentmailbox-pi-roam
   ```

2. [Make a mailbox at AgentMailbox](https://signup.agentmailbox.to/?ref=pi-roam). The free plan is enough to try this.
3. In Roam, open the menu beside **New**, choose **New thing…** and then **Mailbox**. Made in a project, it is for the agents of that project. Made at the top, it is for all your agents.
4. Open [your credentials page](https://agentmailbox.to/credentials/). Under your mailbox, type a name such as Pi Roam, leave **Read and send email** chosen and press **Create agent**. Copy the Client ID and the Client Secret into the two fields in Roam and press **Connect**. AgentMailbox shows the secret only this once. If you lose it, create another agent.

Now ask an agent there for an email, for example:

> Email bo@example.com and ask if Friday at one works for lunch.

The email appears in the conversation, and in Roam's Inbox, with **Send** and **Don't send**. With Don't send you can tell the agent what to change.

To try the other way, write to the mailbox from your own email and ask the agent what came in.

## Sending

- What you say yes to is what goes out: the addresses, the subject and the text you saw. Characters that don't show are taken out before you are asked. Among them are the joiners of some scripts, so a word in Persian or Hindi can look a little different.
- An answer goes to whoever wrote, and to nobody else. Nothing is quoted below it.
- People with the Editor role or higher where the mailbox lives can say yes. Somebody who has that role in one conversation only sees the question too, but their yes doesn't count and the email isn't sent. Admins connect the mailbox and change its settings.
- An email is sent once, also when Roam restarts or the connection drops in between. When AgentMailbox doesn't answer, the agent is told that the email may have gone or not, and to ask you. If you have it sent again, it can arrive twice.
- You can switch **Ask before each email** off in the mailbox's settings. The agents there can then email anyone, and nobody reads it first. Leave it on if an agent reads emails from people you don't know: an email can hold words meant to trick an agent, and your yes is what stops them.

## Letting an email start an agent

This is off until you set it up. In the mailbox's settings, choose **Start an agent**, list the senders and write what the agent does with their emails.

- Only the senders you list count, and only when their domain vouches for the email (DMARC). Anyone can write someone else's name on an email.
- The agent is told which email came in and what you wrote. It reads the email itself, as words from outside.
- That agent has everything your agents have there, such as files and other plugins. List only people you would let ask it for things.
- Each email thread gets one conversation where the mailbox lives. A mailbox that lives in a conversation tells the agent of that conversation instead.
- Roam looks for new emails every minute while it runs. Each time it hands at most ten to agents, and the others wait for the next minute.
- Once an hour it also goes back over the last two days. That finds an email AgentMailbox took in late, or held back for the daily limit, behind newer ones.
- After a break it catches up with the newest 2,000 emails. Older ones stay in the mailbox and start no agent.

## What Roam keeps

- The two keys, encrypted in Roam's secret store. No page shows them and no agent is given them. **Disconnect** forgets them.
- The newest 50 emails' senders and subjects, and for 30 days the emails your agents wrote. The emails themselves stay at AgentMailbox.

The plugin talks to `auth.agentmailbox.to` and `api.agentmailbox.to` and to nothing else.

## What it doesn't do yet

- It shows an email's text only. It names the files of an email and doesn't open them.
- Agents can't attach files.
- Each mailbox needs keys of its own, and an address can be connected once in a Roam.

## Help

Write to [support@compostable.ai](mailto:support@compostable.ai).
