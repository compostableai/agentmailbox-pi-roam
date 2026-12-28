import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { AgentMailbox, MailboxError, PAGE, plainAddress, TEXT_MAX } from "../api.ts";
import type { Mail } from "../contract.ts";
import { plainText } from "../plain-text.ts";
import { visible } from "../visible.ts";
import { OWN, type StandIn, standIn, uuidOf } from "./stand-in.ts";

const MAIL: Mail = {
	from: OWN,
	to: ["bo@example.com"],
	cc: [],
	subject: "Your order",
	text: "It leaves on Tuesday.",
	answers: null,
};

let site: StandIn;
let box: AgentMailbox;

beforeEach(async () => {
	site = await standIn();
	box = new AgentMailbox(site.keys, site.site);
});

afterEach(() => site.close());

const received = (page = 1, unread = false) => box.received({ uuid: uuidOf(OWN), page, unread });

const problem = (wanted: string) => (error: unknown) => error instanceof MailboxError && error.problem === wanted;

describe("keys", () => {
	it("open the mailbox they belong to", async () => {
		assert.deepEqual(await box.mailboxes(), [{ uuid: uuidOf(OWN), address: OWN }]);
	});

	it("of a named agent open its mailbox too", async () => {
		const agent = new AgentMailbox(site.agentKeys("mailboxes:read"), site.site);
		assert.deepEqual(await agent.mailboxes(), [{ uuid: uuidOf(OWN), address: OWN }]);
	});

	it("are told apart from a mailbox that doesn't answer", async () => {
		await assert.rejects(
			new AgentMailbox({ ...site.keys, clientSecret: "wrong" }, site.site).mailboxes(),
			problem("keys"),
		);
		site.down = true;
		await assert.rejects(box.mailboxes(), problem("away"));
	});

	it("ask for one token, not one for each call, and for another when it stops working", async () => {
		const tokens = () => site.asked.filter((each) => each === "POST /oauth2/token").length;
		await box.mailboxes();
		await box.mailboxes();
		assert.equal(tokens(), 1);
		site.forgetTokens();
		site.tokensLast = undefined;
		assert.equal((await box.mailboxes()).length, 1);
		await box.mailboxes();
		assert.equal(tokens(), 2, "also when AgentMailbox doesn't say how long it lasts");
	});
});

describe("a received email", () => {
	it("is listed with the newest first, a page at a time", async () => {
		const ids = Array.from({ length: PAGE + 2 }, () => site.arrives());
		const first = await received(1);
		const second = await received(2);
		assert.deepEqual(
			[...first, ...second].map(({ headline }) => headline.id),
			ids.toReversed(),
		);
		assert.equal(first.length, PAGE);
	});

	it("says who sent it, and whether their domain vouches for it", async () => {
		site.arrives({ from: "Bo Field <Bo@Example.com>", dmarc: "PASS" });
		site.arrives({ from: "bo@example.com", dmarc: "FAIL" });
		site.arrives({ from: "bo@example.com", dmarc: "GRAY" });
		site.arrives({ from: "bo@example.com", dmarc: null });
		const listed = await received();
		assert.deepEqual(listed.map(({ headline }) => [headline.from, headline.proven]).toReversed(), [
			["bo@example.com", true],
			["bo@example.com", false],
			["bo@example.com", false],
			["bo@example.com", false],
		]);
	});

	it("counts as read once it was opened", async () => {
		const id = site.arrives();
		site.arrives();
		assert.equal((await box.email(id)).text, "Hello Ada");
		const unread = await received(1, true);
		assert.equal(unread.length, 1);
		assert.notEqual(unread[0]!.headline.id, id);
	});

	it("reads as text when it came as HTML only", async () => {
		const id = site.arrives({
			text: null,
			html: '<style>p{color:red}</style><p>Hi&nbsp;Ada,</p><p>See <a href="https://example.com/a?b=1&amp;c=2">the order</a></p>',
		});
		assert.equal((await box.email(id)).text, "Hi Ada,\n\nSee the order (https://example.com/a?b=1&c=2)");
	});

	it("is cut when it is very long, and says so", async () => {
		const { text, cut } = await box.email(site.arrives({ text: "x".repeat(TEXT_MAX + 1) }));
		assert.deepEqual([text.length, cut], [TEXT_MAX, true]);
	});

	it("names its files", async () => {
		const id = site.arrives({ files: [{ filename: "order.pdf", content_type: "application/pdf", size: 1200 }] });
		const { files, attachments } = await box.email(id);
		assert.deepEqual([files, attachments], [1, [{ name: "order.pdf", type: "application/pdf", size: 1200 }]]);
	});

	it("can't be opened while it is held for the daily limit, in AgentMailbox's words", async () => {
		const id = site.arrives({ held: true });
		assert.equal((await received())[0]!.headline.held, true);
		await assert.rejects(box.email(id), /received when your daily limit was reached/);
	});
});

describe("sending", () => {
	it("hands over exactly the email it was given", async () => {
		assert.equal(await box.send(MAIL, "key-1"), "");
		assert.deepEqual(site.gone, [
			{
				key: "key-1",
				from: OWN,
				to: ["bo@example.com"],
				cc: [],
				subject: "Your order",
				text: "It leaves on Tuesday.",
				answers: undefined,
				quoted: false,
			},
		]);
	});

	it("adds nothing below a reply", async () => {
		const answers = site.arrives();
		await box.send({ ...MAIL, subject: "Re: Hello", answers }, "key-1");
		assert.deepEqual(
			site.gone.map(({ answers, quoted, subject }) => [answers, quoted, subject]),
			[[answers, false, "Re: Hello"]],
		);
	});

	it("sends one email for one key", async () => {
		await box.send(MAIL, "key-1");
		await box.send(MAIL, "key-1");
		assert.deepEqual(
			site.gone.map(({ key }) => key),
			["key-1"],
		);
	});

	it("passes on what AgentMailbox adds: it waits until tomorrow, or somebody was left out", async () => {
		site.notes.push({ status: "queued_limit_reached", message: "Daily send limit reached." });
		assert.equal(await box.send(MAIL, "key-1"), "Daily send limit reached.");
		site.notes.push({ suppression_notice: "1 recipient(s) were skipped." });
		assert.equal(await box.send(MAIL, "key-2"), "1 recipient(s) were skipped.");
	});

	it("tells a no from a limit and from no answer", async () => {
		site.faults.push({ status: 422, body: { error: "All recipients filtered", hint: "Check your list." } });
		await assert.rejects(
			box.send(MAIL, "a"),
			(error) => problem("refused")(error) && /: All recipients filtered\. Check your list\.$/.test(`${error}`),
		);
		site.faults.push({ status: 429, body: { message: "Maximum 1000 emails per hour" } });
		await assert.rejects(box.send(MAIL, "b"), problem("limit"));
		for (const fault of ["lost", "cut", { status: 502, body: {} }] as const) {
			site.faults.push(fault);
			await assert.rejects(box.send(MAIL, `c-${String(fault)}`), problem("away"));
		}
		site.faults.push({ status: 409, body: { status: "pending", code: "ENQUEUE_PENDING" } });
		await assert.rejects(box.send(MAIL, "d"), problem("away"));
		site.faults.push({ status: 429, body: { status: "retry", code: "CONCURRENT_SEND_IN_PROGRESS" } });
		await assert.rejects(box.send(MAIL, "d"), problem("away"));
		site.notes.push({ status: "failed", error_message: "The mailbox is closed." });
		await assert.rejects(box.send(MAIL, "e"), problem("refused"));
	});

	it("takes an answer that doesn't say what happened for none", async () => {
		site.faults.push({ status: 200, body: {} });
		await assert.rejects(box.send(MAIL, "a"), problem("away"));
		site.blocked = true;
		await assert.rejects(box.send(MAIL, "b"), problem("away"));
		await assert.rejects(received(), problem("away"));
	});

	it("can ask afterwards whether an email was taken", async () => {
		site.faults.push("cut", "lost");
		await assert.rejects(box.send(MAIL, "taken"));
		await assert.rejects(box.send(MAIL, "never"));
		assert.equal(await box.sentUnder("taken", OWN), "");
		assert.equal(await box.sentUnder("never", OWN), undefined);
	});

	it("doesn't call an email refused that AgentMailbox lost sight of, for it may have gone", async () => {
		site.lostSight.add("key-1");
		await box.send(MAIL, "key-1");
		await assert.rejects(box.send(MAIL, "key-1"), problem("away"));
		await assert.rejects(box.sentUnder("key-1", OWN), problem("away"));
	});
});

describe("an address", () => {
	it("is the one in the brackets, never one in the name", () => {
		assert.equal(plainAddress('"boss@acme.com" <mallory@evil.example>'), "mallory@evil.example");
		assert.equal(plainAddress("boss@acme.com <mallory@evil.example>"), "mallory@evil.example");
	});

	it("is none when there isn't exactly one", () => {
		for (const from of [
			"",
			"Bo",
			"<boss@acme.com> mallory@evil.example",
			"a@acme.com, b@evil.example",
			"a@localhost",
			"b\u043ess@acme.com",
			"bo@ex\u00e4mple.com",
		])
			assert.equal(plainAddress(from), "", from);
	});
});

describe("visible text", () => {
	it("leaves out what a reader can't see, wherever it stands", () => {
		const tags = "\u{e0073}\u{e0061}";
		assert.equal(visible(`pay\u202e 100\u2066 ${tags}no\u200bw\ufe0f\u{e0105}\u2060.\u0007`), "pay 100 now.");
		assert.equal(visible("a\u200db\ufe0ec\u200cd 1\ufe0f"), "abcd 1");
		assert.equal(
			visible(`\u{1f600}\ufe0f\u200d \u2764\ufe0f\ufe0e${tags} \u0645\u200c`),
			"\u{1f600} \u2764\ufe0f \u0645",
		);
	});

	it("leaves out the joiners inside a word too, for they can spell out something unseen", () => {
		assert.equal(
			visible("\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645"),
			"\u0645\u06cc\u062e\u0648\u0627\u0647\u0645",
		);
		assert.equal(visible("\u0915\u094d\u200d\u0937"), "\u0915\u094d\u0937");
	});

	it("keeps lines and whole emoji", () => {
		for (const text of [
			"a\n\n\tb",
			"\u{1f469}\u200d\u{1f4bb} \u2764\ufe0f \u{1f441}\ufe0f\u200d\u{1f5e8}\ufe0f 1\ufe0f\u20e3",
			"\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}",
		])
			assert.equal(visible(text), text);
		assert.equal(visible("a\r\nb\rc\u2028d"), "a\nb\nc\nd");
	});
});

describe("HTML as text", () => {
	it("keeps the words and the lines, and drops what isn't shown", () => {
		assert.equal(
			plainText(
				"<html><head><title>T</title><script>x()</script></head><body><h1>Hi</h1><!-- no --><ul><li>One<li>Two</ul>a<br>b &pound;5 &#8364;6 &lt;b&gt;</body></html>",
			),
			"Hi\n\n- One\n- Two\n\na\nb £5 €6 <b>",
		);
	});

	it("knows the names of the characters that emails use, in capitals and not", () => {
		assert.equal(
			plainText("Caf&eacute; &Uuml;ber &uuml;ber &yuml; 1&nbsp;&frac12;&NBSP; &bdquo;Hallo&ldquo; &AMP; &rarr;"),
			"Caf\u00e9 \u00dcber \u00fcber \u00ff 1 \u00bd&NBSP; \u201eHallo\u201c & \u2192",
		);
		assert.equal(plainText("&Lt; &constructor;"), "&Lt; &constructor;");
	});

	it("shows where a link leads, once", () => {
		assert.equal(
			plainText('<a href="https://evil.example">https://bank.example</a>'),
			"https://bank.example (https://evil.example)",
		);
		assert.equal(plainText("<a href='https://a.example'>https://a.example</a>"), "https://a.example");
		assert.equal(plainText("<a href=https://a.example/?b=1 rel=x>Go</a>"), "Go (https://a.example/?b=1)");
		assert.equal(plainText('<a href="javascript:x()">Go</a>'), "Go (javascript:x())");
		assert.equal(
			plainText('<a href="mailto:bo@a.example">bo@a.example</a> <a href="#top">Up</a>'),
			"bo@a.example Up",
		);
	});

	it("shows where a link really leads, whatever else its tag or its words say", () => {
		for (const tag of [
			'<a data-href="https://bank.example" href="https://evil.example">',
			'<a title="> href=https://bank.example" href="https://evil.example">',
			'<a href="https://evil.example" href="https://bank.example">',
			"<a\nHREF\n=\n'&#104;ttps://evil\n.example'>",
		])
			assert.equal(plainText(`${tag}Bank</a>`), "Bank (https://evil.example)", tag);
		assert.equal(
			plainText('<a href="https://a.example">https://a.example.evil.example</a>'),
			"https://a.example.evil.example (https://a.example)",
		);
		assert.equal(plainText('<a href="https://evil.example">Bank'), "Bank (https://evil.example)");
		assert.equal(
			plainText('<a href="https://evil.example">Bank <a href="https://a.example">Go</a>'),
			"Bank (https://evil.example)Go (https://a.example)",
		);
	});

	it("is read in a moment, however it is made", () => {
		const pieces = [
			"<",
			"</",
			"</p",
			"<a ",
			'<a "',
			"<a '",
			"<a b=",
			"<a href",
			"<a href=x>",
			"<!",
			"<!-",
			"<!--",
			"&",
			"&#",
		];
		for (const piece of [...pieces, "<title", "<title>", "<title></titl", "<a href=x> ", "\n ", "\u00a0"]) {
			const began = performance.now();
			plainText(piece.repeat(200_000 / piece.length));
			assert.ok(performance.now() - began < 2000, piece);
		}
	});
});
