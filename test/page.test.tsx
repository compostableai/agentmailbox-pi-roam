// What a person sees and what their hands do: the real page code in a stand-in page, with the mailbox's server played.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	epochOf,
	invalid,
	type RequestId,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
	type PageStandIns,
	pageStandIns,
	type StandInValue,
	standIn,
	standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, type RequestFormProps, usePageView } from "@earendil-works/pi-roam/v1/web";
import { waitFor, within } from "@testing-library/dom";
import { type Email, type Headline, MailboxKind, MailboxView, type SendApproval, type Starts } from "../contract.ts";
import { messages } from "../messages.ts";
import { SendForm } from "../send-form.tsx";
import web from "../web.tsx";
import { OWN } from "./stand-in.ts";

const pi = ids.workspace("pi");
const mailbox = ids.thing("mailbox", MailboxKind);
const EMAILS = `/w/${pi}/t/${mailbox}?view=${MailboxView}`;
const SETTINGS = `/w/${pi}/t/${mailbox}/settings`;

type Shown = {
	readonly address: string | null;
	readonly trouble: string | null;
	readonly inbox: Headline[];
	readonly asks: boolean;
	readonly starts: Starts | null;
};

const INVOICE: Email = {
	id: "invoice",
	from: "billing@example.org",
	subject: "Your invoice",
	at: epochOf(Date.UTC(2026, 11, 24, 9)),
	unread: true,
	files: 1,
	proven: false,
	held: false,
	to: [OWN],
	cc: [],
	text: "Pay at https://portal.example.org today.",
	cut: false,
	attachments: [{ name: "invoice.pdf", type: "application/pdf", size: 1200 }],
};

let page: PageStandIns;
let shown: StandInValue<Shown>;
/** What the server answers when an email is opened. */
let open: () => Promise<Email>;

function Page() {
	return <PageView current page={usePageView()} />;
}

async function show(address: string, first: Partial<Shown> = {}, ticks = ["manage"]) {
	shown = standInValue<Shown>({ address: OWN, trouble: null, inbox: [INVOICE], asks: true, starts: null, ...first });
	open = async () => INVOICE;
	const set = async (next: Partial<Shown>) => {
		shown.set({ ...shown.value, ...next });
		return null;
	};
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Pi",
				things: [{ thing: mailbox, kind: MailboxKind.name, name: "Mailbox", ticks }],
			},
			serve: [
				standIn(MailboxKind, ({ self }) => {
					const now = shown.watch(self);
					return {
						address: () => self.derive([now], ([{ address }]) => address),
						trouble: () => self.derive([now], ([{ trouble }]) => trouble),
						inbox: () => self.derive([now], ([{ inbox }]) => inbox),
						asks: () => self.derive([now], ([{ asks }]) => asks),
						starts: () => self.derive([now], ([{ starts }]) => starts),
						look: () => set({}),
						open: () => open(),
						page: async () => [],
						draft: () => Promise.reject(invalid("args", "no agent here")),
						send: () => Promise.reject(invalid("args", "no agent here")),
						connect: ({ clientId, clientSecret }) => {
							if (clientId === "id" && clientSecret === "secret") return set({ address: OWN });
							const words = "AgentMailbox doesn't accept these keys.";
							throw invalid("args", words, { message: messages.message("said", words) });
						},
						disconnect: () => set({ address: null }),
						setAsks: set,
						setStarts: set,
					};
				}),
			],
			kinds: [MailboxKind],
			builtIns: ["things", "preferences", "chrome"],
			facets: [{ name: "agentmailbox", facet: web }],
			address,
		},
		context,
	);
	// jsdom has no modal dialogs.
	Object.assign(HTMLDialogElement.prototype, {
		showModal(this: HTMLDialogElement) {
			this.open = true;
		},
		close(this: HTMLDialogElement) {
			this.open = false;
			this.dispatchEvent(new Event("close"));
		},
	});
}

afterEach(async () => {
	try {
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(context);
	}
});

const button = (name: string | RegExp) => page.screen.getByRole("button", { name });
const isGone = (name: string) => page.screen.queryByRole("button", { name }) === null;

describe("the question before an email goes", () => {
	type Asked = Static<typeof SendApproval.input>;
	const said: unknown[] = [];
	beforeEach(async () => {
		said.length = 0;
		await show(EMAILS);
	});

	async function ask(text: string, form: Partial<RequestFormProps<Asked, Asked>> = {}): Promise<Asked> {
		const mail = { from: OWN, to: ["bo@example.com"], cc: ["cy@example.com"], subject: "Lunch", text, answers: null };
		const input = { draft: "draft", mail };
		page.render(
			<SendForm
				answer={async (answer) => void said.push({ answer })}
				asker="Agent"
				canAnswer
				compact={false}
				decline={async (why) => void said.push({ why })}
				draft={undefined}
				failed={false}
				input={input}
				mine={undefined}
				openSheet={() => void said.push("the sheet")}
				pending={false}
				place="Pi"
				progress={{ answered: 0, declined: 0, of: 1 }}
				refreshing={false}
				request={"request" as RequestId}
				setDraft={() => {}}
				status="open"
				why=""
				workspace={pi}
				{...form}
			/>,
		);
		await page.screen.findByText("Lunch");
		return input;
	}

	it("shows who gets it and every word, and a yes is a yes to exactly that", async () => {
		const input = await ask("One o'clock?\n\nAda", { compact: true });
		for (const words of [OWN, "bo@example.com", "cy@example.com", "Lunch"]) page.screen.getByText(words);
		page.screen.getByText(/One o'clock\?\s+Ada/);
		await page.user.click(button("Send"));
		assert.deepEqual(said, [{ answer: input }]);
	});

	it("takes no yes beside a text it doesn't show whole", async () => {
		await ask(`${"A line.\n".repeat(30)}The end.`, { compact: true });
		assert.ok(page.screen.queryByText(/The end\./) === null, "the end is cut");
		assert.ok(isGone("Send"));
		await page.user.click(button("Read all of it"));
		assert.deepEqual(said, ["the sheet"]);

		await ask(`${"A line.\n".repeat(30)}The end.`);
		await page.screen.findByText(/The end\./);
		button("Send");
	});

	it("takes a no with or without words for the agent", async () => {
		await ask("One o'clock?");
		await page.user.click(button("Don't send"));
		await page.user.click(button("Don't send"));
		await page.user.type(page.screen.getByLabelText(/Tell the agent why/), " Two is better. ");
		await page.user.click(button("Don't send"));
		assert.deepEqual(said, [{ why: undefined }, { why: "Two is better." }]);
	});

	it("shows whoever may not answer the email alone", async () => {
		await ask("One o'clock?", { canAnswer: false });
		page.screen.getByText("One o'clock?");
		assert.ok(isGone("Send") && isGone("Don't send"));
	});
});

describe("connecting", () => {
	it("takes the two keys, says when they are wrong, and shows the mailbox once they are right", async () => {
		await show(EMAILS, { address: null });
		page.render(<Page />);
		const secret = await page.screen.findByLabelText("Client secret");
		assert.equal(secret.getAttribute("type"), "password");
		await page.user.type(page.screen.getByLabelText("Client ID"), " id ");
		await page.user.type(secret, "wrong");
		await page.user.click(button("Connect"));
		await page.screen.findByText("AgentMailbox doesn't accept these keys.");
		await page.user.clear(secret);
		await page.user.type(secret, "secret{Enter}");
		await page.screen.findByRole("heading", { name: OWN });
	});

	it("is for people who manage the mailbox", async () => {
		await show(EMAILS, { address: null }, ["approve"]);
		page.render(<Page />);
		await page.screen.findByText(/Somebody who manages it can/);
		assert.ok(page.screen.queryByLabelText("Client secret") === null);
	});
});

describe("the emails", () => {
	it("open as text, with a warning when nobody vouches for the sender", async () => {
		await show(EMAILS);
		page.render(<Page />);
		await page.user.click(await page.screen.findByRole("button", { name: /Your invoice.*Unread/ }));
		await page.screen.findByText(/Nobody vouches for this sender/);
		const text = page.screen.getByText(INVOICE.text);
		assert.equal(text.querySelectorAll("a, img").length, 0);
		page.screen.getByText("invoice.pdf");
		assert.ok(page.screen.queryByText("Opening…") === null);
		await page.user.click(button("All emails"));
		await page.screen.findByRole("heading", { name: OWN });
		button("Look now");
	});

	it("say that they are opening, and why when they don't", async () => {
		await show(EMAILS);
		const answer = Promise.withResolvers<Email>();
		open = () => answer.promise;
		page.render(<Page />);
		await page.user.click(await page.screen.findByRole("button", { name: /Your invoice/ }));
		await page.screen.findByText("Opening…");
		const words = "AgentMailbox didn't answer.";
		answer.reject(invalid("args", words, { message: messages.message("said", words) }));
		await page.screen.findByText(words);
		assert.ok(page.screen.queryByText("Opening…") === null);
	});

	it("show to people who may only read them, without a way to look at once", async () => {
		await show(EMAILS, {}, ["read"]);
		page.render(<Page />);
		await page.screen.findByRole("button", { name: /Your invoice/ });
		assert.ok(isGone("Look now"));
	});
});

describe("the settings", () => {
	it("ask once more before agents may send without a yes", async () => {
		await show(SETTINGS);
		page.render(<Page />);
		const asks = await page.screen.findByRole("switch", { name: /Ask before each email/ });
		await page.user.click(asks);
		const sheet = within(await page.screen.findByRole("dialog"));
		sheet.getByText("Agents here can email anyone, at once. Nobody reads it first.");
		assert.equal(shown.value.asks, true);
		await page.user.click(sheet.getByRole("button", { name: "Don't ask" }));
		await waitFor(() => assert.equal(shown.value.asks, false));
		await page.user.click(asks);
		await waitFor(() => assert.equal(shown.value.asks, true));
	});

	it("take whose emails start an agent, and no line that is no address", async () => {
		await show(SETTINGS);
		page.render(<Page />);
		await page.user.click(await page.screen.findByRole("button", { name: /Start an agent/ }));
		const sheet = within(await page.screen.findByRole("dialog"));
		const senders = sheet.getByLabelText("Senders");
		await page.user.type(sheet.getByLabelText("What the agent does"), "Answer in one line.");
		await page.user.type(senders, "Bo@example.com{Enter}nobody");
		sheet.getByText("Not an email address: nobody");
		assert.ok(sheet.getByRole("button", { name: "Save" }).hasAttribute("disabled"));
		await page.user.clear(senders);
		await page.user.type(senders, "Bo@example.com{Enter}{Enter} @example.org ");
		await page.user.click(sheet.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			assert.deepEqual(shown.value.starts, {
				from: ["bo@example.com", "@example.org"],
				task: "Answer in one line.",
			}),
		);
	});

	it("change nothing for people who don't manage the mailbox", async () => {
		await show(SETTINGS, {}, ["approve"]);
		page.render(<Page />);
		await page.screen.findByText("Ask before each email");
		for (const name of ["Use new keys", "Disconnect"]) assert.ok(isGone(name), name);
		assert.ok(page.screen.queryByRole("button", { name: /Start an agent/ }) === null);
	});
});
