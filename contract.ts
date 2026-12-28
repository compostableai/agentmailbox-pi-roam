import {
	admin,
	arr,
	bool,
	EpochMs,
	editor,
	type IdOf,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	participant,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { mailPlugin } from "./plugin.ts";

/** What AgentMailbox takes as an address. Plain letters only: none that looks like another can stand in it. */
const ADDRESS = "^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$";
export const Address = str({ min: 3, max: 320, pattern: ADDRESS });

export function isAddress(text: string): boolean {
	return text.length <= 320 && new RegExp(ADDRESS).test(text);
}

/** What AgentMailbox gives a mailbox's owner to open it with. */
export const Keys = obj({ clientId: str({ min: 1, max: 500 }), clientSecret: str({ min: 1, max: 2000 }) });
export type Keys = Static<typeof Keys>;

export const EmailId = str({ min: 1, max: 100 });
export const DraftId = str({ min: 1, max: 100 });

const headline = {
	id: EmailId,
	/** The sender's address, or "" when the email names none that can be read. */
	from: str(),
	subject: str(),
	at: EpochMs,
	unread: bool(),
	files: int(),
	/** The sender's domain vouches for the address in `from` (DMARC). Without it anyone may have written it. */
	proven: bool(),
	/** It came in over the account's daily limit, and AgentMailbox doesn't show its text yet. */
	held: bool(),
};

/** A received email as a list shows it. */
export const Headline = obj(headline);
export type Headline = Static<typeof Headline>;

/** A received email as text. */
export const Email = obj({
	...headline,
	to: arr(str()),
	cc: arr(str()),
	text: str(),
	/** The text was longer than what is shown. */
	cut: bool(),
	attachments: arr(obj({ name: str(), type: str(), size: int() })),
});
export type Email = Static<typeof Email>;

/** The whole text of an email to go out: short enough that a person can read it before they say yes. */
export const WholeText = str({ min: 1, max: 20_000 });

export const NewMail = obj({
	to: arr(Address, { min: 1, max: 20 }),
	cc: opt(arr(Address, { max: 20 })),
	subject: str({ min: 1, max: 300 }),
	text: WholeText,
});

export const Reply = obj({ answers: EmailId, text: WholeText });

/** An email to go out, whole: what a person reads before they say yes is what is sent. */
export const Mail = obj({
	from: Address,
	to: arr(Address),
	cc: arr(Address),
	subject: str({ max: 400 }),
	text: WholeText,
	/** The email it answers, or `null` for a new one. */
	answers: union([EmailId, nul()]),
});
export type Mail = Static<typeof Mail>;

export const Draft = obj({ draft: DraftId, mail: Mail, asks: bool() });
export type Draft = Static<typeof Draft>;

/** What became of a draft. `sent`: AgentMailbox has it. `refused`: it didn't go. `unclear`: nobody knows, it may have. */
export const Outcome = obj({ outcome: oneOf("sent", "declined", "refused", "unclear"), note: str() });
export type Outcome = Static<typeof Outcome>;

/** Whose emails start an agent, and what it is told to do with them. */
export const Starts = obj({
	/** Addresses, or whole domains written `@example.com`. */
	from: arr(str({ min: 3, max: 320 }), { min: 1, max: 100 }),
	task: str({ min: 1, max: 4000 }),
});
export type Starts = Static<typeof Starts>;

/** An AgentMailbox mailbox: its address, what came in, and what its agents may do with it. */
export const MailboxKind = mailPlugin.thing("mailbox", {
	version: 1,
	make: { atLeast: admin },
	state: {
		/** `null` until someone connects it. */
		address: union([Address, nul()]),
		/** What went wrong at the last look for new email, in words; `null`: nothing. */
		trouble: union([str(), nul()]),
		inbox: arr(Headline),
		/** A person says yes to each email before it goes. */
		asks: bool(),
		starts: union([Starts, nul()]),
	},
	methods: {
		/** Looks for new email now, not at the next minute. */
		look: method(),
		open: method(obj({ email: EmailId }), Email),
		/** Received emails, the newest first, 50 to a page. */
		page: method(obj({ page: int({ min: 1, max: 200 }), unread: bool() }), arr(Headline)),
		/** Keeps an email to go out. One `call` of an agent keeps one email, however often it runs. */
		draft: method(obj({ call: int({ min: 0 }), mail: union([NewMail, Reply]) }), Draft),
		/** Sends a draft once a person said yes in `request`, or at once when the mailbox doesn't ask. */
		send: method(obj({ draft: DraftId, request: opt(str({ min: 1, max: 200 })) }), Outcome),
		connect: method(Keys),
		disconnect: method(),
		setAsks: method(obj({ asks: bool() })),
		setStarts: method(obj({ starts: union([Starts, nul()]) })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["address", "trouble", "inbox", "asks", "starts", "open", "page"],
			atLeast: viewer,
		},
		use: {
			label: messages.message("tickUse"),
			for: "agents",
			gives: ["read", "draft", "send"],
			atLeast: participant,
		},
		/** Its holder's yes counts: the server checks it when a draft goes out. */
		approve: { label: messages.message("tickApprove"), for: "people", gives: ["read", "look"], atLeast: editor },
		manage: {
			label: messages.message("tickManage"),
			for: "people",
			gives: ["approve", "connect", "disconnect", "setAsks", "setStarts"],
			atLeast: admin,
		},
	},
	input: obj({}),
});

export const MailboxView = mailPlugin.view("emails");

export type MailboxId = IdOf<typeof MailboxKind>;
export const MailboxId = str<MailboxId>();

const Asked = obj({ draft: DraftId, mail: Mail });

/** Send this email? A yes holds the email as the person saw it, and only that goes out. No is a decline. */
export const SendApproval = mailPlugin.request("send", {
	version: 1,
	input: Asked,
	answer: Asked,
	answeredBy: { atLeast: editor },
	raisedBy: "agents",
	workerRaise: true,
	notice: false,
	title: messages.message("approvalTitle"),
	describe: ({ mail }) => {
		const [first, ...others] = [...mail.to, ...mail.cc];
		return `Send an email to ${first}${others.length === 0 ? "" : ` and ${others.length} more`}: ${mail.subject}`;
	},
	waiting: "Waiting for a yes",
});
