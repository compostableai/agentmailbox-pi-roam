import { formatTime } from "@earendil-works/pi-roam/v1";
import { mailPlugin } from "./plugin.ts";

const WHEN: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };

const sendersCounted = (count: number) => (count === 1 ? "1 sender" : `${count} senders`);

export const messages = mailPlugin.messages({
	en: {
		kindTitle: "Mailbox",
		viewTitle: "Emails",
		tickRead: "Read email",
		tickUse: "Read and send email",
		tickApprove: "Say yes to emails",
		tickManage: "Manage",
		said: (words: string) => words,

		notConnected: "Not connected",
		connectTitle: "Give your agent its own email address",
		connectMake: "Make a mailbox at AgentMailbox",
		connectFind: "Get two keys on your credentials page",
		connectWhere:
			"Under your mailbox, type a name such as Pi Roam and press Create agent. The secret is shown only once.",
		connectPaste: "Paste them here. Roam keeps them, and no agent sees them.",
		clientId: "Client ID",
		clientSecret: "Client secret",
		connect: "Connect",
		connectOthers: "Nobody has connected this mailbox yet. Somebody who manages it can.",

		look: "Look now",
		settings: "Settings",
		agentsAsk: "Ask an agent here to write an email. It goes out once somebody has said yes.",
		agentsSend: "Ask an agent here to write an email. It goes out at once.",
		agentsStart: (count: number) => `Emails from ${sendersCounted(count)} start an agent.`,
		copyAddress: "Copy the address",
		empty: "No emails yet.",
		newest: (count: number) => `These are the newest ${count}. Your agent can read older ones.`,
		unread: "Unread",
		noSubject: "No subject",
		noSender: "Unknown sender",
		when: (at: number) => formatTime(at, WHEN),
		back: "All emails",
		opening: "Opening…",
		unproven: "Nobody vouches for this sender. The address may be made up.",
		cut: "This email goes on. Only the beginning is shown.",
		noText: "This email has no text.",

		from: "From",
		to: "To",
		cc: "Cc",
		subject: "Subject",
		received: "Received",
		files: "Files",

		sending: "Sending",
		asks: "Ask before each email",
		asksHelp: "An email waits until somebody has read it and said yes.",
		asksOff: "Agents here can email anyone, at once. Nobody reads it first.",
		stopAskingTitle: "Let agents send without asking?",
		stopAsking: "Don't ask",
		incoming: "New emails",
		starts: "Start an agent",
		startsHelp: "An agent reads each new email from the senders you name and does what you say.",
		startsOff: "Off",
		startsOn: (count: number) => sendersCounted(count),
		senders: "Senders",
		sendersHelp:
			"One address on each line, or @example.com for everybody there. An email counts only when the sender's domain vouches for it.",
		sendersWrong: (lines: string) => `Not an email address: ${lines}`,
		task: "What the agent does",
		taskHelp: "Write it as you would to a colleague.",
		save: "Save",
		switchOff: "Switch off",
		connection: "Connection",
		newKeys: "Use new keys",
		disconnect: "Disconnect",
		disconnectTitle: "Disconnect this mailbox?",
		disconnectHelp: "Roam forgets its keys and these settings. The emails stay at AgentMailbox.",
		cancel: "Cancel",

		approvalTitle: "Send this email?",
		send: "Send",
		dontSend: "Don't send",
		why: "Tell the agent why, if you like",
		readAll: "Read all of it",
		answerFailed: "That didn't work. Try again.",
	},
});
