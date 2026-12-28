// AgentMailbox over HTTP. Its answers are read here and nowhere else.

import { type EpochMs, epochOf, type JsonValue } from "@earendil-works/pi-roam/v1";
import type { Email, Headline, Keys, Mail } from "./contract.ts";
import { plainText } from "./plain-text.ts";
import manifest from "./plugin.json" with { type: "json" };
import { visible } from "./visible.ts";

export type Site = { readonly api: string; readonly token: string };

export const LIVE: Site = {
	api: "https://api.agentmailbox.to",
	token: "https://auth.agentmailbox.to/oauth2/token",
};

/**
 * Why AgentMailbox didn't do what was asked. `keys`: it doesn't take them. `limit`: too many for now. `refused`: it
 * said no. `away`: no answer, or one that doesn't say what happened.
 */
export type Problem = "keys" | "limit" | "refused" | "away";

export class MailboxError extends Error {
	readonly problem: Problem;
	constructor(problem: Problem, words: string) {
		super(words);
		this.problem = problem;
	}
}

/** A mailbox: what AgentMailbox calls it, and its address. */
export type Box = { readonly uuid: string; readonly address: string };

/** A received email in a list, with the conversation it belongs to. */
export type Received = { readonly headline: Headline; readonly thread: string };

export const PAGE = 50;

/** The longest text of a received email that is shown. */
export const TEXT_MAX = 100_000;

const CALL_MS = 30_000;

/** A token is replaced this long before it ends. */
const EARLY_MS = 5 * 60_000;

/** How long a token is taken to last when its answer doesn't say. */
const LASTS_MS = 60 * 60_000;

const AGENT = `agentmailbox-pi-roam/${manifest.version}`;

/** What AgentMailbox answers while it is taking in the same email. */
const TAKING_IN = ["ENQUEUE_PENDING", "CONCURRENT_SEND_IN_PROGRESS"];

type Fields = { readonly [name: string]: JsonValue | undefined };

type Asked = { readonly method: string; readonly headers: Record<string, string>; readonly body?: string };

export class AgentMailbox {
	readonly #keys: Keys;
	readonly #site: Site;
	#token: { readonly value: string; readonly until: number } | undefined;

	constructor(keys: Keys, site: Site) {
		this.#keys = keys;
		this.#site = site;
	}

	/** The mailboxes these keys open. */
	async mailboxes(): Promise<Box[]> {
		const { mailboxes } = await this.#call("/mailboxes?limit=50");
		return listOf(mailboxes).flatMap((each) => {
			const address = plainAddress(textOf(each.email_address));
			return address === "" ? [] : [{ uuid: textOf(each.id), address }];
		});
	}

	/** The emails mailbox `uuid` received, the newest first. */
	async received({
		uuid,
		page,
		unread,
	}: {
		readonly uuid: string;
		readonly page: number;
		readonly unread: boolean;
	}): Promise<Received[]> {
		// Keys made for a whole account need the mailbox named, also when it is the only one.
		const asked = new URLSearchParams({ mailbox_id: uuid, limit: String(PAGE), offset: String((page - 1) * PAGE) });
		if (unread) asked.set("is_read", "false");
		const { messages } = await this.#call(`/mailboxes/messages?${asked}`);
		return listOf(messages).flatMap((each) => {
			const headline = headlineOf(each);
			return headline.id === "" ? [] : [{ headline, thread: textOf(each.thread_id) || headline.id }];
		});
	}

	/** One received email. AgentMailbox marks it as read if these keys may do that. */
	async email(id: string): Promise<Email> {
		const each = await this.#call(`/mailboxes/messages/${encodeURIComponent(id)}`);
		const attachments = listOf(each.attachments);
		const whole = textOf(each.body_text).trim() || plainText(textOf(each.body_html));
		return {
			...headlineOf(each),
			files: attachments.length,
			to: textsOf(each.to ?? each.to_addresses),
			cc: textsOf(each.cc ?? each.cc_addresses),
			text: visible(whole.slice(0, TEXT_MAX)),
			cut: whole.length > TEXT_MAX,
			attachments: attachments.map((file) => ({
				name: visible(textOf(file.filename)),
				type: textOf(file.content_type),
				size: numberOf(file.size ?? file.size_bytes),
			})),
		};
	}

	/**
	 * Hands `mail` over to be sent, and answers what AgentMailbox says about it beyond that it has it. The same `key`
	 * within a day is the same email: AgentMailbox sends it once.
	 */
	async send({ from, to, cc, subject, text, answers }: Mail, key: string): Promise<string> {
		const taken = await this.#call("/send", {
			from,
			to,
			cc,
			subject,
			body_text: text,
			idempotency_key: key,
			// The person who said yes read this text and no other, so nothing is added below it.
			...(answers === null ? {} : { in_reply_to: answers, quote_reply: false }),
		});
		return noteOf(taken);
	}

	/** What AgentMailbox says about the email it was handed under `key`; `undefined`: it never had it. */
	async sentUnder(key: string, from: string): Promise<string | undefined> {
		const found = await this.#call(`/send/status?${new URLSearchParams({ idempotency_key: key, from })}`);
		if (found.found !== true) return undefined;
		// Said of an email that didn't go and of one AgentMailbox lost sight of alike.
		if (found.status === "failed") throw new MailboxError("away", NO_ANSWER);
		return noteOf(found);
	}

	async #call(path: string, body?: JsonValue): Promise<Fields> {
		const ask = async () =>
			asking(`${this.#site.api}/api/v1/system${path}`, {
				method: body === undefined ? "GET" : "POST",
				headers: {
					authorization: `Bearer ${await this.#bearer()}`,
					...(body === undefined ? {} : { "content-type": "application/json" }),
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			});
		let answer = await ask();
		if (answer.status === 401) {
			this.#token = undefined;
			answer = await ask();
		}
		if (answer.ok) return answer.fields;
		if (answer.status === 401) throw new MailboxError("keys", KEYS_REFUSED);
		if (answer.status >= 500 || TAKING_IN.includes(textOf(answer.fields.code)))
			throw new MailboxError("away", NO_ANSWER);
		const { message, error, hint } = answer.fields;
		const words = sentences(textOf(message) || error, hint) || `AgentMailbox answered ${answer.status}.`;
		throw new MailboxError(answer.status === 429 ? "limit" : "refused", words);
	}

	async #bearer(): Promise<string> {
		if (this.#token !== undefined && this.#token.until - EARLY_MS > Date.now()) return this.#token.value;
		const { clientId, clientSecret } = this.#keys;
		const answer = await asking(this.#site.token, {
			method: "POST",
			headers: {
				authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
				"content-type": "application/x-www-form-urlencoded",
			},
			// Without `scope` AgentMailbox gives all these keys may do. It has two sets of names for that, one for a mailbox's
			// own keys and one for a named agent's, and refuses keys that lack a name asked for.
			body: "grant_type=client_credentials",
		});
		const value = textOf(answer.fields.access_token);
		if (answer.status === 400 || answer.status === 401) throw new MailboxError("keys", KEYS_REFUSED);
		if (!answer.ok || value === "") throw new MailboxError("away", NO_ANSWER);
		this.#token = { value, until: Date.now() + (numberOf(answer.fields.expires_in) * 1000 || LASTS_MS) };
		return value;
	}
}

const NO_ANSWER = "AgentMailbox didn't answer.";
const KEYS_REFUSED = "AgentMailbox doesn't accept these keys.";

async function asking(url: string, { headers, ...asked }: Asked) {
	try {
		const answer = await fetch(url, {
			...asked,
			headers: { accept: "application/json", "user-agent": AGENT, ...headers },
			redirect: "error",
			signal: AbortSignal.timeout(CALL_MS),
		});
		const text = await answer.text();
		// A yes that isn't JSON comes from something on the way to AgentMailbox, and says nothing.
		return { ok: answer.ok, status: answer.status, fields: fieldsOf(answer.ok ? JSON.parse(text) : parsed(text)) };
	} catch {
		throw new MailboxError("away", NO_ANSWER);
	}
}

function parsed(text: string): JsonValue {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

/** The published description names some fields otherwise than the API answers them; both are read. */
function headlineOf(each: Fields): Headline {
	const files = numberOf(each.attachment_count);
	return {
		id: textOf(each.id),
		from: plainAddress(textOf(each.from ?? each.from_address)),
		subject: visible(textOf(each.subject)),
		at: timeOf(textOf(each.received_at ?? each.timestamp)),
		unread: each.is_read !== true,
		files: files === 0 && each.has_attachments === true ? 1 : files,
		proven: textOf(each.dmarc ?? fieldsOf(each.auth_verdicts).dmarc).toUpperCase() === "PASS",
		held: each.held_for_limit === true,
	};
}

/** What AgentMailbox adds to "I have it": it waits for tomorrow, or left somebody out. Throws when it doesn't say so. */
function noteOf(taken: Fields): string {
	const status = textOf(taken.status);
	// With this code AgentMailbox lost sight of the email: it may have gone.
	if (status === "" || status === "pending" || taken.error_code === "UNCONFIRMED_SES_DISPATCH")
		throw new MailboxError("away", NO_ANSWER);
	if (status === "failed")
		throw new MailboxError("refused", textOf(taken.error_message) || "AgentMailbox could not send this email.");
	return sentences(taken.message, taken.whitelist_notice, taken.suppression_notice);
}

function sentences(...said: readonly (JsonValue | undefined)[]): string {
	return said
		.map(textOf)
		.filter((each) => each !== "")
		.map((each) => (/[.!?]$/.test(each) ? each : `${each}.`))
		.join(" ")
		.slice(0, 1000);
}

/** The address in `from`, in lower case; "" when there isn't exactly one. */
export function plainAddress(from: string): string {
	const address = (/<([^<>]*)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();
	return /^[!-~]+$/.test(address) && /^[^<>@",;]+@[^<>@",;]+\.[^<>@",;]+$/.test(address) ? address : "";
}

function timeOf(text: string): EpochMs {
	const at = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}Z`);
	return epochOf(Number.isNaN(at) ? 0 : at);
}

function fieldsOf(value: JsonValue | undefined): Fields {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

function listOf(value: JsonValue | undefined): Fields[] {
	return Array.isArray(value) ? value.map(fieldsOf) : [];
}

function textsOf(value: JsonValue | undefined): string[] {
	return Array.isArray(value) ? value.map(textOf).filter((each) => each !== "") : [];
}

function textOf(value: JsonValue | undefined): string {
	return typeof value === "string" ? value : "";
}

function numberOf(value: JsonValue | undefined): number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}
