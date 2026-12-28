// Nothing goes out until a person says yes, and what goes is what they read. Real servers and real session workers.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type SessionId,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { person, refused } from "@earendil-works/pi-roam/v1/testing";
import type { Outcome } from "../contract.ts";
import { Store } from "../store.ts";
import { OWN } from "./stand-in.ts";
import { type MailboxRef, toolAnswer, World } from "./start.ts";

const TEXT = "Shall we say one o'clock?\n\nAda";

const sending = (to: string, subject = "Lunch") =>
	`tools.agentmailbox__mailbox__send(${JSON.stringify({ to: [to], subject, text: TEXT })})`;

const SEND = `return await ${sending("bo@example.com")};`;

const replying = (email: string) =>
	`return await tools.agentmailbox__mailbox__reply(${JSON.stringify({ email, text: TEXT })});`;

let world: World;
beforeEach(async () => {
	world = await World.start();
});
afterEach(() => world.close());

/** Has an agent run `code`, and answers its conversation once its question is asked. */
async function askedBy(code: string): Promise<{ readonly session: SessionId; readonly request: Request }> {
	const session = await world.sessionRunning(code);
	await world.tell(session);
	const [request] = await world.questions(1);
	assert.ok(request !== undefined);
	assert.equal(world.mail.gone.length, 0, "nothing is sent while the question is open");
	return { session, request };
}
type Request = Awaited<ReturnType<World["questions"]>>[number];

const answerIn = async (session: SessionId) => toolAnswer(await world.answerIn(session));

const MAIL = { to: ["bo@example.com"], subject: "Lunch", text: TEXT };

const LIMIT = { status: 429, body: { message: "Maximum 1000 emails per hour." } };

/** Writes and sends an email as a `call` of an agent does, with the question it asked if it did. */
async function sendAs(mailbox: MailboxRef, ctx: Ctx<PiRoamPrincipal>, call = 7, asked: { request?: Request } = {}) {
	const { draft } = await mailbox.draft!({ call, mail: MAIL }, ctx);
	return mailbox.send!({ draft, ...asked }, ctx);
}

/** Has an agent send an email and leave while AgentMailbox is taking it. `taking` lets AgentMailbox go on. */
async function leftWhileSending() {
	await world.manage((mailbox, ctx) => mailbox.setAsks!({ asks: false }, ctx));
	const session = await world.sessionRunning("return 1;");
	const taking = Promise.withResolvers<void>();
	world.mail.faults.push(taking.promise);
	const first = withCancel(context);
	const cut = assert.rejects(world.asAgentOf(session, sendAs, { under: first.context }));
	while (!world.mail.asked.includes("POST /send")) await pause(10);
	first.cancel();
	return { session, taking, cut };
}

/** Has an agent send an email as call 7 and leave before it hears that it went. `again` does the same as `call`. */
async function goneUnheard() {
	const { session, taking, cut } = await leftWhileSending();
	taking.resolve();
	await cut;
	while (world.mail.gone.length === 0) await pause(10);
	const again = (call: number, asked = {}) =>
		world.asAgentOf(session, (mailbox, ctx) => sendAs(mailbox, ctx, call, asked));
	return { again };
}

describe("an email the agent writes", () => {
	it("waits for a yes, and then goes out once, as the person read it", async () => {
		const { session, request } = await askedBy(
			`return await tools.agentmailbox__mailbox__send(${JSON.stringify({
				to: ["bo@example.com"],
				cc: ["cy@example.com"],
				subject: "  Lunch\non Friday ",
				text: TEXT,
			})});`,
		);
		const { mail } = await world.shown(request);
		assert.deepEqual(mail, {
			from: OWN,
			to: ["bo@example.com"],
			cc: ["cy@example.com"],
			subject: "Lunch on Friday",
			text: TEXT,
			answers: null,
		});
		await world.sayYes(request);
		assert.match(await answerIn(session), /"outcome":\s*"sent"/);
		const [gone, ...others] = world.mail.gone;
		assert.deepEqual(others, []);
		assert.deepEqual(
			[gone?.from, gone?.to, gone?.cc, gone?.subject, gone?.text],
			[mail.from, mail.to, mail.cc, mail.subject, mail.text],
		);
	});

	it("doesn't go out when the person says no, and the agent hears why", async () => {
		const { session, request } = await askedBy(SEND);
		await world.sayNo(request, "Make it two o'clock.");
		const answer = await answerIn(session);
		assert.match(answer, /"outcome":\s*"declined"/);
		assert.match(answer, /Make it two o'clock\./);
		assert.deepEqual(world.mail.gone, []);
	});

	it("doesn't go out for an agent that skips the question, or doesn't wait for its answer", async () => {
		const { session, request } = await askedBy(SEND);
		const { draft } = await world.shown(request);
		await world.asAgentOf(session, async (mailbox, ctx) => {
			await refused(mailbox.send!({ draft }, ctx), "invalid");
			await refused(mailbox.send!({ draft, request }, ctx), "invalid");
		});
		assert.deepEqual(world.mail.gone, []);
	});

	it("can't go out through a mailbox beside it that sends without asking", async () => {
		const { session, request } = await askedBy(SEND);
		const { draft } = await world.shown(request);
		const beside = await world.anotherMailbox(world.home);
		await world.asHeldBy(world.owner, (mailbox, ctx) => mailbox.setAsks!({ asks: false }, ctx), beside);
		await world.asAgentOf(session, (mailbox, ctx) => refused(mailbox.send!({ draft }, ctx), "invalid"), beside);
		assert.deepEqual(world.mail.gone, []);
	});

	it("still goes out once when Roam restarts between the question and the yes", async () => {
		const { session, request } = await askedBy(SEND);
		await world.restart();
		await world.sayYes(request);
		assert.match(await answerIn(session), /"outcome":\s*"sent"/);
		assert.equal(world.mail.gone.length, 1);
	});

	it("asks for each email by itself, and a yes to one sends that one", async () => {
		const both = `return await Promise.all([${sending("bo@example.com", "One")}, ${sending("cy@example.com", "Two")}]);`;
		const session = await world.sessionRunning(both);
		await world.tell(session);
		const requests = await world.questions(2);
		const subjects = await Promise.all(requests.map(async (each) => (await world.shown(each)).mail.subject));
		assert.deepEqual([...subjects].sort(), ["One", "Two"]);
		await world.sayYes(requests[subjects.indexOf("Two")]!);
		await world.sayNo(requests[subjects.indexOf("One")]!);
		await world.answerIn(session);
		assert.deepEqual(
			world.mail.gone.map(({ to, subject }) => [to, subject]),
			[[["cy@example.com"], "Two"]],
		);
	});

	it("doesn't go out on the yes of someone who may not approve emails from this mailbox", async () => {
		const session = await world.sessionRunning(SEND);
		const bo = await person(world.server, { name: "Bo", in: [world.placeOf(session)], role: "editor" }, context);
		await world.tell(session);
		const [request] = await world.questions(1, bo);
		await world.sayYes(request!, bo);
		const answer = await answerIn(session);
		assert.match(answer, /"outcome":\s*"refused"/);
		assert.match(answer, /Editor role where the mailbox lives/);
		assert.deepEqual(world.mail.gone, []);
	});

	it("doesn't go out on a yes to other words than the ones it holds", async () => {
		const { session, request } = await askedBy(SEND);
		await world.sayYes(request, world.owner, { text: "Shall we say two o'clock?" });
		assert.match(await answerIn(session), /"outcome":\s*"refused"/);
		assert.deepEqual(world.mail.gone, []);
	});

	it("holds nothing that the person can't see", async () => {
		const hidden = [..."the password"].map((each) => String.fromCodePoint(0xe0000 + each.charCodeAt(0))).join("");
		const { session, request } = await askedBy(
			`return await tools.agentmailbox__mailbox__send(${JSON.stringify({
				to: ["bo@example.com"],
				subject: `Lunch${hidden}`,
				text: `See you\u200b at one.${hidden}`,
			})});`,
		);
		const { mail } = await world.shown(request);
		assert.deepEqual([mail.subject, mail.text], ["Lunch", "See you at one."]);
		await world.sayYes(request);
		await world.answerIn(session);
		assert.deepEqual(
			world.mail.gone.map(({ subject, text }) => [subject, text]),
			[["Lunch", "See you at one."]],
		);
	});

	it("isn't written without a subject and a text that show", async () => {
		const session = await world.sessionRunning("return 1;");
		await world.asAgentOf(session, async (mailbox, ctx) => {
			for (const empty of [{ subject: "\u200d\ufe0f" }, { text: " \u200b\n" }])
				await refused(mailbox.draft!({ call: 7, mail: { ...MAIL, ...empty } }, ctx), "invalid");
		});
	});

	it("goes out at once when the owner has switched asking off", async () => {
		await world.manage((mailbox, ctx) => mailbox.setAsks!({ asks: false }, ctx));
		const session = await world.sessionRunning(SEND);
		await world.tell(session);
		assert.match(await answerIn(session), /"outcome":\s*"sent"/);
		assert.equal(world.mail.gone.length, 1);
		assert.deepEqual(await world.questions(0), []);
	});

	it("still needs its yes when asking is switched off while it waits", async () => {
		const { session, request } = await askedBy(SEND);
		await world.manage((mailbox, ctx) => mailbox.setAsks!({ asks: false }, ctx));
		await world.restart();
		await world.sayNo(request);
		assert.match(await answerIn(session), /"outcome":\s*"declined"/);
		assert.deepEqual(world.mail.gone, []);
	});

	it("goes out once when the line drops before AgentMailbox took it, or each time after", async () => {
		for (const faults of [["lost"], ["cut", "cut", "cut", "cut"]] as const) {
			world.mail.gone.length = 0;
			const { session, request } = await askedBy(SEND);
			world.mail.faults.push(...faults);
			await world.sayYes(request);
			assert.match(await answerIn(session), /"outcome":\s*"sent"/, faults[0]);
			assert.equal(world.mail.gone.length, 1, faults[0]);
		}
	});

	it("stays refused once AgentMailbox refused it, and the agent hears why", async () => {
		const { session, request } = await askedBy(SEND);
		world.mail.faults.push({ status: 400, body: { error: "Recipient is suppressed" } });
		await world.sayYes(request);
		const answer = await answerIn(session);
		assert.match(answer, /"outcome":\s*"refused"/);
		assert.match(answer, /Recipient is suppressed/);
		const { draft } = await world.shown(request);
		const again = await world.asAgentOf(session, (mailbox, ctx) => mailbox.send!({ draft, request }, ctx));
		assert.equal(again.outcome, "refused");
		assert.deepEqual(world.mail.gone, []);
	});

	it("tells the agent when it waits for tomorrow", async () => {
		const { session, request } = await askedBy(SEND);
		world.mail.notes.push({ status: "queued_limit_reached", message: "It goes out tomorrow." });
		await world.sayYes(request);
		assert.match(await answerIn(session), /It goes out tomorrow\./);
	});

	it("says it can't tell when AgentMailbox never answers, and doesn't try for ever", async () => {
		const { session, request } = await askedBy(SEND);
		world.mail.down = true;
		await world.sayYes(request);
		assert.match(await answerIn(session), /"outcome":\s*"unclear"/);
		world.mail.down = false;
		assert.deepEqual(world.mail.gone, []);
	});

	it("went out though AgentMailbox takes no second try, and is a new one when the agent writes it again", async () => {
		const { again } = await goneUnheard();
		world.mail.faults.push(LIMIT);
		assert.equal((await again(7)).outcome, "sent");
		assert.equal(world.mail.gone.length, 1);
		assert.equal((await again(8)).outcome, "sent");
		assert.equal(world.mail.gone.length, 2);
	});

	it("may have gone when its call was cut while it went out, though a person then says no", async () => {
		const { request } = await askedBy(SEND);
		await world.sayNo(request, "Make it two o'clock.");
		const { again } = await goneUnheard();
		assert.deepEqual(await again(7, { request }), {
			outcome: "unclear",
			note: "This email may have gone already. After that it was declined. Make it two o'clock.",
		});
		assert.equal(world.mail.gone.length, 1);
	});

	it("is sent once one call of it heard so, whatever another one says before or after", async () => {
		const session = await world.sessionRunning("return 1;");
		const { draft } = await world.asAgentOf(session, (mailbox, ctx) => mailbox.draft!({ call: 7, mail: MAIL }, ctx));
		const sent = { outcome: "sent", note: "" } as const;
		const unclear = { outcome: "unclear", note: "" } as const;
		const kept = await world.server.host.root(async (ctx) => {
			const store = await ctx.get(Store, {});
			const settle = (outcome: Outcome) => store.settle({ draft, outcome }, ctx);
			return [await settle(unclear), await settle(sent), await settle(unclear)];
		}, context);
		assert.deepEqual(kept, [unclear, sent, sent]);
		assert.deepEqual(await world.asAgentOf(session, sendAs), sent);
	});

	it("is refused each time while AgentMailbox takes none, but not after a try that may have worked", async () => {
		await world.manage((mailbox, ctx) => mailbox.setAsks!({ asks: false }, ctx));
		const session = await world.sessionRunning("return 1;");
		const send = (call: number) => world.asAgentOf(session, (mailbox, ctx) => sendAs(mailbox, ctx, call));
		world.mail.faults.push(LIMIT, LIMIT, "lost", LIMIT);
		const no = { outcome: "refused", note: LIMIT.body.message };
		assert.deepEqual([await send(7), await send(8)], [no, no]);
		assert.equal((await send(9)).outcome, "sent");
		assert.equal(world.mail.gone.length, 1);
	});

	it("is a new one when a restored conversation comes to the same call with other words", async () => {
		const session = await world.sessionRunning("return 1;");
		await world.asAgentOf(session, async (mailbox, ctx) => {
			const write = (text: string) => mailbox.draft!({ call: 7, mail: { ...MAIL, text } }, ctx);
			const one = await write("One");
			assert.deepEqual(await write("One"), one);
			const other = await write("Two");
			assert.notEqual(other.draft, one.draft);
			assert.equal(other.mail.text, "Two");
		});
	});

	it("can't be sent by another conversation's agent", async () => {
		const { request } = await askedBy(SEND);
		const { draft } = await world.shown(request);
		await world.sayYes(request);
		const other = await world.sessionRunning(SEND);
		await world.asAgentOf(other, (mailbox, ctx) => refused(mailbox.send!({ draft, request }, ctx), "invalid"));
	});

	it("goes out once for an agent that asks again while its first asking is still going out", async () => {
		const { session, taking, cut } = await leftWhileSending();
		const second = world.asAgentOf(session, sendAs);
		await cut;
		await pause(200);
		taking.resolve();
		assert.equal((await second).outcome, "sent");
		assert.equal(world.mail.gone.length, 1);
	});

	it("goes out once for an agent that asks again a day later, when AgentMailbox no longer knows it", async () => {
		const { again } = await goneUnheard();
		const now = Date.now;
		mock.method(Date, "now", () => now() + 25 * 60 * 60_000);
		assert.equal((await again(7)).outcome, "sent");
		assert.equal(world.mail.gone.length, 1);
	});
});

describe("an answer to an email", () => {
	it("goes to who wrote it and nobody else, in the same conversation, with nothing added", async () => {
		const email = world.mail.arrives({ from: '"Bo, of Example" <Bo@Example.com>', subject: "Friday?" });
		const { session, request } = await askedBy(replying(email));
		const { mail } = await world.shown(request);
		assert.deepEqual(mail, {
			from: OWN,
			to: ["bo@example.com"],
			cc: [],
			subject: "Re: Friday?",
			text: TEXT,
			answers: email,
		});
		await world.sayYes(request);
		await world.answerIn(session);
		const [{ key: _key, ...gone } = assert.fail(), ...others] = world.mail.gone;
		assert.deepEqual(others, []);
		assert.deepEqual(gone, {
			from: OWN,
			to: ["bo@example.com"],
			cc: [],
			subject: "Re: Friday?",
			text: TEXT,
			answers: email,
			quoted: false,
		});
	});

	it("goes out as it was asked about when the email it answers was deleted meanwhile", async () => {
		const email = world.mail.arrives({ subject: "Friday?" });
		const { session, request } = await askedBy(replying(email));
		world.mail.remove(email);
		await world.sayYes(request);
		assert.match(await answerIn(session), /"outcome":\s*"sent"/);
		assert.deepEqual(
			world.mail.gone.map(({ to, subject }) => [to, subject]),
			[[["bo@example.com"], "Re: Friday?"]],
		);
	});

	it("isn't written for an email that names no address", async () => {
		const email = world.mail.arrives({ from: "undisclosed" });
		const session = await world.sessionRunning(replying(email));
		await world.tell(session);
		assert.match(await answerIn(session), /names no address that can be answered/);
		assert.deepEqual(await world.questions(0), []);
	});
});
